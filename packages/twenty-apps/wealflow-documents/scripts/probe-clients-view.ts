// #625 evidence probe: for made-up people and family ties, the cards the Clients page shows,
// the tree each family opens, and the page's own rules checked on them.
// Made-up names only; no document, no network. Run: node scripts/probe-clients-view.ts
import {
  buildClientCards,
  cardSublineWords,
  type ClientPerson,
  familyTreeRows,
  searchClientCards,
  SHOWN_ON_A_CARD,
  summaryWords,
  toCheckWords,
  withDocumentsToCheck,
} from '../src/clients/clients-model.ts';
import { type TieRecord } from '../src/family-ties/family-tie-rules.ts';

const person = (id: string, firstName: string, lastName: string, born: string | null, city = ''): ClientPerson => ({ id, firstName, lastName, city, dateOfBirth: born });
const tie = (id: string, personId: string, kind: string, relativeId: string, status: TieRecord['status'] = 'CONFIRMED'): TieRecord => ({
  id,
  status,
  kind,
  personId,
  relativeId,
  // the order the ties were confirmed in; the earliest one's person leads the family
  confirmedAt: `2026-11-0${id.slice(-1)}`,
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
  person('nameless', ' ', '', null),
];
const TIES = [
  tie('t1', 'maya', 'SPOUSE_OR_PARTNER', 'erik'),
  tie('t2', 'maya', 'PARENT', 'lars'),
  tie('t3', 'ingrid', 'CHILD', 'maya'),
  tie('t4', 'maya', 'CHILD', 'astrid'),
  tie('t5', 'tomas', 'SPOUSE_OR_PARTNER', 'ngozi'),
  tie('t6', 'jonas', 'OTHER', 'maya', 'SUGGESTED'),
  tie('t7', 'helena', 'SPOUSE_OR_PARTNER', 'tomas', 'UNDONE'),
  tie('t8', 'maya', 'OTHER', 'gone'),
];
const TO_CHECK: Record<string, number> = { lars: 2, astrid: 1, helena: 1 };

const cards = buildClientCards({ people: PEOPLE, ties: TIES, toCheckByPerson: TO_CHECK });

console.log(`Clients page, ${PEOPLE.length} made-up people, ${TIES.length} ties (5 confirmed between them, 1 suggested, 1 undone, 1 to a person not loaded)`);
console.log(`summary line: ${summaryWords(cards)}\n`);
console.log('card | under it | shown first | hidden behind "+N more" | to check');
for (const card of cards) {
  const shown = card.members.slice(0, SHOWN_ON_A_CARD).map((member) => member.name);
  const hidden = card.members.length - shown.length;
  console.log(`${card.title} | ${cardSublineWords(card)} | ${shown.join(', ')} | ${hidden} | ${card.toCheck === 0 ? 'none' : toCheckWords(card.toCheck)}`);
}

console.log('\nfamily tree, one line a row');
for (const card of cards.filter((one) => one.members.length > 1)) {
  console.log(`${card.title}:`);
  for (const row of familyTreeRows(card, TIES)) console.log(`  ${row.heading ?? '(the lead’s own row)'}: ${row.tiles.map((tile) => `${tile.name}${tile.word === null ? '' : ` [${tile.word}]`}`).join(', ')}`);
}

const onCards = cards.flatMap((card) => card.members.map((member) => member.id));
const family = (id: string) => cards.filter((card) => card.members.some((member) => member.id === id))[0];
const treeIds = (id: string) => familyTreeRows(family(id), TIES).flatMap((row) => row.tiles.map((tile) => tile.id));
const sum = (numbers: number[]) => numbers.reduce((total, one) => total + one, 0);
const CHECKS: [string, boolean][] = [
  ['every person is on exactly one card', [...onCards].sort().join() === PEOPLE.map((one) => one.id).sort().join()],
  ['a suggested tie joins nobody (Jonas has a card of his own)', family('jonas').members.length === 1],
  ['an undone tie joins nobody (Helena is not with the Okafors)', family('helena').members.length === 1 && family('tomas').members.length === 2],
  ['a tie to a person not loaded adds nobody', !onCards.includes('gone')],
  ['"to check" on the cards adds up to what the people have', sum(cards.map((card) => card.toCheck)) === sum(Object.values(TO_CHECK))],
  ['every member of a family is on its tree exactly once', [...treeIds('maya')].sort().join() === family('maya').members.map((member) => member.id).sort().join()],
  ['the search finds a family by a member hidden behind "+N more"', searchClientCards(cards, 'astrid')[0]?.members[0]?.name === 'Astrid Lindqvist'],
  ['a search for nobody finds no card', searchClientCards(cards, 'zebedee').length === 0],
  ['"Only with documents to check" keeps only cards with some', withDocumentsToCheck(cards).every((card) => card.toCheck > 0) && withDocumentsToCheck(cards).length === 2],
  ['a person with no name is not left blank', family('nameless').members[0].name !== ''],
];
console.log('\nrule | holds');
for (const [rule, holds] of CHECKS) console.log(`${rule} | ${holds ? 'yes' : 'NO'}`);
const broken = CHECKS.filter(([, holds]) => !holds).length;
console.log(`\n${CHECKS.length - broken} of ${CHECKS.length} rules hold`);
if (broken > 0) process.exit(1);
