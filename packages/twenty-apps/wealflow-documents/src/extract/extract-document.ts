import { DoclingPendingError } from '../sin-gate/docling-protocol.ts';
import { VALUE_YEAR_BASES } from '../fact-year/value-year.ts';
// #1047: a value moved off its document's year (last year's column) is its own fact, even while the
// year itself waits for review and both read null; other bases leave the key as it was
const MOVED_BASES: ReadonlySet<unknown> = new Set([VALUE_YEAR_BASES.PRIOR_YEAR, VALUE_YEAR_BASES.NEXT_YEAR]);
export const factStorageKey = (fact: { fieldName: string; extractedValue: string; pageNumber: number | null; valueYear?: number | null; valueYearBasis?: string | null; partyIndex?: number | null; boxX?: number | null; boxY?: number | null; sourceMethod?: string | null; fieldLabel?: string | null }) => {
  const identity = fact.fieldName.includes('.field_') && typeof fact.boxX === 'number' && Number.isFinite(fact.boxX) && typeof fact.boxY === 'number' && Number.isFinite(fact.boxY)
    ? ['form-source', Math.round(fact.boxX * 1000), Math.round(fact.boxY * 1000)] : [fact.fieldName];
  return JSON.stringify([...identity, ...(fact.sourceMethod?.startsWith('docling-') ? [(fact.fieldLabel ?? fact.fieldName).toLowerCase().replace(/[^a-z0-9]/g,'')] : []), fact.extractedValue, fact.pageNumber, fact.valueYear ?? null, fact.partyIndex ?? null, ...(MOVED_BASES.has(fact.valueYearBasis) ? [fact.valueYearBasis] : [])]);
};
import type { FieldInventory } from './all-form-fields.ts';
import { checkFactOwner } from '../fact-owner/fact-owner.ts';
import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';
import { fileFactYears, isDocumentYearField, type ValueYearBasis, valueYearFor, yearOfYearFact } from '../fact-year/fact-year.ts';
import { type GateLogger } from '../sin-gate/gate.ts';
import { mistralAllowsModel } from '../sin-gate/destinations.ts';
import { SinGateRefusedError } from '../sin-gate/errors.ts';
import { parseRefusal, type RefusalStage } from '../sin-gate/refusal-reason.ts';
import { WaitingForBudgetError } from '../sin-gate/spend.ts';
import { BLANK_LINE_SENTENCE, type CheckedFact, type CheckedFacts, checkFacts, holdFact, type DropReason, droppedCount, oneFactPerPrint } from './check-facts.ts';
import { amountAfterCode, SECOND_READING_HOLD } from './second-reading.ts';
import {
  documentBlock,
  documentTag,
  type DocumentWords,
  documentWords,
  type PageWords,
  parsePageWordsFile,
  withoutHidden,
  wordsShowSin,
} from './document-words.ts';
import { countPrintedAmounts } from './printed-amounts.ts';
import { aiLineCode, compareT1Lines } from './compare-t1-lines.ts';
import { readExtractModel, readExtractPrices, readMaxInputTokens, readNoaRowsMode, readT1LinesMode } from './extract-config.ts';
import { CHAT_PATH, type ExtractFailure, ExtractFailedError, type ModelAnswer, modelBody, type ModelRequest } from './call-model.ts';
import { estimateTokens } from '../sin-gate/usage-cost.ts';
import { compareNoticeRows } from './noa-rows.ts';
import { type FamilySchema, familySchema, SCHEMA_PACK_VERSION, withoutRuleRead } from './schema-pack.ts';
import { noPartyNote } from './t2-schedule-50.ts';
import { DATE_RUNS_ON_HOLD } from './t1-rules.ts';
// import { type BlankProof, LINE_NOT_READ_HOLD, pageLayoutOf, T1_SUPPORTING_MARK } from './t1-rows.ts';
import { AI_READ_TOO_HOLD, type BlankProof, LINE_NOT_READ_HOLD, pageLayoutOf, T1_SUPPORTING_MARK } from './t1-rows.ts';

// Reading values (#522 the extractor, #523 T1): one claimed run a document, from its words files
// to Pending facts, then READY. README, "Reading values", has the design.

export const EXTRACT_SENTENCES: Record<
  ExtractFailure | 'wordsUnreadable' | 'refused' | 'noPages' | 'noValues' | 'jobFailed' | 'modelNotAllowed',
  string
> = {
  wordsUnreadable: 'The read pages couldn’t be opened, so no values were read.',
  sinShown: 'A page still showed a SIN, so its values weren’t read.',
  tooLong: 'This document is too long to read its values in one go. Split it into smaller files and upload them again.',
  invalidOutput: 'The values couldn’t be read in a form we could check. Try uploading it again.',
  noAnswer: 'The reading service didn’t answer. Try uploading it again later.',
  refused: 'The values weren’t sent to be read, to keep the SIN safe.',
  noPages: 'The page we read values from wasn’t found in this document, so no values were read.',
  noValues: 'No values could be read from this document.',
  jobFailed: 'Something went wrong reading the values. Try uploading it again.',
  modelNotAllowed:
    'No values were read because the AI model set in WealFlow’s settings isn’t one the app allows. Change it back to the standard model and upload the document again.',
};

export const EXTRACT_NOT_CONFIGURED = 'extract_not_configured';

export type StoredFile = { label: string; url: string };

export type ClaimedDocument = {
  documentFamily: string | null;
  personId: string | null;
  companyId: string | null;
  pageWords: StoredFile[];
  // page numbers the reading left out: outside OCR failed after its retries, or the page was refused
  ocrFailedPages?: readonly string[];
  refusedPages?: readonly string[];
  // #977: why each refused page was refused (refusalText)
  refusedPageReasons?: readonly string[];
};

export type FactRow = CheckedFact & {
  extractedDocumentId: string;
  status: 'PENDING';
  schemaPackVersion: string;
  subject: string;
  personId: string | null;
  companyId: string | null;
  valueYear: number | null;
  valueYearBasis: ValueYearBasis | null;
};

export type FinishFields =
  | { status: 'READY'; schemaPackVersion: string; failureReason: null }
  | { status: 'FAILED'; failureReason: string }
  | { status: 'WAITING_FOR_BUDGET'; extractionRunId: null }
  | { status: 'PROCESSING'; extractionRunId: null; failureReason: null };

export type ExtractDocumentDependencies = {
  // true only for the one run whose claim moved the document (CR-1 N1 on #520)
  claimDocument: (documentId: string, runId: string) => Promise<boolean>;
  // read again after the claim, and only while this run holds it
  readClaimedDocument: (documentId: string, runId: string) => Promise<ClaimedDocument | undefined>;
  releaseClaim: (documentId: string, runId: string) => Promise<void>;
  readWordsFile: (file: StoredFile) => Promise<Uint8Array>;
  extractAllFields?: (documentId: string, pages: readonly PageWords[], model: string, requestId: string, coveredTaxLines?: readonly string[]) => Promise<FieldInventory>;
  existingFactKeys?: (documentId: string) => Promise<Set<string>>;
  countFacts: (documentId: string) => Promise<number>;
  createFacts: (rows: FactRow[]) => Promise<void>;
  // only while the document is PROCESSING and this run's: false when another write came first
  finishDocument: (documentId: string, runId: string, fields: FinishFields) => Promise<boolean>;
  callModel: (request: ModelRequest) => Promise<ModelAnswer>;
  // #818: the run's counts and each list line's outcome, kept on the document while this run holds
  // it. Counts and line codes only: never a value, a word of a page, a name or an id.
  storeReadingSummary?: (documentId: string, runId: string, summary: string) => Promise<void>;
  environment?: Record<string, string | undefined>;
  logger?: GateLogger;
  // unused since #870 (the tag comes from the words); older trees, replayed, still ask for it
  newTag?: () => string;
};

export type ExtractOutcome =
  | 'parser_pending'
  | 'not_configured'
  | 'not_claimed'
  | 'released'
  | 'ready'
  | 'already_read'
  | 'waiting_for_budget'
  | 'failed';

class StopRun extends Error {
  readonly reason: keyof typeof EXTRACT_SENTENCES;

  constructor(reason: keyof typeof EXTRACT_SENTENCES) {
    super(reason);
    this.reason = reason;
  }
}

// The owner, 13 Nov: no document is too long. The model reads at most `maxInputTokens` a request
// (its own context limit), so the pages go in groups, in page order, each as large as fits. A
// page too large alone is a group of its own, and its call alone fails.
export const pageGroups = (pages: readonly PageWords[], fits: (group: readonly PageWords[]) => boolean): PageWords[][] => {
  const groups: PageWords[][] = [];
  for (const page of pages) {
    const last = groups[groups.length - 1];
    if (last !== undefined && fits([...last, page])) last.push(page);
    else groups.push([page]);
  }
  return groups;
};

// what one request of these words would count, by the transport's own rule
const requestTokens = (model: string, family: FamilySchema, words: DocumentWords): number =>
  estimateTokens(JSON.stringify(modelBody({ model, family, documentBlock: documentBlock(words, documentTag(words)) })));

// a single field the AI didn't read because its call failed: said on the page it would be on
export const AI_MISSING_HOLD = 'The AI reading of this page didn’t finish, so this wasn’t read. Check it on the page.';
// #818: a single field the form always prints that the reader answered nothing for
export const NOT_FOUND_HOLD = 'The reader didn’t find this on the page. Check it on the page.';
// #818: a single field whose reading a check dropped: held empty, never left out, with why in words
export const SIN_DROP_HOLD = 'This read like a SIN, so it wasn’t kept. Check it on the page.';
export const UNREADABLE_DROP_HOLD = 'The reader found this but couldn’t read it as a value. Check it on the page.';
export const MISMATCH_DROP_HOLD = 'The reader’s answer for this didn’t match the words on the page, so it wasn’t kept. Check it on the page.';
export const singleDropHold = (reason: DropReason): string =>
  reason === 'sinShown' ? SIN_DROP_HOLD : reason === 'unreadableValue' ? UNREADABLE_DROP_HOLD : MISMATCH_DROP_HOLD;

// on the first page that prints the single fields when the group has one, else its first page
const printsLabel = (pages: readonly PageWords[], label: RegExp | undefined): boolean =>
  label !== undefined && pages.some((page) => label.test(page.words.map((word) => word.text).join(' ')));

const printsValue = (pages: readonly PageWords[], value: RegExp | undefined): boolean =>
  value !== undefined && pages.some((page) => page.words.some((word) => value.test(word.text)));

const missingNote = (fieldName: string, words: DocumentWords, holdReason = AI_MISSING_HOLD, onPages: readonly number[] = []): CheckedFact => {
  const pages = words.words.map((word) => word.pageNumber);
  const page = Math.min(...(pages.some((one) => onPages.includes(one)) ? pages.filter((one) => onPages.includes(one)) : pages));
  const onPage = words.words.filter((word) => word.pageNumber === page);
  const left = Math.min(...onPage.map((word) => word.boxX));
  const top = Math.min(...onPage.map((word) => word.boxY));
  return {
    fieldName,
    extractedValue: '',
    pageNumber: page,
    boxX: left,
    boxY: top,
    boxWidth: Math.max(...onPage.map((word) => word.boxX + word.boxWidth)) - left,
    boxHeight: Math.max(...onPage.map((word) => word.boxY + word.boxHeight)) - top,
    confidence: null,
    holdReason,
  };
};

// #936: a page the reading left out has no words, so nothing after it knew the page was there.
// One held note a page, on the whole page. The same words whatever the cause: a refused page may
// be one that showed a SIN, and the sentence never says so.
export const PAGE_NOT_READ = 'page_not_read';
export const pageNotReadHold = (pageNumber: number): string =>
  `Page ${pageNumber} couldn’t be read, so none of its values are here. Check that page in the original file.`;
// #977 (PM, 17 Nov): a refused page with a stored reason says why, in the stage's own fixed words.
// The digits themselves are never kept, so the sentence can only say what the check saw.
const REFUSAL_WORDS: Record<RefusalStage, string> = {
  reader: 'the page reader couldn’t open it safely',
  gate: 'its picture didn’t pass the safety check',
  answer: 'the text read from it had a run of digits that could be a SIN',
  page: 'its words, read together, had a run of digits that could be a SIN',
};
export const pageRefusedHold = (pageNumber: number, stage: RefusalStage): string =>
  `Page ${pageNumber} was left out because ${REFUSAL_WORDS[stage]}. None of its values are here. Check that page in the original file.`;
// #1042 (product ruling): a refusal for what a page showed costs only that send's pages. The gate is the
// same: nothing was sent and nothing reserved. A refusal of how the run is set up still fails it.
// Matched on the whole message, so no other refusal can pass for one of these two.
const PAGE_REFUSALS: ReadonlyMap<string, string> = new Map(
  [['a SIN remained', 'unmasked_sin'], ['a page the redactor did not clear', 'uncleared_page']].map(([reason, rule]) => [new SinGateRefusedError(reason).message, rule]),
);
// any other refusal by the rule its message names: a code for the log, never the message itself
const GATE_RULES = [['local parser that did not prove', 'parser_identity'], ['reader socket path', 'reader_socket'], ['reader secret shorter', 'reader_secret'], ['local parser payload above', 'parser_payload_limit'], ['local parser answer above', 'parser_answer_limit'], ['reader answer that ended early', 'parser_connection'], ['a live call with no', 'provider_key_missing'], ['a request the gate did not make', 'gate_identity'], ['an encoded image or file', 'encoded_file'], ['a forbidden field', 'forbidden_field'], ['a model not on the list', 'forbidden_model']] as const;
export const gateRuleOf = (error: SinGateRefusedError): string =>
  PAGE_REFUSALS.get(error.message) ?? GATE_RULES.find(([message]) => error.message.includes(message))?.[1] ?? 'other';
const pageContentRule = (error: unknown): string | undefined => (error instanceof SinGateRefusedError ? PAGE_REFUSALS.get(error.message) : undefined);
const pagesLabel = (pageNumbers: readonly number[]): string =>
  pageNumbers.length === 1 ? `Page ${pageNumbers[0]}` : `Pages ${pageNumbers.slice(0, -1).join(', ')} and ${pageNumbers[pageNumbers.length - 1]}`;
// the document's note and the hold on every value from those pages: page numbers only, never a digit from a page
export const sinRefusedHold = (pageNumbers: readonly number[]): string =>
  pageNumbers.length === 1
    ? `Page ${pageNumbers[0]} may show a SIN, so it was not sent to the AI reader; any value read from it is held for you to check.`
    : `${pagesLabel(pageNumbers)} may show a SIN, so they were not sent to the AI reader; any value read from them is held for you to check.`;
export const refusalStages = (reasons: readonly string[] | undefined): Map<number, RefusalStage> => {
  const stages = new Map<number, RefusalStage>();
  for (const text of reasons ?? []) {
    const refusal = parseRefusal(text);
    if (refusal !== undefined && !stages.has(refusal.pageNumber)) stages.set(refusal.pageNumber, refusal.stage);
  }
  return stages;
};
// the two lists as page numbers with no words file, and each cause's count for the log
export const unreadPages = (
  document: Pick<ClaimedDocument, 'ocrFailedPages' | 'refusedPages'>,
  readPages: ReadonlySet<number>,
): { pages: number[]; ocrFailed: number; refused: number } => {
  const numbers = (texts: readonly string[] | undefined) =>
    new Set((texts ?? []).map(Number).filter((page) => Number.isInteger(page) && page > 0 && !readPages.has(page)));
  const refused = numbers(document.refusedPages);
  const failed = [...numbers(document.ocrFailedPages)].filter((page) => !refused.has(page));
  return { pages: [...refused, ...failed].sort((left, right) => left - right), ocrFailed: failed.length, refused: refused.size };
};

// the year the pages print, though no one has approved it yet: one year, or none
const printedOwnYear = (facts: readonly CheckedFact[]): number | null => {
  const printedYears = new Set(facts.filter((fact) => isDocumentYearField(fact.fieldName)).map((fact) => yearOfYearFact(fact.fieldName, fact.extractedValue)));
  return printedYears.size === 1 ? [...printedYears][0] : null;
};

export const BLANK_PROOF_LIMIT =
  'Proven from what both OCR readings show on the page, not from the ink: a faint or handwritten entry both readings missed can’t be seen.';
const roundedBox = (box: Pick<CheckedFact, 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>) =>
  Object.fromEntries(Object.entries(box).map(([key, value]) => [key, typeof value === 'number' ? Math.round(value * 10_000) / 10_000 : value]));
// #1202: a proven blank stands only with the return's tax year and no other fact for its line in
// that year (a value, a held row or an unreadable entry, an unknown year counting as that year).
// Else it is held again as before, or dropped beside the line's own fact. Boxes and codes only
// const checkedBlankProofs = (
export const checkedBlankProofs = (
  facts: CheckedFact[],
  provenBlanks: ReadonlyMap<CheckedFact, { code: string; proof: BlankProof }>,
  lineOutcomes: Record<string, unknown> | undefined,
  summary: Record<string, unknown>,
): Record<string, unknown> => {
  const ownYear = printedOwnYear(facts);
  const blanks: Record<string, unknown>[] = [];
  let refusedNoYear = 0;
  let refusedSameYear = 0;
  for (const [blank, { code, proof }] of provenBlanks) {
    const sameLine = new RegExp(`(?:^|[._])line_${code}(?=_|\\.|$)`);
    const others = facts.filter(
      (fact) =>
        fact !== blank &&
        fact.extractionState !== 'blank' &&
        sameLine.test(fact.fieldName) &&
        (fact.extractedValue.trim() !== '' || fact.extractionState === 'unreadable' || (fact.holdReason ?? '') !== '') &&
        [ownYear, null].includes(valueYearFor(fact, ownYear).valueYear),
    );
    if (ownYear !== null && others.length === 0) {
      const { besideRowNumber, ...checks } = proof.checks;
      blanks.push({
        page: blank.pageNumber,
        code,
        year: ownYear,
        region: roundedBox(proof.region),
        method: 'row-number-twice+region',
        checks: { ...checks, ...(besideRowNumber ? { besideRowNumber } : {}), taxYear: true, noValueSameYear: true },
      });
      continue;
    }
    if (ownYear === null) refusedNoYear += 1;
    else refusedSameYear += 1;
    // const at = facts.indexOf(blank);
    // a copied blank is no longer in the list: splice(-1) would drop the last fact
    // if (at < 0) continue;
    // fail closed: a copy of the blank, found by its line, page and method, is refused as the blank is
    const own = facts.indexOf(blank);
    const at = own >= 0 ? own : facts.findIndex((fact) => fact.fieldName === blank.fieldName && fact.pageNumber === blank.pageNumber && fact.sourceMethod === blank.sourceMethod);
    if (at < 0) continue;
    if (others.some((fact) => !fact.fieldName.includes(T1_SUPPORTING_MARK))) facts.splice(at, 1);
    else {
      const held: CheckedFact = { ...blank, ...proof.line, holdReason: LINE_NOT_READ_HOLD };
      delete held.extractionState;
      delete held.sourceMethod;
      facts[at] = held;
    }
    if (lineOutcomes !== undefined && Array.isArray(lineOutcomes.blank) && Array.isArray(lineOutcomes.held)) {
      lineOutcomes.blank = lineOutcomes.blank.filter((one: unknown) => one !== code);
      lineOutcomes.held = [...lineOutcomes.held, code].sort();
    }
  }
  const refused = refusedNoYear + refusedSameYear;
  if (refused > 0 && typeof summary.blankLines === 'number') summary.blankLines -= refused;
  if (refused > 0 && lineOutcomes !== undefined) {
    summary.lines = Object.fromEntries(Object.entries(lineOutcomes).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]));
  }
  return { proven: blanks.length, refusedNoYear, refusedSameYear, limit: BLANK_PROOF_LIMIT, blanks };
};

export const extractDocument = async (
  documentId: string,
  runId: string,
  dependencies: ExtractDocumentDependencies,
): Promise<ExtractOutcome> => {
  const logger = dependencies.logger ?? console;
  const environment = dependencies.environment ?? process.env;
  // counts and codes only: no value, word, name or id of the document goes to a log
  const summary: Record<string, unknown> = { event: 'extract_document', requestId: runId };
  const log = (outcome: ExtractOutcome, fields: Record<string, unknown> = {}): ExtractOutcome => {
    logger.info(JSON.stringify({ ...summary, outcome, ...fields }));
    return outcome;
  };

  // checked again right before the call: a T2 read by its lines alone needs no model (ruling 106)
  const model = readExtractModel(environment);
  const notConfigured = (): ExtractOutcome => {
    logger.info(JSON.stringify({ event: 'extract_document', outcome: EXTRACT_NOT_CONFIGURED }));
    return 'not_configured';
  };
  if (!(await dependencies.claimDocument(documentId, runId))) return log('not_claimed');

  let lineOutcomes: Record<string, unknown> | undefined;
  const finish = async (fields: FinishFields, outcome: ExtractOutcome, extra: Record<string, unknown> = {}) => {
    if (fields.status !== 'WAITING_FOR_BUDGET' && dependencies.storeReadingSummary !== undefined) {
      const counts = Object.fromEntries(Object.entries(summary).filter(([key]) => key !== 'event' && key !== 'requestId'));
      try {
        // the log keeps counts; the document also keeps which line codes ended how
        const kept = lineOutcomes === undefined ? counts : { ...counts, lines: lineOutcomes };
        await dependencies.storeReadingSummary(documentId, runId, JSON.stringify({ ...kept, outcome, ...extra }));
      } catch {
        // the summary is for diagnosis only: a run never fails for it
        summary.summaryStored = false;
      }
    }
    const finished = await dependencies.finishDocument(documentId, runId, fields);
    return log(outcome, { ...extra, finished });
  };

  try {
    const document = await dependencies.readClaimedDocument(documentId, runId);
    const family = familySchema(document?.documentFamily);
    if (document === undefined || family === undefined) {
      // its family changed after the claim; the event for the new family starts its own run
      await dependencies.releaseClaim(documentId, runId);
      return log('released');
    }
    summary.family = family.family;
    if (model === undefined && (family.rowsAlone === undefined || family.family === 'TAX_FORM')) {
      await dependencies.releaseClaim(documentId, runId);
      return notConfigured();
    }
    const existingKeys = dependencies.existingFactKeys ? await dependencies.existingFactKeys(documentId) : new Set<string>();
    if ((await dependencies.countFacts(documentId)) > 0 && !dependencies.existingFactKeys) {
      return await finish({ status: 'READY', schemaPackVersion: SCHEMA_PACK_VERSION, failureReason: null }, 'already_read');
    }

    const files = [...document.pageWords].sort((left, right) => left.label.localeCompare(right.label));
    const pages: PageWords[] = [];
    for (const file of files) {
      const page = parsePageWordsFile(await dependencies.readWordsFile(file).catch(() => new Uint8Array()));
      if (page === undefined) throw new StopRun('wordsUnreadable');
      pages.push(page);
    }
    const everyWord = pages.length > 0 ? documentWords(pages) : undefined;
    if (everyWord === undefined || everyWord.words.length === 0) throw new StopRun('wordsUnreadable');
    summary.pages = everyWord.pageCount;
    summary.words = everyWord.words.length;
    // #988 (CR-1 on #992): a page left out, refused or not OCR'd may print what no read page prints
    const unreadPageNumbers = unreadPages(document, new Set(pages.map((page) => page.pageNumber))).pages;
    // every page read is checked, sent or not, hidden words too
    if (wordsShowSin(everyWord)) throw new StopRun('sinShown');
    // #1202: each page's blocks and hidden words' boxes, before those words are left out
    const pageLayout = pageLayoutOf(pages);
    const seenPages = withoutHidden(pages);
    const words = documentWords(seenPages);
    if (words === undefined) throw new StopRun('wordsUnreadable');
    summary.hiddenWords = everyWord.words.length - words.words.length;
    if (words.words.length === 0) throw new StopRun('noValues');
    if (wordsShowSin(words)) throw new StopRun('sinShown');

    // a family that reads some pages (T2: its Schedule 50) sends those alone, their ids from w0
    let sent: DocumentWords | undefined = words;
    let sentPageNumbers = new Set<number>();
    let chosenPages: PageWords[] | undefined;
    if (family.pagesToSend !== undefined) {
      const chosen = family.pagesToSend(seenPages);
      summary.pagesSent = chosen.length;
      sentPageNumbers = new Set(chosen.map((page) => page.pageNumber));
      chosenPages = chosen;
      const chosenWords = chosen.length > 0 ? documentWords(chosen) : undefined;
      if (chosenWords === undefined || chosenWords.words.length === 0) {
        // main's rows_only plan: no page names Schedule 50, so the lines are read with no call
        if (family.rowsAlone?.(words) !== true) throw new StopRun('noPages');
        sent = undefined;
      } else {
        // pages that were apart are joined in the request: a SIN split over the gap shows only here (CR-1 B1 on #655)
        if (wordsShowSin(chosenWords)) throw new StopRun('sinShown');
        sent = chosenWords;
      }
    }

    const read: CheckedFact[] = [];
    // #818's held notes say a field wasn't read, and a field read from the page fills a blank beside a
    // reading: a run of nothing else still read no value
    const outcomeNotes = new Set<CheckedFact>();
    const linesMode = family.rowsBesideModel === true ? readT1LinesMode(environment) : undefined;
    // #879: who reads a notice's rows. By the rules, the AI is asked only for the fields left; in
    // compare it is asked as before, once, and the rules' reading is only counted against its own.
    const rowsMode = family.ruleAnswer === undefined ? undefined : readNoaRowsMode(environment);
    const asked = rowsMode === 'rules' ? withoutRuleRead(family) : family;
    const refusedSendPages: number[] = [];
    if (sent !== undefined) {
      if (model === undefined) {
        await dependencies.releaseClaim(documentId, runId);
        return notConfigured();
      }
      // the gate would refuse it anyway, as a SIN refusal: said plainly here, before anything is reserved (#643 item 4)
      if (!mistralAllowsModel(CHAT_PATH, model)) throw new StopRun('modelNotAllowed');
      const prices = readExtractPrices(environment);
      const maxInputTokens = readMaxInputTokens(environment);
      // a T1 read by the rules asks the AI only for its single fields, from the pages that print them
      const singlePages = family.singleFieldPages?.(seenPages) ?? [];
      const sentPages = chosenPages ?? (linesMode === 'rules' && singlePages.length > 0 ? singlePages : seenPages);
      const groups = pageGroups(sentPages, (group) => {
        const groupWords = documentWords(group);
        return groupWords !== undefined && requestTokens(model, asked, groupWords) <= maxInputTokens;
      });
      // single fields come from one group only: the one holding their pages, else the first
      const singlesFrom = Math.max(0, groups.findIndex((group) => group.some((page) => singlePages.some((one) => one.pageNumber === page.pageNumber))));
      const groupWords = groups.map((group) => {
        const groupOf = documentWords(group);
        if (groupOf === undefined) throw new StopRun('wordsUnreadable');
        // pages that were apart are joined in a request: a SIN split over the gap shows only here
        if (wordsShowSin(groupOf)) throw new StopRun('sinShown');
        return groupOf;
      });
      summary.groups = groups.length;
      // every group at once: the run's time is one call's, however long the document
      const refusedRules: (string | undefined)[] = groups.map(() => undefined);
      const replies = await Promise.allSettled(
        groupWords.map((groupOf, index) =>
          dependencies
            .callModel({ requestId: runId, model, family: asked, documentBlock: documentBlock(groupOf, documentTag(groupOf)), prices, maxInputTokens })
            .catch((error: unknown) => {
              refusedRules[index] = pageContentRule(error);
              throw error;
            }),
        ),
      );
      // a SIN stop or a budget wait ends the run, as one call's did; any other fault, only its
      // group's AI reading when the rules read the lines (rules or compare), else the run
      const stops = replies.flatMap((reply, index) => (reply.status === 'rejected' && refusedRules[index] === undefined ? [reply.reason as unknown] : []));
      const stop =
        stops.find((error) => error instanceof SinGateRefusedError || (error instanceof ExtractFailedError && error.failure === 'sinShown')) ??
        stops.find((error) => error instanceof WaitingForBudgetError) ??
        stops.find((error) => !(error instanceof ExtractFailedError) || (linesMode !== 'rules' && linesMode !== 'compare' && rowsMode !== 'rules'));
      if (stop !== undefined) throw stop;
      const aiFailed: Record<string, number> = {};
      const totals = { sends: 0, estimatedInputTokens: 0, estimateUsd: 0 };
      let usage: ModelAnswer['usage'] = { promptTokens: 0, completionTokens: 0 };
      const checks: CheckedFacts[] = [];
      let singlesChecked: CheckedFacts | undefined;
      const rowsCompared = { same: 0, differ: 0, holdOnly: 0, onlyAi: 0, onlyRules: 0 };
      // the rules' reading of a group's rows and fields, in the answer's own shape (#879)
      const withRules = (answer: unknown, groupOf: DocumentWords): unknown => ({
        ...(typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? answer : {}),
        ...family.ruleAnswer?.read(groupOf),
      });
      for (const [index, reply] of replies.entries()) {
        if (reply.status === 'rejected') {
          const rule = refusedRules[index];
          if (rule !== undefined) {
            summary.gateRule ??= rule;
            refusedSendPages.push(...groups[index].map((page) => page.pageNumber));
          }
          const failure = rule === undefined ? (reply.reason as ExtractFailedError).failure : 'gateRefused';
          aiFailed[failure] = (aiFailed[failure] ?? 0) + 1;
          // the rows need no AI: they are still read, and the fields the AI was asked are held below
          if (rowsMode === 'rules') {
            const checked = checkFacts(withRules({}, groupWords[index]), family, groupWords[index], words);
            const ruleRead = new Set((family.ruleAnswer?.fields ?? []).map((key) => `${family.fieldPrefix}.${key}`));
            const askedNames = new Set(asked.singleFields.map((field) => field.fieldName));
            if (index === singlesFrom) singlesChecked = { ...checked, singles: Object.fromEntries(Object.entries(checked.singles).filter(([name]) => ruleRead.has(name))) };
            checks.push({ ...checked, facts: checked.facts.filter((fact) => !askedNames.has(fact.fieldName) && (index === singlesFrom || !ruleRead.has(fact.fieldName))) });
          }
          continue;
        }
        totals.sends += reply.value.sends;
        totals.estimatedInputTokens += reply.value.estimatedInputTokens;
        totals.estimateUsd += reply.value.estimateUsd;
        usage = usage === null || reply.value.usage === null ? null : { promptTokens: usage.promptTokens + reply.value.usage.promptTokens, completionTokens: usage.completionTokens + reply.value.usage.completionTokens };
        const checked = checkFacts(rowsMode === 'rules' ? withRules(reply.value.answer, groupWords[index]) : reply.value.answer, family, groupWords[index], words);
        if (rowsMode === 'compare') {
          // never the run's: a fault in the rules' reading is only counted
          try {
            const counts = compareNoticeRows(checked.facts, checkFacts(withRules(reply.value.answer, groupWords[index]), family, groupWords[index], words).facts, family.fieldPrefix);
            for (const key of Object.keys(rowsCompared) as (keyof typeof rowsCompared)[]) rowsCompared[key] += counts[key];
          } catch (error) {
            summary.noaRowsFailed = error instanceof Error ? error.constructor.name : typeof error;
          }
        }
        if (index === singlesFrom) singlesChecked = checked;
        const singles = new Set(family.singleFields.map((field) => field.fieldName));
        checks.push({ ...checked, facts: index === singlesFrom ? checked.facts : checked.facts.filter((fact) => !singles.has(fact.fieldName)) });
      }
      Object.assign(summary, totals, { usage });
      const refusedSends = refusedRules.filter((rule) => rule !== undefined).length;
      if (refusedSends > 0) summary.gateRefusedSends = refusedSends;
      if (rowsMode !== undefined) summary.noaRows = rowsMode === 'compare' ? { mode: rowsMode, ...rowsCompared } : { mode: rowsMode };
      summary.dropped = {
        ...Object.fromEntries(Object.keys(checks[0]?.dropped ?? {}).map((key) => [key, checks.reduce((sum, one) => sum + one.dropped[key as keyof CheckedFacts['dropped']], 0)])),
        total: checks.reduce((sum, one) => sum + droppedCount(one), 0),
      };
      summary.conflictingLines = checks.reduce((sum, one) => sum + one.conflictingLines, 0);
      summary.notPrinted = checks.reduce((sum, one) => sum + one.notPrinted, 0);
      // read.push(...checks.flatMap((one) => one.facts));
      const checkedFacts = checks.flatMap((one) => one.facts);
      read.push(...(family.sourcePages === undefined ? checkedFacts : oneFactPerPrint(checkedFacts, `${family.fieldPrefix}.line_`)));
      if (Object.keys(aiFailed).length > 0) {
        // counted, and each single field the AI would have read is held, empty, for a person
        summary.aiFailed = aiFailed;
        const singlesWords = groupWords[singlesFrom];
        if (replies[singlesFrom].status === 'rejected') read.push(...asked.singleFields.map((field) => missingNote(field.fieldName, singlesWords)));
      }
      // #818: every single field ends as one outcome. One a check dropped is held,
      // empty, with why; one the form always prints and the reader answered nothing for is held as
      // not found. The summary names each field and how it ended, never its value.
      const singlePageNumbers = singlePages.map((page) => page.pageNumber);
      const singleOutcomes: Record<string, string> = {};
      for (const field of family.singleFields) {
        // a field the AI was asked and didn't answer for is its failure's, whoever read the rest (#879)
        const aiDown = replies[singlesFrom].status === 'rejected' && asked.singleFields.some((one) => one.fieldName === field.fieldName);
        const outcome = singlesChecked === undefined || aiDown ? 'aiFailed' : (singlesChecked.singles[field.fieldName] ?? 'notPrinted');
        // #1212 review: parked with check-facts' verified blank (#1202 owns blank evidence)
        // if (outcome === 'kept' || outcome === 'held' || outcome === 'blank') singleOutcomes[field.fieldName] = outcome;
        if (outcome === 'kept' || outcome === 'held') singleOutcomes[field.fieldName] = outcome;
        else if (outcome === 'aiFailed') singleOutcomes[field.fieldName] = 'held:aiFailed';
        else if (outcome === 'notPrinted' && field.alwaysPrinted !== true && !printsValue(singlePages, field.printedValue))
          singleOutcomes[field.fieldName] = printsLabel(singlePages, field.printedLabel) ? 'blank' : unreadPageNumbers.length > 0 ? 'held:pageNotRead' : 'notPrinted';
        else {
          const notFound = outcome === 'notPrinted';
          const note = missingNote(field.fieldName, groupWords[singlesFrom], notFound ? NOT_FOUND_HOLD : singleDropHold(outcome), singlePageNumbers);
          outcomeNotes.add(note);
          read.push(note);
          singleOutcomes[field.fieldName] = notFound ? 'held:notFound' : `held:${outcome}`;
        }
      }
      summary.singleFields = singleOutcomes;
      // #840: what a dropped field's citation looked like, by shape only
      const dropShapes = singlesChecked?.dropShapes ?? {};
      if (Object.keys(dropShapes).length > 0) summary.singleDropShapes = dropShapes;
      // #948: why an answer didn't match its cited words, a reason's name by field: never a value
      const mismatchReasons = singlesChecked?.mismatchReasons ?? {};
      if (Object.keys(mismatchReasons).length > 0) summary.singleMismatchReasons = mismatchReasons;
      // names only: the fields the reader answered nothing for and the page's own words gave
      const fromPage = singlesChecked?.fromPage ?? [];
      if (fromPage.length > 0) summary.singleFieldsFromPage = fromPage;
      for (const fact of singlesChecked?.facts ?? []) if (fromPage.includes(fact.fieldName)) outcomeNotes.add(fact);
    }
    // read after the call, as main's rows(read): the return's own tax year end is checked against
    // the model's (rule 9). A failed call stops the run before, so no line is stored. A T1's lines
    // are read by rules only when WEALFLOW_T1_LINES asks (#650), after the SIN check above.
    const second = seenPages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
    let rowFacts: ReturnType<NonNullable<typeof family.rows>> | undefined;
    let compared: ReturnType<typeof compareT1Lines> | undefined;
    try {
      // rowFacts = linesMode === 'ai' ? undefined : family.rows?.(words, { skipPages: sentPageNumbers, read, second });
      rowFacts = linesMode === 'ai' ? undefined : family.rows?.(words, { skipPages: sentPageNumbers, read, second, pageLayout });
      if (rowFacts !== undefined && 'lines' in rowFacts) compared = compareT1Lines(read, rowFacts);
      // #937: lines held with no amount, each stored as one held row (a count)
      if (rowFacts !== undefined && 'heldEmpty' in rowFacts && linesMode !== 'compare') summary.linesHeldEmpty = rowFacts.heldEmpty;
    } catch (error) {
      // compare keeps the paid AI reading when the rules fail; rules alone still fail the run. Only the
      // error's class is logged: its message could carry the page's words.
      if (linesMode !== 'compare') throw error;
      rowFacts = undefined;
      summary.t1Lines = { mode: linesMode, rulesFailed: true, error: error instanceof Error ? error.constructor.name : typeof error };
    }
    read.push(...(family.heldLines?.(words, { read }) ?? []));
    // #818: how each line of the family's list ended, by the rules, whichever way the lines are stored
    try {
      // lineOutcomes = family.lineOutcomes?.(words, { read, second, unreadPages: unreadPageNumbers });
      lineOutcomes = family.lineOutcomes?.(words, { read, second, unreadPages: unreadPageNumbers, pageLayout });
      // a list of codes is counted for the log
      if (lineOutcomes !== undefined) {
        summary.lines = Object.fromEntries(Object.entries(lineOutcomes).map(([key, value]) => [key, Array.isArray(value) ? value.length : value]));
      }
    } catch (error) {
      summary.lines = { failed: error instanceof Error ? error.constructor.name : typeof error };
    }
    let modelFacts: readonly CheckedFact[] = read;
    let lineFacts: readonly CheckedFact[] = rowFacts?.facts ?? [];
    if (compared !== undefined) {
      // counts only, keyed on the line code; compare stores the rules' reading where the two differ
      summary.t1Lines = { mode: linesMode, ...compared.counts };
      if (linesMode === 'compare') lineFacts = compared.differing;
      else modelFacts = read.filter((fact) => aiLineCode(fact.fieldName) === undefined);
    } else if (rowFacts !== undefined && !('lines' in rowFacts)) {
      summary.rows = {
        read: rowFacts.rows,
        checklist: rowFacts.checklistRows,
        emptyBoxes: rowFacts.emptyBoxes,
        summaryDuplicates: rowFacts.summaryDuplicates,
        blankColumns: rowFacts.blankColumns,
        sinShown: rowFacts.sinShown,
        namesReadTwice: rowFacts.namesReadTwice,
        yearEnd: rowFacts.yearEnd === undefined ? 'model' : rowFacts.yearEnd.holdReason === null ? 'rule' : 'held',
      };
    }
    // rule 9's tax year end takes the model's place, or joins when the model read none
    const yearEnd = rowFacts !== undefined && 'yearEnd' in rowFacts ? rowFacts.yearEnd : undefined;
    const isYearEnd = (fact: CheckedFact) => yearEnd !== undefined && fact.fieldName === yearEnd.fieldName && fact.partyIndex === undefined;
    const facts: CheckedFact[] = modelFacts.map((fact) => (yearEnd !== undefined && isYearEnd(fact) ? yearEnd : fact));
    if (yearEnd !== undefined && !modelFacts.some(isYearEnd)) facts.push(yearEnd);
    facts.push(...lineFacts);
    // #1071: never stops a run; only the error's class is logged
    try {
      const pageKinds = family.pageKinds?.(words);
      if (pageKinds !== undefined) {
        facts.push(...pageKinds.facts);
        if (Object.keys(pageKinds.counts).length > 0) summary.pageKinds = pageKinds.counts;
      }
    } catch (error) {
      summary.pageKinds = { failed: error instanceof Error ? error.constructor.name : typeof error };
    }
    // #866: a total that doesn't add up from its lines is held, before the facts are stored. The
    // check never stops a run: only its error's class is logged.
    try {
      // const sums = family.sumChecks?.(words, facts, { read, second, ...(rowFacts !== undefined && 'lines' in rowFacts ? { rules: rowFacts } : {}) });
      const sums = family.sumChecks?.(words, facts, { read, second, pageLayout, ...(rowFacts !== undefined && 'lines' in rowFacts ? { rules: rowFacts } : {}) });
      if (sums !== undefined) summary.sums = sums;
    } catch (error) {
      summary.sums = { failed: error instanceof Error ? error.constructor.name : typeof error };
    }
    // #937: a line the rules found blank is stored as blank whichever steps run and whatever the
    // file's footers: after the totals check, which counts a line blank only while nothing is stored
    const provenBlanks = new Map<CheckedFact, { code: string; proof: BlankProof }>();
    try {
      // const places = family.blankLines?.(words, { read, second }) ?? [];
      const places = family.blankLines?.(words, { read, second, pageLayout }) ?? [];
      // for (const { code, holdReason, ...place } of places) {
      // for (const { code, holdReason, sourceMethod, proof, ...place } of places) {
      for (const { code, holdReason, sourceMethod, proof, choice, ...place } of places) {
        // #1203: a line printing Yes or No is stored as that answer (or unreadable), never as a blank
        if (choice !== undefined) {
          // facts.push({ fieldName: choice.fieldName, extractedValue: choice.value, extractionState: choice.state, sourceMethod, ...place, confidence: null, holdReason: choice.holdReason });
          // #1250 review P2-c: beside the AI's own fact for the line, the answer is held, so "Approve
          // all" never approves two rows for one line that may disagree
          const aiToo = modelFacts.some((fact) => aiLineCode(fact.fieldName) === code);
          const holdReason = aiToo ? [choice.holdReason, AI_READ_TOO_HOLD].filter((reason) => reason !== null).join(' ') : choice.holdReason;
          facts.push({ fieldName: choice.fieldName, extractedValue: choice.value, extractionState: choice.state, sourceMethod, ...place, confidence: null, holdReason });
          continue;
        }
        // facts.push({ fieldName: `${family.fieldPrefix}.line_${code}_${family.lineName?.(code) || 'blank'}`, ...(family.lineNames === undefined ? { fieldLabel: `Line ${code}: ${family.lineName?.(code)?.replace(/_/g, ' ') || 'blank amount'}` } : {}), valueType: 'money', extractionState: 'blank', sourceMethod: 't1-layout-rule', extractedValue: '', ...place, confidence: null, holdReason: holdReason ?? BLANK_LINE_SENTENCE });
        const blank: CheckedFact = { fieldName: `${family.fieldPrefix}.line_${code}_${family.lineName?.(code) || 'blank'}`, ...(family.lineNames === undefined ? { fieldLabel: `Line ${code}: ${family.lineName?.(code)?.replace(/_/g, ' ') || 'blank amount'}` } : {}), valueType: 'money', extractionState: 'blank', sourceMethod: sourceMethod ?? 't1-layout-rule', extractedValue: '', ...place, confidence: null, holdReason: holdReason ?? BLANK_LINE_SENTENCE };
        // Apply second reading from OCR text if available
        if (words.pageText !== undefined && place.pageNumber !== undefined) {
          const pageText = words.pageText.get(place.pageNumber);
          if (pageText !== undefined) {
            const result = amountAfterCode(pageText, code);
            if (result.kind === 'amount') {
              blank.extractedValue = result.value;
              blank.holdReason = SECOND_READING_HOLD;
            }
          }
        }
        facts.push(blank);
        if (proof !== undefined) provenBlanks.set(blank, { code, proof });
      }
      // if (family.blankLines !== undefined) summary.blankLines = places.length;
      if (family.blankLines !== undefined) summary.blankLines = places.filter((place) => place.choice === undefined).length;
      if (places.some((place) => place.choice !== undefined)) summary.printedChoices = places.filter((place) => place.choice !== undefined).length;
    } catch (error) {
      summary.blankLines = { failed: error instanceof Error ? error.constructor.name : typeof error };
    }
    if (['T1', 'TAX_FORM'].includes(family.family) && model && dependencies.extractAllFields) {
      const inventory = await dependencies.extractAllFields(documentId, seenPages, model, runId, Array.isArray(lineOutcomes?.answeredBy) ? lineOutcomes.answeredBy.flatMap((entry: unknown) => typeof entry==='object'&&entry!==null&&'code' in entry&&typeof entry.code==='string' ? [entry.code] : []) : []);
      facts.push(...inventory.facts);
      const { facts: inventoryFacts, skipped, ...counts } = inventory;
      // #924: a step that did not run has no counts to show; the summary says so in one word
      if (skipped) summary.allFieldsStep = 'off';
      else summary.formInventory = { ...counts, fields: inventoryFacts.length, states: Object.fromEntries(['present', 'blank', 'checked', 'unchecked', 'unreadable'].map((state) => [state, inventoryFacts.filter((fact) => fact.extractionState === state).length])) };
    }
    const nativeSingles = new Map(facts.filter((fact) => ['pdf-form-widget', 't1-comb-dual-ocr', 't1-catalog'].includes(fact.sourceMethod ?? '') && family.singleFields.some((field) => field.fieldName === fact.fieldName)).map((fact) => [fact.fieldName, fact]));
    const usedSingles = new Set<string>();
    const preferred = facts.flatMap((fact) => {
      const native = nativeSingles.get(fact.fieldName);
      if (!native) return [fact];
      if (usedSingles.has(fact.fieldName)) return [];
      usedSingles.add(fact.fieldName);
      const preferredFact = { ...native };
      if (fact.fieldName === 't1.date_of_birth' && facts.some((one) => one.fieldName === fact.fieldName && one.holdReason?.includes(DATE_RUNS_ON_HOLD))) {
        holdFact(preferredFact, DATE_RUNS_ON_HOLD);
      }
      return [preferredFact];
    });
    // a single field a model answered without a label still shows what it is
    for (const fact of preferred) {
      if (!fact.fieldLabel && /^t1\.[a-z_]+$/.test(fact.fieldName)) {
        const words = fact.fieldName.slice(3).replace(/_/g, ' ');
        fact.fieldLabel = words.charAt(0).toUpperCase() + words.slice(1);
      }
    }
    facts.splice(0, facts.length, ...preferred);
    // #1085: every line is named in its page's own words, whichever step stored it
    const lineNameOf = family.lineNames?.(words);
    for (const fact of facts) {
      const name = lineNameOf?.(fact);
      if (name !== undefined) fact.fieldLabel = name;
    }
    // #1202: a proven blank needs the return's tax year and no value for its line in that year
    // anywhere in the file; else it is held again, or dropped beside the line's own value
    if (provenBlanks.size > 0) summary.blankProof = checkedBlankProofs(facts, provenBlanks, lineOutcomes, summary);
    // a value read, not only #818's held notes, before a T2 says it has no party. A blank line is no
    // value read (PM on #942): a return with only blanks ends "no values", never ready
    const readSome = facts.some((fact) => !outcomeNotes.has(fact) && fact.extractionState !== 'blank');
    if (sent !== undefined && family.lines === 'parties' && readSome && !facts.some((fact) => fact.partyIndex !== undefined)) {
      facts.push(noPartyNote(sent));
    }

    // a holder's return belongs to the person; a T2 to its company, its shareholders too (parties)
    const onCompany = family.subject === FACT_SUBJECTS.COMPANY;
    const owner = { personId: onCompany ? null : document.personId, companyId: onCompany ? document.companyId : null };
    if (checkFactOwner({ subject: family.subject, ...owner }) !== undefined) throw new StopRun('jobFailed');
    if (!readSome) throw new StopRun('noValues');

    // a line's column decides its year (rule 8), and is never stored itself. Every new fact is
    // PENDING, so none is a decision and no seal key is needed: the year waits for the review.
    const yearsOf = (all: readonly CheckedFact[]) =>
      fileFactYears(
        all.map((fact) => ({ fieldName: fact.fieldName, status: 'PENDING', extractedValue: fact.extractedValue, editedValue: null, column: fact.column })),
        undefined,
      );
    // #843: every amount printed on the pages read ends as one outcome; a page with one missed is held
    if (family.printedAmounts !== undefined) {
      // the year the pages print, though no one has approved it yet: enough to tell a last-year column
      // const printedYears = new Set(facts.filter((fact) => isDocumentYearField(fact.fieldName)).map((fact) => yearOfYearFact(fact.fieldName, fact.extractedValue)));
      // const ownYear = printedYears.size === 1 ? [...printedYears][0] : null;
      const ownYear = printedOwnYear(facts);
      const counted = countPrintedAmounts(
        words,
        facts.map((fact) => ({ ...fact, valueYear: valueYearFor(fact, ownYear).valueYear })),
        {
          codes: family.printedAmounts.codes,
          ownYear,
          fieldPrefix: family.fieldPrefix,
          returnPagesOnly: family.printedAmounts.returnPagesOnly === true,
        },
      );
      summary.printedAmounts = counted.counts;
      facts.push(...counted.notes);
    }
    // #936: after readSome, so a file with nothing read still fails as it did
    const unread = unreadPages(document, new Set(pages.map((page) => page.pageNumber)));
    if (unread.pages.length > 0) summary.pagesNotRead = { ocrFailed: unread.ocrFailed, refused: unread.refused };
    const stages = refusalStages(document.refusedPageReasons);
    for (const pageNumber of unread.pages) {
      const stage = stages.get(pageNumber);
      facts.push({
        fieldName: `${family.fieldPrefix}.${PAGE_NOT_READ}`,
        fieldLabel: `Page ${pageNumber}`,
        extractedValue: '',
        pageNumber,
        boxX: 0,
        boxY: 0,
        boxWidth: 1,
        boxHeight: 1,
        confidence: null,
        holdReason: stage === undefined ? pageNotReadHold(pageNumber) : pageRefusedHold(pageNumber, stage),
      });
    }
    if (refusedSendPages.length > 0) {
      const refused = [...new Set(refusedSendPages)].sort((left, right) => left - right);
      const note = sinRefusedHold(refused);
      // #1042 (PM on CR-2's B1): the rules may still read a refused page; its values are kept, never
      // clean, and the AI's "didn't finish" there is this note instead
      const singleOutcomes = summary.singleFields as Record<string, string> | undefined;
      let held = 0;
      for (const fact of facts) {
        if (!refused.includes(fact.pageNumber)) continue;
        if (fact.holdReason === AI_MISSING_HOLD) fact.holdReason = note;
        else if (fact.holdReason === null || fact.extractedValue !== '') holdFact(fact, note);
        else continue;
        held += 1;
        if (singleOutcomes !== undefined && ['kept', 'held:aiFailed'].includes(singleOutcomes[fact.fieldName])) singleOutcomes[fact.fieldName] = 'held:gateRefused';
      }
      summary.heldOnRefusedPages = held;
      facts.push({
        fieldName: `${family.fieldPrefix}.${PAGE_NOT_READ}`,
        fieldLabel: pagesLabel(refused),
        extractedValue: '',
        pageNumber: refused[0],
        boxX: 0,
        boxY: 0,
        boxWidth: 1,
        boxHeight: 1,
        confidence: null,
        holdReason: note,
      });
    }
    const placed = facts.map(({ column, ...fact }) => ({ column, fact }));
    const years = yearsOf(facts);
    const rows: FactRow[] = placed.map(({ fact }, index) => ({
      ...fact,
      extractedDocumentId: documentId,
      status: 'PENDING',
      schemaPackVersion: SCHEMA_PACK_VERSION,
      subject: fact.partyIndex === undefined ? family.subject : FACT_SUBJECTS.PARTY,
      ...owner,
      valueYear: years.facts[index].valueYear,
      valueYearBasis: years.facts[index].valueYearBasis,
    }));
    if (rows.some((row) => checkFactOwner(row) !== undefined)) throw new StopRun('jobFailed');
    // read again right before the write: a fact here now means another run wrote first
    if (!dependencies.existingFactKeys && (await dependencies.countFacts(documentId)) > 0) {
      return await finish({ status: 'READY', schemaPackVersion: SCHEMA_PACK_VERSION, failureReason: null }, 'already_read');
    }
    const latestKeys = dependencies.existingFactKeys ? await dependencies.existingFactKeys(documentId) : existingKeys;
    const newKeys = new Set(latestKeys);
    const additions = rows.filter((row) => { const key = factStorageKey(row); if (newKeys.has(key)) return false; newKeys.add(key); return true; });
    summary.phase = 'save_fields';
    summary.pendingWrites = additions.length;
    summary.longestFieldKey = Math.max(0, ...additions.map((fact) => fact.fieldName.length));
    if (additions.length) await dependencies.createFacts(additions);
    summary.phase = 'complete';
    return await finish({ status: 'READY', schemaPackVersion: SCHEMA_PACK_VERSION, failureReason: null }, 'ready', {
      facts: latestKeys.size + additions.length, addedFields: additions.length, preservedFields: latestKeys.size,
    });
  } catch (error) {
    summary.errorClass = error instanceof Error ? error.name : typeof error;
    if (error instanceof SinGateRefusedError) summary.gateRule = gateRuleOf(error);
    if (error instanceof DoclingPendingError) {
      summary.doclingPending=true;summary.doclingReadyPages=error.readyPages;summary.doclingTotalPages=error.totalPages;
      return finish({status:'PROCESSING',extractionRunId:null,failureReason:null},'parser_pending');
    }
    if (error instanceof WaitingForBudgetError) {
      // the claim is let go, so a run after the budget resets can take it
      return finish({ status: 'WAITING_FOR_BUDGET', extractionRunId: null }, 'waiting_for_budget');
    }
    if (error instanceof ExtractFailedError && (error.sends > 0 || error.lastSend !== undefined)) {
      summary.sends = error.sends;
      if (error.lastSend !== undefined) summary.lastSendFailed = error.lastSend;
    }
    const reason: keyof typeof EXTRACT_SENTENCES =
      error instanceof StopRun
        ? error.reason
        : error instanceof ExtractFailedError
          ? error.failure
          : error instanceof SinGateRefusedError
            ? 'refused'
            : 'jobFailed';
    const outcome = await finish({ status: 'FAILED', failureReason: EXTRACT_SENTENCES[reason] }, 'failed', { reason });
    // an unexpected fault is still thrown, so Twenty records the run as failed
    if (reason === 'jobFailed' && !(error instanceof StopRun)) throw error;
    return outcome;
  }
};
