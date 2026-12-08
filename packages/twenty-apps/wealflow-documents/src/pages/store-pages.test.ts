import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DocumentRefusedError,
  MAX_SHOWN_PAGES,
  type ReadPagesRequest,
  type ReadPagesResult,
  type ShownPage,
  TOO_MANY_PAGES_TO_SHOW,
  TOO_MANY_PAGES_TO_SHOW_SENTENCE,
} from '../sin-gate/gate.ts';
import { type CreationFacts, type DocumentForIntake, mayProcess, type MayProcessDependencies } from '../intake/may-process.ts';
import { INTAKE_LIMIT_DEFAULTS } from '../intake/intake-limits.ts';
import { makePng } from '../intake/__tests__/fixtures.ts';
import { readDocument } from '../pipeline/read-document.ts';
import { type DocumentFields, PAGE_STORE_SENTENCES, type PageStoreDependencies, type PageStoreOutcome, pageLabel, PageStoreFailure, readRange } from './store-pages.ts';

type Call =
  | { kind: 'update'; fields: DocumentFields }
  | { kind: 'upload'; fileName: string; bytes: number }
  | { kind: 'read'; firstPage: number; lastPage: number }
  | { kind: 'check'; creation: CreationFacts }
  | { kind: 'claim' };

const CREATION: CreationFacts = { senderMemberId: 'member-1', checkedAt: '2026-11-09T12:00:01.000Z' };

const shown = (pageNumber: number): ShownPage => ({
  pageNumber,
  dataUrl: `data:image/png;base64,${Buffer.from(`png of page ${pageNumber}`).toString('base64')}`,
  widthPx: 1600,
  heightPx: 2000,
  words: [],
});

type Script = {
  pageCount: number;
  refused?: number[];
  // pages the reader leaves out of its answer, as a lying count would
  missing?: number[];
  readerError?: Error;
  uploadFailsOn?: string;
  checkThrows?: boolean;
  accepted?: boolean;
  status?: string;
  // a later run took the claim of one stopped mid-read (#571)
  reclaimed?: boolean;
  failOnFields?: keyof DocumentFields;
};

const harness = (script: Script) => {
  const calls: Call[] = [];
  const lines: string[] = [];
  const readPages = async (request: ReadPagesRequest): Promise<ReadPagesResult> => {
    calls.push({ kind: 'read', firstPage: request.firstPage, lastPage: request.lastPage });
    if (script.readerError) throw script.readerError;
    const pages: ShownPage[] = [];
    const refusedPages: number[] = [];
    for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) {
      if (script.missing?.includes(pageNumber)) continue;
      if (script.refused?.includes(pageNumber)) refusedPages.push(pageNumber);
      else pages.push(shown(pageNumber));
    }
    return { pageCount: script.pageCount, pages, refusedPages };
  };
  const dependencies: PageStoreDependencies = {
    checkDocument: async (_documentId, creation) => {
      calls.push({ kind: 'check', creation });
      if (script.checkThrows) throw new Error('intake check failed');
      return { accepted: script.accepted ?? true };
    },
    claimDocument: async () => {
      calls.push({ kind: 'claim' });
      if (script.reclaimed) return 'reclaimed';
      return (script.status ?? 'UPLOADED') === 'UPLOADED' ? 'claimed' : 'not_claimed';
    },
    readDocument: async () => ({ bytes: Buffer.from('%PDF-1.7 synthetic') }),
    updateDocument: async (_documentId, fields) => {
      calls.push({ kind: 'update', fields });
      if (script.failOnFields && script.failOnFields in fields) throw new Error('the update failed');
    },
    uploadPage: async (png, fileName) => {
      calls.push({ kind: 'upload', fileName, bytes: png.length });
      if (fileName === script.uploadFailsOn) throw new Error('upload failed');
      return { fileId: `file-${fileName}` };
    },
    readPages,
    logger: { info: (line) => lines.push(line) },
  };
  return { calls, lines, dependencies };
};

// The store as the reading job runs it (#788): range by range, each range's pages then sent on. The
// stand-in for OCR reads every page, so these tests see the store's part alone.
const storePages = async (
  documentId: string,
  requestId: string,
  creation: CreationFacts,
  dependencies: PageStoreDependencies,
): Promise<PageStoreOutcome> => {
  const result = await readDocument(documentId, requestId, creation, {
    retryDelaysMs: [],
    ...dependencies,
    readerConfigured: () => true,
    readPageText: async (page) => ({ pageNumber: page.pageNumber, text: 'Statement', blocks: [], flags: [], pagesBilled: 1 }),
    uploadPageWords: async (_json, fileName) => ({ fileId: `file-${fileName}` }),
  });
  assert.ok('store' in result);
  return result.store;
};

const labelsNamed = (calls: Call[]): string[][] =>
  calls.flatMap((call) =>
    call.kind === 'update' && call.fields.pageImages !== undefined ? [call.fields.pageImages.map((file) => file.label)] : [],
  );

const updates = (calls: Call[]): DocumentFields[] =>
  calls.flatMap((call) => (call.kind === 'update' ? [call.fields] : []));

const uploads = (calls: Call[]): string[] => calls.flatMap((call) => (call.kind === 'upload' ? [call.fileName] : []));

const lastUpdate = (calls: Call[]): DocumentFields | undefined => updates(calls)[updates(calls).length - 1];

const failedWith = (calls: Call[], sentence: string): void =>
  assert.deepEqual(lastUpdate(calls), { status: 'FAILED', failureReason: sentence });

describe('storing a document’s pages for the viewer', () => {
  it('stores every shown page range by range, naming a page only once it is stored, refused pages as strings', async () => {
    const { calls, lines, dependencies } = harness({ pageCount: 6, refused: [3] });

    const outcome = await storePages('document-1', 'request-1', CREATION, dependencies);

    assert.deepEqual(outcome, { stored: 5, refused: 1 });
    assert.deepEqual(
      calls.filter((call) => call.kind === 'read'),
      [
        { kind: 'read', firstPage: 1, lastPage: 1 },
        { kind: 'read', firstPage: 2, lastPage: 5 },
        { kind: 'read', firstPage: 6, lastPage: 6 },
      ],
    );
    assert.deepEqual(uploads(calls), ['page-0001.png', 'page-0002.png', 'page-0004.png', 'page-0005.png', 'page-0006.png']);
    const countAt = calls.findIndex((call) => call.kind === 'update' && call.fields.pageCount === 6);
    const firstNamedAt = calls.findIndex((call) => call.kind === 'update' && 'pageImages' in call.fields);
    assert.ok(countAt >= 0 && countAt < firstNamedAt, 'pageCount is written before any page is named');
    const claimAt = calls.findIndex((call) => call.kind === 'claim');
    assert.ok(claimAt >= 0 && claimAt < calls.findIndex((call) => call.kind === 'read'), 'claimed before any read');
    assert.equal(updates(calls).some((fields) => fields.status === 'PROCESSING'), false, 'the claim alone sets PROCESSING');
    const named = updates(calls).filter((fields) => 'pageImages' in fields);
    assert.deepEqual(named[named.length - 1].pageImages, [1, 2, 4, 5, 6].map((pageNumber) => ({ fileId: `file-${pageLabel(pageNumber)}`, label: pageLabel(pageNumber) })));
    assert.deepEqual(named[named.length - 1].refusedPages, ['3']);
    // saved as it goes (#788): the field grows a range at a time, and a write names only stored pages
    assert.deepEqual(
      [...new Set(labelsNamed(calls).map((labels) => labels.length))],
      [1, 4, 5],
    );
    for (const [at, call] of calls.entries()) {
      if (call.kind !== 'update' || call.fields.pageImages === undefined) continue;
      const storedBefore = uploads(calls.slice(0, at));
      assert.ok(call.fields.pageImages.every((file) => storedBefore.includes(file.label)), 'named before it was stored');
    }
    assert.equal(lines.join('').includes('png of page'), false);
  });

  // #826: the owner raised Twenty's most files in one field to 1,000, so 61 and 100 pages are stored
  it('stores a 100-page document, every page in the one field', async () => {
    const { calls, dependencies } = harness({ pageCount: 100 });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { stored: 100, refused: 0 });
    assert.equal(uploads(calls).length, 100);
    const named = labelsNamed(calls);
    assert.equal(named[named.length - 1]?.length, 100);
  });

  it('refuses over the most a page field holds with L5’s sentence, storing nothing and setting no count', async () => {
    const { calls, dependencies } = harness({ pageCount: MAX_SHOWN_PAGES + 1, readerError: new DocumentRefusedError(TOO_MANY_PAGES_TO_SHOW) });

    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { failed: TOO_MANY_PAGES_TO_SHOW });
    assert.deepEqual(uploads(calls), []);
    assert.equal(updates(calls).some((fields) => 'pageCount' in fields), false);
    failedWith(calls, TOO_MANY_PAGES_TO_SHOW_SENTENCE);
  });

  it('never asks past the first page of a count over the most, and fails a range the pages do not match', async () => {
    // a reader that would answer a declared count past the most: the app stops at its first answer
    const tooMany = harness({ pageCount: MAX_SHOWN_PAGES + 1 });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, tooMany.dependencies), { failed: TOO_MANY_PAGES_TO_SHOW });
    const lastAsked = Math.max(...tooMany.calls.flatMap((call) => (call.kind === 'read' ? [call.lastPage] : [])));
    assert.equal(lastAsked, 1);
    assert.deepEqual(uploads(tooMany.calls), []);
    failedWith(tooMany.calls, TOO_MANY_PAGES_TO_SHOW_SENTENCE);

    // the first page was read before the range that lies: it stays, and nothing of that range is stored
    const gap = harness({ pageCount: 5, missing: [4] });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, gap.dependencies), { failed: 'unreadable' });
    assert.deepEqual(uploads(gap.calls), ['page-0001.png']);
    failedWith(gap.calls, PAGE_STORE_SENTENCES.unreadable);
  });

  it('treats a throw from the intake check as a refusal, and touches nothing', async () => {
    for (const script of [{ pageCount: 1, checkThrows: true }, { pageCount: 1, accepted: false }]) {
      const { calls, dependencies } = harness(script);
      assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { skipped: 'not_accepted' });
      assert.deepEqual(calls, [{ kind: 'check', creation: CREATION }]);
    }
  });

  it('judges a forged record only after making it true from the create event (CR-1 N1)', async () => {
    // the record claims member-2, whose bucket is empty; the real sender, member-1, sent ten just now
    const secondsBefore = (seconds: number) =>
      new Date(Date.parse(CREATION.checkedAt) - seconds * 1000).toISOString();
    const forged: DocumentForIntake = {
      id: 'document-1',
      name: 'scan.png',
      createdAt: secondsBefore(1),
      creatorMemberId: 'member-2',
      files: [{ fileId: 'file-a', url: 'https://files.test/a' }],
    };
    const tenEarlier = Array.from({ length: 10 }, (_, index) => ({ id: `earlier-${index}`, createdAt: secondsBefore(index + 2) }));
    const picture = makePng(800, 600);
    const intake: MayProcessDependencies = {
      limits: { ...INTAKE_LIMIT_DEFAULTS },
      loadDocument: async () => structuredClone(forged),
      listUploaderDocuments: async (creatorMemberId) =>
        creatorMemberId === 'member-1' ? [...tenEarlier, forged] : [forged],
      correctCreation: async (_documentId, corrected) => {
        Object.assign(forged, corrected);
      },
      readFileHead: async (_url, maxBytes) => ({ head: picture.subarray(0, maxBytes), sizeInBytes: picture.length }),
      countPdfPages: async () => 1,
      scanFile: async () => 'not_scanned',
    };
    // the control: judged as stored, the forged record passes
    assert.equal((await mayProcess('document-1', intake)).accepted, true);

    const { calls, dependencies } = harness({ pageCount: 1 });
    dependencies.checkDocument = (documentId, creation) => mayProcess(documentId, intake, creation);

    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { skipped: 'not_accepted' });
    assert.equal(forged.creatorMemberId, 'member-1');
    assert.deepEqual(calls, []);
  });

  it('leaves a document another run holds, or one already done', async () => {
    for (const status of ['PROCESSING', 'READY', 'FAILED', 'REJECTED', '']) {
      const { calls, dependencies } = harness({ pageCount: 1, status });
      assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { skipped: 'not_uploaded' });
      assert.deepEqual(calls, [{ kind: 'check', creation: CREATION }, { kind: 'claim' }]);
    }
  });

  it('lets one of two runs of the same event store the pages, by an atomic claim (CR-2 B1)', async () => {
    // one record; each call waits a turn, so both runs pass the check before either claims
    const record: { status: string } = { status: 'UPLOADED' };
    let pageCountWrites = 0;
    const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    const run = (): Promise<unknown> => {
      const { dependencies } = harness({ pageCount: 1 });
      dependencies.checkDocument = async () => {
        await turn();
        return { accepted: true };
      };
      dependencies.claimDocument = async () => {
        await turn();
        if (record.status !== 'UPLOADED') return 'not_claimed';
        record.status = 'PROCESSING';
        return 'claimed';
      };
      const update = dependencies.updateDocument;
      dependencies.updateDocument = async (documentId, fields) => {
        await turn();
        if ('pageCount' in fields) pageCountWrites += 1;
        return update(documentId, fields);
      };
      return storePages('document-1', 'request-1', CREATION, dependencies);
    };

    const outcomes = await Promise.all([run(), run()]);

    assert.equal(pageCountWrites, 1);
    assert.deepEqual(
      outcomes.map((outcome) => JSON.stringify(outcome)).sort(),
      [JSON.stringify({ skipped: 'not_uploaded' }), JSON.stringify({ stored: 1, refused: 0 })].sort(),
    );
  });

  it('fails a document taken from a run stopped mid-read, and reads or stores nothing (#571)', async () => {
    const { calls, lines, dependencies } = harness({ pageCount: 2, reclaimed: true });

    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { failed: 'run_stopped' });

    assert.deepEqual(calls, [
      { kind: 'check', creation: CREATION },
      { kind: 'claim' },
      { kind: 'update', fields: { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped } },
    ]);
    assert.deepEqual(lines.map((line) => JSON.parse(line) as unknown), [
      { event: 'ocr_document', requestId: 'request-1', outcome: 'failed', failureCode: 'run_stopped', readerCode: null },
    ]);
  });

  it('goes on only on a claim it made: any other answer leaves the document alone', async () => {
    for (const answer of [true, 'PROCESSING', '', null, undefined]) {
      const { calls, dependencies } = harness({ pageCount: 1 });
      dependencies.claimDocument = async () => answer as never;

      assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { skipped: 'not_uploaded' });
      assert.deepEqual(calls, [{ kind: 'check', creation: CREATION }], String(answer));
    }
  });

  it('fails the document when a page cannot be stored, and names no page of its range', async () => {
    const { calls, dependencies } = harness({ pageCount: 3, uploadFailsOn: 'page-0002.png' });

    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { failed: 'page_not_saved' });
    assert.deepEqual([...new Set(labelsNamed(calls).flat())], ['page-0001.png']);
    failedWith(calls, PAGE_STORE_SENTENCES.page_not_saved);
  });

  it('logs the class of a refused upload, never its message', async () => {
    const { lines, dependencies } = harness({ pageCount: 1 });
    dependencies.uploadPage = async () => {
      throw new TypeError('synthetic upload refusal 4242');
    };

    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, dependencies), { failed: 'page_not_saved' });
    const log = lines.join('\n');
    assert.match(log, /"outcome":"upload_failed","pageNumber":1,"errorClass":"TypeError"/);
    assert.doesNotMatch(log, /synthetic upload refusal|4242/);
  });

  it('fails a document with no page safe to show, and one the reader cannot reach', async () => {
    const allRefused = harness({ pageCount: 2, refused: [1, 2] });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, allRefused.dependencies), { failed: 'no_page_shown' });
    assert.deepEqual(uploads(allRefused.calls), []);

    const down = harness({ pageCount: 2, readerError: new Error('connect ENOENT') });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, down.dependencies), { failed: 'reader_unavailable' });
    failedWith(down.calls, PAGE_STORE_SENTENCES.reader_unavailable);

    const encrypted = harness({ pageCount: 2, readerError: new DocumentRefusedError('encrypted') });
    assert.deepEqual(await storePages('document-1', 'request-1', CREATION, encrypted.dependencies), { failed: 'unreadable' });
  });

  it('never leaves a document processing: an unexpected error fails it, then is thrown on', async () => {
    const { calls, dependencies } = harness({ pageCount: 2, failOnFields: 'pageImages' });

    await assert.rejects(storePages('document-1', 'request-1', CREATION, dependencies), /the update failed/);
    failedWith(calls, PAGE_STORE_SENTENCES.job_failed);
  });
});

describe('a reader that is slow or busy', () => {
  const request: ReadPagesRequest = { requestId: 'request-1', file: new Uint8Array(), firstPage: 1, lastPage: 1 };
  const answer: ReadPagesResult = { pageCount: 1, pages: [], refusedPages: [] };

  it('is asked again, and the page is read when a later try answers', async () => {
    let tries = 0;
    const readPages = async () => {
      tries += 1;
      if (tries < 3) throw new DocumentRefusedError('timeout');
      return answer;
    };

    assert.equal(await readRange({ readPages, retryDelaysMs: [0, 0, 0] }, request), answer);
    assert.equal(tries, 3);
  });

  it('fails as "not prepared just now" when every try is slow', async () => {
    let tries = 0;
    const readPages = async (): Promise<ReadPagesResult> => {
      tries += 1;
      throw new DocumentRefusedError('busy');
    };

    await assert.rejects(readRange({ readPages, retryDelaysMs: [0, 0] }, request), (error: unknown) =>
      error instanceof PageStoreFailure && error.failureCode === 'reader_unavailable');
    assert.equal(tries, 3);
  });

  it('is not asked again for a file it cannot read', async () => {
    let tries = 0;
    const readPages = async (): Promise<ReadPagesResult> => {
      tries += 1;
      throw new DocumentRefusedError('encrypted');
    };

    await assert.rejects(readRange({ readPages, retryDelaysMs: [0, 0] }, request), (error: unknown) =>
      error instanceof PageStoreFailure && error.failureCode === 'unreadable');
    assert.equal(tries, 1);
  });
});
