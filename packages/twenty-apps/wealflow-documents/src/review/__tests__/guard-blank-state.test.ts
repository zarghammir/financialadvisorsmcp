import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { FACT_GUARD_WRITE, guardFactReview, guardFactReviewOnCreate } from '../guard-fact-review.ts';
import { GUARD_TRIGGER_FIELD_NAMES, type GuardedFact } from '../guard-fact-write.ts';
import { handleReviewRequest } from '../handle-review-request.ts';
import { decideReview, type ReviewableFact, type ReviewPatch } from '../review-decision.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from '../review-seal.ts';

// #1229. Synthetic only; ids are padded with hex letters, never a long run of digits.
const KEY = 'r'.repeat(32);
const ADVISOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOCUMENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FACT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee1229';
const NOW = new Date('2026-11-24T18:00:00.000Z');
const BLANK_HOLD = 'This tax line is blank on the uploaded form.';

type SavedFact = GuardedFact & { id: string; holdReason?: string | null };

const saved = (over: Partial<SavedFact> = {}): SavedFact => ({
  id: FACT_ID,
  status: 'PENDING',
  extractedValue: '',
  fieldName: 't1.line_10400_other_employment_income',
  subject: 'HOLDER',
  partyIndex: null,
  editedValue: null,
  rejectReason: null,
  reviewedById: null,
  reviewedAt: null,
  reviewRound: null,
  reviewSeal: null,
  extractionState: null,
  ...over,
});

// A decision the review route made and sealed, as stored.
const sealedApproval = (fact: SavedFact): SavedFact => ({
  ...fact,
  ...decideReview({ fact: { ...fact, holdReason: null }, action: { kind: 'approve' }, actorId: ADVISOR, now: NOW, sealKey: KEY }),
});

const writes: Record<string, unknown>[] = [];
const lastWrite = (): Record<string, unknown> | undefined => writes[writes.length - 1];
let keyBefore: string | undefined;

beforeEach(() => {
  keyBefore = process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
  process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = KEY;
  writes.length = 0;
  mock.method(FACT_GUARD_WRITE, 'update', async (_factId: string, data: Record<string, unknown>) => {
    writes.push(data);
  });
  mock.method(console, 'warn', () => undefined);
});

afterEach(() => {
  mock.restoreAll();
  if (keyBefore === undefined) delete process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
  else process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = keyBefore;
});

// The real handlers Twenty calls; only the guard's own write is faked.
const update = (before: SavedFact, after: SavedFact, workspaceMemberId: string | null) =>
  guardFactReview({
    workspaceMemberId,
    properties: {
      before,
      after,
      updatedFields: Object.keys(after).filter((field) => (before as Record<string, unknown>)[field] !== (after as Record<string, unknown>)[field]),
    },
  } as unknown as Parameters<typeof guardFactReview>[0]);

const create = (after: SavedFact, workspaceMemberId: string | null) =>
  guardFactReviewOnCreate({ workspaceMemberId, properties: { after } } as unknown as Parameters<typeof guardFactReviewOnCreate>[0]);

const WRITERS: Array<[string, string | null]> = [
  ['a member', ADVISOR],
  ['an API key', null],
];

describe('a blank nobody verified cannot be approved by marking it blank in the same write (#1229)', () => {
  it('NEGATIVE (a): a member who sets blank and APPROVED in one write on an empty fact sends it back to review', async () => {
    for (const extractedValue of ['', null]) {
      const before = saved({ extractedValue });
      const answer = await update(before, { ...before, extractionState: 'blank', status: 'APPROVED' }, ADVISOR);
      assert.deepEqual(answer, { verdict: 'clear' }, String(extractedValue));
      assert.equal(lastWrite()?.status, 'PENDING');
      assert.equal(lastWrite()?.reviewedById, null);
      assert.equal(lastWrite()?.extractionState, null);
    }
  });

  it('NEGATIVE (b): an API key that sets blank and APPROVED in one write, stamped or not, sends it back to review', async () => {
    const before = saved();
    const bare = { ...before, extractionState: 'blank', status: 'APPROVED' };
    const forged = { ...bare, reviewedById: ADVISOR, reviewedAt: NOW.toISOString(), reviewRound: 1, reviewSeal: 'f'.repeat(64) };
    for (const after of [bare, forged]) {
      assert.deepEqual(await update(before, after, null), { verdict: 'clear' });
      assert.equal(lastWrite()?.status, 'PENDING');
      assert.equal(lastWrite()?.extractionState, null);
    }
  });

  it('NEGATIVE (c): the guard runs on a write that changes only the extraction state', () => {
    assert.ok((GUARD_TRIGGER_FIELD_NAMES as readonly string[]).includes('extractionState'));
  });

  it('NEGATIVE (c): changing only the extraction state of a decided fact, by any writer, sends it back to review', async () => {
    // A change to blank also gets its stored state back; a change away from blank only loses the decision.
    const cases: Array<[string, SavedFact, string | null, object]> = [
      ['a read value marked blank', sealedApproval(saved({ extractedValue: '500.00', extractionState: 'present' })), 'blank', { extractionState: 'present' }],
      ['a verified blank marked present', sealedApproval(saved({ extractionState: 'blank' })), 'present', {}],
      ['a verified blank with its state emptied', sealedApproval(saved({ extractionState: 'blank' })), null, {}],
    ];
    for (const [name, decided, extractionState, restored] of cases) {
      for (const [writer, workspaceMemberId] of WRITERS) {
        const label = `${name}, ${writer}`;
        assert.deepEqual(await update(decided, { ...decided, extractionState }, workspaceMemberId), { verdict: 'clear' }, label);
        assert.deepEqual(
          lastWrite(),
          { reviewedById: null, reviewedAt: null, reviewSeal: null, reviewRound: decided.reviewRound, status: 'PENDING', ...restored },
          label,
        );
      }
    }
  });

  it('NEGATIVE (d): a fact created APPROVED, blank and empty by anyone but the reader goes back to review', async () => {
    for (const [writer, workspaceMemberId] of WRITERS) {
      for (const extractedValue of ['', null]) {
        const after = saved({ extractedValue, extractionState: 'blank', status: 'APPROVED' });
        assert.deepEqual(await create(after, workspaceMemberId), { verdict: 'clear' }, `${writer}, ${String(extractedValue)}`);
        assert.equal(lastWrite()?.status, 'PENDING');
        assert.equal(lastWrite()?.extractionState, null);
      }
    }
  });
});

// The guard's own write lands as an update with no member; fed back, it must change nothing more.
const settle = async (after: SavedFact) => {
  const stored = { ...after, ...(lastWrite() as Partial<SavedFact>) };
  const writesBefore = writes.length;
  assert.deepEqual(await update(after, stored, null), { verdict: 'keep' }, 'the guard’s own write is kept');
  assert.equal(writes.length, writesBefore, 'no second write');
  return stored;
};

describe('only the reader marks a fact blank, when it makes it (#1229)', () => {
  it('NEGATIVE: marking a pending empty fact blank, then approving it, goes back to review: the blank is put back first', async () => {
    for (const [writer, workspaceMemberId] of WRITERS) {
      writes.length = 0;
      const pending = saved();
      const marked = { ...pending, extractionState: 'blank' };
      assert.deepEqual(await update(pending, marked, workspaceMemberId), { verdict: 'restore' }, writer);
      assert.deepEqual(lastWrite(), { extractionState: null }, writer);
      const stored = await settle(marked);
      assert.equal(stored.extractionState, null);
      assert.deepEqual(await update(stored, { ...stored, status: 'APPROVED' }, ADVISOR), { verdict: 'clear' }, writer);
      assert.equal(lastWrite()?.status, 'PENDING');
    }
  });

  it('a put-back is written once: the guard’s own write, fed back, is a no-op, whatever state it restores', async () => {
    for (const extractionState of [null, 'present', 'unreadable']) {
      writes.length = 0;
      const pending = saved({ extractionState });
      const marked = { ...pending, extractionState: 'blank' };
      assert.deepEqual(await update(pending, marked, ADVISOR), { verdict: 'restore' });
      assert.equal((await settle(marked)).extractionState, extractionState);
      assert.equal(writes.length, 1);
    }
    // The same for a clear that carries the put-back, and for a create.
    writes.length = 0;
    const pending = saved();
    const approvedBlank = { ...pending, extractionState: 'blank', status: 'APPROVED' };
    assert.deepEqual(await update(pending, approvedBlank, ADVISOR), { verdict: 'clear' });
    assert.equal((await settle(approvedBlank)).extractionState, null);
    const memberMade = saved({ extractionState: 'blank' });
    assert.deepEqual(await create(memberMade, ADVISOR), { verdict: 'restore' });
    assert.equal((await settle(memberMade)).extractionState, null);
    assert.equal(writes.length, 2);
  });

  it('a change away from blank is not put back: putting it back would write blank, and be put back again', async () => {
    const readerBlank = saved({ extractionState: 'blank' });
    for (const extractionState of [null, 'present']) {
      assert.deepEqual(await update(readerBlank, { ...readerBlank, extractionState }, ADVISOR), { verdict: 'keep' });
    }
    assert.equal(writes.length, 0);
  });
});

describe('a verified blank belongs to the line and reading the reader found it on (#1229 review)', () => {
  const MOVES: Array<[string, Partial<SavedFact>]> = [
    ['another line', { fieldName: 't1.line_10100_employment_income' }],
    ['another person', { subject: 'SPOUSE' }],
    ['another party', { partyIndex: 2 }],
    ['a reading of only spaces', { extractedValue: '   ' }],
  ];

  it('NEGATIVE: a reader blank moved to another line or reading loses its blank, then an Approve goes back to review', async () => {
    for (const [name, move] of MOVES) {
      for (const [writer, workspaceMemberId] of WRITERS) {
        writes.length = 0;
        const label = `${name}, ${writer}`;
        const readerBlank = saved({ extractionState: 'blank' });
        const moved = { ...readerBlank, ...move };
        assert.deepEqual(await update(readerBlank, moved, workspaceMemberId), { verdict: 'restore' }, label);
        assert.deepEqual(lastWrite(), { extractionState: null }, label);
        const stored = await settle(moved);
        assert.deepEqual(await update(stored, { ...stored, status: 'APPROVED' }, ADVISOR), { verdict: 'clear' }, label);
        assert.equal(lastWrite()?.status, 'PENDING', label);
      }
    }
  });

  it('NEGATIVE: an approved reader blank moved to another line goes back to review without its blank, once', async () => {
    for (const [name, move] of MOVES) {
      writes.length = 0;
      const decided = sealedApproval(saved({ extractionState: 'blank' }));
      const moved = { ...decided, ...move };
      assert.deepEqual(await update(decided, moved, ADVISOR), { verdict: 'clear' }, name);
      assert.equal(lastWrite()?.status, 'PENDING', name);
      assert.equal(lastWrite()?.extractionState, null, name);
      await settle(moved);
      assert.equal(writes.length, 1, name);
    }
  });

  it('NEGATIVE: an Approve that lands before the put-back is cleared by the put-back’s own event', async () => {
    const pending = saved();
    const marked = { ...pending, extractionState: 'blank' };
    assert.deepEqual(await update(pending, marked, ADVISOR), { verdict: 'restore' });
    const putBack = lastWrite() as Partial<SavedFact>;
    // The member's Approve is saved and guarded first, while the forged blank is still stored.
    const approved = { ...marked, status: 'APPROVED' };
    assert.deepEqual(await update(marked, approved, ADVISOR), { verdict: 'restamp' });
    const restamped = { ...approved, ...(lastWrite() as Partial<SavedFact>) };
    const healed = { ...restamped, ...putBack };
    assert.deepEqual(await update(restamped, healed, null), { verdict: 'clear' });
    assert.equal(lastWrite()?.status, 'PENDING');
    assert.equal((await settle(healed)).extractionState, null);
  });
});

describe('what stays as it is (#1229)', () => {
  it('(e) the reader’s own blank, created pending and unstamped with no member, is left alone', async () => {
    const readerBlank = saved({ extractionState: 'blank', holdReason: BLANK_HOLD });
    assert.deepEqual(await create(readerBlank, null), { verdict: 'keep' });
    assert.deepEqual(await create(saved({ extractedValue: '500.00', extractionState: 'present' }), null), { verdict: 'keep' });
    assert.equal(writes.length, 0);
  });

  it('(f) a reader-verified blank approved later, by a member or through the route, stands as today', async () => {
    const readerBlank = saved({ extractionState: 'blank' });
    assert.deepEqual(await update(readerBlank, { ...readerBlank, status: 'APPROVED' }, ADVISOR), { verdict: 'restamp' });
    assert.equal(lastWrite()?.reviewedById, ADVISOR);

    const routeWrites: ReviewPatch[] = [];
    const answer = await handleReviewRequest({
      body: { action: 'approve', factId: FACT_ID },
      actorId: ADVISOR,
      sealKey: KEY,
      now: NOW,
      dependencies: {
        callerCanUpdateFacts: async () => true,
        loadFactAsCaller: async () => ({ ...readerBlank, holdReason: BLANK_HOLD, documentId: DOCUMENT_ID }) as ReviewableFact,
        listDocumentFactsAsCaller: async () => ({ facts: [{ ...readerBlank, holdReason: BLANK_HOLD, documentId: DOCUMENT_ID } as ReviewableFact], complete: true }),
        writeFact: async (_factId, patch) => {
          routeWrites.push(patch);
        },
      },
    });
    assert.equal(answer.ok, true);
    assert.equal(routeWrites.length, 1);
    // The route writes with the app's token, so its event has no member; the guard keeps the sealed write.
    const writesBefore = writes.length;
    assert.deepEqual(await update(readerBlank, { ...readerBlank, ...routeWrites[0]! }, null), { verdict: 'keep' });
    assert.equal(writes.length, writesBefore);
  });

  it('(g) 0 is a value: approved by a member, made by a member or sealed by the route, it stands', async () => {
    for (const extractedValue of ['0', '0.00']) {
      for (const extractionState of [null, 'present']) {
        const before = saved({ extractedValue, extractionState });
        const label = `${extractedValue}, ${String(extractionState)}`;
        assert.deepEqual(await update(before, { ...before, status: 'APPROVED' }, ADVISOR), { verdict: 'restamp' }, label);
        assert.deepEqual(await update(before, sealedApproval(before), null), { verdict: 'keep' }, label);
      }
      assert.deepEqual(await create(saved({ extractedValue, status: 'APPROVED' }), ADVISOR), { verdict: 'restamp' }, extractedValue);
    }
  });
});
