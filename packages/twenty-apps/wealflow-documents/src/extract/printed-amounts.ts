import { CENTS_MISSING_HOLD, type CheckedFact } from './check-facts.ts';
import { type DocumentWord, type DocumentWords, pageLines } from './document-words.ts';
import { readDate } from './read-values.ts';
import { amountCents, blankForm, blankWords } from './blank-forms.ts';
import { type PageForm, t1PageForms } from './t1-rows.ts';

// #843: every amount printed on a T1 or a notice is accounted for, so a person
// never has to walk every line. After a document is read, each money-shaped number printed on its
// pages ends as one outcome:
// - read: a kept value's own words;
// - toCheck: a held value's words, or a held note's row;
// - otherYear: a kept value filed under another year (a last-year column);
// - one of the known non-values below;
// - formText: a number in the form's own words (instructions, worksheets), counted, never held;
// - missed: anything else where the form prints its answers. One held note names their pages.
// - scratch (#885): the same, on a row that prints no line number: a worksheet's working-out.
// - offReturn: on a T1, a number that would be missed on a page that isn't the CRA return's own
//   (the product ruling, 14 Nov): counted apart, never held.
// Counts and page numbers only, never a value. No rule may hide a real amount: a number no rule
// is sure of is missed.

export type NotValue =
  // a date: eight digit boxes of a real date, a typed one, or a day or year beside a month's name
  | 'date'
  // "Page 3 of 10", or a lone small number at the page's top or bottom edge
  | 'pageNumber'
  // the form's row number at a line's end, in a run rising by one down the page
  | 'rowNumber'
  // a line code of the family's own list, never in an amount's place
  | 'lineCode'
  // a year in a label: the document's year or one near it, followed by words or by an amount
  | 'yearInLabel'
  // the number after "Step", "Part", "Schedule", "line", "box" and the like
  | 'labelNumber'
  // a form's edition, "(24)" just after its number ("5010-R E (24)")
  | 'formEdition'
  // an account, reference or phone number: five digits or more, no separator, after its label
  | 'reference'
  // a rate: a number with "%"
  | 'rate';

export const NOT_VALUES: readonly NotValue[] = ['date', 'pageNumber', 'rowNumber', 'lineCode', 'yearInLabel', 'labelNumber', 'formEdition', 'reference', 'rate'];

export type PrintedAmounts = {
  printed: number;
  read: number;
  toCheck: number;
  otherYear: number;
  notValues: Record<NotValue, number>;
  // a number in the form's own words (instructions, worksheets): counted, never held
  formText: number;
  // a number where the form prints its answers that nothing explains, on a row that prints, or
  // may print, a line number
  missed: number;
  // each page with a missed amount, and how many
  missedOnPages: Record<string, number>;
  // #885: the same on a row with no line number, a worksheet's working-out.
  // Counted apart from missed, and still in the held note
  scratch: number;
  scratchOnPages: Record<string, number>;
  // the same, on pages that aren't the CRA return's own (returnPagesOnly): never held
  offReturn: number;
  offReturnOnPages: Record<string, number>;
  // the counts in words, for the Reading summary
  line: string;
};

export type CountedFact = Pick<
  CheckedFact,
  'fieldName' | 'extractedValue' | 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight' | 'holdReason'
> & { valueYear: number | null };

export type AmountOptions = {
  // the family's line codes: a code is a label, never an amount
  codes: ReadonlySet<string>;
  // the document's own year, when its values have one: a value filed under another is "another year"
  ownYear: number | null;
  // the held note's field name prefix ("t1", "noa")
  fieldPrefix: string;
  // a T1: only the CRA return's own pages hold a missed amount
  returnPagesOnly?: boolean;
};

export const AMOUNTS_NOT_READ = 'amounts_not_read';
const pageList = (pages: readonly number[]): string =>
  pages.length === 1 ? `Page ${pages[0]}` : `Pages ${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]}`;
// one note for the document (#843, the team’s N2 ruling), naming every page with a missed amount
export const amountsNotReadHold = (pages: readonly number[], count: number): string =>
  `${pageList(pages)} ${pages.length === 1 ? 'prints' : 'print'} ${count} ${count === 1 ? 'amount' : 'amounts'} the reader didn’t read or explain, where the form prints its answers. ` +
  `Check ${count === 1 ? 'it' : 'them'} on ${pages.length === 1 ? 'the page' : 'those pages'}.`;

type Token = { word: DocumentWord; core: string; at: number };
type Line = { words: DocumentWord[]; tokens: Map<number, Token> };
type Span = { words: DocumentWord[]; cores: string[]; line: number; first: number; last: number };
type Outcome = 'read' | 'toCheck' | 'otherYear' | 'formText' | 'missed' | 'scratch' | 'offReturn' | NotValue;

// A word is a number when, past its edge marks ("(", "$", a sign, a bullet, a closing ")", a
// trailing "." or ","), and a "CR" or "DR" glued at its end, only digits and the marks an amount
// prints between them are left: "," "." the box's bar, a space. Letters ("T4", "5000-R", "V6B"), a
// dash or slash inside ("2024-05-17", "604-555-1234") or a "%" make it no amount.
const LEAD = /^[([{$+=•●·\-−–]+/;
const TRAIL = /[)\]}$%+=•●·\-−–:;,.*]+$/;
const numericCore = (text: string): string | undefined => {
  let core = text.trim();
  for (let pass = 0; pass < 2; pass += 1) core = core.replace(LEAD, '').replace(TRAIL, '').replace(/(?<=[0-9])(?:CR|DR)$/, '');
  return /^[0-9](?:[0-9,.|│¦ ]*[0-9])?$/.test(core) ? core : undefined;
};

const digitsOf = (text: string): string => text.replace(/[^0-9]/g, '');
// a decimal part: one or two digits after the mark ("63,234" is thousands, not cents)
const CENTS = /[.,|│¦][0-9]{1,2}$/;
const letters = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}]/gu, '');
const isWords = (word: DocumentWord | undefined): boolean => word !== undefined && /\p{L}/u.test(word.text) && !/[0-9]/.test(word.text);
const charWidth = (word: DocumentWord): number => word.boxWidth / Math.max(1, [...word.text].length);
// a word of the form's text: any letter, except a "CR" or "DR" printed after its amount
const isLabelWord = (word: DocumentWord): boolean => /\p{L}/u.test(word.text) && !/^(?:CR|DR)$/i.test(word.text.trim());

// "may" only with its capital (#1035): lower case, it is a common word in a form's instructions
const MONTHS = new Set(
  'jan january feb february mar march apr april jun june jul july aug august sep sept september oct october nov november dec december janv janvier fev fevr fevrier mars avr avril mai juin juil juillet aout sep septembre octobre novembre decembre'.split(' '),
);
const LABEL_WORDS = new Set(
  'step part schedule line box chart section form area column item note question worksheet etape partie annexe ligne case tableau colonne formulaire grille'.split(' '),
);
const REFERENCE_WORDS = new Set(
  'account reference number numero no n phone telephone tel fax transit institution compte'.split(' '),
);
const PAGE_WORDS = new Set(['page', 'p']);
const LINE_WORDS = new Set(['line', 'lines', 'ligne', 'lignes']);
const OF_WORDS = new Set(['of', 'de', 'sur']);

const FIRST_YEAR = 1900;
const LAST_YEAR = 2100;
const isDateYear = (year: number): boolean => year >= FIRST_YEAR && year <= LAST_YEAR;

// the eight digits of a real date, year first
const isRealDate = (digits: string): boolean => digits.length === 8 && isDateYear(Number(digits.slice(0, 4))) && readDate(digits) !== undefined;

const BARE_SMALL = /^[1-9][0-9]{0,2}$/;
// The the product ruling on #847: the CRA return's own pages (main pages, schedules, worksheets, the
// provincial form) print a T1 package form number in their footer ("5006-R", "5000-S1", "5010-C").
// A T-form's statement (T2125, T776), a preparer's summary or a page with no form number is not one.
// No main page read (#863, CR-1's N1 on #847): its footers were lost, so every page holds (undefined).
const returnPages = (pageForms: ReadonlyMap<number, PageForm>): Set<number> | undefined => {
  const forms = [...pageForms];
  if (!forms.some(([, form]) => form.rank === 1)) return undefined;
  return new Set(forms.filter(([, form]) => form.rank === 1 || (form.rank === 2 && /^5/.test(form.name))).map(([pageNumber]) => pageNumber));
};
// a line code glued after its label's letters ("Line15000"), as some summaries print it
const GLUED_CODE = /^\p{L}+([0-9]{5})$/u;
// five digits that are no part of a longer number or an amount: a line number, listed or not (#885)
const FIVE_PLAIN_DIGITS = /(?<![0-9.,])[0-9]{5}(?![0-9]|[.,][0-9])/;
// a form's number: "5010-R", "5000-S1", "T1", "RC4288"
const FORM_NUMBER = /^(?:[0-9]{4}-[A-Z]{1,2}[0-9]?|[A-Z]{1,3}[0-9]{1,4}[A-Z]?)$/;

// a value's digits begin the printed ones (a whole-dollar value, or a row number glued after the
// cents), or a value with no cents printed in whole dollars
const readsAsValue = (digits: string, centsPrinted: boolean, value: string): boolean => {
  const valueDigits = digitsOf(value);
  if (valueDigits === '') return false;
  if (digits.startsWith(valueDigits)) return true;
  return !centsPrinted && /\.00$/.test(value.trim()) && valueDigits.length > 2 && digits.startsWith(valueDigits.slice(0, -2));
};

// dollars held because their cents weren't read (#818), printed with those cents glued on ("999|99"):
// the dollars begin the print, and only the cents (and a glued row number) follow
const readsAsHeldDollars = (digits: string, fact: CountedFact): boolean => {
  if (fact.holdReason?.includes(CENTS_MISSING_HOLD) !== true || !/\.00$/.test(fact.extractedValue.trim())) return false;
  const dollars = digitsOf(fact.extractedValue).slice(0, -2);
  return dollars !== '' && digits.startsWith(dollars) && digits.length - dollars.length <= 4;
};

// how every amount is stored: digits, a point, two cents
const MONEY_FORM = /^-?[0-9]+\.[0-9]{2}$/;

// exactly a value's digits, or a value with no cents printed in whole dollars
const sameDigits = (digits: string, centsPrinted: boolean, value: string): boolean => {
  const valueDigits = digitsOf(value);
  if (valueDigits === '') return false;
  return digits === valueDigits || (!centsPrinted && /\.00$/.test(value.trim()) && valueDigits.length > 2 && digits === valueDigits.slice(0, -2));
};

export const countPrintedAmounts = (
  document: DocumentWords,
  facts: readonly CountedFact[],
  options: AmountOptions,
): { counts: PrintedAmounts; notes: CheckedFact[] } => {
  const notValues = Object.fromEntries(NOT_VALUES.map((kind) => [kind, 0])) as Record<NotValue, number>;
  const counts = { printed: 0, read: 0, toCheck: 0, otherYear: 0, formText: 0, missed: 0, scratch: 0, offReturn: 0 };
  const missedOnPages: Record<string, number> = {};
  const scratchOnPages: Record<string, number> = {};
  const offReturnOnPages: Record<string, number> = {};
  const unreadWords = new Map<number, DocumentWord[]>();
  const used = new Set<CountedFact>();
  const pageNumbers = [...new Set(document.words.map((word) => word.pageNumber))].sort((left, right) => left - right);
  const pageForms = options.returnPagesOnly === true ? t1PageForms(document) : undefined;
  const onReturnPages = pageForms === undefined ? undefined : returnPages(pageForms);

  for (const pageNumber of pageNumbers) {
    const pageWords = document.words.filter((word) => word.pageNumber === pageNumber);
    const onReturn = onReturnPages === undefined || onReturnPages.has(pageNumber);
    const pageForm = pageForms?.get(pageNumber);
    const blankYear = pageForm?.edition ?? options.ownYear;
    const blank = pageForm?.form === undefined || blankYear === null ? undefined : blankForm(pageForm.form, blankYear);
    const lines: Line[] = pageLines(pageWords).map((words) => {
      const tokens = new Map<number, Token>();
      words.forEach((word, at) => {
        const core = numericCore(word.text);
        if (core !== undefined) tokens.set(at, { word, core, at });
      });
      return { words, tokens };
    });
    const top = Math.min(...pageWords.map((word) => word.boxY));
    const bottom = Math.max(...pageWords.map((word) => word.boxY + word.boxHeight));
    const edge = (bottom - top) * 0.06;
    const onPage = facts.filter((fact) => fact.pageNumber === pageNumber);
    const valued = onPage.filter((fact) => digitsOf(fact.extractedValue) !== '');
    const factOutcome = (fact: CountedFact): Outcome => {
      if (fact.holdReason !== null) return 'toCheck';
      return fact.valueYear !== null && options.ownYear !== null && fact.valueYear !== options.ownYear ? 'otherYear' : 'read';
    };
    const wordInside = (word: DocumentWord, fact: CountedFact) => {
      const x = word.boxX + word.boxWidth / 2;
      const y = word.boxY + word.boxHeight / 2;
      return x >= fact.boxX && x <= fact.boxX + fact.boxWidth && y >= fact.boxY && y <= fact.boxY + fact.boxHeight;
    };
    const rowNotes = onPage.filter((fact) => fact.extractedValue === '' && fact.holdReason !== null && linesIn(pageWords, fact) <= 2);
    // the right edge of each number with no label word after it on its line: a form's answer column
    const columnEdges = lines.flatMap((line, lineIndex) =>
      [...line.tokens.keys()]
        .filter((at) => !line.words.slice(at + 1).some(isLabelWord))
        .map((at) => ({ lineIndex, right: line.words[at].boxX + line.words[at].boxWidth })),
    );

    // the right edges of the column's amounts: printed with cents or a thousands mark (N1 on #1036)
    const amountEdges = lines.flatMap((line, lineIndex) =>
      [...line.tokens.entries()]
        .filter(([at, token]) => /[.,|│¦][0-9]/.test(token.core) && !line.words.slice(at + 1).some(isLabelWord))
        .map(([at]) => ({ lineIndex, right: line.words[at].boxX + line.words[at].boxWidth })),
    );

    // #885: a line number may be printed on the amount's row: five plain digits (every listed
    // code is five, glued to a label too) on its line or within half a box of its height. Further
    // off but still overlapping, only a code with no number of its own on its line: a neighbouring
    // row's code has its amount. Or its row wrapped: alone under a line ending in a listed code.
    const mayHaveLineNumber = (span: Span): boolean => {
      const top = Math.min(...span.words.map((word) => word.boxY));
      const bottom = Math.max(...span.words.map((word) => word.boxY + word.boxHeight));
      const within = (middle: number, from: number, to: number) => middle >= from && middle <= to;
      const near = (word: DocumentWord) =>
        word.line === span.words[0].line || within(word.boxY + word.boxHeight / 2, top, bottom) || within((top + bottom) / 2, word.boxY, word.boxY + word.boxHeight);
      const hasOwnNumber = (word: DocumentWord) =>
        lines.some((line) => line.words.includes(word) && [...line.tokens.values()].some((token) => token.word !== word && !options.codes.has(token.core)));
      const onRow = (word: DocumentWord) => near(word) || (word.boxY < bottom && word.boxY + word.boxHeight > top && !hasOwnNumber(word));
      if (pageWords.some((word) => !span.words.includes(word) && FIVE_PLAIN_DIGITS.test(word.text) && onRow(word))) return true;
      const above = lines[span.line - 1]?.words ?? [];
      const ending = above[above.length - 1]?.text.trim() ?? '';
      const alone = lines[span.line].words.length === span.words.length;
      return alone && (options.codes.has(numericCore(ending) ?? '') || options.codes.has(GLUED_CODE.exec(ending)?.[1] ?? ''));
    };

    const outcome = (found: Outcome, span: Span) => {
      const unread = found === 'missed' && !onReturn ? 'offReturn' : found;
      const kind = unread === 'missed' && !mayHaveLineNumber(span) ? 'scratch' : unread;
      counts.printed += 1;
      if (kind === 'read' || kind === 'toCheck' || kind === 'otherYear' || kind === 'formText' || kind === 'missed' || kind === 'scratch' || kind === 'offReturn') counts[kind] += 1;
      else notValues[kind] += 1;
      if (kind === 'offReturn') offReturnOnPages[String(pageNumber)] = (offReturnOnPages[String(pageNumber)] ?? 0) + 1;
      if (kind === 'missed') missedOnPages[String(pageNumber)] = (missedOnPages[String(pageNumber)] ?? 0) + 1;
      if (kind === 'scratch') scratchOnPages[String(pageNumber)] = (scratchOnPages[String(pageNumber)] ?? 0) + 1;
      // the held note is for both piles, as before the piles were counted apart
      if (kind === 'missed' || kind === 'scratch') unreadWords.set(pageNumber, [...(unreadWords.get(pageNumber) ?? []), ...span.words]);
    };

    // the right or left end number of each line, for the row-number run
    const endNumber = (line: Line, side: 'left' | 'right'): number | undefined => {
      const at = side === 'left' ? 0 : line.words.length - 1;
      const token = line.tokens.get(at);
      return token !== undefined && BARE_SMALL.test(token.core) ? Number(token.core) : undefined;
    };
    // a row number ends its line, in a run rising by one at the same end of the rows around it
    const inRisingRun = (lineIndex: number, side: 'left' | 'right', value: number): boolean => {
      const around = new Set<number | undefined>();
      for (let other = Math.max(0, lineIndex - 4); other <= Math.min(lines.length - 1, lineIndex + 4); other += 1) {
        if (other !== lineIndex) around.add(endNumber(lines[other], side));
      }
      const has = (offset: number) => around.has(value + offset);
      return (has(-1) && has(1)) || (has(1) && has(2)) || (has(-1) && has(-2));
    };
    // #873: the page's row-number column, where the row numbers of its rising runs are printed
    const rowColumn = lines.flatMap((line, lineIndex) =>
      (['left', 'right'] as const).flatMap((side) => {
        const value = endNumber(line, side);
        const word = line.words[side === 'left' ? 0 : line.words.length - 1];
        return value !== undefined && inRisingRun(lineIndex, side, value) ? [{ word, lineIndex, value }] : [];
      }),
    );
    // a line's row number where the run is broken (rows left out, or read on another line): it
    // starts or ends where a row number of a run does, and fits the column's order: more than
    // the nearest one above it, less than the nearest one below
    const inRowColumn = (word: DocumentWord, lineIndex: number, value: number): boolean => {
      const tolerance = charWidth(word) * 1.5;
      const right = word.boxX + word.boxWidth;
      const column = rowColumn.filter((row) => Math.abs(row.word.boxX - word.boxX) <= tolerance || Math.abs(row.word.boxX + row.word.boxWidth - right) <= tolerance);
      const above = column.filter((row) => row.lineIndex < lineIndex).pop();
      const below = column.find((row) => row.lineIndex > lineIndex);
      return column.length > 0 && (above === undefined || value > above.value) && (below === undefined || value < below.value);
    };

    lines.forEach((line, lineIndex) => {
      const claimed = new Set<number>();
      let dollarsHeldAt: number | undefined;
      const spanOf = (from: number, to: number): Span => ({
        words: line.words.slice(from, to + 1),
        cores: line.words.slice(from, to + 1).map((_, offset) => line.tokens.get(from + offset)?.core ?? ''),
        line: lineIndex,
        first: from,
        last: to,
      });
      const isMonth = (at: number) => {
        const text = line.words[at]?.text.trim() ?? '';
        return MONTHS.has(letters(text)) || (letters(text) === 'may' && text.startsWith('M'));
      };

      // dates first: digit boxes, a typed date in one word, a day or year beside a month's name
      for (let start = 0; start < line.words.length; start += 1) {
        const token = line.tokens.get(start);
        if (token === undefined || claimed.has(start)) continue;
        if (/^[0-9]{4}[.|│¦][0-9]{2}[.|│¦][0-9]{2}$/.test(token.core) && isRealDate(digitsOf(token.core))) {
          claimed.add(start);
          outcome('date', spanOf(start, start));
          continue;
        }
        let digits = '';
        let end = start - 1;
        for (let at = start; at < line.words.length && line.tokens.has(at) && !claimed.has(at); at += 1) {
          const core = line.tokens.get(at)?.core ?? '';
          if (/[, ]/.test(core) || digitsOf(core).length > 4) break;
          digits += digitsOf(core);
          end = at;
          if (digits.length >= 8) break;
        }
        if (digits.length === 8 && end - start >= 2 && !line.tokens.has(end + 1) && isRealDate(digits)) {
          for (let at = start; at <= end; at += 1) claimed.add(at);
          outcome('date', spanOf(start, end));
          start = end;
        }
      }
      // CR-2's N1 on #1036: a number beside a month's name is still an amount's when it reads as one.
      // A CR or DR after it; a kept or held value of its digits, or a held row note, whose box it
      // sits in (a note only on its row, at most two printed lines, as the row-note match: CR-2 on
      // #1036); or a day in a column of amounts, the line's last number, no words after it
      const readAsAmount = (at: number, token: Token): boolean => {
        const word = line.words[at];
        if (/^(?:CR|DR)$/i.test(line.words[at + 1]?.text.trim() ?? '') || /[0-9](?:CR|DR)$/i.test(word.text.trim())) return true;
        const inBox = onPage.some(
          (fact) =>
            wordInside(word, fact) &&
            (rowNotes.includes(fact) || (digitsOf(fact.extractedValue) !== '' && readsAsValue(digitsOf(token.core), CENTS.test(token.core), fact.extractedValue))),
        );
        if (inBox) return true;
        if (!/^[0-9]{1,2}$/.test(token.core) || line.words.slice(at + 1).some((other) => isLabelWord(other) || /[0-9]/.test(other.text))) return false;
        const right = word.boxX + word.boxWidth;
        const tolerance = charWidth(word) * 1.5;
        return new Set(amountEdges.filter((edge) => edge.lineIndex !== lineIndex && Math.abs(edge.right - right) <= tolerance).map((edge) => edge.lineIndex)).size >= 2;
      };
      for (const [at, token] of line.tokens) {
        if (claimed.has(at) || readAsAmount(at, token)) continue;
        const value = Number(token.core);
        const day = /^[0-9]{1,2}$/.test(token.core) && value >= 1 && value <= 31;
        const year = /^[0-9]{4}$/.test(token.core) && isDateYear(value);
        if (((day || year) && (isMonth(at - 1) || isMonth(at + 1))) || (year && isMonth(at - 2) && line.tokens.has(at - 1))) {
          claimed.add(at);
          outcome('date', spanOf(at, at));
        }
      }

      // a value read from words too far apart to join ("63,234" and its cents box "56"): the
      // numbers inside its box, side by side, are exactly its digits
      for (const fact of valued) {
        if (used.has(fact)) continue;
        const inside = [...line.tokens.keys()].filter((at) => !claimed.has(at) && wordInside(line.words[at], fact)).sort((left, right) => left - right);
        if (inside.length < 2 || inside.some((at, index) => index > 0 && at !== inside[index - 1] + 1)) continue;
        if (!sameDigits(inside.map((at) => digitsOf(line.tokens.get(at)?.core ?? '')).join(''), true, fact.extractedValue)) continue;
        used.add(fact);
        for (const at of inside) claimed.add(at);
        outcome(factOutcome(fact), spanOf(inside[0], inside[inside.length - 1]));
      }

      const classify = (span: Span, afterReference: boolean): Outcome => {
        const words = span.words;
        const digits = span.cores.map(digitsOf).join('');
        const centerX = (Math.min(...words.map((word) => word.boxX)) + Math.max(...words.map((word) => word.boxX + word.boxWidth))) / 2;
        const centerY = (Math.min(...words.map((word) => word.boxY)) + Math.max(...words.map((word) => word.boxY + word.boxHeight))) / 2;
        const inside = (fact: CountedFact) =>
          centerX >= fact.boxX && centerX <= fact.boxX + fact.boxWidth && centerY >= fact.boxY && centerY <= fact.boxY + fact.boxHeight;
        const centsPrinted = span.cores.some((core) => CENTS.test(core)) || (span.cores.length > 1 && /^[0-9]{2}$/.test(span.cores[span.cores.length - 1]));
        const fact = valued
          .filter((one) => !used.has(one) && inside(one) && (readsAsValue(digits, centsPrinted, one.extractedValue) || readsAsHeldDollars(digits, one)))
          .sort((left, right) => left.boxWidth * left.boxHeight - right.boxWidth * right.boxHeight)[0];
        if (fact !== undefined) {
          used.add(fact);
          if (fact.holdReason?.includes(CENTS_MISSING_HOLD) === true) dollarsHeldAt = span.last;
          return factOutcome(fact);
        }
        const single = span.cores.length === 1 ? span.cores[0] : undefined;
        // #890: a line that holds no money is stored as the words printed after its number, never in
        // an amount's form: a number among those words is that fact's, read or held as it is. A
        // line's fact only: a name or an address with a digit in it explains no number
        const ofLine = (one: CountedFact): boolean => one.fieldName.startsWith(`${options.fieldPrefix}.line_`) && !MONEY_FORM.test(one.extractedValue);
        const worded = words.length !== 1 ? undefined : valued.find((one) => inside(one) && ofLine(one) && one.extractedValue.split(' ').includes(words[0].text.trim()));
        if (worded !== undefined) return factOutcome(worded);
        const before = letters(line.words[span.first - 1]?.text ?? '');
        const after = line.words[span.last + 1];
        const numberAfter = [...line.tokens.keys()].some((other) => other > span.last);
        // the far cents box of dollars held because their cents weren't read (#818): that hold already asks
        if (single !== undefined && /^[0-9]{2}$/.test(single) && dollarsHeldAt === span.first - 1) return 'toCheck';
        // a kept value printed again on its line code's row, on its page or another (a summary's copy,
        // CR-1's N3 on #847); the code may be glued to its label ("Line15000")
        const codeAt = line.words
          .slice(0, span.first)
          .map((word, at) => line.tokens.get(at)?.core ?? GLUED_CODE.exec(word.text.trim())?.[1])
          .filter((code): code is string => code !== undefined && options.codes.has(code))
          .pop();
        const repeated =
          codeAt === undefined
            ? undefined
            : facts.find(
                (one) =>
                  one.holdReason === null &&
                  one.fieldName.split(/[._]/).includes(codeAt) &&
                  sameDigits(digits, centsPrinted, one.extractedValue),
              );
        if (repeated !== undefined) return factOutcome(repeated);
        if (after?.text.trim().startsWith('%') === true || words[words.length - 1].text.trim().endsWith('%')) return 'rate';
        if (single !== undefined && BARE_SMALL.test(single)) {
          if (PAGE_WORDS.has(before)) return 'pageNumber';
          if (OF_WORDS.has(before) && line.tokens.has(span.first - 2) && PAGE_WORDS.has(letters(line.words[span.first - 3]?.text ?? ''))) return 'pageNumber';
          const word = words[0];
          if (line.words.length === 1 && (word.boxY <= top + edge || word.boxY + word.boxHeight >= bottom - edge)) return 'pageNumber';
          // a row number ends its line: in a rising run, or in the page's row-number column (#873)
          const side = span.last === line.words.length - 1 ? 'right' : span.first === 0 ? 'left' : undefined;
          if (side !== undefined && (inRisingRun(lineIndex, side, Number(single)) || inRowColumn(word, lineIndex, Number(single)))) return 'rowNumber';
        }
        // after "line", any five plain digits name a line, listed or not ("(line 30300)")
        const afterLineWord = LINE_WORDS.has(before);
        if (single !== undefined && /^[0-9]{5}$/.test(single) && afterLineWord) return 'lineCode';
        // a listed code is a label wherever it stands, after another code too (the replay of #847: a
        // code, its label's words, then the code again); a value read with those digits matched above
        if (single !== undefined && /^[0-9]{5}$/.test(single) && options.codes.has(single)) return 'lineCode';
        const isNearYear = (core: string) => {
          if (!/^[0-9]{4}$/.test(core)) return false;
          const year = Number(core);
          return options.ownYear === null ? year >= 1990 && year <= 2100 : year >= options.ownYear - 3 && year <= options.ownYear + 2;
        };
        if (single !== undefined && isNearYear(single)) {
          // a columns' header: two years or more, each once, and no other number on the line
          const cores = [...line.tokens.values()].map((token) => token.core);
          const header = cores.length >= 2 && new Set(cores).size === cores.length && cores.every(isNearYear);
          if (isWords(after) || numberAfter || header) return 'yearInLabel';
        }
        if (single !== undefined && /^[0-9]{1,3}$/.test(single) && LABEL_WORDS.has(before)) return 'labelNumber';
        const formBefore = [1, 2].some((back) => FORM_NUMBER.test(line.words[span.first - back]?.text.trim() ?? ''));
        if (single !== undefined && /^\([0-9]{2}\)$/.test(words[0].text.trim()) && formBefore) return 'formEdition';
        const plain = span.cores.every((core) => /^[0-9 ]+$/.test(core));
        if (plain && digits.length >= 5) {
          const labelled = line.words.slice(Math.max(0, span.first - 3), span.first).some((word) => REFERENCE_WORDS.has(letters(word.text)) || word.text.includes('#'));
          if (labelled) return 'reference';
        }
        // the rest of a number a reference began ("604 555" then "1234")
        if (plain && afterReference) return 'reference';
        // a held note on its row: after the non-values, so a held row's line code stays a code
        if (rowNotes.some(inside)) return 'toCheck';
        return inAnswerPlace(span) && !onBlankForm(span, codeAt) ? 'missed' : 'formText';
      };

      // a number the blank form of this page's form and year prints too (#865), beside the same
      // label words. Never after a line code on its line: that is where an amount is typed, and a
      // claim at the form's own maximum must not go silent (CR-1's B1 on #867). Unsure is missed.
      const onBlankForm = (span: Span, codeAt: string | undefined): boolean => {
        const cents = codeAt !== undefined || blank === undefined ? undefined : amountCents(span.cores);
        const labels = cents === undefined ? undefined : blank?.labels.get(cents);
        if (labels === undefined) return false;
        const label = line.words.slice(0, span.first).filter(isLabelWord).flatMap((word) => blankWords(word.text)).slice(-4);
        return label.length > 0 && labels.some((words) => label.every((word) => words.has(word)));
      };

      // where the form prints its answers (the team’s ruling on #843): no label word after it on its line,
      // and a code before it, a line of numbers only, or a column: two other lines end a number at its right edge
      const inAnswerPlace = (span: Span): boolean => {
        if (line.words.slice(span.last + 1).some(isLabelWord)) return false;
        if ([...line.tokens.entries()].some(([other, token]) => other < span.first && options.codes.has(token.core))) return true;
        if (!line.words.some(isLabelWord)) return true;
        const last = span.words[span.words.length - 1];
        const right = last.boxX + last.boxWidth;
        const tolerance = charWidth(last) * 1.5;
        return new Set(columnEdges.filter((edge) => edge.lineIndex !== lineIndex && Math.abs(edge.right - right) <= tolerance).map((edge) => edge.lineIndex)).size >= 2;
      };

      // the rest, left to right, joined into amounts: dollars and a two-digit cents box, or
      // thousands groups a space apart ("52 000,00"), when the next word sits close
      let previous: Outcome | undefined;
      for (let at = 0; at < line.words.length; at += 1) {
        if (!line.tokens.has(at)) previous = undefined;
        if (claimed.has(at) || !line.tokens.has(at)) continue;
        let end = at;
        let cents = false;
        while (line.tokens.has(end + 1) && !claimed.has(end + 1)) {
          const last = line.words[end];
          const next = line.words[end + 1];
          const close = next.boxX - (last.boxX + last.boxWidth) <= charWidth(last) * 2;
          const cores = spanOf(at, end).cores;
          const nextCore = line.tokens.get(end + 1)?.core ?? '';
          const decimal = cores.some((core) => CENTS.test(core));
          const groups = /^[0-9]{1,3}$/.test(cores[0]) && cores.slice(1).every((core) => /^[0-9]{3}$/.test(core));
          const centsBox = /^[0-9]{2}$/.test(nextCore) && !decimal;
          const thousands = /^[0-9]{3}(?:[.,][0-9]{2})?$/.test(nextCore) && groups;
          if (!close || cents || !(centsBox || thousands)) break;
          cents = centsBox && !thousands;
          end += 1;
        }
        const span = spanOf(at, end);
        const kind = classify(span, previous === 'reference');
        previous = kind;
        outcome(kind, span);
        at = end;
      }
    });
  }

  // one note for the document, placed on the first page's missed words, naming every page
  const missedPages = [...unreadWords.keys()].sort((left, right) => left - right);
  const firstWords = missedPages.length > 0 ? (unreadWords.get(missedPages[0]) ?? []) : [];
  const notes: CheckedFact[] =
    firstWords.length === 0
      ? []
      : [
          {
            fieldName: `${options.fieldPrefix}.${AMOUNTS_NOT_READ}`,
            extractedValue: '',
            pageNumber: missedPages[0],
            boxX: Math.min(...firstWords.map((word) => word.boxX)),
            boxY: Math.min(...firstWords.map((word) => word.boxY)),
            boxWidth: Math.max(...firstWords.map((word) => word.boxX + word.boxWidth)) - Math.min(...firstWords.map((word) => word.boxX)),
            boxHeight: Math.max(...firstWords.map((word) => word.boxY + word.boxHeight)) - Math.min(...firstWords.map((word) => word.boxY)),
            confidence: null,
            holdReason: amountsNotReadHold(missedPages, counts.missed + counts.scratch),
          },
        ];
  const notValueTotal = NOT_VALUES.reduce((sum, kind) => sum + notValues[kind], 0);
  const line =
    `${counts.printed} ${counts.printed === 1 ? 'amount' : 'amounts'} printed: ${counts.read} read, ${counts.toCheck} for you to check, ` +
    `${counts.otherYear} for another year, ${notValueTotal} not values, ${counts.formText} in the form’s own text, ` +
    `${counts.missed} missed on numbered lines, ${counts.scratch} scratch math not read` +
    (options.returnPagesOnly === true ? `, ${counts.offReturn} off the return’s pages` : '');
  return { counts: { ...counts, notValues, missedOnPages, scratchOnPages, offReturnOnPages, line }, notes };
};

// how many printed lines of the page a note's box takes in: a row's note covers its row's amounts, a page's note none
const linesIn = (words: readonly DocumentWord[], fact: CountedFact): number =>
  new Set(
    words
      .filter((word) => {
        const x = word.boxX + word.boxWidth / 2;
        const y = word.boxY + word.boxHeight / 2;
        return x >= fact.boxX && x <= fact.boxX + fact.boxWidth && y >= fact.boxY && y <= fact.boxY + fact.boxHeight;
      })
      .map((word) => word.line),
  ).size;
