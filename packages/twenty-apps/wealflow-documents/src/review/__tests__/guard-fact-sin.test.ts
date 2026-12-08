import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { guardFactCreate } from '../guard-fact-create.ts';
import { FACT_GUARD_WRITE, guardFactReview, guardFactReviewOnCreate } from '../guard-fact-review.ts';
import {
  GUARD_TRIGGER_FIELD_NAMES,
  GUARDED_FIELD_NAMES,
  guardFactWrite,
  type GuardedFact,
} from '../guard-fact-write.ts';
import { decideReview } from '../review-decision.ts';

// Synthetic only: the app's existing test SIN (review.test.ts, views.ts).
const SAMPLE_SIN = '046-454-286';
const SIN_DIGITS = SAMPLE_SIN.replace(/\D/g, '');
const KEY = 'r'.repeat(32);
const FACT_ID = 'fac70000-0000-4000-8000-000000000704';
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-11-09T18:00:00.000Z');

const unreviewed: GuardedFact = {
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

const approved = (): GuardedFact => ({
  ...unreviewed,
  ...decideReview({
    fact: {
      id: FACT_ID,
      extractedValue: '52000',
      editedValue: null,
      status: 'PENDING',
      holdReason: null,
      reviewRound: 2,
    },
    action: { kind: 'approve' },
    actorId: ADVISOR,
    now: NOW,
    sealKey: KEY,
  }),
});

const cleared = (reviewRound: number | null) => ({
  editedValue: null,
  rejectReason: null,
  status: 'PENDING',
  reviewedById: null,
  reviewedAt: null,
  reviewSeal: null,
  reviewRound,
});

const guard = (input: Partial<Parameters<typeof guardFactWrite>[0]> & { after: GuardedFact }) =>
  guardFactWrite({
    factId: FACT_ID,
    workspaceMemberId: null,
    updatedFields: ['editedValue', 'rejectReason', 'status'],
    before: unreviewed,
    now: NOW,
    sealKey: KEY,
    ...input,
  });

const SIN_WORDS = [
  SAMPLE_SIN,
  `SIN ${SAMPLE_SIN.replace(/-/g, ' ')}`,
  SIN_DIGITS.split('').join(' '),
  `Belongs to ${SAMPLE_SIN}`,
];

describe('a SIN written into a fact’s words (#704)', () => {
  it('clears both words, the decision and its stamp when editedValue shows a SIN', () => {
    for (const words of SIN_WORDS) {
      const after = { ...unreviewed, status: 'EDITED', editedValue: words, rejectReason: 'Wrong year' };
      assert.deepEqual(guard({ after }), { kind: 'holds_sin', patch: cleared(null) });
    }
  });

  it('clears both words when rejectReason shows a SIN', () => {
    for (const words of SIN_WORDS) {
      const after = { ...unreviewed, status: 'REJECTED', editedValue: '52,000.00', rejectReason: words };
      assert.deepEqual(guard({ after }), { kind: 'holds_sin', patch: cleared(null) });
    }
  });

  it('clears whoever wrote it: a member, the app or an API key, with or without the seal key', () => {
    const after = { ...approved(), editedValue: SAMPLE_SIN };
    for (const workspaceMemberId of [ADVISOR, null, undefined, '']) {
      for (const sealKey of [KEY, undefined]) {
        assert.deepEqual(guard({ workspaceMemberId, sealKey, after }), { kind: 'holds_sin', patch: cleared(3) });
      }
    }
  });

  it('checks after any write, even one that names neither word', () => {
    const after = { ...unreviewed, rejectReason: SAMPLE_SIN };
    assert.equal(guard({ updatedFields: ['holdReason'], after }).kind, 'holds_sin');
  });

  it('keeps the highest round, so the clear cannot open the door to an old seal', () => {
    const before = { ...unreviewed, reviewRound: 5 };
    assert.deepEqual(guard({ before, after: { ...before, reviewRound: 1, editedValue: SAMPLE_SIN } }), {
      kind: 'holds_sin',
      patch: cleared(5),
    });
  });

  it('leaves clean words alone', () => {
    const sealed = approved();
    assert.deepEqual(guard({ before: { ...sealed, reviewRound: 1 }, after: sealed }), { kind: 'keep' });
    for (const words of ['52,000.00', 'Wrong year, it is 2024', '', 'Box 12 is 4500']) {
      assert.deepEqual(guard({ after: { ...unreviewed, editedValue: words, rejectReason: words } }), { kind: 'keep' });
    }
  });

  it('clears a fact created with a SIN in its words, stamped or not', () => {
    for (const after of [
      { ...unreviewed, editedValue: SAMPLE_SIN },
      { ...unreviewed, rejectReason: SAMPLE_SIN },
      { ...approved(), rejectReason: SAMPLE_SIN },
    ]) {
      const verdict = guardFactCreate({ factId: FACT_ID, workspaceMemberId: null, after, now: NOW, sealKey: KEY });
      assert.equal(verdict.kind, 'holds_sin');
    }
    const clean = { ...unreviewed, editedValue: '52,000.00' };
    const verdict = guardFactCreate({ factId: FACT_ID, workspaceMemberId: null, after: clean, now: NOW, sealKey: KEY });
    assert.deepEqual(verdict, { kind: 'keep' });
  });
});

describe('a SIN written into the reading itself (#708)', () => {
  it('clears the reading with the words and the decision when an API key writes a SIN there', () => {
    for (const words of SIN_WORDS) {
      const after = { ...approved(), extractedValue: words };
      const verdict = guard({ before: approved(), updatedFields: ['extractedValue'], after });
      assert.deepEqual(verdict, { kind: 'holds_sin', patch: { extractedValue: null, ...cleared(3) } });
    }
  });

  it('keeps its own write that cleared the reading: nothing is left to clear, so nothing is written again', () => {
    const sealed = approved();
    const after = { ...sealed, extractedValue: SAMPLE_SIN };
    const verdict = guard({ before: sealed, updatedFields: ['extractedValue'], after });
    assert.ok(verdict.kind === 'holds_sin');
    const own = { ...after, ...verdict.patch };
    assert.deepEqual(guard({ before: after, updatedFields: Object.keys(verdict.patch), after: own }), { kind: 'keep' });
  });

  it('clears a fact created with a SIN as its reading', () => {
    const after = { ...unreviewed, extractedValue: SAMPLE_SIN };
    const verdict = guardFactCreate({ factId: FACT_ID, workspaceMemberId: null, after, now: NOW, sealKey: KEY });
    assert.deepEqual(verdict, { kind: 'holds_sin', patch: { extractedValue: null, ...cleared(null) } });
  });

  it('runs on a write that changes only the reading', () => {
    assert.ok((GUARD_TRIGGER_FIELD_NAMES as readonly string[]).includes('extractedValue'));
    assert.ok(GUARDED_FIELD_NAMES.every((field) => (GUARD_TRIGGER_FIELD_NAMES as readonly string[]).includes(field)));
  });

  it('control: a clean reading written alone keeps the reading, and holds no SIN', () => {
    const sealed = approved();
    for (const reading of ['61,250.75', '1980-05-17', '']) {
      // A decided fact goes back to review with its new reading (#713); a pending one keeps it as it is.
      const verdict = guard({ before: sealed, updatedFields: ['extractedValue'], after: { ...sealed, extractedValue: reading } });
      assert.ok(verdict.kind === 'clear');
      assert.equal('extractedValue' in verdict.patch, false);
      const pending = { ...unreviewed, extractedValue: reading };
      assert.deepEqual(guard({ before: unreviewed, updatedFields: ['extractedValue'], after: pending }), { kind: 'keep' });
    }
  });
});

describe('the guard’s own write and log for a SIN (#704)', () => {
  const writes: { factId: string; data: Record<string, unknown> }[] = [];
  const logged: string[] = [];

  const watch = () => {
    writes.length = 0;
    logged.length = 0;
    mock.method(FACT_GUARD_WRITE, 'update', async (factId: string, data: Record<string, unknown>) => {
      writes.push({ factId, data });
    });
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      mock.method(console, level, (...parts: unknown[]) => logged.push(parts.map(String).join(' ')));
    }
  };

  afterEach(() => mock.restoreAll());

  const saved = (fact: GuardedFact) => ({ id: FACT_ID, ...fact });

  const updateEvent = (before: GuardedFact, after: GuardedFact, updatedFields: string[], member?: string) =>
    ({
      workspaceMemberId: member,
      properties: { before: saved(before), after: saved(after), updatedFields },
    }) as unknown as Parameters<typeof guardFactReview>[0];

  it('writes the clear, logs the code and the fact id only, and its own write ends the chain', async () => {
    watch();
    const before = approved();
    const after = { ...before, status: 'EDITED', editedValue: `SIN ${SAMPLE_SIN}`, rejectReason: SAMPLE_SIN };
    const event = updateEvent(before, after, ['status', 'editedValue', 'rejectReason'], ADVISOR);
    assert.deepEqual(await guardFactReview(event), { verdict: 'holds_sin' });
    assert.deepEqual(writes, [{ factId: FACT_ID, data: cleared(3) }]);
    assert.deepEqual(logged, [`review_holds_sin fact ${FACT_ID}`]);
    assert.ok(logged.every((line) => !line.replace(/\D/g, '').includes(SIN_DIGITS)));

    // Twenty sends the guard's own write back to it as an update with no member: it must stop there.
    const next = { ...after, ...(writes[0]?.data as Partial<GuardedFact>) };
    assert.deepEqual(await guardFactReview(updateEvent(after, next, Object.keys(cleared(3)))), { verdict: 'keep' });
    assert.equal(writes.length, 1);
  });

  it('clears a created fact the same way, and the clear it writes is kept', async () => {
    watch();
    const after = { ...unreviewed, rejectReason: SAMPLE_SIN };
    const created = { workspaceMemberId: undefined, properties: { after: saved(after) } } as unknown as Parameters<
      typeof guardFactReviewOnCreate
    >[0];
    assert.deepEqual(await guardFactReviewOnCreate(created), { verdict: 'holds_sin' });
    assert.deepEqual(writes, [{ factId: FACT_ID, data: cleared(null) }]);
    assert.ok(logged.every((line) => !line.replace(/\D/g, '').includes(SIN_DIGITS)));

    const next = { ...after, ...(writes[0]?.data as Partial<GuardedFact>) };
    assert.deepEqual(await guardFactReview(updateEvent(after, next, Object.keys(cleared(null)))), { verdict: 'keep' });
    assert.equal(writes.length, 1);
  });
});
