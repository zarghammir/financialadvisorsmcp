import { holdsSin } from '../sin-gate/holds-sin.ts';
import { holdsNineDigits } from '../sin-gate/nine-digits.ts';
import { type CheckedFact, type DropReason, gluedSide, printedSideOf, SIDE_WORD, slug } from './check-facts.ts';
import NOA_BOOK_FILE from './codes/noa-rows.json' with { type: 'json' };
import type { DocumentWord, DocumentWords } from './document-words.ts';
import { T1_CODES, t1LineSlug } from './line-codes.ts';
import { csvRows } from './python-text.ts';
import { fold, readMoney, readNoticeKind } from './read-values.ts';
import { t1OfficialName } from './t1-line-book.ts';

// #833: every row a notice prints ends as one outcome, and a coded row's meaning
// comes from an official list, never from the words printed near it. Codes and counts only here.

export type RowBook = {
  codes: ReadonlySet<string>;
  name: (code: string) => string;
  // codes every notice prints: one the file shows nowhere is held, never not printed
  alwaysPrinted: ReadonlySet<string>;
  // a row with no code, by its printed label: true when the book's wording is confirmed, undefined off the book
  label: (label: string) => boolean | undefined;
  // a code's own printed names: the T1's and the book's ("refund" for 48400)
  ownNames: (code: string) => readonly string[];
  // #1026: a label off the book that still names its row, matched exactly; it stays off the book
  printedName?: (label: string) => boolean;
  // ruling B (PM, 11-20): a row's name in words, for a row whose printed words are missing or withheld
  shownName?: (rowName: string) => string | undefined;
  // #1087: a row's name when its side changes what it means; undefined keeps its words
  sideName?: (rowName: string, side: 'CR' | 'DR', words: string) => string | undefined;
};

// the team’s NOA row book (codes/README.md), a draft: a corrected book replaces that one file
export const NOA_BOOK_ROWS: readonly Record<string, string>[] = csvRows(NOA_BOOK_FILE.csv);

const BOOK_CODE = /^summary\.([0-9]{5})$/;
// rows about the book itself, and the notice's single fields: never a printed row's label
const NOT_A_ROW_LABEL = /^(notice\.|summary\.other_lines$|rrsp\.lettered_rows$)/;
// the FHSA labels and the RRSP rows the book's notes call unconfirmed are held until a real notice shows them (PM, 11-13)
const UNCONFIRMED_NOTE = /not confirmed|unconfirmed/i;

const bookCode = (row: Record<string, string>): string[] => {
  const code = BOOK_CODE.exec(row.row_id)?.[1];
  return code === undefined ? [] : [code];
};

// #971: the RRSP deduction limit statement's rows and the account's opening row, as a real notice
// prints them, the year after the label left out. Seen on a real notice, so they are confirmed:
// this wins over the book's "not confirmed" note for the same wording.
export const NOA_STATEMENT_LABELS: readonly string[] = [
  'minus employer’s PRPP contributions for',
  'minus allowable RRSP contributions deducted for',
  'your available RRSP contribution room for',
  'equals RRSP deduction limit for',
  'minus prescribed amount for connected persons',
  'equals your unused RRSP deduction room at the end of',
  'plus additional RRSP deduction limit earned in',
  'previous account balance',
  'pension adjustment (PA)',
  'pension adjustment reversal (PAR)',
  'unused RRSP deduction room at the end of',
  'net past service pension adjustment (PSPA)',
];

// #1026 (PM): standard CRA notice wordings the book doesn't carry. Exact matches keep their row's
// name; they stay off the book, so the rules still hold them as unknown labels.
export const NOA_PRINTED_NAMES: readonly string[] = [
  'Account balance',
  'Refund from this assessment',
  'Balance from previous assessment',
  'Unused RRSP contributions',
  'Available contribution room',
];

let bookLabels: ReadonlyMap<string, boolean> | undefined;
let printedNames: ReadonlySet<string> | undefined;

// built on first use: check-facts imports this file, so its slug isn't ready while this one loads.
// "RRSP deduction limit for [next year]" → "rrsp_deduction_limit_for", as the printed row is named.
export const noaBookLabels = (): ReadonlyMap<string, boolean> => {
  if (bookLabels !== undefined) return bookLabels;
  const labels = new Map<string, boolean>();
  for (const row of NOA_BOOK_ROWS) {
    if (BOOK_CODE.test(row.row_id) || NOT_A_ROW_LABEL.test(row.row_id)) continue;
    const label = slug(row.official_name.replace(/\[[^\]]*\]/g, ' ').split(/\s+/).map((text) => ({ text })));
    const confirmed = !row.row_id.startsWith('fhsa.') && !UNCONFIRMED_NOTE.test(row.notes);
    labels.set(label, (labels.get(label) ?? true) && confirmed);
  }
  for (const wording of NOA_STATEMENT_LABELS) labels.set(slug(wording.split(/\s+/).map((text) => ({ text }))), true);
  bookLabels = labels;
  return labels;
};

const codedName = (row: Record<string, string>): string => slug(row.official_name.replace(/^line\s+[0-9]{5}\s*/i, '').split(/\s+/).map((text) => ({ text })));
const namesByCode = new Map<string, readonly string[]>();

const noaOwnNames = (code: string): readonly string[] => {
  const known = namesByCode.get(code);
  if (known !== undefined) return known;
  const own = [t1LineSlug(code), ...NOA_BOOK_ROWS.filter((row) => bookCode(row)[0] === code).map(codedName)].filter((name) => name !== '');
  namesByCode.set(code, own);
  return own;
};

// a row with no code under this code's own name is this code's row, read under its label (its code cell failed)
export const ownsCode = (book: RowBook, code: string, fieldName: string): boolean => {
  const label = /\.row_([a-z_]+)$/.exec(fieldName)?.[1];
  return label !== undefined && book.ownNames(code).includes(label);
};

const asWording = (text: string): string => {
  const words = text.replace(/\[[^\]]*\]/g, ' ').replace(/:\s*$/, '').replace(/\s+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
let wordings: ReadonlyMap<string, string> | undefined;
// a label's words as the CRA prints them: the confirmed wordings over the book's own
const noaWordings = (): ReadonlyMap<string, string> => {
  if (wordings !== undefined) return wordings;
  const found = new Map<string, string>();
  const add = (text: string) => found.set(slug(text.replace(/\[[^\]]*\]/g, ' ').split(/\s+/).map((word) => ({ text: word }))), asWording(text));
  for (const row of NOA_BOOK_ROWS) if (!BOOK_CODE.test(row.row_id) && !NOT_A_ROW_LABEL.test(row.row_id)) add(row.official_name);
  for (const text of [...NOA_STATEMENT_LABELS, ...NOA_PRINTED_NAMES]) add(text);
  wordings = found;
  return found;
};

// a coded row by the T1's name (PM, 11-13, (a)), else the book's; a row with no code by its label's wording
const noaShownName = (rowName: string): string | undefined => {
  const code = /^line_([0-9]{5})/.exec(rowName)?.[1];
  if (code !== undefined) {
    const own = NOA_BOOK_ROWS.find((row) => bookCode(row)[0] === code)?.official_name.replace(/^line\s+[0-9]{5}\s*/i, '');
    return t1OfficialName(code) ?? (own === undefined || own === '' ? undefined : asWording(own));
  }
  const label = /^row_([a-z0-9_]+)$/.exec(rowName)?.[1];
  return label === undefined ? undefined : noaWordings().get(label);
};

// PM, 11-13, (a): any T1 line can show on a notice, and a code has one name, the T1's
export const NOA_ROW_BOOK: RowBook = {
  codes: new Set([...T1_CODES, ...NOA_BOOK_ROWS.flatMap(bookCode)]),
  name: t1LineSlug,
  alwaysPrinted: new Set(NOA_BOOK_ROWS.filter((row) => row.always_printed === 'yes').flatMap(bookCode)),
  label: (label) => noaBookLabels().get(label),
  ownNames: noaOwnNames,
  printedName: (label) => {
    printedNames ??= new Set(NOA_PRINTED_NAMES.map((wording) => slug(wording.split(/\s+/).map((text) => ({ text })))));
    return printedNames.has(label);
  },
  shownName: noaShownName,
  sideName: (rowName, side, words) => noaSideName(rowName, side, words),
};

export const OFF_BOOK_HOLD = 'This line number isn’t on the CRA’s list of lines, so what it means isn’t known. Check it on the page.';
export const ROW_NOT_READ_HOLD = 'This line is printed with an amount the reader didn’t read. Check it on the page.';
export const ROW_OTHER_LINE_HOLD = 'The reader took this line’s amount from another line, so it wasn’t kept. Check it on the page.';
export const ROW_SIN_HOLD = 'This line’s amount read like a SIN, so it wasn’t kept. Check it on the page.';
export const ROW_UNREADABLE_HOLD = 'The reader found this line’s amount but couldn’t read it as a value. Check it on the page.';
export const MISSING_LINE_HOLD = 'Every notice prints this line, but the reader didn’t find it in this file. Check the notice.';
export const LETTERED_ROW_HOLD = 'This is one of the statement’s lettered rows, whose meaning isn’t confirmed yet. Check it on the page.';
// the team’s D1 (11-14): a printed row whose label is off the row book is kept under its own words, held
export const UNKNOWN_LABEL_HOLD = 'This row’s label isn’t one we know. Check it.';
// CR-2's N1 on #880: after a known label, a bare year or five digits may be no amount at all
export const BARE_NUMBER_HOLD = 'This number may be a year or a line number, not an amount. Check it.';
export const UNCONFIRMED_ROW_HOLD = 'This row’s label isn’t confirmed on a real notice yet, so what it means isn’t sure. Check it on the page.';
export const ROW_PRINTED_TWICE_HOLD = 'The notice prints this line again with a different amount. Check which is right.';
export const ROW_MISMATCH_HOLD = 'The reader’s amount for this line didn’t match the words on the page, so it wasn’t kept. Check it on the page.';

export const rowDropHold = (reason: DropReason): string =>
  reason === 'sinShown'
    ? ROW_SIN_HOLD
    : reason === 'unreadableValue'
      ? ROW_UNREADABLE_HOLD
      : reason === 'otherLine' || reason === 'twoPages'
        ? ROW_OTHER_LINE_HOLD
        : ROW_MISMATCH_HOLD;

// "line_15000_total_income"; a code off the book is named by its code alone
export const rowName = (book: RowBook, code: string): string => {
  const name = book.codes.has(code) ? book.name(code) : '';
  return `line_${code}${name === '' ? '' : `_${name}`}`;
};

type LineWord = Pick<DocumentWord, 'pageNumber' | 'line' | 'boxY' | 'boxHeight'>;
const ocrLineKey = (word: Pick<DocumentWord, 'pageNumber' | 'line'>): string => `${word.pageNumber}\u0000${word.line}`;

// #1083: two OCR lines on a page are one printed line when each one's middle is within the other's
// height; the key of a printed line is its first OCR line's, in key order
const heightLines = (words: readonly LineWord[]): Map<string, string> => {
  const spans = new Map<string, { pageNumber: number; top: number; bottom: number }>();
  for (const word of words) {
    const span = spans.get(ocrLineKey(word));
    spans.set(ocrLineKey(word), {
      pageNumber: word.pageNumber,
      top: Math.min(span?.top ?? word.boxY, word.boxY),
      bottom: Math.max(span?.bottom ?? word.boxY + word.boxHeight, word.boxY + word.boxHeight),
    });
  }
  const keys = [...spans.keys()].sort();
  const root = new Map(keys.map((key) => [key, key]));
  const find = (key: string): string => (root.get(key) === key ? key : find(root.get(key) as string));
  const within = (inner: { top: number; bottom: number }, outer: { top: number; bottom: number }) => (inner.top + inner.bottom) / 2 >= outer.top && (inner.top + inner.bottom) / 2 <= outer.bottom;
  for (const [index, left] of keys.entries()) {
    for (const right of keys.slice(index + 1)) {
      const [one, other] = [spans.get(left), spans.get(right)] as { pageNumber: number; top: number; bottom: number }[];
      if (one.pageNumber !== other.pageNumber || !within(one, other) || !within(other, one)) continue;
      const [first, second] = [find(left), find(right)].sort();
      root.set(second, first);
    }
  }
  return new Map(keys.map((key) => [key, find(key)]));
};

const LINE_KEYS = new WeakMap<readonly LineWord[], Map<string, string>>();
// a word's printed line: the words at one height on its page, whatever line ids the OCR gave them
export const printedLineKey = (document: { words: readonly LineWord[] }, word: Pick<DocumentWord, 'pageNumber' | 'line'>): string => {
  if (!LINE_KEYS.has(document.words)) LINE_KEYS.set(document.words, heightLines(document.words));
  return LINE_KEYS.get(document.words)?.get(ocrLineKey(word)) ?? ocrLineKey(word);
};

// what a row of the answer reached: a coded row its own code on the line, a row with no code the whole line
export const coveredKey = (document: { words: readonly LineWord[] }, word: Pick<DocumentWord, 'pageNumber' | 'line'>, code?: string): string =>
  code === undefined ? printedLineKey(document, word) : `${printedLineKey(document, word)}\u0000${code}`;

// a word a row of the answer cited: its amount is that row's, never a missed row's
export const citedKey = (word: Pick<DocumentWord, 'id'>): string => `cited\u0000${word.id}`;

const FIVE_DIGITS = /^[0-9]{5}$/;
// a code named in a sentence ("we changed line 21900") is not a printed row
const NAMED_IN_TEXT = /^(line|lines|ligne|lignes)$/;

type PrintedCode = { code: string; codeWord: DocumentWord; after: DocumentWord[]; numberAfter: boolean };

// a row's code: five digits on the book, not named in a sentence, with a word after it that is no CR
// or DR (a row's code is never the last word of its line: an amount can be)
const isRowCode = (line: readonly DocumentWord[], index: number, book: RowBook): boolean => {
  const named = index > 0 && NAMED_IN_TEXT.test(fold(line[index - 1].text));
  return FIVE_DIGITS.test(line[index].text) && book.codes.has(line[index].text) && !named && line.slice(index + 1).some((word) => !SIDE_WORD.test(word.text.trim()));
};

// every five-digit word printed as a row's code, in page order. Any digit after it in its part of the
// line counts as its amount: a row taken for printed and held is checked by a person, one taken for
// blank is not. #833: its part ends where the next row's code starts, so another row's amount is never its own.
const printedCodes = (document: DocumentWords, book: RowBook): PrintedCode[] => {
  const lines = new Map<string, DocumentWord[]>();
  for (const word of document.words) {
    const key = printedLineKey(document, word);
    lines.set(key, lines.get(key) ?? []);
    lines.get(key)?.push(word);
  }
  const printed: PrintedCode[] = [];
  for (const words of lines.values()) {
    const line = [...words].sort((left, right) => left.boxX - right.boxX);
    for (const [index, word] of line.entries()) {
      if (!FIVE_DIGITS.test(word.text) || (index > 0 && NAMED_IN_TEXT.test(fold(line[index - 1].text)))) continue;
      const next = line.findIndex((_, at) => at > index && isRowCode(line, at, book));
      const after = line.slice(index + 1, next === -1 ? line.length : next);
      printed.push({ code: word.text, codeWord: word, after, numberAfter: after.some((one) => /[0-9]/.test(one.text)) });
    }
  }
  return printed;
};

const boxOf = (words: readonly DocumentWord[]) => {
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  return {
    boxX: left,
    boxY: top,
    boxWidth: Math.max(...words.map((word) => word.boxX + word.boxWidth)) - left,
    boxHeight: Math.max(...words.map((word) => word.boxY + word.boxHeight)) - top,
  };
};

export const heldRow = (fieldName: string, words: readonly DocumentWord[], holdReason: string): CheckedFact => ({
  fieldName,
  extractedValue: '',
  pageNumber: words[0].pageNumber,
  ...boxOf(words),
  confidence: null,
  holdReason,
});

// a notice names the province where the book says "provincial": "Net Ontario tax" for 42800
const PROVINCES = [
  'newfoundland_and_labrador', 'prince_edward_island', 'northwest_territories', 'british_columbia', 'new_brunswick', 'nova_scotia',
  'saskatchewan', 'newfoundland', 'manitoba', 'alberta', 'ontario', 'quebec', 'nunavut', 'yukon',
  'pei', 'ab', 'bc', 'mb', 'nb', 'nl', 'ns', 'nt', 'nu', 'on', 'pe', 'qc', 'sk', 'yt',
];
const asProvincial = (between: string): string =>
  PROVINCES.reduce((text, province) => text.split(`_${province}_`).join('_provincial_'), `_${between}_`).slice(1, -1);
const sameWord = (word: string): string => (word === 'territorial' ? 'provincial' : word);

// words all from one of the code's own names, in its order: a notice shortens a label or wraps it
const ownWords = (between: string, own: readonly string[]): boolean =>
  [between, asProvincial(between)].some((words) =>
    own.some((name) => {
      const parts = name.split('_').map(sameWord);
      let at = 0;
      return words.split('_').every((word) => {
        while (at < parts.length && parts[at] !== sameWord(word)) at += 1;
        return (at += 1) <= parts.length;
      });
    }),
  );

// #841: a skipped row's amount as the rules read it: the one number after its code, the line's last
// word but for a CR or DR, uncited, with only the code's own name or nothing between. Any other words
// may be another column's label, in the book or not (CR-2's F1, N1 on #844), so the row stays held.
// #1089: a printed amount's own money, its glued CR or DR left off
const moneyOf = (word: DocumentWord): string | undefined => readMoney(gluedSide(word.text)?.amount ?? word.text);
// a short word after an amount printed with cents or a thousands mark: a side, read or not, so the
// amount is kept and its row held, never lost ("D.R:", "0R")
const PRINTED_SHAPE = /(?:[.,]\d{2}|,\d{3})\)?$/;
const sideAfter = (amount: DocumentWord | undefined, last: DocumentWord): boolean =>
  SIDE_WORD.test(last.text.trim()) ||
  (amount !== undefined && PRINTED_SHAPE.test(amount.text.trim()) && last.text.trim().length <= 4 && /^[a-z0-9]{0,1}[a-z][.:]?[a-z]?[.:]?$/i.test(last.text.trim()) && !/^\d+$/.test(last.text.trim()));
const ruleAmount = (after: readonly DocumentWord[], own: readonly string[], covered: ReadonlySet<string>): { value: string; word: DocumentWord } | undefined => {
  const last = after[after.length - 1] as DocumentWord | undefined;
  const words = last !== undefined && sideAfter(after[after.length - 2], last) ? after.slice(0, -1) : after;
  const numbers = words.filter((word) => /[0-9]/.test(word.text));
  if (numbers.length !== 1 || numbers[0] !== words[words.length - 1]) return undefined;
  const between = slug(words.slice(0, -1));
  if (covered.has(citedKey(numbers[0])) || (between !== '' && !ownWords(between, own))) return undefined;
  const value = moneyOf(numbers[0]);
  if (value === undefined || holdsSin(value) || holdsSin(numbers[0].text)) return undefined;
  return { value, word: numbers[0] };
};

// a book code printed with an amount its own code's row didn't reach: read by the rules when clean, else
// held, empty; once a code, never for a code the answer gave (CR-2's N2 on #834). A row with no code
// on its line leaves it held, not hidden (CR-2's F2 on #844), even when it took the code word as its amount.
// ruling B for a row noted with no read label (PM, 11-20): the book's name for it, else its printed
// words, else its place; never its stored name. Words that could show a SIN are never the label
const notedLabel = (book: RowBook, fieldName: string, code: string, printed: readonly DocumentWord[] = []): string => {
  const wording = printed
    .filter((word) => !/[0-9]/.test(word.text) && !SIDE_WORD.test(word.text.trim()) && word.text.trim() !== '$')
    .map((word) => word.text)
    .join(' ')
    .replace(/\s*:$/, '');
  const safe = wording !== '' && !holdsSin(wording) && !holdsNineDigits(wording) ? wording : undefined;
  const page = printed[0]?.pageNumber;
  return book.shownName?.(fieldName.slice(fieldName.indexOf('.') + 1)) ?? safe ?? (page === undefined ? `Line ${code}` : `Line ${code} on page ${page}`);
};

export const missedRows = (
  document: DocumentWords,
  options: { prefix: string; book: RowBook; covered: ReadonlySet<string>; answered: ReadonlySet<string>; lineRows: ReadonlyMap<string, readonly string[]> },
): { code: string; fact: CheckedFact; amountWords: DocumentWord[] }[] => {
  const found = new Map<string, { fact: CheckedFact; amountWords: DocumentWord[] }>();
  for (const printed of printedCodes(document, options.book)) {
    const fieldName = `${options.prefix}.${rowName(options.book, printed.code)}`;
    const onLine = options.lineRows.get(coveredKey(document, printed.codeWord)) ?? [];
    const reached =
      options.covered.has(coveredKey(document, printed.codeWord, printed.code)) ||
      onLine.some((name) => ownsCode(options.book, printed.code, name));
    if (!options.book.codes.has(printed.code) || !printed.numberAfter || reached || found.has(printed.code) || options.answered.has(fieldName)) continue;
    const read = onLine.length > 0 ? undefined : ruleAmount(printed.after, options.book.ownNames(printed.code), options.covered);
    const fieldLabel = notedLabel(options.book, fieldName, printed.code, printed.after);
    found.set(
      printed.code,
      read === undefined
        ? { fact: { ...heldRow(fieldName, [printed.codeWord, ...printed.after], ROW_NOT_READ_HOLD), fieldLabel }, amountWords: [] }
        : { fact: { ...heldRow(fieldName, [printed.codeWord, read.word], ROW_NOT_READ_HOLD), extractedValue: read.value, holdReason: null, fieldLabel }, amountWords: [read.word] },
    );
  }
  return [...found].map(([code, row]) => ({ code, ...row }));
};

// a printed line's amount, however its words were split: "61,000.00", "61 000,00"
const printedAmounts = (words: readonly DocumentWord[]): string[] => {
  const texts = words.map((word) => word.text);
  return [...texts, texts.join(' ')].flatMap((text) => readMoney(text) ?? []);
};

// PM, 11-13 (CR-2's N6 on #834): a code printed with two amounts is a conflict, as the T1's "pages
// differ", so every kept value of it is held. A second print with the same amount stays silent.
export const printedTwice = (
  document: DocumentWords,
  options: { prefix: string; book: RowBook; covered: ReadonlySet<string>; kept: readonly CheckedFact[] },
): CheckedFact[] => {
  const byName = new Map<string, CheckedFact[]>();
  for (const fact of options.kept) byName.set(fact.fieldName, [...(byName.get(fact.fieldName) ?? []), fact]);
  const conflicting = new Set([...byName].filter(([, facts]) => new Set(facts.map((fact) => fact.extractedValue)).size > 1).map(([name]) => name));
  for (const printed of printedCodes(document, options.book)) {
    const fieldName = `${options.prefix}.${rowName(options.book, printed.code)}`;
    const facts = byName.get(fieldName);
    if (facts === undefined || !printed.numberAfter || options.covered.has(coveredKey(document, printed.codeWord, printed.code))) continue;
    const amounts = printedAmounts(printed.after);
    if (!facts.some((fact) => amounts.includes(fact.extractedValue))) conflicting.add(fieldName);
  }
  return [...conflicting].flatMap((name) => byName.get(name) ?? []);
};

// PM, 11-13: a code every notice prints that the file shows nowhere and the answer didn't read is
// held, empty, on the first page. A Quebec notice's held provincial rows are the accepted safe side.
export const missingLines = (document: DocumentWords, options: { read: readonly CheckedFact[]; book: RowBook; prefix: string }): CheckedFact[] => {
  const first = document.words[0];
  if (first === undefined) return [];
  const printed = new Set(printedCodes(document, options.book).map((one) => one.code));
  return [...options.book.alwaysPrinted]
    .filter((code) => !printed.has(code))
    .sort()
    .map((code) => ({ code, fieldName: `${options.prefix}.${rowName(options.book, code)}` }))
    .filter(({ fieldName }) => !options.read.some((fact) => fact.fieldName === fieldName))
    .map(({ code, fieldName }) => ({ ...heldRow(fieldName, [first], MISSING_LINE_HOLD), fieldLabel: notedLabel(options.book, fieldName, code) }));
};

// the T1's outcome shape (#818), so the Reading summary reads the same for both
export type NoticeLineOutcomes = {
  listed: number;
  read: string[];
  blank: string[];
  held: string[];
  notPrinted: number;
  // #988: as the T1's, a code no read page prints is held when a page of the file wasn't read
  heldPageNotRead?: string[];
  pagesNotRead?: number[];
  offList: number;
  // rows with no code whose label isn't in the book: counted, not held, until a real notice (PM, 11-13)
  rowsOffBook: number;
};

const ROW_FACT = /^[a-z0-9_]+\.(line_|row_)/;

export const noaLineOutcomes = (
  document: DocumentWords,
  options: { read: readonly CheckedFact[]; book: RowBook; unreadPages?: readonly number[] },
): NoticeLineOutcomes => {
  const rowFacts = options.read.filter((fact) => ROW_FACT.test(fact.fieldName));
  // a fact is on a printed code's line when its box meets the code's height on that page; a coded
  // fact must also carry that code, and one with no code its name, so another column's row reads none
  const onLine = (printed: PrintedCode) =>
    rowFacts.filter((fact) => {
      const word = printed.codeWord;
      const code = /\.line_([0-9]+)/.exec(fact.fieldName)?.[1];
      return (
        fact.pageNumber === word.pageNumber &&
        fact.boxY < word.boxY + word.boxHeight &&
        fact.boxY + fact.boxHeight > word.boxY &&
        (code === undefined ? ownsCode(options.book, printed.code, fact.fieldName) : code === printed.code)
      );
    });
  const read = new Set<string>();
  const held = new Set<string>();
  const blank = new Set<string>();
  const offList = new Set<string>();
  for (const printed of printedCodes(document, options.book)) {
    if (!options.book.codes.has(printed.code)) {
      if (printed.numberAfter) offList.add(printed.code);
      continue;
    }
    const facts = onLine(printed);
    if (facts.some((fact) => fact.holdReason === null)) read.add(printed.code);
    else if (facts.length > 0 || printed.numberAfter) held.add(printed.code);
    else blank.add(printed.code);
  }
  // an always-printed code the file shows nowhere: read if the answer read it clean, else held
  for (const code of options.book.alwaysPrinted) {
    if (read.has(code) || held.has(code) || blank.has(code)) continue;
    const name = `.${rowName(options.book, code)}`;
    if (rowFacts.some((fact) => fact.fieldName.endsWith(name) && fact.holdReason === null)) read.add(code);
    else held.add(code);
  }
  const rowsOffBook = new Set(
    rowFacts.flatMap((fact) => {
      const label = /\.row_([a-z_]+)$/.exec(fact.fieldName)?.[1];
      return label === undefined || options.book.label(label) !== undefined ? [] : [label];
    }),
  );
  // as the T1's: a code read anywhere is read, held only where it was never read clean
  const sorted = (codes: Set<string>) => [...codes].sort();
  const heldOnly = new Set([...held].filter((code) => !read.has(code)));
  const blankOnly = new Set([...blank].filter((code) => !read.has(code) && !heldOnly.has(code)));
  const unreadPages = [...new Set(options.unreadPages ?? [])].sort((left, right) => left - right);
  const unprinted = [...options.book.codes].filter((code) => !read.has(code) && !heldOnly.has(code) && !blankOnly.has(code));
  return {
    listed: options.book.codes.size,
    read: sorted(read),
    blank: sorted(blankOnly),
    held: sorted(heldOnly),
    notPrinted: unreadPages.length > 0 ? 0 : unprinted.length,
    ...(unreadPages.length > 0 ? { heldPageNotRead: unprinted.sort(), pagesNotRead: unreadPages } : {}),
    offList: offList.size,
    rowsOffBook: rowsOffBook.size,
  };
};

// #879: the rules read a notice's rows, so the same page words read the same every
// time. What they read is written in the answer's own shape, each cell citing its words, and goes
// through every check an answer goes through (check-facts): the names, the holds, the balance
// checks and the fallbacks above are the same code whoever read the row.
//
// A row is read only when its place is certain:
// - a coded row: its code as its own word, then one amount, the last word of its part of the line
//   but for a CR or DR, with nothing or the code's own name between (ruleAmount, #841). A line with
//   two codes is two parts. Any other coded row with a number is left to missedRows, which holds it.
// - a row with no code: the words before the line's last amount are, letter for letter, a label of
//   the row book. No other label is matched.
// - a line with no code that is label words then one amount, its label off the book: read under its
//   printed label and held (the team’s D1, 11-14), so no printed row ends with nothing, wherever it sits.
//   The same line led by five digits off the book is read under that code, held as off the book.
// Never read: a label wrapped over two printed lines, or a row whose amount is not last.
type Cell = { raw_text: string; word_ids: string[] };
// rule_hold: why a row the rules read is held. An answer can't carry it: the AI's schema has no such key
export type RuleHold = 'unknownLabel' | 'bareNumber';
export type RuleRow = { section: Cell; line_code: Cell; item: Cell; description: Cell; amount: Cell; cr_dr: Cell; confidence: null; rule_hold?: RuleHold };
export type RuleAnswer = {
  kind: Cell & { confidence: null };
  tax_year: Cell & { confidence: null };
  total_income: Cell & { confidence: null };
  net_income: Cell & { confidence: null };
  taxable_income: Cell & { confidence: null };
  rrsp_deduction_limit: Cell & { confidence: null };
  refund: Cell & { confidence: null };
  lines: RuleRow[];
};
// the single fields the rules read: the printed title, the year beside "Tax year", a coded row's
// amount each, the limit's own label line and the refund's own prints
export const NOA_RULE_FIELDS = ['kind', 'tax_year', 'total_income', 'net_income', 'taxable_income', 'rrsp_deduction_limit', 'refund'] as const;
const INCOME_CODES = { total_income: '15000', net_income: '23600', taxable_income: '26000' } as const;
// #879: the refund's own prints, the account summary's "Refund:" row and the refund line. A balance
// owing prints neither, so the field is then not printed
const REFUND_CODE = '48400';
const REFUND_LABELS: ReadonlySet<string> = new Set(['refund', 'refund_from_this_assessment']);

const NO_CELL: Cell = { raw_text: '', word_ids: [] };
const cellOf = (words: readonly DocumentWord[]): Cell => ({ raw_text: words.map((word) => word.text).join(' '), word_ids: words.map((word) => word.id) });
const hasDigit = (word: DocumentWord): boolean => /[0-9]/.test(word.text);
// a year in a label, alone or glued to the word before it ("for2025"), brackets or a stop around it
const LABEL_YEAR = /^[a-z]*\(?(?:19|20)[0-9]{2}\)?[.,:;]?$/i;
const yearIn = (text: string): number | undefined => {
  const year = /(?:19|20)[0-9]{2}/.exec(text)?.[0];
  return year === undefined ? undefined : Number(year);
};
// the word a label's own year follows, as every confirmed wording with a year ends
const YEAR_LEAD = /^(?:for|of|in)$/i;
// #971: the year a row's label ends in ("... at the end of 2024"), the year its amount is for.
// 'several': more than one year word, so which one the amount is for isn't sure. A year after
// any other word ("... (PA) 2024") is not the label's.
export const labelYear = (label: readonly Pick<DocumentWord, 'text'>[]): number | 'several' | undefined => {
  const texts = label.map((word) => word.text.trim());
  if (texts.filter((text) => LABEL_YEAR.test(text)).length > 1) return 'several';
  const last = texts[texts.length - 1] ?? '';
  if (!LABEL_YEAR.test(last)) return undefined;
  const glued = /^[a-z]*/i.exec(last)?.[0] ?? '';
  const lead = glued === '' ? (texts[texts.length - 2] ?? '') : glued;
  return YEAR_LEAD.test(lead) ? yearIn(last) : undefined;
};
// the team’s ruling A (11-20): a lettered row's letter changes nothing when its label is a confirmed one,
// its year printed and sure, and its line prints no number but that year and its one amount
export const lettersOnly = (book: RowBook, label: readonly DocumentWord[], line: readonly DocumentWord[], amountIds: readonly string[]): boolean => {
  const year = labelYear(label);
  if (book.label(slug(label)) !== true || typeof year !== 'number' || amountIds.length !== 1) return false;
  return line.every((word) => word.id === amountIds[0] || !hasDigit(word) || (LABEL_YEAR.test(word.text.trim()) && yearIn(word.text) === year));
};
// a row's printed marker before its label: "A", "(A)", "A."
const ITEM = /^\(?[a-z]\)?\.?$/i;
// the limit's own label ends "deduction limit for" and its year, nothing after (CR-2's C1 on #880)
const LIMIT_LABEL = /(?:^|_)deduction_limit_for$/;
// a number with no cents, no thousands mark and no dollar sign: a year, a count or a line number
// can look like this, an amount of a notice rarely does
const BARE_NUMBER = /^[0-9]+$/;
const BARE_YEAR = /^(?:19|20)[0-9]{2}$/;
// the team’s D1 sentence guard: the word before the number says it is a place or a sentence's end
const NOT_A_LABEL_END = new Set([
  ...['page', 'pages', 'line', 'lines', 'step', 'part', 'schedule', 'form', 'section', 'chart', 'note'],
  ...['is', 'was', 'are', 'of', 'than', 'before', 'after', 'until', 'by'],
]);
// #1030: a month's name is a date's only before a day or a year ("paid on March 14"). Before an
// amount a notice prints, or any other number, it is the last word of a row's label ("Interest
// May"): the row is kept, held, so its amount never ends with nothing
const MONTH_WORDS = new Set([
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
  ...['jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'],
]);
// an amount printed with its cents
const CENTS_AMOUNT = /[.,][0-9]{2}$/;
// a day of a month, as printed beside its name ("May 15,", "15 May")
const MONTH_DAY = /^(?:0?[1-9]|[12][0-9]|3[01]),?$/;
const isMonth = (word: DocumentWord | undefined): boolean => word !== undefined && MONTH_WORDS.has(slug([word]));
// an address or a reference: "Apt 12", "Reference number 42". Only before a bare number: the same
// word before a printed amount ends a row's label, and that row is kept, held (PM, 11-14)
const NOT_A_LABEL_END_BARE = new Set(['apt', 'apartment', 'suite', 'unit', 'box', 'number', 'no', 'ref', 'reference', 'ext', 'extension', 'tel', 'phone', 'fax']);
// an amount as a notice prints one: cents, a thousands mark or a CR or DR beside it
const printedAmount = (found: Labelled): boolean => found.side !== undefined || !BARE_NUMBER.test(found.amount.text.trim());
// a row whose label we don't know: one amount last, no other number but a year, and not a sentence.
// A bare year or five digits and more is a date or a reference; a short bare number is held as a row
const unknownRow = (found: Labelled): boolean => {
  const amount = found.amount.text.trim();
  const end = slug(found.label.slice(-1));
  if (NOT_A_LABEL_END.has(end)) return false;
  // #1035: another number in the label (no year, no date's day) leaves which is the amount unsure.
  // A line that ends in cents or a CR or DR is still a row's: kept, both numbers cited, held
  if (found.oddNumbers.length > 0) return found.side !== undefined || CENTS_AMOUNT.test(amount);
  if (MONTH_WORDS.has(end) && found.side === undefined && (MONTH_DAY.test(amount) || BARE_YEAR.test(amount))) return false;
  if (printedAmount(found)) return true;
  return !NOT_A_LABEL_END_BARE.has(end) && amount.length < 5 && !BARE_YEAR.test(amount);
};
// one sum word and a colon before a label ("Minus:"): the row book is tried without it, never
// without more. Only a statement's sum words: any other word before a label may change what it means
const LEAD_WORD = /^(?:minus|plus|equals|less|add):$/i;
// "Tax year" and one bare year, the whole of their line: the same words in a sentence ("a loss
// from tax year 2023") name another year, and are never a print of this notice's (PM, 11-14)
const taxYearsOn = (words: readonly DocumentWord[]): DocumentWord[] =>
  words.length === 3 && fold(words[0].text) === 'tax' && /^year:?$/.test(fold(words[1].text)) && BARE_YEAR.test(words[2].text.trim()) ? [words[2]] : [];
// the notice's title, three or four words side by side: each print's words
const titlesOn = (words: readonly DocumentWord[]): DocumentWord[][] =>
  words.flatMap((_, index) => {
    const print = [3, 4].map((size) => words.slice(index, index + size)).find((run) => readNoticeKind(run.map((word) => word.text).join(' ')) !== undefined);
    return print === undefined ? [] : [print];
  });

type Labelled = { item: DocumentWord | undefined; label: DocumentWord[]; amount: DocumentWord; side: DocumentWord | undefined; oddNumbers: DocumentWord[] };
// unread: the refund is printed there, but its amount wasn't read
type RefundPrint = { amounts: DocumentWord[]; side: DocumentWord | undefined; unread?: true };

// #1113: a word where an amount is printed: a digit, or a "#" mask ("#,###.##"). A dash, pipe, full
// stop or asterisk alone is a leader, a box edge or a footnote mark, and a lone dollar sign no amount
const amountTried = (word: DocumentWord): boolean => hasDigit(word) || word.text.includes('#');
// a side read or not (#1089), so an unreadable amount before "D.R:" is still the print's
const withoutSide = (words: readonly DocumentWord[]): readonly DocumentWord[] =>
  words.length > 0 && sideAfter(words[words.length - 2], words[words.length - 1]) ? words.slice(0, -1) : words;
// a mark printed after a row's amount (a footnote star, a leader dash) is not the amount
const MARK = /^[^\p{L}\p{N}#$]+$/u;
const withoutMarks = (words: readonly DocumentWord[]): readonly DocumentWord[] => {
  let end = words.length;
  while (end > 0 && MARK.test(words[end - 1].text.trim())) end--;
  return end === words.length ? words : words.slice(0, end);
};

// a "Refund:" row with no code whose amount the reader couldn't read (labelled() gave nothing): still a print of the refund
const unreadRefund = (words: readonly DocumentWord[]): RefundPrint | undefined => {
  const unmarked = withoutMarks(words);
  const before = withoutSide(unmarked);
  const amount = before[before.length - 1] as DocumentWord | undefined;
  if (amount === undefined || !amountTried(amount)) return undefined;
  const label = before.slice(0, -1).filter((word) => word.text.trim() !== '$');
  if (!REFUND_LABELS.has(slug(label))) return undefined;
  // a mark after the amount is cited with it, so even a readable amount is held for the person, never read past the mark
  return { amounts: [amount, ...words.slice(unmarked.length)], side: before === unmarked ? undefined : unmarked[unmarked.length - 1], unread: true };
};

// the part of a line with no code: its label, then its amount, last but for a CR or DR
const labelled = (words: readonly DocumentWord[]): Labelled | undefined => {
  const last = words[words.length - 1] as DocumentWord | undefined;
  const apart = last !== undefined && sideAfter(words[words.length - 2], last) ? last : undefined;
  const before = apart === undefined ? words : words.slice(0, -1);
  const amount = before[before.length - 1] as DocumentWord | undefined;
  if (amount === undefined || !hasDigit(amount) || moneyOf(amount) === undefined) return undefined;
  const side = apart ?? (gluedSide(amount.text) === undefined ? undefined : amount);
  // a dollar sign printed as its own word belongs to the amount, not to the label
  const lead = before.slice(0, -1).filter((word, index, all) => !(index === all.length - 1 && word.text.trim() === '$'));
  const item = lead.length > 1 && ITEM.test(lead[0].text.trim()) ? lead[0] : undefined;
  const label = item === undefined ? lead : lead.slice(1);
  if (label.length === 0) return undefined;
  // a day beside its month's name is the label's date (#1030, #1035), as its year is: never another amount
  const isLabelDate = (word: DocumentWord, index: number): boolean =>
    LABEL_YEAR.test(word.text.trim()) || (MONTH_DAY.test(word.text.trim()) && (isMonth(label[index - 1]) || isMonth(label[index + 1])));
  return { item, label, amount, side, oddNumbers: label.filter((word, index) => hasDigit(word) && !isLabelDate(word, index)) };
};

// CR-1 on #1130: rows printed side by side at one height join into one line, and a single field
// printed in its own part can be lost there. The OCR's own lines are read too: a field only that
// reading has is its value, as main reads it; one both read otherwise is held: both prints are cited
export const noaRuleAnswer = (document: DocumentWords, book: RowBook): RuleAnswer => {
  const joined = rulesByLine(document, book, (word) => printedLineKey(document, word));
  if (new Set(document.words.map((word) => printedLineKey(document, word))).size === new Set(document.words.map(ocrLineKey)).size) return joined;
  const byOcrLine = rulesByLine(document, book, ocrLineKey);
  const valueOf = (cell: Cell): string => readMoney(cell.raw_text) ?? cell.raw_text.trim();
  const byOwnLine = Object.fromEntries(
    NOA_RULE_FIELDS.flatMap((field) => {
      const own = byOcrLine[field];
      if (own.word_ids.length === 0 || valueOf(own) === valueOf(joined[field])) return [];
      const cited = document.words.filter((word) => joined[field].word_ids.includes(word.id) || own.word_ids.includes(word.id));
      return [[field, { ...cellOf(cited), confidence: null }]];
    }),
  );
  return { ...joined, ...byOwnLine };
};

const rulesByLine = (document: DocumentWords, book: RowBook, lineKey: (word: DocumentWord) => string): RuleAnswer => {
  const byLine = new Map<string, DocumentWord[]>();
  for (const word of document.words) byLine.set(lineKey(word), [...(byLine.get(lineKey(word)) ?? []), word]);
  // in printed order: by page, then down the page, then by the line's own name so a tie is still one order
  const lines = [...byLine.entries()]
    .map(([key, words]) => ({ key, words: [...words].sort((left, right) => left.boxX - right.boxX || left.id.localeCompare(right.id)) }))
    .sort(
      (left, right) =>
        left.words[0].pageNumber - right.words[0].pageNumber ||
        Math.min(...left.words.map((word) => word.boxY)) - Math.min(...right.words.map((word) => word.boxY)) ||
        left.key.localeCompare(right.key),
    );
  const rows: RuleRow[] = [];
  const coded = new Map<string, DocumentWord[]>();
  const limits: { amount: DocumentWord; year: number | undefined }[] = [];
  const taxYears: DocumentWord[] = [];
  const titles: DocumentWord[][] = [];
  // each print of the refund, by either source, with the CR or DR beside it
  const refunds: RefundPrint[] = [];
  const blankRow = { section: NO_CELL, line_code: NO_CELL, item: NO_CELL, description: NO_CELL, cr_dr: NO_CELL, confidence: null };
  for (const { words } of lines) {
    taxYears.push(...taxYearsOn(words));
    titles.push(...titlesOn(words));
    const codeAt = words.flatMap((_, index) => (isRowCode(words, index, book) ? [index] : []));
    for (const [k, index] of codeAt.entries()) {
      const code = words[index];
      const after = words.slice(index + 1, codeAt[k + 1] ?? words.length);
      const read = ruleAmount(after, book.ownNames(code.text), new Set());
      if (read === undefined) {
        // #1113: the refund line printed with an amount the rules can't read: its words are the print
        const shown = withoutSide(after);
        if (code.text === REFUND_CODE && shown.some(amountTried)) refunds.push({ amounts: [...shown], side: shown === after ? undefined : after[after.length - 1], unread: true });
        continue;
      }
      const last = after[after.length - 1];
      // ruling B (PM, 11-20): the row's printed words, so the advisor sees the notice's own wording
      const label = after.slice(0, after.indexOf(read.word)).filter((word) => word.text.trim() !== '$');
      const side = last !== read.word ? last : gluedSide(last.text) === undefined ? undefined : last;
      rows.push({ ...blankRow, line_code: cellOf([code]), description: cellOf(label), amount: cellOf([read.word]), cr_dr: side === undefined ? NO_CELL : cellOf([side]) });
      if (code.text === REFUND_CODE) refunds.push({ amounts: [read.word], side });
      else coded.set(code.text, [...(coded.get(code.text) ?? []), read.word]);
    }
    // five digits off the row book that start a line, then label words and one amount: read under
    // that code, which the checks hold as off the book, as they do an answer's; never left with nothing.
    // The amount is a printed one: five digits, words and a bare number is a street line
    const offBook = codeAt.length === 0 && FIVE_DIGITS.test(words[0].text) ? labelled(words.slice(1)) : undefined;
    if (offBook !== undefined && slug(offBook.label) !== '' && unknownRow(offBook) && printedAmount(offBook)) {
      rows.push({ ...blankRow, line_code: cellOf([words[0]]), amount: cellOf([offBook.amount]), cr_dr: offBook.side === undefined ? NO_CELL : cellOf([offBook.side]) });
      continue;
    }
    const printed = labelled(words.slice(0, codeAt[0] ?? words.length));
    const unread = printed === undefined && codeAt.length === 0 ? unreadRefund(words) : undefined;
    if (unread !== undefined) refunds.push(unread);
    if (printed === undefined) continue;
    // the team’s ruling (11-14): a label the book doesn't have is tried again without its one lead word
    const led = printed.label.length > 1 && LEAD_WORD.test(printed.label[0].text.trim()) && printed.item === undefined;
    const unled = led && book.label(slug(printed.label)) === undefined && book.label(slug(printed.label.slice(1))) !== undefined;
    const found = unled ? { ...printed, label: printed.label.slice(1) } : printed;
    const labelSlug = slug(found.label);
    const known = book.label(labelSlug);
    const limitYear = labelYear(found.label);
    if (codeAt.length === 0 && typeof limitYear === 'number' && found.oddNumbers.length === 0 && LIMIT_LABEL.test(labelSlug)) {
      limits.push({ amount: found.amount, year: limitYear });
    }
    if (known === undefined && (labelSlug === '' || !unknownRow(found))) continue;
    // CR-2's N4 on #1078: a refund row printing two amounts is a print of both, which holds
    if (codeAt.length === 0 && REFUND_LABELS.has(slug(found.label.filter((word) => !found.oddNumbers.includes(word))))) {
      refunds.push({ amounts: [...found.oddNumbers, found.amount], side: found.side });
    }
    const bare = BARE_NUMBER.test(found.amount.text.trim()) && found.side === undefined && (BARE_YEAR.test(found.amount.text.trim()) || FIVE_DIGITS.test(found.amount.text.trim()));
    const hold: RuleHold | undefined = known === undefined ? 'unknownLabel' : bare ? 'bareNumber' : undefined;
    rows.push({
      ...blankRow,
      ...(hold === undefined ? {} : { rule_hold: hold }),
      item: found.item === undefined ? NO_CELL : cellOf([found.item]),
      description: cellOf(found.label),
      // another number in the label that is no year: which is the amount isn't sure, so both are
      // cited, the amount no longer reads as its words, and the row ends held on its line
      amount: { raw_text: found.amount.text, word_ids: [...found.oddNumbers, found.amount].map((word) => word.id) },
      cr_dr: found.side === undefined ? NO_CELL : cellOf([found.side]),
    });
  }
  // a single field is one print's amount. Prints that differ are all cited, their texts joined, so
  // no one page reads as the answer and the field ends held, never one of them kept
  const single = (words: readonly DocumentWord[]): Cell & { confidence: null } => {
    const differ = new Set(words.map(moneyOf)).size > 1;
    const cited = differ ? words : words.slice(0, 1);
    return { ...cellOf(cited), confidence: null };
  };
  // the tax year is the one year printed beside "Tax year": two prints that differ are both cited
  const years = new Set(taxYears.map((word) => word.text.trim()));
  const taxYear = years.size === 1 ? Number([...years][0]) : undefined;
  // the limit is the print on its label line for the year after the tax year: never another year's.
  // With no tax year every label line is cited: two that differ end held, one is held for its year
  const limitWords = limits.filter((one) => taxYear === undefined || one.year === taxYear + 1).map((one) => one.amount);
  // the title is one kind of notice: prints of two kinds are all cited, so none reads as the answer
  const kinds = new Set(titles.map((print) => readNoticeKind(print.map((word) => word.text).join(' '))));
  return {
    kind: { ...cellOf(kinds.size > 1 ? titles.flat() : (titles[0] ?? [])), confidence: null },
    tax_year: { ...cellOf(years.size > 1 ? taxYears : taxYears.slice(0, 1)), confidence: null },
    total_income: single(coded.get(INCOME_CODES.total_income) ?? []),
    net_income: single(coded.get(INCOME_CODES.net_income) ?? []),
    taxable_income: single(coded.get(INCOME_CODES.taxable_income) ?? []),
    rrsp_deduction_limit: single(limitWords),
    refund: refundCell(refunds),
    lines: rows,
  };
};

// #1087: a refund line or "Refund:" row marked DR is a balance owing. It shows the notice's own
// words, unless they name a refund, with its side: never a clean "Refund"
export const BALANCE_OWING_WORDS = 'Balance owing';
const REFUND_WORD = /refund|rembours/i;
const noaSideName = (rowName: string, side: 'CR' | 'DR', words: string): string | undefined => {
  const refundRow = rowName.startsWith(`line_${REFUND_CODE}`) || REFUND_LABELS.has(/^row_([a-z0-9_]+)$/.exec(rowName)?.[1] ?? '');
  if (side !== 'DR' || !refundRow) return undefined;
  return `${words.trim() === '' || REFUND_WORD.test(words) ? BALANCE_OWING_WORDS : words} (DR)`;
};

// CR-2's B1 on #1078, one rule for both of the refund's prints: a refund is a credit, so a DR beside
// every print is a balance owing, and the refund not printed. A DR beside one print and not another,
// or a print of two amounts, cites every print, so none reads as the answer and the field is held
const refundCell = (prints: readonly RefundPrint[]): Cell & { confidence: null } => {
  const owing = (print: (typeof prints)[number]) => print.side !== undefined && printedSideOf(print.side.text) === 'DR';
  // #1089: a side printed but not read leaves the refund unsure: the print is cited with its side, so
  // the field is held on it, never read clean and never left as not printed
  const unread = prints.filter((print) => print.side !== undefined && printedSideOf(print.side.text) === undefined);
  if (unread.length > 0) return { ...cellOf([...new Set(unread.flatMap((print) => [...print.amounts, print.side as DocumentWord]))]), confidence: null };
  if (prints.every(owing)) return { ...NO_CELL, confidence: null };
  // #1113: only an unread print's words are cited, so the field is held as unreadable, never not printed
  const unreadPrints = prints.filter((print) => print.unread === true);
  if (unreadPrints.length > 0) return { ...cellOf(unreadPrints.flatMap((print) => print.amounts)), confidence: null };
  const amounts = prints.flatMap((print) => print.amounts);
  const conflict = prints.some(owing) || prints.some((print) => print.amounts.length > 1) || new Set(amounts.map(moneyOf)).size > 1;
  return { ...cellOf(conflict ? amounts : amounts.slice(0, 1)), confidence: null };
};

// compare (#879): the AI's reading is stored; this counts, by field name, where the rules' reading
// of the rows and their single fields differs. Counts only: no name and no value leaves here.
// holdOnly: the same values under a name, held differently (a row the rules hold for its label).
export const compareNoticeRows = (ai: readonly CheckedFact[], rules: readonly CheckedFact[], prefix: string) => {
  const ruleFields = new Set(NOA_RULE_FIELDS.map((key) => `${prefix}.${key}`));
  const compared = (fact: CheckedFact): boolean => ROW_FACT.test(fact.fieldName) || ruleFields.has(fact.fieldName);
  const byName = (facts: readonly CheckedFact[]) => {
    const found = new Map<string, string[]>();
    for (const fact of facts.filter(compared)) found.set(fact.fieldName, [...(found.get(fact.fieldName) ?? []), `${fact.extractedValue}\u0000${fact.holdReason ?? ''}`].sort());
    return found;
  };
  const [left, right] = [byName(ai), byName(rules)];
  const counts = { same: 0, differ: 0, holdOnly: 0, onlyAi: 0, onlyRules: 0 };
  const valuesOf = (entries: readonly string[]): string => entries.map((entry) => entry.split('\u0000')[0]).join('\u0001');
  for (const [name, values] of left) {
    const other = right.get(name);
    if (other === undefined) counts.onlyAi += 1;
    else if (other.join('\u0001') === values.join('\u0001')) counts.same += 1;
    else if (valuesOf(other) === valuesOf(values)) counts.holdOnly += 1;
    else counts.differ += 1;
  }
  for (const name of right.keys()) if (!left.has(name)) counts.onlyRules += 1;
  return counts;
};
