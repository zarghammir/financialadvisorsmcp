import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  LAST_NAME_HINTS,
  lastNameHints,
  lastNameHintsToFetch,
  type NameSearchFilter,
  nameSearchFilter,
  notListedAbove,
  sameLastNameFilter,
  searchWords,
} from '../client-name-search.ts';

// Synthetic only: the mockup's made-up names.
type Client = { firstName: string; lastName: string };
const CLIENTS: Client[] = [
  { firstName: 'Maya', lastName: 'Lindqvist' },
  { firstName: 'Mara', lastName: 'Lindqvist' },
  { firstName: 'Tomas', lastName: 'Okafor' },
  { firstName: 'Lind', lastName: 'Maya' },
];

// What the workspace does with an ilike pattern: % is any text, a backslash makes the next character plain.
const like = (pattern: string, value: string): boolean => {
  const source = pattern.replace(/\\(.)|%|_|[.*+?^${}()|[\]]/g, (found, plain: string | undefined) =>
    plain !== undefined ? plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : found === '%' ? '.*' : found === '_' ? '.' : `\\${found}`,
  );
  return new RegExp(`^${source}$`, 'i').test(value);
};

const found = (filter: NameSearchFilter | undefined, clients: Client[] = CLIENTS): string[] =>
  filter === undefined
    ? []
    : clients
        .filter((client) =>
          filter.and.every(({ or }) => or.some((part) => ('firstName' in part.name ? like(part.name.firstName.ilike, client.firstName) : like(part.name.lastName.ilike, client.lastName)))),
        )
        .map((client) => `${client.firstName} ${client.lastName}`);

describe('searching clients by name in the "Who is this for?" box (#676)', () => {
  // CR-1 finding A: the whole typed text was matched against one name, so a full name found nobody.
  it('a first and a last name typed together find the client', () => {
    assert.deepEqual(found(nameSearchFilter('Maya Lindqvist')), ['Maya Lindqvist']);
    assert.deepEqual(found(nameSearchFilter('  lindqvist   maya ')), ['Maya Lindqvist']);
    assert.deepEqual(found(nameSearchFilter('may lind')), ['Maya Lindqvist', 'Lind Maya']);
  });

  it('one word still finds everyone with it in either name', () => {
    assert.deepEqual(found(nameSearchFilter('lind')), ['Maya Lindqvist', 'Mara Lindqvist', 'Lind Maya']);
    assert.deepEqual(found(nameSearchFilter('okafor')), ['Tomas Okafor']);
  });

  it('NEGATIVE: every word must match, so a wrong first name finds nobody', () => {
    assert.deepEqual(found(nameSearchFilter('Tomas Lindqvist')), []);
    assert.deepEqual(found(nameSearchFilter('Maya Lindqvist Okafor')), []);
  });

  it('nothing typed searches nothing, and the wildcard characters are searched as typed', () => {
    assert.equal(nameSearchFilter('   '), undefined);
    assert.deepEqual(found(nameSearchFilter('%')), []);
    assert.deepEqual(found(nameSearchFilter('_aya')), []);
    assert.deepEqual(found(nameSearchFilter('100%'), [{ firstName: '100%', lastName: 'Sure' }]), ['100% Sure']);
    assert.equal(searchWords('a b c d e f').length, 4);
  });

  it('the last-name hint is the whole last name in any capitals, never a part of one', () => {
    const hinted = (lastName: string) => {
      const filter = sameLastNameFilter(lastName);
      return filter === undefined ? [] : CLIENTS.filter((client) => like(filter.name.lastName.ilike, client.lastName)).map((client) => client.firstName);
    };
    assert.deepEqual(hinted(' LINDQVIST '), ['Maya', 'Mara']);
    // NEGATIVE: "Lind" is not "Lindqvist", and one letter says too little
    assert.deepEqual(hinted('Lind'), []);
    assert.equal(sameLastNameFilter('L'), undefined);
    assert.equal(sameLastNameFilter(''), undefined);
  });

  it('the box searches with these filters and no other', () => {
    const box = readFileSync(new URL('../../components/who-is-this-for.tsx', import.meta.url), 'utf8');
    assert.match(box, /findPeople\(filter\)/);
    assert.match(box, /findPeople\(sameLastName, lastNameHintsToFetch\(suggestedIds\.length\)\)/);
    assert.equal(box.match(/findPeople\(/g)?.length, 2);
    assert.doesNotMatch(box, /ilike/);
    assert.match(box, /setPossible\(lastNameHints\(hints, suggestedIds\)\)/);
    assert.match(box, /notListedAbove\(found, listedIds\)/);
    assert.match(box, /choices=\{foundBelow\.map/);
  });

  // CR-1 note L: suggested clients left after the cut, so a common last name showed fewer hints than exist.
  it('last-name hints drop the suggested clients before the cut, and say when more exist', () => {
    const people = (count: number) => Array.from({ length: count }, (_unused, index) => ({ id: `p${index}` }));
    assert.equal(lastNameHintsToFetch(2), LAST_NAME_HINTS + 3);
    const crowded = lastNameHints(people(lastNameHintsToFetch(2)), ['p0', 'p1']);
    assert.deepEqual(crowded.shown.map((person) => person.id), ['p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
    assert.equal(crowded.more, true);
    // NEGATIVE: exactly a full list, or fewer, is not "more"
    assert.equal(lastNameHints(people(LAST_NAME_HINTS + 2), ['p0', 'p1']).more, false);
    assert.deepEqual(lastNameHints(people(2), ['p0', 'p1']), { shown: [], more: false });
  });

  // CR-1 note K: one row and one pair of buttons for a client.
  it('a client already listed above is left out of the search results', () => {
    assert.deepEqual(notListedAbove([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['b']), [{ id: 'a' }, { id: 'c' }]);
    assert.deepEqual(notListedAbove([{ id: 'b' }], ['b']), []);
    assert.deepEqual(notListedAbove([{ id: 'a' }], []), [{ id: 'a' }]);
  });

  it('is safe for the browser bundle: it imports nothing', () => {
    const source = readFileSync(new URL('../client-name-search.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^import /m);
  });
});
