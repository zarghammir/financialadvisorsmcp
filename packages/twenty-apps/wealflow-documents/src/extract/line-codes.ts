import GIFI_FILE from './codes/gifi.json' with { type: 'json' };
import { T1_CSV } from './t1-code-data.ts';
import T2_FILE from './codes/t2-lines.json' with { type: 'json' };
import VALUES_FILE from './codes/t2-line-values.json' with { type: 'json' };
import WORDS_FILE from './codes/t2-words.json' with { type: 'json' };
import { csvRows, pythonSplit } from './python-text.ts';
import { T1_BOOK } from './t1-line-book.ts';

// main's extract/line_codes.py: the CRA's line codes, read once from `codes/` (SOURCES.md says
// which forms, years and counts). Each JSON holds main's CSV file byte for byte, so the lists can
// be compared with main's and the bundler needs no CSV loader.
// The T1 list tells a printed line code from the other 5-digit numbers on a page. It is never a
// filter, and its labels are never a row's description (main's docstring, owner 11-04).

// a (schedule, line) pair as one set key: "T2" for the return itself, else the schedule's number
export const t2Line = (schedule: string, line: string): string => `${schedule} ${line}`;

const RETURN_FORM = /^50\d\d-r$/;

// every code printed on any T1 form or schedule of 2023 to 2025, any province. #818: less a code
// the list has only on the return's own forms that the line book doesn't have: the book reads every
// return line, so that code is a box the list took for a line ("Do not use this area").
export const T1_CODES: ReadonlySet<string> = (() => {
  const elsewhere = new Set<string>();
  const codes = new Set<string>();
  for (const { code, form } of csvRows(T1_CSV)) {
    if (code === '') continue;
    codes.add(code);
    if (!RETURN_FORM.test(form)) elsewhere.add(code);
  }
  return new Set([...codes].filter((code) => elsewhere.has(code) || T1_BOOK.has(code)));
})();

// #818: the app knows what a line is for; a line's name is never read off the page.
// That replaces the 4 Nov rule above for a T1 line's name. The list's labels are the CRA forms'
// field tooltips ("Line 22. Self-employment income. See Guide T4002. Business income. Net"), so a
// short name is taken out of one: its first sentence after "Line N.", the next one when the first
// is only the group's ("Self-employment income"), and the side of a pair ("Gross", "Net", "Total").
// A first sentence that is not a name ("Add lines 29 to 31") gives none: a later sentence is about
// something else. The return's own forms are asked first (5000-r to 5015-r), and the name most of
// their rows give is the line's, since a few tooltips sit on the wrong field. A code with no name is
// shown as its line number.
const NOT_A_NAME =
  /^(?:line \d|lines \d|and \d|see |complete |go to |enter |add |subtract |amount from |amounts from |use the |if |is more |is \$|this |you |i was |did you |period \d|instance \d|total of |multiply |yes$|no$|column |amount [a-z]$|option |box \d)|[$?%]|\b(?:plus|minus|multiplied|divided)\b/i;
const SIDES: ReadonlySet<string> = new Set(['gross', 'net', 'total', 'taxable amount', 'allowable deduction']);
const GROUP_NAMES: ReadonlySet<string> = new Set(['self-employment income']);
// read off the public form by hand, where the tooltip is another field's. 26000: its tooltip is
// the bracket table's.
const NAMED_ON_THE_FORM: ReadonlyMap<string, string> = new Map([
  ['26000', 'Taxable income'],
  // most years' tooltip for it is the next field's
  ['45300', 'Canada workers benefit'],
]);

export const t1NameOfLabel = (label: string): string | undefined => {
  const sentences = label
    .split(/\.(?:\s+|$)/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
  const side = sentences.find((sentence) => SIDES.has(sentence.toLowerCase()));
  const said = sentences.filter((sentence) => !/^(?:line \d+|and \d{5})$/i.test(sentence));
  const isName = (sentence: string | undefined): sentence is string =>
    sentence !== undefined && /^\p{Lu}/u.test(sentence) && !NOT_A_NAME.test(sentence) && !SIDES.has(sentence.toLowerCase()) && sentence.length <= 90;
  if (!isName(said[0])) return undefined;
  // the group's name, a guide to read, then the line's own name
  const own = GROUP_NAMES.has(said[0].toLowerCase()) ? said.slice(1).find(isName) : undefined;
  const name = own ?? said[0];
  return side === undefined ? name : `${name}, ${side.toLowerCase()}`;
};

// #818: a line each province's package names after its own province (61500 is "Ontario
// non-refundable tax credits" in Ontario's) is named for every province: the province becomes
// "provincial". A package is a form number's first 4 characters (5006-r, 5006-s1). Quebec files its
// own return, so it is not one of them.
const PROVINCE =
  /\b(?:newfoundland and labrador|prince edward island|nova scotia|new brunswick|ontario|manitoba|saskatchewan|alberta|british columbia|northwest territories|nunavut|yukon)\b/gi;
const provincial = (name: string): string =>
  name.replace(PROVINCE, (_province, offset: number) => (offset === 0 ? 'Provincial' : 'provincial'));

export const T1_LINE_NAMES: ReadonlyMap<string, string> = (() => {
  const named = new Map<string, { name: string; onReturn: boolean; package: string }[]>();
  for (const row of csvRows(T1_CSV)) {
    const name = row.code === '' ? undefined : t1NameOfLabel(row.label);
    if (name === undefined) continue;
    named.set(row.code, [...(named.get(row.code) ?? []), { name, onReturn: RETURN_FORM.test(row.form), package: row.form.slice(0, 4) }]);
  }
  const names = new Map<string, string>();
  for (const [code, rows] of named) {
    const packages = new Set(rows.map((row) => row.package));
    const provinces = new Set(rows.flatMap((row) => (row.name.match(PROVINCE) ?? []).map((province) => province.toLowerCase())));
    const byProvince = packages.size > 1 && provinces.size > 1;
    const votes = new Map<string, number>();
    const asked = rows.some((row) => row.onReturn) ? rows.filter((row) => row.onReturn) : rows;
    for (const row of asked) {
      const name = byProvince ? provincial(row.name) : row.name;
      votes.set(name, (votes.get(name) ?? 0) + 1);
    }
    // most rows; of two with as many, the one first in the alphabet, so the choice never moves
    const [[name]] = [...votes].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
    names.set(code, name);
  }
  for (const [code, name] of NAMED_ON_THE_FORM) names.set(code, name);
  return names;
})();

// "Professional income, net" → "professional_income_net": the name part of a T1 line's field name
export const t1LineSlug = (code: string): string =>
  (T1_LINE_NAMES.get(code) ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((part) => part !== '')
    .join('_')
    .slice(0, 80)
    .replace(/_+$/, '');

export const T2_LINES: ReadonlySet<string> = new Set(
  csvRows(T2_FILE.csv)
    .filter((row) => row.line !== '')
    .map((row) => t2Line(row.schedule, row.line)),
);

export const GIFI_CODES: ReadonlySet<string> = new Set(
  csvRows(GIFI_FILE.csv)
    .map((row) => row.code)
    .filter((code) => code !== ''),
);

// #1023: what a T2 line holds when it isn't money ("yes-no"), keyed as T2_LINES; a line not here holds money
export const T2_LINE_VALUES: ReadonlyMap<string, string> = new Map(
  csvRows(VALUES_FILE.csv).map((row) => [t2Line(row.schedule, row.line), row.value]),
);

// a label's words of four letters or more, lower case: what two printings of one line share
export const labelWordSet = (text: string): Set<string> => new Set(text.toLowerCase().match(/\p{L}{4,}/gu) ?? []);

// #1149: lines CRA labels "Column B. … Row 1": a table's column, whose cells print under its code
export const T2_COLUMN_LINES: ReadonlySet<string> = new Set(
  csvRows(T2_FILE.csv)
    .filter((row) => row.line !== '' && /^column\b/i.test(row.label))
    .map((row) => t2Line(row.schedule, row.line)),
);

// a label word is rare when fewer than 1 in RARE_WORD_SHARE of CRA's T2 labels print it ("amount", "from", "income" are not)
export const RARE_WORD_SHARE = 20;

// each T2 line's rare CRA label words, keyed as T2_LINES; counted from t2-lines.json at load, no word typed by hand
export const T2_RARE_LABEL_WORDS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const labels = csvRows(T2_FILE.csv).filter((one) => one.line !== '');
  const printedIn = new Map<string, number>();
  for (const row of labels) for (const word of labelWordSet(row.label)) printedIn.set(word, (printedIn.get(word) ?? 0) + 1);
  const rare = (word: string): boolean => (printedIn.get(word) ?? 0) * RARE_WORD_SHARE < labels.length;
  const words = new Map<string, Set<string>>();
  for (const row of labels) {
    const key = t2Line(row.schedule, row.line);
    words.set(key, new Set([...(words.get(key) ?? []), ...[...labelWordSet(row.label)].filter(rare)]));
  }
  return words;
})();

// the return's own tax year, each end a date printed after its line code (main's t2_rows rule 9)
export const T2_TAX_YEAR_START = ['T2', '060'] as const;
export const T2_TAX_YEAR_END = ['T2', '061'] as const;

// per schedule ("T2", "1", ...): every word its blank editions in force from 2023 to 2026 print
export const T2_WORDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  csvRows(WORDS_FILE.csv)
    .filter((row) => row.schedule !== '')
    .map((row) => [row.schedule, new Set(pythonSplit(row.words))]),
);
