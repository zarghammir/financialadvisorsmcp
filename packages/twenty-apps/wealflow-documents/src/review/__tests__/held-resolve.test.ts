import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { approveAllDoneWords, decidedWords, RESOLVE_HINT_WORDS, resolveHintWords, rowDecidedWords } from '../check-answers-words.ts';
import { bulkRowCounts, isSinFact, REFUSAL_WORDS, type PaneFact } from '../facts-pane-model.ts';
import { guardFactCreate } from '../guard-fact-create.ts';
import { FACT_GUARD_WRITE, guardFactReview } from '../guard-fact-review.ts';
import { guardFactWrite, type GuardedFact } from '../guard-fact-write.ts';
import { handleReviewRequest, type ReviewDependencies } from '../handle-review-request.ts';
import { approvesNothing } from '../held-facts.ts';
import { approveAllOnLines, approveAllSkipped, readyOnLines } from '../line-rows.ts';
import { BLANK_ON_PAGE_REASON, LINE_REFERENCE_REASON, NOT_ON_PAGE_REASON, resolveBodies, resolveTargets } from '../review-calls.ts';
import { type ReviewableFact, type ReviewPatch } from '../review-decision.ts';

// #1220. Synthetic only.
const KEY = 'r'.repeat(32);
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-23T18:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOLD = 'The only number on this row comes right after a line or box word, so it may name a line, not be the amount. Check it on the page.';

const fact = (n: number, overrides: Partial<ReviewableFact> = {}): ReviewableFact => ({
  id: id(n),
  extractedValue: `${n}00.00`,
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  documentId: DOCUMENT_ID,
  fieldName: `t1.line_${10000 + n}_amount`,
  pageNumber: 1,
  ...overrides,
});

const paneFact = (one: ReviewableFact): PaneFact => ({
  fieldName: '',
  boxX: null,
  boxY: null,
  boxWidth: null,
  boxHeight: null,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  ...one,
  pageNumber: one.pageNumber ?? null,
} as PaneFact);

const fakeStore = (facts: ReviewableFact[]) => {
  const writes: { factId: string; patch: ReviewPatch }[] = [];
  const dependencies: ReviewDependencies = {
    callerCanUpdateFacts: async () => true,
    loadFactAsCaller: async (factId) => facts.find((item) => item.id === factId),
    listDocumentFactsAsCaller: async (documentId) => (documentId === DOCUMENT_ID ? { facts, complete: true } : undefined),
    writeFact: async (factId, patch) => {
      writes.push({ factId, patch });
    },
  };
  return { dependencies, writes };
};

const run = (body: unknown, store: ReturnType<typeof fakeStore>) =>
  handleReviewRequest({ body, actorId: ADVISOR, sealKey: KEY, now: NOW, dependencies: store.dependencies });

describe('a held row with no amount (#1220)', () => {
  it('a value is any text once trimmed: 0 and 0.00 are values, empty and spaces are not', () => {
    for (const value of ['0', '0.00', '-0', ' 0 ']) assert.equal(approvesNothing({ extractedValue: value }), false, value);
    for (const value of [null, '', '   ']) assert.equal(approvesNothing({ extractedValue: value }), true, String(value));
    for (const extractionState of [null, 'present', 'unreadable']) assert.equal(approvesNothing({ extractedValue: '', extractionState }), true, String(extractionState));
  });

  it('a blank the reader verified is left to its own ticket: its Approve goes through as before', async () => {
    assert.equal(approvesNothing({ extractedValue: '', extractionState: 'blank' }), false);
    const store = fakeStore([fact(1, { extractedValue: '', extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' })]);
    assert.equal((await run({ action: 'approve', factId: id(1) }, store)).ok, true);
    assert.equal(store.writes[0]?.patch.status, 'APPROVED');
  });

  it('NEGATIVE: the route refuses Approve on a held fact with no value, and writes nothing', async () => {
    for (const extractedValue of [null, '', '  ']) {
      const store = fakeStore([fact(1, { extractedValue, holdReason: HOLD })]);
      assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store), { ok: false, code: 'no_value' });
      assert.equal(store.writes.length, 0);
    }
  });

  it('NEGATIVE: the route refuses Approve on any fact with no value, held or not, even with an earlier edit on it', async () => {
    const store = fakeStore([fact(1, { extractedValue: '', holdReason: null, editedValue: '500.00' })]);
    assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store), { ok: false, code: 'no_value' });
    assert.equal(store.writes.length, 0);
  });

  it('approves a held 0 and a held 0.00 as values', async () => {
    for (const extractedValue of ['0', '0.00']) {
      const store = fakeStore([fact(1, { extractedValue, holdReason: HOLD })]);
      const answer = await run({ action: 'approve', factId: id(1) }, store);
      assert.equal(answer.ok, true, extractedValue);
      assert.equal(store.writes[0]?.patch.status, 'APPROVED');
    }
  });

  it('Fix, line reference and blank on the page still decide a held fact with no value', async () => {
    const cases = [
      { body: { action: 'edit', factId: id(1), value: '1500.00' }, status: 'EDITED', editedValue: '1500.00', rejectReason: null },
      { body: { action: 'reject', factId: id(1), reason: LINE_REFERENCE_REASON }, status: 'REJECTED', editedValue: null, rejectReason: LINE_REFERENCE_REASON },
      { body: { action: 'reject', factId: id(1), reason: BLANK_ON_PAGE_REASON }, status: 'REJECTED', editedValue: null, rejectReason: BLANK_ON_PAGE_REASON },
    ];
    for (const { body, status, editedValue, rejectReason } of cases) {
      const store = fakeStore([fact(1, { extractedValue: '', holdReason: HOLD })]);
      assert.equal((await run(body, store)).ok, true);
      const { patch } = store.writes[0]!;
      assert.deepEqual({ status: patch.status, editedValue: patch.editedValue, rejectReason: patch.rejectReason }, { status, editedValue, rejectReason });
    }
  });

  it('the three fixed reasons are three different words, none a reason the old reject list offered for something else', () => {
    assert.equal(new Set([NOT_ON_PAGE_REASON, LINE_REFERENCE_REASON, BLANK_ON_PAGE_REASON]).size, 3);
    assert.equal(LINE_REFERENCE_REASON, 'A line reference, not the amount');
    assert.equal(BLANK_ON_PAGE_REASON, 'Blank on the page');
  });

  it('a resolve sends one sealed reject per value, its same-amount copies with it', () => {
    const row = paneFact(fact(1, { extractedValue: '30300', holdReason: HOLD, fieldName: 't1.line_30300_x' }));
    const copy = paneFact(fact(2, { extractedValue: '30300', fieldName: 't1.line_30300_x.on_summary', pageNumber: 4 }));
    assert.deepEqual(resolveBodies(row, [row, copy], LINE_REFERENCE_REASON), [
      { action: 'reject', factId: id(1), reason: LINE_REFERENCE_REASON },
      { action: 'reject', factId: id(2), reason: LINE_REFERENCE_REASON },
    ]);
  });

  it('Approve all takes held rows with a value and skips the ones with none; Approve ready never takes one with none', () => {
    const facts = [
      fact(1),
      fact(2, { holdReason: HOLD }),
      fact(3, { extractedValue: '', holdReason: HOLD }),
      fact(4, { extractedValue: '0', holdReason: HOLD }),
      fact(5, { extractedValue: null, holdReason: 'Every notice prints this line, but the reader didn’t find it in this file. Check the notice.' }),
      fact(6, { extractedValue: '' }),
    ].map(paneFact);
    assert.deepEqual(approveAllOnLines(facts, isSinFact).map((one) => one.id), [id(1), id(2), id(4)]);
    assert.deepEqual(approveAllSkipped(facts, isSinFact).map((one) => one.id), [id(3), id(5), id(6)]);
    assert.deepEqual(readyOnLines(facts).ready.map((one) => one.id), [id(1)]);
  });

  it('the route approves the set the pane showed and says how many it skipped; an old pane that sent the empty ones is refused whole', async () => {
    const facts = [fact(1), fact(2, { holdReason: HOLD }), fact(3, { extractedValue: '', holdReason: HOLD }), fact(4, { extractedValue: '0.00', holdReason: HOLD })];
    const store = fakeStore(facts);
    const answer = await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: [id(1), id(2), id(4)] }, store);
    assert.ok(answer.ok);
    assert.deepEqual(answer.decided.map((one) => one.id), [id(1), id(2), id(4)]);
    assert.equal(answer.skippedCount, 1);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1), id(2), id(4)]);

    const old = fakeStore(facts);
    assert.deepEqual(await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: facts.map((one) => one.id) }, old), { ok: false, code: 'stale_pane' });
    assert.equal(old.writes.length, 0);
  });

  it('the screen says how many it approved and how many it skipped, in plain words', () => {
    assert.equal(approveAllDoneWords(12, 0, 3), 'Approved 12. Skipped 3 with no amount; check them one by one.');
    assert.equal(approveAllDoneWords(1, 0, 1), 'Approved 1. Skipped 1 with no amount; check it on its own.');
    assert.equal(approveAllDoneWords(12, 1, 3), 'Approved 12. Skipped 3 with no amount; check them one by one. 1 still needs its own Approve.');
    assert.equal(approveAllDoneWords(12, 0), 'Approved 12.');
    const after = [
      { ...fact(1), status: 'APPROVED', reviewedAt: NOW.toISOString() },
      fact(3, { extractedValue: '', holdReason: HOLD }),
      fact(5, { extractedValue: '', holdReason: HOLD, fieldName: 't1.line_10500_other' }),
    ].map(paneFact);
    assert.deepEqual(bulkRowCounts([id(1)], after), { approved: 1, waiting: 2, skipped: 2 });
    assert.equal(REFUSAL_WORDS.no_value, 'There’s no amount to approve. Press Fix to type it, or to say it’s a line reference or blank on the page.');
  });

  it('a decided row says which way it was resolved', () => {
    const decided = (rejectReason: string) => ({ status: 'REJECTED', reviewedAt: NOW.toISOString(), rejectReason });
    assert.equal(rowDecidedWords([decided(LINE_REFERENCE_REASON)]), 'Line reference');
    assert.equal(rowDecidedWords([decided(BLANK_ON_PAGE_REASON)]), 'Blank on the page');
    assert.equal(rowDecidedWords([decided(NOT_ON_PAGE_REASON)]), 'Not on the page');
    assert.equal(rowDecidedWords([decided('Wrong value')]), 'Rejected');
    assert.equal(decidedWords(decided(LINE_REFERENCE_REASON)), 'Line reference');
    assert.equal(decidedWords(decided(BLANK_ON_PAGE_REASON)), 'Blank on the page');
  });
});

const guarded: GuardedFact = {
  status: 'PENDING',
  extractedValue: '',
  fieldName: 'noa.line_42000_net_federal_tax',
  subject: null,
  partyIndex: null,
  editedValue: null,
  rejectReason: null,
  reviewedById: null,
  reviewedAt: null,
  reviewRound: null,
  reviewSeal: null,
};

describe('a direct write that approves nothing (#1220)', () => {
  it('NEGATIVE: a member who sets APPROVED on a fact with no value outside the route sends it back to review', () => {
    for (const extractedValue of [null, '', ' ']) {
      const verdict = guardFactWrite({
        factId: id(1),
        workspaceMemberId: ADVISOR,
        updatedFields: ['status'],
        before: { ...guarded, extractedValue },
        after: { ...guarded, extractedValue, status: 'APPROVED' },
        now: NOW,
        sealKey: KEY,
      });
      assert.ok(verdict.kind === 'clear', String(extractedValue));
      assert.equal(verdict.patch.status, 'PENDING');
    }
  });

  it('NEGATIVE: a member who creates a fact already APPROVED with no value gets it back to review', () => {
    const verdict = guardFactCreate({ factId: id(1), workspaceMemberId: ADVISOR, after: { ...guarded, status: 'APPROVED' }, now: NOW, sealKey: KEY });
    assert.ok(verdict.kind === 'clear');
    assert.equal(verdict.patch.status, 'PENDING');
  });

  it('a member who sets APPROVED on a 0 is restamped as before', () => {
    const verdict = guardFactWrite({
      factId: id(1),
      workspaceMemberId: ADVISOR,
      updatedFields: ['status'],
      before: { ...guarded, extractedValue: '0' },
      after: { ...guarded, extractedValue: '0', status: 'APPROVED' },
      now: NOW,
      sealKey: KEY,
    });
    assert.equal(verdict.kind, 'restamp');
  });

  it('a member who sets APPROVED on a reader-verified blank is restamped as before', () => {
    const verdict = guardFactWrite({
      factId: id(1),
      workspaceMemberId: ADVISOR,
      updatedFields: ['status'],
      before: { ...guarded, extractionState: 'blank' },
      after: { ...guarded, extractionState: 'blank', status: 'APPROVED' },
      now: NOW,
      sealKey: KEY,
    });
    assert.equal(verdict.kind, 'restamp');
  });

  it('an earlier APPROVED with no value is never changed after the fact by an unrelated stamp write', () => {
    const verdict = guardFactWrite({
      factId: id(1),
      workspaceMemberId: ADVISOR,
      updatedFields: ['reviewedAt'],
      before: { ...guarded, status: 'APPROVED' },
      after: { ...guarded, status: 'APPROVED' },
      now: NOW,
      sealKey: KEY,
    });
    assert.equal(verdict.kind, 'restamp');
  });
});

// The review of #1223: a line's years, the skipped count and the screen's words.
describe('a held row with no amount, after review (#1220)', () => {
  it('NEGATIVE: on a line with one year read and one empty, a resolve takes only the empty year', () => {
    const read = paneFact(fact(1, { fieldName: 't1.line_30300_amount', valueYear: 2024, holdReason: HOLD }));
    const empty = paneFact(fact(2, { fieldName: 't1.line_30300_amount', valueYear: 2023, extractedValue: '', holdReason: HOLD }));
    assert.deepEqual(resolveTargets([read, empty]).map((one) => one.id), [id(2)]);
    // the year with its amount read is never among the rejects sent
    const bodies = resolveTargets([read, empty]).flatMap((one) => resolveBodies(one, [read, empty], BLANK_ON_PAGE_REASON));
    assert.deepEqual(bodies.map((body) => body.factId), [id(2)]);
    // every year empty: all of them; none empty (a held line-reference reading): all of them
    const emptyToo = paneFact(fact(3, { fieldName: 't1.line_30300_amount', extractedValue: ' ', holdReason: HOLD }));
    assert.deepEqual(resolveTargets([empty, emptyToo]).map((one) => one.id), [id(2), id(3)]);
    assert.deepEqual(resolveTargets([read]).map((one) => one.id), [id(1)]);
    // a reader-verified blank is a year with a settled reading, not one with none
    const readerBlank = paneFact(fact(4, { extractedValue: '', extractionState: 'blank' }));
    assert.deepEqual(resolveTargets([read, readerBlank]).map((one) => one.id), [id(1), id(4)]);
  });

  it('NEGATIVE: an empty SIN row is not counted as skipped, so the screen and the route say the same number', async () => {
    const facts = [
      fact(1),
      fact(2, { extractedValue: '', holdReason: HOLD }),
      fact(3, { fieldName: 't1.identification.sin', extractedValue: '', holdReason: HOLD }),
    ];
    assert.deepEqual(approveAllSkipped(facts.map(paneFact), isSinFact).map((one) => one.id), [id(2)]);
    const store = fakeStore(facts);
    const answer = await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: approveAllOnLines(facts.map(paneFact), isSinFact).map((one) => one.id) }, store);
    assert.ok(answer.ok);
    const after = facts.map(paneFact).map((one) => (one.id === id(1) ? { ...one, status: 'APPROVED', reviewedAt: NOW.toISOString() } : one));
    const rows = bulkRowCounts([id(1)], after);
    assert.equal(rows.skipped, answer.skippedCount);
    assert.deepEqual(rows, { approved: 1, waiting: 2, skipped: 1 });
    // the SIN row is the one that still needs its own Approve
    assert.equal(approveAllDoneWords(rows.approved, rows.waiting - rows.skipped, rows.skipped), 'Approved 1. Skipped 1 with no amount; check it on its own. 1 still needs its own Approve.');
  });

  it('an out-of-date list says to reload the page', () => {
    assert.match(REFUSAL_WORDS.stale_pane, /reload the page/);
  });

  it('one line under Fix tells not on the page from blank on the page, and says when only one year is saved', () => {
    assert.equal(RESOLVE_HINT_WORDS, 'Not on the page: the line isn’t printed. Blank on the page: it’s printed with no amount.');
    assert.equal(resolveHintWords(false), RESOLVE_HINT_WORDS);
    assert.equal(resolveHintWords(true), `${RESOLVE_HINT_WORDS} A line reference or blank is saved only for the year with no amount.`);
  });
});

// The second review of #1223: the two paths no test reached.
describe('a held row with no amount, the paths around the route (#1220)', () => {
  afterEach(() => mock.restoreAll());

  it('Approve all in parts says how many it skipped on every part', async () => {
    const facts = [fact(1), fact(2, { holdReason: HOLD }), fact(3, { extractedValue: '', holdReason: HOLD }), fact(4, { extractedValue: '0.00', holdReason: HOLD }), fact(5, { extractedValue: null })];
    const store = fakeStore(facts);
    const shown = [id(1), id(2), id(4)];
    for (const partIds of [[id(1)], [id(2), id(4)]]) {
      const answer = await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: shown, partIds }, store);
      assert.ok(answer.ok);
      assert.deepEqual(answer.decided.map((one) => one.id), partIds);
      assert.equal(answer.skippedCount, 2);
    }
    assert.deepEqual(store.writes.map((write) => write.factId), shown);
  });

  it('the guard reads the stored extraction state: a member Approve on a reader-verified blank is restamped, one on a value nobody read is cleared', async () => {
    const keyBefore = process.env.WEALFLOW_REVIEW_SEAL_KEY;
    process.env.WEALFLOW_REVIEW_SEAL_KEY = KEY;
    const writes: { factId: string; data: Record<string, unknown> }[] = [];
    mock.method(FACT_GUARD_WRITE, 'update', async (factId: string, data: Record<string, unknown>) => {
      writes.push({ factId, data });
    });
    mock.method(console, 'warn', () => undefined);
    try {
      const saved = { id: id(7), fieldName: 't1.line_10700_amount', subject: 'HOLDER', partyIndex: null, extractedValue: '', editedValue: null, rejectReason: null, reviewedById: null, reviewedAt: null, reviewRound: null, reviewSeal: null };
      const event = (extractionState: string | null) =>
        ({
          workspaceMemberId: ADVISOR,
          properties: { before: { ...saved, status: 'PENDING', extractionState }, after: { ...saved, status: 'APPROVED', extractionState }, updatedFields: ['status'] },
        }) as unknown as Parameters<typeof guardFactReview>[0];
      assert.deepEqual(await guardFactReview(event('blank')), { verdict: 'restamp' });
      assert.equal(writes[0]?.data.reviewedById, ADVISOR);
      // NEGATIVE: the same write with no blank state read goes back to review
      assert.deepEqual(await guardFactReview(event(null)), { verdict: 'clear' });
      assert.equal(writes[1]?.data.status, 'PENDING');
    } finally {
      if (keyBefore === undefined) delete process.env.WEALFLOW_REVIEW_SEAL_KEY;
      else process.env.WEALFLOW_REVIEW_SEAL_KEY = keyBefore;
    }
  });
});
