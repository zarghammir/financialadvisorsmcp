import { holdsSin } from '../sin-gate/holds-sin.ts';
import { T1_CODES } from './line-codes.ts';
import { LONG_WORD, MONEY_MARK, NO_AMOUNT_SHAPES, WORD_OF_LETTERS } from './t1-printed.ts';

// #818, second PR: the second reading of a page. The reading job stores, beside the local words,
// the outside OCR's text of each page (`text` in the words file). It has no word positions, but it
// keeps a form's rows as lines, cells apart by table bars, and prints dollars and cents as two
// cells. Measured on a real return (counts only): it never glues cents to dollars, and the form's
// row number is a separate last word. That makes it a second witness for an amount the local
// words gave, and a source for a line the local words missed. Never a first source: it cannot
// say where on the page an amount is.

export type SecondPage = { pageNumber: number; text: string };

export type SecondAmount = {
  // main's decimal text; dollars alone ("1234") when no cents were read
  amount: string;
  centsMissing: boolean;
  // the cents cell is followed by another word (the row number): it cannot be the row number itself
  sure: boolean;
  // a minus or a bracket is printed against it: it may be a negative amount
  signed: boolean;
};

type SecondLine = {
  // list codes printed on the line, in order, each with the first amount after it and before the next
  codes: { code: string; after: SecondAmount | undefined }[];
  // every dollars-and-cents pair on the line, wherever it sits
  amounts: { amount: string; signed: boolean }[];
  // list codes with any amount after them, relied on or not
  shown: string[];
  // every list code the line prints, a "line NNNNN" mention too: the second text often writes a
  // row as "Line NNNNN"; good enough to agree with an amount the local words read, never to fill
  mentions: string[];
  // #1001, #1004: codes, on the list or off it, with digits after them on the line. Only to keep
  // such a line from ending blank, never to make a row
  listedDigits: string[];
  offListDigits: string[];
  // #1158: listed codes whose only digits on the line are a three-digit last word, which may be the
  // form's row number past 99: only the page words can say whether it is
  listedRowTails: { code: string; tail: string }[];
  // the same, where the line's label before the code may cite the form (#1158's label rule)
  labelRowTails: { code: string; tail: string }[];
  // #1202: the same, with other words before the code that may name a form or a line; `left` keeps
  // every word with digits before the code, the label's too, for the page words to confirm. Never enough alone
  leftRowTails: { code: string; tail: string; left: string[] }[];
  // the line prints no word at all, or an amount and no list code of its own (#1158's guard)
  empty: boolean;
  bareAmount: boolean;
  // #1202 (group B): the three-digit last word, which may be the line's own row number, and how many
  // different amounts the line prints: a subtotal carried to the next column ("= 1,234 56 ▶ 1,234 56") is one
  rowTail?: string;
  amountCount: number;
  // tick boxes printed with their answer after a code ("26600 1 ☐ Yes 2 ☑ No"): what each offers, and
  // which are ticked
  choices: SecondLineChoice[];
  // the line as read, its bold marks taken out: the boxes are read again from it for a code asked after
  text: string;
};

export type SecondChoice = 'Yes' | 'No';
// `unclear`: a box that may be ticked or a dark empty one ("■"); `refused`: the code got more than one run
// of boxes, or the same answer twice, or its answers printed unboxed before the run, so the boxes may be
// another question's. `between`: the words the text prints between the code and its run, each in small
// letters, for the page words to own (another question's words there make the run not the code's)
type SecondLineChoice = { code: string; offered: SecondChoice[]; ticked: SecondChoice[]; unclear: boolean; refused: boolean; between: string[] };
// One print of a code the page words show as a line's own: the page-word line, whether the code starts
// it, the code's middle, and its answer place (from its right edge to its line's row number, or the page's
// edge, over its line and the line on either side). Page fractions throughout
export type CodePlace = { x0: number; x1: number; y0: number; y1: number };
export type CodePrint = { line: number; starts: boolean; x: number; y: number; place: CodePlace };
export type PagePrintedCodes = ReadonlyMap<string, readonly CodePrint[]>;

export type SecondReading = {
  // pages with a text to check against; a page whose text shows a SIN is left out and counted
  pages: ReadonlyMap<number, readonly SecondLine[]>;
  sinPages: number;
};

const BAR = /[|│¦]/;
const EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const COMMA_DOLLARS = /^\d{1,3}(?:,\d{3})+$/;
// dollars with no comma (a form filled by hand or by other software); five digits that are a
// line of the list are a code, never dollars
const PLAIN_DOLLARS = /^\d{1,7}$/;
const plainDollars = (text: string): boolean => PLAIN_DOLLARS.test(text) && !(text.length === 5 && T1_CODES.has(text));
// a space as the thousands mark ("4 125.50", French style or a photo's spacing): which words are
// the dollars is not certain, so both readings are kept, neither relied on to fill
const THREE_WITH_MARK = /^\d{3}\.\d{2}$/;
const WITH_MARK = /^(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})$/;
const CENTS = /^\d{2}$/;
// the form names a line in a sentence by "line", or "ligne" on the French form
const REFERS = /^(?:lines?|lignes?)$/i;
const JOINS = /^(?:and|or|to|et|ou|à)$/i;

const decimal = (dollars: string, cents: string): string => `${dollars.replace(/,/g, '').replace(/^0+(?=\d)/, '')}.${cents}`;

// #1158: the form's own text, never a filled box: a rate right after a times sign ("× 15%"), or a
// whole-dollar sum with its bracket ("(maximum $500)"). The page words pass both already (#946).
const TIMES = /^[×xX*]$/;
const RATE = /^\(?\d{1,3}(?:[.,]\d{1,3})?%\)?$/;
const BRACKETED_SUM = /^(?:\(\$\d{1,3}(?:,\d{3})*\)?|\$\d{1,3}(?:,\d{3})*\))$/;
export const formText = (word: string, before: string | undefined): boolean =>
  BRACKETED_SUM.test(word) || (RATE.test(word) && before !== undefined && TIMES.test(before));
// #1158's guard: an amount-shaped word, as L2's replay counts it: cents after a mark, a dollar
// sign, or thousands groups, a sign or bracket allowed. A bare whole number is not one
const AMOUNT_SHAPE = /^[-–−+(]*(?:\$\s?\d[\d,]*(?:[.,|│¦]\d{2})?|\d{1,3}(?:,\d{3})+(?:[.,|│¦]\d{2})?|\d+[.,|│¦]\d{2})[)-]*$/;
export const amountWord = (text: string): boolean => AMOUNT_SHAPE.test(text.trim());
// CR-2 on #1174: on a line beside a row, the form's own text is no amount: a bracketed sum or a rate,
// or a "$" sum after a word ("Claim up to $85"). A filled amount prints no "$", so a label before it
// ("Total 1,234.56") still counts
const DOLLAR_SUM = /^[-–−+(]*\$/;
export const besideAmountWord = (text: string, before: string | undefined): boolean =>
  amountWord(text) && !formText(text.trim(), before?.trim()) && !(DOLLAR_SUM.test(text.trim()) && /\p{L}/u.test(before ?? ''));
// #1158: a word of a line's label that cites the form, never an amount: a small number or a year
// ("Schedule 5", "line 128", "born in 2006"), a form's name ("T1206"), a line named after "line"
// (and the next after "and" or "to"), a rate ("15%"), or a "$" sum after a word ("Claim $9,428").
// Never signed (a minus either side, an opening bracket), nor followed by "$" or "%" ("500 $",
// French), nor in a pair with a 2- or 3-digit word: the T1's dollars and cents ("850 00") or
// spaced thousands ("1 433")
const LABEL_DIGITS = /^(?:\d{1,3}|(?:19|20)\d{2})$/;
// a form's or a part's name, its edition in brackets or a dotted number after it too ("T2038(IND)", "XII.2")
const FORM_NAME = /^\p{L}+(?:\d+\p{L}*(?:\(\p{L}+\)?)?|\.\d+)$/u;
const LABEL_SUM = /^\$\d{1,3}(?:,\d{3})*(?:\.\d{2})?\)?$/;
const MINUS_EDGE = /^[\-–−]|[\-–−]$/;
const labelWord = (word: string, before: string | undefined, after: string | undefined): boolean => {
  const printed = word.replace(/[.,;:]+$/, '');
  if (RATE.test(printed)) return true;
  if (/\(\$?\d/.test(word) || /^\($/.test(before ?? '')) return false;
  if (LABEL_SUM.test(printed)) return /\p{L}/u.test(before ?? '');
  if (/[$%]/.test(word) || MINUS_EDGE.test(printed) || /^[$%]$/.test(after ?? '') || /^[\-–−]$/.test(before ?? '') || /^[\-–−]$/.test(after ?? '')) return false;
  const text = word.replace(EDGE, '');
  return LABEL_DIGITS.test(text) || FORM_NAME.test(text) || (/^\d{5}$/.test(text) && before !== undefined && REFERS.test(before.replace(EDGE, '')));
};
export const labelWords = (words: readonly string[]): boolean[] => {
  const labels: boolean[] = [];
  const bare = (at: number) => (words[at] ?? '').replace(EDGE, '');
  const five = (at: number) => /^\d{5}$/.test(bare(at));
  const pair = (at: number) => /^\d{1,3}$/.test(bare(at)) && /^\d{2,3}$/.test(bare(at + 1));
  for (const [at, word] of words.entries())
    labels.push(
      !pair(at) && !pair(at - 1) && (labelWord(word, words[at - 1], words[at + 1]) || (five(at) && JOINS.test(bare(at - 1)) && five(at - 2) && labels[at - 2] === true)),
    );
  return labels;
};
// a word of the line, edge punctuation gone, with its cell: a table row's cells are counted, an
// empty one too, so cents are looked for in the dollars' own cell or the very next one
// `signed`: a minus or bracket on the word's own edge, or a minus alone beside it in its cell
// `form`: a "$" is printed on it, the form's own text (a threshold, a rate table), never a filled box
// `comma`: the word ends in a comma, which lists the next number with it ("lines A, B")
// `raw`: the word as printed, a stop at its end gone (#969's shapes keep their brackets)
// `formText`: the form's own rate or bracketed sum, judged on the words as printed (a lone sign has no
// text and is dropped)
type Token = { text: string; raw: string; cell: number; signed: boolean; form: boolean; comma: boolean; formText: boolean; label: boolean };
const SIGN_EDGE = /^[(\-–−]|[)\-–−]$/;
const MINUS_ALONE = /^[\-–−]$/;

const tokensOf = (line: string): Token[] => {
  const cells = BAR.test(line) ? line.split(BAR) : undefined;
  const words = (text: string): Omit<Token, 'cell'>[] => {
    const raw = text.split(/\s+/).filter((word) => word !== '');
    const labels = labelWords(raw);
    return raw
      .map((word, at) => ({
        text: word.replace(EDGE, ''),
        raw: word.replace(/[.,;:]+$/, ''),
        signed: SIGN_EDGE.test(word) || MINUS_ALONE.test(raw[at - 1] ?? '') || MINUS_ALONE.test(raw[at + 1] ?? ''),
        form: word.includes('$'),
        comma: word.endsWith(','),
        formText: formText(word.replace(/[.,;:]+$/, ''), raw[at - 1]),
        label: labels[at],
      }))
      .filter((word) => word.text !== '');
  };
  // a line with no bars is one cell
  if (cells === undefined) return words(line).map((word) => ({ ...word, cell: 0 }));
  return cells.flatMap((cell, at) => words(cell).map((word) => ({ ...word, cell: at })));
};

// the amounts among tokens [from, to) of a line, each with where it starts
const amountsIn = (tokens: readonly Token[], from: number, to: number): { at: number; amount: SecondAmount }[] => {
  const found: { at: number; amount: SecondAmount }[] = [];
  for (let at = from; at < to; at += 1) {
    const { text, cell, signed, form, formText: printedByForm } = tokens[at];
    if (form || printedByForm) continue;
    const following = at + 1 < to ? tokens[at + 1] : undefined;
    if (/^\d{1,3}$/.test(text) && following !== undefined && following.cell === cell && THREE_WITH_MARK.test(following.text)) {
      const [dollars, cents] = following.text.split('.');
      const either = { centsMissing: false, sure: false, signed: signed || following.signed };
      found.push({ at, amount: { ...either, amount: decimal(`${text}${dollars}`, cents) } }, { at: at + 1, amount: { ...either, amount: decimal(dollars, cents) } });
      at += 1;
      continue;
    }
    const marked = WITH_MARK.exec(text);
    if (marked !== null) {
      found.push({ at, amount: { amount: decimal(marked[1], marked[2]), centsMissing: false, sure: true, signed } });
      continue;
    }
    const comma = COMMA_DOLLARS.test(text);
    if (!comma && !plainDollars(text)) continue;
    const next = at + 1 < to ? tokens[at + 1] : undefined;
    if (next !== undefined && CENTS.test(next.text) && next.cell - cell <= 1) {
      // two digits that end the line can be the form's row number: read, but not relied on alone
      found.push({ at, amount: { amount: decimal(text, next.text), centsMissing: false, sure: at + 1 < tokens.length - 1, signed: signed || next.signed } });
      at += 1;
    } else if (comma) {
      found.push({ at, amount: { amount: text.replace(/,/g, ''), centsMissing: true, sure: true, signed } });
    }
  }
  return found;
};

const withCents = (tokens: readonly Token[]): { amount: string; signed: boolean }[] =>
  amountsIn(tokens, 0, tokens.length)
    .filter(({ amount }) => !amount.centsMissing)
    .map(({ amount }) => ({ amount: amount.amount, signed: amount.signed }));

// a tick box and the answer word after it, with the option number the form prints before it ("1 ☐ Yes",
// "2 ☑ No", "[X] Yes", "[ ] No"), written apart or glued ("1☑Yes", "☒No"). The option number is the
// form's own text, never an amount
export const TICK_MARK = '[☐☑☒□■✓✔✗✘]|\\[[ xX✓✔]?\\]';
const BOX_OPTION = new RegExp(`(?<![\\p{L}\\p{N}])(?:[1-9][ \\t]*)?(${TICK_MARK})[ \\t]*(yes|no|oui|non)(?![\\p{L}\\p{N}])`, 'giu');
export const TICKED_BOX = /^(?:[☑☒✓✔✗✘]|\[[xX✓✔]\])$/u;
// a dark box may be a tick or an empty box the scan printed dark: never read either way
export const UNCLEAR_BOX = /^■$/u;
const ANSWER: Readonly<Record<string, SecondChoice>> = { yes: 'Yes', oui: 'Yes', no: 'No', non: 'No' };
// a code where it is printed on the line, not named in a sentence ("see line 26600")
const LINE_CODE = /(?<![\d,.])\d{5}(?![\d,])/g;
const REFERS_BEFORE = /(?:lines?|lignes?)[\s:.#]*$/i;
// only spaces and a table's cell bars stand between two boxes of one run
const BETWEEN_BOXES = /^[\s|]*$/;
// an answer printed with no box ("1 Yes 2 No") between a code and a run of boxes
const UNBOXED_ANSWER = /(?<![\p{L}\p{N}])(?:yes|no|oui|non)(?![\p{L}\p{N}])/iu;
export const lettersOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}]+/u).filter((word) => word !== '');
const choicesOf = (line: string, pageCodes: PagePrintedCodes): SecondLine['choices'] => {
  const codes = [...line.matchAll(LINE_CODE)].filter((found) => (T1_CODES.has(found[0]) || pageCodes.has(found[0])) && !REFERS_BEFORE.test(line.slice(0, found.index)));
  // the boxes in runs: a run ends at the first word that is no option number, box or answer
  const runs: RegExpMatchArray[][] = [];
  let end = -1;
  for (const option of line.matchAll(BOX_OPTION)) {
    const start = option.index ?? 0;
    const joined = runs.length > 0 && BETWEEN_BOXES.test(line.slice(end, start));
    if (joined) runs[runs.length - 1].push(option);
    else runs.push([option]);
    end = start + option[0].length;
  }
  const choices: SecondLine['choices'] = [];
  for (const run of runs) {
    // a run belongs to the last code printed before it; a run with none is an uncoded question's
    const before = codes.filter((found) => (found.index ?? 0) < (run[0].index ?? 0));
    const last = before[before.length - 1];
    const code = last?.[0];
    if (code === undefined) continue;
    const between = line.slice((last.index ?? 0) + code.length, run[0].index ?? 0).replace(BOX_OPTION, ' ');
    const kept = choices.find((one) => one.code === code);
    if (kept !== undefined) {
      // a second run after one code: one of them is another question's, so the code takes neither
      kept.refused = true;
      continue;
    }
    const answers = run.map((option) => ANSWER[option[2].toLowerCase()]);
    choices.push({
      code,
      offered: [...new Set(answers)],
      ticked: [...new Set(run.filter((option) => TICKED_BOX.test(option[1])).map((option) => ANSWER[option[2].toLowerCase()]))],
      unclear: run.some((option) => UNCLEAR_BOX.test(option[1])),
      refused: new Set(answers).size !== answers.length || UNBOXED_ANSWER.test(between),
      between: lettersOf(between),
    });
  }
  return choices;
};

const NO_CODES: PagePrintedCodes = new Map();
// markdown bold ("**Total**", "$650**)") is the OCR's mark, never the form's: a space, so it never glues
// two words ("word**12,345"), and nothing before a closing mark ("$650**)")
const BOLD_BEFORE_CLOSE = /\*{2,}(?=[)\],.;:])/g;
const BOLD = /\*{2,}/g;
const readLine = (printed: string, pageCodes: PagePrintedCodes = NO_CODES): SecondLine => {
  const unbolded = printed.replace(BOLD_BEFORE_CLOSE, '').replace(BOLD, ' ');
  const choices = choicesOf(unbolded, pageCodes);
  // a box's option number never counts as a number printed after the code: only its answer word is kept
  const tokens = tokensOf(unbolded.replace(BOX_OPTION, (_box, _mark, word: string) => word));
  const amountAts = tokens.map((_, at) => at).filter((at) => besideAmountWord(tokens[at].raw, tokens[at - 1]?.raw));
  const centsOf = (at: number): string => (tokens[at + 1] !== undefined && CENTS.test(tokens[at + 1].text) && tokens[at + 1].cell - tokens[at].cell <= 1 ? tokens[at + 1].text : '');
  const listed = tokens.map((_, at) => at).filter((at) => /^\d{5}$/.test(tokens[at].text) && T1_CODES.has(tokens[at].text));
  // a code named in a sentence: after "line", or after another named code and "and", "or", "to"
  // or a comma ("lines A and B", "lines A, B"); a bracket or a stop joins nothing: a label that
  // ends "(line A)" is followed by the row's own number
  const named = new Set<number>();
  for (const at of listed) {
    const before = tokens[at - 1]?.text ?? '';
    const commaListed = named.has(at - 1) && tokens[at - 1].comma;
    if (REFERS.test(before) || commaListed || (JOINS.test(before) && named.has(at - 2))) named.add(at);
  }
  const codeAts = listed.filter((at) => !named.has(at));
  const codes = codeAts.map((at, k) => {
    const [first] = amountsIn(tokens, at + 1, codeAts[k + 1] ?? tokens.length);
    return { code: tokens[at].text, after: first?.amount };
  });
  return {
    codes,
    amounts: withCents(tokens),
    shown: codes.filter((one) => one.after !== undefined).map((one) => one.code),
    mentions: listed.map((at) => tokens[at].text),
    ...codesWithDigits(tokens, pageCodes),
    empty: tokens.length === 0,
    bareAmount: listed.length === 0 && amountAts.length > 0,
    ...(tokens.length > 0 && LONG_ROW_NUMBER.test(tokens[tokens.length - 1].text) ? { rowTail: tokens[tokens.length - 1].text } : {}),
    amountCount: new Set(amountAts.map((at) => `${tokens[at].text} ${centsOf(at)}`)).size,
    choices,
    text: unbolded,
  };
};

// the measured row number: one or two digits, the line's last word
const ROW_NUMBER = /^\d{1,2}$/;
const LONG_ROW_NUMBER = /^[1-9]\d{2}$/;
// #969 on the page text: a year, a section or a form's name after two words of letters, or one
// long one, since the code is part of their sentence, never an amount (no "CR" or "DR" beside it)
const inWords = (tokens: readonly Token[], from: number, at: number): boolean => {
  if (!NO_AMOUNT_SHAPES.some((shape) => shape.test(tokens[at].raw))) return false;
  if ([tokens[at - 1], tokens[at + 1]].some((beside) => beside !== undefined && MONEY_MARK.test(beside.text))) return false;
  const lettered = tokens.slice(from, at).filter((other) => other.cell === tokens[at].cell && WORD_OF_LETTERS.test(other.text) && !MONEY_MARK.test(other.text));
  return lettered.length > 1 || lettered.some((other) => LONG_WORD.test(other.text));
};
// five digits in a code's place with digits after them, before the next listed code. "Line NNNNN"
// opening the line is the row itself (the page text often prints a row so), never a sentence.
// Never the row number or the form's own text; for a listed line never #969's shapes in words, as
// on the page words.
// #1202: a word before the code that may name a form or a line, never an amount: five digits with no
// sign, or letters and digits ("T2209", "(RC4288)")
const LEFT_FIVE = /^\d{5}$/;
const LEFT_NAME = /^(?=[\p{L}\d-]*\p{L})(?=[\p{L}\d-]*\d)[\p{L}\d-]+$|^\p{L}+(?:\d+\p{L}*\(\p{L}+\)?|\.\d+)$/u;
const leftWord = (token: Token): boolean => !token.form && !token.formText && ((LEFT_FIVE.test(token.text) && !token.signed) || LEFT_NAME.test(token.text));
// `pageCodes`: the codes the page words print as a line's own, on the list or off it. One ends the
// digits of the code before it, as a listed one does (a text line can print several box codes), when the
// page words print it apart from that code: starting a line of its own, or on other lines than the code,
// and never in the answer place of the code before (an amount alone under or beside its label is there).
// Five digits the page words print after the code on its own line may be its amount. Never when cents
// follow it: then the five digits may be dollars
const codesWithDigits = (
  tokens: readonly Token[],
  pageCodes: PagePrintedCodes,
): Pick<SecondLine, 'listedDigits' | 'offListDigits' | 'listedRowTails' | 'labelRowTails' | 'leftRowTails'> => {
  const digits = (at: number): boolean => /\d/.test(tokens[at].text) && !tokens[at].formText;
  const fives = tokens.map((_, at) => at).filter((at) => /^\d{5}$/.test(tokens[at].text));
  const named = new Set<number>();
  for (const at of fives) {
    const before = tokens[at - 1]?.text ?? '';
    const opensRow = at === 1 && REFERS.test(before);
    if ((REFERS.test(before) && !opensRow) || (named.has(at - 1) && tokens[at - 1].comma) || (JOINS.test(before) && named.has(at - 2))) named.add(at);
  }
  const codes = fives.filter((at) => !named.has(at));
  const centsAfter = (at: number): boolean => tokens[at + 1] !== undefined && CENTS.test(tokens[at + 1].text) && tokens[at + 1].cell - tokens[at].cell <= 1;
  const apart = (code: string, next: string): boolean => {
    const [own, other] = [pageCodes.get(code) ?? [], pageCodes.get(next) ?? []];
    if (other.length === 0) return false;
    // the code before not printed by the page words: nothing to measure, so a code starting its own line ends it
    if (own.length === 0) return other.some((print) => print.starts);
    const ownLines = new Set(own.map((print) => print.line));
    // on other page-word lines than the code before, or starting one of its own (a line both share says nothing)
    const byLine = other.every((print) => !ownLines.has(print.line)) || other.some((print) => print.starts && !ownLines.has(print.line));
    // and never printed in the code before's answer place: digits there may be its amount (#1278 review B1)
    const inPlace = other.some((print) => own.some(({ place }) => print.x > place.x0 && print.x < place.x1 && print.y >= place.y0 && print.y <= place.y1));
    return byLine && !inPlace;
  };
  const stops = (at: number): number[] => codes.filter((next) => next > at && (T1_CODES.has(tokens[next].text) || (apart(tokens[at].text, tokens[next].text) && !centsAfter(next))));
  const withDigits = codes.filter((at) => {
    const listed = T1_CODES.has(tokens[at].text);
    const end = stops(at)[0] ?? tokens.length;
    return tokens.slice(at + 1, end).some((token, k) => {
      const place = at + 1 + k;
      if (!digits(place) || (place === tokens.length - 1 && ROW_NUMBER.test(token.text))) return false;
      return !listed || !inWords(tokens, at + 1, place);
    });
  });
  const last = tokens.length - 1;
  const digitAts = tokens.map((_, at) => at).filter(digits);
  return {
    listedDigits: withDigits.filter((at) => T1_CODES.has(tokens[at].text)).map((at) => tokens[at].text),
    offListDigits: withDigits.filter((at) => !T1_CODES.has(tokens[at].text)).map((at) => tokens[at].text),
    listedRowTails: withDigits
      .filter((at) => T1_CODES.has(tokens[at].text) && LONG_ROW_NUMBER.test(tokens[last].text) && digitAts.length === 2 && digitAts[0] === at && digitAts[1] === last)
      .map((at) => ({ code: tokens[at].text, tail: tokens[last].text })),
    labelRowTails: withDigits
      .filter(
        (at) =>
          T1_CODES.has(tokens[at].text) &&
          LONG_ROW_NUMBER.test(tokens[last].text) &&
          at < last &&
          digitAts.every((place) => place === at || place === last || (place < at && (named.has(place) || tokens[place].label))),
      )
      .map((at) => ({ code: tokens[at].text, tail: tokens[last].text })),
    leftRowTails: withDigits
      .filter(
        (at) =>
          T1_CODES.has(tokens[at].text) &&
          LONG_ROW_NUMBER.test(tokens[last].text) &&
          at < last &&
          digitAts.every((place) => place === at || place === last || (place < at && (named.has(place) || tokens[place].label || leftWord(tokens[place])))),
      )
      .map((at) => ({
        code: tokens[at].text,
        tail: tokens[last].text,
        // left: digitAts.filter((place) => place < at && !named.has(place) && !tokens[place].label).map((place) => tokens[place].text),
        left: digitAts.filter((place) => place < at).map((place) => tokens[place].text),
      })),
  };
};

export const secondReading = (pages: readonly SecondPage[], printedCodes?: ReadonlyMap<number, PagePrintedCodes>): SecondReading => {
  const read = new Map<number, SecondLine[]>();
  let sinPages = 0;
  for (const page of pages) {
    if (page.text.trim() === '') continue;
    if (holdsSin(page.text)) {
      sinPages += 1;
      continue;
    }
    // a line with no list code keeps its place: nearness is counted in printed lines
    read.set(page.pageNumber, page.text.split(/\r?\n/).map((line) => readLine(line, printedCodes?.get(page.pageNumber))));
  }
  return { pages: read, sinPages };
};

// how far from the code's line the same amount still counts: a row the text broke over lines
const NEAR_LINES = 2;

// The second reading shows `amount` for `code` on the page: on a line that prints the code (as a
// code or a "line NNNNN" mention), or on a line near it that prints no code of its own. `signed`: any such print of it carries a minus
// or a bracket. None when it doesn't show the amount.
export const secondConfirms = (reading: SecondReading, pageNumber: number, code: string, amount: string): { signed: boolean } | undefined => {
  const lines = reading.pages.get(pageNumber) ?? [];
  const matches: boolean[] = [];
  for (const [at, line] of lines.entries()) {
    if (!line.mentions.includes(code)) continue;
    for (let near = at - NEAR_LINES; near <= at + NEAR_LINES; near += 1) {
      const other = lines[near];
      if (other === undefined || (near !== at && other.mentions.length > 0)) continue;
      matches.push(...other.amounts.filter((one) => one.amount === amount).map((one) => one.signed));
    }
  }
  return matches.length === 0 ? undefined : { signed: matches.includes(true) };
};

// #1001: each off-list code the second reading prints with digits after it on the page
export const secondOffListDigits = (reading: SecondReading, pageNumber: number): Set<string> =>
  new Set((reading.pages.get(pageNumber) ?? []).flatMap((line) => line.offListDigits));

// #1004: each listed code the second reading prints with digits after it on the page
export const secondListedDigits = (reading: SecondReading, pageNumber: number): Set<string> =>
  new Set((reading.pages.get(pageNumber) ?? []).flatMap((line) => line.listedDigits));

// #1158: each listed code that every line of the page printing it with digits prints with one same
// three-digit last word and no other digit, and that word
export const secondListedRowTails = (reading: SecondReading, pageNumber: number, labels = false): Map<string, string> => {
  const tails = new Map<string, Set<string>>();
  const other = new Set<string>();
  for (const line of reading.pages.get(pageNumber) ?? [])
    for (const code of line.listedDigits) {
      const tail = (labels ? line.labelRowTails : line.listedRowTails).find((one) => one.code === code)?.tail;
      if (tail === undefined) other.add(code);
      else tails.set(code, (tails.get(code) ?? new Set()).add(tail));
    }
  return new Map([...tails].filter(([code, found]) => !other.has(code) && found.size === 1).map(([code, found]) => [code, [...found][0]]));
};

// #1202: the same with `leftRowTails`, and every word with digits before the code those lines print:
// the page words must show the same words before their code
export const secondLeftRowTails = (reading: SecondReading, pageNumber: number): Map<string, { tail: string; left: Set<string> }> => {
  const tails = new Map<string, { tails: Set<string>; left: Set<string> }>();
  const other = new Set<string>();
  for (const line of reading.pages.get(pageNumber) ?? [])
    for (const code of line.listedDigits) {
      const found = line.leftRowTails.find((one) => one.code === code);
      if (found === undefined) {
        other.add(code);
        continue;
      }
      const kept = tails.get(code) ?? { tails: new Set<string>(), left: new Set<string>() };
      kept.tails.add(found.tail);
      for (const word of found.left) kept.left.add(word);
      tails.set(code, kept);
    }
  return new Map(
    [...tails].filter(([code, kept]) => !other.has(code) && kept.tails.size === 1).map(([code, kept]) => [code, { tail: [...kept.tails][0], left: kept.left }]),
  );
};

// #1158's guard: listed codes printed with digits on a line whose nearest printed line above or
// below prints an amount and no code of its own: the amount may be the code's, read onto its own line
// CR-2 on #1174: one empty line at most between them, as the page words allow about a line step
const TEXT_REACH = 2;
const nearestLine = (lines: readonly SecondLine[], from: number, step: number): SecondLine | undefined => {
  for (let at = from + step, reach = 0; reach < TEXT_REACH && at >= 0 && at < lines.length; at += step, reach += 1)
    if (!lines[at].empty) return lines[at];
  return undefined;
};
export const secondBesideAmount = (reading: SecondReading, pageNumber: number): Set<string> => {
  const lines = reading.pages.get(pageNumber) ?? [];
  // const nearest = (from: number, step: number): SecondLine | undefined => {
  //   for (let at = from + step, reach = 0; reach < TEXT_REACH && at >= 0 && at < lines.length; at += step, reach += 1)
  //     if (!lines[at].empty) return lines[at];
  //   return undefined;
  // };
  const nearest = (from: number, step: number): SecondLine | undefined => nearestLine(lines, from, step);
  return new Set(
    lines.flatMap((line, at) => ([nearest(at, -1), nearest(at, 1)].some((one) => one?.bareAmount === true) ? line.listedDigits : [])),
  );
};

// #1202 (group B): the nearest printed lines above and below each line printing `code` with digits,
// as #1158's guard finds them: whether each is a bare amount line, its row number, its amounts' count
export type SecondNeighbour = { bareAmount: boolean; rowTail?: string; amountCount: number };
export const secondNeighbours = (reading: SecondReading, pageNumber: number, code: string): SecondNeighbour[] => {
  const lines = reading.pages.get(pageNumber) ?? [];
  return lines.flatMap((line, at) =>
    line.listedDigits.includes(code)
      ? [nearestLine(lines, at, -1), nearestLine(lines, at, 1)].flatMap((near) =>
          near === undefined ? [] : [{ bareAmount: near.bareAmount, ...(near.rowTail === undefined ? {} : { rowTail: near.rowTail }), amountCount: near.amountCount }],
        )
      : [],
  );
};

// Each code the second reading prints tick boxes for on the page: the answers its boxes offer, the ones
// ticked, and whether a box is unclear or the boxes were refused, over every line that prints them.
// `code`: also a code the reading was not told the page prints (an off-list one), read again for it
export type SecondChoices = { offered: Set<SecondChoice>; ticked: Set<SecondChoice>; unclear: boolean; refused: boolean; between: Set<string> };
export const secondChoices = (reading: SecondReading, pageNumber: number, code?: string): Map<string, SecondChoices> => {
  const found = new Map<string, SecondChoices>();
  const asked: PagePrintedCodes = new Map(code === undefined ? [] : [[code, []]]);
  for (const line of reading.pages.get(pageNumber) ?? [])
    for (const one of code === undefined || line.choices.some((kept) => kept.code === code) || !line.text.includes(code) ? line.choices : choicesOf(line.text, asked)) {
      const kept = found.get(one.code) ?? { offered: new Set<SecondChoice>(), ticked: new Set<SecondChoice>(), unclear: false, refused: false, between: new Set<string>() };
      for (const answer of one.offered) kept.offered.add(answer);
      for (const word of one.between) kept.between.add(word);
      for (const answer of one.ticked) kept.ticked.add(answer);
      kept.unclear ||= one.unclear;
      kept.refused ||= one.refused;
      found.set(one.code, kept);
    }
  return found;
};

// Each list code the second reading prints with an amount after it on the page, relied on or not
export const secondShown = (reading: SecondReading, pageNumber: number): string[] =>
  (reading.pages.get(pageNumber) ?? []).flatMap((line) => line.shown);

// Each list code the second reading prints with an amount after it on the page, and that amount:
// relied on or not
export const secondAmounts = (reading: SecondReading, pageNumber: number): { code: string; amount: string }[] =>
  (reading.pages.get(pageNumber) ?? []).flatMap((line) =>
    line.codes.flatMap(({ code, after }) => (after === undefined ? [] : [{ code, amount: after.amount }])),
  );

// Each list code the second reading shows filled on the page: the first amount right after the
// code, when it can be relied on (its cents are not the line's last word, or it has no cents).
export const secondFilled = (reading: SecondReading, pageNumber: number): { code: string; amount: SecondAmount }[] => {
  const seen = new Set<string>();
  const filled: { code: string; amount: SecondAmount }[] = [];
  for (const line of reading.pages.get(pageNumber) ?? []) {
    for (const { code, after } of line.codes) {
      if (after === undefined || !after.sure || seen.has(`${code} ${after.amount}`)) continue;
      seen.add(`${code} ${after.amount}`);
      filled.push({ code, amount: after });
    }
  }
  return filled;
};
