import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { type TieRecord } from '../../family-ties/family-tie-rules.ts';
import { BLANK_STATE, isSettledBlank, type LineFact } from '../../review/line-rows.ts';
import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { PAGE_BLANK_HOLD } from '../../extract/t1-pages.ts';
import { OFF_LIST_BLANK_HOLD } from '../../extract/t1-rows.ts';
import { FIELD_BLANK_SENTENCE } from '../../review/plain-blank.ts';
import {
  birthYearOf,
  buildClientCards,
  cappedCountsWords,
  cardSublineWords,
  type ClientPerson,
  BLANK_LINE_STATE,
  NOT_A_BLANK_LINE,
  countDocumentsToCheck,
  isValueToCheck,
  familyTreeRows,
  memberDetailWords,
  personName,
  searchClientCards,
  summaryWords,
  toCheckWords,
  treeSublineWords,
  withDocumentsToCheck,
} from '../clients-model.ts';

// Synthetic only: the mockup's made-up families.
const person = (id: string, firstName: string, lastName: string, born: string | null, city = ''): ClientPerson => ({ id, firstName, lastName, city, dateOfBirth: born });
const tie = (id: string, personId: string, kind: string, relativeId: string, status: TieRecord['status'] = 'CONFIRMED'): TieRecord => ({
  id,
  status,
  kind,
  personId,
  relativeId,
  confirmedAt: `2026-11-0${id.slice(-1)}T00:00:00.000Z`,
});

const PEOPLE = [
  person('maya', 'Maya', 'Lindqvist', '1981-03-14', 'Calgary'),
  person('erik', 'Erik', 'Sandoval', '1979-05-02'),
  person('lars', 'Lars', 'Lindqvist', '1950-01-20'),
  person('ingrid', 'Ingrid', 'Lindqvist', '1953-07-08'),
  person('astrid', 'Astrid', 'Lindqvist', '2010-09-30'),
  person('tomas', 'Tomas', 'Okafor', '1976-02-11', 'Edmonton'),
  person('ngozi', 'Ngozi', 'Okafor', '1978-12-01'),
  person('helena', 'Helena', 'Brandt', '1969-04-04', 'Vancouver'),
  person('jonas', 'Jonas', 'Lindqvist', '1984-06-06'),
];
const TIES = [
  tie('t1', 'maya', 'SPOUSE_OR_PARTNER', 'erik'),
  tie('t2', 'maya', 'PARENT', 'lars'),
  tie('t3', 'ingrid', 'CHILD', 'maya'),
  tie('t4', 'maya', 'CHILD', 'astrid'),
  tie('t5', 'tomas', 'SPOUSE_OR_PARTNER', 'ngozi'),
  // a suggestion and an undone tie join nobody
  tie('t6', 'jonas', 'OTHER', 'maya', 'SUGGESTED'),
  tie('t7', 'helena', 'SPOUSE_OR_PARTNER', 'tomas', 'UNDONE'),
];
const cards = () => buildClientCards({ people: PEOPLE, ties: TIES, toCheckByPerson: { lars: 2, astrid: 1, helena: 1 } });
const titled = (title: string) => {
  const found = cards().filter((card) => card.title === title);
  assert.equal(found.length, 1, title);
  return found[0];
};

describe('the Clients page: one card a family (#625)', () => {
  it('people joined by confirmed ties share a card; everyone else has a card of their own', () => {
    assert.deepEqual(
      cards().map((card) => [card.title, card.members.map((member) => member.name)]),
      [
        ['Brandt family', ['Helena Brandt']],
        ['Lindqvist family', ['Lars Lindqvist', 'Ingrid Lindqvist', 'Erik Sandoval', 'Maya Lindqvist', 'Astrid Lindqvist']],
        ['Lindqvist family', ['Jonas Lindqvist']],
        ['Okafor family', ['Tomas Okafor', 'Ngozi Okafor']],
      ],
    );
    // every person is on exactly one card
    const ids = cards().flatMap((card) => card.members.map((member) => member.id));
    assert.deepEqual([...ids].sort(), PEOPLE.map((one) => one.id).sort());
  });

  it('NEGATIVE: a suggested tie and an undone tie join nobody', () => {
    assert.ok(!titled('Okafor family').members.some((member) => member.id === 'helena'));
    assert.equal(cards().filter((card) => card.members.some((member) => member.id === 'jonas'))[0].members.length, 1);
    const onlySuggested = buildClientCards({ people: PEOPLE, ties: TIES.map((one) => ({ ...one, status: 'SUGGESTED' as const })), toCheckByPerson: {} });
    assert.equal(onlySuggested.length, PEOPLE.length);
  });

  it('a card lists the oldest generation first, then by birth year', () => {
    const family = cards().filter((card) => card.members.length === 5)[0];
    assert.deepEqual(family.members.map((member) => [member.id, member.generation]), [['lars', -1], ['ingrid', -1], ['erik', 0], ['maya', 0], ['astrid', 1]]);
    assert.equal(family.leadId, 'maya');
    assert.equal(family.city, 'Calgary');
    assert.equal(cardSublineWords(family), 'Calgary · 5 people');
    assert.equal(cardSublineWords(titled('Brandt family')), 'Vancouver · 1 person');
  });

  it('the generation orders a card before the birth year, and a tie on last names goes to the lead', () => {
    // a parent born after their child's partner is still listed first; the family carries the lead's last name
    const people = [person('lead', 'Tomas', 'Okafor', '1980-01-01'), person('partner', 'Ada', 'Adeyemi', '1970-01-01'), person('parent', 'Bea', 'Adeyemi', '1985-01-01')];
    const ties = [tie('t1', 'lead', 'SPOUSE_OR_PARTNER', 'partner'), tie('t2', 'lead', 'PARENT', 'parent')];
    const [card] = buildClientCards({ people, ties, toCheckByPerson: {} });
    assert.deepEqual(card.members.map((member) => member.id), ['parent', 'partner', 'lead']);
    const [pair] = buildClientCards({ people: people.slice(0, 2), ties: ties.slice(0, 1), toCheckByPerson: {} });
    assert.equal(pair.title, 'Okafor family');
  });

  it('"to check" adds up the members’ documents, and a document counts once however many values wait', () => {
    assert.equal(cards().filter((card) => card.members.length === 5)[0].toCheck, 3);
    assert.equal(titled('Okafor family').toCheck, 0);
    assert.equal(toCheckWords(3), '3 to check');
    assert.deepEqual(
      countDocumentsToCheck([
        { personId: 'lars', documentId: 'd1' },
        { personId: 'lars', documentId: 'd1' },
        { personId: 'lars', documentId: 'd2' },
        { personId: 'astrid', documentId: 'd3' },
        // NEGATIVE: a value on no person, or on no document, counts for nobody
        { personId: null, documentId: 'd4' },
        { personId: 'helena', documentId: null },
      ]),
      { lars: 2, astrid: 1 },
    );
    assert.deepEqual(withDocumentsToCheck(cards()).map((card) => card.title), ['Brandt family', 'Lindqvist family']);
  });

  it('the search finds a card by any member’s name and puts the found member first', () => {
    const found = searchClientCards(cards(), '  astrid lind ');
    assert.equal(found.length, 1);
    assert.equal(found[0].members[0].name, 'Astrid Lindqvist');
    assert.equal(found[0].members.length, 5);
    assert.deepEqual(searchClientCards(cards(), 'OKAFOR').map((card) => card.title), ['Okafor family']);
    assert.equal(searchClientCards(cards(), '   ').length, cards().length);
    // NEGATIVE: both words must be in ONE member's name, not spread over two members
    assert.deepEqual(searchClientCards(cards(), 'Erik Lindqvist'), []);
    assert.deepEqual(searchClientCards(cards(), 'nobody'), []);
  });

  it('the summary counts what is on the page', () => {
    assert.equal(summaryWords(cards()), '4 families · 9 people');
    assert.equal(summaryWords(cards().slice(0, 1)), '1 family · 1 person');
  });

  it('names: a person with no name is not left blank, and a family with no last name is named by its person', () => {
    assert.equal(personName({ firstName: ' ', lastName: '' }), 'Unnamed client');
    const [card] = buildClientCards({ people: [person('x', 'Cher', '', null)], ties: [], toCheckByPerson: {} });
    assert.equal(card.title, 'Cher');
    assert.equal(memberDetailWords(card.members[0]), '');
    assert.equal(memberDetailWords({ birthYear: 1950 }), 'b. 1950');
    assert.equal(birthYearOf('1981-03-14'), 1981);
    assert.equal(birthYearOf('1981-03-14T00:00:00.000Z'), 1981);
    assert.equal(birthYearOf('sometime'), null);
    assert.equal(birthYearOf(null), null);
  });

  it('a tie to a person the page could not load does not break the card of the others', () => {
    const [alone] = buildClientCards({ people: [PEOPLE[0]], ties: TIES, toCheckByPerson: {} });
    assert.deepEqual(alone.members.map((member) => member.id), ['maya']);
    assert.equal(alone.title, 'Lindqvist family');
  });
});

describe('the family tree opened from a card (#625)', () => {
  const family = () => cards().filter((card) => card.members.length === 5)[0];

  it('one row a generation, the lead first in their row with the spouse beside', () => {
    assert.deepEqual(
      familyTreeRows(family(), TIES).map((row) => [row.heading, row.tiles.map((tile) => `${tile.name}: ${tile.word}`)]),
      [
        ['Parents', ['Lars Lindqvist: Parent', 'Ingrid Lindqvist: Parent']],
        [null, ['Maya Lindqvist: null', 'Erik Sandoval: Spouse or partner']],
        ['Children', ['Astrid Lindqvist: Child']],
      ],
    );
  });

  it('the spouse stands beside the lead, before an older relative in the same row', () => {
    const people = [person('lead', 'Maya', 'Lindqvist', '1981-03-14'), person('partner', 'Erik', 'Sandoval', '1979-05-02'), person('elder', 'Nils', 'Lindqvist', '1970-01-01')];
    const ties = [tie('t1', 'lead', 'OTHER', 'elder'), tie('t2', 'lead', 'SPOUSE_OR_PARTNER', 'partner')];
    const [card] = buildClientCards({ people, ties, toCheckByPerson: {} });
    assert.deepEqual(familyTreeRows(card, ties).map((row) => row.tiles.map((tile) => tile.id)), [['lead', 'partner', 'elder']]);
  });

  it('a tie written from the other side reads the right way round, and a far relative is named by who they hang from', () => {
    // t3 says Maya is Ingrid's child, so Ingrid is Maya's parent (above)
    const people = [...PEOPLE, person('olga', 'Olga', 'Berg', '1925-01-01')];
    const ties = [...TIES, tie('t8', 'lars', 'PARENT', 'olga'), tie('t9', 'astrid', 'OTHER', 'jonas')];
    const card = buildClientCards({ people, ties, toCheckByPerson: {} }).filter((one) => one.members.length === 7)[0];
    const rows = familyTreeRows(card, ties);
    assert.deepEqual(rows.map((row) => row.heading), ['Grandparents', 'Parents', null, 'Children']);
    assert.equal(rows[0].tiles[0].word, 'Lars’s parent');
    assert.deepEqual(rows[3].tiles.map((tile) => `${tile.name}: ${tile.word}`), ['Jonas Lindqvist: Astrid’s relative', 'Astrid Lindqvist: Child']);
    // every member is on the tree exactly once
    assert.deepEqual(rows.flatMap((row) => row.tiles.map((tile) => tile.id)).sort(), card.members.map((member) => member.id).sort());
  });

  it('a person with no confirmed tie has a tree of one, and it says so', () => {
    const alone = titled('Brandt family');
    assert.deepEqual(familyTreeRows(alone, TIES).map((row) => row.tiles.map((tile) => tile.name)), [['Helena Brandt']]);
    assert.equal(treeSublineWords(alone), 'Vancouver · No confirmed family ties yet');
    assert.equal(treeSublineWords(family()), 'Calgary · 5 people · choose someone to open their page');
  });

  it('a member joined through a person the page could not read is a "Relative"; only the lead has no word', () => {
    const people = [person('anna', 'Anna', 'Holm', '1980-01-01'), person('cara', 'Cara', 'Holm', '1990-01-01')];
    const ties = [tie('t1', 'anna', 'SPOUSE_OR_PARTNER', 'gone'), tie('t2', 'gone', 'CHILD', 'cara')];
    const [card] = buildClientCards({ people, ties, toCheckByPerson: {} });
    const tiles = familyTreeRows(card, ties).flatMap((row) => row.tiles);
    assert.deepEqual(tiles.map((tile) => [tile.id === card.leadId, tile.word]).sort(), [[false, 'Relative'], [true, null]]);
  });

  it('when the counts stop at the cap the page says so, and the filter says it may be missing families', () => {
    assert.equal(cappedCountsWords(false), 'More values are waiting than this page can count, so “to check” may read low.');
    assert.equal(cappedCountsWords(true), 'More values are waiting than this page can count, so this filter may be missing some families.');
  });

  it('NEGATIVE: the tree never guesses a gender', () => {
    const words = familyTreeRows(family(), TIES).flatMap((row) => row.tiles.map((tile) => tile.word ?? ''));
    for (const word of words) assert.doesNotMatch(word, /mother|father|son|daughter|husband|wife/i);
  });
});

describe('the Clients page is built from the kit (#625)', () => {
  const page = readFileSync(new URL('../../components/clients-view.front-component.tsx', import.meta.url), 'utf8');

  it('no raw control, no literal colour, no borderless action', () => {
    assert.doesNotMatch(page, /<(button|input|select|textarea)[\s>]/);
    assert.doesNotMatch(page, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    assert.doesNotMatch(page, /variant="(link|soft)"/);
    // a name is the click to its page; every other action keeps its border
    assert.deepEqual(
      [...page.matchAll(/variant="ghost"(.*)$/gm)].map((match) => match[1]),
      [' style={style().nameButton} onClick={() => openCompany(entry.card.companyId)}>', ' style={style().nameButton} onClick={() => openPerson(member.id)}>'],
    );
    assert.doesNotMatch(page, /tertiary/);
    for (const piece of ['Button', 'ButtonGroup', 'Checkbox', 'Input', 'KitTag', 'Avatar', 'Card', 'KitCallout', 'Skeleton', 'Heading', 'Text']) assert.match(page, new RegExp(`<${piece}[\\s.>]`), piece);
    // the kit's Callout greys its body under the contrast floor; only the shared wrapper draws it
    assert.doesNotMatch(page, /<Callout[\s>]|twenty-ui\/components\/feedback/);
    const kit = readFileSync(new URL('../../components/kit-theme.tsx', import.meta.url), 'utf8');
    assert.match(kit, /description=\{\s*description === undefined \|\| description === null \? undefined : \(\s*<Text render=\{<span \/>\} color="secondary">\s*\{description\}\s*<\/Text>/);
    assert.equal(kit.match(/<Callout[\s>]/g)?.length, 1);
  });

  it('a person on a card and in the list opens that person; the chosen view shows a check; the counts fail alone', () => {
    assert.match(page, /const memberOf = \(member: ClientMember\) => <Member member=\{member\} companies=\{clients\.ownedBy\.get\(member\.id\) \?\? \[\]\} \/>;/);
    assert.equal(page.match(/\{memberOf\(member\)\}/g)?.length, 2);
    assert.match(page, /onClick=\{\(\) => openPerson\(member\.id\)\}>\s*<span style=\{style\(\)\.memberHead\}>\s*<Avatar name=\{member\.name\}[^>]*\/>\s*<span style=\{style\(\)\.nameWords\}>\{member\.name\}/);
    assert.match(page, /<KitChoice chosen=\{!asList\} onClick=\{\(\) => setAsList\(false\)\}>\s*Cards/);
    assert.match(page, /<KitChoice chosen=\{asList\} onClick=\{\(\) => setAsList\(true\)\}>\s*List/);
    // only the two counts reads and the owners read are caught; a failed people, ties or companies read still fails the page
    assert.equal(page.match(/\.catch\(\(\) => null\)/g)?.length, 3);
    assert.equal(page.match(/extractedFacts;\s*\}\)\.catch\(\(\) => null\),/g)?.length, 3);
    assert.match(page, /counts: pending === null \|\| companyPending === null \? 'failed' : pending\.complete && companyPending\.complete \? 'all' : 'capped'/);
    assert.match(page, /const families = onlyWaiting \? withDocumentsToCheck\(searched\) : searched;/);
    // one callout, one Try again, for failed counts or owners that didn't read whole
    assert.match(page, /\{\(countsFailed \|\| !clients\.ownersRead\) && \(\s*<KitCallout\s+role="alert"/);
    assert.match(page, /const \{ read: ownersRead, owners \} = ownersFromRead\(ownerFacts, \{/);
    assert.doesNotMatch(page, /ownersByCompany|no owner on file/i);
    assert.match(page, /\{clients\.counts === 'capped' && <Text color="secondary">\{cappedCountsWords\(onlyToCheck\)\}<\/Text>\}/);
  });

  it('the page never asks for a SIN', () => {
    assert.doesNotMatch(page, /\bsin\b|sinFingerprint/i);
    // and it asks the server for confirmed ties only, so a long list of suggestions cannot crowd them out
    assert.match(page, /familyTies: \{ __args: \{ \.\.\.paging\(after\), filter: \{ status: \{ eq: 'CONFIRMED' \} \} \}/);
  });

  it('the model is safe for the browser bundle: it imports only the tie rules', () => {
    const source = readFileSync(new URL('../clients-model.ts', import.meta.url), 'utf8');
    // assert.deepEqual(source.split('\n').filter((line) => line.startsWith('import')), ["import { familiesFrom, type TieRecord } from '../family-ties/family-tie-rules.ts';"]);
    // #1230: and the blank rule Check answers uses, which imports nothing
    assert.deepEqual(source.split('\n').filter((line) => line.startsWith('import')), [
      "import { familiesFrom, type TieRecord } from '../family-ties/family-tie-rules.ts';",
      "import { onlySaysBlank, PLAIN_BLANK_REASONS } from '../review/plain-blank.ts';",
    ]);
    assert.doesNotMatch(readFileSync(new URL('../../review/plain-blank.ts', import.meta.url), 'utf8'), /^import /m);
    assert.doesNotMatch(readFileSync(new URL('../../family-ties/family-tie-rules.ts', import.meta.url), 'utf8'), /^import /m);
  });

  // #926: a T1's blank lines stay stored and undecided, and wait for nobody
  it('a document whose only undecided values are lines found blank on the form is not "to check"', () => {
    assert.equal(BLANK_LINE_STATE, BLANK_STATE);
    const blankLines = Array.from({ length: 50 }, () => ({ personId: 'lars', documentId: 'd1', extractionState: 'blank' }));
    assert.deepEqual(countDocumentsToCheck(blankLines), {});
    assert.deepEqual(countDocumentsToCheck([...blankLines, { personId: 'lars', documentId: 'd1', extractionState: null }]), { lars: 1 });
    assert.deepEqual(countDocumentsToCheck([...blankLines, { personId: 'lars', documentId: 'd2', extractionState: 'unreadable' }, { personId: 'astrid', documentId: 'd3' }]), { lars: 1, astrid: 1 });
  });

  // #930: the blank lines are left out by the server, so they take no room in the read
  it('both clients screens ask only for undecided facts that are not blank lines, and still drop a blank one that comes back', () => {
    // assert.deepEqual(NOT_A_BLANK_LINE, { or: [{ extractionState: { is: 'NULL' } }, { extractionState: { neq: BLANK_STATE } }] });
    // #1230: a blank whose reason asks a check comes back too (the test below)
    assert.deepEqual(NOT_A_BLANK_LINE.or.slice(0, 2), [{ extractionState: { is: 'NULL' } }, { extractionState: { neq: BLANK_STATE } }]);
    for (const screen of ['clients-view', 'person-family']) {
      const source = readFileSync(new URL(`../../components/${screen}.front-component.tsx`, import.meta.url), 'utf8');
      // the Clients page also counts a company's documents, the same way
      // const reads = source.split('\n').filter((line) => line.includes("status: { eq: 'PENDING' }"));
      const reads = source.split('\n').filter((line) => line.includes("status: { eq: 'PENDING' }") && !line.trimStart().startsWith('//'));
      assert.equal(reads.length, screen === 'clients-view' ? 2 : 1, screen);
      for (const [index, owner] of (screen === 'clients-view' ? ['personId', 'companyId'] : ['personId']).entries()) {
        assert.match(reads[index], new RegExp(`filter: \\{ and: \\[\\{ status: \\{ eq: 'PENDING' \\} \\}, \\{ ${owner}: [^\\]]+\\}, NOT_A_BLANK_LINE\\] \\}`), screen);
        // assert.match(reads[index], new RegExp(`node: \\{ ${owner}: true, extractedDocumentId: true, extractionState: true \\}`), screen);
        assert.match(reads[index], new RegExp(`node: \\{ ${owner}: true, extractedDocumentId: true, extractionState: true, holdReason: true \\}`), screen);
      }
      assert.match(source, /extractionState: node\.extractionState \?\? null/, screen);
      assert.equal(source.match(/extractionState: node\.extractionState \?\? null, holdReason: node\.holdReason \?\? null \}/g)?.length, screen === 'clients-view' ? 2 : 1, screen);
    }
  });

  // #1230: Check answers shows a blank whose reason asks a check (isSettledBlank); the cards count it too
  it('a blank whose reason asks a check makes its document "to check"; a plain or proven blank never does', () => {
    const blank = (holdReason: string | null) => ({ personId: 'lars', documentId: 'd1', extractionState: BLANK_STATE, holdReason });
    assert.deepEqual(countDocumentsToCheck([blank(OFF_LIST_BLANK_HOLD)]), { lars: 1 });
    // the plain sentences, two of them, none, and a Ticket 4 proven blank (it stores the plain sentence)
    const plain = [BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD, FIELD_BLANK_SENTENCE, `${BLANK_LINE_SENTENCE} ${PAGE_BLANK_HOLD}`, '', null];
    assert.deepEqual(countDocumentsToCheck(plain.map(blank)), {});
  });

  it('the server’s filter and the page’s rule agree with Check answers on every blank', () => {
    type Filter = Record<string, unknown>;
    // the server's rules for these shapes: a NULL never equals, passes neq, or is in a list
    const matches = (record: Record<string, unknown>, filter: Filter): boolean => {
      if (Array.isArray(filter.and)) return (filter.and as Filter[]).every((part) => matches(record, part));
      if (Array.isArray(filter.or)) return (filter.or as Filter[]).some((part) => matches(record, part));
      if (filter.not !== undefined) return !matches(record, filter.not as Filter);
      const [[field, condition]] = Object.entries(filter) as [string, Record<string, unknown>][];
      const [[operator, operand]] = Object.entries(condition);
      const value = record[field];
      if (operator === 'is') return operand === 'NULL' ? value === null || value === undefined : value !== null && value !== undefined;
      if (value === null || value === undefined) return false;
      if (operator === 'neq') return value !== operand;
      if (operator === 'in') return (operand as unknown[]).includes(value);
      throw new Error(`no fake for ${operator}`);
    };
    const reasons = [null, '', BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD, FIELD_BLANK_SENTENCE, `${PAGE_BLANK_HOLD} ${BLANK_LINE_SENTENCE}`, `${FIELD_BLANK_SENTENCE} ${FIELD_BLANK_SENTENCE}`, OFF_LIST_BLANK_HOLD, 'Check it on the page.', `Check the cents. ${BLANK_LINE_SENTENCE}`];
    for (const extractionState of [BLANK_STATE, 'read', null]) {
      for (const holdReason of reasons) {
        const fact = { id: 'f', fieldName: 't1.line_10100', status: 'PENDING', extractionState, holdReason, extractedValue: '', editedValue: null } as LineFact;
        const toCheck = !isSettledBlank(fact);
        assert.equal(isValueToCheck({ extractionState, holdReason }), toCheck, `${extractionState} ${holdReason}`);
        assert.equal(matches({ extractionState, holdReason }, NOT_A_BLANK_LINE), toCheck, `${extractionState} ${holdReason}`);
      }
    }
  });
});
