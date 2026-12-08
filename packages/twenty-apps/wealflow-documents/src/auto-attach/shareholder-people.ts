import {
  type Directory,
  type DirectoryCompany,
  type DirectoryPerson,
  type Holder,
  keyOf,
  type Link,
  linkedHolders,
  type OrgFact,
  PARTY_NAME_FIELD,
  personKeyOf,
  shareholdersFrom,
} from '../company/org-tree-model.ts';
import { foldName, GLUED_ORG_SUFFIXES, ORG_SUFFIXES } from '../company/company-name.ts';
import { type SourceFact, splitFullName } from '../person-from-documents/approved-person-values.ts';
import { type AttachDocument, autoRecordId, sureRead } from './attach-engine.ts';
import { ATTACH_SETTINGS, type AttachSetting } from './attach-settings.ts';
import { nameMatchByWords, personNameIdentity } from './person-subject.ts';

// #1152: a T2 on its company puts each person shareholder on one profile. Nothing is
// stored as a link: the Owners tab and the Corporate button link a row to the one person of its name
// (linkOf), so a row that links already needs nothing, and one with nobody of its name gets a new
// person. A company row is never made into a company. README, "One profile per person".

export type PartyFact = OrgFact & SourceFact;

export const SHAREHOLDER_WAIT_CODES = ['name_unsure', 'two_on_return', 'several_by_name', 'similar_name', 'not_clearly_person', 'create_refused'] as const;
export type ShareholderWait = (typeof SHAREHOLDER_WAIT_CODES)[number];

export type ShareholderDecision = { kind: 'linked' } | { kind: 'company' } | { kind: 'create' } | { kind: 'wait'; code: ShareholderWait };

export type ShareholderOutcome =
  | { outcome: 'skip'; code: 'no_seal_key' | 'not_found' | 'not_ready' | 'not_shareholder_family' | 'no_company' | 'read_failed' | 'list_incomplete' }
  | { outcome: 'done'; linked: number; companies: number; created: string[]; waits: ShareholderWait[] };

export type ShareholderDependencies = {
  secret: string | undefined;
  // #1253: the settings lines; ATTACH_SETTINGS when not given
  settings?: readonly AttachSetting[];
  loadDocument: (documentId: string, fields: readonly string[]) => Promise<AttachDocument | undefined>;
  listPartyFacts: (documentId: string) => Promise<{ facts: PartyFact[]; complete: boolean }>;
  listPeople: () => Promise<{ people: DirectoryPerson[]; complete: boolean }>;
  listCompanies: () => Promise<{ companies: DirectoryCompany[]; complete: boolean }>;
  // throws when fixedId is taken, a deleted person's included
  createPerson: (fixedId: string, name: { firstName: string; lastName: string }) => Promise<string>;
};

const fullNameOf = (person: DirectoryPerson) => `${person.firstName} ${person.lastName}`.trim();

// Words a person's name never holds: a legal form, a trust, a partnership, a family or holding name.
const NOT_PERSON_WORDS: ReadonlySet<string> = new Set([
  ...ORG_SUFFIXES,
  ...['trust', 'trusts', 'trustee', 'trustees', 'fiducie', 'partnership', 'partners', 'partner', 'societe', 'society', 'association'],
  ...['family', 'famille', 'holding', 'holdings', 'hldg', 'hldgs', 'gestion', 'estate', 'succession', 'group', 'groupe', 'fund', 'foundation', 'fondation'],
  ...['enterprise', 'enterprises', 'entreprises', 'investment', 'investments', 'placements', 'ventures', 'capital', 'management', 'mgmt'],
  ...['properties', 'property', 'realty', 'consulting', 'services', 'sons', 'brothers', 'bros', 'and', 'et', 'of', 'the'],
]);
// A professional corporation or trade. Whole words only, never as a cut-off ending: Tran and Dent are names.
const PROFESSION_WORDS: ReadonlySet<string> = new Set([
  ...['pc', 'professional', 'dentistry', 'dental', 'dentaire', 'medicine', 'medical', 'medecine', 'clinic', 'clinique', 'law', 'legal'],
  ...['pharmacy', 'pharmacie', 'accounting', 'engineering', 'construction', 'contracting', 'farms', 'farm', 'ranch', 'orchards'],
  ...['physiotherapy', 'chiropractic', 'optometry', 'veterinary', 'solutions', 'technologies', 'studio', 'design', 'agency'],
]);
const LEGAL_FORMS = [...ORG_SUFFIXES].filter((word) => word.length >= 3);
const oneLetterOff = (word: string, form: string) => word.length === form.length && [...word].filter((letter, index) => letter !== form[index]).length === 1;
const cutFrom = (last: string, word: string) => word.length > last.length && word.startsWith(last) && last.length >= 4;

// #1152 (CR-1): a new person only from a row that clearly reads as one: two to four words of letters,
// none of the words above, and no ending a legal form cut off ("Lt"), glued on, or a letter off ("Lid").
// Short surnames (Li, Ho, Ma) still read as people: only a legal form one letter short counts as cut.
export const readsAsPerson = (name: string): boolean => {
  const words = foldName(name);
  if (/[0-9&+/@#%]/.test(name) || words.length < 2 || words.length > 4 || words.some((word) => NOT_PERSON_WORDS.has(word) || PROFESSION_WORDS.has(word))) return false;
  const last = words[words.length - 1];
  if (last.length < 2 || [...NOT_PERSON_WORDS].some((word) => cutFrom(last, word))) return false;
  if (LEGAL_FORMS.some((form) => (form.length === last.length + 1 && form.startsWith(last)) || (form.length === 3 && oneLetterOff(last, form)))) return false;
  return !GLUED_ORG_SUFFIXES.some((suffix) => last.endsWith(suffix) && last.length - suffix.length >= 3);
};

// One row's decision. The link is linkedHolders' own, so what this counts as linked is what the
// Corporate button shows.
export const decideShareholder = (
  holder: Pick<Holder, 'name' | 'kind'>,
  link: Link | null,
  directory: Directory,
  { nameSure, twoOnReturn }: { nameSure: boolean; twoOnReturn: boolean },
): ShareholderDecision => {
  if (holder.kind === 'COMPANY') return { kind: 'company' };
  if (!nameSure) return { kind: 'wait', code: 'name_unsure' };
  if (twoOnReturn) return { kind: 'wait', code: 'two_on_return' };
  if (link !== null) return { kind: 'linked' };
  const byKey =
    directory.people.filter((person) => personKeyOf(fullNameOf(person)) === personKeyOf(holder.name)).length +
    directory.companies.filter((company) => keyOf(company.name) === keyOf(holder.name)).length;
  if (byKey > 1) return { kind: 'wait', code: 'several_by_name' };
  // the same person spelled another way ("Jean-Paul" and "Jean Paul") would not link, and a new one would be a second profile
  const alike = directory.people.some((person) => ['same', 'similar'].includes(nameMatchByWords(holder.name, fullNameOf(person))));
  if (alike) return { kind: 'wait', code: 'similar_name' };
  return readsAsPerson(holder.name) ? { kind: 'create' } : { kind: 'wait', code: 'not_clearly_person' };
};

const ROUTE = 'auto_attach_owners';

const attempted = async <TResult>(call: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await call();
  } catch (error) {
    console.warn(`${ROUTE}_call_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

// Codes and counts only: never a name.
const logged = (outcome: ShareholderOutcome): ShareholderOutcome => {
  const words =
    outcome.outcome === 'skip'
      ? `skip ${outcome.code}`
      : `done linked=${outcome.linked} companies=${outcome.companies} created=${outcome.created.length} waits=${outcome.waits.join(',') || '-'}`;
  console.log(`${ROUTE} ${words}`);
  return outcome;
};

const partyIndexOf = (holder: Holder): number => Number(holder.key.slice('row-'.length));

// A holder's name counts only as the engine's sure value: not held, not rejected, an edit only with its seal.
const nameSureOf = (holder: Holder, facts: readonly PartyFact[], secret: string): boolean => {
  const names = facts.filter((fact) => fact.fieldName === PARTY_NAME_FIELD && fact.partyIndex === partyIndexOf(holder));
  return names.length > 0 && names.every((fact) => sureRead(fact, secret).kind === 'value');
};

export const runShareholderPeople = async (documentId: string, dependencies: ShareholderDependencies): Promise<ShareholderOutcome> => {
  const { secret } = dependencies;
  if (secret === undefined) return logged({ outcome: 'skip', code: 'no_seal_key' });
  const document = await attempted(() => dependencies.loadDocument(documentId, []));
  if (document === undefined) return logged({ outcome: 'skip', code: 'not_found' });
  if (document.status !== 'READY') return logged({ outcome: 'skip', code: 'not_ready' });
  // const setting = ATTACH_SETTINGS.find((line) => line.enabled && line.family === document.documentFamily);
  const setting = (dependencies.settings ?? ATTACH_SETTINGS).find((line) => line.enabled && line.family === document.documentFamily);
  if (setting?.shareholderPeople !== true) return logged({ outcome: 'skip', code: 'not_shareholder_family' });
  const companyId = document.companyId ?? '';
  if (companyId.trim() === '') return logged({ outcome: 'skip', code: 'no_company' });

  const [facts, people, companies] = await Promise.all([
    attempted(() => dependencies.listPartyFacts(document.id)),
    attempted(() => dependencies.listPeople()),
    attempted(() => dependencies.listCompanies()),
  ]);
  if (facts === undefined || people === undefined || companies === undefined) return logged({ outcome: 'skip', code: 'read_failed' });
  if (!facts.complete || !people.complete || !companies.complete) return logged({ outcome: 'skip', code: 'list_incomplete' });

  const result = { linked: 0, companies: 0, created: [] as string[], waits: [] as ShareholderWait[] };
  const shareholders = shareholdersFrom(facts.facts);
  if (shareholders === null) return logged({ outcome: 'done', ...result });
  const directory: Directory = { people: people.people, companies: companies.companies };
  const counts = new Map<string, number>();
  for (const holder of shareholders.holders) counts.set(keyOf(holder.name), (counts.get(keyOf(holder.name)) ?? 0) + 1);

  for (const { holder, link } of linkedHolders(shareholders, directory)) {
    const decision = decideShareholder(holder, link, directory, {
      nameSure: nameSureOf(holder, facts.facts, secret),
      twoOnReturn: (counts.get(keyOf(holder.name)) ?? 0) > 1,
    });
    if (decision.kind === 'linked') result.linked += 1;
    else if (decision.kind === 'company') result.companies += 1;
    else if (decision.kind === 'wait') result.waits.push(decision.code);
    else {
      // the same id a T1 or notice of this name would make, so two files at once make one person
      const fixedId = autoRecordId('PERSON', personNameIdentity(holder.name), secret);
      const created = await attempted(() => dependencies.createPerson(fixedId, splitFullName(holder.name)));
      if (created === fixedId) {
        result.created.push(fixedId);
        continue;
      }
      // Another run made it first, or the id is a deleted person's, who is never brought back.
      const again = created === undefined ? await attempted(() => dependencies.listPeople()) : undefined;
      if (again?.people.some((person) => person.id === fixedId) === true) result.linked += 1;
      else result.waits.push('create_refused');
    }
  }
  return logged({ outcome: 'done', ...result });
};
