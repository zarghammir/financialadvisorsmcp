import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type Client } from '../../company/twenty-company-dependencies.ts';
import { formFieldName } from '../../extract/form-fields.ts';
import { suggestTiesDependenciesWith } from '../twenty-tie-dependencies.ts';

// #1085: family facts are found by stored field name, never by the label Review shows. Made-up facts.

type Row = { id: string; extractedDocumentId: string; fieldName: string; fieldLabel: string | null; extractedValue: string };
type Filter = Record<string, unknown>;

// Postgres ILIKE: % any run, _ any one character, case folded
const ilike = (text: string, pattern: string): boolean =>
  new RegExp(`^${[...pattern].map((char) => (char === '%' ? '.*' : char === '_' ? '.' : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`, 'is').test(text);
const matches = (row: Row, filter: Filter): boolean =>
  Object.entries(filter).every(([key, condition]) => {
    if (key === 'and') return (condition as Filter[]).every((one) => matches(row, one));
    if (key === 'or') return (condition as Filter[]).some((one) => matches(row, one));
    const value = row[key as keyof Row];
    const test = condition as { eq?: string; in?: string[]; ilike?: string };
    if (test.eq !== undefined) return value === test.eq;
    if (test.in !== undefined) return typeof value === 'string' && test.in.includes(value);
    if (test.ilike !== undefined) return typeof value === 'string' && ilike(value, test.ilike);
    throw new Error(`filter the fake doesn't know: ${key}`);
  });

// a client that answers the facts query the way Twenty filters it
const clientOver = (rows: readonly Row[]): Client => ({
  query: async (request: never) => {
    const facts = (request as { extractedFacts?: { __args: { filter: Filter } } }).extractedFacts;
    if (facts === undefined) return {};
    const found = rows.filter((row) => matches(row, facts.__args.filter));
    return { extractedFacts: { pageInfo: { hasNextPage: false, endCursor: null }, edges: found.map((node) => ({ node })) } };
  },
  mutation: async () => ({}),
});

const row = (id: string, fieldName: string, fieldLabel: string | null, extractedValue: string, extractedDocumentId = 'document-1'): Row => ({ id, extractedDocumentId, fieldName, fieldLabel, extractedValue });

describe('family facts are found by field name, never by label (#1085)', () => {
  const spouse = row('spouse', formFieldName('Spouse first name', 1, 3), 'Spouse first name', 'Henrik');
  // a text line Review names in its printed words, which hold "name"
  const line = row('line', 't1.line_98765', 'Name of the institution', 'Yes');

  it('a tax line whose printed label says "name" is never a family fact', async () => {
    const facts = await suggestTiesDependenciesWith(clientOver([spouse, line])).listLabelledFacts('document-1');
    assert.deepEqual(facts.map((fact) => fact.id), ['spouse']);
    // nor one whose printed label says "birth"
    const birth = row('birth', 't1.line_98764', 'Date of birth of the child', '2015-03-12');
    assert.deepEqual((await suggestTiesDependenciesWith(clientOver([birth])).listLabelledFacts('document-1')).map((fact) => fact.id), []);
  });

  it('control: name and birth fields are found by their stored names, whatever their label says', async () => {
    const rows = [
      row('first', 't1.first_name', 'First name', 'Maya'),
      row('last', 't1.last_name', null, 'Lindqvist'),
      row('whole', 't1.taxpayer_name', 'Taxpayer', 'Maya Lindqvist'),
      row('born', 't1.date_of_birth', 'Date of birth', '1985-04-02'),
      spouse,
      row('dependant', formFieldName('Dependant date of birth', 2, 4), 'Dependant date of birth', '2015-03-12'),
      row('french', formFieldName('Nom du conjoint', 1, 5), 'Nom du conjoint', 'Henrik'),
      row('naissance', formFieldName('Date de naissance', 1, 6), 'Date de naissance', '1985-04-02'),
      // a renamed label changes nothing: the stored name decides
      { ...spouse, id: 'relabelled', fieldLabel: 'Row on page 1, line 4' },
      // another document's field and a form field naming no name are never found
      row('other', 't1.first_name', 'First name', 'Alex', 'document-2'),
      row('address', formFieldName('Mailing address', 1, 7), 'Mailing address', '22 Test Way'),
    ];
    const facts = await suggestTiesDependenciesWith(clientOver(rows)).listLabelledFacts('document-1');
    assert.deepEqual(facts.map((fact) => fact.id).sort(), ['born', 'dependant', 'first', 'french', 'last', 'naissance', 'relabelled', 'spouse', 'whole']);
    // the label still travels with the fact: suggest-ties reads whose field it is from it
    assert.equal(facts.find((fact) => fact.id === 'spouse')?.fieldLabel, 'Spouse first name');
  });

  // main's search, kept here to compare with: a label naming a name or a birth date
  const MAIN_LABEL_SEARCH = { or: ['%name%', '%nom%', '%birth%', '%naissance%'].map((pattern) => ({ fieldLabel: { ilike: pattern } })) };
  // one made-up T1's facts as main stores them, and the label each line has now
  const t1 = [
    { id: 'first', fieldName: 't1.first_name', main: 'First name', now: 'First name' },
    { id: 'whole', fieldName: 't1.taxpayer_name', main: 'Taxpayer name', now: 'Taxpayer name' },
    { id: 'born', fieldName: 't1.date_of_birth', main: 'Date of birth', now: 'Date of birth' },
    { id: 'email', fieldName: 't1.email', main: 'Email', now: 'Email' },
    { id: 'spouse', fieldName: formFieldName('Spouse first name', 1, 3), main: 'Spouse first name', now: 'Spouse first name' },
    { id: 'prenom', fieldName: formFieldName('Prénom de l’enfant', 2, 4), main: 'Prénom de l’enfant', now: 'Prénom de l’enfant' },
    { id: 'child', fieldName: formFieldName('Child date of birth', 2, 5), main: 'Child date of birth', now: 'Child date of birth' },
    { id: 'address', fieldName: formFieldName('Mailing address', 1, 6), main: 'Mailing address', now: 'Mailing address' },
    // a line main stores with no label, or with the book's words when blank, now named as printed
    { id: 'income', fieldName: 't1.line_15000_total_income', main: null, now: 'Total income' },
    { id: 'institution', fieldName: 't1.line_98765', main: null, now: 'Name of the institution' },
    { id: 'blank', fieldName: 't1.line_26000_taxable_income', main: 'Line 26000: taxable income', now: 'Nominee amount on the birth year schedule' },
  ];
  const found = async (filterRows: Row[]) => (await suggestTiesDependenciesWith(clientOver(filterRows)).listLabelledFacts('document-1')).map((fact) => fact.id).sort();

  it('the facts fed to the tie job are the set main\'s label search found on main\'s labels', async () => {
    const onMain = t1.map(({ id, fieldName, main }) => row(id, fieldName, main, 'x')).filter((one) => matches(one, MAIN_LABEL_SEARCH)).map((one) => one.id).sort();
    assert.deepEqual(await found(t1.map(({ id, fieldName, now }) => row(id, fieldName, now, 'x'))), onMain);
    assert.deepEqual(onMain, ['born', 'child', 'first', 'prenom', 'spouse', 'whole']);
  });

  it('control: main\'s label search on today\'s labels would feed it the lines named "name", "nom" or "birth"', () => {
    const onNow = t1.map(({ id, fieldName, now }) => row(id, fieldName, now, 'x')).filter((one) => matches(one, MAIN_LABEL_SEARCH)).map((one) => one.id).sort();
    assert.deepEqual(onNow, ['blank', 'born', 'child', 'first', 'institution', 'prenom', 'spouse', 'whole']);
  });
});
