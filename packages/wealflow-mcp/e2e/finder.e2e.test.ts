// #1323: the one client finder every tool uses (src/finder.ts). Made-up names only; the records sit in memory and
// are read through the same ilike rule the CRM applies (memoryNameSource), so each read here is a read the CRM gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  READ_LIMIT, SHOWN_LIMIT, askedWords, chosenClient, clientQuery, companiesFilter, fits, memoryNameSource, peopleFilter, searchClients, strictPatterns,
  wordsQuery, type Candidate, type NameSource,
} from '../src/finder.ts';
import type { RawRecord } from '../src/crm.ts';
import { findOneClient, howManyMatch, MORE_MATCH, openClient, pickMessage, summaryOf, type ClientSource } from '../src/pages-data/client.ts';
import { clientDocuments, lookUpClient, type ListSource } from '../src/lists.ts';
import { answerClientValues, type ValueSource } from '../src/client-values.ts';

const id = (n: number): string => `${String(n).padStart(8, '0')}-beef-4bad-8ace-facefeedbead`;
const person = (n: number, firstName: string, lastName: string): RawRecord => ({ id: id(n), name: { firstName, lastName } });
const company = (n: number, name: string): RawRecord => ({ id: id(n), name });

const PEOPLE = [
  person(1, 'Wei', 'Chen'),
  person(2, 'Lin', 'Chen'),
  person(3, 'Weiming', 'Chen'),
  person(4, 'Hélène', 'Côté-Roy'),
  person(5, 'Helene', 'Cote'),
  person(6, 'Avery', 'Example'),
];
const COMPANIES = [
  company(101, 'Chen Holdings Ltd'),
  company(102, 'Quillfern Brook Holdings Inc.'),
  company(103, 'Cédar Ventures Limited'),
];

// Every read the finder makes, as patterns, so a test can say which read found a name.
const recorded = (people: readonly RawRecord[] = PEOPLE, companies: readonly RawRecord[] = COMPANIES) => {
  const inner = memoryNameSource(() => people, () => companies);
  const reads: Array<{ kind: 'people' | 'companies'; words: string[][] }> = [];
  const source: NameSource = {
    findPeople: (words, limit) => { reads.push({ kind: 'people', words: words.map((one) => [...one]) }); return inner.findPeople(words, limit); },
    findCompanies: (words, limit) => { reads.push({ kind: 'companies', words: words.map((one) => [...one]) }); return inner.findCompanies(words, limit); },
  };
  return { source, reads };
};

const names = (candidates: readonly Candidate[]): string[] => candidates.map(({ kind, record }) => {
  if (kind === 'company') return String(record.name);
  const name = record.name as RawRecord;
  return `${String(name.firstName)} ${String(name.lastName)}`;
});
const found = async (asked: string, source: NameSource = recorded().source): Promise<string[]> => names((await searchClients(source, asked)).matches);

test('the words of a name: punctuation is a gap, titles go, company endings go for companies only, at most five words', () => {
  assert.deepEqual(clientQuery('Dr. Wei Chen.', 'person').typed, ['Wei', 'Chen']);
  assert.deepEqual(clientQuery('Mrs Chen', 'person').typed, ['Chen']);
  assert.deepEqual(clientQuery('Chen Holdings Ltd.', 'company').typed, ['Chen', 'Holdings']);
  assert.deepEqual(clientQuery('quillfern brook holdings, limited', 'company').typed, ['quillfern', 'brook', 'holdings']);
  // #1332 review: a person's search keeps the endings, so "Wei Co" is not Wei Chen
  assert.deepEqual(clientQuery('Wei Co', 'person').typed, ['Wei', 'Co']);
  assert.deepEqual(clientQuery('Lin Inc.', 'person').typed, ['Lin', 'Inc']);
  assert.deepEqual(clientQuery('C\u00f4t\u00e9-Roy, H\u00e9l\u00e8ne', 'person').folded, ['cote', 'roy', 'helene']);
  // only a title or only an ending: kept, so the advisor's words still search
  assert.deepEqual(clientQuery('Ltd', 'company').typed, ['Ltd']);
  assert.deepEqual(clientQuery('Dr.', 'person').typed, ['Dr']);
  assert.equal(clientQuery('a b c d e f g', 'person').typed.length, 5);
  assert.deepEqual(clientQuery('  .,;  ', 'company').typed, []);
});

test('company endings never widen a person search: "Wei Co" and "Lin Inc" find no person', async () => {
  assert.deepEqual(await found('Wei Co'), []);
  assert.deepEqual(await found('Lin Inc'), []);
  const coPerson = recorded([person(1, 'Wei', 'Chen'), person(2, 'Wei', 'Co')], []).source;
  assert.deepEqual(await found('Wei Co', coPerson), ['Wei Co']);
});

test('a name as said: trailing full stop, titles, Last-First order, any case', async () => {
  for (const asked of ['Wei Chen', 'wei chen.', 'Mr. Wei Chen', 'Chen, Wei', 'CHEN WEI']) {
    const matches = await found(asked);
    assert.ok(matches.includes('Wei Chen'), asked);
    assert.ok(!matches.includes('Lin Chen'), asked);
  }
  assert.deepEqual(await found('Lin Chen'), ['Lin Chen']);
});

test('accents both ways: typed without them finds a stored accent, typed with them finds a plain name', async () => {
  const plain = recorded();
  assert.deepEqual(await found('helene cote-roy', plain.source), ['Hélène Côté-Roy']);
  // the strict read (as typed) cannot match the stored accent; the accent read (vowels open) does
  assert.ok(plain.reads.some((read) => read.kind === 'people' && read.words.some((patterns) => patterns.includes('%h_l_n_%'))));
  assert.deepEqual(await found('Hélène Côté'), ['Hélène Côté-Roy', 'Helene Cote']);
  assert.deepEqual(await found('cedar ventures'), ['Cédar Ventures Limited']);
});

test('hyphens: a double name is found by either part, joined or apart', async () => {
  for (const asked of ['Helene Cote-Roy', 'Helene Cote Roy', 'Roy, Helene', 'Côté-Roy']) {
    assert.ok((await found(asked)).includes('Hélène Côté-Roy'), asked);
  }
});

test('Ltd, Limited and Inc are the same; a company name is found with or without its ending', async () => {
  for (const asked of ['Chen Holdings Ltd', 'Chen Holdings Limited', 'chen holdings inc.', 'Chen Holdings']) {
    assert.ok((await found(asked)).includes('Chen Holdings Ltd'), asked);
  }
  assert.deepEqual(await found('Quillfern Brook Holdings Limited'), ['Quillfern Brook Holdings Inc.']);
  assert.deepEqual(await found('quillfern brook holdings ltd'), ['Quillfern Brook Holdings Inc.']);
});

test('people and companies are both searched; people come first', async () => {
  assert.deepEqual(await found('Chen'), ['Wei Chen', 'Lin Chen', 'Weiming Chen', 'Chen Holdings Ltd']);
});

const chosen = async (asked: string, source: NameSource = recorded().source): Promise<string | null> => {
  const one = chosenClient(await searchClients(source, asked));
  return one === null ? null : names([one])[0];
};

test('several fit: one whole-name winner is picked, otherwise the advisor picks', async () => {
  const { matches } = await searchClients(recorded().source, 'Wei Chen');
  assert.deepEqual(names(matches), ['Wei Chen', 'Weiming Chen']);
  assert.equal(await chosen('Mr. Chen, Wei.'), 'Wei Chen');
  assert.equal(await chosen('Chen'), null, 'four Chens and none is just "Chen": no guess');
  const twins = recorded([person(1, 'Sam', 'Example'), person(2, 'Sam', 'Example')], []).source;
  assert.equal(await chosen('Sam Example', twins), null, 'two of the same name: the advisor picks');
});

test('#1332 review: no winner when a read stopped at its limit; a second Wei Chen may be past it', async () => {
  const many = [person(1, 'Wei', 'Chen'), ...Array.from({ length: READ_LIMIT + 5 }, (_, index) => person(100 + index, `Weiming${index}`, 'Chen')), person(999, 'Wei', 'Chen')];
  const search = await searchClients(recorded(many, []).source, 'Wei Chen');
  assert.equal(search.more, true);
  assert.equal(names(search.matches).filter((name) => name === 'Wei Chen').length, 1, 'the read saw one Wei Chen only');
  assert.equal(chosenClient(search), null);
});

test('#1332 review: one match opens only when every word is a whole word of its name', async () => {
  const weiming = recorded([person(1, 'Weiming', 'Chen')], []).source;
  assert.equal(await chosen('Wei Chen', weiming), null, '"Wei Chen" never opens Weiming Chen on its own');
  assert.equal(await chosen('Chen', weiming), 'Weiming Chen', 'a whole word opens the only match');
  assert.equal(await chosen('weiming chen.', weiming), 'Weiming Chen');
  assert.equal(await chosen('Quillfern Brook Holdings Limited'), 'Quillfern Brook Holdings Inc.');
  assert.equal(await chosen('Quillfern Brook'), 'Quillfern Brook Holdings Inc.');
  assert.equal(await chosen('Quillfer'), null, 'part of a word: asked about');
});

test('nothing matches: the closest names, best first, at most three; a far name gets none', async () => {
  const slip = await searchClients(recorded().source, 'Wie Chen');
  assert.deepEqual(slip.matches, []);
  // "Weiming" starts like "Wei": both one slip away, in the order read
  assert.deepEqual(names(slip.suggestions), ['Wei Chen', 'Weiming Chen']);
  const typo = await searchClients(recorded().source, 'Avory Exampel');
  assert.deepEqual(names(typo.suggestions), ['Avery Example']);
  const far = await searchClients(recorded().source, 'Jordan Smith');
  assert.deepEqual([far.matches, far.suggestions], [[], []]);
});

test('a read at its limit says there may be more', async () => {
  const many = Array.from({ length: READ_LIMIT + 5 }, (_, index) => person(1000 + index, 'Sam', 'Example'));
  const search = await searchClients(recorded(many, []).source, 'Sam');
  assert.equal(search.more, true);
  assert.equal(search.matches.length, READ_LIMIT);
  assert.equal((await searchClients(recorded().source, 'Chen')).more, false);
  // typed with accents, stored without: the strict read (accents taken off) finds them and so knows there are more
  const plain = Array.from({ length: READ_LIMIT + 5 }, (_, index) => person(2000 + index, 'Helene', 'Cote'));
  assert.equal((await searchClients(recorded(plain, []).source, 'H\u00e9l\u00e8ne')).more, true);
  const companies = Array.from({ length: READ_LIMIT + 5 }, (_, index) => company(4000 + index, `Maple ${index} Ltd`));
  assert.equal((await searchClients(recorded([], companies).source, 'Maple')).more, true, 'the company read says so too');
});

test('the strict reads: people as typed and with accents taken off, companies by their own words', async () => {
  const accented = recorded();
  await searchClients(accented.source, 'H\u00e9l\u00e8ne');
  assert.deepEqual(accented.reads[0], { kind: 'people', words: [['%H\u00e9l\u00e8ne%', '%helene%']] });
  const maple = recorded();
  await searchClients(maple.source, 'maple Ltd');
  assert.ok(maple.reads.some((read) => read.kind === 'companies' && JSON.stringify(read.words) === JSON.stringify([['%maple%']])), 'a strict company read without the ending');
});

test('the pick list shows ten names at most, says there are more, and carries no values', async () => {
  const sams = Array.from({ length: 14 }, (_, index) => person(3000 + index, 'Sam', `Example${index}`));
  const source = { ...memoryNameSource(() => sams, () => []), person: async () => undefined, company: async () => undefined } as unknown as ClientSource;
  const found = await findOneClient(source, 'Sam');
  assert.equal(found.found, 'pick');
  assert.ok(found.found === 'pick' && found.matches.length === 10 && found.more);
  assert.deepEqual(found.found === 'pick' ? Object.keys(found.matches[0]).sort() : [], ['id', 'kind', 'name', 'note']);
});

test('a failed read is the answer, people first; nothing is guessed', async () => {
  const down: NameSource = {
    findPeople: async () => { throw new Error('people down'); },
    findCompanies: async () => { throw new Error('companies down'); },
  };
  await assert.rejects(searchClients(down, 'Wei Chen'), /people down/);
  const half: NameSource = { ...memoryNameSource(() => PEOPLE, () => COMPANIES), findCompanies: async () => { throw new Error('companies down'); } };
  await assert.rejects(searchClients(half, 'Wei Chen'), /companies down/);
});

test('the CRM request shape: one or() per word, every pattern on first and last name, or on the company name', () => {
  const query = clientQuery('Wei Chen', 'person');
  assert.equal(peopleFilter([['%Wei%', '%wei%'], ['%Chen%']]),
    'and(or(name.firstName[ilike]:"%Wei%",name.lastName[ilike]:"%Wei%",name.firstName[ilike]:"%wei%",name.lastName[ilike]:"%wei%"),or(name.firstName[ilike]:"%Chen%",name.lastName[ilike]:"%Chen%"))');
  assert.equal(companiesFilter([['%Chen%']]), 'and(or(name[ilike]:"%Chen%"))');
  // only letters, digits, % and _ reach the filter: no quote, bracket or comma from what the advisor typed
  const odd = clientQuery('Wei") , or(name[ilike]:"%', 'company');
  assert.ok([...odd.typed, ...odd.folded, ...query.typed].every((word) => /^[\p{L}\p{N}]+$/u.test(word)));
});

const sourceOf = (people: readonly RawRecord[], companies: readonly RawRecord[] = []): ClientSource => ({
  ...memoryNameSource(() => people, () => companies),
  person: async (wanted: string) => people.find((record) => record.id === wanted),
  company: async (wanted: string) => companies.find((record) => record.id === wanted),
}) as unknown as ClientSource;

test('#1332 review: findOneClient opens the winner, asks about a partial match, and lists past a cut read', async () => {
  const winner = await findOneClient(sourceOf(PEOPLE), 'Wei Chen');
  assert.ok(winner.found === 'one' && winner.record.id === id(1), 'Wei Chen opens though Weiming Chen fits too');
  const partial = await findOneClient(sourceOf([person(3, 'Weiming', 'Chen')]), 'Wei Chen');
  assert.ok(partial.found === 'pick' && partial.partial && partial.matches.length === 1);
  const many = [person(1, 'Wei', 'Chen'), ...Array.from({ length: READ_LIMIT + 5 }, (_, index) => person(100 + index, `Weiming${index}`, 'Chen')), person(999, 'Wei', 'Chen')];
  const cut = await findOneClient(sourceOf(many), 'Wei Chen');
  assert.ok(cut.found === 'pick' && cut.more && !cut.partial, 'a cut read: the advisor picks');
  // the client page asks about the partial match by name, with the one row to open
  const page = await openClient(sourceOf([person(3, 'Weiming', 'Chen')]), 'Wei Chen');
  assert.ok(page.view === 'pick' && page.matches.length === 1);
  assert.match(summaryOf(page), /^Did you mean Weiming Chen\? Only part of that name matches, so nothing was opened/);
});

test('#1332 review: two clients with the same name and place differ by the start of their id, never a value', async () => {
  const twins = [{ ...person(1, 'Wei', 'Chen'), city: 'Burnaby' }, { ...person(2, 'Wei', 'Chen'), city: 'Burnaby' }, { ...person(3, 'Wei', 'Chen'), city: 'Calgary' }];
  const found = await findOneClient(sourceOf(twins), 'Wei Chen');
  assert.ok(found.found === 'pick');
  assert.deepEqual(found.matches.map((match) => match.note), [`Person · Burnaby · id ${id(1).slice(0, 8)}`, `Person · Burnaby · id ${id(2).slice(0, 8)}`, 'Person · Calgary']);
});

// #1332 after #1331: the documents list (lists.ts) and the values answer (client-values.ts) say what the finder knows.
// No document, fact or value is read before one client is known.
const nothingRead = (): never => { throw new Error('nothing is read before one client is known'); };
const unread = (clients: ClientSource): ClientSource => ({ ...clients, documents: nothingRead, facts: nothingRead, waitingCount: nothingRead });
const listSourceOf = (clients: ClientSource): ListSource => ({
  clients: unread(clients), documents: nothingRead, everyone: nothingRead, names: nothingRead, now: () => new Date(2026, 11, 8),
});
const valueSourceOf = (clients: ClientSource): ValueSource => ({ clients: unread(clients), facts: nothingRead, values: nothingRead });
// More Examples than one read takes: the read is cut, so the matches shown are not all of them.
const CROWD = Array.from({ length: READ_LIMIT + 5 }, (_, index) => person(500 + index, `Sam${index}`, 'Example'));
const TWO = [person(1, 'Wei', 'Chen'), person(2, 'Lin', 'Chen')];

test('#1332: the lists look a client up through the finder, and its answer carries more and the closest names', async () => {
  const cut = await lookUpClient(sourceOf(CROWD), 'Example');
  assert.ok(cut.found === 'pick' && cut.more && cut.matches.length === SHOWN_LIMIT, 'a cut read says more match');
  const whole = await lookUpClient(sourceOf(TWO), 'Chen');
  assert.ok(whole.found === 'pick' && !whole.more);
  const slip = await lookUpClient(sourceOf(PEOPLE), 'Wie Chen');
  assert.ok(slip.found === 'none');
  assert.deepEqual(slip.suggestions.map((match) => match.name), ['Wei Chen', 'Weiming Chen']);
});

test('#1332: a client\'s documents never count a cut list; the finder\'s "more match" line says it instead', async () => {
  const cut = await clientDocuments(listSourceOf(sourceOf(CROWD)), 'Example');
  assert.ok(cut.found === 'pick');
  assert.equal(cut.more, true);
  assert.equal(cut.matches.length, SHOWN_LIMIT);
  // #1338: a cut list asks one thing only, for more of the name
  assert.equal(cut.message, MORE_MATCH);
  assert.ok(!/\d+ clients? match/.test(cut.message), 'no count of a cut list');
  const whole = await clientDocuments(listSourceOf(sourceOf(TWO)), 'Chen');
  assert.ok(whole.found === 'pick' && !whole.more);
  assert.equal(whole.message, '2 clients match that name. Ask the advisor which one, then ask again with that client\'s id.');
  // the only match is part of the name: asked about by name, never opened
  const partial = await clientDocuments(listSourceOf(sourceOf([person(3, 'Weiming', 'Chen')])), 'Wei Chen');
  assert.ok(partial.found === 'pick');
  assert.match(partial.message, /^Did you mean Weiming Chen\? Only part of that name matches, so nothing was opened/);
  const slip = await clientDocuments(listSourceOf(sourceOf(PEOPLE)), 'Wie Chen');
  assert.ok(slip.found === 'none');
  assert.deepEqual(slip.suggestions.map((match) => match.name), ['Wei Chen', 'Weiming Chen']);
  assert.match(slip.message, /^No client matches that name\. Did you mean Wei Chen or Weiming Chen\?/);
});

test('#1332: client_values never counts a cut list either; the several-match answer carries the "more match" line', async () => {
  const cut = await answerClientValues(valueSourceOf(sourceOf(CROWD)), { client: 'Example' });
  assert.ok(cut.found === 'several');
  // #1338: one ask (client_values' own), not the "more of the name" one too
  assert.equal(cut.message, 'More clients match than are listed here. Ask the advisor which one, then ask again with its id. Never pick one yourself.');
  const whole = await answerClientValues(valueSourceOf(sourceOf(TWO)), { client: 'Chen' });
  assert.ok(whole.found === 'several');
  assert.equal(whole.message, '2 clients match that name. Ask the advisor which one, then ask again with its id. Never pick one yourself.');
});

test('#1334: the Edit and Check openers, the client page and its summary never count a cut list', async () => {
  const cut = await findOneClient(sourceOf(CROWD), 'Example');
  assert.ok(cut.found === 'pick' && cut.more);
  const listed = cut.matches.map((match) => match.name).join(', ');
  // pickMessage: the Edit and Check page openers
  // #1338: one ask, never "for more of the name" and "with the full name" both
  assert.equal(pickMessage(cut), `More clients match than are listed here: ${listed}. Ask the advisor for more of the name.`);
  // the client page: its line over the list, and what the model is told
  const page = await openClient(sourceOf(CROWD), 'Example');
  assert.ok(page.view === 'pick' && page.more);
  assert.equal(page.count, 'More clients match than are listed here. Open the one you meant, or ask again with more of the name.');
  assert.equal(summaryOf(page), `More clients match than are listed here: ${listed}. Ask the advisor for more of the name. The page lists them to pick from.`);
  for (const text of [pickMessage(cut), page.count, summaryOf(page)]) assert.ok(!/\d+ clients? match/.test(text), text);
  // a whole list keeps its count
  const whole = await openClient(sourceOf(TWO), 'Chen');
  assert.ok(whole.view === 'pick' && !whole.more);
  assert.equal(whole.count, '2 clients match that name. Open the one you meant.');
  assert.equal(summaryOf(whole), '2 clients match that name: Wei Chen, Lin Chen. The page lists them to pick from.');
  assert.equal(howManyMatch({ matches: whole.matches, more: false }, { names: true }), '2 clients match that name: Wei Chen, Lin Chen.');
});

// ---------- #1344: initials, possessives, trailing words, any-word suggestions ----------

const CHENS = [person(1, 'Wei', 'Chen'), person(2, 'Lin', 'Chen'), person(7, 'Amy', 'Chen')];

test('#1344: an initial never opens one client: "M. Chen" is not Amy, "W Chen" is asked about', async () => {
  // M is not the start of any Chen's name: no match, the Chens are offered instead
  const m = await findOneClient(sourceOf(CHENS), 'M. Chen');
  assert.equal(m.found, 'none');
  assert.ok(m.found === 'none' && m.suggestions.length > 0 && /^No client matches that name\. Did you mean /.test(m.message), JSON.stringify(m));
  assert.deepEqual((await searchClients(recorded(CHENS, []).source, 'M. Chen')).matches, []);
  // W is the start of Wei: one match, never opened, asked about by name
  for (const asked of ['W Chen', 'W. Chen', 'Chen W', 'W.C.']) {
    const w = await findOneClient(sourceOf(CHENS), asked);
    assert.ok(w.found === 'pick' && w.partial && w.matches[0].name === 'Wei Chen', `${asked}: ${JSON.stringify(w)}`);
    assert.equal(chosenClient(await searchClients(recorded(CHENS, []).source, asked)), null, asked);
  }
  // both layers: the CRM is asked for names starting with the initial, and a name read is kept only if one starts so
  assert.deepEqual(strictPatterns(clientQuery('M. Chen', 'person'))[0], ['M%', '% M%', 'm%', '% m%']);
  assert.equal(fits({ kind: 'person', record: CHENS[2] }, ['m', 'chen']), false, 'Amy holds an m, but does not start with one');
  assert.equal(fits({ kind: 'person', record: CHENS[0] }, ['w', 'chen']), true);
  // a later word of a first name counts: "A" for Mary Ann
  assert.deepEqual(await found('A Example', recorded([person(8, 'Mary Ann', 'Example')], []).source), ['Mary Ann Example']);
});

test('#1344 #1348: a word left out of the name is said back once, and a match found without it never opens', async () => {
  const source = sourceOf(CHENS);
  // one match found only with a word left out: asked about by name, never opened (Edit, Check and every opener)
  const leftOut = async (asked: string, ignored: string[], name: string, from: ClientSource = source) => {
    const result = await findOneClient(from, asked);
    assert.ok(result.found === 'pick' && result.partial && result.matches[0].name === name, `${asked}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.found === 'pick' ? result.ignored : null, ignored, asked);
    return result as Parameters<typeof pickMessage>[0];
  };
  await leftOut("Lin Chen (Wei's wife)", ["(Wei's wife)"], 'Lin Chen');
  await leftOut('Wei Chen, North Vancouver', ['North Vancouver'], 'Wei Chen');
  // a year is said as "a number", never its digits
  await leftOut('Wei Chen 2025', ['a number'], 'Wei Chen');
  const burnaby = await leftOut('Wei Chen Burnaby', ['Burnaby'], 'Wei Chen');
  assert.equal(pickMessage(burnaby), 'Did you mean Wei Chen? "Burnaby" was left out of the name, so nothing was opened. Ask the advisor.');
  // #1348 review: the cases that opened the wrong client
  const father = person(11, 'Wei', 'Chen');
  const son = person(12, 'Wei', 'Chen Jr');
  await leftOut('Chen (Lin)', ['(Lin)'], 'Wei Chen', sourceOf([father, person(13, 'Lin', 'Wong')]));
  await leftOut('Mary Ann Hamilton', ['Hamilton'], 'Mary Ann Smith', sourceOf([person(14, 'Mary Ann', 'Smith')]));
  await leftOut('Chen Family Delta', ['Delta'], 'Chen Family Trust', sourceOf([], [company(15, 'Chen Family Trust')]));
  const sonAsked = await findOneClient(sourceOf([father, son]), 'Wei Chen [son]');
  assert.ok(sonAsked.found === 'pick' && sonAsked.matches.length === 2, JSON.stringify(sonAsked));
  // the words in brackets are read as typed first: "(Jr)" finds the son when there is one
  const typed = await findOneClient(sourceOf([father, son]), 'Wei Chen (Jr)');
  assert.ok(typed.found === 'one' && typed.record.id === id(12), JSON.stringify(typed));
  // Jr or Sr left out has its own words: it may be another person (a son or a father)
  const jr = await leftOut('Amy Chen Jr', ['Jr'], 'Amy Chen');
  assert.equal(pickMessage(jr), 'Did you mean Amy Chen? "Jr" was left out of the name, and Jr or Sr may mean a different person (a son or a father), so nothing was opened. Ask the advisor.');
  const bracketJr = await leftOut('Wei Chen (Jr.)', ['(Jr.)'], 'Wei Chen', sourceOf([father]));
  assert.match(pickMessage(bracketJr), /a son or a father/);
  // what is not a dropped word: "On" (no two-letter codes), a number that is not a year
  for (const [asked, from] of [['Amy Lin On', sourceOf([person(16, 'Amy', 'Lin')])], ['Wei Chen 2', sourceOf([father, person(17, 'Wei', 'Chen II')])], ['Wei Chen BC', source]] as const) {
    const none = await findOneClient(from, asked);
    assert.ok(none.found === 'none' && none.ignored === undefined && none.suggestions.length > 0, `${asked}: ${JSON.stringify(none)}`);
  }
  // numbers at the end holding nine digits or more (a SIN in pieces): nothing at the end is dropped or said back
  const pieces = ['046', '454', '286'];
  assert.equal(askedWords(`Wei Chen ${pieces.join(' ')} 2025`).trailing, 0);
  const sin = await findOneClient(source, `Wei Chen ${pieces.join(' ')} 2025`);
  assert.ok(sin.found === 'none' && sin.ignored === undefined && !/\d/.test(sin.message), JSON.stringify(sin));
  assert.equal(askedWords('Wei Chen 04 54 2025').trailing, 1, 'eight digits in all: the year still goes');
  // one year at most
  const years = await findOneClient(source, 'Wei Chen 2019 2025');
  assert.ok(years.found === 'none' && !/\d/.test(years.message), JSON.stringify(years));
  // the page says it once, and the model is told once
  const page = await openClient({ ...source, documents: async () => [], facts: async () => [], waitingCount: async () => ({ lines: 0 }) }, 'Wei Chen Burnaby');
  assert.ok(page.view === 'pick');
  assert.equal(page.ignored, '"Burnaby" was left out of the name.');
  assert.equal(summaryOf(page), 'Did you mean Wei Chen? "Burnaby" was left out of the name, so nothing was opened. Ask the advisor. The page shows it to open.');
  // tried as typed first: a client whose name is a place word is still found by it, and opened
  const hamilton = await findOneClient(sourceOf([...CHENS, person(9, 'Mary', 'Hamilton'), person(10, 'Mary', 'Example')]), 'Mary Hamilton');
  assert.ok(hamilton.found === 'one' && hamilton.ignored === undefined, JSON.stringify(hamilton));
  // a long number is never dropped or said back (nothing SIN-shaped can be echoed)
  const long = await findOneClient(source, 'Wei Chen 123456');
  assert.ok(long.found === 'none' && !/123456/.test(long.message), JSON.stringify(long));
  // a note in brackets with digits is said back without them
  const digits = await leftOut('Wei Chen (file 42)', ['a note in brackets'], 'Wei Chen');
  assert.doesNotMatch(pickMessage(digits), /\d/);
});

test('#1348 review: a possessive is not a word: "Wei Chen\'s" opens Wei Chen, never Wei S. Chen', async () => {
  const wei = person(20, 'Wei', 'Chen');
  const weiS = person(21, 'Wei S.', 'Chen');
  const opens = async (from: ClientSource, asked: string, n: number) => {
    const result = await findOneClient(from, asked);
    assert.ok(result.found === 'one' && result.record.id === id(n), `${asked}: ${JSON.stringify(result)}`);
    assert.equal(chosenClient(await searchClients(from, asked))?.record.id, id(n), asked);
  };
  for (const asked of ["Wei Chen's", 'Wei Chen’s', "Wei Chen'", 'Wei Chen‘s']) {
    await opens(sourceOf([wei, weiS]), asked, 20);
  }
  await opens(sourceOf([person(22, 'Amy', 'Chen'), person(23, 'Amy', 'Chen-Ross')]), "Amy Chen's", 22);
  // #1357: "Chen Holdings S Ltd" may be "Chen Holdings's Ltd" with its apostrophe lost: a pick (see the round 5 test)
  // round 5: the same name typed without the 's opens it too beside a Sr
  await opens(sourceOf([person(28, 'Ann', 'Chen'), person(29, 'Ann', 'Chen Sr')]), "Ann Chen's", 28);
  // nothing said back: the possessive is not a dropped word
  const search = await searchClients(sourceOf([wei, weiS]), "Wei Chen's");
  assert.deepEqual(search.ignored, []);
  assert.equal(search.unsure, false);
  assert.deepEqual(askedWords("Wei Chen's").typed.map((word) => word.text), ['Wei', 'Chen']);
  // a note in brackets is still read as typed, and said back as typed
  const wife = await findOneClient(sourceOf(CHENS), "Lin Chen (Wei's wife)");
  assert.ok(wife.found === 'pick' && wife.partial, JSON.stringify(wife));
  assert.deepEqual(wife.found === 'pick' ? wife.ignored : null, ["(Wei's wife)"]);
  // the inner apostrophe still holds: O'Brien and d'Arcy are names, not possessives
  assert.deepEqual(askedWords("Liam O'Brien").typed.map((word) => word.text), ['Liam', 'O', 'Brien']);
});

const opensOne = async (from: ClientSource, asked: string, n: number) => {
  const result = await findOneClient(from, asked);
  assert.ok(result.found === 'one' && result.record.id === id(n), `${asked}: ${JSON.stringify(result)}`);
  assert.equal(chosenClient(await searchClients(from, asked))?.record.id, id(n), asked);
};
const picksAll = async (from: ClientSource, asked: string, ns: number[]) => {
  assert.equal(chosenClient(await searchClients(from, asked)), null, asked);
  const result = await findOneClient(from, asked);
  assert.ok(result.found === 'pick' && result.matches.map((match) => match.id).join() === ns.map(id).join(), `${asked}: ${JSON.stringify(result)}`);
};

test('#1348 review, round 5: a name with an \'s is read with it and without it; only the one whole-name match opens', async () => {
  const morton = person(40, 'Dan', 'Morton');
  // the person Dan Morton and the company Dan Morton's Ltd: both are the whole name, so the advisor picks, the person
  // listed beside the company; every apostrophe alike
  for (const stored of ["Dan Morton's Ltd", 'Dan Morton’s Ltd', 'Dan Mortonʼs Ltd', 'Dan Morton＇s Ltd']) {
    for (const asked of ["Dan Morton's", 'Dan Morton’s', 'Dan Morton‘s', "DAN MORTON'S", 'Dan Mortonʼs']) await picksAll(sourceOf([morton], [company(41, stored)]), asked, [40, 41]);
  }
  // Wei's Kitchen Ltd and Wei Kitchen Ltd: asked, one click
  for (const asked of ["Wei's Kitchen", 'Wei’s Kitchen']) await picksAll(sourceOf([], [company(42, "Wei's Kitchen Ltd"), company(43, 'Wei Kitchen Ltd')]), asked, [42, 43]);
  // the read with the 's finds a company, the read without it a person: never the company alone
  const chens = [person(1, 'Wei', 'Chen'), person(2, 'Lin', 'Chen'), person(8, 'Amy', 'Chen')];
  await picksAll(sourceOf(chens, [company(50, "Chen's Kitchen Ltd")]), "Chen's", [1, 2, 8, 50]);
  await picksAll(sourceOf([chens[0]], [company(42, "Wei's Kitchen Ltd")]), "Wei's", [1, 42]);
  await picksAll(sourceOf([chens[0]], [company(51, "Wei Chen's Holdings Ltd")]), "Wei Chen's", [1, 51]);
  await picksAll(sourceOf([person(52, 'Mario', 'Rossi')], [company(53, "Mario's Pizza Ltd")]), "Mario's", [52, 53]);
  await picksAll(sourceOf([person(54, 'Liam', "O'Brien")], [company(55, "O'Brien's Pub Ltd")]), "O'Brien's", [54, 55]);
  await picksAll(sourceOf([person(56, 'James', 'Ross')], [company(57, "Ross's Bakery Ltd")]), "Ross's", [56, 57]);
  // one match on part of its name never opens, with the 's or without it
  await picksAll(sourceOf([], [company(50, "Chen's Kitchen Ltd")]), "Chen's", [50]);
  await picksAll(sourceOf([], [company(42, "Wei's Kitchen Ltd")]), "Wei's", [42]);
  // the one whole-name match opens: the company alone, the person alone, and with the 's the whole name still wins
  // over a longer one
  await opensOne(sourceOf([], [company(41, "Dan Morton's Ltd")]), "Dan Morton's", 41);
  await opensOne(sourceOf([morton]), "Dan Morton's", 40);
  await opensOne(sourceOf([], [company(44, "Wei's Kitchen Express Ltd"), company(42, "Wei's Kitchen Ltd")]), "Wei's Kitchen", 42);
  // the 's read is a pattern of letters and wildcards only: no apostrophe ever reaches a CRM filter
  const patterns = strictPatterns(wordsQuery(askedWords('Dan Morton’s').typed, 'company'));
  assert.deepEqual(patterns, [['%Dan%', '%dan%'], ['%Morton_s%', '%morton_s%']]);
  assert.doesNotMatch(companiesFilter(patterns), /['’‘`´ʼ＇]/);
});

test('#1348 review, round 5: the \'s starts a word; a name that may hold the \'s itself is a rival', async () => {
  const morton = person(40, 'Dan', 'Morton');
  // "Chen's" is not in Lichen's Garden Ltd, nor "Wei's" in Hwei's Kitchen Ltd: the read with the 's finds neither
  const chens = [person(1, 'Wei', 'Chen'), person(2, 'Lin', 'Chen'), person(8, 'Amy', 'Chen')];
  const lichen = await searchClients(sourceOf(chens, [company(60, "Lichen's Garden Ltd")]), "Chen's");
  assert.deepEqual(lichen.owned?.ids, [], JSON.stringify(lichen.owned));
  assert.deepEqual(lichen.matches.map((match) => match.record.id), [1, 2, 8, 60].map(id));
  assert.equal(chosenClient(lichen), null);
  const hwei = await searchClients(sourceOf([], [company(61, "Hwei's Kitchen Ltd"), company(43, 'Wei Kitchen Ltd')]), "Wei's Kitchen");
  assert.deepEqual(hwei.owned?.ids, [], JSON.stringify(hwei.owned));
  await picksAll(sourceOf([], [company(61, "Hwei's Kitchen Ltd"), company(43, 'Wei Kitchen Ltd')]), "Wei's Kitchen", [61, 43]);
  assert.equal(fits({ kind: 'company', record: company(60, "Lichen's Garden Ltd") }, ['chen'], [false], [true]), false);
  // the CRM's one-letter wildcard for the apostrophe is checked: Weiss Kitchen does not carry "Wei's"
  await picksAll(sourceOf([], [company(45, 'Weiss Kitchen Ltd'), company(43, 'Wei Kitchen Ltd')]), "Wei's Kitchen", [45, 43]);
  // another match holds the word only inside a longer one, or with a small "s" of its own after it: asked
  await picksAll(sourceOf([morton], [company(46, 'Dan Mortons Ltd')]), "Dan Morton's", [40, 46]);
  await picksAll(sourceOf([morton], [company(47, 'Dan Mortons Coffee Ltd')]), 'Dan Morton’s', [40, 47]);
  await picksAll(sourceOf([person(20, 'Wei', 'Chen'), person(48, 'Wei', 'Chens')]), "Wei Chen's", [20, 48]);
  await picksAll(sourceOf([morton], [company(62, 'Dan Morton s Ltd')]), "Dan Morton's", [40, 62]);
  await picksAll(sourceOf([morton], [company(63, 'DAN MORTON S LTD')]), "Dan Morton's", [40, 63]);
  // #1357: a capital S beside small letters may be an 's that lost its apostrophe too ("Dan Morton S Ltd"): a pick.
  // So "Chen Holdings's" beside Chen Holdings S Ltd is a pick now (round 3 opened Chen Holdings Ltd: the S may be an
  // initial, but the words do not say which)
  await picksAll(sourceOf([morton], [company(64, 'Dan Morton S Ltd')]), "Dan Morton's", [40, 64]);
  await picksAll(sourceOf([morton], [company(64, 'Dan Morton S Ltd')]), 'Dan Morton’s', [40, 64]);
  await picksAll(sourceOf([], [company(24, 'Chen Holdings Ltd'), company(25, 'Chen Holdings S Ltd')]), "Chen Holdings's", [24, 25]);
  // an S that is not straight after the word typed with the 's is not one: beside Dan S Morton Ltd the person opens
  await opensOne(sourceOf([morton], [company(65, 'Dan S Morton Ltd')]), "Dan Morton's", 40);
});

test('#1357: no \'s typed, and another match is the words typed plus an \'s: a pick, never the plain name alone', async () => {
  const kitchens = [company(42, "Wei's Kitchen Ltd"), company(43, 'Wei Kitchen Ltd')];
  for (const asked of ['Wei Kitchen', 'wei kitchen', 'Kitchen, Wei', 'Wei Kitchen Ltd']) await picksAll(sourceOf([], kitchens), asked, [42, 43]);
  // every apostrophe alike, and an 's split off with no apostrophe ("Wei s Kitchen Ltd")
  await picksAll(sourceOf([], [company(44, 'Wei’s Kitchen Ltd'), company(43, 'Wei Kitchen Ltd')]), 'Wei Kitchen', [44, 43]);
  await picksAll(sourceOf([], [company(45, 'Wei s Kitchen Ltd'), company(43, 'Wei Kitchen Ltd')]), 'Wei Kitchen', [45, 43]);
  // the person Dan Morton beside Dan Morton's Ltd, typed with no 's: a pick too
  await picksAll(sourceOf([person(40, 'Dan', 'Morton')], [company(41, "Dan Morton's Ltd")]), 'Dan Morton', [40, 41]);
  // a longer name, or a different word, is not the words typed plus an 's: the whole name still opens
  await opensOne(sourceOf([], [company(46, "Wei's Kitchen Express Ltd"), company(43, 'Wei Kitchen Ltd')]), 'Wei Kitchen', 43);
  await opensOne(sourceOf([], [company(47, 'Weis Kitchen Ltd'), company(43, 'Wei Kitchen Ltd')]), 'Wei Kitchen', 43);
  // alone, either name opens, as before (the one match, every word typed a whole word of it)
  await opensOne(sourceOf([], [company(43, 'Wei Kitchen Ltd')]), 'Wei Kitchen', 43);
  await opensOne(sourceOf([], [company(42, "Wei's Kitchen Ltd")]), 'Wei Kitchen', 42);
  // a capital S on its own after a word is an initial here: "Wei Chen" still opens Wei Chen beside Wei S. Chen
  await opensOne(sourceOf([person(20, 'Wei', 'Chen'), person(21, 'Wei S.', 'Chen')]), 'Wei Chen', 20);
  // #1363 known limit, pinned (finder.ts): the same for a company whose name is the words and a lone capital S. The
  // person opens: an exact whole-name match, though the S may be an 's that lost its apostrophe
  await opensOne(sourceOf([person(40, 'Dan', 'Morton')], [company(64, 'Dan Morton S Ltd')]), 'Dan Morton', 40);
  // the search says it is not sure, so no tool opens either one
  assert.equal((await searchClients(sourceOf([], kitchens), 'Wei Kitchen')).unsure, true);
});

test('#1348 review: a word past the fifth is never cut silently: the result is a pick that says what was not read', async () => {
  const both = sourceOf([], [company(26, 'Chen Wong Family Investment Holdings Ltd'), company(27, 'Chen Wong Family Investment Holdings 2 Ltd')]);
  for (const asked of ['Chen Wong Family Investment Holdings 2', 'Chen Wong Family Investment Holdings (2)']) {
    const search = await searchClients(both, asked);
    assert.equal(search.unsure, true, asked);
    assert.deepEqual(search.ignored, ['a number'], asked);
    assert.equal(chosenClient(search), null, asked);
    const result = await findOneClient(both, asked);
    assert.ok(result.found === 'pick' && result.matches.length === 2, `${asked}: ${JSON.stringify(result)}`);
    assert.match(pickMessage(result as Parameters<typeof pickMessage>[0]), /A number was left out of the name\.$/, asked);
  }
  // a cut word is said back by name
  const words = sourceOf([], [company(28, 'Chen Wong Family Investment Holdings Pacific Ltd')]);
  const pacific = await findOneClient(words, 'Chen Wong Family Investment Holdings Pacific');
  assert.ok(pacific.found === 'pick' && pacific.partial, JSON.stringify(pacific));
  assert.deepEqual(pacific.found === 'pick' ? pacific.ignored : null, ['Pacific']);
  assert.match(pickMessage(pacific as Parameters<typeof pickMessage>[0]), /"Pacific"/);
  // five words or fewer: nothing cut, still opens
  const five = await findOneClient(words, 'Chen Wong Family Investment Holdings');
  assert.ok(five.found === 'one' && five.record.id === id(28), JSON.stringify(five));
});

test('#1348 review: a letter split off by an apostrophe inside a word is not an initial: Liam O\'Brien opens', async () => {
  const obrien = person(18, 'Liam', "O'Brien");
  assert.deepEqual(clientQuery("Liam O'Brien", 'person').initial, [false, false, false]);
  assert.deepEqual(clientQuery("Liam O Brien", 'person').initial, [false, true, false]);
  const opened = await findOneClient(sourceOf([obrien, person(19, 'Liam', 'Brien')]), "Liam O'Brien");
  assert.ok(opened.found === 'one' && opened.record.id === id(18), JSON.stringify(opened));
});

test('#1344: "Did you mean" whenever any word matches; best first; still none for a stranger', async () => {
  const source = recorded([...CHENS, person(3, 'Weiming', 'Chen')], []).source;
  assert.deepEqual(names((await searchClients(source, 'Wei Zhang')).suggestions), ['Wei Chen', 'Weiming Chen']);
  // two names in one ask: each person is offered (and Weiming, who holds "wei")
  assert.deepEqual(names((await searchClients(source, 'Wei & Lin Chen')).suggestions), ['Wei Chen', 'Lin Chen', 'Weiming Chen']);
  assert.deepEqual(names((await searchClients(source, 'Wei Chen Calgarry')).suggestions), ['Wei Chen', 'Weiming Chen']);
  assert.deepEqual((await searchClients(source, 'Jordan Smith')).suggestions, []);
  // one word only near, none in a name: no offer ("Mei Lam" is not Wei Chen)
  assert.deepEqual((await searchClients(source, 'Mei Lam')).suggestions, []);
});

test('#1344: a client id is found by find_client too (demo), and a made-up one says so', async () => {
  const { createDemoCrmClient } = await import('../src/demo/crm.ts');
  const { DEMO_IDS } = await import('../src/ui/demo/client.ts');
  const demo = createDemoCrmClient();
  const wei = await demo.findClients(` ${DEMO_IDS.wei.toUpperCase()} `);
  assert.deepEqual(wei.clients.map((client) => client.displayName), ['Wei Chen']);
  assert.deepEqual((await demo.findClients(id(424242))).clients, []);
});
