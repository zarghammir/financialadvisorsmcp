import { amountAfterCode, settleRow } from './second-reading.ts';
import KINDS_FILE from './codes/t1-page-kinds.json' with { type: 'json' };
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { holdsNineDigits } from '../sin-gate/nine-digits.ts';
import type { FactColumn } from '../fact-year/fact-year.ts';
import { CENTS_MISSING_HOLD, type CheckedFact } from './check-facts.ts';
import { type DocumentWord, type DocumentWords, pageLines } from './document-words.ts';
import { T1_CODES } from './line-codes.ts';
import { fold } from './read-values.ts';
import { gluedCentsProof, printedPage, withoutRowNumbers } from './t1-printed.ts';
import { RETURN_PAGES, t1PageForms } from './t1-rows.ts';

// #1071: the pages a T1 package prints beyond the main return (an RRSP limit statement, benefit
// estimates, slips, provincial forms, business statements), read with no AI by one reader and one
// settings entry a page kind (codes/t1-page-kinds.json, whose `source` says what each setting does).
// Every row found ends as one outcome: a value, blank, or held with why; a row is never guessed.

type Band = 'title' | 'foot' | 'page';
type Mark = { band: Band; pattern: RegExp; pagesAfter?: boolean };
type RowSetting = {
  key: string;
  label: string;
  wordings: readonly string[];
  code?: string;
  codeAlone: boolean;
  year: 'own' | 'label';
  value: 'money' | 'code';
  shape?: RegExp;
  place: 'right' | 'rightOrBelow';
};
type ListSetting = { key: string; label: string; heading: RegExp; end: RegExp };
export type PageKind = {
  kind: string;
  name: string;
  marks: readonly Mark[];
  repeats: 'same' | 'each';
  wholeDollars: boolean;
  dollarSign: 'value' | 'form';
  codeWord?: string;
  codePrinted: boolean;
  rows: readonly RowSetting[];
  lists: readonly ListSetting[];
};

export const T1_PAGE_SOURCE = 't1-page-kind';
export const PAGE_BLANK_HOLD = 'This line is blank on the uploaded form.';
export const SEVERAL_HOLD = 'Several amounts are printed on this row, so which one is its own isn’t known. Check it on the page.';
export const PLAIN_DIGITS_HOLD = 'This amount is printed with no comma or decimal mark, so it wasn’t read. Check it on the page.';
export const UNREADABLE_HOLD = 'What is printed on this row couldn’t be read as an amount. Check it on the page.';
export const CODE_UNREADABLE_HOLD = 'What is printed here isn’t in this code’s usual shape. Check it on the page.';
export const MINUS_AFTER_HOLD = 'A minus is printed after this amount: it may be negative. Check it on the page.';
export const YEAR_NOT_PRINTED_HOLD = 'The year this amount is for isn’t printed beside it, so its year wasn’t guessed. Check it on the page.';
export const PRINTED_TWICE_HOLD = 'This row is printed more than once with different amounts. Check which is right.';
export const ROW_SIN_HOLD = 'What is printed on this row read like a SIN, so it wasn’t kept. Check it on the page.';
export const YEAR_SHAPED_HOLD = 'The amount on this row reads like a year, so it wasn’t kept. Check it on the page.';
export const COLUMNS_HOLD = 'Boxes are printed side by side and which amount sits under which isn’t clear, so none was kept. Check them on the page.';
export const CODE_NOT_PRINTED_HOLD = 'This row’s line number isn’t printed beside it, so it may be another part’s row with the same words. Check it on the page.';
export const MORE_WORDS_HOLD = 'This row prints more words than the form’s own row, so it may be another row. Check it on the page.';
export const MID_ROW_HOLD = 'This amount was read from the middle of a row. Check it is this line.';
export const LINE_REFERENCE_HOLD = 'The only number on this row comes right after a line or box word, so it may name a line, not be the amount. Check it on the page.';

const BANDS: ReadonlySet<string> = new Set(['title', 'foot', 'page']);
const TITLE_ZONE = 0.25;
const FOOT_ZONE = 0.85;
const KEY = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
// a key never reads as another kind of name: a T1 line, a value from another page, or the SIN
const RESERVED_KEY = /(?:^|_)(?:line|on|sin)(?:_|$)/;

const fail = (where: string): never => {
  throw new Error(`t1-page-kinds.json: ${where}`);
};
const pattern = (text: unknown, where: string): RegExp => (typeof text === 'string' && text !== '' ? new RegExp(text, 'u') : fail(`no pattern on ${where}`));
const oneOf = <TValue extends string>(value: unknown, allowed: readonly TValue[], fallback: TValue, where: string): TValue =>
  value === undefined ? fallback : allowed.includes(value as TValue) ? (value as TValue) : fail(`bad value on ${where}`);
const key = (value: unknown, where: string): string =>
  typeof value === 'string' && KEY.test(value) && !RESERVED_KEY.test(value) ? value : fail(`bad key on ${where}`);

type RawRecord = Record<string, unknown>;
const marksOf = (raw: unknown, where: string): Mark[] =>
  (Array.isArray(raw) ? (raw as RawRecord[]) : []).map((mark) =>
    BANDS.has(mark.band as string)
      ? { band: mark.band as Band, pattern: pattern(mark.pattern, where), ...(mark.pagesAfter === true ? { pagesAfter: true } : {}) }
      : fail(`bad band on ${where}`),
  );

// a settings typo fails at load, never reads silently
export const loadPageKinds = (file: { neverOn: unknown; kinds: unknown }): { neverOn: Mark[]; kinds: PageKind[] } => {
  const kinds = (Array.isArray(file.kinds) ? (file.kinds as RawRecord[]) : []).map((raw): PageKind => {
    const kind = key(raw.kind, 'a kind');
    const marks = marksOf(raw.marks, kind);
    if (marks.length === 0 || typeof raw.name !== 'string') fail(`no marks or name on ${kind}`);
    const rows = (Array.isArray(raw.rows) ? (raw.rows as RawRecord[]) : []).map((row): RowSetting => {
      const where = `${kind}.${String(row.key)}`;
      if (typeof row.label !== 'string' || row.label.trim() === '') fail(`no label on ${where}`);
      const also = Array.isArray(row.also) ? row.also.filter((one): one is string => typeof one === 'string') : [];
      const value = oneOf(row.value, ['money', 'code'], 'money', where);
      if (row.code !== undefined && (typeof row.code !== 'string' || !/^\d{1,5}$/.test(row.code))) fail(`bad code on ${where}`);
      return {
        key: key(row.key, where),
        label: row.label as string,
        wordings: [row.label as string, ...also],
        ...(row.code === undefined ? {} : { code: row.code as string }),
        codeAlone: row.codeAlone === true,
        year: oneOf(row.year, ['own', 'label'], 'own', where),
        value,
        ...(value === 'code' ? { shape: pattern(row.shape, where) } : {}),
        place: oneOf(row.place, ['right', 'rightOrBelow'], 'right', where),
      };
    });
    const lists = (Array.isArray(raw.lists) ? (raw.lists as RawRecord[]) : []).map((list): ListSetting => {
      const where = `${kind}.${String(list.key)}`;
      if (typeof list.label !== 'string') fail(`no label on ${where}`);
      return { key: key(list.key, where), label: list.label as string, heading: pattern(list.heading, where), end: pattern(list.end, where) };
    });
    if (new Set([...rows, ...lists].map((one) => one.key)).size !== rows.length + lists.length) fail(`a key twice on ${kind}`);
    return {
      kind,
      name: raw.name as string,
      marks,
      repeats: oneOf(raw.repeats, ['same', 'each'], 'same', kind),
      wholeDollars: raw.wholeDollars === true,
      dollarSign: oneOf(raw.dollarSign, ['value', 'form'], 'form', kind),
      ...(typeof raw.codeWord === 'string' ? { codeWord: raw.codeWord } : {}),
      codePrinted: raw.codePrinted === true,
      rows,
      lists,
    };
  });
  if (new Set(kinds.map((kind) => kind.kind)).size !== kinds.length) fail('a kind twice');
  return { neverOn: marksOf(file.neverOn, 'neverOn'), kinds };
};

export const PAGE_KINDS = loadPageKinds(KINDS_FILE);

const right = (word: DocumentWord): number => word.boxX + word.boxWidth;
const center = (word: DocumentWord): number => word.boxY + word.boxHeight / 2;
const characterWidth = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
const letters = (text: string): string => fold(text).replace(/[^a-z]/g, '');
const rowText = (row: readonly DocumentWord[]): string => fold(row.map((word) => word.text).join(' ')).replace(/\s+/g, ' ').trim();

// printed rows by where they sit, not by the reader's line ids: a table's cells can be split apart
export const visualRows = (words: readonly DocumentWord[]): DocumentWord[][] => {
  const rows: DocumentWord[][] = [];
  for (const word of [...words].sort((left, right) => center(left) - center(right))) {
    const last = rows[rows.length - 1];
    const lastCenter = last === undefined ? 0 : last.reduce((sum, one) => sum + center(one), 0) / last.length;
    const tolerance = last === undefined ? 0 : 0.5 * Math.min(word.boxHeight, ...last.map((one) => one.boxHeight));
    if (last !== undefined && Math.abs(center(word) - lastCenter) <= tolerance) last.push(word);
    else rows.push([word]);
  }
  return rows.map((row) => row.sort((left, right) => left.boxX - right.boxX));
};

const inBand = (row: readonly DocumentWord[], band: Band): boolean =>
  band === 'page' || (band === 'title' ? row.every((word) => word.boxY < TITLE_ZONE) : row.every((word) => word.boxY >= FOOT_ZONE));
const marked = (rows: readonly DocumentWord[][], marks: readonly Mark[]): boolean =>
  marks.some((mark) => rows.some((row) => inBand(row, mark.band) && mark.pattern.test(rowText(row))));

// words a label may follow on its row: an operator, or short words (a row's letter, "Box 13")
const OPERATORS: ReadonlySet<string> = new Set(['minus', 'plus', 'equals', 'less', 'subtract', 'moins']);
const freeBefore = (words: readonly DocumentWord[]): boolean =>
  words.every((word) => !/[a-z]{4}/.test(fold(word.text)) || OPERATORS.has(letters(word.text)));

type LabelMatch = { start: number; end: number; length: number };

// the wording's letters, run together, from a word's start to a word's end: OCR may glue or split words
// `anywhere`: the last match whatever is before it, for a caption printed mid-row (#1230)
export const findWording = (row: readonly DocumentWord[], wording: string, anywhere = false): LabelMatch | undefined => {
  const target = letters(wording);
  if (target === '') return undefined;
  const starts: number[] = [];
  let stream = '';
  for (const word of row) {
    starts.push(stream.length);
    stream += letters(word.text);
  }
  let found: LabelMatch | undefined;
  for (let at = stream.indexOf(target); at !== -1; at = stream.indexOf(target, at + 1)) {
    const start = row.findIndex((word, index) => starts[index] === at && letters(word.text) !== '');
    const endAt = at + target.length;
    const last = row.findIndex((word, index) => letters(word.text) !== '' && starts[index] + letters(word.text).length === endAt);
    // if (start === -1 || last === -1 || !freeBefore(row.slice(0, start))) continue;
    // return { start, end: last + 1, length: target.length };
    if (start === -1 || last === -1 || (!anywhere && !freeBefore(row.slice(0, start)))) continue;
    found = { start, end: last + 1, length: target.length };
    if (!anywhere) return found;
  }
  return found;
};

const NAMED = /^(?:line|lines|ligne|lignes|box|boxes|case|cases|schedule|form|page|part|step|section|chart|annexe|formulaire)$/;
// OCR glues a formula word onto the line word after it ("minusline 8500", "lessline", "plusbox"): still a
// line named. Only the words that point at a line, never "on", "in" or "at" ("online", "inline")
const GLUED_NAMED = /^(?:less|minus|plus|from|of|to|and|or|add|subtract|see|moins|de|du|des|et|ou|voir)(?:line|lines|ligne|lignes|box|boxes|case|cases)$/;
// a word that names a line, written apart or glued to its formula word (letters only, see letters())
const namesLine = (word: string): boolean => NAMED.test(word) || GLUED_NAMED.test(word);
const CONSTANT = /^(?:maximum|max|minimum|claim|base|threshold)$/;
// the small words between a constant and the field's words: "Base amount for the"
const JOINING = /^(?:the|for|of|a|an|amount|your)$/;
const isT1Code = (word: DocumentWord, before: DocumentWord | undefined): boolean => {
  const text = word.text.replace(/^[^\d]+|[^\d]+$/g, '');
  return /^\d{5}$/.test(text) && /^\d{5}[+=\-–−|]*$/.test(word.text.replace(/^[^\d]+/, '')) && T1_CODES.has(text) && !namesLine(letters(before?.text ?? ''));
};

const YEAR = /^(?:19|20)\d{2}$/;
// a year-shaped number is the row's year only after one of these; else it may be the amount
const YEAR_WORDS = /^(?:for|of|in|year|from|to|since|until|ending|ended|pour|de|du|en|au|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/;
const GLUED_YEAR = /(?:^|\D)((?:19|20)\d{2})(?!\d)/;
const STRIP = /^[.…·:;+=•*]+|[.…·:;+=•*]+$/g;

type Words = { words: DocumentWord[]; text: string };
type Reading =
  | { outcome: 'blank' }
  | { outcome: 'words' }
  // #1211: no amount but an unclear number after a line word: a box below may still have the amount
  | { outcome: 'reference'; words: DocumentWord[] }
  | { outcome: 'value'; value: string; words: DocumentWord[]; hold: string | null };
type Settled = Exclude<Reading, { outcome: 'reference' }>;

const parsedAmount = (candidate: Words, kind: PageKind): { value: string; hold: string | null } => {
  const raw = candidate.text.trim();
  const bracketed = /^\(.*\)$/.test(raw);
  const minusBefore = /^[-–−]/.test(raw.replace(/^\(/, ''));
  const minusAfter = /[-–−]$/.test(raw.replace(/\)$/, ''));
  const core = raw.replace(/^\(|\)$/g, '').replace(/^[-–−]|[-–−]$/g, '').replace(/\$/g, '').replace(/\s?(?:CR|DR)$/i, '').trim();
  const sign = bracketed || minusBefore ? '-' : '';
  const signed = (amount: string, hold: string | null) => ({
    value: sign !== '' && /[1-9]/.test(amount) ? `-${amount}` : amount,
    hold: minusAfter ? MINUS_AFTER_HOLD : hold,
  });
  if (/^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}$/.test(core)) return signed(core.replace(/,/g, ''), null);
  if (/^\d{1,3}(?:,\d{3})+$/.test(core)) return signed(`${core.replace(/,/g, '')}.00`, kind.wholeDollars ? null : CENTS_MISSING_HOLD);
  if (/^\d+$/.test(core)) {
    if (Number(core) === 0) return signed('0.00', null);
    if (YEAR.test(core)) return { value: '', hold: YEAR_SHAPED_HOLD };
    return kind.wholeDollars && core.length <= 7 ? signed(`${core.replace(/^0+/, '')}.00`, null) : { value: '', hold: PLAIN_DIGITS_HOLD };
  }
  return { value: '', hold: UNREADABLE_HOLD };
};

// the numbers in `words` that may be the row's value: not a year, a rate, a line or box named, a
// constant the form prints, the row's own code or a row number
// OCR can read an amount's digits as letters that look like them (0 as O, 1 as l, I or |, 5 as S): with
// money punctuation, a dollar sign, "OO" or "|", a word of digits and those letters is an amount it garbled
// ("l,OOO.OO", "1OO"), held; without, a word of those letters is a word ("Soil", "Iso"). A lone "|" is a
// table's rule, not an amount
const GARBLED_SHAPE = /^\(?[-–−]?\$?[\dlIi|OoSs][\dlIi|OoSs,.]*[-–−]?\)?$/;
const MONEY_MARK = /^\(?[-–−]?\$|[\dlIi|OoSs][,.][\dlIi|OoSs]|OO|\|/;
const isGarbledAmount = (text: string): boolean => GARBLED_SHAPE.test(text) && MONEY_MARK.test(text) && !/^\|+$/.test(text);
// #1207: OCR glues "Line" onto the word before it ("amount(Line", "of-Line", "amountLine"): its last
// word, cut at a non-letter or a capital, still names the line before a number shaped like one
const ENDING_WORD = /(?:\p{Lu}?\p{Ll}+|\p{Lu}+)[^\p{L}]*$/u;
const endingWord = (text: string): string => letters(ENDING_WORD.exec(text)?.[0] ?? '');
// #1211: money with cents or a thousands comma is never a line's number, even after the word
const MONEY_SHAPE = /^\(?[-–−]?\$?(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})[-–−]?\)?$/;
const WHOLE_NUMBER = /^\(?\d+\)?,?$/;
const POINTING = /^(?:less|minus|plus|from|of|to|and|or|add|subtract|see|on|in|at|per|moins|de|du|des|et|ou|voir)$/;
// #1211: a formula or pointing word, or an open bracket, before the line word ("less Line", "(Line")
const pointedAt = (all: readonly DocumentWord[], at: number): boolean => {
  if (GLUED_NAMED.test(letters(all[at - 1]?.text ?? ''))) return true;
  const glued = (all[at - 1]?.text ?? '').trim().replace(ENDING_WORD, '');
  const lead = /\p{L}/u.test(glued) ? glued : `${all[at - 2]?.text ?? ''} ${glued}`;
  return POINTING.test(letters(/(\p{L}+)[^\p{L}]*$/u.exec(lead)?.[1] ?? '')) || /\([^)]*$/.test(lead);
};
const BOX_WORD = /^(?:box|case)$/;
const isBoxWord = (word: DocumentWord | undefined, kind: PageKind): boolean =>
  word !== undefined && (BOX_WORD.test(letters(word.text)) || (kind.codeWord !== undefined && letters(word.text) === letters(kind.codeWord)));
// the label carries on after the number, up to the next box word and number: the box's "=", or a first
// real word (two letters or more, not CR/DR) that is lower case or a formula word ("of your return")
const labelAfter = (after: readonly DocumentWord[], kind: PageKind): boolean => {
  const end = after.findIndex((word, index) => isBoxWord(word, kind) && /^\(?\d/.test(after[index + 1]?.text.trim() ?? ''));
  const own = end === -1 ? after : after.slice(0, end);
  const next = own.find((word) => /\p{L}{2}/u.test(word.text) && !/^(?:CR|DR)$/i.test(word.text.trim()));
  return own.some((word) => word.text.includes('=')) || (next !== undefined && (/^[^\p{L}]*\p{Ll}/u.test(next.text) || POINTING.test(letters(next.text))));
};
// #1211: a number after a line word is the label's own when the words around it say so: see pointedAt,
// a bracket it closes, a list it carries on, or labelAfter. A plain whole number with none may be the amount
const labelsOwn = (all: readonly DocumentWord[], at: number, text: string, after: readonly DocumentWord[], kind: PageKind): boolean =>
  pointedAt(all, at) || (text.endsWith(')') && !text.startsWith('(')) || text.endsWith(',') || labelAfter(after, kind);
// "à" only as a whole word: "(a)" or "3A" fold to the same letters
const joins = (word: DocumentWord | undefined): boolean => /^(?:and|or|to|et|ou)$/.test(letters(word?.text ?? '')) || fold(word?.text.trim() ?? '') === 'a';
const REFERENCE_SHAPE = /^\(?\d{1,5}\)?,?$/;
// a worksheet's short line number only: a code-shaped one after "to" may be an amount (#1111)
const LINE_NUMBER = /^\(?\d{1,3}\)?,?$/;
const candidates = (
  words: readonly DocumentWord[],
  setting: Pick<RowSetting, 'code'>,
  kind: PageKind,
  lead: readonly DocumentWord[] = [],
): { found: Words[]; longWords: number; unclear: DocumentWord[] } => {
  const found: Words[] = [];
  const unclear: DocumentWord[] = [];
  let longWords = 0;
  const all = [...lead.slice(-2), ...words];
  const offset = all.length - words.length;
  const named = new Set<DocumentWord>();
  for (const [index, word] of words.entries()) {
    const text = word.text.trim().replace(STRIP, '');
    const previous = all[offset + index - 1];
    const before = [previous, all[offset + index - 2]].map((one) => letters(one?.text ?? ''));
    const garbled = isGarbledAmount(text);
    if (!/\d/.test(text) && !garbled) {
      if (/[a-z]{4}/.test(fold(text))) longWords += 1;
      continue;
    }
    // a line the label names, and the lines it lists after it ("lines 38 to 42", "lines 38, 39"), by
    // the words around them, never by their value: an amount in the box equal to one is still read
    const listed = LINE_NUMBER.test(text) && ((joins(previous) && named.has(all[offset + index - 2])) || (previous?.text.trim().endsWith(',') === true && named.has(previous)));
    // money after a line word is read, unless a pointing word or bracket says it is a reference: then held
    const pointedMoney = namesLine(before[0]) && MONEY_SHAPE.test(text) && pointedAt(all, offset + index);
    const afterWord = (namesLine(before[0]) && !MONEY_SHAPE.test(text)) || (REFERENCE_SHAPE.test(text) && NAMED.test(endingWord(previous?.text ?? '')));
    if (afterWord || listed || pointedMoney) {
      named.add(word);
      if (pointedMoney || (afterWord && WHOLE_NUMBER.test(text) && !labelsOwn(all, offset + index, text, words.slice(index + 1), kind))) unclear.push(word);
      continue;
    }
    // a cents box right after an unclear number is that number's, never an amount alone; one with its
    // own cents box against it is a dollars box ("Line 12" then "50|00"), never one that starts with 0
    const next = words[index + 1];
    const dollarsBox = !/^0/.test(text) && next !== undefined && /^\d{2}\)?$/.test(next.text.trim()) && next.boxX - right(word) < 2 * characterWidth(word);
    if (/^\d{2}\)?$/.test(text) && previous !== undefined && unclear.includes(previous) && !dollarsBox) {
      unclear.push(word);
      continue;
    }
    if (CONSTANT.test(before[0]) || (before[0] === 'of' && CONSTANT.test(before[1]))) continue;
    if (text.endsWith('%') || words[index + 1]?.text.trim() === '%') continue;
    if (!garbled && (/\p{L}{2}/u.test(text.replace(/\s?(?:CR|DR)$/i, '')) || /^\d+\p{L}$/u.test(text))) continue;
    if (kind.dollarSign === 'form' && /^\(?[-–−]?\$/.test(text)) continue;
    if (YEAR.test(text) && YEAR_WORDS.test(before[0])) continue;
    if (setting.code !== undefined && text === setting.code) continue;
    found.push({ words: [word], text });
  }
  // a dollars box and its cents box, side by side
  const joined: Words[] = [];
  for (const one of found) {
    const last = joined[joined.length - 1];
    const lastWord = last?.words[last.words.length - 1];
    if (
      last !== undefined &&
      last.words.length === 1 &&
      /^\(?[-–−]?\$?(?:\d{1,3}(?:,\d{3})*|\d+)$/.test(last.text) &&
      /^\d{2}\)?$/.test(one.text) &&
      one.words[0].boxX - right(lastWord as DocumentWord) < 2 * characterWidth(lastWord as DocumentWord)
    ) {
      joined[joined.length - 1] = { words: [...last.words, ...one.words], text: `${last.text}.${one.text}` };
    } else joined.push(one);
  }
  return { found: joined, longWords, unclear };
};

const read = (words: readonly DocumentWord[], setting: RowSetting, kind: PageKind, lead: readonly DocumentWord[] = []): Reading => {
  const { found, longWords, unclear } = candidates(words, setting, kind, lead);
  if (found.length === 0 && unclear.length > 0) return { outcome: 'reference', words: unclear };
  if (found.length === 0) return longWords > 0 ? { outcome: 'words' } : { outcome: 'blank' };
  if (setting.value === 'code') {
    const coded = found.find((one) => setting.shape?.test(one.text.replace(/\s/g, '')) === true);
    return coded === undefined
      ? { outcome: 'value', value: '', words: found[0].words, hold: CODE_UNREADABLE_HOLD }
      : { outcome: 'value', value: coded.text.replace(/\s/g, ''), words: coded.words, hold: null };
  }
  if (found.length > 1) {
    // the same amount printed again right beside itself on its row (an amount and its part's total) is one
    // value; different amounts, ones not printed as money (a comma or cents), or a word or sign between them
    // ("12.50 - 12.50") are several
    const parsed = found.map((one) => parsedAmount(one, kind));
    const at = found.flatMap((one) => one.words).map((word) => words.indexOf(word));
    const side = at.every((place, index) => index === 0 || place === at[index - 1] + 1);
    const same = side && found.every((one) => MONEY_SHAPE.test(one.text)) && parsed.every((one) => one.value !== '' && one.value === parsed[0].value && one.hold === parsed[0].hold);
    if (!same) return { outcome: 'value', value: '', words: found.flatMap((one) => one.words), hold: SEVERAL_HOLD };
    return { outcome: 'value', ...parsed[0], words: found.flatMap((one) => one.words) };
  }
  return { outcome: 'value', ...parsedAmount(found[0], kind), words: found[0].words };
};

// a slip prints its box's value under the box's caption, not beside it: only from a row with no
// label or other box code of its own, so one amount never lands on two rows
const below = (rows: readonly DocumentWord[][], at: number, label: readonly DocumentWord[], kind: PageKind, own: RowSetting, claimed: ReadonlySet<string>): DocumentWord[] => {
  const next = rows[at + 1];
  if (next === undefined || next.some((word) => claimed.has(word.id) || /[a-z]{4}/.test(fold(word.text)))) return [];
  const otherCodes = new Set(kind.rows.filter((row) => row !== own && row.code !== undefined).map((row) => row.code as string));
  if (next.some((word) => otherCodes.has(word.text.replace(STRIP, '')))) return [];
  const bottom = Math.max(...label.map((word) => word.boxY + word.boxHeight));
  const height = Math.max(...label.map((word) => word.boxHeight));
  if (Math.min(...next.map((word) => word.boxY)) - bottom > 2.5 * height) return [];
  const left = Math.min(...label.map((word) => word.boxX)) - 0.01;
  const end = Math.max(...label.map(right)) + 0.05;
  return next.filter((word) => word.boxX + word.boxWidth / 2 >= left && word.boxX + word.boxWidth / 2 <= end);
};

// `wordsOnly`: held empty because the row prints its own code but words no rule clears (#1278): never another
// amount beside a print of the row that has one
type Print = { kind: PageKind; key: string; label: string; code?: string; page: number; reading: Settled; labelWords: DocumentWord[]; column?: FactColumn; midRow?: true; wordsOnly?: true };

const yearColumn = (row: readonly DocumentWord[], valueWords: readonly DocumentWord[]): FactColumn => {
  const years = new Set(
    row.filter((word) => !valueWords.includes(word)).flatMap((word) => {
      const year = GLUED_YEAR.exec(word.text.replace(/[,.]\d{2}$/, ''))?.[1];
      return year !== undefined && !/\d{5}/.test(word.text) ? [Number(year)] : [];
    }),
  );
  return years.size === 1 ? { kind: 'printed', year: [...years][0] } : { kind: 'unplaced' };
};

const withHold = <TReading extends Reading>(reading: TReading, hold: string): TReading =>
  reading.outcome === 'value' ? { ...reading, hold: reading.hold === null ? hold : `${reading.hold} ${hold}` } : reading;

// where the row prints its own code, not as a "line 8299" it names: the last such word, or -1
const ownCodeAt = (row: readonly DocumentWord[], code: string): number => {
  for (let index = row.length - 1; index >= 0; index -= 1) {
    if (row[index].text.replace(STRIP, '') === code && !namesLine(letters(row[index - 1]?.text ?? ''))) return index;
  }
  return -1;
};

// a label's own word: plain letters, or a number shaped like one of the form's codes, a line letter or a
// short line number, right after "line" ("line 3C"), or "amount" for a short one ("amount 15"), "amounts" for
// a line letter ("amounts 9B to 9V", never "amounts 12", which may be an amount), or a comma,
// "and" or "to" carrying on a list a line's name began ("lines 8000, 8290, and 8230"); anything else may be
// an amount ("l,200.00", "1O0", "charges, 12")
// a row letter ("N") or one bracketed word ("(specify):"), with no digit, printed after a T2125 row's own code
const ROW_MARK_AFTER_CODE = /^(?:\p{L}{1,2}|\(\p{L}+\))[:*.]*$/u;
const namesALine = (row: readonly DocumentWord[], index: number, codes: ReadonlySet<string>): boolean => {
  // a footnote's star after a label word ("(specify):*") is the form's mark, never part of an amount
  const core = row[index].text.replace(/^[([]+|[)\],.;:*]+$/g, '');
  if (!/\d/.test(core)) return /^[\p{L}'’-]*$/u.test(core) && !isGarbledAmount(core);
  const short = /^\d{1,2}[A-Z]?$/.test(core);
  const before = row[index - 1]?.text.trim() ?? '';
  const word = letters(before);
  // any line a formula points at ("minus line 8500"), on this form or not
  if (/^\d{3,5}$/.test(core) && namesLine(word) && pointedAt(row, index)) return true;
  if (!codes.has(core) && !short) return false;
  const linked = (at: number): boolean => at >= 0 && /\d/.test(row[at].text) && namesALine(row, at, codes);
  const lettered = /^\d{1,2}[A-Z]$/.test(core);
  return namesLine(word) || (word === 'amount' && short) || (word === 'amounts' && lettered) || (before.endsWith(',') && linked(index - 1)) || ((word === 'and' || word === 'to') && linked(index - 2));
};

type Caption = { setting: RowSetting; match: LabelMatch };

// the setting whose wording the row prints longest, its words before the wording short ones only
const captionOf = (row: readonly DocumentWord[], kind: PageKind): Caption | undefined => {
  let best: Caption | undefined;
  for (const setting of kind.rows) {
    for (const wording of setting.wordings) {
      const match = findWording(row, wording);
      if (match !== undefined && (best === undefined || match.length > best.match.length)) best = { setting, match };
    }
    if (best === undefined && setting.codeAlone && setting.code !== undefined) {
      const index = row.findIndex((word, place) => word.text.replace(STRIP, '') === setting.code && row.slice(0, place).some((one) => /[a-z]{3}/.test(fold(one.text))));
      if (index !== -1 && !namesLine(letters(row[index - 1]?.text ?? ''))) best = { setting, match: { start: index, end: index + 1, length: 0 } };
    }
  }
  return best;
};

// #1230: a caption printed after a formula in words ("Line 73 minus line 78 … BC tax reduction = 12.50 79")
// is its row's only when nothing but its amount box and row number follow it, and only when something is
// printed there: such a row is read as a value or a hold, never a blank. With no row-start caption only.
const midRowCaptionOf = (row: readonly DocumentWord[], kind: PageKind, rowNumbers: ReturnType<typeof printedPage>): Caption | undefined => {
  let best: Caption | undefined;
  for (const setting of kind.rows) {
    for (const wording of setting.wordings) {
      const match = findWording(row, wording, true);
      if (match === undefined || (best !== undefined && match.length <= best.match.length)) continue;
      // in brackets it names another row: "line 70 minus line 71 (BC tax reduction)"
      const lead = [...row.slice(0, match.start).map((word) => word.text), /^[^\p{L}]*/u.exec(row[match.start].text)?.[0] ?? ''].join(' ');
      if (/\([^)]*$/.test(lead)) continue;
      // a constant the form prints is not the row: "Maximum RRSP deduction limit", "Base amount for the … reduction"
      if (CONSTANT.test(row.slice(0, match.start).map((word) => letters(word.text)).reverse().find((word) => !JOINING.test(word)) ?? '')) continue;
      const after = withoutRowNumbers(row.slice(match.end), rowNumbers);
      if (after.some((word) => /[a-z]{4}/.test(fold(word.text)))) continue;
      const printed = read(after, setting, kind, row.slice(match.start, match.end)).outcome;
      if (printed === 'value' || printed === 'reference') best = { setting, match };
    }
  }
  return best;
};

// a slip prints its boxes in a grid: after the first caption, each next box caption on the same row
const slipCaptionsOf = (row: readonly DocumentWord[], kind: PageKind, first: Caption): Caption[] => {
  const captions = [first];
  for (let last = first; last.setting.place === 'rightOrBelow'; ) {
    const from = last.match.end;
    const next = captionOf(row.slice(from), kind);
    if (next === undefined || next.setting.place !== 'rightOrBelow' || next.match.length === 0) break;
    last = { setting: next.setting, match: { ...next.match, start: next.match.start + from, end: next.match.end + from } };
    captions.push(last);
  }
  return captions.length > 1 && first.setting.place === 'rightOrBelow' ? captions : [first];
};

// where a caption's box starts: its box word and code printed before the wording
const captionFrom = (row: readonly DocumentWord[], caption: Caption, kind: PageKind, floor: number): number => {
  let from = caption.match.start;
  while (from > floor && [caption.setting.code, kind.codeWord].some((mark) => mark !== undefined && fold(row[from - 1].text.replace(STRIP, '')) === fold(mark))) from -= 1;
  return from;
};

type Found = { setting: RowSetting; labelWords: DocumentWord[]; reading: Reading; wordsOnly?: true };

const BOX_NUMBER = /^\d{1,3}$/;

// where a printed box starts, known or not: a box word and its number, or a box number before words
const boxStarts = (row: readonly DocumentWord[], kind: PageKind): number[] =>
  row.flatMap((word, index) => {
    const text = word.text.replace(STRIP, '');
    const next = row[index + 1];
    if (isBoxWord(word, kind) && BOX_NUMBER.test(next?.text.replace(STRIP, '') ?? '')) return [index];
    const numbered = BOX_NUMBER.test(text) && /\p{L}{3}/u.test(next?.text ?? '') && !isBoxWord(next, kind);
    return numbered && !isBoxWord(row[index - 1], kind) && !namesLine(letters(row[index - 1]?.text ?? '')) ? [index] : [];
  });

const UNKNOWN_BOX = -2;

// #1088: boxes side by side, each amount under the caption whose column it sits in; an amount in
// no column or across two holds every box still waiting for one, so no amount is on two boxes.
// A column ends where the next printed box starts; an amount under a box with no setting is no box's
const readColumns = (kind: PageKind, rows: readonly DocumentWord[][], at: number, captions: readonly Caption[], rowNumbers: ReturnType<typeof printedPage>, claimed: ReadonlySet<string>) => {
  const row = rows[at];
  const froms = captions.map((caption, index) => captionFrom(row, caption, kind, index === 0 ? 0 : captions[index - 1].match.end));
  const unknownStarts = boxStarts(row, kind).filter((start) => !captions.some((caption, index) => start >= froms[index] && start < caption.match.end));
  const nextStart = (after: number): number => Math.min(...[...froms, ...unknownStarts].filter((start) => start >= after), row.length);
  const found: Found[] = captions.map((caption) => {
    const labelWords = row.slice(caption.match.start, caption.match.end);
    return { setting: caption.setting, labelWords, reading: read(withoutRowNumbers(row.slice(caption.match.end, nextStart(caption.match.end)), rowNumbers), caption.setting, kind, labelWords) };
  });
  const waiting = found.filter((one) => one.reading.outcome !== 'value');
  const under = rows[at + 1];
  const own = new Set(captions.map((caption) => caption.setting.code));
  const otherCodes = new Set(kind.rows.filter((one) => one.code !== undefined && !own.has(one.code)).map((one) => one.code as string));
  const labels = captions.flatMap((caption, index) => row.slice(froms[index], caption.match.end));
  if (
    waiting.length === 0 ||
    under === undefined ||
    under.some((word) => claimed.has(word.id) || /[a-z]{4}/.test(fold(word.text)) || otherCodes.has(word.text.replace(STRIP, ''))) ||
    Math.min(...under.map((word) => word.boxY)) - Math.max(...labels.map((word) => word.boxY + word.boxHeight)) > 2.5 * Math.max(...labels.map((word) => word.boxHeight))
  ) {
    return { found, taken: [] as DocumentWord[] };
  }
  const lefts = froms.map((from, index) => Math.min(...row.slice(from, captions[index].match.end).map((word) => word.boxX)) - 0.01);
  const edges = [...lefts.map((left, column) => ({ left, column })), ...unknownStarts.map((start) => ({ left: row[start].boxX - 0.01, column: UNKNOWN_BOX }))].sort(
    (one, other) => one.left - other.left,
  );
  const end = Math.max(...row.map(right)) + 0.05;
  const columnOf = (word: DocumentWord): number => {
    const middle = word.boxX + word.boxWidth / 2;
    if (middle < edges[0].left || middle > end || edges.slice(1).some(({ left }) => word.boxX < left && right(word) > left)) return -1;
    return edges.reduce((column, edge) => (edge.left <= middle ? edge.column : column), -1);
  };
  const amounts = withoutRowNumbers(under, rowNumbers).filter((word) => /\d/.test(word.text) && columnOf(word) !== UNKNOWN_BOX);
  if (amounts.some((word) => columnOf(word) === -1)) {
    for (const one of waiting) one.reading = { outcome: 'value', value: '', words: amounts, hold: COLUMNS_HOLD };
    return { found, taken: under };
  }
  const taken: DocumentWord[] = [];
  for (const one of waiting) {
    const column = amounts.filter((word) => columnOf(word) === found.indexOf(one));
    const reading = read(column, one.setting, kind);
    if (reading.outcome !== 'value') continue;
    one.reading = reading;
    taken.push(...column);
  }
  return { found, taken };
};

// one page of one kind: each printed row read by the setting whose wording it prints longest, or on
// a slip by each box caption the row prints side by side
const readPage = (kind: PageKind, rows: readonly DocumentWord[][], rowNumbers: ReturnType<typeof printedPage>, claimed: Set<string>, headings: readonly RegExp[]): Print[] => {
  const prints: Print[] = [];
  const codes: ReadonlySet<string> = new Set(kind.rows.flatMap((setting) => (setting.code === undefined ? [] : [setting.code])));
  // #1230: a caption printed mid-row is read after every row-start one, only for a field none of whose
  // row-start rows on this page prints an amount, and only from its field's one such row: "Maximum RRSP
  // deduction limit for 2026 33,000" never stands beside the statement's own "2026 RRSP deduction limit"
  const midRows: { at: number; caption: Caption }[] = [];
  // a list's rows name payers and slips in their words, so a caption mid-row there is the list's, never a row
  const listFrom = rows.findIndex((row) => headings.some((heading) => heading.test(rowText(row))));
  const midAllowed = new Map<number, Caption>();
  for (const pass of ['start', 'mid'] as const) {
    if (pass === 'mid') {
      for (const { at, caption } of midRows) {
        const key = caption.setting.key;
        const valued = prints.some((print) => print.key === key && print.reading.outcome === 'value');
        if (!valued && midRows.filter((one) => one.caption.setting.key === key).length === 1) midAllowed.set(at, caption);
      }
    }
    for (const [at, row] of rows.entries()) {
      if (pass === 'mid' && !midAllowed.has(at)) continue;
      if (row.some((word) => claimed.has(word.id))) continue;
      // a line with a T1 line number is the line reader's
      if (row.some((word, index) => isT1Code(word, row[index - 1]))) continue;
      // const best = captionOf(row, kind);
      const best = pass === 'mid' ? midAllowed.get(at) : captionOf(row, kind);
      if (pass === 'start' && best === undefined) {
        if (listFrom !== -1 && at >= listFrom) continue;
        const mid = midRowCaptionOf(row, kind, rowNumbers);
        if (mid !== undefined) midRows.push({ at, caption: mid });
        continue;
      }
      if (best === undefined) continue;
      const captions = slipCaptionsOf(row, kind, best);
      let found: Found[];
      let taken: readonly DocumentWord[] = [];
      if (captions.length > 1) ({ found, taken } = readColumns(kind, rows, at, captions, rowNumbers, claimed));
      else {
        const { setting, match } = best;
        const labelWords = row.slice(match.start, match.end);
        const ownCode = kind.codePrinted && setting.code !== undefined ? ownCodeAt(row, setting.code) : -1;
        // the row's own printed code is never an amount with a row number glued on ("8518" is not "851" and 8)
        const amountWords = (words: readonly DocumentWord[]): DocumentWord[] => words.flatMap((word) => (word === row[ownCode] ? [word] : withoutRowNumbers([word], rowNumbers)));
        let reading = read(amountWords(row.slice(match.end)), setting, kind, labelWords);
        // a form that prints each line's code prints the amount in the box right of it, so nothing at all right
        // of the code, with only the label's own words left of it, is a blank line; a value is never taken from
        // right of the code, as nothing else on the T2125 checks it
        const held = reading.outcome !== 'value' || reading.hold !== null;
        // after the code, only a row letter or a bracketed word with no digit ("N", "(specify)"): no amount
        // ("OO" is a garbled amount, never a row letter)
        const markedAfter = row.slice(ownCode + 1).every((word) => ROW_MARK_AFTER_CODE.test(word.text.trim()) && !isGarbledAmount(word.text.trim()));
        if (held && ownCode >= match.end && markedAfter && row.slice(match.end, ownCode).every((_, offset) => namesALine(row, match.end + offset, codes))) {
          reading = { outcome: 'blank' };
        }
        if (reading.outcome !== 'value' && setting.place === 'rightOrBelow') {
          const under = below(rows, at, row.slice(captionFrom(row, best, kind, 0), match.end), kind, setting, claimed);
          const underReading = read(withoutRowNumbers(under, rowNumbers), setting, kind);
          if (underReading.outcome === 'value') {
            reading = underReading;
            taken = under;
          }
        }
        // #1278: a row that prints its own code is a row, never a sentence dropped as words: every line gets an
        // outcome, so one whose words the rules above can't clear is held
        const wordsOnly = reading.outcome === 'words' && ownCode >= match.end;
        if (wordsOnly) reading = { outcome: 'value', value: '', words: row.slice(match.end, ownCode + 1), hold: UNREADABLE_HOLD };
        found = [{ setting, labelWords, reading, ...(wordsOnly ? { wordsOnly: true as const } : {}) }];
      }
      // #1088: a list's heading worded like a caption, with no amount of its own, is the list's
      if (found.every((one) => one.reading.outcome !== 'value') && headings.some((heading) => heading.test(rowText(row)))) continue;
      let kept = false;
      for (const { setting, labelWords, reading: printed, wordsOnly } of found) {
        // a title or a sentence that names the row is no row
        if (printed.outcome === 'words') continue;
        let reading: Settled = printed.outcome === 'reference' ? { outcome: 'value', value: '', words: printed.words, hold: LINE_REFERENCE_HOLD } : printed;
        // a form that prints each line's code: the same words with no code are another part's row (a T2125's
        // home office "Property taxes" is not line 9180), so their amount is held and their blank says nothing
        if (kind.codePrinted && setting.code !== undefined && ownCodeAt(row, setting.code) === -1) {
          if (reading.outcome !== 'value') continue;
          // and words that carry on after the form's wording name another row: "Net income (loss) after
          // adjustments" is not line 9946's "Net income (loss)". Such a print is dropped, never shown to a
          // person, where main held it (CODE_NOT_PRINTED_HOLD); safe while `codePrinted` is the T2125's alone,
          // where that line prints its own code on its own row
          const next = row[row.indexOf(labelWords[labelWords.length - 1]) + 1]?.text ?? '';
          if (/^\p{Ll}{3,}/u.test(next) && !POINTING.test(letters(next))) continue;
          reading = withHold(reading, CODE_NOT_PRINTED_HOLD);
        }
        // its rows with no code print their wording only in their own part, so they are kept only when the row
        // prints that wording and no other word ("CCA available to carry forward" is not the home office's)
        const start = row.indexOf(labelWords[0]);
        if (kind.codePrinted && setting.code === undefined && row.some((word, index) => (index < start || index >= start + labelWords.length) && /[a-z]/.test(fold(word.text)))) {
          if (reading.outcome !== 'value') continue;
          reading = withHold(reading, MORE_WORDS_HOLD);
        }
        if (holdsSin(row.map((word) => word.text).join(' '))) reading = { outcome: 'value', value: '', words: labelWords, hold: ROW_SIN_HOLD };
        let column: FactColumn | undefined;
        if (reading.outcome === 'value' && setting.year === 'label') {
          // column = yearColumn(row, reading.words);
          // a mid-row caption's year is printed with it, never in the instruction before it
          column = yearColumn(pass === 'mid' ? row.slice(best.match.start) : row, reading.words);
          if (column.kind === 'unplaced') reading = withHold(reading, YEAR_NOT_PRINTED_HOLD);
        }
        // a mid-row caption is weaker proof than one starting its row: never a clean value
        if (pass === 'mid' && reading.outcome === 'value' && reading.hold === null) reading = { ...reading, hold: MID_ROW_HOLD };
        kept = true;
        prints.push({ kind, key: setting.key, label: setting.label, ...(setting.code === undefined ? {} : { code: setting.code }), page: labelWords[0].pageNumber, reading, labelWords, ...(column === undefined ? {} : { column }), ...(pass === 'mid' ? { midRow: true as const } : {}), ...(wordsOnly === true ? { wordsOnly: true as const } : {}) });
      }
      if (kept) for (const word of [...row, ...taken]) claimed.add(word.id);
    }
  }
  for (const list of kind.lists) prints.push(...readList(kind, list, rows, rowNumbers, claimed));
  return prints;
};

const LIST_ROWS = 40;
const HEADER_ROWS = 2;
const LIST_SETTING: Pick<RowSetting, 'code'> = {};

// a heading's rows below it, each a name and one amount, until a total or a row with none
const readList = (kind: PageKind, list: ListSetting, rows: readonly DocumentWord[][], rowNumbers: ReturnType<typeof printedPage>, claimed: Set<string>): Print[] => {
  const prints: Print[] = [];
  const headingAt = rows.findIndex((row) => list.heading.test(rowText(row)) && !row.some((word, index) => isT1Code(word, row[index - 1])));
  if (headingAt === -1) return prints;
  let headers = 0;
  for (const row of rows.slice(headingAt + 1, headingAt + 1 + LIST_ROWS + HEADER_ROWS)) {
    if (row.some((word) => claimed.has(word.id)) || row.some((word, index) => isT1Code(word, row[index - 1]))) break;
    const words = withoutRowNumbers(row, rowNumbers);
    // a garbled word first in the row is the payer's name ("S.O.S. Savings"), never its amount
    const firstNumber = words.findIndex((word, index) => (/\d/.test(word.text) && !/\p{L}{2}/u.test(word.text)) || (index > 0 && isGarbledAmount(word.text.trim().replace(STRIP, ''))));
    const name = (firstNumber === -1 ? words : words.slice(0, firstNumber)).filter((word) => /\p{L}/u.test(word.text));
    const total = list.end.test(rowText(row));
    const { found } = candidates(firstNumber === -1 ? [] : words.slice(firstNumber), LIST_SETTING, kind);
    if (found.length === 0 || name.length === 0) {
      if (prints.length === 0 && !total && headers < HEADER_ROWS) {
        headers += 1;
        continue;
      }
      break;
    }
    let reading: Reading = found.length > 1 ? { outcome: 'value', value: '', words: found.flatMap((one) => one.words), hold: SEVERAL_HOLD } : { outcome: 'value', ...parsedAmount(found[0], kind), words: found[0].words };
    const rowSin = holdsSin(row.map((word) => word.text).join(' '));
    const label = rowSin ? '' : name.filter((word) => !holdsSin(word.text) && !holdsNineDigits(word.text)).map((word) => word.text).join(' ');
    if (rowSin) reading = { outcome: 'value', value: '', words: name, hold: ROW_SIN_HOLD };
    for (const word of row) claimed.add(word.id);
    const ofList = prints.filter((one) => one.key.startsWith(`${list.key}_`)).length + 1;
    prints.push({ kind, key: total ? `${list.key}_total` : `${list.key}_${ofList}`, label: total ? `${list.label} total` : `${list.label} ${label}`.trim(), page: row[0].pageNumber, reading, labelWords: name });
    if (total) break;
  }
  return prints;
};

const boxOf = (words: readonly DocumentWord[]) => {
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  return { boxX: left, boxY: top, boxWidth: Math.max(...words.map(right)) - left, boxHeight: Math.max(...words.map((word) => word.boxY + word.boxHeight)) - top };
};

const labelOf = (print: Print, occurrence: string): string => {
  const code = print.code !== undefined && print.kind.codeWord !== undefined ? `${print.kind.codeWord} ${print.code}: ` : '';
  const year = print.column?.kind === 'printed' ? (/\b(?:for|of|in)$/i.test(print.label) ? ` ${print.column.year}` : ` (${print.column.year})`) : '';
  return `${code}${print.label}${year} (${print.kind.name}${occurrence})`;
};

const factOf = (print: Print, suffix = '', occurrence = ''): CheckedFact => {
  const { reading } = print;
  const base = { fieldName: `t1.${print.kind.kind}.${print.key}${suffix}`, fieldLabel: labelOf(print, occurrence), sourceMethod: T1_PAGE_SOURCE, pageNumber: print.page, confidence: null };
  if (reading.outcome !== 'value') return { ...base, valueType: 'money', extractionState: 'blank', extractedValue: '', ...boxOf(print.labelWords), holdReason: PAGE_BLANK_HOLD };
  const valueType = print.kind.rows.find((row) => row.key === print.key)?.value === 'code' ? 'text' : 'money';
  return {
    ...base,
    valueType,
    extractionState: 'present',
    extractedValue: reading.value,
    ...boxOf(reading.words.length > 0 ? reading.words : print.labelWords),
    holdReason: reading.hold,
    ...(print.column === undefined ? {} : { column: print.column }),
  };
};

const yearKey = (print: Print): string => (print.column?.kind === 'printed' ? String(print.column.year) : '');

// "same": one value a row (a year apart when printed), so a print that differs is held beside the
// others; a blank only when nothing is printed anywhere. "each": every print its own row, numbered.
const factsOf = (prints: readonly Print[]): CheckedFact[] => {
  const groups = new Map<string, Print[]>();
  for (const print of prints) {
    const group = `${print.kind.kind}\u0000${print.key}`;
    groups.set(group, [...(groups.get(group) ?? []), print]);
  }
  const facts: CheckedFact[] = [];
  // for (const group of groups.values()) {
  for (const printed of groups.values()) {
    // #1230: a row-start print with an amount, on any page, outranks the field's mid-row prints (the same
    // year's, when both print one): another page's "… RRSP deduction limit for 2026 33,000" is not this row
    const rowStart = printed.filter((print) => print.midRow !== true && print.reading.outcome === 'value');
    const sameYear = (left: Print, right: Print): boolean => yearKey(left) === '' || yearKey(right) === '' || yearKey(left) === yearKey(right);
    const group = printed.filter((print) => print.midRow !== true || !rowStart.some((start) => sameYear(start, print)));
    if (group[0].kind.repeats === 'each') {
      group.forEach((print, index) => facts.push(group.length === 1 ? factOf(print) : factOf(print, index === 0 ? '' : `_${index + 1}`, ` ${index + 1}`)));
      continue;
    }
    // #1278 re-review S3: a row held empty for its words alone is no other amount beside a print that has one
    const hasAmount = group.some((print) => print.reading.outcome === 'value' && print.reading.value !== '');
    const valued = group.filter((print) => print.reading.outcome === 'value' && !(hasAmount && print.wordsOnly === true));
    if (valued.length === 0) {
      facts.push(factOf(group[0]));
      continue;
    }
    const byYear = new Map<string, Print[]>();
    for (const print of valued) byYear.set(yearKey(print), [...(byYear.get(yearKey(print)) ?? []), print]);
    for (const same of byYear.values()) {
      const valueOf = (print: Print): string => (print.reading.outcome === 'value' ? print.reading.value : '');
      if (new Set(same.map(valueOf)).size === 1) {
        facts.push(factOf(same.find((print) => print.reading.outcome === 'value' && print.reading.hold === null) ?? same[0]));
        continue;
      }
      const seen = new Set<string>();
      for (const print of same) {
        if (seen.has(valueOf(print))) continue;
        seen.add(valueOf(print));
        facts.push(factOf({ ...print, reading: withHold(print.reading, PRINTED_TWICE_HOLD) }));
      }
    }
  }
  return facts;
};

export type PageKindCounts = Record<string, { pages: number; kept: number; blank: number; held: number; notFound: number }>;

// codes and counts only, for the run's log: never a value
const countsOf = (kinds: readonly PageKind[], pages: ReadonlyMap<string, number>, facts: readonly CheckedFact[]): PageKindCounts =>
  Object.fromEntries(
    kinds
      .filter((kind) => (pages.get(kind.kind) ?? 0) > 0)
      .map((kind) => {
        const own = facts.filter((fact) => fact.fieldName.startsWith(`t1.${kind.kind}.`));
        const keys = new Set(own.map((fact) => fact.fieldName.split('.')[2]));
        return [
          kind.kind,
          {
            pages: pages.get(kind.kind) ?? 0,
            kept: own.filter((fact) => fact.extractionState === 'present' && fact.holdReason === null).length,
            blank: own.filter((fact) => fact.extractionState === 'blank').length,
            held: own.filter((fact) => fact.extractionState === 'present' && fact.holdReason !== null).length,
            notFound: kind.rows.filter((row) => ![...keys].some((one) => one === row.key || one.startsWith(`${row.key}_`))).length,
          },
        ];
      }),
  );

// Holds that mean the row is not an ordinary unread amount: the text never fills these in
const NEVER_FILLED_BY_TEXT: readonly string[] = [YEAR_SHAPED_HOLD, ROW_SIN_HOLD, COLUMNS_HOLD, MINUS_AFTER_HOLD];

// Each row that prints its own line code is read a second time from the OCR's text of its page. An amount
// the text supplies is held for a person to check; a row the words filled with its own code is blank.
const withSecondReading = (prints: readonly Print[], pageText: ReadonlyMap<number, string> | undefined): Print[] => {
  if (pageText === undefined) return [...prints];
  return prints.map((print) => {
    const text = pageText.get(print.page);
    const { reading } = print;
    if (text === undefined || print.code === undefined || print.midRow === true || reading.outcome === 'words') return print;
    const words = reading.outcome === 'value' ? { value: reading.value, held: reading.hold } : { value: '', held: null };
    const settled = settleRow(words, print.code, amountAfterCode(text, print.code), (hold) => hold !== null && NEVER_FILLED_BY_TEXT.includes(hold));
    if (settled.change === 'none') return print;
    if (settled.change === 'blank') return { ...print, reading: { outcome: 'blank' as const } };
    if (settled.change === 'amount') return { ...print, reading: { outcome: 'value' as const, value: settled.value, words: reading.outcome === 'value' ? reading.words : print.labelWords, hold: settled.hold } };
    return { ...print, reading: withHold(reading, settled.hold) };
  });
};

const CENTS_PRINTED = /\d[.,]\d{2}\)?[-–−]?$/;

export const t1PageKindFacts = (
  document: DocumentWords,
  settings: { neverOn: readonly Mark[]; kinds: readonly PageKind[] } = PAGE_KINDS,
): { facts: CheckedFact[]; counts: PageKindCounts } => {
  const forms = t1PageForms(document);
  const pages = new Map<string, number>();
  const prints: Print[] = [];
  const footMarks = settings.kinds.flatMap((kind) => kind.marks.filter((mark) => mark.band === 'foot'));
  const runsOn = settings.neverOn.filter((mark) => mark.pagesAfter === true);
  // a T2 prints its mark on its first page only: its later pages are skipped until the return or a
  // form's own foot code comes back
  let outside = false;
  for (const pageNumber of [...new Set(document.words.map((word) => word.pageNumber))].sort((left, right) => left - right)) {
    if (forms.get(pageNumber)?.name === RETURN_PAGES) {
      outside = false;
      continue;
    }
    const words = document.words.filter((word) => word.pageNumber === pageNumber);
    const rows = visualRows(words);
    if (marked(rows, runsOn)) outside = true;
    else if (outside && marked(rows, footMarks)) outside = false;
    if (outside || marked(rows, settings.neverOn)) continue;
    const gluedCents = gluedCentsProof(words);
    const rowNumbers = printedPage(pageLines(words), gluedCents);
    // a page that prints cents anywhere may have lost a decimal mark: whole dollars there are held
    const printsCents = gluedCents || words.some((word) => CENTS_PRINTED.test(word.text.trim()));
    const claimed = new Set<string>();
    const onPage = settings.kinds.filter((kind) => marked(rows, kind.marks));
    const headings = onPage.flatMap((kind) => kind.lists.map((list) => list.heading));
    for (const kind of onPage) {
      pages.set(kind.kind, (pages.get(kind.kind) ?? 0) + 1);
      prints.push(...readPage(printsCents && kind.wholeDollars ? { ...kind, wholeDollars: false } : kind, rows, rowNumbers, claimed, headings));
    }
  }
  const facts = factsOf(withSecondReading(prints, document.pageText));
  return { facts, counts: countsOf(settings.kinds, pages, facts) };
};
