import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { guardFactCreate } from '../guard-fact-create.ts';
import { guardFactWrite, type GuardedFact } from '../guard-fact-write.ts';
import { decideReview } from '../review-decision.ts';

// Synthetic only.
const KEY = 'r'.repeat(32);
const FACT_ID = '11111111-1111-4111-8111-111111111111';
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const COLLEAGUE = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-11-09T18:00:00.000Z');

const created: GuardedFact = {
  status: 'PENDING',
  extractedValue: '52000',
  fieldName: 'noa.total_income',
  subject: 'HOLDER',
  partyIndex: null,
  editedValue: null,
  rejectReason: null,
  reviewedById: null,
  reviewedAt: null,
  reviewRound: null,
  reviewSeal: null,
};

const create = (after: GuardedFact, over: Partial<Parameters<typeof guardFactCreate>[0]> = {}) =>
  guardFactCreate({ factId: FACT_ID, workspaceMemberId: null, after, now: NOW, sealKey: KEY, ...over });

describe('fact create guard (#566)', () => {
  it('leaves a new fact with no stamp alone', () => {
    assert.deepEqual(create(created), { kind: 'keep' });
  });

  it('clears a stamp copied onto a new fact by a write with no member', () => {
    const forged: GuardedFact = {
      ...created,
      status: 'APPROVED',
      reviewedById: COLLEAGUE,
      reviewedAt: NOW.toISOString(),
      reviewRound: 1,
      reviewSeal: 'f'.repeat(64),
    };
    const verdict = create(forged);
    assert.ok(verdict.kind === 'clear');
    assert.equal(verdict.patch.status, 'PENDING');
  });

  // Two readers trust APPROVED on its own.
  it('sends a fact created decided with no stamp back to pending, and keeps its own write', () => {
    for (const status of ['APPROVED', 'EDITED', 'REJECTED']) {
      for (const sealKey of [KEY, undefined]) {
        const after = { ...created, status };
        const verdict = create(after, { sealKey });
        assert.ok(verdict.kind === 'clear', status);
        assert.equal(verdict.patch.status, 'PENDING');
        // The guard's write lands as an update with no member, and the update guard keeps it: no loop.
        const own = guardFactWrite({
          factId: FACT_ID,
          workspaceMemberId: null,
          updatedFields: Object.keys(verdict.patch),
          before: after,
          after: { ...after, ...verdict.patch },
          now: NOW,
          sealKey,
        });
        assert.deepEqual(own, { kind: 'keep' });
      }
    }
  });

  it('restamps a member’s decided create with no stamp to that member', () => {
    const verdict = create({ ...created, status: 'APPROVED' }, { workspaceMemberId: ADVISOR });
    assert.ok(verdict.kind === 'restamp');
    assert.equal(verdict.patch.reviewedById, ADVISOR);
  });

  it('clears a lone reviewedAt or reviewSeal too', () => {
    assert.equal(create({ ...created, reviewedAt: NOW.toISOString() }).kind, 'clear');
    assert.equal(create({ ...created, reviewSeal: 'f'.repeat(64) }).kind, 'clear');
  });

  it('clears any stamp when no seal key is set', () => {
    assert.equal(create({ ...created, reviewedById: COLLEAGUE }, { sealKey: undefined }).kind, 'clear');
  });

  it('clears a stamp when the member field is an empty string, not a member', () => {
    assert.equal(create({ ...created, reviewedById: COLLEAGUE }, { workspaceMemberId: '' }).kind, 'clear');
  });

  it('restamps a member’s create to that member and the server clock', () => {
    const verdict = create({ ...created, reviewedById: COLLEAGUE, reviewedAt: '2020-01-01T00:00:00.000Z' }, { workspaceMemberId: ADVISOR });
    assert.equal(verdict.kind, 'restamp');
    if (verdict.kind === 'restamp') {
      assert.equal(verdict.patch.reviewedById, ADVISOR);
      assert.equal(verdict.patch.reviewedAt, NOW.toISOString());
    }
  });

  // Twenty takes a client's id on create, so a sealed fact deleted for good can be made again under its
  // old id with its old seal. The app never creates a sealed fact, so no create with no member keeps one.
  it('clears a seal that checks out on a create with no member: a fact made again under its old id', () => {
    const sealed = decideReview({
      fact: { id: FACT_ID, extractedValue: '52000', editedValue: null, status: 'PENDING', holdReason: null, reviewRound: null },
      action: { kind: 'approve' },
      actorId: ADVISOR,
      now: NOW,
      sealKey: KEY,
    });
    const verdict = create({ ...created, ...sealed });
    assert.ok(verdict.kind === 'clear');
    assert.equal(verdict.patch.status, 'PENDING');
  });
});
