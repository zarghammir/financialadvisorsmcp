import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { INTAKE_LIMIT_DEFAULTS } from '../intake/intake-limits.ts';
import { type CreationFacts } from '../intake/may-process.ts';
import { OCR_PRICE_VARIABLE } from '../ocr/ocr-price.ts';
import {
  OCR_MODEL,
  OcrFailedError,
  type PageText,
  readPageText,
  REDACTION_LEAK_SUSPECTED,
} from '../ocr/read-page-text.ts';
import { type Claim, type DocumentFields, PAGE_STORE_SENTENCES, pageLabel } from '../pages/store-pages.ts';
import { fakeSpendClient } from '../sin-gate/fake-spend-client.ts';
import {
  type Network,
  type ReadPagesRequest,
  type ReadPagesResult,
  readPages,
  type ShownPage,
  SinGateRefusedError,
} from '../sin-gate/gate.ts';
import { redactPage } from '../sin-gate/redact.ts';
import { digitPicture } from '../sin-gate/refusal-reason.ts';
import { FILER_PAGE_NOT_SEEN, SEVERAL_FILERS } from '../sin-fingerprint/filer-fingerprint.ts';
import { readSealedFingerprint, sealFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { createSpendLedger, MONTHLY_CAP_VARIABLE, SPEND, WaitingForBudgetError } from '../sin-gate/spend.ts';
import {
  type ContinueReadingDependencies,
  continueReading,
  OCR_RUN_DEADLINE_MS,
  MAX_CONTINUED_RUNS,
  OCR_TIME_LIMIT_MS,
  ocrSendLimitMs,
  type PageWordsFile,
  READ_SENTENCES,
  READER_NOT_CONFIGURED,
  pageShowsSin,
  pageWordsLabel,
  readDocument,
  type ReadDocumentDependencies,
  RANGE_START_LIMIT_MS,
  resumeReading,
  type ResumeReadingDependencies,
  type StoredPages,
  WAITING_FOR_BUDGET,
} from './read-document.ts';

// Synthetic only. A made-up key: a scripted network is not a replay, so the transport wants one.
process.env.MISTRAL_API_KEY = 'synthetic-test-key';

const LEDGER = fakeSpendClient();
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => LEDGER.client }).reserve);

const CREATION: CreationFacts = { senderMemberId: 'member-1', checkedAt: '2026-11-11T12:00:01.000Z' };
const SAMPLE_SIN = '046 454 286';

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
    words: [
      { text: 'Statement', line: 'l1', boxX: 0.05, boxY: 0.0667, boxWidth: 0.45, boxHeight: 0.2 },
      { text: '***-***-***', line: 'l2', boxX: 0.05, boxY: 0.4, boxWidth: 0.5, boxHeight: 0.2 },
    ],
  };
};

const textOf = (page: ShownPage): PageText => ({
  pageNumber: page.pageNumber,
  text: `text of page ${page.pageNumber}`,
  blocks: [{ kind: 'text', text: 'Statement', box: null }],
  flags: [],
  pagesBilled: 1,
});

const harness = ({
  pageCount,
  accepted = true,
  readerConfigured = true,
  readPageText: read,
  failWordsUpload = false,
  now,
  claim = 'claimed',
  page = clearedPage,
  sealKey,
}: {
  page?: (pageNumber: number) => ShownPage;
  sealKey?: string;
  pageCount: number;
  accepted?: boolean;
  readerConfigured?: boolean;
  readPageText?: ReadDocumentDependencies['readPageText'];
  failWordsUpload?: boolean;
  now?: () => number;
  claim?: Claim;
}) => {
  const steps: string[] = [];
  const updates: DocumentFields[] = [];
  const wordsFiles = new Map<string, string>();
  const lines: string[] = [];
  const dependencies: ReadDocumentDependencies = {
    readerConfigured: () => readerConfigured,
    retryDelaysMs: [],
    checkDocument: async () => {
      steps.push('check');
      return { accepted };
    },
    claimDocument: async () => {
      steps.push('claim');
      return claim;
    },
    readDocument: async () => ({ bytes: Buffer.from('%PDF-1.7 synthetic') }),
    updateDocument: async (_documentId, fields) => {
      updates.push(fields);
    },
    uploadPage: async (_png, fileName) => {
      steps.push(`store ${fileName}`);
      return { fileId: `file-${fileName}` };
    },
    uploadPageWords: async (json, fileName) => {
      if (failWordsUpload) throw new Error('upload refused');
      steps.push(`words ${fileName}`);
      wordsFiles.set(fileName, Buffer.from(json).toString('utf8'));
      return { fileId: `file-${fileName}` };
    },
    readPages: async (request: ReadPagesRequest): Promise<ReadPagesResult> => {
      steps.push(`reader ${request.firstPage}-${request.lastPage}`);
      const pages: ShownPage[] = [];
      for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) {
        pages.push(page(pageNumber));
      }
      return { pageCount, pages, refusedPages: [] };
    },
    readPageText:
      read ??
      (async (page) => {
        steps.push(`ocr ${page.pageNumber}`);
        return textOf(page);
      }),
    logger: { info: (line) => lines.push(line) },
    now,
    readSealKey: () => sealKey,
  };
  return { steps, updates, wordsFiles, lines, dependencies };
};

const ocrFields = (updates: DocumentFields[]): DocumentFields => updates[updates.length - 1];

// the last value written for one field: the job writes its page fields after every page
const latest = <TKey extends keyof DocumentFields>(updates: DocumentFields[], key: TKey): DocumentFields[TKey] =>
  [...updates].reverse().find((fields) => fields[key] !== undefined)?.[key];

const statusOf = (updates: DocumentFields[]) => latest(updates, 'status');

const imageLabels = (updates: DocumentFields[]) => latest(updates, 'pageImages')?.map((file) => file.label);

describe('the reading job', () => {
  it('checks, reads through the gate, stores, then OCRs every shown page in order (D10)', async () => {
    const { steps, updates, dependencies } = harness({ pageCount: 3, now: () => Date.parse('2026-11-11T12:00:05.000Z') });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(steps, [
      'check',
      'claim',
      'reader 1-1',
      'store page-0001.png',
      'ocr 1',
      'words page-0001-words.json',
      'reader 2-3',
      'store page-0002.png',
      'store page-0003.png',
      'ocr 2',
      'words page-0002-words.json',
      'ocr 3',
      'words page-0003-words.json',
    ]);
    // the last write marks the pages read, which starts the extraction step (#523)
    assert.deepEqual(ocrFields(updates), { pagesReadAt: '2026-11-11T12:00:05.000Z' });
    assert.deepEqual(updates[updates.length - 2], {
      pageImages: [1, 2, 3].map((pageNumber) => ({ fileId: `file-page-000${pageNumber}.png`, label: `page-000${pageNumber}.png` })),
      refusedPages: [],
      pageWords: [1, 2, 3].map((pageNumber) => ({
        fileId: `file-page-000${pageNumber}-words.json`,
        label: `page-000${pageNumber}-words.json`,
      })),
      ocrFailedPages: [],
    });
    // after every page, so a run cut off keeps what it paid for (N3)
    assert.deepEqual(
      updates.filter((fields) => fields.pageWords !== undefined).map((fields) => fields.pageWords?.length),
      [1, 2, 3],
    );
    // READY is the extraction step's; a good run leaves PROCESSING (ruling 26)
    assert.equal(statusOf(updates), undefined);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 3,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 0,
      waitingForBudget: false,
      paused: false,
    });
  });

  it('keeps each page’s number, its shown words with their boxes, and a null confidence', async () => {
    const { wordsFiles, dependencies } = harness({ pageCount: 1 });

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    const file = JSON.parse(wordsFiles.get('page-0001-words.json') ?? '{}') as PageWordsFile;
    assert.deepEqual(file, {
      pageNumber: 1,
      words: clearedPage(1).words.map((word) => ({ ...word, confidence: null })),
      text: 'text of page 1',
      blocks: [{ kind: 'text', text: 'Statement', box: null }],
      flags: [],
    });
  });

  // #714 (CR-2 K12): the sorter and the extract step read the mark from this file alone
  it('keeps the reader’s hidden mark on each word it saves', async () => {
    const { wordsFiles, dependencies } = harness({ pageCount: 1 });
    const read = dependencies.readPages;
    dependencies.readPages = async (request) => {
      const result = await read(request);
      const marked = (page: ShownPage): ShownPage => ({ ...page, words: page.words.map((word, index) => ({ ...word, hidden: index === 0 })) });
      return { ...result, pages: result.pages.map(marked) };
    };

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    const file = JSON.parse(wordsFiles.get('page-0001-words.json') ?? '{}') as PageWordsFile;
    assert.deepEqual(
      file.words.map((word) => [word.text, word.hidden]),
      [
        ['Statement', true],
        ['***-***-***', false],
      ],
    );
  });

  it('fails a page closed when its answer still holds a SIN, and reads the next', async () => {
    const { wordsFiles, updates, lines, dependencies } = harness({
      pageCount: 2,
      readPageText: async (page) => (page.pageNumber === 1 ? { ...textOf(page), text: `SIN ${SAMPLE_SIN}` } : textOf(page)),
    });

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual([...wordsFiles.keys()], ['page-0002-words.json']);
    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['1']);
    assert.deepEqual(latest(updates, 'refusedPages'), ['1']);
    assert.deepEqual(imageLabels(updates), ['page-0002.png']);
    assert.equal(lines.join('\n').includes('046'), false);
  });

  // CR-1's B1 probe on #636: the real readPageText over a fake Mistral whose page text is clean
  // but whose two blocks hold one SIN between them; each block alone passes.
  it('finds a SIN split over two blocks and keeps nothing of that page', async () => {
    const provider: Network = async () => ({
      status: 200,
      text: async () =>
        JSON.stringify({
          pages: [
            {
              index: 0,
              markdown: 'Statement of account',
              dimensions: { width: 40, height: 30 },
              blocks: [
                { type: 'text', content: 'Social insurance number 046 454' },
                { type: 'text', content: '286' },
              ],
            },
          ],
          model: OCR_MODEL,
          usage_info: { pages_processed: 1 },
        }),
    });
    const { wordsFiles, updates, dependencies } = harness({
      pageCount: 1,
      readPageText: (page, requestId) =>
        readPageText(page, requestId, {
          network: provider,
          environment: { [OCR_PRICE_VARIABLE]: '0.002' },
          logger: { info: () => undefined },
        }),
    });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.equal(wordsFiles.size, 0);
    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['1']);
    assert.deepEqual(latest(updates, 'refusedPages'), ['1']);
    assert.deepEqual(imageLabels(updates), []);
    assert.deepEqual(ocrFields(updates), { status: 'FAILED', failureReason: READ_SENTENCES.noPageRead });
    assert.equal('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.withdrawn, 1);
  });

  it('withdraws the picture of a page Mistral read a SIN on, and refuses the page', async () => {
    const { wordsFiles, updates, dependencies } = harness({
      pageCount: 3,
      readPageText: async (page) =>
        page.pageNumber === 2 ? { ...textOf(page), flags: [REDACTION_LEAK_SUSPECTED] } : textOf(page),
    });

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(imageLabels(updates), ['page-0001.png', 'page-0003.png']);
    assert.deepEqual(latest(updates, 'refusedPages'), ['2']);
    assert.deepEqual(latest(updates, 'ocrFailedPages'), []);
    assert.deepEqual([...wordsFiles.keys()], ['page-0001-words.json', 'page-0003-words.json']);
    assert.equal(statusOf(updates), undefined);
  });

  // #977: why each refused page was refused, kept beside the page list; never a digit of the run
  describe('the reasons kept for a refused page (#977)', () => {
    const STORED_REASON = /^[1-9][0-9]{0,3} (reader|gate|answer|page) [a-z_]{1,60}( [da_|./]{1,80})?$/;

    it('keeps which view of the page held the run, and a picture of it', async () => {
      const { updates, dependencies } = harness({
        pageCount: 2,
        readPageText: async (page) => (page.pageNumber === 1 ? { ...textOf(page), text: `SIN ${SAMPLE_SIN}` } : textOf(page)),
      });

      await readDocument('document-1', 'request-one', CREATION, dependencies);

      assert.deepEqual(latest(updates, 'refusedPageReasons'), [`1 page page_text ${digitPicture(SAMPLE_SIN)}`]);
    });

    it('keeps what the answer’s own masking found on a page refused for that alone', async () => {
      const { updates, dependencies } = harness({
        pageCount: 3,
        readPageText: async (page) =>
          page.pageNumber === 2
            ? { ...textOf(page), flags: [REDACTION_LEAK_SUSPECTED], refusalCauses: [{ code: 'comb_in_table_block', shape: 'd_d_d_d_d_d_d_d_d' }] }
            : textOf(page),
      });

      await readDocument('document-1', 'request-one', CREATION, dependencies);

      assert.deepEqual(latest(updates, 'refusedPages'), ['2']);
      assert.deepEqual(latest(updates, 'refusedPageReasons'), ['2 answer comb_in_table_block d_d_d_d_d_d_d_d_d']);
    });

    it('keeps the reader’s and the gate’s reasons for a page they refused', async () => {
      const { updates, dependencies } = harness({ pageCount: 3 });
      const read = dependencies.readPages;
      dependencies.readPages = async (request) => {
        const result = await read(request);
        if (request.firstPage > 2 || request.lastPage < 2) return result;
        return {
          ...result,
          pages: result.pages.filter((page) => page.pageNumber !== 2),
          refusedPages: [2],
          refusals: [{ pageNumber: 2, stage: 'gate', code: 'a_page_with_no_words', shape: '' }],
        };
      };

      await readDocument('document-1', 'request-one', CREATION, dependencies);

      assert.deepEqual(latest(updates, 'refusedPages'), ['2']);
      assert.deepEqual(latest(updates, 'refusedPageReasons'), ['2 gate a_page_with_no_words']);
    });

    it('never stores a reason off its alphabet, and at most a few for one page', async () => {
      const causes = [
        { code: 'comb_in_page_text', shape: SAMPLE_SIN },
        { code: `code_${SAMPLE_SIN}`, shape: 'ddd' },
        ...Array.from({ length: 9 }, (_, index) => ({ code: `rule_${'abcdefghi'[index]}`, shape: 'ddd_ddd_ddd' })),
      ];
      const { updates, dependencies } = harness({
        pageCount: 1,
        readPageText: async (page) => ({ ...textOf(page), flags: [REDACTION_LEAK_SUSPECTED], refusalCauses: causes }),
      });

      await readDocument('document-1', 'request-one', CREATION, dependencies);

      const reasons = latest(updates, 'refusedPageReasons') ?? [];
      assert.equal(reasons.length, 6);
      for (const reason of reasons) assert.match(reason, STORED_REASON);
      assert.equal(JSON.stringify(updates).includes(SAMPLE_SIN), false);
    });

    it('writes no reasons for a run that refused no page', async () => {
      const { updates, dependencies } = harness({ pageCount: 3 });

      await readDocument('document-1', 'request-one', CREATION, dependencies);

      assert.equal(updates.some((fields) => 'refusedPageReasons' in fields), false);
    });
  });

  it('starts no page after the time limit, keeps what it read, and pauses rather than fails (#788)', async () => {
    let clock = 0;
    const { updates, dependencies } = harness({
      pageCount: 4,
      now: () => clock,
      readPageText: async (page) => {
        clock += OCR_TIME_LIMIT_MS / 2.4;
        return textOf(page);
      },
    });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(
      latest(updates, 'pageWords')?.map((file) => file.label),
      ['page-0001-words.json', 'page-0002-words.json', 'page-0003-words.json'],
    );
    // its own write, last: the update that starts the next run
    assert.deepEqual(ocrFields(updates), { readingPausedAt: new Date(clock).toISOString() });
    assert.equal(statusOf(updates), undefined, 'a long document is never failed for its length');
    assert.equal(latest(updates, 'pagesReadAt'), undefined);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 3,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 1,
      waitingForBudget: false,
      paused: true,
    });
  });

  it('sends Claude pages only while each can still wait its full 180 s before the deadline', () => {
    assert.equal(ocrSendLimitMs({}), OCR_TIME_LIMIT_MS);
    assert.equal(ocrSendLimitMs({ WEALFLOW_MODEL_PROVIDER: 'claude-local' }), 100_000);
    assert.equal(ocrSendLimitMs({ WEALFLOW_MODEL_PROVIDER: 'claude-local' }) + 180_000, OCR_RUN_DEADLINE_MS);
  });

  it('starts no page after its send limit, and the pages left go on in the next run', async () => {
    let clock = 0;
    const { updates, dependencies } = harness({
      pageCount: 4,
      now: () => clock,
      readPageText: async (page) => {
        clock += 40_000;
        return textOf(page);
      },
    });
    dependencies.ocrSendLimitMs = 100_000;

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(
      latest(updates, 'pageWords')?.map((file) => file.label),
      ['page-0001-words.json', 'page-0002-words.json', 'page-0003-words.json'],
    );
    assert.equal(statusOf(updates), undefined);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 3,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 1,
      waitingForBudget: false,
      paused: true,
    });
  });

  it('gives each page’s OCR the run’s deadline; a page cut off there fails and the run moves on (#638)', async () => {
    const clock = 50_000;
    const deadlines: Array<number | undefined> = [];
    const { updates, dependencies } = harness({
      pageCount: 2,
      now: () => clock,
      readPageText: async (page, _requestId, options) => {
        deadlines.push(options?.deadlineAt);
        if (page.pageNumber === 1) throw new OcrFailedError('timed out');
        return textOf(page);
      },
    });

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(deadlines, [clock + OCR_RUN_DEADLINE_MS, clock + OCR_RUN_DEADLINE_MS]);
    // Twenty stops a run at 300 s: the last page starts by the time limit and ends by the deadline,
    // with time left after it to save the pages and set the status
    assert.ok(OCR_RUN_DEADLINE_MS - OCR_TIME_LIMIT_MS >= 30_000);
    assert.ok(OCR_RUN_DEADLINE_MS <= 285_000);
    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['1']);
    assert.equal(typeof latest(updates, 'pagesReadAt'), 'string');
  });

  it('fails the document when no page could be read', async () => {
    const { updates, dependencies } = harness({
      pageCount: 2,
      readPageText: async () => {
        throw new OcrFailedError('status 503');
      },
    });

    await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['1', '2']);
    assert.deepEqual(ocrFields(updates), { status: 'FAILED', failureReason: 'Pages couldn’t be read.' });
  });

  it('sends nothing to OCR when the intake check refuses the document', async () => {
    const { steps, dependencies } = harness({ pageCount: 2, accepted: false });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(steps, ['check']);
    assert.equal('ocr' in outcome && outcome.ocr, 'not_run');
  });

  it('leaves the document alone when no reader is set up, and logs no id', async () => {
    const { steps, updates, lines, dependencies } = harness({ pageCount: 2, readerConfigured: false });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(outcome, { skipped: READER_NOT_CONFIGURED });
    assert.deepEqual(steps, []);
    assert.deepEqual(updates, []);
    assert.deepEqual(lines, [JSON.stringify({ event: 'read_document', outcome: READER_NOT_CONFIGURED })]);
  });

  it('marks a page the provider keeps failing as ocr failed and reads the next', async () => {
    const { updates, dependencies } = harness({
      pageCount: 3,
      readPageText: async (page) => {
        if (page.pageNumber === 2) throw new OcrFailedError('status 503');
        return textOf(page);
      },
    });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['2']);
    assert.deepEqual(
      latest(updates, 'pageWords')?.map((file) => file.label),
      ['page-0001-words.json', 'page-0003-words.json'],
    );
    assert.equal(statusOf(updates), undefined);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 2,
      failed: 1,
      refused: 0,
      withdrawn: 0,
      unread: 0,
      waitingForBudget: false,
      paused: false,
    });
  });

  it('counts a page the gate refuses as unread, apart from a failed one', async () => {
    const { updates, dependencies } = harness({
      pageCount: 2,
      readPageText: async (page) => {
        if (page.pageNumber === 1) throw new SinGateRefusedError('a live call with no MISTRAL_API_KEY set');
        return textOf(page);
      },
    });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(latest(updates, 'ocrFailedPages'), ['1']);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 1,
      failed: 0,
      refused: 1,
      withdrawn: 0,
      unread: 0,
      waitingForBudget: false,
      paused: false,
    });
  });

  it('stops at the cap: no later page is sent, the document waits for budget, read pages stay', async () => {
    const asked: number[] = [];
    const { updates, lines, dependencies } = harness({
      pageCount: 4,
      readPageText: async (page) => {
        asked.push(page.pageNumber);
        if (page.pageNumber === 2) throw new WaitingForBudgetError('the monthly cap of $20 is reached');
        return textOf(page);
      },
    });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.deepEqual(asked, [1, 2]);
    assert.deepEqual(ocrFields(updates), { status: WAITING_FOR_BUDGET });
    assert.equal(latest(updates, 'pagesReadAt'), undefined, 'a run waiting for budget does not start extraction');
    assert.deepEqual(latest(updates, 'pageWords'), [{ fileId: 'file-page-0001-words.json', label: 'page-0001-words.json' }]);
    assert.equal(imageLabels(updates)?.length, 4);
    assert.equal(updates.some((fields) => fields.status === 'FAILED'), false);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 1,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 3,
      waitingForBudget: true,
      paused: false,
    });
    assert.match(lines.join('\n'), /"outcome":"waiting_for_budget"/);
  });

  it('fails the document when a words file cannot be saved', async () => {
    const { updates, dependencies } = harness({ pageCount: 1, failWordsUpload: true });

    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);

    assert.equal('ocr' in outcome && outcome.ocr, 'not_saved');
    assert.deepEqual(ocrFields(updates), { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.page_not_saved });
  });

  it('logs the class of a refused words upload, never its message', async () => {
    const { lines, dependencies } = harness({ pageCount: 1 });
    dependencies.uploadPageWords = async () => {
      throw new TypeError('synthetic upload refusal 4242');
    };

    await readDocument('document-1', 'request-one', CREATION, dependencies);
    const log = lines.join('\n');
    assert.match(log, /"outcome":"upload_failed","pageNumber":1,"errorClass":"TypeError"/);
    assert.doesNotMatch(log, /synthetic upload refusal|4242/);
  });

  it('throws what it cannot name, and fails the document rather than leave it processing', async () => {
    const { updates, wordsFiles, dependencies } = harness({
      pageCount: 1,
      readPageText: async () => {
        throw new TypeError('unexpected');
      },
    });

    await assert.rejects(readDocument('document-1', 'request-one', CREATION, dependencies), TypeError);
    assert.equal(wordsFiles.size, 0);
    assert.deepEqual(ocrFields(updates), { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.job_failed });
  });
});

// The issue's "How to verify", keyless: three synthetic one-page files, a fake provider behind the
// real gate and transport, the real ledger over a fake store, and a cap that holds two pages.
describe('three synthetic files under a low cap', () => {
  let savedCap: string | undefined;

  beforeEach(() => {
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    // two pages settle at Mistral's list price a page, 0.004, and leave too little for a third
    process.env[MONTHLY_CAP_VARIABLE] = '0.01';
    // a fresh month: other tests in this file settle spend on the same ledger
    LEDGER.entries.splice(0);
  });

  afterEach(() => {
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  it('reads the first two, then the next job stops before sending and waits for budget', async () => {
    const sent: string[] = [];
    const waits: number[] = [];
    let answered = 0;
    const provider: Network = async (url) => {
      sent.push(url);
      answered += 1;
      // the first answer is busy once: backoff, then the retry is read
      if (answered === 1) return { status: 429, text: async () => '{}' };
      return {
        status: 200,
        text: async () =>
          JSON.stringify({
            pages: [{ index: 0, markdown: 'Synthetic slip', dimensions: { width: 40, height: 30 }, blocks: [] }],
            model: OCR_MODEL,
            usage_info: { pages_processed: 1 },
          }),
      };
    };
    const ocr: ReadDocumentDependencies['readPageText'] = (page, requestId) =>
      readPageText(page, requestId, {
        network: provider,
        environment: { [OCR_PRICE_VARIABLE]: '0.004' },
        logger: { info: () => undefined },
        wait: async (milliseconds) => {
          waits.push(milliseconds);
        },
      });

    const outcomes = [];
    const finalFields: DocumentFields[] = [];
    for (const name of ['synthetic-one', 'synthetic-two', 'synthetic-three']) {
      const { updates, dependencies } = harness({ pageCount: 1, readPageText: ocr });
      const outcome = await readDocument(name, `request-${name}`, CREATION, dependencies);
      outcomes.push('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.read);
      finalFields.push({ status: statusOf(updates) });
    }

    assert.deepEqual(outcomes, [1, 1, 0]);
    assert.deepEqual(
      finalFields.map((fields) => fields.status),
      [undefined, undefined, WAITING_FOR_BUDGET],
    );
    assert.equal(sent.length, 3, 'the 429, its retry, the second file; nothing for the third');
    assert.deepEqual(waits, [1_000]);
    assert.equal(LEDGER.entries.filter((entry) => entry.status === 'SETTLED').length, 2);
    assert.equal(LEDGER.entries.filter((entry) => entry.status === 'RESERVED').length, 0);
  });
});

// #571: a run Twenty stopped at 300 s may have paid for pages; a later run that takes its claim
// sends nothing, so the month's ledger (#552) is charged once. The real gate, transport and ledger.
describe('a document taken from a run stopped mid-read', () => {
  const sent: string[] = [];
  const provider: Network = async (url) => {
    sent.push(url);
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          pages: [{ index: 0, markdown: 'Synthetic slip', dimensions: { width: 40, height: 30 }, blocks: [] }],
          model: OCR_MODEL,
          usage_info: { pages_processed: 1 },
        }),
    };
  };
  const ocr: ReadDocumentDependencies['readPageText'] = (page, requestId) =>
    readPageText(page, requestId, {
      network: provider,
      environment: { [OCR_PRICE_VARIABLE]: '0.002' },
      logger: { info: () => undefined },
      wait: async () => undefined,
    });
  const charged = () => LEDGER.entries.filter((entry) => entry.releasedAt === undefined).length;

  beforeEach(() => {
    sent.splice(0);
    LEDGER.entries.splice(0);
  });

  const firstRunPaysForTwoPages = async () => {
    const { dependencies } = harness({ pageCount: 2, readPageText: ocr });
    await readDocument('document-1', 'request-first', CREATION, dependencies);
    assert.equal(charged(), 2);
    assert.equal(sent.length, 2);
  };

  it('is failed, and nothing is read, sent or charged again', async () => {
    await firstRunPaysForTwoPages();
    const { steps, updates, dependencies } = harness({ pageCount: 2, readPageText: ocr, claim: 'reclaimed' });

    const outcome = await readDocument('document-1', 'request-later', CREATION, dependencies);

    assert.deepEqual(outcome, { store: { failed: 'run_stopped' }, ocr: 'not_run' });
    assert.deepEqual(steps, ['check', 'claim']);
    assert.deepEqual(updates, [{ status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped }]);
    assert.equal(sent.length, 2);
    assert.equal(charged(), 2);
  });

  // the control: a later run that read again would be charged again, and this ledger shows it
  it('control: a second run that reads again is charged twice', async () => {
    await firstRunPaysForTwoPages();
    const { dependencies } = harness({ pageCount: 2, readPageText: ocr, claim: 'claimed' });

    await readDocument('document-1', 'request-later', CREATION, dependencies);

    assert.equal(sent.length, 4);
    assert.equal(charged(), 4);
  });
});

describe('pageShowsSin reads in reading order, not stored order (#657)', () => {
  const word = (text: string, line: string, boxX: number, boxY: number) => ({
    text,
    line,
    boxX,
    boxY,
    boxWidth: 0.05,
    boxHeight: 0.02,
  });
  const page = (words: ShownPage['words']): ShownPage => ({
    pageNumber: 1,
    dataUrl: 'data:image/png;base64,AA==',
    widthPx: 40,
    heightPx: 30,
    words,
  });
  const text = { pageNumber: 1, text: 'Statement of account', blocks: [], flags: [], pagesBilled: 1 };

  it('catches a SIN split over two lines when the bottom line is stored first', () => {
    // the synthetic SIN 046 454 286: its first six digits on the top line, the last three below
    const bottomFirst = page([
      word('286', 'line-2', 0.1, 0.3),
      word('046', 'line-1', 0.1, 0.1),
      word('454', 'line-1', 0.2, 0.1),
    ]);
    assert.equal(pageShowsSin(bottomFirst, text), true);
  });

  it('still catches a SIN that only the stored order joins (a two-column page)', () => {
    // words stored column by column; a word of the right column sorts between the SIN pieces
    const columns = page([
      word('046', 'L1', 0.1, 0.1),
      word('454', 'L1', 0.2, 0.1),
      word('286', 'L2', 0.1, 0.2),
      word('Balance', 'R1', 0.6, 0.15),
      word('Fees', 'R2', 0.6, 0.16),
    ]);
    assert.equal(pageShowsSin(columns, text), true);
  });

  // #638 N7: measured, kept. The masked words already hide a SIN within three lines; only this
  // join sees a comb spread wider, so dropping it would let this page through.
  it('refuses a comb whose pieces stand more than three lines apart', () => {
    const pieces = ['04', '64', '54', '28', '6'];
    const spread = page(pieces.map((digits, index) => word(digits, `line-${index}`, 0.1, 0.1 * (index + 1))));
    assert.equal(pageShowsSin(spread, text), true);
  });

  it('still passes a page with no SIN in either order', () => {
    const plain = page([word('Total', 'line-2', 0.1, 0.3), word('Statement', 'line-1', 0.1, 0.1)]);
    assert.equal(pageShowsSin(plain, text), false);
  });
});

// #635: the cap stops a read part way; once the month has room, the read resumes at its first page no
// run has sent. The real gate, transport and ledger, over a scripted network: no page is charged twice.
describe('a read the cap stopped, resumed (#635)', () => {
  let savedCap: string | undefined;
  const sent: string[] = [];
  const provider: Network = async (url) => {
    sent.push(url);
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          pages: [{ index: 0, markdown: 'Synthetic slip', dimensions: { width: 40, height: 30 }, blocks: [] }],
          model: OCR_MODEL,
          usage_info: { pages_processed: 1 },
        }),
    };
  };
  const asked: number[] = [];
  const ocr: ReadDocumentDependencies['readPageText'] = (page, requestId) => {
    asked.push(page.pageNumber);
    return readPageText(page, requestId, {
      network: provider,
      environment: { [OCR_PRICE_VARIABLE]: '0.004' },
      logger: { info: () => undefined },
      wait: async () => undefined,
    });
  };
  const charged = () => LEDGER.entries.filter((entry) => entry.status === 'SETTLED').length;

  beforeEach(() => {
    savedCap = process.env[MONTHLY_CAP_VARIABLE];
    // two pages settle at 0.004 each and leave too little for a third
    process.env[MONTHLY_CAP_VARIABLE] = '0.01';
    LEDGER.entries.splice(0);
    sent.splice(0);
    asked.splice(0);
  });

  afterEach(() => {
    if (savedCap === undefined) delete process.env[MONTHLY_CAP_VARIABLE];
    else process.env[MONTHLY_CAP_VARIABLE] = savedCap;
  });

  // the first run: four pages, two read, then the cap; what it leaves stored is what a resume reads back
  const firstRunStopsAtTheCap = async (): Promise<StoredPages> => {
    const { updates, dependencies } = harness({ pageCount: 4, readPageText: ocr });
    await readDocument('document-1', 'request-first', CREATION, dependencies);
    assert.equal(statusOf(updates), WAITING_FOR_BUDGET);
    assert.deepEqual(asked, [1, 2, 3]);
    assert.equal(sent.length, 2);
    assert.equal(charged(), 2);
    asked.splice(0);
    return {
      pageCount: latest(updates, 'pageCount') ?? null,
      pageImages: latest(updates, 'pageImages') ?? [],
      refusedPages: latest(updates, 'refusedPages') ?? [],
      pageWords: latest(updates, 'pageWords') ?? [],
      ocrFailedPages: latest(updates, 'ocrFailedPages') ?? [],
    };
  };

  const resumeHarness = (stored: StoredPages, claimed = true) => {
    const { steps, updates, dependencies } = harness({ pageCount: stored.pageCount ?? 0, readPageText: ocr });
    const resume: ResumeReadingDependencies = {
      ...dependencies,
      claimWaitingRead: async () => {
        steps.push('claim waiting');
        return claimed;
      },
      readStoredPages: async () => stored,
    };
    return { steps, updates, resume };
  };

  it('sends only the pages no run sent, keeps the first run’s words, and starts the values step', async () => {
    const stored = await firstRunStopsAtTheCap();
    process.env[MONTHLY_CAP_VARIABLE] = '1';
    const { steps, updates, resume } = resumeHarness(stored);

    const outcome = await resumeReading('document-1', 'request-resumed', resume);

    assert.deepEqual(asked, [3, 4]);
    assert.equal(sent.length, 4, 'each of the four pages went out once');
    assert.equal(charged(), 4, 'each of the four pages is charged once');
    // the reader again for the unsent pages only, and no picture stored again
    assert.deepEqual(steps, [
      'claim waiting',
      'reader 3-4',
      'words page-0003-words.json',
      'words page-0004-words.json',
    ]);
    assert.deepEqual(
      latest(updates, 'pageWords')?.map((file) => file.label),
      ['page-0001-words.json', 'page-0002-words.json', 'page-0003-words.json', 'page-0004-words.json'],
    );
    assert.deepEqual(latest(updates, 'pageImages'), stored.pageImages);
    assert.equal(typeof latest(updates, 'pagesReadAt'), 'string');
    assert.equal(updates.some((fields) => fields.status !== undefined), false);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read: 2,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 0,
      waitingForBudget: false,
      paused: false,
    });
  });

  it('waits again at the cap, in its place, with what it read kept', async () => {
    const stored = await firstRunStopsAtTheCap();
    // room for one more page only
    process.env[MONTHLY_CAP_VARIABLE] = '0.013';
    const { updates, resume } = resumeHarness(stored);

    await resumeReading('document-1', 'request-resumed', resume);

    assert.deepEqual(asked, [3, 4]);
    assert.equal(charged(), 3);
    assert.equal(statusOf(updates), WAITING_FOR_BUDGET);
    assert.equal(latest(updates, 'pagesReadAt'), undefined);
    assert.equal(latest(updates, 'pageWords')?.length, 3);
  });

  it('reads and sends nothing when another run took it first', async () => {
    const stored = await firstRunStopsAtTheCap();
    process.env[MONTHLY_CAP_VARIABLE] = '1';
    const { steps, updates, resume } = resumeHarness(stored, false);

    assert.deepEqual(await resumeReading('document-1', 'request-resumed', resume), { skipped: 'not_claimed' });

    assert.deepEqual(steps, ['claim waiting']);
    assert.deepEqual(updates, []);
    assert.equal(charged(), 2);
  });

  // the control: a resume that ignored the stored words would send the read pages again, and this ledger shows it
  it('control: a resume that starts again from page one is charged twice for the read pages', async () => {
    const stored = await firstRunStopsAtTheCap();
    process.env[MONTHLY_CAP_VARIABLE] = '1';
    const { resume } = resumeHarness({ ...stored, pageWords: [] });

    await resumeReading('document-1', 'request-resumed', resume);

    assert.deepEqual(asked, [1, 2, 3, 4]);
    assert.equal(sent.length, 6);
    assert.equal(charged(), 6);
  });
});

describe('a resumed read, page by page (#635)', () => {
  const stored = (fields: Partial<StoredPages>): StoredPages => ({
    pageCount: 5,
    pageImages: [1, 2, 3, 5].map((pageNumber) => ({
      fileId: `file-${pageLabel(pageNumber)}`,
      label: pageLabel(pageNumber),
    })),
    // page 4 the gate refused at the start; pages 3 and 5 no run has sent
    refusedPages: ['4'],
    pageWords: [{ fileId: 'file-page-0001-words.json', label: 'page-0001-words.json' }],
    // page 2 failed its OCR: sent once, never again
    ocrFailedPages: ['2'],
    ...fields,
  });

  const resumeWith = (fields: Partial<StoredPages>, readPages?: ReadDocumentDependencies['readPages']) => {
    const { steps, updates, dependencies } = harness({ pageCount: 5 });
    const resume: ResumeReadingDependencies = {
      ...dependencies,
      ...(readPages === undefined ? {} : { readPages }),
      claimWaitingRead: async () => true,
      readStoredPages: async () => stored(fields),
    };
    return { steps, updates, resume };
  };

  it('never sends a page with words, a failed page, a withdrawn page or a refused one', async () => {
    const withdrawn = stored({}).pageImages.filter((file) => file.label !== pageLabel(3));
    const { steps, resume } = resumeWith({ pageImages: withdrawn, ocrFailedPages: ['2', '3'] });

    await resumeReading('document-1', 'request-resumed', resume);

    assert.deepEqual(steps, ['reader 5-5', 'ocr 5', 'words page-0005-words.json']);
  });

  it('pauses at the time limit with pages left, and fails nothing (#788)', async () => {
    let clock = 0;
    const { updates, dependencies } = harness({ pageCount: 5, now: () => clock });
    const resume: ResumeReadingDependencies = {
      ...dependencies,
      claimWaitingRead: async () => true,
      readStoredPages: async () => stored({ ocrFailedPages: [] }),
      readPageText: async (page) => {
        clock += OCR_TIME_LIMIT_MS;
        return textOf(page);
      },
    };

    await resumeReading('document-1', 'request-resumed', resume);

    // page 2 went out, then the limit: pages 3 and 5 wait for the next run
    assert.deepEqual(
      latest(updates, 'pageWords')?.map((file) => file.label),
      ['page-0001-words.json', 'page-0002-words.json'],
    );
    assert.deepEqual(ocrFields(updates), { readingPausedAt: new Date(clock).toISOString() });
    assert.equal(statusOf(updates), undefined);
  });

  it('fails the document, sending nothing, when the reader now refuses a page it showed before', async () => {
    const { steps, updates, resume } = resumeWith({ ocrFailedPages: ['2', '3'] }, async (request) => {
      steps.push(`reader ${request.firstPage}-${request.lastPage}`);
      return { pageCount: 5, pages: [], refusedPages: [5] };
    });

    assert.deepEqual(await resumeReading('document-1', 'request-resumed', resume), { failed: 'unreadable' });

    assert.deepEqual(steps, ['reader 5-5']);
    assert.deepEqual(updates, [{ status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.unreadable }]);
  });

  // CR-1 B1 on #743: ten pages, page five refused by the reader, pages one and two read, the cap at three
  it('asks the reader for four pages at most when a refused page sits among the unsent ones', async () => {
    const { steps, updates, dependencies } = harness({ pageCount: 10 });
    const shown = [1, 2, 3, 4, 6, 7, 8, 9, 10];
    const resume: ResumeReadingDependencies = {
      ...dependencies,
      claimWaitingRead: async () => true,
      readStoredPages: async () => ({
        pageCount: 10,
        pageImages: shown.map((pageNumber) => ({ fileId: `file-${pageNumber}`, label: pageLabel(pageNumber) })),
        refusedPages: ['5'],
        pageWords: [1, 2].map((pageNumber) => ({
          fileId: `words-${pageNumber}`,
          label: pageLabel(pageNumber).replace('.png', '-words.json'),
        })),
        ocrFailedPages: [],
      }),
      readPages: async (request) => {
        // the gate's own range check, which runs before any socket: an empty file stops it right after
        const refusal = await readPages({ ...request, file: new Uint8Array(0) }).catch((error: Error) => error);
        if (!(refusal instanceof SinGateRefusedError) || !refusal.message.includes('empty')) throw refusal;
        steps.push(`reader ${request.firstPage}-${request.lastPage}`);
        const { firstPage, lastPage } = request;
        const range = Array.from({ length: lastPage - firstPage + 1 }, (_, at) => firstPage + at);
        return {
          pageCount: 10,
          pages: range.filter((pageNumber) => pageNumber !== 5).map(clearedPage),
          refusedPages: range.filter((pageNumber) => pageNumber === 5),
        };
      },
    };

    const outcome = await resumeReading('document-1', 'request-resumed', resume);

    assert.deepEqual(
      steps.filter((step) => !step.startsWith('words')),
      ['reader 3-6', 'reader 7-10', 'ocr 3', 'ocr 4', 'ocr 6', 'ocr 7', 'ocr 8', 'ocr 9', 'ocr 10'],
    );
    assert.equal('ocr' in outcome && typeof outcome.ocr === 'object' && outcome.ocr.read, 7);
    assert.ok(updates.every((update) => update.status !== 'FAILED'));
  });

  it('leaves a waiting document alone when no reader is set up', async () => {
    const { steps, updates, dependencies } = harness({ pageCount: 5, readerConfigured: false });
    let claims = 0;
    const resume: ResumeReadingDependencies = {
      ...dependencies,
      claimWaitingRead: async () => {
        claims += 1;
        return true;
      },
      readStoredPages: async () => stored({}),
    };

    assert.deepEqual(await resumeReading('document-1', 'request-resumed', resume), { skipped: READER_NOT_CONFIGURED });

    assert.equal(claims, 0);
    assert.deepEqual(steps, []);
    assert.deepEqual(updates, []);
  });
});

// #671: the reader's fingerprint of the filer's SIN, stored sealed on the document, nowhere else
describe('the filer’s SIN fingerprint', () => {
  const FINGERPRINT = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
  const SEAL_KEY = 's'.repeat(32);
  const withSin = (pageNumber: number): ShownPage => ({
    ...clearedPage(pageNumber),
    sinFingerprints: pageNumber === 1 ? [{ ...FINGERPRINT, wordIndexes: [1] }] : [],
  });

  it('is stored sealed to the document before any page goes out, and kept off the words files and the log', async () => {
    const { steps, updates, wordsFiles, lines, dependencies } = harness({ pageCount: 2, page: withSin, sealKey: SEAL_KEY });
    const update = dependencies.updateDocument;
    dependencies.updateDocument = async (id, fields) => {
      if (fields.sinFingerprint !== undefined) steps.push('fingerprint');
      await update(id, fields);
    };
    await readDocument('document-1', 'request-one', CREATION, dependencies);
    const stored = latest(updates, 'sinFingerprint');
    assert.equal(stored, sealFingerprint('document-1', FINGERPRINT, SEAL_KEY));
    assert.deepEqual(readSealedFingerprint('document-1', stored, SEAL_KEY), FINGERPRINT);
    // #1048: held as the first page rule's choice before page 1 goes out, then bare once no mark was seen
    assert.deepEqual(
      updates.flatMap((fields) => (fields.sinFingerprint === undefined ? [] : [fields.sinFingerprint])),
      [`first:${stored}`, stored],
    );
    assert.ok(steps.indexOf('fingerprint') < steps.indexOf('ocr 1'));
    for (const file of wordsFiles.values()) assert.equal(file.includes(FINGERPRINT.hash), false);
    assert.ok(lines.some((line) => JSON.parse(line).sinFingerprint === 'stored'));
    for (const line of lines) {
      assert.equal(line.includes(FINGERPRINT.hash), false);
      assert.equal(/[0-9]{9}/.test(line), false);
    }
    // no 9-digit run in anything written to the document
    assert.equal(/[0-9]{9}/.test(JSON.stringify(updates.map((fields) => fields.sinFingerprint))), false);
  });

  it('is not stored without the seal key; the log says why, and reading goes on', async () => {
    const { updates, lines, dependencies } = harness({ pageCount: 1, page: withSin });
    const outcome = await readDocument('document-1', 'request-one', CREATION, dependencies);
    assert.equal(latest(updates, 'sinFingerprint'), undefined);
    assert.ok(lines.some((line) => JSON.parse(line).sinFingerprint === 'no_seal_key'));
    assert.ok('ocr' in outcome && outcome.ocr !== 'not_run' && outcome.ocr !== 'not_saved' && outcome.ocr.read === 1);
  });

  it('is not stored when the pages show no fingerprinted SIN', async () => {
    const { updates, dependencies } = harness({ pageCount: 2, sealKey: SEAL_KEY });
    await readDocument('document-1', 'request-one', CREATION, dependencies);
    assert.equal(latest(updates, 'sinFingerprint'), undefined);
  });

  // A stale value (CR-one on part A): cleared only when this read's fingerprints name no one filer.
  const OTHER = { keyId: 'abcdefgh', hash: 'a'.repeat(64) };
  const sinWord = { text: '***-***-***', line: 'l2', boxX: 0.05, boxY: 0.4, boxWidth: 0.5, boxHeight: 0.2 };
  const pageWith = (labelLine: string, hashes: (typeof FINGERPRINT)[]) => (pageNumber: number): ShownPage => {
    const page = clearedPage(pageNumber);
    const label = { ...page.words[0], text: labelLine };
    const sins = hashes.map((_, at) => ({ ...sinWord, line: `l${2 + at * 4}`, boxY: 0.3 + at * 0.4 }));
    return { ...page, words: [label, ...sins], sinFingerprints: hashes.map((hash, at) => ({ ...hash, wordIndexes: [1 + at] })) };
  };

  it('replaces an earlier value with the several mark when this read shows two SINs that could each be the filer’s', async () => {
    const { updates, lines, dependencies } = harness({ pageCount: 1, page: pageWith('Statement', [FINGERPRINT, OTHER]), sealKey: SEAL_KEY });
    await readDocument('document-1', 'request-one', CREATION, dependencies);
    assert.equal(latest(updates, 'sinFingerprint'), SEVERAL_FILERS);
    assert.ok(lines.some((line) => JSON.parse(line).sinFingerprint === 'several'));
  });

  it('clears an earlier value when the only fingerprinted SIN is labelled for someone else', async () => {
    const { updates, lines, dependencies } = harness({ pageCount: 1, page: pageWith('Spouse', [OTHER]) });
    await readDocument('document-1', 'request-one', CREATION, dependencies);
    assert.equal(latest(updates, 'sinFingerprint'), null);
    assert.ok(lines.some((line) => JSON.parse(line).sinFingerprint === 'not_the_filers'));
  });

  it('keeps an earlier value when this read has no fingerprint at all, or no seal key', async () => {
    const none = harness({ pageCount: 1, sealKey: SEAL_KEY });
    await readDocument('document-1', 'request-one', CREATION, none.dependencies);
    const noKey = harness({ pageCount: 1, page: withSin });
    await readDocument('document-1', 'request-one', CREATION, noKey.dependencies);
    for (const { updates } of [none, noKey]) assert.equal(updates.some((fields) => 'sinFingerprint' in fields), false);
  });
});

// #788: Twenty stops a run at 300 s. One record, as Twenty keeps it, and a clock the stand-in reader and
// OCR move: a slow document needs several runs, and each run starts from what the record holds.
const TWENTY_STOPS_A_RUN_MS = 300_000;

const longDocument = ({
  pageCount,
  readerMsAPage = 9_500,
  ocrMsAPage = 3_000,
  page,
  sealKey,
  ocr = async (shown) => textOf(shown),
}: {
  pageCount: number;
  readerMsAPage?: number;
  ocrMsAPage?: number;
  page?: (pageNumber: number) => ShownPage;
  sealKey?: string;
  ocr?: (shown: ShownPage) => Promise<PageText>;
}) => {
  let clock = Date.parse('2026-11-12T10:00:00Z');
  const record: DocumentFields = {};
  const throughReader: number[] = [];
  const sentToOcr: number[] = [];
  const runMs: number[] = [];
  const base = harness({
    pageCount,
    page,
    sealKey,
    now: () => clock,
    readPageText: async (shown) => {
      base.steps.push(`ocr ${shown.pageNumber}`);
      sentToOcr.push(shown.pageNumber);
      clock += ocrMsAPage;
      return ocr(shown);
    },
  });
  const { readPages, updateDocument } = base.dependencies;
  const first: ReadDocumentDependencies = {
    ...base.dependencies,
    readPages: async (request) => {
      for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) {
        throughReader.push(pageNumber);
        clock += readerMsAPage;
      }
      return readPages(request);
    },
    updateDocument: async (documentId, fields) => {
      Object.assign(record, fields);
      await updateDocument(documentId, fields);
    },
  };
  const storedPages = async (): Promise<StoredPages> => ({
    pageCount: record.pageCount ?? null,
    pageImages: record.pageImages ?? [],
    refusedPages: record.refusedPages ?? [],
    pageWords: record.pageWords ?? [],
    ocrFailedPages: record.ocrFailedPages ?? [],
    sinFingerprint: record.sinFingerprint ?? null,
    readingRuns: record.readingRuns ?? null,
  });
  const later: ContinueReadingDependencies = {
    ...first,
    // the one conditional update: only while paused, and it empties the field
    claimPausedRead: async () => {
      if (typeof record.readingPausedAt !== 'string') return false;
      record.readingPausedAt = null;
      return true;
    },
    readStoredPages: storedPages,
  };
  const timed = async <TOutcome>(run: () => Promise<TOutcome>): Promise<TOutcome> => {
    const startedAt = clock;
    try {
      return await run();
    } finally {
      runMs.push(clock - startedAt);
    }
  };
  const firstRun = () => timed(() => readDocument('document-1', 'request-first', CREATION, first));
  const nextRun = () => timed(() => continueReading('document-1', 'request-later', later));
  const paused = () => typeof record.readingPausedAt === 'string';
  const toTheEnd = async () => {
    await firstRun();
    while (paused()) {
      assert.ok(runMs.length < 40, 'the reading never ends');
      await nextRun();
    }
  };
  return { ...base, record, throughReader, sentToOcr, runMs, first, later, storedPages, firstRun, nextRun, paused, toTheEnd };
};

const oneToN = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);

describe('a long document, read over several runs (#788)', () => {
  // 50 is the largest expected size; 61 is past the old most of 60; 100 is the demo's size (#826)
  for (const pageCount of [50, 61, 100]) {
    it(`reads ${pageCount} dense pages to the end, each page through the reader once and sent once`, async () => {
      const document = longDocument({ pageCount });

      await document.toTheEnd();

      assert.ok(document.runMs.length > 1, 'one run cannot finish it');
      assert.ok(document.runMs.every((milliseconds) => milliseconds < TWENTY_STOPS_A_RUN_MS), document.runMs.join());
      assert.deepEqual(document.throughReader, oneToN(pageCount));
      assert.deepEqual(document.sentToOcr, oneToN(pageCount));
      assert.deepEqual(document.record.pageWords?.map((file) => file.label), oneToN(pageCount).map(pageWordsLabel));
      assert.deepEqual(document.record.pageImages?.map((file) => file.label), oneToN(pageCount).map(pageLabel));
      assert.equal(typeof document.record.pagesReadAt, 'string');
      assert.equal(document.record.readingPausedAt, null);
      assert.equal(statusOf(document.updates), undefined, 'never failed, and never waiting');
      // each picture stored once, and no page sent before its own picture was stored and named
      const stores = document.steps.filter((step) => step.startsWith('store '));
      assert.equal(new Set(stores).size, pageCount);
      assert.equal(stores.length, pageCount);
      for (const pageNumber of oneToN(pageCount)) {
        assert.ok(
          document.steps.indexOf(`store ${pageLabel(pageNumber)}`) < document.steps.indexOf(`ocr ${pageNumber}`),
          `page ${pageNumber} was sent before it was stored`,
        );
      }
    });
  }

  it('saves as it goes: after the first run the record holds the pages read so far, and no end', async () => {
    const document = longDocument({ pageCount: 50 });

    const outcome = await document.firstRun();

    const read = document.sentToOcr.length;
    assert.ok(read > 0 && read < 50);
    assert.equal(document.record.pageCount, 50);
    assert.equal(document.record.pageWords?.length, read);
    assert.equal(document.record.pageImages?.length, read);
    assert.equal(document.record.pagesReadAt, undefined, 'a half-read document is never shown as read');
    assert.equal(document.paused(), true);
    assert.deepEqual('ocr' in outcome && outcome.ocr, {
      read,
      failed: 0,
      refused: 0,
      withdrawn: 0,
      unread: 50 - read,
      waitingForBudget: false,
      paused: true,
    });
    // the pause is the run's last write, alone: its update event starts the next run
    assert.deepEqual(Object.keys(ocrFields(document.updates)), ['readingPausedAt']);
  });

  it('starts no range once the run is past its limit, however little is left', async () => {
    // one page a range would end the document; the run is past the limit, so it still pauses
    const document = longDocument({ pageCount: 2, ocrMsAPage: RANGE_START_LIMIT_MS });

    await document.firstRun();

    assert.deepEqual(document.throughReader, [1]);
    assert.equal(document.paused(), true);
    await document.nextRun();
    assert.deepEqual(document.throughReader, [1, 2]);
    assert.deepEqual(document.sentToOcr, [1, 2]);
    assert.equal(typeof document.record.pagesReadAt, 'string');
  });

  it('sends a page once when a run stops between the reader and OCR: only the reader sees it again', async () => {
    // OCR so slow that the run stops inside the range of pages 2 to 5
    const document = longDocument({ pageCount: 6, readerMsAPage: 1_000, ocrMsAPage: 70_000 });

    await document.toTheEnd();

    assert.deepEqual(document.sentToOcr, oneToN(6), 'each page is paid for once');
    const stores = document.steps.filter((step) => step.startsWith('store '));
    assert.deepEqual(stores, oneToN(6).map((pageNumber) => `store ${pageLabel(pageNumber)}`), 'each picture is stored once');
    // the reader's words are kept nowhere, so a stored page not yet sent goes through the local reader again
    const twice = oneToN(6).filter((pageNumber) => document.throughReader.filter((seen) => seen === pageNumber).length > 1);
    assert.deepEqual(twice, [5]);
    assert.equal(typeof document.record.pagesReadAt, 'string');
  });

  it('reads nothing when another run took the pause first', async () => {
    const document = longDocument({ pageCount: 50 });
    await document.firstRun();
    const before = [document.throughReader.length, document.sentToOcr.length, document.updates.length];
    // what the other run's claim did
    document.record.readingPausedAt = null;

    assert.deepEqual(await document.nextRun(), { skipped: 'not_claimed' });

    assert.deepEqual([document.throughReader.length, document.sentToOcr.length, document.updates.length], before);
  });

  it('ends clearly when the reader is down in a later run: failed, with what was read kept', async () => {
    const document = longDocument({ pageCount: 50 });
    await document.firstRun();
    const read = document.record.pageWords?.length;
    document.later.readPages = async () => {
      throw new Error('connect ENOENT');
    };

    assert.deepEqual(await document.nextRun(), { failed: 'reader_unavailable' });

    assert.deepEqual(ocrFields(document.updates), { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.reader_unavailable });
    assert.equal(document.record.pagesReadAt, undefined);
    assert.equal(document.paused(), false, 'a failed document is not started again');
    assert.equal(document.record.pageWords?.length, read);
  });

  it('fails with the reader’s sentence, and no throw, when the reader is down for a stored page waiting to be sent', async () => {
    // OCR so slow that the first run stops inside the range of pages 2 to 5: page 5 is stored, not sent
    const document = longDocument({ pageCount: 6, readerMsAPage: 1_000, ocrMsAPage: 70_000 });
    await document.firstRun();
    assert.deepEqual(document.record.pageImages?.map((file) => file.label), oneToN(5).map(pageLabel));
    assert.deepEqual(document.sentToOcr, oneToN(4));
    const asked: number[] = [];
    document.later.readPages = async (request) => {
      asked.push(request.firstPage, request.lastPage);
      throw new Error('connect ENOENT');
    };

    assert.deepEqual(await document.nextRun(), { failed: 'reader_unavailable' });

    assert.deepEqual(asked, [5, 5], 'the reader was asked for the waiting page, not a new range');
    assert.equal(document.record.status, 'FAILED');
    assert.equal(document.record.failureReason, PAGE_STORE_SENTENCES.reader_unavailable);
    assert.equal(document.paused(), false);
    assert.equal(document.record.pagesReadAt, undefined);
    assert.deepEqual(document.sentToOcr, oneToN(4), 'nothing is sent');
    assert.equal(document.record.pageWords?.length, 4, 'what was read is kept');
  });

  it('counts each run that goes on after a pause', async () => {
    const document = longDocument({ pageCount: 50 });

    await document.toTheEnd();

    assert.ok(document.runMs.length > 2);
    assert.equal(document.record.readingRuns, document.runMs.length - 1);
  });

  it('ends a reading that never moves: failed with a clear sentence at the run limit, never paused again', async () => {
    // #826: the owner set no time limit; three times the intake's most pages at one page a run
    assert.equal(MAX_CONTINUED_RUNS, 1_000);
    assert.ok(MAX_CONTINUED_RUNS >= 3 * INTAKE_LIMIT_DEFAULTS.maxPdfPages);
    const document = longDocument({ pageCount: 6, readerMsAPage: 1_000, ocrMsAPage: 70_000 });
    await document.firstRun();
    // the reader so slow for the waiting page that every later run is out of time before it sends
    const readPages = document.later.readPages;
    let clockMoved = 0;
    document.later.now = () => document.first.now!() + clockMoved;
    document.later.readPages = async (request) => {
      clockMoved += OCR_TIME_LIMIT_MS;
      return readPages(request);
    };
    const outcomes: unknown[] = [];
    while (document.paused()) {
      assert.ok(outcomes.length <= MAX_CONTINUED_RUNS, 'the reading never ends');
      outcomes.push(await document.nextRun());
    }

    assert.equal(outcomes.length, MAX_CONTINUED_RUNS + 1);
    assert.deepEqual(outcomes[outcomes.length - 1], { failed: 'too_many_runs' });
    assert.equal(document.record.status, 'FAILED');
    assert.equal(document.record.failureReason, 'This document took too long to read, so reading was stopped. Upload it again.');
    assert.equal(document.record.readingRuns, MAX_CONTINUED_RUNS);
    assert.deepEqual(document.sentToOcr, oneToN(4), 'no page was paid for twice on the way');
    assert.equal(document.record.pagesReadAt, undefined);
  });

  it('stops at the run limit before the reader or OCR is asked for anything', async () => {
    const document = longDocument({ pageCount: 50 });
    await document.firstRun();
    document.record.readingRuns = MAX_CONTINUED_RUNS;
    const before = [document.throughReader.length, document.sentToOcr.length];

    assert.deepEqual(await document.nextRun(), { failed: 'too_many_runs' });

    assert.deepEqual([document.throughReader.length, document.sentToOcr.length], before);
    assert.equal(document.record.status, 'FAILED');
    assert.equal(document.paused(), false);
  });

  it('waits for budget in a later run, and the budget resume ends it with each page sent once', async () => {
    let capReached = false;
    const charged: number[] = [];
    const document = longDocument({
      pageCount: 30,
      ocr: async (shown) => {
        // the ledger refuses before anything goes out, so that page is not charged
        if (capReached) throw new WaitingForBudgetError('the monthly cap is reached');
        charged.push(shown.pageNumber);
        return textOf(shown);
      },
    });
    await document.firstRun();
    capReached = true;

    await document.nextRun();

    assert.equal(document.record.status, WAITING_FOR_BUDGET);
    assert.equal(document.paused(), false);
    assert.equal(document.record.pagesReadAt, undefined);
    capReached = false;
    const resume: ResumeReadingDependencies = {
      ...document.later,
      claimWaitingRead: async () => {
        if (document.record.status !== WAITING_FOR_BUDGET) return false;
        document.record.status = 'PROCESSING';
        return true;
      },
    };
    while (document.record.pagesReadAt === undefined) {
      assert.ok(document.runMs.length < 40);
      if (document.paused()) await document.nextRun();
      else await resumeReading('document-1', 'request-resumed', resume);
    }

    assert.deepEqual(charged, oneToN(30), 'each page is charged once');
    assert.equal(document.record.pageWords?.length, 30);
  });

  it('fails a later run whose stored pages leave a gap, sending nothing', async () => {
    const document = longDocument({ pageCount: 50 });
    await document.firstRun();
    const sent = document.sentToOcr.length;
    document.record.pageImages = document.record.pageImages?.filter((file) => file.label !== pageLabel(3));
    document.record.pageWords = document.record.pageWords?.filter((file) => file.label !== pageWordsLabel(3));

    assert.deepEqual(await document.nextRun(), { failed: 'unreadable' });

    assert.equal(document.sentToOcr.length, sent);
    assert.equal(document.record.status, 'FAILED');
  });

  describe('the filer’s fingerprint across runs', () => {
    const FILER = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
    const ANOTHER = { keyId: 'abcdefgh', hash: 'a'.repeat(64) };
    const SEAL_KEY = 's'.repeat(32);
    const sealed = sealFingerprint('document-1', FILER, SEAL_KEY);
    // a SIN the reader fingerprinted on the named pages, none elsewhere
    const sinsOn = (pages: Record<number, typeof FILER>) => (pageNumber: number): ShownPage => ({
      ...clearedPage(pageNumber),
      sinFingerprints: pages[pageNumber] === undefined ? [] : [{ ...pages[pageNumber], wordIndexes: [1] }],
    });
    const writes = (updates: DocumentFields[]) =>
      updates.flatMap((fields) => (fields.sinFingerprint === undefined ? [] : [fields.sinFingerprint]));

    it('stores it before its own range goes out, a later run that sees it again writes nothing, and the end stores it bare', async () => {
      const document = longDocument({ pageCount: 30, page: sinsOn({ 1: FILER, 29: FILER }), sealKey: SEAL_KEY });
      const update = document.first.updateDocument;
      const order: string[] = [];
      document.first.updateDocument = async (documentId, fields) => {
        if (fields.sinFingerprint !== undefined) order.push(`fingerprint after ${document.sentToOcr.length} sent`);
        await update(documentId, fields);
      };

      await document.toTheEnd();

      assert.ok(document.runMs.length > 1);
      // the first run's one write; the end's is the last run's
      assert.deepEqual(order, ['fingerprint after 0 sent']);
      assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
      assert.equal(document.record.sinFingerprint, sealed);
    });

    it('stores one first seen in a later run', async () => {
      const document = longDocument({ pageCount: 30, page: sinsOn({ 29: FILER }), sealKey: SEAL_KEY });

      await document.toTheEnd();

      assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
    });

    // #816: a slip or a schedule further on prints another SIN; the return's first page already named the filer
    it('keeps the filer the first page named when a later run shows a different SIN', async () => {
      const document = longDocument({ pageCount: 30, page: sinsOn({ 1: FILER, 20: ANOTHER, 29: FILER }), sealKey: SEAL_KEY });

      await document.firstRun();
      assert.equal(document.record.sinFingerprint, `first:${sealed}`);
      assert.equal(readSealedFingerprint('document-1', document.record.sinFingerprint, SEAL_KEY), undefined, 'no fingerprint before the end');
      while (document.paused()) await document.nextRun();

      assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
      assert.equal(document.record.sinFingerprint, sealed);
      assert.equal(typeof document.record.pagesReadAt, 'string');
      assert.equal(document.lines.some((line) => JSON.parse(line).sinFingerprint === 'several'), false);
    });

    it('keeps the first of two different SINs that one range shows on two pages', async () => {
      const document = longDocument({ pageCount: 30, page: sinsOn({ 2: FILER, 3: ANOTHER }), sealKey: SEAL_KEY });

      await document.toTheEnd();

      assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
      assert.equal(document.record.sinFingerprint, sealed);
    });

    // two on the first page to show one: the mark holds across runs, so no later page names a filer
    const twoOn = (first: number, later: Record<number, typeof FILER>) => (pageNumber: number): ShownPage => {
      if (pageNumber !== first) return sinsOn(later)(pageNumber);
      const page = clearedPage(pageNumber);
      const sin = (line: number) => ({ text: '***-***-***', line: `s${line}`, boxX: 0.05, boxY: 0.3 + line * 0.3, boxWidth: 0.5, boxHeight: 0.1 });
      return {
        ...page,
        words: [{ ...page.words[0], text: 'Statement' }, sin(0), sin(1)],
        sinFingerprints: [
          { ...FILER, wordIndexes: [1] },
          { ...ANOTHER, wordIndexes: [2] },
        ],
      };
    };

    it('names no filer when the first page to show a SIN shows two, and leaves the several mark at the end', async () => {
      const document = longDocument({ pageCount: 30, page: twoOn(1, { 20: FILER, 29: FILER }), sealKey: SEAL_KEY });

      await document.firstRun();
      assert.equal(document.record.sinFingerprint, `first:${SEVERAL_FILERS}`);
      while (document.paused()) await document.nextRun();

      // the mark holds across runs, so pages 20 and 29 could not name a filer
      assert.deepEqual(writes(document.updates), [`first:${SEVERAL_FILERS}`, SEVERAL_FILERS]);
      assert.equal(readSealedFingerprint('document-1', SEVERAL_FILERS, SEAL_KEY), undefined, 'the mark reads as no fingerprint');
      assert.equal(document.record.sinFingerprint, SEVERAL_FILERS);
      assert.ok(document.lines.some((line) => JSON.parse(line).sinFingerprint === 'several'));
    });

    // #816: a refused page shows nothing, so it may be the filer's own; no later page names one then
    describe('a page the reader refused', () => {
      type Long = ReturnType<typeof longDocument>;
      const refusing = (document: Long, refused: number[]): Long => {
        for (const dependencies of [document.first, document.later]) {
          const { readPages } = dependencies;
          dependencies.readPages = async (request) => {
            const range = await readPages(request);
            const hidden = range.pages.filter((shown) => refused.includes(shown.pageNumber)).map((shown) => shown.pageNumber);
            return {
              ...range,
              pages: range.pages.filter((shown) => !hidden.includes(shown.pageNumber)),
              refusedPages: [...range.refusedPages, ...hidden],
            };
          };
        }
        return document;
      };
      const sealedOnes = (document: Long) => writes(document.updates).filter((value) => value !== null && value.includes('.'));

      it('stores no fingerprint when the first page is refused and later pages show two different SINs', async () => {
        const document = refusing(longDocument({ pageCount: 30, page: sinsOn({ 2: ANOTHER, 3: FILER }), sealKey: SEAL_KEY }), [1]);

        await document.toTheEnd();

        assert.deepEqual(sealedOnes(document), []);
        assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
        assert.equal(typeof document.record.pagesReadAt, 'string');
        assert.ok(document.lines.some((line) => JSON.parse(line).sinFingerprint === 'page_not_seen'));
      });

      it('stores no fingerprint when the first page is refused and one later page shows a SIN, in a later run too', async () => {
        const laterPages: Record<number, typeof FILER>[] = [{ 2: FILER }, { 29: FILER }];
        for (const pages of laterPages) {
          const document = refusing(longDocument({ pageCount: 30, page: sinsOn(pages), sealKey: SEAL_KEY }), [1]);

          await document.toTheEnd();

          assert.ok(document.runMs.length > 1);
          assert.deepEqual(sealedOnes(document), []);
          assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
        }
      });

      // across a pause the run starts from the stored record: its refused pages still count (CR-1)
      it('stores none when the page was refused in an earlier run and a later run shows the SIN', async () => {
        for (const pages of [{ 29: FILER }, { 2: ANOTHER, 29: FILER }] as Record<number, typeof FILER>[]) {
          const document = refusing(longDocument({ pageCount: 30, page: sinsOn(pages), sealKey: SEAL_KEY }), [1]);

          await document.firstRun();
          assert.ok(document.paused());
          assert.equal(document.throughReader.includes(29), false, 'page 29 waits for a later run');
          assert.deepEqual(document.record.refusedPages, ['1']);
          while (document.paused()) await document.nextRun();

          assert.ok(document.throughReader.includes(29));
          assert.deepEqual(sealedOnes(document), []);
          assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
          assert.equal(typeof document.record.pagesReadAt, 'string');
        }
      });

      it('still stores the filer when the refused page comes after the deciding page', async () => {
        const document = refusing(longDocument({ pageCount: 30, page: sinsOn({ 1: FILER, 20: ANOTHER }), sealKey: SEAL_KEY }), [2, 25]);

        await document.toTheEnd();

        assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
        assert.equal(document.record.sinFingerprint, sealed);
      });
    });

    // #822 (CR-1): a page withdrawn after Mistral read a SIN in its picture may be the filer's own page
    describe('a page withdrawn after its range named a filer', () => {
      const sealedAnother = sealFingerprint('document-1', ANOTHER, SEAL_KEY);
      const leaking = (withdrawn: number[]) => async (shown: ShownPage) =>
        withdrawn.includes(shown.pageNumber) ? { ...textOf(shown), flags: [REDACTION_LEAK_SUSPECTED] } : textOf(shown);
      const sealedOnes = (document: ReturnType<typeof longDocument>) => writes(document.updates).filter((value) => value !== null && value.includes('.'));

      it('takes the fingerprint back when the withdrawn page comes before the deciding page, and names no other', async () => {
        const document = longDocument({ pageCount: 30, page: sinsOn({ 3: ANOTHER, 9: FILER, 29: FILER }), sealKey: SEAL_KEY, ocr: leaking([2]) });

        await document.toTheEnd();

        assert.ok(document.runMs.length > 1);
        assert.deepEqual(sealedOnes(document), [`first:${sealedAnother}`]);
        assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
        assert.ok(document.record.refusedPages?.includes('2'));
        assert.equal(typeof document.record.pagesReadAt, 'string');
        assert.ok(document.lines.some((line) => JSON.parse(line).sinFingerprint === 'withdrawn_page'));
      });

      it('takes it back when the deciding page is the one withdrawn', async () => {
        const document = longDocument({ pageCount: 30, page: sinsOn({ 1: ANOTHER, 9: FILER }), sealKey: SEAL_KEY, ocr: leaking([1]) });

        await document.toTheEnd();

        assert.deepEqual(sealedOnes(document), [`first:${sealedAnother}`]);
        assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
      });

      it('takes it back when the run paused after storing it and before the withdrawn page went out', async () => {
        const document = longDocument({
          pageCount: 8,
          readerMsAPage: 50_000,
          page: sinsOn({ 3: ANOTHER, 7: FILER }),
          sealKey: SEAL_KEY,
          ocr: leaking([2]),
        });

        await document.firstRun();
        assert.ok(document.paused());
        assert.equal(document.record.sinFingerprint, `first:${sealedAnother}`);
        assert.equal(document.sentToOcr.includes(2), false, 'page 2 waits for the next run');
        while (document.paused()) await document.nextRun();

        assert.ok(document.sentToOcr.includes(7));
        assert.deepEqual(sealedOnes(document), [`first:${sealedAnother}`]);
        assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
      });

      it('keeps the filer when the withdrawn page comes after the deciding page', async () => {
        const document = longDocument({ pageCount: 30, page: sinsOn({ 1: FILER, 3: ANOTHER }), sealKey: SEAL_KEY, ocr: leaking([2, 20]) });

        await document.toTheEnd();

        assert.deepEqual(writes(document.updates), [`first:${sealed}`, sealed]);
        assert.equal(document.record.sinFingerprint, sealed);
      });

      it('names no filer from a page after one withdrawn before any filer was named', async () => {
        for (const later of [9, 29]) {
          const document = longDocument({ pageCount: 30, page: sinsOn({ [later]: ANOTHER }), sealKey: SEAL_KEY, ocr: leaking([2]) });

          await document.toTheEnd();

          assert.deepEqual(sealedOnes(document), []);
          assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
        }
      });
    });

    // #1048: made-up T1 pages, their foot printing the form code and the page's place on the form
    describe('a T1’s identification page', () => {
      const footed = (shown: ShownPage, placeOnForm: number): ShownPage => ({
        ...shown,
        words: [
          ...shown.words,
          ...['5000-R', 'E', '(24)', 'Page', String(placeOnForm), 'of', '8'].map((text, at) => ({ text, line: 'foot', boxX: 0.05 + at * 0.1, boxY: 0.95, boxWidth: 0.08, boxHeight: 0.02 })),
        ],
      });
      // the software's summary with both SINs; the return's pages from `from`, its page 1 first
      const t1Package = (from: number, identification: typeof FILER | undefined, summaryAt = 1) => (pageNumber: number): ShownPage => {
        if (pageNumber === summaryAt) return twoOn(summaryAt, {})(summaryAt);
        const place = pageNumber - from + 1;
        if (place < 1 || place > 8) return sinsOn({})(pageNumber);
        return footed(place === 1 && identification !== undefined ? sinsOn({ [pageNumber]: identification })(pageNumber) : sinsOn({})(pageNumber), place);
      };

      it('chooses the filer from the identification page a later run reads, over the summary page’s two SINs', async () => {
        const document = longDocument({ pageCount: 30, page: t1Package(22, FILER), sealKey: SEAL_KEY });

        await document.firstRun();
        assert.equal(document.record.sinFingerprint, `first:${SEVERAL_FILERS}`, 'the first page rule’s choice is held');
        while (document.paused()) await document.nextRun();

        assert.deepEqual(writes(document.updates), [`first:${SEVERAL_FILERS}`, sealed]);
        assert.equal(document.record.sinFingerprint, sealed);
        assert.equal(typeof document.record.pagesReadAt, 'string');
      });

      it('waits with its own mark when the identification page shows no SIN, never the first page rule’s guess', async () => {
        const document = longDocument({ pageCount: 30, page: (pageNumber) => (pageNumber === 1 ? sinsOn({ 1: FILER })(1) : t1Package(22, undefined)(pageNumber)), sealKey: SEAL_KEY });

        await document.toTheEnd();

        // the range that shows that page settles it: no other page 1 can choose for it (CR-2 B3 on #1050)
        assert.deepEqual(writes(document.updates), [`first:${sealed}`, FILER_PAGE_NOT_SEEN]);
        assert.equal(document.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
      });

      it('takes the choice back when the identification page itself is withdrawn, and not for the summary page', async () => {
        const leaking = (withdrawn: number) => async (shown: ShownPage) =>
          shown.pageNumber === withdrawn ? { ...textOf(shown), flags: [REDACTION_LEAK_SUSPECTED] } : textOf(shown);
        // pages 2 to 5 are one range: the identification page, page 3, chooses before page 2 goes out
        const summary = longDocument({ pageCount: 6, page: t1Package(3, FILER, 2), sealKey: SEAL_KEY, ocr: leaking(2) });
        const identification = longDocument({ pageCount: 6, page: t1Package(3, FILER, 2), sealKey: SEAL_KEY, ocr: leaking(3) });

        await summary.toTheEnd();
        await identification.toTheEnd();

        assert.equal(summary.record.sinFingerprint, sealed);
        assert.ok(summary.lines.every((line) => JSON.parse(line).sinFingerprint !== 'withdrawn_page'));
        assert.equal(identification.record.sinFingerprint, FILER_PAGE_NOT_SEEN);
        assert.ok(identification.lines.some((line) => JSON.parse(line).sinFingerprint === 'withdrawn_page'));
      });
    });

    it('writes nothing in a later run that cannot read the stored value', async () => {
      const document = longDocument({ pageCount: 30, page: sinsOn({ 1: FILER, 20: ANOTHER }), sealKey: SEAL_KEY });
      await document.firstRun();
      document.later.readSealKey = () => undefined;

      while (document.paused()) await document.nextRun();

      // left as the first page rule's choice, which reads as no fingerprint
      assert.deepEqual(writes(document.updates), [`first:${sealed}`]);
      assert.equal(typeof document.record.pagesReadAt, 'string');
    });

    it('keeps the mark off the log and the words files', async () => {
      const document = longDocument({ pageCount: 30, page: twoOn(1, { 20: ANOTHER }), sealKey: SEAL_KEY });

      await document.toTheEnd();

      const kept = [...document.lines, ...document.wordsFiles.values()].join('\n');
      assert.equal(kept.includes(FILER.hash) || kept.includes(ANOTHER.hash), false);
    });
  });
});
