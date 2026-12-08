import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCompanyCards,
  companiesWords,
  companyCardsToCheck,
  searchCompanyCards,
} from '../company-cards.ts';

const COMPANIES = [
  { id: 'c-2', name: 'Northline Bakery Corp.' },
  { id: 'c-1', name: '  Birch Lane Holdings  ' },
  { id: 'c-3', name: '   ' },
];

describe('company cards on the Clients page', () => {
  it('makes one card a company, sorted by name, with its answers to check', () => {
    const cards = buildCompanyCards({ companies: COMPANIES, toCheckByCompany: { 'c-2': 3 } });
    assert.deepEqual(
      cards.map((card) => [card.key, card.title, card.toCheck]),
      [
        ['company:c-1', 'Birch Lane Holdings', 0],
        ['company:c-2', 'Northline Bakery Corp.', 3],
        ['company:c-3', 'Unnamed company', 0],
      ],
    );
  });

  it('finds a company only when every typed word is in its name', () => {
    const cards = buildCompanyCards({ companies: COMPANIES, toCheckByCompany: {} });
    assert.deepEqual(searchCompanyCards(cards, 'bakery north').map((card) => card.companyId), ['c-2']);
    assert.deepEqual(searchCompanyCards(cards, 'bakery birch'), []);
    assert.equal(searchCompanyCards(cards, '   ').length, 3);
  });

  it('keeps only companies with answers to check when asked', () => {
    const cards = buildCompanyCards({ companies: COMPANIES, toCheckByCompany: { 'c-1': 1 } });
    assert.deepEqual(companyCardsToCheck(cards).map((card) => card.companyId), ['c-1']);
  });

  it('counts companies in plain words', () => {
    assert.equal(companiesWords(1), '1 company');
    assert.equal(companiesWords(0), '0 companies');
    assert.equal(companiesWords(4), '4 companies');
  });
});
