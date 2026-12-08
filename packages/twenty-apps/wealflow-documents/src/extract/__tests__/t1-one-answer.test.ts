import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import {
  PAGES_DIFFER,
  RETURN_EMPTY,
  SEVERAL_AMOUNTS,
  T1_ROW_HOLDS,
  t1LineOutcomes,
  t1PageForms,
  t1RowFacts,
} from '../t1-rows.ts';

// #818 item 3: each line of the T1 has one answer, the value the return's own
// pages print. The CRA prints its form number first on each page's last line ("5010-R E (24) Page
// 3 of 8"): the return's own pages are form 50NN-R in every province's package. Another CRA form
// prints its own number there; tax software's worksheets and summaries print none. Made-up words
// and amounts only.

const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
type Put = [text: string, x: number];

const rightAt = (text: string): Put => [text, AMOUNT_RIGHT - CH * [...text].length];
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
// a row: two label words, the code, the amount (or none: the line printed blank)
const line = (code: string, amount?: string): Put[] => [
  ...words('Some words'),
  [code, CODE_X],
  ...(amount === undefined ? [] : [rightAt(amount)]),
];
const footer = (form: string): Put[] => words(`${form} E (24) Page 1 of 2`);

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

const returnPage = (...rows: Put[][]): Put[][] => [words('Step 2 Total income'), ...rows, footer('5010-R')];
const worksheet = (...rows: Put[][]): Put[][] => [words('Income worksheet'), ...rows, words('Income worksheet Page 1 of 1')];
const facts = (document: DocumentWords) =>
  t1RowFacts(document).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);

// one made-up code or amount a line: the SIN scan joins a line's digits
const TOTAL = '15000';
const BUSINESS = '13500';
const TOTAL_FIELD = 't1.line_15000_total_income';
const BUSINESS_FIELD = 't1.line_13500_business_income_net';
const ON_RETURN = '53,380.00';
const ON_RETURN_VALUE = '53380.00';
const OTHER_RETURN = '53,830.00';
const OTHER_RETURN_VALUE = '53830.00';
const ON_WORKSHEET = '50,000.00';
const ON_WORKSHEET_VALUE = '50000.00';
const FIRST = '49,000.00';
const FIRST_VALUE = '49000.00';
const BUSINESS_WORKSHEET = '4,000.00';
const BUSINESS_WORKSHEET_VALUE = '4000.00';
const BUSINESS_FORM = '4,100.00';
const BUSINESS_FORM_VALUE = '4100.00';

describe('which form a page is, from its own printed footer or title', () => {
  it('knows the return’s own pages, another CRA form, and software pages', () => {
    const document = documentOf(
      returnPage(line(TOTAL, ON_RETURN)),
      [words('Form BC428'), footer('5010-C')],
      [words('Statement of business activities'), footer('T2125')],
      [words('Schedule 7'), footer('5000-S7')],
      worksheet(),
      [words('T1 summary'), words('T1 summary')],
      [words('Some page'), words('Some page')],
    );
    assert.deepEqual(
      [...t1PageForms(document)].map(([page, form]) => [page, form.rank, form.name]),
      [
        [1, 1, 'return'],
        [2, 2, '5010_c'],
        [3, 2, 't2125'],
        [4, 2, '5000_s7'],
        [5, 3, 'worksheet'],
        [6, 3, 'summary'],
        [7, 3, 'other_page'],
      ],
    );
  });

  it('takes a form number only where the CRA prints it: first on one of the page’s last lines', () => {
    const document = documentOf(
      // a guide named in a sentence on the last line
      [words('Some words'), words('For more see guide T4040.')],
      // a form number in the page's title, not its footer
      [footer('5010-R'), words('Some words'), words('Some words'), words('Some words')],
    );
    assert.deepEqual([...t1PageForms(document).values()].map((form) => form.name), ['other_page', 'other_page']);
  });

  // CR-1's notes (#835): the rule's edges, each with a control that fails it
  it('reads the footer above one mark line, and only a whole form number', () => {
    const document = documentOf(
      // a mark printed under the footer
      [words('Step 2 Total income'), footer('5010-R'), words('Mark')],
      // a longer number that starts like the return's is another form
      [words('Some words'), footer('5010-RC')],
    );
    assert.deepEqual(
      [...t1PageForms(document).values()].map((form) => [form.rank, form.name]),
      [
        [1, 'return'],
        [2, '5010_rc'],
      ],
    );
  });

  // CR-1: of the two footer lines the page's last is read first: the form number the CRA prints
  // last on the page names it, whatever another form's number prints just above it
  it('reads the page’s last line first when both footer lines start with a form number', () => {
    const document = documentOf(
      [words('Step 2 Total income'), words('T2125 attached'), footer('5010-R')],
      [words('Step 2 Total income'), footer('5010-R'), words('T2125 attached')],
    );
    assert.deepEqual(
      [...t1PageForms(document).values()].map((form) => [form.rank, form.name]),
      [
        [1, 'return'],
        [2, 't2125'],
      ],
    );
  });
});

describe('one answer per line (#818)', () => {
  it('answers a line from the return’s own page; another page’s value is kept beside it, named by its form', () => {
    const document = documentOf(worksheet(line(TOTAL, ON_WORKSHEET)), returnPage(line(TOTAL, ON_RETURN)));
    assert.deepEqual(facts(document), [
      [`${TOTAL_FIELD}.on_worksheet`, ON_WORKSHEET_VALUE, 1, null],
      [TOTAL_FIELD, ON_RETURN_VALUE, 2, null],
    ]);
    // the compare and Review's "line X" read the answer alone
    assert.deepEqual(
      t1RowFacts(document).lines.map((one) => [one.code, one.fact.pageNumber]),
      [[TOTAL, 2]],
    );
    const outcomes = t1LineOutcomes(document);
    // #1009 (product ruling): Review shows this row held ("pages show different amounts"), so the line
    // counts held, not read. The stored facts above are unchanged; only the count moves.
    assert.deepEqual(outcomes.read, []);
    assert.deepEqual(outcomes.held, [TOTAL]);
    assert.deepEqual(outcomes.answeredBy, [{ code: TOTAL, page: 2, on: 'return' }]);
  });

  it('holds the line when two of the return’s own pages print it with different amounts', () => {
    const document = documentOf(returnPage(line(TOTAL, ON_RETURN)), returnPage(line(TOTAL, OTHER_RETURN)));
    assert.deepEqual(facts(document), [
      [TOTAL_FIELD, ON_RETURN_VALUE, 1, T1_ROW_HOLDS[PAGES_DIFFER]],
      [TOTAL_FIELD, OTHER_RETURN_VALUE, 2, T1_ROW_HOLDS[PAGES_DIFFER]],
    ]);
    assert.deepEqual(t1LineOutcomes(document).held, [TOTAL]);
  });

  it('stores a line the return prints twice with one amount once', () => {
    const document = documentOf(returnPage(line(TOTAL, ON_RETURN)), returnPage(line(TOTAL, ON_RETURN)));
    assert.deepEqual(facts(document), [[TOTAL_FIELD, ON_RETURN_VALUE, 1, null]]);
    assert.deepEqual(t1LineOutcomes(document).read, [TOTAL]);
  });

  // #964 changes #818 here: the return's empty box beside another page's amount
  // is no held row. That page answers the line; t1-empty-beside-value.test.ts has the edges.
  it('answers a line the return prints empty from the page that prints an amount for it', () => {
    const document = documentOf(worksheet(line(TOTAL, ON_WORKSHEET)), returnPage(line(TOTAL)));
    assert.deepEqual(facts(document), [[TOTAL_FIELD, ON_WORKSHEET_VALUE, 1, null]]);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual(outcomes.read, [TOTAL]);
    assert.deepEqual(outcomes.answeredBy, [{ code: TOTAL, page: 1, on: 'worksheet' }]);
    // CR-2's G3 on #876: the same when the return's line number has the form's minus glued on
    const minus = documentOf(worksheet(line(TOTAL, ON_WORKSHEET)), returnPage(line(`${TOTAL}-`)));
    assert.deepEqual(facts(minus), facts(document));
    assert.deepEqual(t1LineOutcomes(minus).read, [TOTAL]);
    // the other page prints nil: nil is the line's answer
    const nil = documentOf(worksheet(line(TOTAL, '0.00')), returnPage(line(TOTAL)));
    assert.deepEqual(facts(nil), [[TOTAL_FIELD, '0.00', 1, null]]);
    assert.deepEqual(t1LineOutcomes(nil).read, [TOTAL]);
  });

  // L2, measured: a two-year summary's amount can be in the second reading only. Another page's
  // reading never answers the line; beside the return's empty box it holds it, as a row would.
  it('holds a line the return prints empty while only the second reading shows another page’s amount', () => {
    // the worksheet's words don't have the line: only its second reading shows an amount
    const document = documentOf(worksheet(), returnPage(line(TOTAL)));
    const second = [
      { pageNumber: 1, text: `Some words ${TOTAL} ${ON_WORKSHEET}` },
      { pageNumber: 2, text: `Some words ${TOTAL}` },
    ];
    assert.deepEqual(
      t1RowFacts(document, { second }).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [[TOTAL_FIELD, '', 2, T1_ROW_HOLDS[RETURN_EMPTY]]],
    );
    assert.deepEqual(t1LineOutcomes(document, { second }).held, [TOTAL]);
    // control: the other page's reading shows nil: the empty box agrees, the line is blank
    const nil = [{ pageNumber: 1, text: `Some words ${TOTAL} 0.00` }, second[1]];
    assert.deepEqual(t1RowFacts(document, { second: nil }).facts, []);
    assert.deepEqual(t1LineOutcomes(document, { second: nil }).blank, [TOTAL]);
  });

  it('counts the second reading’s amount only on the pages that answer the line', () => {
    // the return prints the line: another page's reading of a different amount changes nothing
    const document = documentOf(worksheet(), returnPage(line(TOTAL, ON_RETURN)));
    const second = [{ pageNumber: 1, text: `Some words ${TOTAL} ${ON_WORKSHEET}` }];
    assert.deepEqual(t1LineOutcomes(document, { second }).read, [TOTAL]);
    // control: the second reading shows an amount on the return's own page, the box empty: held
    const empty = documentOf(worksheet(), returnPage(line(TOTAL)));
    const onReturn = [{ pageNumber: 2, text: `Some words ${TOTAL} ${ON_RETURN}` }];
    assert.deepEqual(t1LineOutcomes(empty, { second: onReturn }).held, [TOTAL]);
  });

  it('keeps a hold either copy of one amount carries, on the return’s own pages', () => {
    const document = documentOf(
      // the first of several amounts is the one kept: the same as the other page's
      returnPage([...line(TOTAL, ON_RETURN), [FIRST, 0.84]]),
      returnPage(line(TOTAL, FIRST)),
    );
    assert.deepEqual(facts(document).map(([, value, , hold]) => [value, hold]), [[FIRST_VALUE, T1_ROW_HOLDS[SEVERAL_AMOUNTS]]]);
    assert.deepEqual(t1LineOutcomes(document).held, [TOTAL]);
    // the held copy second: its hold is kept the same
    const later = documentOf(returnPage(line(TOTAL, FIRST)), returnPage([...line(TOTAL, ON_RETURN), [FIRST, 0.84]]));
    assert.deepEqual(facts(later).map(([, value, , hold]) => [value, hold]), [[FIRST_VALUE, T1_ROW_HOLDS[SEVERAL_AMOUNTS]]]);
  });

  it('answers a line the return doesn’t print from another CRA form before a software page', () => {
    const document = documentOf(
      returnPage(line(TOTAL, ON_RETURN)),
      worksheet(line(BUSINESS, BUSINESS_WORKSHEET)),
      [words('Statement of business activities'), line(BUSINESS, BUSINESS_FORM), footer('T2125')],
    );
    assert.deepEqual(facts(document), [
      [TOTAL_FIELD, ON_RETURN_VALUE, 1, null],
      [`${BUSINESS_FIELD}.on_worksheet`, BUSINESS_WORKSHEET_VALUE, 2, null],
      [BUSINESS_FIELD, BUSINESS_FORM_VALUE, 3, null],
    ]);
    assert.deepEqual(
      t1LineOutcomes(document).answeredBy,
      [
        { code: BUSINESS, page: 3, on: 't2125' },
        { code: TOTAL, page: 1, on: 'return' },
      ],
    );
  });

  it('keeps a page’s value held or clean by its own reading, never held for being another page’s', () => {
    const document = documentOf(
      worksheet([...line(TOTAL, ON_WORKSHEET), [FIRST, 0.84]]),
      returnPage(line(TOTAL, ON_RETURN)),
    );
    const [kept] = facts(document);
    assert.equal(kept[0], `${TOTAL_FIELD}.on_worksheet`);
    assert.equal(kept[3], T1_ROW_HOLDS[SEVERAL_AMOUNTS]);
    // the answer is the return's and stays clean. #1009 (product ruling): Review shows the row held
    // through the held worksheet copy under it, so the line counts held, not read.
    assert.deepEqual(t1LineOutcomes(document).read, []);
    assert.deepEqual(t1LineOutcomes(document).held, [TOTAL]);
  });

  it('changes nothing in a file with none of the return’s own pages', () => {
    const document = documentOf(worksheet(line(TOTAL, ON_WORKSHEET)), worksheet(line(TOTAL, ON_RETURN)));
    assert.deepEqual(facts(document), [
      [TOTAL_FIELD, ON_WORKSHEET_VALUE, 1, null],
      [TOTAL_FIELD, ON_RETURN_VALUE, 2, null],
    ]);
    assert.equal('answeredBy' in t1LineOutcomes(document), false);
  });
});
