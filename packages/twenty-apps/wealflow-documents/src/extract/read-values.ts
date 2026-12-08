import { normalizeBusinessNumber } from '../company/business-number.ts';
import { normalizeDateOfBirth } from '../person-from-documents/approved-person-values.ts';
import { isValueYear } from '../fact-year/value-year.ts';

// A value is worked out again from the words it is printed in, never taken from the model
// (main's check_fields). Each reader answers undefined for text it cannot read for sure.

export type ValueKind = 'money' | 'year' | 'date' | 'writtenDate' | 'text' | 'noticeKind' | 'engagementType' | 'percent' | 'businessNumber';

const ENGLISH = /^([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{2}))?$/;
const FRENCH = /^([0-9]{1,3}(?: [0-9]{3})+|[0-9]+)(?:,([0-9]{2}))?$/;
// a dollars box and a cents box read as two words: "63,234 56", "63 234 | 56"
const BOXED = /^([0-9]{1,3}(?:[, ][0-9]{3})+|[0-9]+) ?[ |] ?([0-9]{2})$/;

const MINUS = /^[-−–]\s*|\s*[-−–]$/;

// "$1,234.56", "1 234,56 $", "(1,234.56)", "-1,234.56" and "63,234 56" give "-?digits.cents".
export const readMoney = (raw: string): string | undefined => {
  let text = raw.replace(/[  ]/g, ' ').trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/^\$\s*|\s*\$$/g, '').trim();
  if (MINUS.test(text)) {
    negative = !negative;
    text = text.replace(MINUS, '').trim();
  }
  text = text.replace(/^\$\s*|\s*\$$/g, '').trim();
  const match = ENGLISH.exec(text) ?? FRENCH.exec(text) ?? BOXED.exec(text);
  if (match === null) return undefined;
  const dollars = match[1].replace(/[, ]/g, '').replace(/^0+(?=[0-9])/, '');
  const amount = `${dollars}.${match[2] ?? '00'}`;
  return negative && /[1-9]/.test(amount) ? `-${amount}` : amount;
};

// a value readMoney gave, "-?digits.cents", as whole cents: sums of them are exact
export const toCents = (value: string): number | null => {
  const match = /^(-?)([0-9]+)\.([0-9]{2})$/.exec(value);
  if (match === null) return null;
  const cents = Number(match[2]) * 100 + Number(match[3]);
  return match[1] === '-' ? -cents : cents;
};

export const readYear = (raw: string): string | undefined => {
  const text = raw.trim();
  return /^[0-9]{4}$/.test(text) && isValueYear(Number(text)) ? text : undefined;
};

// #818: the CRA form prints a date one digit a box, so a reader may space every digit or put a dot
// between the parts: eight digits with only spaces or separators between them read as the same date.
// #840: OCR can read a box's own bar as a mark between two digits ("0|0"): a separator too.
export const DIGIT_BOXES = /^[0-9][0-9\s./|│¦-]*$/;

// year first only, as the person record reads it: a day or month first is never guessed
export const readDate = (raw: string): string | undefined => {
  const text = raw.trim();
  const direct = normalizeDateOfBirth(text);
  if (direct !== undefined || !DIGIT_BOXES.test(text)) return direct;
  const digits = text.replace(/[^0-9]/g, '');
  return digits.length === 8 ? normalizeDateOfBirth(digits) : undefined;
};

// #986: a statement prints its year end in words ("December 31, 2024", "31 décembre 2024"). A month
// named in words is never a guess; a date all in digits is still read year first only.
const MONTHS = ['jan', 'feb|fev', 'mar', 'apr|avr', 'may|mai', 'jun|juin', 'jul|juil', 'aug|aou', 'sep', 'oct', 'nov', 'dec'].map(
  (starts) => new RegExp(`^(?:${starts})[a-z]*$`),
);
const monthOf = (word: string): number => {
  const found = MONTHS.map((month, index) => (month.test(word) ? index + 1 : 0)).filter((month) => month > 0);
  return found.length === 1 ? found[0] : 0;
};
export const readWrittenDate = (raw: string): string | undefined => {
  const direct = readDate(raw);
  if (direct !== undefined) return direct;
  const parts = fold(raw).replace(/[.,]/g, ' ').trim().split(/\s+/);
  if (parts.length !== 3) return undefined;
  const [first, second, year] = parts;
  const dayOf = (word: string): string | undefined => /^([0-9]{1,2})(?:st|nd|rd|th|er|e)?$/.exec(word)?.[1];
  const [month, day] = monthOf(first) > 0 ? [monthOf(first), dayOf(second)] : [monthOf(second), dayOf(first)];
  if (month === 0 || day === undefined || !/^[0-9]{4}$/.test(year)) return undefined;
  return readDate(`${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`);
};

// #986: who reported on a company's statements, from the report's printed title or the page's own
// note. Words of two kinds, or of none, are no answer.
const ENGAGEMENTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['compilation', /\bcompilation\b|\bnotice to reader\b|\bavis au lecteur\b|\bmission de compilation\b/],
  ['review', /\breview engagement\b|\bmission d'examen\b/],
  ['audit', /\bauditor'?s?'? report\b|\brapport de l'auditeur\b|\baudited\b/],
];
export const readEngagementType = (raw: string): string | undefined => {
  const text = fold(raw).replace(/\s+/g, ' ').replace(/\bunaudited\b/g, ' ');
  const found = ENGAGEMENTS.filter(([, words]) => words.test(text));
  return found.length === 1 ? found[0][0] : undefined;
};

export const readText = (raw: string): string | undefined => {
  const text = raw.replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : text;
};

// Main drops a mark only when unicodedata.combining() is nonzero, so a mark of class zero (a
// grapheme joiner, a spacing or an enclosing mark) stays. JavaScript has no lookup for the class,
// so it is read from canonical ordering: NFD puts every mark of a nonzero class below the top one
// before the one mark of that top class, and never moves a mark of class zero.
const CLASS_TOP_MARK = '\u{345}';
const combiningMarks = new Map<string, boolean>();
const isCombining = (mark: string): boolean => {
  let combining = combiningMarks.get(mark);
  if (combining === undefined) {
    const probe = `a${CLASS_TOP_MARK}${mark}`;
    combining = mark === CLASS_TOP_MARK || probe.normalize('NFD') !== probe;
    combiningMarks.set(mark, combining);
  }
  return combining;
};

// main's fold (classify/rules.py, as scale.py's): accents and case dropped, a curly apostrophe made straight
export const fold = (text: string): string =>
  text
    .replace(/\u2019/g, "'")
    .normalize('NFKD')
    .replace(/\p{M}/gu, (mark) => (isCombining(mark) ? '' : mark))
    .toLowerCase();

// main's cite.TITLES: a notice's kind is read from its printed title, never taken from the model
const NOTICE_TITLES: Readonly<Record<string, string>> = {
  'notice of assessment': 'assessment',
  'notice of reassessment': 'reassessment',
  'avis de cotisation': 'assessment',
  'avis de nouvelle cotisation': 'reassessment',
};

export const readNoticeKind = (raw: string): string | undefined => {
  const title = fold(raw)
    .split(/\s+/)
    .map((token) => token.replace(/^[ .,:;()]+|[ .,:;()]+$/g, ''))
    .filter((token) => token !== '')
    .join(' ');
  return Object.prototype.hasOwnProperty.call(NOTICE_TITLES, title) ? NOTICE_TITLES[title] : undefined;
};

// main's normalise.percent: spaces and a trailing % off, a decimal comma read as a point, 0 to 100,
// digits kept as printed ("60.000"). A sign or an exponent, which Python's Decimal reads, is refused.
export const readPercent = (raw: string): string | undefined => {
  const text = raw.replace(/\s+/g, '').replace(/%+$/, '').replace(',', '.');
  const match = /^([0-9]*)(?:\.([0-9]*))?$/.exec(text);
  if (match === null || (match[1] === '' && (match[2] ?? '') === '')) return undefined;
  const whole = match[1].replace(/^0+(?=[0-9])/, '') || '0';
  const value = match[2] === undefined || match[2] === '' ? whole : `${whole}.${match[2]}`;
  return Number(value) <= 100 ? value : undefined;
};

// main keeps a business number as printed; here it must be one the company's field takes, so a
// masked one ("***-***-*** RC0001") is unreadable, never mended
export const readBusinessNumber = (raw: string): string | undefined => {
  const number = normalizeBusinessNumber(raw.trim());
  return number.ok && number.value !== null ? number.value : undefined;
};

export const readValue = (kind: ValueKind, raw: string): string | undefined => {
  switch (kind) {
    case 'noticeKind':
      return readNoticeKind(raw);
    case 'money':
      return readMoney(raw);
    case 'year':
      return readYear(raw);
    case 'date':
      return readDate(raw);
    case 'writtenDate':
      return readWrittenDate(raw);
    case 'engagementType':
      return readEngagementType(raw);
    case 'percent':
      return readPercent(raw);
    case 'businessNumber':
      return readBusinessNumber(raw);
    default:
      return readText(raw);
  }
};
