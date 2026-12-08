import { factTitle, isSinFact, shownValue, supportingForm } from '../review/facts-pane-model.ts';
import { VALUE_YEAR_BASES } from '../fact-year/value-year.ts';
import { approvesNothing } from '../review/held-facts.ts';
import { isSettledBlank } from '../review/line-rows.ts';
import { UUID } from '../review/review-decision.ts';
import { isSealedDecision } from '../review/review-seal.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
// import { matchesWords } from './field-words.ts';
// import { askedWords, asksFhsa, asksRrspRoom, isFhsaField, matchesWords, splitYear } from './field-words.ts';
import { askedWords, asksFhsa, asksLineCode, asksRrspRoom, isFhsaField, matchesWords, yearAsked } from './field-words.ts';

// The answer Twenty's AI chat gets when it asks for a client's values. The chat reads as the
// advisor who asked, and only values an advisor reviewed come back, each with where it was printed.

export const NO_REVIEWED_VALUE = 'No reviewed value backs this.';
export const MAX_VALUES = 60;

export type PersonFact = {
  id: string;
  fieldName: string;
  extractedValue: string | null;
  editedValue: string | null;
  status: string;
  rejectReason: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  reviewRound: number | null;
  reviewSeal: string | null;
  valueYear: number | null;
  pageNumber: number | null;
  boxX: number | null;
  boxY: number | null;
  boxWidth: number | null;
  boxHeight: number | null;
  documentId: string | null;
  documentName: string | null;
  extractionState?: string | null;
  valueYearBasis?: string | null;
  // #1256: whose value it is, checked again here (the client boundary), and why the reader held it
  personId?: string | null;
  companyId?: string | null;
  holdReason?: string | null;
  // #1256: the document's family, title and tax year, so a value says filed or assessed, and which year's form
  documentFamily?: string | null;
  documentTitle?: string | null;
  documentYear?: number | null;
};

export type ClientValuesDependencies = {
  // Undefined when the read was refused or failed.
  listPersonFactsAsCaller: (personId: string) => Promise<{ facts: PersonFact[]; complete: boolean } | undefined>;
  // Undefined when the app has no key: then no value counts as reviewed.
  sealKey: string | undefined;
  // #1256: the asked client's name, so the chat says whose values these are. Undefined when unread.
  clientNameAsCaller?: (personId: string) => Promise<string | undefined>;
  // #1256 (stretch): a company's values (its T2) and its name. Undefined: companies can't be asked.
  listCompanyFactsAsCaller?: (companyId: string) => Promise<{ facts: PersonFact[]; complete: boolean } | undefined>;
  companyNameAsCaller?: (companyId: string) => Promise<string | undefined>;
};

// #1256: where a value comes from. A T1 or T2 is what the client filed; a notice of assessment is
// what the CRA assessed. The two are never one number.
export type SourceKind = 'filed_t1' | 'filed_t2' | 'assessed_noa' | 'other';
export const SOURCE_WORDS: Readonly<Record<SourceKind, string>> = {
  filed_t1: 'filed T1',
  filed_t2: 'filed T2',
  assessed_noa: 'assessed NOA',
  other: 'other document',
};
const FAMILY_SOURCES: Readonly<Record<string, SourceKind>> = { T1: 'filed_t1', T2: 'filed_t2', NOA: 'assessed_noa' };
// The field's own form first (the reader names every value by its form), then the document's family.
export const sourceOf = (fact: Pick<PersonFact, 'fieldName' | 'documentFamily'>): SourceKind => {
  const form = fact.fieldName.toLowerCase().split('.')[0];
  if (form === 't1') return 'filed_t1';
  if (form === 'noa') return 'assessed_noa';
  if (form === 't2' || form.startsWith('t2_')) return 'filed_t2';
  return FAMILY_SOURCES[fact.documentFamily ?? ''] ?? 'other';
};

// The tax year of the form the value was printed on: the document's own year, or worked back from
// how the value's year was set. A notice's RRSP limit is for the year after the notice (NEXT_YEAR).
const isYear = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1900 && value <= 2200;
export const documentTaxYearOf = (fact: Pick<PersonFact, 'documentYear' | 'valueYear' | 'valueYearBasis'>): number | null => {
  if (isYear(fact.documentYear)) return fact.documentYear;
  if (!isYear(fact.valueYear)) return null;
  if (fact.valueYearBasis === VALUE_YEAR_BASES.DOCUMENT) return fact.valueYear;
  if (fact.valueYearBasis === VALUE_YEAR_BASES.NEXT_YEAR) return fact.valueYear - 1;
  if (fact.valueYearBasis === VALUE_YEAR_BASES.PRIOR_YEAR) return fact.valueYear + 1;
  return null;
};

// #1256 with #1203's outcome names (five-outcomes.test.ts: no, zero, blank, unreadable, notProcessed),
// plus a value, one read but not checked yet, and one no document holds.
export type ValueOutcome = 'value' | 'zero' | 'no';
export type FieldOutcomeKind = 'blank' | 'unreadable' | 'notProcessed' | 'pending' | 'notFound';
export const OUTCOME_SAY: Readonly<Record<ValueOutcome | FieldOutcomeKind, string>> = {
  value: 'Checked by an advisor.',
  zero: 'Printed as zero, checked by an advisor.',
  no: 'Printed as No, checked by an advisor.',
  blank: 'Blank on the form: nothing is printed for this.',
  unreadable: 'Held: it could not be read for sure. An advisor must check it on the page. No value is known.',
  notProcessed: 'This page was not read, so none of its values are here. It may hold this. Check that page in the original file.',
  pending: 'Read but not checked yet by an advisor, so its value is not given.',
  // notFound: 'No document on file for this client shows this. Do not give a value.',
  // #1256 follow-up (review P2-1): the words can miss a value that is there, so this never says none is
  notFound: 'Nothing on file for this client matched these words. Do not give a value. Try other words or the line number.',
};
export const BLANK_AS_READ = 'Blank on the form as read; no advisor has checked it.';

export type FieldOutcome = {
  outcome: Exclude<FieldOutcomeKind, 'notFound'>;
  checked: boolean;
  title: string;
  year: number | null;
  page: number | null;
  source: SourceKind;
  sourceWords: string;
  document: string | null;
  documentTaxYear: number | null;
  factChip: string;
  documentChip: string | null;
  say: string;
  // wf-chat-words-1125: the file's own name, and true when another document of the same kind and year is on file
  file?: string;
  sameKindAndYear?: true;
};
// export type NotFound = { outcome: 'notFound'; asked: string; year: number | null; otherYears: number[]; say: string };
// wf-chat-words-1125: how many of the client's values still wait for review, so "not matched" is never read as "not there"
export type NotFound = { outcome: 'notFound'; asked: string; year: number | null; otherYears: number[]; waitingOnFile?: number; say: string };

// wf-chat-words-1125: a document this client's values come from, and how far its review has got. The chat
// says a document is on file and waiting from this, never that it "may not be in the workspace".
export type DocumentOnFile = {
  document: string;
  file: string | null;
  sourceWords: string;
  taxYear: number | null;
  documentChip: string | null;
  checked: number;
  waiting: number;
  pagesNotRead: number[];
  sameKindAndYear: boolean;
  say: string;
};
export const MAX_DOCUMENTS = 30;

export type ClientValue = {
  id: string;
  title: string;
  value: string;
  year: number | null;
  page: number | null;
  box: { x: number; y: number; width: number; height: number } | null;
  factChip: string;
  documentChip: string | null;
  // #1256
  outcome: ValueOutcome;
  source: SourceKind;
  sourceWords: string;
  document: string | null;
  documentTaxYear: number | null;
  yearNote?: string;
  // wf-chat-words-1125
  file?: string;
  sameKindAndYear?: true;
};

// export type ClientValuesAnswer =
//   | { ok: true; values: ClientValue[]; pendingCount: number; allRead: boolean; say?: string }
//   | { ok: false; code: 'no_member' | 'missing_person' | 'read_failed'; say: string };
// #1256: outcomes for a field asked; the client's name and chip when it could be read
export type ClientValuesAnswer =
  | {
      ok: true;
      values: ClientValue[];
      pendingCount: number;
      allRead: boolean;
      say?: string;
      outcomes?: (FieldOutcome | NotFound)[];
      // #1256 follow-up (review P2-2): room asked with no account named: the FHSA's is there to ask for
      note?: string;
      client?: { name: string; clientChip: string };
      // wf-chat-words-1125: pendingCount counts the values matching the question; these count the client's
      // whole file, say it in words, and list the documents on file with their review state
      pendingOnFileCount: number;
      pendingSay: string;
      documents: DocumentOnFile[];
      // review of #1263 (P3-2): false when the list was cut at MAX_DOCUMENTS
      documentsAll: boolean;
    }
  | { ok: false; code: 'no_member' | 'missing_person' | 'read_failed'; say: string };

const REFUSALS = {
  no_member: 'Only a signed-in team member can read client values.',
  // missing_person: 'Say which person: their record id is needed.',
  missing_person: 'Say which person or company: their record id is needed.',
  read_failed: 'The values could not be read. Try again.',
} as const;

const refuse = (code: keyof typeof REFUSALS): ClientValuesAnswer => ({ ok: false, code, say: REFUSALS[code] });

// The status and stamp alone can be written around the review route, or left by a guard run that
// failed: only the route's seal makes a value reviewed (#750).
export const isReviewed = (fact: PersonFact, sealKey: string | undefined): boolean => isSealedDecision(fact.id, fact, sealKey);

export const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';

// Twenty draws [[record:object:id:name]] as a link to the record; a bracket or line break in the name would break it.
export const chip = (objectName: string, recordId: string, name: string): string =>
  `[[record:${objectName}:${recordId}:${name.replace(/[[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()}]]`;

// Names come from the page (a NOA row's printed label) or the upload (a file's name), which nothing screens
// on the way in. Any that shows a SIN is swapped for a plain word, with the same check the values get.
export const screened = (text: string, fallback: string): string => (holdsSin(text) ? fallback : text);

const titleOf = (fieldName: string): string => {
  const { name, line } = factTitle(fieldName);
  return line === null ? name : `${name} (line ${line})`;
};

// export const toValue = (fact: PersonFact): ClientValue => {
//   const title = screened(titleOf(fact.fieldName), 'Value');
//   const { boxX: x, boxY: y, boxWidth: width, boxHeight: height } = fact;
//   return {
//     id: fact.id,
//     title,
//     value: shownValue(fact),
//     year: fact.valueYear,
//     page: fact.pageNumber,
//     box: x === null || y === null || width === null || height === null ? null : { x, y, width, height },
//     factChip: chip('extractedFact', fact.id, fact.valueYear === null ? title : `${title} ${fact.valueYear}`),
//     documentChip:
//       fact.documentId === null || !UUID.test(fact.documentId)
//         ? null
//         : chip(
//             'extractedDocument',
//             fact.documentId,
//             `${screened(fact.documentName ?? 'Document', 'Document')}${fact.pageNumber === null ? '' : ` p.${fact.pageNumber}`}`,
//           ),
//   };
// };

// #1256: what the chat is told about a value's place, whatever its outcome. The fact's chip names
// its source, so a filed and an assessed "Total income" never read alike; the document's chip names
// the document by its title ("Notice of assessment 2024") when it has one, else its file's name.
// const placeOf = (fact: PersonFact) => {
//   const title = screened(titleOf(fact.fieldName), 'Value');
//   const source = sourceOf(fact);
//   const sourceWords = SOURCE_WORDS[source];
//   const documentTaxYear = documentTaxYearOf(fact);
//   const named = filled(fact.documentTitle) ? fact.documentTitle : (fact.documentName ?? null);
//   const document = named === null ? null : screened(named, 'Document');
//   return {
//     title,
//     year: fact.valueYear,
//     page: fact.pageNumber,
//     source,
//     sourceWords,
//     document,
//     documentTaxYear,
//     factChip: chip('extractedFact', fact.id, `${fact.valueYear === null ? title : `${title} ${fact.valueYear}`}, ${sourceWords}`),
//     documentChip:
//       fact.documentId === null || !UUID.test(fact.documentId)
//         ? null
//         : chip('extractedDocument', fact.documentId, `${document ?? 'Document'}${fact.pageNumber === null ? '' : ` p.${fact.pageNumber}`}`),
//   };
// };
// wf-chat-words-1125: the file's own name. When another document of the same kind and year is on file
// (an old T1 2024 and a corrected one), the document is named with its file, in its chip too, so two
// "T1 2024 p.3" never read alike.
const fileOf = (fact: Pick<PersonFact, 'documentName'>): string | null => (filled(fact.documentName) ? screened(fact.documentName, 'Document') : null);
const documentLabelOf = (fact: PersonFact): string | null => {
  const named = filled(fact.documentTitle) ? fact.documentTitle : (fact.documentName ?? null);
  return named === null ? null : screened(named, 'Document');
};
const placeOf = (fact: PersonFact, twins: ReadonlySet<string> = new Set()) => {
  const title = screened(titleOf(fact.fieldName), 'Value');
  const source = sourceOf(fact);
  const sourceWords = SOURCE_WORDS[source];
  const documentTaxYear = documentTaxYearOf(fact);
  const label = documentLabelOf(fact);
  const file = fileOf(fact);
  const twin = fact.documentId !== null && twins.has(fact.documentId);
  const document = twin && file !== null && label !== file ? `${label ?? 'Document'}, file ${file}` : label;
  return {
    title,
    year: fact.valueYear,
    page: fact.pageNumber,
    source,
    sourceWords,
    document,
    documentTaxYear,
    factChip: chip('extractedFact', fact.id, `${fact.valueYear === null ? title : `${title} ${fact.valueYear}`}, ${sourceWords}`),
    documentChip:
      fact.documentId === null || !UUID.test(fact.documentId)
        ? null
        : chip('extractedDocument', fact.documentId, `${document ?? 'Document'}${fact.pageNumber === null ? '' : ` p.${fact.pageNumber}`}`),
    // review of #1263 (P3-6): the file's name only where two documents share a kind and year
    ...(twin && file !== null ? { file } : {}),
    ...(twin ? { sameKindAndYear: true as const } : {}),
  };
};

// A value printed for another year than its form's: a 2024 notice states the RRSP limit for 2025.
const yearNoteOf = (year: number | null, documentTaxYear: number | null, sourceWords: string): string | undefined =>
  year === null || documentTaxYear === null || year === documentTaxYear
    ? undefined
    : `Printed on the ${documentTaxYear} ${sourceWords} for ${year}.`;

// #1203's outcomes after review: a printed No stays No, a zero stays an amount.
const isZero = (text: string): boolean => /^0+(\.0+)?$/.test(text.replace(/[$,\s()−-]/g, '')) && /0/.test(text);
export const valueOutcomeOf = (fact: PersonFact, shown: string): ValueOutcome => {
  if ((fact.status !== 'EDITED' && fact.extractionState === 'unchecked') || /^no$/i.test(shown.trim())) return 'no';
  return isZero(shown) ? 'zero' : 'value';
};

// #1256 follow-up (review P3-2): a checkbox read as true or false is shown as the form asks it, Yes or No
const CHECKBOX_WORDS: Readonly<Record<string, string>> = { true: 'Yes', false: 'No' };
export const shownAnswer = (fact: PersonFact): string => {
  const shown = shownValue(fact);
  return CHECKBOX_WORDS[shown.trim().toLowerCase()] ?? shown;
};

// export const toValue = (fact: PersonFact): ClientValue => {
//   const place = placeOf(fact);
export const toValue = (fact: PersonFact, twins?: ReadonlySet<string>): ClientValue => {
  const place = placeOf(fact, twins);
  const { boxX: x, boxY: y, boxWidth: width, boxHeight: height } = fact;
  // const value = shownValue(fact);
  const value = shownAnswer(fact);
  const yearNote = yearNoteOf(place.year, place.documentTaxYear, place.sourceWords);
  return {
    id: fact.id,
    title: place.title,
    value,
    year: place.year,
    page: place.page,
    box: x === null || y === null || width === null || height === null ? null : { x, y, width, height },
    factChip: place.factChip,
    documentChip: place.documentChip,
    outcome: valueOutcomeOf(fact, value),
    source: place.source,
    sourceWords: place.sourceWords,
    document: place.document,
    documentTaxYear: place.documentTaxYear,
    ...(yearNote === undefined ? {} : { yearNote }),
    // wf-chat-words-1125
    ...(place.file === undefined ? {} : { file: place.file }),
    ...(place.sameKindAndYear === undefined ? {} : { sameKindAndYear: place.sameKindAndYear }),
  };
};

// export const matchesAsked = (fact: PersonFact, field: string | undefined, year: number | undefined): boolean => {
//   if (year !== undefined && fact.valueYear !== year) return false;
//   if (field === undefined) return true;
//   const wanted = field.toLowerCase();
//   // #818: a line is answered by its answer alone; a value another page prints, asked by its form
//   const on = supportingForm(fact.fieldName);
//   if (on !== null && !wanted.includes(on.toLowerCase())) return false;
//   return fact.fieldName.toLowerCase().includes(wanted) || titleOf(fact.fieldName).toLowerCase().includes(wanted);
// };
export const matchesAsked = (fact: PersonFact, field: string | undefined, year: number | undefined): boolean => {
  if (year !== undefined && fact.valueYear !== year) return false;
  if (field === undefined) return true;
  const wanted = field.toLowerCase();
  // #818: a line is answered by its answer alone; a value another page prints, asked by its form
  const on = supportingForm(fact.fieldName);
  if (on !== null && !wanted.includes(on.toLowerCase())) return false;
  // #1256 follow-up (review P2-2): an FHSA question finds only FHSA rows; any other never finds one
  // if (asksFhsa(askedWords(field)) !== isFhsaField(fact.fieldName)) return false;
  // #1256 re-review of #1260: unless a line code was asked, which names its own line
  const askedList = askedWords(field);
  if (!asksLineCode(askedList) && asksFhsa(askedList) !== isFhsaField(fact.fieldName)) return false;
  const title = titleOf(fact.fieldName);
  // #1256: or word by word, in any order ("RRSP room" finds the notice's RRSP statement)
  return fact.fieldName.toLowerCase().includes(wanted) || title.toLowerCase().includes(wanted) || matchesWords(fact.fieldName, title, field);
};

// #936: the held note a page the reading left out leaves (extract-document.ts PAGE_NOT_READ).
const isPageNotRead = (fieldName: string): boolean => /\.page_not_read$/.test(fieldName);

// What a fact matching the question says. Only a reviewed fact gives a value; one not reviewed says
// only that it is waiting, is blank as read, or could not be read.
type Classed = { kind: 'value'; fact: PersonFact } | { kind: Exclude<FieldOutcomeKind, 'notFound' | 'notProcessed'>; fact: PersonFact; checked: boolean };
const classify = (fact: PersonFact, reviewed: boolean): Classed | undefined => {
  if (fact.status === 'REJECTED' || isSinFact(fact.fieldName) || isPageNotRead(fact.fieldName)) return undefined;
  if (reviewed) {
    // const shown = shownValue(fact);
    const shown = shownAnswer(fact);
    if (holdsSin(shown)) return undefined;
    return shown.trim() === '' ? { kind: 'blank', fact, checked: true } : { kind: 'value', fact };
  }
  if (isSettledBlank(fact)) return { kind: 'blank', fact, checked: false };
  if (fact.extractionState === 'unreadable' || approvesNothing(fact)) return { kind: 'unreadable', fact, checked: false };
  return { kind: 'pending', fact, checked: false };
};

// const outcomeOf = (classed: Exclude<Classed, { kind: 'value' }>): FieldOutcome => {
//   const { factChip, documentChip, title, year, page, source, sourceWords, document, documentTaxYear } = placeOf(classed.fact);
const outcomeOf = (classed: Exclude<Classed, { kind: 'value' }>, twins?: ReadonlySet<string>): FieldOutcome => {
  const { factChip, documentChip, title, year, page, source, sourceWords, document, documentTaxYear, file, sameKindAndYear } = placeOf(classed.fact, twins);
  const named = { ...(file === undefined ? {} : { file }), ...(sameKindAndYear === undefined ? {} : { sameKindAndYear }) };
  return {
    outcome: classed.kind,
    checked: classed.checked,
    title,
    year,
    page,
    source,
    sourceWords,
    document,
    documentTaxYear,
    factChip,
    documentChip,
    say: classed.kind === 'blank' && !classed.checked ? BLANK_AS_READ : OUTCOME_SAY[classed.kind],
    ...named,
  };
};

// const pageNotReadOf = (fact: PersonFact): FieldOutcome => {
//   const { factChip, documentChip, year, page, source, sourceWords, document, documentTaxYear } = placeOf(fact);
const pageNotReadOf = (fact: PersonFact, twins?: ReadonlySet<string>): FieldOutcome => {
  const { factChip, documentChip, year, page, source, sourceWords, document, documentTaxYear, file, sameKindAndYear } = placeOf(fact, twins);
  const named = { ...(file === undefined ? {} : { file }), ...(sameKindAndYear === undefined ? {} : { sameKindAndYear }) };
  return {
    outcome: 'notProcessed',
    checked: false,
    title: page === null ? 'A page not read' : `Page ${page} not read`,
    year,
    page,
    source,
    sourceWords,
    document,
    documentTaxYear,
    factChip,
    documentChip,
    say: OUTCOME_SAY.notProcessed,
    ...named,
  };
};

// export const notFoundSay = (year: number | undefined, otherYears: readonly number[]): string => {
//   if (year === undefined) return OUTCOME_SAY.notFound;
//   if (otherYears.length === 0) return `No document on file for this client shows this for ${year}, or for any other year. Do not give a value.`;
//   return `No document on file for this client shows this for ${year}. It is on file only for ${otherYears.join(', ')}. Do not give a value for ${year}.`;
// };
// #1256 follow-up (review P2-1): said of the words matched, never of the documents
export const notFoundSay = (year: number | undefined, otherYears: readonly number[]): string => {
  if (year === undefined) return OUTCOME_SAY.notFound;
  if (otherYears.length === 0) return `Nothing on file for this client matched these words for ${year}, or for any other year. Do not give a value. Try other words or the line number.`;
  return `Nothing on file for this client matched these words for ${year}. The same words match values for ${otherYears.join(', ')}. Do not give a value for ${year}.`;
};
export const FHSA_NOTE = 'These are RRSP figures. This client also has FHSA participation room on file, a different account; ask for "FHSA room" to see it.';

// wf-chat-words-1125: the walk's chat said "all values are reviewed, none pending" because pendingCount
// counts only the values matching the question. These words count the client's whole file.
const valuesWord = (count: number): string => (count === 1 ? '1 value' : `${count} values`);
const isAre = (count: number): string => (count === 1 ? 'is' : 'are');
const NEVER_ALL_REVIEWED = 'Never say all values are reviewed or that none are pending.';
// Review of #1263 (P2-2): a page not read is said with the count, so "none pending" is never said while
// a page's values are unknown. The counts are pendingCount's rule, the unread-page note among them, as Check counts it.
const unreadSayOf = (unread: readonly string[]): string =>
  unread.length === 0 ? '' : ` Not read: ${unread.join('; ')}, so the values on ${unread.length === 1 ? 'that page are' : 'those pages are'} unknown.`;
export const pendingSayOf = (matched: number, onFile: number, complete: boolean, unread: readonly string[] = []): string => {
  const atLeast = complete ? '' : 'at least ';
  const unreadSay = unreadSayOf(unread);
  if (onFile === 0) {
    if (complete && unread.length === 0) return 'No value on file for this client is waiting for review: each one read was decided by an advisor or is a line the form leaves blank.';
    return `No value read so far is waiting for review.${complete ? '' : ' Not every value could be read.'}${unreadSay} ${NEVER_ALL_REVIEWED}`;
  }
  if (matched === 0) {
    return `No value matching this question is waiting for review, but ${atLeast}${valuesWord(onFile)} on file for this client ${isAre(onFile)} still waiting for advisor review and not used.${unreadSay} ${NEVER_ALL_REVIEWED}`;
  }
  if (matched === onFile) return `${complete ? '' : 'At least '}${valuesWord(onFile)} on file for this client ${isAre(onFile)} still waiting for advisor review and not used.${unreadSay} ${NEVER_ALL_REVIEWED}`;
  return `${valuesWord(matched)} matching this question, and ${atLeast}${valuesWord(onFile)} on file for this client in all, ${isAre(onFile)} still waiting for advisor review and not used.${unreadSay} ${NEVER_ALL_REVIEWED}`;
};
// pendingCount's test: not rejected, not sealed by the review route, not a line found blank (#926).
// Review of #1263 (P2-2): the note a page not read leaves counts too, as on main and in Check.
const isWaiting = (fact: PersonFact, reviewed: boolean): boolean => fact.status !== 'REJECTED' && !reviewed && !isSettledBlank(fact);
// A document's own count is of its values; its pages not read are listed beside it.
const isWaitingValue = (fact: PersonFact, reviewed: boolean): boolean => isWaiting(fact, reviewed) && !isPageNotRead(fact.fieldName);

// wf-chat-words-1125: nothing matched the words, but values are waiting: the answer may be among them.
export const waitingOnFileSay = (waiting: number): string =>
  `${valuesWord(waiting)} on this client's documents ${isAre(waiting)} still waiting for review, so the answer may be among them once an advisor checks them; documents lists what is on file. Never say a document may be missing or not in the workspace.`;

// wf-chat-words-1125: the documents this client's values come from, each with its review state, and the
// ones that share a kind and year with another (an old and a corrected T1 2024), which are named by file.
export const documentsOnFile = (
  own: readonly PersonFact[],
  reviewed: (fact: PersonFact) => boolean,
): { documents: DocumentOnFile[]; documentsAll: boolean; twins: ReadonlySet<string>; unread: string[] } => {
  const byDocument = new Map<string, PersonFact[]>();
  for (const fact of own) {
    if (fact.documentId === null) continue;
    byDocument.set(fact.documentId, [...(byDocument.get(fact.documentId) ?? []), fact]);
  }
  const shapes = [...byDocument.entries()].map(([id, facts]) => {
    const [first] = facts;
    const family = facts.find((one) => filled(one.documentFamily))?.documentFamily;
    const source: SourceKind = (family === undefined || family === null ? undefined : FAMILY_SOURCES[family]) ?? sourceOf(first);
    const taxYear = facts.map(documentTaxYearOf).find(isYear) ?? null;
    const label = facts.map(documentLabelOf).find((one): one is string => one !== null) ?? null;
    const file = facts.map(fileOf).find((one): one is string => one !== null) ?? null;
    return {
      id,
      kind: `${family ?? source}|${taxYear ?? '?'}`,
      label,
      file,
      source,
      taxYear,
      checked: facts.filter((one) => !isPageNotRead(one.fieldName) && reviewed(one)).length,
      waiting: facts.filter((one) => isWaitingValue(one, reviewed(one))).length,
      pagesNotRead: [...new Set(facts.filter((one) => isPageNotRead(one.fieldName)).map((one) => one.pageNumber).filter((page): page is number => page !== null))].sort((a, b) => a - b),
    };
  });
  const twins = new Set<string>();
  for (const shape of shapes) {
    // review of #1263 (P3-5): a shared title counts only for the same year
    const alike = shapes.filter((other) => other.kind === shape.kind || (shape.label !== null && other.label === shape.label && other.taxYear === shape.taxYear));
    if (alike.length > 1) twins.add(shape.id);
  }
  const sorted = [...shapes].sort(
    (left, right) =>
      (right.taxYear ?? 0) - (left.taxYear ?? 0) ||
      (left.label ?? left.file ?? '').localeCompare(right.label ?? right.file ?? '') ||
      (left.file ?? '').localeCompare(right.file ?? ''),
  );
  // review of #1263 (P3-4): a note may name more pages than the one it is stored on
  const pagesWord = (pages: readonly number[]): string => `${pages.length === 1 ? 'page' : 'pages'} ${pages.join(', ')} (the note may name more pages)`;
  const unread = sorted
    .filter((shape) => shape.pagesNotRead.length > 0)
    .map((shape) => `${pagesWord(shape.pagesNotRead)} of ${twins.has(shape.id) && shape.file !== null ? `${shape.label ?? 'Document'}, file ${shape.file}` : (shape.label ?? shape.file ?? 'a document')}`);
  const documents = sorted
    .slice(0, MAX_DOCUMENTS)
    .map((shape): DocumentOnFile => {
      const twin = twins.has(shape.id);
      const document = shape.label ?? shape.file ?? 'Document';
      const named = twin && shape.file !== null && shape.file !== document ? `${document}, file ${shape.file}` : document;
      const sourceWords = SOURCE_WORDS[shape.source];
      return {
        document,
        // review of #1263 (P3-6): the file's name only where two documents share a kind and year
        file: twin ? shape.file : null,
        sourceWords,
        taxYear: shape.taxYear,
        documentChip: UUID.test(shape.id) ? chip('extractedDocument', shape.id, named) : null,
        checked: shape.checked,
        waiting: shape.waiting,
        pagesNotRead: shape.pagesNotRead,
        sameKindAndYear: twin,
        say:
          `${named} (${sourceWords}${shape.taxYear === null ? '' : `, tax year ${shape.taxYear}`}) is on file for this client: ` +
          `${valuesWord(shape.checked)} checked by an advisor, ${valuesWord(shape.waiting)} waiting for review.` +
          (shape.pagesNotRead.length === 0 ? '' : ` Not read: ${pagesWord(shape.pagesNotRead)}.`) +
          (twin ? ' Another document of the same kind and year is on file, so name this file and the page for every value from it.' : ''),
      };
    });
  return { documents, documentsAll: shapes.length <= MAX_DOCUMENTS, twins, unread };
};

const byYearThenTitle = <T extends { year: number | null; title: string }>(left: T, right: T): number =>
  (right.year ?? 0) - (left.year ?? 0) || left.title.localeCompare(right.title);

// export const answerClientValues = async ({
//   input,
//   context,
//   dependencies,
// }: {
//   input: unknown;
//   context: unknown;
//   dependencies: ClientValuesDependencies;
// }): Promise<ClientValuesAnswer> => {
//   // Without both, Twenty runs the function with the app's own access, which reads every record.
//   const caller = (context ?? {}) as { workspaceMemberId?: unknown; userWorkspaceId?: unknown };
//   if (!filled(caller.workspaceMemberId) || !filled(caller.userWorkspaceId)) return refuse('no_member');
//
//   const asked = (input ?? {}) as { personId?: unknown; field?: unknown; year?: unknown };
//   const personId = typeof asked.personId === 'string' ? asked.personId.trim() : '';
//   if (!UUID.test(personId)) return refuse('missing_person');
//   const field = filled(asked.field) ? asked.field.trim() : undefined;
//   const year = Number.isSafeInteger(asked.year) ? (asked.year as number) : undefined;
//
//   const read = await dependencies.listPersonFactsAsCaller(personId);
//   if (read === undefined) return refuse('read_failed');
//
//   const asks = read.facts.filter((fact) => matchesAsked(fact, field, year));
//   const reviewed = (fact: PersonFact) => isReviewed(fact, dependencies.sealKey);
//   // #926: a line found blank on the form waits for no review
//   const pendingCount = asks.filter((fact) => fact.status !== 'REJECTED' && !reviewed(fact) && !isSettledBlank(fact)).length;
//   const backed = asks
//     .filter(reviewed)
//     .filter((fact) => !isSinFact(fact.fieldName))
//     .map(toValue)
//     .filter((value) => value.value !== '' && !holdsSin(value.value))
//     .sort((left, right) => (right.year ?? 0) - (left.year ?? 0) || left.title.localeCompare(right.title));
//
//   const values = backed.slice(0, MAX_VALUES);
//   const allRead = read.complete && backed.length <= MAX_VALUES;
//   return values.length === 0
//     ? { ok: true, values, pendingCount, allRead, say: NO_REVIEWED_VALUE }
//     : { ok: true, values, pendingCount, allRead };
// };
export const answerClientValues = async ({
  input,
  context,
  dependencies,
}: {
  input: unknown;
  context: unknown;
  dependencies: ClientValuesDependencies;
}): Promise<ClientValuesAnswer> => {
  // Without both, Twenty runs the function with the app's own access, which reads every record.
  const caller = (context ?? {}) as { workspaceMemberId?: unknown; userWorkspaceId?: unknown };
  if (!filled(caller.workspaceMemberId) || !filled(caller.userWorkspaceId)) return refuse('no_member');

  // const asked = (input ?? {}) as { personId?: unknown; field?: unknown; year?: unknown };
  // const personId = typeof asked.personId === 'string' ? asked.personId.trim() : '';
  // if (!UUID.test(personId)) return refuse('missing_person');
  // #1256 (stretch): a person, or else a company (its T2 values)
  const asked = (input ?? {}) as { personId?: unknown; companyId?: unknown; field?: unknown; year?: unknown };
  // const idOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  // #1256 follow-up (review P3-1): an id in capitals is the same record; Twenty stores them in lower case
  const idOf = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');
  const askedPerson = idOf(asked.personId);
  const askedCompany = idOf(asked.companyId);
  const subject: { kind: 'person' | 'company'; id: string } | undefined = UUID.test(askedPerson)
    ? { kind: 'person', id: askedPerson }
    : UUID.test(askedCompany) && dependencies.listCompanyFactsAsCaller !== undefined
      ? { kind: 'company', id: askedCompany }
      : undefined;
  if (subject === undefined) return refuse('missing_person');
  // const field = filled(asked.field) ? asked.field.trim() : undefined;
  // const year = Number.isSafeInteger(asked.year) ? (asked.year as number) : undefined;
  // #1256 follow-up (review P2-1): a year typed into the words is the year asked, unless one is passed
  // const typed = splitYear(filled(asked.field) ? asked.field.trim() : '');
  // const field = typed.field === '' ? undefined : typed.field;
  // const year = Number.isSafeInteger(asked.year) ? (asked.year as number) : typed.year;
  // #1256 re-review of #1260: a year in the words wins over a different one passed, and is said
  const typed = yearAsked(filled(asked.field) ? asked.field.trim() : '', Number.isSafeInteger(asked.year) ? (asked.year as number) : undefined);
  const field = typed.field === '' ? undefined : typed.field;
  const year = typed.year;
  const inYearsAsked = (fact: PersonFact) => typed.years.length < 2 || (fact.valueYear !== null && typed.years.includes(fact.valueYear));

  // const read = await dependencies.listPersonFactsAsCaller(personId);
  const read =
    subject.kind === 'person' ? await dependencies.listPersonFactsAsCaller(subject.id) : await dependencies.listCompanyFactsAsCaller?.(subject.id);
  if (read === undefined) return refuse('read_failed');

  // #1256 client boundary: the read asks for this client's facts only; any other's is dropped here too
  // const own = read.facts.filter((fact) => fact.personId === personId);
  // const own = read.facts.filter((fact) => (subject.kind === 'person' ? fact.personId === subject.id : fact.companyId === subject.id));
  const ownerOf = (fact: PersonFact) => ((subject.kind === 'person' ? fact.personId : fact.companyId) ?? '').toLowerCase();
  const own = read.facts.filter((fact) => ownerOf(fact) === subject.id);
  // const asks = own.filter((fact) => matchesAsked(fact, field, year));
  const asks = own.filter((fact) => matchesAsked(fact, field, year) && inYearsAsked(fact));
  const reviewed = (fact: PersonFact) => isReviewed(fact, dependencies.sealKey);
  // #926: a line found blank on the form waits for no review
  const pendingCount = asks.filter((fact) => fact.status !== 'REJECTED' && !reviewed(fact) && !isSettledBlank(fact)).length;
  // wf-chat-words-1125: the whole file's waiting count, said in words, and the documents on file
  const pendingOnFileCount = own.filter((fact) => isWaiting(fact, reviewed(fact))).length;
  const { documents, documentsAll, twins, unread } = documentsOnFile(own, reviewed);
  // review of #1263 (P2-2): one rule for both counts, so the matched count is never above the whole file's
  const reviewState = { pendingOnFileCount, pendingSay: pendingSayOf(pendingCount, pendingOnFileCount, read.complete, unread), documents, documentsAll };
  const backed = asks
    .filter(reviewed)
    .filter((fact) => !isSinFact(fact.fieldName))
    // .map(toValue)
    .map((fact) => toValue(fact, twins))
    .filter((value) => value.value !== '' && !holdsSin(value.value))
    .sort(byYearThenTitle);

  const values = backed.slice(0, MAX_VALUES);
  const allRead = read.complete && backed.length <= MAX_VALUES;
  const nameOf = subject.kind === 'person' ? dependencies.clientNameAsCaller : dependencies.companyNameAsCaller;
  const name = nameOf === undefined ? undefined : await nameOf(subject.id);
  const shownName = name === undefined ? '' : screened(name, '').trim();
  const client = shownName === '' ? {} : { client: { name: shownName, clientChip: chip(subject.kind, subject.id, shownName) } };
  const said = values.length === 0 ? { say: NO_REVIEWED_VALUE } : {};
  // if (field === undefined) return { ok: true, values, pendingCount, allRead, ...said, ...client };
  // if (field === undefined) return { ok: true, values, pendingCount, allRead, ...said, ...(typed.yearNote === undefined ? {} : { note: typed.yearNote }), ...client };
  if (field === undefined) return { ok: true, values, pendingCount, allRead, ...said, ...(typed.yearNote === undefined ? {} : { note: typed.yearNote }), ...client, ...reviewState };

  // #1256: for a field asked, every other outcome is told apart, and none gives a value
  const others = asks
    .map((fact) => classify(fact, reviewed(fact)))
    .filter((classed): classed is Exclude<Classed, { kind: 'value' }> => classed !== undefined && classed.kind !== 'value')
    // .map(outcomeOf)
    .map((classed) => outcomeOf(classed, twins))
    .sort(byYearThenTitle);
  const outcomes: (FieldOutcome | NotFound)[] = others.slice(0, MAX_VALUES);
  if (backed.length === 0 && others.length === 0) {
    const anyYear = own.filter((fact) => matchesAsked(fact, field, undefined) && classify(fact, reviewed(fact)) !== undefined);
    const otherYears = [...new Set(anyYear.map((fact) => fact.valueYear).filter(isYear))].filter((one) => one !== year).sort((left, right) => right - left);
    // outcomes.push({ outcome: 'notFound', asked: screened(field, 'this'), year: year ?? null, otherYears, say: notFoundSay(year, otherYears) });
    // wf-chat-words-1125: nothing matched, yet values wait: said, so the chat never calls the document missing
    // values only: a page not read is its own outcome just below
    const waitingValues = own.filter((fact) => isWaitingValue(fact, reviewed(fact))).length;
    const waitingSaid = waitingValues === 0 ? {} : { waitingOnFile: waitingValues };
    const saidNotFound = waitingValues === 0 ? notFoundSay(year, otherYears) : `${notFoundSay(year, otherYears)} ${waitingOnFileSay(waitingValues)}`;
    outcomes.push({ outcome: 'notFound', asked: screened(field, 'this'), year: year ?? null, otherYears, ...waitingSaid, say: saidNotFound });
    // a page left unread may hold it: said, never guessed
    const unread = own.filter((fact) => isPageNotRead(fact.fieldName) && (year === undefined || fact.valueYear === null || fact.valueYear === year));
    // outcomes.push(...unread.slice(0, MAX_VALUES).map(pageNotReadOf));
    outcomes.push(...unread.slice(0, MAX_VALUES).map((fact) => pageNotReadOf(fact, twins)));
  }
  // return { ok: true, values, pendingCount, allRead, ...said, outcomes, ...client };
  // #1256 follow-up (review P2-2): room asked with no account named gives the RRSP's, and says the FHSA's is there
  const words = askedWords(field);
  const fhsaOnFile = own.some((fact) => isFhsaField(fact.fieldName) && classify(fact, reviewed(fact)) !== undefined);
  // const note = asksRrspRoom(words) && !words.includes('rrsp') && fhsaOnFile ? { note: FHSA_NOTE } : {};
  const notes = [...(typed.yearNote === undefined ? [] : [typed.yearNote]), ...(asksRrspRoom(words) && !words.includes('rrsp') && fhsaOnFile ? [FHSA_NOTE] : [])];
  const note = notes.length === 0 ? {} : { note: notes.join(' ') };
  // return { ok: true, values, pendingCount, allRead, ...said, outcomes, ...note, ...client };
  return { ok: true, values, pendingCount, allRead, ...said, outcomes, ...note, ...client, ...reviewState };
};
