import { createHmac } from 'node:crypto';

import { type SourceFact } from '../person-from-documents/approved-person-values.ts';
import { isSealedDecision } from '../review/review-seal.ts';
import { type AttachSetting, type AttachSubject, CLIENT_SET_BY, type ClientSetBy } from './attach-settings.ts';
import { type ShareholderOutcome } from './shareholder-people.ts';

// #987: puts a READY document on its client or company by itself when sure, makes one when there is
// clearly none, and waits for the advisor otherwise. One engine for every family; README, "Automatic attach".

// Per role: its one sure value, or unsure (held, rejected, an unsealed edit, or read two ways).
export type SureValues = { values: ReadonlyMap<string, string>; unsure: ReadonlySet<string> };

export type AttachDocument = {
  id: string;
  documentFamily: string | null;
  status: string | null;
  personId: string | null;
  companyId: string | null;
  // the entry's identityField, as stored
  values: Readonly<Record<string, string | null>>;
};

// `space` keeps keys made different ways apart (a fingerprint's reader key): never compared across.
export type IdentityKey = { key: string; space?: string };
// notPrinted: the file prints no identity at all, as against one held or unreadable
export type Identity = ({ ok: true } & IdentityKey) | { ok: false; reason: WaitCode; notPrinted?: true };
export type NameMatch = 'same' | 'similar' | 'differs' | 'empty';
export type ReadName = { ok: true; name: string } | { ok: false; code: 'no_name' | 'name_unsure' };

// One per kind of record (a person, a company). Every call runs as the application. Method syntax on
// purpose, so an adapter for one record type fits a list of entries.
export type SubjectAdapter<TRecord> = {
  // a document field the engine loads for identityOf; null when the identity comes from the facts
  identityField: string | null;
  compareAs(role: string, value: string): string;
  readName(sure: SureValues): ReadName;
  identityOf(sure: SureValues, document: AttachDocument): Identity;
  // complete is false when the list could not be read whole
  listCandidates(): Promise<{ records: TRecord[]; complete: boolean }>;
  recordId(record: TRecord): string;
  // null: the record holds no identity that checks
  candidateKey(record: TRecord): IdentityKey | null;
  candidateName(record: TRecord): string;
  nameMatch(read: string, stored: string): NameMatch;
  // throws when fixedId is taken, a deleted record's included
  create(sure: SureValues, fixedId: string, identity: IdentityKey): Promise<string>;
  // filtered on the document still having no person and no company; false when it has one by then
  link(documentId: string, recordId: string, setBy: ClientSetBy): Promise<boolean>;
  // empty fields only; complete is false when a write did not land
  fill(record: TRecord, sure: SureValues): Promise<{ filled: number; complete: boolean }>;
  // #1152: the key a record made from the name alone is known by; its space is never a reader key
  nameIdentity?(readName: string): IdentityKey;
  // #1152: a sure value the file and the record both hold and that differs (a date of birth)
  conflictWith?(record: TRecord, sure: SureValues): WaitCode | null;
};

export type AttachEntry<TRecord = unknown> = AttachSetting & SubjectAdapter<TRecord>;

export type AttachEngineDependencies = {
  // the review seal key: no key, no step
  secret: string | undefined;
  entries: readonly AttachEntry[];
  loadDocument: (documentId: string, fields: readonly string[]) => Promise<AttachDocument | undefined>;
  listFacts: (documentId: string, fieldNames: readonly string[]) => Promise<{ facts: SourceFact[]; complete: boolean }>;
  // filtered on the document keeping that link and that value
  clearClientSetBy: (documentId: string, link: { personId: string | null; companyId: string | null }, setBy: string) => Promise<boolean>;
  // #1016: the run's outcome as a code on the document (attachOutcome), so a wait can be seen there.
  // unlessStepLinked: not written on a document the step itself linked (AUTO_ATTACHED, AUTO_CREATED)
  recordOutcome: (documentId: string, code: string | null, options?: { unlessStepLinked: true }) => Promise<boolean>;
  // #1152: after the company step, a T2's person shareholders onto one profile each
  shareholderPeople?: (documentId: string) => Promise<ShareholderOutcome>;
};

const READY = 'READY';
const REVIEW_STATUSES = new Set(['PENDING', 'APPROVED', 'REJECTED', 'EDITED']);
const isBlank = (value: string | null | undefined): boolean => (value ?? '').trim() === '';

type Read = { kind: 'value'; value: string } | { kind: 'empty' } | { kind: 'unsure' };

// The advisor's word is missing or against it: held, rejected, an unknown status, an edit whose seal fails.
// A sealed approval or edit is the advisor's word on the hold, so it counts held or not.
export const sureRead = (fact: SourceFact, secret: string | undefined): Read => {
  if (!REVIEW_STATUSES.has(fact.status) || fact.status === 'REJECTED') return { kind: 'unsure' };
  const decided = isSealedDecision(fact.id, fact, secret);
  if (!decided && !isBlank(fact.holdReason)) return { kind: 'unsure' };
  if (fact.status === 'EDITED' && !decided) return { kind: 'unsure' };
  const value = (fact.status === 'EDITED' ? fact.editedValue : fact.extractedValue)?.trim() ?? '';
  return value === '' ? { kind: 'empty' } : { kind: 'value', value };
};

// Goes around the #750 seal on purpose: unreviewed values count here, never on the advisor's routes.
// One unsure copy makes the whole role unsure; a clean copy beside it never wins.
export const collectSure = (
  facts: readonly SourceFact[],
  entry: Pick<AttachEntry, 'factRoles' | 'compareAs'>,
  secret: string | undefined,
): SureValues => {
  const seen = new Map<string, { value: string; key: string }>();
  const unsure = new Set<string>();
  for (const fact of facts) {
    const role = entry.factRoles[fact.fieldName];
    if (role === undefined) continue;
    const read = sureRead(fact, secret);
    if (read.kind === 'empty' || unsure.has(role)) continue;
    if (read.kind === 'unsure') {
      unsure.add(role);
      seen.delete(role);
      continue;
    }
    const key = entry.compareAs(role, read.value);
    const before = seen.get(role);
    if (before === undefined) seen.set(role, { value: read.value, key });
    else if (before.key !== key) {
      unsure.add(role);
      seen.delete(role);
    }
  }
  return { values: new Map([...seen].map(([role, { value }]) => [role, value])), unsure };
};

// #1020: every word a run can wait or skip with. The words are stored on the document and logged, so
// an adapter picks from this list and the compiler rejects anything else, a value read above all.
export const WAIT_CODES = [
  'facts_unread',
  'name_unsure',
  'no_name',
  'no_identity',
  'no_fingerprint',
  'several_filers',
  'filer_page_not_seen',
  'no_business_number',
  'business_number_unsure',
  'business_number_unreadable',
  'read_failed',
  'list_incomplete',
  'identity_space_differs',
  'several_same_identity',
  'name_differs',
  'similar_name',
  'link_unknown',
  'create_refused',
  'created_other_id',
  'no_company_by_name',
  'several_by_name',
  'identity_differs',
  'birth_date_differs',
  // owner 24 Nov, again 4 Dec: a name alone never files onto an existing client; the advisor picks
  'name_only_match',
] as const;
export type WaitCode = (typeof WAIT_CODES)[number];
export const SKIP_CODES = ['no_seal_key', 'not_found', 'not_ready', 'not_auto_family', 'already_linked', 'unlinked_by_hand'] as const;
export type SkipCode = (typeof SKIP_CODES)[number];
export type AttachDecision<TRecord> = { kind: 'attach'; record: TRecord } | { kind: 'create' } | { kind: 'wait'; code: WaitCode };

// The match rests on the identity key; the name can only turn "attach" or "create" into "wait".
export const decideAttach = <TRecord>(
  entry: Pick<SubjectAdapter<TRecord>, 'candidateKey' | 'candidateName' | 'nameMatch'>,
  readName: string,
  identity: IdentityKey,
  records: readonly TRecord[],
): AttachDecision<TRecord> => {
  const keyed = records.map((record) => ({ record, key: entry.candidateKey(record) }));
  if (keyed.some(({ key }) => key !== null && (key.space ?? '') !== (identity.space ?? '')))
    return { kind: 'wait', code: 'identity_space_differs' };
  const same = keyed.filter(({ key }) => key?.key === identity.key);
  if (same.length > 1) return { kind: 'wait', code: 'several_same_identity' };
  if (same.length === 1) {
    const [{ record }] = same;
    return entry.nameMatch(readName, entry.candidateName(record)) === 'differs'
      ? { kind: 'wait', code: 'name_differs' }
      : { kind: 'attach', record };
  }
  const alike = keyed.some(({ record }) => ['same', 'similar'].includes(entry.nameMatch(readName, entry.candidateName(record))));
  return alike ? { kind: 'wait', code: 'similar_name' } : { kind: 'create' };
};

// #1051: a name alone attaches only when exactly one record has that same name; none
// or several wait, and it never makes one. One beside another a typo away waits too: one misread
// letter or digit would pick between them (CR-1, product ruling).
export const decideByName = <TRecord>(
  entry: Pick<SubjectAdapter<TRecord>, 'candidateName' | 'nameMatch'>,
  readName: string,
  records: readonly TRecord[],
): AttachDecision<TRecord> => {
  const matches = records.map((record) => ({ record, match: entry.nameMatch(readName, entry.candidateName(record)) }));
  const same = matches.filter(({ match }) => match === 'same');
  const similar = matches.filter(({ match }) => match === 'similar');
  if (same.length === 0) return { kind: 'wait', code: similar.length > 0 ? 'similar_name' : 'no_company_by_name' };
  if (same.length > 1 || similar.length > 0) return { kind: 'wait', code: 'several_by_name' };
  return { kind: 'attach', record: same[0].record };
};

// #1152: the identity first, as decideAttach. Rule of 24 Nov (again 4 Dec): only that
// signed-ID match files onto an existing client; a record of the same name alone waits for the advisor.
// Nobody alike by name: create.
export const decideOneProfile = <TRecord>(
  entry: Pick<SubjectAdapter<TRecord>, 'candidateKey' | 'candidateName' | 'nameMatch' | 'conflictWith'>,
  readName: string,
  identity: IdentityKey | null,
  records: readonly TRecord[],
  sure: SureValues,
): AttachDecision<TRecord> => {
  if (identity !== null) {
    const byIdentity = decideAttach(entry, readName, identity, records);
    if (byIdentity.kind === 'attach' || (byIdentity.kind === 'wait' && byIdentity.code !== 'similar_name')) return byIdentity;
  }
  const matches = records.map((record) => ({ record, match: entry.nameMatch(readName, entry.candidateName(record)) }));
  const same = matches.filter(({ match }) => match === 'same');
  const similar = matches.some(({ match }) => match === 'similar');
  if (same.length > 1 || (same.length === 1 && similar)) return { kind: 'wait', code: 'several_by_name' };
  if (same.length === 1) {
    const [{ record }] = same;
    const key = entry.candidateKey(record);
    if (identity !== null && key !== null && key.key !== identity.key) return { kind: 'wait', code: 'identity_differs' };
    return { kind: 'wait', code: entry.conflictWith?.(record, sure) ?? 'name_only_match' };
  }
  return similar ? { kind: 'wait', code: 'similar_name' } : { kind: 'create' };
};

// The same identity always gives the same new id, so two runs that both decide "create" make one record.
export const autoRecordId = (subject: AttachSubject, identity: IdentityKey, secret: string): string => {
  const hex = createHmac('sha256', secret)
    .update(JSON.stringify(['wealflow-auto-client-v1', subject, identity.space ?? '', identity.key]))
    .digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export type AttachOutcome =
  | { outcome: 'skip'; code: SkipCode }
  | { outcome: 'wait'; code: WaitCode }
  | { outcome: 'attached' | 'attached_by_name' | 'created'; recordId: string; filled: number; fillIncomplete: boolean }
  | { outcome: 'advisor_first'; recordId?: string };

const ROUTE = 'auto_attach';

// Codes and counts only: a thrown error can quote its input.
const attempted = async <TResult>(call: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await call();
  } catch (error) {
    console.warn(`${ROUTE}_call_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

// #1020: checked again at run time, since a cast or a plain string from an adapter passes the compiler:
// a word off the list is 'other', never itself.
const OTHER = 'other';
const STORED_CODE = /^[a-z_]+(:[a-z_]+)?$/;
const knownWord = (outcome: AttachOutcome): string | undefined => {
  if (outcome.outcome === 'wait') return (WAIT_CODES as readonly string[]).includes(outcome.code) ? outcome.code : OTHER;
  if (outcome.outcome === 'skip') return (SKIP_CODES as readonly string[]).includes(outcome.code) ? outcome.code : OTHER;
  return undefined;
};

const logged = (family: string, outcome: AttachOutcome): AttachOutcome => {
  const word = knownWord(outcome);
  const code = word === undefined ? '' : ` ${word}`;
  const filled = 'filled' in outcome ? ` filled=${outcome.filled}` : '';
  console.log(`${ROUTE} ${family} ${outcome.outcome}${code}${filled}`);
  return outcome;
};

// #1016: what the document keeps of a run, a code only: the engine's own words, never a value read.
// The advisor linking first is a skip: the step had nothing left to do.
export const attachOutcomeCode = (outcome: AttachOutcome): string => {
  const word = knownWord(outcome);
  const code =
    outcome.outcome === 'attached' || outcome.outcome === 'attached_by_name' || outcome.outcome === 'created'
      ? outcome.outcome
      : outcome.outcome === 'wait'
        ? `waiting:${word}`
        : outcome.outcome === 'skip'
          ? `skipped:${word}`
          : 'skipped:advisor_first';
  return STORED_CODE.test(code) ? code : `${outcome.outcome === 'wait' ? 'waiting' : 'skipped'}:${OTHER}`;
};

const candidatesDecision = async <TRecord>(
  entry: AttachEntry<TRecord>,
  readName: string,
  identity: IdentityKey,
): Promise<AttachDecision<TRecord>> => {
  const list = await attempted(() => entry.listCandidates());
  if (list === undefined) return { kind: 'wait', code: 'read_failed' };
  if (!list.complete) return { kind: 'wait', code: 'list_incomplete' };
  return decideAttach(entry, readName, identity, list.records);
};

const attach = async <TRecord>(entry: AttachEntry<TRecord>, documentId: string, record: TRecord, sure: SureValues): Promise<AttachOutcome> => {
  const recordId = entry.recordId(record);
  const linked = await attempted(() => entry.link(documentId, recordId, CLIENT_SET_BY.AUTO_ATTACHED));
  if (linked === undefined) return { outcome: 'wait', code: 'link_unknown' };
  if (!linked) return { outcome: 'advisor_first' };
  const filled = await attempted(() => entry.fill(record, sure));
  return { outcome: 'attached', recordId, filled: filled?.filled ?? 0, fillIncomplete: filled?.complete !== true };
};

const create = async <TRecord>(
  entry: AttachEntry<TRecord>,
  documentId: string,
  identity: IdentityKey,
  sure: SureValues,
  secret: string,
  decideAgain: () => Promise<AttachDecision<TRecord>>,
  idKey: IdentityKey = identity,
): Promise<AttachOutcome> => {
  const fixedId = autoRecordId(entry.subject, idKey, secret);
  const created = await attempted(() => entry.create(sure, fixedId, identity));
  if (created === undefined) {
    // Another run made it first, or the id belongs to a deleted record, which is never brought back.
    const again = await decideAgain();
    if (again.kind === 'attach') return attach(entry, documentId, again.record, sure);
    return { outcome: 'wait', code: again.kind === 'wait' ? again.code : 'create_refused' };
  }
  if (created !== fixedId) return { outcome: 'wait', code: 'created_other_id' };
  const linked = await attempted(() => entry.link(documentId, fixedId, CLIENT_SET_BY.AUTO_CREATED));
  if (linked === undefined) return { outcome: 'wait', code: 'link_unknown' };
  // The new record stays (product ruling 2): the next file with this identity goes onto it.
  if (!linked) return { outcome: 'advisor_first', recordId: fixedId };
  return { outcome: 'created', recordId: fixedId, filled: 0, fillIncomplete: false };
};

const attachByName = async <TRecord>(entry: AttachEntry<TRecord>, documentId: string, readName: string, sure: SureValues): Promise<AttachOutcome> => {
  const list = await attempted(() => entry.listCandidates());
  if (list === undefined) return { outcome: 'wait', code: 'read_failed' };
  if (!list.complete) return { outcome: 'wait', code: 'list_incomplete' };
  const decision = decideByName(entry, readName, list.records);
  if (decision.kind !== 'attach') return { outcome: 'wait', code: decision.kind === 'wait' ? decision.code : 'create_refused' };
  const attached = await attach(entry, documentId, decision.record, sure);
  return attached.outcome === 'attached' ? { ...attached, outcome: 'attached_by_name' } : attached;
};

// A file whose SIN can't be told this way still goes by its name: the reading chose no filer, or saw no
// identification page. Several filers never do: the name read may be either one's.
const NAME_PATH_REASONS: readonly WaitCode[] = ['no_fingerprint', 'filer_page_not_seen'];

const oneProfile = async <TRecord>(
  entry: AttachEntry<TRecord>,
  documentId: string,
  readName: string,
  identity: IdentityKey | null,
  sure: SureValues,
  secret: string,
): Promise<AttachOutcome> => {
  const decide = async (): Promise<AttachDecision<TRecord>> => {
    const list = await attempted(() => entry.listCandidates());
    if (list === undefined) return { kind: 'wait', code: 'read_failed' };
    if (!list.complete) return { kind: 'wait', code: 'list_incomplete' };
    return decideOneProfile(entry, readName, identity, list.records, sure);
  };
  const decision = await decide();
  if (decision.kind === 'wait') return { outcome: 'wait', code: decision.code };
  if (decision.kind === 'attach') return attach(entry, documentId, decision.record, sure);
  const nameKey = entry.nameIdentity?.(readName);
  const key = identity ?? nameKey;
  if (key === undefined || nameKey === undefined) return { outcome: 'wait', code: 'no_identity' };
  // the id from the name, so a T1, its notice and a T2 row of one new person at once make one record
  return create(entry, documentId, key, sure, secret, decide, nameKey);
};

const identityFields = (entries: readonly AttachEntry[]): string[] =>
  [...new Set(entries.flatMap(({ identityField }) => (identityField === null ? [] : [identityField])))];

const LINKED_OUTCOMES: readonly AttachOutcome['outcome'][] = ['attached', 'attached_by_name', 'created'];

// Every run leaves its outcome on the document, the skips too (no seal key, not this family): the
// write needs no key. A write that fails is logged by class and never changes the outcome.
export const runAutoAttach = async (documentId: string, dependencies: AttachEngineDependencies): Promise<AttachOutcome> => {
  const outcome = await decideAndAct(documentId, dependencies);
  // #1194: a run that linked nothing never writes over the code of a run beside it that did
  const options = LINKED_OUTCOMES.includes(outcome.outcome) ? undefined : ({ unlessStepLinked: true } as const);
  const kept = await attempted(() => dependencies.recordOutcome(documentId, attachOutcomeCode(outcome), options));
  if (kept !== true) {
    // #1020: one try to empty the field, so an earlier run's code does not stand as this one's
    const cleared = await attempted(() => dependencies.recordOutcome(documentId, null, options));
    console.log(`${ROUTE} outcome_not_kept ${cleared === true ? 'cleared' : 'earlier_code_may_stand'}`);
  }
  return outcome;
};

export type AttachAndOwnersOutcome = AttachOutcome & { shareholders?: ShareholderOutcome };

// The company step first, so a T2 that just went onto its company has its owners read in the same run.
export const runAttachAndOwners = async (documentId: string, dependencies: AttachEngineDependencies): Promise<AttachAndOwnersOutcome> => {
  const outcome = await runAutoAttach(documentId, dependencies);
  const step = dependencies.shareholderPeople;
  if (step === undefined) return outcome;
  const shareholders = await attempted(() => step(documentId));
  // a family with no shareholders keeps the answer it had before #1152
  if (shareholders?.outcome === 'skip' && shareholders.code === 'not_shareholder_family') return outcome;
  return { ...outcome, shareholders: shareholders ?? { outcome: 'skip', code: 'read_failed' } };
};

const decideAndAct = async (documentId: string, dependencies: AttachEngineDependencies): Promise<AttachOutcome> => {
  const { secret, entries } = dependencies;
  if (secret === undefined) return logged('-', { outcome: 'skip', code: 'no_seal_key' });
  const document = await attempted(() => dependencies.loadDocument(documentId, identityFields(entries)));
  if (document === undefined) return logged('-', { outcome: 'skip', code: 'not_found' });
  const family = document.documentFamily ?? '-';
  if (document.status !== READY) return logged(family, { outcome: 'skip', code: 'not_ready' });
  const entry = entries.find((candidate) => candidate.enabled && candidate.family === document.documentFamily);
  if (entry === undefined) return logged(family, { outcome: 'skip', code: 'not_auto_family' });
  if (!isBlank(document.personId) || !isBlank(document.companyId)) return logged(family, { outcome: 'skip', code: 'already_linked' });

  const facts = await attempted(() => dependencies.listFacts(document.id, Object.keys(entry.factRoles)));
  if (facts === undefined || !facts.complete) return logged(family, { outcome: 'wait', code: 'facts_unread' });
  const sure = collectSure(facts.facts, entry, secret);
  if (entry.nameField.some((role) => sure.unsure.has(role))) return logged(family, { outcome: 'wait', code: 'name_unsure' });
  const name = entry.readName(sure);
  if (!name.ok) return logged(family, { outcome: 'wait', code: name.code });
  const identity = entry.identityOf(sure, document);
  if (!identity.ok && identity.notPrinted === true && entry.matchByNameAlone === true) return logged(family, await attachByName(entry, document.id, name.name, sure));
  const key: IdentityKey | null = identity.ok ? { key: identity.key, ...(identity.space !== undefined ? { space: identity.space } : {}) } : null;
  if (entry.oneProfileByName === true && (key !== null || (!identity.ok && NAME_PATH_REASONS.includes(identity.reason))))
    return logged(family, await oneProfile(entry, document.id, name.name, key, sure, secret));
  if (!identity.ok || key === null) return logged(family, { outcome: 'wait', code: identity.ok ? 'no_identity' : identity.reason });

  const decision = await candidatesDecision(entry, name.name, key);
  if (decision.kind === 'wait') return logged(family, { outcome: 'wait', code: decision.code });
  if (decision.kind === 'attach') return logged(family, await attach(entry, document.id, decision.record, sure));
  return logged(family, await create(entry, document.id, key, sure, secret, () => candidatesDecision(entry, name.name, key)));
};

const LINK_FIELD_NAMES = ['person', 'personId', 'company', 'companyId'];
// READY runs the step; a link change clears a "set by" that no longer holds.
export const AUTO_ATTACH_TRIGGER_FIELD_NAMES = ['status', ...LINK_FIELD_NAMES] as const;

export type AttachEvent = {
  documentId: string;
  status?: string | null;
  previousStatus?: string | null;
  personId?: string | null;
  companyId?: string | null;
  previousPersonId?: string | null;
  previousCompanyId?: string | null;
  clientSetBy?: string | null;
  attachOutcome?: string | null;
  updatedFields: readonly string[];
};

const COMPANY_FIELD_NAMES = ['company', 'companyId'];
const STEP_SET_BY: readonly (string | null | undefined)[] = [CLIENT_SET_BY.AUTO_ATTACHED, CLIENT_SET_BY.AUTO_CREATED];

// #1152 (CR-1): the step never takes a document off its client, so a link gone is someone's hand. The
// code stays on the document, and a re-check leaves it alone unless it is named.
export const UNLINKED_BY_HAND = 'skipped:unlinked_by_hand';

export const handleAutoAttachEvent = async (
  event: AttachEvent,
  dependencies: AttachEngineDependencies,
): Promise<AttachAndOwnersOutcome | { outcome: 'nothing' | 'cleared' | 'clear_failed'; shareholders?: ShareholderOutcome }> => {
  const linked = !isBlank(event.personId) || !isBlank(event.companyId);
  // A write that sets the link and clientSetBy together is the step's own, or the advisor's confirm.
  const linkChanged = event.updatedFields.some((field) => LINK_FIELD_NAMES.includes(field));
  if (linkChanged && !linked && (!isBlank(event.previousPersonId) || !isBlank(event.previousCompanyId))) {
    const kept = await attempted(() => dependencies.recordOutcome(event.documentId, UNLINKED_BY_HAND));
    console.log(`${ROUTE} unlinked_by_hand ${kept === true ? 'kept' : 'not_kept'}`);
  }
  const stepWrite = event.updatedFields.includes('clientSetBy') && STEP_SET_BY.includes(event.clientSetBy);
  if (linkChanged && linked && !stepWrite && event.attachOutcome === UNLINKED_BY_HAND) {
    const reset = await attempted(() => dependencies.recordOutcome(event.documentId, null));
    console.log(`${ROUTE} relinked_by_hand ${reset === true ? 'code_cleared' : 'code_kept'}`);
  }
  // #1165: a company an advisor picks gets its owners read, as the step's own pick does in its run.
  const companyByHand =
    event.updatedFields.some((field) => COMPANY_FIELD_NAMES.includes(field)) && !isBlank(event.companyId) && event.companyId !== event.previousCompanyId && !stepWrite;
  const turnedReady = event.updatedFields.includes('status') && event.status === READY && event.previousStatus !== READY;
  // #1168: picked while it was still reading, so the READY turn reads them; the step's own pick never is.
  const readyOnPickedCompany =
    turnedReady && !isBlank(event.companyId) && !STEP_SET_BY.includes(event.clientSetBy) && event.attachOutcome !== UNLINKED_BY_HAND;
  const owners = async () => {
    const step = dependencies.shareholderPeople;
    if (!(companyByHand || readyOnPickedCompany) || event.status !== READY || step === undefined) return {};
    const shareholders = await attempted(() => step(event.documentId));
    return shareholders?.outcome === 'skip' && shareholders.code === 'not_shareholder_family' ? {} : { shareholders: shareholders ?? { outcome: 'skip' as const, code: 'read_failed' as const } };
  };
  const changedByHand = linkChanged && !event.updatedFields.includes('clientSetBy');
  if (changedByHand && !isBlank(event.clientSetBy)) {
    const link = { personId: event.personId ?? null, companyId: event.companyId ?? null };
    const cleared = await attempted(() => dependencies.clearClientSetBy(event.documentId, link, event.clientSetBy ?? ''));
    console.log(`${ROUTE} set_by ${cleared === true ? 'cleared' : 'clear_failed'}`);
    return { outcome: cleared === true ? 'cleared' : 'clear_failed', ...(await owners()) };
  }
  if (!turnedReady || linked) return { outcome: 'nothing', ...(await owners()) };
  return runAttachAndOwners(event.documentId, dependencies);
};
