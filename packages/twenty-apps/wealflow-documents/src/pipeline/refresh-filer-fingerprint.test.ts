import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DocumentRefusedError, type ReadPagesRequest, type ShownPage } from '../sin-gate/gate.ts';
import { readSealedFingerprint, sealFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { RANGE_START_LIMIT_MS, READER_NOT_CONFIGURED } from './read-document.ts';
import { REFRESH_EVENT, type RefreshDependencies, refreshFilerFingerprint, type RefreshState } from './refresh-filer-fingerprint.ts';

const DOCUMENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const BODY = { documentId: DOCUMENT_ID };
const FILER = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
const ANOTHER = { keyId: 'abcdefgh', hash: 'a'.repeat(64) };
const SEAL_KEY = 's'.repeat(32);
const SEALED = sealFingerprint(DOCUMENT_ID, FILER, SEAL_KEY);
const READ: RefreshState = { pagesReadAt: 'a-time', sinFingerprint: null, refusedPages: [], personId: null };

const sin = (line: number) => ({ text: '***-***-***', line: `s${line}`, boxX: 0.05, boxY: 0.2 + line * 0.3, boxWidth: 0.5, boxHeight: 0.1 });
// a T1 return's foot: its form code and its place on the form, as #1041's marks read them
const t1Foot = (placeOnForm: number) =>
  ['5000-R', 'E', '(24)', 'Page', String(placeOnForm), 'of', '8'].map((text, at) => ({ text, line: 'foot', boxX: 0.05 + at * 0.1, boxY: 0.95, boxWidth: 0.08, boxHeight: 0.02 }));
const pageOf = (pageNumber: number, fingerprints: (typeof FILER)[], placeOnForm?: number): ShownPage => ({
  pageNumber,
  dataUrl: 'data:image/png;base64,',
  widthPx: 10,
  heightPx: 10,
  words: [
    { text: 'Statement', line: 'l0', boxX: 0.05, boxY: 0.05, boxWidth: 0.2, boxHeight: 0.05 },
    ...fingerprints.map((_, at) => sin(at)),
    ...(placeOnForm === undefined ? [] : t1Foot(placeOnForm)),
  ],
  sinFingerprints: fingerprints.map((fingerprint, at) => ({ ...fingerprint, wordIndexes: [1 + at] })),
});

type Setup = {
  state?: RefreshState | undefined;
  pageCount?: number;
  sins?: Record<number, (typeof FILER)[]>;
  // pages of a T1 return, by their place on its form
  t1Pages?: Record<number, number>;
  refusedPages?: number[];
  sealKey?: string | undefined;
  readerConfigured?: boolean;
  fills?: boolean;
  clock?: () => number;
  readPages?: RefreshDependencies['readPages'];
};

// Every call the refresh can make is named in `calls`: it has no other way to write.
const harness = (setup: Setup = {}) => {
  const calls: string[] = [];
  const lines: string[] = [];
  const stored: string[] = [];
  const asked: Pick<ReadPagesRequest, 'firstPage' | 'lastPage' | 'requestId'>[] = [];
  const pageCount = setup.pageCount ?? 6;
  const dependencies: RefreshDependencies = {
    readStateAsCaller: async (documentId) => {
      calls.push(`state ${documentId}`);
      return 'state' in setup ? setup.state : READ;
    },
    readDocument: async (documentId) => {
      calls.push(`file ${documentId}`);
      return { bytes: new Uint8Array([1, 2, 3]) };
    },
    readPages:
      setup.readPages ??
      (async ({ firstPage, lastPage, requestId, file }) => {
        calls.push(`reader ${firstPage}-${lastPage}`);
        asked.push({ firstPage, lastPage, requestId });
        assert.deepEqual([...file], [1, 2, 3]);
        const numbers = Array.from({ length: lastPage - firstPage + 1 }, (_, at) => firstPage + at);
        const refusedPages = numbers.filter((pageNumber) => setup.refusedPages?.includes(pageNumber));
        const pages = numbers.filter((pageNumber) => !refusedPages.includes(pageNumber)).map((pageNumber) => pageOf(pageNumber, setup.sins?.[pageNumber] ?? [], setup.t1Pages?.[pageNumber]));
        return { pageCount, pages, refusedPages };
      }),
    storeFingerprint: async (documentId, sealed) => {
      calls.push(`store ${documentId}`);
      stored.push(sealed);
      return setup.fills ?? true;
    },
    readerConfigured: () => setup.readerConfigured ?? true,
    readSealKey: () => ('sealKey' in setup ? setup.sealKey : SEAL_KEY),
    newRequestId: () => 'read-refresh',
    now: setup.clock,
    logger: { info: (line) => lines.push(line) },
  };
  return { calls, lines, stored, asked, dependencies };
};

describe('working the filer’s fingerprint out again (#816)', () => {
  // #1048: with no identification page, every page is read, since one may still come
  it('stores it sealed to the document, from the first page that names a filer, once no identification page came', async () => {
    const { calls, stored, asked, lines, dependencies } = harness({ pageCount: 10, sins: { 3: [FILER], 9: [ANOTHER] } });

    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: true, outcome: 'stored', pagesRead: 10 });

    assert.deepEqual(stored, [SEALED]);
    assert.deepEqual(readSealedFingerprint(DOCUMENT_ID, stored[0], SEAL_KEY), FILER);
    // the same ranges a reading asks for: the first page alone, then four at a time
    assert.deepEqual(asked, [
      { firstPage: 1, lastPage: 1, requestId: 'read-refresh' },
      { firstPage: 2, lastPage: 5, requestId: 'read-refresh' },
      { firstPage: 6, lastPage: 9, requestId: 'read-refresh' },
      { firstPage: 10, lastPage: 10, requestId: 'read-refresh' },
    ]);
    assert.deepEqual(calls, [`state ${DOCUMENT_ID}`, `file ${DOCUMENT_ID}`, 'reader 1-1', 'reader 2-5', 'reader 6-9', 'reader 10-10', `store ${DOCUMENT_ID}`]);
    assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ event: REFRESH_EVENT, outcome: 'stored', pagesRead: 10 }]);
  });

  it('stores a T1 identification page’s filer having read to the last page', async () => {
    const { asked, stored, dependencies } = harness({ pageCount: 24, sins: { 1: [FILER], 2: [ANOTHER] }, t1Pages: { 1: 1, 2: 2 } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: true, outcome: 'stored', pagesRead: 24 });
    assert.equal(asked.length, 7);
    assert.deepEqual(stored, [SEALED]);
  });

  // CR-2 B1 on #1050: a document read before #1048 holds no fingerprint even when it ended several
  it('stores nothing from a file holding two returns, each page 1 naming its own filer', async () => {
    const { asked, calls, dependencies } = harness({ pageCount: 12, sins: { 1: [FILER], 9: [ANOTHER] }, t1Pages: { 1: 1, 2: 2, 9: 1, 10: 2 } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'several', pagesRead: 9 });
    assert.equal(asked.length, 3, 'no range after the one that settled it');
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  it('stores the filer of a file holding the same return twice', async () => {
    const { stored, dependencies } = harness({ pageCount: 12, sins: { 1: [FILER], 9: [FILER] }, t1Pages: { 1: 1, 2: 2, 9: 1, 10: 2 } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: true, outcome: 'stored', pagesRead: 12 });
    assert.deepEqual(stored, [SEALED]);
  });

  // #1048: the 11-18 case, a summary page with the spouse's SIN beside the filer's
  it('takes the identification page’s filer over a summary page before it that shows two', async () => {
    const { asked, stored, dependencies } = harness({ pageCount: 24, sins: { 1: [ANOTHER, FILER], 3: [FILER], 6: [ANOTHER] }, t1Pages: { 3: 1, 4: 2 } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: true, outcome: 'stored', pagesRead: 24 });
    assert.equal(asked.length, 7);
    assert.deepEqual(stored, [SEALED]);
  });

  it('stores nothing from a T1 whose identification page is refused, though a page before it names one filer', async () => {
    const { calls, dependencies } = harness({ pageCount: 6, refusedPages: [3], sins: { 1: [FILER] }, t1Pages: { 4: 2, 5: 3 } });
    // page 4 prints the form's page 2, so refused page 3 is its page 1: nothing after it can change that
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'page_not_seen', pagesRead: 5 });
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  // CR-2 low on #1050: a second return's page 1 refused after the first return's chose
  it('stores nothing when a second return’s page 1 is refused, proven by the page 2 in the next range', async () => {
    const { calls, dependencies } = harness({ pageCount: 12, refusedPages: [9], sins: { 1: [FILER] }, t1Pages: { 1: 1, 2: 2, 10: 2 } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'page_not_seen', pagesRead: 12 });
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  it('stores nothing when the first page to show a SIN shows two', async () => {
    const { calls, dependencies } = harness({ sins: { 2: [FILER, ANOTHER], 3: [FILER] } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'several', pagesRead: 6 });
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  it('stores nothing when no page names a filer, having read every page once', async () => {
    const { asked, calls, dependencies } = harness({ pageCount: 6, refusedPages: [2] });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'no_filer', pagesRead: 6 });
    assert.deepEqual(asked.map(({ firstPage, lastPage }) => [firstPage, lastPage]), [[1, 1], [2, 5], [6, 6]]);
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  // a refused page shows nothing, so it may be the filer's own page
  it('stores nothing when a page before the deciding page is refused', async () => {
    const cases: Setup[] = [
      { refusedPages: [1], sins: { 2: [ANOTHER], 3: [FILER] } },
      { refusedPages: [1], sins: { 2: [FILER] } },
      { refusedPages: [3], sins: { 4: [FILER] } },
      // the reading withdrew page 1 after showing it: the reader shows it again here, the document says refused
      { state: { ...READ, refusedPages: ['1'] }, sins: { 2: [FILER] } },
    ];
    for (const setup of cases) {
      const { asked, calls, dependencies } = harness({ pageCount: 24, ...setup });
      assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'page_not_seen', pagesRead: 24 });
      assert.equal(asked.length, 7);
      assert.equal(calls.some((call) => call.startsWith('store')), false);
    }
  });

  // a page the reading withdrew: the reader shows it again here, with the SIN it holds (CR-1 on #822)
  it('stores nothing from a page the reading withdrew', async () => {
    const withdrawn: [string, Record<number, (typeof FILER)[]>][] = [
      ['1', { 1: [ANOTHER] }],
      ['3', { 3: [ANOTHER], 4: [FILER] }],
    ];
    for (const [refused, sins] of withdrawn) {
      const { calls, dependencies } = harness({ pageCount: 24, state: { ...READ, refusedPages: [refused] }, sins });
      const outcome = await refreshFilerFingerprint(BODY, dependencies);
      assert.equal(outcome.ok === false && outcome.code, 'page_not_seen');
      assert.equal(calls.some((call) => call.startsWith('store')), false);
    }
  });

  it('still stores when the refused page comes after the deciding page', async () => {
    const { stored, dependencies } = harness({ pageCount: 24, refusedPages: [3], sins: { 2: [FILER], 4: [ANOTHER] } });
    const later = harness({ pageCount: 24, state: { ...READ, refusedPages: ['9'] }, sins: { 2: [FILER] } });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: true, outcome: 'stored', pagesRead: 24 });
    assert.deepEqual(await refreshFilerFingerprint(BODY, later.dependencies), { ok: true, outcome: 'stored', pagesRead: 24 });
    assert.deepEqual([stored, later.stored], [[SEALED], [SEALED]]);
  });

  const refusals: [string, unknown, Setup, string][] = [
    ['a body with no document id', {}, {}, 'bad_request'],
    ['an id that is not one', { documentId: 'document-1' }, {}, 'bad_request'],
    ['no body', undefined, {}, 'bad_request'],
    ['a document the caller cannot see', BODY, { state: undefined }, 'not_found'],
    ['a document still being read', BODY, { state: { ...READ, pagesReadAt: null } }, 'still_reading'],
    ['a document that has one', BODY, { state: { ...READ, sinFingerprint: SEALED } }, 'already_set'],
    ['a document that holds anything at all in the field', BODY, { state: { ...READ, sinFingerprint: 'x' } }, 'already_set'],
    // #825: a NEGATIVE: a confirmed document's fingerprint would skip the confirm route's SIN check
    ['a document already linked to a person', BODY, { state: { ...READ, personId: 'person-1' } }, 'already_linked'],
    ['a document linked to a person by an id of any shape', BODY, { state: { ...READ, personId: '' } }, 'already_linked'],
    ['no seal key', BODY, { sealKey: undefined }, 'no_seal_key'],
    ['no reader', BODY, { readerConfigured: false }, READER_NOT_CONFIGURED],
  ];
  for (const [name, body, setup, code] of refusals) {
    it(`refuses ${name} before the file or the reader is touched`, async () => {
      const { calls, lines, dependencies } = harness({ sins: { 1: [FILER] }, ...setup });
      assert.deepEqual(await refreshFilerFingerprint(body, dependencies), { ok: false, code, pagesRead: 0 });
      assert.deepEqual(calls.filter((call) => !call.startsWith('state')), []);
      assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ event: REFRESH_EVENT, outcome: code, pagesRead: 0 }]);
    });
  }

  it('fills an empty text the same as an empty field', async () => {
    const { stored, dependencies } = harness({ state: { ...READ, sinFingerprint: '' }, sins: { 1: [FILER] } });
    assert.equal((await refreshFilerFingerprint(BODY, dependencies)).ok, true);
    assert.deepEqual(stored, [SEALED]);
  });

  it('says so when a reading filled the field meanwhile', async () => {
    const { dependencies } = harness({ sins: { 1: [FILER] }, fills: false });
    assert.deepEqual(await refreshFilerFingerprint(BODY, dependencies), { ok: false, code: 'changed_meanwhile', pagesRead: 6 });
  });

  it('stores nothing when the reader refuses the file, fails, or changes its page count', async () => {
    const failing: RefreshDependencies['readPages'][] = [
      async () => {
        throw new DocumentRefusedError('encrypted');
      },
      async () => {
        throw new Error('the reader went away');
      },
      async ({ firstPage, lastPage }) => ({ pageCount: firstPage === 1 ? 6 : 7, pages: [pageOf(lastPage, [])], refusedPages: [] }),
    ];
    for (const readPages of failing) {
      const { calls, dependencies } = harness({ readPages });
      const outcome = await refreshFilerFingerprint(BODY, dependencies);
      assert.equal(outcome.ok, false);
      assert.equal(!outcome.ok && outcome.code, 'reader_failed');
      assert.equal(calls.some((call) => call.startsWith('store')), false);
    }
  });

  it('stops asking for ranges once the run is out of time', async () => {
    let now = 0;
    const { asked, calls, dependencies } = harness({
      pageCount: 24,
      clock: () => {
        now += RANGE_START_LIMIT_MS / 2;
        return now;
      },
    });
    const outcome = await refreshFilerFingerprint(BODY, dependencies);
    assert.equal(!outcome.ok && outcome.code, 'out_of_time');
    assert.equal(asked.length, 1);
    assert.equal(calls.some((call) => call.startsWith('store')), false);
  });

  it('never logs or returns a fingerprint, a seal or a file name', async () => {
    const { lines, dependencies } = harness({ sins: { 1: [FILER] } });
    const outcome = await refreshFilerFingerprint(BODY, dependencies);
    const said = [...lines, JSON.stringify(outcome)].join('\n');
    assert.equal(said.includes(FILER.hash) || said.includes(FILER.keyId) || said.includes(SEALED), false);
    assert.equal(/[0-9]{9}/.test(said), false);
  });
});
