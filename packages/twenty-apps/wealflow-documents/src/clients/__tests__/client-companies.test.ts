import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PARTY_NAME_FIELD, PARTY_SHARE_FIELD } from '../../company/org-tree-model.ts';
import { companiesByPerson, type CompanyFact, familyLineWords, ownersByCompany, ownersFromRead } from '../client-companies.ts';

let next = 0;
const row = (companyId: string, documentId: string, partyIndex: number, fieldName: string, value: string, status = 'PENDING'): CompanyFact => ({
  id: `fact-${(next += 1)}`,
  companyId,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status,
  holdReason: null,
  partyIndex,
  extractedDocumentId: documentId,
  pageNumber: 3,
  boxX: 0.1,
  boxY: 0.1 + partyIndex * 0.05,
  boxWidth: 0.3,
  boxHeight: 0.02,
});

const holder = (companyId: string, documentId: string, partyIndex: number, name: string, status?: string) => [
  row(companyId, documentId, partyIndex, PARTY_NAME_FIELD, name, status),
  row(companyId, documentId, partyIndex, PARTY_SHARE_FIELD, '50'),
];

const DIRECTORY = {
  people: [
    { id: 'maya', firstName: 'Maya', lastName: 'Okafor' },
    { id: 'samir', firstName: 'Samir', lastName: 'Haddad' },
    { id: 'lena-1', firstName: 'Lena', lastName: 'Park' },
    { id: 'lena-2', firstName: 'Lena', lastName: 'Park' },
  ],
  companies: [
    { id: 'studio', name: 'Okafor Design Studio Inc.', businessNumber: null },
    { id: 'holdings', name: 'Haddad Holdings Ltd.', businessNumber: null },
  ],
};

const COMPANIES = [
  { id: 'studio', name: 'Okafor Design Studio Inc.' },
  { id: 'holdings', name: 'Haddad Holdings Ltd.' },
  { id: 'bakery', name: 'Northline Bakery Corp.' },
];

describe('who owns which company, for the Clients cards', () => {
  it('links a Schedule 50 holder to the one person of that name, checked or not', () => {
    const owners = ownersByCompany([...holder('studio', 'd1', 0, 'MAYA OKAFOR'), ...holder('holdings', 'd2', 0, 'Samir Haddad')], DIRECTORY);
    assert.deepEqual([...owners], [
      ['studio', ['maya']],
      ['holdings', ['samir']],
    ]);
  });

  it('leaves out a rejected name, a name two people share and a holding company', () => {
    const owners = ownersByCompany(
      [...holder('studio', 'd1', 0, 'Maya Okafor', 'REJECTED'), ...holder('bakery', 'd3', 0, 'Lena Park'), ...holder('bakery', 'd3', 1, 'Haddad Holdings Ltd.')],
      DIRECTORY,
    );
    assert.deepEqual([...owners], []);
  });

  it('gives each owner every company they own, by name', () => {
    const owners = ownersByCompany(
      [...holder('holdings', 'd2', 0, 'Samir Haddad'), ...holder('holdings', 'd2', 1, 'Maya Okafor'), ...holder('bakery', 'd3', 0, 'Samir Haddad')],
      DIRECTORY,
    );
    const byPerson = companiesByPerson(owners, COMPANIES);
    assert.deepEqual(byPerson.get('samir')?.map((company) => company.name), ['Haddad Holdings Ltd.', 'Northline Bakery Corp.']);
    assert.deepEqual(byPerson.get('maya')?.map((company) => company.name), ['Haddad Holdings Ltd.']);
  });

  it('reads only the latest T2 a company has', () => {
    const facts = [
      ...holder('studio', 'old', 0, 'Samir Haddad'),
      row('studio', 'old', -1, 't2_schedule_50.tax_year_end', '2022-12-31'),
      ...holder('studio', 'new', 0, 'Maya Okafor'),
      row('studio', 'new', -1, 't2_schedule_50.tax_year_end', '2024-12-31'),
    ].map((fact) => (fact.partyIndex === -1 ? { ...fact, partyIndex: null } : fact));
    assert.deepEqual(ownersByCompany(facts, DIRECTORY).get('studio'), ['maya']);
  });
});

describe('an owners read that failed or was cut short', () => {
  // the newest T2 names Maya; the older one names Samir, who sold
  const oldT2 = [...holder('studio', 'old', 0, 'Samir Haddad'), { ...row('studio', 'old', 0, 't2_schedule_50.tax_year_end', '2022-12-31'), partyIndex: null }];
  const newT2 = [...holder('studio', 'new', 0, 'Maya Okafor'), { ...row('studio', 'new', 0, 't2_schedule_50.tax_year_end', '2024-12-31'), partyIndex: null }];

  it('reads the owners when every row came back', () => {
    const owners = ownersFromRead({ nodes: [...oldT2, ...newT2], complete: true }, DIRECTORY);
    assert.equal(owners.read, true);
    assert.deepEqual([...owners.owners], [['studio', ['maya']]]);
  });

  it('a failed read is no read: nobody gets Corporate', () => {
    const owners = ownersFromRead(null, DIRECTORY);
    assert.equal(owners.read, false);
    assert.equal(owners.owners.size, 0);
  });

  it('a capped read is no read, so the cut-off newest T2 never hands Corporate to the former owner', () => {
    // the same rows read whole would name the former owner from the old T2 alone
    assert.deepEqual(ownersByCompany(oldT2, DIRECTORY).get('studio'), ['samir']);
    const owners = ownersFromRead({ nodes: oldT2, complete: false }, DIRECTORY);
    assert.equal(owners.read, false);
    assert.equal(owners.owners.size, 0);
    assert.equal(companiesByPerson(owners.owners, COMPANIES).get('samir'), undefined);
  });
});

describe('the line under a family name', () => {
  it('counts the people and the companies they own, each company once', () => {
    const byPerson = new Map([
      ['samir', [{ id: 'holdings', name: 'Haddad Holdings Ltd.' }, { id: 'bakery', name: 'Northline Bakery Corp.' }]],
      ['rania', [{ id: 'holdings', name: 'Haddad Holdings Ltd.' }]],
    ]);
    assert.equal(familyLineWords({ members: [{ id: 'samir' }, { id: 'rania' }, { id: 'omar' }] }, byPerson), '3 people · 2 companies');
    assert.equal(familyLineWords({ members: [{ id: 'grace' }] }, byPerson), '1 person');
  });
});
