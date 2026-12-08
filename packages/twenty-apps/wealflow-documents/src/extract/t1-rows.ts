import type { FactColumn } from '../fact-year/fact-year.ts';
import { BLANK_LINE_SENTENCE, CENTS_MISSING_HOLD, type CheckedFact } from './check-facts.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { paneRows } from '../review/line-rows.ts';
import {
  type DocumentWord,
  type DocumentWords,
  pageLines,
  type PageWords,
} from './document-words.ts';
import { T1_CODES, t1LineSlug } from './line-codes.ts';
import { T1_BOOK, T1_NOT_MONEY, type T1NotMoney } from './t1-line-book.ts';
import { money, stripChars } from './normalise-money.ts';
import { pythonSplit, pythonStrip } from './python-text.ts';
import {
  amountWord,
  besideAmountWord,
  formText,
  labelWords,
  type CodePrint,
  lettersOf,
  type PagePrintedCodes,
  secondAmounts,
  secondBesideAmount,
  secondChoices,
  secondConfirms,
  secondFilled,
  secondLeftRowTails,
  secondListedDigits,
  secondListedRowTails,
  type SecondNeighbour,
  secondNeighbours,
  secondOffListDigits,
  type SecondPage,
  type SecondReading,
  secondReading,
  secondShown,
  TICK_MARK,
  TICKED_BOX,
  UNCLEAR_BOX,
} from './t1-second.ts';
import {
  besideRowNumber,
  CENTS_GAP_CHARACTERS,
  gluedCentsProof,
  holdsUnreadNumber,
  LONG_WORD,
  MONEY_MARK,
  NO_AMOUNT_SHAPES,
  NO_PRINTED_PAGE,
  printedAmount,
  type PrintedPage,
  printedPage,
  SENTENCE_STOPS,
  withoutRowNumbers,
  WORD_OF_LETTERS,
} from './t1-printed.ts';
import {
  barrier,
  beforeAside,
  boxOf,
  CENTS_HALF,
  centsForm,
  CONFLICT,
  continues,
  DESCRIPTION_EDGE,
  EDGE,
  NOT_ON_LIST,
  pastUnopened,
  stopsLabel,
} from './t2-rows.ts';

// main's extract/t1_rows.py at 9fe74ef82 (#650): a T1's printed lines, on every page, read with
// no AI by one rule for every line, rules 1 to 6 (6: a two-year page). Nothing calls this yet
// (the switch is PR 3). Main's docstring has the rules.
// No line code is written here: the list (line-codes.ts) is the only place one may be.
// As on main, a word the reader marked hidden is left out before this (#714); a masked word is a
// barrier.

// a T1 line's fact name: `t1.line_<code>_<label>`. The label is read from other words than the
// model cites, so a name can differ from the model's for one line: compare the two by line code.
export const T1_FIELD_PREFIX = 't1';
const TAX_YEAR_FIELD = `${T1_FIELD_PREFIX}.tax_year`;

// rule 6: a two-year page's columns
export const PRIMARY = 'primary';
export const COMPARATIVE = 'comparative';
// not main's flags: which sentence holds an amount main leaves null, or one its return disagrees with
export const OTHER_AMOUNT = 'other_amount';
export const YEARS_UNREAD = 'years_unread';
// #1013: a titled page with two amounts a line and no year-like heading: two columns, not read as years
export const NO_YEAR_COLUMNS = 'no_year_columns';
// #818: the dollars are printed and no cents are in the words
export const CENTS_MISSING = 'cents_missing';
// #818: digits with no comma, bar or decimal mark, read as dollars and cents by their place. The
// words can be a reading of drawn outlines, where a mark is easily lost: a person confirms it.
export const PLAIN_DIGITS = 'plain_digits';
// the second reading of the page (t1-second.ts): it doesn't show the amount, or it alone shows one
export const NOT_CONFIRMED = 'not_confirmed';
export const SECOND_ONLY = 'second_reading_only';
// a minus or brackets are printed against the amount, and whose sign it is can't be told
export const MAY_BE_NEGATIVE = 'may_be_negative';
// more than one amount follows the line's number on its line (a table's columns): the first is kept, held
export const SEVERAL_AMOUNTS = 'several_amounts';
// #1012: the line's number carries on a sentence about another line, so the amount may be the sentence's
export const IN_SENTENCE = 'in_sentence';
// #873: the line's number has a minus glued after it. The form prints that on a line it subtracts,
// but five digits and a minus can also be a negative amount that equals a line number: held
export const MINUS_ON_NUMBER = 'minus_on_line_number';
// the pages that answer a line print it with different amounts
export const PAGES_DIFFER = 'pages_differ';
// the answering page prints the line empty while another page prints an amount for it
export const RETURN_EMPTY = 'return_empty';

export const T1_ROW_HOLDS: Readonly<Record<string, string>> = {
  [NOT_ON_LIST]:
    'This line number isn’t on the CRA’s list of T1 line numbers. Check it.',
  [OTHER_AMOUNT]:
    'The return’s own pages print this line with a different amount. Check which is right.',
  [CONFLICT]:
    'This amount isn’t under one year’s column, so its year wasn’t guessed and it was left empty. Check it.',
  [YEARS_UNREAD]:
    'This page compares two years, but its years couldn’t be read, so this amount was left empty. Check it on the page.',
  [NO_YEAR_COLUMNS]:
    'This page has two amount columns, and we couldn’t tell which one belongs to this return. Check the page.',
  [CENTS_MISSING]: CENTS_MISSING_HOLD,
  [NOT_CONFIRMED]:
    'The second reading of this page doesn’t show this amount. Check it on the page.',
  [SECOND_ONLY]:
    'This amount was read from the second reading of the page only. Check it on the page.',
  [MAY_BE_NEGATIVE]:
    'This may be a negative amount: a minus sign or brackets are printed against it. Check it on the page.',
  [PLAIN_DIGITS]:
    'This amount is printed with no comma or decimal mark, so its cents were read by their place. Check it on the page.',
  [SEVERAL_AMOUNTS]:
    'Several amounts are printed after this line number. This is the first, and which is the line’s own isn’t known. Check it on the page.',
  [IN_SENTENCE]:
    'This line’s number sits inside a sentence about another line, so we couldn’t tell which line this amount belongs to. Check the page.',
  [MINUS_ON_NUMBER]:
    'A minus is stuck to this line’s number on the page. Check that this amount is this line’s.',
  [PAGES_DIFFER]:
    'The return’s pages print this line with different amounts. Check which is right.',
  [RETURN_EMPTY]:
    'The return shows this line empty, but another page prints an amount for it. Check it on the page.',
};

const CODE = /^\d{5}$/;
// The CRA prints a line as "label ..... NNNNN + [box]" ("=" on a total). OCR glues what sits close
// to the number onto it: the label's last word or its dot leaders before, the operator or the box's
// bar after. Taken only for a line of the list, and never glued to "line" or "ligne": that names
// a line in a sentence. A minus is not taken here: after digits it may be a negative amount's
// (`subtractedCodeOf` takes it, where the digits can't be one).
const GLUED_CODE = /^(\p{L}*)[.…·]*[|│¦]*(\d{5})[|│¦]*([+=\-–−]?)[|│¦]*$/u;
const MINUS = /^[\-–−]$/;
const NAMES_LINE = /^(?:lines?|lignes?)$/i;
const gluedCode = (text: string, minus: boolean): string | undefined => {
  const glued = GLUED_CODE.exec(stripChars(text, EDGE));
  return glued !== null && MINUS.test(glued[3]) === minus && T1_CODES.has(glued[2]) && !NAMES_LINE.test(glued[1]) ? glued[2] : undefined;
};
export const codeOf = (text: string): string | undefined => {
  const plain = stripChars(text, EDGE);
  return CODE.test(plain) ? plain : gluedCode(text, false);
};
// #873: on a line it subtracts, the form prints "NNNNN −", and OCR glues the minus on like any
// other operator. Taken for the line only when no line number is printed before it on its line:
// after one, the digits stand where that line's amount does, and the minus may be a negative
// amount's. Only for a line of the list, and never after "line", like the rest of the glued print.
// A number the label names in a sentence ("... from line NNNNN. NNNNN−", measured) is no line
// number of the row: it doesn't count as one printed before.
const subtractedCodeOf = (words: readonly DocumentWord[], at: number): string | undefined => {
  const before = words.slice(0, at).flatMap((word, index) => ((codeOf(word.text) ?? gluedCode(word.text, true)) === undefined ? [] : [index]));
  const named = namedInSentence(words, before);
  return before.some((index) => !named.has(index)) ? undefined : gluedCode(words[at].text, true);
};
// the line number of a word already taken for one (`isCode`), the form's print glued to it or not
const codeIn = (text: string): string => codeOf(text) ?? gluedCode(text, true) ?? stripChars(text, EDGE);
// the word of a line number on a page: the number itself or with an operator glued on, before one
// with a minus
const codeWordOn = (document: DocumentWords, pageNumber: number, code: string): DocumentWord | undefined => {
  const onPage = document.words.filter((word) => word.pageNumber === pageNumber);
  return onPage.find((word) => codeOf(word.text) === code) ?? onPage.find((word) => gluedCode(word.text, true) === code);
};
// t1.py's _CENTS: an amount printed with its cents, "2,358.00", "2 358,00" or a box's "00"
const CENTS = /(?:[.,]|^)\d\d\$?$/;
const DIGIT = /\d/;
const DIGITS = /^\d+$/;
const TITLE_LINES = 6;
const TWO_YEAR_TITLE: ReadonlySet<string> = new Set([
  'comparison',
  'comparative',
  'summary',
]);
const YEAR = /^\(?((?:19|20)\d{2})\)?$/;
const YEAR_END_PUNCTUATION = /[.,:;]+$/;

export type T1Row = {
  code: string;
  codeWord: DocumentWord;
  // main's description: the label's words joined, edge punctuation stripped; null when none
  description: string | null;
  labelWords: DocumentWord[];
  // main's decimal, as str(Decimal) prints it; null: rule 6 found no year column to file it under
  amount: string | null;
  amountRaw: string;
  amountWords: DocumentWord[];
  flags: string[];
  page: number;
  // rule 6's column: a year printed over it, or none (a plain page's line, or no column read)
  kind: typeof PRIMARY | typeof COMPARATIVE;
  year: number | null;
};

// one fact's line code and column kind, for the compare (#650 PR 3), which keys on the code (N1)
export type T1Line = {
  code: string;
  kind: typeof PRIMARY | typeof COMPARATIVE;
  fact: CheckedFact;
};

export type T1RowFacts = {
  facts: CheckedFact[];
  // the facts that answer their line again, each with its code and kind, in the same order
  lines: T1Line[];
  rows: number;
  notOnList: number;
  sinShown: number;
  // #937: lines held with no amount stored, a row made for each so none ends with nothing
  heldEmpty: number;
  // set when a second reading was given and has a page to check against
  second?: T1Second;
};

// counts only. agreed: both readings show the amount; onlyLocal: the second doesn't (held);
// onlySecond: a held fact made from the second alone; noPlace: one it shows for a code the
// local words don't have on that page, so no fact; sinPages: texts left out for showing a SIN
export type T1Second = { pages: number; agreed: number; onlyLocal: number; onlySecond: number; noPlace: number; sinPages: number };

// #1202: a page's OCR layout blocks and its hidden words' boxes, from the words file before hidden
// words are left out. Boxes only, never text. With none, no blank is proven (`rowNumberOnly`)
type Box = Pick<DocumentWord, 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>;
// `fromWords`: the blocks are the page words' own lines, as the OCR measured no box (`pageLayoutOf`)
export type PageLayout = { blocks: readonly Box[]; hiddenBoxes: readonly Box[]; fromWords?: true };
const boxOnly = ({ boxX, boxY, boxWidth, boxHeight }: Box): Box => ({ boxX, boxY, boxWidth, boxHeight });
const boxAround = (boxes: readonly Box[]): Box => {
  const [left, top] = [Math.min(...boxes.map((box) => box.boxX)), Math.min(...boxes.map((box) => box.boxY))];
  const [right, bottom] = [Math.max(...boxes.map((box) => box.boxX + box.boxWidth)), Math.max(...boxes.map((box) => box.boxY + box.boxHeight))];
  return { boxX: left, boxY: top, boxWidth: right - left, boxHeight: bottom - top };
};
// An OCR that reads the whole page picture but measures no box (claude-local) gives its blocks with
// none. Its page is laid out by the page words' own lines instead, one block a line, so R2 holds where
// the page words read the row from its code to its row number; every other check stands as it is. A
// page with no block at all, or no text from the OCR, has no layout: nothing is proven there
const wordLineBlocks = (page: PageWords): Box[] =>
  page.text === undefined || page.text.trim() === '' || !(page.blocks ?? []).some((block) => block.box === null)
    ? []
    : pageLines(page.words.filter((word) => word.hidden !== true)).map(boxAround);
export const pageLayoutOf = (pages: readonly PageWords[]): Map<number, PageLayout> =>
  new Map(
    pages
      .map((page) => {
        const measured = (page.blocks ?? []).flatMap((block) => (block.box === null ? [] : [boxOnly(block.box)]));
        return measured.length > 0 ? { page, blocks: measured } : { page, blocks: wordLineBlocks(page), fromWords: true as const };
      })
      .filter(({ blocks }) => blocks.length > 0)
      .map(({ page, blocks, ...words }): [number, PageLayout] => [page.pageNumber, { blocks, hiddenBoxes: page.words.filter((word) => word.hidden === true).map(boxOnly), ...words }]),
  );

type RowOptions = { skip?: ReadonlySet<string>; read?: readonly CheckedFact[]; second?: readonly SecondPage[]; pageLayout?: ReadonlyMap<number, PageLayout> };

// #818: one answer per line. The CRA prints its form number first on each
// page's last line ("5010-R E (24) Page 3 of 8"): the return's own pages are form 50NN-R in every
// province's package; a schedule, a provincial form or a T-form prints its own number; tax
// software's worksheets and summaries print none. A mark may be printed under it ("Canadä").
const RETURN_FORM = /^5\d{3}-R$/;
const CRA_FORM = /^(?:5\d{3}-[A-Z]{1,2}\d{0,2}|T\d{3,4}[A-Z]?)$/;
const FOOTER_LINES = 2;
const SUMMARY_WORD = /^(?:summary|sommaire)$/i;
const WORKSHEET_WORD = /^(?:worksheet|feuille)$/i;
export const RETURN_PAGES = 'return';
// rank 1: the return's own pages; 2: another CRA form; 3: a software page. `name` ends a kept
// value's field name when its page doesn't answer the line. `form` is the footer's form number,
// `edition` the tax year its "(24)" names (#865).
export type PageForm = { rank: 1 | 2 | 3; name: string; form?: string; edition?: number };

const pageForm = (lines: readonly DocumentWord[][]): PageForm => {
  const footer = lines.slice(-FOOTER_LINES);
  for (const printed of [...footer].reverse()) {
    const first = printed.length === 0 ? '' : stripChars(printed[0].text, EDGE).toUpperCase();
    const edition = printed
      .slice(1, 4)
      .map((word) => /^\(([0-9]{2})\)$/.exec(word.text.trim())?.[1])
      .find((year) => year !== undefined);
    const printedForm = { form: first, ...(edition === undefined ? {} : { edition: 2000 + Number(edition) }) };
    if (RETURN_FORM.test(first)) return { rank: 1, name: RETURN_PAGES, ...printedForm };
    if (CRA_FORM.test(first)) return { rank: 2, name: first.toLowerCase().replace(/-/g, '_'), ...printedForm };
  }
  const titled = [...lines.slice(0, TITLE_LINES), ...footer].flat().map((word) => stripChars(word.text, EDGE));
  if (titled.some((word) => SUMMARY_WORD.test(word))) return { rank: 3, name: 'summary' };
  if (titled.some((word) => WORKSHEET_WORD.test(word))) return { rank: 3, name: 'worksheet' };
  return { rank: 3, name: 'other_page' };
};

const laidOut = (document: DocumentWords): Laid[] =>
  [...new Set(document.words.map((word) => word.pageNumber))]
    .sort((left, right) => left - right)
    .map((pageNumber) => ({
      pageNumber,
      lines: pageLines(document.words.filter((word) => word.pageNumber === pageNumber)),
    }));

export const t1PageForms = (document: DocumentWords): Map<number, PageForm> =>
  new Map(laidOut(document).map(({ pageNumber, lines }) => [pageNumber, pageForm(lines)]));

// #866: which return this is, from the footers of its own pages ("5010-R E (24) Page 3 of 8"): the
// form number, and the tax year printed after it as two digits in brackets. None when the file's
// return pages print two forms or two years, or no year: a rule that depends on either can't run.
const FOOTER_YEAR = /^\((\d{2})\)$/;
export type ReturnVersion = { form: string; year: number };
export const t1ReturnVersion = (document: DocumentWords): ReturnVersion | undefined => {
  const forms = new Set<string>();
  const years = new Set<number>();
  for (const { lines } of laidOut(document)) {
    for (const printed of lines.slice(-FOOTER_LINES)) {
      const first = printed.length === 0 ? '' : stripChars(printed[0].text, EDGE).toUpperCase();
      if (!RETURN_FORM.test(first)) continue;
      forms.add(first);
      for (const word of printed) {
        const year = FOOTER_YEAR.exec(word.text.trim());
        if (year !== null) years.add(2000 + Number(year[1]));
      }
    }
  }
  return forms.size === 1 && years.size === 1 ? { form: [...forms][0], year: [...years][0] } : undefined;
};

// The rows after the second reading has had its say: an amount both readings show is kept, and
// #1158: listed codes whose three-digit last word in the second reading is the form's row number:
// the page words print that line with its code and that row number alone, the number in the
// page's measured row-number run and column, so nothing else is printed for it
const ROW_BULLETS = /^[•●·*]+|[•●·]+$/g;
// CR-1 on #1162: a number that only fits the run can be a whole-dollar amount; a row number also ends
// where the page's other row numbers end, within a character and a half of its own
const ROW_COLUMN = 1.5;
const endsInRowColumn = (word: DocumentWord, page: PrintedPage): boolean => {
  const right = word.boxX + word.boxWidth;
  const others = [...page.rowNumberRights];
  others.splice(others.indexOf(right), 1);
  return others.some((edge) => Math.abs(edge - right) < (ROW_COLUMN * word.boxWidth) / codePoints(word.text));
};
const topOf = (line: readonly DocumentWord[]): number => Math.min(...line.map((word) => word.boxY));
// the page's usual distance from one laid-out line to the next
const lineStep = (lines: readonly (readonly DocumentWord[])[]): number => {
  const gaps = lines
    .slice(1)
    .map((line, at) => topOf(line) - topOf(lines[at]))
    .filter((gap) => gap > 0)
    .sort((left, right) => left - right);
  return gaps.length === 0 ? 0 : gaps[Math.floor(gaps.length / 2)];
};
// #1158's guard, the page words' side: a line within about a line step above or below prints an
// amount in the row's amount column, between its code and its row number, and no list code of its own
const NEIGHBOUR_STEPS = 1.5;
const besideAmountLine = (lines: readonly (readonly DocumentWord[])[], at: number, code: string, step: number): boolean => {
  const line = lines[at];
  const codeWord = line.find((word) => codeIn(word.text) === code);
  const last = line[line.length - 1];
  if (codeWord === undefined) return false;
  const [left, right] = [codeWord.boxX + codeWord.boxWidth, last.boxX + last.boxWidth];
  return [lines[at - 1], lines[at + 1]].some(
    (near) =>
      near !== undefined &&
      Math.abs(topOf(near) - topOf(line)) <= NEIGHBOUR_STEPS * step &&
      !near.some((word) => T1_CODES.has(codeIn(word.text))) &&
      near.some((word, k) => besideAmountWord(word.text, near[k - 1]?.text) && word.boxX < right && word.boxX + word.boxWidth > left),
  );
};
// #1202 (advisor, 11-24): a blank proven from what both OCR readings show, never from the ink: a
// faint or handwritten entry both readings missed can't be seen. Checks R1 to R5 are #1202's plan,
// section 7.2. `region`: the answer box, from the code's right edge to the row number's left edge;
// `line`: the code with it. `besideRowNumber`: an amount line beside it was let off for its own row
export type BlankProofChecks = { flanked: boolean; block: boolean; noHidden: boolean; textWitness: boolean; leadersOrColumn: boolean; besideRowNumber: boolean };
export type BlankProof = { region: Box; line: Box; checks: BlankProofChecks };
type RowNumberMode = 'plain' | 'label' | 'proof';
// only leader dots and the form's marks may stand in the region; a lone point may be an amount's
const REGION_MARK = /^[.…·_+=|│¦]+$/u;
const LONE_POINT = /^[.·_]$/;
const LONE_MINUS = /^[-–−]$/u;
const OPERATOR = /^[+=]$/;
const LEADER_DOTS = /[.·]{2,}|…/u;
const WORD_EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const middleOf = (box: Box): number => box.boxY + box.boxHeight / 2;
const proven = (checks: BlankProofChecks): boolean => checks.flanked && checks.block && checks.noHidden && checks.textWitness && checks.leadersOrColumn;
// undefined when the line can't be one: not printed once as its row, its row number not the page
// text's, or anything but leaders and marks in its region. `textLeft`: the page text's words with
// digits before the code, the label's too; the page words must print the same, there
const blankProof = (
  lines: readonly (readonly DocumentWord[])[],
  code: string,
  tail: string,
  textLeft: ReadonlySet<string>,
  page: PrintedPage,
  step: number,
  layout: PageLayout | undefined,
): BlankProof | undefined => {
  if (layout === undefined || step <= 0) return undefined;
  const own = lines.filter((line) => line.some((word) => codeIn(word.text) === code));
  if (own.length !== 1) return undefined;
  const [line] = own;
  const codeAt = line.findIndex((word) => codeIn(word.text) === code);
  const codeWord = line[codeAt];
  const last = line[line.length - 1];
  if (last === codeWord || (codeAt > 0 && NAMES_LINE.test(stripChars(line[codeAt - 1].text, EDGE)))) return undefined;
  const textWitness = page.rowNumbers.has(last.id) && endsInRowColumn(last, page) && last.text.trim().replace(ROW_BULLETS, '') === tail;
  if (!textWitness) return undefined;
  const bare = (word: DocumentWord): string => word.text.replace(WORD_EDGE, '');
  // const label = labelWords(line.map((word) => word.text.trim()));
  const before = line.slice(0, codeAt);
  // const localLeft = before.filter((word, at) => /\d/.test(word.text) && !formText(word.text.trim(), line[at - 1]?.text.trim()) && label[at] !== true).map(bare);
  const localLeft = before.filter((word, at) => /\d/.test(word.text) && !formText(word.text.trim(), line[at - 1]?.text.trim())).map(bare);
  if (!localLeft.every((word) => textLeft.has(word)) || ![...textLeft].every((word) => before.some((one) => bare(one) === word))) return undefined;
  const [x0, x1] = [codeWord.boxX + codeWord.boxWidth, last.boxX];
  if (x1 <= x0) return undefined;
  const middle = middleOf(codeWord);
  const reach = codeWord.boxHeight / 2 + step / 2;
  const words = lines.flat();
  const across = (box: Box): boolean => box.boxX < x1 && box.boxX + box.boxWidth > x0;
  const inRegion = words.filter((word) => word !== codeWord && word !== last && across(word) && Math.abs(middleOf(word) - middle) <= reach);
  const between = line.slice(codeAt + 1, -1);
  // a lone minus in the column where other rows print the form's "+" or "=" is the form's own sign: the
  // operator on another line that prints a listed code, never a "+" in a sentence elsewhere (#1278 review)
  const operators = lines.filter((other) => other !== line && other.some((word) => T1_CODES.has(codeIn(word.text)))).flatMap((other) => other.filter((word) => OPERATOR.test(word.text.trim())));
  const operatorMinus = (word: DocumentWord): boolean =>
    LONE_MINUS.test(word.text.trim()) && operators.some((other) => Math.abs(other.boxX - word.boxX) <= Math.max(word.boxWidth, other.boxWidth));
  const markOnly = (word: DocumentWord): boolean => (REGION_MARK.test(word.text.trim()) && !LONE_POINT.test(word.text.trim())) || operatorMinus(word);
  if (!between.every((word) => inRegion.includes(word)) || !inRegion.every(markOnly)) return undefined;
  const top = Math.min(codeWord.boxY, last.boxY);
  const bottom = Math.max(codeWord.boxY + codeWord.boxHeight, last.boxY + last.boxHeight);
  const checks: BlankProofChecks = {
    flanked: true,
    block: layout.blocks.some((block) => block.boxX <= x0 && block.boxX + block.boxWidth >= x1 && block.boxY <= middle && block.boxY + block.boxHeight >= middle),
    noHidden: !layout.hiddenBoxes.some((hidden) => across(hidden) && hidden.boxY < middle + reach && hidden.boxY + hidden.boxHeight > middle - reach),
    textWitness,
    leadersOrColumn: inRegion.some((word) => LEADER_DOTS.test(word.text)) || words.some((word) => Math.abs(middleOf(word) - middle) > reach && across(word) && amountWord(word.text)),
    besideRowNumber: false,
  };
  return {
    region: { boxX: x0, boxY: top, boxWidth: x1 - x0, boxHeight: bottom - top },
    line: { boxX: codeWord.boxX, boxY: top, boxWidth: x1 - codeWord.boxX, boxHeight: bottom - top },
    checks,
  };
};

// #1202 (group B): an amount line beside a proven blank is not its amount when both readings print
// it with exactly one amount and its own row number, another than ours, and the page words place the
// amount out of our region's band and nearer its own row number. Anything else keeps #1158's hold
type LocalNeighbour = { besideIt: boolean; rowNumber?: string };
const localNeighbours = (lines: readonly (readonly DocumentWord[])[], code: string, tail: string, step: number, page: PrintedPage): LocalNeighbour[] => {
  const at = lines.findIndex((line) => line.some((word) => codeIn(word.text) === code));
  const line = lines[at];
  const codeWord = line.find((word) => codeIn(word.text) === code);
  if (codeWord === undefined) return [];
  const middle = middleOf(codeWord);
  const reach = codeWord.boxHeight / 2 + step / 2;
  // as `besideAmountLine` finds it: no list code, an amount between our code and our row number
  const [left, right] = [codeWord.boxX + codeWord.boxWidth, line[line.length - 1].boxX + line[line.length - 1].boxWidth];
  const neighbourOf = (near: readonly DocumentWord[], skipped: boolean): LocalNeighbour[] => {
    const last = near[near.length - 1];
    const amounts = near.filter((word, k) => besideAmountWord(word.text, near[k - 1]?.text));
    const rowNumber = last.text.trim().replace(ROW_BULLETS, '');
    const ownRow = page.rowNumbers.has(last.id) && endsInRowColumn(last, page) && rowNumber !== tail;
    const belongs = amounts.every((word) => Math.abs(middleOf(word) - middle) > reach && Math.abs(middleOf(word) - middleOf(last)) < Math.abs(middleOf(word) - middle));
    const besideIt = !skipped && !near.some((word) => T1_CODES.has(codeIn(word.text))) && amounts.some((word) => word.boxX < right && word.boxX + word.boxWidth > left);
    // one amount carried to the next column ("= 1,234.56 ▶ 1,234.56") is one
    const values = new Set(amounts.map((word) => word.text.replace(WORD_EDGE, '')));
    return [{ besideIt, ...(ownRow && values.size === 1 && belongs ? { rowNumber } : {}) }];
  };
  return [-1, 1].flatMap((side) => {
    const near = lines[at + side];
    if (near === undefined || Math.abs(topOf(near) - topOf(line)) > NEIGHBOUR_STEPS * step) return [];
    // our label wrapped onto a line of words alone: the page text may print it on our line, so the
    // line past it is the text's neighbour, its own row read as the page words print it
    const past = lines[at + 2 * side];
    const wrapped = !near.some((word) => /\d/.test(word.text)) && past !== undefined && Math.abs(topOf(past) - topOf(near)) <= NEIGHBOUR_STEPS * step;
    return [...neighbourOf(near, false), ...(wrapped ? neighbourOf(past, true) : [])];
  });
};
const neighboursLetOff = (
  lines: readonly (readonly DocumentWord[])[],
  code: string,
  tail: string,
  step: number,
  page: PrintedPage,
  text: readonly SecondNeighbour[],
): boolean => {
  const local = localNeighbours(lines, code, tail, step, page);
  const localBeside = local.filter((near) => near.besideIt);
  const textBeside = text.filter((near) => near.bareAmount);
  if (localBeside.some((near) => near.rowNumber === undefined) || textBeside.some((near) => near.rowTail === undefined || near.rowTail === tail || near.amountCount !== 1)) return false;
  const rows = new Set([...localBeside.map((near) => near.rowNumber), ...textBeside.map((near) => near.rowTail)]);
  const localRows = new Set(local.flatMap((near) => (near.rowNumber === undefined ? [] : [near.rowNumber])));
  const textRows = new Set(text.flatMap((near) => (near.rowTail === undefined || near.rowTail === tail || near.amountCount !== 1 ? [] : [near.rowTail])));
  return rows.size > 0 && [...rows].every((row) => row !== undefined && localRows.has(row) && textRows.has(row));
};

// `only`: per page, the codes printed empty but for their row number; `beside`: those of them with
// an amount line beside them on either reading, held rather than blank (#1158)
// `labels`: the line's label before its code may cite the form (#1158's label rule)
// #1202's `proof`: the label rule with words naming a form or a line before the code, when both
// readings print them there, and the region read (`blankProof`); `proven` keeps each line's proof
const rowNumberOnly = (
  document: DocumentWords,
  reading: SecondReading,
  // labels = false,
  mode: RowNumberMode = 'plain',
  pageLayout?: ReadonlyMap<number, PageLayout>,
// ): { only: Map<number, Set<string>>; beside: Map<number, Set<string>> } => {
): { only: Map<number, Set<string>>; beside: Map<number, Set<string>>; proven: Map<number, Map<string, BlankProof>> } => {
  const labels = mode === 'label';
  const found = new Map<number, Set<string>>();
  const beside = new Map<number, Set<string>>();
  const provenOn = new Map<number, Map<string, BlankProof>>();
  const glued = gluedCentsProof(document.words);
  for (const { pageNumber, lines } of laidOut(document)) {
    // const tails = secondListedRowTails(reading, pageNumber, labels);
    const leftTails = mode === 'proof' ? secondLeftRowTails(reading, pageNumber) : new Map<string, { tail: string; left: Set<string> }>();
    const tails = mode === 'proof' ? new Map([...leftTails].map(([code, { tail }]) => [code, tail])) : secondListedRowTails(reading, pageNumber, labels);
    if (tails.size === 0) continue;
    const page = printedPage(lines, glued);
    const step = lineStep(lines);
    const textBeside = secondBesideAmount(reading, pageNumber);
    const proofs = new Map<string, BlankProof>();
    for (const [code, { tail, left }] of leftTails) {
      const proof = blankProof(lines, code, tail, left, page, step, pageLayout?.get(pageNumber));
      if (proof !== undefined && proven(proof.checks)) proofs.set(code, proof);
    }
    const only = [...tails].filter(([code, tail]) => {
      if (mode === 'proof') return proofs.has(code);
      const own = lines.filter((line) => line.some((word) => codeIn(word.text) === code));
      return (
        own.length > 0 &&
        own.every((line) => {
          const last = line[line.length - 1];
          const codeAt = line.findIndex((word) => codeIn(word.text) === code);
          const label = labels ? labelWords(line.map((word) => word.text.trim())) : [];
          const printed = (word: DocumentWord, at: number) =>
            /\d/.test(word.text) &&
            word !== last &&
            codeIn(word.text) !== code &&
            !formText(word.text.trim(), line[at - 1]?.text.trim()) &&
            !(at < codeAt && label[at] === true);
          return page.rowNumbers.has(last.id) && endsInRowColumn(last, page) && last.text.trim().replace(ROW_BULLETS, '') === tail && !line.some(printed);
        })
      );
    });
    if (only.length > 0) found.set(pageNumber, new Set(only.map(([code]) => code)));
    // const held = only.filter(
    //   ([code]) => textBeside.has(code) || lines.some((line, at) => line.some((word) => codeIn(word.text) === code) && besideAmountLine(lines, at, code, step)),
    // );
    const held = only.filter(([code, tail]) => {
      const besideIt = textBeside.has(code) || lines.some((line, at) => line.some((word) => codeIn(word.text) === code) && besideAmountLine(lines, at, code, step));
      const proof = proofs.get(code);
      if (!besideIt || mode !== 'proof' || proof === undefined) return besideIt;
      const letOff = neighboursLetOff(lines, code, tail, step, page, secondNeighbours(reading, pageNumber, code));
      if (letOff) proofs.set(code, { ...proof, checks: { ...proof.checks, besideRowNumber: true } });
      return !letOff;
    });
    if (held.length > 0) beside.set(pageNumber, new Set(held.map(([code]) => code)));
    if (proofs.size > 0) provenOn.set(pageNumber, proofs);
  }
  // return { only: found, beside };
  return { only: found, beside, proven: provenOn };
};

// #1202: what a proven blank needs beside the two readings: the page layouts, the codes beside a
// number no local rule read, the return's tax year (none while it is held), and the values read
// `printedOn`: each code the page words print as a line's own, per page, with each print's line and answer
// place, for the second reading (`PagePrintedCodes`)
type ProofInput = {
  pageLayout?: ReadonlyMap<number, PageLayout>;
  unreadOn?: ReadonlyMap<string, ReadonlySet<number>>;
  thisYear?: number | null;
  read?: readonly CheckedFact[];
  printedOn?: ReadonlyMap<number, PagePrintedCodes>;
};
const proofInputOf = (walked: Pick<T1Walk, 'unreadOn' | 'thisYear' | 'thisYearHeld' | 'printedOn'>, options: RowOptions): ProofInput => ({
  printedOn: walked.printedOn,
  pageLayout: options.pageLayout,
  unreadOn: walked.unreadOn,
  thisYear: walked.thisYearHeld ? null : walked.thisYear,
  read: options.read,
});

// a plain-digit one is no longer held; one the second doesn't show is held; a list line only the
// second shows filled becomes a held row placed at the local code word. Never clean on one source.
const crossChecked = (
  document: DocumentWords,
  rows: readonly T1Row[],
  second: readonly SecondPage[] | undefined,
  proofInput: ProofInput = {},
): {
  rows: T1Row[];
  second?: T1Second;
  shown: Set<string>;
  shownOn: Map<string, Set<number>>;
  paidOn: Map<string, Set<number>>;
  besideOn: Map<string, Set<number>>;
  heldOn: Map<string, Set<number>>;
  heldShown: Set<string>;
  // #1202: the lines let off their hold by a blank proof, with it, per page
  provenOn: Map<string, Map<number, BlankProof>>;
} => {
  const reading = secondReading(second ?? [], proofInput.printedOn);
  // list codes the second reading prints with an amount after them, on any page it has. #1004:
  // or any digits that are no row number, so a line it prints a number for never ends blank
  const shownOn = new Map<string, Set<number>>();
  const { only: rowNumbered, beside } = rowNumberOnly(document, reading);
  // #1158, CR-2 on #1174: a row-number-only line with an amount line beside it is held, but stays
  // out of `shownOn`, so #964 still answers it from a page that prints its amount
  const besideOn = new Map<string, Set<number>>();
  for (const [pageNumber, codes] of beside) for (const code of codes) besideOn.set(code, (besideOn.get(code) ?? new Set()).add(pageNumber));
  for (const pageNumber of reading.pages.keys()) {
    const digits = [...secondListedDigits(reading, pageNumber)].filter((code) => rowNumbered.get(pageNumber)?.has(code) !== true);
    for (const code of [...secondShown(reading, pageNumber), ...digits]) shownOn.set(code, (shownOn.get(code) ?? new Set()).add(pageNumber));
  }
  // #1158's label rule: a line whose only digits beside its code and row number are its label citing
  // the form ("Add lines 130 to 136") prints no amount. It stays in `shownOn`, so #964 and every
  // value are as before; it only stops holding the line, where no line beside it prints an amount
  // and no page has a row for its code
  // const labelled = rowNumberOnly(document, reading, true);
  const labelled = rowNumberOnly(document, reading, 'label');
  const hasRow = new Set(rows.map((row) => row.code));
  // #1202: a line held for its digits is let off when its blank is proven, nothing beside it prints
  // an amount, no page has a row for it (a value elsewhere is never overruled), no local rule left a
  // number unread on it, the return's tax year is read, and no value is read for it already
  const proof = rowNumberOnly(document, reading, 'proof', proofInput.pageLayout);
  const valued = new Set((proofInput.read ?? []).filter((fact) => fact.extractedValue.trim() !== '').flatMap((fact) => FIELD_CODE.exec(fact.fieldName)?.[1] ?? []));
  const provenOn = new Map<string, Map<number, BlankProof>>();
  const proofOf = (code: string, page: number): BlankProof | undefined =>
    proofInput.thisYear === null ||
    proofInput.thisYear === undefined ||
    proof.beside.get(page)?.has(code) === true ||
    hasRow.has(code) ||
    proofInput.unreadOn?.get(code)?.has(page) === true ||
    valued.has(code)
      ? undefined
      : proof.proven.get(page)?.get(code);
  const heldOn = new Map<string, Set<number>>();
  for (const [code, pages] of shownOn) {
    const held = [...pages].filter(
      (page) =>
        // a second lock: a code with a row is already caught by `lineEndings` and `heldEmptyFacts`
        hasRow.has(code) ||
        rowNumbered.get(page)?.has(code) === true ||
        labelled.only.get(page)?.has(code) !== true ||
        labelled.beside.get(page)?.has(code) === true,
    );
    // if (held.length > 0) heldOn.set(code, new Set(held));
    const stillHeld = held.filter((page) => {
      const found = rowNumbered.get(page)?.has(code) === true ? undefined : proofOf(code, page);
      if (found !== undefined) provenOn.set(code, (provenOn.get(code) ?? new Map<number, BlankProof>()).set(page, found));
      return found === undefined;
    });
    if (stillHeld.length > 0) heldOn.set(code, new Set(stillHeld));
  }
  // #1202 (group B): a row-number-only line held for an amount line beside it, which its proof lets off
  for (const [code, pages] of [...besideOn]) {
    const kept = [...pages].filter((page) => {
      const found = proofOf(code, page);
      if (found === undefined || !found.checks.besideRowNumber) return true;
      provenOn.set(code, (provenOn.get(code) ?? new Map<number, BlankProof>()).set(page, found));
      return false;
    });
    if (kept.length > 0) besideOn.set(code, new Set(kept));
    else besideOn.delete(code);
  }
  const heldShown = new Set(heldOn.keys());
  const shown = new Set(shownOn.keys());
  // and the pages where that amount is not nil: never a two-year page, where it can't tell this
  // year's column from last year's (L2, #835: the amount was last year's)
  const twoYearPages = new Set(rows.filter((row) => row.kind === COMPARATIVE).map((row) => row.page));
  const paidOn = new Map<string, Set<number>>();
  for (const pageNumber of reading.pages.keys())
    if (!twoYearPages.has(pageNumber)) for (const { code, amount } of secondAmounts(reading, pageNumber))
      if (Number(amount) !== 0) paidOn.set(code, (paidOn.get(code) ?? new Set()).add(pageNumber));
  // if (reading.pages.size === 0 && reading.sinPages === 0) return { rows: [...rows], shown, shownOn, paidOn, besideOn, heldOn, heldShown };
  if (reading.pages.size === 0 && reading.sinPages === 0) return { rows: [...rows], shown, shownOn, paidOn, besideOn, heldOn, heldShown, provenOn };
  const counts: T1Second = { pages: reading.pages.size, agreed: 0, onlyLocal: 0, onlySecond: 0, noPlace: 0, sinPages: reading.sinPages };
  const checked = rows.map((row) => {
    // a two-year summary's rows and dollars with no cents are held already: nothing to confirm
    if (row.kind !== PRIMARY || row.amount === null || row.flags.includes(CENTS_MISSING) || !reading.pages.has(row.page)) return row;
    const confirmed = secondConfirms(reading, row.page, row.code, centsForm(row.amount));
    if (confirmed !== undefined) {
      counts.agreed += 1;
      // the amount is agreed; a sign either reading prints against it still holds it
      const flags = row.flags.filter((flag) => flag !== PLAIN_DIGITS);
      return { ...row, flags: confirmed.signed && !flags.includes(MAY_BE_NEGATIVE) ? [...flags, MAY_BE_NEGATIVE] : flags };
    }
    counts.onlyLocal += 1;
    return { ...row, flags: [...row.flags, NOT_CONFIRMED] };
  });
  for (const pageNumber of reading.pages.keys()) {
    if (twoYearPages.has(pageNumber)) continue;
    for (const { code, amount } of secondFilled(reading, pageNumber)) {
      if (rows.some((row) => row.page === pageNumber && row.code === code)) continue;
      // the local word of the code, the form's print glued to it or not (codeOf)
      const codeWord = codeWordOn(document, pageNumber, code);
      if (codeWord === undefined) {
        counts.noPlace += 1;
        continue;
      }
      counts.onlySecond += 1;
      checked.push({
        code,
        codeWord,
        description: null,
        labelWords: [],
        amount: amount.amount,
        amountRaw: '',
        // no position comes with the second reading: the fact points at the line's code
        amountWords: [codeWord],
        flags: [SECOND_ONLY, ...(amount.signed ? [MAY_BE_NEGATIVE] : []), ...(amount.centsMissing ? [CENTS_MISSING] : [])],
        page: pageNumber,
        kind: PRIMARY,
        year: null,
      });
    }
  }
  // return { rows: checked, second: counts, shown, shownOn, paidOn, besideOn, heldOn, heldShown };
  return { rows: checked, second: counts, shown, shownOn, paidOn, besideOn, heldOn, heldShown, provenOn };
};

const right = (word: DocumentWord): number => word.boxX + word.boxWidth;
const codePoints = (text: string): number => [...text].length;

// t1.amount_span: the first amount printed with its cents in `words`, one word or two (a
// dollars|cents box, "2 358,00"), with where it was read, words [start, end). A bare whole
// number ("36") is never one.
export const amountSpan = (
  words: readonly DocumentWord[],
): { amount: string; start: number; end: number } | undefined => {
  const texts = words.map((word) => word.text);
  for (const [index, text] of texts.entries()) {
    const pair = texts.slice(index, index + 2);
    const two = pair.length === 2 && pair.every((piece) => DIGIT.test(piece));
    const tries: Array<[string, number]> = [
      ...(two ? [[pair.join(' '), index + 2] as [string, number]] : []),
      [text, index + 1],
    ];
    for (const [raw, end] of tries) {
      const pieces = pythonSplit(raw);
      const last = pieces[pieces.length - 1] ?? '';
      if (!CENTS.test(last) || (raw === text && DIGITS.test(text))) continue;
      const amount = money(raw, { splitBox: true });
      if (amount !== null) return { amount, start: index, end };
    }
  }
  return undefined;
};

// _box_dollars (rule 1): `words[at]` is the dollars half of a dollars|cents box, the cents a
// 2-digit word less than one of its characters to its right
const boxDollars = (
  words: readonly DocumentWord[],
  at: number,
  barred: ReadonlySet<string>,
): boolean => {
  if (at + 1 >= words.length || barrier(words[at + 1], barred)) return false;
  const [word, cents] = [words[at], words[at + 1]];
  if (!CENTS_HALF.test(cents.text)) return false;
  const read = amountSpan([word, cents]);
  if (read === undefined || read.start !== 0 || read.end !== 2) return false;
  const oneCharacter =
    (right(word) - word.boxX) / Math.max(codePoints(word.text), 1);
  return cents.boxX - right(word) < oneCharacter;
};

// #818: a line named in a sentence ("amount from line NNNNN of your return") ends the code before
// it, and is never a row itself, whatever amount is printed beside it. The form joins several
// named lines with "and", "or", "to" (French "et", "ou", "à") or a comma ("lines A and B",
// "lines A, B"): the later ones are named too, the same rule as t1-second's. Only a comma joins
// two numbers: a label that ends "(line A)" is followed by the row's own number.
const JOINS = /^(?:and|or|to|et|ou|à)$/i;
const ENDS_IN_COMMA = /,$/;
const namedInSentence = (words: readonly DocumentWord[], codes: readonly number[]): Set<number> => {
  const named = new Set<number>();
  for (const at of codes) {
    const before = at > 0 ? stripChars(words[at - 1].text, EDGE) : '';
    const listed = named.has(at - 1) && ENDS_IN_COMMA.test(words[at - 1].text);
    if (NAMES_LINE.test(before) || listed || (JOINS.test(before) && named.has(at - 2))) named.add(at);
  }
  return named;
};

// #1012: a code that carries on a sentence after a named one ("line A combined B", any language)
// may be named there or be its row's own: its amount is held, never dropped. The run is words
// with letters or a short number ("of Schedule 3"), within a tab of the code, a comma only last.
// It stops at a clause mark, a bracket closed, leaders or a code glued to what is before it.
const SENTENCE_GAP_CHARACTERS = 6;
const SHORT_NUMBER = /^\d{1,3}$/;
const STARTS_WITH_DIGIT = /^\d/;
const LETTER = /\p{L}/u;
const ENDS_CLAUSE = /[,.;:]$/;
const opensRun = (word: DocumentWord): boolean => !ENDS_CLAUSE.test(word.text) && !word.text.endsWith(')');
const runsOn = (between: readonly DocumentWord[]): boolean => {
  let depth = 0;
  for (const [index, word] of between.entries()) {
    const isWord = LETTER.test(word.text) && !DIGIT.test(word.text);
    if (!isWord && !SHORT_NUMBER.test(stripChars(word.text, EDGE))) return false;
    if (ENDS_CLAUSE.test(word.text) && !(index === between.length - 1 && word.text.endsWith(','))) return false;
    depth += (word.text.match(/\(/g) ?? []).length - (word.text.match(/\)/g) ?? []).length;
    if (depth < 0) return false;
  }
  return between.length > 0;
};
const withinTab = (word: DocumentWord, next: DocumentWord): boolean => {
  const character = word.boxWidth / Math.max(codePoints(word.text), 1);
  const gap = next.boxX - right(word);
  return gap > -character && gap < SENTENCE_GAP_CHARACTERS * character;
};
// `fromAbove`: the line before ends in such a sentence, so a code first on this line carries it on
const carriedInSentence = (words: readonly DocumentWord[], codes: readonly number[], named: ReadonlySet<number>, fromAbove: boolean): Set<number> => {
  const held = new Set<number>();
  for (const [k, at] of codes.entries()) {
    if (named.has(at) || !CODE.test(stripChars(words[at].text, EDGE)) || !STARTS_WITH_DIGIT.test(words[at].text)) continue;
    const previous = k > 0 ? codes[k - 1] : undefined;
    const carried =
      previous === undefined
        ? fromAbove && at === 0
        : (named.has(previous) || held.has(previous)) && opensRun(words[previous]) && runsOn(words.slice(previous + 1, at)) && withinTab(words[at - 1], words[at]);
    if (carried) held.add(at);
  }
  return held;
};
const endsInSentence = (words: readonly DocumentWord[], barred: ReadonlySet<string>): boolean => {
  const codes = codesOn(words, barred);
  const named = namedInSentence(words, codes);
  const held = carriedInSentence(words, codes, named, false);
  const last = codes.length > 0 ? codes[codes.length - 1] : undefined;
  return last !== undefined && (named.has(last) || held.has(last)) && opensRun(words[last]) && runsOn(words.slice(last + 1));
};

// _is_code (rule 1)
const isCode = (
  words: readonly DocumentWord[],
  at: number,
  barred: ReadonlySet<string>,
): boolean =>
  !barrier(words[at], barred) &&
  (codeOf(words[at].text) ?? subtractedCodeOf(words, at)) !== undefined &&
  !boxDollars(words, at, barred);

// _after: the words after the code, up to `end` or a masked or withheld word
const after = (
  words: readonly DocumentWord[],
  at: number,
  end: number,
  barred: ReadonlySet<string>,
): DocumentWord[] => {
  const found: DocumentWord[] = [];
  for (const word of words.slice(at + 1, end)) {
    if (barrier(word, barred)) break;
    found.push(word);
  }
  return found;
};

// _label (rule 3): `above` is the line above when it holds words only, else empty
const label = (
  words: readonly DocumentWord[],
  at: number,
  barred: ReadonlySet<string>,
  above: readonly DocumentWord[],
): DocumentWord[] => {
  let stop = at;
  for (
    let aside = beforeAside(words, stop, barred);
    aside !== undefined;
    aside = beforeAside(words, stop, barred)
  )
    stop = aside;
  let start = stop;
  while (start > 0 && !stopsLabel(words[start - 1], barred)) start -= 1;
  let found = words.slice(start, stop);
  if (start === 0 && continues(found)) found = [...above, ...found];
  return found.slice(pastUnopened(found));
};

// #1085: a page's print of line `code` as the rows read it: rule 3's label, the line's other
// words with no digit, and the line's place. `centre` (a height on the page) picks the print
// whose line holds it; else the first print, never one a sentence names ("see line NNNNN").
export const t1CodeOnPage = (
  lines: readonly DocumentWord[][],
  page: PrintedPage,
  code: string,
  centre: number | undefined,
): { label: DocumentWord[]; others: DocumentWord[]; lineNumber: number } | undefined => {
  const barred = new Set<string>();
  const prints = lines.flatMap((line, index) => {
    const words = withoutRowNumbers(line, page);
    return words.flatMap((word, at) =>
      (codeOf(word.text) ?? gluedCode(word.text, true)) === code && !(at > 0 && NAMES_LINE.test(stripChars(words[at - 1].text, EDGE))) ? [{ index, words, at }] : [],
    );
  });
  const holds = (line: readonly DocumentWord[]): boolean => centre !== undefined && line.some((word) => word.boxY <= centre && centre <= word.boxY + word.boxHeight);
  const found = prints.find(({ index }) => holds(lines[index])) ?? prints[0];
  if (found === undefined) return undefined;
  const { index, words, at } = found;
  const above = index > 0 ? lines[index - 1] : [];
  const own = label(words, at, barred, above.some((word) => stopsLabel(word, barred)) ? [] : above);
  // a label's last word the reader glued onto the code ("Adjusted federal tax41700=") is still the label's;
  // alone, with no label words before it ("Net13700"), it is too short to name the line
  const glued = GLUED_CODE.exec(stripChars(words[at].text, EDGE))?.[1] ?? '';
  return {
    label: glued.length > 1 && own.length > 0 ? [...own, { ...words[at], text: glued }] : own,
    others: words.filter((word, other) => other !== at && !/\d/.test(word.text) && !barrier(word, barred)),
    lineNumber: index + 1,
  };
};

// #818: one code's reading on a plain page. main's shapes first (a dollars word and a cents word
// against it, a decimal mark), then the software's (t1-printed.ts), whichever starts first.
type Reading = { amount: string; start: number; end: number; centsMissing: boolean; plainDigits: boolean; mayBeNegative: boolean; several?: boolean; inSentence?: boolean; sign?: OwnWordSign };

// #946: digits and their marks alone, a sign or a bracket aside: a piece a longer number can be
// split into by a space or by the reader
const NUMBER_PIECE = /^[-−(]?[\d.,]*\d[\d.,]*[-−)]?$/;
const FIRST_GROUP = /^\d{1,3}$/;
const SIGNED_FIRST_GROUP = /^[-−]?\d{1,3}$/;
const THREE_DIGIT_START = /^\d{3}(?:[.,]\d{2})?$/;
const GROUP = /^\d{3}$/;
const GROUP_WITH_CENTS = /^(\d{3}),(\d{2})$/;
// the next word starts less than two of this word's characters to its right: one printed space
const against = (word: DocumentWord, next: DocumentWord): boolean =>
  next.boxX - right(word) < (CENTS_GAP_CHARACTERS * word.boxWidth) / Math.max(codePoints(word.text), 1);
// a space apart and no more: a word printed over another is a second print, not a piece of it
const joins = (word: DocumentWord, next: DocumentWord): boolean =>
  against(word, next) && next.boxX - right(word) > -word.boxWidth / Math.max(codePoints(word.text), 1);

// #946 (PM, 17 Nov): one rule for a number piece to an amount's left, whatever it reads as: the
// word before it on the line, no more than four of its own characters away (the hundredth is the
// boxes' rounding). Farther off it is another print: a count, a box, a column.
const LEFT_PIECE_CHARACTERS = 4;
const near = (word: DocumentWord, next: DocumentWord): boolean => {
  const character = word.boxWidth / Math.max(codePoints(word.text), 1);
  const gap = next.boxX - right(word);
  return gap > -character && gap < (LEFT_PIECE_CHARACTERS + 0.01) * character;
};

// #946: a reading is the whole printed number or it is no reading. Number pieces near its left
// are part of the same print: thousands groups one space apart ending in comma cents are read
// whole (a minus on the first group kept), any other run is a number no rule reads. A piece with
// a mark or four digits against its right is one too; a small bare number there is the form's
// own (a row, a box). `floor`: words before it belong to another amount (a two-year page's other
// column). `beforeColumn`: a whole amount after it is the next column's, not a piece.
const wholeNumber = (
  words: readonly DocumentWord[],
  line: readonly DocumentWord[],
  read: Reading,
  floor = 0,
  beforeColumn = false,
): Reading | typeof NOT_WHOLE => {
  const piece = (word: DocumentWord): boolean =>
    NUMBER_PIECE.test(word.text.trim()) && !namesALine(word) && !afterLine(line, word);
  const after = words[read.end];
  const nextColumn = beforeColumn && after !== undefined && amountSpan([after]) !== undefined;
  // bare digits, then a word starting with exactly three one space on: thousands groups of one
  // amount as likely as a column, so no reading
  if (nextColumn && FIRST_GROUP.test(words[read.end - 1].text.trim()) && THREE_DIGIT_START.test(after.text.trim()) && joins(words[read.end - 1], after))
    return NOT_WHOLE;
  if (after !== undefined && !nextColumn && piece(after) && joins(words[read.end - 1], after) && !FIRST_GROUP.test(after.text.trim()))
    return NOT_WHOLE;
  let start = read.start;
  while (start > floor && piece(words[start - 1]) && near(words[start - 1], words[start])) start -= 1;
  // PM, 17 Nov: farther than that, a bare group of one to three digits before a number whose own
  // first group is exactly three digits could be one amount printed wide ("1     200,00"): which
  // it is isn't known, at any distance. The line's own number and the row numbers are not in `words`.
  const before = start > floor ? words[start - 1] : undefined;
  const printedWide =
    before !== undefined &&
    piece(before) &&
    SIGNED_FIRST_GROUP.test(before.text.trim()) &&
    THREE_DIGIT_START.test(words[start].text.trim()) &&
    words[start].boxX > right(before);
  if (printedWide) return NOT_WHOLE;
  if (start === read.start) return read;
  const run = words.slice(start, read.end);
  const texts = run.map((word) => word.text.trim());
  const cents = GROUP_WITH_CENTS.exec(texts[texts.length - 1]);
  const spaced = run.every((word, at) => at === 0 || joins(run[at - 1], word));
  const grouped = spaced && cents !== null && SIGNED_FIRST_GROUP.test(texts[0]) && texts.slice(1, -1).every((text) => GROUP.test(text));
  if (!grouped) return NOT_WHOLE;
  const sign = /^\d/.test(texts[0]) ? '' : '-';
  const dollars = `${texts.slice(0, -1).join('').replace(/^\D/, '')}${cents[1]}`.replace(/^0+(?=\d)/, '');
  return { ...read, amount: `${sign}${dollars}.${cents[2]}`, start, centsMissing: false, plainDigits: false };
};

const NOT_WHOLE = 'notWhole';

// main's amount_span from word `from` on, with one change (#946): two words are one amount with
// the second holding cents of its own only as thousands groups ending in comma cents, one space
// apart. With a point ("2 400.00"), or farther apart, the second word is read alone, and the
// first is a piece to its left or it is not, by the one rule.
const spanFrom = (words: readonly DocumentWord[], from: number): { amount: string; start: number; end: number } | undefined => {
  for (let at = from; at < words.length; ) {
    const found = amountSpan(words.slice(at));
    if (found === undefined) return undefined;
    const span = { amount: found.amount, start: at + found.start, end: at + found.end };
    if (span.end - span.start === 1) return span;
    const [first, second] = [words[span.start], words[span.start + 1]];
    if (!/[.,]/.test(second.text)) return span;
    if (against(first, second) && SIGNED_FIRST_GROUP.test(first.text.trim()) && GROUP_WITH_CENTS.test(second.text.trim())) return span;
    at = span.start + 1;
  }
  return undefined;
};

const readAmount = (
  words: readonly DocumentWord[],
  page: PrintedPage,
  line: readonly DocumentWord[] = words,
): Reading | typeof NOT_WHOLE | undefined => {
  const mains = spanFrom(words, 0);
  // two words are dollars and cents only when the cents sit against the dollars: a small number
  // far to the right is the form's row number
  const apart = mains !== undefined && mains.end - mains.start === 2 && !against(words[mains.start], words[mains.start + 1]);
  const main = mains === undefined || apart ? undefined : mains;
  const printed = printedAmount(words, page, (digits) => T1_CODES.has(digits));
  if (printed !== undefined && (main === undefined || printed.start < main.start))
    return wholeNumber(words, line, printed);
  return main === undefined ? undefined : wholeNumber(words, line, { ...main, centsMissing: false, plainDigits: false, mayBeNegative: false });
};

// Measured on a real return: five digits that are a line of the list, with an operator or a bar
// against them, are a line named in a sum ("line A + line B"), not an amount and not a number
// left unread.
const namesALine = (word: DocumentWord): boolean =>
  /^\D*\d{5}\D*$/.test(word.text.trim()) && T1_CODES.has(word.text.replace(/\D/g, ''));
// digits right after the word "line" ("ligne" in French) name a line too, whatever they are
const afterLine = (line: readonly DocumentWord[], word: DocumentWord): boolean => {
  const at = line.indexOf(word);
  return at > 0 && NAMES_LINE.test(stripChars(line[at - 1].text, EDGE));
};
// The answer cell's place (measured on one layout: the cell starts about 9 of the line number's
// characters after it, the description about 21). What is printed there is never a sentence.
const CELL_REACH_CHARACTERS = 15;
const inCell = (codeWord: DocumentWord, word: DocumentWord): boolean =>
  word.boxX - right(codeWord) < (CELL_REACH_CHARACTERS * codeWord.boxWidth) / Math.max(codePoints(codeWord.text), 1);
const inSentence = (words: readonly DocumentWord[], word: DocumentWord, codeWord: DocumentWord): boolean => {
  if (!NO_AMOUNT_SHAPES.some((shape) => shape.test(stripChars(word.text.trim(), SENTENCE_STOPS, 'right')))) return false;
  const at = words.indexOf(word);
  let start = at;
  while (start > 0 && against(words[start - 1], words[start])) start -= 1;
  if (inCell(codeWord, words[start])) return false;
  const marked = [words[at - 1], words[at + 1]].some((beside, k) => beside !== undefined && MONEY_MARK.test(beside.text.trim()) && (k === 0 ? against(beside, word) : against(word, beside)));
  if (marked) return false;
  const lettered = words.slice(start, at).filter((other) => WORD_OF_LETTERS.test(other.text) && !MONEY_MARK.test(other.text.trim()));
  return lettered.length > 1 || lettered.some((other) => LONG_WORD.test(other.text));
};
// `codeWord`: the line's own number. Left out for the words before an amount that was found:
// nothing there is excused, a number in front of the amount leaves it unknown which is the line's.
const unreadNumber = (words: readonly DocumentWord[], line: readonly DocumentWord[], codeWord?: DocumentWord): boolean =>
  holdsUnreadNumber(words.filter((word) => !namesALine(word) && !afterLine(line, word) && (codeWord === undefined || !inSentence(words, word, codeWord))));
// #946: something printed in a code's words that set out to be a number and is none the rules
// read: digits joined by a mark or a stray character, or digit groups a space apart. A bare
// small number, a rate ("15%") and a sum in a sentence ("$2,000") are not.
const JOINED_DIGITS = /^[-−(]?\d+[^\d\s%]+\d/;
const numberAttempt = (words: readonly DocumentWord[], line: readonly DocumentWord[], codeWord: DocumentWord): boolean => {
  const own = words.filter((word) => !namesALine(word) && !afterLine(line, word) && !inSentence(words, word, codeWord));
  return own.some((word, at) => {
    const text = word.text.trim();
    if (text.includes('%')) return false;
    const next = own[at + 1];
    const spaced = FIRST_GROUP.test(text) && next !== undefined && GROUP.test(next.text.trim()) && against(word, next);
    return JOINED_DIGITS.test(text) || spaced;
  });
};

// #951: a minus, dash or hyphen printed as its own word right before or after the amount, or a
// bracket as its own word on either side (one or two of them as one word: "--", "(-"). The print
// may mean a negative amount: the amount is kept as read and held, never flipped.
// PM, 17 Nov, from the count on real returns: only within four characters of the amount, and
// never a mark against the line's own number: that is the form's own "subtract" sign.
// hyphen-minus, the hyphen, the hyphen that does not break, the short and long dash, the minus sign
const DASHES = [
  String.raw`\-`,
  String.raw`\u2010`,
  String.raw`\u2011`,
  String.raw`\u2013`,
  String.raw`\u2014`,
  String.raw`\u2212`,
].join('');
const MARK_BEFORE = new RegExp(`^[(${DASHES}]{1,3}$`);
const MARK_AFTER = new RegExp(`^[)${DASHES}]{1,3}$`);
type Mark = 'minus' | 'bracket';
// `held`: a mark that counts. `far`, `againstCode`: one seen that does not, the amount as it was.
// `heldAtCode`: a held one whose mark also stands against the line's number.
export type OwnWordSign = { before?: Mark; after?: Mark; held: boolean; far: boolean; againstCode: boolean; heldAtCode: boolean };
const ownWordSign = (words: readonly DocumentWord[], read: Pick<Reading, 'start' | 'end'>, codeWord: DocumentWord): OwnWordSign | undefined => {
  const [first, last] = [words[read.start], words[read.end - 1]];
  const [before, after] = [words[read.start - 1] as DocumentWord | undefined, words[read.end] as DocumentWord | undefined];
  const kind = (text: string): Mark => (/[()]/.test(text) ? 'bracket' : 'minus');
  const left = before !== undefined && MARK_BEFORE.test(before.text.trim()) ? before : undefined;
  const rightMark = after !== undefined && MARK_AFTER.test(after.text.trim()) ? after : undefined;
  if (left === undefined && rightMark === undefined) return undefined;
  // #960 (PM, 17 Nov): on a tight line the mark is against the number and near the amount. The
  // two rules disagree, so it is held: the form's subtract sign is let off only far from the amount
  const leftHeld = left !== undefined && near(left, first);
  const atCode = left !== undefined && read.start === 1 && against(codeWord, left);
  const againstCode = atCode && !leftHeld;
  const rightHeld = rightMark !== undefined && near(last, rightMark);
  return {
    ...(left !== undefined && leftHeld ? { before: kind(left.text) } : {}),
    ...(rightMark !== undefined && rightHeld ? { after: kind(rightMark.text) } : {}),
    held: leftHeld || rightHeld,
    far: (left !== undefined && !againstCode && !leftHeld) || (rightMark !== undefined && !rightHeld),
    againstCode,
    heldAtCode: atCode && leftHeld,
  };
};

// why a place counts as unread: no whole reading of what is printed (`notWhole`), a word that
// set out to be a number (`attempt`), five digits in the amount's place (`amountPlace`), a number
// shape among the words (`number`), or no whole reading on a two-year page (`twoYear`)
export type UnreadWhy = 'notWhole' | 'attempt' | 'amountPlace' | 'number' | 'twoYear';
type CodeOnLine = {
  codeAt: number;
  // the code's own words, row number gone
  own: DocumentWord[];
  read: Reading | undefined;
  // #946: a number is printed in the amount's place that no rule reads whole
  notRead: boolean;
  // which rule said so: no whole reading, or a word that set out to be a number
  why?: UnreadWhy;
};

// Every code on one printed line of a plain page, with its reading. In a document that glues its
// cents, five digits that are no line number on the list are never a code: beside the row number
// they are the amount of the code before them, anywhere else a number no rule reads (held).
export const lineCodes = (
  line: readonly DocumentWord[],
  barred: ReadonlySet<string>,
  page: PrintedPage,
  above: readonly DocumentWord[] = [],
): { words: DocumentWord[]; codes: CodeOnLine[] } => {
  const words = withoutRowNumbers(line, page);
  const found: CodeOnLine[] = [];
  const candidates = codesOn(words, barred);
  const accepted: number[] = [];
  for (const at of candidates) {
    // a print that glues its cents writes small amounts as plain digits: five of them that are no
    // line of the list are an amount (or stray print), never a code, wherever they sit
    const notCode = page.gluedCents && !T1_CODES.has(codeIn(words[at].text));
    // #873 (CR-2's N1): a number taken for a line only by the minus glued after it, standing in
    // the amount's place against the row number, is an amount: a negative one that happens to
    // equal a line number. Taking it would end that line blank, and a blank counts as 0 in a sum.
    const amountPlaced = codeOf(words[at].text) === undefined && besideRowNumber(words[at], page);
    // #946: five digits that are no line of the list, in the amount's place right after a code:
    // that code's amount printed without its cents, a number no rule reads (the line ends held)
    const amountOfCodeBefore =
      accepted.length > 0 && accepted[accepted.length - 1] === at - 1 && !T1_CODES.has(codeIn(words[at].text)) && besideRowNumber(words[at], page);
    if (!notCode && !amountPlaced && !amountOfCodeBefore) accepted.push(at);
  }
  const named = namedInSentence(words, accepted);
  const held = carriedInSentence(words, accepted, named, above.length > 0 && endsInSentence(withoutRowNumbers(above, page), barred));
  for (const [k, at] of accepted.entries()) {
    if (named.has(at)) continue;
    const own = after(words, at, accepted[k + 1] ?? words.length, barred);
    const found1 = readAmount(own, page, words);
    if (found1 === NOT_WHOLE) {
      found.push({ codeAt: at, own, read: undefined, notRead: true, why: 'notWhole' });
      continue;
    }
    // plain digits right after the word "line" are a line named in a sentence, never an amount
    const read = found1?.plainDigits === true && afterLine(words, own[found1.start]) ? undefined : found1;
    // a number no rule reads sits before the amount found: which of the two is the code's own
    // amount is not known, so neither is read (the line ends held)
    const passed = read !== undefined && unreadNumber(own.slice(0, read.start), words);
    // another amount after it, before the next code: a table's columns, whose is the line's isn't known
    const several = read !== undefined && readAmount(own.slice(read.end), page, words) !== undefined;
    const kept =
      passed || read === undefined ? undefined : { ...read, several, inSentence: held.has(at), sign: ownWordSign(own, read, words[at]), mayBeNegative: read.mayBeNegative || ownWordSign(own, read, words[at])?.held === true };
    const attempt = kept === undefined && numberAttempt(own, words, words[at]);
    found.push({ codeAt: at, own, read: kept, notRead: attempt, ...(passed ? { why: 'number' as const } : attempt ? { why: 'attempt' as const } : {}) });
  }
  return { words, codes: found };
};

// _line_rows (rules 1 to 3): each code on one printed line that has an amount
const lineRows = (
  line: readonly DocumentWord[],
  barred: ReadonlySet<string>,
  above: readonly DocumentWord[],
  page: PrintedPage = NO_PRINTED_PAGE,
): Array<{
  codeWord: DocumentWord;
  amount: string;
  centsMissing: boolean;
  plainDigits: boolean;
  mayBeNegative: boolean;
  several: boolean;
  inSentence: boolean;
  amountWords: DocumentWord[];
  labelWords: DocumentWord[];
}> => {
  const wordsAbove = above.some((word) => stopsLabel(word, barred))
    ? []
    : above;
  const { words, codes } = lineCodes(line, barred, page, above);
  return codes.flatMap(({ codeAt, own, read }) =>
    read === undefined
      ? []
      : [
          {
            codeWord: words[codeAt],
            amount: read.amount,
            centsMissing: read.centsMissing,
            plainDigits: read.plainDigits,
            mayBeNegative: read.mayBeNegative,
            several: read.several === true,
            inSentence: read.inSentence === true,
            amountWords: own.slice(read.start, read.end),
            labelWords: label(words, codeAt, barred, wordsAbove),
          },
        ],
  );
};

type Column = { x0: number; x1: number; year: number };
// header -1 and no columns: a comparison whose years can't be read; `yearsShown` false (#1013): no
// year-like heading at all, so its two columns may not be years
// `heldWhole` (#1182): a page main holds whole; `titles`: its heading's other words ("Change")
type TwoYear = { header: number; columns: Column[]; yearsShown?: boolean; byOrder?: boolean; heldWhole?: boolean; titles?: Span[] };
type Span = { x0: number; x1: number };
type Laid = { pageNumber: number; lines: DocumentWord[][] };

const codesOn = (
  words: readonly DocumentWord[],
  barred: ReadonlySet<string>,
): number[] =>
  words
    .map((_, index) => index)
    .filter((index) => isCode(words, index, barred));

// _amount_spans: every amount in `words`, left to right, each as its words
const amountSpans = (words: readonly DocumentWord[]): DocumentWord[][] => {
  const found: DocumentWord[][] = [];
  let at = 0;
  for (
    let read = amountSpan(words);
    read !== undefined;
    read = amountSpan(words.slice(at))
  ) {
    found.push(words.slice(at + read.start, at + read.end));
    at += read.end;
  }
  return found;
};

const amountsAfterCodes = (
  words: readonly DocumentWord[],
  barred: ReadonlySet<string>,
): DocumentWord[][][] => {
  const codes = codesOn(words, barred);
  return codes.map((at, k) =>
    amountSpans(after(words, at, codes[k + 1] ?? words.length, barred)),
  );
};

// _header: two or more different years ending a line with no code, amount or barrier;
// "Amounts carried from 2024 to 2025" ends in one year, and is a label
const header = (
  words: readonly DocumentWord[],
  barred: ReadonlySet<string>,
): Column[] | undefined => {
  if (
    words.some(
      (_, at) => barrier(words[at], barred) || isCode(words, at, barred),
    )
  )
    return undefined;
  if (amountSpan(words) !== undefined) return undefined;
  const columns: Column[] = [];
  for (const word of [...words].reverse()) {
    const found = YEAR.exec(
      pythonStrip(word.text).replace(YEAR_END_PUNCTUATION, ''),
    );
    if (found === null) break;
    columns.unshift({ x0: word.boxX, x1: right(word), year: Number(found[1]) });
  }
  const years = new Set(columns.map((column) => column.year));
  return columns.length >= 2 && years.size === columns.length
    ? columns
    : undefined;
};

// #1182: a comparison's heading may print its years before other column titles ("2025 2024
// Change") or with marks between them ("2025 $ 2024 $"): the last run of two or more years with
// no word between them. "Amounts carried from 2024 to 2025" has a word between, and is a label
const headerAnywhere = (
  words: readonly DocumentWord[],
  barred: ReadonlySet<string>,
): Column[] | undefined => {
  if (words.some((_, at) => barrier(words[at], barred) || isCode(words, at, barred)) || amountSpan(words) !== undefined) return undefined;
  let run: Column[] = [];
  let last: Column[] = [];
  for (const word of words) {
    const text = pythonStrip(word.text).replace(YEAR_END_PUNCTUATION, '');
    const found = YEAR.exec(text);
    if (found !== null) run.push({ x0: word.boxX, x1: right(word), year: Number(found[1]) });
    else if (/[\p{L}\p{N}]/u.test(text)) {
      if (run.length >= 2) last = run;
      run = [];
    }
  }
  const columns = run.length >= 2 ? run : last;
  return columns.length >= 2 && new Set(columns.map((column) => column.year)).size === columns.length ? columns : undefined;
};

const over = (
  amount: readonly DocumentWord[],
  columns: readonly Column[],
): Column[] => {
  const x0 = Math.min(...amount.map((word) => word.boxX));
  const x1 = Math.max(...amount.map(right));
  return columns.filter((column) => column.x0 < x1 && x0 < column.x1);
};

const centre = (span: Span): number => (span.x0 + span.x1) / 2;
const spanOf = (words: readonly DocumentWord[]): Span => ({ x0: Math.min(...words.map((word) => word.boxX)), x1: Math.max(...words.map(right)) });
const apart = (left: Span, other: Span): number => Math.abs(centre(left) - centre(other));

// CR-2 on #1185: an amount is its year's by place only when it is over no other year, over its own
// or within half the years' gap of it, and nearer it than any other heading word ("Change")
const underOwnYear = (amount: readonly DocumentWord[], column: Column, columns: readonly Column[], titles: readonly Span[], found: readonly Column[]): boolean => {
  const span = spanOf(amount);
  const near = apart(span, column);
  const halfGap = Math.min(...columns.slice(1).map((one, at) => apart(one, columns[at]))) / 2;
  return (
    found.every((one) => one === column) &&
    (found.includes(column) || near <= halfGap) &&
    [...columns, ...titles].every((other) => other === column || apart(span, other) > near)
  );
};

// CR-2 C15 on #1185: amounts spaced unlike the years are another column's, a third untitled one
const SPACING_SLACK = 0.2;
const spacedAsYears = (amounts: readonly DocumentWord[][], columns: readonly Column[]): boolean =>
  amounts.slice(1).every((amount, at) => {
    const yearsGap = apart(columns[at + 1], columns[at]);
    return yearsGap > 0 && Math.abs(apart(spanOf(amount), spanOf(amounts[at])) / yearsGap - 1) <= SPACING_SLACK;
  });

// each amount's one column. `byOrder` (#1182): a row printing one amount per year column, each
// under its own year by place, takes them left to right, as a heading set off the amounts' edges
// still orders them; any other row only by `over`
const columnsOf = (amounts: readonly DocumentWord[][], columns: readonly Column[], byOrder: boolean, titles: readonly Span[] = []): Array<Column | undefined> => {
  const found = amounts.map((amount) => over(amount, columns));
  const ordered = byOrder && amounts.length === columns.length && spacedAsYears(amounts, columns) && amounts.every((amount, index) => underOwnYear(amount, columns[index], columns, titles, found[index]));
  return ordered ? [...columns] : found.map((one) => (one.length === 1 ? one[0] : undefined));
};

const titlesOf = (words: readonly DocumentWord[]): Span[] =>
  words.filter((word) => {
    const text = pythonStrip(word.text).replace(YEAR_END_PUNCTUATION, '');
    return !YEAR.test(text) && /[\p{L}\p{N}]/u.test(text);
  }).map((word) => spanOf([word]));

// the first heading `read` finds whose columns a later code row's amounts sit under
const boundHeader = (
  lines: readonly DocumentWord[][],
  barred: ReadonlySet<string>,
  titled: boolean,
  read: (words: readonly DocumentWord[], barred: ReadonlySet<string>) => Column[] | undefined,
  byOrder: boolean,
): TwoYear | undefined => {
  for (const [at, words] of lines.entries()) {
    const columns = read(words, barred);
    if (columns === undefined) continue;
    const rows = lines.slice(at + 1).flatMap((later) => amountsAfterCodes(later, barred));
    // a row with more amounts than years prints a column with no year ("Change"): order tells nothing
    const ordered = byOrder && rows.every((amounts) => amounts.length <= columns.length);
    const titles = ordered ? titlesOf(words) : [];
    const bound = rows.map((amounts) => new Set(columnsOf(amounts, columns, ordered, titles).flatMap((column) => (column === undefined ? [] : [column.year]))));
    if (
      bound.some((years) => years.size >= 2) ||
      (titled && bound.some((years) => years.size > 0))
    )
      return { header: at, columns, ...(ordered ? { byOrder: ordered, titles } : {}) };
  }
  return undefined;
};

// _two_year (rule 6): the page's layout, or none: a page read by rules 1 to 5
// `knownYear`: the return's tax year, read and not held; with none, no page is read the wider way
const twoYear = (
  lines: readonly DocumentWord[][],
  barred: ReadonlySet<string>,
  knownYear: number | null = null,
): TwoYear | undefined => {
  const titled = lines
    .slice(0, TITLE_LINES)
    .some((words) =>
      words.some((word) =>
        TWO_YEAR_TITLE.has(
          stripChars(word.text, DESCRIPTION_EDGE).toLowerCase(),
        ),
      ),
    );
  const found = boundHeader(lines, barred, titled, header, false);
  if (found !== undefined) return found;
  const twoAmounts = lines
    .flatMap((words) => amountsAfterCodes(words, barred))
    .filter((amounts) => amounts.length >= 2).length;
  if (!titled || twoAmounts < 2) return undefined;
  // #1182: only a comparison main holds whole is read the wider way, so no page it reads moves;
  // and only with the tax year known, the one column that may give a value
  const wider = knownYear === null ? undefined : boundHeader(lines, barred, titled, (words, wall) => header(words, wall) ?? headerAnywhere(words, wall), true);
  return { ...(wider ?? { header: -1, columns: [], yearsShown: lines.some((words) => yearLikeHeading(words, barred)) }), heldWhole: true };
};

// #1013 (product ruling): evidence of years for the fallback above: a heading line, as `header` reads one,
// ending in two or more words that read as years once O, I and l are read as digits ("2O24 2O25")
const YEAR_LIKE = /^[0-9OoIl]{4}$/;
const LOOK_ALIKE_DIGITS: Readonly<Record<string, string>> = { O: '0', o: '0', I: '1', l: '1' };
const yearLike = (text: string): boolean => {
  const word = pythonStrip(text).replace(YEAR_END_PUNCTUATION, '').replace(/^\(|\)$/g, '');
  if (!YEAR_LIKE.test(word) || word.replace(/[^0-9]/g, '').length < 2) return false;
  const year = Number(word.replace(/[OoIl]/g, (letter) => LOOK_ALIKE_DIGITS[letter]));
  return year >= 1990 && year <= 2099;
};
const yearLikeHeading = (words: readonly DocumentWord[], barred: ReadonlySet<string>): boolean => {
  if (words.some((_, at) => barrier(words[at], barred) || isCode(words, at, barred)) || amountSpan(words) !== undefined) return false;
  let trailing = 0;
  for (const word of [...words].reverse()) {
    if (!yearLike(word.text)) break;
    trailing += 1;
  }
  return trailing >= 2;
};

// #946 (CR-2's P1-1): every amount in a code's words on a two-year page, each the whole printed
// number: the same check as a plain page, a piece looked for only after the amount before it.
// One number no rule reads whole and the code has no amounts at all.
const wholeSpans = (own: readonly DocumentWord[], line: readonly DocumentWord[], codeWord: DocumentWord): Reading[] | typeof NOT_WHOLE => {
  const found: Reading[] = [];
  for (let at = 0; ; ) {
    const span = spanFrom(own, at);
    if (span === undefined) return found;
    const whole = wholeNumber(own, line, { ...span, centsMissing: false, plainDigits: false, mayBeNegative: false }, at, true);
    if (whole === NOT_WHOLE) return NOT_WHOLE;
    found.push({ ...whole, sign: ownWordSign(own, whole, codeWord), mayBeNegative: ownWordSign(own, whole, codeWord)?.held === true });
    at = whole.end;
  }
};

// _two_year_line: one entry per amount after each code, with the one column it is over.
// `unread`: the codes with a number in an amount's place that is not read whole.
const twoYearLine = (
  words: readonly DocumentWord[],
  barred: ReadonlySet<string>,
  above: readonly DocumentWord[],
  layout: TwoYear,
): {
  amounts: Array<{ codeAt: number; amountWords: DocumentWord[]; amount: string; mayBeNegative: boolean; inSentence: boolean; sign: OwnWordSign | undefined; labelWords: DocumentWord[]; column: Column | undefined }>;
  unread: Array<{ codeAt: number; own: DocumentWord[] }>;
  // the codes with no amount after them
  quiet: Array<{ codeAt: number; own: DocumentWord[] }>;
} => {
  const codes = codesOn(words, barred);
  const wordsAbove = above.some((word) => stopsLabel(word, barred))
    ? []
    : above;
  const named = namedInSentence(words, codes);
  const held = carriedInSentence(words, codes, named, above.length > 0 && endsInSentence(above, barred));
  const unread: Array<{ codeAt: number; own: DocumentWord[] }> = [];
  const quiet: Array<{ codeAt: number; own: DocumentWord[] }> = [];
  const amounts = codes.flatMap((at, k) => {
    if (named.has(at)) return [];
    const labelWords = label(words, at, barred, wordsAbove);
    const own = after(words, at, codes[k + 1] ?? words.length, barred);
    const spans = wholeSpans(own, words, words[at]);
    if (spans === NOT_WHOLE) {
      unread.push({ codeAt: at, own });
      return [];
    }
    if (spans.length === 0) quiet.push({ codeAt: at, own });
    const placed = columnsOf(spans.map((span) => own.slice(span.start, span.end)), layout.columns, layout.byOrder === true, layout.titles);
    return spans.map((span, index) => {
      const amountWords = own.slice(span.start, span.end);
      return {
        codeAt: at,
        amountWords,
        amount: span.amount,
        mayBeNegative: span.mayBeNegative,
        inSentence: held.has(at),
        sign: span.sign,
        labelWords,
        column: placed[index],
      };
    });
  });
  return { amounts, unread, quiet };
};

// _tax_year: the model's t1.tax_year, the year a two-year page's own column is
const taxYear = (read: readonly CheckedFact[]): number | null => {
  const fact = read.find(
    (candidate) =>
      candidate.fieldName === TAX_YEAR_FIELD &&
      candidate.partyIndex === undefined &&
      candidate.extractedValue !== '',
  );
  const found = fact === undefined ? null : YEAR.exec(fact.extractedValue);
  return found === null ? null : Number(found[1]);
};

const taxYearHeld = (read: readonly CheckedFact[]): boolean =>
  read.some((candidate) => candidate.fieldName === TAX_YEAR_FIELD && candidate.partyIndex === undefined && (candidate.holdReason ?? '') !== '');

// _own_amounts: each code the return's own pages (no two-year page) print, with its amounts
const ownAmounts = (
  laid: readonly Laid[],
  layouts: ReadonlyArray<TwoYear | undefined>,
  barred: ReadonlySet<string>,
  pages: readonly PrintedPage[],
): Map<string, Set<string>> => {
  const own = new Map<string, Set<string>>();
  for (const [index, { lines }] of laid.entries()) {
    if (layouts[index] !== undefined) continue;
    for (const [at, words] of lines.entries()) {
      for (const { codeWord, amount } of lineRows(
        words,
        barred,
        at > 0 ? lines[at - 1] : [],
        pages[index],
      )) {
        const code = codeIn(codeWord.text);
        own.set(code, (own.get(code) ?? new Set()).add(centsForm(amount)));
      }
    }
  }
  return own;
};

const plainRow = (
  page: number,
  codeWord: DocumentWord,
  amountWords: DocumentWord[],
  labelWords: DocumentWord[],
  read: { amount: string; centsMissing: boolean; plainDigits: boolean; mayBeNegative: boolean; several?: boolean; inSentence?: boolean } | undefined = undefined,
): T1Row => {
  const code = codeIn(codeWord.text);
  const amount = read?.amount ?? amountSpan(amountWords)?.amount ?? null;
  const description = stripChars(
    pythonSplit(labelWords.map((word) => word.text).join(' ')).join(' '),
    DESCRIPTION_EDGE,
  );
  return {
    code,
    codeWord,
    description: description === '' ? null : description,
    labelWords,
    amount,
    amountRaw: amountWords.map((word) => word.text).join(' '),
    amountWords,
    flags: [
      ...(read?.centsMissing === true ? [CENTS_MISSING] : []),
      ...(read?.plainDigits === true ? [PLAIN_DIGITS] : []),
      ...(read?.mayBeNegative === true ? [MAY_BE_NEGATIVE] : []),
      ...(read?.several === true ? [SEVERAL_AMOUNTS] : []),
      ...(read?.inSentence === true ? [IN_SENTENCE] : []),
      ...(amount !== null && codeOf(codeWord.text) === undefined && gluedCode(codeWord.text, true) !== undefined ? [MINUS_ON_NUMBER] : []),
      ...(T1_CODES.has(code) ? [] : [NOT_ON_LIST]),
    ],
    page,
    kind: PRIMARY,
    year: null,
  };
};

// _two_year_row: one amount's row on a two-year page, or none: this year's twin of a line the
// return prints, to the cent
const twoYearRow = (
  row: T1Row,
  column: Column | undefined,
  layout: TwoYear,
  thisYear: number | null,
  own: ReadonlyMap<string, ReadonlySet<string>>,
): T1Row | undefined => {
  if (column === undefined) {
    const flags =
      layout.columns.length > 0
        ? [...new Set([...row.flags, CONFLICT])]
        : layout.yearsShown === false
          ? [...new Set([...row.flags, NO_YEAR_COLUMNS])]
          : row.flags;
    return {
      ...row,
      amount: null,
      flags: [...flags].sort(),
      kind: COMPARATIVE,
      year: null,
    };
  }
  const ownYear =
    thisYear ?? Math.max(...layout.columns.map((one) => one.year));
  if (column.year !== ownYear)
    return { ...row, kind: COMPARATIVE, year: column.year };
  const printed = own.get(row.code);
  if (
    printed !== undefined &&
    row.amount !== null &&
    printed.has(centsForm(row.amount))
  )
    return undefined;
  // #818: the page's own column header tells the year, so a value only this
  // page prints is not held for that; it is held when the return prints the line otherwise, or
  // when the number is no line of the list
  const flags = new Set(row.flags);
  if (printed !== undefined) flags.add(CONFLICT);
  return { ...row, flags: [...flags].sort(), kind: PRIMARY, year: column.year };
};

// main's rows, rules 1 to 6, in reading order over every page. `skip`: ids of words withheld,
// never read. `read`: the model's facts; only its t1.tax_year is read (rule 6).
export const readT1Rows = (
  document: DocumentWords,
  options: { skip?: ReadonlySet<string>; read?: readonly CheckedFact[] } = {},
): T1Row[] => walkT1(document, options).rows;


type T1Walk = {
  rows: T1Row[];
  seen: Set<string>;
  unread: Set<string>;
  seenOn: Map<string, Set<number>>;
  // the same, per page, each print with its page-word line, whether it starts it, and its answer place (B1 on #1278)
  printedOn: Map<number, Map<string, CodePrint[]>>;
  unreadOn: Map<string, Set<number>>;
  // each printed place of them: the line's own number there
  unreadAt: DocumentWord[];
  // for each of those: the rule that said so, and the line number's own words on the line
  unreadWhy: Map<DocumentWord, { why: UnreadWhy; own: DocumentWord[] }>;
  // #1001: each printed place of a code off the list with no amount after it. `numberLike`: a
  // number stands in its words all the same (#969 reads it as sentence text, never an amount)
  quietAt: Array<{ word: DocumentWord; numberLike: boolean }>;
  forms: Map<number, PageForm>;
  // the return's tax year as the model read it; null when it read none
  thisYear: number | null;
  // CR-1 on #985: a held year can't say which column is this year's
  thisYearHeld: boolean;
  // #1182: the codes on pages main holds whole that print one amount, the rows a label may date
  oneAmountHeldWhole: Set<DocumentWord>;
  // #1203: each place a line prints a Yes or No as its answer; `value` undefined: it only looks like one
  choiceAt: ChoiceAt[];
};

// #1203: a Yes or No printed in its own cell beside a line's number is that line's answer. The cell
// stands apart from the words around it; a line offering both, or saying "if no" in a sentence, has none.
type Choice = 'Yes' | 'No';
// `ticked`: a line offering its answers as tick boxes, its tick read from the second reading's boxes
type ChoiceAt = { word: DocumentWord; cell: DocumentWord; value: Choice | undefined; codeFirst: boolean; ticked?: true };
const CHOICE_WORDS: ReadonlyMap<string, Choice> = new Map([['yes', 'Yes'], ['no', 'No'], ['oui', 'Yes'], ['non', 'No']]);
const LOOK_ALIKE_LETTERS: Readonly<Record<string, string>> = { '0': 'o', '5': 's' };
const CELL_GAP_CHARACTERS = 3;
const bareWord = (text: string): string => text.trim().replace(WORD_EDGE, '').toLowerCase();
const choiceWordOf = (text: string): Choice | undefined => CHOICE_WORDS.get(bareWord(text));
// "N0": a cell that reads as Yes or No only once a digit is taken for the letter it looks like
const looksLikeChoice = (text: string): boolean => {
  const bare = bareWord(text);
  return /[05]/.test(bare) && /\p{L}/u.test(bare) && CHOICE_WORDS.has(bare.replace(/[05]/g, (digit) => LOOK_ALIKE_LETTERS[digit]));
};
const printedChoice = (words: readonly DocumentWord[], codeAt: number, own: readonly DocumentWord[]): Omit<ChoiceAt, 'word'> | undefined => {
  const marked = own.filter((word) => choiceWordOf(word.text) !== undefined || looksLikeChoice(word.text));
  if (marked.length !== 1) return undefined;
  const [cell] = marked;
  const at = words.indexOf(cell);
  const gap = (CELL_GAP_CHARACTERS * cell.boxWidth) / Math.max(codePoints(cell.text.trim()), 1);
  const before = words[at - 1];
  const next = words[at + 1];
  if (at - 1 !== codeAt && cell.boxX - right(before) < gap) return undefined;
  if (next !== undefined && own.includes(next) && next.boxX - right(cell) < gap) return undefined;
  return { cell, value: choiceWordOf(cell.text), codeFirst: codeAt === 0 };
};

// A line offering its answers as tick boxes: each answer after its box's option number, its box, or both,
// and nothing else ("26600 1 Yes 2 No", "1✓Yes 2 No", "☐ Yes ☒ No", "[X] Yes [ ] No"). The page words
// print the option numbers, and sometimes the boxes, glued to the answer or apart.
type TickOption = { answer: Choice; word: DocumentWord; number: boolean; mark: string | undefined };
const OPTION_PIECE = new RegExp(`([1-9])|(${TICK_MARK})|(yes|non|no|oui)`, 'iuy');
const OPTION_EDGE = /^[|:;,.]+|[|:;,.]+$/g;
const MARK_ONLY = new RegExp(`(?:${TICK_MARK})`, 'u');
const tickOptions = (own: readonly DocumentWord[]): TickOption[] | undefined => {
  const options: TickOption[] = [];
  let number = false;
  let mark: string | undefined;
  for (const word of own.filter((one) => /[\p{L}\p{N}]/u.test(one.text) || MARK_ONLY.test(one.text))) {
    const text = word.text.trim().replace(OPTION_EDGE, '');
    OPTION_PIECE.lastIndex = 0;
    while (OPTION_PIECE.lastIndex < text.length) {
      const piece = OPTION_PIECE.exec(text);
      if (piece === null) return undefined;
      if (piece[1] !== undefined) {
        if (number || mark !== undefined) return undefined;
        number = true;
      } else if (piece[2] !== undefined) {
        if (mark !== undefined) return undefined;
        mark = piece[2];
      } else {
        // an answer word ends where its word ends or a box or number starts ("Yesterday" is no answer)
        const answer = choiceWordOf(piece[3]);
        if (answer === undefined || /^\p{L}/u.test(text.slice(OPTION_PIECE.lastIndex))) return undefined;
        options.push({ answer, word, number, mark });
        number = false;
        mark = undefined;
      }
    }
  }
  return options.length === 0 || number || mark !== undefined ? undefined : options;
};
// tick boxes, as against one answer word in its cell (`printedChoice`)
const offersTicks = (options: readonly TickOption[] | undefined): options is TickOption[] =>
  options !== undefined && (options.length > 1 || options.some((option) => option.number || option.mark !== undefined));
// Which is ticked comes from the second reading's boxes ("1 ☐ Yes 2 ☑ No"): the page offers Yes and No once
// each, the reading offers the same with exactly one ticked, no box is unclear, the words the text prints
// between the code and its boxes are the code's own (on its page-word line: "Was a fee charged?"), and a
// tick the page words print themselves ("1✓Yes") agrees. Anything else is no answer (held). No boxes in
// either reading for the line: none, and the line ends as before (`showsTicks` keeps it from a plain blank)
const tickedChoice = (
  reading: SecondReading,
  codeWord: DocumentWord,
  codeFirst: boolean,
  options: readonly TickOption[],
  line: readonly DocumentWord[],
): Omit<ChoiceAt, 'word'> | undefined => {
  const code = codeIn(codeWord.text);
  const boxes = secondChoices(reading, codeWord.pageNumber, code).get(code);
  const marked = options.filter((option) => option.mark !== undefined);
  if (boxes === undefined && marked.length === 0) return undefined;
  const offered = options.map((option) => option.answer);
  const both = offered.length === 2 && new Set(offered).size === 2;
  // the page words' own line, its letters run together: a word the OCR glued ("propertywhich") is still found
  const lineLetters = lettersOf(line.map((word) => word.text).join(' ')).join('');
  const ownWords = boxes !== undefined && [...boxes.between].every((word) => lineLetters.includes(word));
  const agrees =
    boxes !== undefined &&
    !boxes.refused &&
    !boxes.unclear &&
    ownWords &&
    boxes.offered.size === 2 &&
    offered.every((answer) => boxes.offered.has(answer)) &&
    boxes.ticked.size === 1;
  const value = both && agrees ? [...boxes.ticked][0] : undefined;
  // the page words' own boxes: a tick on another answer, an empty box on this one, or an unclear box is a disagreement
  const pageAgrees = marked.every((option) =>
    UNCLEAR_BOX.test(option.mark ?? '') ? false : TICKED_BOX.test(option.mark ?? '') ? option.answer === value : option.answer !== value,
  );
  const answer = pageAgrees ? value : undefined;
  const cell = options.find((option) => option.answer === answer)?.word ?? options[0].word;
  return { cell, value: answer, codeFirst, ticked: true };
};
// a line whose words offer both answers ("1 Yes 2 No ✓", "1 Yes 2 No 3 N/A"): a Yes or No line, so never a
// plain blank, whatever shape its boxes take (#1278 review S2)
const ANSWER_WORD = /(?<!\p{L})(yes|oui|non|no)(?!\p{L})/giu;
const bothAnswers = (own: readonly DocumentWord[]): boolean => {
  const answers = new Set(own.flatMap((word) => [...word.text.matchAll(ANSWER_WORD)].map((found) => choiceWordOf(found[1]))));
  return answers.has('Yes') && answers.has('No');
};
// a line whose words offer tick boxes, or whose second reading prints boxes for it: never a plain blank
const showsTicks = (reading: SecondReading, codeWord: DocumentWord, options: readonly TickOption[] | undefined): boolean => {
  const code = codeIn(codeWord.text);
  const boxes = secondChoices(reading, codeWord.pageNumber, code).get(code);
  return offersTicks(options) || (boxes !== undefined && (boxes.offered.size > 0 || boxes.refused));
};

const numberInWords = (own: readonly DocumentWord[], line: readonly DocumentWord[]): boolean =>
  holdsUnreadNumber(own.filter((word) => !namesALine(word) && !afterLine(line, word)));

// the rows, and every line code the pages print: `seen` leaves out a code named in a sentence
// ("enter this amount on line 23600"), `unread` holds a code beside a number no rule could read
export const walkT1 = (
  document: DocumentWords,
  {
    skip = new Set<string>(),
    read = [],
    second,
  }: { skip?: ReadonlySet<string>; read?: readonly CheckedFact[]; second?: readonly SecondPage[] } = {},
): T1Walk => {
  const boxes = secondReading(second ?? []);
  const seen = new Set<string>();
  const printedOn: T1Walk['printedOn'] = new Map();
  const unread = new Set<string>();
  // the same, with the pages each is on
  const seenOn = new Map<string, Set<number>>();
  const unreadOn = new Map<string, Set<number>>();
  const unreadAt: DocumentWord[] = [];
  const unreadWhy = new Map<DocumentWord, { why: UnreadWhy; own: DocumentWord[] }>();
  const quietAt: T1Walk['quietAt'] = [];
  const choiceAt: ChoiceAt[] = [];
  let onPage = 0;
  const note = (codes: Set<string>, on: Map<string, Set<number>>, code: string) => {
    codes.add(code);
    on.set(code, (on.get(code) ?? new Set()).add(onPage));
  };
  const printedAsLine = (words: readonly DocumentWord[], at: number) => at === 0 || !NAMES_LINE.test(stripChars(words[at - 1].text, EDGE));
  // the answer place: from the code's right edge to its line's row number (the page's edge with none), over
  // its line and the lines about a step on either side, where an amount printed under its label still is
  // `printed`: the line as the page words print it, its row number kept
  const see = (words: readonly DocumentWord[], at: number, lineAt: number, page: PrintedPage, step: number, printed: readonly DocumentWord[] = words) => {
    if (!printedAsLine(words, at)) return;
    const word = words[at];
    const code = codeIn(word.text);
    note(seen, seenOn, code);
    const last = printed[printed.length - 1];
    const middle = middleOf(word);
    const reach = step > 0 ? word.boxHeight / 2 + NEIGHBOUR_STEPS * step : Number.POSITIVE_INFINITY;
    const place = { x0: word.boxX + word.boxWidth, x1: last !== word && page.rowNumbers.has(last.id) ? last.boxX : Number.POSITIVE_INFINITY, y0: middle - reach, y1: middle + reach };
    const onThisPage = printedOn.get(onPage) ?? new Map<string, CodePrint[]>();
    onThisPage.set(code, [...(onThisPage.get(code) ?? []), { line: lineAt, starts: at === 0, x: word.boxX + word.boxWidth / 2, y: middle, place }]);
    printedOn.set(onPage, onThisPage);
  };
  const quiet = (words: readonly DocumentWord[], at: number, own: readonly DocumentWord[]) => {
    if (!T1_CODES.has(codeIn(words[at].text)) && printedAsLine(words, at)) quietAt.push({ word: words[at], numberLike: numberInWords(own, words) });
  };
  const thisYear = taxYear(read);
  const laid = laidOut(document);
  const layouts = laid.map(({ lines }) => twoYear(lines, skip, taxYearHeld(read) ? null : thisYear));
  const glued = gluedCentsProof(document.words);
  const pages = laid.map(({ lines }) => printedPage(lines, glued));
  const steps = laid.map(({ lines }) => lineStep(lines));
  const own = ownAmounts(laid, layouts, skip, pages);
  const rows: T1Row[] = [];
  const oneAmountHeldWhole = new Set<DocumentWord>();
  for (const [index, { pageNumber, lines }] of laid.entries()) {
    onPage = pageNumber;
    const layout = layouts[index];
    for (const [at, words] of lines.entries()) {
      const above = at > 0 ? lines[at - 1] : [];
      if (layout === undefined || at <= layout.header) {
        const onLine = lineCodes(words, skip, pages[index], above);
        for (const [k, { codeAt, own, read: amount, notRead, why }] of onLine.codes.entries()) {
          see(onLine.words, codeAt, at, pages[index], steps[index], words);
          // five digits in the amount's place, against the row number, right after a code: in a
          // print that glues its cents they can be a small amount whose digits equal a list line
          const next = onLine.codes[k + 1];
          const inAmountPlace =
            pages[index].gluedCents && own.length === 0 && next !== undefined && besideRowNumber(onLine.words[next.codeAt], pages[index]);
          // if (amount === undefined && (inAmountPlace || notRead || unreadNumber(own, onLine.words, onLine.words[codeAt]))) {
          // const choice = amount === undefined && !inAmountPlace && printedAsLine(onLine.words, codeAt) ? printedChoice(onLine.words, codeAt, own) : undefined;
          // #1250 review P1: a number no rule read keeps main's hold; a Yes or No beside it is no answer
          const unreadHere = notRead || unreadNumber(own, onLine.words, onLine.words[codeAt]);
          const codeWord = onLine.words[codeAt];
          const answerable = amount === undefined && !inAmountPlace && printedAsLine(onLine.words, codeAt);
          // tick boxes ("1 Yes 2 No", "1✓Yes 2 No") are read as boxes, never as one answer word in its cell
          const options = answerable ? tickOptions(own) : undefined;
          const choice = answerable && !unreadHere && !offersTicks(options) ? printedChoice(onLine.words, codeAt, own) : undefined;
          const ticked = choice === undefined && answerable && options !== undefined ? tickedChoice(boxes, codeWord, codeAt === 0, options, onLine.words) : undefined;
          if (choice !== undefined) choiceAt.push({ word: codeWord, ...choice });
          else if (ticked !== undefined) choiceAt.push({ word: codeWord, ...ticked });
          // #1278: a line printing tick boxes that gave no answer here is held as main held its option
          // numbers (a number not read), never a plain blank
          else if (amount === undefined && (inAmountPlace || notRead || unreadNumber(own, onLine.words, codeWord) || (answerable && (showsTicks(boxes, codeWord, options) || bothAnswers(own))))) {
            note(unread, unreadOn, codeIn(codeWord.text));
            unreadAt.push(codeWord);
            unreadWhy.set(codeWord, { why: inAmountPlace ? 'amountPlace' : (why ?? 'number'), own });
          } else if (amount === undefined) quiet(onLine.words, codeAt, own);
        }
        for (const one of lineRows(words, skip, above, pages[index]))
          rows.push(
            plainRow(pageNumber, one.codeWord, one.amountWords, one.labelWords, one),
          );
        continue;
      }
      for (const codeAt of codesOn(words, skip)) see(words, codeAt, at, pages[index], steps[index]);
      const onLine = twoYearLine(words, skip, above, layout);
      for (const { codeAt, own: ownWords } of onLine.unread) {
        note(unread, unreadOn, codeIn(words[codeAt].text));
        unreadAt.push(words[codeAt]);
        unreadWhy.set(words[codeAt], { why: 'twoYear', own: ownWords });
      }
      for (const { codeAt, own: ownWords } of onLine.quiet) quiet(words, codeAt, ownWords);
      if (layout.heldWhole === true)
        for (const codeAt of new Set(onLine.amounts.map((one) => one.codeAt)))
          if (onLine.amounts.filter((one) => one.codeAt === codeAt).length === 1) oneAmountHeldWhole.add(words[codeAt]);
      for (const { codeAt, amountWords, amount, mayBeNegative, inSentence: held, labelWords, column } of onLine.amounts) {
        const row = twoYearRow(
          plainRow(pageNumber, words[codeAt], amountWords, labelWords, { amount, centsMissing: false, plainDigits: false, mayBeNegative, inSentence: held }),
          column,
          layout,
          thisYear,
          own,
        );
        if (row !== undefined) rows.push(row);
      }
    }
  }
  const forms = new Map(laid.map(({ pageNumber, lines }) => [pageNumber, pageForm(lines)]));
  // return { rows, seen, unread, seenOn, unreadOn, unreadAt, unreadWhy, quietAt, forms, thisYear, thisYearHeld: taxYearHeld(read), oneAmountHeldWhole };
  return { rows, seen, unread, seenOn, printedOn, unreadOn, unreadAt, unreadWhy, quietAt, forms, thisYear, thisYearHeld: taxYearHeld(read), oneAmountHeldWhole, choiceAt };
};

// #951: how many amounts the rules read on a return's lines, and how many of them have a minus
// or a bracket printed as its own word beside them: held, left alone for standing farther than
// four characters, or left alone for standing against the line's number. `heldAtCode` (#960):
// held although the mark is against the line's number, being near the amount too. Counts only.
export type OwnWordSignCounts = { amounts: number; held: number; minusBefore: number; minusAfter: number; bracketBefore: number; bracketAfter: number; far: number; againstCode: number; heldAtCode: number };
export const t1OwnWordSigns = (document: DocumentWords, skip: ReadonlySet<string> = new Set()): OwnWordSignCounts => {
  const counts: OwnWordSignCounts = { amounts: 0, held: 0, minusBefore: 0, minusAfter: 0, bracketBefore: 0, bracketAfter: 0, far: 0, againstCode: 0, heldAtCode: 0 };
  const count = (sign: OwnWordSign | undefined) => {
    counts.amounts += 1;
    if (sign === undefined) return;
    if (sign.held) counts.held += 1;
    if (sign.far) counts.far += 1;
    if (sign.againstCode) counts.againstCode += 1;
    if (sign.heldAtCode) counts.heldAtCode += 1;
    if (sign.before === 'minus') counts.minusBefore += 1;
    if (sign.before === 'bracket') counts.bracketBefore += 1;
    if (sign.after === 'minus') counts.minusAfter += 1;
    if (sign.after === 'bracket') counts.bracketAfter += 1;
  };
  const laid = laidOut(document);
  const layouts = laid.map(({ lines }) => twoYear(lines, skip));
  const glued = gluedCentsProof(document.words);
  for (const [index, { lines }] of laid.entries()) {
    const layout = layouts[index];
    const page = printedPage(lines, glued);
    for (const [at, words] of lines.entries()) {
      if (layout === undefined || at <= layout.header) {
        for (const { read } of lineCodes(words, skip, page, at > 0 ? lines[at - 1] : []).codes) if (read !== undefined) count(read.sign);
        continue;
      }
      for (const { sign } of twoYearLine(words, skip, at > 0 ? lines[at - 1] : [], layout).amounts) count(sign);
    }
  }
  return counts;
};

// A row and, when its page doesn't answer its line, the name of that page's form
type Placed = { row: T1Row; on?: string };
export type AnsweredBy = { code: string; page: number; on: string };
// a reading's own doubts that another copy of the same amount on an answering page settles
const CONFIRMING: ReadonlySet<string> = new Set([NOT_CONFIRMED, PLAIN_DIGITS, SECOND_ONLY]);

const sameAmount = (copies: readonly T1Row[]): T1Row => {
  const flags = new Set(copies.flatMap((row) => row.flags).filter((flag) => !CONFIRMING.has(flag)));
  for (const flag of CONFIRMING) if (copies.every((row) => row.flags.includes(flag))) flags.add(flag);
  const kept = copies.find((row) => row.flags.every((flag) => !CONFIRMING.has(flag))) ?? copies[0];
  return { ...kept, flags: [...flags].sort() };
};

// #818: one answer per line, from the highest-ranked pages that print it:
// the return's own pages, then another CRA form, then software pages. A line the return prints
// empty is answered empty, or held when another page prints an amount for it. Values on other pages are kept beside it, named by their form, with
// their own holds: never held for being on another page. Only when the file has return pages.
const oneAnswer = (
  document: DocumentWords,
  rows: readonly T1Row[],
  walked: Pick<T1Walk, 'forms' | 'seenOn' | 'unreadOn' | 'thisYear' | 'thisYearHeld'>,
  // pages where the second reading prints a line with an amount, and where that amount is not nil
  { shownOn, paidOn }: { shownOn: ReadonlyMap<string, ReadonlySet<number>>; paidOn: ReadonlyMap<string, ReadonlySet<number>> },
): { placed: Placed[]; answeredBy: AnsweredBy[]; answerPages: Map<string, Set<number>>; passedOver: Set<string> } | undefined => {
  const { forms } = walked;
  if (![...forms.values()].some((form) => form.rank === 1)) return undefined;
  // a line printed on a page, as a row or empty
  const seenOn = new Map([...walked.seenOn].map(([code, pages]) => [code, new Set(pages)]));
  const rankOf = (page: number) => forms.get(page)?.rank ?? 3;
  const answerPages = new Map<string, Set<number>>();
  for (const row of rows) if (row.kind === PRIMARY) seenOn.set(row.code, (seenOn.get(row.code) ?? new Set()).add(row.page));
  const topRanked = (pages: ReadonlySet<number>): Set<number> => {
    const best = Math.min(...[...pages].map(rankOf));
    return new Set([...pages].filter((page) => rankOf(page) === best));
  };
  // #964: pages that print a line with nothing after its number, in either
  // reading, don't answer it when a lower page gives this year's amount: that page answers, and
  // no empty held row stands beside its value. A year column counts only when the year is known.
  const rowsOn = new Map<string, Set<number>>();
  const valuedOn = new Map<string, Set<number>>();
  for (const row of rows) {
    rowsOn.set(row.code, (rowsOn.get(row.code) ?? new Set()).add(row.page));
    const thisYears = row.year === null || (row.year === walked.thisYear && !walked.thisYearHeld);
    if (row.kind === PRIMARY && row.amount !== null && thisYears) valuedOn.set(row.code, (valuedOn.get(row.code) ?? new Set()).add(row.page));
  }
  const printsNothing = (code: string, page: number): boolean =>
    [rowsOn, walked.unreadOn, shownOn].every((on) => on.get(code)?.has(page) !== true);
  // CR-1 on #985: a line passed over to a lower page is read two ways when another page gives a
  // different amount for it; then its answer and those copies are held, never only warned on screen
  const passedDiffer = new Set<string>();
  const passedOverCodes = new Set<string>();
  for (const [code, pages] of seenOn) {
    const top = topRanked(pages);
    const valued = valuedOn.get(code);
    // a money line of the list only: a text line's answer and an off-list number keep their own rules
    const moneyLine = T1_CODES.has(code) && !T1_NOT_MONEY.has(code);
    const passedOver = valued !== undefined && moneyLine && [...top].every((page) => printsNothing(code, page));
    const answer = passedOver ? topRanked(valued) : top;
    answerPages.set(code, answer);
    if (!passedOver) continue;
    passedOverCodes.add(code);
    const amounts = new Set(
      rows
        .filter((row) => row.code === code && row.kind === PRIMARY && row.amount !== null && valued.has(row.page))
        .map((row) => centsForm(row.amount ?? '')),
    );
    if (amounts.size > 1) passedDiffer.add(code);
  }
  const placed = new Map<T1Row, Placed | null>();
  const byCode = new Map<string, T1Row[]>();
  for (const row of rows) {
    if (row.kind !== PRIMARY) {
      placed.set(row, { row });
      continue;
    }
    // a two-year page's "the return prints it otherwise" is the answer's to tell, below
    const unflagged = row.amount === null ? row : { ...row, flags: row.flags.filter((flag) => flag !== CONFLICT) };
    const differs = passedDiffer.has(row.code) && row.amount !== null && valuedOn.get(row.code)?.has(row.page) === true;
    const own = differs ? { ...unflagged, flags: [...new Set([...unflagged.flags, PAGES_DIFFER])].sort() } : unflagged;
    if (answerPages.get(row.code)?.has(row.page) === true) {
      byCode.set(row.code, [...(byCode.get(row.code) ?? []), row]);
      placed.set(row, null);
    } else placed.set(row, { row: own, on: forms.get(row.page)?.name ?? 'other_page' });
  }
  for (const copies of byCode.values()) {
    const amounts = new Map<string, T1Row[]>();
    for (const row of copies) {
      const key = row.amount === null ? '' : centsForm(row.amount);
      amounts.set(key, [...(amounts.get(key) ?? []), row]);
    }
    for (const same of amounts.values()) {
      const one = sameAmount(same.map((row) => ({ ...row, flags: row.flags.filter((flag) => flag !== CONFLICT) })));
      const differ = amounts.size > 1 || passedDiffer.has(one.code);
      placed.set(same[0], { row: differ ? { ...one, flags: [...new Set([...one.flags, PAGES_DIFFER])].sort() } : one });
    }
  }
  // OCR can miss an amount word: an empty answer beside another page's amount for this year (not
  // nil) is unsure, that amount read as a row or seen only by the second reading
  const empty: Placed[] = [];
  for (const [code, pages] of answerPages) {
    if (byCode.has(code) || !T1_CODES.has(code)) continue;
    const elsewhere =
      [...placed.values()].some((one) => one?.on !== undefined && one.row.code === code && one.row.amount !== null && Number(one.row.amount) !== 0) ||
      [...(paidOn.get(code) ?? [])].some((page) => !pages.has(page)) ||
      // a number no rule read on another page is an amount there too, whatever it is
      [...(walked.unreadOn.get(code) ?? [])].some((page) => !pages.has(page));
    const page = Math.min(...pages);
    const codeWord = codeWordOn(document, page, code);
    if (!elsewhere || codeWord === undefined) continue;
    empty.push({
      row: { code, codeWord, description: null, labelWords: [], amount: null, amountRaw: '', amountWords: [codeWord], flags: [RETURN_EMPTY], page, kind: PRIMARY, year: null },
    });
  }
  const answeredBy = [...answerPages]
    .filter(([code]) => T1_CODES.has(code))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, pages]) => {
      const page = Math.min(...pages);
      return { code, page, on: forms.get(page)?.name ?? 'other_page' };
    });
  return {
    placed: [...rows.map((row) => placed.get(row)).filter((one): one is Placed => one !== null && one !== undefined), ...empty],
    answeredBy,
    answerPages,
    passedOver: passedOverCodes,
  };
};

// #818: how each line of the CRA's list ended in this document. Codes only, never a value or a
// word. A code on no list here is `notPrinted`: no page of the file prints it.
export type T1LineOutcomes = {
  listed: number;
  // an amount was read and nothing holds it
  read: string[];
  // the line is printed and its box is empty: known, and nothing to check
  blank: string[];
  // the line is printed with a number that is held, or that no rule could read
  held: string[];
  notPrinted: number;
  // #988 (CR-1 on #992, product ruling): when a page of the file wasn't read (left out for slowness,
  // refused, OCR failed), a line no read page prints may be on it: held, never "not printed"
  heldPageNotRead?: string[];
  pagesNotRead?: number[];
  // five-digit numbers in a code's place that the list doesn't know, as codes seen (a count)
  offList: number;
  // #1007: how those ended, each once (#1001: held or blank). Every row of one is held (not on the
  // list), so Review counts them with the lines to check and the blank lines, beside the list's own
  offListHeld: string[];
  offListBlank: string[];
  second?: T1Second;
  // the page that answers each line, when the file has the return's own pages
  answeredBy?: AnsweredBy[];
};

const FIELD_CODE = new RegExp(`^${T1_FIELD_PREFIX}\\.line_([0-9]+)`);

// the lines whose row the Review pane shows held, from the facts as stored, none decided yet
const heldInReview = (facts: readonly CheckedFact[]): Set<string> => {
  const { listed } = paneRows(
    facts.map((fact, at) => ({
      id: String(at),
      fieldName: fact.fieldName,
      status: 'PENDING',
      extractedValue: fact.extractedValue,
      editedValue: null,
      pageNumber: fact.pageNumber,
      holdReason: fact.holdReason,
      valueYear: fact.column?.kind === 'printed' ? fact.column.year : null,
    })),
  );
  return new Set(
    listed.filter((row) => (row.holdReason ?? '').trim() !== '').flatMap((row) => FIELD_CODE.exec(row.fieldName)?.[1] ?? []),
  );
};

type OutcomeOptions = RowOptions & { unreadPages?: readonly number[] };

// `unreadPages` (#988): the file's pages that have no words here
export const t1LineOutcomes = (document: DocumentWords, options: OutcomeOptions = {}): T1LineOutcomes => lineEndings(document, options, true);

// #1009: the sum check reads the lines as the rules ended them, as before. A row Review holds moves
// only the counts, never what the check holds or stores.
export const t1RuleOutcomes = (document: DocumentWords, options: OutcomeOptions = {}): T1LineOutcomes => lineEndings(document, options, false);

// const lineEndings = (document: DocumentWords, options: OutcomeOptions, asReview: boolean): T1LineOutcomes => {
// #1250 review P2-b: `withChoices` false ends each line as main did, before its printed answer
const lineEndings = (document: DocumentWords, options: OutcomeOptions, asReview: boolean, withChoices = true): T1LineOutcomes => {
  const walked = walkT1(document, options);
  const { seen, unread } = walked;
  // const crossed = crossChecked(document, walked.rows, options.second);
  const crossed = crossChecked(document, walked.rows, options.second, proofInputOf(walked, options));
  const answered = oneAnswer(document, crossed.rows, walked, crossed);
  const rows = answered === undefined ? crossed.rows : answered.placed.filter((one) => one.on === undefined).map((one) => one.row);
  // a number no rule read, or the second reading's, counts on the pages that answer the line
  const onAnswer = (code: string, on: ReadonlyMap<string, ReadonlySet<number>>, anywhere: ReadonlySet<string>) =>
    answered === undefined ? anywhere.has(code) : [...(on.get(code) ?? [])].some((page) => answered.answerPages.get(code)?.has(page) === true);
  const clean = new Set<string>();
  const heldRows = new Set<string>();
  for (const row of rows) {
    // #818: last year's column is last year's line, filed under its printed year: it says nothing of
    // this year's line. One whose year couldn't be told is held.
    if (row.kind === COMPARATIVE) {
      if (row.year === null) heldRows.add(row.code);
    } else (row.amount !== null && row.flags.length === 0 && t1RowFact(row) !== undefined ? clean : heldRows).add(row.code);
  }
  // CR-1 on #985: the counts say what Review shows. A line passed over to a lower page whose answer
  // has a copy beside it that is held, has no amount, or gives another amount, or a number no rule
  // read on another page, is held. A line the return answers keeps #818's count.
  if (answered !== undefined) {
    for (const code of [...clean]) {
      if (T1_NOT_MONEY.has(code) || !answered.passedOver.has(code)) continue;
      const answers = new Set(rows.filter((row) => row.code === code && row.kind === PRIMARY && row.amount !== null).map((row) => centsForm(row.amount ?? '')));
      const copies = answered.placed.filter((one) => one.on !== undefined && one.row.code === code && one.row.kind === PRIMARY).map((one) => one.row);
      const heldCopy = copies.some((row) => row.flags.length > 0 || row.amount === null || !answers.has(centsForm(row.amount)));
      const unreadElsewhere = [...(walked.unreadOn.get(code) ?? [])].some((page) => answered.answerPages.get(code)?.has(page) !== true);
      if (heldCopy || unreadElsewhere) {
        clean.delete(code);
        heldRows.add(code);
      }
    }
  }
  // #890: a line that holds no money ends as its text fact does, never as an amount read
  const placed = answered?.placed ?? crossed.rows.map((row) => ({ row }));
  const asText = placedFacts(document, placed, (code) => answered?.answerPages.get(code) ?? walked.seenOn.get(code), options.second).filter(
    ({ row, on }) => on === undefined && row.kind === PRIMARY && T1_NOT_MONEY.has(row.code),
  );
  for (const { row } of asText) {
    clean.delete(row.code);
    heldRows.delete(row.code);
  }
  for (const { row, fact } of asText) if (fact?.holdReason !== null) heldRows.add(row.code);
  for (const { row } of asText) if (!heldRows.has(row.code)) clean.add(row.code);
  // #1009 (product ruling): a line whose row Review shows held counts held, read from Review's own rows
  for (const code of asReview ? heldInReview(t1RowFacts(document, options).facts) : []) {
    if (!clean.delete(code)) continue;
    heldRows.add(code);
  }
  // #1203: a line printing its answer is never blank: read when its answer is kept, else held
  // for (const { code, cell } of choicePlaces(walked, options.second)) {
  for (const { code, cell } of withChoices ? choicePlaces(walked, options.second, crossed) : []) {
    const kept = cell.holdReason === null && !heldRows.has(code);
    clean.delete(code);
    (kept ? clean : heldRows).add(code);
  }
  const outcome: T1LineOutcomes = {
    listed: T1_CODES.size,
    read: [],
    blank: [],
    held: [],
    notPrinted: 0,
    offList: 0,
    offListHeld: [],
    offListBlank: [],
    ...(crossed.second === undefined ? {} : { second: crossed.second }),
    ...(answered === undefined ? {} : { answeredBy: answered.answeredBy }),
  };
  const unreadPages = [...new Set(options.unreadPages ?? [])].sort((left, right) => left - right);
  const heldPageNotRead: string[] = [];
  for (const code of [...T1_CODES].sort()) {
    if (clean.has(code)) outcome.read.push(code);
    // digits after the code in either reading, and no row: a number is there, so never "blank"
    else if (heldRows.has(code) || onAnswer(code, walked.unreadOn, unread) || onAnswer(code, crossed.heldOn, crossed.heldShown) || onAnswer(code, crossed.besideOn, new Set(crossed.besideOn.keys())))
      outcome.held.push(code);
    else if (seen.has(code)) outcome.blank.push(code);
    else if (unreadPages.length > 0) heldPageNotRead.push(code);
    else outcome.notPrinted += 1;
  }
  if (unreadPages.length > 0) Object.assign(outcome, { heldPageNotRead, pagesNotRead: unreadPages });
  const offList = [...seen].filter((code) => !T1_CODES.has(code)).sort();
  outcome.offList = offList.length;
  // the same off-list blanks t1BlankPlaces stores; every other off-list line has a held row
  const offListBlank = new Set(quietOffList(walked, crossed.rows, options.second).blank.map((word) => codeIn(word.text)));
  outcome.offListBlank = offList.filter((code) => offListBlank.has(code));
  outcome.offListHeld = offList.filter((code) => !offListBlank.has(code));
  return outcome;
};

// `on`: a value kept beside the line's answer, from another page, ends with that page's form
export const T1_SUPPORTING_MARK = '.on_';
export const t1RowFieldName = (
  row: Pick<T1Row, 'code'>,
  on?: string,
): string => {
  const name = t1LineSlug(row.code);
  return `${T1_FIELD_PREFIX}.line_${row.code}${name === '' ? '' : `_${name}`}${on === undefined ? '' : `${T1_SUPPORTING_MARK}${on}`}`;
};

// the year a fact is filed under (fileFactYears): its column's printed year; none when rule 6
// read no column for it; a plain page's line, the document's
const factColumn = (row: T1Row): FactColumn | undefined => {
  if (row.year !== null) return { kind: 'printed', year: row.year };
  if (row.flags.includes(RETURN_EMPTY)) return undefined;
  return row.amount === null ? { kind: 'unplaced' } : undefined;
};

// a held amount's sentences: main's conflict is two cases here, told apart by the amount
const holdKeys = (row: T1Row): string[] => {
  const keys = row.flags.map((flag) =>
    flag === CONFLICT && row.amount !== null ? OTHER_AMOUNT : flag,
  );
  return row.amount === null && !row.flags.includes(CONFLICT) && !row.flags.includes(RETURN_EMPTY) && !row.flags.includes(NO_YEAR_COLUMNS)
    ? [...keys, YEARS_UNREAD]
    : keys;
};

// One row as a fact: its amount's words give page and box, the value is theirs alone, and a
// flag holds it for a person. Undefined when its value, amount words or label show a SIN: a
// wall behind the masked words, dropped and counted.
export const t1RowFact = (row: T1Row, on?: string): CheckedFact | undefined => {
  const value = row.amount === null ? '' : centsForm(row.amount);
  const labelText = row.labelWords.map((word) => word.text).join(' ');
  if (holdsSin(value) || holdsSin(row.amountRaw) || holdsSin(labelText))
    return undefined;
  const holds = holdKeys(row)
    .map((key) => T1_ROW_HOLDS[key])
    .filter((sentence) => sentence !== undefined);
  const column = factColumn(row);
  return {
    fieldName: t1RowFieldName(row, on),
    extractedValue: value,
    pageNumber: row.page,
    ...boxOf(row.amountWords),
    confidence: null,
    holdReason: holds.length === 0 ? null : holds.join(' '),
    ...(column === undefined ? {} : { column }),
  };
};

// #890: a line the book says holds no money (a code, a choice, a yes or no, a count, or a box no
// CRA text explains) is never stored as an amount. What the page prints after its number is stored
// as text. Kept unheld only for a code printed as the form asks, with no doubt on its reading.
export const NOT_MONEY_HOLDS: Readonly<Record<T1NotMoney['value'], string>> = {
  code: 'This line holds a code, not a money amount, and the code could not be read with confidence. Check it on the page.',
  choice: 'This line holds a choice, not a money amount. Check what the page prints.',
  'yes-no': 'This line holds a yes or no, not a money amount. Check what the page prints.',
  count: 'This line holds a count, not a money amount. Check what the page prints.',
  unverified: 'This box is not known to hold a money amount, so what the page prints here was not read as one. Check it on the page.',
};

const isListCode = (text: string): boolean => {
  const code = codeOf(text) ?? gluedCode(text, true);
  return code !== undefined && T1_CODES.has(code);
};
// the line's number as its own row prints it: never one a sentence names ("see line NNNNN")
const ownCodeWord = (document: DocumentWords, pageNumber: number, code: string): DocumentWord | undefined => {
  for (const line of pageLines(document.words.filter((word) => word.pageNumber === pageNumber))) {
    const at = line.findIndex((word, index) => codeIn(word.text) === code && isListCode(word.text) && !(index > 0 && NAMES_LINE.test(stripChars(line[index - 1].text, EDGE))));
    if (at >= 0) return line[at];
  }
  return undefined;
};
// what the page prints after a line's number on its line, up to the next line number, the
// form's row number gone: a short number ending the line where the page's row numbers start.
// Never one glued to another word: a code is shown whole, never cut
const printedAfter = (document: DocumentWords, codeWord: DocumentWord): DocumentWord[] => {
  const lines = pageLines(document.words.filter((word) => word.pageNumber === codeWord.pageNumber));
  const line = lines.find((words) => words.includes(codeWord)) ?? [];
  const rest = line.slice(line.indexOf(codeWord) + 1);
  const next = rest.findIndex((word) => isListCode(word.text));
  const own = next < 0 ? rest : rest.slice(0, next);
  const { rowNumberLefts } = printedPage(lines, gluedCentsProof(document.words));
  const inColumn = (word: DocumentWord): boolean =>
    word === line[line.length - 1] && /^\d{1,3}$/.test(word.text.trim()) && rowNumberLefts.some((left) => Math.abs(left - word.boxX) < word.boxWidth / codePoints(word.text));
  return own.filter((word) => !inColumn(word));
};

const notMoneyFact = (
  document: DocumentWords,
  book: T1NotMoney,
  { code, codeWord, page, flags, column }: { code: string; codeWord: DocumentWord; page: number; flags: readonly string[]; column?: FactColumn },
  on?: string,
): CheckedFact | undefined => {
  const printed = printedAfter(document, codeWord);
  const value = printed.map((word) => word.text.trim()).join(' ');
  if (holdsSin(value)) return undefined;
  // plain digits are a money format's doubt, and say nothing of a code's reading
  const sure = book.value === 'code' && book.shape?.test(value) === true && flags.every((flag) => flag === PLAIN_DIGITS);
  return {
    fieldName: t1RowFieldName({ code }, on),
    extractedValue: value,
    pageNumber: page,
    ...boxOf(printed.length === 0 ? [codeWord] : printed),
    confidence: null,
    holdReason: sure ? null : [NOT_MONEY_HOLDS[book.value], ...(flags.includes(NOT_ON_LIST) ? [T1_ROW_HOLDS[NOT_ON_LIST]] : [])].join(' '),
    ...(column === undefined ? {} : { column }),
  };
};

// each placed row as its fact, a line that holds no money as text; and a code line the money rules
// read nothing for, from the page that answers it. `undefined`: a SIN showed, dropped and counted
const placedFacts = (
  document: DocumentWords,
  placed: readonly Placed[],
  pagesOf: (code: string) => ReadonlySet<number> | undefined,
  second: readonly SecondPage[] | undefined,
): Array<{ row: Pick<T1Row, 'code' | 'kind' | 'flags'> & { page?: number; codeWord?: DocumentWord }; on?: string; fact: CheckedFact | undefined }> => {
  // never clean on one source: where the second reading has the page, its line shows the same
  // words after the line's number. The amount it may show there says nothing of a code
  const flagsOf = (code: string, codeWord: DocumentWord, flags: readonly string[]): string[] => {
    const text = second?.find((page) => page.pageNumber === codeWord.pageNumber && page.text.trim() !== '' && !holdsSin(page.text))?.text;
    const value = printedAfter(document, codeWord).map((word) => word.text.trim());
    const shown = text === undefined || text.split(/\r?\n/).some((line) => [code, ...value].every((token) => line.split(/\s+/).includes(token)));
    return [...flags.filter((flag) => flag !== NOT_CONFIRMED), ...(shown ? [] : [NOT_CONFIRMED])];
  };
  const facts: Array<{ row: Pick<T1Row, 'code' | 'kind' | 'flags'> & { page?: number; codeWord?: DocumentWord }; on?: string; fact: CheckedFact | undefined }> = placed.map(({ row, on }) => {
    const book = T1_NOT_MONEY.get(row.code);
    // an empty answer stores no amount: it stays as it is, but for a code its line does print
    const empty = row.amount === null && (book?.value !== 'code' || printedAfter(document, row.codeWord).length === 0);
    if (book === undefined || empty) return { row, on, fact: t1RowFact(row, on) };
    const flags = flagsOf(row.code, row.codeWord, row.flags);
    return { row, on, fact: notMoneyFact(document, book, { code: row.code, codeWord: row.codeWord, page: row.page, flags, column: factColumn(row) }, on) };
  });
  for (const [code, book] of T1_NOT_MONEY) {
    if (book.value !== 'code' || placed.some(({ row, on }) => row.code === code && on === undefined)) continue;
    const pages = [...(pagesOf(code) ?? [])].sort((left, right) => left - right);
    const codeWord = pages.map((page) => ownCodeWord(document, page, code)).find((word) => word !== undefined && printedAfter(document, word).length > 0);
    if (codeWord === undefined) continue;
    const flags = flagsOf(code, codeWord, []);
    facts.push({ row: { code, kind: PRIMARY, flags, page: codeWord.pageNumber, codeWord }, fact: notMoneyFact(document, book, { code, codeWord, page: codeWord.pageNumber, flags }) });
  }
  return facts;
};

// #937 (the product rule: every line ends as an amount, blank, not in the file or held): a line the
// outcomes call held must have a row a person can open. Two cases stored nothing: a number beside
// the code that no rule read (or only the second reading shows), and an amount dropped for
// reading like a SIN. Each gets one held row with no value, placed on the line's own number.
export const LINE_NOT_READ_HOLD = 'This line is printed with a number the reader couldn’t read. Check it on the page.';
export const LINE_SIN_HOLD = 'What’s printed on this line read like a SIN, so it wasn’t kept. Check it on the page.';

// the pages among `on` that answer the line; every page when the file has no return pages
const answeringPages = (
  code: string,
  on: ReadonlyMap<string, ReadonlySet<number>>,
  answerPages: ReadonlyMap<string, ReadonlySet<number>> | undefined,
): number[] =>
  [...(on.get(code) ?? [])].filter((page) => answerPages === undefined || answerPages.get(code)?.has(page) === true).sort((left, right) => left - right);

// a line's number on a page, however it is printed: as the rules see a code, else its five digits
// in a row inside a word. Never an amount whose digits spell it with a comma or a point between
const anyCodeWord = (document: DocumentWords, pages: readonly number[], code: string): DocumentWord | undefined => {
  for (const page of pages) {
    const onPage = document.words.filter((word) => word.pageNumber === page);
    const found = codeWordOn(document, page, code) ?? onPage.find((word) => codeIn(word.text) === code) ?? onPage.find((word) => word.text.split(/\D+/).includes(code));
    if (found !== undefined) return found;
  }
  return undefined;
};

// the line's number when a page prints it, else the whole page: never no place at all. `withRest`:
// with what the page prints after the number on its line, so a held row shows the number to check
// and the printed-amounts count sees that number as one a person is asked about
const linePlace = (document: DocumentWords, pages: readonly number[], code: string, withRest = false): Pick<CheckedFact, 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'> => {
  const word = anyCodeWord(document, pages, code);
  if (word === undefined) return { pageNumber: pages[0], boxX: 0, boxY: 0, boxWidth: 1, boxHeight: 1 };
  return { pageNumber: word.pageNumber, ...boxOf(withRest ? [word, ...printedAfter(document, word)] : [word]) };
};

export const LINE_WORDS_ONLY_HOLD = 'No amount was read on this line: the number printed beside it reads as part of its words (a year, a section or a form’s name). Check it on the page.';
// no longer written; a blank stored with it before still asks a check (#1230)
export const OFF_LIST_BLANK_HOLD = `${BLANK_LINE_SENTENCE} ${T1_ROW_HOLDS[NOT_ON_LIST]}`;

// #1001 (the product rule, every line ends as an amount, blank, not in the file or held): an off-list
// line printed with no amount and no row anywhere, kept once at its first place. Held when a
// number stands in its words, or its page's second reading prints digits after it; else blank.
const quietOffList = (
  walked: Pick<T1Walk, 'quietAt' | 'unread' | 'printedOn'>,
  rows: readonly Pick<T1Row, 'code'>[],
  second: readonly SecondPage[] | undefined,
): { held: Array<{ word: DocumentWord; why: string }>; blank: DocumentWord[] } => {
  const read = new Set(rows.map((row) => row.code));
  const reading = secondReading(second ?? [], walked.printedOn);
  const first = new Map<string, { word: DocumentWord; why: string | undefined }>();
  for (const { word, numberLike } of walked.quietAt) {
    const code = codeIn(word.text);
    if (read.has(code) || walked.unread.has(code)) continue;
    const why = secondOffListDigits(reading, word.pageNumber).has(code) ? LINE_NOT_READ_HOLD : numberLike ? LINE_WORDS_ONLY_HOLD : undefined;
    const kept = first.get(code);
    if (kept === undefined || (why !== undefined && kept.why === undefined)) first.set(code, { word, why });
  }
  const places = [...first.values()];
  return {
    held: places.flatMap(({ word, why }) => (why === undefined ? [] : [{ word, why }])),
    blank: places.flatMap(({ word, why }) => (why === undefined ? [word] : [])),
  };
};

const heldEmptyFacts = (
  document: DocumentWords,
  walked: Pick<T1Walk, 'unreadOn' | 'unreadAt' | 'unread' | 'quietAt' | 'seenOn' | 'printedOn' | 'forms'>,
  crossed: { heldOn: ReadonlyMap<string, ReadonlySet<number>>; besideOn: ReadonlyMap<string, ReadonlySet<number>>; rows: readonly Pick<T1Row, 'code'>[] },
  second: readonly SecondPage[] | undefined,
  answerPages: ReadonlyMap<string, ReadonlySet<number>> | undefined,
  // lines with a stored fact of their own, and lines whose own row was dropped for a SIN
  stored: ReadonlySet<string>,
  dropped: ReadonlyMap<string, number>,
  // the line numbers a fact is stored for, as printed: an answer or a value kept beside it
  storedAt: ReadonlySet<DocumentWord>,
): CheckedFact[] => {
  const held = (code: string, place: ReturnType<typeof linePlace>, holdReason: string, on?: string): CheckedFact => ({
    fieldName: t1RowFieldName({ code }, on),
    extractedValue: '',
    ...place,
    confidence: null,
    holdReason,
  });
  const answers = [...T1_CODES].sort().flatMap((code) => {
    if (stored.has(code)) return [];
    const unread = [
      ...new Set([...answeringPages(code, walked.unreadOn, answerPages), ...answeringPages(code, crossed.heldOn, answerPages), ...answeringPages(code, crossed.besideOn, answerPages)]),
    ].sort((left, right) => left - right);
    const droppedOn = dropped.get(code);
    if (unread.length === 0 && droppedOn === undefined) return [];
    // the SIN is the nearer reason where both are true
    return [droppedOn === undefined ? held(code, linePlace(document, unread, code, true), LINE_NOT_READ_HOLD) : held(code, linePlace(document, [droppedOn], code, true), LINE_SIN_HOLD)];
  });
  // PM, 17 Nov: whole or held, never gone, for every printed place. A number no rule read beside
  // a line's number that no fact is stored for (another page answers the line, another copy of
  // it was read, or the number is on no list) gets its own held row at that place.
  const at = (fact: Pick<CheckedFact, 'fieldName' | 'pageNumber' | 'boxX' | 'boxY'>): string => [fact.fieldName, fact.pageNumber, fact.boxX, fact.boxY].join(' ');
  const placed = new Set(answers.map(at));
  const quietHeld = new Map(quietOffList(walked, crossed.rows, second).held.map(({ word, why }) => [word, why]));
  const places = [...walked.unreadAt.filter((codeWord) => !storedAt.has(codeWord)), ...quietHeld.keys()]
    .map((codeWord) => {
      const code = codeIn(codeWord.text);
      const page = codeWord.pageNumber;
      const answering = answerPages === undefined || answerPages.get(code)?.has(page) === true;
      const why = quietHeld.get(codeWord) ?? LINE_NOT_READ_HOLD;
      const reason = T1_CODES.has(code) ? why : `${why} ${T1_ROW_HOLDS[NOT_ON_LIST]}`;
      const place = { pageNumber: page, ...boxOf([codeWord, ...printedAfter(document, codeWord)]) };
      return { fact: held(code, place, reason, answering ? undefined : (walked.forms.get(page)?.name ?? 'other_page')) };
    })
    .filter(({ fact }) => !placed.has(at(fact)) && placed.add(at(fact)) !== undefined)
    .map(({ fact }) => fact);
  return [...answers, ...places];
};

// #1203: one answer a line, at its first printed place. Kept unheld only for a line the book asks a
// Yes or No (or a choice) of, printed alike on software pages only, each starting with its number,
// shown by the second reading, with no amount and no return page of its own. On any page, a line
// offering both answers counts as printed alike when the second reading shows one box ticked.
export const T1_PRINTED_CHOICE = 't1-printed-choice';
export const choiceHold = (value: Choice): string => `This line prints “${value}” as its answer, not an amount. Check it on the page.`;
export const UNSURE_CHOICE_HOLD = 'Something like “Yes” or “No” is printed as this line’s answer, but it couldn’t be read for sure. Check it on the page.';
export const CHOICES_DIFFER_HOLD = 'The pages print different answers for this line. Check which is right.';
// #1278 review (ii), decided by the owner on 12-06: an answer read from a tick box is seen by one reading only
// (the page picture's), so it is stored with the ticked answer filled in and HELD for the person. The one
// switch: false would keep it unheld where everything else agrees, and only on a page whose form the line
// book names (`t1BookNamesForm`)
export const TICK_ANSWERS_HELD = true;
export const tickHold = (value: Choice): string => `The ticked box on the page reads “${value}”. Only the page picture shows the tick, so check it on the page.`;
// the line book's "prints on" names the form a line is answered on: the return's own pages, or a form by its number
export const t1BookNamesForm = (code: string, form: PageForm | undefined): boolean => {
  const printsOn = T1_BOOK.get(code)?.printsOn ?? '';
  if (form === undefined) return false;
  if (form.rank === 1) return /\breturn\b/i.test(printsOn);
  return form.form !== undefined && form.form !== '' && printsOn.toUpperCase().split(/[^A-Z0-9-]+/).includes(form.form.toUpperCase());
};
// #1250 review P2-c: the AI's own reading of the line is stored too, so the two are checked together
export const AI_READ_TOO_HOLD = 'The AI reading also gives a value for this line. Check which is right.';
export type T1ChoiceCell = { fieldName: string; value: Choice | ''; state: 'checked' | 'unchecked' | 'unreadable'; holdReason: string | null };
const ANSWERED_BY_BOOK: ReadonlySet<string> = new Set(['yes-no', 'choice']);
const SOFTWARE_PAGE = 3;
// const choicePlaces = (
//   walked: Pick<T1Walk, 'choiceAt' | 'forms' | 'seenOn' | 'rows'>,
//   second: readonly SecondPage[] | undefined,
// ): Array<{ code: string; place: DocumentWord[]; cell: T1ChoiceCell }> => {
// #1250 review P1: `crossed`, the second reading's digits beside a line's number on any page
const choicePlaces = (
  walked: Pick<T1Walk, 'choiceAt' | 'forms' | 'seenOn' | 'rows' | 'unread'>,
  second: readonly SecondPage[] | undefined,
  crossed: { heldShown: ReadonlySet<string>; besideOn: ReadonlyMap<string, ReadonlySet<number>> },
): Array<{ code: string; place: DocumentWord[]; cell: T1ChoiceCell }> => {
  const byCode = new Map<string, ChoiceAt[]>();
  for (const at of walked.choiceAt) byCode.set(codeIn(at.word.text), [...(byCode.get(codeIn(at.word.text)) ?? []), at]);
  const rankOf = (page: number): number | undefined => walked.forms.get(page)?.rank;
  const shown = (code: string, at: ChoiceAt): boolean => {
    const text = second?.find((page) => page.pageNumber === at.word.pageNumber && page.text.trim() !== '' && !holdsSin(page.text))?.text;
    return text === undefined || text.split(/\r?\n/).some((line) => [code, at.cell.text.trim()].every((token) => line.split(/\s+/).includes(token)));
  };
  return [...byCode].map(([code, places]) => {
    const [first] = places;
    const page = first.word.pageNumber;
    const amountRow = walked.rows.some((row) => row.code === code);
    const onReturn = [...(walked.seenOn.get(code) ?? [])].some((one) => rankOf(one) === 1);
    const on = amountRow || (onReturn && rankOf(page) !== 1) ? (walked.forms.get(page)?.name ?? 'other_page') : undefined;
    const differ = places.some((at) => at.value !== first.value);
    const book = T1_NOT_MONEY.get(code);
    // a number no rule read, on any page that prints the line: its answer may be that number
    const numberUnread = walked.unread.has(code) || crossed.heldShown.has(code) || crossed.besideOn.has(code);
    const sure =
      !numberUnread &&
      first.value !== undefined &&
      !differ &&
      on === undefined &&
      book !== undefined &&
      ANSWERED_BY_BOOK.has(book.value) &&
      // a ticked box the second reading shows, unless tick answers are held, on a page whose form the book
      // names; else a software page's own answer word
      places.every((at) =>
        at.ticked === true
          ? !TICK_ANSWERS_HELD && t1BookNamesForm(code, walked.forms.get(at.word.pageNumber))
          : at.codeFirst && rankOf(at.word.pageNumber) === SOFTWARE_PAGE && shown(code, at),
      );
    const reasons = [
      first.value === undefined ? UNSURE_CHOICE_HOLD : first.ticked === true ? tickHold(first.value) : choiceHold(first.value),
      ...(differ ? [CHOICES_DIFFER_HOLD] : []),
      ...(numberUnread ? [LINE_NOT_READ_HOLD] : []),
      ...(T1_CODES.has(code) ? [] : [T1_ROW_HOLDS[NOT_ON_LIST]]),
    ];
    return {
      code,
      place: [first.word, first.cell],
      cell: {
        fieldName: t1RowFieldName({ code }, on),
        value: first.value ?? '',
        state: first.value === undefined ? 'unreadable' : first.value === 'No' ? 'unchecked' : 'checked',
        holdReason: sure ? null : reasons.join(' '),
      },
    };
  });
};

// #937: where each blank line is printed, so its blank fact has a place whether or not the file
// has the return's own pages: the page that answers it, else the first page that prints it
// export type T1BlankPlace = { code: string; holdReason?: string } & Pick<CheckedFact, 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>;
export type T1BlankPlace = { code: string; holdReason?: string; sourceMethod?: string; proof?: BlankProof; choice?: T1ChoiceCell } & Pick<
  CheckedFact,
  'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'
>;
// #1202: a blank proven by both readings and the page's layout, placed on its answer box
export const T1_BLANK_PROOF = 't1-blank-proof';
export const t1BlankPlaces = (document: DocumentWords, options: RowOptions = {}): T1BlankPlace[] => {
  const walked = walkT1(document, options);
  // const crossed = crossChecked(document, walked.rows, options.second);
  const crossed = crossChecked(document, walked.rows, options.second, proofInputOf(walked, options));
  const answerPages = oneAnswer(document, crossed.rows, walked, crossed)?.answerPages;
  // const listed = t1LineOutcomes(document, options).blank.flatMap((code) => {
  const placeOf = (code: string): T1BlankPlace[] => {
    const pages = [...((answerPages ?? walked.seenOn).get(code) ?? [])].sort((left, right) => left - right);
    // return pages.length === 0 ? [] : [{ code, ...linePlace(document, pages, code) }];
    if (pages.length === 0) return [];
    const provenPage = pages.find((page) => crossed.provenOn.get(code)?.has(page) === true);
    const proof = provenPage === undefined ? undefined : crossed.provenOn.get(code)?.get(provenPage);
    return provenPage === undefined || proof === undefined
      ? [{ code, ...linePlace(document, pages, code) }]
      : [{ code, pageNumber: provenPage, ...proof.region, sourceMethod: T1_BLANK_PROOF, proof }];
  };
  const listed = t1LineOutcomes(document, options).blank.flatMap(placeOf);
  // a blank asks nothing of its number, on the list or off it: a plain blank, never a row to check
  const offList = quietOffList(walked, crossed.rows, options.second).blank.map((word) => ({ code: codeIn(word.text), pageNumber: word.pageNumber, ...boxOf([word]) }));
  // return [...listed, ...offList];
  // const choices = choicePlaces(walked, options.second).map(({ code, place, cell }) => ({ code, pageNumber: place[0].pageNumber, ...boxOf(place), sourceMethod: T1_PRINTED_CHOICE, choice: cell }));
  const choices = choicePlaces(walked, options.second, crossed).map(({ code, place, cell }) => ({ code, pageNumber: place[0].pageNumber, ...boxOf(place), sourceMethod: T1_PRINTED_CHOICE, choice: cell }));
  // #1250 review P2-b: a copy's answer never takes the place of the line's own blank row, which
  // stays as main stored it; the line counts held, by its held copy
  const copied = new Set(choices.filter(({ choice }) => choice.fieldName.includes(T1_SUPPORTING_MARK)).map(({ code }) => code));
  const ownBlank = copied.size === 0 ? [] : lineEndings(document, options, true, false).blank.filter((code) => copied.has(code)).flatMap(placeOf);
  // return [...listed, ...offList, ...choices];
  return [...listed, ...ownBlank, ...offList, ...choices];
};

// #1190 (L2's real counts): a line's own row with no value, because the return prints a number
// there no rule read, while other pages print the line clean and alike. Their amount fills the row,
// always held (PM, CR-2 P1): alike pages can be one page printed twice, the spouse's or another year's.
const UNREAD_OWN_HOLDS: ReadonlySet<string> = new Set([LINE_NOT_READ_HOLD, T1_ROW_HOLDS[RETURN_EMPTY]]);
export const readFromPagesHold = (pageNumbers: readonly number[]): string => {
  const pages = pageNumbers.map((pageNumber) => `page ${pageNumber}`);
  const named = pages.length === 1 ? `${pages[0]} only` : `${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`;
  return `Read from ${named}. Check it on the page.`;
};
export const filledFromCopies = (document: DocumentWords, facts: readonly CheckedFact[]): CheckedFact[] => {
  const lineCodeOf = (fact: CheckedFact): string | undefined => FIELD_CODE.exec(fact.fieldName)?.[1];
  return facts.map((fact) => {
    const code = lineCodeOf(fact);
    if (code === undefined || fact.fieldName.includes(T1_SUPPORTING_MARK) || fact.extractedValue !== '' || fact.column !== undefined || !UNREAD_OWN_HOLDS.has(fact.holdReason ?? '')) return fact;
    const line = facts.filter((other) => lineCodeOf(other) === code);
    if (line.filter((other) => !other.fieldName.includes(T1_SUPPORTING_MARK)).length !== 1) return fact;
    const valued = line.filter((other) => other.fieldName.includes(T1_SUPPORTING_MARK) && other.column === undefined && other.extractedValue !== '');
    const clean = valued.filter((other) => (other.holdReason ?? '') === '');
    if (clean.length === 0 || valued.some((other) => other.extractedValue !== clean[0].extractedValue)) return fact;
    // placed on what the return prints after the line's number: the number a person checks
    return {
      ...fact,
      ...linePlace(document, [fact.pageNumber], code, true),
      extractedValue: clean[0].extractedValue,
      holdReason: readFromPagesHold([...new Set(clean.map((other) => other.pageNumber))].sort((first, second) => first - second)),
    };
  });
};

// #1182: a row with one amount and no column, on a page main holds whole, whose label prints
// "(YYYY)" is that year's when it is the tax year (the document's) or the year before (printed).
// Only its year moves, never its amount. The label is every word before the code back to another
// code: rule 3's stops at a digit and leaves out a bracketed aside
const LABEL_YEAR = /^\(((?:19|20)\d{2})\)$/;
const labelYear = (
  fact: CheckedFact,
  row: { codeWord?: DocumentWord; labelWords?: readonly DocumentWord[] },
  thisYear: number | null,
  lineOf: ReadonlyMap<DocumentWord, readonly DocumentWord[]>,
  oneAmount: ReadonlySet<DocumentWord>,
): CheckedFact => {
  if (fact.column?.kind !== 'unplaced' || thisYear === null || row.codeWord === undefined || !oneAmount.has(row.codeWord)) return fact;
  const line = lineOf.get(row.codeWord) ?? [];
  const before = line.slice(0, Math.max(line.indexOf(row.codeWord), 0));
  const otherCode = before.reduce((found, word, index) => (codeOf(word.text) === undefined ? found : index), -1);
  const years = new Set(
    [...(row.labelWords ?? []), ...before.slice(otherCode + 1)].flatMap((word) => {
      const found = LABEL_YEAR.exec(pythonStrip(word.text).replace(YEAR_END_PUNCTUATION, ''));
      return found === null ? [] : [Number(found[1])];
    }),
  );
  const [year] = [...years];
  if (years.size !== 1) return fact;
  if (year === thisYear) {
    const { column, ...own } = fact;
    return column?.kind === 'unplaced' ? own : fact;
  }
  return year === thisYear - 1 ? { ...fact, column: { kind: 'printed', year } } : fact;
};

// The rows as facts, with counts only: never a value, word or code
export const t1RowFacts = (
  document: DocumentWords,
  // { skip, read, second }: RowOptions = {},
  { skip, read, second, pageLayout }: RowOptions = {},
): T1RowFacts => {
  const walked = walkT1(document, { skip, read, second });
  const lineOf = new Map(laidOut(document).flatMap(({ lines }) => lines.flatMap((line) => line.map((word) => [word, line] as const))));
  // const crossed = crossChecked(document, walked.rows, second);
  const crossed = crossChecked(document, walked.rows, second, proofInputOf(walked, { read, pageLayout }));
  const answered = oneAnswer(document, crossed.rows, walked, crossed);
  const placed: Placed[] = answered?.placed ?? crossed.rows.map((row) => ({ row }));
  const result: T1RowFacts = {
    facts: [],
    lines: [],
    rows: placed.length,
    notOnList: 0,
    sinShown: 0,
    heldEmpty: 0,
    ...(crossed.second === undefined ? {} : { second: crossed.second }),
  };
  const stored = new Set<string>();
  const storedAt = new Set<DocumentWord>();
  const dropped = new Map<string, number>();
  for (const { row, on, fact } of placedFacts(document, placed, (code) => answered?.answerPages.get(code) ?? walked.seenOn.get(code), second)) {
    const own = on === undefined && row.kind === PRIMARY;
    if (fact === undefined) {
      result.sinShown += 1;
      if (own && row.page !== undefined && !dropped.has(row.code)) dropped.set(row.code, row.page);
      continue;
    }
    if (row.flags.includes(NOT_ON_LIST)) result.notOnList += 1;
    result.facts.push(labelYear(fact, row, walked.thisYearHeld ? null : walked.thisYear, lineOf, walked.oneAmountHeldWhole));
    if (row.codeWord !== undefined) storedAt.add(row.codeWord);
    if (own) stored.add(row.code);
    // the compare reads each line's answer alone
    if (on === undefined) result.lines.push({ code: row.code, kind: row.kind, fact });
  }
  // not in `lines`: a row with no value is no reading to compare or to add up
  const empty = heldEmptyFacts(document, walked, crossed, second, answered?.answerPages, stored, dropped, storedAt);
  result.heldEmpty = empty.length;
  result.facts = filledFromCopies(document, [...result.facts, ...empty]);
  return result;
};
