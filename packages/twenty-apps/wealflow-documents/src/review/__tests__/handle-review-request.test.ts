import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RULES_HOLDS } from '../../extract/compare-t1-lines.ts';
import { handleReviewRequest, type ReviewDependencies } from '../handle-review-request.ts';
import { type ReviewableFact, type ReviewPatch } from '../review-decision.ts';
import { FACT_FIELDS, toReviewableFact } from '../review-fact-read.ts';
import { verifyReviewSeal } from '../review-seal.ts';

// Synthetic only.
const KEY = 'r'.repeat(32);
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const COLLEAGUE = '55555555-5555-4555-8555-555555555555';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-09T18:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const fact = (n: number, overrides: Partial<ReviewableFact> = {}): ReviewableFact => ({
  id: id(n),
  extractedValue: `${n}00`,
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  ...overrides,
});

const fakeStore = (
  facts: ReviewableFact[],
  { complete = true, canUpdate = true, failWriteAt = -1 }: { complete?: boolean; canUpdate?: boolean; failWriteAt?: number } = {},
) => {
  const writes: { factId: string; patch: ReviewPatch }[] = [];
  const dependencies: ReviewDependencies = {
    callerCanUpdateFacts: async () => canUpdate,
    loadFactAsCaller: async (factId) => facts.find((item) => item.id === factId),
    listDocumentFactsAsCaller: async (documentId) =>
      documentId === DOCUMENT_ID
        ? { facts, complete }
        : undefined,
    writeFact: async (factId, patch) => {
      // A GraphQL error that echoes its input, seal included.
      if (writes.length === failWriteAt) throw new Error(`got invalid value ${JSON.stringify(patch)}`);
      writes.push({ factId, patch });
    },
  };
  return { dependencies, writes };
};

// What the pane sends: the ready values it was showing when the reviewer pressed the button.
const approveShown = (...shown: string[]) => ({ action: 'approveReady', documentId: DOCUMENT_ID, factIds: shown });

const run = (body: unknown, store: ReturnType<typeof fakeStore>, overrides = {}) =>
  handleReviewRequest({
    body,
    actorId: ADVISOR,
    sealKey: KEY,
    now: NOW,
    dependencies: store.dependencies,
    ...overrides,
  });

describe('review route', () => {
  it('refuses a caller who is not a member, and writes nothing', async () => {
    const store = fakeStore([fact(1)]);
    assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store, { actorId: null }), {
      ok: false,
      code: 'no_member',
    });
    assert.equal(store.writes.length, 0);
  });

  it('refuses when no seal key is set, and writes nothing', async () => {
    const store = fakeStore([fact(1)]);
    assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store, { sealKey: undefined }), {
      ok: false,
      code: 'not_set_up',
    });
    assert.equal(store.writes.length, 0);
  });

  it('refuses a member whose role can only read facts, and writes nothing', async () => {
    const store = fakeStore([fact(1), fact(2)], { canUpdate: false });
    assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store), { ok: false, code: 'not_allowed' });
    assert.deepEqual(await run(approveShown(id(1), id(2)), store), {
      ok: false,
      code: 'not_allowed',
    });
    assert.equal(store.writes.length, 0);
  });

  it('answers a failed write with a code, never the error, which can carry the seal', async () => {
    for (const body of [{ action: 'approve', factId: id(1) }, approveShown(id(1), id(2))]) {
      const store = fakeStore([fact(1), fact(2)], { failWriteAt: body.action === 'approve' ? 0 : 1 });
      const response = await run(body, store);
      assert.deepEqual(response, { ok: false, code: 'write_failed' });
      assert.equal(JSON.stringify(response).includes('reviewSeal'), false);
    }
  });

  it('refuses an edit or a reason that shows a SIN before reading the fact, and writes nothing', async () => {
    const store = fakeStore([fact(3)]);
    let reads = 0;
    const loadFactAsCaller = async (factId: string) => {
      reads += 1;
      return store.dependencies.loadFactAsCaller(factId);
    };
    const counted = { ...store, dependencies: { ...store.dependencies, loadFactAsCaller } };
    assert.deepEqual(await run({ action: 'edit', factId: id(3), value: '046-454-286' }, counted), { ok: false, code: 'holds_sin' });
    assert.deepEqual(await run({ action: 'reject', factId: id(3), reason: 'SIN 046 454 286' }, counted), { ok: false, code: 'holds_sin' });
    assert.equal(reads, 0);
    assert.equal(store.writes.length, 0);
  });

  it('refuses a fact the caller cannot read', async () => {
    const store = fakeStore([fact(1)]);
    assert.deepEqual(await run({ action: 'approve', factId: id(9) }, store), { ok: false, code: 'not_found' });
    assert.equal(store.writes.length, 0);
  });

  it('stamps the caller from the server, not a reviewedBy in the body, and never returns the seal', async () => {
    const store = fakeStore([fact(1)]);
    const response = await run({ action: 'approve', factId: id(1), reviewedBy: COLLEAGUE }, store);
    assert.ok(response.ok);
    assert.equal(response.decided[0]?.reviewedById, ADVISOR);
    assert.equal('reviewSeal' in (response.decided[0] ?? {}), false);
    const written = store.writes[0];
    assert.ok(written);
    assert.equal(written.patch.reviewedById, ADVISOR);
    assert.equal(verifyReviewSeal({ factId: id(1), ...written.patch }, written.patch.reviewSeal, KEY), true);
  });

  it('approve all writes only ready facts and leaves held ones untouched', async () => {
    const store = fakeStore([
      fact(1),
      fact(2, { holdReason: 'Only on a summary page' }),
      fact(3),
      fact(4, { status: 'REJECTED' }),
    ]);
    const response = await run(approveShown(id(1), id(3)), store);
    assert.ok(response.ok);
    assert.equal(response.heldCount, 1);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1), id(3)]);
    assert.ok(store.writes.every((write) => write.patch.status === 'APPROVED'));
  });

  it('refuses approve all when the undecided facts run past one page', async () => {
    const store = fakeStore([fact(1)], { complete: false });
    assert.deepEqual(await run(approveShown(id(1)), store), {
      ok: false,
      code: 'too_many',
    });
    assert.equal(store.writes.length, 0);
  });

  it('refuses approve all on a document the caller cannot read', async () => {
    const store = fakeStore([fact(1)]);
    assert.deepEqual(await run({ ...approveShown(id(1)), documentId: id(7) }, store), {
      ok: false,
      code: 'not_found',
    });
  });

  it('refuses approve all when a value was written after the pane loaded, and writes nothing', async () => {
    // The pane showed facts 1 and 2. Fact 3 landed since, so approving "the ready set" would approve a value no one saw.
    const store = fakeStore([fact(1), fact(2), fact(3)]);
    assert.deepEqual(await run(approveShown(id(1), id(2)), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
  });

  it('refuses approve all when a value the pane showed is no longer ready, and writes nothing', async () => {
    const store = fakeStore([fact(1), fact(2, { status: 'REJECTED' })]);
    assert.deepEqual(await run(approveShown(id(1), id(2)), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
  });

  it('refuses approve all when a shown value has since been held', async () => {
    const store = fakeStore([fact(1), fact(2, { holdReason: 'Only on a summary page' })]);
    assert.deepEqual(await run(approveShown(id(1), id(2)), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
  });

  it('approves exactly the shown values when the ids match, in any order', async () => {
    const store = fakeStore([fact(1), fact(2), fact(3)]);
    const response = await run(approveShown(id(3), id(1), id(2)), store);
    assert.ok(response.ok);
    assert.deepEqual(store.writes.map((write) => write.factId).sort(), [id(1), id(2), id(3)]);
  });

  it('refuses approve all that does not say which values the pane showed', async () => {
    const store = fakeStore([fact(1)]);
    for (const body of [
      { action: 'approveReady', documentId: DOCUMENT_ID },
      { action: 'approveReady', documentId: DOCUMENT_ID, factIds: 'all' },
      { action: 'approveReady', documentId: DOCUMENT_ID, factIds: ['not-an-id'] },
    ]) {
      assert.deepEqual(await run(body, store), { ok: false, code: 'missing_facts' });
    }
    assert.equal(store.writes.length, 0);
  });

  it('refuses approve all when the shown set has the right size but other values', async () => {
    const store = fakeStore([fact(1), fact(2)]);
    assert.deepEqual(await run(approveShown(id(1), id(3)), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
  });

  it('matches ids whatever their letter case, and writes each value once when an id is repeated', async () => {
    const lower = 'abcdef01-aaaa-4aaa-8aaa-abcdefabcdef';
    const store = fakeStore([fact(1, { id: lower }), fact(2)]);
    const response = await run(approveShown(lower.toUpperCase(), lower, id(2)), store);
    assert.ok(response.ok);
    assert.deepEqual(store.writes.map((write) => write.factId).sort(), [lower, id(2)].sort());
  });

  it('an empty shown list approves nothing, and only when nothing is ready', async () => {
    const nothingReady = fakeStore([fact(1, { status: 'REJECTED' }), fact(2, { holdReason: 'Only on a summary page' })]);
    const done = await run(approveShown(), nothingReady);
    assert.ok(done.ok);
    assert.equal(nothingReady.writes.length, 0);
    const someReady = fakeStore([fact(1)]);
    assert.deepEqual(await run(approveShown(), someReady), { ok: false, code: 'stale_pane' });
    assert.equal(someReady.writes.length, 0);
  });

  // #650: WEALFLOW_T1_LINES=compare stores the rules' reading beside the AI's, held with these sentences.
  it('approve all never takes a line the rules read, even when the pane lists it', async () => {
    const store = fakeStore([fact(1), fact(2, { holdReason: RULES_HOLDS.differs }), fact(3, { holdReason: RULES_HOLDS.onlyRules })]);
    assert.deepEqual(await run(approveShown(id(1), id(2), id(3)), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
    const response = await run(approveShown(id(1)), store);
    assert.ok(response.ok);
    assert.equal(response.heldCount, 2);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1)]);
  });

  // #891 (the team’s ruling, option A): the route groups a line's copies the way the pane does.
  const LINE = 't1.line_12000_taxable_amount_of_dividends';
  const answer = (n: number, overrides: Partial<ReviewableFact> = {}) =>
    fact(n, { fieldName: LINE, extractedValue: '1250.00', pageNumber: 3, documentId: DOCUMENT_ID, valueYearBasis: 'DOCUMENT', ...overrides });
  const copy = (n: number, overrides: Partial<ReviewableFact> = {}) => answer(n, { fieldName: `${LINE}.on_other_page`, pageNumber: 12, ...overrides });
  const written = (store: ReturnType<typeof fakeStore>) => store.writes.map((write) => write.factId);

  it('the route reads what grouping needs for each value: its document, name, page and year', () => {
    for (const field of ['extractedDocumentId', 'fieldName', 'pageNumber', 'valueYear', 'valueYearBasis'] as const) assert.equal(FACT_FIELDS[field], true, field);
    const read = toReviewableFact({ id: id(1), status: 'PENDING', extractedDocumentId: DOCUMENT_ID, fieldName: LINE, pageNumber: 3, valueYear: 2024, valueYearBasis: 'DOCUMENT' });
    assert.deepEqual(
      [read?.documentId, read?.fieldName, read?.pageNumber, read?.valueYear, read?.valueYearBasis],
      [DOCUMENT_ID, LINE, 3, 2024, 'DOCUMENT'],
    );
    const bare = toReviewableFact({ id: id(1), status: 'PENDING', pageNumber: '3', valueYear: Number.NaN });
    assert.deepEqual([bare?.documentId, bare?.fieldName, bare?.pageNumber, bare?.valueYear, bare?.valueYearBasis], [null, null, null, null, null]);
  });

  it('approve all takes an answer and its same-amount copy, and never a line whose pages disagree', async () => {
    const agree = fakeStore([answer(1), copy(2), fact(3)]);
    const done = await run(approveShown(id(1), id(2), id(3)), agree);
    assert.ok(done.ok);
    assert.deepEqual(written(agree).sort(), [id(1), id(2), id(3)]);

    const differ = fakeStore([answer(1), copy(2, { extractedValue: '1300.00' }), fact(3)]);
    // NEGATIVE: a pane that lists the held line is refused, and nothing is written
    assert.deepEqual(await run(approveShown(id(1), id(2), id(3)), differ), { ok: false, code: 'stale_pane' });
    assert.equal(differ.writes.length, 0);
    const rest = await run(approveShown(id(3)), differ);
    assert.ok(rest.ok);
    assert.equal(rest.heldCount, 2);
    assert.deepEqual(written(differ), [id(3)]);
  });

  it('NEGATIVE: approve all never takes copies that have no answer, or a copy whose answer is already decided', async () => {
    const lone = fakeStore([copy(2), fact(3)]);
    assert.deepEqual(await run(approveShown(id(2), id(3)), lone), { ok: false, code: 'stale_pane' });
    const done = await run(approveShown(id(3)), lone);
    assert.ok(done.ok);
    assert.deepEqual(written(lone), [id(3)]);
    const decided = fakeStore([answer(1, { status: 'APPROVED' }), copy(2, { extractedValue: '9.00' })]);
    assert.ok((await run(approveShown(), decided)).ok);
    assert.equal(decided.writes.length, 0);
  });

  it('approving a row also approves the same-amount copies the pane names, each sealed like any decision', async () => {
    const store = fakeStore([answer(1), copy(2), copy(3, { pageNumber: 20, extractedValue: '1,250.00' })]);
    const response = await run({ action: 'approve', factId: id(1), copyIds: [id(2), id(3), id(2)] }, store);
    assert.ok(response.ok);
    assert.deepEqual(written(store), [id(1), id(2), id(3)]);
    assert.deepEqual(response.decided.map((one) => one.id), [id(1), id(2), id(3)]);
    for (const write of store.writes) {
      assert.equal(write.patch.status, 'APPROVED');
      assert.equal(write.patch.reviewedById, ADVISOR);
    }
    // with no copies named, only the row
    const alone = fakeStore([answer(1), copy(2)]);
    assert.ok((await run({ action: 'approve', factId: id(1) }, alone)).ok);
    assert.deepEqual(written(alone), [id(1)]);
  });

  it('NEGATIVE: a named copy is not approved with the row unless it is that line’s same-amount, undecided, unheld copy in the same document', async () => {
    const OTHER_DOCUMENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const cases: [string, ReviewableFact][] = [
      ['a different amount', copy(2, { extractedValue: '1300.00' })],
      ['another line’s copy', copy(2, { fieldName: 't1.line_12010_other.on_other_page' })],
      ['a plain value, not a copy', answer(2, { fieldName: 't1.line_15000_total_income' })],
      ['a second answer for the line', answer(2)],
      ['a copy with a stored hold', copy(2, { holdReason: 'Check it on the page.' })],
      ['a copy already decided', copy(2, { status: 'REJECTED' })],
      ['another year’s copy', copy(2, { valueYearBasis: 'PRIOR_YEAR' })],
      ['another document’s copy', copy(2, { documentId: OTHER_DOCUMENT })],
      ['a copy with no document', copy(2, { documentId: null })],
      ['a copy with two owners', copy(2, { personId: id(8), companyId: id(9) })],
    ];
    for (const [name, other] of cases) {
      const store = fakeStore([answer(1), other]);
      const response = await run({ action: 'approve', factId: id(1), copyIds: [id(2)] }, store);
      assert.ok(response.ok, name);
      assert.deepEqual(written(store), [id(1)], name);
    }
    // neither side names a document: not the same document
    const noDocument = fakeStore([answer(1, { documentId: null }), copy(2, { documentId: null })]);
    assert.ok((await run({ action: 'approve', factId: id(1), copyIds: [id(2)] }, noDocument)).ok);
    assert.deepEqual(written(noDocument), [id(1)]);
    // approving a copy never takes the line's answer with it, and naming the row itself writes it once
    const backwards = fakeStore([answer(1), copy(2)]);
    assert.ok((await run({ action: 'approve', factId: id(2), copyIds: [id(1), id(2)] }, backwards)).ok);
    assert.deepEqual(written(backwards), [id(2)]);
    // an id the caller cannot read is skipped, the row still approved
    const unseen = fakeStore([answer(1)]);
    assert.ok((await run({ action: 'approve', factId: id(1), copyIds: [id(7)] }, unseen)).ok);
    assert.deepEqual(written(unseen), [id(1)]);
    // copies ride only on an approval: an edit or a reject never touches them
    const edited = fakeStore([answer(1), copy(2)]);
    assert.ok((await run({ action: 'edit', factId: id(1), value: '99.00', copyIds: [id(2)] }, edited)).ok);
    assert.ok((await run({ action: 'reject', factId: id(1), reason: 'Wrong value', copyIds: [id(2)] }, edited)).ok);
    assert.equal(edited.writes.every((write) => write.factId === id(1)), true);
    // a list that is not ids is refused before anything is read
    const bad = fakeStore([answer(1), copy(2)]);
    assert.deepEqual(await run({ action: 'approve', factId: id(1), copyIds: 'all' }, bad), { ok: false, code: 'missing_facts' });
    assert.deepEqual(await run({ action: 'approve', factId: id(1), copyIds: ['not-an-id'] }, bad), { ok: false, code: 'missing_facts' });
    assert.deepEqual(await run({ action: 'approve', factId: id(1), copyIds: Array.from({ length: 21 }, (_unused, n) => id(100 + n)) }, bad), { ok: false, code: 'missing_facts' });
    assert.equal(bad.writes.length, 0);
  });

  it('CR-1 CASE 1: a two-year line with one year approved: approve all takes the other year and never the loose copy the pane holds', async () => {
    const stored = () => [answer(1, { status: 'APPROVED' }), answer(2, { valueYearBasis: 'PRIOR_YEAR' }), copy(3, { valueYearBasis: null })];
    // NEGATIVE: the set the old rule counted (answer and copy) is refused, and nothing is written
    const old = fakeStore(stored());
    assert.deepEqual(await run(approveShown(id(2), id(3)), old), { ok: false, code: 'stale_pane' });
    assert.equal(old.writes.length, 0);
    const store = fakeStore(stored());
    const done = await run(approveShown(id(2)), store);
    assert.ok(done.ok);
    assert.equal(done.heldCount, 1);
    assert.deepEqual(written(store), [id(2)]);
  });

  it('CR-1 CASE 2: an undecided answer with a differing copy approved earlier is never taken by approve all', async () => {
    const stored = () => [answer(1), copy(2, { status: 'APPROVED', extractedValue: '1300.00' }), fact(3)];
    // NEGATIVE: the set the old rule counted (the answer too) is refused, and nothing is written
    const old = fakeStore(stored());
    assert.deepEqual(await run(approveShown(id(1), id(3)), old), { ok: false, code: 'stale_pane' });
    assert.equal(old.writes.length, 0);
    const store = fakeStore(stored());
    const done = await run(approveShown(id(3)), store);
    assert.ok(done.ok);
    assert.equal(done.heldCount, 1);
    assert.deepEqual(written(store), [id(3)]);
    // control: the copy approved earlier shows the same amount, so the answer goes
    const agree = fakeStore([answer(1), copy(2, { status: 'APPROVED' }), fact(3)]);
    assert.ok((await run(approveShown(id(1), id(3)), agree)).ok);
    assert.deepEqual(written(agree).sort(), [id(1), id(3)]);
  });

  it('NOTE B: a copy left undecided under a REJECTED answer is never swept up, and is approved on its own like any row', async () => {
    const stored = () => [answer(1, { status: 'REJECTED' }), copy(2, { extractedValue: '1300.00' }), fact(3)];
    const swept = fakeStore(stored());
    assert.deepEqual(await run(approveShown(id(2), id(3)), swept), { ok: false, code: 'stale_pane' });
    assert.equal(swept.writes.length, 0);
    const store = fakeStore(stored());
    const all = await run(approveShown(id(3)), store);
    assert.ok(all.ok);
    assert.equal(all.heldCount, 1);
    const alone = await run({ action: 'approve', factId: id(2), copyIds: [] }, store);
    assert.ok(alone.ok);
    assert.deepEqual(written(store), [id(3), id(2)]);
  });

  // #926: blank lines stored by the reader, on a made-up document
  it('approve all never takes a line found blank on the form, and does not count it as held', async () => {
    const blank = (n: number, overrides: Partial<ReviewableFact> = {}) =>
      fact(n, { fieldName: `t1.line_${10000 + n * 100}_made_up`, extractedValue: '', extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.', documentId: DOCUMENT_ID, ...overrides });
    const facts = [fact(1), fact(2, { holdReason: 'Check the cents.' }), ...Array.from({ length: 30 }, (_, index) => blank(10 + index)), blank(90, { holdReason: null })];
    const store = fakeStore(facts);
    const response = await run(approveShown(id(1)), store);
    assert.ok(response.ok);
    assert.equal(response.heldCount, 1);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1)]);
    // NEGATIVE: a pane that lists a blank line as ready is out of step, and nothing is written
    const stale = fakeStore(facts);
    assert.deepEqual(await run(approveShown(id(1), id(90)), stale), { ok: false, code: 'stale_pane' });
    assert.deepEqual(stale.writes, []);
    // control: with no blank state read, a blank with no stored hold would be taken
    const unmarked = fakeStore(facts.map((one) => ({ ...one, extractionState: null })));
    // const taken = await run(approveShown(id(1), id(90)), unmarked);
    // assert.ok(taken.ok);
    // assert.deepEqual(unmarked.writes.map((write) => write.factId), [id(1), id(90)]);
    // #1220: not any more; with no value read it waits with the held ones, never approved empty
    assert.deepEqual(await run(approveShown(id(1), id(90)), unmarked), { ok: false, code: 'stale_pane' });
    const taken = await run(approveShown(id(1)), unmarked);
    assert.ok(taken.ok);
    // Approve ready counts it with the held ones: id 2, the 30 held blanks and this one
    assert.equal(taken.heldCount, 32);
    assert.deepEqual(unmarked.writes.map((write) => write.factId), [id(1)]);
  });

  it('the route reads the extraction state, so the server sees a blank line as the pane does', () => {
    assert.equal(FACT_FIELDS.extractionState, true);
    assert.equal(toReviewableFact({ id: id(1), status: 'PENDING', extractionState: 'blank' })?.extractionState, 'blank');
    assert.equal(toReviewableFact({ id: id(1), status: 'PENDING', extractionState: 7 })?.extractionState, null);
  });

  // Owner 11-23: one Approve all for every row still to decide, the answers to check included.
  describe('approve all rows (11-23)', () => {
    const approveAllShown = (...shown: string[]) => ({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: shown });
    const HELD = 'Only on a summary page';
    const SIN_LINE = 't1.sin';

    it('seals each undecided row, held ones too, as this member, and leaves decided rows alone', async () => {
      const store = fakeStore([fact(1), fact(2, { holdReason: HELD }), fact(3, { status: 'EDITED', editedValue: '900' }), fact(4)]);
      const response = await run(approveAllShown(id(1), id(2), id(4)), store);
      assert.ok(response.ok);
      assert.equal(response.heldCount, 0);
      assert.deepEqual(written(store), [id(1), id(2), id(4)]);
      for (const write of store.writes) {
        assert.equal(write.patch.status, 'APPROVED');
        assert.equal(write.patch.reviewedById, ADVISOR);
        assert.equal(write.patch.reviewedAt, NOW.toISOString());
        assert.equal(verifyReviewSeal({ factId: write.factId, ...write.patch }, write.patch.reviewSeal, KEY), true);
      }
    });

    it('NEGATIVE: never takes a SIN row in bulk; a pane that lists it is refused, and nothing is written', async () => {
      const store = fakeStore([fact(1), fact(2, { fieldName: SIN_LINE, extractedValue: 'masked' })]);
      assert.deepEqual(await run(approveAllShown(id(1), id(2)), store), { ok: false, code: 'stale_pane' });
      assert.equal(store.writes.length, 0);
      const done = await run(approveAllShown(id(1)), store);
      assert.ok(done.ok);
      assert.deepEqual(written(store), [id(1)]);
    });

    it('NEGATIVE: never takes a value marked not on the page; a pane that lists it is refused', async () => {
      const store = fakeStore([fact(1), fact(2, { holdReason: HELD, status: 'REJECTED' })]);
      assert.deepEqual(await run(approveAllShown(id(1), id(2)), store), { ok: false, code: 'stale_pane' });
      assert.equal(store.writes.length, 0);
      const done = await run(approveAllShown(id(1)), store);
      assert.ok(done.ok);
      assert.deepEqual(written(store), [id(1)]);
    });

    it('NEGATIVE: a pane that missed a held row, or one written since, is refused, and nothing is written', async () => {
      const store = fakeStore([fact(1), fact(2, { holdReason: HELD })]);
      assert.deepEqual(await run(approveAllShown(id(1)), store), { ok: false, code: 'stale_pane' });
      assert.deepEqual(await run(approveAllShown(id(1), id(2), id(3)), store), { ok: false, code: 'stale_pane' });
      assert.equal(store.writes.length, 0);
    });

    it('takes a line whose pages disagree as one Approve on its row would: the answer and never the other amount', async () => {
      const store = fakeStore([answer(1), copy(2, { extractedValue: '1300.00' }), copy(3, { fieldName: `${LINE}.on_third_page`, pageNumber: 14 })]);
      const done = await run(approveAllShown(id(1), id(3)), store);
      assert.ok(done.ok);
      assert.deepEqual(written(store).sort(), [id(1), id(3)]);
    });

    it('skips a value with two owners and counts it, as approve ready does', async () => {
      const store = fakeStore([fact(1), fact(2, { personId: ADVISOR, companyId: COLLEAGUE })]);
      const done = await run(approveAllShown(id(1), id(2)), store);
      assert.ok(done.ok);
      assert.equal(done.heldCount, 1);
      assert.deepEqual(written(store), [id(1)]);
    });

    it('refuses an approve all that does not say which rows the pane showed', async () => {
      const store = fakeStore([fact(1)]);
      assert.deepEqual(await run({ action: 'approveAll', documentId: DOCUMENT_ID }, store), { ok: false, code: 'missing_facts' });
      assert.equal(store.writes.length, 0);
    });
  });
});
