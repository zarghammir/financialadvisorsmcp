// A port of the one SIN rule in WealFlow main's apps/api/wealflow/pipeline/masking.py; each
// function names the one it ports. The rule and its exceptions: see this app's README.

export const SIN_TOKEN = '***-***-***';

export const SIN_LABELS = [
  'sin',
  's.i.n.',
  'social insurance number',
  'social insurance no',
  'nas',
  'n.a.s.',
  "numero d'assurance sociale",
  "no d'assurance sociale",
  'box 12',
  'case 12',
  // beyond main's list: forms CR-2 found on #740 (#744)
  's.i.n',
  "n° d'assurance sociale",
  'soc. ins. no',
  'social insurance',
  // CR-1 on #751 (#754)
  's. i. n',
  's i n',
  'soc.ins.no',
  'soc ins no',
];

const LOOKALIKES: Record<string, string> = {
  O: '0',
  o: '0',
  I: '1',
  l: '1',
  '|': '1',
  S: '5',
  B: '8',
};

const SEPARATORS = new Set(
  [
    0x00ad, 0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2043, 0x2212, 0x2e3a, 0x2e3b,
    0xfe58, 0xfe63, 0xff0d, 0x002f, 0x2044, 0x2215, 0xff0f, 0x200b, 0x200c, 0x200d, 0x2060,
    0xfeff,
  ].map((codePoint) => String.fromCodePoint(codePoint)),
);
// a prompt's word id ("p1-w123:") is kept whole, so its colon never joins two digit groups
const JOINED_DIGITS = /(\b(?:p[0-9]+-)?w[0-9]+:)|(?<=[0-9])[_*:+'’·•](?=[0-9])/g;
const BAR_GAP = String.raw`(?:\||\s*-\s*|\s?,\s?|[\s.])?`;
const BARRED_SIN = new RegExp(
  String.raw`(?<![0-9])[0-9]{3}${BAR_GAP}[0-9]{3}${BAR_GAP}[0-9]{3}(?![0-9])`,
  'g',
);
const DECIMAL_DIGIT = /^\p{Nd}$/u;

// Unicode's decimal digits come in runs of whole tens, each starting at its script's zero
const digitValue = (codePoint: number): number => {
  let runStart = codePoint;
  while (DECIMAL_DIGIT.test(String.fromCodePoint(runStart - 1))) runStart -= 1;
  return (codePoint - runStart) % 10;
};

export type FoldedText = { text: string; originalIndex: number[] };

// fold_number_chars. Python folds one code point for one; an astral digit is two UTF-16 units,
// so `originalIndex` maps each folded position back instead.
export const foldNumberChars = (input: string): FoldedText => {
  let text = '';
  const originalIndex: number[] = [];
  let position = 0;
  for (const character of input) {
    const codePoint = character.codePointAt(0) ?? 0;
    let folded = character;
    if (SEPARATORS.has(character)) folded = '-';
    else if (codePoint > 0x7f && DECIMAL_DIGIT.test(character))
      folded = String(digitValue(codePoint));
    for (let unit = 0; unit < folded.length; unit += 1) originalIndex.push(position);
    text += folded;
    position += character.length;
  }
  originalIndex.push(position);
  text = text.replace(JOINED_DIGITS, (_joiner, wordId?: string) => wordId ?? '-');
  text = text.replace(BARRED_SIN, (run) => run.replace(/\|/g, '-'));
  return { text, originalIndex };
};

// luhn_ok
export const luhnOk = (digits: string): boolean => {
  if (!/^[0-9]+$/.test(digits)) return false;
  let total = 0;
  [...digits].reverse().forEach((digit, index) => {
    let value = Number(digit);
    if (index % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    total += value;
  });
  return total % 10 === 0;
};

// _fold
const foldLabel = (text: string): string =>
  text.replace(/’/g, "'").normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

const SIN_GROUP = '([0-9OoIl|SB]{3})';
const SIN_GAP = String.raw`((?:\s+|[^\p{L}\p{N}_\s]|_){0,3})`;
const SIN_SHAPE = new RegExp(
  `(?<![0-9])${SIN_GROUP}${SIN_GAP}${SIN_GROUP}${SIN_GAP}${SIN_GROUP}(?![0-9])`,
  'gu',
);
const ANY_WORD_ID = /\b(?:p[0-9]+-)?w[0-9]+:/g;
const STORED_WORD_ID = /\bp\d+-w\d+:/g;
const FULL_BUSINESS_NUMBER_TAIL = /(RP|RT|RC|RR|RZ|RM)\d{4}(?![0-9A-Za-z])/iy;
const MONEY_MARKS = new Set(['$', '%', '€']);
const MONEY_WORD = /^(?:piastres|dollars|dollar|cents)\b/;
const NOT_A_WORD_CHARACTER = '[^\\p{L}\\p{N}_]';
const WORD_CHARACTER = '[\\p{L}\\p{N}_]';
const LABEL_PATTERNS = SIN_LABELS.map(
  (label) =>
    new RegExp(
      `(^|${NOT_A_WORD_CHARACTER})${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(${NOT_A_WORD_CHARACTER}|$)`,
      'u',
    ),
);

export type SinSpan = {
  start: number;
  end: number;
  digits: string;
};

const toDigits = (raw: string): string =>
  raw.replace(/./g, (character) => LOOKALIKES[character] ?? character);

// _sin_label_before, on the 80 characters before the run with white space collapsed
const hasLabelBefore = (text: string, start: number): boolean => {
  const before = foldLabel(
    text
      .slice(Math.max(0, start - 80), start)
      .split(/\s+/)
      .filter((word) => word.length > 0)
      .join(' '),
  );
  return LABEL_PATTERNS.some((pattern) => pattern.test(before));
};

const LABEL_ANYWHERE = SIN_LABELS.map(
  (label) =>
    new RegExp(
      `(?<!${WORD_CHARACTER})${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${WORD_CHARACTER})`,
      'gu',
    ),
);

// a footnote on the label ("SIN¹"), which folding would make a digit glued to it
const SUPERSCRIPT_DIGITS = /[¹²³⁰-⁹]+/gu;
// three digits or more: a SIN's own number; "SIN (1)", "SIN of spouse 2:" or "SIN (box 3)" is not one
const LABEL_NUMBER = /\p{N}{3}/u;

// Words that hold a SIN label whose number has not come yet ("SIN:", "SIN number", "SIN of the
// employee"): what two undivided digit pieces need before them to be read as a SIN (#572, #744,
// #754). A number or the SIN token after the last label is its number, so later ones are not labelled.
export const labelsNextNumber = (words: string): boolean => {
  const folded = foldLabel(words.replace(SUPERSCRIPT_DIGITS, ' ').trim().split(/\s+/).join(' '));
  const ends = LABEL_ANYWHERE.flatMap((pattern) =>
    [...folded.matchAll(pattern)].map((match) => match.index + match[0].length),
  );
  if (ends.length === 0) return false;
  const after = folded.slice(Math.max(...ends));
  return !LABEL_NUMBER.test(after) && !after.includes(SIN_TOKEN);
};

// _money_next_to
const hasMoneyNextTo = (text: string, start: number, end: number): boolean => {
  const after = text.slice(end, end + 4).replace(/^[  ]+/, '');
  const before = text.slice(Math.max(0, start - 4), start).replace(/[  ]+$/, '');
  const nextWord = foldLabel(text.slice(end, end + 32).replace(STORED_WORD_ID, '')).replace(
    /^[  ]+/,
    '',
  );
  return (
    MONEY_MARKS.has(after.slice(0, 1)) ||
    MONEY_WORD.test(nextWord) ||
    /^(CAD|USD|EUR)\b/.test(after.toUpperCase()) ||
    /^[.,]\d{2}(?!\d)/.test(after) ||
    before.endsWith('$') ||
    /(CAD|USD)$/.test(before.toUpperCase())
  );
};

// _is_sin: `text` has word ids blanked, `textWithIds` keeps them, one for one
const isSin = (
  text: string,
  textWithIds: string,
  start: number,
  end: number,
  digits: string,
  gaps: string,
): boolean => {
  if (!luhnOk(digits)) return false;
  FULL_BUSINESS_NUMBER_TAIL.lastIndex = end;
  if (FULL_BUSINESS_NUMBER_TAIL.test(text)) return false;
  if (hasLabelBefore(text, start)) return true;
  const isPartOfCommaNumber =
    gaps.includes(',') &&
    (/\d\s?,\s?$/.test(text.slice(Math.max(0, start - 4), start)) ||
      /^\s?,\s?\d/.test(text.slice(end)));
  if (isPartOfCommaNumber) return false;
  const isSplit = gaps.length > 0;
  const hasMoneyGap = [...gaps].some((character) => MONEY_MARKS.has(character));
  return !(isSplit && (hasMoneyGap || hasMoneyNextTo(textWithIds, start, end)));
};

// sin_spans (rules=True); positions are in `input` itself
export const sinSpans = (input: string): SinSpan[] => {
  const folded = foldNumberChars(input);
  const textWithIds = folded.text;
  const text = textWithIds.replace(ANY_WORD_ID, (wordId) => ' '.repeat(wordId.length));
  const spans: SinSpan[] = [];
  const shape = new RegExp(SIN_SHAPE);
  let match: RegExpExecArray | null;
  while ((match = shape.exec(text)) !== null) {
    const raw = match[1] + match[3] + match[5];
    const digits = toDigits(raw);
    const realDigitCount = [...raw].filter((character) => /[0-9]/.test(character)).length;
    const start = match.index;
    const end = start + match[0].length;
    const isRun = /^[0-9]{9}$/.test(digits) && realDigitCount * 2 > raw.length;
    if (isRun && isSin(text, textWithIds, start, end, digits, match[2] + match[4])) {
      spans.push({
        start: folded.originalIndex[start],
        end: folded.originalIndex[end],
        digits,
      });
      shape.lastIndex = end;
    } else {
      // a run that is not one may hide one that starts inside it
      shape.lastIndex = start + 1;
    }
  }
  return spans;
};

export class UnmaskedSinError extends Error {
  readonly code = 'UNMASKED_IDENTIFIER';

  constructor(where: string) {
    super(`UNMASKED_IDENTIFIER: an unmasked identifier was found in ${where} (value not shown)`);
  }
}

// assert_masked: the last guard, on the exact text about to leave
export const assertMasked = (text: string, where: string): void => {
  if (sinSpans(text).length > 0) throw new UnmaskedSinError(where);
};

export const maskSins = (text: string): { text: string; maskedCount: number } => {
  const spans = sinSpans(text);
  let masked = text;
  for (const span of [...spans].reverse()) {
    masked = masked.slice(0, span.start) + SIN_TOKEN + masked.slice(span.end);
  }
  return { text: masked, maskedCount: spans.length };
};
