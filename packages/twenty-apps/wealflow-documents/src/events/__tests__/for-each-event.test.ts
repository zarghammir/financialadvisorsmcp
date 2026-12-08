import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { OWNER_HOLD_REASON, type FactOwnerGuardDependencies, type SavedFactOwner } from '../../fact-owner/guard-fact-owner.ts';
import {
  guardFactOwnerOnCreateBatch,
  guardFactOwnerOnCreateBatchWith,
  guardFactOwnerOnCreateWith,
} from '../../fact-owner/twenty-fact-owner-guard.ts';
import { type SavedYearFact, type YearMoveDependencies } from '../../fact-year/move-fact-years.ts';
import {
  moveFactYearsOnCreateBatch,
  moveFactYearsOnCreateBatchWith,
  moveFactYearsOnCreateWith,
} from '../../fact-year/twenty-move-fact-years.ts';
import { type GuardedFact } from '../../review/guard-fact-write.ts';
import {
  FACT_GUARD_WRITE,
  guardFactReviewOnCreate,
  guardFactReviewOnCreateBatch,
} from '../../review/guard-fact-review.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from '../../review/review-seal.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { BatchEventsFailedError, forEachEvent } from '../for-each-event.ts';

// Synthetic only: ids are words, so no line holds a long run of digits.
const METADATA = { name: 'extractedFact.created', workspaceId: 'workspace', objectMetadata: {} };
const ADVISOR = 'advisor-member';
const NOW = new Date('2026-11-12T09:00:00.000Z');
const STAMP = '2026-11-11T10:00:00.000Z';

// One created-fact event as Twenty sends it, alone or inside a batch.
const created = <TRecord extends { id: string }>(after: TRecord, workspaceMemberId?: string) => ({
  recordId: after.id,
  workspaceMemberId,
  properties: { after },
});
type CreatedEvent = ReturnType<typeof created>;
const batch = (events: CreatedEvent[]) => ({ ...METADATA, events }) as never;
const single = (event: CreatedEvent) => ({ ...METADATA, ...event }) as never;

const logs: string[] = [];
const watchLogs = () => {
  logs.length = 0;
  mock.method(console, 'warn', (...parts: unknown[]) => logs.push(parts.map(String).join(' ')));
};

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe('forEachEvent (#643 item 3)', () => {
  it('gives each event its step in order, one at a time', async () => {
    const steps: string[] = [];
    let running = 0;
    const results = await forEachEvent('test', ['a', 'b', 'c'], async (event) => {
      running += 1;
      assert.equal(running, 1);
      await new Promise((resolve) => setImmediate(resolve));
      steps.push(event);
      running -= 1;
      return event.toUpperCase();
    });
    assert.deepEqual(steps, ['a', 'b', 'c']);
    assert.deepEqual(results, ['A', 'B', 'C']);
  });

  it('runs the rest after an event fails, logs only the error’s class, then rejects', async () => {
    const steps: string[] = [];
    const lines: string[] = [];
    const run = forEachEvent(
      'test',
      ['a', 'b', 'c'],
      async (event) => {
        steps.push(event);
        if (event === 'b') throw new TypeError('value 52000 for fact-b');
        return event;
      },
      { warn: (line) => lines.push(line) },
    );
    await assert.rejects(run, (error) => {
      assert.ok(error instanceof BatchEventsFailedError);
      assert.equal(error.message, 'test: 1 of 3 events failed');
      return true;
    });
    assert.deepEqual(steps, ['a', 'b', 'c']);
    assert.deepEqual(lines, [JSON.stringify({ event: 'test', outcome: 'event_failed', error: 'TypeError' })]);
  });

  // Twenty reruns a function only for an error with this name. Rerunning a batch would replay the review
  // guard's verdict from the event's snapshot over a later review: it must re-read the fact first.
  it('never asks Twenty to rerun the batch', async () => {
    const failing = forEachEvent(
      'test',
      ['a'],
      async () => {
        throw new Error('failed');
      },
      { warn: () => {} },
    );
    await assert.rejects(failing, (error) => {
      assert.ok(error instanceof Error);
      assert.notEqual(error.name, 'RetryableLogicFunctionError');
      assert.equal(error.name, 'BatchEventsFailedError');
      return true;
    });
  });

  it('does nothing for an empty batch', async () => {
    let calls = 0;
    const step = async () => {
      calls += 1;
    };
    assert.deepEqual(await forEachEvent('test', [], step), []);
    assert.deepEqual(await forEachEvent('test', undefined, step), []);
    assert.equal(calls, 0);
  });

  it('makes no client for an empty batch on any of the three triggers', async () => {
    let fetches = 0;
    mock.method(globalThis, 'fetch', async () => {
      fetches += 1;
      throw new Error('no network in tests');
    });
    assert.deepEqual(await guardFactOwnerOnCreateBatch(batch([])), []);
    assert.deepEqual(await guardFactReviewOnCreateBatch(batch([])), []);
    assert.deepEqual(await moveFactYearsOnCreateBatch(batch([])), []);
    assert.equal(fetches, 0);
  });
});

// The owner guard's store: reads and writes in the order they happen.
const ownerStore = (facts: SavedFactOwner[]) => {
  const steps: string[] = [];
  let stored = facts;
  const dependencies: FactOwnerGuardDependencies = {
    read: async (factId) => {
      steps.push(`read ${factId}`);
      return stored.find((fact) => fact.id === factId);
    },
    write: async (factId, patch) => {
      steps.push(`write ${factId} ${JSON.stringify(patch)}`);
      stored = stored.map((fact) => (fact.id === factId ? { ...fact, ...patch } : fact));
    },
  };
  return { steps, dependencies, stored: () => stored };
};

describe('the owner guard on a batch of new facts (#643 item 3)', () => {
  const clean: SavedFactOwner = { id: 'fact-clean', personId: 'person-a', companyId: null, holdReason: null };
  const both: SavedFactOwner = { id: 'fact-both', personId: 'person-a', companyId: 'company-a', holdReason: null };
  const noted: SavedFactOwner = { id: 'fact-noted', personId: 'person-a', companyId: 'company-a', holdReason: 'Ask the client' };
  // Deleted before the job ran: its event still comes, the store no longer holds it.
  const deleted: SavedFactOwner = { id: 'fact-deleted', personId: 'person-a', companyId: 'company-a', holdReason: null };
  const events = [created(clean), created(both), created(deleted), created(noted)];

  it('makes the same reads and writes, in order, as one run per fact', async () => {
    watchLogs();
    const batched = ownerStore([clean, both, noted]);
    const results = await guardFactOwnerOnCreateBatchWith(batched.dependencies)(batch(events));

    const one = ownerStore([clean, both, noted]);
    const singles = [];
    for (const event of events) singles.push(await guardFactOwnerOnCreateWith(one.dependencies)(single(event)));

    assert.deepEqual(results, singles);
    assert.deepEqual(batched.steps, one.steps);
    assert.deepEqual(batched.stored(), one.stored());
    assert.deepEqual(
      results.map((result) => result.verdict),
      ['keep', 'unlink', 'skip', 'unlink'],
    );
    assert.deepEqual(batched.steps.filter((step) => step.startsWith('write')), [
      `write fact-both ${JSON.stringify({ personId: null, companyId: null, holdReason: OWNER_HOLD_REASON })}`,
      `write fact-noted ${JSON.stringify({ personId: null, companyId: null })}`,
    ]);
  });

  it('skips a fact deleted before the job ran, and does not fail the batch', async () => {
    watchLogs();
    const store = ownerStore([both]);
    const results = await guardFactOwnerOnCreateBatchWith(store.dependencies)(batch([created(deleted), created(both)]));
    assert.deepEqual(results, [{ verdict: 'skip' }, { verdict: 'unlink' }]);
    assert.ok(logs.includes('fact_owner_skip fact fact-deleted'));
  });
});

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

type ReviewWrite = { factId: string; data: Record<string, unknown> };

// take() hands over the writes so far and starts a new list.
const watchReviewWrites = (failFor?: string) => {
  let writes: ReviewWrite[] = [];
  mock.method(FACT_GUARD_WRITE, 'update', async (factId: string, data: Record<string, unknown>) => {
    if (factId === failFor) throw new Error(`no record ${factId} for value 52000`);
    writes.push({ factId, data });
  });
  return {
    take: () => {
      const taken = writes;
      writes = [];
      return taken;
    },
  };
};

describe('the review guard on a batch of new facts (#643 item 3)', () => {
  // With no key the guard fails closed and never restamps, so the member's event would not show.
  let savedKey: string | undefined;
  beforeEach(() => {
    savedKey = process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
    process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = 'r'.repeat(32);
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
    else process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = savedKey;
  });

  // The member's own decided create comes first, so a batch that lent its member to the rest would
  // restamp the decided fact with no member instead of clearing it.
  const fromMember = created({ id: 'fact-member', ...unreviewed, status: 'APPROVED' }, ADVISOR);
  const clean = created({ id: 'fact-clean', ...unreviewed });
  const noMember = created({ id: 'fact-no-member', ...unreviewed, status: 'APPROVED', reviewedById: ADVISOR, reviewedAt: STAMP });
  const holdsSin = created({ id: 'fact-sin', ...unreviewed, rejectReason: SAMPLE_SIN });
  const events = [fromMember, clean, noMember, holdsSin];

  it('writes the same, in order, as one run per fact, each with its own member', async () => {
    mock.timers.enable({ apis: ['Date'], now: NOW });
    watchLogs();
    const writes = watchReviewWrites();
    const results = await guardFactReviewOnCreateBatch(batch(events));
    const batchedWrites = writes.take();

    const singles = [];
    for (const event of events) singles.push(await guardFactReviewOnCreate(single(event)));
    const singleWrites = writes.take();

    assert.deepEqual(results, singles);
    assert.deepEqual(batchedWrites, singleWrites);
    assert.deepEqual(
      results.map((result) => result.verdict),
      ['restamp', 'keep', 'clear', 'holds_sin'],
    );
    assert.deepEqual(
      batchedWrites.map((write) => write.factId),
      ['fact-member', 'fact-no-member', 'fact-sin'],
    );
    assert.equal(batchedWrites[0]?.data.reviewedById, ADVISOR);
    assert.equal(batchedWrites[1]?.data.reviewedById, null);
    assert.ok(logs.every((line) => !line.includes(SAMPLE_SIN)));
  });

  it('runs the rest when a fact was deleted before the job ran, then fails the batch', async () => {
    watchLogs();
    const writes = watchReviewWrites('fact-no-member');
    await assert.rejects(guardFactReviewOnCreateBatch(batch(events)), BatchEventsFailedError);
    assert.deepEqual(
      writes.take().map((write) => write.factId),
      ['fact-member', 'fact-sin'],
    );
    const failed = logs.filter((line) => line.includes('event_failed'));
    assert.deepEqual(failed, [
      JSON.stringify({ event: 'guard-fact-review-on-create', outcome: 'event_failed', error: 'Error' }),
    ]);
    assert.ok(logs.every((line) => !line.includes('52000')));
  });
});

// The year move's store, as move-fact-years.test.ts keeps it.
const yearStore = (facts: SavedYearFact[]) => {
  const steps: string[] = [];
  let stored = facts;
  const dependencies: YearMoveDependencies = {
    readFact: async (factId) => {
      steps.push(`read ${factId}`);
      return stored.find((fact) => fact.id === factId);
    },
    readDocumentFacts: async (documentId) => {
      steps.push(`list ${documentId}`);
      return { facts: stored.filter((fact) => fact.extractedDocumentId === documentId), complete: true };
    },
    writeValueYear: async (factId, patch) => {
      steps.push(`write ${factId} ${patch.valueYear}`);
      stored = stored.map((fact) => (fact.id === factId ? { ...fact, ...patch } : fact));
    },
    readSealKey: () => TEST_SEAL_KEY,
  };
  return { steps, dependencies, stored: () => stored };
};

// Sealed by the review route, as an approved tax year must be (#750).
const yearFact = (id: string, documentId: string, overrides: Partial<SavedYearFact> = {}): SavedYearFact => {
  const fact: SavedYearFact = {
    id,
    fieldName: 'noa.total_income',
    extractedValue: '52000.00',
    editedValue: null,
    status: 'PENDING',
    extractedDocumentId: documentId,
    valueYear: null,
    valueYearBasis: 'DOCUMENT',
    reviewedAt: STAMP,
    reviewedById: ADVISOR,
    rejectReason: null,
    reviewRound: 1,
    reviewSeal: null,
    ...overrides,
  };
  return withReviewSeal({ ...fact, status: fact.status ?? '' });
};

describe('the year move on a batch of new facts (#643 item 3)', () => {
  const taxYear = (id: string, documentId: string, year: string) =>
    yearFact(id, documentId, { fieldName: 'noa.tax_year', extractedValue: year, status: 'APPROVED', valueYear: null, valueYearBasis: null });
  const facts = [
    taxYear('year-a', 'document-a', '2025'),
    yearFact('income-a', 'document-a'),
    taxYear('year-b', 'document-b', '2024'),
    yearFact('income-b', 'document-b'),
  ];
  // Deleted before the job ran: the store no longer holds it.
  const deleted = taxYear('year-deleted', 'document-a', '2023');
  const events = [...facts.map((fact) => created(fact)), created(deleted)];

  it('files two documents under the same years as one run per fact', async () => {
    watchLogs();
    const batched = yearStore(facts);
    const results = await moveFactYearsOnCreateBatchWith(batched.dependencies)(batch(events));

    const one = yearStore(facts);
    const singles = [];
    for (const event of events) singles.push(await moveFactYearsOnCreateWith(one.dependencies)(single(event)));

    assert.deepEqual(results, singles);
    assert.deepEqual(batched.steps, one.steps);
    assert.deepEqual(batched.stored(), one.stored());
    assert.deepEqual(
      results.map((result) => result.verdict),
      ['moved', 'keep', 'moved', 'keep', 'skip'],
    );
    const years = Object.fromEntries(batched.stored().map((fact) => [fact.id, fact.valueYear]));
    assert.equal(years['income-a'], 2025);
    assert.equal(years['income-b'], 2024);
    assert.ok(logs.includes('fact_year_skip fact year-deleted'));
  });
});
