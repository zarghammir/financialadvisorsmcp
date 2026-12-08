import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';

import { OTHER_SEAL_KEY, TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import {
  MAX_MOVE_ROUNDS,
  RECHECK_EVERY_WRITES,
  runFactYearMove,
  toSavedYearFact,
  YEAR_FACT_READ_FIELDS,
  YEAR_MOVE_FIELD_NAMES,
  type SavedYearFact,
  type YearMoveEvent,
} from '../move-fact-years.ts';

// Synthetic only.
const DOCUMENT = '33333333-3333-4333-8333-333333333333';
const OTHER_DOCUMENT = '44444444-4444-4444-8444-444444444444';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REVIEWER = '55555555-5555-4555-8555-555555555555';

// The review route seals what it writes; a test that writes around it sets the seal itself (#750).
const sealed = (fact: SavedYearFact): SavedYearFact => withReviewSeal({ ...fact, status: fact.status ?? '' }, TEST_SEAL_KEY);
const resealed = (fact: SavedYearFact, change: Partial<SavedYearFact>): SavedYearFact =>
  'reviewSeal' in change ? { ...fact, ...change } : sealed({ ...fact, ...change });

const saved = (n: number, overrides: Partial<SavedYearFact> = {}): SavedYearFact => resealed(unsealedSaved(n), overrides);

const unsealedSaved = (n: number): SavedYearFact => ({
  id: id(n),
  fieldName: 'noa.total_income',
  extractedValue: '52000.00',
  editedValue: null,
  status: 'PENDING',
  extractedDocumentId: DOCUMENT,
  valueYear: 2025,
  valueYearBasis: 'DOCUMENT',
  // The review route's stamp and seal: an approved tax year counts only with both.
  reviewedAt: STAMP,
  reviewedById: REVIEWER,
  rejectReason: null,
  reviewRound: 1,
  reviewSeal: null,
});
const STAMP = '2026-11-11T09:00:00.000Z';
// #530's edit: EDITED with the advisor's value and the route's stamp.
const reviewedEdit = (value: string): Partial<SavedYearFact> => ({ status: 'EDITED', editedValue: value, reviewedAt: STAMP });

// A reviewed 2025 notice: its approved tax year, an income, the limit, a prior-year and an own-year value.
const notice = (taxYear: Partial<SavedYearFact> = {}): SavedYearFact[] => [
  saved(1, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED', ...taxYear }),
  saved(2),
  saved(3, { fieldName: 'noa.rrsp_deduction_limit', valueYear: 2026, valueYearBasis: 'NEXT_YEAR' }),
  saved(4, { fieldName: 'noa.lines.amount', valueYear: 2024, valueYearBasis: 'PRIOR_YEAR' }),
  saved(5, { fieldName: 'noa.lines.amount', valueYear: 2023, valueYearBasis: 'OWN' }),
  saved(6, { fieldName: 'noa.lines.amount', valueYear: null, valueYearBasis: null }),
];

// A store of facts as the move reads it.
type FakeStore = {
  facts: SavedYearFact[];
  steps: string[];
  writes: { factId: string; valueYear: number | null }[];
  // Another person's edit landing mid-move: runs after the store answers a read or takes a write.
  afterRead?: (count: number) => Promise<void> | void;
  afterWrite?: (count: number) => Promise<void> | void;
  readFact: (factId: string) => Promise<SavedYearFact | undefined>;
  readDocumentFacts: (documentId: string) => Promise<{ facts: SavedYearFact[]; complete: boolean }>;
  writeValueYear: (factId: string, patch: { valueYear: number | null }) => Promise<void>;
  sealKey: string | undefined;
  readSealKey: () => string | undefined;
};

const fakeStore = (facts: SavedYearFact[], { complete = true } = {}): FakeStore => {
  let reads = 0;
  const store: FakeStore = {
    facts,
    sealKey: TEST_SEAL_KEY,
    readSealKey: () => store.sealKey,
    steps: [],
    writes: [],
    readFact: async (factId) => {
      store.steps.push(`read ${factId}`);
      const found = store.facts.find((fact) => fact.id === factId);
      reads += 1;
      await store.afterRead?.(reads);
      return found;
    },
    readDocumentFacts: async (documentId) => {
      store.steps.push(`list ${documentId}`);
      return { facts: store.facts.filter((fact) => fact.extractedDocumentId === documentId), complete };
    },
    writeValueYear: async (factId, patch) => {
      store.steps.push(`write ${factId}`);
      store.writes.push({ factId, valueYear: patch.valueYear });
      store.facts = store.facts.map((fact) => (fact.id === factId ? { ...fact, ...patch } : fact));
      await store.afterWrite?.(store.writes.length);
    },
  };
  return store;
};

// Another person's edit through the review route, saved straight into the store; returns the fact as saved.
const editStored = (store: FakeStore, factId: string, change: Partial<SavedYearFact>) => {
  store.facts = store.facts.map((fact) => (fact.id === factId ? resealed(fact, change) : fact));
  return store.facts.find((fact) => fact.id === factId) as SavedYearFact;
};

const edited = (facts: SavedYearFact[], change: Partial<SavedYearFact>, updatedFields = ['status', 'editedValue']) => {
  const before = facts[0];
  const after = resealed(before, change);
  const store = fakeStore([after, ...facts.slice(1)]);
  const event: YearMoveEvent = { event: 'updated', updatedFields, before, after };
  return { store, event };
};

const yearsIn = (store: FakeStore) => store.facts.map((fact) => fact.valueYear);

describe('a tax year corrected in review moves the values that follow it (#620 rule 5)', () => {
  it('moves the document’s values, the limit and the prior-year column; its own years stay', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'moved', moved: 4 });
    // assert.deepEqual(yearsIn(store), [2024, 2024, 2025, 2023, 2023, null]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, 2024, 2025, 2023, 2023, null]);
    // The value already in the right year and the ones that never move are not written.
    assert.deepEqual(
      store.writes.map((write) => write.factId),
      [id(1), id(2), id(3), id(4)],
    );
  });

  it('reads the fact, then the document, before any write', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    await runFactYearMove(event, store);
    assert.deepEqual(store.steps.slice(0, 2), [`read ${id(1)}`, `list ${DOCUMENT}`]);
  });

  it('NEGATIVE: an edit that makes two tax years disagree files every value under no year', async () => {
    const facts = [...notice(), saved(7, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED' })];
    const { store, event } = edited(facts, reviewedEdit('2024'));
    await runFactYearMove(event, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null, null]);
  });

  it('rejecting one of two disagreeing years lets the other decide', async () => {
    const facts = notice({ extractedValue: '2024' }).map((fact) => (fact.id === id(1) ? fact : { ...fact, valueYear: null }));
    facts.push(saved(7, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED', valueYear: null }));
    const { store, event } = edited(facts, { status: 'REJECTED' }, ['status', 'rejectReason']);
    await runFactYearMove(event, store);
    // assert.deepEqual(yearsIn(store), [2025, 2025, 2026, 2024, null, null, 2025]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, 2025, 2026, 2024, null, null, null]);
  });

  it('NEGATIVE: rejecting the only tax year moves nothing (main 0088: the values keep their years)', async () => {
    const { store, event } = edited(notice(), { status: 'REJECTED' }, ['status', 'rejectReason']);
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'keep', moved: 0 });
    assert.equal(store.writes.length, 0);
  });

  it('writes a whole year over a broken one', async () => {
    const facts = notice().map((fact) => (fact.id === id(2) ? { ...fact, valueYear: 2025.5 } : fact));
    const { store, event } = edited(facts, { status: 'APPROVED' }, ['status']);
    await runFactYearMove(event, store);
    // assert.deepEqual(store.writes, [{ factId: id(2), valueYear: 2025 }]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(store.writes, [{ factId: id(1), valueYear: null }, { factId: id(2), valueYear: 2025 }]);
  });

  it('a tax year added by hand gives a document with no year its year', async () => {
    const facts = notice().slice(1).map((fact) => ({ ...fact, valueYear: fact.valueYearBasis === 'OWN' ? fact.valueYear : null }));
    const added = saved(1, { fieldName: 't1.tax_year', extractedValue: '2025', status: 'APPROVED', valueYear: null });
    const store = fakeStore([added, ...facts]);
    // assert.deepEqual(await runFactYearMove({ event: 'created', after: added }, store), { verdict: 'moved', moved: 4 });
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(await runFactYearMove({ event: 'created', after: added }, store), { verdict: 'moved', moved: 3 });
    // assert.deepEqual(yearsIn(store), [2025, 2025, 2026, 2024, 2023, null]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, 2025, 2026, 2024, 2023, null]);
  });

  it('a tax year moved to another document refiles both documents', async () => {
    const facts = [...notice(), saved(8, { extractedDocumentId: OTHER_DOCUMENT, valueYear: null })];
    const { store, event } = edited(facts, { extractedDocumentId: OTHER_DOCUMENT }, ['extractedDocumentId']);
    await runFactYearMove(event, store);
    // The notice lost its only tax year: no year. The other document gained it: 2025.
    // assert.deepEqual(yearsIn(store), [2025, null, null, null, 2023, null, 2025]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null, 2025]);
  });
});

describe('the year move never guesses and never loops (#620)', () => {
  it('NEGATIVE: a write that touches no year source does nothing and reads nothing, its own write included', async () => {
    for (const updatedFields of [['valueYear'], ['valueYearBasis'], ['holdReason'], []]) {
      const { store, event } = edited(notice(), { valueYear: 1999 }, updatedFields);
      assert.deepEqual(await runFactYearMove(event, store), { verdict: 'keep', moved: 0 });
      assert.deepEqual(store.steps, []);
    }
    assert.equal(YEAR_MOVE_FIELD_NAMES.includes('valueYear' as never), false);
    assert.equal(YEAR_MOVE_FIELD_NAMES.includes('valueYearBasis' as never), false);
    // every field the seal covers starts the move: a write that breaks a seal un-approves (#750)
    for (const field of ['status', 'editedValue', 'rejectReason', 'reviewedById', 'reviewedAt', 'reviewRound', 'reviewSeal']) {
      assert.equal(YEAR_MOVE_FIELD_NAMES.includes(field as never), true, field);
    }
  });

  it('NEGATIVE: an edit to a value that is not a tax year reads nothing', async () => {
    const facts = notice();
    const before = facts[1];
    const after = { ...before, status: 'EDITED', editedValue: '1.00' };
    const store = fakeStore([facts[0], after, ...facts.slice(2)]);
    assert.deepEqual(await runFactYearMove({ event: 'updated', updatedFields: ['status', 'editedValue'], before, after }, store), {
      verdict: 'keep',
      moved: 0,
    });
    assert.deepEqual(store.steps, []);
  });

  it('NEGATIVE: a tax year changed again since this event skips; the newer event moves the values', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    editStored(store, id(1), { editedValue: '2023' });
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'skip', moved: 0 });
    assert.equal(store.writes.length, 0);
  });

  it('NEGATIVE: a tax year gone since this event skips', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    store.facts = store.facts.slice(1);
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'skip', moved: 0 });
    assert.equal(store.writes.length, 0);
  });

  // #761: only the starting-fact check sees this; the values' years still come out right without it.
  it('NEGATIVE: a tax year whose seal broke since this event skips; the seal write’s own event un-files the values', async () => {
    const whole = edited(notice(), reviewedEdit('2024'));
    assert.equal((await runFactYearMove(whole.event, whole.store)).verdict, 'moved');

    const { store, event } = edited(notice(), reviewedEdit('2024'));
    const broken = editStored(store, id(1), { reviewSeal: 'f'.repeat(64) });
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'skip', moved: 0 });
    assert.equal(store.writes.length, 0);

    const sealWrite: YearMoveEvent = { event: 'updated', updatedFields: ['reviewSeal'], before: event.after, after: broken };
    await runFactYearMove(sealWrite, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });

  it('NEGATIVE: a document with more values than one read holds moves none of them', async () => {
    const { event } = edited(notice(), reviewedEdit('2024'));
    const store = fakeStore([event.after, ...notice().slice(1)], { complete: false });
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'too_many', moved: 0 });
    assert.equal(store.writes.length, 0);
  });
});

describe('only an approved tax year moves the values (product ruling 36)', () => {
  const unfiled = (facts: SavedYearFact[]) => facts.map((fact) => (fact.valueYearBasis === 'OWN' ? fact : { ...fact, valueYear: null }));

  it('approving a pending tax year files the values (status starts the move)', async () => {
    const { store, event } = edited(unfiled(notice({ status: 'PENDING' })), { status: 'APPROVED', reviewedAt: STAMP }, ['status', 'reviewedAt']);
    // assert.deepEqual(await runFactYearMove(event, store), { verdict: 'moved', moved: 4 });
    // assert.deepEqual(yearsIn(store), [2025, 2025, 2026, 2024, 2023, null]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'moved', moved: 3 });
    assert.deepEqual(yearsIn(store), [null, 2025, 2026, 2024, 2023, null]);
  });

  it('NEGATIVE: an edit made around the review route (no stamp) files the values under no year', async () => {
    const { store, event } = edited(notice(), { status: 'EDITED', editedValue: '2024', reviewedAt: null });
    await runFactYearMove(event, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });

  it('NEGATIVE: a stamped edit whose seal does not check files the values under no year (the guard did not run, #750)', async () => {
    const forged: [string, Partial<SavedYearFact>][] = [
      ['no seal', { ...reviewedEdit('2024'), reviewSeal: null }],
      ['another fact’s seal', { ...reviewedEdit('2024'), reviewSeal: saved(2, reviewedEdit('2024')).reviewSeal }],
      ['sealed with another key', { ...reviewedEdit('2024'), reviewSeal: withReviewSeal({ ...saved(1, reviewedEdit('2024')), status: 'EDITED' }, OTHER_SEAL_KEY).reviewSeal }],
    ];
    for (const [label, change] of forged) {
      const { store, event } = edited(notice(), change);
      await runFactYearMove(event, store);
      assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null], label);
    }
    // control: the same edit through the review route moves the values to 2024
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    await runFactYearMove(event, store);
    // assert.deepEqual(yearsIn(store), [2024, 2024, 2025, 2023, 2023, null]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, 2024, 2025, 2023, 2023, null]);
  });

  it('NEGATIVE: a write that breaks only the seal of an approved year un-files it (reviewSeal starts the move, #750)', async () => {
    const { store, event } = edited(notice(), { reviewSeal: 'f'.repeat(64) }, ['reviewSeal']);
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'moved', moved: 4 });
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });

  it('NEGATIVE: with no seal key no tax year is approved, so nothing is filed under one (#750)', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    store.sealKey = undefined;
    await runFactYearMove(event, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });

  it('NEGATIVE: #530’s guard clearing the stamp of a write with no member un-files it (reviewedAt starts the move)', async () => {
    const reviewed = notice(reviewedEdit('2024')).map((fact) =>
      fact.valueYearBasis === 'OWN' || fact.valueYear === null ? fact : { ...fact, valueYear: fact.valueYear - 1 },
    );
    const { store, event } = edited(reviewed, { reviewedAt: null }, ['reviewedById', 'reviewedAt', 'reviewSeal']);
    await runFactYearMove(event, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });
});

describe('a move that falls out of date while it writes (CR-2 B1, product ruling 34)', () => {
  it('NEGATIVE: A→B→A: a year put back while the first move writes ends in the year put back', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    let putBack: Promise<unknown> | undefined;
    store.afterWrite = async () => {
      if (putBack !== undefined) return;
      // After move 1's first write, the advisor puts 2025 back and its own move runs to the end.
      const before = store.facts[0];
      const after = editStored(store, before.id, { status: 'APPROVED', editedValue: null, reviewedAt: STAMP });
      putBack = runFactYearMove({ event: 'updated', updatedFields: ['status', 'editedValue'], before, after }, store);
      await putBack;
    };
    await runFactYearMove(event, store);
    // assert.deepEqual(yearsIn(store), [2025, 2025, 2026, 2024, 2023, null]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store), [null, 2025, 2026, 2024, 2023, null]);
  });

  it('NEGATIVE: checks the starting fact every few writes and stops filing a year that is gone', async () => {
    const values = Array.from({ length: 60 }, (_, index) => saved(100 + index));
    const facts = [saved(1, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED' }), ...values];
    const { store, event } = edited(facts, reviewedEdit('2024'));
    store.afterWrite = (count) => {
      if (count === 5) editStored(store, id(1), { status: 'APPROVED', editedValue: null });
    };
    await runFactYearMove(event, store);
    const stale = store.writes.filter((write) => write.valueYear === 2024).length;
    assert.ok(stale <= RECHECK_EVERY_WRITES, `${stale} values written under the year that was put back`);
    // Write 1 is the tax year's own fact, so the check comes right after values[RECHECK_EVERY_WRITES - 2].
    assert.equal(store.steps[store.steps.indexOf(`write ${values[RECHECK_EVERY_WRITES - 2].id}`) + 1], `read ${id(1)}`);
    assert.deepEqual(new Set(yearsIn(store).slice(1)), new Set([2025]));
  });

  it('NEGATIVE: a second tax year approved while the move writes ends in no year (the check after the writes, #642 N1)', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    let added = false;
    store.afterWrite = () => {
      if (added) return;
      added = true;
      store.facts = [...store.facts, saved(7, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED', valueYear: 2024 })];
    };
    await runFactYearMove(event, store);
    // two approved years now disagree: every value that follows the year loses it; the own-year value stays
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null, null]);
  });

  it('NEGATIVE: a seal broken while the move writes ends in no year (the check after the writes, #750)', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    let broken = false;
    store.afterWrite = () => {
      if (broken) return;
      broken = true;
      editStored(store, id(1), { reviewSeal: 'f'.repeat(64) });
    };
    await runFactYearMove(event, store);
    assert.deepEqual(yearsIn(store), [null, null, null, null, 2023, null]);
  });

  // #757 (CR-1 N1): only the document re-check sees this. The fact that started the move never changes,
  // so the starting-fact check stays the same; the other tax year's seal breaks while the move writes.
  it('NEGATIVE: the other tax year’s seal broken while the move writes ends in no year (the document re-check)', async () => {
    const second = () => saved(7, { fieldName: 'noa.tax_year', extractedValue: '2024', status: 'APPROVED' });
    const run = async (breakSeal: boolean) => {
      // the first tax year goes back to pending, so the second, approved and sealed, decides the year
      const { store, event } = edited([...notice(), second()], { status: 'PENDING' }, ['status']);
      let broken = false;
      store.afterWrite = () => {
        if (!breakSeal || broken) return;
        broken = true;
        editStored(store, id(7), { reviewSeal: 'f'.repeat(64) });
      };
      await runFactYearMove(event, store);
      return yearsIn(store);
    };
    // control: with nothing broken the document files the second tax year’s 2024
    // assert.deepEqual(await run(false), [2024, 2024, 2025, 2023, 2023, null, 2024]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(await run(false), [null, 2024, 2025, 2023, 2023, null, null]);
    assert.deepEqual(await run(true), [null, null, null, null, 2023, null, null]);
  });

  it('NEGATIVE: a fact changed between its re-read and the document read skips (the second check)', async () => {
    const { store, event } = edited(notice(), reviewedEdit('2024'));
    store.afterRead = (count) => {
      if (count === 1) editStored(store, id(1), { editedValue: '2023' });
    };
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'skip', moved: 0 });
    assert.equal(store.writes.length, 0);
  });

  it('NEGATIVE: a year that keeps changing stops after three rounds and logs a count, never an id', async () => {
    const warn = mock.method(console, 'warn', () => {});
    try {
      const { store, event } = edited(notice(), reviewedEdit('2024'));
      store.afterWrite = (count) => {
        editStored(store, id(1), reviewedEdit(String(2000 + count)));
      };
      assert.equal((await runFactYearMove(event, store)).verdict, 'unsettled');
      assert.equal(store.steps.filter((step) => step.startsWith('list')).length, MAX_MOVE_ROUNDS);
      const logged = warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith('year_move_unsettled'));
      assert.equal(logged.length, 1);
      assert.doesNotMatch(logged[0], /[0-9a-f]{8}-[0-9a-f]{4}/);
    } finally {
      warn.mock.restore();
    }
  });
});

describe('the year move’s read (#620)', () => {
  it('asks Twenty for every field the move needs', () => {
    for (const field of [
      'id',
      'fieldName',
      'extractedValue',
      'editedValue',
      'status',
      'extractedDocumentId',
      'valueYear',
      'valueYearBasis',
      'reviewedAt',
      'reviewedById',
      'rejectReason',
      'reviewRound',
      'reviewSeal',
    ]) {
      assert.equal(YEAR_FACT_READ_FIELDS[field as keyof typeof YEAR_FACT_READ_FIELDS], true, field);
    }
  });

  it('reads a node the way Twenty returns it: an emptied text is "", a missing number is null', () => {
    assert.deepEqual(
      toSavedYearFact({
        id: id(1),
        fieldName: 'noa.tax_year',
        extractedValue: '2025',
        editedValue: '',
        status: 'EDITED',
        extractedDocumentId: DOCUMENT,
        valueYear: 2025,
        valueYearBasis: 'DOCUMENT',
        reviewedAt: '',
        reviewedById: '',
        rejectReason: '',
        reviewRound: 1,
        reviewSeal: '',
      }),
      saved(1, {
        fieldName: 'noa.tax_year',
        extractedValue: '2025',
        editedValue: null,
        status: 'EDITED',
        reviewedAt: null,
        reviewedById: null,
        reviewSeal: null,
      }),
    );
    assert.equal(toSavedYearFact({ id: id(1), reviewRound: '1' })?.reviewRound, null);
    assert.equal(toSavedYearFact({ id: id(1), valueYear: '2025' })?.valueYear, null);
    assert.equal(toSavedYearFact({ fieldName: 'noa.tax_year' }), undefined);
  });
});

describe('the year move’s triggers (#620)', () => {
  const source = (name: string) => readFileSync(new URL(`../../logic-functions/${name}`, import.meta.url), 'utf8');

  it('runs on a fact update only for the fields a year is read from, and on every new fact', () => {
    const onUpdate = source('move-fact-years-on-update.ts');
    assert.match(onUpdate, /eventName: 'extractedFact\.updated',\s*updatedFields: \[\.\.\.YEAR_MOVE_FIELD_NAMES\]/);
    assert.match(onUpdate, /handler: moveFactYearsOnUpdate,/);
    const onCreate = source('move-fact-years-on-create.ts');
    assert.match(onCreate, /eventName: 'extractedFact\.created',\s*batchMode: true,/);
    assert.match(onCreate, /handler: moveFactYearsOnCreateBatch,/);
  });
});

// A fact deleted (soft) or destroyed (hard): the store no longer holds it, the event carries what it was.
const deleting = (facts: SavedYearFact[], gone: SavedYearFact) => {
  const store = fakeStore(facts.filter((fact) => fact.id !== gone.id));
  const event: YearMoveEvent = { event: 'deleted', before: gone };
  return { store, event };
};

describe('deleting a tax year refiles its document (#642)', () => {
  it('NEGATIVE: deleting the only tax year files the values under no year', async () => {
    const facts = notice();
    const { store, event } = deleting(facts, facts[0]);
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'moved', moved: 3 });
    // the own-year value (2023) never moves; the rest lose the year the deleted fact gave them
    assert.deepEqual(yearsIn(store), [null, null, null, 2023, null]);
  });

  it('deleting one of two disagreeing years lets the other decide', async () => {
    const facts = [...notice({ extractedValue: '2024' }), saved(7, { fieldName: 'noa.tax_year', extractedValue: '2025', status: 'APPROVED' })];
    const { store, event } = deleting(facts, facts[0]);
    await runFactYearMove(event, store);
    assert.equal(store.facts.find((fact) => fact.id === id(2))?.valueYear, 2025);
  });

  it('NEGATIVE: deleting a value that is not a tax year reads nothing', async () => {
    const facts = notice();
    const { store, event } = deleting(facts, facts[1]);
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'keep', moved: 0 });
    assert.deepEqual(store.steps, []);
  });

  it('NEGATIVE: a fact that is back since the event (restored) skips', async () => {
    const facts = notice();
    const store = fakeStore(facts);
    assert.deepEqual(await runFactYearMove({ event: 'deleted', before: facts[0] }, store), { verdict: 'skip', moved: 0 });
    assert.deepEqual(store.writes, []);
  });

  it('NEGATIVE: a document with more values than one read holds moves none of them', async () => {
    const facts = notice();
    const { event } = deleting(facts, facts[0]);
    const store = fakeStore(facts.slice(1), { complete: false });
    assert.deepEqual(await runFactYearMove(event, store), { verdict: 'too_many', moved: 0 });
  });

  it('runs on a fact deleted and on a fact destroyed', () => {
    const source = (name: string) => readFileSync(new URL(`../../logic-functions/${name}`, import.meta.url), 'utf8');
    const onDelete = source('move-fact-years-on-delete.ts');
    assert.match(onDelete, /eventName: 'extractedFact\.deleted',/);
    assert.match(onDelete, /handler: moveFactYearsOnDelete,/);
    const onDestroy = source('move-fact-years-on-destroy.ts');
    assert.match(onDestroy, /eventName: 'extractedFact\.destroyed',/);
    assert.match(onDestroy, /handler: moveFactYearsOnDestroy,/);
  });

  it('a tax year restored from the trash files the values again (a restore sends no update event)', async () => {
    const facts = notice();
    const gone = deleting(facts, facts[0]);
    await runFactYearMove(gone.event, gone.store);
    assert.deepEqual(yearsIn(gone.store), [null, null, null, 2023, null]);
    const back = [facts[0], ...gone.store.facts];
    const store = fakeStore(back);
    // the restore event carries the fact as it is now, like a create
    // assert.deepEqual(await runFactYearMove({ event: 'created', after: facts[0] }, store), { verdict: 'moved', moved: 3 });
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(await runFactYearMove({ event: 'created', after: facts[0] }, store), { verdict: 'moved', moved: 4 });
    // assert.deepEqual(yearsIn(store).slice(0, 4), [2025, 2025, 2026, 2024]);
    // #1228: the tax year's own fact is never filed under a year; a year stored before is cleared
    assert.deepEqual(yearsIn(store).slice(0, 4), [null, 2025, 2026, 2024]);
    const onRestore = readFileSync(new URL('../../logic-functions/move-fact-years-on-restore.ts', import.meta.url), 'utf8');
    assert.match(onRestore, /eventName: 'extractedFact\.restored',/);
    assert.match(onRestore, /handler: moveFactYearsOnRestore,/);
  });
});
