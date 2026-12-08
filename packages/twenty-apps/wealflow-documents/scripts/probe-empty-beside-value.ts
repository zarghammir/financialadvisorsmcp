// #964 evidence probe: made-up returns where one page prints a line with nothing after its
// number and other pages print it with an amount, a nil, an unread number or not at all. Prints
// how each case ends in the stored facts and in Review's rows, one line a case, so the output of
// two checkouts can be compared line by line. Made-up words and numbers only. No network.
// Run: node scripts/probe-empty-beside-value.ts > out.txt   (in each checkout, then compare)
import { type CheckedFact } from '../src/extract/check-facts.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { T1_NOT_MONEY } from '../src/extract/t1-line-book.ts';
import { t1LineOutcomes, t1RowFacts } from '../src/extract/t1-rows.ts';
import { type LineFact, lineRows } from '../src/review/line-rows.ts';

const CHARACTER = 0.007;
const LINE_STEP = 0.03;
const LINE_HEIGHT = 0.012;
const LABEL_X = 0.05;
const WORD_STEP = 0.06;
const CODE_X = 0.7;
const SIGN_X = 0.75;
const MINUS_X = 0.799;
const AMOUNT_X = 0.85;
const ROW_NUMBER_X = 0.93;
const OTHER_CODE_X = 0.5;
const OTHER_AMOUNT_X = 0.7;
type Put = [text: string, x: number];

const words = (text: string, x = LABEL_X): Put[] => text.split(' ').map((word, at) => [word, x + at * WORD_STEP]);
const documentOf = (pages: Put[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x]) => ({
          text,
          line: `p${page + 1}-l${at}`,
          boxX: x,
          boxY: LINE_STEP * (at + 1),
          boxWidth: CHARACTER * [...text].length,
          boxHeight: LINE_HEIGHT,
          confidence: null,
        })),
      ),
    })),
  ) as DocumentWords;

const AMOUNT = '1,234.56';
const OTHER_AMOUNT = '1,243.56';
const NIL = '0.00';
const UNREAD = '1,2E4.56';
const ROW_NUMBER = '142';
const TAX_YEAR = '2023';

const MONEY_LINE = [...T1_CODES].sort().find((code) => !T1_NOT_MONEY.has(code)) ?? '';
const TEXT_LINE = [...T1_NOT_MONEY.keys()].sort()[0];
const CODES: Record<string, string> = {
  'money line': MONEY_LINE,
  'text line': TEXT_LINE,
  'off list': '99999',
};

// what the return's own page prints after the line's number; `undefined`: the page has no such line
const RETURN_SHAPES: Record<string, Put[] | undefined> = {
  'not printed': undefined,
  nothing: [],
  equals: [['=', SIGN_X]],
  'equals, row number': [
    ['=', SIGN_X],
    [ROW_NUMBER, ROW_NUMBER_X],
  ],
  'lone minus, row number': [
    ['-', MINUS_X],
    [ROW_NUMBER, ROW_NUMBER_X],
  ],
  'row number': [[ROW_NUMBER, ROW_NUMBER_X]],
  'unread number': [[UNREAD, AMOUNT_X]],
  amount: [[AMOUNT, AMOUNT_X]],
  nil: [[NIL, AMOUNT_X]],
};
const OTHER_PRINTS: Record<string, string | undefined> = {
  none: undefined,
  amount: AMOUNT,
  'other amount': OTHER_AMOUNT,
  nil: NIL,
  'unread number': UNREAD,
};
const SECOND_AT_RETURN = ['no second reading', 'second reading shows an amount'];

const footed = (title: string, rows: Put[][], footer: string): Put[][] => [words(title), ...rows, words(footer)];
const otherLine = (code: string, printed: string): Put[] => [...words('Total of it'), [code, OTHER_CODE_X], [printed, OTHER_AMOUNT_X]];

// a software page with a column a year
const YEARS = [
  '2025',
  '2024',
  '2023',
  '2022',
  '2021',
];
const COLUMN_X = [
  0.373,
  0.502,
  0.631,
  0.759,
  0.888,
];
const YEAR_CODE_X = 0.284;
const yearRow = (code: string, amounts: Record<string, string>): Put[] => [
  ...words('Some federal tax'),
  [code, YEAR_CODE_X],
  ...Object.entries(amounts).map(([year, amount]): Put => [amount, COLUMN_X[YEARS.indexOf(year)] + CHARACTER * (year.length - [...amount].length)]),
];
const YEAR_PAGES: Record<string, Record<string, string> | undefined> = {
  'no year page': undefined,
  'this year and last': { '2024': OTHER_AMOUNT, '2023': AMOUNT },
  'other years only': { '2024': OTHER_AMOUNT, '2022': AMOUNT },
};
const BINDING_LINE = [...T1_CODES].sort().filter((code) => !T1_NOT_MONEY.has(code))[1];
// a second line with two years filled binds the page's columns to its headings
const BINDING_ROW = yearRow(BINDING_LINE, {
  '2024': '7,129.00',
  '2023': '6,705.00',
});
const YEAR_KNOWN = ['year known', 'year not known', 'year held'];

const taxYear = { fieldName: 't1.tax_year', extractedValue: TAX_YEAR, pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null, holdReason: null } as CheckedFact;

const ending = (document: DocumentWords, code: string, options: Parameters<typeof t1RowFacts>[1]): string => {
  const facts = t1RowFacts(document, options).facts.filter((fact) => fact.fieldName.includes(code));
  const valueOf = (value: string): string => (value === '' ? 'empty' : value);
  const stored = facts.map(
    (fact) => `${fact.fieldName.includes('.on_') ? 'copy' : 'answer'} ${valueOf(fact.extractedValue)} ${fact.holdReason === null ? 'clean' : 'held'}${fact.column?.kind === 'printed' ? ` ${fact.column.year}` : ''}`,
  );
  const rows = lineRows(
    facts.map(
      (fact, at): LineFact => ({
        id: String(at),
        fieldName: fact.fieldName,
        status: 'PENDING',
        extractedValue: fact.extractedValue,
        editedValue: null,
        pageNumber: fact.pageNumber,
        holdReason: fact.holdReason,
        valueYear: fact.column?.kind === 'printed' ? fact.column.year : null,
      }),
    ),
  ).map((row) => `${valueOf(row.fact.extractedValue ?? '')} ${(row.fact.holdReason ?? null) === null && row.holdWords === null ? 'clean' : 'held'}`);
  const o = t1LineOutcomes(document, options);
  const outcome = o.read.includes(code) ? 'read' : o.held.includes(code) ? 'held' : o.blank.includes(code) ? 'blank' : 'other';
  const reviewHeld = rows.some((r) => r.endsWith(' held'));
  const listed = T1_CODES.has(code);
  const mismatch = listed && rows.length > 0 && ((outcome === 'read' && reviewHeld) || (outcome === 'held' && !reviewHeld)) ? ' MISMATCH' : '';
  return `outcome ${outcome}${mismatch} stored [${stored.join('; ')}] review [${rows.join('; ')}]`;
};

for (const [codeName, code] of Object.entries(CODES)) {
  for (const [shapeName, shape] of Object.entries(RETURN_SHAPES)) {
    const returnPage = footed('Step 2 Total income', shape === undefined ? [] : [[...words('Some words'), [code, CODE_X], ...shape]], '5010-R E (23) Page 1 of 2');
    for (const [summaryName, onSummary] of Object.entries(OTHER_PRINTS)) {
      for (const [worksheetName, onWorksheet] of Object.entries(OTHER_PRINTS)) {
        for (const second of SECOND_AT_RETURN) {
          const pages = [
            returnPage,
            ...(onSummary === undefined ? [] : [footed('Client summary', [otherLine(code, onSummary)], 'Client summary Page 1 of 1')]),
            ...(onWorksheet === undefined ? [] : [footed('Income worksheet', [otherLine(code, onWorksheet)], 'Income worksheet Page 1 of 1')]),
          ];
          const options = second === SECOND_AT_RETURN[0] ? {} : { second: [{ pageNumber: 1, text: `Some words ${code} ${OTHER_AMOUNT}` }] };
          console.log([codeName, `return: ${shapeName}`, `summary: ${summaryName}`, `worksheet: ${worksheetName}`, second].join(' | '), '=>', ending(documentOf(pages), code, options));
        }
      }
    }
    for (const [yearName, amounts] of Object.entries(YEAR_PAGES)) {
      if (amounts === undefined) continue;
      for (const known of YEAR_KNOWN) {
        const yearPage = [words('Five-year summary'), YEARS.map((year, at): Put => [year, COLUMN_X[at]]), yearRow(code, amounts), BINDING_ROW, words('Five-year summary Page 1 of 1')];
        const options = known === YEAR_KNOWN[0] ? { read: [taxYear] } : known === YEAR_KNOWN[2] ? { read: [{ ...taxYear, holdReason: 'low_confidence' } as CheckedFact] } : {};
        console.log([codeName, `return: ${shapeName}`, `year page: ${yearName}`, known].join(' | '), '=>', ending(documentOf([returnPage, yearPage]), code, options));
      }
    }
  }
}
