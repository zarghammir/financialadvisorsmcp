import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REFUSAL_WORDS } from '../facts-pane-model.ts';
import {
  DECIDED_CONTENT_FIELD_NAMES,
  GUARD_TRIGGER_FIELD_NAMES,
  guardFactWrite,
  type GuardedFact,
} from '../guard-fact-write.ts';
import {
  decideReview,
  MAX_REVIEW_TEXT_LENGTH,
  parseReviewRequest,
  splitReadyFacts,
  type ReviewableFact,
} from '../review-decision.ts';
import {
  readReviewSealKey,
  REVIEW_SEAL_KEY_VARIABLE_NAME,
  reviewSeal,
  verifyReviewSeal,
} from '../review-seal.ts';

// Synthetic only.
const KEY = 'r'.repeat(32);
const FACT_ID = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_FACT_ID = '22222222-2222-4222-8222-222222222222';
const ADVISOR = '44444444-4444-4444-8444-444444444444';
const COLLEAGUE = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-11-09T18:00:00.000Z');

const fact = (overrides: Partial<ReviewableFact> = {}): ReviewableFact => ({
  id: FACT_ID,
  extractedValue: '52000',
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  ...overrides,
});

const decide = (action: Parameters<typeof decideReview>[0]['action'], over: Partial<ReviewableFact> = {}) =>
  decideReview({ fact: fact(over), action, actorId: ADVISOR, now: NOW, sealKey: KEY });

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

const guard = (input: Partial<Parameters<typeof guardFactWrite>[0]> & { after: GuardedFact }) =>
  guardFactWrite({
    factId: FACT_ID,
    workspaceMemberId: null,
    updatedFields: ['status', 'reviewedById', 'reviewedAt', 'reviewSeal', 'reviewRound'],
    before: unreviewed,
    now: NOW,
    sealKey: KEY,
    ...input,
  });

const asWritten = (patch: ReturnType<typeof decideReview>): GuardedFact => ({ ...unreviewed, ...patch });

describe('review request', () => {
  it('ignores a reviewedBy and reviewedAt sent with the request', () => {
    const parsed = parseReviewRequest(
      JSON.stringify({
        action: 'approve',
        factId: FACT_ID,
        reviewedBy: COLLEAGUE,
        reviewedById: COLLEAGUE,
        reviewedAt: '2020-01-01T00:00:00.000Z',
      }),
    );
    assert.equal(parsed.ok, true);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.request, { kind: 'one', factId: FACT_ID, action: { kind: 'approve' }, copyIds: [] });
    // #891: only an approval carries the row's copies; ids only
    const withCopy = parseReviewRequest({ action: 'approve', factId: FACT_ID, copyIds: [FACT_ID] });
    assert.deepEqual(withCopy.ok && withCopy.request, { kind: 'one', factId: FACT_ID, action: { kind: 'approve' }, copyIds: [FACT_ID] });
    const editWithCopy = parseReviewRequest({ action: 'edit', factId: FACT_ID, value: '5', copyIds: [FACT_ID] });
    assert.deepEqual(editWithCopy.ok && editWithCopy.request.kind === 'one' && editWithCopy.request.copyIds, []);

    const patch = decide(parsed.request.kind === 'one' ? parsed.request.action : { kind: 'approve' });
    assert.equal(patch.reviewedById, ADVISOR);
    assert.equal(patch.reviewedAt, NOW.toISOString());
  });

  it('needs a reason to reject and a value to edit, trimmed and at most the limit', () => {
    const refusal = (body: object) => {
      const parsed = parseReviewRequest(body);
      return parsed.ok ? undefined : parsed.refusal.code;
    };
    assert.equal(refusal({ action: 'reject', factId: FACT_ID, reason: '   ' }), 'reason_required');
    assert.equal(refusal({ action: 'edit', factId: FACT_ID }), 'value_required');
    assert.equal(
      refusal({ action: 'edit', factId: FACT_ID, value: 'x'.repeat(MAX_REVIEW_TEXT_LENGTH + 1) }),
      'too_long',
    );
    assert.equal(refusal({ action: 'approve', factId: 'not-an-id' }), 'missing_fact');
    assert.equal(refusal({ action: 'approveReady' }), 'missing_document');
    assert.equal(refusal({ action: 'approveReady', documentId: DOCUMENT_ID }), 'missing_facts');
    assert.equal(refusal({ action: 'approveReady', documentId: DOCUMENT_ID, factIds: ['nope'] }), 'missing_facts');
    // The id list is bounded at 1,000: that many is read, one more is refused.
    const manyIds = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    assert.equal(parseReviewRequest({ action: 'approveReady', documentId: DOCUMENT_ID, factIds: manyIds(1000) }).ok, true);
    assert.equal(refusal({ action: 'approveReady', documentId: DOCUMENT_ID, factIds: manyIds(1001) }), 'missing_facts');
    assert.equal(refusal({ action: 'delete', factId: FACT_ID }), 'unknown_action');
    assert.equal(parseReviewRequest('{oops').ok, false);
    assert.deepEqual(parseReviewRequest({ action: 'reject', factId: FACT_ID, reason: ' Wrong value ' }), {
      ok: true,
      request: { kind: 'one', factId: FACT_ID, action: { kind: 'reject', reason: 'Wrong value' }, copyIds: [] },
    });
  });
});

// The SIN in these tests is the app's existing synthetic one (check-facts.test.ts, the comb in views.ts).
describe('a SIN typed into a decision', () => {
  const refusal = (body: object) => {
    const parsed = parseReviewRequest(body);
    return parsed.ok ? undefined : parsed.refusal.code;
  };

  it('refuses an edit whose value shows a SIN, plain or as a comb', () => {
    assert.equal(refusal({ action: 'edit', factId: FACT_ID, value: '046-454-286' }), 'holds_sin');
    assert.equal(refusal({ action: 'edit', factId: FACT_ID, value: 'SIN 046 454 286' }), 'holds_sin');
    assert.equal(refusal({ action: 'edit', factId: FACT_ID, value: '0 4 6 4 5 4 2 8 6' }), 'holds_sin');
  });

  it('refuses a reject reason that shows a SIN', () => {
    assert.equal(refusal({ action: 'reject', factId: FACT_ID, reason: 'Belongs to 046-454-286' }), 'holds_sin');
  });

  it('still takes a clean edit and a clean reason', () => {
    assert.deepEqual(parseReviewRequest({ action: 'edit', factId: FACT_ID, value: '52,000.00' }), {
      ok: true,
      request: { kind: 'one', factId: FACT_ID, action: { kind: 'edit', value: '52,000.00' }, copyIds: [] },
    });
    assert.equal(refusal({ action: 'edit', factId: FACT_ID, value: '2025' }), undefined);
    assert.equal(refusal({ action: 'reject', factId: FACT_ID, reason: 'Wrong year, it is 2024' }), undefined);
  });

  it('tells the reviewer why in plain words, without repeating the number', () => {
    assert.match(REFUSAL_WORDS.holds_sin ?? '', /SIN/);
    assert.doesNotMatch(REFUSAL_WORDS.holds_sin ?? '', /\d/);
  });
});

describe('review decision', () => {
  it('approve sets the status and the stamp only, keeping an earlier edit on record', () => {
    const patch = decide({ kind: 'approve' }, { editedValue: '51000', status: 'EDITED', reviewRound: 2 });
    assert.equal(patch.status, 'APPROVED');
    assert.equal(patch.editedValue, '51000');
    assert.equal(patch.rejectReason, null);
    assert.equal(patch.reviewRound, 3);
    assert.equal('extractedValue' in patch, false);
  });

  it('edit is approved with the advisor value, never touching what was read', () => {
    const patch = decide({ kind: 'edit', value: '53000' });
    assert.equal(patch.status, 'EDITED');
    assert.equal(patch.editedValue, '53000');
    assert.equal('extractedValue' in patch, false);
    assert.equal(decide({ kind: 'edit', value: '52000' }).status, 'APPROVED');
  });

  it('reject keeps the reason', () => {
    const patch = decide({ kind: 'reject', reason: 'Not this client’s' });
    assert.equal(patch.status, 'REJECTED');
    assert.equal(patch.rejectReason, 'Not this client’s');
  });

  it('approve all leaves held and decided facts untouched', () => {
    const facts = [
      fact({ id: 'a' }),
      fact({ id: 'b', holdReason: 'Only on a summary page' }),
      fact({ id: 'c', holdReason: '   ' }),
      fact({ id: 'd', status: 'REJECTED' }),
      fact({ id: 'e', status: 'APPROVED', holdReason: 'Two values for one line' }),
    ];
    const { ready, held } = splitReadyFacts(facts);
    assert.deepEqual(ready.map((item) => item.id), ['a', 'c']);
    assert.deepEqual(held.map((item) => item.id), ['b']);
  });
});

describe('review seal', () => {
  it('reads only a key of at least 32 characters', () => {
    assert.equal(readReviewSealKey({}), undefined);
    assert.equal(readReviewSealKey({ [REVIEW_SEAL_KEY_VARIABLE_NAME]: 'short' }), undefined);
    assert.equal(readReviewSealKey({ [REVIEW_SEAL_KEY_VARIABLE_NAME]: ` ${KEY} ` }), KEY);
  });

  it('fails for a seal copied from another fact, a changed value or another key', () => {
    const patch = decide({ kind: 'approve' });
    const review = { factId: FACT_ID, ...patch };
    assert.equal(verifyReviewSeal(review, patch.reviewSeal, KEY), true);
    assert.equal(verifyReviewSeal({ ...review, factId: OTHER_FACT_ID }, patch.reviewSeal, KEY), false);
    assert.equal(verifyReviewSeal({ ...review, status: 'EDITED' }, patch.reviewSeal, KEY), false);
    assert.equal(verifyReviewSeal(review, patch.reviewSeal, 's'.repeat(32)), false);
    assert.equal(verifyReviewSeal(review, 'not-hex', KEY), false);
  });

  it('covers the instant, not how the date is spelled', () => {
    const patch = decide({ kind: 'approve' });
    const respelled = { factId: FACT_ID, ...patch, reviewedAt: '2026-11-09T18:00:00Z' };
    assert.equal(verifyReviewSeal(respelled, reviewSeal({ factId: FACT_ID, ...patch }, KEY), KEY), true);
  });
});

describe('fact write guard', () => {
  it('keeps the app’s own sealed stamp', () => {
    assert.deepEqual(guard({ after: asWritten(decide({ kind: 'approve' })) }), { kind: 'keep' });
  });

  it('clears a forged stamp written with no member', () => {
    const forged: GuardedFact = {
      ...unreviewed,
      status: 'APPROVED',
      reviewedById: COLLEAGUE,
      reviewedAt: NOW.toISOString(),
      reviewRound: 1,
      reviewSeal: 'f'.repeat(64),
    };
    assert.equal(guard({ after: forged }).kind, 'clear');
  });

  it('clears a seal copied from another fact', () => {
    const other = decideReview({
      fact: fact({ id: OTHER_FACT_ID }),
      action: { kind: 'approve' },
      actorId: ADVISOR,
      now: NOW,
      sealKey: KEY,
    });
    assert.equal(guard({ after: asWritten(other) }).kind, 'clear');
  });

  it('clears an old seal written back over a later decision', () => {
    const approved = asWritten(decide({ kind: 'approve' }));
    const rejected = asWritten(decide({ kind: 'reject', reason: 'Wrong value' }, { reviewRound: approved.reviewRound }));
    assert.deepEqual(guard({ before: approved, after: rejected }), { kind: 'keep' });
    assert.equal(guard({ before: rejected, after: approved }).kind, 'clear');
  });

  it('refuses an old seal brought back in two steps: lower the round, then write the old decision', () => {
    const approved = asWritten(decide({ kind: 'approve' }));
    const rejected = asWritten(decide({ kind: 'reject', reason: 'Wrong value' }, { reviewRound: approved.reviewRound }));
    for (const lowered of [null, 0]) {
      const attack = { ...rejected, reviewRound: lowered };
      const stepOne = guard({ before: rejected, after: attack });
      const afterStepOne = stepOne.kind === 'keep' ? attack : { ...attack, ...stepOne.patch };
      assert.equal(afterStepOne.reviewRound, rejected.reviewRound);
      assert.equal(guard({ before: afterStepOne, after: approved }).kind, 'clear');
    }
  });

  it('puts back a round an unstamped write lowered, then keeps its own write', () => {
    const before: GuardedFact = { ...unreviewed, status: 'REJECTED', reviewRound: 3 };
    for (const sealKey of [KEY, undefined]) {
      for (const lowered of [null, 1]) {
        const after = { ...before, reviewRound: lowered };
        const verdict = guard({ before, after, sealKey });
        assert.ok(verdict.kind === 'clear');
        assert.equal(verdict.patch.reviewRound, 3);
        assert.deepEqual(guard({ before: after, after: { ...after, ...verdict.patch }, sealKey }), { kind: 'keep' });
      }
    }
  });

  // Two readers trust APPROVED on its own, so a decision that keeps no valid stamp goes back to pending.
  it('sends a decision with no stamp, or a refused one, from a write with no member back to pending', () => {
    const forged = { reviewedById: COLLEAGUE, reviewedAt: NOW.toISOString(), reviewRound: 2, reviewSeal: 'f'.repeat(64) };
    for (const status of ['APPROVED', 'EDITED', 'REJECTED']) {
      for (const sealKey of [KEY, undefined]) {
        for (const after of [{ ...unreviewed, status }, { ...unreviewed, status, ...forged }]) {
          const verdict = guard({ after, sealKey });
          assert.ok(verdict.kind === 'clear', `${status} ${String(sealKey !== undefined)}`);
          assert.equal(verdict.patch.status, 'PENDING');
          // Fed its own write, the guard keeps it: no loop.
          assert.deepEqual(guard({ before: after, after: { ...after, ...verdict.patch }, sealKey }), { kind: 'keep' });
        }
      }
    }
  });

  it('sends back only the stamp and the status: a hold reason and the words stay, so a held fact is held again', () => {
    const verdict = guard({ after: { ...unreviewed, status: 'EDITED', editedValue: 'fifty thousand' } });
    assert.ok(verdict.kind === 'clear');
    assert.deepEqual(Object.keys(verdict.patch).sort(), ['reviewRound', 'reviewSeal', 'reviewedAt', 'reviewedById', 'status']);
  });

  it('leaves the status of a sealed decision, and of a pending fact losing a stray stamp, as they are', () => {
    assert.deepEqual(guard({ after: asWritten(decide({ kind: 'approve' })) }), { kind: 'keep' });
    const stray = guard({ after: { ...unreviewed, reviewSeal: 'stray' } });
    assert.ok(stray.kind === 'clear');
    assert.equal('status' in stray.patch, false);
  });

  it('restamps a member’s direct write to that member and the server clock, ignoring what they sent', () => {
    const memberWrite: GuardedFact = {
      ...unreviewed,
      status: 'APPROVED',
      reviewedById: COLLEAGUE,
      reviewedAt: '2020-01-01T00:00:00.000Z',
      reviewRound: 41,
    };
    const verdict = guard({ workspaceMemberId: ADVISOR, after: memberWrite });
    assert.equal(verdict.kind, 'restamp');
    assert.ok(verdict.kind === 'restamp');
    assert.equal(verdict.patch.reviewedById, ADVISOR);
    assert.equal(verdict.patch.reviewedAt, NOW.toISOString());
    assert.equal(verdict.patch.reviewRound, 42);
    // The restamp is itself a write with no member, and the guard keeps it.
    assert.deepEqual(
      guard({ before: memberWrite, after: { ...memberWrite, ...verdict.patch } }),
      { kind: 'keep' },
    );
  });

  it('with no key, clears any stamp and leaves an unstamped fact alone', () => {
    const sealed = asWritten(decide({ kind: 'approve' }));
    assert.equal(guard({ after: sealed, sealKey: undefined }).kind, 'clear');
    assert.equal(guard({ workspaceMemberId: ADVISOR, after: sealed, sealKey: undefined }).kind, 'clear');
    assert.deepEqual(guard({ after: unreviewed, sealKey: undefined }), { kind: 'keep' });
  });

  it('leaves its own clearing write and unrelated writes alone', () => {
    assert.deepEqual(guard({ after: unreviewed }), { kind: 'keep' });
    // Twenty reads an emptied text field back as '', so a cleared seal is not a stamp.
    assert.deepEqual(guard({ after: { ...unreviewed, reviewSeal: '' } }), { kind: 'keep' });
    assert.deepEqual(
      guard({ updatedFields: ['holdReason'], after: { ...unreviewed, reviewSeal: 'f'.repeat(64) } }),
      { kind: 'keep' },
    );
  });
});

describe('a decision covers what it was made on', () => {
  const CHANGES: Array<[string, Partial<GuardedFact>]> = [
    ['the reading', { extractedValue: '53000' }],
    ['the line it is read for', { fieldName: 'noa.rrsp_deduction_limit' }],
    ['whose value it is', { subject: 'SPOUSE' }],
    ['the party it is about', { partyIndex: 2 }],
  ];
  const DECISIONS: Array<Parameters<typeof decideReview>[0]['action']> = [
    { kind: 'approve' },
    { kind: 'edit', value: 'fifty thousand' },
    { kind: 'reject', reason: 'Wrong value' },
  ];

  it('runs on a write that changes only what was decided on', () => {
    for (const field of DECIDED_CONTENT_FIELD_NAMES) assert.ok((GUARD_TRIGGER_FIELD_NAMES as readonly string[]).includes(field), field);
  });

  it('sends an approved, edited or rejected fact back to pending, its stamp cleared, when any writer changes it', () => {
    for (const action of DECISIONS) {
      const decided = asWritten(decide(action));
      for (const [name, change] of CHANGES) {
        for (const workspaceMemberId of [null, ADVISOR]) {
          const after = { ...decided, ...change };
          const verdict = guard({ workspaceMemberId, before: decided, updatedFields: Object.keys(change), after });
          const label = `${decided.status}, ${name}, ${workspaceMemberId === null ? 'an API key' : 'a member'}`;
          assert.ok(verdict.kind === 'clear', label);
          assert.deepEqual(
            verdict.patch,
            { reviewedById: null, reviewedAt: null, reviewSeal: null, reviewRound: decided.reviewRound, status: 'PENDING' },
            label,
          );
          // Fed its own write, the guard keeps it: no loop.
          assert.deepEqual(guard({ before: after, after: { ...after, ...verdict.patch } }), { kind: 'keep' }, label);
        }
      }
    }
  });

  it('sends it back when the decision and a new reading come in one write', () => {
    const decided = asWritten(decide({ kind: 'approve' }));
    const verdict = guard({ before: unreviewed, after: { ...decided, extractedValue: '53000' } });
    assert.ok(verdict.kind === 'clear');
    assert.equal(verdict.patch.status, 'PENDING');
  });

  it('keeps the extractor’s own write on a pending fact as it is', () => {
    for (const [name, change] of CHANGES) {
      const verdict = guard({ before: unreviewed, updatedFields: Object.keys(change), after: { ...unreviewed, ...change } });
      assert.deepEqual(verdict, { kind: 'keep' }, name);
    }
  });

  it('keeps a member’s Review decision, which never changes what was read', () => {
    for (const action of DECISIONS) assert.deepEqual(guard({ after: asWritten(decide(action)) }), { kind: 'keep' }, action.kind);
  });

  it('keeps a new decision on the new reading once the fact is back in review', () => {
    const decided = asWritten(decide({ kind: 'approve' }));
    const changed = { ...decided, extractedValue: '53000' };
    const verdict = guard({ before: decided, updatedFields: ['extractedValue'], after: changed });
    assert.ok(verdict.kind === 'clear');
    const back = { ...changed, ...verdict.patch };
    const again = decideReview({
      fact: fact({ extractedValue: '53000', reviewRound: back.reviewRound }),
      action: { kind: 'approve' },
      actorId: ADVISOR,
      now: NOW,
      sealKey: KEY,
    });
    assert.deepEqual(guard({ before: back, after: { ...back, ...again } }), { kind: 'keep' });
  });

  it('control: an emptied field read back as blank is no change', () => {
    const decided = { ...asWritten(decide({ kind: 'approve' })), fieldName: '' };
    assert.deepEqual(guard({ before: decided, updatedFields: ['fieldName'], after: { ...decided, fieldName: null } }), { kind: 'keep' });
  });

  it('control: a write that leaves what was decided on as it was keeps the decision', () => {
    const decided = asWritten(decide({ kind: 'approve' }));
    assert.deepEqual(guard({ before: decided, updatedFields: ['holdReason'], after: { ...decided } }), { kind: 'keep' });
  });
});
