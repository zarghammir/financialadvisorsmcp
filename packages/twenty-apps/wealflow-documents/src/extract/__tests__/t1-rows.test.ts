import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SIN_TOKEN } from '../../sin-gate/sin-rule.ts';
import { type CheckedFact, checkFacts } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import {
  amountSpan,
  COMPARATIVE,
  IN_SENTENCE,
  LINE_NOT_READ_HOLD,
  OTHER_AMOUNT,
  PRIMARY,
  readT1Rows,
  RETURN_EMPTY,
  NO_YEAR_COLUMNS,
  T1_ROW_HOLDS,
  type T1Row,
  t1RowFact,
  t1LineOutcomes,
  t1RowFacts,
  YEARS_UNREAD,
} from '../t1-rows.ts';
import { CONFLICT, NOT_ON_LIST } from '../t2-rows.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';

// main's tests/pipeline/test_t1_rows.py at 9fe74ef82, its 17 reading tests ported: synthetic
// word pages built here, no model call. Main's ids are "p1-w1"; here a document's are "w0" on,
// so a word is found by its text. A word main marks "mask" or "hidden" is the gate's mask here.

const CH = 0.006;
const GAP = 0.009;
const TIGHT = 0.002;
const LABEL_X = 0.05;
const CODE_X = 0.55;
const AMOUNT_X = 0.62;
const OUTER_LABEL_X = 0.4;
const OUTER_CODE_X = 0.75;
const OUTER_X = 0.82;

// the SIN rule's own sample (sin-rule.test.ts), borrowed so no new SIN-shaped number is written
const SAMPLE_SIN = (/const SAMPLE_SIN = '(\d{9})'/.exec(
  readFileSync(
    new URL('../../sin-gate/sin-rule.test.ts', import.meta.url),
    'utf8',
  ),
) ?? [])[1];

type Seg =
  | { kind: 'text'; x: number; words: string; masked: boolean }
  | { kind: 'box'; x: number; dollars: string; cents: string };

const text = (x: number, words: string, masked = false): Seg => ({
  kind: 'text',
  x,
  words,
  masked,
});
const box = (x: number, dollars: string, cents: string): Seg => ({
  kind: 'box',
  x,
  dollars,
  cents,
});

const page = (pageNumber: number, ...lines: Seg[][]): PageWordsFile => {
  const words: PageWordsFile['words'] = [];
  const put = (word: string, x: number, lineIndex: number): number => {
    words.push({
      text: word,
      line: `p${pageNumber}-l${lineIndex}`,
      boxX: x,
      boxY: 0.03 * lineIndex,
      boxWidth: CH * [...word].length,
      boxHeight: 0.012,
      confidence: null,
    });
    return x + CH * [...word].length;
  };
  lines.forEach((segs, index) => {
    for (const seg of segs) {
      if (seg.kind === 'box') {
        const right = put(seg.dollars, seg.x, index + 1);
        put(seg.cents, right + TIGHT, index + 1);
        continue;
      }
      let x = seg.x;
      for (const word of seg.words.split(' ').filter((part) => part !== ''))
        x = put(seg.masked ? SIN_TOKEN : word, x, index + 1) + GAP;
    }
  });
  return { pageNumber, words, text: '', blocks: [], flags: [] };
};

const line = (
  label: string,
  code: string,
  amount: string | Seg | null,
): Seg[] => [
  ...(label === '' ? [] : [text(LABEL_X, label)]),
  text(CODE_X, code),
  ...(typeof amount === 'string'
    ? [text(AMOUNT_X, amount)]
    : amount === null
      ? []
      : [amount]),
];

const asDocument = (pages: readonly PageWordsFile[]): DocumentWords => {
  const document = documentWords(pages);
  assert.ok(document !== undefined);
  return document;
};

const idOf = (document: DocumentWords, wordText: string): string => {
  const word = document.words.find((one) => one.text === wordText);
  assert.ok(word !== undefined, wordText);
  return word.id;
};

const shape = (rows: readonly T1Row[]) =>
  rows.map((row) => ({
    code: row.code,
    description: row.description,
    amount: row.amount,
    flags: row.flags,
    page: row.page,
  }));

const read = (pages: readonly PageWordsFile[], skip?: ReadonlySet<string>) =>
  shape(readT1Rows(asDocument(pages), { skip }));

const cited = (rows: readonly T1Row[]): Set<string> =>
  new Set(
    rows.flatMap((row) =>
      [row.codeWord, ...row.labelWords, ...row.amountWords].map(
        (word) => word.id,
      ),
    ),
  );

describe('a T1’s lines, read with no AI (main’s t1_rows rules 1 to 5)', () => {
  it('gives two people each their own rows, with no fixed set', () => {
    const a = [
      page(
        1,
        line('Employment income', '10100', '52,000.00'),
        line('Taxable amount of dividends', '12000', '1,380.00'),
        line('Total income', '15000', '53,380.00'),
      ),
    ];
    const b = [
      page(
        1,
        line('Employment income', '10100', '41,000.00'),
        line('Employment insurance and other benefits', '11900', '3,200.00'),
        line('Total income', '15000', '44,200.00'),
      ),
    ];
    const [ra, rb] = [read(a), read(b)];
    assert.deepEqual(
      ra.map((row) => [row.code, row.amount]),
      [
        ['10100', '52000.00'],
        ['12000', '1380.00'],
        ['15000', '53380.00'],
      ],
    );
    assert.deepEqual(
      rb.map((row) => [row.code, row.amount]),
      [
        ['10100', '41000.00'],
        ['11900', '3200.00'],
        ['15000', '44200.00'],
      ],
    );
    assert.equal(ra[0].description, 'Employment income');
    assert.ok([...ra, ...rb].every((row) => row.flags.length === 0));
  });

  it('takes the label before the code as the description, never the instruction', () => {
    const [row] = read([
      page(1, [
        text(LABEL_X, 'Line 34 minus line 53 Net income before adjustments'),
        text(CODE_X, '23400'),
        text(AMOUNT_X, '52,000.00'),
      ]),
    ]);
    assert.deepEqual(
      [row.code, row.description],
      ['23400', 'Net income before adjustments'],
    );
  });

  const parenthetical: Array<[string, string, string | null]> = [
    [
      'Employment income (box 14 of all T4 slips)',
      '10100',
      'Employment income',
    ],
    [
      'Old age security (OAS) pension (box 18 of the T4A(OAS) slip)',
      '11300',
      'Old age security (OAS) pension',
    ],
    [
      'Employment insurance (EI) and other benefits (box 14 of the T4E slip)',
      '11900',
      'Employment insurance (EI) and other benefits',
    ],
    // the en dash stands alone: an operator, so "other" is all that's left
    ['Taxable FHSA income – other (see the T4FHSA slip)', '12906', 'other'],
    [
      'Taxable capital gains (complete Schedule 3)',
      '12700',
      'Taxable capital gains',
    ],
    ['Add lines 31 to 33 (see line 25000 in Step 4).', '14700', null],
    [
      'Amount of dividends (eligible and other than eligible)',
      '12000',
      'Amount of dividends',
    ],
    [
      'Universal child care benefit (UCCB) (see the RC62 slip)',
      '11700',
      'Universal child care benefit',
    ],
    [
      'Age amount (if you were born in 1959 or earlier) (use Federal Worksheet) (maximum $8,790)',
      '30100',
      'Age amount',
    ],
    [
      'Employment income (box 14 of all T4 slips) ........',
      '10100',
      'Employment income',
    ],
  ];
  for (const [label, code, description] of parenthetical) {
    it(`reads the CRA form’s label without its parenthetical: ${code} ${description}`, () => {
      const [row, ...more] = read([
        page(1, [
          text(0, label),
          text(OUTER_CODE_X, code),
          text(OUTER_X, '1,234.00'),
        ]),
      ]);
      assert.equal(more.length, 0);
      assert.deepEqual(
        [row.code, row.description, row.amount],
        [code, description, '1234.00'],
      );
    });
  }

  const unopened: Array<[string, string, string]> = [
    [
      'Line 34 minus line 53 (if negative, show in brackets) Net income before adjustments',
      '23400',
      'Net income before adjustments',
    ],
    ['Net income', '23600', 'Net income'],
    [
      'is to be used for certain calculations (go to canada.ca/line-23600) Net income',
      '23600',
      'Net income',
    ],
    [
      'Line 57 minus line 68 (if negative, enter "0") Taxable income',
      '26000',
      'Taxable income',
    ],
  ];
  for (const [label, code, description] of unopened) {
    it(`ends the description at a ")" nothing in it opened: ${code} ${description}`, () => {
      const [row] = read([
        page(1, [
          text(0, label),
          text(OUTER_CODE_X, code),
          text(OUTER_X, '1,234.00'),
        ]),
      ]);
      assert.deepEqual([row.code, row.description], [code, description]);
    });
  }

  it('reads a label printed over two lines', () => {
    const rows = read([
      page(
        1,
        [text(0, 'Registered pension plan (RPP) deduction')],
        [
          text(0, '(box 20 of all T4 slips and box 032 of all T4A slips)'),
          text(OUTER_CODE_X, '20700'),
          text(OUTER_X, '1,234.00'),
        ],
        [text(0, 'Carrying charges, interest expenses, and other expenses')],
        [
          text(0, '(use Federal Worksheet)'),
          text(OUTER_CODE_X, '22100'),
          text(OUTER_X, '2.00'),
        ],
        [
          text(
            0,
            'Deduction for CPP or QPP contributions on self-employment income and',
          ),
        ],
        [
          text(
            0,
            'other earnings (complete Schedule 8 or Form RC381, whichever applies)',
          ),
          text(OUTER_CODE_X, '22200'),
          text(OUTER_X, '3.00'),
        ],
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.description]),
      [
        ['20700', 'Registered pension plan (RPP) deduction'],
        ['22100', 'Carrying charges, interest expenses, and other expenses'],
        [
          '22200',
          'Deduction for CPP or QPP contributions on self-employment income and other earnings',
        ],
      ],
    );
  });

  it('joins the line above only when the description goes on from it', () => {
    const pages = [
      page(
        1,
        [
          text(
            0,
            'As a resident of Canada you need to report your income from all sources',
          ),
        ],
        [
          text(0, 'Employment income'),
          text(OUTER_CODE_X, '10100'),
          text(OUTER_X, '1.00'),
        ],
        [
          text(0, 'insurance plan (PPIP) benefits'),
          text(OUTER_CODE_X, '11905'),
          text(OUTER_X, '2.00'),
        ],
        [text(0, 'Amount from Part B +')],
        [
          text(0, 'other income'),
          text(OUTER_CODE_X, '13000'),
          text(OUTER_X, '3.00'),
        ],
        [text(0, 'Benefits paid to'), text(0.12, 'Jordan', true)],
        [
          text(0, 'other earnings'),
          text(OUTER_CODE_X, '22200'),
          text(OUTER_X, '4.00'),
        ],
        [text(0, 'Taxable amount of support payments received')],
        [
          text(0, 'Line 5 minus line 6 taxable amount'),
          text(OUTER_CODE_X, '12800'),
          text(OUTER_X, '5.00'),
        ],
      ),
    ];
    assert.deepEqual(
      read(pages).map((row) => [row.code, row.description]),
      [
        ['10100', 'Employment income'],
        ['11905', 'insurance plan (PPIP) benefits'],
        ['13000', 'other income'],
        ['22200', 'other earnings'],
        ['12800', 'taxable amount'],
      ],
    );
    const document = asDocument(pages);
    const barred = document.words
      .filter((word) => word.text === SIN_TOKEN || word.text === 'Benefits')
      .map((word) => word.id);
    const ids = cited(readT1Rows(document));
    assert.ok(barred.length === 2 && barred.every((id) => !ids.has(id)));
  });

  it('never passes over a parenthetical with a masked word or no opening', () => {
    const pages = [
      page(
        1,
        [
          text(0, 'Employment income (box'),
          text(0.16, '14', true),
          text(0.2, 'of all T4 slips)'),
          text(OUTER_CODE_X, '10100'),
          text(OUTER_X, '1,234.00'),
        ],
        [text(0, 'slips)'), text(OUTER_CODE_X, '11900'), text(OUTER_X, '1.00')],
      ),
    ];
    assert.deepEqual(
      read(pages).map((row) => [row.code, row.description]),
      [
        ['10100', null],
        ['11900', null],
      ],
    );
    const document = asDocument(pages);
    const barred = document.words
      .filter((word) => word.text === SIN_TOKEN || word.text === 'Employment')
      .map((word) => word.id);
    const ids = cited(readT1Rows(document));
    assert.ok(barred.every((id) => !ids.has(id)));
  });

  it('never gives a blank gross the net beside it', () => {
    const rows = read([
      page(1, [
        text(0, 'Rental income (see Guide T4036) Gross'),
        text(0.4, '12599'),
        text(0.62, 'Net'),
        text(OUTER_CODE_X, '12600'),
        text(OUTER_X, '5,000.00'),
      ]),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.description, row.amount]),
      [['12600', 'Net', '5000.00']],
    );
  });

  it('never takes a step heading on the line above as the description', () => {
    const [row] = read([
      page(
        1,
        [text(LABEL_X, 'Step 4 Taxable income')],
        line('', '26000', '48,000.00'),
      ),
    ]);
    assert.deepEqual(
      [row.code, row.description, row.amount],
      ['26000', null, '48000.00'],
    );
  });

  it('reads a printed zero as a row, and a blank amount as none', () => {
    const rows = read([
      page(
        1,
        line('Refund', '48400', '0.00'),
        line('Balance owing', '48500', box(AMOUNT_X, '0', '00')),
        line('Social benefits repayment', '23500', null),
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount]),
      [
        ['48400', '0.00'],
        ['48500', '0.00'],
      ],
    );
  });

  it('never takes a number that is no line code as one', () => {
    const rows = read([
      page(
        1,
        [text(LABEL_X, 'Page 3 of 8')],
        [text(LABEL_X, 'RRSP deduction'), text(CODE_X, '20800 + 2,358.00 36')],
        [
          text(0.01, '35'),
          text(
            LABEL_X,
            'Call 1-800-959-8281 or write by 2025-04-30 to K1A 0L5',
          ),
        ],
        [text(0.01, '12'), text(LABEL_X, 'Line 12 of the chart 1,000.00')],
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.description]),
      [['20800', '2358.00', 'RRSP deduction']],
    );
  });

  it('reads a box with five-digit dollars as an amount, not a code', () => {
    const rows = read([
      page(1, line('Total income', '15000', box(AMOUNT_X, '15000', '00'))),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount]),
      [['15000', '15000.00']],
    );
  });

  it('keeps a code a column away from a two-digit box as a code', () => {
    const rows = read([
      page(
        1,
        line('Social benefits repayment', '23500', box(AMOUNT_X, '12', '00')),
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount]),
      [['23500', '12.00']],
    );
  });

  it('flags a code off the list as a row, and gives a listed code with no amount none', () => {
    assert.equal(T1_CODES.has('19999'), false);
    const rows = read([
      page(
        1,
        line('Other deductions', '19999', '450.00'),
        line('Net income', '23600', null),
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount]),
      [['19999', '450.00']],
    );
    assert.deepEqual(rows[0].flags, [NOT_ON_LIST]);
  });

  // not one of main's tests: rule 1's "exactly 5 digits", and a mask ending the amount
  it('takes only a 5-digit word as a code, and reads no amount past a mask', () => {
    const rows = read([
      page(
        1,
        [
          text(LABEL_X, 'Carried forward from 2024'),
          text(AMOUNT_X, '1,500.00'),
        ],
        [text(LABEL_X, 'Account 123456'), text(AMOUNT_X, '2,000.00')],
        [
          text(LABEL_X, 'Employment income'),
          text(CODE_X, '10100'),
          text(0.6, 'Jordan', true),
          text(0.7, '9,999.00'),
        ],
      ),
    ]);
    assert.deepEqual(rows, []);
  });

  it('gives one line with two codes two rows', () => {
    const rows = read([
      page(1, [
        text(LABEL_X, 'Other than eligible dividends'),
        text(CODE_X, '12010'),
        text(AMOUNT_X, '1,000.00'),
        text(OUTER_LABEL_X + 0.15, 'Taxable dividends'),
        text(OUTER_CODE_X, '12000'),
        text(OUTER_X, '1,380.00'),
      ]),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount]),
      [
        ['12010', '1000.00'],
        ['12000', '1380.00'],
      ],
    );
  });

  // main leaves a hidden word out; here it is the mask, a barrier, so "Taxable" is cut off
  it('never reads a masked or withheld word', () => {
    const pages = [
      page(
        1,
        [
          text(LABEL_X, 'Employment income'),
          text(CODE_X, '10100', true),
          text(AMOUNT_X, '9,999.00'),
        ],
        [text(CODE_X, '15000', true), text(AMOUNT_X, '9,999.00')],
        [
          text(LABEL_X, 'Net income'),
          text(CODE_X, '23600'),
          text(AMOUNT_X, '9,999.00', true),
        ],
        [
          text(LABEL_X, 'Taxable'),
          text(LABEL_X + 0.06, 'IGNORE', true),
          text(LABEL_X + 0.1, 'income'),
          text(CODE_X, '26000'),
          text(AMOUNT_X, '48,000.00'),
        ],
        line('Refund', '48400', '120.00'),
      ),
    ];
    const document = asDocument(pages);
    const withheld = new Set([idOf(document, '48400')]);
    assert.deepEqual(
      read(pages, withheld).map((row) => [row.code, row.description]),
      [['26000', 'income']],
    );
    const masked = document.words
      .filter((word) => word.text === SIN_TOKEN)
      .map((word) => word.id);
    const ids = cited(readT1Rows(document));
    assert.ok(masked.length === 4 && masked.every((id) => !ids.has(id)));
  });

  // main's "a row on a page never sent to the model": here every page is read, footer or none
  it('reads a row on every page, each with its own page', () => {
    const footer = (pageNumber: number): Seg[] => [
      text(LABEL_X, `5006-R E (24) Page ${pageNumber} of 2`),
    ];
    const rows = read([
      page(1, line('Employment income', '10100', '52,000.00'), footer(1)),
      page(2, line('Total income', '15000', '52,000.00'), footer(2)),
      page(
        3,
        [text(LABEL_X, 'Worksheet for the return')],
        line('Refund', '48400', '75.00'),
      ),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.page]),
      [
        ['10100', '52000.00', 1],
        ['15000', '52000.00', 2],
        ['48400', '75.00', 3],
      ],
    );
  });
});

// main's tests/pipeline/test_t1_two_year.py (rule 6, J10): a tax program's comparison page
// prints last year beside this year. Main's sum-check test has no checks here to pass, so it
// pins that the return's own lines carry no flag; its control reads an untitled page with no
// header, which rules 1 to 5 read as main did before rule 6.
describe('a T1’s two-year page (main’s t1_rows rule 6)', () => {
  const COMPARED_CODE_X = 0.4;
  const PRIOR_X = 0.62;
  const THIS_X = 0.8;

  const taxYear = (year: string): CheckedFact => ({
    fieldName: 't1.tax_year',
    extractedValue: year,
    pageNumber: 1,
    boxX: 0,
    boxY: 0,
    boxWidth: 0.1,
    boxHeight: 0.1,
    confidence: 0.9,
    holdReason: null,
  });

  const compared = (
    label: string,
    code: string,
    prior: string | null,
    current: string | null,
  ): Seg[] => [
    text(LABEL_X, label),
    text(COMPARED_CODE_X, code),
    ...(prior === null ? [] : [text(PRIOR_X, prior)]),
    ...(current === null ? [] : [text(THIS_X, current)]),
  ];

  const header = (prior: string, current: string): Seg[] => [
    text(LABEL_X, 'Line Description'),
    text(PRIOR_X, prior),
    text(THIS_X, current),
  ];

  const RETURN = page(
    1,
    [text(LABEL_X, '2025 Income Tax and Benefit Return')],
    line('Total income', '15000', '53,380.00'),
    line('Net income', '23600', '50,000.00'),
  );
  const COMPARISON = page(
    3,
    [text(LABEL_X, 'Two-year comparison')],
    header('2024', '2025'),
    // this year: the return's twin
    compared('Total income', '15000', '48,000.00', '53,380.00'),
    // this year: another amount
    compared('Net income', '23600', '45,000.00', '50,100.00'),
    // the return prints no line 42000
    compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
  );

  const twoYear = (
    pages: readonly PageWordsFile[],
    year: string | null = '2025',
  ) =>
    readT1Rows(asDocument(pages), {
      read: year === null ? [] : [taxYear(year)],
    }).map((row) => ({
      code: row.code,
      amount: row.amount,
      year: row.year,
      kind: row.kind,
      flags: row.flags,
      held: t1RowFact(row)?.holdReason !== null,
      page: row.page,
    }));

  // CR-2 on #942: last year's row is not this year's answer. A line with only that row, and a
  // number no rule read on the return, still gets its own held row
  it('gives the line a held row of its own when its only row is last year’s and this year’s number wasn’t read', () => {
    const document = asDocument([
      page(1, [text(LABEL_X, '2025 Income Tax and Benefit Return')], line('Total income', '15000', '(53,380.00')),
      page(3, [text(LABEL_X, 'Two-year comparison')], header('2024', '2025'), compared('Total income', '15000', '48,000.00', null)),
    ]);
    const result = t1RowFacts(document, { read: [taxYear('2025')] });
    assert.deepEqual(result.lines.map((one) => [one.code, one.kind]), [['15000', COMPARATIVE]]);
    assert.deepEqual(
      result.facts.map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [['48000.00', 3, null], ['', 1, LINE_NOT_READ_HOLD]],
    );
    assert.equal(result.heldEmpty, 1);
  });

  // #946 (CR-2's P1-1): a two-year page's amounts go through the same whole-or-held check as a
  // plain page's. A fragment in either year's column is never an amount: the line is held.
  describe('a number read whole, or held, in either year’s column (#946)', () => {
    const OTHER = '48,000.00';
    const onPage = (prior: Seg[], current: Seg[]) =>
      asDocument([
        page(3, [text(LABEL_X, 'Two-year comparison')], header('2024', '2025'), compared('Total income', '15000', '45,000.00', '50,100.00'), [
          text(LABEL_X, 'Net income'),
          text(COMPARED_CODE_X, '23600'),
          ...prior,
          ...current,
        ]),
      ]);
    const columns = (printed: (x: number) => Seg[]): DocumentWords[] => [
      onPage(printed(PRIOR_X), [text(THIS_X, OTHER)]),
      onPage([text(PRIOR_X, OTHER)], printed(THIS_X)),
    ];
    const netIncome = (document: DocumentWords) => {
      const rows = readT1Rows(document, { read: [taxYear('2025')] });
      const result = t1RowFacts(document, { read: [taxYear('2025')] });
      return {
        rows: rows.filter((one) => one.code === '23600').map((one) => one.amount),
        facts: result.facts.filter((fact) => fact.fieldName.includes('23600')).map((fact) => [fact.extractedValue, fact.holdReason]),
      };
    };

    it('holds the line when a digit stands one space left of a small amount, and stores no piece of it', () => {
      for (const printed of ['5 3,38', '5 3.38', '7 1,200.00']) {
        for (const document of columns((x) => [text(x, printed)])) {
          assert.deepEqual(netIncome(document), { rows: [], facts: [['', LINE_NOT_READ_HOLD]] }, printed);
        }
      }
    });

    it('reads three groups a space apart ending in comma cents whole, never without the first group', () => {
      const [prior, current] = columns((x) => [text(x, '1 234 567,89')]).map(netIncome);
      assert.deepEqual(prior.rows.sort(), ['1234567.89', '48000.00']);
      assert.deepEqual(current.rows.sort(), ['1234567.89', '48000.00']);
    });

    it('holds the line when space groups end in a cents box: the last group is never the amount', () => {
      for (const document of columns((x) => [text(x, '61'), box(x + 2 * CH + GAP, '300', '00')])) {
        assert.deepEqual(netIncome(document), { rows: [], facts: [['', LINE_NOT_READ_HOLD]] });
      }
    });

    it('reads two columns printed one space apart: the other year’s amount is no piece of this one', () => {
      const narrow = asDocument([
        page(
          3,
          [text(LABEL_X, 'Two-year comparison')],
          [text(LABEL_X, 'Line Description'), text(PRIOR_X, '2024'), text(PRIOR_X + 9 * CH + GAP, '2025')],
          compared('Total income', '15000', '45,000.00 50,100.00', null),
          compared('Net income', '23600', '48,000.00 53,380.00', null),
        ),
      ]);
      const rows = readT1Rows(narrow, { read: [taxYear('2025')] }).filter((one) => one.code === '23600');
      assert.deepEqual(rows.map((one) => [one.amount, one.year]), [['48000.00', 2024], ['53380.00', 2025]]);
    });

    // #951: the same hold as a plain page's, the value kept as read
    it('holds an amount with a minus or a bracket as its own word beside it, in either column', () => {
      const MAY = T1_ROW_HOLDS.may_be_negative;
      for (const printed of ['- 1,200.00', '( 1,200.00 )', '1,200.00 −']) {
        for (const document of columns((x) => [text(x, printed)])) {
          const facts = netIncome(document).facts;
          assert.deepEqual(facts.filter(([value]) => value === '1200.00'), [['1200.00', MAY]], printed);
          assert.deepEqual(facts.filter(([value]) => value === '48000.00'), [['48000.00', null]], printed);
        }
      }
    });

    it('still reads both columns of a line printed plainly, and a dollars and cents box', () => {
      const [document] = columns((x) => [box(x, '1200', '00')]);
      assert.deepEqual(netIncome(document).rows.sort(), ['1200.00', '48000.00']);
    });
  });

  it('files last year’s column as comparative with its year, and never doubles this year’s', () => {
    const rows = twoYear([RETURN, COMPARISON]);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.year, row.kind, row.page]),
      [
        // the return's own lines, as before
        ['15000', '53380.00', null, PRIMARY, 1],
        ['23600', '50000.00', null, PRIMARY, 1],
        // its 2025 twin is no row
        ['15000', '48000.00', 2024, COMPARATIVE, 3],
        ['23600', '45000.00', 2024, COMPARATIVE, 3],
        ['23600', '50100.00', 2025, PRIMARY, 3],
        ['42000', '6705.00', 2024, COMPARATIVE, 3],
        ['42000', '7129.00', 2025, PRIMARY, 3],
      ],
    );
    const flags = (code: string, year: number | null, onPage: number) => {
      const found = rows.find(
        (row) => row.code === code && row.year === year && row.page === onPage,
      );
      return found === undefined ? undefined : [found.flags, found.held];
    };
    for (const [code, year, onPage] of [
      ['15000', null, 1],
      ['23600', null, 1],
      ['15000', 2024, 3],
      ['23600', 2024, 3],
    ] as const)
      assert.deepEqual(flags(code, year, onPage), [[], false], code);
    // #818: the return prints 23600 with another amount: held for that alone
    assert.deepEqual(flags('23600', 2025, 3), [[CONFLICT], true]);
    // #818: only the summary prints 42000; its column header tells the year, so it isn't held
    assert.deepEqual(
      flags(
        '42000',
        2025,
        3,
      ),
      [[], false],
    );
  });

  // #818 item 3: with the return's own page known by its footer, the return answers each line;
  // the comparison's this-year value is kept beside it, never held for differing from it
  it('keeps a comparison’s this-year value beside the return’s answer, held only by its own reading', () => {
    const footed = page(
      1,
      [text(LABEL_X, '2025 Income Tax and Benefit Return')],
      line(
        'Total income',
        '15000',
        '53,380.00',
      ),
      line('Net income', '23600', '50,000.00'),
      [text(LABEL_X, '5010-R E (25) Page 1 of 8')],
    );
    const result = t1RowFacts(asDocument([footed, COMPARISON]), { read: [taxYear('2025')] });
    const net = result.facts.filter((fact) => fact.fieldName.startsWith('t1.line_23600'));
    assert.deepEqual(
      net.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason, fact.column?.kind]),
      [
        ['t1.line_23600_net_income', '50000.00', 1, null, undefined],
        ['t1.line_23600_net_income', '45000.00', 3, null, 'printed'],
        ['t1.line_23600_net_income.on_other_page', '50100.00', 3, null, 'printed'],
      ],
    );
    // a line only the comparison prints is answered by it
    assert.deepEqual(
      result.lines.filter((one) => one.code === '42000').map((one) => [one.kind, one.fact.extractedValue]),
      [
        [COMPARATIVE, '6705.00'],
        [PRIMARY, '7129.00'],
      ],
    );
    // control: no footer, no answer: the comparison's value is held as before
    const before = t1RowFacts(asDocument([RETURN, COMPARISON]), { read: [taxYear('2025')] });
    assert.deepEqual(
      before.facts.filter((fact) => fact.fieldName.startsWith('t1.line_23600') && fact.extractedValue === '50100.00').map((fact) => fact.holdReason),
      [T1_ROW_HOLDS[OTHER_AMOUNT]],
    );
  });

  // L2, measured (#835): a comparison's last-year column is no doubt about this year's empty line.
  // The second reading can't tell the columns, so on a two-year page only the rows count.
  it('leaves a line the return prints empty blank when only last year’s column prints an amount', () => {
    const CODE = '15000';
    const LAST_YEAR = '48,000.00';
    const THIS_YEAR = '53,380.00';
    const footed = page(
      1,
      [text(LABEL_X, '2025 Income Tax and Benefit Return')],
      line('Total income', CODE, null),
      [text(LABEL_X, '5010-R E (25) Page 1 of 8')],
    );
    const comparison = (current: string | null) =>
      page(
        3,
        [text(LABEL_X, 'Two-year comparison')],
        header('2024', '2025'),
        compared(
          'Total income',
          CODE,
          LAST_YEAR,
          current,
        ),
      );
    const second = [{ pageNumber: 3, text: `Total income ${CODE} ${LAST_YEAR}` }];
    const options = { read: [taxYear('2025')], second };
    const lastOnly = asDocument([footed, comparison(null)]);
    assert.deepEqual(t1LineOutcomes(lastOnly, options).blank.includes(CODE), true);
    assert.deepEqual(
      t1RowFacts(lastOnly, options).facts.map((fact) => fact.holdReason),
      [null],
    );
    // #964: the comparison prints this year's amount too: its column answers the empty line
    const both = asDocument([footed, comparison(THIS_YEAR)]);
    const bothRead = { ...options, second: [{ pageNumber: 3, text: `Total income ${CODE} ${LAST_YEAR} ${THIS_YEAR}` }] };
    assert.deepEqual(t1LineOutcomes(both, bothRead).read, [CODE]);
    assert.deepEqual(
      t1RowFacts(both, bothRead).facts.map((fact) => fact.holdReason),
      [null, null],
    );
    // control: the return's year isn't known, so the column's year isn't either: held as before
    const noYear = { second: bothRead.second };
    assert.deepEqual(t1LineOutcomes(both, noYear).held, [CODE]);
    assert.deepEqual(
      t1RowFacts(both, noYear).facts.map((fact) => fact.holdReason).filter((reason) => reason !== null),
      [T1_ROW_HOLDS[RETURN_EMPTY]],
    );
  });

  it('leaves the return’s own lines with no flag, the comparison read first', () => {
    const own = twoYear([COMPARISON, RETURN]).filter((row) => row.page === 1);
    assert.deepEqual(
      own.map((row) => [row.code, row.flags, row.held]),
      [
        ['15000', [], false],
        ['23600', [], false],
      ],
    );
  });

  it('takes the return’s year as its own column, in any order', () => {
    const swapped = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2025', '2024'),
      compared('Net federal tax', '42000', '7,129.00', '6,705.00'),
    );
    assert.deepEqual(
      twoYear([swapped]).map((row) => [row.amount, row.year, row.kind]),
      [
        ['7129.00', 2025, PRIMARY],
        ['6705.00', 2024, COMPARATIVE],
      ],
    );
    // no tax year read: the latest year printed is the return's
    assert.deepEqual(
      twoYear([swapped], null).map((row) => [row.year, row.kind]),
      [
        [2025, PRIMARY],
        [2024, COMPARATIVE],
      ],
    );
  });

  it('reads a page with two amounts under two years as two-year, with no title', () => {
    const untitled = page(
      4,
      header('2024', '2025'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([untitled]).map((row) => [row.year, row.kind]),
      [
        [2024, COMPARATIVE],
        [2025, PRIMARY],
      ],
    );
  });

  it('never stores an amount over no year’s column', () => {
    const between = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2024', '2025'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
      [
        text(LABEL_X, 'Taxable income'),
        text(COMPARED_CODE_X, '26000'),
        text(0.71, '1,000.00'),
      ],
    );
    const rows = twoYear([between]);
    const last = rows[rows.length - 1];
    assert.deepEqual(
      [last.code, last.amount, last.year, last.kind, last.held, last.flags],
      ['26000', null, null, COMPARATIVE, true, [CONFLICT]],
    );
  });

  it('stores no amount from a comparison whose years can’t be read', () => {
    // "2O24 2O25", a letter O: which column is the return's can't be read
    const unread = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2O24', '2O25'),
      compared('Total income', '15000', '48,000.00', '53,380.00'),
      compared('Net income', '23600', '45,000.00', '50,100.00'),
    );
    const rows = twoYear([RETURN, unread]);
    assert.deepEqual(
      rows.slice(0, 2).map((row) => [row.code, row.amount, row.kind]),
      [
        ['15000', '53380.00', PRIMARY],
        ['23600', '50000.00', PRIMARY],
      ],
    );
    const onIt = rows.slice(2);
    assert.equal(onIt.length, 4);
    assert.deepEqual(
      [
        ...new Set(
          onIt.map((row) =>
            JSON.stringify([row.amount, row.year, row.kind, row.held]),
          ),
        ),
      ],
      [JSON.stringify([null, null, COMPARATIVE, true])],
    );
  });

  // #1013: a family summary prints two people's amounts under a name each, with years only inside
  // labels. Its amounts stay empty and held, now for two columns whose owner couldn’t be told.
  describe('a titled page with two columns and no year-like heading (#1013)', () => {
    const facts = (heading: Seg[]) =>
      t1RowFacts(
        asDocument([
          RETURN,
          page(
            3,
            [text(LABEL_X, 'Family summary')],
            heading,
            compared('RRSP limit for 2025', '20800', '6,000.00', '7,000.00'),
            compared('Total income 2024 carried', '15000', '48,000.00', '53,380.00'),
            compared('Net income', '23600', '45,000.00', '50,100.00'),
          ),
        ]),
        { read: [taxYear('2025')] },
      ).facts.filter((fact) => fact.pageNumber === 3);
    const outcome = (fact: CheckedFact) => [fact.extractedValue, fact.column, fact.holdReason];

    it('holds every amount for its two columns, never for years it couldn’t read', () => {
      const onIt = facts([text(LABEL_X, 'Line'), text(PRIOR_X, 'Alex'), text(THIS_X, 'Sam')]);
      assert.equal(onIt.length, 6);
      assert.deepEqual(
        [...new Set(onIt.map((fact) => JSON.stringify(outcome(fact))))],
        [JSON.stringify(['', { kind: 'unplaced' }, T1_ROW_HOLDS[NO_YEAR_COLUMNS]])],
      );
    });

    it('takes only a heading’s years as years: misread ones, never four digits out of range', () => {
      const reason = (heading: Seg[]) => [...new Set(facts(heading).map((fact) => fact.holdReason))];
      assert.deepEqual(reason(header('2O24', '2O25')), [T1_ROW_HOLDS[YEARS_UNREAD]]);
      assert.deepEqual(reason(header('(2O24)', 'l999')), [T1_ROW_HOLDS[YEARS_UNREAD]]);
      assert.deepEqual(reason(header('3O24', '3O25')), [T1_ROW_HOLDS[NO_YEAR_COLUMNS]]);
      assert.deepEqual(reason(header('OOIO', 'OOII')), [T1_ROW_HOLDS[NO_YEAR_COLUMNS]]);
      // one year-like word is no heading of two columns
      assert.deepEqual(reason([text(LABEL_X, 'Line'), text(PRIOR_X, 'Alex'), text(THIS_X, '2O25')]), [T1_ROW_HOLDS[NO_YEAR_COLUMNS]]);
    });

    it('moves no line’s count: each is held as before', () => {
      const document = (heading: Seg[]) =>
        asDocument([
          RETURN,
          page(3, [text(LABEL_X, 'Family summary')], heading, compared('Net income', '23600', '45,000.00', '50,100.00'), compared('Net federal tax', '42000', '6,705.00', '7,129.00')),
        ]);
      const names = t1LineOutcomes(document([text(LABEL_X, 'Line'), text(PRIOR_X, 'Alex'), text(THIS_X, 'Sam')]), { read: [taxYear('2025')] });
      const years = t1LineOutcomes(document(header('2O24', '2O25')), { read: [taxYear('2025')] });
      assert.deepEqual(names, years);
      assert.equal(names.held.includes('42000'), true);
    });
  });

  // #1182: a comparison's heading may print its years before another column's title, with marks
  // between them, or off the amounts' edges. Only the column whose printed year is the return's
  // tax year gives this year's value; a column with no year stays held.
  describe('a comparison whose years main couldn’t place (#1182)', () => {
    const CHANGE_X = 0.92;
    // a comparison prints at least two rows of two amounts; this one's is left out of what is read
    const comparison = (heading: Seg[], ...rows: Seg[][]) => page(3, [text(LABEL_X, 'Two-year comparison')], heading, ...rows, compared('Total income', '15000', '48,000.00', '53,380.00'));
    const read = (onPage: PageWordsFile, year: string | null = '2025') =>
      readT1Rows(asDocument([RETURN, onPage]), { read: year === null ? [] : [taxYear(year)] })
        .filter((row) => row.page === 3 && row.code !== '15000')
        .map((row) => [row.code, row.amount, row.year, row.kind]);
    const withChange = (label: string, code: string, prior: string, current: string, change: string): Seg[] => [...compared(label, code, prior, current), text(CHANGE_X, change)];

    it('reads the years before a column title with no year, and holds that column', () => {
      const onPage = comparison(
        [...header('2024', '2025'), text(CHANGE_X, 'Change')],
        withChange('Net income', '23600', '45,000.00', '50,100.00', '5,100.00'),
        withChange('Net federal tax', '42000', '6,705.00', '7,129.00', '424.00'),
      );
      assert.deepEqual(read(onPage), [
        ['23600', '45000.00', 2024, COMPARATIVE],
        ['23600', '50100.00', 2025, PRIMARY],
        ['23600', null, null, COMPARATIVE],
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
        ['42000', null, null, COMPARATIVE],
      ]);
    });

    it('reads years with marks between them, never years with a word between', () => {
      const rows = (heading: Seg[]) => read(comparison(heading, compared('Net federal tax', '42000', '6,705.00', '7,129.00')));
      assert.deepEqual(rows([text(LABEL_X, 'Line Description'), text(PRIOR_X, '2024 $'), text(THIS_X, '2025 $')]), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
      ]);
      const held = [
        ['42000', null, null, COMPARATIVE],
        ['42000', null, null, COMPARATIVE],
      ];
      assert.deepEqual(rows([text(LABEL_X, 'Carried'), text(PRIOR_X, 'from 2024'), text(THIS_X, 'to 2025')]), held);
      // one year and a word is no heading of two columns
      assert.deepEqual(rows([text(LABEL_X, 'Line'), text(PRIOR_X, '2024'), text(THIS_X, 'Change')]), held);
    });

    it('takes a column off the amounts’ edges by order only when each amount is nearest its own year', () => {
      const offset = [text(LABEL_X, 'Line Description'), text(PRIOR_X - 0.06, '2024'), text(THIS_X - 0.06, '2025')];
      assert.deepEqual(read(comparison(offset, compared('Net federal tax', '42000', '6,705.00', '7,129.00'))), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
      ]);
      // amounts nearer another year's heading than their own say nothing of order: held
      const far = [text(LABEL_X, 'Line Description'), text(0.9, '2024'), text(0.96, '2025')];
      assert.deepEqual(read(comparison(far, compared('Net federal tax', '42000', '6,705.00', '7,129.00'))).filter(([, amount]) => amount !== null), []);
      // one amount alone, or a page with a third column, says nothing of order: held
      const alone = read(comparison(offset, compared('Net federal tax', '42000', null, '7,129.00'), compared('Net income', '23600', '45,000.00', '50,100.00')));
      assert.deepEqual(alone.filter(([code]) => code === '42000'), [['42000', null, null, COMPARATIVE]]);
      const third = read(comparison([...offset, text(CHANGE_X, 'Change')], compared('Net federal tax', '42000', '6,705.00', '7,129.00'), withChange('Net income', '23600', '45,000.00', '50,100.00', '5,100.00')));
      assert.deepEqual(third.filter(([, amount]) => amount !== null), []);
    });

    it('gives no value without the return’s tax year, nor from a column of another year', () => {
      const onPage = comparison([...header('2024', '2025'), text(CHANGE_X, 'Change')], withChange('Net federal tax', '42000', '6,705.00', '7,129.00', '424.00'));
      assert.deepEqual(read(onPage, null).filter(([, amount]) => amount !== null), []);
      assert.deepEqual(read(onPage, '2026').filter(([, , , kind]) => kind === PRIMARY), []);
    });

    // CR-2 on #1185 (C1, C2, C4): an amount under "Change", or under a column with no title, is
    // never a year's by order: only an amount under its year's heading is
    it('never takes a column with no year as a year’s, though each row prints two amounts', () => {
      const only = (heading: Seg[], first: [string, string], second: [string, string]) =>
        read(
          comparison(
            heading,
            [...compared('Net federal tax', '42000', null, null), text(PRIOR_X, first[0]), text(CHANGE_X, first[1])],
            [...compared('Net income', '23600', null, null), text(PRIOR_X, second[0]), text(CHANGE_X, second[1])],
          ),
        ).filter(([code]) => code === '42000');
      const change = [text(CHANGE_X, 'Change')];
      assert.deepEqual(only([...header('2024', '2025'), ...change], ['6,705.00', '424.00'], ['45,000.00', '5,100.00']), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', null, null, COMPARATIVE],
      ]);
      assert.deepEqual(only([...header('2025', '2024'), ...change], ['7,129.00', '424.00'], ['50,100.00', '5,100.00']), [
        ['42000', '7129.00', 2025, PRIMARY],
        ['42000', null, null, COMPARATIVE],
      ]);
      const untitled = [text(LABEL_X, 'Line Description'), text(PRIOR_X, '2024 $'), text(THIS_X, '2025 $')];
      assert.deepEqual(only(untitled, ['6,705.00', '424.00'], ['45,000.00', '5,100.00']), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', null, null, COMPARATIVE],
      ]);
    });

    // CR-2 on #1185 (C15): an untitled third column within half the years' gap of this year's
    it('takes no amounts by order that are spaced unlike the years', () => {
      const untitled = [text(LABEL_X, 'Line Description'), text(PRIOR_X, '2024 $'), text(THIS_X, '2025 $')];
      const third = THIS_X + 0.4 * (THIS_X - PRIOR_X);
      const row = (code: string, prior: string, change: string) => [...compared('Net federal tax', code, null, null), text(PRIOR_X, prior), text(third, change)];
      assert.deepEqual(read(comparison(untitled, row('42000', '6,705.00', '424.00'), row('23600', '45,000.00', '5,100.00'))).filter(([code]) => code === '42000'), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', null, null, COMPARATIVE],
      ]);
      // the same years set off the amounts by a little still read by order
      const offset = [text(LABEL_X, 'Line Description'), text(PRIOR_X - 0.03, '2024 $'), text(THIS_X - 0.03, '2025 $')];
      assert.deepEqual(read(comparison(offset, compared('Net federal tax', '42000', '6,705.00', '7,129.00'))), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
      ]);
      // amounts spaced a little unlike the years (about 1.15 times their gap) still read by order
      const slightly = (code: string) => [...compared('Net federal tax', code, null, null), text(PRIOR_X, '6,705.00'), text(PRIOR_X + 0.207, '7,129.00')];
      assert.deepEqual(read(comparison(offset, slightly('42000'), slightly('23600'))).filter(([code]) => code === '42000'), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
      ]);
      // spaced near enough like the years, but the first amount more than half the years' gap off its own
      const heading = [text(LABEL_X, 'Line Description'), text(PRIOR_X - 0.06, '2024'), text(THIS_X - 0.06, '2025')];
      const farOff = (code: string) => [...compared('Net federal tax', code, null, null), text(0.44, '6,705.00'), text(0.647, '7,129.00')];
      assert.deepEqual(read(comparison(heading, farOff('42000'), farOff('23600'))).filter(([code, amount]) => code === '42000' && amount !== null), []);
    });

    it('takes no amount by order that is nearer another heading word than its year', () => {
      // within half the years' gap of 2025, but nearer the "Change" printed beside it
      const NEAR_CHANGE_X = 0.86;
      const heading = [...header('2024', '2025'), text(NEAR_CHANGE_X, 'Change')];
      const row = (code: string) => [...compared('Net federal tax', code, null, null), text(PRIOR_X, '6,705.00'), text(NEAR_CHANGE_X - 0.02, '424.00')];
      assert.deepEqual(read(comparison(heading, row('42000'), row('23600'))).filter(([code]) => code === '42000'), [
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', null, null, COMPARATIVE],
      ]);
    });

    it('takes no amount by order that is over another year’s column too', () => {
      // close columns: the first amount is wide enough to sit over both years; "Change" makes it a
      // page main holds whole
      const close = [text(LABEL_X, 'Line Description'), text(PRIOR_X, '2024'), text(PRIOR_X + 0.05, '2025'), text(CHANGE_X, 'Change')];
      const row = (code: string) => [...compared('Net federal tax', code, null, null), text(PRIOR_X - 0.02, '1,234,567.89'), text(PRIOR_X + 0.061, '1.00')];
      assert.deepEqual(read(comparison(close, row('42000'), row('23600'))).filter(([code]) => code === '42000'), [
        ['42000', null, null, COMPARATIVE],
        ['42000', '1.00', 2025, PRIMARY],
      ]);
    });

    it('reads no heading that prints one year twice', () => {
      const twice = [...header('2025', '2025'), text(CHANGE_X, 'Change')];
      assert.deepEqual(read(comparison(twice, compared('Net federal tax', '42000', '6,705.00', '7,129.00'))).filter(([, amount]) => amount !== null), []);
    });

    it('moves no page main reads: years ending the heading keep main’s columns', () => {
      const onPage = comparison(header('2024', '2025'), compared('Net federal tax', '42000', '6,705.00', '7,129.00'));
      assert.deepEqual(read(onPage), read(onPage, null));
    });
  });

  // #1182: a held row's own label printing its year in brackets is filed under that year
  describe('a held row whose label prints its year in brackets (#1182)', () => {
    const MIDDLE_X = 0.68;
    const CHANGE_X = 0.92;
    const LABELLED = '20600';
    const facts = (heading: Seg[], labelled: Seg[], year = '2025', held = false) =>
      t1RowFacts(
        asDocument([
          page(3, [text(LABEL_X, 'Two-year comparison')], heading, labelled, compared('Net federal tax', '42000', '6,705.00', '7,129.00'), compared('Net income', '23600', '45,000.00', '50,100.00')),
        ]),
        { read: [{ ...taxYear(year), ...(held ? { holdReason: 'held' } : {}) }] },
      ).facts.filter((fact) => fact.fieldName.includes(LABELLED));
    const outcome = (fact: CheckedFact) => [fact.extractedValue, fact.column];
    // a page main holds whole: its years can't be read
    const heldWhole = header('2O24', '2O25');
    const one = (label: string, year = '2025', held = false) => facts(heldWhole, compared(label, LABELLED, null, '4,500.00'), year, held).map(outcome);

    it('takes the label’s year when it is the tax year or the one before, and nothing else', () => {
      const unplaced = [['', { kind: 'unplaced' }]];
      assert.deepEqual(one('Pension adjustment for (2024)'), [['', { kind: 'printed', year: 2024 }]]);
      assert.deepEqual(one('Pension adjustment for (2025)'), [['', undefined]]);
      assert.deepEqual(one('Pension adjustment for (2023)'), unplaced);
      assert.deepEqual(one('Pension adjustment for 2024'), unplaced);
      assert.deepEqual(one('Pension adjustment (2024) and (2025)'), unplaced);
      assert.deepEqual(one('Pension adjustment for (2024)', '2025', true), unplaced);
    });

    // CR-2 on #1185 (C9 to C12): a row with two amounts has a year per column, or none can be told;
    // a page main reads keeps main's outcome
    it('leaves a row with two amounts, and every page main reads, as main does', () => {
      const unplaced = (many: number) => Array.from({ length: many }, () => ['', { kind: 'unplaced' }]);
      for (const label of ['Pension adjustment for (2024)', 'Pension adjustment for (2025)'])
        assert.deepEqual(facts(heldWhole, compared(label, LABELLED, '4,000.00', '4,500.00')).map(outcome), unplaced(2), label);
      const mainReads = header('2024', '2025');
      const withChange = facts(mainReads, [...compared('Pension adjustment for (2024)', LABELLED, '4,000.00', null), text(CHANGE_X, '500.00')]);
      assert.deepEqual(withChange.map(outcome), [['4000.00', { kind: 'printed', year: 2024 }], ['', { kind: 'unplaced' }]]);
      const between = facts(mainReads, [text(LABEL_X, 'Pension adjustment for (2024)'), text(0.4, LABELLED), text(MIDDLE_X, '4,500.00')]);
      assert.deepEqual(between.map(outcome), unplaced(1));
    });
  });

  it('reads a plain return as before, its years printed in words', () => {
    const plain = page(
      1,
      [text(LABEL_X, '2025 Income Tax and Benefit Return Summary')],
      [text(LABEL_X, 'Amounts carried from 2024 to 2025')],
      line('Total income', '15000', '53,380.00'),
      line('Net income', '23600', '50,000.00'),
    );
    assert.deepEqual(twoYear([plain]), [
      {
        code: '15000',
        amount: '53380.00',
        year: null,
        kind: PRIMARY,
        flags: [],
        held: false,
        page: 1,
      },
      {
        code: '23600',
        amount: '50000.00',
        year: null,
        kind: PRIMARY,
        flags: [],
        held: false,
        page: 1,
      },
    ]);
  });

  it('reads a titled summary with one amount a line as a plain page', () => {
    const summary = page(
      2,
      [text(LABEL_X, 'T1 summary')],
      line('Total income', '15000', '53,380.00'),
    );
    assert.deepEqual(
      twoYear([summary]).map((row) => [row.amount, row.kind, row.year]),
      [['53380.00', PRIMARY, null]],
    );
  });

  // not main's: pins the plan's controls that main's tests leave green
  it('takes the model’s tax year over the latest year printed', () => {
    const later = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2024', '2025'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([later], '2024').map((row) => [row.year, row.kind]),
      [
        [2024, PRIMARY],
        [2025, COMPARATIVE],
      ],
    );
  });

  // #818: a two-year page's sentence naming a line ("amount from line NNNNN") is no row either
  it('reads no row from a line named in a sentence, in either year’s column', () => {
    const named = (words: string) =>
      page(
        3,
        [text(LABEL_X, 'Two-year comparison')],
        header('2024', '2025'),
        compared(words, '23600', '45,000.00', '50,100.00'),
      );
    assert.deepEqual(twoYear([named('Amount from line')]), []);
    // CR-1: a line joined to a named one by "and" or a comma is named too
    assert.deepEqual(twoYear([named('Amount from lines 15000 and')]), []);
    assert.deepEqual(twoYear([named('Amount from lines 15000,')]), []);
    // control: the same row, its label not ending in "line", reads both years
    assert.deepEqual(
      twoYear([named('Amount from')]).map((row) => [row.code, row.year]),
      [
        ['23600', 2024],
        ['23600', 2025],
      ],
    );
  });

  it('holds a line off the list as off the list, in either year’s column', () => {
    assert.equal(T1_CODES.has('19999'), false);
    const offList = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2024', '2025'),
      compared('Other', '19999', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([offList]).map((row) => [row.kind, row.flags]),
      [
        [COMPARATIVE, [NOT_ON_LIST]],
        // #818: no longer summary-only: the page's header tells the year
        [PRIMARY, [NOT_ON_LIST]],
      ],
    );
  });

  it('reads a line above the year header by rules 1 to 5', () => {
    const headed = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      line('Total income', '15000', '53,380.00'),
      header('2024', '2025'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([headed]).map((row) => [
        row.code,
        row.amount,
        row.year,
        row.kind,
      ]),
      [
        ['15000', '53380.00', null, PRIMARY],
        ['42000', '6705.00', 2024, COMPARATIVE],
        ['42000', '7129.00', 2025, PRIMARY],
      ],
    );
  });

  // #690 CR-2 N2, pinned as it is: a mask on the year header line means no header, so an untitled
  // page is read by rules 1 to 5, last year's amount first. A change to this should be seen.
  it('reads no year header that holds a mask', () => {
    const masked = page(
      3,
      [
        text(LABEL_X, 'Line'),
        text(0.3, 'Jordan', true),
        text(PRIOR_X, '2024'),
        text(THIS_X, '2025'),
      ],
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([masked]).map((row) => [row.amount, row.year, row.kind]),
      [['6705.00', null, PRIMARY]],
    );
  });

  // main's control, kept as a pin: with no title and no header, the comparison's lines are read
  // by rules 1 to 5, the first amount after each code, every one last year's
  it('control: with no rule 6 to read it, a comparison’s first amounts are all last year’s', () => {
    const bare = page(
      3,
      compared('Total income', '15000', '48,000.00', '53,380.00'),
      compared('Net income', '23600', '45,000.00', '50,100.00'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
    );
    assert.deepEqual(
      twoYear([bare]).map((row) => [row.amount, row.year, row.kind]),
      [
        ['48000.00', null, PRIMARY],
        ['45000.00', null, PRIMARY],
        ['6705.00', null, PRIMARY],
      ],
    );
  });

  it('holds each amount rule 6 can’t file with its own sentence, and files the rest by year', () => {
    const between = page(
      3,
      [text(LABEL_X, 'Two-year comparison')],
      header('2024', '2025'),
      compared('Net income', '23600', '45,000.00', '50,100.00'),
      compared('Net federal tax', '42000', '6,705.00', '7,129.00'),
      [
        text(LABEL_X, 'Taxable income'),
        text(COMPARED_CODE_X, '26000'),
        text(0.71, '1,000.00'),
      ],
    );
    const unread = page(
      4,
      [text(LABEL_X, 'Two-year comparison')],
      header('2O24', '2O25'),
      compared('Net income', '23600', '45,000.00', '50,100.00'),
      compared('Total income', '15000', '48,000.00', '53,380.00'),
    );
    const result = t1RowFacts(asDocument([RETURN, between, unread]), {
      read: [taxYear('2025')],
    });
    assert.deepEqual(
      result.facts
        .filter((fact) => fact.pageNumber > 1)
        .map((fact) => [
          fact.fieldName,
          fact.extractedValue,
          fact.column,
          fact.holdReason,
        ]),
      [
        [
          't1.line_23600_net_income',
          '45000.00',
          { kind: 'printed', year: 2024 },
          null,
        ],
        [
          't1.line_23600_net_income',
          '50100.00',
          { kind: 'printed', year: 2025 },
          T1_ROW_HOLDS[OTHER_AMOUNT],
        ],
        [
          't1.line_42000_net_federal_tax',
          '6705.00',
          { kind: 'printed', year: 2024 },
          null,
        ],
        [
          't1.line_42000_net_federal_tax',
          '7129.00',
          { kind: 'printed', year: 2025 },
          // #818: the column's printed year is told, so a value only this page prints isn't held
          null,
        ],
        [
          't1.line_26000_taxable_income',
          '',
          { kind: 'unplaced' },
          T1_ROW_HOLDS[CONFLICT],
        ],
        ...[
          't1.line_23600_net_income',
          't1.line_23600_net_income',
          't1.line_15000_total_income',
          't1.line_15000_total_income',
        ].map((fieldName) => [
          fieldName,
          '',
          { kind: 'unplaced' },
          T1_ROW_HOLDS[YEARS_UNREAD],
        ]),
      ],
    );
    // a plain page's line keeps the document's year: no column at all
    for (const fact of result.facts.filter((one) => one.pageNumber === 1))
      assert.equal('column' in fact, false, fact.fieldName);
  });
});

describe('a T1’s lines as facts', () => {
  it('reads the synthetic T1 with no model: each line named, valued and boxed on its amount', () => {
    const document = asDocument(SYNTHETIC_T1_PAGES);
    const result = t1RowFacts(document);
    // "63,234 56" is no amount by main's money (a box's dollars carry no comma); #818 reads comma
    // dollars with the cents against them, as tax software prints them. A name is the list's (#818).
    assert.deepEqual(
      result.facts.map((fact) => [
        fact.fieldName,
        fact.extractedValue,
        fact.pageNumber,
        fact.holdReason,
      ]),
      [
        ['t1.line_10100_employment_income', '62000.00', 2, null],
        [
          't1.line_12100_interest_and_other_investment_income',
          '1234.56',
          2,
          null,
        ],
        ['t1.line_15000_total_income', '63234.56', 2, null],
        [
          't1.line_20800_registered_retirement_savings_plan_deduction',
          '5000.00',
          2,
          null,
        ],
        ['t1.line_23600_net_income', '58234.56', 2, null],
        ['t1.line_26000_taxable_income', '58234.56', 2, null],
        ['t1.line_48400_refund', '1204.11', 2, null],
      ],
    );
    assert.deepEqual(
      [result.rows, result.notOnList, result.sinShown],
      [7, 0, 0],
    );
    const amount = document.byId.get(idOf(document, '62,000.00'));
    assert.ok(amount !== undefined);
    const fact = result.facts[0];
    for (const key of ['boxX', 'boxY', 'boxWidth', 'boxHeight'] as const)
      assert.ok(Math.abs(fact[key] - amount[key]) < 1e-12, key);
    assert.equal('column' in result.facts[0], false);
  });

  it('holds a line off the list for a person, in words', () => {
    const result = t1RowFacts(
      asDocument([page(1, line('Other deductions', '19999', '450.00'))]),
    );
    assert.deepEqual(
      result.facts.map((fact) => [fact.extractedValue, fact.holdReason]),
      [['450.00', T1_ROW_HOLDS[NOT_ON_LIST]]],
    );
    assert.equal(result.notOnList, 1);
  });

  it('boxes a dollars|cents amount over both its words', () => {
    const document = asDocument([
      page(1, line('Total income', '15000', box(AMOUNT_X, '15000', '00'))),
    ]);
    const [fact] = t1RowFacts(document).facts;
    const dollars = document.words.filter((word) => word.text === '15000')[1];
    const cents = document.words.find((word) => word.text === '00');
    assert.ok(cents !== undefined);
    assert.equal(fact.boxX, dollars.boxX);
    assert.ok(
      Math.abs(fact.boxWidth - (cents.boxX + cents.boxWidth - dollars.boxX)) <
        1e-12,
    );
  });

  // rows made by hand, as if a SIN had reached the words unmasked: the wall drops each
  it('drops a row whose value, amount words or label show a SIN, and counts it', () => {
    assert.ok(SAMPLE_SIN !== undefined);
    const [row] = readT1Rows(
      asDocument([page(1, line('Employment income', '10100', '52,000.00'))]),
    );
    assert.ok(t1RowFact(row) !== undefined);
    const shown: Array<[string, T1Row]> = [
      ['value', { ...row, amount: SAMPLE_SIN }],
      [
        'amount words',
        {
          ...row,
          amountRaw: `${SAMPLE_SIN.slice(0, 3)} ${SAMPLE_SIN.slice(3, 6)} ${SAMPLE_SIN.slice(6)}`,
        },
      ],
      [
        'label',
        {
          ...row,
          labelWords: [{ ...row.labelWords[0], text: SAMPLE_SIN }],
        },
      ],
    ];
    for (const [where, sin] of shown)
      assert.equal(t1RowFact(sin), undefined, where);
    // rule 6's empty amount (#690 CR-2 B1): its value is '', so its printed words and label are its
    // only check
    const empty: T1Row = {
      ...row,
      amount: null,
      flags: [CONFLICT],
      kind: COMPARATIVE,
      year: null,
    };
    assert.equal(t1RowFact(empty)?.extractedValue, '');
    const emptyShown: Array<[string, T1Row]> = [
      [
        'empty amount, amount words',
        {
          ...empty,
          amountRaw: `${SAMPLE_SIN.slice(0, 3)} ${SAMPLE_SIN.slice(3, 6)} ${SAMPLE_SIN.slice(6)}`,
        },
      ],
      [
        'empty amount, label',
        {
          ...empty,
          labelWords: [{ ...row.labelWords[0], text: SAMPLE_SIN }],
        },
      ],
    ];
    for (const [where, sin] of emptyShown)
      assert.equal(t1RowFact(sin), undefined, where);
  });

  it('names a line from the list, whatever its label holds, and never cites a SIN in it', () => {
    const pages = [
      page(1, [
        text(LABEL_X, 'Employment income'),
        text(0.3, 'Jordan', true),
        text(0.4, 'other'),
        text(CODE_X, '10100'),
        text(AMOUNT_X, '52,000.00'),
      ]),
    ];
    const result = t1RowFacts(asDocument(pages));
    assert.deepEqual(
      result.facts.map((fact) => fact.fieldName),
      ['t1.line_10100_employment_income'],
    );
    assert.equal(result.sinShown, 0);
  });

  it('reads one amount, its cents printed, two words at most', () => {
    const words = (...texts: string[]) =>
      asDocument([page(1, [text(AMOUNT_X, texts.join(' '))])]).words;
    assert.deepEqual(amountSpan(words('2,358.00', '36')), {
      amount: '2358.00',
      start: 0,
      end: 1,
    });
    assert.deepEqual(amountSpan(words('2', '358,00')), {
      amount: '2358.00',
      start: 0,
      end: 2,
    });
    assert.equal(amountSpan(words('36')), undefined);
    assert.equal(amountSpan(words('2024', 'Taxable')), undefined);
  });

  // main's test_no_line_code_is_written_outside_the_list_and_the_sum_checks, for this file
  it('writes no line code: the list is the only place one may be', () => {
    const source = readFileSync(
      new URL('../t1-rows.ts', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter((sourceLine) => !sourceLine.trim().startsWith('//'))
      .join('\n');
    assert.deepEqual(source.match(/(?<![\w\\{])\d{5}(?!\d)/g), null);
  });
});

// #988 (CR-1 on #992, product ruling): a page that wasn't read may print a line no read page prints
describe('a line no read page prints, when a page of the file was not read', () => {
  const CODE = '26000';
  const first = page(1, [text(LABEL_X, '2025 Income Tax and Benefit Return')], line('Total income', '15000', '53,380.00'), [text(LABEL_X, '5010-R E (25) Page 1 of 8')]);
  const second = page(2, [text(LABEL_X, 'Step 5')], line('Taxable income', CODE, '50,100.00'), [text(LABEL_X, '5010-R E (25) Page 2 of 8')]);
  const options = {};

  it('is not “not printed” while the page that prints it is read (the control)', () => {
    const outcome = t1LineOutcomes(asDocument([first, second]), options);
    assert.equal([...outcome.read, ...outcome.held].includes(CODE), true);
    assert.equal(outcome.heldPageNotRead, undefined);
  });

  it('ends held, naming the page, when the only page that prints it was not read', () => {
    const outcome = t1LineOutcomes(asDocument([first]), { ...options, unreadPages: [2] });
    assert.equal(outcome.heldPageNotRead?.includes(CODE), true);
    assert.deepEqual(outcome.pagesNotRead, [2]);
    assert.equal(outcome.notPrinted, 0);
    // every code still ends as exactly one outcome
    assert.equal(outcome.read.length + outcome.blank.length + outcome.held.length + (outcome.heldPageNotRead?.length ?? 0), T1_CODES.size);
  });

  it('is “not printed” as before when every page of the file was read', () => {
    const outcome = t1LineOutcomes(asDocument([first]), { ...options, unreadPages: [] });
    assert.equal(outcome.heldPageNotRead, undefined);
    assert.equal(outcome.notPrinted, T1_CODES.size - outcome.read.length - outcome.blank.length - outcome.held.length);
    assert.ok(outcome.notPrinted > 0);
  });
});

// #1012: a sentence naming a line goes on past any joining word, in any language: a code after a
// named one, with only words between, is named too, never a row. Made-up amounts, public codes.
describe('a line number carrying on a sentence about another line is held, never dropped (#1012)', () => {
  // CR-2's shapes on #1019: each word placed by hand, `gap` the space after it; `endingAt` puts a
  // label's last word one space (or `space`) before x, as a label running up to its code
  type Placed = { x: number; words: string; gap?: number };
  const at = (x: number, words: string, gap = GAP): Placed => ({ x, words, gap });
  const width = (words: string): number => {
    const parts = words.split(' ');
    return parts.reduce((sum, part) => sum + CH * [...part].length, 0) + GAP * (parts.length - 1);
  };
  const endingAt = (x: number, words: string): Placed => ({ x: x - GAP - width(words), words });
  const placed = (...lines: Placed[][]): PageWordsFile => {
    const words: PageWordsFile['words'] = [];
    lines.forEach((segs, index) => {
      for (const seg of segs) {
        let x = seg.x;
        for (const word of seg.words.split(' ').filter((part) => part !== '')) {
          words.push({ text: word, line: `p5-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: CH * [...word].length, boxHeight: 0.012, confidence: null });
          x += CH * [...word].length + (seg.gap ?? GAP);
        }
      }
    });
    return { pageNumber: 5, words, text: '', blocks: [], flags: [] };
  };
  const row = (label: string, code: string, amount: string | null): Placed[] => [at(LABEL_X, label), at(CODE_X, code), ...(amount === null ? [] : [at(AMOUNT_X, amount)])];
  const sched3 = (...lines: Placed[][]): Placed[][] => [
    [at(LABEL_X, 'Schedule 3 Capital Gains (or Losses)')],
    row('Total of the amounts above', '19699', '1,250.00'),
    ...lines,
    row('Capital gains reserve', '19700', null),
  ];
  const outcomes = (lines: Placed[][]): string[] =>
    t1RowFacts(asDocument([placed(...lines)])).facts.map((fact) => {
      const code = /line_(\d{5})/.exec(fact.fieldName)?.[1] ?? fact.fieldName;
      if (fact.holdReason === null) return `${code} ${fact.extractedValue === '' ? 'blank' : fact.extractedValue}`;
      const why = fact.holdReason.includes(T1_ROW_HOLDS[IN_SENTENCE]) ? 'held in a sentence' : 'held';
      return `${code} ${why} ${fact.extractedValue}`;
    });
  const twoYear = (label: Placed[]): Placed[][] => [[at(LABEL_X, 'Line Description'), at(0.62, '2024'), at(0.8, '2025')], [...label, at(0.4, '21500'), at(0.62, '70.00'), at(0.8, '75.00')]];
  const inColumn = (label: string, code: string, amount: string) => [row(label, code, amount)];
  const upToCode = (label: string, code: string, amount: string) => [[endingAt(CODE_X, label), at(CODE_X, code), at(AMOUNT_X, amount)]];
  const leaders = (leader: string) => [[at(LABEL_X, 'Amount from line 21400 of your return'), endingAt(CODE_X, leader), at(CODE_X, '21500'), at(AMOUNT_X, '75.00')]];

  // a row's own code: its amount is always kept, clean as on main or held, never gone
  const own: Array<[string, Placed[][], string[]]> = [
    ['code in its column', inColumn('Amount from line 21400 of your return', '21500', '75.00'), ['21500 75.00']],
    ['dot leaders as their own word', leaders('.........'), ['21500 75.00']],
    ['dot leaders glued to the code', [[at(LABEL_X, 'Amount from line 21400 of your return ........21500'), at(AMOUNT_X, '75.00')]], ['21500 75.00']],
    ['the label word glued to the code', [[at(LABEL_X, 'Amount from line 21400 of your return21500'), at(AMOUNT_X, '75.00')]], ['21500 75.00']],
    ['ellipsis leaders', leaders('……'), ['21500 75.00']],
    ['middle-dot leaders', leaders('········'), ['21500 75.00']],
    ['underscore leaders', leaders('________'), ['21500 75.00']],
    ['label up to the code', upToCode('Amount from line 21400 of your return', '21500', '75.00'), ['21500 held in a sentence 75.00']],
    ['French, label up to the code', upToCode('Montant de la ligne 21400 de votre déclaration', '21500', '75.00'), ['21500 held in a sentence 75.00']],
    ['French, code in its column', inColumn('Montant de la ligne 21400 de votre déclaration', '21500', '75.00'), ['21500 75.00']],
    ['a “see line” note, code in its column', inColumn('Other deductions see line 21400 for details', '23200', '75.00'), ['23200 75.00']],
    ['a “see line” note, label up to the code', upToCode('Other deductions see line 21400 for details', '23200', '75.00'), ['23200 held in a sentence 75.00']],
    ['Schedule 1, code in its column', inColumn('Enter the amount from line 15000 Net income', '23600', '45,000.00'), ['23600 45000.00']],
    ['Schedule 9, label up to the code', upToCode('Donations claimed on line 34000 eligible gifts', '34200', '300.00'), ['34200 held in a sentence 300.00']],
    ['two parts, the right one apart from its code', [[at(LABEL_X, 'Enter the amount from line 15000'), at(0.4, 'Net income'), at(CODE_X, '23600'), at(AMOUNT_X, '45,000.00')]], ['23600 45000.00']],
    ['two parts, the right one up to its code', [[at(LABEL_X, 'Enter the amount from line 15000'), endingAt(CODE_X, 'Net income'), at(CODE_X, '23600'), at(AMOUNT_X, '45,000.00')]], ['23600 held in a sentence 45000.00']],
    ['two-year page, label up to the code', twoYear([endingAt(0.4, 'Amount from line 21400 of return')]), ['21500 held in a sentence 70.00', '21500 held in a sentence 75.00']],
    ['two-year page, code in its column', twoYear([at(LABEL_X, 'Amount from line 21400')]), ['21500 70.00', '21500 75.00']],
  ];
  for (const [name, lines, expected] of own)
    it(`a row's own code keeps its amount: ${name}`, () => assert.deepEqual(outcomes(lines).sort(), [...expected].sort()));

  // the bug: the sentence's total never shows as B's sure value; A keeps its own
  const total = (sentence: string, gap = GAP): Placed[][] => sched3([at(LABEL_X, sentence, gap), at(AMOUNT_X, '1,250.00')]);
  const twoSpacesLabel = 'Add the amounts on line 19699 combined';
  const bug: Array<[string, Placed[][]]> = [
    ['“line A combined B”', total('Add the amounts on line 19699 combined 19700')],
    ['a capital “Combined”', total('Add the amounts on line 19699 Combined 19700')],
    ['a hyphenated “up-to”', total('Add the amounts on line 19699 up-to 19700')],
    ['two words, “combined with”', total('Add the amounts on line 19699 combined with 19700')],
    ['“through”', total('Add the amounts on line 19699 through 19700')],
    ['“plus”', total('Add the amounts on line 19699 plus 19700')],
    ['French “jusqu’à”', total('Additionnez les montants de la ligne 19699 jusqu’à 19700')],
    ['two spaces before B', sched3([at(LABEL_X, twoSpacesLabel), at(LABEL_X + width(twoSpacesLabel) + CH * 1.8, '19700'), at(AMOUNT_X, '1,250.00')])],
    ['a tab before B', total('Add the amounts on line 19699 combined 19700', CH * 4)],
    ['wide spacing all through', total('Add the amounts on line 19699 combined 19700', CH * 2.5)],
    ['a comma after the connective', total('Add the amounts on line 19699 combined, 19700')],
    ['a short number between, “of Schedule 3”', total('Add line 19699 of Schedule 3 combined 19700')],
    ['B wrapped onto the next line', sched3([at(LABEL_X, 'Add the amounts on line 19699 combined')], [at(LABEL_X, '19700'), at(AMOUNT_X, '1,250.00')])],
    ['“line” wrapped onto the line before', sched3([at(LABEL_X, 'Add the amounts on')], [at(LABEL_X, 'line 19699 combined 19700'), at(AMOUNT_X, '1,250.00')])],
  ];
  for (const [name, lines] of bug)
    it(`the bug's shape is held, A keeps its amount: ${name}`, () => assert.deepEqual(outcomes(lines).sort(), ['19699 1250.00', '19700 held in a sentence 1250.00']));

  it('holds a third code carried on in the same sentence', () => {
    assert.deepEqual(outcomes(total('Add line 19699 combined 19700 through 12700')).sort(), ['12700 held in a sentence 1250.00', '19699 1250.00']);
  });

  it('leaves what main names or keeps as it was: “and”, a clause mark, a bracket closed, a far code, a year between', () => {
    // "A and B" is named, as before #1012: no row
    assert.deepEqual(outcomes(total('Add the amounts on lines 19699 and 19700')), ['19699 1250.00']);
    // a comma on the named code ends the clause; a bracket closed before the row's own code
    assert.deepEqual(outcomes(upToCode('Taxable dividends included on line 12000, from taxable Canadian corporations', '12010', '500.00')), ['12010 500.00']);
    assert.deepEqual(outcomes(upToCode('Taxable income (line 23600 minus line 25700)', '26000', '45,000.00')), ['26000 45000.00']);
    assert.deepEqual(outcomes(upToCode('Amount (see line 21400) Other deductions', '21500', '75.00')), ['21500 75.00']);
    // a code farther than a tab from the label is in its own column
    assert.deepEqual(outcomes(inColumn('Amount from line 21400 of Form 2 Child care', '21500', '75.00')), ['21500 75.00']);
    // a longer number between (a year) is no sentence of words
    assert.deepEqual(outcomes(upToCode('Amount from line 21400 for 2024 only', '21500', '75.00')), ['21500 75.00']);
  });
});

// #1026: a T1 line is named from the codes list, never from its printed label. A person's name on
// the label row (made up here: "Zorblax") reaches no field name, read by the rules or by the model.
describe('a T1 line’s field name never carries a word off the page', () => {
  const withName = (): DocumentWords =>
    asDocument(
      SYNTHETIC_T1_PAGES.map((one) => ({ ...one, words: one.words.map((word) => (word.text === 'Employment' ? { ...word, text: 'Zorblax' } : word)) })),
    );
  const lineNames = (facts: readonly CheckedFact[]) => facts.map((fact) => fact.fieldName).filter((name) => name.startsWith('t1.line_'));

  it('names a rules-read line by its code and the list’s name', () => {
    const names = lineNames(t1RowFacts(asDocument([page(1, line('Zorblax Quillfeather total income', '15000', '53,380.00'))])).facts);
    assert.ok(names.length > 0);
    assert.equal(names.some((name) => /zorblax|quillfeather/.test(name)), false, names.join(' '));
    assert.ok(names.every((name) => name.startsWith('t1.line_15000_total_income')), names.join(' '));
  });

  it('names a model-read line by the list, and by its code alone in a family with no list of names', () => {
    const document = withName();
    const listed = lineNames(checkFacts(SYNTHETIC_T1_ANSWER, SCHEMA_PACK.T1, document).facts);
    assert.ok(listed.includes('t1.line_10100_employment_income'), listed.join(' '));
    const unlisted = lineNames(checkFacts(SYNTHETIC_T1_ANSWER, { ...SCHEMA_PACK.T1, lineName: undefined }, document).facts);
    assert.ok(unlisted.includes('t1.line_10100'), unlisted.join(' '));
    assert.equal([...listed, ...unlisted].some((name) => /zorblax/.test(name)), false);
  });
});
