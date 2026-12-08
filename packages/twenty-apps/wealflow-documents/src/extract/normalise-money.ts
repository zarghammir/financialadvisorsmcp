import { pythonStrip } from './python-text.ts';

// main's schemas/normalise.py at 9fe74ef82, the money rules the T2 rows read with (#522 PR 3):
// money, _amount, _split_number, comma_proof and document_locale. A value is the decimal as
// Python's str(Decimal) prints it ("52000", "1250.50", "-12345"); null where main gives None.
// Digits are 0-9 here; main's Python also counts other scripts' digits, and such a word is no
// amount here, never a different one.

export type Locale = 'en' | 'fr' | null;

const SPACES = /[\s  ]+/g;

// Python's str.strip(chars), lstrip(chars) and rstrip(chars)
export const stripChars = (text: string, chars: string, side: 'both' | 'left' | 'right' = 'both'): string => {
  const points = [...text];
  let start = 0;
  let end = points.length;
  if (side !== 'right') while (start < end && chars.includes(points[start])) start += 1;
  if (side !== 'left') while (end > start && chars.includes(points[end - 1])) end -= 1;
  return points.slice(start, end).join('');
};

// main's _CURRENCY_TOKENS: what a value's own words name, removed before the number is read
const CURRENCY_TOKENS: ReadonlyArray<readonly [RegExp, string]> = [
  [/US\s?\$/, 'USD'],
  [/\$\s?US\b/, 'USD'],
  [/\bUSD\b/, 'USD'],
  [/CAN\s?\$/, 'CAD'],
  [/CDN\s?\$/, 'CAD'],
  [/CA\s?\$/, 'CAD'],
  [/\bC\$/, 'CAD'],
  [/\$\s?CA\b/, 'CAD'],
  [/\bCAD\b/, 'CAD'],
  [/\bcanadian\s+dollars?\b/i, 'CAD'],
  [/\bdollars?\s+canadiens?\b/i, 'CAD'],
  [/(?:\bU\.\s?S\.|\bUS\b|\bamerican\b)\s*dollars?\b/i, 'USD'],
  [/\bdollars?\s+(?:am[eé]ricains?|US)\b/i, 'USD'],
];

const decimalText = (whole: string, fraction?: string): string => {
  const digits = whole.replace(/^0+(?=\d)/, '');
  return fraction === undefined ? digits : `${digits}.${fraction}`;
};

// main's _amount: the separator rules, or null (ambiguous_number)
const amountOf = (core: string, locale: Locale): string | null => {
  if (!/^\d+(?:[ .,]\d+)*$/.test(core)) return null;
  const groups = core.split(/[ .,]/);
  const separators = core.match(/[ .,]/g) ?? [];
  if (separators.length === 0) return decimalText(groups[0]);
  if (new Set(separators).size >= 2) {
    // two different separators: the last one is the decimal mark, the earlier ones one repeated
    // thousands separator with 3-digit groups
    const decimal = separators[separators.length - 1];
    if (decimal === ' ' || new Set(separators.slice(0, -1)).size !== 1 || groups.slice(1, -1).some((group) => group.length !== 3)) return null;
    return decimalText(groups.slice(0, -1).join(''), groups[groups.length - 1]);
  }
  const separator = separators[0];
  if (separators.length >= 2) return groups.slice(1).some((group) => group.length !== 3) ? null : decimalText(groups.join(''));
  const tail = groups[1];
  // a space is never a decimal mark
  if (separator === ' ') return tail.length === 3 ? decimalText(groups.join('')) : null;
  if (tail.length !== 3) return decimalText(groups[0], tail);
  // exactly 3 digits after one comma or point: the locale decides, else ambiguous
  if (locale === 'en') return separator === ',' ? decimalText(groups[0] + tail) : decimalText(groups[0], tail);
  if (locale === 'fr') return separator === ',' ? decimalText(groups[0], tail) : decimalText(groups[0] + tail);
  return null;
};

// main's money, on a Canadian document (canadian_document=True): its currency is always found, so
// only the amount is given. splitBox: a dollars|cents box, "98450 00" → 98450.00.
export const money = (raw: string, { locale = null, splitBox = false }: { locale?: Locale; splitBox?: boolean } = {}): string | null => {
  let text = raw.replace(SPACES, ' ').trim();
  let negative = false;
  if (/^\(.*\)$/s.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (/\bDR$/.test(text)) {
    negative = true;
    text = text.slice(0, -2).trim();
  } else if (/\bCR$/.test(text)) text = text.slice(0, -2).trim();
  if (text.startsWith('-') || text.startsWith('−')) {
    negative = true;
    text = text.slice(1).trim();
  }
  const codes = new Set<string>();
  for (const [pattern, code] of CURRENCY_TOKENS) {
    if (pattern.test(text)) {
      codes.add(code);
      text = text.replace(new RegExp(pattern.source, `${pattern.flags}g`), ' ');
    }
  }
  if (codes.size > 1) return null;
  text = stripChars(text.replace(/\$/g, ' ').trim(), '-− ').trim();
  const box = splitBox ? /^(\d+)\s*\|?\s*(\d{2})$/.exec(text) : null;
  let amount: string | null;
  if (box !== null) amount = decimalText(box[1], box[2]);
  else if (text.includes('|')) return null;
  else amount = amountOf(text, locale);
  if (amount === null) return null;
  // totals carry at most 2 decimals; never round
  if ((amount.split('.')[1] ?? '').length > 2) return null;
  return negative ? `-${amount}` : amount;
};

// The document's own amounts decide what "412,880" is (PM 11-04)
const COMMA_THOUSANDS = /^(?:\d{1,3}(?:,\d{3}){2,}(?:\.\d+)?|\d{1,3}(?:,\d{3})+\.\d{1,2})$/;
const COMMA_DECIMAL = /^(?:\d+,\d{1,2}|\d{1,3}(?:\.\d{3})+,\d{1,2})$/;
const ONE_COMMA_THREE = /^\(?[-−]?\$?\d{1,3},\d{3}\)?$/;

// main's comma_proof: `lines` are a document's printed lines' word texts, left to right. Any
// decimal comma, or no thousands comma, is no proof.
const commaEvidence = (lines: Iterable<readonly string[]>): 'decimal' | 'thousands' | 'none' => {
  let thousands = false;
  for (const texts of lines) {
    const cores = texts.map((text) => stripChars(stripChars(pythonStrip(text), '.;:', 'right'), '()$-−'));
    for (const [index, core] of cores.entries()) {
      const pair = index > 0 && /^\d{1,3}$/.test(cores[index - 1]) && /^\d{3},\d{1,2}$/.test(core);
      if (COMMA_DECIMAL.test(core) || pair) return 'decimal';
      thousands = thousands || COMMA_THOUSANDS.test(core);
    }
  }
  return thousands ? 'thousands' : 'none';
};

export const commaProof = (lines: Iterable<readonly string[]>): boolean => commaEvidence(lines) === 'thousands';

// comma_proof's veto alone (#1044): a document printing any decimal comma is never read as English
export const decimalCommaShown = (lines: Iterable<readonly string[]>): boolean => commaEvidence(lines) === 'decimal';

// main's document_locale: "en" for one comma and 3 digits in a document with comma_proof, or (#1044)
// on a page whose own English form code proves it, else none
export const documentLocale = (raw: string, proof: boolean): Locale =>
  proof && ONE_COMMA_THREE.test(raw.replace(SPACES, '')) ? 'en' : null;
