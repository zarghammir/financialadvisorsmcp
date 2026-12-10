import { isDemoMode } from '../config.ts';
import type { WealFlowConfig } from '../config.ts';
import { readFiltered, readPage, type RawRecord } from '../crm.ts';
import { demoDirectory, demoFamily } from '../ui/demo/family.ts';
import { clientSourceFor, findOneClient, howManyMatch, pickMessage, withIgnored } from './client.ts';

// #1308: one client's family for the Family page. Reads only. It follows the WealFlow app's own rules
// (packages/twenty-apps/wealflow-documents, read, never imported):
// - people: confirmed family ties walked out from the client (clients/read-all.ts walkTies), laid out
//   one row a generation with what each person is to the one they hang by (clients-model.ts familyTreeRows);
// - companies: the latest T2's Schedule 50 holders, each linked to a family member when exactly one
//   person or company carries that name (company/org-tree-model.ts linkedHolders, clients/client-companies.ts).
// Nothing is written, made, merged or matched here.

// One demo switch for the whole server (config.ts), so the page and the CRM guard never disagree.
export const isDemo = (env: Record<string, string | undefined>): boolean => isDemoMode(env);

export type FamilyPerson = { id: string; firstName: string; lastName: string; dateOfBirth: string | null };
export type FamilyTie = { id: string; kind: string; personId: string | null; relativeId: string | null; confirmedAt: string | null };
export type FamilyCompanyRecord = { id: string; name: string };
// One Schedule 50 fact as stored. `value` is already the advisor's edit when there is one, null when rejected or empty.
export type ScheduleFact = {
  companyId: string;
  documentId: string;
  fieldName: string;
  value: string | null;
  partyIndex: number | null;
  nameBox: string | null;
  held: boolean;
  // An advisor rejected it: no value, and a rejected "no shareholders" says nothing (org-tree-model.ts shareholdersFrom).
  rejected: boolean;
};

export type FamilyInput = {
  clientId: string;
  people: readonly FamilyPerson[];
  ties: readonly FamilyTie[];
  tiesComplete: boolean;
  companies: readonly FamilyCompanyRecord[];
  facts: readonly ScheduleFact[];
  companiesRead: boolean;
  // For each printed owner name: every person (words in any order) and company (same folded name) in the
  // whole CRM that carries it (org-tree-model.ts linkOf). Null when the CRM could not be read whole in
  // time: then no owner is linked.
  holderMatches: ReadonlyMap<string, readonly string[]> | null;
};

// relation: what they are to the client, with no age (#1325: the words the model is told).
export type FamilyMemberView = { name: string; words: string; relation: string; isClient: boolean };
export type FamilyRowView = { heading: string | null; members: FamilyMemberView[] };
export type FamilyCompanyView = { name: string; words: string };
export type FamilyTreeView = {
  clientId: string;
  title: string;
  subline: string;
  companies: FamilyCompanyView[];
  rows: FamilyRowView[];
  notes: string[];
};

export class FamilyNotFound extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PARTY_NAME_FIELD = 't2_schedule_50.parties.raw_name';
export const PARTY_SHARE_FIELD = 't2_schedule_50.parties.share_pct';
export const PARTY_CLASS_FIELD = 't2_schedule_50.parties.share_class';
export const PARTY_NUMBER_FIELD = 't2_schedule_50.parties.business_number';
export const NO_PARTY_FIELD = 't2_schedule_50.parties';
export const YEAR_END_FIELD = 't2_schedule_50.tax_year_end';
const OWNER_FIELDS = [PARTY_NAME_FIELD, PARTY_SHARE_FIELD, PARTY_CLASS_FIELD, PARTY_NUMBER_FIELD, NO_PARTY_FIELD, YEAR_END_FIELD];

const MAX_RINGS = 8;
// The whole CRM is read to match the name of a company's owner, as the app does (org-tree-model.ts linkOf over its
// directory): a search would miss an accented namesake. Past this many people or companies, nothing links.
export const DIRECTORY_CAP = 4000;
// The whole name check gets one deadline; after it, nothing links and the page says so.
export const DIRECTORY_DEADLINE_MS = 20000;
const DIRECTORY_PAGE = 200;
const THIS_CLIENT = 'This client';
const RELATIVE = 'Relative';
const UNNAMED = 'Unnamed client';

// ---- names, as the app folds them (company/company-name.ts foldName, org-tree-model.ts keyOf/personKeyOf)

const ORG_SUFFIXES: ReadonlySet<string> = new Set(['inc', 'incorporated', 'ltd', 'limited', 'ltee', 'limitee', 'corp', 'corporation', 'co', 'company', 'llc', 'llp', 'lp', 'plc', 'enr']);

export const foldName = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/['’‐‑–-]/g, '')
    .split(/[^0-9a-z]+/)
    .filter((token) => token !== '');

export const keyOf = (name: string): string => foldName(name).join(' ');
export const personKeyOf = (name: string): string => [...foldName(name)].sort().join(' ');

const personName = (person: Pick<FamilyPerson, 'firstName' | 'lastName'>): string =>
  [person.firstName, person.lastName].map((part) => part.trim()).filter((part) => part !== '').join(' ') || UNNAMED;

// ---- people (clients-model.ts familyTreeRows)

type Link = { to: string; step: number; kind: string; outward: boolean };
type Reached = { generation: number; from: string | null; link: Link | null };

const STEP: Readonly<Record<string, number>> = { CHILD: 1, PARENT: -1 };
const KIN: Readonly<Record<string, [string, string]>> = {
  SPOUSE_OR_PARTNER: ['Spouse or partner', 'Spouse or partner'],
  CHILD: ['Child', 'Parent'],
  PARENT: ['Parent', 'Child'],
};
const ROW_HEADING: Readonly<Record<number, string>> = { [-2]: 'Grandparents', [-1]: 'Parents', 1: 'Children', 2: 'Grandchildren' };

const rowHeading = (generation: number): string | null =>
  generation === 0 ? null : (ROW_HEADING[generation] ?? (generation < 0 ? 'Earlier generations' : 'Later generations'));

const idOf = (value: string | null | undefined): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

// Who a confirmed tie reaches from the client, the client included (family-tie-rules.ts familiesFrom).
const familyIdsOf = (clientId: string, ties: readonly FamilyTie[]): Set<string> => {
  const ids = new Set([clientId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const tie of ties) {
      const personId = idOf(tie.personId);
      const relativeId = idOf(tie.relativeId);
      if (personId === null || relativeId === null || personId === relativeId) continue;
      if (ids.has(personId) !== ids.has(relativeId)) {
        ids.add(personId);
        ids.add(relativeId);
        grew = true;
      }
    }
  }
  return ids;
};

const linksOf = (ties: readonly FamilyTie[], memberIds: ReadonlySet<string>): Map<string, Link[]> => {
  const links = new Map<string, Link[]>();
  const add = (from: string, link: Link) => links.set(from, [...(links.get(from) ?? []), link]);
  for (const tie of [...ties].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const personId = tie.personId ?? '';
    const relativeId = tie.relativeId ?? '';
    if (personId === relativeId || !memberIds.has(personId) || !memberIds.has(relativeId)) continue;
    const step = STEP[tie.kind] ?? 0;
    add(personId, { to: relativeId, step, kind: tie.kind, outward: true });
    add(relativeId, { to: personId, step: -step, kind: tie.kind, outward: false });
  }
  return links;
};

const reach = (leadId: string, links: Map<string, Link[]>): Map<string, Reached> => {
  const reached = new Map<string, Reached>([[leadId, { generation: 0, from: null, link: null }]]);
  const queue = [leadId];
  for (let index = 0; index < queue.length; index += 1) {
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

const kinWord = (link: Link): string => (KIN[link.kind] ?? [RELATIVE, RELATIVE])[link.outward ? 0 : 1];
const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

export const ageOn = (dateOfBirth: string | null, now: Date): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth ?? '');
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const today = [now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate()];
  const age = today[0] - year - (today[1] < month || (today[1] === month && today[2] < day) ? 1 : 0);
  return age >= 0 && age < 130 ? age : null;
};

// The last name most of the family carries; the client's on a tie (clients-model.ts titleOf).
const titleOf = (people: readonly FamilyPerson[], lead: FamilyPerson): string => {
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

// ---- companies (org-tree-model.ts shareholdersFrom + linkedHolders)

// check: some fact on the row, the printed name included, is held for checking (org-tree-model.ts holder.check).
type Holder = { name: string; numbered: boolean; root: string | null; check: boolean; shares: Array<{ shareClass: string; percent: string | null; held: boolean }> };

const numberRoot = (value: string | null): string | null => {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(0, 9) : null;
};

const holdersOf = (facts: readonly ScheduleFact[]): Holder[] => {
  const rows = new Map<number, ScheduleFact[]>();
  for (const fact of facts) {
    if (fact.partyIndex === null) continue;
    rows.set(fact.partyIndex, [...(rows.get(fact.partyIndex) ?? []), fact]);
  }
  const holders: Holder[] = [];
  const nameBoxes = new Map<Holder, string | null>();
  for (const [, row] of [...rows].sort(([left], [right]) => left - right)) {
    const factAt = (fieldName: string) => row.find((candidate) => candidate.fieldName === fieldName);
    const valueAt = (fieldName: string) => factAt(fieldName)?.value ?? null;
    const name = valueAt(PARTY_NAME_FIELD);
    if (name === null || keyOf(name) === '') continue;
    const nameBox = factAt(PARTY_NAME_FIELD)?.nameBox ?? null;
    const numbered = valueAt(PARTY_NUMBER_FIELD) !== null;
    const root = numbered ? numberRoot(valueAt(PARTY_NUMBER_FIELD)) : null;
    const percent = valueAt(PARTY_SHARE_FIELD);
    const shareClass = valueAt(PARTY_CLASS_FIELD) ?? '';
    const held = [factAt(PARTY_SHARE_FIELD), factAt(PARTY_CLASS_FIELD)].some((fact) => fact?.held === true);
    const share = { shareClass, percent, held };
    const check = row.some((fact) => fact.held);
    const joins = shareClass === '' || percent === null || nameBox === null ? [] : holders.filter(
      (holder) =>
        nameBoxes.get(holder) === nameBox &&
        keyOf(holder.name) === keyOf(name) &&
        holder.numbered === numbered &&
        holder.root === root &&
        holder.shares.every((one) => one.shareClass !== '' && one.percent !== null && one.shareClass !== shareClass),
    );
    if (joins.length === 1) {
      joins[0].shares.push(share);
      joins[0].check ||= check;
      continue;
    }
    const holder: Holder = { name, numbered, root, check, shares: [share] };
    holders.push(holder);
    nameBoxes.set(holder, nameBox);
  }
  return holders;
};

const yearOf = (facts: readonly ScheduleFact[]): number | null => {
  const years = new Set(
    facts.filter((fact) => fact.fieldName === YEAR_END_FIELD && fact.partyIndex === null).flatMap((fact) => {
      const year = /^(\d{4})-\d{2}-\d{2}/.exec(fact.value ?? '')?.[1];
      return year === undefined ? [] : [Number(year)];
    }),
  );
  return years.size === 1 ? [...years][0] : null;
};

// The latest T2 read for one company: its year, then its id.
const latestHolders = (facts: readonly ScheduleFact[]): Holder[] => {
  const byDocument = new Map<string, ScheduleFact[]>();
  for (const fact of facts) byDocument.set(fact.documentId, [...(byDocument.get(fact.documentId) ?? []), fact]);
  const read = [...byDocument]
    .map(([documentId, own]) => ({
      documentId,
      year: yearOf(own),
      holders: holdersOf(own),
      noneRead: own.some((fact) => fact.fieldName === NO_PARTY_FIELD && fact.partyIndex === null && !fact.rejected),
    }))
    .filter((one) => one.holders.length > 0 || one.noneRead)
    .sort((left, right) => (right.year ?? -1) - (left.year ?? -1) || (left.documentId < right.documentId ? 1 : -1));
  return read[0]?.holders ?? [];
};

const shareWords = (holder: Holder): string => {
  const parts = holder.shares.map((share) => {
    if (share.percent === null) return share.held ? 'share not read (to check)' : 'share not read';
    const percent = share.percent.endsWith('%') ? share.percent : `${share.percent}%`;
    return [percent, share.shareClass].filter((part) => part !== '').join(' ') + (share.held ? ' (to check)' : '');
  });
  // a held name with no held share still says so, as the app's tile shows its check
  const nameHeld = holder.check && !holder.shares.some((share) => share.held);
  return parts.join(' and ') + (nameHeld ? ' (to check)' : '');
};

// Printed owner names that could name a family member, each kept as printed: a company is matched by
// the name's own word order, so "EXAMPLE, ROBIN" and "Robin Example" are two names to check.
export const holderNamesToCount = (facts: readonly ScheduleFact[], members: readonly FamilyPerson[]): string[] => {
  const memberKeys = new Set(members.map((person) => personKeyOf(`${person.firstName} ${person.lastName}`)));
  const names = new Set<string>();
  for (const fact of facts) {
    if (fact.fieldName !== PARTY_NAME_FIELD || fact.value === null) continue;
    const key = personKeyOf(fact.value);
    if (key !== '' && memberKeys.has(key)) names.add(fact.value);
  }
  return [...names];
};

// ---- the page's view

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const buildFamilyTree = (input: FamilyInput, now: Date = new Date()): FamilyTreeView => {
  const byId = new Map(input.people.map((person) => [person.id, person]));
  const lead = byId.get(input.clientId);
  if (lead === undefined) throw new FamilyNotFound('No client with that id');
  const ids = [...familyIdsOf(input.clientId, input.ties)].filter((id) => byId.has(id));
  const familyPeople = ids.map((id) => byId.get(id) as FamilyPerson);
  const reached = reach(input.clientId, linksOf(input.ties, new Set(ids)));
  const nameOf = new Map(familyPeople.map((person) => [person.id, personName(person)]));

  type Member = { id: string; name: string; birthYear: number | null; generation: number; age: number | null };
  const members: Member[] = familyPeople.map((person) => ({
    id: person.id,
    name: personName(person),
    birthYear: Number(/^(\d{4})/.exec(person.dateOfBirth ?? '')?.[1] ?? Number.NaN) || null,
    generation: reached.get(person.id)?.generation ?? 0,
    age: ageOn(person.dateOfBirth, now),
  }));
  const byAge = (a: Member, b: Member): number =>
    a.generation - b.generation || (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
  const rank = (member: Member): number => {
    if (member.id === input.clientId) return 0;
    const how = reached.get(member.id);
    return how?.from === input.clientId && how.link?.kind === 'SPOUSE_OR_PARTNER' ? 1 : 2;
  };
  const wordOf = (member: Member): string => {
    if (member.id === input.clientId) return THIS_CLIENT;
    const how = reached.get(member.id);
    if (how === undefined || how.link === null || how.from === null) return RELATIVE;
    const word = kinWord(how.link);
    return how.from === input.clientId ? word : `${firstWord(nameOf.get(how.from) ?? '')}’s ${word.toLowerCase()}`;
  };
  const generations = [...new Set(members.map((member) => member.generation))].sort((a, b) => a - b);
  const rows: FamilyRowView[] = generations.map((generation) => ({
    heading: rowHeading(generation),
    members: members
      .filter((member) => member.generation === generation)
      .sort((a, b) => rank(a) - rank(b) || byAge(a, b))
      .map((member) => ({
        name: member.name,
        words: [wordOf(member), member.age === null ? '' : `age ${member.age}`].filter((part) => part !== '').join(' · '),
        relation: wordOf(member),
        isClient: member.id === input.clientId,
      })),
  }));

  // A company belongs here when its latest Schedule 50 names a family member, linked by the app's rule.
  const memberByKey = new Map<string, string[]>();
  for (const person of familyPeople) {
    const key = personKeyOf(`${person.firstName} ${person.lastName}`);
    memberByKey.set(key, [...(memberByKey.get(key) ?? []), person.id]);
  }
  const factsByCompany = new Map<string, ScheduleFact[]>();
  for (const fact of input.companiesRead ? input.facts : []) factsByCompany.set(fact.companyId, [...(factsByCompany.get(fact.companyId) ?? []), fact]);
  const companies: FamilyCompanyView[] = [];
  for (const company of [...input.companies].sort((left, right) => left.name.localeCompare(right.name))) {
    const holders = latestHolders(factsByCompany.get(company.id) ?? []);
    const sameName = new Map<string, number>();
    for (const holder of holders) sameName.set(keyOf(holder.name), (sameName.get(keyOf(holder.name)) ?? 0) + 1);
    const owners: string[] = [];
    for (const holder of holders) {
      if (holder.numbered || (sameName.get(keyOf(holder.name)) ?? 0) > 1) continue;
      const key = personKeyOf(holder.name);
      const family = memberByKey.get(key) ?? [];
      // linkOf: exactly one person or company in the whole CRM has this printed name, and it is this family member
      const matches = input.holderMatches?.get(holder.name) ?? [];
      if (family.length !== 1 || matches.length !== 1 || matches[0] !== family[0]) continue;
      owners.push(`${firstWord(nameOf.get(family[0]) ?? '')} ${shareWords(holder)}`);
    }
    if (owners.length > 0) companies.push({ name: company.name.trim() || 'Unnamed company', words: `Company · owned by ${owners.join(', ')}` });
  }

  const notes: string[] = [];
  if (!input.tiesComplete) notes.push('There are more family ties than this page can read, so someone may be missing here.');
  if (!input.companiesRead) notes.push('Company owners could not all be read, so a company may be missing here.');
  else if (input.holderMatches === null) notes.push('Company owners could not be matched to the family, so a company may be missing here.');
  if (familyPeople.length === 1) notes.push('No confirmed family ties yet. Suggested ties are confirmed on the client’s page in WealFlow.');

  const subline = [plural(familyPeople.length, 'person', 'people'), companies.length > 0 ? plural(companies.length, 'company', 'companies') : '']
    .filter((part) => part !== '')
    .join(' · ');
  return { clientId: input.clientId, title: titleOf(familyPeople, lead), subline, companies, rows, notes };
};

// What the model is told: member names only (people, then companies).
export const familyNames = (tree: FamilyTreeView): string[] => [
  ...tree.rows.flatMap((row) => row.members.map((member) => member.name)),
  ...tree.companies.map((company) => company.name),
];

const FIXED_WORDS: ReadonlySet<string> = new Set([THIS_CLIENT, RELATIVE, ...Object.values(KIN).flat()]);
const lowerFixed = (words: string): string => (FIXED_WORDS.has(words) ? words.toLowerCase() : words);

// #1325: what the model is told: each member, what they are to the client (spouse, child) and their age, as the page
// shows them (only the SIN is hidden; the client page's text gives the birthday too), and each company with its owners'
// shares. No id and no tax value.
const saidWords = (words: string): string => words.split(' · ').map(lowerFixed).join(', ');
export const familyText = (tree: FamilyTreeView): string => {
  const people = tree.rows.flatMap((row) => row.members.map((member) => `${member.name} (${saidWords(member.words)})`));
  const companies = tree.companies.map((company) => `${company.name} (${company.words.replace(/^Company · /, '')})`);
  return [`${tree.title}: ${people.join(', ')}.`, companies.length === 0 ? '' : `Companies: ${companies.join('; ')}.`, ...tree.notes]
    .filter((part) => part !== '')
    .join(' ');
};

// ---- the CRM read

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const quoted = (ids: readonly string[]): string => ids.map((id) => `"${id}"`).join(',');

const toPerson = (record: RawRecord): FamilyPerson => {
  const name = typeof record.name === 'object' && record.name !== null ? (record.name as RawRecord) : {};
  return { id: text(record.id), firstName: text(name.firstName), lastName: text(name.lastName), dateOfBirth: textOrNull(record.dateOfBirth) };
};

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// A rejected value is no value; an edit is the value (org-tree-model.ts valueOf).
const toFact = (record: RawRecord): ScheduleFact | null => {
  const companyId = textOrNull(record.companyId);
  const documentId = textOrNull(record.extractedDocumentId);
  if (companyId === null || documentId === null) return null;
  const status = textOrNull(record.status);
  const raw = status === 'REJECTED' ? null : status === 'EDITED' ? (textOrNull(record.editedValue) ?? textOrNull(record.extractedValue)) : textOrNull(record.extractedValue);
  const box = [record.pageNumber, record.boxX, record.boxY, record.boxWidth, record.boxHeight].map(numberOrNull);
  return {
    companyId,
    documentId,
    fieldName: text(record.fieldName),
    value: raw === null ? null : raw.trim() || null,
    partyIndex: numberOrNull(record.partyIndex),
    nameBox: box.every((part) => part !== null) ? box.join(':') : null,
    held: (status ?? 'PENDING') === 'PENDING' && (textOrNull(record.holdReason) ?? '').trim() !== '',
    rejected: status === 'REJECTED',
  };
};

const TIE_FIELDS = 'id,kind,status,confirmedAt,person,relative';
const PERSON_FIELDS = 'id,name,dateOfBirth';
const FACT_FIELDS = 'id,fieldName,extractedValue,editedValue,status,holdReason,partyIndex,pageNumber,boxX,boxY,boxWidth,boxHeight,extractedDocument,company';

// Who in the whole CRM carries each printed owner name, as the app's linkOf checks one holder: people
// by the name's words in any order, companies by its folded name in its own order. Keyed by the name as printed.
export const matchHolderNames = (
  names: readonly string[],
  people: readonly Pick<FamilyPerson, 'id' | 'firstName' | 'lastName'>[],
  companies: readonly FamilyCompanyRecord[],
): Map<string, string[]> => {
  const matches = new Map<string, string[]>();
  for (const name of names) {
    matches.set(name, [
      ...people.filter((one) => personKeyOf(`${one.firstName} ${one.lastName}`) === personKeyOf(name)).map((one) => one.id),
      ...companies.filter((one) => keyOf(one.name) === keyOf(name)).map((one) => one.id),
    ]);
  }
  return matches;
};

// Every id and name in one collection, or null: over the cap (known from the first page's count), out of
// time, or an answer without a count.
const readWhole = async (config: WealFlowConfig, collection: string, cap: number, inTime: () => boolean): Promise<RawRecord[] | null> => {
  const records: RawRecord[] = [];
  let after: string | null = null;
  for (;;) {
    if (!inTime()) return null;
    const page = await readPage(config, collection, { fields: 'id,name', limit: DIRECTORY_PAGE, after });
    if (!Number.isInteger(page.totalCount) || page.totalCount > cap) return null;
    records.push(...page.records);
    if (records.length > cap) return null;
    if (!page.hasNextPage || page.endCursor === null) return records;
    if (page.records.length === 0) return null;
    after = page.endCursor;
  }
};

const readHolderMatches = async (
  config: WealFlowConfig,
  names: readonly string[],
  cap: number,
  deadlineMs: number,
): Promise<Map<string, string[]> | null> => {
  if (names.length === 0) return new Map();
  let open = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
  });
  const work = (async () => {
    const people = await readWhole(config, 'people', cap, () => open);
    // people already over the cap: companies are not read
    if (people === null) return null;
    const companies = await readWhole(config, 'companies', cap, () => open);
    if (companies === null) return null;
    return matchHolderNames(names, people.map(toPerson), companies.map((record) => ({ id: text(record.id), name: text(record.name) })));
  })().catch(() => null);
  try {
    return await Promise.race([work, late]);
  } finally {
    // no page is asked for after the answer, or the deadline
    open = false;
    clearTimeout(timer);
  }
};

type DirectoryLimits = { cap: number; deadlineMs: number };

const readFromCrm = async (config: WealFlowConfig, clientId: string, limits: DirectoryLimits): Promise<FamilyInput> => {
  // The client's family without reading every tie: the confirmed ties that touch them, then those
  // that touch the people those name, until a ring adds nobody new.
  const ties = new Map<string, FamilyTie>();
  const seen = new Set([clientId]);
  let ring = [clientId];
  let tiesComplete = true;
  for (let step = 0; ring.length > 0; step += 1) {
    if (step === MAX_RINGS) {
      tiesComplete = false;
      break;
    }
    const filter = `and(status[eq]:CONFIRMED,or(personId[in]:[${quoted(ring)}],relativeId[in]:[${quoted(ring)}]))`;
    const records = await readFiltered(config, 'familyTies', TIE_FIELDS, filter);
    ring = [];
    for (const record of records) {
      const tie: FamilyTie = { id: text(record.id), kind: text(record.kind), personId: textOrNull(record.personId), relativeId: textOrNull(record.relativeId), confirmedAt: textOrNull(record.confirmedAt) };
      if (text(record.status) !== 'CONFIRMED' || tie.id === '') continue;
      ties.set(tie.id, tie);
      for (const id of [tie.personId, tie.relativeId]) {
        if (id === null || seen.has(id) || !UUID.test(id)) continue;
        seen.add(id);
        ring.push(id);
      }
    }
  }
  const people = (await readFiltered(config, 'people', PERSON_FIELDS, `id[in]:[${quoted([...seen])}]`)).map(toPerson);
  if (!people.some((person) => person.id === clientId)) throw new FamilyNotFound('No client with that id');

  let facts: ScheduleFact[] = [];
  let companies: FamilyCompanyRecord[] = [];
  let companiesRead = true;
  let holderMatches: Map<string, string[]> | null = new Map();
  try {
    facts = (await readFiltered(config, 'extractedFacts', FACT_FIELDS, `fieldName[in]:[${quoted(OWNER_FIELDS)}]`))
      .map(toFact)
      .filter((fact): fact is ScheduleFact => fact !== null);
    const companyIds = [...new Set(facts.map((fact) => fact.companyId))].filter((id) => UUID.test(id));
    if (companyIds.length > 0) {
      companies = (await readFiltered(config, 'companies', 'id,name', `id[in]:[${quoted(companyIds)}]`)).map((record) => ({ id: text(record.id), name: text(record.name) }));
    }
  } catch {
    // A failed or capped read is no read: an older T2 could name a former owner.
    companiesRead = false;
    facts = [];
    companies = [];
  }
  if (companiesRead) holderMatches = await readHolderMatches(config, holderNamesToCount(facts, people), limits.cap, limits.deadlineMs);
  return { clientId, people, ties: [...ties.values()], tiesComplete, companies, facts, companiesRead, holderMatches };
};

// The demo family runs through the same rules as a real one, and never touches the CRM. #1325: it centres on the
// client asked for, as a real family does; someone outside the family is not found, as in WealFlow.
export const demoFamilyInput = (clientId: string): FamilyInput => {
  const family = demoFamily();
  const id = clientId.trim().toLowerCase();
  if (!family.people.some((person) => person.id === id)) throw new FamilyNotFound('No client with that id');
  const directory = demoDirectory();
  const holderMatches = matchHolderNames(holderNamesToCount(family.facts, family.people), directory.people, directory.companies);
  return { ...family, clientId: id, tiesComplete: true, companiesRead: true, holderMatches };
};

// The demo company's owners who are clients, in printed order, by the same rule as readCompanyOwners.
const demoCompanyOwners = (companyId: string): Array<{ id: string; name: string }> => {
  const family = demoFamily();
  const holders = latestHolders(family.facts.filter((fact) => fact.companyId === companyId));
  const sameName = new Map<string, number>();
  for (const holder of holders) sameName.set(keyOf(holder.name), (sameName.get(keyOf(holder.name)) ?? 0) + 1);
  const named = holders.filter((holder) => !holder.numbered && sameName.get(keyOf(holder.name)) === 1);
  const directory = demoDirectory();
  const matches = matchHolderNames(named.map((holder) => holder.name), directory.people, directory.companies);
  return named.flatMap((holder) => {
    const ids = matches.get(holder.name) ?? [];
    const owner = ids.length === 1 ? directory.people.find((person) => person.id === ids[0]) : undefined;
    return owner === undefined ? [] : [{ id: owner.id, name: personName(owner) }];
  });
};

export const readFamilyTree = async (
  config: WealFlowConfig,
  rawClientId: string,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
  options: { directoryCap?: number; directoryDeadlineMs?: number } = {},
): Promise<FamilyTreeView> => {
  const clientId = rawClientId.trim();
  if (isDemo(env) || config.demo === true) return buildFamilyTree(demoFamilyInput(clientId), now);
  if (!UUID.test(clientId)) throw new FamilyNotFound('clientId must be a client id as find_client returns it');
  return buildFamilyTree(await readFromCrm(config, clientId.toLowerCase(), {
    cap: options.directoryCap ?? DIRECTORY_CAP,
    deadlineMs: options.directoryDeadlineMs ?? DIRECTORY_DEADLINE_MS,
  }), now);
};

// ---- #1323: the family from a name, a company, or an id (the one client finder, src/finder.ts)

// A company's owners who are clients: the latest T2's Schedule 50 holders that link to exactly one person in the whole
// CRM, by the same rule the family page links a company to a family (org-tree-model.ts linkOf). Printed order.
export const readCompanyOwners = async (
  config: WealFlowConfig,
  companyId: string,
  limits: DirectoryLimits = { cap: DIRECTORY_CAP, deadlineMs: DIRECTORY_DEADLINE_MS },
): Promise<Array<{ id: string; name: string }>> => {
  const facts = (await readFiltered(config, 'extractedFacts', FACT_FIELDS, `and(companyId[eq]:"${companyId}",fieldName[in]:[${quoted(OWNER_FIELDS)}])`))
    .map(toFact)
    .filter((fact): fact is ScheduleFact => fact !== null && fact.companyId === companyId);
  const holders = latestHolders(facts);
  const sameName = new Map<string, number>();
  for (const holder of holders) sameName.set(keyOf(holder.name), (sameName.get(keyOf(holder.name)) ?? 0) + 1);
  const names = holders.filter((holder) => !holder.numbered && sameName.get(keyOf(holder.name)) === 1).map((holder) => holder.name);
  if (names.length === 0) return [];
  const matches = await readHolderMatches(config, names, limits.cap, limits.deadlineMs);
  if (matches === null) return [];
  const single = [...new Set(names.flatMap((name) => {
    const ids = matches.get(name) ?? [];
    return ids.length === 1 && UUID.test(ids[0]) ? [ids[0]] : [];
  }))];
  if (single.length === 0) return [];
  const people = (await readFiltered(config, 'people', PERSON_FIELDS, `id[in]:[${quoted(single)}]`)).map(toPerson);
  return single.flatMap((ownerId) => {
    const owner = people.find((one) => one.id === ownerId);
    return owner === undefined ? [] : [{ id: ownerId, name: personName(owner) }];
  });
};

// companyId: the client asked for was a company (#1370: never linked as family)
export type FamilyOpened = { tree: FamilyTreeView; companyId?: string } | { message: string };

const noOwner = (company: string): string =>
  `${company} is a company, and no owner on its latest T2 is linked to a client in WealFlow yet, so there is no family to show. `
  + 'The company’s own page shows its documents and values.';

// A company's family: its owners' family, from its latest T2. The demo company is the Chen family's.
const companyFamily = async (
  config: WealFlowConfig,
  company: { id: string; name: string },
  env: Record<string, string | undefined>,
  now: Date,
  limits: DirectoryLimits,
): Promise<FamilyOpened> => {
  const owners = isDemo(env) || config.demo === true ? demoCompanyOwners(company.id) : await readCompanyOwners(config, company.id, limits);
  if (owners.length === 0) return { message: noOwner(company.name) };
  const tree = await readFamilyTree(config, owners[0].id, env, now, { directoryCap: limits.cap, directoryDeadlineMs: limits.deadlineMs });
  return { tree: { ...tree, notes: [`${company.name} is a company. This is the family of its owner ${owners[0].name}, from its latest T2.`, ...tree.notes] }, companyId: company.id };
};

// "Show the family of <client>": a person's name, a company's name, or an id. Several clients match: the advisor
// picks (names only). Nothing matches: the closest names.
export const openFamilyTree = async (
  config: WealFlowConfig,
  asked: string,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
  options: { directoryCap?: number; directoryDeadlineMs?: number } = {},
): Promise<FamilyOpened> => {
  const limits = { cap: options.directoryCap ?? DIRECTORY_CAP, deadlineMs: options.directoryDeadlineMs ?? DIRECTORY_DEADLINE_MS };
  const found = await findOneClient(clientSourceFor(config, env), asked);
  if (found.found === 'none') return { message: found.message };
  if (found.found === 'pick') {
    return { message: found.partial ? pickMessage(found) : withIgnored(howManyMatch(found, { names: true, ask: 'Ask the advisor which one they mean.' }), found.ignored) };
  }
  const id = text(found.record.id).toLowerCase();
  if (found.kind === 'company') return companyFamily(config, { id, name: text(found.record.name).trim() || 'This company' }, env, now, limits);
  return { tree: await readFamilyTree(config, id, env, now, options) };
};
