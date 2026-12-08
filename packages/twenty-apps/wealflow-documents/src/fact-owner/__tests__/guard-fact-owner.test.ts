import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  FACT_OWNER_READ_FIELDS,
  OWNER_HOLD_REASON,
  runFactOwnerGuard,
  toSavedFactOwner,
  type FactOwnerEvent,
  type FactOwnerPatch,
  type SavedFactOwner,
} from '../guard-fact-owner.ts';

// Synthetic only.
const FACT_ID = '00000000-0000-4000-8000-000000000001';
const PERSON = '11111111-1111-4111-8111-111111111111';
const COMPANY = '22222222-2222-4222-8222-222222222222';
const OTHER_COMPANY = '33333333-3333-4333-8333-333333333333';

const saved = (overrides: Partial<SavedFactOwner> = {}): SavedFactOwner => ({
  id: FACT_ID,
  personId: null,
  companyId: null,
  holdReason: null,
  ...overrides,
});

// A one-fact store. `now` is the fact as it is when the guard reads it; by default the event's own copy.
const fakeStore = (now?: SavedFactOwner) => {
  const writes: { factId: string; patch: FactOwnerPatch }[] = [];
  const reads: string[] = [];
  const store = {
    now,
    writes,
    reads,
    read: async (factId: string) => {
      reads.push(factId);
      return store.now;
    },
    write: async (factId: string, patch: FactOwnerPatch) => {
      writes.push({ factId, patch });
      if (store.now !== undefined) store.now = { ...store.now, ...patch };
    },
  };
  return store;
};

// Runs the guard against the store; a store left empty holds the event's own copy (nothing moved on).
const runGuard = (input: FactOwnerEvent, store = fakeStore()) => {
  if (store.now === undefined) store.now = { ...input.after };
  return runFactOwnerGuard(input, store);
};

describe('fact owner guard on create (#619)', () => {
  it('leaves a fact linked to a person only, or a company only', async () => {
    for (const after of [saved({ personId: PERSON }), saved({ companyId: COMPANY }), saved()]) {
      const writer = fakeStore();
      assert.deepEqual(await runGuard({ event: 'created', after }, writer), { verdict: 'keep' });
      assert.equal(writer.writes.length, 0);
    }
  });

  it('unlinks both and holds a fact created with a person and a company', async () => {
    const writer = fakeStore();
    const answer = await runGuard(
      { event: 'created', after: saved({ personId: PERSON, companyId: COMPANY }) },
      writer,
    );
    assert.deepEqual(answer, { verdict: 'unlink' });
    assert.deepEqual(writer.writes, [
      { factId: FACT_ID, patch: { personId: null, companyId: null, holdReason: OWNER_HOLD_REASON } },
    ]);
  });

  it('keeps a hold reason the fact already had', async () => {
    const writer = fakeStore();
    await runGuard(
      { event: 'created', after: saved({ personId: PERSON, companyId: COMPANY, holdReason: 'Only on a summary page' }) },
      writer,
    );
    assert.deepEqual(writer.writes[0]?.patch, { personId: null, companyId: null });
  });
});

describe('fact owner guard on update (#619)', () => {
  it('puts back the links from before when an edit adds a company to a person’s fact', async () => {
    const writer = fakeStore();
    const answer = await runGuard(
      {
        event: 'updated',
        updatedFields: ['companyId'],
        before: saved({ personId: PERSON }),
        after: saved({ personId: PERSON, companyId: COMPANY }),
      },
      writer,
    );
    assert.deepEqual(answer, { verdict: 'revert' });
    assert.deepEqual(writer.writes, [{ factId: FACT_ID, patch: { personId: PERSON, companyId: null } }]);
  });

  it('puts back the links from before when an edit adds a person to a company’s fact', async () => {
    const writer = fakeStore();
    await runGuard(
      {
        event: 'updated',
        updatedFields: ['person'],
        before: saved({ companyId: COMPANY }),
        after: saved({ personId: PERSON, companyId: COMPANY }),
      },
      writer,
    );
    assert.deepEqual(writer.writes[0]?.patch, { personId: null, companyId: COMPANY });
  });

  it('allows moving a fact from one company to another, or from a person to a company in two steps', async () => {
    const steps: { before: SavedFactOwner; after: SavedFactOwner }[] = [
      { before: saved({ companyId: COMPANY }), after: saved({ companyId: OTHER_COMPANY }) },
      { before: saved({ personId: PERSON }), after: saved() },
      { before: saved(), after: saved({ companyId: COMPANY }) },
    ];
    for (const { before, after } of steps) {
      const writer = fakeStore();
      const answer = await runGuard(
        { event: 'updated', updatedFields: ['personId', 'companyId'], before, after },
        writer,
      );
      assert.deepEqual(answer, { verdict: 'keep' });
      assert.equal(writer.writes.length, 0);
    }
  });

  it('unlinks and holds when the fact already had both before the edit', async () => {
    const writer = fakeStore();
    const answer = await runGuard(
      {
        event: 'updated',
        updatedFields: ['companyId'],
        before: saved({ personId: PERSON, companyId: COMPANY }),
        after: saved({ personId: PERSON, companyId: OTHER_COMPANY }),
      },
      writer,
    );
    assert.deepEqual(answer, { verdict: 'unlink' });
    assert.deepEqual(writer.writes[0]?.patch, { personId: null, companyId: null, holdReason: OWNER_HOLD_REASON });
  });

  it('ignores an edit that touches no link', async () => {
    const writer = fakeStore();
    const answer = await runGuard(
      {
        event: 'updated',
        updatedFields: ['status'],
        before: saved({ personId: PERSON, companyId: COMPANY }),
        after: saved({ personId: PERSON, companyId: COMPANY }),
      },
      writer,
    );
    assert.deepEqual(answer, { verdict: 'keep' });
    assert.equal(writer.writes.length, 0);
  });

  it('is settled by its own write: the event it causes is a keep', async () => {
    const writer = fakeStore();
    const before = saved({ personId: PERSON });
    const after = saved({ personId: PERSON, companyId: COMPANY });
    await runGuard({ event: 'updated', updatedFields: ['companyId'], before, after }, writer);
    const repaired = { ...after, ...writer.writes[0]?.patch };
    const again = fakeStore();
    assert.deepEqual(
      await runGuard(
        { event: 'updated', updatedFields: ['personId', 'companyId'], before: after, after: repaired },
        again,
      ),
      { verdict: 'keep' },
    );
    assert.equal(again.writes.length, 0);
  });

  it('logs the fact id and the verdict only, never a linked id', async () => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (...parts: unknown[]) => void lines.push(parts.join(' '));
    try {
      await runGuard(
        { event: 'created', after: saved({ personId: PERSON, companyId: COMPANY }) },
        fakeStore(),
      );
    } finally {
      console.warn = original;
    }
    assert.deepEqual(lines, [`fact_owner_unlink fact ${FACT_ID}`]);
  });
});

// The guard runs from a queue, so later edits can land before it does (#619 review, B1).
describe('fact owner guard clears its own hold once the fact has one owner (#633)', () => {
  const fixed = (after: SavedFactOwner, before: SavedFactOwner = saved({ holdReason: OWNER_HOLD_REASON })): FactOwnerEvent => ({
    event: 'updated',
    updatedFields: ['personId'],
    before,
    after,
  });

  it('clears the hold reason when a person sets the one right link', async () => {
    for (const links of [{ personId: PERSON }, { companyId: COMPANY }]) {
      const writer = fakeStore();
      const answer = await runGuard(fixed(saved({ ...links, holdReason: OWNER_HOLD_REASON })), writer);
      assert.deepEqual(answer, { verdict: 'clear' });
      assert.deepEqual(writer.writes, [{ factId: FACT_ID, patch: { holdReason: null } }]);
    }
  });

  it('NEGATIVE: keeps a hold reason someone wrote, or any other reason', async () => {
    const writer = fakeStore();
    const answer = await runGuard(fixed(saved({ personId: PERSON, holdReason: 'Check this amount.' })), writer);
    assert.deepEqual(answer, { verdict: 'keep' });
    assert.equal(writer.writes.length, 0);
  });

  it('NEGATIVE: keeps the hold reason while the fact still has no owner', async () => {
    const writer = fakeStore();
    const answer = await runGuard(fixed(saved({ holdReason: OWNER_HOLD_REASON })), writer);
    assert.deepEqual(answer, { verdict: 'keep' });
    assert.equal(writer.writes.length, 0);
  });

  it('NEGATIVE: an edit that touches no link does not clear it', async () => {
    const writer = fakeStore();
    const input: FactOwnerEvent = {
      event: 'updated',
      updatedFields: ['status'],
      before: saved({ personId: PERSON, holdReason: OWNER_HOLD_REASON }),
      after: saved({ personId: PERSON, holdReason: OWNER_HOLD_REASON }),
    };
    assert.deepEqual(await runGuard(input, writer), { verdict: 'keep' });
    assert.equal(writer.writes.length, 0);
  });

  it('NEGATIVE: skips when the fact moved on before the guard ran (links changed or reason replaced)', async () => {
    const after = saved({ personId: PERSON, holdReason: OWNER_HOLD_REASON });
    for (const now of [saved({ personId: PERSON, companyId: COMPANY, holdReason: OWNER_HOLD_REASON }), saved({ personId: PERSON, holdReason: 'Newer note.' }), undefined]) {
      const writer = fakeStore(now);
      const answer = await runFactOwnerGuard(fixed(after), writer);
      assert.deepEqual(answer, { verdict: 'skip' });
      assert.equal(writer.writes.length, 0);
    }
  });

  it('is settled by its own write: the event it causes is a keep', async () => {
    const writer = fakeStore();
    await runGuard(fixed(saved({ personId: PERSON, holdReason: OWNER_HOLD_REASON })), writer);
    const again: FactOwnerEvent = {
      event: 'updated',
      updatedFields: ['holdReason'],
      before: saved({ personId: PERSON, holdReason: OWNER_HOLD_REASON }),
      after: saved({ personId: PERSON, holdReason: null }),
    };
    assert.deepEqual(await runGuard(again, fakeStore()), { verdict: 'keep' });
  });
});

describe('fact owner guard when the fact moved on before it ran (#619)', () => {
  it('keeps a move made as "add the company, then clear the person" when both land before the first guard', async () => {
    const start = saved({ personId: PERSON });
    const edit1 = saved({ personId: PERSON, companyId: COMPANY });
    const edit2 = saved({ companyId: COMPANY });
    const store = fakeStore(edit2);
    const first = await runGuard({ event: 'updated', updatedFields: ['companyId'], before: start, after: edit1 }, store);
    const second = await runGuard({ event: 'updated', updatedFields: ['personId'], before: edit1, after: edit2 }, store);
    assert.deepEqual([first, second], [{ verdict: 'skip' }, { verdict: 'keep' }]);
    assert.equal(store.writes.length, 0);
    assert.deepEqual(store.now, edit2);
  });

  it('keeps a fix made before the create guard ran, and sets no hold', async () => {
    const created = saved({ personId: PERSON, companyId: COMPANY });
    const store = fakeStore(saved({ companyId: COMPANY }));
    assert.deepEqual(await runGuard({ event: 'created', after: created }, store), { verdict: 'skip' });
    assert.equal(store.writes.length, 0);
    assert.deepEqual(store.now, saved({ companyId: COMPANY }));
  });

  it('leaves a fact that now has two different owners to the guard of the edit that made them', async () => {
    const store = fakeStore(saved({ personId: PERSON, companyId: OTHER_COMPANY }));
    const answer = await runGuard(
      {
        event: 'updated',
        updatedFields: ['companyId'],
        before: saved({ personId: PERSON }),
        after: saved({ personId: PERSON, companyId: COMPANY }),
      },
      store,
    );
    assert.deepEqual(answer, { verdict: 'skip' });
    assert.equal(store.writes.length, 0);
  });

  it('does nothing to a fact that is gone', async () => {
    const store = fakeStore();
    const answer = await runFactOwnerGuard(
      { event: 'created', after: saved({ personId: PERSON, companyId: COMPANY }) },
      store,
    );
    assert.deepEqual(answer, { verdict: 'skip' });
    assert.equal(store.writes.length, 0);
  });

  it('reads the fact before it writes, and logs a skip with the fact id only', async () => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (...parts: unknown[]) => void lines.push(parts.join(' '));
    const store = fakeStore(saved({ companyId: COMPANY }));
    try {
      await runGuard({ event: 'created', after: saved({ personId: PERSON, companyId: COMPANY }) }, store);
    } finally {
      console.warn = original;
    }
    assert.deepEqual(store.reads, [FACT_ID]);
    assert.deepEqual(lines, [`fact_owner_skip fact ${FACT_ID}`]);
  });

  it('keeps a hold reason set after the event but before the guard ran', async () => {
    const store = fakeStore(saved({ personId: PERSON, companyId: COMPANY, holdReason: 'Only on a summary page' }));
    await runGuard({ event: 'created', after: saved({ personId: PERSON, companyId: COMPANY }) }, store);
    assert.deepEqual(store.writes[0]?.patch, { personId: null, companyId: null });
  });
});

describe('fact owner guard read-back (#619)', () => {
  it('reads both links and the hold reason', () => {
    assert.deepEqual(FACT_OWNER_READ_FIELDS, { id: true, personId: true, companyId: true, holdReason: true });
  });

  it('turns the read node into a fact, or nothing when there is no node', () => {
    assert.deepEqual(toSavedFactOwner({ id: FACT_ID, personId: PERSON, companyId: COMPANY, holdReason: null }), {
      id: FACT_ID,
      personId: PERSON,
      companyId: COMPANY,
      holdReason: null,
    });
    assert.deepEqual(toSavedFactOwner({ id: FACT_ID }), { id: FACT_ID, personId: null, companyId: null, holdReason: null });
    assert.equal(toSavedFactOwner(undefined), undefined);
    assert.equal(toSavedFactOwner({ personId: PERSON }), undefined);
  });
});
