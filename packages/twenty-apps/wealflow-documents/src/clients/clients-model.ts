// No server imports here: the Clients page bundles this file into the browser.
// #625: which people make a card, in what order, and how a family's tree is laid out. People only.
import { familiesFrom, type TieRecord } from '../family-ties/family-tie-rules.ts';
import { onlySaysBlank, PLAIN_BLANK_REASONS } from '../review/plain-blank.ts';

export type ClientPerson = { id: string; firstName: string; lastName: string; city: string; dateOfBirth: string | null };

export type ClientMember = { id: string; name: string; birthYear: number | null; generation: number; toCheck: number };

export type ClientCard = { key: string; leadId: string; title: string; city: string; members: ClientMember[]; toCheck: number };

export type TreeTile = ClientMember & { word: string | null };

export type TreeRow = { generation: number; heading: string | null; tiles: TreeTile[] };

export const SHOWN_ON_A_CARD = 2;

const UNNAMED = 'Unnamed client';

export const personName = (person: Pick<ClientPerson, 'firstName' | 'lastName'>): string =>
  [person.firstName, person.lastName].map((part) => part.trim()).filter((part) => part !== '').join(' ') || UNNAMED;

export const birthYearOf = (dateOfBirth: string | null): number | null => {
  const year = /^(\d{4})-\d{2}-\d{2}/.exec(dateOfBirth ?? '')?.[1];
  return year === undefined ? null : Number(year);
};

type Link = { to: string; step: number; kind: string; outward: boolean };

// What the relative is to the person, as a step between generations: a child is one below, a parent one above.
const STEP: Readonly<Record<string, number>> = { CHILD: 1, PARENT: -1 };

const linksOf = (ties: readonly TieRecord[], memberIds: ReadonlySet<string>): Map<string, Link[]> => {
  const links = new Map<string, Link[]>();
  const add = (from: string, link: Link) => links.set(from, [...(links.get(from) ?? []), link]);
  for (const tie of [...ties].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const personId = tie.personId ?? '';
    const relativeId = tie.relativeId ?? '';
    if (tie.status !== 'CONFIRMED' || personId === relativeId || !memberIds.has(personId) || !memberIds.has(relativeId)) continue;
    const step = STEP[tie.kind] ?? 0;
    add(personId, { to: relativeId, step, kind: tie.kind, outward: true });
    add(relativeId, { to: personId, step: -step, kind: tie.kind, outward: false });
  }
  return links;
};

type Reached = { generation: number; from: string | null; link: Link | null };

// Walks out from the lead over confirmed ties. The first way a person is reached sets their row.
const reach = (leadId: string, links: Map<string, Link[]>): Map<string, Reached> => {
  const reached = new Map<string, Reached>([[leadId, { generation: 0, from: null, link: null }]]);
  const queue = [leadId];
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index];
    const generation = reached.get(from)?.generation ?? 0;
    for (const link of links.get(from) ?? []) {
      if (reached.has(link.to)) continue;
      reached.set(link.to, { generation: generation + link.step, from, link });
      queue.push(link.to);
    }
  }
  return reached;
};

const byAge = (a: ClientMember, b: ClientMember): number =>
  a.generation - b.generation || (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);

// The last name most of the family carries; the lead's on a tie. A family with no last name is named by its first person.
const titleOf = (people: readonly ClientPerson[], lead: ClientPerson): string => {
  const counts = new Map<string, number>();
  for (const person of people) {
    const lastName = person.lastName.trim();
    if (lastName !== '') counts.set(lastName, (counts.get(lastName) ?? 0) + 1);
  }
  const most = Math.max(0, ...counts.values());
  const leadLastName = lead.lastName.trim();
  const lastName = counts.get(leadLastName) === most ? leadLastName : [...counts].filter(([, count]) => count === most).map(([name]) => name).sort()[0];
  return lastName === undefined || lastName === '' ? personName(lead) : `${lastName} family`;
};

export type ClientsInput = {
  people: readonly ClientPerson[];
  ties: readonly TieRecord[];
  // documents with a value still waiting for review, by the person they are attached to
  toCheckByPerson: Readonly<Record<string, number>>;
};

// One card per family (people joined by confirmed ties); a person with no confirmed tie is a card of their own.
export const buildClientCards = ({ people, ties, toCheckByPerson }: ClientsInput): ClientCard[] => {
  const byId = new Map(people.map((person) => [person.id, person]));
  const inFamily = new Set<string>();
  const groups: { leadId: string; ids: string[] }[] = [];
  for (const family of familiesFrom(ties)) {
    // a tie to someone this page could not load leaves the others as they are
    const ids = family.memberIds.filter((id) => byId.has(id));
    if (ids.length < 2) continue;
    for (const id of ids) inFamily.add(id);
    groups.push({ leadId: ids.includes(family.leadId) ? family.leadId : ids[0], ids });
  }
  for (const person of people) if (!inFamily.has(person.id)) groups.push({ leadId: person.id, ids: [person.id] });

  return groups.map(({ leadId, ids }) => cardOf(leadId, ids, byId, ties, toCheckByPerson)).sort((a, b) => a.title.localeCompare(b.title) || (a.key < b.key ? -1 : 1));
};

const cardOf = (leadId: string, ids: readonly string[], byId: ReadonlyMap<string, ClientPerson>, ties: readonly TieRecord[], toCheckByPerson: Readonly<Record<string, number>>): ClientCard => {
  const reached = reach(leadId, linksOf(ties, new Set(ids)));
  const familyPeople = ids.map((id) => byId.get(id) as ClientPerson);
  const lead = byId.get(leadId) as ClientPerson;
  const members = familyPeople
    .map((person): ClientMember => ({
      id: person.id,
      name: personName(person),
      birthYear: birthYearOf(person.dateOfBirth),
      generation: reached.get(person.id)?.generation ?? 0,
      toCheck: toCheckByPerson[person.id] ?? 0,
    }))
    .sort(byAge);
  return {
    key: [...ids].sort()[0],
    leadId,
    title: titleOf(familyPeople, lead),
    city: lead.city.trim() || (familyPeople.find((person) => person.city.trim() !== '')?.city.trim() ?? ''),
    members,
    toCheck: members.reduce((sum, member) => sum + member.toCheck, 0),
  };
};

// Who is in one person's family: the people a confirmed tie reaches from them, themselves included.
export const familyIdsOf = (personId: string, ties: readonly TieRecord[]): string[] =>
  familiesFrom(ties).find((family) => family.memberIds.includes(personId))?.memberIds ?? [personId];

// #626: the same family drawn around one person, for that person's own page. Null when the person was not loaded.
export const familyCardAround = (personId: string, { people, ties, toCheckByPerson }: ClientsInput): ClientCard | null => {
  const byId = new Map(people.map((person) => [person.id, person]));
  if (!byId.has(personId)) return null;
  const ids = familyIdsOf(personId, ties).filter((id) => byId.has(id));
  return cardOf(personId, ids, byId, ties, toCheckByPerson);
};

const wordsOf = (typed: string): string[] => typed.toLowerCase().trim().split(/\s+/).filter((word) => word !== '');

// Every typed word must be in one member's name. The members found come first, so a card shows why it is listed.
export const searchClientCards = (cards: readonly ClientCard[], typed: string): ClientCard[] => {
  const words = wordsOf(typed);
  if (words.length === 0) return [...cards];
  const fits = (member: ClientMember) => words.every((word) => member.name.toLowerCase().includes(word));
  return cards
    .filter((card) => card.members.some(fits))
    .map((card) => ({ ...card, members: [...card.members.filter(fits), ...card.members.filter((member) => !fits(member))] }));
};

export const withDocumentsToCheck = (cards: readonly ClientCard[]): ClientCard[] => cards.filter((card) => card.toCheck > 0);

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const peopleWords = (count: number): string => plural(count, 'person', 'people');

export const cardSublineWords = (card: ClientCard): string => [card.city, peopleWords(card.members.length)].filter((part) => part !== '').join(' · ');

export const summaryWords = (cards: readonly ClientCard[]): string =>
  `${plural(cards.length, 'family', 'families')} · ${peopleWords(cards.reduce((sum, card) => sum + card.members.length, 0))}`;

export const toCheckWords = (count: number): string => `${count} to check`;

export const memberDetailWords = (member: Pick<ClientMember, 'birthYear'>): string => (member.birthYear === null ? '' : `b. ${member.birthYear}`);

const ROW_HEADING: Readonly<Record<number, string>> = { [-2]: 'Grandparents', [-1]: 'Parents', 1: 'Children', 2: 'Grandchildren' };

const rowHeading = (generation: number): string | null =>
  generation === 0 ? null : (ROW_HEADING[generation] ?? (generation < 0 ? 'Earlier generations' : 'Later generations'));

// What the person reached is to the one they were reached from. Never a guess at anyone's gender.
const KIN: Readonly<Record<string, [outward: string, inward: string]>> = {
  SPOUSE_OR_PARTNER: ['Spouse or partner', 'Spouse or partner'],
  CHILD: ['Child', 'Parent'],
  PARENT: ['Parent', 'Child'],
};

const RELATIVE = 'Relative';

const kinWord = (link: Link): string => (KIN[link.kind] ?? [RELATIVE, RELATIVE])[link.outward ? 0 : 1];

const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

// The family's tree: one row a generation, the lead's row in the middle, each tile saying what it hangs by.
export const familyTreeRows = (card: ClientCard, ties: readonly TieRecord[]): TreeRow[] => {
  const reached = reach(card.leadId, linksOf(ties, new Set(card.members.map((member) => member.id))));
  const nameOf = new Map(card.members.map((member) => [member.id, member.name]));
  const tileOf = (member: ClientMember): TreeTile => {
    const how = reached.get(member.id);
    // only the lead has no word; someone joined through a person this page could not read is a relative
    if (how === undefined || how.link === null || how.from === null) return { ...member, word: member.id === card.leadId ? null : RELATIVE };
    const word = kinWord(how.link);
    return { ...member, word: how.from === card.leadId ? word : `${firstWord(nameOf.get(how.from) ?? '')}’s ${word.toLowerCase()}` };
  };
  const rank = (member: ClientMember): number => {
    if (member.id === card.leadId) return 0;
    const how = reached.get(member.id);
    return how?.from === card.leadId && how.link?.kind === 'SPOUSE_OR_PARTNER' ? 1 : 2;
  };
  const generations = [...new Set(card.members.map((member) => member.generation))].sort((a, b) => a - b);
  return generations.map((generation) => ({
    generation,
    heading: rowHeading(generation),
    tiles: card.members
      .filter((member) => member.generation === generation)
      .sort((a, b) => rank(a) - rank(b) || byAge(a, b))
      .map(tileOf),
  }));
};

export const treeSublineWords = (card: ClientCard): string =>
  card.members.length === 1
    ? [card.city, 'No confirmed family ties yet'].filter((part) => part !== '').join(' · ')
    : [card.city, peopleWords(card.members.length), 'choose someone to open their page'].filter((part) => part !== '').join(' · ');

// How the read of waiting values went: all of them, stopped at the page's cap, or not at all.
export type CountsRead = 'all' | 'capped' | 'failed';

// Said when the counts stopped at the cap. The filter leans on the counts, so it must not hide a family in silence.
export const cappedCountsWords = (onlyToCheck: boolean): string =>
  onlyToCheck
    ? 'More values are waiting than this page can count, so this filter may be missing some families.'
    : 'More values are waiting than this page can count, so “to check” may read low.';

// Documents with a value still waiting, counted once a person however many values wait on them.
// #926: a line found blank on the form waits for nobody, so it never makes a document "to check".
// Same text as BLANK_STATE (review/line-rows.ts); this file imports only the family rules.
export const BLANK_LINE_STATE = 'blank';
// #930: asked of the server, so blank lines take no room in the read. A fact with no state is
// named on its own: "not equal" alone would leave it out.
// export const NOT_A_BLANK_LINE = { or: [{ extractionState: { is: 'NULL' } }, { extractionState: { neq: BLANK_LINE_STATE } }] } as const;
// #1230: a blank whose reason asks a check (isSettledBlank, review/line-rows.ts) waits for a person too, so
// only the plain blanks are left out
export const NOT_A_BLANK_LINE = {
  or: [
    { extractionState: { is: 'NULL' } },
    { extractionState: { neq: BLANK_LINE_STATE } },
    { and: [{ holdReason: { is: 'NOT_NULL' } }, { not: { holdReason: { in: [...PLAIN_BLANK_REASONS] } } }] },
  ],
} as const;
// A PENDING value a person still has to decide, held or not. Clients and Upload both count by it.
// export const isValueToCheck = ({ extractionState }: { extractionState?: string | null }): boolean => extractionState !== BLANK_LINE_STATE;
export const isValueToCheck = ({ extractionState, holdReason }: { extractionState?: string | null; holdReason?: string | null }): boolean =>
  extractionState !== BLANK_LINE_STATE || !onlySaysBlank(holdReason);
export const countDocumentsToCheck = (
  pending: readonly { personId: string | null; documentId: string | null; extractionState?: string | null; holdReason?: string | null }[],
): Record<string, number> => {
  const documents = new Map<string, Set<string>>();
  for (const { personId, documentId, extractionState, holdReason } of pending) {
    if (!personId || !documentId || !isValueToCheck({ extractionState, holdReason })) continue;
    documents.set(personId, (documents.get(personId) ?? new Set<string>()).add(documentId));
  }
  return Object.fromEntries([...documents].map(([personId, ids]) => [personId, ids.size]));
};
