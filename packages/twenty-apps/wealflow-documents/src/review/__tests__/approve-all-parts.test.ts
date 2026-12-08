import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PaneFact } from '../facts-pane-model.ts';
import { handleReviewRequest, type ReviewDependencies, type ReviewResponse } from '../handle-review-request.ts';
import { approveAllGroups } from '../line-rows.ts';
import { approveAllBodies, approveAllBody, type ReviewBody } from '../review-calls.ts';
import { type ReviewableFact, type ReviewPatch } from '../review-decision.ts';
import { MAX_FACTS_PER_REQUEST } from '../review-limits.ts';
import { verifyReviewSeal } from '../review-seal.ts';

// Made-up values only. An Approve all set over the route's cap goes in parts (the team’s T2 of 201).
const KEY = 'p'.repeat(32);
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const COLLEAGUE = '55555555-5555-4555-8555-555555555555';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-23T09:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Fact = PaneFact & ReviewableFact;
const fact = (n: number, overrides: Partial<Fact> = {}): Fact => ({
  id: id(n),
  fieldName: `t1.line_${10000 + n}_made_up`,
  extractedValue: `${n}.00`,
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  pageNumber: 2,
  boxX: null,
  boxY: null,
  boxWidth: null,
  boxHeight: null,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  valueYear: 2025,
  valueYearBasis: 'DOCUMENT',
  documentId: DOCUMENT_ID,
  ...overrides,
});
const rows = (count: number, from = 1) => Array.from({ length: count }, (_, at) => fact(from + at));

// A store whose writes land, so each part sees what the parts before it approved.
const liveStore = (facts: Fact[], { beforeWrite }: { beforeWrite?: (writes: number) => void } = {}) => {
  const writes: { factId: string; patch: ReviewPatch }[] = [];
  const dependencies: ReviewDependencies = {
    callerCanUpdateFacts: async () => true,
    loadFactAsCaller: async (factId) => facts.find((item) => item.id === factId),
    listDocumentFactsAsCaller: async (documentId) => (documentId === DOCUMENT_ID ? { facts: facts.map((item) => ({ ...item })), complete: true } : undefined),
    writeFact: async (factId, patch) => {
      beforeWrite?.(writes.length);
      writes.push({ factId, patch });
      const target = facts.find((item) => item.id === factId) as Fact;
      Object.assign(target, { status: patch.status, editedValue: patch.editedValue, reviewRound: patch.reviewRound });
    },
  };
  return { facts, dependencies, writes };
};

const run = (body: unknown, store: ReturnType<typeof liveStore>) =>
  handleReviewRequest({ body, actorId: ADVISOR, sealKey: KEY, now: NOW, dependencies: store.dependencies });

// The pane's loop: the bodies one after another, stopping at the first refusal.
const pressApproveAll = async (store: ReturnType<typeof liveStore>, bodies: ReviewBody[] = approveAllBodies(DOCUMENT_ID, store.facts.map((item) => ({ ...item })))) => {
  const answers: ReviewResponse[] = [];
  for (const body of bodies) {
    const answer = await run(body, store);
    answers.push(answer);
    if (!answer.ok) break;
  }
  return { bodies, answers };
};

const pending = (store: ReturnType<typeof liveStore>) => store.facts.filter((item) => item.status === 'PENDING').map((item) => item.id);
const writtenIds = (store: ReturnType<typeof liveStore>) => store.writes.map((write) => write.factId);
const once = (ids: string[]) => assert.equal(new Set(ids).size, ids.length, 'a value was approved twice');

describe('Approve all over the route cap, in parts', () => {
  for (const count of [199, 200]) {
    it(`${count} rows: one body exactly as before, and every row approved once`, async () => {
      const store = liveStore(rows(count));
      const before = approveAllBody(DOCUMENT_ID, rows(count));
      const { bodies, answers } = await pressApproveAll(store);
      assert.equal(bodies.length, 1);
      assert.deepEqual(bodies[0], before);
      assert.deepEqual(Object.keys(bodies[0]).sort(), ['action', 'documentId', 'factIds']);
      assert.ok(answers[0].ok);
      assert.equal(store.writes.length, count);
      once(writtenIds(store));
      assert.deepEqual(pending(store), []);
    });
  }

  it('201 rows: two parts, each naming the whole set, and all 201 approved once and sealed', async () => {
    const store = liveStore(rows(201));
    const all = rows(201).map((item) => item.id);
    const { bodies, answers } = await pressApproveAll(store);
    assert.deepEqual(bodies.map((body) => (body.partIds as string[]).length), [200, 1]);
    for (const body of bodies) assert.deepEqual(body.factIds, all);
    assert.ok(answers.every((answer) => answer.ok));
    assert.equal(store.writes.length, 201);
    once(writtenIds(store));
    assert.deepEqual(pending(store), []);
    for (const write of store.writes) {
      assert.equal(write.patch.status, 'APPROVED');
      assert.equal(write.patch.reviewedById, ADVISOR);
      assert.equal(verifyReviewSeal({ factId: write.factId, ...write.patch }, write.patch.reviewSeal, KEY), true);
    }
  });

  it('450 rows: three parts; the SIN row is never in one and stays undecided; a two-owner value is counted, not taken', async () => {
    const sinRow = fact(451, { fieldName: 't1.sin', extractedValue: 'masked' });
    const twoOwners = fact(452, { personId: ADVISOR, companyId: COLLEAGUE });
    const store = liveStore([...rows(450), sinRow, twoOwners]);
    const { bodies, answers } = await pressApproveAll(store);
    assert.deepEqual(bodies.map((body) => (body.partIds as string[]).length), [200, 200, 51]);
    assert.ok(bodies.every((body) => !(body.factIds as string[]).includes(sinRow.id) && !(body.partIds as string[]).includes(sinRow.id)));
    assert.ok(answers.every((answer) => answer.ok));
    assert.equal(answers.reduce((sum, answer) => sum + (answer.ok ? answer.heldCount : 0), 0), 1);
    assert.equal(store.writes.length, 450);
    once(writtenIds(store));
    assert.deepEqual(pending(store).sort(), [sinRow.id, twoOwners.id].sort());
  });

  it('NEGATIVE: a value landing between parts stops the next part; what was saved stays saved, nothing unseen is approved', async () => {
    const store = liveStore(rows(450));
    const bodies = approveAllBodies(DOCUMENT_ID, store.facts.map((item) => ({ ...item })));
    const first = await run(bodies[0], store);
    assert.ok(first.ok);
    store.facts.push(fact(999));
    const { answers } = await pressApproveAll(store, bodies.slice(1));
    assert.deepEqual(answers, [{ ok: false, code: 'stale_pane' }]);
    assert.equal(store.writes.length, 200);
    assert.deepEqual(writtenIds(store), bodies[0].partIds);
    assert.equal(pending(store).length, 251);
    assert.ok(pending(store).includes(id(999)));
    // Retry from the reloaded list takes the rest and the new row once each
    const again = await pressApproveAll(store);
    assert.ok(again.answers.every((answer) => answer.ok));
    assert.equal(store.writes.length, 451);
    once(writtenIds(store));
    assert.deepEqual(pending(store), []);
  });

  it('NEGATIVE: a set value someone else edited or rejected between parts stops the next part, even when it sits in a later one', async () => {
    for (const [at, change] of [[250, { status: 'EDITED', editedValue: '7.00' }], [420, { status: 'EDITED', editedValue: '7.00' }], [420, { status: 'REJECTED' }]] as const) {
      const store = liveStore(rows(450));
      const bodies = approveAllBodies(DOCUMENT_ID, store.facts.map((item) => ({ ...item })));
      assert.ok((await run(bodies[0], store)).ok);
      Object.assign(store.facts[at], change);
      assert.deepEqual(await run(bodies[1], store), { ok: false, code: 'stale_pane' });
      assert.equal(store.writes.length, 200);
    }
  });

  it('NEGATIVE: a part sent again approves nothing twice', async () => {
    const store = liveStore(rows(201));
    const bodies = approveAllBodies(DOCUMENT_ID, store.facts.map((item) => ({ ...item })));
    assert.ok((await run(bodies[0], store)).ok);
    const replay = await run(bodies[0], store);
    assert.ok(replay.ok);
    assert.deepEqual(replay.decided, []);
    assert.equal(store.writes.length, 200);
  });

  it('NEGATIVE: a part with an id outside the whole set, or a whole set missing a row, is refused and writes nothing', async () => {
    const store = liveStore([...rows(250), fact(251, { fieldName: 't1.sin', extractedValue: 'masked' })]);
    const all = rows(250).map((item) => item.id);
    const body = (factIds: string[], partIds: string[]) => ({ action: 'approveAll', documentId: DOCUMENT_ID, factIds, partIds });
    assert.deepEqual(await run(body(all, [id(1), id(251)]), store), { ok: false, code: 'stale_pane' });
    assert.deepEqual(await run(body([...all, id(251)], [id(251)]), store), { ok: false, code: 'stale_pane' });
    assert.deepEqual(await run(body(all.slice(1), all.slice(1, 3)), store), { ok: false, code: 'stale_pane' });
    assert.deepEqual(await run(body(all, [id(9999)]), store), { ok: false, code: 'stale_pane' });
    assert.equal(store.writes.length, 0);
  });

  it('NEGATIVE: a part over the cap, or an empty one, is refused before anything is read', async () => {
    const store = liveStore(rows(250));
    const all = rows(250).map((item) => item.id);
    for (const partIds of [all.slice(0, MAX_FACTS_PER_REQUEST + 1), [], 'all', [id(1), 'not-an-id']]) {
      assert.deepEqual(await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: all, partIds }, store), { ok: false, code: 'missing_facts' });
    }
    assert.equal(store.writes.length, 0);
  });

  it('CONTROL: without parts the route keeps its cap, so 201 in one body is still too many', async () => {
    const store = liveStore(rows(201));
    assert.deepEqual(await run(approveAllBody(DOCUMENT_ID, store.facts), store), { ok: false, code: 'too_many' });
    assert.equal(store.writes.length, 0);
  });

  it('a row and the copies its Approve takes stay in one part', () => {
    const line = 't1.line_15000_made_up';
    const same = { extractedValue: '500.00' };
    const withCopies = [fact(500, { fieldName: line }), fact(501, { fieldName: `${line}.on_page_9`, pageNumber: 9, ...same }), fact(502, { fieldName: `${line}.on_page_11`, pageNumber: 11, ...same })];
    const facts = [...rows(199), ...withCopies];
    const bodies = approveAllBodies(DOCUMENT_ID, facts);
    assert.deepEqual(bodies.map((body) => (body.partIds as string[]).length), [199, 3]);
    const groups = approveAllGroups(facts, () => false);
    assert.equal(groups.find((group) => group[0].id === id(500))?.length, 3);
    for (const group of groups) assert.equal(bodies.filter((body) => group.some((member) => (body.partIds as string[]).includes(member.id))).length, 1);
  });

  it('a copy showing another amount is left undecided by later parts, as one Approve on its row leaves it', async () => {
    const line = 't1.line_15000_made_up';
    const store = liveStore([fact(500, { fieldName: line }), fact(501, { fieldName: `${line}.on_page_9`, pageNumber: 9, extractedValue: '7.00' }), ...rows(250)]);
    const { answers } = await pressApproveAll(store);
    assert.ok(answers.every((answer) => answer.ok));
    assert.deepEqual(pending(store), [id(501)]);
    once(writtenIds(store));
    // left behind under a decided row it is takeable now, but no part may name it: it was never in the set
    const whole = approveAllBodies(DOCUMENT_ID, [fact(500, { fieldName: line }), fact(501, { fieldName: `${line}.on_page_9`, pageNumber: 9, extractedValue: '7.00' }), ...rows(250)])[0].factIds;
    assert.deepEqual(await run({ action: 'approveAll', documentId: DOCUMENT_ID, factIds: whole, partIds: [id(501)] }, store), { ok: false, code: 'stale_pane' });
    assert.deepEqual(pending(store), [id(501)]);
  });
});
