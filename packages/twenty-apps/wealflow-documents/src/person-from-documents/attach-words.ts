// No server imports here (types only): the "Who is this for?" box bundles this file into the browser.
// #676: every sentence the box says, in one place, so each refusal and outcome has plain words.
import type { MatchedFact, PossibleDuplicate } from './find-possible-duplicates.ts';
import type { AttachPreviewResponse, ConfirmPersonNote, ConfirmPersonResponse, FillField, FillOutcome, FillResult, FillRow, PersonMatchesResponse } from './handle-person-request.ts';

type RefusalCode =
  | Extract<ConfirmPersonResponse, { ok: false }>['code']
  | Extract<PersonMatchesResponse, { ok: false }>['code']
  | Extract<AttachPreviewResponse, { ok: false }>['code'];

export type Refusal = { title: string; body: string };

// What is wrong, then what to do. Nothing was written in any of these but link_unknown.
export const REFUSAL_WORDS: Readonly<Record<RefusalCode, Refusal>> = {
  sin_conflict: { title: 'The client holds a different SIN', body: 'This document’s SIN doesn’t match that client. Pick another client or create a new one.' },
  values_conflict: { title: 'Two approved values disagree', body: 'The name, date of birth or email is read two ways on this document. Check the values first.' },
  no_name: { title: 'No approved name', body: 'Approve the name on this document first. Suggestions appear once it’s approved.' },
  still_reading: { title: 'Still being read', body: 'This document is still being read. Come back when it says Ready.' },
  date_of_birth_unreadable: { title: 'The date of birth can’t be read', body: 'The approved date of birth isn’t a date. Correct it in the values first.' },
  already_linked: { title: 'Already on a client’s page', body: 'Someone attached this document a moment ago. Reload to see who it is on.' },
  person_not_found: { title: 'That client can’t be found', body: 'They may have been removed. Pick another client.' },
  not_allowed: { title: 'Your role can’t attach documents', body: 'Ask an admin to attach this one, or to change your role.' },
  not_person_document: { title: 'Not a person’s document', body: 'Only a tax return, a notice or a slip goes onto a client’s page.' },
  too_many: { title: 'Too many values to check', body: 'This document has more values than can be checked at once. Tell your admin.' },
  not_found: { title: 'This document can’t be found', body: 'It may have been removed, or you may not have access. Reload the page.' },
  no_member: { title: 'You’re signed out', body: 'Sign in again, then come back to this document.' },
  bad_request: { title: 'That didn’t go through', body: 'Nothing was saved. Reload the page and try again.' },
  write_failed: { title: 'Nothing was saved', body: 'The save didn’t go through. Try again.' },
  sin_check_failed: { title: 'The SIN check couldn’t run', body: 'Nothing was attached, because the SIN couldn’t be compared. Try again.' },
  link_unknown: { title: 'The new client was created, but check the document', body: 'We couldn’t confirm the document went onto their page. Reload before you try again, so the client isn’t created twice.' },
};

// A code this file has no words for (a newer server) still gets a true sentence.
const UNKNOWN_REFUSAL: Refusal = { title: 'That didn’t go through', body: 'Nothing was saved. Reload the page and try again.' };
// With several clients on the list, a SIN refusal names the one it is about.
export const refusalWords = (code: string | undefined, clientName?: string): Refusal =>
  code === 'sin_conflict' && (clientName ?? '') !== ''
    ? { title: `${clientName} holds a different SIN`, body: 'This document’s SIN doesn’t match theirs. Pick another client or create a new one.' }
    : ((REFUSAL_WORDS as Readonly<Record<string, Refusal>>)[code ?? ''] ?? UNKNOWN_REFUSAL);

export const LEVEL_WORDS: Readonly<Record<PossibleDuplicate['level'], string>> = { strong: 'Same person', likely: 'Likely' };

// The third, weaker level (#910): a shared last name is a hint, never a match.
export const POSSIBLE_WORDS = { level: 'Possible', why: 'Same last name only' } as const;

// walkthrough 11-25: a client on the last-name list whose full name is the same too is there because
// there is no date of birth to compare (#531 needs one for Likely), so the list says that, not
// "last name only". Words only: who is listed, and at what level, is unchanged.
export type PossibleWhy = 'lastName' | 'nameNoDateOfBirth' | 'nameOtherDateOfBirth';
export const POSSIBLE_WHY_WORDS: Readonly<Record<PossibleWhy, string>> = {
  lastName: POSSIBLE_WORDS.why,
  nameNoDateOfBirth: 'Same name · no date of birth to compare',
  nameOtherDateOfBirth: 'Same name · different date of birth',
};
// The server's own name compare (approved-person-values.ts normalizeFullName), which the screen can't
// bundle: accents, case, punctuation and word order are ignored. A test holds the two together.
export const comparableName = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .sort()
    .join(' ');
export const possibleWhy = (
  documentName: string,
  documentHasDateOfBirth: boolean,
  person: { firstName: string; lastName: string; dateOfBirth?: string | null },
): PossibleWhy => {
  const name = comparableName(documentName);
  if (name === '' || comparableName(`${person.firstName} ${person.lastName}`) !== name) return 'lastName';
  return documentHasDateOfBirth && (person.dateOfBirth ?? '').trim() !== '' ? 'nameOtherDateOfBirth' : 'nameNoDateOfBirth';
};

const MATCH_WORDS: Readonly<Record<MatchedFact, string>> = { sin: 'same SIN', fullName: 'same name', dateOfBirth: 'same date of birth', email: 'same email' };

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

// "Same SIN · same name · same date of birth"
export const matchedWords = (matchedFacts: readonly MatchedFact[]): string => sentence(matchedFacts.map((fact) => MATCH_WORDS[fact]).join(' · '));

const KIND_WORDS: Readonly<Record<string, string>> = { T1: 'return', NOA: 'notice', TAX_FORM: 'slip' };
export const documentKindWord = (documentFamily: string | null | undefined): string => KIND_WORDS[documentFamily ?? ''] ?? 'document';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A stored day (year-month-day) as "14 Mar 1981"; anything else is shown as it is, never as a guess.
export const dayWords = (stored: string): string => {
  const found = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(stored.trim());
  if (found === null) return stored.trim();
  const month = MONTHS[Number(found[2]) - 1];
  return month === undefined ? stored.trim() : `${Number(found[3])} ${month} ${found[1]}`;
};

export const FIELD_WORDS: Readonly<Record<FillField, string>> = { name: 'Name', dateOfBirth: 'Date of birth', email: 'Email' };

export const fillValueWords = (field: FillField, value: string | null): string => (value === null ? 'Empty' : field === 'dateOfBirth' ? dayWords(value) : value);

export const OUTCOME_WORDS: Readonly<Record<FillOutcome, string>> = {
  same: 'Same, no change',
  filled: 'Filled in',
  kept: 'Different: client’s stays',
  unchanged: 'Not on this document',
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// What was compared, as the matches route reports it. A check that did not run is never worded as one that found nothing.
export type ComparedWith = { sinCompared: boolean; hasDateOfBirth: boolean; complete: boolean };

const nobodyFitsWords = (kind: string, { sinCompared, hasDateOfBirth, complete }: ComparedWith): string => {
  const [nobody, norAnyone] = complete ? ['No client', 'no client'] : ['None of the clients that were compared', 'none of them'];
  const noDate = `this ${kind} has no approved date of birth`;
  // a client with no SIN on file was not compared by SIN, so the line speaks only of SINs on file
  if (sinCompared && hasDateOfBirth) return `${nobody} has this SIN on file, and ${norAnyone} has this name and date of birth.`;
  if (sinCompared) return `${nobody} has this SIN on file. Names weren’t compared, because ${noDate}.`;
  if (hasDateOfBirth) return `${nobody} has this name and date of birth. The SIN wasn’t compared.`;
  return `Your clients weren’t compared: the SIN wasn’t compared, and ${noDate}.`;
};

// The line above the suggestions. Nothing is attached until the advisor chooses, and it says so.
export const introWords = ({ kind, name, dateOfBirth, matches, compared }: { kind: string; name: string; dateOfBirth: string | null; matches: number; compared: ComparedWith }): string => {
  const names = `This ${kind} names ${name}${dateOfBirth === null ? '' : `, born ${dayWords(dateOfBirth)}`}.`;
  if (matches === 0) return `${names} ${nobodyFitsWords(kind, compared)}`;
  return `${names} ${count(matches, 'of your clients fits', 'of your clients fit')}. Nothing is attached until you choose.`;
};

// "32 approved values saved under tax year 2024. Date of birth filled in. Email kept as it was."
export const savedWords = ({ approvedValues, taxYear, rows, notes }: { approvedValues: number | null; taxYear: string | null; rows: readonly FillResult[]; notes: readonly ConfirmPersonNote[] }): string => {
  const parts: string[] = [];
  if (approvedValues !== null) parts.push(`${count(approvedValues, 'approved value', 'approved values')} saved${taxYear === null ? '' : ` under tax year ${taxYear}`}.`);
  // a fill the server says did not land is never reported as done
  const filled = notes.includes('person_not_updated') ? [] : rows.filter((row) => row.outcome === 'filled');
  for (const row of filled) parts.push(`${FIELD_WORDS[row.field]} filled in.`);
  for (const row of rows.filter((kept) => kept.outcome === 'kept')) parts.push(`${FIELD_WORDS[row.field]} kept as it was.`);
  if (notes.includes('person_not_updated')) parts.push('Some details couldn’t be filled in. Check the client’s page.');
  if (notes.includes('sin_fingerprint_not_stored')) parts.push('The SIN couldn’t be kept to find this client next time.');
  return parts.join(' ');
};

// What a new client starts with: a field the document does not carry stays empty, and says so.
export const startsWithWords = (field: FillField, value: string | null): string => (value === null ? 'Stays empty' : fillValueWords(field, value));

// The sentence under the before-attach table. The promise is the server's rule: fill empty, never overwrite.
export const attachPromiseWords = (kind: string, rows: readonly FillRow[]): string => {
  const kept = rows.filter((row) => row.outcome === 'kept').map((row) => FIELD_WORDS[row.field].toLowerCase());
  const promise = `This ${kind} and its approved values go onto the client’s page. Nothing the client already has is overwritten.`;
  return kept.length === 0 ? promise : `${promise} You can change the ${kept.join(' and the ')} on the client’s page afterwards.`;
};

export const SIN_KEPT_WORDS = 'Kept to find this client next time, never shown';

// The before-attach table. Keeping the SIN is a change to the client too, so it gets a row; no value, ever.
export const beforeAttachRows = (rows: readonly FillRow[], keepsSin: boolean): string[][] => [
  ...rows.map((row) => [
    FIELD_WORDS[row.field],
    fillValueWords(row.field, row.now),
    row.onDocument === null ? 'Not on this document' : fillValueWords(row.field, row.onDocument),
    OUTCOME_WORDS[row.outcome],
  ]),
  ...(keepsSin ? [['SIN', 'None on file', 'On this document', SIN_KEPT_WORDS]] : []),
];

// Said in the confirm step when the client was listed on the last name alone.
// export const lastNameHintWords = (name: string, keepsSin: boolean): Refusal => ({
//   title: 'Only the last name matches',
//   body: keepsSin
//     ? `${name} is listed because the last name is the same. Attaching keeps this document’s SIN for them, so later documents with it will read as theirs. Check it is the same person first.`
//     : `${name} is listed because the last name is the same. Check it is the same person first.`,
// });
// walkthrough 11-25: the warning says why the client was listed, the same words as the list
const HINT_TITLE: Readonly<Record<PossibleWhy, string>> = {
  lastName: 'Only the last name matches',
  nameNoDateOfBirth: 'Same name, no date of birth to compare',
  nameOtherDateOfBirth: 'Same name, different date of birth',
};
const HINT_REASON: Readonly<Record<PossibleWhy, string>> = {
  lastName: 'the last name is the same',
  nameNoDateOfBirth: 'the name is the same, but there is no date of birth to compare',
  nameOtherDateOfBirth: 'the name is the same, but the date of birth is different',
};
export const lastNameHintWords = (name: string, keepsSin: boolean, why: PossibleWhy = 'lastName'): Refusal => ({
  title: HINT_TITLE[why],
  body: keepsSin
    ? `${name} is listed because ${HINT_REASON[why]}. Attaching keeps this document’s SIN for them, so later documents with it will read as theirs. Check it is the same person first.`
    : `${name} is listed because ${HINT_REASON[why]}. Check it is the same person first.`,
});

export const MORE_LAST_NAME_WORDS = 'More clients share this last name. Search to find them.';
export const ALREADY_LISTED_WORDS = 'The clients with that name are already listed above.';

export const savedTitleWords = (kind: string, name: string | null): string => `This ${kind} is on ${name === null || name === '' ? 'a client’s' : `${name}’s`} page`;

// #987: nothing for an advisor's pick.
export const setByWords = (clientSetBy: string | null | undefined): string | null =>
  clientSetBy === 'AUTO_ATTACHED' ? 'Attached to client automatically' : clientSetBy === 'AUTO_CREATED' ? 'New client made automatically' : null;
