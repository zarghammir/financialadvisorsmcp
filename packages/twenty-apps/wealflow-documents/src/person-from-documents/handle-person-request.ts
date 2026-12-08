import { type ConfirmKind } from '../company/role-may-confirm-company.ts';
import { UUID } from '../review/review-decision.ts';
import {
  compareFingerprints,
  readSealedFingerprint,
  sealFingerprint,
  type SinFingerprint,
} from '../sin-fingerprint/sin-fingerprint.ts';
import { type ApprovedPerson, collectApprovedPerson, normalizeFullName, normalizeStoredDate, type SourceFact } from './approved-person-values.ts';
import { INTERIM_T1_MAPPING } from './fact-to-person-mapping.ts';
import { type ExistingPerson, findPossibleDuplicates, type PossibleDuplicate } from './find-possible-duplicates.ts';

export type PersonDocument = { id: string; documentFamily: string | null; status: string | null; personId: string | null };

export type PersonList = { people: ExistingPerson[]; complete: boolean };

export type NewPerson = { firstName: string; lastName: string; email: string | null; dateOfBirth: string | null };

export type PersonPatch = { name?: { firstName: string; lastName: string }; email?: string; dateOfBirth?: string };

export type PersonRequestDependencies = {
  callerMayConfirm: (kind: ConfirmKind) => Promise<boolean>;
  // Reads run as the caller, so what they can't see is refused like what isn't there.
  loadDocumentAsCaller: (documentId: string) => Promise<PersonDocument | undefined>;
  listPersonFactsAsCaller: (documentId: string) => Promise<{ facts: SourceFact[]; complete: boolean } | undefined>;
  listPeopleAsCaller: () => Promise<PersonList>;
  loadPersonAsCaller: (personId: string) => Promise<ExistingPerson | undefined>;
  createPerson: (person: NewPerson) => Promise<string>;
  removePerson: (personId: string) => Promise<void>;
  // Filtered on the document still having no person.
  linkDocument: (documentId: string, personId: string) => Promise<boolean>;
  // Each field is written only while it is still empty; true when all landed.
  updatePerson: (personId: string, patch: PersonPatch) => Promise<boolean>;
  // The review seal key; undefined means no value counts as decided (#750).
  sealKey: string | undefined;
  // #671, as the application: a member may not be shown the fingerprint fields, and need not be.
  // The document's and people's stored values, sealed; a seal that fails counts as none.
  readDocumentFingerprint: (documentId: string) => Promise<string | null>;
  readPeopleFingerprints: (personIds: readonly string[]) => Promise<Map<string, string>>;
  // Filtered on the person still having none: a fingerprint is never overwritten.
  writePersonFingerprint: (personId: string, sealed: string) => Promise<boolean>;
};

type ReadRefusal = 'no_member' | 'bad_request' | 'not_found' | 'not_person_document' | 'too_many';
type ValueRefusal = 'values_conflict' | 'no_name' | 'date_of_birth_unreadable';

// Names, flags and match labels only: the date of birth and email stay on the server, which matches on them.
export type PersonMatchesResponse =
  | {
      ok: true;
      linkedPersonId: string | null;
      firstName: string;
      lastName: string;
      hasDateOfBirth: boolean;
      hasEmail: boolean;
      // yes or no only: false when the document has no SIN to compare or the compare could not run
      sinCompared: boolean;
      matches: PossibleDuplicate[];
      complete: boolean;
    }
  | { ok: false; code: ReadRefusal | ValueRefusal; factNames?: string[] };

export const CONFIRM_PERSON_NOTES = {
  DATE_OF_BIRTH_DIFFERS: 'date_of_birth_differs',
  EMAIL_DIFFERS: 'email_differs',
  PERSON_NOT_UPDATED: 'person_not_updated',
  SIN_FINGERPRINT_NOT_STORED: 'sin_fingerprint_not_stored',
} as const;

export type ConfirmPersonNote = (typeof CONFIRM_PERSON_NOTES)[keyof typeof CONFIRM_PERSON_NOTES];

export type ConfirmPersonResponse =
  // fill: what this confirm found for each field of the client it linked (none for a new client)
  | { ok: true; personId: string; created: boolean; notes: ConfirmPersonNote[]; fill: FillResult[] }
  | {
      ok: false;
      code:
        | ReadRefusal
        | ValueRefusal
        | 'not_allowed'
        | 'still_reading'
        | 'already_linked'
        | 'person_not_found'
        | 'link_unknown'
        | 'write_failed'
        | 'sin_conflict'
        | 'sin_check_failed';
    };

// The first two: a return and its notice. Every other family is refused.
const PERSON_FAMILIES = ['T1', 'NOA', 'TAX_FORM'];
const STILL_READING = 'PROCESSING';

type ConfirmRequest = { documentId: string } & ({ kind: 'create' } | { kind: 'link'; personId: string });

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

const isLinked = (id: string | null): id is string => (id ?? '').trim() !== '';

const parseDocumentId = (body: unknown): string | undefined => {
  const { documentId } = asRecord(body);
  return isId(documentId) ? documentId : undefined;
};

// The contract the person screen calls (README): {documentId, create: true} or {documentId, link: personId}.
const parseConfirmRequest = (body: unknown): ConfirmRequest | undefined => {
  const documentId = parseDocumentId(body);
  const { create, link } = asRecord(body);
  if (documentId === undefined) return undefined;
  if (create === true && link === undefined) return { documentId, kind: 'create' };
  if (create === undefined && isId(link)) return { documentId, kind: 'link', personId: link };
  return undefined;
};

// Codes and counts only: never a name, a date of birth, an email or a SIN.
const refused = <TCode extends string>(route: string, code: TCode): { ok: false; code: TCode } => {
  console.warn(`${route}_refused ${code}`);
  return { ok: false, code };
};

// A GraphQL error can quote its input, so only its kind is logged.
const attempted = async <TResult>(route: string, write: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await write();
  } catch (error) {
    console.warn(`${route}_write_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

type ReadPerson =
  | { ok: true; document: PersonDocument; person: ApprovedPerson }
  | { ok: false; code: ReadRefusal | ValueRefusal; factNames?: string[] };

const readPersonDocument = async (route: string, documentId: string, dependencies: PersonRequestDependencies, allowUnidentifiedSlip = false): Promise<ReadPerson> => {
  const document = await dependencies.loadDocumentAsCaller(documentId);
  if (document === undefined) return refused(route, 'not_found');
  if (!PERSON_FAMILIES.includes(document.documentFamily ?? '')) return refused(route, 'not_person_document');
  const facts = await dependencies.listPersonFactsAsCaller(documentId);
  if (facts === undefined) return refused(route, 'not_found');
  if (!facts.complete) return refused(route, 'too_many');
  // Only sealed decisions count (#750).
  const collected = collectApprovedPerson(facts.facts, INTERIM_T1_MAPPING, dependencies.sealKey);
  if (collected.ok) return { ok: true, document, person: collected.person };
  const { refusal } = collected;
  if (allowUnidentifiedSlip && document.documentFamily === 'TAX_FORM' && refusal.code === 'no_name') return { ok: true, document, person: { firstName: '', lastName: '', personFields: {}, usedFactIds: [] } };
  if (refusal.code === 'conflicting_values') return { ...refused(route, 'values_conflict'), factNames: refusal.factNames };
  return refused(route, refusal.code);
};

// 'failed' when the read throws; undefined when there is none or its seal fails, never a different SIN.
const documentFingerprint = async (
  route: string,
  documentId: string,
  dependencies: PersonRequestDependencies,
): Promise<SinFingerprint | undefined | 'failed'> => {
  const stored = await attempted(route, () => dependencies.readDocumentFingerprint(documentId));
  if (stored === undefined) return 'failed';
  return readSealedFingerprint(documentId, stored, dependencies.sealKey);
};

const peopleFingerprints = async (
  route: string,
  personIds: readonly string[],
  dependencies: PersonRequestDependencies,
): Promise<Map<string, SinFingerprint> | undefined> => {
  const stored = await attempted(route, () => dependencies.readPeopleFingerprints(personIds));
  if (stored === undefined) return undefined;
  const fingerprints = new Map<string, SinFingerprint>();
  for (const personId of personIds) {
    const fingerprint = readSealedFingerprint(personId, stored.get(personId), dependencies.sealKey);
    if (fingerprint !== undefined) fingerprints.set(personId, fingerprint);
  }
  return fingerprints;
};

const MATCHES_ROUTE = 'person_matches';

// Read-only: it lists, it never writes and never picks.
export const handlePersonMatchesRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: PersonRequestDependencies;
}): Promise<PersonMatchesResponse> => {
  if (actorId === null || actorId === '') return refused(MATCHES_ROUTE, 'no_member');
  const documentId = parseDocumentId(body);
  if (documentId === undefined) return refused(MATCHES_ROUTE, 'bad_request');
  const read = await readPersonDocument(MATCHES_ROUTE, documentId, dependencies);
  if (!read.ok) return read;
  const { document, person } = read;

  const { people, complete } = await dependencies.listPeopleAsCaller();
  // Only people the caller can see are compared (#671); an unreadable fingerprint just drops the SIN leg.
  const fingerprint = await documentFingerprint(MATCHES_ROUTE, document.id, dependencies);
  let candidate: ApprovedPerson & { sinFingerprint?: SinFingerprint } = person;
  let compared: ExistingPerson[] = people;
  let sin = fingerprint === undefined ? 'none' : 'failed';
  if (fingerprint !== undefined && fingerprint !== 'failed') {
    const known = await peopleFingerprints(MATCHES_ROUTE, people.map(({ id }) => id), dependencies);
    if (known !== undefined) {
      candidate = { ...person, sinFingerprint: fingerprint };
      compared = people.map((existing) => ({ ...existing, sinFingerprint: known.get(existing.id) }));
      sin = 'on';
    }
  }
  // The the product rule (#531): same SIN, or same name and date of birth; nothing else is listed.
  const matches = findPossibleDuplicates(candidate, compared);
  console.log(`${MATCHES_ROUTE} shown=${matches.length} complete=${complete} sin=${sin}`);
  return {
    ok: true,
    linkedPersonId: document.personId,
    firstName: person.firstName,
    lastName: person.lastName,
    hasDateOfBirth: person.dateOfBirth !== undefined,
    hasEmail: person.email !== undefined,
    sinCompared: sin === 'on',
    matches,
    complete,
  };
};

const CONFIRM_ROUTE = 'confirm_person';

const isBlank = (value: string | null): boolean => (value ?? '').trim() === '';

// #676: what attaching does to one field of the client, as the before-attach table words it.
// 'filled': the client's is empty and the document's goes in. 'kept': they differ and the client's stays.
// 'unchanged': the document has none, so the client's (or nothing) stays.
export type FillOutcome = 'same' | 'filled' | 'kept' | 'unchanged';
export type FillField = 'name' | 'dateOfBirth' | 'email';
export type FillResult = { field: FillField; outcome: FillOutcome };
export type FillRow = FillResult & { now: string | null; onDocument: string | null };

const shownOrNull = (value: string | null | undefined): string | null => (isBlank(value ?? null) ? null : (value ?? '').trim());

const fillOutcome = (now: string | null, onDocument: string | null, same: boolean): FillOutcome =>
  onDocument === null ? 'unchanged' : now === null ? 'filled' : same ? 'same' : 'kept';

// The one place that decides what a confirm fills: the write runs its patch and the preview shows
// its rows, so the table can never promise a change the write does not make. Fill only what the
// person lacks; a value already there is never overwritten, only noted when it differs.
export const planPersonFill = (
  existing: ExistingPerson,
  person: ApprovedPerson,
): { patch: PersonPatch; notes: ConfirmPersonNote[]; rows: FillRow[] } => {
  const notes: ConfirmPersonNote[] = [];
  const patch: PersonPatch = {};
  const nameNow = shownOrNull(`${existing.firstName} ${existing.lastName}`);
  const nameOnDocument = shownOrNull(`${person.firstName} ${person.lastName}`);
  if (isBlank(existing.firstName) && isBlank(existing.lastName) && (person.firstName !== '' || person.lastName !== '')) {
    patch.name = { firstName: person.firstName, lastName: person.lastName };
  }
  const sameName = nameNow !== null && nameOnDocument !== null && normalizeFullName(nameNow) === normalizeFullName(nameOnDocument);
  const emailNow = shownOrNull(existing.primaryEmail);
  const sameEmail = (emailNow ?? '').toLowerCase() === person.email;
  if (person.email !== undefined) {
    if (emailNow === null) patch.email = person.email;
    else if (!sameEmail) notes.push(CONFIRM_PERSON_NOTES.EMAIL_DIFFERS);
  }
  const dateNow = shownOrNull(existing.dateOfBirth);
  const sameDate = dateNow !== null && normalizeStoredDate(dateNow) === person.dateOfBirth;
  if (person.dateOfBirth !== undefined) {
    if (dateNow === null) patch.dateOfBirth = person.dateOfBirth;
    else if (!sameDate) notes.push(CONFIRM_PERSON_NOTES.DATE_OF_BIRTH_DIFFERS);
  }
  const rows: FillRow[] = [
    { field: 'name', now: nameNow, onDocument: nameOnDocument, outcome: fillOutcome(nameNow, nameOnDocument, sameName) },
    { field: 'dateOfBirth', now: dateNow, onDocument: person.dateOfBirth ?? null, outcome: fillOutcome(dateNow, person.dateOfBirth ?? null, sameDate) },
    { field: 'email', now: emailNow, onDocument: person.email ?? null, outcome: fillOutcome(emailNow, person.email ?? null, sameEmail) },
  ];
  return { patch, notes, rows };
};

const fillPerson = async (
  existing: ExistingPerson,
  person: ApprovedPerson,
  dependencies: PersonRequestDependencies,
): Promise<{ notes: ConfirmPersonNote[]; fill: FillResult[] }> => {
  const { patch, notes, rows } = planPersonFill(existing, person);
  if (Object.keys(patch).length > 0) {
    const updated = await attempted(CONFIRM_ROUTE, () => dependencies.updatePerson(existing.id, patch));
    if (updated !== true) notes.push(CONFIRM_PERSON_NOTES.PERSON_NOT_UPDATED);
  }
  return { notes, fill: rows.map(({ field, outcome }) => ({ field, outcome })) };
};

// Stored only while the person has none; a failed write is a note, never a refusal (the link stands).
const storePersonFingerprint = async (
  personId: string,
  fingerprint: SinFingerprint,
  dependencies: PersonRequestDependencies,
): Promise<ConfirmPersonNote[]> => {
  const { sealKey } = dependencies;
  if (sealKey === undefined) return [CONFIRM_PERSON_NOTES.SIN_FINGERPRINT_NOT_STORED];
  const stored = await attempted(CONFIRM_ROUTE, () =>
    dependencies.writePersonFingerprint(personId, sealFingerprint(personId, fingerprint, sealKey)),
  );
  return stored === true ? [] : [CONFIRM_PERSON_NOTES.SIN_FINGERPRINT_NOT_STORED];
};

type ConfirmRefusalCode = Extract<ConfirmPersonResponse, { ok: false }>['code'];

type Prepared =
  | { ok: false; code: ConfirmRefusalCode }
  | {
      ok: true;
      request: ConfirmRequest;
      document: PersonDocument;
      person: ApprovedPerson;
      fingerprint: SinFingerprint | undefined;
      // set for a link: the person, the SIN fingerprint they hold, and whether the document is already theirs
      existing?: ExistingPerson;
      held?: SinFingerprint;
      sameLink: boolean;
    };

// Every check a confirm makes before it writes. The preview (#676) runs the same ones, so the
// box can say why an attach would be refused before the advisor presses the button.
const prepareConfirm = async (
  route: string,
  body: unknown,
  actorId: string | null,
  dependencies: PersonRequestDependencies,
): Promise<Prepared> => {
  if (actorId === null || actorId === '') return refused(route, 'no_member');
  const request = parseConfirmRequest(body);
  if (request === undefined) return refused(route, 'bad_request');
  if (!(await dependencies.callerMayConfirm(request.kind))) return refused(route, 'not_allowed');

  const read = await readPersonDocument(route, request.documentId, dependencies, request.kind === 'link');
  if (!read.ok) return { ok: false, code: read.code };
  const { document, person } = read;
  if (document.status === STILL_READING) return refused(route, 'still_reading');
  // A document filed on a person's page already has one: confirming that same person fills it.
  const sameLink = request.kind === 'link' && document.personId === request.personId;
  if (isLinked(document.personId) && !sameLink) return refused(route, 'already_linked');
  // Unreadable is refused, not skipped: confirming must not pass a SIN check it couldn't make.
  const fingerprint = await documentFingerprint(route, document.id, dependencies);
  if (fingerprint === 'failed') return refused(route, 'sin_check_failed');
  if (request.kind === 'create') return { ok: true, request, document, person, fingerprint, sameLink };

  const existing = await dependencies.loadPersonAsCaller(request.personId);
  if (existing === undefined) return refused(route, 'person_not_found');
  const known = fingerprint === undefined ? new Map() : await peopleFingerprints(route, [existing.id], dependencies);
  if (known === undefined) return refused(route, 'sin_check_failed');
  const held: SinFingerprint | undefined = known.get(existing.id);
  // The the product rule (#671): a person who holds a different SIN is never linked, and never overwritten.
  if (compareFingerprints(fingerprint, held) === 'different') return refused(route, 'sin_conflict');
  return { ok: true, request, document, person, fingerprint, existing, held, sameLink };
};

const PREVIEW_ROUTE = 'person_attach_preview';

// The client's and the document's name, date of birth and email, as the signed-in person may read
// them. Never a SIN or its fingerprint: only whether one will be kept.
export type AttachPreviewResponse =
  | { ok: true; kind: 'link' | 'create'; displayName: string; rows: FillRow[]; keepsSin: boolean }
  | { ok: false; code: ConfirmRefusalCode };

const NO_PERSON_YET: ExistingPerson = { id: '', firstName: '', lastName: '', dateOfBirth: null, primaryEmail: null };

// Read-only (#676): what a confirm with this body would do, by the same checks and the same plan.
export const handleAttachPreviewRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: PersonRequestDependencies;
}): Promise<AttachPreviewResponse> => {
  const prepared = await prepareConfirm(PREVIEW_ROUTE, body, actorId, dependencies);
  if (!prepared.ok) return prepared;
  const { request, person, fingerprint, existing, held } = prepared;
  const { rows } = planPersonFill(existing ?? NO_PERSON_YET, person);
  const named = existing === undefined ? person : existing;
  console.log(`${PREVIEW_ROUTE} kind=${request.kind} filled=${rows.filter((row) => row.outcome === 'filled').length} kept=${rows.filter((row) => row.outcome === 'kept').length}`);
  return {
    ok: true,
    kind: request.kind,
    displayName: `${named.firstName} ${named.lastName}`.trim(),
    rows,
    keepsSin: fingerprint !== undefined && held === undefined,
  };
};

// Makes or fills a person only here, on an advisor's confirm, and never merges two people.
export const handleConfirmPersonRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: PersonRequestDependencies;
}): Promise<ConfirmPersonResponse> => {
  const prepared = await prepareConfirm(CONFIRM_ROUTE, body, actorId, dependencies);
  if (!prepared.ok) return prepared;
  const { document, person, fingerprint, existing, held, sameLink } = prepared;

  if (existing !== undefined) {
    if (!sameLink) {
      const linked = await attempted(CONFIRM_ROUTE, () => dependencies.linkDocument(document.id, existing.id));
      if (linked === undefined) return refused(CONFIRM_ROUTE, 'write_failed');
      if (!linked) return refused(CONFIRM_ROUTE, 'already_linked');
    }
    const { notes, fill } = await fillPerson(existing, person, dependencies);
    if (fingerprint !== undefined && held === undefined) notes.push(...(await storePersonFingerprint(existing.id, fingerprint, dependencies)));
    console.log(`${CONFIRM_ROUTE} linked notes=${notes.join(',') || 'none'}`);
    return { ok: true, personId: existing.id, created: false, notes, fill };
  }

  const personId = await attempted(CONFIRM_ROUTE, () =>
    dependencies.createPerson({
      firstName: person.firstName,
      lastName: person.lastName,
      email: person.email ?? null,
      dateOfBirth: person.dateOfBirth ?? null,
    }),
  );
  if (personId === undefined) return refused(CONFIRM_ROUTE, 'write_failed');
  const linked = await attempted(CONFIRM_ROUTE, () => dependencies.linkDocument(document.id, personId));
  if (linked === false) {
    // A definite "no row": another advisor or a hand edit linked it meanwhile, so the new person is nobody's.
    await attempted(CONFIRM_ROUTE, () => dependencies.removePerson(personId));
    return refused(CONFIRM_ROUTE, 'already_linked');
  }
  // A lost reply may follow a link that landed. An extra person can be cleaned up; a removed one in use can't.
  if (linked === undefined) return refused(CONFIRM_ROUTE, 'link_unknown');
  const notes = fingerprint === undefined ? [] : await storePersonFingerprint(personId, fingerprint, dependencies);
  console.log(`${CONFIRM_ROUTE} created notes=${notes.join(',') || 'none'}`);
  return { ok: true, personId, created: true, notes, fill: [] };
};
