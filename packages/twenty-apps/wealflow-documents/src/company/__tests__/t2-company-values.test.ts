import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { OTHER_SEAL_KEY, TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { COMPANY_FAMILIES } from '../company-families.ts';
import {
  COMPANY_FIELD_NAMES_BY_FAMILY,
  type CompanySourceFact,
  decidedCompany,
  decidedT2Company as decidedWithKey,
  STATEMENT_COMPANY_FIELD_NAMES,
  T2_COMPANY_FIELD_NAMES,
} from '../t2-company-values.ts';

// Synthetic only: a made-up name, and a business number that fails the check digit.
const BUSINESS_NUMBER = '123456789';
const REVIEWER = '44444444-4444-4444-8444-444444444444';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const decidedT2Company = (facts: readonly CompanySourceFact[]) => decidedWithKey(facts, TEST_SEAL_KEY);

// Sealed after the overrides, as the review route would, unless a test sets the seal itself.
const fact = (n: number, fieldName: string, value: string, overrides: Partial<CompanySourceFact> = {}): CompanySourceFact => {
  const unsealed = unsealedFact(n, fieldName, value, overrides);
  return 'reviewSeal' in overrides ? unsealed : withReviewSeal(unsealed);
};

const unsealedFact = (n: number, fieldName: string, value: string, overrides: Partial<CompanySourceFact>): CompanySourceFact => ({
  id: id(n),
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  // The review route's stamp: an approved value counts only with it.
  reviewedById: REVIEWER,
  reviewedAt: new Date().toISOString(),
  subject: 'COMPANY',
  ...overrides,
});

const { NAME, BUSINESS_NUMBER: NUMBER, TAX_YEAR_END } = T2_COMPANY_FIELD_NAMES;

describe('a T2’s decided company values (#621)', () => {
  it('reads the approved name, business number and year end', () => {
    assert.deepEqual(
      decidedT2Company([
        fact(1, NAME, '  Maple Ridge Holdings Ltd. '),
        fact(2, NUMBER, `${BUSINESS_NUMBER} RC 0001`),
        fact(3, TAX_YEAR_END, '2025-12-31'),
      ]),
      {
        name: 'Maple Ridge Holdings Ltd.',
        businessNumber: `${BUSINESS_NUMBER}RC0001`,
        taxYearEnd: '2025-12-31',
        unreadable: [],
        conflicting: [],
      },
    );
  });

  it('uses the advisor’s edit over what was read', () => {
    const decided = decidedT2Company([
      fact(1, NAME, 'Maple Ridqe Holdings Ltd.', { status: 'EDITED', editedValue: 'Maple Ridge Holdings Ltd.' }),
    ]);
    assert.equal(decided.name, 'Maple Ridge Holdings Ltd.');
  });

  it('ignores a pending, a rejected, and a held fact nobody reviewed', () => {
    const decided = decidedT2Company([
      fact(1, NAME, 'Maple Ridge Holdings Ltd.', { status: 'PENDING' }),
      fact(2, NUMBER, BUSINESS_NUMBER, { status: 'REJECTED' }),
      fact(3, TAX_YEAR_END, '2025-12-31', { holdReason: 'Check the year.', reviewedById: null, reviewedAt: null }),
    ]);
    assert.deepEqual(decided, { unreadable: [], conflicting: [] });
  });

  it('counts a held fact once a person reviewed it', () => {
    const decided = decidedT2Company([
      fact(1, NAME, 'Maple Ridge Holdings Ltd.', {
        holdReason: 'Check the name.',
        reviewedById: REVIEWER,
        reviewedAt: '2026-11-11T10:00:00.000Z',
      }),
    ]);
    assert.equal(decided.name, 'Maple Ridge Holdings Ltd.');
  });

  it('never counts an approved value that has no review stamp', () => {
    const decided = decidedT2Company([fact(1, NAME, 'Maple Ridge Holdings Ltd.', { reviewedById: null, reviewedAt: null })]);
    assert.equal(decided.name, undefined);
  });

  it('never counts an approved or edited value whose seal does not check (#750)', () => {
    const name = 'Maple Ridge Holdings Ltd.';
    const sealed = fact(1, NAME, name);
    const forged: [string, CompanySourceFact][] = [
      ['no seal', fact(1, NAME, name, { reviewSeal: null })],
      ['another fact’s seal', { ...fact(1, NAME, name), reviewSeal: fact(2, NAME, name).reviewSeal }],
      ['edited after the seal', { ...fact(1, NAME, 'Placeholder Ltd.', { status: 'EDITED', editedValue: name }), editedValue: 'Bluewater Trading Inc.' }],
      ['another reviewer', { ...sealed, reviewedById: id(9) }],
      ['another round', { ...sealed, reviewRound: 2 }],
      ['sealed with another key', withReviewSeal(unsealedFact(1, NAME, name, {}), OTHER_SEAL_KEY)],
    ];
    for (const [label, candidate] of forged) {
      assert.equal(decidedT2Company([candidate]).name, undefined, label);
    }
    // control: the same fact, sealed, counts
    assert.equal(decidedT2Company([sealed]).name, name);
  });

  it('counts no value when the app has no seal key (#750)', () => {
    assert.deepEqual(decidedWithKey([fact(1, NAME, 'Maple Ridge Holdings Ltd.')], undefined), { unreadable: [], conflicting: [] });
  });

  it('never reads a shareholder row as the company', () => {
    const decided = decidedT2Company([fact(1, NAME, 'Bluewater Trading Inc.', { subject: 'PARTY', partyIndex: 1 })]);
    assert.equal(decided.name, undefined);
  });

  it('keeps no value when two decided facts disagree', () => {
    const decided = decidedT2Company([
      fact(1, NAME, 'Maple Ridge Holdings Ltd.'),
      fact(2, NAME, 'Bluewater Trading Inc.'),
      fact(3, NUMBER, BUSINESS_NUMBER),
      fact(4, NUMBER, `${BUSINESS_NUMBER}RC0001`),
    ]);
    assert.equal(decided.name, undefined);
    assert.equal(decided.businessNumber, undefined);
    assert.deepEqual(decided.conflicting, ['name', 'business_number']);
  });

  it('agrees with itself when one value is printed two ways', () => {
    const decided = decidedT2Company([fact(1, NUMBER, BUSINESS_NUMBER), fact(2, NUMBER, '123 456 789')]);
    assert.equal(decided.businessNumber, BUSINESS_NUMBER);
    assert.deepEqual(decided.conflicting, []);
  });

  it('marks an unreadable number or date, and keeps neither', () => {
    const decided = decidedT2Company([fact(1, NUMBER, '12345'), fact(2, TAX_YEAR_END, '2025-02-30')]);
    assert.deepEqual(decided, { unreadable: ['business_number', 'tax_year_end'], conflicting: [] });
  });
});

describe('each company family reads its own fields (#986)', () => {
  it('is T2 and financial statements, and nothing else', () => {
    assert.deepEqual([...COMPANY_FAMILIES].sort(), ['CORPORATE_FINANCIALS', 'T2']);
    assert.deepEqual(Object.keys(COMPANY_FIELD_NAMES_BY_FAMILY).sort(), [...COMPANY_FAMILIES].sort());
  });

  it('reads a statement’s name, number and year end from the statement’s fields only', () => {
    const facts = [
      fact(1, STATEMENT_COMPANY_FIELD_NAMES.NAME, 'Birchwood Supply Ltd.'),
      fact(2, STATEMENT_COMPANY_FIELD_NAMES.BUSINESS_NUMBER, '123456789 RC0001'),
      fact(3, STATEMENT_COMPANY_FIELD_NAMES.TAX_YEAR_END, '2024-12-31'),
      fact(4, NAME, 'Maple Ridge Holdings Ltd.'),
    ];
    assert.deepEqual(decidedCompany('CORPORATE_FINANCIALS', facts, TEST_SEAL_KEY), {
      name: 'Birchwood Supply Ltd.',
      businessNumber: '123456789RC0001',
      taxYearEnd: '2024-12-31',
      unreadable: [],
      conflicting: [],
    });
    assert.equal(decidedCompany('T2', facts, TEST_SEAL_KEY).name, 'Maple Ridge Holdings Ltd.');
  });

  it('decides nothing for a family that is no company’s', () => {
    const facts = [fact(1, NAME, 'Maple Ridge Holdings Ltd.')];
    for (const family of ['T1', 'NOA', null]) assert.deepEqual(decidedCompany(family, facts, TEST_SEAL_KEY), { unreadable: [], conflicting: [] });
  });
});
