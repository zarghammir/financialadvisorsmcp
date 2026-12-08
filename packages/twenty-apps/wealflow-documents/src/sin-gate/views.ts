import { plainText } from './plain-text.ts';
import { labelsNextNumber, SIN_TOKEN, sinSpans } from './sin-rule.ts';

// The ways a SIN can show on a page or in text besides one plain run: as a comb (one digit, or a
// few, a box: "0 4 6 4 5 4 2 8 6"), and wrapped over up to three lines. The README says why.

// A word of a page's text layer: its box is in the page picture's pixels, [left, top, right, bottom].
export type PageWord = {
  id: string;
  text: string;
  line: string;
  box: readonly [number, number, number, number];
};

const PIECE = /^\p{Nd}{1,8}$/u;
const NINE = 9;
// main's SPLIT_SEPARATORS (masking.py), with the dashes the SIN rule folds to "-": a lone word
// of one of these between two pieces is a box divider or border read as its own word
const DIVIDERS = new Set(['|', '¦', '-', '/', '‐', '‑', '‒', '–', '—', '―', '−', '／']);
// any punctuation or symbol, as main's _EDGE strips brackets, quotes and "#" (#754); "ꞏ" is a
// letter by Unicode but prints as a middle dot
const MARK = String.raw`[\p{P}\p{S}ꞏ]`;
// the trailing run starts only at its first mark: from every mark, a run inside a long word
// ("1◦◦…◦2x") is read again each time, the square of its length (CR-1 on #759)
const EDGE_MARKS = new RegExp(`^${MARK}+|(?<!${MARK})${MARK}+$`, 'gu');
const MONEY_MARK = /[\p{Sc}%]/u;

// The page still shows the digits after "&#" that decoding eats ("&#0 4 6 ...", "&amp;#0 4 6 ...",
// #744, #754), and after a "No." stuck to the first box
const BOX_START = /^(?:&(?:amp;)*#x?|n[o°º]\.)/iu;

// A token's digits when it is a piece of a comb: digits only, once the marks on its edges are
// off ("6-" is a 6 with its divider stuck on). Otherwise null.
const pieceDigits = (token: string): string | null => {
  const core = token.replace(BOX_START, '').replace(EDGE_MARKS, '');
  return PIECE.test(core) ? core : null;
};

// "$0464" and "54286%" are pieces with money stuck on: two of them stay an amount unless labelled,
// main's money rule (#754)
const hasMoneyStuck = (token: string): boolean => MONEY_MARK.test(token.replace(/\p{Nd}+/gu, ' ').trim());

const isDivider = (token: string): boolean => DIVIDERS.has(token.trim());

// A lone mark between two boxes ("0 . 4 : 6", "0 • 4") is stepped over like a divider, but it is
// no box border, so two pieces it parts still need a label or one run
const ONLY_MARKS = new RegExp(`^${MARK}+$`, 'u');
const isSteppedMark = (token: string): boolean => ONLY_MARKS.test(token) && !MONEY_MARK.test(token);

// A divider stuck to a piece's edge ("0464542|", "|86") is a box border too (#572)
const hasStuckDivider = (token: string, edge: 'start' | 'end'): boolean => {
  const characters = [...token.trim()];
  const mark = edge === 'start' ? characters[0] : characters[characters.length - 1];
  return mark !== undefined && DIVIDERS.has(mark);
};

// One word of nine single digits joined by marks ("0.4.6.…", "0·4·6·…", "0&#4&#6…") is a comb on its
// own (#708, #572, #744, #754). Only the whole run: joining a loose "1.5" or "5/7/2024" with its
// neighbours refuses rate tables.
export const MARKED_COMB = new RegExp(String.raw`(?<!\p{N})\p{Nd}(?:${MARK}+\p{Nd}){8}(?!\p{N})`, 'gu');
// an Arabic-Indic zero between two Latin digits prints as a dot ("0٠4٠6…")
const DOT_ZERO = /(?<=[0-9])[٠۰](?=[0-9])/gu;

const isMarkedComb = (token: string): boolean =>
  [...token.replace(DOT_ZERO, '.').matchAll(MARKED_COMB)].some(
    (match) => sinSpans(match[0].replace(/\P{Nd}/gu, '')).length > 0,
  );

// Two pieces with no divider ("0464 54286") join after a SIN label, or on a page with no column
// break between them: in text, a T1's line code and a whole-dollar amount ("15000 5000") make the
// same shape (#572, #744, measured in the PRs).
const LABEL_WORDS = 8;
// main's CURRENCY, MONEY_WORDS and DECIMAL_TAIL (masking.py): money beside an unlabelled split
const CURRENCY = new Set(['$', 'CAD', 'USD', 'US$', 'CA$', 'C$', '$CA', '$US', 'EUR', '€', '%']);
const MONEY_WORDS = new Set(['dollars', 'dollar', 'cents', 'piastres']);
const DECIMAL_TAIL = /^[.,]\d{2}$/u;

const hasMoneyBeside = (before = '', after = ''): boolean =>
  CURRENCY.has(before.toUpperCase()) ||
  CURRENCY.has(after.toUpperCase()) ||
  MONEY_WORDS.has(after.toLowerCase().replace(/\.$/u, '')) ||
  DECIMAL_TAIL.test(after) ||
  before.endsWith('$');

const twoPiecesAreSin = (
  tokens: readonly string[],
  from: number,
  to: number,
  joined: string,
  oneRun: boolean,
  moneyStuck: boolean,
): boolean => {
  const wordsBefore = tokens.slice(Math.max(0, from - LABEL_WORDS), from).join(' ');
  const labelled = labelsNextNumber(wordsBefore);
  if (!labelled && (!oneRun || moneyStuck || hasMoneyBeside(tokens[from - 1], tokens[to]))) return false;
  const digits = [...joined];
  const regrouped = `${digits.slice(0, 3).join('')} ${digits.slice(3, 6).join('')} ${digits.slice(6).join('')}`;
  // a label further back than the rule's 80 characters stands just before the pieces
  const before = labelled ? 'SIN' : wordsBefore;
  const after = tokens.slice(to, to + 2).join(' ');
  const view = `${before} ${regrouped} ${after}`;
  const start = before.length + 1;
  return sinSpans(view).some((span) => span.start === start && span.end === start + regrouped.length);
};

// Every window of digit pieces whose digits, joined, are nine and a SIN by the rule: [from, to)
// token indexes; windows that overlap are joined into one. A lone divider word between two pieces
// is stepped over, as main's masking.py does, and so is one stuck to a piece. A window
// may start inside a longer run ("Box 12 0 4 6 ..."). `oneRun(left, right)`: on a page, no column
// break between those two tokens. The README has the rule.
export const combWindows = (
  tokens: readonly string[],
  oneRun: (left: number, right: number) => boolean = () => false,
): Array<[number, number]> => {
  const found: Array<[number, number]> = [];
  let from = 0;
  while (from < tokens.length) {
    let to = isMarkedComb(tokens[from]) ? from + 1 : -1;
    let joined = '';
    let pieces = 0;
    let dividerCrossed = false;
    let moneyStuck = false;
    let lastPiece = -1;
    for (let index = from; to < 0 && index < tokens.length; index += 1) {
      const digits = pieceDigits(tokens[index]);
      if (digits === null) {
        const between =
          pieces > 0 && index + 1 < tokens.length && pieceDigits(tokens[index + 1]) !== null;
        if (between && isDivider(tokens[index])) {
          dividerCrossed = true;
          continue;
        }
        if (between && isSteppedMark(tokens[index])) continue;
        break;
      }
      if (pieces > 0 && (hasStuckDivider(tokens[index - 1], 'end') || hasStuckDivider(tokens[index], 'start')))
        dividerCrossed = true;
      moneyStuck ||= hasMoneyStuck(tokens[index]);
      joined += digits;
      pieces += 1;
      const length = [...joined].length;
      if (length > NINE) break;
      const enoughPieces =
        pieces >= 3 ||
        (pieces === 2 &&
          (dividerCrossed ||
            twoPiecesAreSin(tokens, from, index + 1, joined, oneRun(lastPiece, index), moneyStuck)));
      lastPiece = index;
      if (length === NINE && enoughPieces && sinSpans(joined).length > 0) {
        to = index + 1;
        break;
      }
    }
    if (to > 0) {
      // every start is tried, so a number printed just before a comb can't take the comb's first
      // boxes and hide the real window; a window that overlaps the one before it joins it
      const last = found[found.length - 1];
      if (last && from < last[1]) last[1] = Math.max(last[1], to);
      else found.push([from, to]);
    }
    from += 1;
  }
  return found;
};

// Text: every comb window becomes the token (the #519 ruling: in text a comb is masked).
export const maskCombs = (text: string): { text: string; maskedCount: number } => {
  const tokens = [...text.matchAll(/\S+/g)].map((match) => ({
    text: match[0],
    start: match.index ?? 0,
  }));
  const windows = combWindows(tokens.map((token) => token.text));
  let masked = text;
  for (const [from, to] of [...windows].reverse()) {
    const start = tokens[from].start;
    const end = tokens[to - 1].start + tokens[to - 1].text.length;
    masked = masked.slice(0, start) + SIN_TOKEN + masked.slice(end);
  }
  return { text: masked, maskedCount: windows.length };
};

// A page's words as lines, top to bottom, each left to right: indexes into `words`.
const pageLines = (words: readonly PageWord[]): number[][] => {
  const byLine = new Map<string, number[]>();
  words.forEach((word, index) => {
    const line = byLine.get(word.line) ?? [];
    line.push(index);
    byLine.set(word.line, line);
  });
  const lines = [...byLine.values()].map((line) =>
    [...line].sort((a, b) => words[a].box[0] - words[b].box[0]),
  );
  const top = (line: number[]): number => Math.min(...line.map((index) => words[index].box[1]));
  return lines.sort((a, b) => top(a) - top(b));
};

const middle = (word: PageWord): number => (word.box[1] + word.box[3]) / 2;
const gapAcross = (left: PageWord, right: PageWord): number =>
  Math.max(0, left.box[0] - right.box[2], right.box[0] - left.box[2]);

// main's assign_lines rule on the boxes, with the page's slope taken out: a word joins a row when
// its middle is in the band of the row's word nearest it, or the reverse.
const rowsAt = (words: readonly PageWord[], slope: number): number[][] => {
  const rows: number[][] = [];
  const shift = (word: PageWord): number => (slope * (word.box[0] + word.box[2])) / 2;
  const level = (word: PageWord): number => middle(word) - shift(word);
  const order = words.map((_, index) => index).sort((a, b) => level(words[a]) - level(words[b]) || words[a].box[0] - words[b].box[0]);
  const left = (index: number): number => words[index].box[0];
  const inBand = (inner: PageWord, outer: PageWord): boolean =>
    outer.box[1] - shift(outer) <= level(inner) && level(inner) <= outer.box[3] - shift(outer);
  for (const index of order) {
    const word = words[index];
    const row = rows[rows.length - 1];
    if (row === undefined) {
      rows.push([index]);
      continue;
    }
    // the row is kept left to right, so the nearest word is one of the two either side of this one
    let at = row.length;
    if (left(row[at - 1]) > word.box[0]) {
      let low = 0;
      while (low < at) {
        const half = (low + at) >> 1;
        if (left(row[half]) <= word.box[0]) low = half + 1;
        else at = half;
      }
    }
    const sides = [row[at - 1], row[at]].filter((side) => side !== undefined).map((side) => words[side]);
    const near = sides.reduce((best, side) => (gapAcross(side, word) < gapAcross(best, word) ? side : best));
    if (inBand(word, near) || inBand(near, word)) row.splice(at, 0, index);
    else rows.push([index]);
  }
  return rows;
};

// The same words as rows by their boxes, not by the caller's line ids: a comb whose every box
// came with its own id is one row here (#734). On a tilted photo the next line would cut in, so
// the rows are also built at the median slope between neighbours in the upright rows (#765). The
// upright rows are kept too: a steep stamp can set that median for a flat comb (#770).
const pageRows = (words: readonly PageWord[]): number[][][] => {
  const upright = rowsAt(words, 0);
  const slopes: number[] = [];
  for (const row of upright) {
    for (let at = 1; at < row.length; at += 1) {
      const [before, after] = [words[row[at - 1]], words[row[at]]];
      const across = (after.box[0] + after.box[2] - before.box[0] - before.box[2]) / 2;
      if (across > 0) slopes.push((middle(after) - middle(before)) / across);
    }
  }
  if (slopes.length === 0) return [upright];
  const slope = slopes.sort((a, b) => a - b)[slopes.length >> 1];
  return slope === 0 ? [upright] : [upright, rowsAt(words, slope)];
};

// The rows hold the same words as the lines, line for line: nothing new to read
const sameGrouping = (words: readonly PageWord[], rows: number[][]): boolean =>
  rows.every((row) => row.every((index) => words[index].line === words[row[0]].line)) &&
  new Set(rows.map((row) => words[row[0]].line)).size === rows.length;

// One text view and, for each of its characters, the word it came from (-1 for a joiner).
type View = { text: string; wordAt: number[] };

const lineView = (texts: readonly string[], line: number[], joiner: string): View => {
  let text = '';
  const wordAt: number[] = [];
  line.forEach((index, position) => {
    if (position > 0) {
      text += joiner;
      wordAt.push(...Array(joiner.length).fill(-1));
    }
    text += texts[index];
    wordAt.push(...Array(texts[index].length).fill(index));
  });
  return { text, wordAt };
};

const joinLines = (texts: readonly string[], group: number[][]): View => {
  const views = group.map((line) => lineView(texts, line, ' '));
  return views.reduce((joined, view) => ({
    text: `${joined.text}\n${view.text}`,
    wordAt: [...joined.wordAt, -1, ...view.wordAt],
  }));
};

// A line and up to two read on after it, with at most one unrelated line stepped over (#572).
const LINE_GROUPS = [[0], [0, 1], [0, 2], [0, 1, 2], [0, 1, 3], [0, 2, 3]];

const COLUMN_GAP = 2;

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// main's _normal_gap: the line's median word gap, never over one character's width, so a row of
// table cells (every gap wide) still shows its column breaks
const normalGap = (words: readonly PageWord[], line: number[]): number => {
  const characterWidth = median(
    line.map((index) => (words[index].box[2] - words[index].box[0]) / Math.max(1, [...words[index].text].length)),
  );
  if (line.length < 2) return characterWidth;
  const gap = median(line.slice(1).map((index, position) => Math.max(0, words[index].box[0] - words[line[position]].box[2])));
  return gap > 0 ? Math.min(gap, characterWidth) : characterWidth;
};

// Two words read as one run: the same word, or neighbours on a line with no column break between.
const oneRunOnPage = (words: readonly PageWord[], lines: number[][]): ((left: number, right: number) => boolean) => {
  const lineOf: number[] = [];
  const limits = lines.map((line, lineIndex) => {
    line.forEach((index) => (lineOf[index] = lineIndex));
    return COLUMN_GAP * normalGap(words, line);
  });
  return (left, right) =>
    left === right ||
    (lineOf[left] === lineOf[right] && words[right].box[0] - words[left].box[2] <= limits[lineOf[left]]);
};

const markSinWords = (
  texts: readonly string[],
  lines: number[][],
  marked: Set<number>,
  oneRun?: (left: number, right: number) => boolean,
): void => {
  for (let first = 0; first < lines.length; first += 1) {
    for (const offsets of LINE_GROUPS) {
      if (first + offsets[offsets.length - 1] >= lines.length) continue;
      const group = offsets.map((offset) => lines[first + offset]);
      const wrapped = joinLines(texts, group);
      for (const span of sinSpans(wrapped.text)) {
        for (let at = span.start; at < span.end; at += 1) {
          if (wrapped.wordAt[at] >= 0) marked.add(wrapped.wordAt[at]);
        }
      }
      // a word plain text splits ("046&nbsp;454") gives a piece for each part
      const tokens = group.flat().flatMap((index) =>
        texts[index].split(/\s+/).filter((part) => part !== '').map((part) => ({ part, index })),
      );
      const tokensOneRun = oneRun && ((left: number, right: number) => oneRun(tokens[left].index, tokens[right].index));
      for (const [from, to] of combWindows(tokens.map((token) => token.part), tokensOneRun)) {
        tokens.slice(from, to).forEach((token) => marked.add(token.index));
      }
    }
  }
};

// The indexes of the words a SIN shows in: in a line, in up to three lines read on, and as a comb
// in either. On a page, these are what the redactor blacks out and what the after-check reads.
// Words are read as printed and as plain text: decoding "&#" eats digits the picture still shows.
// `columnGaps: false` for text, whose word boxes are made up: no gap there tells a column (#744).
// A page is read by its line ids and again by its rows of boxes, and a word either marks is marked.
export const sinWordIndexes = (
  words: readonly PageWord[],
  { columnGaps = true }: { columnGaps?: boolean } = {},
): Set<number> => {
  const printed = words.map((word) => word.text);
  const plain = words.map((word) => plainText(word.text));
  const marked = new Set<number>();
  const readings = columnGaps ? pageRows(words).filter((rows) => !sameGrouping(words, rows)) : [];
  for (const lines of [pageLines(words), ...readings]) {
    const oneRun = columnGaps ? oneRunOnPage(words, lines) : undefined;
    markSinWords(printed, lines, marked, oneRun);
    markSinWords(plain, lines, marked, oneRun);
  }
  return marked;
};

// Text read as a page's words, one line a text line, so a text body or an answer meets every shape
// a page does; each run of SIN words on a line becomes the token.
export const maskAsPageWords = (text: string): { text: string; maskedCount: number } => {
  const tokens = text.split('\n').flatMap((line, lineIndex, lines) => {
    const lineStart = lines.slice(0, lineIndex).reduce((total, previous) => total + previous.length + 1, 0);
    return [...line.matchAll(/\S+/g)].map((match, position) => ({
      text: match[0],
      start: lineStart + (match.index ?? 0),
      lineIndex,
      position,
    }));
  });
  const marked = sinWordIndexes(
    tokens.map((token, index) => ({
      id: `t${index}`,
      text: token.text,
      line: `l${token.lineIndex}`,
      box: [token.position, token.lineIndex, token.position + 1, token.lineIndex + 1] as const,
    })),
    { columnGaps: false },
  );
  const runs: Array<[number, number]> = [];
  tokens.forEach((token, index) => {
    if (!marked.has(index)) return;
    const end = token.start + token.text.length;
    const last = runs[runs.length - 1];
    const previous = tokens[index - 1];
    if (last && marked.has(index - 1) && previous.lineIndex === token.lineIndex) last[1] = end;
    else runs.push([token.start, end]);
  });
  let masked = text;
  for (const [start, end] of [...runs].reverse()) masked = masked.slice(0, start) + SIN_TOKEN + masked.slice(end);
  return { text: masked, maskedCount: runs.length };
};
