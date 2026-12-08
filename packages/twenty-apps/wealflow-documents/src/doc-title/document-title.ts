import { documentTitleWords } from '../categories/document-category.ts';
import { documentYear, TAX_YEAR_FIELDS, YEAR_DATE_FIELDS, isDocumentYearField, type YearSourceFact } from '../fact-year/fact-year.ts';
import { errorClass } from '../pages/store-pages.ts';

// #1075: a read document's short title ("T1 2024") and year, for the client page, Upload and Search.
// The words come from category-settings.json; the year from main's documentYear: only an approved,
// sealed year answer counts, and only when every year answer was read (CR-2 on #1076). Never a value
// besides the year.

export type TitledDocument = {
  id: string;
  status: string | null;
  documentFamily: string | null;
  classifierLabel: string | null;
  familyReason: string | null;
  title: string | null;
  year: number | null;
};

export type YearFact = YearSourceFact;

// complete is false when the document holds more year answers than were read: then no year is given.
export type YearFacts = { facts: YearFact[]; complete: boolean };

export type DocumentTitle = { title: string | null; year: number | null };

export type DocumentTitleDependencies = {
  loadDocument: (documentId: string) => Promise<TitledDocument | undefined>;
  // the document's answers to its year fields only, every one of them
  loadYearFacts: (documentId: string) => Promise<YearFacts>;
  writeTitle: (documentId: string, title: DocumentTitle) => Promise<void>;
  // The review seal key, read when the title is written. Undefined: no year counts as approved (#750).
  readSealKey: () => string | undefined;
};

export type DocumentTitleOutcome =
  | { outcome: 'written' | 'unchanged'; title: DocumentTitle }
  | { outcome: 'not_found' | 'still_reading' | 'not_a_year' | 'unsettled' }
  | { outcome: 'failed'; error: string };

export const DOCUMENT_TITLE_TRIGGER_FIELD_NAMES = ['status', 'documentFamily', 'classifierLabel', 'familyReason'] as const;

// What a year's approval is read from, as the year move's (YEAR_MOVE_FIELD_NAMES): a write that
// breaks the seal un-approves the year.
export const DOCUMENT_TITLE_FACT_TRIGGER_FIELD_NAMES = [
  'editedValue',
  'extractedValue',
  'status',
  'fieldName',
  'reviewedAt',
  'reviewedById',
  'rejectReason',
  'reviewRound',
  'reviewSeal',
] as const;

// Reading has ended: a failed read keeps its family's words, so the row still says what it is.
const READ_ENDED: readonly string[] = ['READY', 'FAILED'];

export const YEAR_FIELD_NAMES: readonly string[] = Object.freeze([...TAX_YEAR_FIELDS, ...YEAR_DATE_FIELDS]);

// A run reads again after its write; a later edit meanwhile is then picked up. This bounds the passes.
const MAX_PASSES = 3;

// The approved year, or none: a pending answer, two different years or a partial read give none.
export const readDocumentYear = ({ facts, complete }: YearFacts, sealKey: string | undefined): number | null => {
  if (!complete) return null;
  const year = documentYear(facts, sealKey);
  return year.kind === 'year' ? year.year : null;
};

export const documentTitleFor = (
  document: Pick<TitledDocument, 'documentFamily' | 'classifierLabel' | 'familyReason'>,
  yearFacts: YearFacts,
  sealKey: string | undefined,
): DocumentTitle => {
  const words = documentTitleWords(document);
  const year = readDocumentYear(yearFacts, sealKey);
  return { title: words === null ? null : year === null ? words : `${words} ${year}`, year };
};

const sameTitle = (document: TitledDocument, title: DocumentTitle) => (document.title ?? null) === title.title && (document.year ?? null) === title.year;

// Codes only: never the title, which a later family could make carry more than a year.
const logged = (outcome: DocumentTitleOutcome): DocumentTitleOutcome => {
  const detail =
    'title' in outcome ? ` words:${outcome.title.title === null ? 'none' : 'yes'} year:${outcome.title.year === null ? 'none' : 'yes'}` : 'error' in outcome ? ` ${outcome.error}` : '';
  console.log(`document_title ${outcome.outcome}${detail}`);
  return outcome;
};

const decide = async (documentId: string, dependencies: DocumentTitleDependencies): Promise<DocumentTitleOutcome> => {
  let wrote: DocumentTitle | undefined;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const document = await dependencies.loadDocument(documentId);
    if (document === undefined) return { outcome: 'not_found' };
    if (!READ_ENDED.includes(document.status ?? '')) return { outcome: 'still_reading' };
    const title = documentTitleFor(document, await dependencies.loadYearFacts(documentId), dependencies.readSealKey());
    if (sameTitle(document, title)) return { outcome: wrote === undefined ? 'unchanged' : 'written', title };
    await dependencies.writeTitle(documentId, title);
    wrote = title;
  }
  return { outcome: 'unsettled' };
};

export const writeDocumentTitle = async (documentId: string, dependencies: DocumentTitleDependencies): Promise<DocumentTitleOutcome> => {
  try {
    return logged(await decide(documentId, dependencies));
  } catch (error) {
    return logged({ outcome: 'failed', error: errorClass(error) });
  }
};

type FactEventRecord = { fieldName?: string | null; extractedDocumentId?: string | null };

// An answer's edit moves the title only when it is a year answer, before or after the edit.
export const writeDocumentTitleForFact = async (
  event: { before?: FactEventRecord | null; after?: FactEventRecord | null },
  dependencies: DocumentTitleDependencies,
): Promise<DocumentTitleOutcome> => {
  const yearAnswer = isDocumentYearField(event.after?.fieldName) || isDocumentYearField(event.before?.fieldName);
  const documentId = event.after?.extractedDocumentId ?? event.before?.extractedDocumentId;
  if (!yearAnswer || typeof documentId !== 'string' || documentId === '') return logged({ outcome: 'not_a_year' });
  return writeDocumentTitle(documentId, dependencies);
};
