import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REFUSAL_WORDS } from '../facts-pane-model.ts';
import { handleReviewRequest, type ReviewDependencies } from '../handle-review-request.ts';
import { type ReviewableFact, type ReviewPatch } from '../review-decision.ts';
import { FACT_FIELDS, toReviewableFact } from '../review-fact-read.ts';

// Synthetic only.
const KEY = 'r'.repeat(32);
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const PERSON = '11111111-1111-4111-8111-111111111111';
const COMPANY = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-11-11T18:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const fact = (n: number, overrides: Partial<ReviewableFact> = {}): ReviewableFact => ({
  id: id(n),
  extractedValue: `${n}00`,
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  personId: null,
  companyId: null,
  ...overrides,
});

const fakeStore = (facts: ReviewableFact[]) => {
  const writes: { factId: string; patch: ReviewPatch }[] = [];
  const dependencies: ReviewDependencies = {
    callerCanUpdateFacts: async () => true,
    loadFactAsCaller: async (factId) => facts.find((item) => item.id === factId),
    listDocumentFactsAsCaller: async (documentId) =>
      documentId === DOCUMENT_ID ? { facts, complete: true } : undefined,
    writeFact: async (factId, patch) => void writes.push({ factId, patch }),
  };
  return { dependencies, writes };
};

const run = (body: unknown, store: ReturnType<typeof fakeStore>) =>
  handleReviewRequest({ body, actorId: ADVISOR, sealKey: KEY, now: NOW, dependencies: store.dependencies });

describe('review route: a fact with two owners is never decided (#619)', () => {
  it('refuses to approve, edit or reject a fact linked to a person and a company, and writes nothing', async () => {
    const store = fakeStore([fact(1, { personId: PERSON, companyId: COMPANY })]);
    for (const body of [
      { action: 'approve', factId: id(1) },
      { action: 'edit', factId: id(1), value: '150' },
      { action: 'reject', factId: id(1), reason: 'Wrong line' },
    ]) {
      assert.deepEqual(await run(body, store), { ok: false, code: 'two_owners' }, body.action);
    }
    assert.equal(store.writes.length, 0);
  });

  it('decides a company’s fact like a person’s', async () => {
    const store = fakeStore([fact(1, { companyId: COMPANY }), fact(2, { personId: PERSON })]);
    assert.equal((await run({ action: 'approve', factId: id(1) }, store)).ok, true);
    assert.equal((await run({ action: 'approve', factId: id(2) }, store)).ok, true);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1), id(2)]);
  });

  it('approve all skips a two-owner fact and counts it as held', async () => {
    const store = fakeStore([
      fact(1, { companyId: COMPANY }),
      fact(2, { personId: PERSON, companyId: COMPANY }),
      fact(3, { holdReason: 'Only on a summary page' }),
    ]);
    // The pane's ready set counts a two-owner fact; the route skips it only when it writes.
    const response = await run({ action: 'approveReady', documentId: DOCUMENT_ID, factIds: [id(1), id(2)] }, store);
    assert.ok(response.ok);
    assert.equal(response.heldCount, 2);
    assert.deepEqual(store.writes.map((write) => write.factId), [id(1)]);
  });

  it('tells the reviewer in plain words what to do', () => {
    assert.match(REFUSAL_WORDS.two_owners ?? '', /person and a company/);
  });
});

// The two_owners refusal only works if the route's read loads both links (#619 review, N1).
describe('review read loads both owner links (#619)', () => {
  it('asks Twenty for personId and companyId', () => {
    assert.equal(FACT_FIELDS.personId, true);
    assert.equal(FACT_FIELDS.companyId, true);
  });

  it('carries both links into the fact the route decides on', () => {
    const read = toReviewableFact({ id: id(1), status: 'PENDING', personId: PERSON, companyId: COMPANY });
    assert.equal(read?.personId, PERSON);
    assert.equal(read?.companyId, COMPANY);
  });

  it('refuses a two-owner fact read the way Twenty returns it', async () => {
    const sample: Record<string, unknown> = { id: id(1), status: 'PENDING', extractedValue: '100', personId: PERSON, companyId: COMPANY };
    const node = Object.fromEntries(Object.keys(FACT_FIELDS).map((field) => [field, sample[field] ?? null]));
    const read = toReviewableFact(node);
    assert.ok(read !== undefined);
    const store = fakeStore([read]);
    assert.deepEqual(await run({ action: 'approve', factId: id(1) }, store), { ok: false, code: 'two_owners' });
    assert.equal(store.writes.length, 0);
  });
});
