import type { FactColumn } from '../fact-year/fact-year.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { holdsNineDigits } from '../sin-gate/nine-digits.ts';
import { type DocumentWord, type DocumentWords, pageLines } from './document-words.ts';
import {
  citedKey,
  coveredKey,
  heldRow,
  BARE_NUMBER_HOLD,
  labelYear,
  LETTERED_ROW_HOLD,
  lettersOnly,
  missedRows,
  OFF_BOOK_HOLD,
  printedLineKey,
  printedTwice,
  ROW_PRINTED_TWICE_HOLD,
  rowDropHold,
  rowName,
  type RowBook,
  UNCONFIRMED_ROW_HOLD,
  UNKNOWN_LABEL_HOLD,
} from './noa-rows.ts';
import { DIGIT_BOXES, fold, readMoney, readText, readValue, toCents, type ValueKind } from './read-values.ts';
// type only: schema-pack imports t2-rows, which imports this file (CR-2's N4 on #661)
import type { FamilySchema } from './schema-pack.ts';

// main's check_fields: every value is checked against the words it cites. A value citing a word
// that is not there, or text those words do not read as, is dropped and counted, never mended.
// Its page and box are the cited words', looked up here; the model gives neither.

export type CheckedFact = {
  fieldLabel?: string;
  valueType?: string;
  extractionState?: string;
  sourceMethod?: string;
  fieldName: string;
  extractedValue: string;
  pageNumber: number;
  boxX: number;
  boxY: number;
  boxWidth: number;
  boxHeight: number;
  confidence: number | null;
  // set when a person must decide this value alone, never in Approve all
  holdReason: string | null;
  // a Schedule 50 row's place in the answer, from 1; set only on a party's value
  partyIndex?: number;
  // a T2 line's year column (rule 8), for fileFactYears; never stored
  column?: FactColumn;
  // #1087: a statement row's CR or DR, as printed beside its amount
  printedSide?: PrintedSide;
};

export type PrintedSide = 'CR' | 'DR';

export type DropReason =
  | 'unknownWord'
  | 'twoPages'
  | 'evidenceMismatch'
  | 'unreadableValue'
  | 'codeMismatch'
  | 'otherLine'
  | 'sinShown'
  | 'duplicate'
  | 'unnamedRow'
  // #818: a return's line whose "amount" is the form's row number
  | 'rowNumber';

// how one single field of the answer ended: kept (or kept and held), not printed, or the check that dropped it
// #1212 review (advisor, 11-23): 'blank' on the main return is parked; blank evidence is #1202's
// export type SingleOutcome = 'kept' | 'held' | 'notPrinted' | 'blank' | DropReason;
export type SingleOutcome = 'kept' | 'held' | 'notPrinted' | DropReason;

// #1212: the kind of page a value is printed on, from the family's own page reader
export type SourcePageKind = 'mainReturn' | 'summary' | 'efile' | 'worksheet' | 'schedule' | 'other';

export type CheckedFacts = {
  facts: CheckedFact[];
  dropped: Record<DropReason, number>;
  // each single field by its field name: names and outcomes only, never a value
  singles: Record<string, SingleOutcome>;
  // the same line code read twice with two amounts: both kept for the advisor
  conflictingLines: number;
  notPrinted: number;
  // #840: each dropped single field's cited words by shape only ("9" a digit, "a" a run of letters,
  // "?" an id the page doesn't have), so the next drop names its cause; never a word's text
  dropShapes: Record<string, string[]>;
  // the single fields the reader answered nothing for, read from the page (SingleField.fromPage)
  fromPage: string[];
  // #948: why each single field's answer didn't match its cited words, by shape only
  mismatchReasons: Record<string, MismatchReason>;
};

// #948: `wideCitation` the answer reads as a run of the cited words (kept, held); `runApart` as a
// run whose words aren't side by side; `accent`, `punctuation`, `accentAndPunctuation` as a run
// only past those; `lastYearsLine` cited on last year's label line; `noRun` none of these
export type MismatchReason = 'wideCitation' | 'runApart' | 'accent' | 'punctuation' | 'accentAndPunctuation' | 'lastYearsLine' | 'noRun';

// A CR/DR cell printed but failed its check (#653): the row keeps its place with either sign.
export const UNREAD_SIDE = 'UNREAD';

// A notice row as its family's checks read it (main's validate._rows): a cell that failed its check
// is null, and the row stays, so a dropped amount never moves the rows after it (CR-1 N1 on #648).
// Not on main: a failed CR/DR cell is UNREAD_SIDE, not null, so its row stays in the chain too.
export type NoticeRow = {
  code: string | null;
  section: string | null;
  side: string | null;
  amountCents: number | null;
  // the words a counted amount was read from: a balance check looks for printed lines between them
  amountWords?: readonly DocumentWord[];
  fact: CheckedFact | null;
};

export type FamilyRuleInput = {
  facts: CheckedFact[];
  rows: NoticeRow[];
  document: DocumentWords;
  // every page the app read, sent or not: a statement may say its unit only in its notes (#993)
  readDocument: DocumentWords;
  citedWordsOf: (fact: CheckedFact) => readonly DocumentWord[];
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

// a second reason is added to the first, never put in its place; the NOA rules use it too, so it lives
// here, where they import from (check-facts can't import noa-rules: a cycle)
export const holdFact = (fact: CheckedFact, sentence: string): void => {
  if (fact.holdReason === null) fact.holdReason = sentence;
  else if (!fact.holdReason.includes(sentence)) fact.holdReason = `${fact.holdReason} ${sentence}`;
};

// #1212 review P1-1 (advisor, 11-23): one printed line read in two requests (a copy's moved onto the
// main return's print in one, the main return's own in the other) is one fact: same name, value,
// person, year column, page and box, so the same print. Never two amounts that only match; holds kept.
// review r3 P2-4: a copy's line moved onto the main return claims no print of its own, so it is one
// fact with the main return's reading of that line, year and person wherever the reader cited it
const rePointedLines = new WeakSet<CheckedFact>();
export const oneFactPerPrint = (facts: readonly CheckedFact[], linePrefix: string): CheckedFact[] => {
  const first = new Map<string, CheckedFact>();
  const onLine = new Map<string, CheckedFact[]>();
  return facts.filter((fact) => {
    if (!fact.fieldName.startsWith(linePrefix)) return true;
    const key = JSON.stringify([fact.fieldName, fact.extractedValue, fact.partyIndex ?? null, fact.column ?? null, fact.pageNumber, fact.boxX, fact.boxY, fact.boxWidth, fact.boxHeight]);
    const line = JSON.stringify([fact.fieldName, fact.extractedValue, fact.partyIndex ?? null, fact.column ?? null]);
    // const kept = first.get(key);
    const kept = first.get(key) ?? (onLine.get(line) ?? []).find((one) => rePointedLines.has(one) || rePointedLines.has(fact));
    if (kept === undefined) {
      first.set(key, fact);
      onLine.set(line, [...(onLine.get(line) ?? []), fact]);
      return true;
    }
    if (fact.holdReason !== null) holdFact(kept, fact.holdReason);
    kept.confidence = kept.confidence === null || fact.confidence === null ? null : Math.min(kept.confidence, fact.confidence);
    return false;
  });
};

export const CENTS_MISSING_HOLD = 'The cents weren’t read. Check the whole amount.';
export const SIDE_UNREAD_HOLD = 'The CR or DR beside this amount couldn’t be read, so whether it is owed or a credit isn’t sure. Check it on the page.';
// a line's outcome when its box prints nothing: stored with extractionState 'blank', never a value to decide
export const BLANK_LINE_SENTENCE = 'This tax line is blank on the uploaded form.';
// #948 (PM, 17 Nov): the answer is on the page among the cited words, with more cited than it
export const WIDE_CITATION_HOLD = 'The reader pointed at more words than this value. Check it on the page.';
export const PRINTED_PLACES_DIFFER_HOLD = 'The page prints this in two places that don’t match. Check which one is right.';
export const ANSWER_DIFFERS_FROM_PRINT_HOLD = 'The reader’s answer didn’t match the page, and this was read from the page instead. Check it on the page.';
export const NO_ANSWER_FOR_PRINT_HOLD = 'The reader gave no answer for this, so it was read from the page alone. Check it on the page.';
export const ANSWER_DIFFERS_HOLD ='The reader’s answer didn’t match the page, and this date was read from the page instead. Check the date.';
// walk 11-25: a printed name the reader cited by part of its words, or wrote differently, read from its line
export const NAME_FROM_CITED_LINE_HOLD = 'The reader pointed at only part of this name, or wrote it differently from the page, so it was read from that line of the page. Check it on the page.';

const COPY_NAMES: Record<Exclude<SourcePageKind, 'mainReturn'>, string> = {
  summary: 'the T1 Summary',
  efile: 'the e-file copy',
  worksheet: 'a worksheet',
  schedule: 'another form of the package',
  other: 'another page of the package',
};
type CopyKind = keyof typeof COPY_NAMES;
export const copyOnlyHold = (kind: CopyKind): string =>
  `This was read from ${COPY_NAMES[kind]}, not the main return, and the main return doesn’t print it beside its label. Check it on the main return.`;
export const noReturnPageHold = (kind: CopyKind): string => `This was read from ${COPY_NAMES[kind]}, and no main return page was read with it. Check it on the main return.`;
export const copyDiffersHold = (kind: CopyKind): string => `The main return and ${COPY_NAMES[kind]} print different values for this. Check it on the main return.`;
export const lineCopyOnlyHold = (kind: CopyKind): string => `This line was read from ${COPY_NAMES[kind]} only, not the main return. Check it on the main return.`;
// #1212 review P2-1 (advisor, 11-23): a prior year's column is that year's, never this return's line
export const otherYearHold = (kind: CopyKind, year: number): string => `This amount is in another year’s column (${year}) on ${COPY_NAMES[kind]}, not this return’s year. Check it on the page.`;
// advisor (11-23): an amount before its line number is no evidence it is that line's
export const AMOUNT_BEFORE_CODE_HOLD = 'This amount is printed before its line number, not after it. Check it on the page.';
// review r3 P2-2: a package with two returns (a couple's) can't say whose name or email this is
export const TWO_RETURNS_HOLD = 'This package holds more than one return, so whose value this is isn’t sure. Check it on the right return.';
// a line code these pages repeat from the return; a schedule's or worksheet's lines are their own
const LINE_COPIES: ReadonlySet<SourcePageKind> = new Set(['summary', 'efile']);
// #1212 review P1-1: what a family knows of its copies' lines, read once per package
export type LineSources = {
  // a copy's line never takes the main return's name: it is named as the copy it is
  copyName: (fieldName: string, pageNumber: number) => string;
  // the amounts a two-year page prints under another year's column, with that year
  otherYear: ReadonlyArray<{ words: readonly DocumentWord[]; year: number }>;
  // the main return pages that print a return's identification step: more than one is more than one return
  // returnFirstPages: readonly number[];
  // the first page of a second return in the package, as the sort finds one; null for one return
  secondReturnFrom: number | null;
};
// const NO_LINE_SOURCES: LineSources = { copyName: (name) => `${name}.on_other_page`, otherYear: [], returnFirstPages: [] };
const NO_LINE_SOURCES: LineSources = { copyName: (name) => `${name}.on_other_page`, otherYear: [], secondReturnFrom: null };
const lineSourcesRead = new WeakMap<DocumentWords, LineSources>();

// main's _evidence_form (life_policy.py): spacing and case ignored, nothing else. In a masked
// identifier the mask punctuation is too, so "*** *** ***" reads as "***-***-***".
const evidenceForm = (text: string): string => {
  const squashed = text.replace(/\u00a0/g, ' ').replace(/\s+/g, '').toLowerCase();
  return squashed.includes('*') ? squashed.replace(/[-.]/g, '') : squashed;
};

// main's _reads_as (CR-1 B1 on #644): the cited words, in document order, READ as the text: equal,
// with at most one leading label word (no digit) before the value. A part of them is not enough, or
// a citation of a whole line would pass for any value on it.
const readsInOrder = (words: readonly DocumentWord[], want: string): boolean => {
  const texts = words.map((word) => word.text);
  if (evidenceForm(texts.join(' ')) === want) return true;
  return texts.length > 1 && !/[0-9]/.test(texts[0]) && evidenceForm(texts.slice(1).join(' ')) === want;
};

// #818: the CRA form prints a date in digit boxes, year, month and day, with no separator between
// them, and OCR reads each box as its own word: the separators a reader writes into a date are not
// compared. Its digits still are, every one, in order.
// #840: a box's own bar, read between two digits, is one more separator.
const DATE_SEPARATORS = /[-/.|│¦]/g;

// #840: a reader citing a date in boxes can take in the label, a legend word, a word like "12a", or a
// word and a number after the boxes. Only the words of digits and separators are compared and placed;
// cut at every other word, a lone run holding a whole date's eight digits stands for them. Every digit
// compared still is, in order: part of the boxes, an extra digit beside them, or two dates still fail.
const DATE_DIGITS = 8;
const dateWords = <TWord extends Pick<DocumentWord, 'text'>>(words: readonly TWord[], kind?: ValueKind): TWord[] => {
  if (kind !== 'date') return [...words];
  const runs: TWord[][] = [[]];
  for (const word of words) {
    if (DIGIT_BOXES.test(word.text.trim())) runs[runs.length - 1].push(word);
    else if (runs[runs.length - 1].length > 0) runs.push([]);
  }
  const whole = runs.filter((run) => run.map((word) => word.text).join('').replace(/[^0-9]/g, '').length === DATE_DIGITS);
  if (whole.length === 1) return whole[0];
  const withDigit = runs.flat();
  return withDigit.length > 0 ? withDigit : [...words];
};

// #840: a word's shape: each digit "9" (a run over four as "9+": the shape never spells a number),
// each run of letters "a", a mark as itself
export const wordShape = (text: string | undefined): string =>
  text === undefined
    ? '?'
    : text
        .replace(/\p{L}+/gu, 'a')
        .replace(/[0-9]+/g, (digits) => (digits.length > 4 ? '9+' : '9'.repeat(digits.length)))
        .replace(/[^a9\p{P}\p{S}]/gu, ' ')
        .trim();

// Reading order first (#658); id order too, as a label and a value on separate line ids at almost the
// same height can read in reading order the wrong way round. A match in either keeps the value.
const readsAs = (words: readonly DocumentWord[], raw: string, kind?: ValueKind): boolean => {
  const form = kind === 'date' ? (text: string) => text.replace(DATE_SEPARATORS, ' ') : (text: string) => text;
  const want = evidenceForm(form(raw));
  if (want === '') return false;
  const inOrder = dateWords(words, kind).map((word) => ({ ...word, text: form(word.text) }));
  const byId = [...inOrder].sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)));
  return readsInOrder(inOrder, want) || readsInOrder(byId, want);
};

// #818: software prints the filer's name in every page's header as well as where the form asks for
// it, so a reader can cite one value at two of its prints, on two pages. The citation stands when
// the words it cites on one page alone read as the value: the first such page, in page order. Any
// other citation over two pages is dropped, as before.
const onOnePage = (document: DocumentWords, ids: readonly string[], raw: string, kind: ValueKind): string[] => {
  const words = ids.map((id) => document.byId.get(id));
  if (words.some((word) => word === undefined)) return [...ids];
  const pages = [...new Set((words as DocumentWord[]).map((word) => word.pageNumber))].sort((left, right) => left - right);
  if (pages.length < 2) return [...ids];
  for (const page of pages) {
    const onPage = ids.filter((id) => document.byId.get(id)?.pageNumber === page);
    if (readsAs(pageLines(onPage.map((id) => document.byId.get(id) as DocumentWord)).flat(), raw, kind)) return onPage;
  }
  return [...ids];
};

// main's flag_cents_missing (WF-177): a T1 amount prints its cents; one read without them is held.
const CENTS_SHOWN = /\d\s*[.,|]\s*\d{2}$|\d\s+\d{2}$/;
const showsCents = (raw: string): boolean =>
  CENTS_SHOWN.test(raw.trim().replace(/^[()$ ]+|[()$ ]+$/g, '').replace(/ \$/g, '').trim());

// #841: a notice prints whole dollars, a CR or DR word after a balance and a year in a label ("RRSP
// deduction limit for" a year, which OCR can glue to "for"), so its money is matched past those, a
// dollar sign and thousands commas. Never past a minus: the side is the CR/DR cell's.
// #1089: a CR or DR prints as its own word or glued to the amount, a full stop after it or not.
// Glued: two letters after an amount printed with cents or a thousands mark, so "12ab" never reads as a side
export const SIDE_WORD = /^(?:cr|dr)\.?$/i;
const GLUED_SIDE = /^(.*\d(?:[.,]\d{2}|,\d{3})\)?)([a-z]{2}[.:]?)$/i;
const SIDE_AFTER = /\s+(?:cr|dr)\.?$/i;
export const gluedSide = (text: string): { amount: string; side: string } | undefined => {
  const match = GLUED_SIDE.exec(text.trim());
  return match === null || readMoney(match[1]) === undefined ? undefined : { amount: match[1], side: match[2] };
};
export const printedSideOf = (text: string): PrintedSide | undefined => {
  const side = gluedSide(text)?.side ?? text.trim();
  return SIDE_WORD.test(side) ? (side.slice(0, 2).toUpperCase() as PrintedSide) : undefined;
};
// a glued side that doesn't read as CR or DR stays on, so its amount is held, never read clean
const withoutSide = (text: string): string => {
  const trimmed = text.trim().replace(SIDE_AFTER, '');
  return printedSideOf(trimmed) === undefined ? trimmed : (gluedSide(trimmed)?.amount ?? trimmed);
};
const YEAR_WORD = /^[a-z]*\(?(?:19|20)\d\d\)?$/i;
const CENTS_BOX = /^[.,]?\d\d$/;
const withoutMarks = (text: string): string => text.replace(/\$/g, '').replace(/,(?=\d{3}(?!\d))/g, '');
// the team’s ruling of 11-14: an amount cited at several of its prints is the one print on the field's own
// label line, only when every cited amount is that value and one cited print sits there, on a line
// that prints the year after the tax year (CR-2's C1 on #854: last year's limit line has the label too)
const lineTextOf = (document: DocumentWords, word: DocumentWord): string =>
  fold(
    document.words
      .filter((other) => other.pageNumber === word.pageNumber && other.line === word.line)
      .sort((left, right) => left.boxX - right.boxX)
      .map((other) => other.text)
      .join(' '),
  );
// the year alone, glued to "for" or not, never part of an amount such as 2025.00
const printsYear = (lineText: string, year: string): boolean => new RegExp(`(?<![0-9.,])${year}(?![0-9]|[.,][0-9])`).test(lineText);
const citedValue = (raw: string): string | undefined => readMoney(withoutSide(raw));
const printOnOwnLine = (document: DocumentWords, ids: readonly string[], raw: string, ownLine: RegExp, nextYear: string): string[] | undefined => {
  const words = ids.map((id) => document.byId.get(id));
  if (words.some((word) => word === undefined)) return undefined;
  const amounts = (words as DocumentWord[]).filter((word) => /[0-9]/.test(word.text));
  const value = citedValue(raw);
  if (amounts.length < 2 || value === undefined || amounts.some((word) => readMoney(withoutMarks(word.text)) !== value)) return undefined;
  const own = amounts.filter((word) => ownLine.test(lineTextOf(document, word)));
  return own.length === 1 && printsYear(lineTextOf(document, own[0]), nextYear) ? [own[0].id] : undefined;
};
// #855: one print of the value, on a label line for the tax year itself, is last year's limit
// (CR-2's Y1b on #854). A label line printing no year, or another year, stays as before
const onLastYearsLine = (document: DocumentWords, ids: readonly string[], raw: string, ownLine: RegExp, taxYear: string, nextYear: string): boolean => {
  const value = citedValue(raw);
  if (value === undefined) return false;
  // distinct prints: the same word cited twice is still one print (CR-2's C1 on #856)
  const prints = [...new Set(ids)].flatMap((id) => {
    const word = document.byId.get(id);
    return word !== undefined && readMoney(withoutMarks(word.text)) === value ? [word] : [];
  });
  if (prints.length !== 1) return false;
  const lineText = lineTextOf(document, prints[0]);
  return ownLine.test(lineText) && printsYear(lineText, taxYear) && !printsYear(lineText, nextYear);
};

const noticeMoney = (document: DocumentWords, cited: readonly DocumentWord[], raw: string) => {
  const last = cited[cited.length - 1] as DocumentWord | undefined;
  const sided = last !== undefined && cited.length > 1 && SIDE_WORD.test(last.text.trim()) ? cited.slice(0, -1) : [...cited];
  // the label's words and its year, cited before the amount: the year is the first word with a digit
  const year = sided.findIndex((word) => /[0-9]/.test(word.text));
  const words = sided.slice(year !== -1 && year < sided.length - 1 && YEAR_WORD.test(sided[year].text) ? year + 1 : 0);
  const amount = withoutSide(raw);
  const matches = readsAs(
    words.map((word, index) => ({ ...word, text: withoutMarks(index === words.length - 1 ? withoutSide(word.text) : word.text) })),
    withoutMarks(amount),
    'money',
  );
  const end = words[words.length - 1] as DocumentWord | undefined;
  const line = end === undefined ? [] : document.words.filter((word) => word.pageNumber === end.pageNumber && word.line === end.line);
  const next = line.filter((word) => end !== undefined && word.boxX > end.boxX).sort((left, right) => left.boxX - right.boxX)[0];
  return { matches, raw: amount, centsUnread: !showsCents(amount) && next !== undefined && CENTS_BOX.test(next.text.trim()) };
};

const clampConfidence = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;

const boxOf = (words: readonly DocumentWord[]) => {
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  const right = Math.max(...words.map((word) => word.boxX + word.boxWidth));
  const bottom = Math.max(...words.map((word) => word.boxY + word.boxHeight));
  return { boxX: left, boxY: top, boxWidth: right - left, boxHeight: bottom - top };
};

type Cited = { words: DocumentWord[] } | { drop: DropReason };

const citedWords = (document: DocumentWords, ids: readonly string[]): Cited => {
  const words = [...new Set(ids)].map((id) => document.byId.get(id));
  if (ids.length === 0 || words.some((word) => word === undefined)) return { drop: 'unknownWord' };
  const found = words as DocumentWord[];
  if (new Set(found.map((word) => word.pageNumber)).size > 1) return { drop: 'twoPages' };
  // in reading order (line top to bottom, word left to right), whatever order they were cited or stored in
  return { words: pageLines(found).flat() };
};

// #870: a text value whose citation takes in more than the value is mended, never guessed. One run
// of the cited words, side by side on one printed line, reads exactly as the value, and every other
// cited word has no letter (a row number, a mark). Any other leftover stays dropped.
const mendedText = (document: DocumentWords, ids: readonly string[], raw: string): string[] | undefined => {
  const cited = citedWords(document, ids);
  const want = evidenceForm(raw);
  // a value with no letter is never mended (CR-1's N2 on #874): beside a number, which number is it?
  if ('drop' in cited || !/\p{L}/u.test(raw) || readsAs(cited.words, raw, 'text')) return undefined;
  const { words } = cited;
  for (let first = 0; first < words.length; first += 1) {
    // the printed line the run starts on: a word of another line is not on it, so never beside one
    const printed = document.words
      .filter((word) => word.pageNumber === words[first].pageNumber && word.line === words[first].line)
      .sort((left, right) => left.boxX - right.boxX);
    for (let last = first; last < words.length; last += 1) {
      const run = words.slice(first, last + 1);
      if (evidenceForm(run.map((word) => word.text).join(' ')) !== want) continue;
      const sideBySide = run.every((word, index) => index === 0 || printed.indexOf(word) === printed.indexOf(run[index - 1]) + 1);
      const leftover = [...words.slice(0, first), ...words.slice(last + 1)];
      if (sideBySide && !leftover.some((word) => /\p{L}/u.test(word.text))) return run.map((word) => word.id);
    }
  }
  return undefined;
};

// #948: an answer that failed the check, against every run of its cited words on one printed line.
// A run that reads exactly as the answer (today's comparison), its words side by side, is the
// value's own print: `run`. Any looser match only names the cause; it keeps nothing.
const withoutAccents = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '');
const withoutPunctuation = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, '');
const mismatchOf = (document: DocumentWords, ids: readonly string[], raw: string, kind: ValueKind): { reason: MismatchReason; run?: DocumentWord[] } => {
  const cited = citedWords(document, ids);
  if ('drop' in cited) return { reason: 'noRun' };
  const form = kind === 'date' ? (text: string) => text.replace(DATE_SEPARATORS, ' ') : (text: string) => text;
  const { words } = cited;
  const runs: Array<{ run: DocumentWord[]; sideBySide: boolean }> = [];
  for (let first = 0; first < words.length; first += 1) {
    const printed = document.words
      .filter((word) => word.pageNumber === words[first].pageNumber && word.line === words[first].line)
      .sort((left, right) => left.boxX - right.boxX);
    for (let last = first; last < words.length && words[last].line === words[first].line; last += 1) {
      const run = words.slice(first, last + 1);
      runs.push({ run, sideBySide: run.every((word, index) => index === 0 || printed.indexOf(word) === printed.indexOf(run[index - 1]) + 1) });
    }
  }
  const matching = (shape: (text: string) => string) => {
    const want = shape(evidenceForm(form(raw)));
    return want === '' ? [] : runs.filter(({ run }) => shape(evidenceForm(form(run.map((word) => word.text).join(' ')))) === want);
  };
  const exact = matching((text) => text);
  const whole = exact.find((one) => one.sideBySide);
  if (whole !== undefined) return { reason: 'wideCitation', run: whole.run };
  if (exact.length > 0) return { reason: 'runApart' };
  if (matching(withoutAccents).length > 0) return { reason: 'accent' };
  if (matching(withoutPunctuation).length > 0) return { reason: 'punctuation' };
  if (matching((text) => withoutPunctuation(withoutAccents(text))).length > 0) return { reason: 'accentAndPunctuation' };
  return { reason: 'noRun' };
};

// walk 11-25 (the made-up T2's legal name): a name answered right, but cited by part of its printed
// words ("Sample" and "Ltd." of "Sample Holdings Ltd."), or written with other spacing, case or
// punctuation than the page prints. Every cited word must sit on one printed line. One run of that
// line's words, side by side, holding every cited word and starting and ending on a word with a
// letter or digit, must read as the answer: spacing and case ignored (as readsAs), or else every
// mark that is not a letter or digit ignored as well, with every group of digits the same. The run
// is stored as the page prints its words. Two such runs, or none: nothing.
// What the looser match lets through, all held (review of #1264, P3-2):
// - a word of marks alone ("&", "|") inside the run counts for nothing: "Sample Co Ltd" matches a
//   printed "Sample & Co Ltd.";
// - an accent printed as a separate combining mark (decomposed text) is dropped with the other
//   marks, so "Societe" matches such a print of "Société"; an accent printed as one letter is kept;
// - a full stop printed as its own word at the end ("Ltd" ".") is left out of the stored print, as
//   the run ends on a letter or digit.
// A word with a letter or digit is never passed over or swapped ("Ltd." is never "Limited").
// Review P3-1: no run is built with more words than the answer has characters, or more letters and
// digits than the answer, so a long line costs no more than its answer's length allows.
const digitGroups = (text: string): string => (text.match(/[0-9]+/g) ?? []).join(' ');
const startsAndEndsOnAMark = (run: readonly DocumentWord[]): boolean =>
  /[\p{L}\p{N}]/u.test(run[0].text) && /[\p{L}\p{N}]/u.test(run[run.length - 1].text);
const nameOnCitedLine = (document: DocumentWords, ids: readonly string[], raw: string): DocumentWord[] | undefined => {
  const cited = citedWords(document, ids);
  if ('drop' in cited || !/\p{L}/u.test(raw)) return undefined;
  const [first] = cited.words;
  if (cited.words.some((word) => word.line !== first.line)) return undefined;
  const printed = document.words
    .filter((word) => word.pageNumber === first.pageNumber && word.line === first.line)
    .sort((left, right) => left.boxX - right.boxX);
  const at = cited.words.map((word) => printed.indexOf(word));
  if (at.some((index) => index < 0)) return undefined;
  const [from, to] = [Math.min(...at), Math.max(...at)];
  const want = evidenceForm(raw);
  const bare = withoutPunctuation(want);
  if (bare === '') return undefined;
  // each word's letters and digits, summed from the line's start: a run's count is two lookups
  const counted = [0];
  for (const word of printed) counted.push(counted[counted.length - 1] + withoutPunctuation(evidenceForm(word.text)).length);
  const tooLong = (start: number, end: number): boolean => end - start + 1 > want.length || counted[end + 1] - counted[start] > bare.length;
  const runs: DocumentWord[][] = [];
  for (let start = from; start >= 0 && !tooLong(start, to); start -= 1)
    for (let end = to; end < printed.length && !tooLong(start, end); end += 1) {
      const run = printed.slice(start, end + 1);
      if (startsAndEndsOnAMark(run)) runs.push(run);
    }
  const textOf = (run: readonly DocumentWord[]): string => run.map((word) => word.text).join(' ');
  const exact = runs.filter((run) => evidenceForm(textOf(run)) === want);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  const loose = runs.filter((run) => withoutPunctuation(evidenceForm(textOf(run))) === bare && digitGroups(textOf(run)) === digitGroups(raw));
  return loose.length === 1 ? loose[0] : undefined;
};

// letters only: the printed words before the code, "Total income" → "total_income"
export const slug = (words: readonly Pick<DocumentWord, 'text'>[]): string =>
  words
    .map((word) => word.text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim())
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter((part) => part !== '')
    .join('_')
    .slice(0, 80)
    .replace(/_+$/, '');

// #1026: a notice row whose label isn't the book's is named by its page and line after this
export const UNKNOWN_LABEL_ROW = 'row_unknown_label_';
const UNKNOWN_LABEL_PLACE = new RegExp(`^${UNKNOWN_LABEL_ROW}p([0-9]+)_([0-9]+)`);
// a row whose label is withheld and off the book, by where it is printed
const placeName = (name: string): string | undefined => {
  const place = UNKNOWN_LABEL_PLACE.exec(name);
  return place === null ? undefined : `Row on page ${place[1]}, line ${place[2]}`;
};

// #1026: a label that is exactly a code's own name (its code cell failed) is the book's too
const ownNamesOf = new WeakMap<RowBook, ReadonlySet<string>>();
const isOwnName = (book: RowBook, label: string): boolean => {
  if (!ownNamesOf.has(book)) ownNamesOf.set(book, new Set([...book.codes].flatMap((code) => book.ownNames(code))));
  return ownNamesOf.get(book)?.has(label) ?? false;
};

// #818: a form's row number cited as a line's amount: one bare number of one to three digits (a
// bullet before it or not), the last word on its printed line, with no other number between the
// line code and it. A blank row prints exactly that after its code. Dropped, not held: there is
// nothing for a person to check.
const ROW_NUMBER = /^[•●·]*[1-9][0-9]{0,2}[•●·]*$/;
const isRowNumber = (document: DocumentWords, code: DocumentWord, amount: readonly DocumentWord[]): boolean => {
  if (amount.length !== 1 || !ROW_NUMBER.test(amount[0].text.trim())) return false;
  const [cited] = amount;
  const line = document.words.filter((word) => word.pageNumber === cited.pageNumber && word.line === cited.line);
  if (line.some((word) => word.boxX > cited.boxX)) return false;
  return !line.some((word) => word.boxX > code.boxX && word.boxX < cited.boxX && /[0-9]/.test(word.text));
};

// #1212: a value on the main return's pages, as a run of words side by side on one printed line
const lineText = (line: readonly DocumentWord[]): string => fold(line.map((word) => word.text).join(' '));
const runsOn = function* (lines: readonly DocumentWord[][]) {
  for (const [index, line] of lines.entries()) {
    for (let first = 0; first < line.length; first += 1) for (let last = first; last < line.length; last += 1) yield { index, run: line.slice(first, last + 1) };
  }
};
const lettersOf = (text: string): string => fold(text).replace(/[^\p{L}]/gu, '');
// each shortest run of a line's words that reads as the label: "First name Last name" holds one
// "last name", never one that starts at "First"
const labelRuns = (line: readonly DocumentWord[], label: RegExp): DocumentWord[][] =>
  line.flatMap((_, first) => {
    const last = line.findIndex((__, end) => end >= first && label.test(lineText(line.slice(first, end + 1))));
    return last === -1 || label.test(lineText(line.slice(first + 1, last + 1))) ? [] : [line.slice(first, last + 1)];
  });
const across = (words: readonly DocumentWord[]) => ({ x0: Math.min(...words.map((word) => word.boxX)), x1: Math.max(...words.map((word) => word.boxX + word.boxWidth)) });
// review P2-2 (advisor, 11-23): the value sits right after its own label, or under it in its column;
// "First name  Last name" over two values gives each value its own label, never the nearer one
const overlaps = (left: readonly DocumentWord[], right: readonly DocumentWord[]): boolean => {
  const [one, other] = [across(left), across(right)];
  return one.x0 < other.x1 && other.x0 < one.x1;
};
type LabelPlace = { line: DocumentWord[]; run: DocumentWord[]; beside: boolean };
const labelOf = (lines: readonly DocumentWord[][], index: number, run: readonly DocumentWord[], label: RegExp): LabelPlace | undefined => {
  const line = lines[index];
  const start = line.indexOf(run[0]);
  const before = labelRuns(line, label).find((one) => line.indexOf(one[one.length - 1]) === start - 1);
  // if (before !== undefined) return line;
  if (before !== undefined) return { line, run: before, beside: true };
  // const value = across(run);
  // const over = labelRuns(lines[index - 1] ?? [], label).find((one) => {
  //   const span = across(one);
  //   return span.x0 < value.x1 && value.x0 < span.x1;
  // });
  // return over === undefined ? undefined : lines[index - 1];
  const over = labelRuns(lines[index - 1] ?? [], label).find((one) => overlaps(one, run));
  return over === undefined ? undefined : { line: lines[index - 1], run: over, beside: false };
};
// review r3 P2-1: the run is the label's whole value, never its first part ("Avery" of "Avery Jo", an
// email OCR split at its end): beside its label, what follows starts another label; under it, the
// words either side sit under other labels
const wholeAt = (line: readonly DocumentWord[], run: readonly DocumentWord[], place: LabelPlace, labels: readonly RegExp[]): boolean => {
  const after = line[line.indexOf(run[run.length - 1]) + 1];
  if (place.beside) return after === undefined || labels.some((label) => labelRuns(line, label).some((one) => one[0] === after));
  const before = line[line.indexOf(run[0]) - 1];
  const others = labels.flatMap((label) => labelRuns(place.line, label)).filter((one) => one[0] !== place.run[0]);
  // return [before, after].every((word) => word === undefined || others.some((one) => overlaps(one, [word])));
  const underAnother = (word: DocumentWord | undefined) => word === undefined || others.some((one) => overlaps(one, [word]));
  return underAnother(before) && (underAnother(after) || inNextColumn(place, run, after));
};
// review r6 (L2 re-score): OCR joins a form's columns into one line, so a value's next word can be the next
// column's ("Last name" value, then the SIN block's "or"). That ends the value only when the whole value sits
// before the next label-line word and the word starts there, well clear of the value and its own label
const COLUMN_GAP = 0.05;
const COLUMN_SLACK = 0.02;
const inNextColumn = (place: LabelPlace, run: readonly DocumentWord[], word: DocumentWord | undefined): boolean => {
  const columnEnd = place.line[place.line.indexOf(place.run[place.run.length - 1]) + 1]?.boxX;
  if (word === undefined || columnEnd === undefined) return false;
  const value = across(run);
  return value.x1 <= columnEnd && word.boxX >= columnEnd - COLUMN_SLACK && word.boxX - value.x1 >= COLUMN_GAP && !overlaps(place.run, [word]);
};
// the filer's own print: the exact value, under or beside the field's label, with no other person's word there
// const ownPrint = (pages: readonly DocumentWord[][][], value: string, kind: ValueKind, label: RegExp, otherPerson: ReadonlySet<string>): DocumentWord[] | undefined => {
const ownPrint = (
  pages: readonly DocumentWord[][][],
  value: string,
  kind: ValueKind,
  label: RegExp,
  otherPerson: ReadonlySet<string>,
  labels: readonly RegExp[],
): DocumentWord[] | undefined => {
  const form = (text: string) => evidenceForm(kind === 'date' ? text.replace(DATE_SEPARATORS, ' ') : text);
  const want = form(value);
  for (const lines of pages) {
    for (const { index, run } of runsOn(lines)) {
      if (form(run.map((word) => word.text).join(' ')) !== want) continue;
      // const near = [lines[index - 1] ?? [], lines[index]];
      // if (near.some((line) => label.test(lineText(line))) && !near.flat().some((word) => otherPerson.has(lettersOf(word.text)))) return run;
      // const labelLine = labelOf(lines, index, run, label);
      // if (labelLine !== undefined && ![...labelLine, ...lines[index]].some((word) => otherPerson.has(lettersOf(word.text)))) return run;
      const place = labelOf(lines, index, run, label);
      if (place === undefined || !wholeAt(lines[index], run, place, labels)) continue;
      if (![...place.line, ...lines[index]].some((word) => otherPerson.has(lettersOf(word.text)))) return run;
    }
  }
  return undefined;
};
// #1212 review: parked with the verified blank (#1202 owns blank evidence)
// const printedLoosely = (pages: readonly DocumentWord[][][], value: string): boolean => {
//   const loose = (text: string) => withoutPunctuation(withoutAccents(evidenceForm(text)));
//   const want = loose(value);
//   return want !== '' && pages.some((lines) => [...runsOn(lines)].some(({ run }) => loose(run.map((word) => word.text).join(' ')) === want));
// };
// const afterLabel = (line: readonly DocumentWord[], label: RegExp): DocumentWord[] => {
//   const end = line.findIndex((_, index) => label.test(lineText(line.slice(0, index + 1))));
//   return end === -1 ? [] : line.slice(end + 1);
// };
// an amount a line prints beside its code, as read; `cents` when its cents are printed
type PrintedAmount = { value: string; cents: boolean; words: DocumentWord[] };
const CODE_WORD = /^\(?\d{3,5}\)?$/;
// money as a box prints it: with cents or a thousands comma, never a bare number that may be a line's
const MONEY_PRINT = /^\(?[-–−]?\$?(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})[-–−]?\)?$/;
const DOLLARS_BOX = /^\d{1,3}(?:,\d{3})*$/;
const isCodeWord = (word: DocumentWord): boolean => CODE_WORD.test(word.text.trim());
const TWO_DIGIT_CENTS = /^\d{2}$/;
// review r5 P2-2: a code is the main return's printed row only standing as one: not after "line" / "ligne"
// ("on line 10100 or line 10400"), and nothing but box marks or numbers after it on its line
const NAMES_A_LINE = /^(lines?|lignes?)$/i;
// const BOX_MARKS = /^[\d,.$()|_\-–]*$/;
// review r5 delta P2-4: an empty box's operator, arrow or bullet ("+ 2", "= 5", "•", "►") is a box mark too
const BOX_MARKS = /^[\d,.$()|_\-–−+=•►▶]*$/;
const printedAsRow = (line: readonly DocumentWord[], at: number): boolean =>
  !(at > 0 && NAMES_A_LINE.test(line[at - 1].text.replace(/[^\p{L}]/gu, ''))) && line.slice(at + 1).every((word) => BOX_MARKS.test(word.text.trim()));

const amountsBesideCode = (pages: readonly DocumentWord[][][], code: string): PrintedAmount[] =>
  pages.flatMap((lines) =>
    lines
      .filter((line) => line.some((word) => isCodeWord(word) && word.text.replace(/\D/g, '') === code))
      .flatMap((line) =>
        line.flatMap((word, index): PrintedAmount[] => {
          // review F01: an amount is its code's only after the code, with no other line's code between
          // ("Line 15000 minus line 23300 … 23400 60,000.00" is line 23400's amount)
          const at = line.findIndex((one) => isCodeWord(one) && one.text.replace(/\D/g, '') === code);
          if (index <= at || line.slice(at + 1, index).some(isCodeWord)) return [];
          const text = word.text.trim();
          const next = line[index + 1];
          const previous = line[index - 1];
          // review R8b: a cents box is never also the next amount's dollars
          if (TWO_DIGIT_CENTS.test(text) && previous !== undefined && index - 1 > at && DOLLARS_BOX.test(previous.text.trim())) return [];
          // the return's dollars box and its cents box, two words; F01 keeps the code itself out
          // if (text !== code && DOLLARS_BOX.test(text) && next !== undefined && /^\d{2}$/.test(next.text.trim())) {
          if (DOLLARS_BOX.test(text) && next !== undefined && TWO_DIGIT_CENTS.test(next.text.trim())) {
            const value = readValue('money', `${text}.${next.text.trim()}`);
            return value === undefined ? [] : [{ value, cents: true, words: [word, next] }];
          }
          const value = MONEY_PRINT.test(text) ? readValue('money', text) : undefined;
          return value === undefined ? [] : [{ value, cents: showsCents(text), words: [word] }];
        }),
      ),
  );
// one amount, with a print that leaves its cents off read as its dollars
const sameAmount = (printed: PrintedAmount, value: string): boolean => printed.value === value || (!printed.cents && printed.value.split('.')[0] === value.split('.')[0]);

export const checkFacts = (answer: unknown, family: FamilySchema, document: DocumentWords, readDocument: DocumentWords = document): CheckedFacts => {
  const result: CheckedFacts = {
    facts: [],
    dropped: {
      unknownWord: 0,
      twoPages: 0,
      evidenceMismatch: 0,
      unreadableValue: 0,
      codeMismatch: 0,
      otherLine: 0,
      sinShown: 0,
      duplicate: 0,
      unnamedRow: 0,
      rowNumber: 0,
    },
    singles: {},
    conflictingLines: 0,
    notPrinted: 0,
    dropShapes: {},
    fromPage: [],
    mismatchReasons: {},
  };
  const record = asRecord(answer);
  // the reason of the last drop: a single field's outcome when keep drops it
  let lastDrop: DropReason | undefined;
  const drop = (reason: DropReason): undefined => {
    result.dropped[reason] += 1;
    lastDrop = reason;
    return undefined;
  };

  const evidence = new Map<CheckedFact, DocumentWord[]>();
  const keep = (
    fieldName: string,
    kind: ValueKind,
    raw: string,
    ids: string[],
    confidence: unknown,
    partyIndex?: number,
    onDrop: (reason: DropReason) => undefined = drop,
  ): CheckedFact | undefined => {
    const cited = citedWords(document, ids);
    if ('drop' in cited) return onDrop(cited.drop);
    const money = kind === 'money' && family.moneyAsNoticePrints === true ? noticeMoney(document, cited.words, raw) : undefined;
    if (!(money === undefined ? readsAs(cited.words, raw, kind) : money.matches)) return onDrop('evidenceMismatch');
    const value = readValue(kind, money?.raw ?? raw);
    if (value === undefined) return onDrop('unreadableValue');
    if (holdsSin(value) || holdsSin(raw)) return onDrop('sinShown');
    const placed = dateWords(cited.words, kind);
    // #948: nine digits in a row in any grouping, in the answer as stored or in the page's words
    // kept (the two can group the same digits differently). A business number is nine digits by
    // its own rule, so that kind is read as it was.
    const nine = (text: string): boolean => kind !== 'businessNumber' && holdsNineDigits(text, kind === 'money');
    if (nine(value) || nine(placed.map((word) => word.text).join(' '))) return onDrop('sinShown');
    const fact: CheckedFact = {
      fieldName,
      extractedValue: value,
      pageNumber: placed[0].pageNumber,
      ...boxOf(placed),
      confidence: clampConfidence(confidence),
      holdReason: kind === 'money' && family.moneyInWholeDollars !== true && (money === undefined ? !showsCents(raw) : money.centsUnread) ? CENTS_MISSING_HOLD : null,
      ...(partyIndex === undefined ? {} : { partyIndex }),
    };
    result.facts.push(fact);
    evidence.set(fact, placed);
    return fact;
  };

  // an amount that reads as its cited words, all on one line, checked as keep checks money
  const amountOnOneLine = (cell: Record<string, unknown>): Pick<NoticeRow, 'amountCents' | 'amountWords'> => {
    const raw = typeof cell.raw_text === 'string' ? cell.raw_text : '';
    const cited = citedWords(document, asStrings(cell.word_ids));
    if ('drop' in cited || new Set(cited.words.map((word) => word.line)).size !== 1) return { amountCents: null };
    const money = family.moneyAsNoticePrints === true ? noticeMoney(document, cited.words, raw) : undefined;
    if (!(money === undefined ? readsAs(cited.words, raw, 'money') : money.matches)) return { amountCents: null };
    const value = readValue('money', money?.raw ?? raw);
    return value === undefined || holdsSin(value) || holdsSin(raw) ? { amountCents: null } : { amountCents: toCents(value), amountWords: cited.words };
  };

  // facts read at a field's printedPlaces: that reader takes the return's own print, never a copy's
  const ownPlaces = new Set<CheckedFact>();
  for (const field of family.singleFields) {
    const cited = asRecord(record[field.key]);
    const raw = typeof cited.raw_text === 'string' ? cited.raw_text : '';
    const ids = asStrings(cited.word_ids);
    // #978: the form's own print is the value. The answer only picks among the places it agrees
    // with; places that differ are held. A place the checks refuse leaves the answer as it was.
    const places = (field.printedPlaces?.(document) ?? []).flatMap((place) => {
      const value = readValue(field.kind, place.raw);
      return value === undefined ? [] : [{ ...place, value }];
    });
    if (places.length > 0) {
      // an answer that fails its own citation checks is no answer (CR-2's P2 on #981)
      const citation = citedWords(document, onOnePage(document, ids, raw, field.kind));
      const answered = !('drop' in citation) && readsAs(citation.words, raw, field.kind) ? readValue(field.kind, raw) : undefined;
      const agreed = places.find((place) => place.value === answered);
      const place = agreed ?? places[0];
      const read = keep(field.fieldName, field.kind, place.raw, place.ids, agreed === undefined ? null : cited.confidence, undefined, () => undefined);
      if (read !== undefined) {
        ownPlaces.add(read);
        if (new Set(places.map((one) => one.value)).size > 1) holdFact(read, PRINTED_PLACES_DIFFER_HOLD);
        // two sources disagree: the print is kept as the value, and a person looks (CR-2 on #981)
        else if (answered !== undefined && agreed === undefined) holdFact(read, ANSWER_DIFFERS_FROM_PRINT_HOLD);
        // no second source at all: the print may be a later return's (product ruling on #981)
        else if (answered === undefined) holdFact(read, NO_ANSWER_FOR_PRINT_HOLD);
        if (agreed === undefined) result.fromPage.push(field.fieldName);
        result.singles[field.fieldName] = read.holdReason === null ? 'kept' : 'held';
        continue;
      }
    }
    if (raw.trim() === '' && ids.length === 0) {
      const printed = field.fromPage?.(document);
      // checked as any citation is, but one the checks refuse is no drop: the reader answered nothing
      const read = printed === undefined ? undefined : keep(field.fieldName, field.kind, printed.raw, printed.ids, null, undefined, () => undefined);
      if (read !== undefined) {
        if (printed?.hold !== undefined) holdFact(read, printed.hold);
        result.fromPage.push(field.fieldName);
        result.singles[field.fieldName] = read.holdReason === null ? 'kept' : 'held';
        continue;
      }
      result.notPrinted += 1;
      result.singles[field.fieldName] = 'notPrinted';
      continue;
    }
    lastDrop = undefined;
    const placed = onOnePage(document, ids, raw, field.kind);
    // with no tax year read, which year a label line is for can't be told: the citation stays as given
    const taxYear = result.facts.find((fact) => fact.fieldName === `${family.fieldPrefix}.tax_year` && fact.holdReason === null)?.extractedValue;
    const nextYear = taxYear !== undefined && /^[0-9]{4}$/.test(taxYear) ? String(Number(taxYear) + 1) : undefined;
    const own = field.ownLine === undefined || nextYear === undefined ? undefined : printOnOwnLine(document, placed, raw, field.ownLine, nextYear);
    const lastYears =
      field.ownLine !== undefined && taxYear !== undefined && nextYear !== undefined && onLastYearsLine(document, placed, raw, field.ownLine, taxYear, nextYear);
    const mended = field.kind === 'text' ? mendedText(document, own ?? placed, raw) : undefined;
    const fact = lastYears ? drop('evidenceMismatch') : keep(field.fieldName, field.kind, raw, mended ?? own ?? placed, cited.confidence);
    result.singles[field.fieldName] = fact === undefined ? (lastDrop ?? 'unknownWord') : fact.holdReason === null ? 'kept' : 'held';
    if (fact === undefined) result.dropShapes[field.fieldName] = ids.map((id) => wordShape(document.byId.get(id)?.text));
    // the team’s ruling on #850: an answer dropped as not matching is still counted as a drop, and the
    // page's date stands in, kept only on the filer's own page with the answer's own eight digits
    if (fact === undefined && lastDrop === 'evidenceMismatch') {
      const printed = field.fromPage?.(document);
      const read = printed === undefined ? undefined : keep(field.fieldName, field.kind, printed.raw, printed.ids, null, undefined, () => undefined);
      if (printed !== undefined && read !== undefined) {
        const answered = dateWords(raw.split(/\s+/).map((text) => ({ text })), field.kind).map((word) => word.text.replace(/[^0-9]/g, '')).join('');
        if (printed.hold !== undefined) holdFact(read, printed.hold);
        if (answered !== printed.raw.replace(/[^0-9]/g, '')) holdFact(read, ANSWER_DIFFERS_HOLD);
        result.fromPage.push(field.fieldName);
        result.singles[field.fieldName] = read.holdReason === null ? 'kept' : 'held';
      }
    }
    // #948 (PM, 17 Nov): an answer that reads exactly as a run of its cited words, side by side on
    // one line, failed only for the words cited beside it. The run is kept as the page prints it,
    // always held; the drop stays counted. keep checks it as any citation: a SIN is never kept.
    // Text with a letter only, as the mend: a number among numbers may be a piece of another one.
    if (fact === undefined && lastDrop === 'evidenceMismatch') {
      const mismatch = lastYears ? { reason: 'lastYearsLine' as const } : mismatchOf(document, mended ?? own ?? placed, raw, field.kind);
      result.mismatchReasons[field.fieldName] = mismatch.reason;
      const wordsOnly = field.kind === 'text' && /\p{L}/u.test(raw);
      if (wordsOnly && mismatch.run !== undefined && result.singles[field.fieldName] === 'evidenceMismatch' && !holdsSin(raw) && !holdsNineDigits(raw)) {
        const printed = mismatch.run.map((word) => word.text).join(' ');
        const read = keep(field.fieldName, field.kind, printed, mismatch.run.map((word) => word.id), cited.confidence, undefined, () => undefined);
        if (read !== undefined) {
          holdFact(read, WIDE_CITATION_HOLD);
          result.singles[field.fieldName] = 'held';
        }
      }
    }
    // walk 11-25: a field marked as a printed name (text only), still dropped after #948, is read from
    // the one line it was cited on when that line prints the answer (nameOnCitedLine). Stored as the
    // page prints it, always held with no confidence, the drop still counted. keep checks it as any
    // citation: a SIN or nine digits are never kept. Held, it never files a document by itself.
    const printedName = field.printedName === true && field.kind === 'text';
    if (printedName && fact === undefined && lastDrop === 'evidenceMismatch' && result.singles[field.fieldName] === 'evidenceMismatch' && !holdsSin(raw) && !holdsNineDigits(raw)) {
      const run = nameOnCitedLine(document, mended ?? own ?? placed, raw);
      const read =
        run === undefined
          ? undefined
          : keep(field.fieldName, field.kind, run.map((word) => word.text).join(' '), run.map((word) => word.id), null, undefined, () => undefined);
      if (read !== undefined) {
        holdFact(read, NAME_FROM_CITED_LINE_HOLD);
        result.singles[field.fieldName] = 'held';
      }
    }
  }

  // #1212: a single field is the main return's. A value cited on any other page stands only as the
  // main return's own print of it, else it is held. Pages are kinded on every page read, not this
  // request's alone: a long package's main return can sit in another request (review P2-1).
  const sourceKinds = family.sourcePages?.(readDocument);
  const kindOf = (fact: CheckedFact): SourcePageKind => sourceKinds?.get(fact.pageNumber) ?? 'other';
  const linesOfKind = (wanted: (kind: SourcePageKind) => boolean) =>
    [...(sourceKinds ?? [])].filter(([, kind]) => wanted(kind)).map(([page]) => pageLines(readDocument.words.filter((word) => word.pageNumber === page)));
  // word ids are numbered per request: a page this request has is cited by its own words
  const requestPages = new Set(document.words.map((word) => word.pageNumber));
  const inRequest = (word: DocumentWord): DocumentWord =>
    (requestPages.has(word.pageNumber) ? document.words.find((own) => own.pageNumber === word.pageNumber && own.boxX === word.boxX && own.boxY === word.boxY && own.text === word.text) : undefined) ?? word;
  const rePoint = (fact: CheckedFact, words: DocumentWord[]): void => {
    const own = words.map(inRequest);
    Object.assign(fact, { pageNumber: own[0].pageNumber, ...boxOf(own) });
    evidence.set(fact, own);
  };
  // #1212 review: what the family knows of its pages, read once per package
  const sourcesOf = (): LineSources => {
    if (!lineSourcesRead.has(readDocument)) lineSourcesRead.set(readDocument, family.lineSources?.(readDocument) ?? NO_LINE_SOURCES);
    return lineSourcesRead.get(readDocument) as LineSources;
  };
  if (sourceKinds !== undefined) {
    const mainPages = linesOfKind((kind) => kind === 'mainReturn');
    const mainWords = mainPages.flat(2);
    const labels = family.singleFields.flatMap((one) => one.labelOnReturn ?? one.printedLabel ?? []);
    // const twoReturns = sourcesOf().returnFirstPages.length > 1;
    const twoReturns = sourcesOf().secondReturnFrom !== null;
    for (const field of family.singleFields) {
      const fact = result.facts.find((one) => one.fieldName === field.fieldName);
      const kind = fact === undefined ? 'mainReturn' : kindOf(fact);
      const hold = (sentence: string): void => {
        if (fact === undefined) return;
        holdFact(fact, sentence);
        fact.confidence = null;
        result.singles[field.fieldName] = 'held';
      };
      // review r3 P2-2: with two returns in the package, a labelled value may be the spouse's, wherever it was cited
      if (fact !== undefined && twoReturns && field.printOnReturn === undefined && !ownPlaces.has(fact)) {
        hold(TWO_RETURNS_HOLD);
        continue;
      }
      if (fact === undefined || kind === 'mainReturn' || ownPlaces.has(fact)) continue;
      if (mainPages.length === 0) {
        hold(noReturnPageHold(kind));
        continue;
      }
      // a field the main return prints with no label beside it (the tax year in its footers)
      const printed = field.printOnReturn?.(readDocument);
      if (printed !== undefined) {
        if (printed.value === fact.extractedValue) rePoint(fact, printed.words);
        else hold(copyDiffersHold(kind));
        continue;
      }
      const label = field.labelOnReturn ?? field.printedLabel;
      // advisor (11-23): a cut-off copy never stands as the main return's, even where the return prints the same piece
      const whole = field.wholeValue === undefined || field.wholeValue.test(fact.extractedValue);
      // const own = label === undefined || !whole ? undefined : ownPrint(mainPages, fact.extractedValue, field.kind, label, family.otherPersonWords ?? new Set());
      const own = label === undefined || !whole ? undefined : ownPrint(mainPages, fact.extractedValue, field.kind, label, family.otherPersonWords ?? new Set(), labels);
      if (own !== undefined) {
        // review r3 P2-3: a single field keeps one source, the main return's print; the copy's page is
        // not stored beside it (one page and box per value, no data-model change in this PR)
        rePoint(fact, own);
        continue;
      }
      const valueShown = field.printedValue !== undefined && mainWords.some((word) => field.printedValue?.test(word.text) === true);
      // #1212 review P1-1 (advisor, 11-23): an empty-looking box is no evidence it is blank, so the
      // value is held, never blanked; blank evidence is #1202's
      // const labelLines = field.printedLabel === undefined ? [] : mainPages.flat().filter((line) => field.printedLabel?.test(lineText(line)) === true);
      // const blank =
      //   field.printedValue !== undefined &&
      //   labelLines.length > 0 &&
      //   labelLines.every((line) => afterLabel(line, field.printedLabel as RegExp).length === 0) &&
      //   !valueShown &&
      //   !printedLoosely(mainPages, fact.extractedValue);
      // if (blank) {
      //   result.facts.splice(result.facts.indexOf(fact), 1);
      //   evidence.delete(fact);
      //   result.fromPage = result.fromPage.filter((name) => name !== field.fieldName);
      //   result.singles[field.fieldName] = 'blank';
      // } else
      hold(valueShown ? copyDiffersHold(kind) : copyOnlyHold(kind));
    }
  }

  const seen = new Map<string, Set<string>>();
  // each kept line's code, in the order read
  const lineCodeOf = new Map<CheckedFact, string>();
  // a copy's print of an amount the main return's own line was read with
  const copiesBeside = new Set<CheckedFact>();
  const lineCodes = family.lines === 'lineCodes' && Array.isArray(record.lines) ? record.lines : [];
  for (const item of lineCodes) {
    const line = asRecord(item);
    const code = typeof line.line_code === 'string' ? line.line_code.trim() : '';
    const codeCited = citedWords(document, asStrings(line.code_word_ids));
    if ('drop' in codeCited) {
      drop(codeCited.drop);
      continue;
    }
    // the code must be the cited words' own digits: a code the model made up has no words
    const codeDigits = codeCited.words.map((word) => word.text.replace(/[^0-9]/g, '')).join('');
    if (!/^[0-9]{3,5}$/.test(code) || codeDigits !== code) {
      drop('codeMismatch');
      continue;
    }
    const amountIds = asStrings(line.amount_word_ids);
    const amountCited = citedWords(document, amountIds);
    if (!('drop' in amountCited) && amountCited.words[0].pageNumber !== codeCited.words[0].pageNumber) {
      drop('twoPages');
      continue;
    }
    // CR-1 N1 on #644: the amount sits on the code's own printed line (main's t1.py amount_span)
    const codeLine = codeCited.words[0].line;
    if (!('drop' in amountCited) && amountCited.words.some((word) => word.line !== codeLine)) {
      drop('otherLine');
      continue;
    }
    if (!('drop' in amountCited) && isRowNumber(document, codeCited.words[0], amountCited.words)) {
      drop('rowNumber');
      continue;
    }
    // #818: a family that knows its lines names them itself, never from the words on the page; #1026:
    // one that doesn't names a line by its code alone
    const description = family.lineName === undefined ? '' : family.lineName(code);
    const fieldName = `${family.fieldPrefix}.line_${code}${description === '' ? '' : `_${description}`}`;
    const before = result.facts.length;
    const raw = typeof line.amount_raw_text === 'string' ? line.amount_raw_text : '';
    keep(fieldName, 'money', raw, amountIds, line.confidence);
    if (result.facts.length === before) continue;
    // #890: a line the family says holds no money is never stored as an amount: the words as printed, held
    const notMoney = family.notMoneyLine?.(code);
    if (notMoney !== undefined) {
      const fact = result.facts[result.facts.length - 1];
      fact.extractedValue = (evidence.get(fact) ?? []).map((word) => word.text.trim()).join(' ');
      fact.holdReason = notMoney;
    }
    const kept = result.facts[result.facts.length - 1];
    // advisor (11-23): an amount printed before its line number is never that line's without a person
    if (sourceKinds !== undefined && !('drop' in amountCited) && amountCited.words[0].boxX < codeCited.words[0].boxX) {
      holdFact(kept, AMOUNT_BEFORE_CODE_HOLD);
      kept.confidence = null;
    }
    // const amount = result.facts[result.facts.length - 1].extractedValue;
    const amount = kept.extractedValue;
    const amounts = seen.get(code) ?? new Set<string>();
    if (amounts.has(amount)) {
      const first = [...lineCodeOf].find(([fact, other]) => other === code && fact.extractedValue === amount)?.[0];
      // #1212 review P1-1 (advisor, 11-23): of one amount read on the main return and on a copy, the
      // main return's is the line's; the copy's stays beside it, named as the copy, never dropped
      const firstKind = first === undefined ? undefined : kindOf(first);
      // if (first !== undefined && firstKind === 'mainReturn' && LINE_COPIES.has(kindOf(kept))) {
      // review r3 P1-1: any page other than the main return repeats its line as a copy, never as the line
      if (first !== undefined && firstKind === 'mainReturn' && kindOf(kept) !== 'mainReturn') {
        copiesBeside.add(kept);
        continue;
      }
      // if (first !== undefined && firstKind !== undefined && LINE_COPIES.has(firstKind) && kindOf(kept) === 'mainReturn') {
      if (first !== undefined && firstKind !== undefined && firstKind !== 'mainReturn' && kindOf(kept) === 'mainReturn') {
        // result.facts[result.facts.indexOf(first)] = kept;
        // evidence.delete(first);
        lineCodeOf.delete(first);
        lineCodeOf.set(kept, code);
        copiesBeside.add(first);
        continue;
      }
      result.facts.pop();
      drop('duplicate');
      continue;
    }
    if (amounts.size > 0) result.conflictingLines += 1;
    amounts.add(amount);
    seen.set(code, amounts);
    lineCodeOf.set(kept, code);
  }
  // #1212: a line a copy repeats is the main return's, judged by what every page read prints for its
  // code in this year's column, not by which lines the reader cited in this request
  if (sourceKinds !== undefined) {
    // if (!lineSourcesRead.has(readDocument)) lineSourcesRead.set(readDocument, family.lineSources?.(readDocument) ?? { copyName: (name) => `${name}.on_other_page`, otherYear: [] });
    // const sources = lineSourcesRead.get(readDocument) as LineSources;
    const sources = sourcesOf();
    const placeOf = (word: DocumentWord): string => `${word.pageNumber}|${word.boxX}|${word.boxY}|${word.text}`;
    const yearAt = new Map(sources.otherYear.flatMap(({ words, year }) => words.map((word) => [placeOf(word), year] as const)));
    // review P2-1 (advisor, 11-23): a value under another year's column is that year's, whatever its code
    const otherYearOf = (words: readonly DocumentWord[]): number | undefined => (words.length === 0 ? undefined : yearAt.get(placeOf(words[0])));
    const thisYears = (amounts: PrintedAmount[]): PrintedAmount[] => amounts.filter((one) => otherYearOf(one.words) === undefined);
    const mainPages = linesOfKind((kind) => kind === 'mainReturn');
    const copyPages = linesOfKind((kind) => LINE_COPIES.has(kind));
    const copyKindOn = (page: number): CopyKind => {
      const kind = sourceKinds.get(page);
      return kind === undefined || kind === 'mainReturn' ? 'other' : kind;
    };
    const holdLine = (fact: CheckedFact, sentence: string): void => {
      holdFact(fact, sentence);
      fact.confidence = null;
    };
    // review P1-1 (advisor, 11-23): a copy's value never takes the main return's line name, so Approve
    // all never takes it as the line, and a prior year's column is filed under its own year
    const asCopy = (fact: CheckedFact): void => {
      const year = otherYearOf(evidence.get(fact) ?? []);
      if (year !== undefined) fact.column = { kind: 'printed', year };
      fact.fieldName = sources.copyName(fact.fieldName, fact.pageNumber);
    };
    for (const fact of copiesBeside) {
      const year = otherYearOf(evidence.get(fact) ?? []);
      if (year !== undefined) holdLine(fact, otherYearHold(copyKindOn(fact.pageNumber), year));
      asCopy(fact);
    }
    for (const [fact, code] of lineCodeOf) {
      const kind = kindOf(fact);
      const onCopies = thisYears(amountsBesideCode(copyPages, code));
      if (kind === 'mainReturn') {
        // advisor ruling 5: a copy page prints this line in this year's column, none of its amounts the return's
        // if (onCopies.length > 0 && !onCopies.some((one) => sameAmount(one, fact.extractedValue))) holdLine(fact, copyDiffersHold(copyKindOn(onCopies[0].words[0].pageNumber)));
        const differs = onCopies.find(({ words: [word] }) => !onCopies.some((one) => one.words[0].pageNumber === word.pageNumber && sameAmount(one, fact.extractedValue)));
        if (differs !== undefined) holdLine(fact, copyDiffersHold(copyKindOn(differs.words[0].pageNumber)));
        continue;
      }
      // if (!LINE_COPIES.has(kind)) continue;
      const year = otherYearOf(evidence.get(fact) ?? []);
      if (year !== undefined) {
        holdLine(fact, otherYearHold(kind, year));
        asCopy(fact);
        continue;
      }
      const onReturn = amountsBesideCode(mainPages, code);
      // review r3 P1-1: a worksheet's, schedule's or comparison page's line the main return doesn't print is its own, as before
      // if (!LINE_COPIES.has(kind) && onReturn.length === 0) continue;
      // review r4 P2-1: a comparison page's or worksheet's line the main return prints with an empty box may be
      // another year's under unnamed columns; one the main return never prints (no main page read, or its footer lost) is its own
      // if ((kind === 'schedule' || (!LINE_COPIES.has(kind) && mainPages.length === 0)) && onReturn.length === 0) continue;
      // const printsLine = mainPages.flat(2).some((word) => isCodeWord(word) && word.text.replace(/\D/g, '') === code);
      const printsLine = mainPages.some((lines) => lines.some((line) => line.some((word, at) => isCodeWord(word) && word.text.replace(/\D/g, '') === code && printedAsRow(line, at))));
      if ((kind === 'schedule' || (!LINE_COPIES.has(kind) && !printsLine)) && onReturn.length === 0) continue;
      const same = onReturn.find((one) => sameAmount(one, fact.extractedValue));
      if (same !== undefined) {
        // the main return's own print is the line; the copy's print stays beside it as the copy
        const copy: CheckedFact = { ...fact };
        evidence.set(copy, evidence.get(fact) ?? []);
        asCopy(copy);
        result.facts.splice(result.facts.indexOf(fact) + 1, 0, copy);
        rePoint(fact, same.words);
        rePointedLines.add(fact);
        continue;
      }
      // a copy page that prints the return's amount too agrees with it: its other amount is the page's alone
      const onOwnPage = onCopies.filter((one) => one.words[0].pageNumber === fact.pageNumber);
      if (onReturn.length > 0 && !onReturn.some((one) => onOwnPage.some((copy) => sameAmount(copy, one.value)))) holdLine(fact, copyDiffersHold(kind));
      else holdLine(fact, lineCopyOnlyHold(kind));
      asCopy(fact);
    }
  }

  const rows: NoticeRow[] = [];
  // the rows already in the chain, by name and cited amount words: the model repeating a row (#653)
  const rowsRead = new Set<string>();
  const noticeRows = family.lines === 'noticeRows' && Array.isArray(record.lines) ? record.lines : [];
  const book = family.rowBook;
  // #833: the printed lines a row of the answer reached, kept or held; the book's other printed rows are held after
  const covered = new Set<string>();
  // the rows with no code each printed line carries, kept or held: they hold a code on it, never hide it
  const lineRows = new Map<string, string[]>();
  const onLineOf = (word: DocumentWord, rowName: string) => lineRows.set(coveredKey(document, word), [...(lineRows.get(coveredKey(document, word)) ?? []), rowName]);
  const dropNotes = new Map<string, CheckedFact>();
  // each row's cited amount words, and the rows with no name: a nameless copy of another row's amount
  const amountIdsOf = new Map<NoticeRow, ReadonlySet<string>>();
  const namelessRows: NoticeRow[] = [];
  // #1026: a label off the book is named by its printed place: page, line from the top, and after a
  // number printed before it on that line (another row's amount), how many such: read from the page
  // alone, so the AI's row and the rules' row for one label get one name whatever else either read.
  const pageLinesOf = new Map<number, Map<string, { number: number; words: DocumentWord[] }>>();
  // #1083: a printed line is the words at one height, whatever line ids the OCR gave them
  const onOneLine = (word: DocumentWord, other: DocumentWord): boolean => printedLineKey(document, word) === printedLineKey(document, other);
  const lineOf = (word: DocumentWord): { number: number; words: DocumentWord[] } | undefined => {
    if (!pageLinesOf.has(word.pageNumber)) {
      const lines = pageLines(document.words.filter((one) => one.pageNumber === word.pageNumber).map((one) => ({ ...one, line: printedLineKey(document, one) })));
      pageLinesOf.set(word.pageNumber, new Map(lines.map((line, index) => [line[0].line, { number: index + 1, words: line }])));
    }
    return pageLinesOf.get(word.pageNumber)?.get(printedLineKey(document, word));
  };
  const unlisted = (labelWords: readonly DocumentWord[], anchor: DocumentWord | undefined): string => {
    const line = anchor === undefined ? undefined : lineOf(anchor);
    if (anchor === undefined || line === undefined) return '';
    const left = Math.min(...labelWords.filter((word) => word.pageNumber === anchor.pageNumber && word.line === anchor.line).map((word) => word.boxX), anchor.boxX);
    const place = `${UNKNOWN_LABEL_ROW}p${anchor.pageNumber}_${line.number}`;
    const numbersBefore = line.words.filter((word) => word.boxX < left && /[0-9]/.test(word.text)).length;
    return numbersBefore === 0 ? place : `${place}_${numbersBefore + 1}`;
  };
  for (const item of noticeRows) {
    const row = asRecord(item);
    // one reason per row (CR-2 N2 on #652): the one that cost its value, else its first failed cell
    const cellDrops: DropReason[] = [];
    let valueDrop: DropReason | null = null;
    const cellDrop = (reason: DropReason): null => {
      cellDrops.push(reason);
      return null;
    };
    const countRow = (): void => {
      const reason = valueDrop ?? cellDrops[0];
      if (reason !== undefined) result.dropped[reason] += 1;
    };
    // each cell checked as every value is; one that fails is dropped, the row read on
    const isPrinted = (name: string): boolean => {
      const cell = asRecord(row[name]);
      return (typeof cell.raw_text === 'string' && cell.raw_text.trim() !== '') || asStrings(cell.word_ids).length > 0;
    };
    const readCell = (name: string): { raw: string; words: DocumentWord[] } | null => {
      if (!isPrinted(name)) return null;
      const cell = asRecord(row[name]);
      const raw = typeof cell.raw_text === 'string' ? cell.raw_text : '';
      const cited = citedWords(document, asStrings(cell.word_ids));
      if ('drop' in cited) return cellDrop(cited.drop);
      if (!readsAs(cited.words, raw)) return cellDrop('evidenceMismatch');
      if (holdsSin(raw)) return cellDrop('sinShown');
      return { raw, words: cited.words };
    };
    const codeCell = readCell('line_code');
    const codeDigits = codeCell?.words.map((word) => word.text.replace(/[^0-9]/g, '')).join('');
    const codeOk = codeCell !== null && /^[0-9]{3,5}$/.test(codeCell.raw.trim()) && codeDigits === codeCell.raw.trim();
    if (codeCell !== null && !codeOk) cellDrop('codeMismatch');
    const descriptionCell = readCell('description');
    // the row's own printed line: its code's, else its label's last word's (main: the words right before the amount)
    const anchor = codeOk ? codeCell.words[0] : descriptionCell?.words[descriptionCell.words.length - 1];
    const label = codeOk || descriptionCell === null ? '' : slug(descriptionCell.words);
    // main's rows have an index; a fact has only its name, so a row with no code is named by its label.
    // #833: a coded row is named by the book (a code off it by its code alone), never by the page's words.
    // #1026: a label is a name only when the book has it exactly; with no book, none
    const code = codeOk ? codeCell.raw.trim() : undefined;
    const listedLabel = label !== '' && book !== undefined && (book.label(label) !== undefined || isOwnName(book, label) || book.printedName?.(label) === true) ? label : '';
    const name =
      code === undefined
        ? label === '' || book === undefined
          ? ''
          : listedLabel === ''
            ? unlisted(descriptionCell?.words ?? [], anchor)
            : `row_${listedLabel}`
        : book === undefined
          ? `line_${code}`
          : rowName(book, code);
    // #1026, ruling B (PM, 11-20): the advisor sees every row by its printed words, beside its value,
    // never in its name. None that could show a SIN: then the book's name for it, else its place
    const sectionCell = readCell('section');
    const sideCell = readCell('cr_dr');
    const section = sectionCell === null ? null : evidenceForm(sectionCell.raw);
    const side =
      sideCell !== null ? (printedSideOf(sideCell.raw) ?? readText(sideCell.raw)?.toUpperCase() ?? null) : isPrinted('cr_dr') ? UNREAD_SIDE : null;
    const printedSide: PrintedSide | undefined = side === 'CR' || side === 'DR' ? side : undefined;
    // #1089: a side whose cited print reads as neither CR nor DR leaves owed or credit unsure: its
    // row is held. A cell failing its check stays in the balance chain with either sign (#653)
    const sideUnread = sideCell !== null && printedSide === undefined;
    const printedLabel = (descriptionCell?.words ?? []).map((word) => word.text).join(' ').replace(/\s*:$/, '');
    const wordsShown = printedLabel === '' || holdsSin(printedLabel) || holdsNineDigits(printedLabel) ? (book?.shownName?.(name) ?? placeName(name)) : printedLabel;
    // #1087: the book may name a row by its side, so a refund line marked DR never reads as a refund
    const shownName = printedSide === undefined ? wordsShown : (book?.sideName?.(name, printedSide, wordsShown ?? '') ?? wordsShown);
    const shownLabel = { ...(shownName === undefined ? {} : { fieldLabel: shownName }), ...(printedSide === undefined ? {} : { printedSide }) };
    // a row with no name is no fact, but it stays in the balance checks (ruling 68), with its amount when
    // that matches its words on one line (the team’s ruling (a), 11-13): the sums run, and still hold if they disagree
    if (anchor === undefined || name === '') {
      valueDrop = 'unnamedRow';
      countRow();
      const nameless: NoticeRow = { code: null, section, side, ...amountOnOneLine(asRecord(row.amount)), fact: null };
      rows.push(nameless);
      namelessRows.push(nameless);
      amountIdsOf.set(nameless, new Set(asStrings(asRecord(row.amount).word_ids)));
      continue;
    }
    const amountCell = asRecord(row.amount);
    const amountIds = asStrings(amountCell.word_ids);
    const fieldName = `${family.fieldPrefix}.${name}`;
    const rowKey = `${fieldName}\u0000${[...new Set(amountIds)].sort().join(' ')}`;
    if (amountIds.length > 0 && rowsRead.has(rowKey)) {
      valueDrop = 'duplicate';
      countRow();
      continue;
    }
    rowsRead.add(rowKey);
    const amountCited = citedWords(document, amountIds);
    // CR-1 N1 on #648: an amount from another page or line is dropped, but its row stays in the
    // balance checks with no amount; main's _rows keeps every row, whatever its cells' checks said
    const amountDrop = ((): DropReason | null => {
      if ('drop' in amountCited) return null;
      if (amountCited.words.some((word) => word.pageNumber !== anchor.pageNumber)) return 'twoPages';
      if (amountCited.words.some((word) => !onOneLine(word, anchor))) return 'otherLine';
      return null;
    })();
    const amountRaw = typeof amountCell.raw_text === 'string' ? amountCell.raw_text : '';
    const valueLost = (reason: DropReason): undefined => {
      valueDrop = reason;
      return undefined;
    };
    let fact =
      amountDrop !== null
        ? (valueLost(amountDrop) ?? null)
        : (keep(fieldName, 'money', amountRaw, amountIds, row.confidence, undefined, valueLost) ?? null);
    if (book !== undefined) {
      // #833: a row with an amount a check dropped is held, empty, on its own line: never only counted.
      // The note is no row's fact, so no balance check reads it. With no amount given, the line decides.
      if (fact === null && valueDrop !== null && (amountRaw.trim() !== '' || amountIds.length > 0)) {
        // #1035: the note covers the cited amount words on the row's own line too, so the amounts
        // counter finds them held, never as the form's text
        const onLine = 'drop' in amountCited ? [] : amountCited.words.filter((word) => onOneLine(word, anchor));
        if (!dropNotes.has(fieldName)) dropNotes.set(fieldName, { ...heldRow(fieldName, [anchor, ...onLine], rowDropHold(valueDrop)), ...shownLabel });
        if (code === undefined) onLineOf(anchor, fieldName);
        else covered.add(coveredKey(document, anchor, code));
      }
      if (fact !== null) {
        Object.assign(fact, shownLabel);
        for (const word of [anchor, ...(evidence.get(fact) ?? [])]) {
          if (code === undefined) onLineOf(word, fieldName);
          else covered.add(coveredKey(document, word, code));
        }
        for (const word of evidence.get(fact) ?? []) covered.add(citedKey(word));
        if (code !== undefined && !book.codes.has(code)) holdFact(fact, OFF_BOOK_HOLD);
        if (sideUnread) holdFact(fact, SIDE_UNREAD_HOLD);
        // the answer's letter is taken without its words: a wrong one only holds a row for a look
        const letter = asRecord(row.item).raw_text;
        if (code === undefined && typeof letter === 'string' && /^\(?[a-z]\)?\.?$/i.test(letter.trim())) {
          if (descriptionCell === null || !lettersOnly(book, descriptionCell.words, lineOf(anchor)?.words ?? [], amountIds)) holdFact(fact, LETTERED_ROW_HOLD);
        } else if (code === undefined && book.label(name.slice('row_'.length)) === false) holdFact(fact, UNCONFIRMED_ROW_HOLD);
        // why the rules held a row they read; an answer from the AI can't carry this key (its schema)
        // #1026 (PM): a row named by its place, its label in words the book doesn't print, is held
        // whoever read it: the AI's as the rules' are
        if (code === undefined && (row.rule_hold === 'unknownLabel' || listedLabel === '')) holdFact(fact, UNKNOWN_LABEL_HOLD);
        if (code === undefined && row.rule_hold === 'bareNumber') holdFact(fact, BARE_NUMBER_HOLD);
        // #971: a confirmed label that ends in a year files its amount under that year
        const printedYear = code === undefined && descriptionCell !== null && book.label(label) === true ? labelYear(descriptionCell.words) : undefined;
        // two years in one label: held for its label, as it was before the wording was confirmed
        if (printedYear === 'several') holdFact(fact, UNKNOWN_LABEL_HOLD);
        else if (printedYear !== undefined) fact.column = { kind: 'printed', year: printedYear };
      }
    }
    const amount = fact?.extractedValue;
    if (fact !== null && amount !== undefined) {
      const amounts = seen.get(fieldName) ?? new Set<string>();
      if (amounts.has(amount)) {
        result.facts.pop();
        evidence.delete(fact);
        valueLost('duplicate');
        fact = null;
      } else {
        if (amounts.size > 0) result.conflictingLines += 1;
        amounts.add(amount);
        seen.set(fieldName, amounts);
      }
    }
    countRow();
    const read: NoticeRow = {
      code: codeOk ? codeCell.raw.trim() : null,
      section,
      side,
      amountCents: amount === undefined ? null : toCents(amount),
      ...(fact === null || amount === undefined ? {} : { amountWords: evidence.get(fact) ?? [] }),
      fact,
    };
    rows.push(read);
    amountIdsOf.set(read, new Set(amountIds));
  }
  if (book !== undefined && family.lines === 'noticeRows') {
    // a row the answer also gave with an amount that stood needs no note: the kept value is its outcome
    const keptNames = new Set(rows.flatMap((row) => (row.fact === null ? [] : [row.fact.fieldName])));
    result.facts.push(...[...dropNotes.values()].filter((note) => !keptNames.has(note.fieldName)));
    const answered = new Set([...keptNames, ...dropNotes.keys()]);
    const missed = missedRows(document, { prefix: family.fieldPrefix, book, covered, answered, lineRows });
    result.facts.push(...missed.map(({ fact }) => fact));
    // #852: a row the rules read goes where it is printed, after the last row above it, so a rule-read
    // total credits still starts the balance checks; one held stays as a row with no amount, never left out
    const above = (row: NoticeRow, fact: CheckedFact): boolean => {
      const word = row.amountWords?.[0] ?? row.fact ?? undefined;
      return word !== undefined && (word.pageNumber !== fact.pageNumber ? word.pageNumber < fact.pageNumber : word.boxY < fact.boxY);
    };
    // #841: a row the rules read is checked as a read row is: in the balances and against a second print
    for (const { code, fact, amountWords } of missed) {
      const held = fact.holdReason !== null;
      // no side, so never in the sums: its amount isn't counted there, but a nameless copy of it is a copy
      const ruleRead: NoticeRow = { code, section: null, side: null, amountCents: held ? null : toCents(fact.extractedValue), fact: held ? null : fact };
      const last = rows.map((row) => above(row, fact)).lastIndexOf(true);
      rows.splice(last + 1, 0, ruleRead);
      if (!held) amountIdsOf.set(ruleRead, new Set(amountWords.map((word) => word.id)));
    }
    const kept = rows.flatMap((row) => (row.code === null || row.fact === null ? [] : [row.fact]));
    for (const fact of printedTwice(document, { prefix: family.fieldPrefix, book, covered, kept })) holdFact(fact, ROW_PRINTED_TWICE_HOLD);
  }
  // a nameless amount another row also cites is a copy, not a line of its own: uncounted, it can't
  // stand in for a printed line the answer left out (CR-2's C1 and C2 on #851)
  for (const nameless of namelessRows) {
    const ids = amountIdsOf.get(nameless) ?? new Set<string>();
    const copied = [...amountIdsOf].some(([other, otherIds]) => other !== nameless && [...ids].some((id) => otherIds.has(id)));
    if (copied) {
      nameless.amountCents = null;
      delete nameless.amountWords;
    }
  }

  // main's check_fields keys a row by its place in the answer (enumerate), so one holder's two
  // classes are two parties. Not on main: a row's cells must sit on its name's printed lines.
  const parties = family.lines === 'parties' && Array.isArray(record.parties) ? record.parties : [];
  // a line two different names cite belongs to neither, so a name reaching onto the next holder's
  // line can't carry that holder's cells (CR-1 N2 on #655); one holder's class rows cite one name
  const lineKey = (word: DocumentWord) => `${word.pageNumber}:${word.line}`;
  const claims = new Map<string, Set<string>>();
  for (const item of parties) {
    const ids = [...new Set(asStrings(asRecord(asRecord(item).raw_name).word_ids))].sort();
    for (const word of ids.map((id) => document.byId.get(id))) {
      if (word !== undefined) claims.set(lineKey(word), (claims.get(lineKey(word)) ?? new Set()).add(ids.join(' ')));
    }
  }
  parties.forEach((item, index) => {
    const row = asRecord(item);
    const partyIndex = index + 1;
    const cellOf = (name: string) => {
      const cell = asRecord(row[name]);
      return { raw: typeof cell.raw_text === 'string' ? cell.raw_text : '', ids: asStrings(cell.word_ids) };
    };
    const isBlank = (cell: { raw: string; ids: string[] }) => cell.raw.trim() === '' && cell.ids.length === 0;
    const name = cellOf('raw_name');
    const share = cellOf('share_pct');
    // main's postprocess: "NR" on line 200 is no number
    const number = cellOf('business_number');
    const noNumber = isBlank(number) || number.raw.trim().toUpperCase() === 'NR';
    const shareClass = row.share_class === 'common' || row.share_class === 'preferred' ? row.share_class : '';
    const nameFact = isBlank(name)
      ? undefined
      : keep(`${family.fieldPrefix}.parties.raw_name`, 'text', name.raw, name.ids, row.confidence, partyIndex);
    if (nameFact === undefined) {
      // main's prompt: a row with no name is empty
      if (!isBlank(share) || !noNumber) drop('unnamedRow');
      return;
    }
    const nameWords = evidence.get(nameFact) ?? [];
    const lines = new Set(nameWords.filter((word) => claims.get(lineKey(word))?.size === 1).map((word) => word.line));
    const offRow = (ids: string[]): DropReason | undefined => {
      const cited = citedWords(document, ids);
      if ('drop' in cited) return undefined;
      if (cited.words.some((word) => word.pageNumber !== nameFact.pageNumber)) return 'twoPages';
      return cited.words.some((word) => !lines.has(word.line)) ? 'otherLine' : undefined;
    };

    if (isBlank(share)) {
      result.notPrinted += 1;
      if (shareClass === '') result.notPrinted += 1;
      else drop('unknownWord');
    } else {
      const off = offRow(share.ids);
      const shareFact = off === undefined ? keep(`${family.fieldPrefix}.parties.share_pct`, 'percent', share.raw, share.ids, row.confidence, partyIndex) : drop(off);
      // the class cites its percentage's words (main's prompt); it stands or falls with it
      if (shareFact !== undefined && shareClass === '') result.notPrinted += 1;
      if (shareFact !== undefined && shareClass !== '') {
        const classFact: CheckedFact = { ...shareFact, fieldName: `${family.fieldPrefix}.parties.share_class`, extractedValue: shareClass };
        result.facts.push(classFact);
        evidence.set(classFact, evidence.get(shareFact) ?? []);
      }
    }

    if (noNumber) {
      result.notPrinted += 1;
    } else {
      const off = offRow(number.ids);
      if (off === undefined) keep(`${family.fieldPrefix}.parties.business_number`, 'businessNumber', number.raw, number.ids, row.confidence, partyIndex);
      else drop(off);
    }
  });

  family.rules?.({ facts: result.facts, rows, document, readDocument, citedWordsOf: (fact) => evidence.get(fact) ?? [] });
  // a single field a family rule held ends held in the summary too (#888)
  for (const fact of result.facts) if (result.singles[fact.fieldName] === 'kept' && fact.holdReason !== null) result.singles[fact.fieldName] = 'held';
  // ruling B (PM, 11-20): a single field shows its own name, never its stored one
  const singleLabels = new Map(family.singleFields.flatMap((field) => (field.label === undefined ? [] : [[field.fieldName, field.label] as const])));
  for (const fact of result.facts) {
    const label = singleLabels.get(fact.fieldName);
    if (label !== undefined && fact.fieldLabel === undefined) fact.fieldLabel = label;
  }
  return result;
};

export const droppedCount = (checked: CheckedFacts): number =>
  Object.values(checked.dropped).reduce((total, count) => total + count, 0);
