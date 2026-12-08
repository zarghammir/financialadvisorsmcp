import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { OTHER_SEAL_KEY, TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import {
  documentYear as documentYearWithKey,
  fileFactYears as fileFactYearsWithKey,
  movedValueYear,
  NEXT_YEAR_FIELDS,
  TAX_YEAR_FIELDS,
  VALUE_YEAR_BASES,
  YEAR_DATE_FIELDS,
  yearOfYearFact,
  type ExtractedFactYearInput,
} from '../fact-year.ts';
import { isValueYear, yearWords } from '../value-year.ts';

// Synthetic only. Field names are the schema pack's, as on main. A reviewed document by default:
// only an approved year counts (rule 6), sealed by the review route after the extras (#750) unless
// a test sets the seal itself.
let nextFact = 0;
const read = (
  fieldName: string,
  extractedValue: string | null = '100.00',
  extra: Partial<ExtractedFactYearInput> = {},
): ExtractedFactYearInput => {
  const fact = {
    id: `year-fact-${nextFact++}`,
    fieldName,
    extractedValue,
    editedValue: null,
    status: 'APPROVED' as string | null | undefined,
    reviewedById: 'advisor',
    reviewedAt: STAMP,
    ...extra,
  };
  const status = fact.status;
  return 'reviewSeal' in extra || typeof status !== 'string' ? fact : withReviewSeal({ ...fact, status });
};
const STAMP = '2026-11-11T09:00:00.000Z';
const fileFactYears = (facts: readonly ExtractedFactYearInput[]) => fileFactYearsWithKey(facts, TEST_SEAL_KEY);
const documentYear = (facts: readonly ExtractedFactYearInput[]) => documentYearWithKey(facts, TEST_SEAL_KEY);

const yearsOf = (facts: ExtractedFactYearInput[]) =>
  fileFactYears(facts).facts.map((fact) => [fact.valueYear, fact.valueYearBasis]);

const THIS_YEAR = new Date().getUTCFullYear();

describe('rule 1: the document’s tax year is the default (#620)', () => {
  it('files every value of a 2024 T1 under 2024', () => {
    const result = fileFactYears([read('t1.tax_year', '2024'), read('t1.line_15000_total_income'), read('t1.line_23600_net_income')]);
    assert.deepEqual(result.documentYear, { kind: 'year', year: 2024 });
    assert.deepEqual(
      result.facts.map((fact) => [fact.valueYear, fact.valueYearBasis]),
      [
        [2024, 'DOCUMENT'],
        [2024, 'DOCUMENT'],
        [2024, 'DOCUMENT'],
      ],
    );
  });

  it('files a NOA under its tax year, and a T2 under its tax year end’s year', () => {
    assert.deepEqual(yearsOf([read('noa.tax_year', '2024'), read('noa.total_income')])[1], [2024, 'DOCUMENT']);
    assert.deepEqual(yearsOf([read('t2_schedule_50.tax_year_end', '2024-12-31'), read('t2_schedule_50.lines.amount')])[1], [
      2024,
      'DOCUMENT',
    ]);
    // A year end that is not December 31: the year it ends in.
    assert.deepEqual(yearsOf([read('t2_schedule_50.tax_year_end', '2025-03-31'), read('t2_schedule_50.lines.amount')])[1], [
      2025,
      'DOCUMENT',
    ]);
  });

  it('NEGATIVE: a document with no tax year files its values under no year, never the current year', () => {
    const result = fileFactYears([read('t1.line_15000_total_income'), read('t1.line_23600_net_income')]);
    assert.deepEqual(result.documentYear, { kind: 'none', reason: 'missing' });
    for (const fact of result.facts) {
      assert.equal(fact.valueYear, null);
      assert.notEqual(fact.valueYear, THIS_YEAR);
      // It still follows its document, so a year set in review reaches it.
      assert.equal(fact.valueYearBasis, 'DOCUMENT');
    }
  });

  it('NEGATIVE: a tax year that is not a whole year from 1900 to 2200 files nothing', () => {
    for (const text of ['2O24', '24', '20245', '2024.5', '2024.0', '1899', '2201', '3000000000', '２０２４', '²⁰²⁴', '', ' ']) {
      assert.equal(yearOfYearFact('t1.tax_year', text), null, text);
      assert.deepEqual(yearsOf([read('t1.tax_year', text), read('t1.line_15000_total_income')])[1], [null, 'DOCUMENT'], text);
    }
    assert.equal(yearOfYearFact('t1.tax_year', ' 2024 '), 2024);
  });

  it('NEGATIVE: a year end read day first, or a day that does not exist, files nothing', () => {
    for (const text of ['31/12/2024', '12/31/2024', '2024-02-30', '2024-13-01', '2O24-12-31', '2024']) {
      assert.equal(yearOfYearFact('t2_schedule_50.tax_year_end', text), null, text);
    }
    for (const text of ['2024-12-31', '2024/12/31', '2024 12 31', '20241231']) {
      assert.equal(yearOfYearFact('t2_schedule_50.tax_year_end', text), 2024, text);
    }
  });

  it('NEGATIVE: a year field is matched by its whole name, never a suffix (main 0053 N3)', () => {
    for (const name of ['t4.employer.tax_year', 't1.tax_year_note', 'x_t1.tax_year', 'T1.TAX_YEAR', 't1.taxyear']) {
      assert.deepEqual(fileFactYears([read(name, '2024'), read('t1.line_15000_total_income')]).documentYear, {
        kind: 'none',
        reason: 'missing',
      });
    }
  });

  it('keeps main’s ten year fields and its one next-year field, by name', () => {
    assert.deepEqual([...TAX_YEAR_FIELDS], ['t4.tax_year', 'tax_form.tax_year', 't1.tax_year', 'noa.tax_year']);
    assert.deepEqual([...YEAR_DATE_FIELDS], [
      'bank_statement.period_end',
      'investment_statement.period_end',
      'mortgage.statement_date',
      'living_benefits.statement_date',
      'insurance_summary.document_date',
      'life_policy.statement_date',
      't2_schedule_50.tax_year_end',
      'financial_statements.year_end',
    ]);
    assert.deepEqual([...NEXT_YEAR_FIELDS], ['noa.rrsp_deduction_limit']);
  });
});

describe('rule 2: a prior-year or comparative column is last year (#620)', () => {
  it('files a T2’s prior-year column under last year, and its own column under its year', () => {
    const facts = [
      read('t2_schedule_50.tax_year_end', '2025-12-31'),
      read('t2_schedule_50.lines.amount'),
      read('t2_schedule_50.lines.amount', '90.00', { column: { kind: 'prior' } }),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [2025, 'DOCUMENT'],
      [2024, 'PRIOR_YEAR'],
    ]);
  });

  it('files a 2024 T1’s two-year page under the years its columns print', () => {
    const facts = [
      read('t1.tax_year', '2024'),
      read('t1.line_15000_total_income', '53380.00'),
      read('t1.line_15000_total_income', '48000.00', { column: { kind: 'printed', year: 2023 } }),
      read('t1.line_42000_net_federal_tax', '7129.00', { column: { kind: 'printed', year: 2024 } }),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [2024, 'DOCUMENT'],
      [2023, 'OWN'],
      [2024, 'OWN'],
    ]);
  });

  it('NEGATIVE: a comparative column never takes its document’s own year', () => {
    // No document year: a prior column has nothing to count back from, so no year (main 0088, CR-1 B1).
    const noYear = yearsOf([read('t2_schedule_50.lines.amount', '90.00', { column: { kind: 'prior' } })]);
    assert.deepEqual(noYear, [[null, 'PRIOR_YEAR']]);
    const withYear = yearsOf([read('t1.tax_year', '2024'), read('t1.line_15000_total_income', '1.00', { column: { kind: 'prior' } })]);
    assert.notEqual(withYear[1][0], 2024);
  });

  it('NEGATIVE: an amount between columns, or under a year that is not a whole year, has no year', () => {
    const facts: ExtractedFactYearInput[] = [
      read('t1.tax_year', '2024'),
      read('t1.line_26000_taxable_income', '1000.00', { column: { kind: 'unplaced' } }),
      read('t1.line_15000_total_income', '1.00', { column: { kind: 'printed', year: 2023.5 } }),
      read('t1.line_15000_total_income', '1.00', { column: { kind: 'printed', year: Number.NaN } }),
      read('t1.line_15000_total_income', '1.00', { column: { kind: 'printed', year: 1899 } }),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [null, null],
      [null, null],
      [null, null],
      [null, null],
    ]);
  });
});

describe('rule 3: the NOA’s RRSP deduction limit is next year (#620)', () => {
  it('files a 2024 notice’s limit under 2025 and the rest under 2024', () => {
    const facts = [read('noa.tax_year', '2024'), read('noa.rrsp_deduction_limit', '31560.00'), read('noa.total_income')];
    assert.deepEqual(yearsOf(facts), [
      [2024, 'DOCUMENT'],
      [2025, 'NEXT_YEAR'],
      [2024, 'DOCUMENT'],
    ]);
  });

  it('NEGATIVE: only the listed field crosses a year; a notice’s rows and a T1’s RRSP line stay', () => {
    const facts = [
      read('noa.tax_year', '2024'),
      read('noa.lines.amount', '5000.00'),
      read('noa.rrsp_deduction_limit_note', '1.00'),
      read('t1.rrsp_deduction', '1.00'),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [2024, 'DOCUMENT'],
      [2024, 'DOCUMENT'],
      [2024, 'DOCUMENT'],
    ]);
  });

  it('NEGATIVE: with no tax year read, the limit has no year (no guess)', () => {
    assert.deepEqual(yearsOf([read('noa.rrsp_deduction_limit', '31560.00')]), [[null, 'NEXT_YEAR']]);
  });

  it('a limit printed under its notice’s own year is still next year’s; under another year it keeps that year', () => {
    const facts: ExtractedFactYearInput[] = [
      read('noa.tax_year', '2024'),
      read('noa.rrsp_deduction_limit', '1.00', { column: { kind: 'printed', year: 2024 } }),
      read('noa.rrsp_deduction_limit', '1.00', { column: { kind: 'printed', year: 2026 } }),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [2025, 'NEXT_YEAR'],
      [2026, 'OWN'],
    ]);
  });
});

describe('rule 4: two tax years that disagree give the document no year (#620)', () => {
  it('NEGATIVE: a NOA reading 2024 and 2025 files every value under no year, never one picked', () => {
    const result = fileFactYears([
      read('noa.tax_year', '2024'),
      read('noa.tax_year', '2025'),
      read('noa.total_income'),
      read('noa.rrsp_deduction_limit'),
    ]);
    assert.deepEqual(result.documentYear, { kind: 'none', reason: 'conflict' });
    assert.deepEqual(
      result.facts.map((fact) => fact.valueYear),
      [null, null, null, null],
    );
  });

  it('two that agree are one year, spaces aside', () => {
    assert.deepEqual(documentYear([read('t1.tax_year', '2024'), read('t1.tax_year', ' 2024 ')]), { kind: 'year', year: 2024 });
  });

  it('counts an edited year as edited, and a rejected one not at all', () => {
    assert.deepEqual(
      documentYear([read('t1.tax_year', '2025', { status: 'EDITED', editedValue: '2024', reviewedAt: STAMP }), read('t1.tax_year', '2024')]),
      { kind: 'year', year: 2024 },
    );
    assert.deepEqual(
      documentYear([read('noa.tax_year', '2024'), read('noa.tax_year', '2025', { status: 'REJECTED' })]),
      { kind: 'year', year: 2024 },
    );
  });

  it('NEGATIVE: when every tax year is rejected the values keep the years they have (main 0088)', () => {
    assert.deepEqual(documentYear([read('t1.tax_year', '2024', { status: 'REJECTED' })]), { kind: 'keep' });
  });

  it('NEGATIVE: an unreadable year alone is no year', () => {
    assert.deepEqual(documentYear([read('t1.tax_year', '2O24')]), { kind: 'none', reason: 'unreadable' });
  });

  it('NEGATIVE: an unreadable tax year beside a readable one is ignored, never a conflict (decision 5, main 0053)', () => {
    assert.deepEqual(documentYear([read('t1.tax_year', '2O24'), read('t1.tax_year', '2024')]), { kind: 'year', year: 2024 });
    assert.deepEqual(documentYear([read('t1.tax_year', '2024'), read('t1.tax_year', '2024.0')]), { kind: 'year', year: 2024 });
  });
});

describe('rule 6: only an approved year files a document (main 0053, search doc_year; product ruling 36)', () => {
  it('NEGATIVE: a tax year not yet approved files nothing, so the pane says "No year" until it is', () => {
    for (const status of ['PENDING', null, undefined, 'approved', '']) {
      const result = fileFactYears([read('t1.tax_year', '2024', { status }), read('t1.line_15000_total_income')]);
      assert.deepEqual(result.documentYear, { kind: 'none', reason: 'unapproved' }, String(status));
      assert.deepEqual(result.facts[1], { valueYear: null, valueYearBasis: 'DOCUMENT' });
    }
  });

  it('NEGATIVE: an edit counts only when #530 stamped it (the review route), never an edit made around it', () => {
    const edited = (reviewedAt: string | null | undefined) =>
      documentYear([read('t1.tax_year', '2025', { status: 'EDITED', editedValue: '2024', reviewedAt })]);
    assert.deepEqual(edited(STAMP), { kind: 'year', year: 2024 });
    for (const missing of [null, undefined, '']) assert.deepEqual(edited(missing), { kind: 'none', reason: 'unapproved' });
  });

  // An API write can set APPROVED with no stamp, or with a forged one the guard then clears.
  it('NEGATIVE: an approved year counts only with its stamp, never on its status alone', () => {
    for (const missing of [null, undefined, '']) {
      assert.deepEqual(documentYear([read('noa.tax_year', undefined, { reviewedAt: missing })]), { kind: 'none', reason: 'unapproved' });
    }
  });

  // The guard that clears a forged stamp runs once and can fail; the year checks the seal itself.
  it('NEGATIVE: a stamped approval or edit whose seal does not check is not approved (#750)', () => {
    const approved = read('noa.tax_year', '2024');
    const edit = read('noa.tax_year', '2025', { status: 'EDITED', editedValue: '2024' });
    const forged: [string, ExtractedFactYearInput][] = [
      ['no seal', read('noa.tax_year', '2024', { reviewSeal: null })],
      ['another fact’s seal', { ...approved, reviewSeal: read('noa.tax_year', '2024').reviewSeal }],
      ['edited after the seal', { ...edit, editedValue: '2023' }],
      ['another reviewer', { ...approved, reviewedById: 'someone-else' }],
      ['another round', { ...approved, reviewRound: 2 }],
      ['no round', { ...approved, reviewRound: null }],
      ['no id', { ...approved, id: undefined }],
      ['sealed with another key', withReviewSeal({ ...approved, status: 'APPROVED', id: approved.id ?? '' }, OTHER_SEAL_KEY)],
    ];
    for (const [label, fact] of forged) {
      assert.deepEqual(documentYear([fact]), { kind: 'none', reason: 'unapproved' }, label);
    }
    assert.deepEqual(documentYearWithKey([approved], undefined), { kind: 'none', reason: 'unapproved' }, 'no key');
    // controls: the same facts, sealed, count
    assert.deepEqual(documentYear([approved]), { kind: 'year', year: 2024 });
    assert.deepEqual(documentYear([edit]), { kind: 'year', year: 2024 });
  });

  it('NEGATIVE: a pending year beside an approved one neither counts nor conflicts', () => {
    assert.deepEqual(documentYear([read('noa.tax_year', '2025', { status: 'PENDING' }), read('noa.tax_year', '2024')]), {
      kind: 'year',
      year: 2024,
    });
  });

  it('takes a tax year before a date; a date answers only when no approved tax year reads as one', () => {
    const yearEnd = read('t2_schedule_50.tax_year_end', '2025-03-31');
    assert.deepEqual(documentYear([yearEnd, read('t1.tax_year', '2024')]), { kind: 'year', year: 2024 });
    assert.deepEqual(documentYear([yearEnd, read('t1.tax_year', '2024', { status: 'PENDING' })]), { kind: 'year', year: 2025 });
    assert.deepEqual(documentYear([yearEnd, read('t1.tax_year', '2O24')]), { kind: 'year', year: 2025 });
    assert.deepEqual(documentYear([yearEnd, read('t2_schedule_50.tax_year_end', '2024-12-31')]), { kind: 'none', reason: 'conflict' });
  });
});

describe('the other two families (#620)', () => {
  it('NEGATIVE: a CRA account statement has no year field on main, so its values file under no year', () => {
    const facts: ExtractedFactYearInput[] = [
      read('cra_account_statement.statement_date', '2025-03-01'),
      read('cra_account_statement.balance_owing'),
      read('cra_account_statement.balance_owing', '1.00', { column: { kind: 'printed', year: 2024 } }),
    ];
    const result = fileFactYears(facts);
    assert.deepEqual(result.documentYear, { kind: 'none', reason: 'missing' });
    assert.deepEqual(
      result.facts.map((fact) => fact.valueYear),
      [null, null, 2024],
    );
  });

  it('NEGATIVE: a financial statement’s year end files no document year (main 0088: left to ticket 5)', () => {
    const facts: ExtractedFactYearInput[] = [
      read('financial_statement.year_end', '2025-12-31'),
      read('financial_statement.revenue', '412880.00'),
      read('financial_statement.revenue', '380000.00', { column: { kind: 'printed', year: 2024 } }),
      read('financial_statement.revenue', '380000.00', { column: { kind: 'prior' } }),
    ];
    assert.deepEqual(yearsOf(facts).slice(1), [
      [null, 'DOCUMENT'],
      [2024, 'OWN'],
      [null, 'PRIOR_YEAR'],
    ]);
  });
});

describe('a year is a whole number (#620)', () => {
  it('NEGATIVE: refuses a year that is not whole, and every move gives a whole year or none', () => {
    for (const value of [2024.5, 2024.0000001, Number.NaN, Number.POSITIVE_INFINITY, 1899, 2201, '2024', null, undefined]) {
      assert.equal(isValueYear(value), false, String(value));
    }
    assert.equal(isValueYear(2024), true);
    assert.equal(movedValueYear(VALUE_YEAR_BASES.DOCUMENT, 2024.5), null);
    assert.equal(movedValueYear(VALUE_YEAR_BASES.NEXT_YEAR, 2200), null);
    assert.equal(movedValueYear(VALUE_YEAR_BASES.PRIOR_YEAR, 1900), null);
  });

  it('moves only the values that follow their document; its own year and an unknown basis never move', () => {
    assert.equal(movedValueYear('DOCUMENT', 2023), 2023);
    assert.equal(movedValueYear('NEXT_YEAR', 2023), 2024);
    assert.equal(movedValueYear('PRIOR_YEAR', 2023), 2022);
    assert.equal(movedValueYear('DOCUMENT', null), null);
    for (const basis of ['OWN', null, undefined, '', 'toString', 'constructor', 'document']) {
      assert.equal(movedValueYear(basis, 2023), undefined, String(basis));
    }
  });

  it('NEGATIVE: an empty or broken year reads "No year", never the current year', () => {
    for (const value of [null, undefined, 2024.5, Number.NaN, 0]) {
      assert.equal(yearWords(value), 'No year');
      assert.notEqual(yearWords(value), String(THIS_YEAR));
    }
    assert.equal(yearWords(2024), '2024');
  });
});
