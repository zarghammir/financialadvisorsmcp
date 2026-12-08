import type { DocumentWord } from './document-words.ts';

// #818: how a T1 printed by tax software lays an amount out, measured on a real return's shapes
// and positions (never its values). Not on main: main's rules (t1-rows.ts) read a dollars word and
// a cents word, or one word with a decimal mark. Here the cents are also glued to the dollars
// ("N,NNNcc"), joined by the box's bar ("N,NNN|cc"), and the form's small row number (1 to about
// 170, rising by one down the page) ends the row: as its own word, or glued after the cents.
// A row number is never an amount and never cents; which of the two a small word is, its place in
// the rising run decides, not its shape.

const BULLETS = /^[•●·]+|[•●·]+$/g;
const BAR = '[|│¦]';
const COMMA_DOLLARS = '\\d{1,3}(?:,\\d{3})+';
const ROW = '[1-9]\\d{0,2}';
const BARE_ROW = new RegExp(`^${ROW}$`);
// #1158: some returns print a row number with a star before it, like a bullet. It counts only in
// the run and where the page's unmarked row numbers end, so a starred note or amount stays as it was
const STARRED_ROW = new RegExp(`^\\*(${ROW})$`);
// dollars, the bar, two cents digits, then the row number
const BARRED_TAIL = new RegExp(`^((?:${COMMA_DOLLARS}|\\d+)${BAR}\\d{2})(${ROW})$`);
// comma dollars with the cents glued on, then the row number: the comma groups say where the cents start
const COMMA_TAIL = new RegExp(`^(${COMMA_DOLLARS}\\d{2})(${ROW})$`);
const PLAIN = /^\d{4,8}$/;
const BARRED = new RegExp(`^(${COMMA_DOLLARS}|\\d+)${BAR}(\\d{2})$`);
const COMMA_GLUED = new RegExp(`^(${COMMA_DOLLARS})(\\d{2})$`);
const COMMA_ONLY = new RegExp(`^${COMMA_DOLLARS}$`);
const PLAIN_GLUED = /^(\d{1,3})(\d{2})$/;
const SIGNS_BEFORE = /^[+=]+/;
const SIGNED_EDGE = new RegExp(`^${BAR}+(?=\\d+[+\\-–−=]*$)|(?<=^\\d+)${BAR}+$`);
const SIGNS_AFTER = /[+\-–−=]+$/;
// a minus printed after an amount: the form's own "subtract" sign, or a negative amount's. The
// words can't say which, so the amount is read and held, never shown as a plain positive one.
const MINUS_AFTER = /[\-–−][+=|│¦]*$/;
// three to five plain digits with the form's own operator or box bar printed against them ("+",
// "=", "-", "|"): the form prints those after an amount box, never after a line code
const SIGNED_PLAIN = /^(?:[+=|│¦]*(\d{3,5})[+\-–−=|│¦]+|[+=|│¦]+(\d{3,5}))$/;
// how far left of the row number an amount's right edge may sit, in the amount's own characters:
// measured in the print's own letter size, so the page's size, crop and scan don't change it
export const BESIDE_ROW_NUMBER = 5;
// how far into the row number's column it may reach: OCR boxes overlap by a character or so
const OVERLAP = 1.25;
// a cents word sits against its dollars: within this many of the dollars word's characters
export const CENTS_GAP_CHARACTERS = 2;
// glued cents are a document's own style: this many comma amounts with glued cents prove it
const GLUED_PROOF = 2;

const right = (word: DocumentWord): number => word.boxX + word.boxWidth;
const characterWidth = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
const bare = (text: string): string => text.trim().replace(BULLETS, '');

export type PrintedPage = {
  // words that are a row number and nothing else
  rowNumbers: ReadonlySet<string>;
  // a word with the row number glued after its cents: the text without it
  withoutRowNumber: ReadonlyMap<string, string>;
  // where the row numbers start, left edges, and where they end
  rowNumberLefts: readonly number[];
  rowNumberRights: readonly number[];
  // the document glues cents to dollars with no mark
  gluedCents: boolean;
};

export const NO_PRINTED_PAGE: PrintedPage = { rowNumbers: new Set(), withoutRowNumber: new Map(), rowNumberLefts: [], rowNumberRights: [], gluedCents: false };

type Reading = { value: number; kept: string; sure: boolean; starred?: true };

// every way a line's last word can carry a row number
const readings = (text: string): Reading[] => {
  const word = bare(text);
  if (BARE_ROW.test(word)) return [{ value: Number(word), kept: '', sure: false }];
  const starred = STARRED_ROW.exec(word);
  if (starred !== null) return [{ value: Number(starred[1]), kept: '', sure: false, starred: true }];
  const structural = BARRED_TAIL.exec(word) ?? COMMA_TAIL.exec(word);
  // dollars and cents are whole before it, so what follows can only be the row number
  if (structural !== null) return [{ value: Number(structural[2]), kept: structural[1], sure: true }];
  if (!PLAIN.test(word)) return [];
  return [1, 2, 3]
    .filter((length) => word.length - length >= 3 && word[word.length - length] !== '0')
    .map((length) => ({ value: Number(word.slice(-length)), kept: word.slice(0, -length), sure: false }));
};

export const gluedCentsProof = (words: readonly DocumentWord[]): boolean =>
  words.filter((word) => COMMA_GLUED.test(bare(word.text)) || COMMA_TAIL.test(bare(word.text))).length >= GLUED_PROOF;

// One page's row numbers: the last word of a line, where its number is one more than the line
// before's or one less than the line after's, among the lines that end in a number.
export const printedPage = (lines: readonly DocumentWord[][], gluedCents: boolean): PrintedPage => {
  const ends = lines
    .filter((line) => line.length > 0)
    .map((line) => ({ word: line[line.length - 1], found: readings(line[line.length - 1].text) }))
    .filter(({ found }) => found.length > 0);
  const rowNumbers = new Set<string>();
  const withoutRowNumber = new Map<string, string>();
  const rowNumberLefts: number[] = [];
  const rowNumberRights: number[] = [];
  const starred: DocumentWord[] = [];
  for (const [at, { word, found }] of ends.entries()) {
    const before = (ends[at - 1]?.found ?? []).map((reading) => reading.value);
    const after = (ends[at + 1]?.found ?? []).map((reading) => reading.value);
    const rising = found.filter(({ value }) => before.includes(value - 1) || after.includes(value + 1));
    const chosen = rising.length === 1 ? rising[0] : found.length === 1 && found[0].sure ? found[0] : undefined;
    if (chosen === undefined) continue;
    if (chosen.starred === true) {
      starred.push(word);
      continue;
    }
    rowNumberRights.push(right(word));
    if (chosen.kept === '') {
      rowNumbers.add(word.id);
      rowNumberLefts.push(word.boxX);
    } else {
      withoutRowNumber.set(word.id, chosen.kept);
      rowNumberLefts.push(right(word) - characterWidth(word) * String(chosen.value).length);
    }
  }
  const unmarkedRights = [...rowNumberRights];
  for (const word of starred.filter((one) => unmarkedRights.some((edge) => Math.abs(edge - right(one)) < COLUMN * characterWidth(one)))) {
    rowNumbers.add(word.id);
    rowNumberRights.push(right(word));
    rowNumberLefts.push(right(word) - characterWidth(word) * ([...bare(word.text)].length - 1));
  }
  return { rowNumbers, withoutRowNumber, rowNumberLefts, rowNumberRights, gluedCents };
};

// A line as its amounts are read: the row number gone, whether its own word or glued on
export const withoutRowNumbers = (words: readonly DocumentWord[], page: PrintedPage): DocumentWord[] =>
  words
    .filter((word) => !page.rowNumbers.has(word.id))
    .map((word) => {
      const kept = page.withoutRowNumber.get(word.id);
      return kept === undefined ? word : { ...word, text: kept };
    });

// the word's right edge sits against a row number's left edge: the amount box, not a code box
export const besideRowNumber = (word: DocumentWord, page: PrintedPage): boolean =>
  page.withoutRowNumber.has(word.id) ||
  page.rowNumberLefts.some(
    (left) => left - right(word) < BESIDE_ROW_NUMBER * characterWidth(word) && left - right(word) > -OVERLAP * characterWidth(word),
  );

// row numbers are printed in a column: a word that starts or ends where they do, within a
// character and a half of its own (OCR's box edges wander by about a character), is one of them
const COLUMN = 1.5;
const inRowNumberColumn = (word: DocumentWord, page: PrintedPage): boolean => {
  const near = COLUMN * characterWidth(word);
  return page.rowNumberLefts.some((left) => Math.abs(left - word.boxX) < near) || page.rowNumberRights.some((edge) => Math.abs(edge - right(word)) < near);
};

export type PrintedAmount = {
  // main's decimal text
  amount: string;
  // words [start, end) of the words given
  start: number;
  end: number;
  // the dollars are printed and no cents are in the words: never made up
  centsMissing: boolean;
  // plain digits with no comma, bar or decimal mark: the cents were taken by position alone
  plainDigits: boolean;
  // a minus is printed after it: it may be a negative amount
  mayBeNegative: boolean;
};

const decimal = (dollars: string, cents: string): string => `${dollars.replace(/,/g, '').replace(/^0+(?=\d)/, '')}.${cents}`;

// a printed "$" is the form's own text (a threshold, a rate table), never a filled box
const core = (text: string): string => bare(text).replace(SIGNS_BEFORE, '').replace(SIGNS_AFTER, '');

// One word's amount in the software's shapes, or none. `plain`: digits alone may be read as
// dollars with glued cents (the document glues them, and the word is in an amount's place).
const wordAmount = (text: string, plain: boolean): Omit<PrintedAmount, 'start' | 'end'> | undefined => {
  const word = core(text).replace(SIGNED_EDGE, '');
  const mayBeNegative = MINUS_AFTER.test(bare(text));
  const barred = BARRED.exec(word);
  if (barred !== null) return { amount: decimal(barred[1], barred[2]), centsMissing: false, plainDigits: false, mayBeNegative };
  const glued = COMMA_GLUED.exec(word);
  if (glued !== null) return { amount: decimal(glued[1], glued[2]), centsMissing: false, plainDigits: false, mayBeNegative };
  if (COMMA_ONLY.test(word)) return { amount: word.replace(/,/g, ''), centsMissing: true, plainDigits: false, mayBeNegative };
  const digits = plain ? PLAIN_GLUED.exec(word) : null;
  return digits === null ? undefined : { amount: decimal(digits[1], digits[2]), centsMissing: false, plainDigits: true, mayBeNegative };
};

// The first amount in the software's shapes among `words` (a code's own words, row number gone).
// `isCode`: digits that are a line code of the form are never read as plain glued digits.
export const printedAmount = (
  words: readonly DocumentWord[],
  page: PrintedPage,
  isCode: (digits: string) => boolean = () => false,
): PrintedAmount | undefined => {
  for (const [at, word] of words.entries()) {
    const signed = SIGNED_PLAIN.exec(bare(word.text));
    const digits = signed?.[1] ?? signed?.[2];
    const plain =
      page.gluedCents &&
      (besideRowNumber(word, page) || (digits !== undefined && page.rowNumberLefts.length > 0 && !isCode(digits)));
    const read = wordAmount(word.text, plain);
    if (read === undefined) continue;
    if (!read.centsMissing) return { ...read, start: at, end: at + 1 };
    // comma dollars alone: the two-digit word after them is their cents when it sits against them,
    // or, on a page whose row numbers are known, when it is not in the row numbers' column
    const next = words[at + 1];
    const twoDigits = next !== undefined && /^\d{2}$/.test(next.text.trim());
    const against = twoDigits && next.boxX - right(word) < CENTS_GAP_CHARACTERS * characterWidth(word);
    const inBox = twoDigits && page.rowNumberLefts.length > 0 && !inRowNumberColumn(next, page);
    return against || inBox
      ? { amount: `${read.amount}.${next.text.trim()}`, start: at, end: at + 2, centsMissing: false, plainDigits: false, mayBeNegative: read.mayBeNegative }
      : { ...read, start: at, end: at + 1 };
  }
  return undefined;
};

// a number is printed in a code's words that none of the shapes read: grouped digits, a bar, or
// four digits and more. A small bare number (a count, a reference to a row) is not one.
export const holdsUnreadNumber = (words: readonly DocumentWord[]): boolean =>
  words.some((word) => {
    const text = bare(word.text);
    return !text.startsWith('$') && (new RegExp(`${COMMA_DOLLARS}|\\d${BAR}|\\d{4}`).test(text));
  });

// #969 (the team’s test, 17 Nov): a description printed after an empty answer cell can end in a
// number that is no amount. Only the shapes measured there, none of them money: a year, a
// section ("100(12.5)"), a CRA form's name ("T2057"), a year glued before letters.
export const YEAR_WORD = /^(?:19|20)\d{2}$/;
export const SECTION_WORD = /^\d{1,3}\(\d{1,2}(?:\.\d+)?\)$/;
export const FORM_NAME = /^T\d{3,4}[A-Z]?$/;
export const YEAR_BEFORE_LETTERS = /^(?:19|20)\d{2}\p{L}+$/u;
export const NO_AMOUNT_SHAPES = [YEAR_WORD, SECTION_WORD, FORM_NAME, YEAR_BEFORE_LETTERS];
export const WORD_OF_LETTERS = /\p{L}{2}/u;
// a stop that ends a sentence; a bracket or a minus at a word's edge is money's and is kept
export const SENTENCE_STOPS = '.,;:';
// Such a word a space after a long word, or two words, of letters is part of their sentence. One
// short word in front (a currency) is no sentence, and letters after a number never count.
export const LONG_WORD = /\p{L}{4}/u;
// "CR" or "DR", alone or glued to digits, marks money: never a word of a sentence, and a number
// it stands against is never excused
export const MONEY_MARK = /^(?:CR|DR)(?!\p{L})/iu;
