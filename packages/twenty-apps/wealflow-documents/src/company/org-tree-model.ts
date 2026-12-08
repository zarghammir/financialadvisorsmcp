// No server imports here: the company page's widget bundles this file into the browser.
// #1052: who owns a company, read from the Schedule 50 facts already stored on it. Reads only: it
// never makes a person or a company. README, "A company's owners".
import { type TreeRow, type TreeTile } from '../clients/clients-model.ts';
import { foldName, ORG_SUFFIXES } from './company-name.ts';
import { businessNumberRoot } from './match-company.ts';

export const PARTY_NAME_FIELD = 't2_schedule_50.parties.raw_name';
export const PARTY_SHARE_FIELD = 't2_schedule_50.parties.share_pct';
export const PARTY_CLASS_FIELD = 't2_schedule_50.parties.share_class';
export const PARTY_NUMBER_FIELD = 't2_schedule_50.parties.business_number';
// extract/t2-schedule-50.ts NO_PARTY_FIELD: Schedule 50 was read, yet no holder was
export const NO_PARTY_FIELD = 't2_schedule_50.parties';
export const YEAR_END_FIELD = 't2_schedule_50.tax_year_end';
export const OWNER_FIELDS = [PARTY_NAME_FIELD, PARTY_SHARE_FIELD, PARTY_CLASS_FIELD, PARTY_NUMBER_FIELD, NO_PARTY_FIELD, YEAR_END_FIELD];

// Past this many companies up a chain the page stops and says so.
export const MAX_CHAIN = 4;

export const COMPANY_TILE = 'company';
export const THIS_COMPANY = 'This company';

export type OrgFact = {
  id: string;
  fieldName: string;
  extractedValue: string | null;
  editedValue: string | null;
  status: string | null;
  holdReason: string | null;
  partyIndex: number | null;
  extractedDocumentId: string | null;
  pageNumber: number | null;
  // where the value was read on its page, as fractions of it
  boxX?: number | null;
  boxY?: number | null;
  boxWidth?: number | null;
  boxHeight?: number | null;
};

export type Check = { documentId: string; factId: string; pageNumber: number | null };
export type HolderKind = 'COMPANY' | 'PERSON';
// percent null: the row names a holder but no share was read. held: the value waits in Review.
export type Share = { shareClass: string; percent: string | null; held: boolean };
// numbered: the row prints a business number; root is its nine digits when they read.
export type Holder = { key: string; name: string; kind: HolderKind; numbered: boolean; root: string | null; shares: Share[]; check: Check | null };
export type Shareholders = { documentId: string; year: number | null; holders: Holder[]; noneRead: Check | null };

export type DirectoryPerson = { id: string; firstName: string; lastName: string };
export type DirectoryCompany = { id: string; name: string; businessNumber: string | null };
export type Directory = { people: readonly DirectoryPerson[]; companies: readonly DirectoryCompany[] };
export type Target = { objectNameSingular: 'person' | 'company'; id: string };

export const keyOf = (name: string): string => foldName(name).join(' ');
// #1152: a person's words in any order, so "TESTCASE AVERY" on a Schedule 50 is the client Avery Testcase
export const personKeyOf = (name: string): string => [...foldName(name)].sort().join(' ');

// A rejected value is no value; an edit is the value.
const valueOf = (fact: OrgFact): string | null => {
  if (fact.status === 'REJECTED') return null;
  const value = (fact.status === 'EDITED' ? (fact.editedValue ?? fact.extractedValue) : fact.extractedValue)?.trim() ?? '';
  return value === '' ? null : value;
};

const isHeld = (fact: OrgFact): boolean => (fact.status ?? 'PENDING') === 'PENDING' && (fact.holdReason ?? '').trim() !== '';

const checkOf = (fact: OrgFact): Check | null =>
  fact.extractedDocumentId === null ? null : { documentId: fact.extractedDocumentId, factId: fact.id, pageNumber: fact.pageNumber };

const yearOf = (facts: readonly OrgFact[]): number | null => {
  const years = new Set(
    facts.filter((fact) => fact.fieldName === YEAR_END_FIELD && fact.partyIndex === null).flatMap((fact) => {
      const year = /^(\d{4})-\d{2}-\d{2}/.exec(valueOf(fact) ?? '')?.[1];
      return year === undefined ? [] : [Number(year)];
    }),
  );
  return years.size === 1 ? [...years][0] : null;
};

const looksLikeCompany = (name: string): boolean => {
  const tokens = foldName(name);
  return tokens.length > 1 && ORG_SUFFIXES.has(tokens[tokens.length - 1]);
};

const percentOf = (share: Share): number => {
  const number = Number.parseFloat((share.percent ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(number) ? number : -1;
};

const largestShare = (holder: Holder): number => Math.max(-1, ...holder.shares.map(percentOf));

// The printed name a row cites: its page and box. Null when either is missing.
const nameBoxOf = (fact: OrgFact | undefined): string | null => {
  const parts = fact === undefined ? [] : [fact.pageNumber, fact.boxX, fact.boxY, fact.boxWidth, fact.boxHeight];
  return parts.length > 0 && parts.every((part) => typeof part === 'number') ? parts.join(':') : null;
};

// One document's holders, one a row. The reader gives one row a class, so a later row joins an
// earlier holder only when it cites the same printed name (page and box) and brings a class the
// holder lacks. Two people of one name are printed on two lines, so they stay two tiles.
const holdersOf = (facts: readonly OrgFact[]): Holder[] => {
  const rows = new Map<number, OrgFact[]>();
  for (const fact of facts) {
    if (fact.partyIndex === null) continue;
    rows.set(fact.partyIndex, [...(rows.get(fact.partyIndex) ?? []), fact]);
  }
  const holders: Holder[] = [];
  const nameBoxes = new Map<Holder, string | null>();
  for (const [partyIndex, row] of [...rows].sort(([left], [right]) => left - right)) {
    const factAt = (fieldName: string) => row.find((candidate) => candidate.fieldName === fieldName);
    const valueAt = (fieldName: string) => {
      const fact = factAt(fieldName);
      return fact === undefined ? null : valueOf(fact);
    };
    const name = valueAt(PARTY_NAME_FIELD);
    if (name === null || keyOf(name) === '') continue;
    const nameBox = nameBoxOf(factAt(PARTY_NAME_FIELD));
    const numbered = valueAt(PARTY_NUMBER_FIELD) !== null;
    const root = numbered ? (businessNumberRoot(valueAt(PARTY_NUMBER_FIELD)) ?? null) : null;
    const percent = valueAt(PARTY_SHARE_FIELD);
    const shareClass = valueAt(PARTY_CLASS_FIELD) ?? '';
    const shareFacts = [factAt(PARTY_SHARE_FIELD), factAt(PARTY_CLASS_FIELD)].filter((fact) => fact !== undefined);
    const share: Share = { shareClass, percent, held: shareFacts.some(isHeld) };
    const held = row.find(isHeld);
    const check = held === undefined ? null : checkOf(held);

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
      joins[0].check ??= check;
      continue;
    }
    const holder: Holder = { key: `row-${partyIndex}`, name, kind: numbered || looksLikeCompany(name) ? 'COMPANY' : 'PERSON', numbered, root, shares: [share], check };
    holders.push(holder);
    nameBoxes.set(holder, nameBox);
  }
  return holders.sort((left, right) => largestShare(right) - largestShare(left) || left.name.localeCompare(right.name, undefined, { numeric: true }));
};

// The latest T2 read for the company: its year, then its id, so two reads of one year still pick one.
export const shareholdersFrom = (facts: readonly OrgFact[]): Shareholders | null => {
  const byDocument = new Map<string, OrgFact[]>();
  for (const fact of facts) {
    if (fact.extractedDocumentId === null) continue;
    byDocument.set(fact.extractedDocumentId, [...(byDocument.get(fact.extractedDocumentId) ?? []), fact]);
  }
  const read = [...byDocument]
    .map(([documentId, own]) => {
      const noPartyFact = own.find((fact) => fact.fieldName === NO_PARTY_FIELD && fact.partyIndex === null && fact.status !== 'REJECTED');
      return { documentId, year: yearOf(own), holders: holdersOf(own), noneRead: noPartyFact === undefined ? null : checkOf(noPartyFact) };
    })
    .filter((one) => one.holders.length > 0 || one.noneRead !== null)
    .sort((left, right) => (right.year ?? -1) - (left.year ?? -1) || (left.documentId < right.documentId ? 1 : -1));
  return read[0] ?? null;
};

export type Link = { target: Target; byNumber: boolean };

// A row that prints a business number links only to the company with that number. Any other row
// links when exactly one person (words in any order) or company has the same folded name; such a
// link opens a page but never leads further up, as the name alone can't say it's the same company.
export const linkOf = (holder: Pick<Holder, 'name' | 'numbered' | 'root'>, directory: Directory): Link | null => {
  if (holder.numbered) {
    if (holder.root === null) return null;
    const found = directory.companies.filter((company) => businessNumberRoot(company.businessNumber) === holder.root);
    return found.length === 1 ? { target: { objectNameSingular: 'company', id: found[0].id }, byNumber: true } : null;
  }
  const key = keyOf(holder.name);
  if (key === '') return null;
  const found: Target[] = [
    ...directory.people
      .filter((person) => personKeyOf(`${person.firstName} ${person.lastName}`) === personKeyOf(holder.name))
      .map((person): Target => ({ objectNameSingular: 'person', id: person.id })),
    ...directory.companies.filter((company) => keyOf(company.name) === key).map((company): Target => ({ objectNameSingular: 'company', id: company.id })),
  ];
  return found.length === 1 ? { target: found[0], byNumber: false } : null;
};

// Each holder on one return with its link. The Clients page reads owners through this too, so both screens agree.
export const linkedHolders = (shareholders: Shareholders, directory: Directory): { holder: Holder; link: Link | null }[] => {
  // two holders of one name on a return are two people, so the name alone can't say which client is which
  const counts = new Map<string, number>();
  for (const holder of shareholders.holders) counts.set(keyOf(holder.name), (counts.get(keyOf(holder.name)) ?? 0) + 1);
  return shareholders.holders.map((holder) => ({ holder, link: !holder.numbered && (counts.get(keyOf(holder.name)) ?? 0) > 1 ? null : linkOf(holder, directory) }));
};

export const NOT_READ = 'share not read';
export const TO_CHECK = 'to check';

// Common and preferred are what the reader gives; an advisor's edit may name any class ("Class A").
export const shareWords = (share: Share): string => {
  if (share.percent === null) return share.held ? `${NOT_READ} (${TO_CHECK})` : NOT_READ;
  const percent = share.percent.endsWith('%') ? share.percent : `${share.percent}%`;
  const words = [percent, share.shareClass].filter((part) => part !== '').join(' ');
  return share.held ? `${words} (${TO_CHECK})` : words;
};

export const sourceWords = (year: number | null): string => (year === null ? 'T2, year not read' : `${year} T2`);

const KIND_WORDS: Readonly<Record<HolderKind, string>> = { COMPANY: 'Company', PERSON: 'Person' };

export type OrgTile = { target: Target | null; check: Check | null; name: string };

// Schedule 50 lists only holders of 10% or more, so a class may add to less; over 100 is a misread.
export type ClassTotal = { shareClass: string; percent: number };

export type OrgTree =
  | { kind: 'empty'; noneRead: Check | null }
  | {
      kind: 'tree';
      rows: TreeRow[];
      tiles: ReadonlyMap<string, OrgTile>;
      year: number | null;
      holders: number;
      // every shareholder name drawn, up the chain too, and how many of them link nowhere
      names: number;
      unlinked: number;
      totals: ClassTotal[];
      stopped: 'loop' | 'depth' | null;
    };

const ROW_HEADING: Readonly<Record<number, string>> = { [-1]: 'Shareholders', [-2]: 'Their shareholders' };
const rowHeading = (generation: number): string | null => (generation === 0 ? null : (ROW_HEADING[generation] ?? 'Further up'));

type Reaching = { companyId: string; name: string; tileId: string; seen: ReadonlySet<string> };

// The company at the bottom, its holders above it, and above a holder that is itself a company
// with its own T2 here, that company's holders, up to MAX_CHAIN.
export const buildOrgTree = async (input: {
  company: { id: string; name: string };
  directory: Directory;
  readFacts: (companyId: string) => Promise<readonly OrgFact[]>;
  maxChain?: number;
}): Promise<OrgTree> => {
  const maxChain = input.maxChain ?? MAX_CHAIN;
  const first = shareholdersFrom(await input.readFacts(input.company.id));
  if (first === null || first.holders.length === 0) return { kind: 'empty', noneRead: first?.noneRead ?? null };

  const tile = (id: string, name: string, generation: number, word: string | null): TreeTile => ({ id, name, birthYear: null, generation, toCheck: 0, word });
  const rows: TreeRow[] = [{ generation: 0, heading: null, tiles: [tile(COMPANY_TILE, input.company.name, 0, null)] }];
  const tiles = new Map<string, OrgTile>([[COMPANY_TILE, { target: null, check: null, name: input.company.name }]]);
  let stopped: 'loop' | 'depth' | null = null;
  let names = 0;
  let unlinked = 0;
  let ring: Reaching[] = [{ companyId: input.company.id, name: input.company.name, tileId: COMPANY_TILE, seen: new Set([input.company.id]) }];
  let read: Shareholders | null = first;

  for (let step = 1; ring.length > 0; step++) {
    const next: Reaching[] = [];
    const rowTiles: TreeTile[] = [];
    for (const from of ring) {
      const holders = step === 1 ? read : shareholdersFrom(await input.readFacts(from.companyId));
      if (holders === null) continue;
      for (const { holder, link } of linkedHolders(holders, input.directory)) {
        const id = `${from.tileId}/${holder.key}`;
        const target = link?.target ?? null;
        names += 1;
        if (target === null) unlinked += 1;
        const owns = step === 1 ? [] : [`of ${from.name}`];
        const kind = target === null ? holder.kind : target.objectNameSingular === 'company' ? 'COMPANY' : 'PERSON';
        const word = [KIND_WORDS[kind], [holder.shares.map(shareWords).join(', '), ...owns].filter((part) => part !== '').join(' '), sourceWords(holders.year)].filter((part) => part !== '').join(' · ');
        rowTiles.push(tile(id, holder.name, -step, word));
        tiles.set(id, { target, check: holder.check, name: holder.name });
        if (link === null || link.target.objectNameSingular !== 'company') continue;
        if (from.seen.has(link.target.id)) stopped ??= 'loop';
        else if (!link.byNumber) continue;
        else if (step === maxChain) stopped ??= 'depth';
        else next.push({ companyId: link.target.id, name: holder.name, tileId: id, seen: new Set([...from.seen, link.target.id]) });
      }
    }
    if (rowTiles.length > 0) rows.unshift({ generation: -step, heading: rowHeading(-step), tiles: rowTiles });
    ring = next;
    read = null;
  }
  return { kind: 'tree', rows, tiles, year: first.year, holders: first.holders.length, names, unlinked, totals: classTotals(first.holders), stopped };
};

// Only when every share of the class read and none waits in Review: a partial sum would mislead.
const classTotals = (holders: readonly Holder[]): ClassTotal[] => {
  const shares = holders.flatMap((holder) => holder.shares);
  const classes = [...new Set(shares.map((share) => share.shareClass))];
  return classes.flatMap((shareClass) => {
    const own = shares.filter((share) => share.shareClass === shareClass);
    if (own.some((share) => share.held || percentOf(share) < 0)) return [];
    const percent = Math.round(own.reduce((sum, share) => sum + percentOf(share), 0) * 100) / 100;
    return Math.abs(percent - 100) < 0.5 ? [] : [{ shareClass, percent }];
  });
};

export const ownersIntroWords = (tree: Extract<OrgTree, { kind: 'tree' }>): string => {
  const read = `${tree.holders === 1 ? '1 shareholder' : `${tree.holders} shareholders`}, read from the ${sourceWords(tree.year)}.`;
  const plural = tree.unlinked !== 1;
  const who = tree.unlinked === tree.names ? (tree.names === 1 ? 'This name isn’t' : 'None of these names is') : plural ? `${tree.unlinked} names here aren’t` : '1 name here isn’t';
  const unlinked = tree.unlinked === 0 ? '' : ` ${who} linked to a client yet, so ${plural ? 'their tiles don’t' : 'its tile doesn’t'} open.`;
  return `${read}${unlinked}`;
};

export const totalsWords = (totals: readonly ClassTotal[]): string | null => {
  if (totals.length === 0) return null;
  const sums = totals.map(({ shareClass, percent }) => [`${percent}%`, shareClass].filter((part) => part !== '').join(' ')).join(' and ');
  const under = totals.some(({ percent }) => percent < 100) ? ' Schedule 50 lists only holders of 10% or more.' : '';
  const over = totals.some(({ percent }) => percent > 100) ? ' Over 100% is a misread: check the T2.' : '';
  return `The listed shares add to ${sums}.${under}${over}`;
};

export const STOPPED_WORDS: Readonly<Record<'loop' | 'depth', string>> = {
  loop: 'The owners lead back to a company already shown, so the chain stops there.',
  depth: `The chain stops after ${MAX_CHAIN} companies up, so owners further up aren’t shown.`,
};
