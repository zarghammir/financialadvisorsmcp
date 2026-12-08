import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { DOCUMENT_CATEGORIES } from '../../categories/document-category.ts';
import { clientFileId } from '../../client-files/client-file-id.ts';
import { BLANK_LINE_STATE, isValueToCheck } from '../../clients/clients-model.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { OFF_LIST_BLANK_HOLD } from '../../extract/t1-rows.ts';
import {
  buildFindIndex,
  clientLineWords,
  documentLineWords,
  EMPTY_WORDS,
  type FindDocument,
  type FindInput,
  findRows,
  moreWords,
  NO_MATCH_WORDS,
  notApprovedWords,
  SHOWN_IN_A_GROUP,
  UNCATEGORISED,
} from '../find-model.ts';

// Synthetic only: the mockup's made-up clients.
const document = (id: string, fields: Partial<FindDocument>): FindDocument => ({
  id,
  name: null,
  title: null,
  year: null,
  documentFamily: null,
  classifierLabel: null,
  personId: null,
  companyId: null,
  ...fields,
});

const INPUT: FindInput = {
  people: [
    { id: 'maya', firstName: 'Maya', lastName: 'Lindqvist' },
    { id: 'erik', firstName: 'Erik', lastName: 'Sandoval' },
    { id: 'zoe', firstName: 'Zoë', lastName: 'Marsh' },
  ],
  companies: [{ id: 'northgate', name: 'Northgate Holdings Ltd' }],
  documents: [
    document('maya-t1', { name: 'Maya T1 2024.pdf', title: 'T1 2024', year: 2024, documentFamily: 'T1', personId: 'maya' }),
    document('maya-noa', { name: 'NOA 2024.pdf', title: 'Notice of assessment 2024', year: 2024, documentFamily: 'NOA', personId: 'maya' }),
    document('maya-photo', { name: 'IMG_2291.jpg', documentFamily: 'UNKNOWN', personId: 'maya' }),
    document('erik-t1', { name: 'scan_0007.pdf', title: 'T1 2023', year: 2023, documentFamily: 'T1', personId: 'erik' }),
    document('northgate-t2', { name: 'scan_0042.pdf', title: 'T2 2023', year: 2023, documentFamily: 'T2', companyId: 'northgate' }),
    document('unlinked', { name: 'upload.pdf' }),
  ],
  pending: [
    { documentId: 'maya-noa' },
    { documentId: 'maya-noa', extractionState: null },
    { documentId: 'northgate-t2' },
    { documentId: 'maya-t1', extractionState: BLANK_LINE_STATE },
    { documentId: null },
  ],
  copies: [],
  categories: [],
};

const index = buildFindIndex(INPUT);
const documentIds = (typed: string) => findRows(index, typed).documents.rows.map((row) => row.id);
const clientIds = (typed: string) => findRows(index, typed).clients.rows.map((row) => row.id);

describe('Find: every typed word must match somewhere in the row (#1079)', () => {
  it('"maya noa" is Maya’s notice only, not every Maya row and every notice', () => {
    assert.deepEqual(documentIds('maya noa'), ['maya-noa']);
    assert.deepEqual(clientIds('maya noa'), []);
  });

  it('a row where one word matches nothing does not show', () => {
    for (const typed of ['maya zzz', 'zzz maya', 'maya 2019', 'northgate t1']) {
      const found = findRows(index, typed);
      assert.deepEqual([found.clients.matched, found.documents.matched], [0, 0], typed);
    }
  });

  it('finds a document by its form and year, and a company with its documents by name', () => {
    assert.deepEqual(documentIds('t2 2023'), ['northgate-t2']);
    assert.deepEqual(clientIds('northgate'), ['northgate']);
    assert.deepEqual(documentIds('northgate'), ['northgate-t2']);
    assert.deepEqual(documentIds('2023'), ['erik-t1', 'northgate-t2']);
  });

  it('matches the upload name, the category and the client, folding case and accents', () => {
    assert.deepEqual(documentIds('scan_0042'), ['northgate-t2']);
    assert.deepEqual(documentIds('corporate'), ['northgate-t2']);
    assert.deepEqual(documentIds('LINDQVIST img'), ['maya-photo']);
    assert.deepEqual(clientIds('zoe'), ['zoe']);
    assert.deepEqual(clientIds('  Erik   '), ['erik']);
  });

  it('matches a client row on its name only', () => {
    assert.deepEqual(clientIds('maya'), ['maya']);
    assert.deepEqual(clientIds('t1'), []);
  });

  it('lists each document once, newest year first', () => {
    const ids = documentIds('pdf');
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, ['maya-noa', 'maya-t1', 'erik-t1', 'northgate-t2', 'unlinked']);
  });

  it('shows nothing until a word is typed, with the hint and no-match words from the mockup', () => {
    assert.deepEqual(findRows(index, '   '), { typed: false, clients: { rows: [], matched: 0 }, documents: { rows: [], matched: 0 } });
    assert.equal(EMPTY_WORDS, 'Type a client’s name, a form like T1, or a year.');
    assert.equal(NO_MATCH_WORDS, 'No client or document matches. Try a name, a form like T1, or a year.');
  });
});

describe('Find: what each row says', () => {
  const clientRow = (id: string) => index.clients.find((entry) => entry.row.id === id)?.row;
  const documentRow = (id: string) => index.documents.find((entry) => entry.row.id === id)?.row;

  it('a client’s line names its kind, its files and its documents to check', () => {
    assert.equal(clientLineWords(clientRow('maya')!), 'Person · 3 files · 1 to check');
    assert.equal(clientLineWords(clientRow('northgate')!), 'Company · 1 file · 1 to check');
    assert.equal(clientLineWords(clientRow('zoe')!), 'Person · 0 files');
  });

  it('a blank line is nothing to check', () => {
    assert.equal(documentRow('maya-t1')!.toCheck, 0);
    assert.equal(documentRow('maya-noa')!.toCheck, 2);
  });

  // Find, Upload and the client cards count by one rule, so they can never drift apart
  it('counts a waiting value exactly when the shared rule says it is one to check', () => {
    const states = [undefined, null, '', BLANK_LINE_STATE, 'read', 'held', 'Blank'];
    const counted = buildFindIndex({ ...INPUT, pending: states.map((extractionState) => ({ documentId: 'erik-t1', extractionState })) });
    const toCheck = counted.documents.find((entry) => entry.row.id === 'erik-t1')?.row.toCheck;
    assert.equal(toCheck, states.filter((extractionState) => isValueToCheck({ extractionState })).length);
  });

  // #1230: a blank whose reason asks a check is shown in Check answers, so Find counts it too
  it('counts a blank whose reason asks a check; never a plain or proven blank', () => {
    const counted = (holdReason: string | null) =>
      buildFindIndex({ ...INPUT, pending: [{ documentId: 'erik-t1', extractionState: BLANK_LINE_STATE, holdReason }] }).documents.find((entry) => entry.row.id === 'erik-t1')?.row.toCheck;
    assert.equal(counted(OFF_LIST_BLANK_HOLD), 1);
    assert.equal(counted(BLANK_LINE_SENTENCE), 0);
    assert.equal(counted(null), 0);
  });

  // #1257: a document's pill shows the rows Check answers shows open for it; a client still counts documents
  it('a document with values waiting shows its open rows in Check answers; one with none shows nothing', () => {
    const folded = buildFindIndex({ ...INPUT, openRows: { 'maya-noa': 1, 'northgate-t2': 1, 'maya-t1': 3 } });
    const row = (id: string) => folded.documents.find((entry) => entry.row.id === id)?.row;
    assert.equal(row('maya-noa')?.toCheck, 1);
    // no value waits on maya-t1 (only a blank line), so no count is shown whatever is given
    assert.equal(row('maya-t1')?.toCheck, 0);
    assert.equal(clientLineWords(folded.clients.find((entry) => entry.row.id === 'maya')!.row), 'Person · 3 files · 1 to check');
  });

  // walkthrough 11-25: the pill counts every row not decided yet, held or not, so it says that; Check
  // answers' header counts only the held ones and keeps "N to check"
  it('a document’s pill says "N not approved yet", never "to check"', () => {
    assert.equal(notApprovedWords(10), '10 not approved yet');
    assert.equal(notApprovedWords(1), '1 not approved yet');
    assert.doesNotMatch(notApprovedWords(16), /to check/);
  });

  it('control: Find keeps no copy of the rule of its own', () => {
    const source = readFileSync(new URL('../find-model.ts', import.meta.url), 'utf8');
    assert.match(source, /isValueToCheck\(fact\)/);
    assert.doesNotMatch(source, /BLANK_LINE_STATE|extractionState\s*[!=]==/);
  });

  it('a document’s line is its client and its category from the settings', () => {
    assert.equal(documentLineWords(documentRow('maya-t1')!), 'Maya Lindqvist · Tax');
    assert.equal(documentLineWords(documentRow('northgate-t2')!), 'Northgate Holdings Ltd · Corporate');
    assert.equal(documentLineWords(documentRow('maya-photo')!), `Maya Lindqvist · ${UNCATEGORISED}`);
    assert.equal(documentLineWords(documentRow('unlinked')!), `No client yet · ${UNCATEGORISED}`);
  });

  it('a document with no title yet is shown by its upload name', () => {
    assert.equal(documentRow('maya-photo')!.title, 'IMG_2291.jpg');
    assert.equal(documentRow('maya-t1')!.title, 'T1 2024');
  });

  it('an upload name or a client name holding a SIN is never shown or matched', () => {
    const screened = buildFindIndex({
      people: [{ id: 'odd', firstName: 'Ana', lastName: SAMPLE_SIN }],
      companies: [],
      documents: [document('sin-name', { name: `SIN ${SAMPLE_SIN}.pdf`, personId: 'odd' })],
      pending: [],
      copies: [],
      categories: [],
    });
    const [row] = screened.documents.map((entry) => entry.row);
    assert.equal(row.title, 'Document');
    assert.deepEqual(row.clientNames, ['Unnamed client']);
    assert.equal(screened.clients[0].row.name, 'Unnamed client');
    for (const piece of [SAMPLE_SIN, SAMPLE_SIN.slice(0, 3), 'sin']) {
      const found = findRows(screened, piece);
      assert.deepEqual([found.clients.matched, found.documents.matched], [0, 0], piece);
    }
  });
});

describe('Find: a document shows the category its client’s Files tab shows', () => {
  const corporate = DOCUMENT_CATEGORIES.find(({ name }) => name === 'Corporate')!;
  const filed = buildFindIndex({
    ...INPUT,
    copies: [
      { id: clientFileId('maya-t1'), categoryId: 'mortgage-papers' },
      { id: clientFileId('erik-t1'), categoryId: null },
      { id: clientFileId('northgate-t2'), categoryId: corporate.id },
      { id: clientFileId('maya-noa'), categoryId: 'odd-name' },
    ],
    categories: [
      { id: 'mortgage-papers', name: 'Mortgage papers' },
      { id: corporate.id, name: 'Corporate filings' },
      { id: 'odd-name', name: `Box ${SAMPLE_SIN}` },
    ],
  });
  const categoryOf = (id: string) => filed.documents.find((entry) => entry.row.id === id)?.row.category;
  const found = (typed: string) => findRows(filed, typed).documents.rows.map((row) => row.id);

  it('a copy a person moved shows where it was moved, and is found by that name only', () => {
    assert.equal(categoryOf('maya-t1'), 'Mortgage papers');
    assert.deepEqual(found('mortgage'), ['maya-t1']);
    assert.ok(!found('tax').includes('maya-t1'));
  });

  it('a copy with no category is Uncategorised, even when filing would give it one', () => {
    assert.equal(categoryOf('erik-t1'), UNCATEGORISED);
  });

  it('the category record’s own name wins over the settings name', () => {
    assert.equal(categoryOf('northgate-t2'), 'Corporate filings');
  });

  it('with no copy yet, the category filing will give it', () => {
    assert.equal(categoryOf('unlinked'), UNCATEGORISED);
    assert.equal(categoryOf('maya-photo'), UNCATEGORISED);
    assert.equal(buildFindIndex(INPUT).documents.find((entry) => entry.row.id === 'maya-t1')?.row.category, 'Tax');
  });

  it('a category name holding a SIN is never shown or matched', () => {
    assert.equal(categoryOf('maya-noa'), UNCATEGORISED);
    assert.deepEqual(found('box'), []);
  });
});

describe('Find: a long match says how many more there are', () => {
  it(`shows at most ${SHOWN_IN_A_GROUP} rows a group and counts the rest`, () => {
    const many = buildFindIndex({
      people: [],
      companies: [],
      documents: Array.from({ length: SHOWN_IN_A_GROUP + 7 }, (_, at) => document(`many-${at}`, { title: `T1 ${2000 + (at % 20)}`, documentFamily: 'T1' })),
      pending: [],
      copies: [],
      categories: [],
    });
    const found = findRows(many, 't1');
    assert.equal(found.documents.rows.length, SHOWN_IN_A_GROUP);
    assert.equal(found.documents.matched, SHOWN_IN_A_GROUP + 7);
    assert.equal(moreWords(found.documents), `Showing ${SHOWN_IN_A_GROUP} of ${SHOWN_IN_A_GROUP + 7}. Type another word to narrow it.`);
    assert.equal(moreWords(findRows(index, 'maya').documents), null);
  });
});
