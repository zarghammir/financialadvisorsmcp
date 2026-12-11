import { compareOrgNames, foldName, ORG_NAME_RESULTS, ORG_SUFFIXES, orgName } from '../../../twenty-apps/wealflow-documents/src/company/company-name.ts';
import { businessNumberRoot, findCompanyMatches, MATCH_LABELS, type CompanyCandidate, type T2Identity } from '../../../twenty-apps/wealflow-documents/src/company/match-company.ts';
import { nameWordsWithin, normalizeFullName } from '../../../twenty-apps/wealflow-documents/src/person-from-documents/approved-person-values.ts';
import { findPossibleDuplicates, type CandidateIdentity, type ExistingPerson } from '../../../twenty-apps/wealflow-documents/src/person-from-documents/find-possible-duplicates.ts';
import { settingFor } from '../../../twenty-apps/wealflow-documents/src/auto-attach/attach-settings.ts';
import type { WealFlowConfig } from '../config.ts';
import { readFiltered, readPage, type RawRecord } from '../crm.ts';
import { DEMO_ADVISOR } from '../demo/edits.ts';
import { demoFilingOf, recordDemoFiling } from '../demo/created.ts';
import { DEMO_MATCH_SOURCE } from '../ui/demo/match.ts';
import { clientSourceFor, documentLabel, formName, matchOf, SIN_NOT_SEARCHED, typedSinOrBn, UUID, yearOf, type ClientKind, type ClientMatch, type ClientSource } from './client.ts';
import { isEditDemo } from './edit.ts';
import { UNMATCHED_FILTER } from './today.ts';

// #1297 Match in the chat: the client a read document belongs to. WealFlow suggests the client with the website's own
// matching (twenty-apps/wealflow-documents: findPossibleDuplicates behind /person-matches, findCompanyMatches behind
// /company-matches), read only. Only a strict signed-ID match may be filed from the chat: one the automatic attach
// would file by itself (auto-attach/attach-engine.ts decideAttach; attachDecision below). A match on a name alone is never filed from the
// chat: the page gives the document's link in WealFlow, where a person confirms it (confirm-person, confirm-company).
// Nothing is merged or deleted.
//
// Filing: in demo mode only the in-memory demo lists change (demo/created.ts). With the CRM, filing waits for the
// shared CRM action list (#1293): fileDocument answers "Filing from the chat isn't connected yet" and calls nothing.
// With the CRM the suggestion itself is the website's: its fingerprints are sealed with a key only WealFlow holds,
// so the page links there.

export const MATCH_NOT_CONNECTED = 'Filing from the chat isn\'t connected yet. Nothing was changed. File it in WealFlow for now.';
export const MATCH_SAVING_OFF_NOTE = 'Filing from the chat isn\'t connected yet. Match documents in WealFlow for now.';
export const NAME_ONLY_NOT_FILED = 'A match on a name alone is never filed from the chat. Confirm it in WealFlow, where a person checks it. Nothing was changed.';
export const NOT_SURE_NOT_FILED = 'WealFlow isn\'t sure of this client, so it isn\'t filed from the chat. Confirm it in WealFlow, where a person checks it. Nothing was changed.';
export const MATCH_ON_WEBSITE = 'WealFlow suggests the client on the website, where a person confirms it.';

const LIST_LIMIT = 10;
const WEBSITE_FLAG = 'WEALFLOW_WEBSITE_URL';

// What a document says about who it is for. Only for comparing: never sent to the page or the model.
export type DocumentIdentity = { kind: 'person'; person: CandidateIdentity } | { kind: 'company'; company: T2Identity };

// Every person or company on file, as the engine's listCandidates gives them: complete is false when the list was
// cut short. A read that fails throws.
export type CandidateList<T> = { records: T[]; complete: boolean };

// Where the Match page reads from. Demo: ui/demo/match.ts. Tests bring their own. What is left to the source, as the
// engine leaves it to its readers: a name read two ways or held, a value turned down, and the seal on a fingerprint.
export type MatchSource = {
  // the firm's documents as they are now: id, documentFamily, year, status, pagesReadAt, personId, companyId
  documents: () => Promise<RawRecord[]>;
  identity: (documentId: string) => DocumentIdentity | undefined;
  people: () => Promise<CandidateList<ExistingPerson>>;
  companies: () => Promise<CandidateList<CompanyCandidate>>;
  clients: ClientSource;
};

export type MatchDocument = { id: string; label: string; form: string; year: string; read: string };
// strict: the automatic attach would file it on this client; it may be filed from the chat. basis: what the
// suggestion rests on, the signed ID (a SIN fingerprint or business number) or a name alone.
export type MatchSuggestion = { client: ClientMatch; strict: boolean; basis: 'id' | 'name'; why: string };
export type MatchFiling = 'demo' | 'not-connected';
export type MatchView =
  // filed (#1366): the document asked for is already on a client; on whom, said first
  | { view: 'list'; documents: MatchDocument[]; more: boolean; message: string; filing: MatchFiling; filed?: string }
  | {
    view: 'document';
    document: MatchDocument;
    filedOn?: ClientMatch;
    suggestion?: MatchSuggestion;
    // more clients came close than the one suggested
    others: number;
    message: string;
    website: string;
    filing: MatchFiling;
  }
  | { view: 'none'; message: string };

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const readDay = (value: unknown): string => {
  const date = new Date(textOf(value));
  return Number.isNaN(date.getTime()) ? '' : `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
};

const documentOf = (record: RawRecord): MatchDocument => {
  const family = textOf(record.documentFamily);
  const year = yearOf(record.year);
  return { id: textOf(record.id).toLowerCase(), label: documentLabel(family, year), form: formName(family), year: year === undefined ? '' : String(year), read: readDay(record.pagesReadAt) };
};

const onNoClient = (record: RawRecord): boolean =>
  textOf(record.status) === 'READY' && !UUID.test(textOf(record.personId)) && !UUID.test(textOf(record.companyId));

// A website address to start a link with: http or https only, no control character or newline anywhere (the URL
// parser would quietly drop them), and only its origin and path: never a query or fragment it carried.
const linkBase = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string' || raw.trim() === '' || /[\u0000-\u001f\u007f-\u009f\s]/.test(raw.trim())) return undefined;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
};

// The document's page in WealFlow, where a person confirms its client. WEALFLOW_WEBSITE_URL when the website is not
// where the API is. '' when neither is a usable address: the page then offers no link. '' in demo mode too: the demo
// has no WealFlow website, and the default API address is a local one (#1384: the demo bundle goes to outside people).
export const websiteLink = (config: WealFlowConfig, documentId: string, env: Record<string, string | undefined> = process.env): string => {
  if (isEditDemo(config, env)) return '';
  const base = linkBase(env[WEBSITE_FLAG]) ?? linkBase(config.apiUrl);
  return base === undefined ? '' : `${base}/object/extractedDocument/${encodeURIComponent(documentId)}`;
};

// ---- the automatic attach's rule, for the chat ----
//
// The website files a read document by itself only through decideAttach (auto-attach/attach-engine.ts), with the
// person's nameMatchByWords (auto-attach/person-subject.ts) or the company's companyNameMatch
// (auto-attach/company-subject.ts), after the engine has a read name (readName). Those modules can't be imported
// here: they load twenty-client-sdk, which the chat server doesn't ship and its test job doesn't install. So their
// rules are written out below line for line, on the same helpers, imported (normalizeFullName, nameWordsWithin,
// compareOrgNames, foldName, orgName, ORG_SUFFIXES, businessNumberRoot). The copy is pinned: the website's suite
// (auto-attach/__tests__/chat-match-parity.test.ts, in the gate job, which has twenty-client-sdk) runs the engine and
// attachDecision over one generated table and fails on any row where they differ.

type NameMatch = 'same' | 'similar' | 'differs' | 'empty';
export type AttachWait =
  | 'not_auto_family' | 'no_name' | 'no_identity' | 'read_failed' | 'list_incomplete'
  | 'identity_space_differs' | 'several_same_identity' | 'name_differs' | 'no_same_identity';
export type AttachDecision = { kind: 'attach'; id: string } | { kind: 'wait'; code: AttachWait; ids: string[] };
type IdentityKey = { key: string; space?: string };
type Keyed = { id: string; name: string; key: IdentityKey | null };

// person-subject.ts nameMatchByWords
const personNameMatch = (read: string, stored: string): NameMatch => {
  const [readWords, storedWords] = [normalizeFullName(read), normalizeFullName(stored)];
  if (storedWords === '') return 'empty';
  if (readWords === '') return 'differs';
  if (readWords === storedWords) return 'same';
  return nameWordsWithin(read, stored) || nameWordsWithin(stored, read) ? 'similar' : 'differs';
};

// company-subject.ts nameWords and companyNameMatch
const companyNameWords = (name: string): string => {
  let words = foldName(name);
  while (words.length > 1 && ORG_SUFFIXES.has(words[words.length - 1])) words = words.slice(0, -1);
  return words.join(' ');
};
const companyNameMatch = (read: string, stored: string): NameMatch => {
  if (orgName(stored) === '') return 'empty';
  const compared = compareOrgNames(read, stored);
  if (compared === ORG_NAME_RESULTS.FULL && companyNameWords(read) === companyNameWords(stored)) return 'same';
  return compared === ORG_NAME_RESULTS.FULL || compared === ORG_NAME_RESULTS.FUZZY ? 'similar' : 'differs';
};

// attach-engine.ts decideAttach: a key of another space waits; several with the same key wait; one with the same key
// is filed on unless the name differs. (The engine's "similar_name" and "create" are both "no_same_identity" here:
// the chat never makes a client.)
const decideAttach = (readName: string, identity: IdentityKey, records: readonly Keyed[], nameMatch: (read: string, stored: string) => NameMatch): AttachDecision => {
  if (records.some(({ key }) => key !== null && (key.space ?? '') !== (identity.space ?? ''))) return { kind: 'wait', code: 'identity_space_differs', ids: [] };
  const same = records.filter(({ key }) => key?.key === identity.key);
  if (same.length > 1) return { kind: 'wait', code: 'several_same_identity', ids: same.map(({ id }) => id) };
  if (same.length === 1) {
    return nameMatch(readName, same[0].name) === 'differs' ? { kind: 'wait', code: 'name_differs', ids: [same[0].id] } : { kind: 'attach', id: same[0].id };
  }
  return { kind: 'wait', code: 'no_same_identity', ids: [] };
};

// The list the engine decides on, or why it waits: a read that fails (read_failed) or a list cut short
// (list_incomplete). "Only one client has this key" is never taken from part of the list.
const wholeList = async <T>(read: () => Promise<CandidateList<T>>): Promise<T[] | 'read_failed' | 'list_incomplete'> => {
  let list: CandidateList<T>;
  try {
    list = await read();
  } catch {
    return 'read_failed';
  }
  return list.complete ? list.records : 'list_incomplete';
};

// The engine's family switch (auto-attach/attach-settings.ts, the file the website's screen reads too): a family it
// doesn't file by itself (a slip, TAX_FORM, today) is never filed from the chat either.
export const autoFamily = (family: string, kind: ClientKind): boolean => {
  const setting = settingFor(family);
  return setting !== undefined && setting.enabled && setting.subject === (kind === 'person' ? 'PERSON' : 'COMPANY');
};

// What the automatic attach would do with this document. The family must be one the engine files by itself; the
// read name comes first, as the engine's readName: a person needs a first or last name (personFromSure), a company a
// name with letters in it; the whole list of clients must be read. ids: the clients it waits on by the signed ID, to
// show.
export const attachDecision = async (source: MatchSource, identity: DocumentIdentity, family: string): Promise<AttachDecision> => {
  if (!autoFamily(family, identity.kind)) return { kind: 'wait', code: 'not_auto_family', ids: [] };
  if (identity.kind === 'person') {
    const fingerprint = identity.person.sinFingerprint;
    if (fingerprint === undefined) return { kind: 'wait', code: 'no_identity', ids: [] };
    const people = await wholeList(source.people);
    if (typeof people === 'string') return { kind: 'wait', code: people, ids: [] };
    const read = `${identity.person.firstName} ${identity.person.lastName}`.trim();
    if (read === '') {
      const sameIds = people.filter((person) => person.sinFingerprint?.keyId === fingerprint.keyId && person.sinFingerprint.hash === fingerprint.hash).map(({ id }) => id);
      return { kind: 'wait', code: 'no_name', ids: sameIds };
    }
    const keyed = people.map((person) => ({
      id: person.id,
      name: `${person.firstName} ${person.lastName}`.trim(),
      key: person.sinFingerprint === undefined ? null : { key: person.sinFingerprint.hash, space: person.sinFingerprint.keyId },
    }));
    return decideAttach(read, { key: fingerprint.hash, space: fingerprint.keyId }, keyed, personNameMatch);
  }
  const root = businessNumberRoot(identity.company.businessNumber);
  if (root === undefined) return { kind: 'wait', code: 'no_identity', ids: [] };
  const companies = await wholeList(source.companies);
  if (typeof companies === 'string') return { kind: 'wait', code: companies, ids: [] };
  const read = (identity.company.name ?? '').trim();
  if (orgName(read) === '') return { kind: 'wait', code: 'no_name', ids: companies.filter((company) => businessNumberRoot(company.businessNumber) === root).map(({ id }) => id) };
  const keyed = companies.map((company) => {
    const own = businessNumberRoot(company.businessNumber);
    // no space: a root is the same thing however it was read (company-subject.ts)
    return { id: company.id, name: company.name ?? '', key: own === undefined ? null : { key: own } };
  });
  return decideAttach(read, { key: root }, keyed, companyNameMatch);
};

// Why, in words, for the page and the model. Never a value: no SIN, number, date of birth or fingerprint.
const idWhy = (kind: ClientKind, code: AttachWait | 'attach', count: number): string => {
  const id = kind === 'person' ? 'SIN' : 'business number';
  if (code === 'attach') return `The ${id} on the document matches the one on file, and so does the name.`;
  if (code === 'several_same_identity') return `${count} clients have this ${id} on file.`;
  if (code === 'name_differs') return `The ${id} matches the one on file, but the name on the document differs.`;
  if (code === 'no_name') return `The ${id} matches the one on file, but no name could be read on the document.`;
  if (code === 'not_auto_family') return 'WealFlow doesn\'t file this kind of document by itself, so a person confirms its client.';
  if (code === 'read_failed' || code === 'list_incomplete') return `WealFlow couldn't read its whole client list, so it can't be sure only one client has this ${id}.`;
  return `A client's ${id} on file was saved a different way, so WealFlow can't compare it here.`;
};

// The client to suggest, and whether the chat may file it: only when the automatic attach would.
export type Suggested = { suggestion?: MatchSuggestion; others: number; note?: string };
const UNREAD_NOTE = 'WealFlow couldn\'t read its clients just now, so it can\'t suggest one. Try again, or match it in WealFlow.';
// why a wait that isn't about one client, worded for the card the website would show instead
const CARD_REASONS: readonly AttachWait[] = ['identity_space_differs', 'not_auto_family', 'read_failed', 'list_incomplete'];

export const suggestClient = async (source: MatchSource, identity: DocumentIdentity, family: string): Promise<Suggested> => {
  const decision = await attachDecision(source, identity, family);
  const kind: ClientKind = identity.kind;
  const recordOf = (id: string) => (kind === 'person' ? source.clients.person(id) : source.clients.company(id));
  // by the signed ID: the client the automatic attach files on, or the ones it waits on
  const byId = decision.kind === 'attach' ? [decision.id] : decision.ids;
  if (byId.length > 0) {
    const record = await recordOf(byId[0]);
    if (record !== undefined) {
      const why = idWhy(kind, decision.kind === 'attach' ? 'attach' : decision.code, byId.length);
      return { suggestion: { client: matchOf(kind, record), strict: decision.kind === 'attach', basis: 'id', why }, others: byId.length - 1 };
    }
  }
  const reason = decision.kind === 'wait' && CARD_REASONS.includes(decision.code) ? decision.code : undefined;
  const cardWhy = (basis: 'id' | 'name', byName: string): string =>
    (reason !== undefined && (basis === 'id' || reason !== 'not_auto_family') ? idWhy(kind, reason, 0) : basis === 'id' ? idWhy(kind, 'identity_space_differs', 0) : byName);
  // otherwise the website's cards (findPossibleDuplicates, findCompanyMatches), on what could be read; never filed
  // from the chat
  const listed = async <T>(read: () => Promise<CandidateList<T>>): Promise<T[] | undefined> => {
    try {
      return (await read()).records;
    } catch {
      return undefined;
    }
  };
  if (identity.kind === 'person') {
    const people = await listed(source.people);
    if (people === undefined) return { others: 0, note: UNREAD_NOTE };
    const found = findPossibleDuplicates(identity.person, people);
    const top = found[0];
    const record = top === undefined ? undefined : await recordOf(top.personId);
    if (top === undefined || record === undefined) return { others: 0 };
    const basis = top.level === 'strong' ? 'id' : 'name';
    const why = cardWhy(basis, 'Same name and date of birth. A name is not proof.');
    return { suggestion: { client: matchOf('person', record), strict: false, basis, why }, others: found.length - 1 };
  }
  const companies = await listed(source.companies);
  if (companies === undefined) return { others: 0, note: UNREAD_NOTE };
  const { shown, moreCount } = findCompanyMatches(identity.company, companies);
  const top = shown[0];
  const record = top === undefined ? undefined : await recordOf(top.companyId);
  if (top === undefined || record === undefined) return { others: 0 };
  const basis = top.label === MATCH_LABELS.SAME_BUSINESS_NUMBER ? 'id' : 'name';
  const why = cardWhy(basis, `${top.label === MATCH_LABELS.SAME_NAME ? 'Same company name.' : 'A similar company name.'} A name is not proof.`);
  return { suggestion: { client: matchOf('company', record), strict: false, basis, why }, others: shown.length - 1 + moreCount };
};

// ---- reading ----

const DOCUMENT_FIELDS = 'id,documentFamily,year,status,pagesReadAt,person,company';

const crmDocuments = async (config: WealFlowConfig, filter: string, atMost: number): Promise<RawRecord[]> =>
  readFiltered(config, 'extractedDocuments', DOCUMENT_FIELDS, filter, atMost);

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '');

// #1366: the words of a question around the document asked for ("who is the NOA for", "match the newest T1").
const ASK_WORDS: ReadonlySet<string> = new Set(['the', 'a', 'of', 'for', 'document', 'documents', 'who', 'whose', 'is', 'it', 'this', 'that',
  'what', 'which', 'belong', 'belongs', 'to', 'match', 'file', 'newest', 'latest', 'last', 'most', 'recent', 'client', 'on']);
const wantedWords = (asked: string): string[] => words(asked).map((word) => (['notice', 'assessment'].includes(word) ? 'noa' : word)).filter((word) => !ASK_WORDS.has(word));

// The documents on no client the words point at ("NOA 2025", "the notice"): every word is in its label or form name.
const pointedAt = (documents: readonly MatchDocument[], asked: string): MatchDocument[] => {
  const wanted = wantedWords(asked);
  if (wanted.length === 0) return [...documents];
  return documents.filter((document) => {
    const own = new Set([...words(document.label), ...words(document.form)]);
    return wanted.every((word) => own.has(word));
  });
};

const newestFirst = (left: RawRecord, right: RawRecord): number => Date.parse(textOf(right.pagesReadAt)) - Date.parse(textOf(left.pagesReadAt)) || 0;

const listView = (documents: RawRecord[], more: boolean, message: string, filing: MatchFiling, filed?: string): MatchView => ({
  view: 'list',
  documents: documents.slice(0, LIST_LIMIT).map(documentOf),
  more: more || documents.length > LIST_LIMIT,
  message,
  filing,
  ...(filed === undefined ? {} : { filed }),
});

// #1366: the forms a question names ("NOA", "T1"), as WealFlow's document families.
// #1404 (F6): a slip by its form ("T4", "T5", "slip") is WealFlow's tax slip family, which does not tell slips apart
const ASKED_FAMILIES: ReadonlySet<string> = new Set(['T1', 'NOA', 'T2', 'TAX_FORM']);
const SLIP_WORDS: ReadonlySet<string> = new Set(['t4', 't4a', 't4e', 't4rsp', 't4rif', 't5', 't3', 't5008', 't5007', 'rl1', 'slip', 'slips']);
const FILED_LIMIT = 50;
// newest tax year first; names said before "and N more"
const FILED_ORDER = 'year[DescNullsLast]';
const FILED_NAMES = 3;
const NEWEST_ASKS: ReadonlySet<string> = new Set(['who', 'whose', 'belong', 'belongs', 'newest', 'latest', 'recent']);

// When the newest documents the words point at (newest tax year; the year asked, when one is) are all on a client
// already, the words that say on whom: "That NOA 2025 is already on Wei Chen.", or for several, "Both T1 2025 documents
// are already filed: on Wei Chen and Lin Chen." null otherwise (one of them is on no client, or none is pointed at).
const alreadyFiled = async (
  config: WealFlowConfig,
  demo: boolean,
  demoSource: MatchSource,
  clients: ClientSource,
  asked: string,
  unmatched: readonly RawRecord[],
  typed: string = asked,
): Promise<string | null> => {
  const wanted = wantedWords(asked);
  const families = [...new Set(wanted.map((word) => (SLIP_WORDS.has(word) ? 'TAX_FORM' : word.toUpperCase())).filter((word) => ASKED_FAMILIES.has(word)))];
  if (families.length !== 1) return null;
  const family = families[0];
  // only a question about the newest one, or a year asked: "the notice" alone still points at the one on no client
  if (!words(asked).some((word) => NEWEST_ASKS.has(word)) && !wanted.some((word) => /^(19|20)\d\d$/.test(word))) return null;
  // newest tax year first (#1368 review), so a read cut at its limit still holds the newest ones
  const all = demo
    ? await demoSource.documents()
    : (await readPage(config, 'extractedDocuments', { fields: DOCUMENT_FIELDS, filter: `and(status[in]:[READY],documentFamily[in]:[${family}])`, limit: FILED_LIMIT, orderBy: FILED_ORDER })).records;
  const ready = all.filter((record) => textOf(record.status) === 'READY' && textOf(record.documentFamily) === family)
    .sort((left, right) => Number(documentOf(right).year) - Number(documentOf(left).year));
  const pointed = pointedAt(ready.map(documentOf), asked);
  const years = pointed.map((document) => Number(document.year)).filter((year) => Number.isInteger(year) && year > 0);
  // #1381: a form and year no read document has, on a client or not ("T1 2023"): said, when every one was read. Decided
  // by the family and the year alone, so a client's name beside them changes nothing (#1381 review); the year is said
  // back only when it is no later than this year, else "that year"; with any other number typed (on the whole text,
  // before the cut) nothing is said, so no part of a number is said back
  const yearsAsked = [...new Set(wanted.filter((word) => /^(19|20)\d\d$/.test(word)))];
  const whole = demo || all.length < FILED_LIMIT;
  const numbers = typed.normalize('NFKC').match(/(?<!\p{L})[0-9]+(?!\p{L})/gu) ?? [];
  if (yearsAsked.length === 1 && whole && numbers.every((number) => number === yearsAsked[0])) {
    const year = Number(yearsAsked[0]);
    const read = [...ready, ...unmatched.filter((record) => textOf(record.documentFamily) === family)].some((record) => Number(documentOf(record).year) === year);
    const form = family === 'TAX_FORM' ? 'tax slip' : family;
    if (!read) return `No ${form} ${year <= new Date().getFullYear() ? yearsAsked[0] : 'for that year'} has been read in WealFlow, on a client or not.`;
  }
  if (years.length === 0) return null;
  const newest = Math.max(...years);
  // (#1368 review) one of that family on no client, of that year or newer, the words point at: no note, it is the answer
  const loose = pointedAt(unmatched.filter((record) => textOf(record.documentFamily) === family).map(documentOf), asked);
  if (loose.some((document) => Number(document.year) >= newest)) return null;
  const latest = ready.filter((record) => pointed.some((document) => document.id === textOf(record.id).toLowerCase() && Number(document.year) === newest));
  if (latest.length === 0 || latest.some(onNoClient)) return null;
  const owners = await ownerNames(config, demo, clients, latest);
  if (owners === null) return null;
  const label = documentOf(latest[0]).label;
  if (latest.length === 1) return `That ${label} is already on ${owners[0]}.`;
  const names = [...new Set(owners)];
  const shown = names.length > FILED_NAMES ? [...names.slice(0, FILED_NAMES), `${names.length - FILED_NAMES} more`] : names;
  const listed = shown.length <= 1 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  // a read cut at its limit holds only some of them when every one read is of the newest year (newest first)
  const cut = !demo && all.length >= FILED_LIMIT && ready.every((record) => Number(documentOf(record).year) === newest);
  const count = cut ? `At least ${latest.length}` : latest.length === 2 ? 'Both' : `All ${latest.length}`;
  return `${count} ${label} documents are already filed: on ${listed}.`;
};

// The names of the clients the documents are on, in their order; one read per kind (#1368 review), not one per
// document. null when one of them can't be read.
const ownerNames = async (config: WealFlowConfig, demo: boolean, clients: ClientSource, records: readonly RawRecord[]): Promise<string[] | null> => {
  const owners = records.map((record) => {
    const personId = textOf(record.personId).toLowerCase();
    const companyId = textOf(record.companyId).toLowerCase();
    return UUID.test(personId) ? { kind: 'person' as const, id: personId } : UUID.test(companyId) ? { kind: 'company' as const, id: companyId } : null;
  });
  if (owners.some((owner) => owner === null)) return null;
  const names = new Map<string, string>();
  for (const kind of ['person', 'company'] as const) {
    const ids = [...new Set(owners.flatMap((owner) => (owner?.kind === kind ? [owner.id] : [])))];
    if (ids.length === 0) continue;
    const found = demo
      ? (await Promise.all(ids.map((id) => (kind === 'person' ? clients.person(id) : clients.company(id))))).filter((record): record is RawRecord => record !== undefined)
      : await readFiltered(config, kind === 'person' ? 'people' : 'companies', 'id,name', `id[in]:[${ids.map((id) => `"${id}"`).join(',')}]`, ids.length);
    for (const record of found) names.set(`${kind}:${textOf(record.id).toLowerCase()}`, matchOf(kind, record).name);
  }
  const said = owners.map((owner) => (owner === null ? undefined : names.get(`${owner.kind}:${owner.id}`)));
  return said.every((name): name is string => name !== undefined) ? said : null;
};

const documentView = async (
  config: WealFlowConfig,
  record: RawRecord,
  source: MatchSource | null,
  clients: ClientSource,
  env: Record<string, string | undefined>,
): Promise<MatchView> => {
  const document = documentOf(record);
  const filing: MatchFiling = source === null ? 'not-connected' : 'demo';
  const website = websiteLink(config, document.id, env);
  const personId = textOf(record.personId).toLowerCase();
  const companyId = textOf(record.companyId).toLowerCase();
  if (UUID.test(personId) || UUID.test(companyId)) {
    const kind: ClientKind = UUID.test(personId) ? 'person' : 'company';
    const owner = kind === 'person' ? await clients.person(personId) : await clients.company(companyId);
    const filedOn = owner === undefined ? undefined : matchOf(kind, owner);
    return { view: 'document', document, ...(filedOn === undefined ? {} : { filedOn }), others: 0, message: filedOn === undefined ? 'This document is already on a client.' : `Filed on ${filedOn.name}.`, website, filing };
  }
  if (textOf(record.status) !== 'READY') return { view: 'document', document, others: 0, message: 'This document isn\'t read yet. Match it once WealFlow has read it.', website, filing };
  if (source === null) return { view: 'document', document, others: 0, message: MATCH_ON_WEBSITE, website, filing };
  const identity = source.identity(document.id);
  const found: Suggested = identity === undefined ? { others: 0 } : await suggestClient(source, identity, textOf(record.documentFamily));
  if (found.suggestion === undefined) {
    return { view: 'document', document, others: 0, message: found.note ?? 'No client in WealFlow matches what this document says. Pick or make its client in WealFlow.', website, filing };
  }
  const { suggestion } = found;
  const message = suggestion.strict
    ? `WealFlow suggests ${suggestion.client.name}. ${suggestion.why}`
    : `Possible match: ${suggestion.client.name}. ${suggestion.why} Confirm it in WealFlow.`;
  return { view: 'document', document, suggestion, others: found.others, message, website, filing };
};

export type MatchAsk = { document?: string };

// The Match page's view: one document (by id, or by words that point at one document on no client), or the
// documents on no client.
export const loadMatch = async (
  config: WealFlowConfig,
  ask: MatchAsk,
  env: Record<string, string | undefined> = process.env,
  demoSource: MatchSource = DEMO_MATCH_SOURCE,
): Promise<MatchView> => {
  const demo = isEditDemo(config, env);
  const source = demo ? demoSource : null;
  const clients = demo ? demoSource.clients : clientSourceFor(config, env);
  const filing: MatchFiling = demo ? 'demo' : 'not-connected';
  // #1381: a SIN or business number typed as the document is never looked for, as the other tools refuse it; checked on
  // the whole text, before the cut
  if (typedSinOrBn(textOf(ask.document))) return { view: 'none', message: SIN_NOT_SEARCHED };
  const asked = textOf(ask.document).slice(0, 120);
  if (UUID.test(asked)) {
    const id = asked.toLowerCase();
    const [record] = demo
      ? (await demoSource.documents()).filter((document) => textOf(document.id).toLowerCase() === id)
      : await crmDocuments(config, `id[eq]:"${id}"`, 1);
    if (record === undefined) return { view: 'none', message: 'No document has that id.' };
    return documentView(config, record, source, clients, env);
  }
  const unmatched = demo
    ? (await demoSource.documents()).filter(onNoClient).sort(newestFirst)
    : (await crmDocuments(config, UNMATCHED_FILTER, LIST_LIMIT + 1)).sort(newestFirst);
  const more = !demo && unmatched.length > LIST_LIMIT;
  if (asked === '') return listView(unmatched, more, unmatched.length === 0 ? 'Every read document is on a client.' : '', filing);
  const filed = await alreadyFiled(config, demo, demoSource, clients, asked, unmatched, textOf(ask.document)).catch(() => null);
  if (filed !== null) return listView(unmatched, more, `${filed} ${unmatched.length === 0 ? 'Every read document is on a client.' : 'These are the ones on no client.'}`, filing, filed);
  const pointed = pointedAt(unmatched.map(documentOf), asked);
  if (pointed.length === 1) {
    const record = unmatched.find((document) => textOf(document.id).toLowerCase() === pointed[0].id);
    if (record !== undefined) return documentView(config, record, source, clients, env);
  }
  if (pointed.length > 1) {
    const ids = new Set(pointed.map((document) => document.id));
    return listView(unmatched.filter((document) => ids.has(textOf(document.id).toLowerCase())), false, `${pointed.length} documents on no client match that. Pick one.`, filing);
  }
  return listView(unmatched, more, unmatched.length === 0 ? 'Every read document is on a client.' : 'No document on no client matches that. These are the ones on no client.', filing);
};

// What the model sees: the document, the client suggested by name and why in words, never a value read.
export const matchOpenText = (view: MatchView): string => {
  if (view.view === 'none') return view.message;
  if (view.view === 'list') {
    if (view.documents.length === 0) return `Match page open. ${view.message}`;
    const count = view.more ? `More than ${view.documents.length} documents are` : `${plural(view.documents.length, 'document is', 'documents are')}`;
    const opened = view.filed === undefined ? 'Match page open:' : `Match page open. ${view.filed}`;
    return `${opened} ${count} on no client (${view.documents.map((document) => document.label).join(', ')}). The advisor picks one on the page.`;
  }
  const parts = [`Match page open for ${view.document.label}.`, view.message];
  if (view.filedOn === undefined && view.suggestion !== undefined) {
    if (view.suggestion.strict && view.filing === 'demo') parts.push('Nothing is filed until the advisor presses File on the page (demo: only the demo changes).');
    else if (view.suggestion.strict) parts.push('Filing from the chat isn\'t connected yet; the advisor files it in WealFlow.');
    else if (view.suggestion.basis === 'name') parts.push('A name alone is never filed from the chat.');
    else parts.push('WealFlow isn\'t sure, so it isn\'t filed from the chat.');
  }
  if (view.filedOn === undefined && view.website !== '') parts.push(`Its page in WealFlow: ${view.website}`);
  return parts.join(' ');
};

// ---- filing ----

export type FileAnswer = { filed: boolean; message: string; client?: ClientMatch };

// THE write. Filing from the chat needs the shared CRM action list (#1293): put a document on its client, only on a
// strict signed-ID match, stamped "via chat" with who and when. Until that is on main the CRM path changes nothing,
// calls nothing and says so. Demo mode changes only the in-memory demo lists. The suggestion is worked out here again:
// the page's word is never taken for it.
export const fileDocument = async (
  config: WealFlowConfig,
  documentId: string,
  client: { kind: ClientKind; id: string },
  env: Record<string, string | undefined> = process.env,
  demoSource: MatchSource = DEMO_MATCH_SOURCE,
  now = new Date(),
): Promise<FileAnswer> => {
  if (!isEditDemo(config, env)) return { filed: false, message: MATCH_NOT_CONNECTED };
  const view = await loadMatch(config, { document: documentId }, env, demoSource);
  if (view.view !== 'document') return { filed: false, message: 'That document is no longer in WealFlow. Nothing was changed.' };
  if (view.filedOn !== undefined) return { filed: false, message: `Already filed on ${view.filedOn.name}. Nothing was changed.`, client: view.filedOn };
  const suggestion = view.suggestion;
  if (suggestion === undefined) return { filed: false, message: 'WealFlow has no client to suggest for this document. Nothing was changed.' };
  if (!suggestion.strict) return { filed: false, message: suggestion.basis === 'name' ? NAME_ONLY_NOT_FILED : NOT_SURE_NOT_FILED };
  if (suggestion.client.kind !== client.kind || suggestion.client.id !== client.id.toLowerCase()) {
    return { filed: false, message: 'That isn\'t the client WealFlow suggests for this document. Nothing was changed.' };
  }
  if (demoFilingOf(view.document.id) !== undefined) return { filed: false, message: 'This document was filed already. Nothing was changed.' };
  recordDemoFiling(view.document.id, { kind: suggestion.client.kind, clientId: suggestion.client.id, by: DEMO_ADVISOR, at: now.toISOString() });
  return { filed: true, message: `Filed on ${suggestion.client.name} via chat. Demo: only the demo changed, nothing in WealFlow.`, client: suggestion.client };
};

export const fileText = (answer: FileAnswer): string => (answer.filed && answer.client !== undefined ? `Filed on ${answer.client.name}.` : `Not filed: ${answer.message}`);
