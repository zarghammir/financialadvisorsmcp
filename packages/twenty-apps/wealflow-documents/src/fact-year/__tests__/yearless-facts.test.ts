import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formFieldName } from '../../extract/form-fields.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { factYearLine, rowYearTag } from '../../review/facts-pane-model.ts';
import { decideReview } from '../../review/review-decision.ts';
import { runFactYearMove, type SavedYearFact, type YearMoveDependencies } from '../move-fact-years.ts';
import { isYearlessField } from '../value-year.ts';

// #1228 regression: approving a T1's tax year in Check answers stored 2025 on the first name, last name,
// date of birth and the tax year fact itself, which had no year. Synthetic only.
const DOCUMENT = 'dddddddd-0000-4000-8000-eeeeeeeeee00';
const REVIEWER = 'aaaaaaaa-0000-4000-8000-eeeeeeeeee00';
const STAMP = '2026-11-23T09:00:00.000Z';
const factId = (name: string) => `bbbbbbbb-0000-4000-8000-eeee${name.padEnd(8, 'e').slice(0, 8)}`;

// As stored by a read before #1228: every own-column value, identity ones too, follows the document's year.
const stored = (key: string, fieldName: string, extractedValue: string): SavedYearFact => ({
  id: factId(key),
  fieldName,
  extractedValue,
  editedValue: null,
  status: 'PENDING',
  extractedDocumentId: DOCUMENT,
  valueYear: null,
  valueYearBasis: 'DOCUMENT',
  reviewedAt: null,
  reviewedById: null,
  rejectReason: null,
  reviewRound: null,
  reviewSeal: null,
});

const approved = (fact: SavedYearFact): SavedYearFact =>
  withReviewSeal({ ...fact, status: 'APPROVED', reviewedById: REVIEWER, reviewedAt: STAMP, reviewRound: 1 });

const t1AsRead = () => [
  stored('a', 't1.tax_year', '2025'),
  stored('b', 't1.first_name', 'Avery'),
  stored('c', 't1.last_name', 'Testcase'),
  stored('d', 't1.date_of_birth', '1980-05-17'),
  stored('e', 't1.line_15000_total_income', '53380.00'),
];

const storeOf = (facts: SavedYearFact[]) => {
  const store = { facts, writes: [] as string[] };
  const dependencies: YearMoveDependencies = {
    readFact: async (id) => store.facts.find((fact) => fact.id === id),
    readDocumentFacts: async () => ({ facts: store.facts, complete: true }),
    writeValueYear: async (id, patch) => {
      store.writes.push(id);
      store.facts = store.facts.map((fact) => (fact.id === id ? { ...fact, ...patch } : fact));
    },
    readSealKey: () => TEST_SEAL_KEY,
  };
  return { store, dependencies };
};

const yearOf = (facts: SavedYearFact[], fieldName: string) => facts.find((fact) => fact.fieldName === fieldName)?.valueYear;

describe('approving a fact never gives an identity value or the tax year a year (#1228)', () => {
  it('approving the tax year files the amounts under it; the names, the birth date and the tax year keep no year', async () => {
    const before = t1AsRead();
    const after = approved(before[0]);
    const { store, dependencies } = storeOf([after, ...before.slice(1)]);
    const result = await runFactYearMove({ event: 'updated', updatedFields: ['status', 'reviewedAt', 'reviewSeal'], before: before[0], after }, dependencies);
    assert.deepEqual(result, { verdict: 'moved', moved: 1 });
    assert.equal(yearOf(store.facts, 't1.line_15000_total_income'), 2025);
    for (const fieldName of ['t1.tax_year', 't1.first_name', 't1.last_name', 't1.date_of_birth']) {
      assert.equal(yearOf(store.facts, fieldName), null, fieldName);
    }
    assert.deepEqual(store.writes, [factId('e')]);
  });

  it('Approve all (every value approved, the tax year with them) writes no year on an identity value', async () => {
    const { store, dependencies } = storeOf(t1AsRead().map(approved));
    const taxYear = store.facts[0];
    await runFactYearMove({ event: 'updated', updatedFields: ['status'], before: t1AsRead()[0], after: taxYear }, dependencies);
    assert.deepEqual(store.writes, [factId('e')]);
  });

  it('a company’s name and business number, and a year end, are never filed under a year either', async () => {
    const before = [
      stored('f', 't2_schedule_50.tax_year_end', '2025-12-31'),
      stored('f1', 't2_schedule_50.legal_name', 'Synthetic Holdings Inc.'),
      stored('f2', 't2_schedule_50.business_number', 'RC eeee'),
      stored('f3', 't2_schedule_50.lines.amount', '90.00'),
    ];
    const after = approved(before[0]);
    const { store, dependencies } = storeOf([after, ...before.slice(1)]);
    await runFactYearMove({ event: 'updated', updatedFields: ['status'], before: before[0], after }, dependencies);
    assert.deepEqual(store.writes, [factId('f3')]);
  });

  it('the review route’s decision carries no year: only the status, the words and the stamp', () => {
    const patch = decideReview({
      fact: { id: factId('b'), extractedValue: 'Avery', editedValue: null, status: 'PENDING', holdReason: null, reviewRound: null, valueYear: null, valueYearBasis: 'DOCUMENT' },
      action: { kind: 'approve' },
      actorId: REVIEWER,
      now: new Date(STAMP),
      sealKey: TEST_SEAL_KEY,
    });
    assert.deepEqual(Object.keys(patch).sort(), ['editedValue', 'rejectReason', 'reviewRound', 'reviewSeal', 'reviewedAt', 'reviewedById', 'status']);
  });

  it('Check answers shows no year on them, not even one stored before the fix', () => {
    for (const fieldName of ['t1.first_name', 't1.last_name', 't1.date_of_birth', 't1.tax_year']) {
      for (const valueYear of [null, 2025]) {
        const fact = { fieldName, valueYear, valueYearBasis: 'DOCUMENT' };
        assert.equal(factYearLine(fact, 2025), 'No year', `${fieldName} ${valueYear}`);
        assert.equal(rowYearTag(fact, true, 2025), null, `${fieldName} ${valueYear}`);
      }
    }
    // control: an amount on the same return still shows the year to confirm
    assert.equal(factYearLine({ fieldName: 't1.line_15000_total_income', valueYear: null, valueYearBasis: 'DOCUMENT' }, 2025), 'Year 2025 · to confirm');
  });

  it('a wrong year stored by an earlier approval is cleared on the next move: the name and the tax year heal', async () => {
    const before = t1AsRead().map((fact) => ({ ...fact, valueYear: 2025 }));
    const edited = withReviewSeal({ ...before[0], status: 'EDITED', editedValue: '2024', reviewedById: REVIEWER, reviewedAt: STAMP, reviewRound: 1 });
    const { store, dependencies } = storeOf([edited, ...before.slice(1)]);
    const result = await runFactYearMove({ event: 'updated', updatedFields: ['status', 'editedValue'], before: before[0], after: edited }, dependencies);
    assert.deepEqual(result, { verdict: 'moved', moved: 5 });
    for (const fieldName of ['t1.tax_year', 't1.first_name', 't1.last_name', 't1.date_of_birth']) {
      assert.equal(yearOf(store.facts, fieldName), null, fieldName);
    }
    assert.equal(yearOf(store.facts, 't1.line_15000_total_income'), 2024);
  });

  it('a general tax form read field by field (TAX_FORM): its names, birth date and email keep no year', async () => {
    const before = [
      stored('aa', 'tax_form.tax_year', '2025'),
      stored('ab', formFieldName('First name', 1, 0, 'tax_form'), 'Avery'),
      stored('ac', formFieldName('Last name', 1, 0, 'tax_form'), 'Testcase'),
      stored('ad', formFieldName('Date of birth', 1, 0, 'tax_form'), '1980-05-17'),
      stored('ae', formFieldName('Email address', 1, 0, 'tax_form'), 'avery@example.test'),
      stored('af', formFieldName('Date of birth (YYYY/MM/DD)', 2, 0, 'tax_form'), '1980/05/17'),
      stored('b1', formFieldName('Total income', 1, 0, 'tax_form'), '53380.00'),
    ];
    assert.deepEqual(before.slice(1, 5).map((fact) => fact.fieldName), ['tax_form.first_name', 'tax_form.last_name', 'tax_form.date_of_birth', 'tax_form.email']);
    const after = approved(before[0]);
    const { store, dependencies } = storeOf([after, ...before.slice(1)]);
    await runFactYearMove({ event: 'updated', updatedFields: ['status'], before: before[0], after }, dependencies);
    assert.deepEqual(store.writes, [factId('b1')]);
    assert.equal(yearOf(store.facts, formFieldName('Total income', 1, 0, 'tax_form')), 2025);
  });

  it('a Schedule 50 shareholder’s name and business number keep no year; their share stays a year-end figure', () => {
    assert.equal(isYearlessField('t2_schedule_50.parties.raw_name'), true);
    assert.equal(isYearlessField('t2_schedule_50.parties.business_number'), true);
    assert.equal(isYearlessField('t2_schedule_50.parties.share_pct'), false);
    assert.equal(isYearlessField('t2_schedule_50.parties.share_class'), false);
  });

  it('every family with a tax year has the same identity names', () => {
    for (const family of ['t4', 'tax_form', 't1', 'noa']) {
      for (const name of ['first_name', 'last_name', 'date_of_birth', 'email', 'taxpayer_name', 'tax_year']) {
        assert.equal(isYearlessField(`${family}.${name}`), true, `${family}.${name}`);
      }
    }
  });

  it('NEGATIVE: a field that only starts like an identity or year field still follows its document', () => {
    // for (const fieldName of ['t1.first_name_spouse', 't1.tax_year_note', 'x_t1.last_name', 't1.line_15000_total_income']) {
    for (const fieldName of ['t1.first_name_spouse', 't1.tax_year_note', 'x_t1.last_name', 't1.line_15000_total_income', 'tax_form.field_total_income_p1_0', 'tax_form.field_tax_year_p1_0', 'tax_form.field_name_p1_0']) {
      assert.equal(isYearlessField(fieldName), false, fieldName);
    }
  });
});
