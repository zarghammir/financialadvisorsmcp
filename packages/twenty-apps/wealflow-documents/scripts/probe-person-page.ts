// #626 evidence probe: for a made-up family, the family drawn around each person on their own page.
// Made-up names only; no document, no network.
// Run: node scripts/probe-person-page.ts
import { type ClientPerson, familyCardAround, familyTreeRows } from '../src/clients/clients-model.ts';
import { familyIntroWords, familyListRows } from '../src/clients/person-page-model.ts';
import { type TieRecord } from '../src/family-ties/family-tie-rules.ts';

const person = (id: string, firstName: string, lastName: string, born: string | null, city = ''): ClientPerson => ({ id, firstName, lastName, city, dateOfBirth: born });
const tie = (id: string, personId: string, kind: string, relativeId: string, status: TieRecord['status'] = 'CONFIRMED'): TieRecord => ({ id, status, kind, personId, relativeId, confirmedAt: `2026-11-0${id.slice(-1)}` });

const PEOPLE = [
  person('maya', 'Maya', 'Lindqvist', '1981-03-14', 'Calgary'),
  person('erik', 'Erik', 'Sandoval', '1979-05-02'),
  person('lars', 'Lars', 'Lindqvist', '1950-01-20'),
  person('astrid', 'Astrid', 'Lindqvist', '2010-09-30'),
  person('helena', 'Helena', 'Brandt', null, 'Vancouver'),
  person('jonas', 'Jonas', 'Lindqvist', '1984-06-06'),
];
const TIES = [
  tie('t1', 'maya', 'SPOUSE_OR_PARTNER', 'erik'),
  tie('t2', 'maya', 'PARENT', 'lars'),
  tie('t3', 'maya', 'CHILD', 'astrid'),
  tie('t4', 'jonas', 'OTHER', 'maya', 'SUGGESTED'),
  tie('t5', 'helena', 'SPOUSE_OR_PARTNER', 'erik', 'UNDONE'),
];
const input = { people: PEOPLE, ties: TIES, toCheckByPerson: { lars: 2 } };

console.log(`Person page, ${PEOPLE.length} made-up people, ${TIES.length} ties (3 confirmed, 1 suggested, 1 undone)\n`);
console.log('page of | family line | on the tree, top row first | in the list');
const seen: Record<string, string[]> = {};
for (const one of PEOPLE) {
  const card = familyCardAround(one.id, input);
  if (card === null) continue;
  const rows = familyTreeRows(card, TIES);
  seen[one.id] = rows.flatMap((row) => row.tiles.map((tile) => tile.id));
  console.log(
    [
      `${one.firstName} ${one.lastName}`,
      familyIntroWords(card),
      rows.map((row) => row.tiles.map((tile) => `${tile.name}${tile.word === null ? ' [this client]' : ` [${tile.word}]`}`).join(', ')).join(' / '),
      familyListRows(rows, one.id).length,
    ].join(' | '),
  );
}

const same = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
const CHECKS: [string, boolean][] = [
  ['every member of the family sees the same people on their own page', ['erik', 'lars', 'astrid'].every((id) => same(seen[id], seen.maya))],
  ['each page is drawn around its own person', PEOPLE.every((one) => familyCardAround(one.id, input)?.leadId === one.id)],
  ['a suggested tie puts nobody on a page (Jonas is alone)', seen.jonas.length === 1 && !seen.maya.includes('jonas')],
  ['an undone tie puts nobody on a page (Helena is alone)', seen.helena.length === 1 && !seen.maya.includes('helena')],
  ['a person not loaded has no page drawn', familyCardAround('nobody', input) === null],
  ['only the page’s own person has no tie word, on every page', PEOPLE.every((one) => familyTreeRows(familyCardAround(one.id, input)!, TIES).flatMap((row) => row.tiles).every((tile) => (tile.word === null) === (tile.id === one.id)))],
];
console.log('\nrule | holds');
for (const [rule, holds] of CHECKS) console.log(`${rule} | ${holds ? 'yes' : 'NO'}`);
const broken = CHECKS.filter(([, holds]) => !holds).length;
console.log(`\n${CHECKS.length - broken} of ${CHECKS.length} rules hold`);
if (broken > 0) process.exit(1);
