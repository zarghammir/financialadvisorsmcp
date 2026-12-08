import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type LineFact, lineRows } from '../../review/line-rows.ts';
import { type CheckedFact } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_NOT_MONEY } from '../t1-line-book.ts';
import { LINE_NOT_READ_HOLD, PAGES_DIFFER, PRIMARY, readFromPagesHold, RETURN_EMPTY, SECOND_ONLY, T1_ROW_HOLDS, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';

// #964: a line with a value read from one place gets no empty held row from a
// place that prints it with nothing after its number. The shapes are L2's, measured on a real
// return and written here as made-up pages: no client's words or amounts.

const CH = 0.007;
type Put = [text: string, x: number];

const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((printed, at) =>
    printed.map(([text, x]) => ({
      text,
      line: `p${pageNumber}-l${at}`,
      boxX: x,
      boxY: 0.03 * (at + 1),
      boxWidth: CH * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
});
const documentOf = (...pages: Put[][][]): DocumentWords =>
  documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;

const footer = (form: string): Put[] => words(`${form} E (24) Page 1 of 2`);
const returnPage = (...rows: Put[][]): Put[][] => [words('Step 2 Total income'), ...rows, footer('5010-R')];
const craForm = (...rows: Put[][]): Put[][] => [words('Some schedule'), ...rows, footer('5000-S7')];
const summary = (...rows: Put[][]): Put[][] => [words('Client summary'), ...rows, words('Client summary Page 1 of 1')];
const worksheet = (...rows: Put[][]): Put[][] => [words('Income worksheet'), ...rows, words('Income worksheet Page 1 of 1')];

const CODE = '43500';
const FIELD = 't1.line_43500_total_payable';
const CODE_X = 0.7;
const ROW_NUMBER: Put = ['142', 0.93];
const EQUALS: Put = ['=', 0.75];
const LONE_MINUS: Put = ['-', 0.799];
// what the return prints on the line, after two label words
const onReturn = (...after: Put[]): Put[] => [...words('Some words'), [CODE, CODE_X], ...after];
const EMPTY_SHAPES: Record<string, Put[]> = {
  'an equals sign and the row number': onReturn(EQUALS, ROW_NUMBER),
  'a lone minus and the row number': onReturn(LONE_MINUS, ROW_NUMBER),
  'the row number alone': onReturn(ROW_NUMBER),
  'nothing after the number': onReturn(),
};
const valued = (amount: string, x = 0.5): Put[] => [...words('Total payable'), [CODE, x], [amount, x + 0.2]];

const AMOUNT = '1,234.56';
const AMOUNT_VALUE = '1234.56';
const OTHER = '1,243.56';
const OTHER_VALUE = '1243.56';
const NIL = '0.00';

type Stored = [fieldName: string, value: string, page: number, hold: string | null];
const facts = (document: DocumentWords, options: Parameters<typeof t1RowFacts>[1] = {}): Stored[] =>
  t1RowFacts(document, options).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);
// what Review shows: one entry a row, with the pane's own hold
const review = (document: DocumentWords) =>
  lineRows(
    t1RowFacts(document).facts.map(
      (fact, at): LineFact => ({
        id: String(at),
        fieldName: fact.fieldName,
        status: 'PENDING',
        extractedValue: fact.extractedValue,
        editedValue: null,
        pageNumber: fact.pageNumber,
        holdReason: fact.holdReason,
      }),
    ),
  ).map((row) => [row.fact.fieldName, row.fact.extractedValue, row.fact.holdReason ?? null, row.holdWords]);

describe('no empty held row beside a value already read (#964)', () => {
  for (const [name, printed] of Object.entries(EMPTY_SHAPES)) {
    it(`takes the summary’s amount when the return prints the line with ${name}`, () => {
      const document = documentOf(returnPage(printed), summary(valued(AMOUNT)));
      assert.deepEqual(facts(document), [[FIELD, AMOUNT_VALUE, 2, null]]);
      assert.deepEqual(review(document), [[FIELD, AMOUNT_VALUE, null, null]]);
      const outcomes = t1LineOutcomes(document);
      assert.deepEqual([outcomes.read, outcomes.held, outcomes.blank], [[CODE], [], []]);
      assert.deepEqual(outcomes.answeredBy, [{ code: CODE, page: 2, on: 'summary' }]);
    });

    it(`takes a printed nil the same way (${name})`, () => {
      const document = documentOf(returnPage(printed), summary(valued(NIL)));
      assert.deepEqual(facts(document), [[FIELD, NIL, 2, null]]);
      assert.deepEqual(review(document), [[FIELD, NIL, null, null]]);
    });

    it(`leaves the line blank with no other page (${name})`, () => {
      const document = documentOf(returnPage(printed));
      assert.deepEqual(facts(document), []);
      assert.deepEqual(t1LineOutcomes(document).blank, [CODE]);
    });
  }

  it('stores one amount once when two pages give it, and holds two that differ', () => {
    const same = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)), worksheet(valued(AMOUNT)));
    assert.deepEqual(facts(same), [[FIELD, AMOUNT_VALUE, 2, null]]);
    const differ = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)), worksheet(valued(OTHER)));
    assert.deepEqual(facts(differ), [
      [FIELD, AMOUNT_VALUE, 2, T1_ROW_HOLDS[PAGES_DIFFER]],
      [FIELD, OTHER_VALUE, 3, T1_ROW_HOLDS[PAGES_DIFFER]],
    ]);
    assert.deepEqual(t1LineOutcomes(differ).held, [CODE]);
  });

  // CR-1 on #985: read two ways is held, stored, not only warned on screen
  it('lets a CRA form answer before a software page, and stores the line held when the software page differs', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(OTHER)), craForm(valued(AMOUNT)));
    assert.deepEqual(facts(document), [
      [`${FIELD}.on_summary`, OTHER_VALUE, 2, T1_ROW_HOLDS[PAGES_DIFFER]],
      [FIELD, AMOUNT_VALUE, 3, T1_ROW_HOLDS[PAGES_DIFFER]],
    ]);
    const rows = review(document);
    assert.equal(rows.length, 1);
    assert.match(String(rows[0][3]), /show different amounts/);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.read, outcomes.held], [[], [CODE]]);
  });

  it('lets a CRA form answer clean when the software page gives the same amount', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)), craForm(valued(AMOUNT)));
    assert.deepEqual(facts(document), [
      [`${FIELD}.on_summary`, AMOUNT_VALUE, 2, null],
      [FIELD, AMOUNT_VALUE, 3, null],
    ]);
    assert.deepEqual(t1LineOutcomes(document).read, [CODE]);
  });

  // #1190: the return's row takes the one other page's amount, held as read from there only
  it('keeps the return as the answer, held, when a number is printed there that no rule read', () => {
    const unread = onReturn(['1,2E4.56', 0.85]);
    const document = documentOf(returnPage(unread), summary(valued(AMOUNT)));
    assert.deepEqual(facts(document), [
      [`${FIELD}.on_summary`, AMOUNT_VALUE, 2, null],
      [FIELD, AMOUNT_VALUE, 1, readFromPagesHold([2])],
    ]);
    assert.deepEqual(t1LineOutcomes(document).held, [CODE]);
  });

  it('keeps the return as the answer when only one of its two pages prints nothing after the number', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), returnPage(onReturn(['1,2E4.56', 0.85])), summary(valued(AMOUNT)));
    assert.deepEqual(facts(document), [
      [`${FIELD}.on_summary`, AMOUNT_VALUE, 3, null],
      [FIELD, '', 1, T1_ROW_HOLDS[RETURN_EMPTY]],
      [FIELD, '', 2, LINE_NOT_READ_HOLD],
    ]);
  });

  it('keeps the return as the answer, held, when the second reading shows an amount there', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)));
    const second = [{ pageNumber: 1, text: `Some words ${CODE} ${OTHER}` }];
    assert.deepEqual(facts(document, { second }), [
      [`${FIELD}.on_summary`, AMOUNT_VALUE, 2, null],
      [FIELD, OTHER_VALUE, 1, T1_ROW_HOLDS[SECOND_ONLY]],
    ]);
  });

  it('keeps the return as the answer, held, when the second reading shows a nil there', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)));
    const second = [{ pageNumber: 1, text: `Some words ${CODE} ${NIL}` }];
    assert.deepEqual(facts(document, { second }), [
      [`${FIELD}.on_summary`, AMOUNT_VALUE, 2, null],
      [FIELD, NIL, 1, T1_ROW_HOLDS[SECOND_ONLY]],
    ]);
  });

  it('holds a number no rule read on a third page in its own row, beside the answer', () => {
    const document = documentOf(returnPage(onReturn(EQUALS, ROW_NUMBER)), summary(valued(AMOUNT)), worksheet([...words('Total payable'), [CODE, 0.5], ['1,2E4.56', 0.7]]));
    assert.deepEqual(facts(document), [
      [FIELD, AMOUNT_VALUE, 2, null],
      [`${FIELD}.on_worksheet`, '', 3, LINE_NOT_READ_HOLD],
    ]);
    // #1190: an empty copy is no different amount; its own stored words hold the line
    const rows = review(document);
    assert.equal(rows.length, 1);
    assert.equal(rows[0][3], null);
    // CR-1 on #985: the counts say held, as Review does
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.read, outcomes.held], [[], [CODE]]);
  });
});

describe('lines the rule leaves alone (#964)', () => {
  const OFF_LIST = '99999';
  const TEXT_LINE = [...T1_NOT_MONEY.keys()].sort()[0];
  for (const [name, code] of Object.entries({ 'a number on no list': OFF_LIST, 'a line that holds no money': TEXT_LINE })) {
    it(`keeps ${name} as a value beside the return’s line, never its answer`, () => {
      const document = documentOf(returnPage([...words('Some words'), [code, CODE_X], EQUALS, ROW_NUMBER]), summary([...words('Total payable'), [code, 0.5], [AMOUNT, 0.7]]));
      const stored = t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes(code));
      assert.equal(stored.length > 0, true);
      assert.deepEqual(stored.filter((fact) => fact.extractedValue !== '').map((fact) => fact.fieldName.endsWith('.on_summary')), [true]);
    });
  }
});

// A software page with a column a year: only this year's column answers this year's line.
const YEARS = ['2025', '2024', '2023', '2022', '2021'];
const COLUMN_X = [
  0.373,
  0.502,
  0.631,
  0.759,
  0.888,
];
const YEAR_CODE_X = 0.284;
const yearHeader: Put[] = YEARS.map((year, at) => [year, COLUMN_X[at]]);
// one amount under each named year; an amount ends where its column's heading ends
const yearRow = (code: string, amounts: Record<string, string>): Put[] => [
  ...words('Some federal tax'),
  [code, YEAR_CODE_X],
  ...Object.entries(amounts).map(([year, amount]): Put => [amount, COLUMN_X[YEARS.indexOf(year)] + CH * (year.length - [...amount].length)]),
];
const OTHER_CODE = '42000';
const fiveYears = (...rows: Put[][]): Put[][] => [words('Five-year summary'), yearHeader, ...rows, words('Five-year summary Page 1 of 1')];
const taxYear = (year: string, holdReason: string | null = null): CheckedFact =>
  ({ fieldName: 't1.tax_year', extractedValue: year, pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null, holdReason }) as CheckedFact;
// a second line with two years filled binds the page's columns to its headings
const BINDING = yearRow(OTHER_CODE, { '2024': '7,129.00', '2023': '6,705.00' });

describe('a year column answers only its own year’s line (#964)', () => {
  const emptyReturn = returnPage(onReturn(EQUALS, ROW_NUMBER));
  // this year's rows of the line: the other years' are stored under their own years
  const answers = (document: DocumentWords, year: string | undefined): Stored[] =>
    t1RowFacts(document, year === undefined ? {} : { read: [taxYear(year)] })
      .lines.filter((one) => one.code === CODE && one.kind === PRIMARY)
      .map(({ fact }) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);

  it('takes this year’s column and never another year’s', () => {
    const document = documentOf(emptyReturn, fiveYears(yearRow(CODE, { '2024': OTHER, '2023': AMOUNT }), BINDING));
    assert.deepEqual(answers(document, '2023'), [[FIELD, AMOUNT_VALUE, 2, null]]);
    assert.deepEqual(answers(document, '2024'), [[FIELD, OTHER_VALUE, 2, null]]);
  });

  it('leaves the line blank when only other years’ columns print an amount', () => {
    const document = documentOf(emptyReturn, fiveYears(yearRow(CODE, { '2024': OTHER, '2022': AMOUNT }), BINDING));
    assert.deepEqual(answers(document, '2023'), []);
    assert.deepEqual(t1LineOutcomes(document, { read: [taxYear('2023')] }).blank.includes(CODE), true);
  });

  // CR-1 on #985: a held year can't pick the column that becomes a clean answer
  it('holds the line as before when the return’s year is held, whichever year it reads', () => {
    const document = documentOf(emptyReturn, fiveYears(yearRow(CODE, { '2024': OTHER, '2023': AMOUNT }), BINDING));
    for (const year of ['2023', '2024']) {
      const read = [taxYear(year, 'Two years were read.')];
      const stored = t1RowFacts(document, { read }).lines.filter((one) => one.code === CODE && one.kind === PRIMARY).map(({ fact }) => [fact.extractedValue, fact.pageNumber, fact.holdReason]);
      assert.deepEqual(stored, [['', 1, T1_ROW_HOLDS[RETURN_EMPTY]]], year);
      assert.deepEqual(t1LineOutcomes(document, { read }).held.includes(CODE), true, year);
    }
  });

  it('holds the line as before when the return’s year isn’t known', () => {
    const document = documentOf(emptyReturn, fiveYears(yearRow(CODE, { '2025': AMOUNT, '2024': OTHER }), BINDING));
    assert.deepEqual(answers(document, undefined), [[FIELD, '', 1, T1_ROW_HOLDS[RETURN_EMPTY]]]);
  });
});
