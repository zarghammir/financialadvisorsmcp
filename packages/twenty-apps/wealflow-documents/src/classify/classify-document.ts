import { documentWords, type PageWords, parsePageWordsFile, withoutHidden, wordsShowSin } from '../extract/document-words.ts';
import { type StoredFile } from '../extract/extract-document.ts';
import { type GateLogger } from '../sin-gate/gate.ts';
import { CLASSIFIER_VERSION, type ClassifiedFamily, decideFamily, type FamilyReason } from './family.ts';
import { familyNote } from './family-note.ts';
import { certainty, type ClassifyPage } from './rules.ts';

// Sorting documents (#521): once every page is read, the rules sort the document from its masked
// words, through the extractor's own SIN-checked path, and set its family; the family then starts
// the extractor. A sort that is unsure, mixed, a checklist or not one this app reads is held for a
// person, the reason kept. A family a person picked is never overwritten (ruling 74). README,
// "Sorting documents".

export type ClassifyFields =
  | {
      documentFamily: ClassifiedFamily;
      familyConfidence: number;
      familySource: 'RULES';
      familyReason: null;
      familyMixedFromPage: null;
      familyNote: null;
      classifierLabel: string;
      classifierVersion: string;
    }
  | {
      // stored as the default, so a document made with no family still shows in "Documents to sort"
      documentFamily: 'UNKNOWN';
      familyConfidence: number | null;
      familySource: null;
      familyReason: FamilyReason;
      familyMixedFromPage: number | null;
      // the sentence the document shows while it waits for a person
      familyNote: string;
      classifierLabel: string | null;
      classifierVersion: string;
    };

export type ClassifyDocumentDependencies = {
  // one UPDATE … WHERE: true only for the one delivery that set classifiedAt
  claimDocument: (documentId: string, classifiedAt: string) => Promise<boolean>;
  readPageWords: (documentId: string) => Promise<StoredFile[] | undefined>;
  readWordsFile: (file: StoredFile) => Promise<Uint8Array>;
  // #977: the page numbers the reading refused
  readRefusedPages?: (documentId: string) => Promise<number[]>;
  // only while the family is still UNKNOWN: false when a person picked one first
  writeResult: (documentId: string, fields: ClassifyFields) => Promise<boolean>;
  now: () => Date;
  logger?: GateLogger;
};

export type ClassifyOutcome = 'not_claimed' | 'classified' | 'held' | 'person_picked';

// exported for the sweep, which writes the same fields for a sort stopped before its write (#943)
export const heldFields = (reason: FamilyReason): ClassifyFields => ({
  documentFamily: 'UNKNOWN',
  familyConfidence: null,
  familySource: null,
  familyReason: reason,
  familyMixedFromPage: null,
  familyNote: familyNote(reason, null),
  classifierLabel: null,
  classifierVersion: CLASSIFIER_VERSION,
});

// The extractor's path, unchanged: every file parsed whole or the run stops, then the joined
// words checked for a SIN before anything reads them, hidden words first in and then left out.
const loadPages = async (
  files: readonly StoredFile[],
  readWordsFile: ClassifyDocumentDependencies['readWordsFile'],
): Promise<{ pages: ClassifyPage[]; wordCount: number } | 'WORDS_UNREADABLE' | 'SIN_SHOWN'> => {
  const parsed: PageWords[] = [];
  for (const file of [...files].sort((left, right) => left.label.localeCompare(right.label))) {
    const page = parsePageWordsFile(await readWordsFile(file).catch(() => new Uint8Array()));
    if (page === undefined) return 'WORDS_UNREADABLE';
    parsed.push(page);
  }
  const everyWord = parsed.length > 0 ? documentWords(parsed) : undefined;
  if (everyWord === undefined || everyWord.words.length === 0) return 'WORDS_UNREADABLE';
  if (wordsShowSin(everyWord)) return 'SIN_SHOWN';
  const words = documentWords(withoutHidden(parsed));
  if (words === undefined) return 'WORDS_UNREADABLE';
  if (wordsShowSin(words)) return 'SIN_SHOWN';
  const pageNumbers = [...new Set(parsed.map((page) => page.pageNumber))].sort((left, right) => left - right);
  return {
    pages: pageNumbers.map((pageNumber) => ({
      pageNumber,
      words: words.words.filter((word) => word.pageNumber === pageNumber),
    })),
    wordCount: words.words.length,
  };
};

export const classifyDocument = async (
  documentId: string,
  dependencies: ClassifyDocumentDependencies,
): Promise<ClassifyOutcome> => {
  const logger = dependencies.logger ?? console;
  // codes and counts only: no word, value, name or id of the document goes to a log
  const summary: Record<string, unknown> = { event: 'classify_document', version: CLASSIFIER_VERSION };
  const log = (outcome: ClassifyOutcome, fields: Record<string, unknown> = {}): ClassifyOutcome => {
    logger.info(JSON.stringify({ ...summary, outcome, ...fields }));
    return outcome;
  };
  const write = async (fields: ClassifyFields): Promise<ClassifyOutcome> => {
    const written = await dependencies.writeResult(documentId, fields);
    if (!written) return log('person_picked');
    return log(fields.familySource === 'RULES' ? 'classified' : 'held', { reason: fields.familyReason });
  };

  if (!(await dependencies.claimDocument(documentId, dependencies.now().toISOString()))) return log('not_claimed');
  try {
    const files = await dependencies.readPageWords(documentId);
    const loaded = files === undefined ? 'WORDS_UNREADABLE' : await loadPages(files, dependencies.readWordsFile);
    if (typeof loaded === 'string') return await write(heldFields(loaded));
    summary.pages = loaded.pages.length;
    summary.words = loaded.wordCount;

    // #977: a refused page has no words file; only a page still without words counts
    const read = new Set(loaded.pages.map((page) => page.pageNumber));
    const refused = ((await dependencies.readRefusedPages?.(documentId).catch(() => [])) ?? []).filter((page) => Number.isSafeInteger(page) && page > 0 && !read.has(page));
    if (refused.length > 0) summary.refusedPages = refused.length;
    const decision = decideFamily(loaded.pages, refused);
    summary.label = decision.label;
    summary.certainty = certainty({ label: decision.label, confidence: decision.confidence, abstained: decision.label === 'unknown' });
    if (decision.kind === 'classified') {
      return await write({
        documentFamily: decision.family,
        familyConfidence: decision.confidence,
        familySource: 'RULES',
        familyReason: null,
        familyMixedFromPage: null,
        familyNote: null,
        classifierLabel: decision.label,
        classifierVersion: CLASSIFIER_VERSION,
      });
    }
    return await write({
      documentFamily: 'UNKNOWN',
      familyConfidence: decision.confidence,
      familySource: null,
      familyReason: decision.reason,
      familyMixedFromPage: decision.refusedPage ?? decision.mixedFromPage,
      familyNote: familyNote(decision.reason, decision.refusedPage ?? decision.mixedFromPage, decision.secondT1Return === true),
      classifierLabel: decision.label,
      classifierVersion: CLASSIFIER_VERSION,
    });
  } catch (error) {
    // the claim stays: a repeated event never sorts it twice; a person picks the family
    logger.info(JSON.stringify({ ...summary, outcome: 'failed' }));
    await dependencies.writeResult(documentId, heldFields('FAILED')).catch(() => false);
    throw error;
  }
};
