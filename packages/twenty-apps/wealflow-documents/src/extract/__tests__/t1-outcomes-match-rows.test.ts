import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DocumentWords, documentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { T1_NOT_MONEY } from '../t1-line-book.ts';
import { type CheckedFact } from '../check-facts.ts';
import { t1BlankPlaces, t1LineOutcomes, t1RowFacts, t1RuleOutcomes } from '../t1-rows.ts';
import { blankLineCount, coverageSummary, linesToCheck } from '../../review/coverage-words.ts';
import { paneRows } from '../../review/line-rows.ts';

// #1007 (CR-1's P2 on #1006): since #1001 a line off the CRA list ends as a held row or a blank
// row in Review's values list, but Review's coverage line counted the list's own lines only. Now
// the line outcomes name the off-list ones too, and every row is counted exactly once. The layout
// is #969's measured one; the words and amounts are made up.
const THOUSANDTHS = 1000;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
const CODE_X = 50;
const CODE_WIDTH = 37;
const CELL_X = 152;
const DESCRIPTION_X = 234;
const CHARACTER = 7;
type Put = [text: string, x: number, width: number];
const sentence = (text: string, x: number): Put[] => {
  let next = x;
  return text.split(' ').map((word) => {
    const put: Put = [word, next, CHARACTER * [...word].length];
    next += CHARACTER * ([...word].length + 1);
    return put;
  });
};
const listLine = (code: string, description: string, cell = ''): Put[] => [
  [code, CODE_X, CODE_WIDTH],
  ...(cell === '' ? [] : sentence(cell, CELL_X)),
  ...(description === '' ? [] : sentence(description, DESCRIPTION_X)),
];
const documentOf = (...pages: Put[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x, width]) => ({
          text,
          line: `p${page + 1}-l${at}`,
          boxX: x / THOUSANDTHS,
          boxY: LINE_STEP * (at + 1),
          boxWidth: width / THOUSANDTHS,
          boxHeight: LINE_HEIGHT,
          confidence: null,
        })),
      ),
      text: '',
      blocks: [],
      flags: [],
    })),
  ) as DocumentWords;

const [READ, BLANK, HELD] = [...T1_CODES].filter((code) => code !== '10100').sort();
const LIST_TITLE = sentence('Other information', CODE_X);
const RETURN_TITLE = sentence('2025 Income Tax and Benefit Return', CODE_X);
// every shape a line ends in on a list page: the list's own lines, then lines off the list
const LINES: Put[][] = [
  listLine(READ, 'Total paid', '1,200.00'),
  listLine(BLANK, 'Total paid'),
  listLine(HELD, 'Total paid', '1.234.56'),
  listLine('99901', 'Total paid', '2,400.00'),
  listLine('99902', 'Credits carried forward'),
  listLine('99903', 'Total paid for 2024'),
  listLine('99904', 'Total paid', '3.456.78'),
  listLine('99905', 'Total paid'),
  listLine('99906', ''),
];
// the page text prints digits after one quiet off-list line (#1002's B1)
const SECOND = [{ pageNumber: 1, text: ['Other information', '99905 Total paid 1234'].join('\n') }];
const DOCUMENTS: Array<[label: string, document: DocumentWords, second?: typeof SECOND]> = [
  ['a list page alone', documentOf([LIST_TITLE, ...LINES])],
  ['a list page with its page text', documentOf([LIST_TITLE, ...LINES]), SECOND],
  ['a list page after a return page', documentOf([RETURN_TITLE, listLine('10100', 'Employment income', '61,300.00')], [LIST_TITLE, ...LINES])],
  ['an off-list line printed on two pages', documentOf([LIST_TITLE, ...LINES], [LIST_TITLE, listLine('99902', 'Credits carried forward'), listLine('99901', 'Total paid', '2,400.00')])],
];
const lineCode = (fieldName: string): string => /\.line_(\d{5})/.exec(fieldName)?.[1] ?? '';
const sorted = (codes: Iterable<string>): string[] => [...new Set(codes)].sort();

describe('every line row in Review is counted exactly once (#1007)', () => {
  for (const [label, document, second] of DOCUMENTS) {
    it(`the held rows are the lines to check, and the blank rows the blank lines: ${label}`, () => {
      const outcome = t1LineOutcomes(document, { second });
      const facts = t1RowFacts(document, { second }).facts.filter((fact) => lineCode(fact.fieldName) !== '');
      const blanks = t1BlankPlaces(document, { second });
      assert.deepEqual(sorted(facts.filter((fact) => fact.holdReason !== null).map((fact) => lineCode(fact.fieldName))), sorted(linesToCheck(outcome)));
      assert.deepEqual(sorted(facts.filter((fact) => fact.holdReason === null).map((fact) => lineCode(fact.fieldName))), sorted(outcome.read));
      assert.deepEqual(sorted(blanks.map((place) => place.code)), sorted([...outcome.blank, ...outcome.offListBlank]));
      assert.equal(blankLineCount(outcome), blanks.length);
    });

    it(`no line is in two counts, and every off-list line is in one: ${label}`, () => {
      const outcome = t1LineOutcomes(document, { second });
      const all = [...outcome.read, ...outcome.blank, ...outcome.held, ...outcome.offListHeld, ...outcome.offListBlank];
      assert.equal(new Set(all).size, all.length);
      assert.equal(outcome.offListHeld.length + outcome.offListBlank.length, outcome.offList);
    });
  }

  it('says the off-list held lines in the review count', () => {
    const outcome = t1LineOutcomes(DOCUMENTS[1][1], { second: DOCUMENTS[1][2] });
    assert.deepEqual(outcome.offListHeld, ['99901', '99903', '99904', '99905']);
    assert.deepEqual(outcome.offListBlank, ['99902', '99906']);
    assert.match(coverageSummary(0, outcome), new RegExp(` · ${outcome.held.length + 4} tax lines need review$`));
    assert.equal(outcome.held.includes(HELD), true);
  });
});

// #1009 (product ruling on CR-1's P1): a listed line whose row Review shows held counts held, and one
// whose row is clean counts read. Review's own pane rows decide. The pages are CR-1's probe's
// (scripts/probe-empty-beside-value.ts) for a money line: the return printing the line nine ways,
// beside a summary and a worksheet, or beside a page with a column a year. Made-up words and amounts.
const PAGE_CHARACTER = 0.007;
const PAGE_LINE_STEP = 0.03;
const PAGE_WORD_STEP = 0.06;
type PagePut = [text: string, x: number];
const pageWords = (text: string, x = 0.05): PagePut[] => text.split(' ').map((word, at) => [word, x + at * PAGE_WORD_STEP]);
const pagesOf = (pages: PagePut[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x]) => ({ text, line: `p${page + 1}-l${at}`, boxX: x, boxY: PAGE_LINE_STEP * (at + 1), boxWidth: PAGE_CHARACTER * [...text].length, boxHeight: LINE_HEIGHT, confidence: null })),
      ),
    })),
  ) as DocumentWords;
const [MONEY, BINDING] = [...T1_CODES].sort().filter((code) => !T1_NOT_MONEY.has(code));
const [AMOUNT, OTHER_AMOUNT, NIL, UNREAD, ROW_NUMBER] = ['1,234.56', '1,243.56', '0.00', '1,2E4.56', '142'];
const ON_RETURN: Record<string, PagePut[] | undefined> = {
  'not printed': undefined,
  nothing: [],
  equals: [['=', 0.75]],
  'equals, row number': [['=', 0.75], [ROW_NUMBER, 0.93]],
  'lone minus, row number': [['-', 0.799], [ROW_NUMBER, 0.93]],
  'row number': [[ROW_NUMBER, 0.93]],
  'unread number': [[UNREAD, 0.85]],
  amount: [[AMOUNT, 0.85]],
  nil: [[NIL, 0.85]],
};
const ELSEWHERE: Record<string, string | undefined> = { none: undefined, amount: AMOUNT, 'other amount': OTHER_AMOUNT, nil: NIL, 'unread number': UNREAD };
const footed = (title: string, rows: PagePut[][], footer: string): PagePut[][] => [pageWords(title), ...rows, pageWords(footer)];
const returnPageOf = (onReturn: PagePut[] | undefined): PagePut[][] =>
  footed('Step 2 Total income', onReturn === undefined ? [] : [[...pageWords('Some words'), [MONEY, 0.7], ...onReturn]], '5010-R E (23) Page 1 of 2');
const elsewhere = (title: string, printed: string | undefined): PagePut[][][] =>
  printed === undefined ? [] : [footed(title, [[...pageWords('Total of it'), [MONEY, 0.5], [printed, 0.7]]], `${title} Page 1 of 1`)];
const YEARS = ['2025', '2024', '2023', '2022', '2021'];
const COLUMN_X = [0.373, 0.502, 0.631, 0.759, 0.888];
const yearRow = (code: string, amounts: Record<string, string>): PagePut[] => [
  ...pageWords('Some federal tax'),
  [code, 0.284],
  ...Object.entries(amounts).map(([year, amount]): PagePut => [amount, COLUMN_X[YEARS.indexOf(year)] + PAGE_CHARACTER * (year.length - [...amount].length)]),
];
const YEAR_PAGES: Record<string, Record<string, string>> = { 'this year and last': { '2024': OTHER_AMOUNT, '2023': AMOUNT }, 'other years only': { '2024': OTHER_AMOUNT, '2022': AMOUNT } };
type RowOptions = NonNullable<Parameters<typeof t1RowFacts>[1]>;
const TAX_YEAR = { fieldName: 't1.tax_year', extractedValue: '2023', pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null, holdReason: null } as CheckedFact;
const YEAR_READ: Record<string, RowOptions> = { 'year known': { read: [TAX_YEAR] }, 'year not known': {}, 'year held': { read: [{ ...TAX_YEAR, holdReason: 'low_confidence' }] } };
type Shape = { label: string; document: DocumentWords; options: RowOptions };
const SHAPES: Shape[] = Object.entries(ON_RETURN).flatMap(([returnName, onReturn]) => [
  ...Object.entries(ELSEWHERE).flatMap(([summaryName, onSummary]) =>
    Object.entries(ELSEWHERE).flatMap(([worksheetName, onWorksheet]) =>
      [{}, { second: [{ pageNumber: 1, text: `Some words ${MONEY} ${OTHER_AMOUNT}` }] }].map((options) => ({
        label: `return ${returnName}, summary ${summaryName}, worksheet ${worksheetName}${options.second === undefined ? '' : ', second reading'}`,
        document: pagesOf([returnPageOf(onReturn), ...elsewhere('Client summary', onSummary), ...elsewhere('Income worksheet', onWorksheet)]),
        options,
      })),
    ),
  ),
  ...Object.entries(YEAR_PAGES).flatMap(([yearName, amounts]) =>
    Object.entries(YEAR_READ).map(([readName, options]) => ({
      label: `return ${returnName}, year page ${yearName}, ${readName}`,
      document: pagesOf([
        returnPageOf(onReturn),
        [pageWords('Five-year summary'), YEARS.map((year, at): PagePut => [year, COLUMN_X[at]]), yearRow(MONEY, amounts), yearRow(BINDING, { '2024': '7,129.00', '2023': '6,705.00' }), pageWords('Five-year summary Page 1 of 1')],
      ]),
      options,
    })),
  ),
]);
const reviewRows = ({ document, options }: Shape) =>
  paneRows(
    t1RowFacts(document, options).facts.map((fact, at) => ({
      id: String(at),
      fieldName: fact.fieldName,
      status: 'PENDING',
      extractedValue: fact.extractedValue,
      editedValue: null,
      pageNumber: fact.pageNumber,
      holdReason: fact.holdReason,
      valueYear: fact.column?.kind === 'printed' ? fact.column.year : null,
    })),
  ).listed.filter((row) => lineCode(row.fieldName) === MONEY);
const heldInReview = (shape: Shape): boolean => reviewRows(shape).some((row) => (row.holdReason ?? '').trim() !== '');

describe('a listed line counts as its row in Review shows (#1009)', () => {
  // A clean row can still count blank (a year page whose year isn't known), so this checks the two
  // ways a count can disagree with Review, as CR-1's probe does.
  it('never counts read a line whose row Review holds, nor held a line whose rows are clean', () => {
    const shown = SHAPES.filter((shape) => reviewRows(shape).length > 0);
    assert.ok(shown.length > 300);
    for (const shape of shown) {
      const outcome = t1LineOutcomes(shape.document, shape.options);
      if (outcome.read.includes(MONEY)) assert.equal(heldInReview(shape), false, shape.label);
      if (outcome.held.includes(MONEY)) assert.equal(heldInReview(shape), true, shape.label);
    }
  });

  // CR-1's 56 on main: the return answers and a copy differs, is nil or is unread; or the return
  // doesn't print it and two pages of one rank give an amount and an unread number. The rules' own
  // endings, which the sum check reads, still count them read; only the count moves.
  it('moves exactly CR-1’s 56 shapes from read to held, and the sum check’s reading is as before', () => {
    const moved = SHAPES.filter((shape) => t1RuleOutcomes(shape.document, shape.options).read.includes(MONEY) && heldInReview(shape));
    assert.equal(moved.length, 56);
    for (const shape of moved) assert.equal(t1LineOutcomes(shape.document, shape.options).held.includes(MONEY), true, shape.label);
    assert.ok(moved.some((shape) => shape.label.startsWith('return amount')));
    assert.ok(moved.some((shape) => shape.label.startsWith('return nil')));
    assert.ok(moved.some((shape) => shape.label.startsWith('return not printed')));
  });
});
