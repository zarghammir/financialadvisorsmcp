import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { type CreationFacts } from '../intake/may-process.ts';
import { type PageText } from '../ocr/read-page-text.ts';
import {
  type DocumentFields,
  MAX_SLOW_ANSWERS,
  PAGE_STORE_SENTENCES,
  PAGE_TOO_SLOW,
  PageStoreFailure,
  READER_GONE_MS,
  ReaderBusyError,
  readRange,
  SLOW_ANSWERS_AT_TIME_UP,
} from '../pages/store-pages.ts';
import { fakeSpendClient } from '../sin-gate/fake-spend-client.ts';
import {
  DocumentRefusedError,
  READER_CONNECTIONS,
  readerLine,
  type ReaderLine,
  readPages,
  type ReadPagesRequest,
  type ReadPagesResult,
  type ShownPage,
} from '../sin-gate/gate.ts';
import { type ReaderPlaces } from '../sin-gate/reader-places.ts';
import { ReaderNotReachedError, ReaderTimeoutError } from '../sin-gate/reader-protocol.ts';
import { READER_SECRET_VARIABLE, READER_SOCKET_VARIABLE } from '../sin-gate/reader-variables.ts';
import { encodePng, redactPage } from '../sin-gate/redact.ts';
import { createSpendLedger, SPEND } from '../sin-gate/spend.ts';
import {
  type ContinueReadingDependencies,
  continueReading,
  FIRST_PAGE_LATE_MS,
  FIRST_PAGE_LATE_STALE_MS,
  RANGE_START_LIMIT_MS,
  readDocument,
  type ReadDocumentDependencies,
  type StoredPages,
} from './read-document.ts';

// #976 (the five-file case at once, 17 Nov). Synthetic only: made-up pages, a made-up key, and a
// stand-in for the page reader on a real Unix socket with the limits L2 read from its log.
process.env.MISTRAL_API_KEY = 'synthetic-test-key';

const LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => LEDGER.client }).reserve);

const CREATION: CreationFacts = { senderMemberId: 'member-1', checkedAt: '2026-11-17T12:00:01.000Z' };
const QUIET = { info: () => {} };
const START = Date.parse('2026-11-17T12:00:00Z');

const waited = (): ReaderNotReachedError => new ReaderNotReachedError('waited', 'a reader that did not answer in time');
const closed = (): ReaderNotReachedError => new ReaderNotReachedError('closed', 'a reader answer that ended early or ran long');

describe('the line in front of the reader', () => {
  it('lets in as many as it has places, then the rest in the order they came', async () => {
    const line = readerLine(2);
    const order: string[] = [];
    assert.equal(await line.take(0), true);
    assert.equal(await line.take(0), true);
    const third = line.take(1_000).then((got) => order.push(`third ${got}`));
    const fourth = line.take(1_000).then((got) => order.push(`fourth ${got}`));
    line.leave();
    await third;
    assert.deepEqual(order, ['third true']);
    line.leave();
    await fourth;
    assert.deepEqual(order, ['third true', 'fourth true']);
  });

  it('answers false when the wait runs out, and that waiter keeps no place', async () => {
    const line = readerLine(1);
    assert.equal(await line.take(0), true);
    assert.equal(await line.take(20), false);
    const next = line.take(1_000);
    line.leave();
    assert.equal(await next, true);
    // the place is free again only when its holder leaves: a waiter that gave up took none
    line.leave();
    assert.equal(await line.take(0), true);
    assert.equal(await line.take(20), false);
  });
});

describe('a read that waits for its turn at the reader', () => {
  const request: ReadPagesRequest = { requestId: 'request-1', file: new Uint8Array(), firstPage: 1, lastPage: 1 };
  const answer: ReadPagesResult = { pageCount: 1, pages: [], refusedPages: [] };
  const SIX_TRIES = 6;
  const ASK_MS = 5_000;

  // a clock each ask moves, and a reader that answers on the given try
  const reader = (answersOnTry: number, failure: () => Error) => {
    const state = { clock: START, tries: 0, waits: [] as Array<number | undefined> };
    const readPagesOnce = async (asked: ReadPagesRequest): Promise<ReadPagesResult> => {
      state.tries += 1;
      state.waits.push(asked.turn?.waitMs);
      if (state.tries >= answersOnTry) return answer;
      state.clock += ASK_MS;
      throw failure();
    };
    return { state, readPages: readPagesOnce, now: () => state.clock };
  };

  for (const [what, failure] of [
    ['had others ahead in its line', waited],
    ['said busy', () => new DocumentRefusedError('busy')],
    ['had its line full, after one ask that got in', () => closed()],
  ] as const) {
    it(`asks again past the old three tries when the reader ${what}`, async () => {
      const { state, readPages: read, now } = reader(SIX_TRIES, failure);
      let noted = 0;
      const dependencies = { readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS, onWaiting: () => { noted += 1; } };

      assert.equal(await readRange(dependencies, request), answer);
      assert.equal(state.tries, SIX_TRIES);
      assert.ok(noted > 0, 'the document was never told it is waiting');
      // each ask may wait as long as the run still has
      assert.equal(state.waits[0], RANGE_START_LIMIT_MS);
      assert.equal(state.waits[1], RANGE_START_LIMIT_MS - ASK_MS);
    });
  }

  it('stops as busy, not as failed, when the run has no time left to wait', async () => {
    const { readPages: read, now } = reader(Infinity, waited);

    await assert.rejects(
      readRange({ readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'turn_waited',
    );
  });

  it('names the reader’s own word when it kept saying busy', async () => {
    const { readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('busy'));

    await assert.rejects(
      readRange({ readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'busy',
    );
  });

  it('fails as "not prepared just now" when no ask got to the reader for a minute: it is not running', async () => {
    const { state, readPages: read, now } = reader(Infinity, closed);

    await assert.rejects(
      readRange({ readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof PageStoreFailure && !(error instanceof ReaderBusyError) && error.failureCode === 'reader_unavailable',
    );
    assert.equal(state.tries, READER_GONE_MS / ASK_MS);
  });

  it('does not take a reader for gone when one ask reached it', async () => {
    let tries = 0;
    const { readPages: read, now } = reader(Infinity, () => {
      tries += 1;
      return tries === 2 ? waited() : closed();
    });

    await assert.rejects(
      readRange({ readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'turn_closed',
    );
  });

  it('asks again when the reader took the file and ran past its answer time', async () => {
    const { state, readPages: read, now } = reader(2, () => new ReaderTimeoutError('a reader that did not answer in time'));

    assert.equal(await readRange({ readPages: read, now, retryDelaysMs: [0], waitUntil: START + RANGE_START_LIMIT_MS }, request), answer);
    assert.equal(state.tries, 2);
  });

  // #988: before, a late answer once no range may start failed the document
  it('stops as busy, not as failed, for a late answer once no range may start', async () => {
    const { state, readPages: read, now } = reader(Infinity, () => new ReaderTimeoutError('a reader that did not answer in time'));

    await assert.rejects(
      readRange({ readPages: read, now, retryDelaysMs: [0], waitUntil: START + ASK_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'answer_late',
    );
    assert.equal(state.tries, 1);
  });

  for (const [what, failure] of [
    ['said its own time limit was passed', () => new DocumentRefusedError('timeout')],
    ['took the file and gave no answer in time', () => new ReaderTimeoutError('a reader that did not answer in time')],
  ] as const) {
    it(`asks again past the old three tries when the reader ${what} (#988)`, async () => {
      const { state, readPages: read, now } = reader(SIX_TRIES + 1, failure);
      let eased = 0;
      const dependencies = { readPages: read, now, retryDelaysMs: [0, 0, 0], waitUntil: START + RANGE_START_LIMIT_MS, onReaderSlow: () => { eased += 1; } };

      assert.equal(await readRange(dependencies, request), answer);
      assert.equal(state.tries, SIX_TRIES + 1);
      assert.equal(eased, SIX_TRIES);
    });
  }

  it('stops as busy, with the reader’s own word, when the limit is still passed as the run’s time ends (#988)', async () => {
    const { readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('timeout'));

    await assert.rejects(
      readRange({ readPages: read, now, retryDelaysMs: [0, 0, 0], waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'timeout',
    );
  });

  it('waits longer each time between asks after a slow answer, then steadily', async () => {
    const DELAYS = [10, 20, 30];
    const { state, readPages: read } = reader(SIX_TRIES, () => new DocumentRefusedError('timeout'));
    const pauses: number[] = [];
    let last = 0;
    const timed = async (asked: ReadPagesRequest): Promise<ReadPagesResult> => {
      const at = Date.now();
      if (last > 0) pauses.push(at - last);
      try {
        return await read(asked);
      } finally {
        last = Date.now();
      }
    };

    assert.equal(await readRange({ readPages: timed, retryDelaysMs: DELAYS, waitUntil: Date.now() + RANGE_START_LIMIT_MS }, request), answer);
    assert.equal(state.tries, SIX_TRIES);
    const expected = [10, 20, 30, 30, 30];
    assert.equal(pauses.length, expected.length);
    pauses.forEach((pause, index) => assert.ok(pause >= expected[index] - 2, `pause ${index + 1} was ${pause} ms`));
  });

  it('does not take a reader for gone after it said its limit was passed', async () => {
    let tries = 0;
    const { readPages: read, now } = reader(Infinity, () => {
      tries += 1;
      return tries === 1 ? new DocumentRefusedError('timeout') : closed();
    });

    await assert.rejects(
      readRange({ readPages: read, now, retryDelaysMs: [0], turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'turn_closed',
    );
  });

  it('leaves out a lone page the reader stays too slow for, once the count is known, after three slow answers (#988)', async () => {
    const { state, readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('timeout'));
    const tooSlow: number[] = [];
    const page = { ...request, firstPage: 4, lastPage: 4 };

    const result = await readRange(
      { readPages: read, now, retryDelaysMs: [0], waitUntil: START + RANGE_START_LIMIT_MS, knownPageCount: 7, onPageTooSlow: (pageNumber) => tooSlow.push(pageNumber) },
      page,
    );

    assert.deepEqual(result, { pageCount: 7, pages: [], refusedPages: [4] });
    assert.equal(state.tries, MAX_SLOW_ANSWERS);
    assert.deepEqual(tooSlow, [4]);
  });

  it('leaves the page out after two slow answers when the run’s time is up, and pauses after one (#988)', async () => {
    const page = { ...request, firstPage: 4, lastPage: 4 };
    const twice = reader(Infinity, () => new ReaderTimeoutError('a reader that did not answer in time'));

    const result = await readRange({ readPages: twice.readPages, now: twice.now, retryDelaysMs: [0], waitUntil: START + 2 * ASK_MS, knownPageCount: 7 }, page);

    assert.deepEqual(result.refusedPages, [4]);
    assert.equal(twice.state.tries, SLOW_ANSWERS_AT_TIME_UP);

    const once = reader(Infinity, () => new ReaderTimeoutError('a reader that did not answer in time'));
    await assert.rejects(
      readRange({ readPages: once.readPages, now: once.now, retryDelaysMs: [0], waitUntil: START + ASK_MS, knownPageCount: 7 }, page),
      (error: unknown) => error instanceof ReaderBusyError && error.readerCode === 'answer_late',
    );
  });

  it('never leaves out the first page while the count is unknown: it pauses instead (#988)', async () => {
    const { state, readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('timeout'));
    let tooSlow = 0;

    await assert.rejects(
      readRange({ readPages: read, now, retryDelaysMs: [0], waitUntil: START + RANGE_START_LIMIT_MS, onPageTooSlow: () => { tooSlow += 1; } }, request),
      (error: unknown) => error instanceof ReaderBusyError,
    );
    assert.ok(state.tries > MAX_SLOW_ANSWERS);
    assert.equal(tooSlow, 0);
  });

  it('asks a slow range again page by page, so one slow page never holds its neighbours (#988)', async () => {
    const asked: string[] = [];
    let clock = START;
    const read = async (range: ReadPagesRequest): Promise<ReadPagesResult> => {
      asked.push(`${range.firstPage}-${range.lastPage}`);
      if (range.firstPage <= 2 && range.lastPage >= 2) {
        clock += ASK_MS;
        throw new DocumentRefusedError('timeout');
      }
      return pagesFor(7)(range);
    };

    const result = await readRange({ readPages: read, now: () => clock, retryDelaysMs: [0], waitUntil: START + RANGE_START_LIMIT_MS, knownPageCount: 7 }, { ...request, firstPage: 1, lastPage: 3 });

    assert.deepEqual(result.pages.map((page) => page.pageNumber), [1, 3]);
    assert.deepEqual(result.refusedPages, [2]);
    assert.equal(result.pageCount, 7);
    assert.deepEqual(asked, ['1-3', '1-1', '2-2', '2-2', '2-2', '3-3']);
  });

  it('passes on a count that moved on one page, so the run still stops for it', async () => {
    let first = true;
    const read = async (range: ReadPagesRequest): Promise<ReadPagesResult> => {
      if (first) {
        first = false;
        throw new DocumentRefusedError('timeout');
      }
      return pagesFor(range.firstPage === 2 ? 8 : 7)(range);
    };

    const result = await readRange({ readPages: read, retryDelaysMs: [0], waitUntil: Date.now() + RANGE_START_LIMIT_MS, knownPageCount: 7 }, { ...request, firstPage: 1, lastPage: 2 });

    assert.equal(result.pageCount, 8);
  });

  it('still fails after its three tries when the reader says `error`', async () => {
    const { state, readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('error'));

    await assert.rejects(
      readRange({ readPages: read, now, retryDelaysMs: [0, 0, 0], waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof PageStoreFailure && !(error instanceof ReaderBusyError) && error.failureCode === 'reader_unavailable',
    );
    assert.equal(state.tries, 4);
  });

  it('is as before for a slow answer when the caller gives no time to wait', async () => {
    const { state, readPages: read } = reader(Infinity, () => new DocumentRefusedError('timeout'));

    await assert.rejects(
      readRange({ readPages: read, retryDelaysMs: [0, 0, 0] }, request),
      (error: unknown) => error instanceof PageStoreFailure && !(error instanceof ReaderBusyError),
    );
    assert.equal(state.tries, 4);
  });

  it('still fails at once for a file the reader cannot read', async () => {
    const { state, readPages: read, now } = reader(Infinity, () => new DocumentRefusedError('encrypted'));

    await assert.rejects(
      readRange({ readPages: read, now, turnRetryMs: 0, waitUntil: START + RANGE_START_LIMIT_MS }, request),
      (error: unknown) => error instanceof PageStoreFailure && error.failureCode === 'unreadable',
    );
    assert.equal(state.tries, 1);
  });

  it('is as before for a caller that gives no time to wait', async () => {
    const { state, readPages: read } = reader(Infinity, waited);

    await assert.rejects(readRange({ readPages: read, retryDelaysMs: [0] }, request), PageStoreFailure);
    assert.equal(state.tries, 1);
  });
});

// one white page with two made-up words, as the gate hands it on
const clearedPage = (pageNumber: number): ShownPage => {
  const { dataUrl } = redactPage({
    width: 40,
    height: 30,
    pixels: new Uint8Array(40 * 30 * 4).fill(255),
    words: [{ id: 'w0', text: 'Statement', line: 'l1', box: [2, 2, 20, 8] }],
  });
  return {
    pageNumber,
    dataUrl,
    widthPx: 40,
    heightPx: 30,
    words: [{ text: 'Statement', line: 'l1', boxX: 0.05, boxY: 0.0667, boxWidth: 0.45, boxHeight: 0.2 }],
  };
};

const textOf = (page: ShownPage): PageText => ({
  pageNumber: page.pageNumber,
  text: `text of page ${page.pageNumber}`,
  blocks: [{ kind: 'text', text: 'Statement', box: null }],
  flags: [],
  pagesBilled: 1,
});

// One document's record as Twenty keeps it, and the runs that read it.
const documentRecord = (
  read: ReadDocumentDependencies['readPages'],
  now: () => number = Date.now,
  own: Partial<ReadDocumentDependencies> = {},
) => {
  const record: DocumentFields = {};
  const updates: DocumentFields[] = [];
  const sentToOcr: number[] = [];
  const first: ReadDocumentDependencies = {
    readerConfigured: () => true,
    retryDelaysMs: [],
    turnRetryMs: 0,
    pagesPerRange: 2,
    readAhead: 3,
    checkDocument: async () => ({ accepted: true }),
    claimDocument: async () => 'claimed',
    readDocument: async () => ({ bytes: Buffer.from('%PDF-1.7 synthetic') }),
    updateDocument: async (_documentId, fields) => {
      updates.push(fields);
      Object.assign(record, fields);
    },
    uploadPage: async (_png, fileName) => ({ fileId: `file-${fileName}` }),
    uploadPageWords: async (_json, fileName) => ({ fileId: `file-${fileName}` }),
    readPages: read,
    readPageText: async (page) => {
      sentToOcr.push(page.pageNumber);
      return textOf(page);
    },
    logger: QUIET,
    now,
    readSealKey: () => undefined,
    ...own,
  };
  const storedPages = async (): Promise<StoredPages> => ({
    pageCount: record.pageCount ?? null,
    pageImages: record.pageImages ?? [],
    refusedPages: record.refusedPages ?? [],
    pageWords: record.pageWords ?? [],
    ocrFailedPages: record.ocrFailedPages ?? [],
    sinFingerprint: record.sinFingerprint ?? null,
    readingRuns: record.readingRuns ?? null,
    firstPageLateAt: record.firstPageLateAt ?? null,
  });
  const later: ContinueReadingDependencies = {
    ...first,
    // as the real claim: only while paused, and it empties both stamps
    claimPausedRead: async () => {
      if (typeof record.readingPausedAt !== 'string') return false;
      record.readingPausedAt = null;
      record.waitingForReaderAt = null;
      return true;
    },
    readStoredPages: storedPages,
  };
  const paused = (): boolean => typeof record.readingPausedAt === 'string';
  const failed = (): boolean => updates.some((fields) => fields.status === 'FAILED');
  const toTheEnd = async (id: string): Promise<void> => {
    await readDocument(id, `request-${id}`, CREATION, first);
    for (let runs = 0; paused(); runs += 1) {
      assert.ok(runs < 40, 'the reading never ends');
      await continueReading(id, `request-${id}-later`, later);
    }
  };
  return { record, updates, sentToOcr, first, later, paused, failed, toTheEnd };
};

const pagesFor = (pageCount: number) => (request: ReadPagesRequest): ReadPagesResult => {
  const pages: ShownPage[] = [];
  for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) pages.push(clearedPage(pageNumber));
  return { pageCount, pages, refusedPages: [] };
};

const oneToN = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);

describe('a document whose reader is busy with others', () => {
  const PAGES = 7;

  it('is paused, never failed, and says it is waiting, when its first page gets no turn in a whole run', async () => {
    let clock = START;
    const document = documentRecord(async (request) => {
      clock += request.turn?.waitMs ?? 0;
      throw waited();
    }, () => clock);

    const outcome = await readDocument('document-1', 'request-1', CREATION, document.first);

    assert.equal(document.failed(), false);
    assert.equal(document.paused(), true);
    assert.equal(typeof document.record.waitingForReaderAt, 'string');
    assert.equal(document.record.failureReason, undefined);
    assert.ok('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.paused);
  });

  it('keeps the pages already read and paid, and the next run reads only the rest', async () => {
    let clock = START;
    let busy = true;
    const through: number[] = [];
    const answer = pagesFor(PAGES);
    const document = documentRecord(async (request) => {
      // the first page and the first range get in; then the reader has others ahead
      if (busy && request.firstPage > 3) {
        // the wait for a turn outlasts the pages that got in
        while (document.sentToOcr.length < 3) await new Promise((resolve) => setImmediate(resolve));
        clock += request.turn?.waitMs ?? 0;
        throw waited();
      }
      for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) through.push(pageNumber);
      return answer(request);
    }, () => clock);

    await readDocument('document-1', 'request-1', CREATION, document.first);

    assert.equal(document.failed(), false);
    assert.equal(document.paused(), true);
    assert.deepEqual(document.sentToOcr, [1, 2, 3]);
    assert.equal(typeof document.record.waitingForReaderAt, 'string');

    busy = false;
    clock += 1_000;
    await continueReading('document-1', 'request-2', document.later);

    assert.equal(document.failed(), false);
    assert.equal(document.paused(), false);
    assert.deepEqual(document.sentToOcr, oneToN(PAGES));
    assert.deepEqual(through.sort((left, right) => left - right), oneToN(PAGES));
    assert.equal(typeof document.record.pagesReadAt, 'string');
    assert.equal(document.record.waitingForReaderAt, null);
  });

  it('takes "waiting" back with the next range it stores in the same run', async () => {
    const answer = pagesFor(PAGES);
    const document = documentRecord(async (request) => {
      if (request.firstPage === 1) request.turn?.onSlow?.();
      return answer(request);
    });

    await readDocument('document-1', 'request-1', CREATION, document.first);

    const stamps = document.updates.flatMap((fields) => (fields.waitingForReaderAt === undefined ? [] : [typeof fields.waitingForReaderAt]));
    assert.deepEqual(stamps, ['string', 'object']);
    assert.equal(document.record.waitingForReaderAt, null);
    assert.equal(typeof document.record.pagesReadAt, 'string');
  });

  it('pauses again when a run that goes on gets no turn for its stored pictures, and counts the run', async () => {
    let clock = START;
    const document = documentRecord(async (request) => {
      clock += request.turn?.waitMs ?? 0;
      throw waited();
    }, () => clock);
    // two pictures stored and named, their words never read; the run before paused
    Object.assign(document.record, {
      pageCount: 2,
      pageImages: [1, 2].map((pageNumber) => ({ fileId: `f${pageNumber}`, label: `page-000${pageNumber}.png` })),
      readingPausedAt: 'synthetic-time',
    });

    const outcome = await continueReading('document-1', 'request-2', document.later);

    assert.equal(document.failed(), false);
    assert.equal(document.paused(), true);
    assert.equal(document.record.readingRuns, 1);
    assert.ok('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.paused);
    assert.deepEqual(document.sentToOcr, []);
  });

  it('pauses, never fails, when every page runs past the reader’s limit for a whole run; the next run reads each page once (#988)', async () => {
    let clock = START;
    let loaded = true;
    const answer = pagesFor(PAGES);
    const document = documentRecord(async (request) => {
      if (!loaded) return answer(request);
      clock += 25_000;
      throw new DocumentRefusedError('timeout');
    }, () => clock, { retryDelaysMs: [0, 0, 0] });

    const outcome = await readDocument('document-1', 'request-1', CREATION, document.first);

    assert.equal(document.failed(), false);
    assert.equal(document.paused(), true);
    assert.equal(document.record.failureReason, undefined);
    assert.ok('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.paused);
    assert.deepEqual(document.sentToOcr, []);

    loaded = false;
    clock += 1_000;
    await continueReading('document-1', 'request-2', document.later);

    assert.equal(document.failed(), false);
    assert.deepEqual(document.sentToOcr, oneToN(PAGES));
    assert.equal(typeof document.record.pagesReadAt, 'string');
  });

  it('reads the file to the end when one page never comes back in time: that page is left out, no other is lost or sent twice (#988)', async () => {
    let clock = START;
    const SLOW_PAGE = 4;
    const answer = pagesFor(PAGES);
    const logs: Array<Record<string, unknown>> = [];
    const document = documentRecord(async (request) => {
      if (request.firstPage <= SLOW_PAGE && request.lastPage >= SLOW_PAGE) {
        clock += 25_000;
        throw new DocumentRefusedError('timeout');
      }
      return answer(request);
    }, () => clock, { retryDelaysMs: [0, 0, 0], logger: { info: (line: string) => logs.push(JSON.parse(line)) } });

    await document.toTheEnd('document-1');

    assert.equal(document.failed(), false);
    assert.equal(typeof document.record.pagesReadAt, 'string');
    assert.deepEqual(document.record.refusedPages, [String(SLOW_PAGE)]);
    assert.deepEqual(document.sentToOcr, oneToN(PAGES).filter((pageNumber) => pageNumber !== SLOW_PAGE));
    assert.deepEqual(logs.filter((entry) => entry.outcome === PAGE_TOO_SLOW).map((entry) => entry.pageNumber), [SLOW_PAGE]);
  });

  // CR-1 on #992 (product ruling): a reader that takes the first page and never answers it is bounded
  describe('a first page the reader takes and never answers (#988)', () => {
    const late = (clock: { now: number }) => async (): Promise<never> => {
      clock.now += 25_000;
      throw new DocumentRefusedError('timeout');
    };

    it('pauses run after run, then fails after about ten minutes with "the reader is not answering"', async () => {
      const clock = { now: START };
      const document = documentRecord(late(clock), () => clock.now, { retryDelaysMs: [0, 0, 0] });
      const failedAt: number[] = [];

      await readDocument('document-1', 'request-1', CREATION, document.first);
      assert.equal(document.record.firstPageLateAt, new Date(START).toISOString());
      for (let runs = 0; document.paused(); runs += 1) {
        assert.ok(runs < 40, 'the reading never ends');
        assert.equal(document.failed(), false, 'never failed before the bound');
        clock.now += 1_000;
        await continueReading('document-1', `request-later-${runs}`, document.later);
        if (document.failed()) failedAt.push(clock.now);
      }

      assert.equal(document.record.status, 'FAILED');
      assert.equal(document.record.failureReason, PAGE_STORE_SENTENCES.reader_not_answering);
      assert.match(PAGE_STORE_SENTENCES.reader_not_answering, /not answering.*Read again/);
      // about ten minutes: never before, and at most one run after
      assert.ok(failedAt[0] - START >= FIRST_PAGE_LATE_MS, `${failedAt[0] - START}`);
      assert.ok(failedAt[0] - START < FIRST_PAGE_LATE_MS + RANGE_START_LIMIT_MS + 60_000, `${failedAt[0] - START}`);
      // emptied, so Read again starts a new wait
      assert.equal(document.record.firstPageLateAt, null);
      assert.deepEqual(document.sentToOcr, []);
    });

    it('is never failed by this bound while the first page only waits for its turn behind others', async () => {
      let clock = START;
      const document = documentRecord(async (request) => {
        clock += request.turn?.waitMs ?? 0;
        throw waited();
      }, () => clock);

      await readDocument('document-1', 'request-1', CREATION, document.first);
      // runs until more than twenty minutes have passed (how many that takes depends on how long a run
      // waits; the bound of 40 only stops a loop that never ends)
      for (let runs = 0; runs < 40 && clock - START <= 2 * FIRST_PAGE_LATE_MS; runs += 1) {
        clock += 1_000;
        await continueReading('document-1', `request-later-${runs}`, document.later);
      }

      assert.ok(clock - START > 2 * FIRST_PAGE_LATE_MS);
      assert.equal(document.failed(), false);
      assert.equal(document.paused(), true);
      assert.equal(document.record.firstPageLateAt, undefined);
    });

    it('reads to the end when the first page answers after a few late runs, and takes the mark back', async () => {
      const clock = { now: START };
      const answer = pagesFor(PAGES);
      const slow = late(clock);
      let lateRuns = 2;
      const document = documentRecord(async (request) => (lateRuns > 0 ? slow() : answer(request)), () => clock.now, { retryDelaysMs: [0, 0, 0] });

      await readDocument('document-1', 'request-1', CREATION, document.first);
      lateRuns -= 1;
      await continueReading('document-1', 'request-2', document.later);
      lateRuns -= 1;
      assert.equal(typeof document.record.firstPageLateAt, 'string');
      await continueReading('document-1', 'request-3', document.later);

      assert.equal(document.failed(), false);
      assert.equal(typeof document.record.pagesReadAt, 'string');
      assert.equal(document.record.firstPageLateAt, null);
      assert.deepEqual(document.sentToOcr, oneToN(PAGES));
    });

    it('starts the wait over from a mark too old to be this wait’s (a sweep failed the run, then Read again)', async () => {
      const clock = { now: START };
      const document = documentRecord(late(clock), () => clock.now, { retryDelaysMs: [0, 0, 0] });
      Object.assign(document.record, { readingPausedAt: 'synthetic-time', firstPageLateAt: new Date(START - FIRST_PAGE_LATE_STALE_MS - 60_000).toISOString() });

      await continueReading('document-1', 'request-2', document.later);

      assert.equal(document.failed(), false);
      assert.equal(document.paused(), true);
      assert.equal(document.record.firstPageLateAt, new Date(START).toISOString());
    });

    it('fails at once when a recent mark already says ten minutes have passed', async () => {
      const clock = { now: START };
      const document = documentRecord(late(clock), () => clock.now, { retryDelaysMs: [0, 0, 0] });
      Object.assign(document.record, { readingPausedAt: 'synthetic-time', firstPageLateAt: new Date(START - FIRST_PAGE_LATE_MS).toISOString() });

      await continueReading('document-1', 'request-2', document.later);

      assert.equal(document.record.status, 'FAILED');
      assert.equal(document.record.failureReason, PAGE_STORE_SENTENCES.reader_not_answering);
    });
  });

  it('fails with the reader’s sentence when the reader is not running at all', async () => {
    let clock = START;
    const document = documentRecord(async () => {
      clock += 10_000;
      throw closed();
    }, () => clock);

    await readDocument('document-1', 'request-1', CREATION, document.first);

    assert.equal(document.record.status, 'FAILED');
    assert.equal(document.record.failureReason, PAGE_STORE_SENTENCES.reader_unavailable);
    assert.equal(document.paused(), false);
  });
});

// The page reader's stand-in. It proves itself to at most `connections` at a time and parses at
// most `parses` of those at once, each taking `parseMs`. A connection past that waits unanswered,
// as one in the real reader's line does. Assumed, not known: that the real one lets it wait.
const SECRET = 'k'.repeat(32);
const WIDTH = 40;
const HEIGHT = 30;
const NONCE_BYTES = 32;
const LENGTH_BYTES = 4;

const frame = (payload: Buffer): Buffer => {
  const length = Buffer.alloc(LENGTH_BYTES);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload]);
};

const PNG = encodePng(WIDTH, HEIGHT, new Uint8Array(WIDTH * HEIGHT * 4).fill(255));

const stubAnswer = (pageCount: number, firstPage: number, lastPage: number): Buffer => {
  const pages = [];
  for (let pageNumber = firstPage; pageNumber <= lastPage; pageNumber += 1) {
    const words = [{ id: '1', text: 'Statement', line: '1', box: [0.1, 0.1, 0.5, 0.3], masked: false }];
    pages.push({ pageNumber, source: 'text', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: PNG.length, words });
  }
  return Buffer.concat([Buffer.from([0]), frame(Buffer.from(JSON.stringify({ pageCount, pages }))), ...pages.map(() => frame(PNG))]);
};

// `slowAsks`: the first asks for each range of each file run for `limitMs`, then the reader says
// `timeout`, as the real one does for a page past its own limit on a loaded machine.
type StubLimits = {
  connections: number;
  parses: number;
  parseMs: number;
  pageCount: number;
  proofAfterMs?: number;
  slowAsks?: number;
  limitMs?: number;
  // a page every ask that holds it runs past the limit for
  neverPage?: number;
};

const READER_REFUSED = 1;

const startReader = async ({ connections, parses, parseMs, pageCount, proofAfterMs = 0, slowAsks = 0, limitMs = 0, neverPage }: StubLimits) => {
  const folder = mkdtempSync('/tmp/wfq-');
  chmodSync(folder, 0o700);
  const path = join(folder, 's');
  const seen = { most: 0, mostHeld: 0, longestWaitMs: 0, peerGone: 0, answered: 0, timeouts: 0 };
  const asks = new Map<string, number>();
  const sockets = new Set<Socket>();
  // connections the reader still owes an answer: one it answered is done, though its close comes later
  const owed = new Set<Socket>();
  const atDoor: Array<{ socket: Socket; since: number }> = [];
  let held = 0;
  let parsing = 0;
  const parseLine: Array<() => void> = [];
  const letIn = (): void => {
    while (held < connections && atDoor.length > 0) {
      const { socket, since } = atDoor.shift()!;
      if (socket.destroyed) {
        seen.peerGone += 1;
        continue;
      }
      held += 1;
      seen.mostHeld = Math.max(seen.mostHeld, held);
      seen.longestWaitMs = Math.max(seen.longestWaitMs, Date.now() - since);
      void serve(socket).finally(() => {
        owed.delete(socket);
        held -= 1;
        letIn();
      });
    }
  };
  const serve = async (socket: Socket): Promise<void> => {
    let buffer = Buffer.alloc(0);
    const need = async (bytes: number): Promise<boolean> => {
      for (;;) {
        const chunk: Buffer | null = socket.read();
        if (chunk !== null) buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length >= bytes) return true;
        if (socket.destroyed || socket.readableEnded) return false;
        await new Promise<void>((resolve) => {
          const done = (): void => {
            socket.off('readable', done);
            socket.off('close', done);
            resolve();
          };
          socket.once('readable', done);
          socket.once('close', done);
        });
      }
    };
    if (!(await need(NONCE_BYTES))) return;
    const nonce = buffer.subarray(0, NONCE_BYTES);
    buffer = buffer.subarray(NONCE_BYTES);
    if (proofAfterMs > 0) await new Promise((resolve) => setTimeout(resolve, proofAfterMs));
    socket.write(createHmac('sha256', SECRET).update('wealflow-reader-v1').update(nonce).digest());
    if (!(await need(LENGTH_BYTES))) return;
    const headerLength = buffer.readUInt32BE(0);
    if (!(await need(2 * LENGTH_BYTES + headerLength))) return;
    const fileLength = buffer.readUInt32BE(LENGTH_BYTES + headerLength);
    if (!(await need(2 * LENGTH_BYTES + headerLength + fileLength))) return;
    const header = JSON.parse(buffer.subarray(LENGTH_BYTES, LENGTH_BYTES + headerLength).toString()) as { first: number; last: number };
    const file = buffer.subarray(2 * LENGTH_BYTES + headerLength, 2 * LENGTH_BYTES + headerLength + fileLength);
    const range = `${header.first}-${header.last}-${createHash('sha256').update(file).digest('hex')}`;
    const asked = (asks.get(range) ?? 0) + 1;
    asks.set(range, asked);
    const pastLimit = asked <= slowAsks || (neverPage !== undefined && header.first <= neverPage && header.last >= neverPage);
    while (parsing >= parses) await new Promise<void>((resolve) => parseLine.push(resolve));
    parsing += 1;
    await new Promise((resolve) => setTimeout(resolve, pastLimit ? limitMs : parseMs));
    parsing -= 1;
    parseLine.shift()?.();
    if (pastLimit) {
      seen.timeouts += 1;
      socket.end(Buffer.concat([Buffer.from([READER_REFUSED]), frame(Buffer.from('timeout'))]));
      return;
    }
    seen.answered += 1;
    owed.delete(socket);
    socket.end(stubAnswer(pageCount, header.first, header.last));
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    owed.add(socket);
    seen.most = Math.max(seen.most, owed.size);
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      owed.delete(socket);
    });
    atDoor.push({ socket, since: Date.now() });
    letIn();
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    path,
    seen,
    stop: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(folder, { recursive: true, force: true });
    },
  };
};

// as when the folder of places can't be used: every ask gets one at once
const NO_SHARED_PLACES: ReaderPlaces = { take: async () => () => {} };

describe('five documents at once, at a reader with its real limits', () => {
  // L2's reading of the reader's log: eight connections, three parses at once
  const REAL_LIMITS = { connections: 8, parses: 3 };
  const DOCUMENTS = 5;
  const PAGES = 7;
  const SLOW_PARSE_MS = 600;
  let reader: Awaited<ReturnType<typeof startReader>> | undefined;
  const saved = { socket: process.env[READER_SOCKET_VARIABLE], secret: process.env[READER_SECRET_VARIABLE] };

  const useReader = async (limits: Omit<StubLimits, 'pageCount'>) => {
    reader = await startReader({ ...limits, pageCount: PAGES });
    process.env[READER_SOCKET_VARIABLE] = reader.path;
    return reader;
  };

  beforeEach(() => {
    process.env[READER_SECRET_VARIABLE] = SECRET;
  });

  afterEach(async () => {
    await reader?.stop();
    reader = undefined;
    for (const [variable, value] of [[READER_SOCKET_VARIABLE, saved.socket], [READER_SECRET_VARIABLE, saved.secret]] as const) {
      if (value === undefined) delete process.env[variable];
      else process.env[variable] = value;
    }
  });

  const readAll = async (
    lineFor: () => ReaderLine | undefined,
    { places, ownFor = () => ({}) }: { places?: ReaderPlaces; ownFor?: (index: number) => Partial<ReadDocumentDependencies> } = {},
  ) => {
    const documents = oneToN(DOCUMENTS).map((_, index) => {
      const line = lineFor();
      const read = (request: ReadPagesRequest) =>
        readPages(request, { logger: QUIET, ...(line === undefined ? {} : { line }), ...(places === undefined ? {} : { places }) });
      return documentRecord(read, Date.now, ownFor(index));
    });
    await Promise.all(documents.map((document, index) => document.toTheEnd(`document-${index + 1}`)));
    return documents;
  };

  const allRead = (documents: Array<ReturnType<typeof documentRecord>>): void => {
    assert.deepEqual(documents.map((document) => document.failed()), documents.map(() => false), 'a document failed');
    assert.deepEqual(documents.map((document) => typeof document.record.pagesReadAt), documents.map(() => 'string'));
    for (const document of documents) assert.deepEqual(document.sentToOcr, oneToN(PAGES), 'a page was sent twice or never');
  };

  it('reads all five when every run shares one process: the reader never has more than the line lets through', async () => {
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: SLOW_PARSE_MS });

    const documents = await readAll(() => undefined);

    allRead(documents);
    assert.ok(seen.most <= READER_CONNECTIONS, `the reader had ${seen.most} connections at once`);
    assert.equal(seen.peerGone, 0, 'a connection was given up while it waited');
  });

  it('holds five runs that are each their own process at six together (#988)', async () => {
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: SLOW_PARSE_MS });

    // a line of its own for each document, as five processes would have; the places are shared
    const documents = await readAll(() => readerLine(READER_CONNECTIONS));

    allRead(documents);
    assert.ok(seen.most <= READER_CONNECTIONS, `the reader had ${seen.most} connections at once`);
    assert.equal(seen.peerGone, 0, 'a connection was given up while it waited');
  });

  it('reads all five when the shared places can’t be kept: reads past the eight wait at the reader’s door', async () => {
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: SLOW_PARSE_MS });

    const documents = await readAll(() => readerLine(READER_CONNECTIONS), { places: NO_SHARED_PLACES });

    allRead(documents);
    assert.ok(seen.most > REAL_LIMITS.connections, `only ${seen.most} connections at once: the reader was never full`);
    assert.equal(seen.mostHeld, REAL_LIMITS.connections);
    // the wait that failed four of the team’s five: over the old one second for a turn
    assert.ok(seen.longestWaitMs > 1_000, `the longest wait was ${seen.longestWaitMs} ms`);
    assert.equal(seen.peerGone, 0, 'a connection was given up while it waited');
  });

  // #988 (the five-file case, 17 Nov): one file's pages ran past the reader's own limit six times
  // and the file was failed, with the reader alive throughout.
  it('reads all five when every range runs past the reader’s limit twice first: none failed, no page sent twice', async () => {
    const SLOW_ASKS = 2;
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: 5, slowAsks: SLOW_ASKS, limitMs: 30 });

    // main's own three tries, without their waits; each document its own file and its own process
    const documents = await readAll(() => readerLine(READER_CONNECTIONS), {
      ownFor: (index) => ({
        retryDelaysMs: [0, 0, 0],
        readDocument: async () => ({ bytes: Buffer.from(`%PDF-1.7 synthetic ${index}`) }),
      }),
    });

    allRead(documents);
    // the first page alone; then each range of two once, and its two pages alone (#988)
    const slowADocument = SLOW_ASKS + 3 * (1 + 2 * SLOW_ASKS);
    assert.equal(seen.timeouts, DOCUMENTS * slowADocument);
    assert.ok(seen.most <= READER_CONNECTIONS, `the reader had ${seen.most} connections at once`);
  });

  it('reads all five to the end when one page of each never comes back in time: only that page is left out', async () => {
    const SLOW_PAGE = 4;
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: 5, limitMs: 30, neverPage: SLOW_PAGE });

    const documents = await readAll(() => readerLine(READER_CONNECTIONS), {
      ownFor: (index) => ({
        retryDelaysMs: [0, 0, 0],
        readDocument: async () => ({ bytes: Buffer.from(`%PDF-1.7 synthetic ${index}`) }),
      }),
    });

    for (const document of documents) {
      assert.equal(document.failed(), false);
      assert.equal(typeof document.record.pagesReadAt, 'string');
      assert.deepEqual(document.record.refusedPages, [String(SLOW_PAGE)]);
      assert.deepEqual(document.sentToOcr, oneToN(PAGES).filter((pageNumber) => pageNumber !== SLOW_PAGE));
    }
    // the range that holds it once, then the page alone at most three times
    assert.equal(seen.timeouts, DOCUMENTS * (1 + MAX_SLOW_ANSWERS));
    assert.ok(seen.most <= READER_CONNECTIONS, `the reader had ${seen.most} connections at once`);
  });

  it('tells the document it is waiting once the turn is slow to come, and not when it comes at once', async () => {
    const SLOW_PROOF_MS = 300;
    const NOTICE_MS = 100;
    await useReader({ ...REAL_LIMITS, parseMs: 0, proofAfterMs: SLOW_PROOF_MS });
    const request = { requestId: 'request-1', file: Buffer.from('%PDF-1.7 synthetic'), firstPage: 1, lastPage: 1 };
    let slow = 0;
    const turn = { waitMs: 5_000, onSlow: () => { slow += 1; } };

    await readPages({ ...request, turn }, { logger: QUIET, turnNoticeMs: NOTICE_MS });
    assert.equal(slow, 1);

    await readPages({ ...request, turn }, { logger: QUIET, turnNoticeMs: 2 * SLOW_PROOF_MS });
    assert.equal(slow, 1);
  });

  it('waits past one second for its turn when given the time, and not without', async () => {
    const SLOW_PROOF_MS = 1_300;
    await useReader({ ...REAL_LIMITS, parseMs: 0, proofAfterMs: SLOW_PROOF_MS });
    const request = { requestId: 'request-1', file: Buffer.from('%PDF-1.7 synthetic'), firstPage: 1, lastPage: 1 };

    await assert.rejects(readPages(request, { logger: QUIET }), (error: unknown) => error instanceof ReaderNotReachedError && error.how === 'waited');
    const result = await readPages({ ...request, turn: { waitMs: 5_000 } }, { logger: QUIET });
    assert.equal(result.pageCount, PAGES);
  });

  it('tells a reader that is not there from one with others ahead', async () => {
    const { path, stop } = await useReader({ ...REAL_LIMITS, parseMs: 0 });
    await stop();
    reader = undefined;
    process.env[READER_SOCKET_VARIABLE] = path;
    const request = { requestId: 'request-1', file: Buffer.from('%PDF-1.7 synthetic'), firstPage: 1, lastPage: 1 };

    await assert.rejects(
      readPages({ ...request, turn: { waitMs: 5_000 } }, { logger: QUIET }),
      (error: unknown) => error instanceof ReaderNotReachedError && error.how === 'closed',
    );
  });

  it('gives its place in the line back when no shared place came free, and never asks the reader', async () => {
    const { seen } = await useReader({ ...REAL_LIMITS, parseMs: 0 });
    const line = readerLine(1);
    const request = { requestId: 'request-1', file: Buffer.from('%PDF-1.7 synthetic'), firstPage: 1, lastPage: 1 };

    await assert.rejects(
      readPages({ ...request, turn: { waitMs: 5_000 } }, { logger: QUIET, line, places: { take: async () => undefined } }),
      (error: unknown) => error instanceof ReaderNotReachedError && error.how === 'waited',
    );

    assert.equal(seen.most, 0);
    assert.equal(await line.take(0), true);
  });

  it('holds the notice while the wait is in this process’s own line', async () => {
    await useReader({ ...REAL_LIMITS, parseMs: 0 });
    const line = readerLine(1);
    await line.take(0);
    const request = { requestId: 'request-1', file: Buffer.from('%PDF-1.7 synthetic'), firstPage: 1, lastPage: 1 };
    let slow = 0;

    const reading = readPages({ ...request, turn: { waitMs: 5_000, onSlow: () => { slow += 1; } } }, { logger: QUIET, line, turnNoticeMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(slow, 1);
    line.leave();
    assert.equal((await reading).pageCount, PAGES);

    // no place in the wait given: the reader was never asked
    await line.take(0);
    await assert.rejects(readPages({ ...request, turn: { waitMs: 0 } }, { logger: QUIET, line }), ReaderNotReachedError);
  });
});
