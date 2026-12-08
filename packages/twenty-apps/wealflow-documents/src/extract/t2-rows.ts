import { formLanguageOf } from '../classify/family-marks.ts';
import type { FactColumn } from '../fact-year/fact-year.ts';
import { BLANK_LINE_SENTENCE, type CheckedFact } from './check-facts.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { holdsNineDigits } from '../sin-gate/nine-digits.ts';
import { type DocumentWord, type DocumentWords, pageLines, type PageWords } from './document-words.ts';
import { formWord } from './form-words.ts';
import { GIFI_CODES, labelWordSet, T2_COLUMN_LINES, T2_LINE_VALUES, T2_RARE_LABEL_WORDS, T2_LINES, T2_TAX_YEAR_END, T2_TAX_YEAR_START, T2_WORDS, t2Line } from './line-codes.ts';
import { commaProof, decimalCommaShown, documentLocale, money, stripChars } from './normalise-money.ts';
import { pythonSplit, pythonStrip } from './python-text.ts';
import { readDate } from './read-values.ts';
import { schedulePages } from './t2-schedule-50.ts';
import { sinSpans } from '../sin-gate/sin-rule.ts';

// main's extract/t2_rows.py at 9fe74ef82 (#522 PRs 3 to 5): a T2's printed lines, on every page
// but Schedule 50's, read with no AI by one rule for every line. Ported here: rules 1 to 9, rule 11
// (split_summaries) and no_schedule_50; never rule 10's ticks (#651). Main's docstring has the rules;
// README, "Reading values", says what differs.
// No line code is written here: the lists (line-codes.ts) are the only place one may be.

export const ROW_FIELD_PREFIX = 't2_schedule_50';
export const NOT_ON_LIST = 'line_not_on_list';
export const PRINTED_TWICE = 'code_printed_twice';
export const AMBIGUOUS_NUMBER = 'ambiguous_number';
export const CONFLICT = 'conflict';
export const PRINTED_NOT_READ = 'printed_not_read';
export const SUMMARY_ONLY = 'summary_only';
// not main's flags: why a value here is held where main leaves a null for a person
export const YEAR_UNKNOWN = 'year_unknown';
export const NAME_READ_TWICE = 'name_read_twice';
export const COLUMNS_NOT_TRUSTED = 'columns_not_trusted';
export const COLUMNS_BEFORE_NOT_TRUSTED = 'columns_before_not_trusted';
export const ENTRY_IS_DATE = 'entry_is_date';
// #1022 and #1023: a number beside a line that the form prints, never the line's amount
export const NUMBER_IS_CODE = 'number_is_line_code';
export const NUMBER_STARTS_WITH_ZERO = 'number_starts_with_zero';
export const NUMBER_IS_LISTED_CODE = 'number_is_listed_code';
export const NUMBER_IS_NEARBY_CODE = 'number_is_nearby_code';
export const NUMBER_IS_COLUMN_CODE = 'number_is_column_code';
export const NUMBER_IS_RATE = 'number_is_rate';
export const NOT_AN_ANSWER = 'number_on_yes_no_line';
export const NUMBER_MAY_BE_NOTE = 'number_may_be_note';
export const ANSWER_NOT_READ = 'yes_no_answer_not_read';
export const GIFI_SCHEDULES: ReadonlySet<string> = new Set(['100', '101', '125']);
export const YEAR_END = `${ROW_FIELD_PREFIX}.tax_year_end`;

export const ROW_HOLDS: Readonly<Record<string, string>> = {
  [NOT_ON_LIST]: 'This line number isn’t on its form’s list, or its page names no form. Check it.',
  [PRINTED_TWICE]: 'This line number is printed twice on its page. Check which amount is the line’s.',
  [AMBIGUOUS_NUMBER]: 'This amount could be read two ways, so it was left empty. Check it.',
  [CONFLICT]: 'This amount isn’t under one year’s column, so its year wasn’t guessed and it was left empty. Check it.',
  [YEAR_UNKNOWN]: 'This amount is in an earlier year’s column, but the return’s tax year end couldn’t be read, so it was left empty. Check it.',
  [NAME_READ_TWICE]: 'A line with this number and name was read on another page too. Check which amount is the line’s.',
  // main's words (fields.ts FLAG_WORDS); the three after it are this app's
  [SUMMARY_ONLY]: 'This amount is only on a summary page, not on a form page. Check it on the page.',
  [COLUMNS_NOT_TRUSTED]: 'This page’s year columns don’t line up, so this amount was given no year. Check its year on the page.',
  [COLUMNS_BEFORE_NOT_TRUSTED]: 'The year columns on this page or the page before it don’t line up, so this amount was given no year. Check its year on the page.',
  [ENTRY_IS_DATE]: 'This checklist line prints a date where its schedule goes, so it was left empty. Check it on the page.',
  [NUMBER_IS_CODE]: 'The number beside this line is printed where this page prints its line numbers, so it wasn’t taken as an amount and was left empty. Check it on the page.',
  [NUMBER_STARTS_WITH_ZERO]: 'The number beside this line starts with a zero, as a line number does and an amount doesn’t, so it was left empty. Check it on the page.',
  [NUMBER_IS_LISTED_CODE]: 'The number beside this line is also a line number this page prints, so it wasn’t taken as an amount and was left empty. Check it on the page.',
  [NUMBER_IS_NEARBY_CODE]: 'The number beside this line is a line number close to this line’s own, so it wasn’t taken as an amount and was left empty. Check it on the page.',
  [NUMBER_IS_COLUMN_CODE]: 'The number beside this line is another column’s line number in the same table heading, so it wasn’t taken as an amount and was left empty. Check it on the page.',
  [NUMBER_IS_RATE]: 'The number beside this line is a rate printed on the form, so it wasn’t taken as an amount and was left empty. Check it on the page.',
  [NOT_AN_ANSWER]: 'This line is a yes or no question, and the number beside it isn’t its answer, so it was left empty. Check the answer on the page.',
  [NUMBER_MAY_BE_NOTE]: 'A small number beside this line may be a note number, not an amount, so no amount was taken. Check the amount on the page.',
  [ANSWER_NOT_READ]: 'This line is a yes or no question, and its answer wasn’t read, so it was left empty. Check the answer on the page.',
};

// rule 9; printed_not_read is main's own words (fields.ts FLAG_WORDS)
export const YEAR_END_HOLDS: Readonly<Record<string, string>> = {
  [CONFLICT]: 'The return’s tax year end and Schedule 50’s disagree, so it was left empty. Check it on the page.',
  [PRINTED_NOT_READ]: 'The date on the form couldn’t be read. Check it on the page.',
};

// t1.py's _EDGE and t1_rows.py's _DESCRIPTION_EDGE
export const EDGE = '.:,;()';
export const DESCRIPTION_EDGE = `${EDGE}-–—−•·*… `;
const SCHEDULES: ReadonlySet<string> = new Set([...[...T2_LINES].map((key) => key.slice(0, key.indexOf(' '))), ...GIFI_SCHEDULES]);
const SCHEDULE_50 = '50';
const CODE = /^\d{3}$/;
const GIFI = /^\d{4}$/;
const YEAR = /^(?:19|20)\d\d$/;
// Python's conditional "(\()?…(?(1)\))" as two alternatives: brackets balanced, nothing trailing
const MONEY = /^(?:\([-−]?\$?\d{1,3}(?:,\d{3})+(?:\.\d{2})?\)|[-−]?\$?\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\([-−]?\$?\d+(?:\.\d{2})?\)|[-−]?\$?\d+(?:\.\d{2})?)$/;
const YMD = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
const DAY = /^\d{1,2}$/;
const TITLE = /^(?:schedule|annexe|sch)$/i;
const JACKET: ReadonlyArray<readonly string[]> = [
  ['corporation', 'income', 'tax', 'return'],
  ['déclaration', 'de', 'revenus', 'des'],
];
const REFERENCE: ReadonlySet<string> = new Set(['line', 'lines', 'ligne', 'lignes', 'section', 'sections', 'subsection', 'subsections', 'article', 'articles']);
const GLUED_TO: ReadonlySet<string> = new Set(['plus', 'minus', 'moins', 'from', 'of', 'and', 'to', 'or', 'de', 'du', 'des', 'et', 'ou', 'à']);
const JOINERS: ReadonlySet<string> = new Set([',', 'and', 'et', 'or', 'ou', 'to', 'à', '&', '+', '-', '−', 'plus', 'minus', 'moins']);
const LIST_ITEM = /^\d{3,4}$/;
const SCHEDULE_WORDS: ReadonlySet<string> = new Set(['schedule', 'schedules', 'annexe', 'annexes', 'sch']);
const OPTION: ReadonlySet<string> = new Set(['yes', 'no', 'oui', 'non']);
// #1046: a financial statement's note reference ("Note 3", or a Note column), never an amount
const NOTE_WORDS: ReadonlySet<string> = new Set(['note', 'notes']);
const NOTE_NUMBER = /^\d{1,2}$/;
const ANSWER: ReadonlySet<string> = new Set(['yes', 'oui']);
const UNUSED_AREA = ['do', 'not', 'use', 'this', 'area'];
const BOX_WIDTHS = 4;
const TICK = 3;
const SCHEDULE_REF = /^(?:\d{1,3}|[A-Z]{1,3}\d{2,5}[A-Z]?)$/;
const DASH = /^[-‒-―−]+$/;
const DATE_SHAPED = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/;
const GROUPED = /^(?:\([-−]?\$?\d{1,3}(?: \d{3})+(?:[.,]\d{2})?\)|[-−]?\$?\d{1,3}(?: \d{3})+(?:[.,]\d{2})?)$/;
const NUMBER_WORD = /^\(?[-−]?\$?\d[\d,.]*\)?$/;
const TITLE_LINES = 6;
const YEAR_BOXES = 4;
const FORM = /\bT2\s*(?:SCH\s*(\d{1,3})\s*[EF]?|[EF])\s*\(\d{2}\)/gi;
// t1_rows.py's _OPERATORS and _CENTS_HALF
const OPERATORS: ReadonlySet<string> = new Set(['+', '-', '–', '−', '=', '×', 'x', '%', '/']);
export const CENTS_HALF = /^\d\d$/;
// the gate's mask (SIN_TOKEN) in a stored word: Twenty's form of main's "mask" key
const MASKED = /\*{3}/;
// rule 8: a column named in words, and its year against the return's, longest first
const COLUMN_NAMES: ReadonlyArray<readonly [readonly string[], number]> = [
  [['current', 'fiscal', 'year'], 0],
  [['previous', 'fiscal', 'year'], -1],
  [['prior', 'fiscal', 'year'], -1],
  [['exercice', 'en', 'cours'], 0],
  [['année', 'en', 'cours'], 0],
  [['current', 'year'], 0],
  [['this', 'year'], 0],
  [['previous', 'year'], -1],
  [['prior', 'year'], -1],
  [['last', 'year'], -1],
  [['exercice', 'courant'], 0],
  [['exercice', 'précédent'], -1],
  [['exercice', 'precedent'], -1],
  [['année', 'courante'], 0],
  [['année', 'précédente'], -1],
];
const COLUMN_YEAR = /^\(?((?:19|20)\d{2})\)?[.,:;]?$/;
const DATE_YEAR = /(?<!\d)((?:19|20)\d{2})(?!\d)/;
// rule 9: a printed date's words, and its shapes ("2 0 2 5 1 2 3 1", "2025 12 31", "20251231")
const DATE_PIECE = /^\d[\d/-]*$/;
const SEPARATED = /^(\d{4})([-/])(\d{2})\2(\d{2})$/;
const DATE_SHAPES: ReadonlySet<string> = new Set(['1,1,1,1,1,1,1,1', '4,2,2', '8']);
const LONGEST_TAX_YEAR_DAYS = 53 * 7;
// t2_schedule_50.tax_year_end's range in main's field dictionary: 2006-01-01 to today
const YEAR_END_LOW = '2006-01-01';
// rule 1: a continuation page's share of its form's words, and its lead over every other form's
const CONTINUATION_SHARE = 0.95;
const CONTINUATION_LEAD = 0.1;
const SUMMARY_WORDS: ReadonlySet<string> = new Set(['summary', 'comparative', 'historical']);
const NAME_WORDS: ReadonlySet<string> = new Set(['inc', 'ltd', 'ltée', 'ltee', 'limited', 'incorporated', 'corp', 'llp', 'lp', 'co', 'enr']);
// rule 11: a notice's most cited words, and its codes as L3's table takes them (main's _ROLES)
const NOTICE_WORDS = 9;
const NOTICE_CODES = [/^schedule:(?:T2|\d{1,3})$/, /^line:\d{3,4}$/, /^year:\d{4}$/, /^form_page:[1-9]\d{0,3}$/];

type Heading = { schedule: string; words: DocumentWord[]; page: number };
type Page = { pageNumber: number; lines: DocumentWord[][] };
type Entry = { kind: 'reference' | 'date'; word: DocumentWord };
// rule 8: a year header's column; its year printed, or the return's plus `offset` (a name in words)
type Column = { x0: number; x1: number; words: DocumentWord[]; year: number | null; offset: number | null };
type Year = { value: number | null; kind: 'primary' | 'comparative'; column: Column | null };
type RowState = 'read' | 'blank' | 'conflict';
// twoSlots: with no columns, a second amount or a dash after the code, so the line prints two years.
// stopAt: where the code's own words end, at the next code or a barrier
// question: a code with no amount or entry, kept only when it is a yes or no line's (#1143): printed
// before "Yes"/"No" words, with a dash for its entry, or alone
type Question = 'options' | 'dash' | 'bare';
type LineFound = { codeAt: number; stopAt: number; amounts: Array<[number, number]>; entry: Entry | null; labelWords: DocumentWord[]; twoSlots: boolean; question?: Question };
type Found = {
  words: DocumentWord[];
  codeAt: number;
  stopAt: number;
  amountWords: DocumentWord[];
  entry: Entry | null;
  labelWords: DocumentWord[];
  year: Year;
  state: RowState;
  twoSlots: boolean;
  unplaced: boolean;
  question?: Question;
};

export type T2Row = {
  schedule: string | null;
  code: string;
  codeWord: DocumentWord;
  description: string | null;
  labelWords: DocumentWord[];
  // main's decimal, as str(Decimal) prints it; null when not read for sure, or on a checklist line
  amount: string | null;
  amountRaw: string;
  amountWords: DocumentWord[];
  // set on a checklist line only (rule 7): its schedule entry as printed, null for a date, and its word
  reference?: string | null;
  entryWords: DocumentWord[];
  flags: string[];
  page: number;
  // rule 8: the year main gives the row and its kind, the column #620 files it under, and main's
  // null reason ('blank': its column prints nothing; 'unreadable': no amount for sure)
  year: { value: number | null; kind: 'primary' | 'comparative' };
  column: FactColumn;
  state: RowState;
  reason: 'blank' | 'unreadable' | null;
  // an amount whose year was read as the return's own because columns didn't line up: on this page,
  // read again with none (ruling 118), or on the page before, whose columns it carries on (ruling 124)
  columnsNotTrusted: 'page' | 'before' | null;
  // #1047: the only number beside the code is another code, so its box is empty: stored blank
  emptyBox?: true;
};

const right = (word: DocumentWord): number => word.boxX + word.boxWidth;
const bottom = (word: DocumentWord): number => word.boxY + word.boxHeight;
const codePoints = (text: string): number => [...text].length;
const hasDigit = (text: string): boolean => /\d/.test(text);
const edgeless = (word: DocumentWord): string => stripChars(word.text, EDGE);
const sameWords = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((text, index) => text === right[index]);

// t1_rows._barrier
export const barrier = (word: DocumentWord, barred: ReadonlySet<string>): boolean => MASKED.test(word.text) || barred.has(word.id);

const byPage = (document: DocumentWords): Page[] =>
  [...new Set(document.words.map((word) => word.pageNumber))]
    .sort((left, right) => left - right)
    .map((pageNumber) => ({ pageNumber, lines: pageLines(document.words.filter((word) => word.pageNumber === pageNumber)) }));

const asPageWords = (document: DocumentWords): PageWords[] =>
  [...new Set(document.words.map((word) => word.pageNumber))].map((pageNumber) => ({
    pageNumber,
    words: document.words
      .filter((word) => word.pageNumber === pageNumber)
      .map(({ text, line, boxX, boxY, boxWidth, boxHeight }) => ({ text, line, boxX, boxY, boxWidth, boxHeight, confidence: null })),
  }));

// _run_ids (rule 6), read as the request prints a page: one line a line, each word "id:text". The
// whole span is barred, its separators' words too, where main bars the digit groups' words.
const runIds = (pages: readonly Page[]): Set<string> => {
  const ids = new Set<string>();
  for (const { lines } of pages) {
    let text = '';
    const places: Array<[number, number, string]> = [];
    for (const words of lines) {
      const parts: string[] = [];
      for (const word of words) {
        const head = `${word.id}:`;
        const start = text.length + parts.reduce((total, part) => total + part.length + 1, 0) + head.length;
        places.push([start, start + word.text.length, word.id]);
        parts.push(head + word.text);
      }
      text += `${parts.join(' ')}\n`;
    }
    for (const span of sinSpans(text)) {
      for (const [from, to, id] of places) if (from < span.end && span.start < to) ids.add(id);
    }
  }
  return ids;
};

// _form (rule 1)
const formOf = (lines: readonly DocumentWord[][], page: number, barred: ReadonlySet<string>): Heading | undefined => {
  for (const words of lines.slice(-TITLE_LINES)) {
    let text = '';
    const places: Array<[number, number, DocumentWord]> = [];
    for (const word of words) {
      if (text !== '') text += ' ';
      places.push([text.length, text.length + word.text.length, word]);
      text += word.text;
    }
    for (const match of text.matchAll(FORM)) {
      const start = match.index;
      const end = start + match[0].length;
      const cited = places.filter(([from, to]) => from < end && start < to).map(([, , word]) => word);
      const number = match[1] !== undefined ? match[1].replace(/^0+/, '') : 'T2';
      if ((number === 'T2' || SCHEDULES.has(number)) && !cited.some((word) => barrier(word, barred))) return { schedule: number, words: cited, page };
    }
  }
  return undefined;
};

// #1044: the foot lines formOf reads, a barred word kept as a mark no form code spans
const footLines = (lines: readonly DocumentWord[][], barred: ReadonlySet<string>): string[] =>
  lines.slice(-TITLE_LINES).map((words) => words.map((word) => (barrier(word, barred) ? '#' : word.text)).join(' '));

// _title (rule 1)
const titleOf = (lines: readonly DocumentWord[][], page: number, barred: ReadonlySet<string>): Heading | undefined => {
  for (const words of lines.slice(0, TITLE_LINES)) {
    const texts = words.map((word) => edgeless(word).toLowerCase());
    for (const [index, text] of texts.entries()) {
      if (words.slice(index, index + 4).some((word) => barrier(word, barred))) continue;
      if (TITLE.test(text) && index + 1 < texts.length) {
        const number = texts[index + 1].replace(/^0+/, '');
        if (SCHEDULES.has(number)) return { schedule: number, words: words.slice(index, index + 2), page };
      }
      for (const phrase of JACKET) {
        if (sameWords(texts.slice(index, index + phrase.length), phrase)) return { schedule: 'T2', words: words.slice(index, index + phrase.length), page };
      }
    }
  }
  return undefined;
};

// main's no_schedule_50: no page is Schedule 50's by the AI's page test nor by its own form number
// or title. Only then are a T2's rows read alone, with no call (fix (c), PM 11-07).
export const noSchedule50 = (document: DocumentWords): boolean => {
  if (schedulePages(asPageWords(document)).length > 0) return false;
  const pages = byPage(document);
  const barred = runIds(pages);
  return pages.every(({ pageNumber, lines }) => (formOf(lines, pageNumber, barred) ?? titleOf(lines, pageNumber, barred))?.schedule !== SCHEDULE_50);
};

// t1.amount_span on [dollars, cents]: the two read as one dollars|cents box
const boxDollars = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>): boolean => {
  if (at + 1 >= words.length || barrier(words[at + 1], barred)) return false;
  const [word, cents] = [words[at], words[at + 1]];
  if (!CENTS_HALF.test(cents.text)) return false;
  if (!hasDigit(word.text) || money(`${word.text} ${cents.text}`, { splitBox: true }) === null) return false;
  const oneCharacter = (right(word) - word.boxX) / Math.max(codePoints(word.text), 1);
  return cents.boxX - right(word) < oneCharacter;
};

// _joined: two number words less than a character apart are groups of one number
const joined = (words: readonly DocumentWord[], first: number, second: number, barred: ReadonlySet<string>): boolean => {
  if (first < 0 || second >= words.length || [first, second].some((at) => barrier(words[at], barred))) return false;
  if (![first, second].every((at) => NUMBER_WORD.test(pythonStrip(words[at].text)))) return false;
  const oneCharacter = (right(words[first]) - words[first].boxX) / Math.max(codePoints(words[first].text), 1);
  return words[second].boxX - right(words[first]) < oneCharacter;
};

// _glued_reference: "plusline", "(lines", "1line", never "deadline"
const gluedReference = (text: string): boolean =>
  [...REFERENCE].some((word) => {
    const head = text.slice(0, Math.max(text.length - word.length, 0));
    const points = [...head];
    const last = points[points.length - 1];
    return text.endsWith(word) && last !== undefined && (GLUED_TO.has(head) || !/\p{L}/u.test(last));
  });

// _referenced (rule 2)
const referenced = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>): boolean => {
  let index = at - 1;
  while (index >= 0 && !barrier(words[index], barred)) {
    let raw = words[index].text;
    const text = stripChars(raw, EDGE).toLowerCase() || pythonStrip(raw);
    if (REFERENCE.has(text) || gluedReference(text)) return true;
    if (JOINERS.has(text)) {
      index -= 1;
      if (index < 0 || barrier(words[index], barred)) return false;
      raw = words[index].text;
    } else if (!stripChars(raw, ' \t\n\r\f\v', 'right').endsWith(',')) return false;
    if (!LIST_ITEM.test(stripChars(raw, EDGE))) return false;
    index -= 1;
  }
  return false;
};

// _is_code (rule 2)
const isCode = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>, gifi: boolean): boolean => {
  const text = edgeless(words[at]);
  if (barrier(words[at], barred) || !(gifi ? GIFI : CODE).test(text)) return false;
  if (joined(words, at - 1, at, barred) || joined(words, at, at + 1, barred)) return false;
  if (at > 0 && SCHEDULE_WORDS.has(edgeless(words[at - 1]).toLowerCase())) return false;
  if (referenced(words, at, barred)) return false;
  if (at + 1 < words.length && pythonStrip(words[at + 1].text).startsWith('%')) return false;
  const years = words.filter((word) => YEAR.test(edgeless(word))).length;
  if (years >= 2 && YEAR.test(text)) return false;
  return !boxDollars(words, at, barred);
};

// _unused_area (rule 2): CRA's "Do not use this area" box, on its line and the next
export const unusedArea = (lines: readonly DocumentWord[][]): Set<string> => {
  const ids = new Set<string>();
  for (const [lineIndex, words] of lines.entries()) {
    const texts = words.map((word) => edgeless(word).toLowerCase());
    for (let index = 0; index + UNUSED_AREA.length <= texts.length; index += 1) {
      if (!sameWords(texts.slice(index, index + UNUSED_AREA.length), UNUSED_AREA)) continue;
      const left = words[index].boxX;
      const end = right(words[index + UNUSED_AREA.length - 1]);
      const middle = (left + end) / 2;
      const reach = BOX_WIDTHS * (end - left);
      for (const near of lines.slice(lineIndex, lineIndex + 2)) {
        for (const word of near) if (hasDigit(word.text) && Math.abs((word.boxX + right(word)) / 2 - middle) <= reach) ids.add(word.id);
      }
    }
  }
  return ids;
};

// _boxed_year: a date printed one digit a box (rules 3 and 9)
const boxedYear = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>): boolean => {
  const four = words.slice(at, at + YEAR_BOXES);
  const texts = four.map((word) => pythonStrip(word.text));
  return four.length === YEAR_BOXES && !four.some((word) => barrier(word, barred)) && texts.every((text) => /^\d$/.test(text)) && YEAR.test(texts.join(''));
};

// #1046: the x spans of the words a page prints as a Note column's title, or null when it prints none
type NoteColumns = ReadonlyArray<readonly [number, number]> | null;

// a column header's own words beside a Note title: a year, a year's name, or "Amount"
const COLUMN_TITLE_WORDS: ReadonlySet<string> = new Set([...COLUMN_NAMES.flatMap(([phrase]) => phrase), 'amount', 'amounts', 'montant', 'montants']);

const columnTitle = (word: DocumentWord | undefined): boolean =>
  word !== undefined && (COLUMN_YEAR.test(pythonStrip(word.text)) || COLUMN_TITLE_WORDS.has(edgeless(word).toLowerCase()));

// a Note column's title: "Note" with no number after it, beside another column's title on a line
// printing no code or amount (CR-1 on #1069). Prose ("Refer to Note", "See Note", "NOTE A"), "Notes
// to the financial statements" and a footnote's "Note:" name no column.
const noteColumns = (lines: readonly DocumentWord[][], barred: ReadonlySet<string>): NoteColumns => {
  const titles = lines.flatMap((words) => {
    if (words.some((word) => barrier(word, barred) || (/\d{3}/.test(word.text) && !YEAR.test(edgeless(word))))) return [];
    return words.filter((word, index) => {
      if (!NOTE_WORDS.has(edgeless(word).toLowerCase()) || pythonStrip(word.text).endsWith(':')) return false;
      const after = index + 1 < words.length ? edgeless(words[index + 1]) : '';
      if (NOTE_NUMBER.test(after) || /^\p{Ll}/u.test(after)) return false;
      return columnTitle(words[index - 1]) || columnTitle(words[index + 1]);
    });
  });
  return titles.length === 0 ? null : titles.map((word) => [word.boxX, right(word)] as const);
};

// #1046: what tells a note reference on a line: the page's Note titles, the line's code, its year columns
type NoteContext = { titles: NoteColumns; codeAt: number; columns: readonly Column[] };
// title: under a Note column's title; word: "Note" right after the code, then the number; label: "Note"
// ending a label printed after its code, maybe the label's own word, so the number is held, never skipped
type NoteSign = 'title' | 'word' | 'label';

// #1046: a small whole number that may be a note reference; a year column's cell is never one (CR-1).
// Under a title it ends at most one title's width left of the title's end.
const noteSign = (words: readonly DocumentWord[], at: number, context: NoteContext | null): NoteSign | undefined => {
  const word = words[at];
  if (context === null || !NOTE_NUMBER.test(edgeless(word)) || over([word], context.columns).length > 0) return undefined;
  const middle = (word.boxX + right(word)) / 2;
  if (context.titles !== null && context.titles.some(([x0, x1]) => x0 - (x1 - x0) <= middle && middle <= x1)) return 'title';
  if (at === 0 || !NOTE_WORDS.has(edgeless(words[at - 1]).toLowerCase())) return undefined;
  return context.codeAt > 0 && at - 2 === context.codeAt ? 'word' : 'label';
};

// #1046: a note reference with an amount after it is skipped, never an amount or its first group;
// one with no amount after it is taken, then held
const noteNumber = (words: readonly DocumentWord[], at: number, end: number, barred: ReadonlySet<string>, context: NoteContext | null): boolean => {
  const sign = noteSign(words, at, context);
  return (sign === 'title' || sign === 'word') && amountAt(words, at + 1, end, barred, context) !== undefined;
};

// _amount_at (rule 3): the code's amount, words [start, end), or undefined for no row
const amountAt = (words: readonly DocumentWord[], start: number, end: number, barred: ReadonlySet<string>, notes: NoteContext | null = null): [number, number] | undefined => {
  for (let index = start; index < end; index += 1) {
    const text = pythonStrip(words[index].text);
    const next = index + 1 < words.length ? pythonStrip(words[index + 1].text) : '';
    if (OPTION.has(stripChars(text.toLowerCase(), EDGE))) return undefined;
    if (!hasDigit(text)) continue;
    if (noteNumber(words, index, end, barred, notes)) continue;
    if (index > 0 && SCHEDULE_WORDS.has(edgeless(words[index - 1]).toLowerCase())) continue;
    if (YMD.test(text) || (YEAR.test(text) && DAY.test(stripChars(next, EDGE)))) return undefined;
    if (boxedYear(words, index, barred)) return undefined;
    let after = index + 1;
    while (after < end && joined(words, after - 1, after, barred)) after += 1;
    const following = after < words.length ? pythonStrip(words[after].text) : '';
    if ((after === index + 1 && !MONEY.test(text)) || following.startsWith('%')) return undefined;
    return [index, after];
  }
  return undefined;
};

// _answer_header (rule 7): "Yes"/"Oui" ending its line, or before "Schedule" only; no "No"/"Non"
const answerHeader = (words: readonly DocumentWord[], barred: ReadonlySet<string>): DocumentWord | undefined => {
  const texts = words.map((word) => edgeless(word).toLowerCase());
  let end = texts.length;
  while (end > 0 && SCHEDULE_WORDS.has(texts[end - 1])) end -= 1;
  if (end === 0 || !ANSWER.has(texts[end - 1]) || barrier(words[end - 1], barred)) return undefined;
  return texts.some((text) => OPTION.has(text) && !ANSWER.has(text)) ? undefined : words[end - 1];
};

// _reference_at (rule 7): the checklist entry after the code, 'blank' for a dash, or undefined
const referenceAt = (words: readonly DocumentWord[], at: number, end: number, answers: readonly DocumentWord[]): Entry | 'blank' | undefined => {
  let entryAt = -1;
  for (let index = at + 1; index < end; index += 1) {
    if (hasDigit(words[index].text) || DASH.test(pythonStrip(words[index].text))) {
      entryAt = index;
      break;
    }
  }
  if (entryAt < 0 || words.slice(at + 1, entryAt).some((word) => codePoints(pythonStrip(word.text)) > TICK)) return undefined;
  const [code, entry] = [words[at], words[entryAt]];
  const headed = answers.some((answer) => bottom(answer) <= code.boxY && right(code) < (answer.boxX + right(answer)) / 2 && (answer.boxX + right(answer)) / 2 < entry.boxX);
  if (!headed) return undefined;
  const text = pythonStrip(entry.text);
  const next = entryAt + 1 < words.length ? pythonStrip(words[entryAt + 1].text) : '';
  if (DASH.test(text)) return 'blank';
  if (DATE_SHAPED.test(text) || YMD.test(text)) return { kind: 'date', word: entry };
  if (SCHEDULE_REF.test(text) && !next.startsWith('%')) return { kind: 'reference', word: entry };
  return undefined;
};

// t1_rows._stops_label, _before_aside, _past_unopened and _continues (rule 4)
export const stopsLabel = (word: DocumentWord, barred: ReadonlySet<string>): boolean => {
  const text = pythonStrip(word.text);
  return barrier(word, barred) || hasDigit(text) || OPERATORS.has(text);
};

export const beforeAside = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>): number | undefined => {
  let index = at - 1;
  while (index >= 0 && !barrier(words[index], barred) && stripChars(words[index].text, DESCRIPTION_EDGE) === '') index -= 1;
  if (index < 0 || !stripChars(words[index].text, '.,;: ', 'right').endsWith(')')) return undefined;
  let depth = 0;
  for (let back = index; back >= 0; back -= 1) {
    if (barrier(words[back], barred)) return undefined;
    for (const character of [...words[back].text].reverse()) {
      depth += character === ')' ? 1 : character === '(' ? -1 : 0;
      if (depth === 0 && character === '(') return back;
    }
  }
  return undefined;
};

export const pastUnopened = (words: readonly DocumentWord[]): number => {
  let first = 0;
  let depth = 0;
  for (const [index, word] of words.entries()) {
    for (const character of index === first ? stripChars(word.text, DESCRIPTION_EDGE, 'left') : word.text) {
      depth += character === '(' ? 1 : character === ')' ? -1 : 0;
      if (depth < 0) {
        first = index + 1;
        depth = 0;
        break;
      }
    }
  }
  return first;
};

export const continues = (words: readonly DocumentWord[]): boolean => {
  const text = stripChars(words.map((word) => word.text).join(' '), DESCRIPTION_EDGE);
  return text === '' || /^\p{Ll}/u.test(text);
};

// the indices of a line's codes; a word over a year column is never one (rule 8)
const lineCodes = (words: readonly DocumentWord[], barred: ReadonlySet<string>, gifi: boolean, columns: readonly Column[]): number[] =>
  words.map((_, index) => index).filter((index) => isCode(words, index, barred, gifi) && over([words[index]], columns).length === 0);

// #1022 (CR-1): a code that marks where this page prints its codes: on a line with words, its first
// number, or a listed code after words (a second code column). A number alone or before other numbers
// may be an amount carried down or a table's first cell, so it marks nothing.
const rowStart = (words: readonly DocumentWord[], at: number, schedule: string | null): boolean => {
  const lettered = (word: DocumentWord): boolean => /\p{L}/u.test(word.text);
  if (!words.some(lettered)) return false;
  if (words.findIndex((word) => hasDigit(word.text)) === at) return true;
  return words.slice(0, at).some(lettered) && onList(schedule, edgeless(words[at]));
};

// #1022 (CR-1): a code column is two or more row codes lined up, none on the right edge of an amount
// that can't be a code. A total or a "see 450" prints one number inside the amount column.
const codeColumn = (markers: readonly DocumentWord[], amounts: readonly DocumentWord[]): DocumentWord[] => {
  const width = (word: DocumentWord): number => word.boxWidth / Math.max(codePoints(word.text), 1);
  const apart = markers.filter((marker) => !amounts.some((amount) => Math.abs(right(amount) - right(marker)) <= width(marker)));
  return apart.filter((marker) => apart.some((other) => other !== marker && Math.abs(other.boxX - marker.boxX) <= width(marker)));
};

// _line_rows (rules 3, 7 and 8): each code with its amounts' words, left to right, or its checklist
// entry, read from the right. Under a year header every amount after the code is kept, each for its
// column, and a word over a column is never a code; otherwise only the first amount.
const lineRows = (
  words: DocumentWord[],
  barred: ReadonlySet<string>,
  above: readonly DocumentWord[],
  gifi: boolean,
  answers: readonly DocumentWord[],
  columns: readonly Column[],
  notes: NoteColumns,
): LineFound[] => {
  const found: LineFound[] = [];
  let end = words.length;
  const codes = lineCodes(words, barred, gifi, columns);
  for (const at of [...codes].reverse()) {
    let stopAt = end;
    for (let index = at + 1; index < end; index += 1) {
      if (barrier(words[index], barred)) {
        stopAt = index;
        break;
      }
    }
    const labelOf = (): DocumentWord[] => {
      let stop = at;
      for (let aside = beforeAside(words, stop, barred); aside !== undefined; aside = beforeAside(words, stop, barred)) stop = aside;
      let labelStart = stop;
      while (labelStart > 0 && !stopsLabel(words[labelStart - 1], barred)) labelStart -= 1;
      let label = words.slice(labelStart, stop);
      if (labelStart === 0 && continues(label)) label = [...(above.some((word) => stopsLabel(word, barred)) ? [] : above), ...label];
      return label.slice(pastUnopened(label));
    };
    // a question row sets no end, so every other code on the line reads as before
    const question = (kind: Question) => found.push({ codeAt: at, stopAt, amounts: [], entry: null, labelWords: labelOf(), twoSlots: false, question: kind });
    if (words.slice(at + 1).some((word) => OPTION.has(edgeless(word).toLowerCase()))) {
      question('options');
      continue;
    }
    const entry = referenceAt(words, at, stopAt, answers);
    if (entry === 'blank') {
      question('dash');
      continue;
    }
    const amounts: Array<[number, number]> = [];
    const context: NoteContext = { titles: notes, codeAt: at, columns };
    let start = at + 1;
    for (let got = entry === undefined ? amountAt(words, start, stopAt, barred, context) : undefined; got !== undefined; got = amountAt(words, start, stopAt, barred, context)) {
      amounts.push(got);
      if (columns.length === 0) break;
      start = got[1];
    }
    if (amounts.length === 0 && entry === undefined) {
      question('bare');
      continue;
    }
    // #1046 (CR-1): only a Note column's title proves a skipped number was a note, not last year's amount
    const skippedWord = amounts.length === 1 && words.slice(at + 1, amounts[0][0]).some((_, offset) => noteSign(words, at + 1 + offset, context) === 'word');
    const twoSlots =
      columns.length === 0 &&
      amounts.length === 1 &&
      (skippedWord || amountAt(words, amounts[0][1], stopAt, barred, context) !== undefined || words.slice(at + 1, stopAt).some((word) => DASH.test(pythonStrip(word.text))));
    found.push({ codeAt: at, stopAt, amounts, entry: entry ?? null, labelWords: labelOf(), twoSlots });
    end = at;
  }
  return found.reverse();
};

const columnOf = (words: DocumentWord[], year: number | null, offset: number | null): Column => ({
  x0: Math.min(...words.map((word) => word.boxX)),
  x1: Math.max(...words.map(right)),
  words,
  year,
  offset,
});

// _header (rule 8): the column names ending the line, two or more of different years, or one name in
// words that is the whole line; never on a line with a code before them ("8000 Trade sales 2015 2009")
const header = (words: readonly DocumentWord[], barred: ReadonlySet<string>, gifi: boolean): Column[] | undefined => {
  const texts = words.map((word) => pythonStrip(word.text).toLowerCase());
  const columns: Column[] = [];
  let at = words.length;
  while (at > 0 && !barrier(words[at - 1], barred)) {
    const named = COLUMN_NAMES.find(([phrase]) => sameWords(texts.slice(Math.max(at - phrase.length, 0), at), phrase));
    if (named !== undefined) {
      columns.push(columnOf(words.slice(at - named[0].length, at), null, named[1]));
      at -= named[0].length;
      continue;
    }
    const printed = COLUMN_YEAR.exec(texts[at - 1]);
    const dated = DATE_SHAPED.test(stripChars(texts[at - 1], EDGE)) ? DATE_YEAR.exec(texts[at - 1]) : null;
    const year = printed?.[1] ?? dated?.[1];
    if (year === undefined) break;
    columns.push(columnOf(words.slice(at - 1, at), Number(year), null));
    at -= 1;
  }
  columns.reverse();
  for (let index = 0; index < at; index += 1) if (isCode(words, index, barred, gifi)) return undefined;
  if (new Set(columns.map((column) => `${column.year}|${column.offset}`)).size !== columns.length) return undefined;
  if (columns.length >= 2 || (columns.length === 1 && at === 0 && columns[0].offset !== null)) return columns;
  return undefined;
};

// _continued (rule 1; F1c, the owner 11-08): the page before's form, by its own footer, when this page
// with no form number is its continuation: no year columns, no summary word in its first or last
// lines, and nearly all its words, a name's lines left out, that form's alone. A wrong form would
// remove a hold, so every doubt is no continuation.
const continued = (lines: readonly DocumentWord[][], barred: ReadonlySet<string>, before: Heading | undefined): Heading | undefined => {
  if (before === undefined || before.schedule === SCHEDULE_50 || !T2_WORDS.has(before.schedule)) return undefined;
  const gifi = GIFI_SCHEDULES.has(before.schedule);
  if (lines.some((words) => (header(words, barred, gifi)?.length ?? 0) >= 2)) return undefined;
  const edges = [...lines.slice(0, TITLE_LINES), ...lines.slice(-TITLE_LINES)];
  if (edges.some((words) => words.some((word) => !barrier(word, barred) && SUMMARY_WORDS.has(edgeless(word).toLowerCase())))) return undefined;
  const printed = lines
    .filter((words) => !words.some((word) => NAME_WORDS.has(edgeless(word).toLowerCase())))
    .flatMap((words) => words.filter((word) => !barrier(word, barred)).map((word) => formWord(word.text)))
    .filter((word) => word !== undefined);
  if (printed.length === 0) return undefined;
  let share = 0;
  let lead = 0;
  for (const [schedule, words] of T2_WORDS) {
    const part = printed.filter((word) => words.has(word)).length / printed.length;
    if (schedule === before.schedule) share = part;
    else lead = Math.max(lead, part);
  }
  return share < CONTINUATION_SHARE || share - lead < CONTINUATION_LEAD ? undefined : before;
};

// _over: the columns the words are printed across
const over = (words: readonly DocumentWord[], columns: readonly Column[]): Column[] => {
  if (columns.length === 0) return [];
  const x0 = Math.min(...words.map((word) => word.boxX));
  const x1 = Math.max(...words.map(right));
  return columns.filter((column) => column.x0 < x1 && x0 < column.x1);
};

// _year_of (rule 8): with no return's year a column in words has none, and the latest printed year
// is the return's own column
const yearOf = (column: Column, columns: readonly Column[], own: Year): Year => {
  if (column.year !== null) {
    const printed = columns.map((other) => other.year).filter((year) => year !== null);
    const latest = printed.length === 0 ? null : Math.max(...printed);
    const ownColumn = own.value !== null ? column.year === own.value : column.year === latest;
    return { value: column.year, kind: ownColumn ? 'primary' : 'comparative', column };
  }
  const offset = column.offset ?? 0;
  return { value: own.value === null ? null : own.value + offset, kind: offset === 0 ? 'primary' : 'comparative', column };
};

const UNKNOWN_YEAR: Year = { value: null, kind: 'primary', column: null };

// _place (rule 8): the one column an amount overlaps; CONFLICT over two or between two; none outside all
const place = (span: readonly DocumentWord[], columns: readonly Column[]): Column | typeof CONFLICT | undefined => {
  const across = over(span, columns);
  if (across.length === 1) return across[0];
  if (across.length > 0) return CONFLICT;
  const x0 = Math.min(...span.map((word) => word.boxX));
  const x1 = Math.max(...span.map(right));
  return columns.some((column) => column.x1 <= x0) && columns.some((column) => x1 <= column.x0) ? CONFLICT : undefined;
};

// unplaced: amounts under a header, none in a column, so the first one's year is unknown
type Bound = { amountWords: DocumentWord[]; year: Year; state: RowState; unplaced?: true };

// _bound (rule 8): a code's rows, one a column; two amounts under one column are never guessed
const bound = (
  words: readonly DocumentWord[],
  amounts: ReadonlyArray<[number, number]>,
  entry: Entry | null,
  columns: readonly Column[] | null,
  own: Year,
  headedHere: boolean,
): Bound[] => {
  const spans = amounts.map(([from, to]) => words.slice(from, to));
  if (entry !== null || columns === null || columns.length === 0 || spans.length === 0) return [{ amountWords: spans[0] ?? [], year: own, state: 'read' }];
  const placed = spans.map((span) => place(span, columns));
  // #1047: the page names its columns and no amount fits one, so no year is the return's
  if (placed.every((column) => column === undefined)) return [{ amountWords: spans[0], year: own, state: 'read', unplaced: true }];
  let out: Bound[] = [];
  for (const column of columns) {
    const mine = spans.filter((_, index) => placed[index] === column);
    if (mine.length === 1) out.push({ amountWords: mine[0], year: yearOf(column, columns, own), state: 'read' });
    else if (mine.length > 1) out.push(...mine.map((span): Bound => ({ amountWords: span, year: UNKNOWN_YEAR, state: 'conflict' })));
    else out.push({ amountWords: [], year: yearOf(column, columns, own), state: 'blank' });
  }
  // a page naming only earlier years' columns prints the return's own amounts in an unnamed column
  // left of them: a line with an amount in a named column as well is read as two years, one amount
  // there (the same amount carried out once more is one amount). Only under a header read on the
  // page itself: a carried one leaves the page to be read again, its amounts held
  const firstColumn = Math.min(...columns.map((column) => column.x0));
  const ownSide = headedHere && columns.every((column) => yearOf(column, columns, own).kind === 'comparative') && out.some((row) => row.state === 'read')
    ? spans.filter((span, index) => placed[index] === undefined && Math.max(...span.map(right)) <= firstColumn)
    : [];
  const ownAmount = ownSide.length > 0 && new Set(ownSide.map((span) => span.map((word) => pythonStrip(word.text)).join(' '))).size === 1 ? ownSide[0] : undefined;
  if (ownAmount !== undefined) out.unshift({ amountWords: ownAmount, year: own, state: 'read' });
  const astray = spans
    .filter((span, index) => (placed[index] === undefined || placed[index] === CONFLICT) && (ownAmount === undefined || !ownSide.includes(span)))
    .map((span): Bound => ({ amountWords: span, year: UNKNOWN_YEAR, state: 'conflict' }));
  // an astray amount may be a blank column's
  if (astray.length > 0 || out.some((row) => row.state === 'conflict')) out = out.filter((row) => row.state !== 'blank');
  return [...out, ...astray];
};

// _page (rule 8): a header line names the columns below it and is never a row. Untrusted, a page's
// headers name no column: every line reads as with no header, and the next page carries none.
const readPage = (
  lines: readonly DocumentWord[][],
  headers: ReadonlyMap<number, Column[]>,
  barred: ReadonlySet<string>,
  gifi: boolean,
  answers: readonly DocumentWord[],
  own: Year,
  carried: Column[] | null,
  trusted: boolean,
  notes: NoteColumns,
): { found: Found[]; columns: Column[] | null; codeWords: DocumentWord[] } => {
  let columns = carried;
  let headedHere = false;
  const found: Found[] = [];
  const codeWords: DocumentWord[] = [];
  for (const [index, words] of lines.entries()) {
    const named = headers.get(index);
    if (named !== undefined) {
      columns = trusted ? named : null;
      headedHere = trusted;
      continue;
    }
    codeWords.push(...lineCodes(words, barred, gifi, columns ?? []).map((at) => words[at]));
    for (const row of lineRows(words, barred, index > 0 ? lines[index - 1] : [], gifi, answers, columns ?? [], notes)) {
      for (const { amountWords, year, state, unplaced } of bound(words, row.amounts, row.entry, columns, own, headedHere)) {
        found.push({ words, codeAt: row.codeAt, stopAt: row.stopAt, amountWords, entry: row.entry, labelWords: row.labelWords, year, state, twoSlots: row.twoSlots, unplaced: unplaced === true, ...(row.question === undefined ? {} : { question: row.question }) });
      }
    }
  }
  return { found, columns, codeWords };
};

// The column #620 files a row's year under: a printed year is the row's own, a name in words follows
// the document's year, and a row with no column, or two, has none
const factColumn = ({ year, state }: Pick<Found, 'year' | 'state'>): FactColumn => {
  if (state === 'conflict') return { kind: 'unplaced' };
  if (year.column === null) return { kind: 'own' };
  if (year.column.year !== null) return { kind: 'printed', year: year.column.year };
  return year.column.offset === -1 ? { kind: 'prior' } : { kind: 'own' };
};

// _printed_twice (rule 2): code words of a page's rows whose code another row's word prints too
const printedTwice = (found: readonly Found[]): Set<string> => {
  const byCode = new Map<string, Set<string>>();
  for (const row of found) {
    const word = row.words[row.codeAt];
    byCode.set(edgeless(word), (byCode.get(edgeless(word)) ?? new Set()).add(word.id));
  }
  return new Set([...byCode.values()].filter((ids) => ids.size > 1).flatMap((ids) => [...ids]));
};

// _flag_off_list (rule 5)
const onList = (schedule: string | null, code: string): boolean =>
  schedule !== null && GIFI_SCHEDULES.has(schedule) ? GIFI_CODES.has(code) : schedule !== null && T2_LINES.has(t2Line(schedule, code));

const BARE_CODE = /^\d{3,4}[.:]?$/;
const FRACTION = /^(?:\d+\/\d+|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])%?$/;
const RATE = /^\d{1,3}(?:\.\d+)?$/;
// a hundred per cent, written so no line code is ever written here (the source rule's test)
const HIGHEST_RATE = 10 ** 2;
const TIMES: ReadonlySet<string> = new Set(['×', 'x', 'X', '*', '÷', '@']);
const PER_CENT: ReadonlyArray<readonly string[]> = [['percent'], ['per', 'cent'], ['pour', 'cent'], ['pourcent']];

// a rate the form prints: a hundred or less after "×" or "multiplied by" (a mark before an amount is
// no rate), or any size before a fraction and "%" or before "per cent" ("30 2/3 %", "150 per cent")
const printedRate = (words: readonly DocumentWord[], codeAt: number, from: number, to: number): boolean => {
  const text = (at: number): string => (at > codeAt && at < words.length ? pythonStrip(words[at].text).toLowerCase() : '');
  const number = to - from === 1 ? pythonStrip(words[from].text) : '';
  if (!RATE.test(number)) return false;
  if (TIMES.has(text(from - 1)) || (text(from - 2) === 'multiplied' && text(from - 1) === 'by')) return Number(number) <= HIGHEST_RATE;
  const after = FRACTION.test(text(to)) ? to + 1 : to;
  if (after > to && (text(to).endsWith('%') || text(after).startsWith('%'))) return true;
  return PER_CENT.some((phrase) => phrase.every((word, index) => text(after + index) === word));
};

// #1022 and #1023: why the number found beside a line is the form's own print, never its amount:
// a yes or no line's, a rate, or another row's code: printed in a column of this page's row codes,
// starting with a zero, or a listed code this page prints as a row's code too. The row is held,
// never dropped.
// #1022 (L2's real return): an empty line takes a later code of its series, up to twelve past its own
// and never before it
const NEARBY = 12;
// a series of codes shares its hundreds (210, 211, 215); written so the source rule's test passes
const SERIES = 10 ** 2;

const notMoney = (
  found: Found,
  schedule: string | null,
  barred: ReadonlySet<string>,
  gifi: boolean,
  rowCodes: readonly DocumentWord[],
  takenCodes: readonly DocumentWord[],
  named: boolean,
  notes: NoteColumns,
): string | undefined => {
  const { words, codeAt, stopAt, amountWords, entry, year } = found;
  if (entry !== null || amountWords.length === 0) return undefined;
  if (schedule !== null && T2_LINE_VALUES.get(t2Line(schedule, edgeless(words[codeAt]))) === 'yes-no') return NOT_AN_ANSWER;
  const from = words.indexOf(amountWords[0]);
  if (printedRate(words, codeAt, from, from + amountWords.length)) return NUMBER_IS_RATE;
  // #1046: a note reference taken as the line's amount with no amount after it; a year column's cell
  // is never one, and with an amount after it main's holds stand, value kept
  const noteLike = year.column === null && amountWords.length === 1 && noteSign(words, from, { titles: notes, codeAt, columns: [] }) !== undefined;
  if (noteLike && amountAt(words, from + 1, stopAt, barred) === undefined) return NUMBER_MAY_BE_NOTE;
  // #1046: a form page naming no columns, a small whole number then another amount of its code: which is
  // the amount is not known. A GIFI page holds such a line already, and a page naming columns prints two years
  if (!gifi && !named && year.column === null && amountWords.length === 1 && NOTE_NUMBER.test(edgeless(amountWords[0])) && amountAt(words, from + 1, stopAt, barred) !== undefined) return NUMBER_MAY_BE_NOTE;
  // under a year column a word is an amount's cell, never a code (rule 8)
  if (year.column !== null || amountWords.length !== 1 || !BARE_CODE.test(pythonStrip(amountWords[0].text))) return undefined;
  const [word] = amountWords;
  const number = edgeless(word);
  if (number.startsWith('0')) return NUMBER_STARTS_WITH_ZERO;
  const others = rowCodes.filter((code) => !words.includes(code));
  const oneCharacter = word.boxWidth / Math.max(codePoints(word.text), 1);
  const inCodeColumn = others.some((code) => Math.abs(code.boxX - word.boxX) <= oneCharacter);
  if ((inCodeColumn && isCode(words, from, barred, gifi)) || takenCodes.includes(word)) return NUMBER_IS_CODE;
  // a GIFI line prints its label between its code and its amount, and a four-digit amount there is
  // often a listed code's digits
  if (gifi || !onList(schedule, number)) return undefined;
  if (inCodeColumn || others.some((code) => edgeless(code) === number)) return NUMBER_IS_LISTED_CODE;
  const own = Number(edgeless(words[codeAt]));
  const past = Number(number) - own;
  // return past >= 1 && past <= NEARBY && Math.floor(Number(number) / SERIES) === Math.floor(own / SERIES) ? NUMBER_IS_NEARBY_CODE : undefined;
  if (past >= 1 && past <= NEARBY && Math.floor(Number(number) / SERIES) === Math.floor(own / SERIES)) return NUMBER_IS_NEARBY_CODE;
  // #1151: a table prints its column codes side by side on one heading row and its cells below, so a
  // column code's number that is another column code of its form is a heading, never its cell
  const column = (code: string): boolean => schedule !== null && T2_COLUMN_LINES.has(t2Line(schedule, code));
  return column(edgeless(words[codeAt])) && column(number) ? NUMBER_IS_COLUMN_CODE : undefined;
};

// another row's code after its label: two empty lines on one line of words ("Provision current 101
// Provision deferred 102"). A label starts the line, and the words between share at least two rare
// CRA label words with the line the number names ("Provision", "deferred"); otherwise the number may
// be a real amount, and main's hold stays
const nextRowLabel = (words: readonly DocumentWord[], codeAt: number, from: number, schedule: string | null, barred: ReadonlySet<string>): boolean => {
  if (schedule === null || !isCode(words, from, barred, false)) return false;
  const first = words.findIndex((_, at) => isCode(words, at, barred, false));
  const named = T2_RARE_LABEL_WORDS.get(t2Line(schedule, edgeless(words[from]))) ?? new Set<string>();
  const open = (word: DocumentWord): boolean => !barrier(word, barred);
  const shared = new Set(words.slice(codeAt + 1, from).filter(open).flatMap((word) => [...labelWordSet(word.text)]).filter((part) => named.has(part)));
  return words.slice(0, first).some((word) => open(word) && labelWordSet(word.text).size > 0) && shared.size >= 2;
};

// #1143 (11-21): a yes or no line with no answer read is held, never left out. Its code has its
// own label before it and is no other row's amount or entry, so a number in a sentence makes no line
const keepQuestions = <TPage extends { found: Found[] }>(page: TPage, schedule: string | null): TPage => {
  const taken = new Set(page.found.flatMap((row) => [...row.amountWords, ...(row.entry === null ? [] : [row.entry.word])]).map((word) => word.id));
  const question = (row: Found): boolean =>
    schedule !== null &&
    T2_LINE_VALUES.get(t2Line(schedule, edgeless(row.words[row.codeAt]))) === 'yes-no' &&
    row.labelWords.some((word) => /\p{L}/u.test(word.text)) &&
    !taken.has(row.words[row.codeAt].id);
  return { ...page, found: page.found.filter((row) => row.question === undefined || question(row)) };
};

// every other number on the line is code-shaped too; any amount-shaped or masked word keeps the hold
const onlyCodes = (words: readonly DocumentWord[], codeWord: DocumentWord, taken: readonly DocumentWord[], barred: ReadonlySet<string>): boolean =>
  words.every((word) => word === codeWord || taken.includes(word) || (!barrier(word, barred) && (!hasDigit(word.text) || BARE_CODE.test(pythonStrip(word.text)))));

// main's rows, less rule 10 (#651); rule 11 is splitSummaries. `skip`: ids of words withheld, never
// read; `skipPages`: pages sent to the AI as Schedule 50's, never read here even when this page test
// would miss them; `ownYear`: the return's year (rule 9's, or the model's tax year end), or null.
export const readT2Rows = (
  document: DocumentWords,
  {
    skip = new Set<string>(),
    skipPages = new Set<number>(),
    ownYear = null,
  }: { skip?: ReadonlySet<string>; skipPages?: ReadonlySet<number>; ownYear?: number | null } = {},
): T2Row[] => {
  const pages = byPage(document);
  const barred = new Set([...skip, ...runIds(pages)]);
  const documentTexts = pages.flatMap(({ lines }) => lines.map((words) => words.filter((word) => !barrier(word, barred)).map((word) => word.text)));
  const proof = commaProof(documentTexts);
  const decimalComma = decimalCommaShown(documentTexts);
  const schedule50 = new Set([...skipPages, ...schedulePages(asPageWords(document)).map((page) => page.pageNumber)]);
  const own: Year = { value: ownYear, kind: 'primary', column: null };
  const rows: T2Row[] = [];
  let gifi = false;
  // the page before's columns, for a page that continues its form (rule 8)
  let carried: Column[] | null = null;
  let formBefore: string | undefined;
  // the page before's form by its own footer, for a continuation page (rule 1)
  let ownBefore: Heading | undefined;
  // ruling 124: the page before was read again, or carried such a page's columns
  let untrustedBefore = false;
  let pageBefore: number | undefined;
  for (const { pageNumber, lines } of pages) {
    // ruling 125: a page with no words is a page too, as in main, and no form continues across it;
    // ruling 129: unlike main, its columns and their trust carry across it
    if (pageBefore !== undefined && pageNumber !== pageBefore + 1) ownBefore = undefined;
    pageBefore = pageNumber;
    const ownForm = formOf(lines, pageNumber, barred);
    const title = ownForm === undefined ? titleOf(lines, pageNumber, barred) : undefined;
    if (schedule50.has(pageNumber) || ownForm?.schedule === SCHEDULE_50 || title?.schedule === SCHEDULE_50) {
      gifi = false;
      carried = null;
      formBefore = undefined;
      ownBefore = undefined;
      // untrustedBefore stays: with formBefore cleared, the next page never carries on (ruling 128)
      continue;
    }
    // its own form's, or as its form's continuation page; else none, as a summary
    const schedule = ownForm ?? continued(lines, barred, ownBefore);
    const english = !decimalComma && formLanguageOf(footLines(lines, barred)) === 'en';
    const heading = schedule ?? title;
    if (heading !== undefined) gifi = GIFI_SCHEDULES.has(heading.schedule);
    const answers = lines.map((words) => answerHeader(words, barred)).filter((word) => word !== undefined);
    const headers = new Map<number, Column[]>();
    for (const [index, words] of lines.entries()) {
      const columns = header(words, barred, gifi);
      if (columns !== undefined) headers.set(index, columns);
    }
    const form = schedule?.schedule;
    const carriesOn = headers.size === 0 && form !== undefined && form === formBefore;
    const boxed = new Set([...barred, ...unusedArea(lines)]);
    const notes = noteColumns(lines, boxed);
    const trusted = readPage(lines, headers, boxed, gifi, answers, own, carriesOn ? carried : null, true, notes);
    // an amount off its columns: the page's columns are not to trust (rule 8). Ruling 118: a page is
    // read again only when it had columns, its own or carried, so each amount on it is held
    const again = trusted.found.some(({ state }) => state === 'conflict');
    const read = keepQuestions(again ? readPage(lines, headers, boxed, gifi, answers, own, null, false, notes) : trusted, schedule?.schedule ?? null);
    // ruling 124: a page carrying such a page's columns on carries none, so its amounts are held too
    const inherited: boolean = carriesOn && untrustedBefore;
    const twice = printedTwice(read.found);
    // the page's row codes: every code the reader found, read with an amount or not, less the ones a
    // row took as its amount
    const taken = new Set(read.found.flatMap((row) => row.amountWords.map((word) => word.id)));
    const markers = read.codeWords.filter((word) => {
      const words = lines.find((line) => line.includes(word)) ?? [];
      return !taken.has(word.id) && rowStart(words, words.indexOf(word), schedule?.schedule ?? null);
    });
    const amounts = read.found.flatMap((row) => row.amountWords.slice(-1)).filter((word) => !BARE_CODE.test(pythonStrip(word.text)));
    const rowCodes = codeColumn(markers, amounts);
    // #1022 (L2's real return): the codes rows took as amounts can be the page's code column themselves;
    // each must be a listed code of its own row's series, so listed three-digit amounts lined up are not
    const series = (row: Found): boolean => {
      const [own, taken] = [Number(edgeless(row.words[row.codeAt])), Number(edgeless(row.amountWords[0]))];
      return taken !== own && Math.floor(taken / SERIES) === Math.floor(own / SERIES);
    };
    const takenCodes = gifi
      ? []
      : codeColumn(
          read.found
            .filter((row) => row.entry === null && row.year.column === null && row.amountWords.length === 1)
            .filter((row) => BARE_CODE.test(pythonStrip(row.amountWords[0].text)) && onList(schedule?.schedule ?? null, edgeless(row.amountWords[0])) && series(row))
            .map((row) => row.amountWords[0]),
          amounts,
        );
    // #1044 (CR-1): a year schedule with no columns whose lines print two years: any amount on it,
    // one alone included, may be last year's
    const twoYearPage = gifi && read.found.some((row) => row.twoSlots);
    const named = headers.size > 0 || (carriesOn && carried !== null);
    for (const found of read.found) {
      const { words, codeAt, amountWords, entry, labelWords, year, state, unplaced } = found;
      const codeWord = words[codeAt];
      const code = edgeless(codeWord);
      const amountRaw = amountWords.map((word) => pythonStrip(word.text)).join(' ');
      const certain = amountWords.length === 1 || GROUPED.test(amountRaw);
      const parsed = entry === null && certain ? money(amountRaw, { locale: documentLocale(amountRaw, proof || english) }) : null;
      const ambiguous = entry === null && amountWords.length > 0 && parsed === null;
      // main's _row: a blank column, an amount under no one column, or last year's with no year known
      const unknownEarlier = year.kind === 'comparative' && year.value === null;
      const printed = found.question === undefined ? notMoney(found, schedule?.schedule ?? null, boxed, gifi, rowCodes, takenCodes, named, notes) : ANSWER_NOT_READ;
      const amount = state === 'read' && !unknownEarlier && printed === undefined ? parsed : null;
      const reason = state === 'blank' ? 'blank' : ambiguous || state === 'conflict' || unknownEarlier || printed !== undefined ? 'unreadable' : null;
      const columnsNotTrusted = entry !== null ? null : again || unplaced || (twoYearPage && year.column === null) ? 'page' : inherited ? 'before' : null;
      // #1047 (CR-1's P1): blank only when the number is printed as a code on this page; a nearby,
      // listed or zero-led number may be a real amount, so it keeps main's hold, unless a label
      // between shows it starts another row
      const nextRowCode = (printed === NUMBER_IS_LISTED_CODE || printed === NUMBER_IS_NEARBY_CODE) && nextRowLabel(words, codeAt, words.indexOf(amountWords[0]), schedule?.schedule ?? null, boxed);
      const emptyBox = (printed === NUMBER_IS_CODE || nextRowCode) && onList(schedule?.schedule ?? null, code) && !twice.has(codeWord.id) && columnsNotTrusted === null && !unknownEarlier && onlyCodes(words, codeWord, amountWords, boxed);
      const description = stripChars(pythonSplit(labelWords.map((word) => word.text).join(' ')).join(' '), DESCRIPTION_EDGE);
      const flags = [
        ...(onList(schedule?.schedule ?? null, code) ? [] : [NOT_ON_LIST]),
        ...(twice.has(codeWord.id) ? [PRINTED_TWICE] : []),
        ...(ambiguous ? [AMBIGUOUS_NUMBER] : []),
        ...(state === 'conflict' ? [CONFLICT] : []),
        ...(printed === undefined ? [] : [printed]),
      ].sort();
      rows.push({
        schedule: schedule?.schedule ?? null,
        code,
        codeWord,
        description: description === '' ? null : description,
        labelWords,
        amount,
        amountRaw,
        amountWords,
        ...(entry === null ? {} : { reference: entry.kind === 'date' ? null : pythonStrip(entry.word.text) }),
        entryWords: entry === null ? [] : [entry.word],
        flags,
        page: pageNumber,
        year: { value: year.value, kind: year.kind },
        // #1047: an amount whose column wasn't placed gets no year, never the return's
        column: columnsNotTrusted === null ? factColumn(found) : { kind: 'unplaced' },
        state,
        reason,
        columnsNotTrusted,
        ...(emptyBox ? { emptyBox } : {}),
      });
    }
    carried = read.columns;
    formBefore = form;
    ownBefore = ownForm;
    untrustedBefore = again || inherited;
  }
  return rows;
};

// rule 9: a date printed after a line code, null when it reads as none
type Printed = { value: string | null; words: DocumentWord[]; page: number };

// _date_after: year, month, day in one of four shapes; the run ends at a word that is no date's,
// the next code or a masked or withheld word. A month or day first is never guessed.
const dateAfter = (words: readonly DocumentWord[], at: number, barred: ReadonlySet<string>, page: number): Printed => {
  const run: DocumentWord[] = [];
  for (const word of words.slice(at + 1)) {
    const text = pythonStrip(word.text);
    if (barrier(word, barred) || !DATE_PIECE.test(text) || CODE.test(text)) break;
    run.push(word);
  }
  const texts = run.map((word) => pythonStrip(word.text));
  const digits = texts.join('');
  const separated = texts.length === 1 ? SEPARATED.exec(texts[0]) : null;
  const parts = /^\d+$/.test(digits) && DATE_SHAPES.has(texts.map((text) => text.length).join(','))
    ? [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6)]
    : separated !== null
      ? [separated[1], separated[3], separated[4]]
      : undefined;
  // readDate keeps a calendar date only ("20251331" and 29 February of a common year are none)
  return { value: parts === undefined ? null : (readDate(parts.join('-')) ?? null), words: run, page };
};

// _printed: each date after `line`'s code on a page whose own form number is `line`'s form
const printedDates = (pages: readonly Page[], barred: ReadonlySet<string>, [form, code]: readonly [string, string]): Printed[] =>
  pages.flatMap(({ pageNumber, lines }) =>
    formOf(lines, pageNumber, barred)?.schedule !== form
      ? []
      : lines.flatMap((words) =>
          words.flatMap((word, index) => (edgeless(word) === code && isCode(words, index, barred, false) ? [dateAfter(words, index, barred, pageNumber)] : [])),
        ),
  );

const dayNumber = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;

// _year_end: undefined when no end line is printed, a date of null when one is and does not read,
// disagrees with another, is out of range, or does not follow its tax year start by 53 weeks at most
const yearEnd = (ends: readonly Printed[], starts: readonly Printed[], today: string): Printed | undefined => {
  if (ends.length === 0) return undefined;
  const [first] = ends;
  const unread: Printed = { ...first, value: null };
  const end = new Set(ends.map(({ value }) => value)).size === 1 ? first.value : null;
  if (end === null || end < YEAR_END_LOW || end > today) return unread;
  for (const start of starts) {
    if (start.value !== null && !(start.value < end && dayNumber(end) - dayNumber(start.value) <= LONGEST_TAX_YEAR_DAYS)) return unread;
  }
  return first;
};

const localDate = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

export type TaxYearEnd = { ownYear: number | null; yearEnd?: CheckedFact };

// _tax_year_end (rule 9): the return's year, and the tax year end to put in place of the model's
// (none: the model's stands). Two dates that differ are no date, never one picked.
export const taxYearEnd = (
  document: DocumentWords,
  { read = [], today = localDate(new Date()), skip = new Set<string>() }: { read?: readonly CheckedFact[]; today?: string; skip?: ReadonlySet<string> } = {},
): TaxYearEnd => {
  const pages = byPage(document);
  const barred = new Set([...skip, ...runIds(pages)]);
  const end = yearEnd(printedDates(pages, barred, T2_TAX_YEAR_END), printedDates(pages, barred, T2_TAX_YEAR_START), today);
  const model = read.find((fact) => fact.fieldName === YEAR_END && fact.partyIndex === undefined && fact.extractedValue !== '');
  const found = model === undefined ? null : DATE_YEAR.exec(model.extractedValue);
  const modelYear = found === null ? null : Number(found[1]);
  if (end === undefined || end.value === null) {
    if (end === undefined || model === undefined) return { ownYear: modelYear };
    // printed and not read: the model's date was never checked against it (the team, 11-06)
    const holds = [model.holdReason, YEAR_END_HOLDS[PRINTED_NOT_READ]].filter((hold) => hold !== null);
    return { ownYear: modelYear, yearEnd: { ...model, holdReason: holds.join(' ') } };
  }
  const fact: CheckedFact = { fieldName: YEAR_END, extractedValue: end.value, pageNumber: end.page, ...boxOf(end.words), confidence: null, holdReason: null };
  if (model !== undefined && model.extractedValue !== end.value) {
    return { ownYear: null, yearEnd: { ...fact, extractedValue: '', holdReason: YEAR_END_HOLDS[CONFLICT] } };
  }
  return { ownYear: Number(end.value.slice(0, 4)), yearEnd: fact };
};

// "-?digits.cents", the form readMoney gives every money value in this app
export const centsForm = (decimal: string): string => {
  const [whole, fraction = ''] = decimal.replace(/^-/, '').split('.');
  const value = `${whole}.${fraction.padEnd(2, '0')}`;
  return decimal.startsWith('-') && /[1-9]/.test(value) ? `-${value}` : value;
};

export const boxOf = (words: readonly DocumentWord[]) => {
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  return { boxX: left, boxY: top, boxWidth: Math.max(...words.map(right)) - left, boxHeight: Math.max(...words.map(bottom)) - top };
};

// Line 300 on Schedule 3: the schedule in the name, since one code is a different line on each
// schedule; none on a page with no form number. #1026: never the label's words, which can name a
// person; they go in fieldLabel.
export const rowFieldName = (row: Pick<T2Row, 'schedule' | 'code'>): string => {
  const form = row.schedule === null ? '' : row.schedule === 'T2' ? 't2_' : `schedule_${row.schedule}_`;
  return `${ROW_FIELD_PREFIX}.${form}line_${row.code}`;
};

export type T2RowFacts = {
  facts: CheckedFact[];
  // rule 9's tax year end, in place of the model's; none: the model's stands
  yearEnd?: CheckedFact;
  rows: number;
  // checklist lines' schedule entries, left out (#1023)
  checklistRows: number;
  // #1047: lines whose box is empty, stored blank
  emptyBoxes: number;
  summaryDuplicates: number;
  blankColumns: number;
  sinShown: number;
  namesReadTwice: number;
};

// One row as a fact: its amount's words, or a checklist line's entry (rule 7, main's _reference_row),
// give page and box, the value is theirs alone, and any flag holds it for a person. Undefined when
// its value, words or label show a SIN: a second wall behind rule 6, dropped and counted.
export const rowFact = (row: T2Row): CheckedFact | undefined => {
  const entry = row.reference !== undefined;
  const value = entry ? (row.reference ?? '') : row.amount === null ? '' : centsForm(row.amount);
  const label = row.labelWords.map((word) => word.text).join(' ');
  if (holdsSin(value) || holdsSin(row.amountRaw) || holdsSin(label)) return undefined;
  if (row.emptyBox === true) {
    return { fieldName: rowFieldName(row), extractedValue: '', extractionState: 'blank', pageNumber: row.page, ...boxOf([row.codeWord]), confidence: null, holdReason: BLANK_LINE_SENTENCE, column: row.column, ...(label === '' || holdsNineDigits(label) ? {} : { fieldLabel: label }) };
  }
  const yearUnknown = row.state === 'read' && row.year.kind === 'comparative' && row.year.value === null;
  const ours = [...(yearUnknown ? [YEAR_UNKNOWN] : []), ...(row.columnsNotTrusted === null ? [] : [row.columnsNotTrusted === 'page' ? COLUMNS_NOT_TRUSTED : COLUMNS_BEFORE_NOT_TRUSTED]), ...(entry && row.reference === null ? [ENTRY_IS_DATE] : [])];
  const holds = [...row.flags, ...ours].map((flag) => ROW_HOLDS[flag]).filter((sentence) => sentence !== undefined);
  return {
    fieldName: entry ? `${rowFieldName(row)}_reference` : rowFieldName(row),
    extractedValue: value,
    pageNumber: row.page,
    ...boxOf(entry ? row.entryWords : row.amountWords.length > 0 ? row.amountWords : [row.codeWord]),
    confidence: null,
    holdReason: holds.length === 0 ? null : holds.join(' '),
    column: row.column,
    ...(label === '' || holdsNineDigits(label) ? {} : { fieldLabel: label }),
  };
};

// #1143 (11-21): a question's entry is printed whether or not Yes is ticked, so its line is held
// empty, boxed on the entry, whose words still pass the SIN wall
const heldQuestion = ({ reference, ...row }: T2Row): T2Row => ({
  ...row,
  amount: null,
  amountRaw: reference ?? row.entryWords.map((word) => pythonStrip(word.text)).join(' '),
  amountWords: row.entryWords,
  entryWords: [],
  flags: [...new Set([...row.flags, NOT_AN_ANSWER])].sort(),
  reason: 'unreadable',
});

// rule 11's key: a row's line code, year and amount to the cent; none with no amount read or no year
const summaryKey = (row: T2Row): string | undefined =>
  row.amount === null || row.year.value === null ? undefined : `${row.code} ${row.year.value} ${centsForm(row.amount)}`;

// main's _notice_roles: a duplicate's codes, or none when one is not the shape L3's table takes
export const summaryCodes = ([code, year]: readonly [string, number], [schedule, formPage]: readonly [string, number]): string[] | undefined => {
  const codes = [`schedule:${schedule}`, `line:${code}`, `year:${year}`, `form_page:${formPage}`];
  return codes.every((text, index) => NOTICE_CODES[index].test(text)) ? codes : undefined;
};

// main's split_summaries (rule 11): a summary row (no schedule) whose code, year and amount to the
// cent a form page prints too is a duplicate. Main makes it a page notice; here it is dropped and
// counted (#651, ruling 62). One a page and codes; any other summary row is held, summary_only.
export const splitSummaries = (rows: readonly T2Row[]): { kept: T2Row[]; duplicates: T2Row[] } => {
  const official = new Map<string, [string, number]>();
  for (const row of rows) {
    const key = summaryKey(row);
    if (row.schedule !== null && key !== undefined && !official.has(key)) official.set(key, [row.schedule, row.page]);
  }
  const kept: T2Row[] = [];
  const duplicates: T2Row[] = [];
  const noticed = new Set<string>();
  for (const row of rows) {
    if (row.schedule !== null) {
      kept.push(row);
      continue;
    }
    // rule 2's code printed twice: which is the line's own is a person's call, never verified
    const key = row.flags.includes(PRINTED_TWICE) ? undefined : summaryKey(row);
    const found = key === undefined ? undefined : official.get(key);
    const codes = found === undefined || row.year.value === null ? undefined : summaryCodes([row.code, row.year.value], found);
    const once = codes !== undefined && !noticed.has(`${row.page} ${codes.join(' ')}`);
    if (once && row.page > 0 && 1 + row.amountWords.length <= NOTICE_WORDS) {
      noticed.add(`${row.page} ${codes.join(' ')}`);
      duplicates.push(row);
      continue;
    }
    kept.push({ ...row, flags: [...new Set([...row.flags, SUMMARY_ONLY])].filter((flag) => flag !== NOT_ON_LIST).sort() });
  }
  return { kept, duplicates };
};

const columnKey = (column: FactColumn | undefined): string => (column?.kind === 'printed' ? `printed ${column.year}` : (column?.kind ?? 'own'));

// The rows as facts, a summary's duplicates dropped. A blank column is none: nothing is printed
// there. `read`: the model's facts, whose tax year end rule 9 combines
// with the return's own.
export const t2RowFacts = (
  document: DocumentWords,
  { skipPages, read = [], today }: { skipPages?: ReadonlySet<number>; read?: readonly CheckedFact[]; today?: string } = {},
): T2RowFacts => {
  const { ownYear, yearEnd } = taxYearEnd(document, { read, today });
  const all = readT2Rows(document, { skipPages, ownYear });
  const { kept: rows, duplicates } = splitSummaries(all);
  const result: T2RowFacts = {
    facts: [],
    ...(yearEnd === undefined ? {} : { yearEnd }),
    rows: all.length,
    checklistRows: 0,
    emptyBoxes: 0,
    summaryDuplicates: duplicates.length,
    blankColumns: 0,
    sinShown: 0,
    namesReadTwice: 0,
  };
  const named = new Set<string>();
  for (const row of rows) {
    // #1023 (PM, 18 Nov): a checklist line's schedule entry is the form's own print, never a fact;
    // #1143: a question's line is held on it all the same, counted as before
    if (row.reference !== undefined) {
      result.checklistRows += 1;
      if (T2_LINE_VALUES.get(t2Line(row.schedule ?? '', row.code)) !== 'yes-no') continue;
    }
    if (row.state === 'blank') {
      result.blankColumns += 1;
      continue;
    }
    if (row.emptyBox === true) result.emptyBoxes += 1;
    const fact = rowFact(row.reference === undefined ? row : heldQuestion(row));
    if (fact === undefined) {
      result.sinShown += 1;
      continue;
    }
    // one schedule, code and year read twice (pages apart): the second is held (CR-2's N1 on #661)
    const key = `${fact.fieldName} ${columnKey(fact.column)}`;
    if (fact.holdReason === null && named.has(key)) {
      result.namesReadTwice += 1;
      result.facts.push({ ...fact, holdReason: ROW_HOLDS[NAME_READ_TWICE] });
      continue;
    }
    if (fact.holdReason === null) named.add(key);
    result.facts.push(fact);
  }
  return result;
};

export type T2FormPage = { pageNumber: number; schedule: string; lines: DocumentWord[][]; english: boolean };

// Each page of a form, as readT2Rows takes it (rule 1: its own form, or its form's continuation),
// for a reader of a form's own table; with rule 6's barred words and the money language rules give
export const t2FormPages = (
  document: DocumentWords,
  { skipPages = new Set<number>() }: { skipPages?: ReadonlySet<number> } = {},
): { pages: T2FormPage[]; barred: ReadonlySet<string>; proof: boolean } => {
  const pages = byPage(document);
  const barred = runIds(pages);
  const documentTexts = pages.flatMap(({ lines }) => lines.map((words) => words.filter((word) => !barrier(word, barred)).map((word) => word.text)));
  const decimalComma = decimalCommaShown(documentTexts);
  const schedule50 = new Set([...skipPages, ...schedulePages(asPageWords(document)).map((page) => page.pageNumber)]);
  const out: T2FormPage[] = [];
  let ownBefore: Heading | undefined;
  let pageBefore: number | undefined;
  for (const { pageNumber, lines } of pages) {
    if (pageBefore !== undefined && pageNumber !== pageBefore + 1) ownBefore = undefined;
    pageBefore = pageNumber;
    const ownForm = formOf(lines, pageNumber, barred);
    const title = ownForm === undefined ? titleOf(lines, pageNumber, barred) : undefined;
    if (schedule50.has(pageNumber) || ownForm?.schedule === SCHEDULE_50 || title?.schedule === SCHEDULE_50) {
      ownBefore = undefined;
      continue;
    }
    const schedule = ownForm ?? continued(lines, barred, ownBefore);
    if (schedule !== undefined) out.push({ pageNumber, schedule: schedule.schedule, lines, english: !decimalComma && formLanguageOf(footLines(lines, barred)) === 'en' });
    ownBefore = ownForm;
  }
  return { pages: out, barred, proof: commaProof(documentTexts) };
};
