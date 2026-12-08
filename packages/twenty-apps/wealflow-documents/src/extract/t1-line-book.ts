import BOOK_FILE from './codes/t1-line-book.json' with { type: 'json' };
import VALUES_FILE from './codes/t1-line-values.json' with { type: 'json' };
import { csvRows } from './python-text.ts';

// #818 (PM, 13 Nov): the CRA's T1 line book, read from canada.ca for 2023 to 2025 (the brief's
// checks.md says how). Each return line's official name, kind and years are data the app reads,
// never written in code. Review names a line by it, from the line's code alone.

export type T1BookLine = {
  code: string;
  name: string;
  kind: string;
  years: readonly number[];
  // where the line is printed, in the book's words ("return page 8", "Form T1135")
  printsOn: string;
};

// a total the return prints no name for is named by what it adds ("Add lines A to B")
const NO_PRINTED_NAME = /^\(no printed name\)\s*/i;

export const T1_BOOK: ReadonlyMap<string, T1BookLine> = new Map(
  csvRows(BOOK_FILE.csv).map((row) => [
    row.code,
    {
      code: row.code,
      name: row.official_name.replace(NO_PRINTED_NAME, ''),
      kind: row.kind,
      years: row.years.split(';').map(Number),
      printsOn: row.prints_on,
    },
  ]),
);

export const t1OfficialName = (code: string): string | undefined => T1_BOOK.get(code)?.name;

// #890: the book's `kind` doesn't say whether a line holds money ("info-only" is both a gross
// income and the EFILE number). These lines don't, each with the audit's quote in the file; one
// the audit couldn't settle is `unverified`, never guessed. `shape`: what the form asks for.
export type T1NotMoney = { value: 'code' | 'choice' | 'yes-no' | 'count' | 'unverified'; shape?: RegExp };
const NOT_MONEY_VALUES: ReadonlySet<string> = new Set(['code', 'choice', 'yes-no', 'count']);
export const t1NotMoneyLines = (csv: string): ReadonlyMap<string, T1NotMoney> =>
  new Map(
    csvRows(csv).map((row) => {
      const verified = row.status === 'VERIFIED' && NOT_MONEY_VALUES.has(row.value);
      // only a verified line has a shape it can be kept by
      return [row.code, verified ? { value: row.value as T1NotMoney['value'], ...(row.shape === '' ? {} : { shape: new RegExp(`^(?:${row.shape})$`) }) } : { value: 'unverified' }];
    }),
  );
export const T1_NOT_MONEY = t1NotMoneyLines(VALUES_FILE.csv);
