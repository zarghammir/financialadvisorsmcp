import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { handleTieRequest, NOT_RIGHT_REASON, type TieNode, type TieRequestDependencies } from '../handle-tie-request.ts';
import { runSuggestTies, type SuggestDocument, type SuggestTiesDependencies } from '../run-suggest-ties.ts';
import {
  birthDateOf,
  type ExistingTie,
  type FactBox,
  filerNamesFromT1,
  type NameFact,
  namesFromT1,
  type NewTie,
  onePersonNamed,
  pagesToRead,
  personNameOf,
  type PrintedLine,
  printedLines,
  suggestionWords,
  suggestTies,
  type WordsPage,
} from '../suggest-ties.ts';

// Synthetic only: made-up people, labels and page lines as a T1 prints them.
let nextId = 0;
const fact = (fieldLabel: string, value: string, more: Partial<NameFact> = {}): NameFact => ({
  id: `f${++nextId}`,
  fieldLabel,
  extractedValue: value,
  editedValue: null,
  status: 'PENDING',
  box: null,
  ...more,
});
// a value's box on page 1 in the left column, at height y
const at = (boxY: number, boxX = 0.3, pageNumber = 1): FactBox => ({ pageNumber, boxX, boxY, boxWidth: 0.12, boxHeight: 0.015 });
// one printed line, its words sharing a line id
let nextLine = 0;
const printed = (text: string, top: number, left = 0.05, right = 0.48, pageNumber = 1): WordsPage => {
  const line = `l${++nextLine}`;
  const words = text.split(' ');
  const width = (right - left) / words.length;
  return { pageNumber, words: words.map((word, index) => ({ text: word, line, boxX: left + index * width, boxY: top, boxWidth: width * 0.9, boxHeight: 0.012 })) };
};
const pagesOf = (...lines: WordsPage[]): PrintedLine[] => printedLines(lines);
const TODAY = new Date('2026-11-19T00:00:00Z');
const read = (facts: NameFact[], lines: PrintedLine[] = []) => namesFromT1(facts, lines, TODAY);

// The first page of a made-up T1: the filer's part, then the spouse's under its own heading.
const PAGE_ONE_WORDS = [
  printed('Identification and other information', 0.1),
  printed('Enter your first name and initial', 0.13),
  printed('Your marital status on December 31, 2024: Married Living common-law', 0.3),
  printed('Information about your spouse or common-law partner (if you ticked box 1 or 2 above)', 0.36),
  printed('Enter their first name', 0.42),
];
const PAGE_ONE = pagesOf(...PAGE_ONE_WORDS);
const PEOPLE = [
  { id: 'maya', firstName: 'Maya', lastName: 'Lindqvist' },
  { id: 'erik', firstName: 'Erik', lastName: 'Sandoval' },
  { id: 'jo-1', firstName: 'Jo', lastName: 'Park' },
  { id: 'jo-2', firstName: 'Jo', lastName: 'Park' },
];
const tie = (over: Partial<ExistingTie>): ExistingTie => ({ id: 't1', status: 'SUGGESTED', kind: 'SPOUSE_OR_PARTNER', name: 'Erik Sandoval', personId: 'maya', relativeId: 'erik', sourceDocumentId: 'd1', ...over });

describe('whose name a T1 field holds comes from the T1’s own words (#1059)', () => {
  it('a bare "Enter their first name" is the spouse’s under the spouse’s heading, the filer’s own lines never', () => {
    const facts = [fact('Enter your first name and initial', 'Maya', { box: at(0.13) }), fact('First name', 'Maya', { box: at(0.16) }), fact('Enter their first name', 'Erik', { box: at(0.42) })];
    assert.deepEqual(read(facts, PAGE_ONE).map((one) => [one.name, one.kind]), [['Erik', 'SPOUSE_OR_PARTNER']]);
  });

  it('a label naming the spouse or a dependant decides by itself, English and French', () => {
    assert.deepEqual(read([fact('Your spouse’s or common-law partner’s information: Their first name', 'Erik')]).map((one) => one.name), ['Erik']);
    assert.deepEqual(read([fact('Spouse first name', 'Erik'), fact('Spouse last name', 'Sandoval')]).map((one) => one.name), ['Erik Sandoval']);
    assert.deepEqual(read([fact('Prénom de votre époux ou conjoint', 'Érik')]).map((one) => one.name), ['Érik']);
    const dependants = read([fact('Dependant’s first name', 'Astrid'), fact('Name of eligible dependant', 'Astrid'), fact('Dependant’s first name', 'Nils')]);
    assert.deepEqual(dependants.map((one) => [one.name, one.kind, one.factIds.length]), [['Astrid', 'OTHER', 2], ['Nils', 'OTHER', 1]]);
  });

  it('a dependant’s details under its heading give its last name and printed birth date, row by row', () => {
    const page = pagesOf(printed('Part A – Details of eligible dependants', 0.2, 0.05, 0.95, 3), printed('First name Last name Date of birth', 0.23, 0.05, 0.95, 3));
    const row = (y: number, first: string, last: string, born: string) => [
      fact('First name', first, { box: { ...at(y, 0.05, 3) } }),
      fact('Last name', last, { box: { ...at(y, 0.35, 3) } }),
      fact('Date of birth (YYYYMMDD)', born, { box: { ...at(y, 0.65, 3) } }),
    ];
    const found = read([...row(0.26, 'Astrid', 'Lindqvist', '20150312'), ...row(0.29, 'Nils', 'Lindqvist', '2018-07-04')], page);
    assert.deepEqual(found.map((one) => [one.name, one.kind, one.birthDate]), [['Astrid Lindqvist', 'OTHER', '2015-03-12'], ['Nils Lindqvist', 'OTHER', '2018-07-04']]);
  });

  it('NEGATIVE: no heading, a heading naming both, another part of the form, or the other column names no one', () => {
    assert.deepEqual(read([fact('Enter their first name', 'Erik', { box: at(0.42) })]), []);
    assert.deepEqual(read([fact('Enter their first name', 'Erik')], PAGE_ONE), []);
    const both = pagesOf(printed('Amounts for spouse or common-law partner and dependants', 0.1));
    assert.deepEqual(read([fact('First name', 'Erik', { box: at(0.14) })], both), []);
    const after = pagesOf(printed('Information about your spouse or common-law partner', 0.1), printed('Residence information', 0.3));
    assert.deepEqual(read([fact('First name', 'Maya', { box: at(0.34) })], after), []);
    const columns = pagesOf(printed('Information about your spouse or common-law partner', 0.1, 0.05, 0.48));
    assert.deepEqual(read([fact('First name', 'Maya', { box: at(0.14, 0.6) })], columns), []);
    // a label in the filer's own words is the filer's, even under the spouse's heading
    assert.deepEqual(read([fact('Your first name', 'Maya', { box: at(0.45) })], PAGE_ONE), []);
    // a masked word is never read, so a heading only it would make is no heading
    const masked = printed('Information about your spouse', 0.1);
    const hidden = { ...masked, words: masked.words.map((word) => (word.text === 'spouse' ? { ...word, hidden: true } : word)) };
    assert.deepEqual(read([fact('First name', 'Erik', { box: at(0.14) })], pagesOf(hidden)), []);
    assert.deepEqual(read([fact('First name', 'Erik', { box: at(0.14) })], pagesOf(masked)).map((one) => one.name), ['Erik']);
    // a heading on another page, or below the field, is not its heading
    assert.deepEqual(read([fact('First name', 'Erik', { box: at(0.42, 0.3, 2) })], PAGE_ONE), []);
    assert.deepEqual(read([fact('First name', 'Erik', { box: at(0.05) })], PAGE_ONE), []);
  });

  it('NEGATIVE: never a number, a rejected value, two spouses, an employer, or a date read day first', () => {
    assert.deepEqual(read([fact('First name', 'Maya'), fact('Name', 'Maya Lindqvist')]), []);
    assert.deepEqual(read([fact('Spouse first name', '046 454 286'), fact('Spouse first name', 'Erik', { status: 'REJECTED' })]), []);
    assert.deepEqual(read([fact('Spouse first name', 'Erik'), fact('Spouse first name', 'Henrik')]), []);
    assert.deepEqual(read([fact('Name of your spouse’s employer', 'Northwind Freight')]), []);
    assert.deepEqual(read([fact('Spouse first name', 'Erk', { status: 'EDITED', editedValue: 'Erik' })]).map((one) => one.name), ['Erik']);
    for (const born of ['12/03/2015', '046454286', '20151332', '20300101', '1850-01-01']) assert.equal(birthDateOf(born, TODAY), null, born);
    assert.equal(birthDateOf('2015/03/12', TODAY), '2015-03-12');
  });

  it('a line across two columns speaks for a field only through the words over its own column', () => {
    const summary = pagesOf(printed('Taxpayer Spouse', 0.1, 0.05, 0.95), printed('First name', 0.14, 0.05, 0.25));
    // the spouse column left empty: the filer's own name under "Taxpayer" is no one's
    assert.deepEqual(read([fact('First name', 'Maya', { box: at(0.14, 0.3) }), fact('Last name', 'Lindqvist', { box: at(0.17, 0.3) })], summary), []);
    // filled: the right column, under "Spouse", is the spouse's
    const both = read([fact('First name', 'Maya', { box: at(0.14, 0.3) }), fact('First name', 'Erik', { box: at(0.14, 0.7) })], summary);
    assert.deepEqual(both.map((one) => [one.name, one.kind]), [['Erik', 'SPOUSE_OR_PARTNER']]);
  });

  it('two part headings a wide gap apart on one line each speak only over their own column', () => {
    const twoHeadings: WordsPage = {
      pageNumber: 1,
      words: [...printed('Client information', 0.1, 0.05, 0.3).words, ...printed('Spouse information', 0.1, 0.55, 0.8).words].map((word) => ({ ...word, line: 'side-by-side' })),
    };
    const page = pagesOf(twoHeadings, printed('First name', 0.14, 0.05, 0.25));
    assert.deepEqual(read([fact('First name', 'Maya', { box: at(0.14, 0.06) })], page), []);
    const both = read([fact('First name', 'Maya', { box: at(0.14, 0.06) }), fact('First name', 'Erik', { box: at(0.14, 0.6) })], page);
    assert.deepEqual(both.map((one) => [one.name, one.kind]), [['Erik', 'SPOUSE_OR_PARTNER']]);
  });

  it('only pages whose headings decide a field are read, never for a label that already says whose', () => {
    const facts = [fact('Enter their first name', 'Erik', { box: at(0.42) }), fact('Spouse first name', 'Erik', { box: at(0.4, 0.3, 2) }), fact('Enter your first name', 'Maya', { box: at(0.1, 0.3, 4) }), fact('First name', 'Astrid', { box: at(0.1, 0.3, 3) })];
    assert.deepEqual(pagesToRead(facts), [1, 3]);
  });
});

describe('which ties a T1 suggests (#1059)', () => {
  const names = [{ name: 'Erik Sandoval', kind: 'SPOUSE_OR_PARTNER' as const, birthDate: null, factIds: ['f'] }];

  it('links the one person with the same folded name, and otherwise carries the name alone', () => {
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [] }), [
      { name: 'Erik Sandoval', kind: 'SPOUSE_OR_PARTNER', birthDate: null, personId: 'maya', relativeId: 'erik', sourceDocumentId: 'd1', factIds: ['f'] },
    ]);
    assert.equal(onePersonNamed('JO  PARK', PEOPLE, 'maya'), null);
    assert.equal(onePersonNamed('Maya Lindqvist', PEOPLE, 'maya'), null);
    assert.equal(suggestTies({ documentId: 'd1', holderId: 'maya', names: [{ name: 'Henrik', kind: 'OTHER', birthDate: '2015-03-12', factIds: [] }], people: PEOPLE, ties: [] })[0].relativeId, null);
  });

  it('NEGATIVE: never again for the same document, whatever became of it, nor beside a standing tie', () => {
    for (const status of ['SUGGESTED', 'CONFIRMED', 'UNDONE'] as const) assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [tie({ status, relativeId: null })] }), []);
    assert.deepEqual(suggestTies({ documentId: 'd2', holderId: 'maya', names, people: PEOPLE, ties: [tie({ status: 'CONFIRMED', personId: 'erik', relativeId: 'maya' })] }), []);
    // Not right on this document's spouse stays answered even when the name is read again differently
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [tie({ status: 'UNDONE', name: 'Erk', relativeId: null })] }), []);
    // an undone tie from another document does not stop a new suggestion
    assert.equal(suggestTies({ documentId: 'd2', holderId: 'maya', names, people: PEOPLE, ties: [tie({ status: 'UNDONE' })] }).length, 1);
    // a dependant answered Not right does not stop another dependant of the same document
    const dependant = { name: 'Astrid', kind: 'OTHER' as const, birthDate: null, factIds: [] };
    const nils = { ...dependant, name: 'Nils' };
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names: [dependant, nils], people: PEOPLE, ties: [tie({ status: 'UNDONE', kind: 'OTHER', name: 'Astrid', relativeId: null })] }).map((one) => one.name), ['Nils']);
  });

  it('NEGATIVE: never the filer’s own name, and nothing when the filer’s name can’t be compared', () => {
    const own = [{ name: 'MAYA  lindqvist', kind: 'OTHER' as const, birthDate: null, factIds: [] }, { name: 'Maya Lindqvist', kind: 'SPOUSE_OR_PARTNER' as const, birthDate: null, factIds: [] }];
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names: own, people: PEOPLE, ties: [] }), []);
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE.filter((person) => person.id !== 'maya'), ties: [] }), []);
  });

  it('NEGATIVE: never the filer however a T1 spells them: an initial, surname first, first name only, a double surname', () => {
    // one header line printing both parts, read as the spouse's over the filer's own column too
    const client = pagesOf(printed('Client information Spouse information', 0.1, 0.05, 0.95), printed('First name', 0.14, 0.05, 0.25), printed('Last name', 0.17, 0.05, 0.25));
    const left = (boxY: number) => ({ box: at(boxY, 0.06) });
    const suggested = (facts: NameFact[], lines: PrintedLine[]) =>
      suggestTies({ documentId: 'd1', holderId: 'maya', names: read(facts, lines), people: PEOPLE, ties: [] }).map((one) => [one.name, one.kind]);
    for (const facts of [
      [fact('First name', 'Maya E', left(0.14)), fact('Last name', 'Lindqvist', left(0.17))],
      [fact('Name', 'Lindqvist, Maya', left(0.14))],
      [fact('First name', 'Maya', left(0.14))],
      [fact('First name', 'Maya', left(0.14)), fact('Last name', 'Lindqvist-Berg', left(0.17))],
      [fact('Name', 'MÁYA LINDQVIST', left(0.14))],
    ]) {
      assert.equal(read(facts, client).length, 1);
      assert.deepEqual(suggested(facts, client), []);
    }
    const care = pagesOf(printed('Child care expenses', 0.1, 0.05, 0.95), printed('Name', 0.14, 0.05, 0.25));
    assert.deepEqual(suggested([fact('Name', 'Maya E Lindqvist', { box: at(0.14) })], care), []);
    // a spouse with another first name, and a child sharing the surname, are still suggested
    assert.deepEqual(suggested([fact('First name', 'Erik', left(0.14)), fact('Last name', 'Lindqvist', left(0.17))], client), [['Erik Lindqvist', 'SPOUSE_OR_PARTNER']]);
    assert.deepEqual(suggested([fact('Name', 'Noah Lindqvist', { box: at(0.14) })], care), [['Noah Lindqvist', 'OTHER']]);
    assert.deepEqual(suggested([fact('Name', 'Noah', { box: at(0.14) })], care), [['Noah', 'OTHER']]);
    // the same first name with another last name is someone else
    assert.deepEqual(suggested([fact('First name', 'Maya', left(0.14)), fact('Last name', 'Sandoval', left(0.17))], client), [['Maya Sandoval', 'SPOUSE_OR_PARTNER']]);
  });

  it('NEGATIVE: never the filer by the name this T1 prints for them, when their client record is spelled otherwise', () => {
    const facts = [fact('Enter your first name and initial', 'Marja L'), fact('Enter your last name', 'Lindqvist-Berg'), fact('Spouse first name', 'Marja'), fact('Spouse last name', 'Lindqvist-Berg')];
    const names = read(facts);
    assert.deepEqual(names.map((one) => one.name), ['Marja Lindqvist-Berg']);
    const filerNames = filerNamesFromT1(facts, [], TODAY);
    assert.deepEqual(filerNames, [{ firstName: 'Marja L', lastName: 'Lindqvist-Berg' }]);
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [], filerNames }), []);
    // the client record alone would not have stopped it
    assert.equal(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [] }).length, 1);
    // a whole printed name is compared part by part; a spouse with another first name still comes
    const whole = [{ firstName: '', lastName: 'Lindqvist-Berg, Marja' }];
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names, people: PEOPLE, ties: [], filerNames: whole }), []);
    const erik = [{ name: 'Erik Lindqvist-Berg', kind: 'SPOUSE_OR_PARTNER' as const, birthDate: null, factIds: [] }];
    assert.equal(suggestTies({ documentId: 'd1', holderId: 'maya', names: erik, people: PEOPLE, ties: [], filerNames: [...filerNames, ...whole] }).length, 1);
    // a name of initials only can't be compared, and a filer's record of initials only compares nothing
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names: [{ ...erik[0], name: 'E L' }], people: PEOPLE, ties: [] }), []);
    assert.deepEqual(suggestTies({ documentId: 'd1', holderId: 'maya', names: erik, people: [{ id: 'maya', firstName: 'M', lastName: 'L' }], ties: [] }), []);
  });

  it('NEGATIVE: a dependant answered Not right stays answered when its fields are read again, or one letter away', () => {
    const undone = tie({ status: 'UNDONE', kind: 'OTHER', name: 'Astrid', relativeId: null, factIds: ['f-astrid'] });
    const again = (name: string, factIds: string[]) => suggestTies({ documentId: 'd1', holderId: 'maya', names: [{ name, kind: 'OTHER', birthDate: null, factIds }], people: PEOPLE, ties: [undone] });
    assert.deepEqual(again('Astrld', []), []);
    assert.deepEqual(again('Astri', []), []);
    assert.deepEqual(again('Ingrid', ['f-astrid']), []);
    // another child of the same document, two letters or more away and from other fields, still comes
    assert.deepEqual(again('Ava', ['f-ava']).map((one) => one.name), ['Ava']);
    assert.deepEqual(again('Astor', []).map((one) => one.name), ['Astor']);
    assert.deepEqual(again('Astra', []).map((one) => one.name), ['Astra']);
    // one letter away is only for an answered Not right: a standing suggestion keeps its own name
    const standing = suggestTies({ documentId: 'd1', holderId: 'maya', names: [{ name: 'Nils', kind: 'OTHER', birthDate: null, factIds: [] }], people: PEOPLE, ties: [tie({ kind: 'OTHER', name: 'Nila', relativeId: null })] });
    assert.deepEqual(standing.map((one) => one.name), ['Nils']);
  });

  it('a new person carries the name only, and the row says where it came from', () => {
    assert.deepEqual(personNameOf('Erik'), { firstName: 'Erik', lastName: '' });
    assert.deepEqual(personNameOf('Anna Maria Sandoval'), { firstName: 'Anna Maria', lastName: 'Sandoval' });
    assert.deepEqual(suggestionWords({ name: 'Erik', kind: 'SPOUSE_OR_PARTNER' }, '2024 T1.pdf'), { who: 'Erik, spouse or partner', from: 'Suggested from 2024 T1.pdf' });
    assert.deepEqual(suggestionWords({ name: 'Astrid', kind: 'OTHER', birthDate: '2015-03-12' }, null), { who: 'Astrid, dependant, born March 12, 2015', from: 'Suggested from a document' });
  });
});

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const T1: SuggestDocument = { id: 'd1', personId: 'maya', status: 'READY', documentFamily: 'T1' };
const suggestFakes = (over: Partial<SuggestTiesDependencies> & { document?: SuggestDocument; facts?: NameFact[] } = {}) => {
  const made: NewTie[] = [];
  const dependencies: SuggestTiesDependencies = {
    readDocument: async () => over.document ?? T1,
    listLabelledFacts: async () => over.facts ?? [fact('Spouse first name', 'Henrik')],
    readPageWords: async () => [],
    listPeople: async () => PEOPLE,
    listTies: async () => [],
    createTie: async (one) => void made.push(one),
    ...over,
  };
  return { dependencies, made };
};

describe('a read T1 with its person suggests its ties (#1059)', () => {
  it('makes a SUGGESTED tie when the T1 is read and has its person', async () => {
    const { dependencies, made } = suggestFakes();
    assert.deepEqual(await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, dependencies), { outcome: 'suggested', count: 1 });
    assert.deepEqual(made.map(({ factIds, ...rest }) => [rest, factIds.length]), [[{ name: 'Henrik', kind: 'SPOUSE_OR_PARTNER', birthDate: null, personId: 'maya', relativeId: null, sourceDocumentId: 'd1' }, 1]]);
  });

  it('reads only the pages whose headings decide a field, and a page it can’t read suggests nothing', async () => {
    const asked: number[][] = [];
    const facts = [fact('Enter their first name', 'Erik', { box: at(0.42) })];
    const { dependencies, made } = suggestFakes({ facts, readPageWords: async (_id, pages) => (asked.push([...pages]), [...PAGE_ONE_WORDS]) });
    assert.equal((await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, dependencies)).count, 1);
    assert.deepEqual([asked, made.map((one) => one.name)], [[[1]], ['Erik']]);
    const unread = suggestFakes({ facts, readPageWords: async () => undefined });
    assert.deepEqual(await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, unread.dependencies), { outcome: 'skip', count: 0 });
    const labelled = suggestFakes({ readPageWords: async () => assert.fail('a label that names the spouse needs no page') });
    assert.equal((await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, labelled.dependencies)).count, 1);
  });

  it('NEGATIVE: the filer’s own name under a line naming a child is never their dependant', async () => {
    const care = [printed('Child care expenses', 0.1, 0.05, 0.95), printed('Name', 0.14, 0.05, 0.25)];
    const { dependencies, made } = suggestFakes({ facts: [fact('Name', 'Maya Lindqvist', { box: at(0.14) })], readPageWords: async () => care });
    assert.deepEqual(await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, dependencies), { outcome: 'skip', count: 0 });
    assert.equal(made.length, 0);
  });

  it('NEGATIVE: the filer by the name the T1 prints for them is never their spouse, the record spelled otherwise', async () => {
    const own = [fact('Enter your first name and initial', 'Marja L'), fact('Enter your last name', 'Lindqvist-Berg')];
    const { dependencies, made } = suggestFakes({ facts: [...own, fact('Spouse first name', 'Marja'), fact('Spouse last name', 'Lindqvist-Berg')] });
    assert.deepEqual(await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, dependencies), { outcome: 'skip', count: 0 });
    assert.equal(made.length, 0);
    const spouse = suggestFakes({ facts: [...own, fact('Spouse first name', 'Erik'), fact('Spouse last name', 'Lindqvist-Berg')] });
    assert.equal((await runSuggestTies({ documentId: 'd1', updatedFields: ['status'] }, spouse.dependencies)).count, 1);
  });

  it('a suggestion keeps the ids of the values its name came from, and reads them back', () => {
    const store = source('family-ties/twenty-tie-dependencies.ts');
    assert.match(store, /sourceDocumentId: true, sourceFactIds: true/);
    assert.match(store, /sourceFactIds: tie\.factIds/);
  });

  it('NEGATIVE: not for another family, a document still reading, one with no person, or another field', async () => {
    for (const document of [{ ...T1, documentFamily: 'NOA' }, { ...T1, status: 'READING' }, { ...T1, personId: null }]) {
      const { dependencies, made } = suggestFakes({ document });
      assert.equal((await runSuggestTies({ documentId: 'd1', updatedFields: ['personId'] }, dependencies)).outcome, 'skip');
      assert.equal(made.length, 0);
    }
    const { dependencies, made } = suggestFakes();
    await runSuggestTies({ documentId: 'd1', updatedFields: ['name'] }, dependencies);
    assert.equal(made.length, 0);
  });
});

const tieFakes = (start: TieNode | undefined) => {
  const writes: { kind: string; value: unknown }[] = [];
  let current = start;
  const dependencies: TieRequestDependencies = {
    readTie: async () => current,
    createPerson: async (name) => {
      writes.push({ kind: 'person', value: name });
      return 'new-person';
    },
    setRelative: async (_tieId, relativeId) => {
      writes.push({ kind: 'relative', value: relativeId });
      if (current !== undefined) current = { ...current, relativeId };
      return true;
    },
    writeTie: async (_tieId, update) => {
      writes.push({ kind: 'tie', value: update });
      return true;
    },
    now: () => '2026-11-19T20:00:00.000Z',
  };
  return { dependencies, writes };
};
const SUGGESTED: TieNode = { id: 't1', status: 'SUGGESTED', kind: 'SPOUSE_OR_PARTNER', name: 'Henrik Berg', birthDate: null, personId: 'maya', relativeId: null };

describe('Confirm and Not right on a suggested tie (#1059)', () => {
  it('Confirm with no person makes the person from the name only, on that click, then confirms', async () => {
    const { dependencies, writes } = tieFakes(SUGGESTED);
    assert.deepEqual(await handleTieRequest({ body: { tieId: 't1', action: 'confirm' }, actorId: 'member-1', dependencies }), { ok: true, status: 'CONFIRMED', relativeId: 'new-person', createdPerson: true });
    assert.deepEqual(writes, [
      { kind: 'person', value: { firstName: 'Henrik', lastName: 'Berg', dateOfBirth: null } },
      { kind: 'relative', value: 'new-person' },
      { kind: 'tie', value: { status: 'CONFIRMED', confirmedAt: '2026-11-19T20:00:00.000Z', confirmedById: 'member-1' } },
    ]);
  });

  it('Confirm makes a dependant with the birth date its T1 printed, and nothing else', async () => {
    const { dependencies, writes } = tieFakes({ ...SUGGESTED, kind: 'OTHER', name: 'Astrid', birthDate: '2015-03-12' });
    assert.equal((await handleTieRequest({ body: { tieId: 't1', action: 'confirm' }, actorId: 'member-1', dependencies })).ok, true);
    assert.deepEqual(writes[0], { kind: 'person', value: { firstName: 'Astrid', lastName: '', dateOfBirth: '2015-03-12' } });
  });

  it('Confirm with a linked person makes no one', async () => {
    const { dependencies, writes } = tieFakes({ ...SUGGESTED, relativeId: 'erik' });
    assert.equal((await handleTieRequest({ body: { tieId: 't1', action: 'confirm' }, actorId: 'member-1', dependencies })).ok, true);
    assert.deepEqual(writes.map((write) => write.kind), ['tie']);
  });

  it('Not right undoes the suggestion with its reason and makes no one', async () => {
    const { dependencies, writes } = tieFakes(SUGGESTED);
    assert.equal((await handleTieRequest({ body: { tieId: 't1', action: 'not_right' }, actorId: 'member-1', dependencies })).ok, true);
    assert.deepEqual(writes, [{ kind: 'tie', value: { status: 'UNDONE', undoneAt: '2026-11-19T20:00:00.000Z', undoneReason: NOT_RIGHT_REASON } }]);
  });

  it('NEGATIVE: no member, a bad body, a gone tie or an answered one writes nothing', async () => {
    const cases: [TieNode | undefined, unknown, string | null, string][] = [
      [SUGGESTED, { tieId: 't1', action: 'confirm' }, null, 'no_member'],
      [SUGGESTED, { tieId: 't1', action: 'delete' }, 'member-1', 'bad_request'],
      [undefined, { tieId: 't1', action: 'confirm' }, 'member-1', 'tie_missing'],
      [{ ...SUGGESTED, status: 'CONFIRMED' }, { tieId: 't1', action: 'confirm' }, 'member-1', 'not_suggested'],
      [{ ...SUGGESTED, status: 'UNDONE' }, { tieId: 't1', action: 'not_right' }, 'member-1', 'not_suggested'],
      [{ ...SUGGESTED, personId: null }, { tieId: 't1', action: 'confirm' }, 'member-1', 'person_missing'],
      [{ ...SUGGESTED, name: ' ' }, { tieId: 't1', action: 'confirm' }, 'member-1', 'name_missing'],
    ];
    for (const [start, body, actorId, code] of cases) {
      const { dependencies, writes } = tieFakes(start);
      assert.deepEqual(await handleTieRequest({ body, actorId, dependencies }), { ok: false, code });
      assert.deepEqual(writes, [], code);
    }
  });
});

describe('the suggestions never touch a SIN, and the screen only reads ties (#1059)', () => {
  it('no SIN, fingerprint or sin-gate anywhere in the change but the stored-file read of the masked words', () => {
    for (const path of ['family-ties/suggest-ties.ts', 'family-ties/run-suggest-ties.ts', 'family-ties/handle-tie-request.ts', 'family-ties/twenty-tie-dependencies.ts', 'components/family-suggestions.tsx']) {
      const text = source(path).replace("import { readStoredFile } from '../sin-gate/gate.ts';", '');
      assert.doesNotMatch(text, /sinFingerprint|socialInsurance|sin-gate|sin-fingerprint|\bsin:/i, path);
    }
  });

  it('a field whose label speaks of a SIN is never read, whatever its heading says', () => {
    for (const label of ['Enter their SIN', 'Spouse’s social insurance number (name on card)', 'NAS du conjoint', 'Their SIN and first name']) {
      assert.deepEqual(read([fact(label, 'Erik', { box: at(0.42) })], PAGE_ONE), [], label);
    }
  });

  it('the screen answers through the route only, from the kit, with no raw control', () => {
    const screen = source('components/family-suggestions.tsx');
    assert.doesNotMatch(screen, /mutation|<(button|input|select|textarea)[\s>]|#[0-9a-fA-F]{3,8}\b|rgba?\(|variant="(ghost|link|soft)"/);
    assert.match(screen, /post\('\/s\/family-tie', \{ tieId, action \}\)/);
    assert.match(screen, /disabled=\{working !== null\}/);
  });

  it('says once that a tagged name has no client yet, and puts a refusal where it can wrap', () => {
    const screen = source('components/family-suggestions.tsx');
    assert.equal(screen.match(/Confirm adds them as a new person/g)?.length, 1);
    assert.doesNotMatch(screen.slice(screen.indexOf('<li ')), /Confirm adds them/);
    assert.match(screen, /<KitTag color="gray">New person<\/KitTag>/);
    assert.match(screen, /title="Your answer wasn’t saved" description=\{refusal\}/);
    const family = source('components/person-family.front-component.tsx');
    assert.ok(family.indexOf('<FamilySuggestions') < family.indexOf('familyIntroWords(card)'), 'suggestions above the intro line');
  });
});
