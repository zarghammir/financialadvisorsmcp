import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { valueYearFor } from '../../fact-year/fact-year.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { isSinFact } from '../../review/facts-pane-model.ts';
import { isHeld } from '../../review/held-facts.ts';
import { SIN_TOKEN } from '../../sin-gate/sin-rule.ts';
import { documentWords, type DocumentWords, pageLines } from '../document-words.ts';
import { GIFI_CODES, T2_LINES, T2_WORDS, t2Line } from '../line-codes.ts';
import { commaProof, documentLocale, money } from '../normalise-money.ts';
import { answerSchema, SCHEMA_PACK } from '../schema-pack.ts';
import { BLANK_LINE_SENTENCE, type CheckedFact } from '../check-facts.ts';
import {
  AMBIGUOUS_NUMBER,
  ANSWER_NOT_READ,
  COLUMNS_BEFORE_NOT_TRUSTED,
  COLUMNS_NOT_TRUSTED,
  CONFLICT,
  ENTRY_IS_DATE,
  NAME_READ_TWICE,
  NOT_AN_ANSWER,
  NOT_ON_LIST,
  NUMBER_IS_CODE,
  NUMBER_IS_COLUMN_CODE,
  NUMBER_IS_LISTED_CODE,
  NUMBER_IS_NEARBY_CODE,
  NUMBER_IS_RATE,
  NUMBER_MAY_BE_NOTE,
  NUMBER_STARTS_WITH_ZERO,
  noSchedule50,
  PRINTED_NOT_READ,
  PRINTED_TWICE,
  readT2Rows,
  ROW_HOLDS,
  rowFact,
  rowFieldName,
  splitSummaries,
  SUMMARY_ONLY,
  summaryCodes,
  type T2Row,
  t2RowFacts,
  taxYearEnd,
  unusedArea,
  YEAR_END,
  YEAR_END_HOLDS,
  YEAR_UNKNOWN,
} from '../t2-rows.ts';
import { t2RowsAndCcaTable } from '../t2-cca-table.ts';
import { schedulePages } from '../t2-schedule-50.ts';

// main's tests/pipeline/test_t2_rows.py and test_t2_rows_alone.py at 9fe74ef82, ported: synthetic
// word pages built here, no model call. Main's ids are "p1-w1"; here a document's are "w0" on, so
// a word is found by its text. Not ported, and why, is in the PR bodies (#522 PRs 3 and 4).

const CH = 0.006;
const GAP = 0.03;

type Placed = Array<readonly [number, string]>;

const length = (text: string): number => [...text].length;

const pageOf = (pageNumber: number, lines: readonly Placed[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    line.map(([x, text]) => ({
      text,
      line: `p${pageNumber}-l${index + 1}`,
      boxX: x,
      boxY: 0.03 * (index + 1),
      boxWidth: CH * length(text),
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

// main's flow: a printed line's words, a column apart
const flow = (text: string): Placed => {
  const out: Placed = [];
  let x = 0.05;
  for (const word of text.split(' ').filter((part) => part !== '')) {
    out.push([x, word]);
    x += CH * length(word) + GAP;
  }
  return out;
};

// main's page: "~" joins two words half a character apart, as a number printed in groups
const page = (pageNumber: number, ...lines: string[]): PageWordsFile =>
  pageOf(
    pageNumber,
    lines.map((line) => {
      const out: Placed = [];
      let x = 0.05;
      for (const group of line.split(' ').filter((part) => part !== '')) {
        group.split('~').forEach((text, index) => {
          if (index > 0) x -= GAP - CH / 2;
          out.push([x, text]);
          x += CH * length(text) + GAP;
        });
      }
      return out;
    }),
  );

const placed = (pageNumber: number, ...lines: Placed[]): PageWordsFile => pageOf(pageNumber, lines);

const JACKET = 'T2 Corporation Income Tax Return';
const FOOTER = 'T2 E (24)';
const FRENCH_FOOTER = 'T2 F (24)';
const PROOF = 'Total assets 999 1,234,567';
const S1 = 'T2 SCH 1 E (24)';
const LINE_300 = 'Net income 300 52000';
const UNUSED = 'Do not use this area';

const ret = (pageNumber: number, ...lines: string[]): PageWordsFile => page(pageNumber, JACKET, ...lines, FOOTER);
const s1 = (...lines: string[]): PageWordsFile => page(1, 'Schedule 1', ...lines, S1);

const asDocument = (pages: readonly PageWordsFile[]): DocumentWords => documentWords(pages) as DocumentWords;

// the ids of the words printing `text`, in document order
const idsOf = (document: DocumentWords, text: string): string[] =>
  document.words.filter((word) => word.text === text).map((word) => word.id);

type Shaped = {
  schedule: string | null;
  code: string;
  description: string | null;
  amount: string | null;
  flags: string[];
  page: number;
  reference?: string | null;
};

// main's _shape: each row as {schedule, code, description, amount, flags, page}
const read = (pages: readonly PageWordsFile[], skip: (document: DocumentWords) => string[] = () => []): Shaped[] => {
  const document = asDocument(pages);
  return readT2Rows(document, { skip: new Set(skip(document)) }).map((row) => ({
    schedule: row.schedule,
    code: row.code,
    description: row.description,
    amount: row.amount,
    flags: row.flags,
    page: row.page,
    ...(row.reference === undefined ? {} : { reference: row.reference }),
  }));
};

const pairs = (rows: readonly Shaped[]) => rows.map((row) => [row.code, row.amount]);

// rule 8: a year table's columns' left edges, and main's cells: `left` flowed from the margin, then
// each column's words from its edge; "_" prints nothing in its column
const X = [0.55, 0.7, 0.85];
const cells = (left: string, ...columns: string[]): Placed => {
  const out = [...flow(left)];
  columns.forEach((cell, index) => {
    let x = X[index];
    for (const text of cell.split(' ')) {
      if (text !== '_') out.push([x, text]);
      x += CH * (length(text) + 1);
    }
  });
  return out;
};

describe('a T2’s lines (main’s test_t2_rows.py): the rows', () => {
  it('reads a return line as a row with its schedule, description and whole dollars', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '300')));
    assert.deepEqual(read([ret(1, 'Net income or loss for income tax purposes 300 52000')]), [
      { schedule: 'T2', code: '300', description: 'Net income or loss for income tax purposes', amount: '52000', flags: [], page: 1 },
    ]);
  });

  it('reads from the right: a code-shaped amount belongs to the code before it', () => {
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 250', 'Cents too 300 1,250.50')])), [
      ['300', '250'],
      ['300', '1250.50'],
    ]);
  });

  it('reads a number after "line" as a reference, never a code', () => {
    assert.deepEqual(pairs(read([ret(1, 'Amount from line 300 above 360 9000')])), [['360', '9000']]);
  });

  for (const word of ['section', 'Section', 'sections', 'subsection', 'Subsections', 'article', 'Articles']) {
    it(`reads a number after "${word}" as a reference, never a code`, () => {
      assert.deepEqual(pairs(read([ret(1, `Deduction under ${word} 125 9000`, 'Net income 300 52000')])), [['300', '52000']]);
    });
  }

  it('reads a code-shaped word before a percent sign as a rate, never a code', () => {
    assert.deepEqual(pairs(read([ret(1, 'Gross-up 115 % 4500', 'Gross-up 115% 4500', 'Net income 300 52000 9 %')])), [['300', '52000']]);
  });

  it('reads nothing in CRA’s "Do not use this area" box', () => {
    const rows = read([ret(1, 'Net income 300 52000', `${UNUSED} 055 1`, '095 096 1500 898 2000', 'Taxable income 360 41000')]);
    assert.deepEqual(pairs(rows), [
      ['300', '52000'],
      ['360', '41000'],
    ]);
  });

  it('keeps the box to its two lines and four phrase widths', () => {
    const phrase: Placed = UNUSED.split(' ').map((text, index) => [0.05 + 0.02 * index, text]);
    const rows = read([
      placed(
        1,
        flow(JACKET),
        flow('Net income 300 52000'),
        phrase,
        [
          [0.06, '096'],
          [0.12, '1500'],
          [0.7, '360'],
          [0.85, '41000'],
        ],
        flow('Dividends 096 1500'),
        flow(FOOTER),
      ),
    ]);
    assert.deepEqual(pairs(rows), [
      ['300', '52000'],
      ['360', '41000'],
      ['096', '1500'],
    ]);
  });

  // CR-2's P3 N1 on #503: the real boxes print their numbers 3.6 to 3.8 phrase widths from its middle
  for (const [widths, inside] of [
    [3.6, true],
    [3.8, true],
    [3.95, true],
    [4.05, false],
    [4.4, false],
  ] as const) {
    for (const side of [-1, 1]) {
      for (const line of [0, 1]) {
        it(`pins the box’s reach: ${widths} widths, side ${side}, line ${line}, inside ${inside}`, () => {
          const phrase: Placed = UNUSED.split(' ').map((text, index) => [0.45 + 0.02 * index, text]);
          const [first, last] = [phrase[0], phrase[phrase.length - 1]];
          const left = first[0];
          const right = last[0] + CH * length(last[1]);
          const at = (left + right) / 2 + side * widths * (right - left) - CH * 2;
          const number: Placed = [[at, '1500']];
          const lines = line === 0 ? [[...phrase, ...number], [[0.45, 'Net'] as const]] : [phrase, number];
          const document = asDocument([placed(1, ...lines)]);
          const held = unusedArea(pageLines(document.words));
          assert.equal(held.has(idsOf(document, '1500')[0]), inside);
        });
      }
    }
  }

  for (const word of ['Schedule', 'Annexe', 'schedule', 'Sch']) {
    it(`reads "${word} N" as never a code nor an amount`, () => {
      const rows = read([
        ret(1, `${word} 427 page 2`, `Dividend refund 784 see ${word} 3`, `Taxable income see ${word} 9 360 41000`, 'Net income 300 52000'),
      ]);
      assert.deepEqual(pairs(rows), [
        ['360', '41000'],
        ['300', '52000'],
      ]);
    });
  }

  // a checklist's columns: its codes, the answer column's header and ticks, the schedule column
  const [CODE_X, ANSWER_X, TICK_X, ENTRY_X] = [0.857, 0.875, 0.88, 0.91];
  const check = (label: string, code: string, entry: string, tick?: string): Placed => [
    ...flow(label),
    [CODE_X, code],
    ...(tick === undefined ? [] : [[TICK_X, tick] as const]),
    [ENTRY_X, entry],
  ];

  // adapted: main's reference_status is SUGGESTED for a reference, NULL for a date; here the
  // reference is its text, or null for a date. As a fact (main's _reference_row): the entry's text,
  // boxed on its word; a date is empty and held (main's null for a person)
  for (const header of [
    [...flow('Attachments Schedule'), [ANSWER_X, 'Yes'] as const],
    [...flow('Documents joints'), [ANSWER_X, 'Oui'] as const, [0.95, 'Annexe'] as const],
  ]) {
    it(`keeps a checklist’s schedule column as its reference, never money (${header[header.length - 1][1]})`, () => {
      const pages = [
        placed(
          9,
          [...flow('Is the corporation resident'), [0.3, '040'], [0.33, 'Yes'], [0.38, 'No']],
          [...flow('Is it a private corporation'), [0.3, '041'], [0.33, 'No'], [0.36, 'Yes']],
          [...flow('Prior item'), [0.296, '043'], [0.52, '12']],
          header,
          check('Related corporations', '150', '9', 'X'),
          check('Foreign property', '170', 'T1135'),
          check('Dividends paid', '180', '-'),
          check('Date entered', '201', '2024-12-31'),
          check('Item in boxes', '202', '12', '[X]'),
          check('An amount in the column', '300', '1,234,567'),
          [...flow('A sentence'), [0.8, '360'], [0.825, 'amount'], [0.95, '75']],
          flow(FOOTER),
        ),
      ];
      const rows = read(pages);
      assert.deepEqual(
        rows.map((row) => [row.code, row.amount, row.reference]),
        [
          ['043', '12', undefined],
          ['150', null, '9'],
          ['170', null, 'T1135'],
          // #1143: a question's dash is no answer; its line is held, never left out
          ['180', null, undefined],
          ['201', null, null],
          ['202', null, '12'],
          ['300', '1234567', undefined],
          ['360', '75', undefined],
        ],
      );
      assert.ok(rows.filter((row) => row.code !== '043').every((row) => row.schedule === 'T2' && row.flags.length === (row.code === '180' ? 1 : 0)));
      const document = asDocument(pages);
      const facts = t2RowFacts(document);
      // #1023 (PM, 18 Nov): a schedule entry is the form's print, counted and never a value; #1143
      // (11-21): each question's line is held, empty, as no answer is read
      assert.equal(facts.checklistRows, 4);
      assert.deepEqual(
        facts.facts.filter((fact) => fact.fieldName !== 't2_schedule_50.t2_line_043').map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
        [
          ['t2_schedule_50.t2_line_150', '', ROW_HOLDS[NOT_AN_ANSWER]],
          ['t2_schedule_50.t2_line_170', '', ROW_HOLDS[NOT_AN_ANSWER]],
          ['t2_schedule_50.t2_line_180', '', ROW_HOLDS[ANSWER_NOT_READ]],
          ['t2_schedule_50.t2_line_201', '', ROW_HOLDS[NOT_AN_ANSWER]],
          ['t2_schedule_50.t2_line_202', '', ROW_HOLDS[NOT_AN_ANSWER]],
          ['t2_schedule_50.t2_line_300', '1234567.00', null],
          ['t2_schedule_50.t2_line_360', '75.00', null],
        ],
      );
      // rowFact still boxes an entry on its word, never the code's, and holds a date
      const dated = readT2Rows(document).find((candidate) => candidate.code === '201');
      assert.equal(dated === undefined ? undefined : rowFact(dated)?.holdReason, ROW_HOLDS[ENTRY_IS_DATE]);
      const entry = document.words.find((word) => word.text === 'T1135');
      const row = readT2Rows(document).find((candidate) => candidate.reference === 'T1135');
      const fact = row === undefined ? undefined : rowFact(row);
      assert.ok(fact !== undefined && entry !== undefined);
      assert.deepEqual([fact.pageNumber, fact.boxX, fact.boxY], [entry.pageNumber, entry.boxX, entry.boxY]);
      assert.ok(Math.abs(fact.boxWidth - entry.boxWidth) < 1e-9 && Math.abs(fact.boxHeight - entry.boxHeight) < 1e-9);
    });
  }

  for (const printed of [
    'Is the corporation a resident of Canada 040 1 Yes 2 No',
    'Rate 410 15 %',
    'Tax year start 060 2024 01 01',
    'Tax year start 060 2024-01-01',
    'Tax year start 060 20240101',
    'Line with no amount 300',
    'Line with a dash 300 -',
  ]) {
    it(`reads no row for an answer, a rate, a date, a blank or a dash: ${printed}`, () => {
      assert.deepEqual(read([ret(1, printed)]), []);
    });
  }

  for (const [printed, amount] of [
    ['Taxable income 360 12~345', '12345'],
    ['Taxable income 360 412~880', '412880'],
    ['Total assets 999 1~234,56', '1234.56'],
    ['Taxable income 360 (12~345)', '-12345'],
  ]) {
    it(`reads an amount printed in groups whole, and no group is a code: ${printed}`, () => {
      const code = printed.split(' ')[2];
      assert.deepEqual(
        read([ret(1, printed)]).map((row) => [row.code, row.amount, row.flags]),
        [[code, amount, code === '360' ? [] : [NOT_ON_LIST]]],
      );
    });
  }

  it('reads the same digits a column apart as a code and its amount', () => {
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 250')])), [['300', '250']]);
    assert.deepEqual(pairs(read([ret(1, 'Part 4a~360 52000')])), [['360', '52000']]);
    assert.deepEqual(pairs(read([ret(1, 'Taxable income 360 412 880')])), [['412', '880']]);
  });

  for (const printed of ['Taxable income 360 1234~567', 'Taxable income 360 12~34']) {
    it(`leaves a run that is not thousands groups empty and flagged: ${printed}`, () => {
      assert.deepEqual(
        read([ret(1, printed)]).map((row) => [row.code, row.amount, row.flags]),
        [['360', null, [AMBIGUOUS_NUMBER]]],
      );
    });
  }

  it('reads a printed zero as a row', () => {
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 0')])), [['300', '0']]);
  });

  it('flags a code not on its schedule’s list', () => {
    assert.ok(!T2_LINES.has(t2Line('T2', '998')) && !T2_LINES.has(t2Line('3', '300')));
    const rows = read([ret(1, 'Something new 998 75'), page(2, 'Schedule 3', 'Net income 300 75', 'T2 SCH 3 E (24)')]);
    assert.deepEqual(
      rows.map((row) => [row.schedule, row.code, row.flags]),
      [
        ['T2', '998', [NOT_ON_LIST]],
        ['3', '300', [NOT_ON_LIST]],
      ],
    );
  });

  it('gives a page with no form number no schedule, carried from none, its rows flagged', () => {
    const rows = read([page(1, 'Amounts carried 300 75'), ret(2, 'Net income 300 52000'), page(3, 'Taxable income 360 52000')]);
    assert.deepEqual(
      rows.map((row) => [row.schedule, row.code, row.amount, row.flags]),
      [
        [null, '300', '75', [NOT_ON_LIST]],
        ['T2', '300', '52000', []],
        [null, '360', '52000', [NOT_ON_LIST]],
      ],
    );
  });

  it('names a page’s schedule by its form number over one its first lines cite', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '360')) && !T2_LINES.has(t2Line('8', '360')) && T2_LINES.has(t2Line('1', '300')));
    const rows = read([
      page(1, 'Attach Schedule 8 when you claim it', 'Taxable income 360 52000', 'T2 E (24)'),
      page(2, 'Net income 300 75', 'T2 SCH 1 E (24)'),
      page(3, 'Annexe 3', 'Revenu net 300 75', 'T2 SCH 1 F (24)'),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.schedule, row.code, row.flags]),
      [
        ['T2', '360', []],
        ['1', '300', []],
        ['1', '300', []],
      ],
    );
  });

  const FIVE_YEARS = [flow('Five-year comparative'), cells('Year', '2024', '2023', '2022'), cells('Net income 300', '52000', '48000', '41000')];
  for (const [name, after, amounts] of [
    ['no form footer', page(2, 'Summary of the return', 'Net income 300 52000'), ['52000']],
    ['each year’s column (rule 8)', placed(2, ...FIVE_YEARS), ['52000', '48000', '41000']],
    ['a comparison heading', page(2, 'Schedule 1 comparison', 'Net income 300 52000 48000'), ['52000']],
  ] as const) {
    it(`never puts a summary or comparison after a schedule page under that schedule: ${name}`, () => {
      assert.ok(T2_LINES.has(t2Line('1', '300')));
      const rows = read([page(1, 'Schedule 1', 'Net income 300 52000', S1), after]);
      assert.deepEqual(
        rows.map((row) => [row.page, row.schedule, row.code, row.amount, row.flags]),
        [[1, '1', '300', '52000', []], ...amounts.map((amount) => [2, null, '300', amount, [NOT_ON_LIST]])],
      );
    });
  }

  for (const named of [
    ['Holder 300 75', 'T2 SCH 50 E (24)'],
    ['Annexe 50', 'Holder 300 75'],
  ]) {
    it(`never reads a page naming Schedule 50, and gives the page after no schedule: ${named.join(' / ')}`, () => {
      const pages = [ret(1, 'Net income 300 52000'), page(2, ...named), page(3, 'Amounts 300 75')];
      assert.deepEqual(schedulePages(pages), []);
      assert.deepEqual(
        read(pages).map((row) => [row.page, row.schedule, row.flags]),
        [
          [1, 'T2', []],
          [3, null, [NOT_ON_LIST]],
        ],
      );
    });
  }

  it('lets a masked form number name nothing', () => {
    const footer = page(1, 'Net income 300 75', S1);
    // withheld by id, digits kept; and masked as the gate stores it
    assert.deepEqual(
      read([footer], (document) => [document.words[document.words.length - 3].id]).map((row) => [row.schedule, row.flags]),
      [[null, [NOT_ON_LIST]]],
    );
    const masked = { ...footer, words: footer.words.map((word, index) => (index === footer.words.length - 3 ? { ...word, text: SIN_TOKEN } : word)) };
    assert.deepEqual(
      read([masked]).map((row) => [row.schedule, row.flags]),
      [[null, [NOT_ON_LIST]]],
    );
  });

  it('reads a GIFI page’s 4-digit codes, this year’s column and last year’s, and no year header after it', () => {
    assert.ok(GIFI_CODES.has('8000') && GIFI_CODES.has('8518'));
    const rows = read([
      placed(1, flow('Schedule 125'), cells('Description GIFI', '2024', '2023'), cells('Trade sales 8000', '1,000,000', '900,000'), flow('T2 SCH 125 E (24)')),
      page(2, 'Cost of sales 8518 45,678 41,000'),
    ]);
    assert.deepEqual(
      rows.map((row) => [row.schedule, row.code, row.amount, row.flags]),
      [
        ['125', '8000', '1000000', []],
        ['125', '8000', '900000', []], // last year's column: its own row (rule 8)
        [null, '8518', '45678', [NOT_ON_LIST]], // no header, no carry: the first only
      ],
    );
  });
});

describe('a T2’s lines: the document’s own amounts decide "12,345" (PM 11-04)', () => {
  it('reads one comma and 3 digits when the document shows thousands commas', () => {
    const rows = read([ret(1, 'Taxable income 360 412,880', PROOF)]);
    assert.deepEqual(pairs(rows), [
      ['360', '412880'],
      ['999', '1234567'],
    ]);
    assert.deepEqual(rows[0].flags, []);
  });

  // #1044: a French code proves nothing, and a decimal comma vetoes an English one
  for (const [other, amount, foot] of [
    ['Total assets 999 1234567', '1234567', FRENCH_FOOTER],
    ['Total assets 999 1,234,567 rate 12,5', '1234567', FOOTER],
    ['Total assets 999 1~234,56', '1234.56', FOOTER],
  ]) {
    it(`leaves one comma and 3 digits empty and flagged with no proof: ${other}, ${foot}`, () => {
      const rows = read([page(1, JACKET, 'Taxable income 360 412,880', other, foot)]);
      assert.deepEqual([rows[0].code, rows[0].amount, rows[0].flags], ['360', null, [AMBIGUOUS_NUMBER]]);
      assert.deepEqual([rows[1].code, rows[1].amount], ['999', amount]);
    });
  }

  it('ports comma_proof and document_locale', () => {
    assert.ok(commaProof([['1,234,567']]) && commaProof([['(1,234.56)']]));
    assert.equal(commaProof([['412,880']]), false);
    assert.equal(commaProof([['1,234,567'], ['12,5']]), false);
    assert.equal(commaProof([['1,234,567'], ['1.234,56']]), false);
    assert.equal(commaProof([['1,234,567', '1', '234,56']]), false);
    assert.equal(documentLocale('412,880', true), 'en');
    assert.equal(documentLocale('(412,880)', true), 'en');
    assert.equal(documentLocale('412,880', false), null);
    for (const other of ['1,234.56', '1.234', '250', '1,234,567']) assert.equal(documentLocale(other, true), null);
  });

  it('reads money as main’s money does, and never rounds', () => {
    assert.equal(money('412,880', { locale: 'en' }), '412880');
    assert.equal(money('412,880', { locale: 'fr' }), null);
    assert.equal(money('412,880'), null);
    assert.equal(money('(12 345)'), '-12345');
    assert.equal(money('$1,250.50'), '1250.50');
    assert.equal(money('98450 00', { splitBox: true }), '98450.00');
    assert.equal(money('1.234'), null);
    assert.equal(money('12.345,67'), '12345.67');
    assert.equal(money('1,234.567'), null);
    assert.equal(money('100 USD CAD'), null);
  });
});

describe('a T2’s lines: never Schedule 50’s pages, never a SIN (PM 11-04)', () => {
  const SCHEDULE_50 = page(2, 'Schedule 50 Shareholder information', 'Name of shareholder 100 200 300 350 400 500', 'Holder one 400 1,234');

  it('never reads Schedule 50’s pages for rows', () => {
    const runOn = page(3, 'Name of shareholder 100 200 300 350 400 500', 'Holder two 400 5,678');
    assert.deepEqual(
      schedulePages([SCHEDULE_50, runOn]).map((found) => found.pageNumber),
      [2, 3],
    );
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 52000'), SCHEDULE_50, runOn])), [['300', '52000']]);
  });

  it('never reads a page sent as Schedule 50’s, even one this page test would miss', () => {
    const pages = [ret(1, 'Net income 300 52000'), page(2, 'Amounts 300 75')];
    const document = asDocument(pages);
    assert.deepEqual(
      readT2Rows(document, { skipPages: new Set([2]) }).map((row) => row.page),
      [1],
    );
    assert.deepEqual(
      t2RowFacts(document, { skipPages: new Set([2]) }).facts.map((fact) => fact.pageNumber),
      [1],
    );
  });

  // a synthetic SIN (it passes Luhn): on a page the AI is never sent, nothing withheld it
  it('never reads a SIN-shaped run the masker missed as a code and an amount', () => {
    assert.deepEqual(pairs(read([ret(1, 'Holder 046 454 286', 'Net income 300 52000')])), [['300', '52000']]);
    assert.deepEqual(read([ret(1, 'Holder 046 454 286')]), []);
  });

  it('ends what a masked or withheld word meets', () => {
    const pages = [ret(1, 'Net income 300 52000', 'Taxable income 360 41000')];
    const masked = pages.map((one) => ({ ...one, words: one.words.map((word) => (word.text === '41000' ? { ...word, text: SIN_TOKEN } : word)) }));
    assert.deepEqual(pairs(read(masked)), [['300', '52000']]);
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 52000')], (document) => idsOf(document, '52000'))), []);
  });

  // adapted: main's test reads its schema; here the rows are no model field, never SIN-handled
  it('gives the rows no SIN handling and no place in the Schedule 50 request', () => {
    const T2 = SCHEMA_PACK.T2;
    assert.equal(T2.lines, 'parties');
    // the rows and Schedule 8's class table, read beside them
    assert.equal(T2.rows, t2RowsAndCcaTable);
    assert.equal(T2.rowsAlone, noSchedule50);
    // #650: T1's rows are read only beside the model's, as WEALFLOW_T1_LINES says
    assert.equal(SCHEMA_PACK.T1.rowsBesideModel, true);
    assert.equal(SCHEMA_PACK.NOA.rows, undefined);
    const properties = Object.keys((answerSchema(T2) as { properties: Record<string, unknown> }).properties);
    assert.equal(properties.includes('lines'), false);
    const rows = readT2Rows(asDocument([ret(1, 'Net income 300 52000', 'Social insurance 360 41000', 'Sin 361 5')]));
    for (const row of rows) assert.equal(isSinFact(rowFieldName(row)), false, row.code);
  });

  // a synthetic SIN, as one word and in groups: rule 6 bars the run before any row reads it, so
  // the per-row SIN check after it (sinShown) is a second wall that finds none here
  it('never makes a fact of a SIN-shaped amount', () => {
    for (const printed of ['Holder 360 046454286', 'Holder 360 046~454~286', 'Holder 360 046,454,286']) {
      const read = t2RowFacts(asDocument([ret(1, 'Net income 300 52000', printed)]));
      assert.deepEqual(
        read.facts.map((fact) => fact.extractedValue),
        ['52000.00'],
      );
      assert.equal(read.sinShown, 0);
    }
  });

  it('ports the source rule: no line code is written in the rows’ code', () => {
    const source = readFileSync(new URL('../t2-rows.ts', import.meta.url), 'utf8');
    const misplaced = source
      .split('\n')
      .map((text, index) => [index + 1, text.replace(/\/\/.*$/, '')] as const)
      // two lists of schedules and a date range, never a line code
      .filter(([, text]) => !text.startsWith('export const GIFI_SCHEDULES') && !text.startsWith('const YEAR_END_LOW') && /(['"`])\d{3,4}\1|(?<![\w\\.{,])\d{3,4}(?![\w},])/.test(text))
      .map(([line]) => line);
    assert.deepEqual(misplaced, []);
  });
});

describe('a T2’s lines: a code the page prints as a reference (rule 2)', () => {
  it('reads the net income line’s glued "plusline" as a reference, and line 500 once', () => {
    const rows = read([s1('Provision for income tax 101 2000', 'Total of lines 101 to 499 500 3000', 'Amount A plusline 500 minusline 510 52000')]);
    assert.deepEqual(pairs(rows), [
      ['101', '2000'],
      ['500', '3000'],
    ]);
    assert.ok(rows.every((row) => !row.flags.includes(PRINTED_TWICE)));
  });

  for (const glued of ['plusline', 'PlusLine', 'fromline', 'minuslines', 'etligne', '(lines', '1line', '*line']) {
    it(`reads "line" glued to an operator or a non-letter as a reference: ${glued}`, () => {
      assert.deepEqual(read([s1(`Amount A ${glued} 500 52000`)]), []);
    });
  }

  for (const word of ['deadline', 'Online', 'baseline', 'lines5']) {
    it(`reads a plain word ending in "line" as no reference: ${word}`, () => {
      assert.deepEqual(pairs(read([s1(`Filed ${word} 500 52000`)])), [['500', '52000']]);
    });
  }

  const LISTS = [
    'lines 101, 120 and 135',
    'lines 101, 135',
    'lines 101 , 120 et 135',
    'lignes 101 à 135',
    'lines 101 to 135',
    'lines 101 + 135 - 120',
    'lines 101, 120 or 135',
    '(lines 101 and 135',
  ];

  for (const listed of LISTS) {
    it(`reads every item of a list a reference opens as a reference: ${listed}`, () => {
      assert.deepEqual(pairs(read([s1(`Subtotal of ${listed} 199 9000`)])), [['199', '9000']]);
    });

    it(`never gives a list’s last item the amount printed after it: ${listed}`, () => {
      assert.deepEqual(read([s1(`Subtotal of ${listed} 9000`)]), []);
    });
  }

  for (const line of ['Additions and 500 52000', 'Additions , 500 52000', 'From 500 52000', 'See line total and 500 52000']) {
    it(`opens no list at a joiner or a comma with no reference before it: ${line}`, () => {
      assert.deepEqual(pairs(read([s1(line)])), [['500', '52000']]);
    });
  }

  it('ends a reference list at a masked word', () => {
    assert.deepEqual(pairs(read([s1('Subtotal of lines 101 and 135 7000')], (document) => idsOf(document, 'and'))), [['135', '7000']]);
  });

  it('keeps one code printed as two rows’ code on one page, both flagged and held one by one', () => {
    const pages = [s1('Total additions 500 3000', 'Additions carried 500 52000'), page(2, 'Other 500 7', S1)];
    const rows = read(pages);
    assert.deepEqual(pairs(rows), [
      ['500', '3000'],
      ['500', '52000'],
      ['500', '7'],
    ]);
    assert.deepEqual(
      rows.map((row) => row.flags.includes(PRINTED_TWICE)),
      [true, true, false],
    );
    const facts = t2RowFacts(asDocument(pages)).facts;
    assert.deepEqual(
      facts.map((fact) => isHeld(fact)),
      [true, true, false],
    );
  });

  it('reads a date printed one digit a box after any code as never money', () => {
    // #1143: line 070 is a yes or no question, so it is held, empty, never left out
    assert.deepEqual(pairs(read([ret(1, 'Date of incorporation 070 2 0 1 9 0 6 1 5')])), [['070', null]]);
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 5')])), [['300', '5']]);
  });
});

describe('a T2’s lines read alone (main’s test_t2_rows_alone.py)', () => {
  const LINE = 'Net income or loss for income tax purposes 300 52000';
  const missedSchedule50 = (pageNumber: number) => page(pageNumber, 'Continued', 'T2 SCH 50 E (24)');

  it('reads a T2 with no Schedule 50 alone', () => {
    assert.equal(noSchedule50(asDocument([ret(1, LINE)])), true);
  });

  it('never reads alone a Schedule 50 printed but missed by the page test', () => {
    const pages = [ret(1, LINE), missedSchedule50(2)];
    assert.deepEqual(schedulePages(pages), []);
    assert.equal(noSchedule50(asDocument(pages)), false);
    assert.equal(noSchedule50(asDocument([ret(1, LINE), page(2, 'Annexe 50', 'Continued')])), false);
  });

  // the form number alone, past the title's first lines: only rule 1's footer test names it
  it('never reads alone a long page whose footer alone names Schedule 50', () => {
    const long = page(2, 'Continued', 'Notes', 'More notes', 'Still more', 'And more', 'Last notes', 'End of notes', 'T2 SCH 50 E (24)');
    const pages = [ret(1, LINE), long];
    assert.deepEqual(schedulePages(pages), []);
    assert.equal(noSchedule50(asDocument(pages)), false);
  });

  it('never reads alone a T2 whose Schedule 50 the page test finds', () => {
    const schedule = page(2, 'Schedule 50 Shareholder information', 'Name of shareholder 100 200 300 350 400 500');
    assert.equal(noSchedule50(asDocument([ret(1, LINE), schedule])), false);
  });

  it('control: a masked "50" names no schedule, so the rows may read alone', () => {
    const pages = [ret(1, LINE), missedSchedule50(2)];
    const masked = pages.map((one) => ({ ...one, words: one.words.map((word) => (word.text === '50' ? { ...word, text: SIN_TOKEN } : word)) }));
    assert.equal(noSchedule50(asDocument(masked)), true);
  });
});

describe('a T2’s lines as facts', () => {
  it('names each by its form and its line, values in cents form, page and box from the amount', () => {
    const pages = [ret(1, LINE_300), page(2, 'Schedule 3', 'Dividends 300 75', 'T2 SCH 3 E (24)'), page(3, 'Totals 360 (1,000.00)')];
    const document = asDocument(pages);
    const read = t2RowFacts(document);
    assert.deepEqual(
      read.facts.map(({ fieldName, extractedValue, pageNumber, confidence }) => ({ fieldName, extractedValue, pageNumber, confidence })),
      [
        { fieldName: 't2_schedule_50.t2_line_300', extractedValue: '52000.00', pageNumber: 1, confidence: null },
        { fieldName: 't2_schedule_50.schedule_3_line_300', extractedValue: '75.00', pageNumber: 2, confidence: null },
        { fieldName: 't2_schedule_50.line_360', extractedValue: '-1000.00', pageNumber: 3, confidence: null },
      ],
    );
    const amount = document.words.find((word) => word.text === '52000');
    const box = [read.facts[0].boxX, read.facts[0].boxY, read.facts[0].boxWidth, read.facts[0].boxHeight];
    [amount?.boxX, amount?.boxY, amount?.boxWidth, amount?.boxHeight].forEach((expected, index) => assert.ok(Math.abs(box[index] - (expected ?? -1)) < 1e-9));
    assert.deepEqual(
      read.facts.map((fact) => isHeld(fact)),
      [false, true, true],
    );
  });

  it('gives an ambiguous amount an empty value, held, never a guess', () => {
    const read = t2RowFacts(asDocument([page(1, JACKET, 'Taxable income 360 412,880', FRENCH_FOOTER)]));
    assert.deepEqual(
      read.facts.map((fact) => [fact.extractedValue, isHeld(fact)]),
      [['', true]],
    );
  });
});


// -- rule 8: the year each amount is printed under (the owner, 11-05, ticket 2) ------------------

const S125 = 'T2 SCH 125 E (24)';
const END = '2025-12-31'; // the return's tax year end, as the model read it
const TODAY = '2026-10-20'; // main's test_extract_step.TODAY

const gifiPage = (pageNumber: number, header: readonly string[], lines: ReadonlyArray<readonly string[]>, footer = S125): PageWordsFile =>
  placed(pageNumber, flow(`Tax year end ${END}`), cells('Description GIFI', ...header), ...lines.map(([left, ...columns]) => cells(left, ...columns)), flow(footer));

// main's ended: the model's tax year end, citing the word that prints `text`
const ended = (document: DocumentWords, text: string): CheckedFact => {
  const word = document.words.find((candidate) => candidate.text === text);
  assert.ok(word !== undefined, text);
  const { pageNumber, boxX, boxY, boxWidth, boxHeight } = word;
  return { fieldName: YEAR_END, extractedValue: text, pageNumber, boxX, boxY, boxWidth, boxHeight, confidence: null, holdReason: null };
};

// the rows with rule 9's year, as t2RowFacts reads them
const yearRows = (pages: readonly PageWordsFile[], end?: string): T2Row[] => {
  const document = asDocument(pages);
  const { ownYear } = taxYearEnd(document, { read: end === undefined ? [] : [ended(document, end)], today: TODAY });
  return readT2Rows(document, { ownYear });
};

// main's years: each row as [code, amount, year, column kind, amount's null reason, amount's flags]
const years = (pages: readonly PageWordsFile[], end?: string) =>
  yearRows(pages, end).map((row) => [
    row.code,
    row.amount,
    row.year.value === null ? null : String(row.year.value),
    row.year.kind,
    row.reason,
    row.flags.filter((flag) => flag === AMBIGUOUS_NUMBER || flag === CONFLICT),
  ]);

describe('a T2’s lines: the year each amount is printed under (rule 8)', () => {
  for (const header of [
    ['Current fiscal year', 'Previous fiscal year'],
    ['Exercice courant', 'Exercice précédent'],
    ['2025', '2024'],
    ['2025/12/31', '2024/12/31'],
  ]) {
    it(`gives each amount its column’s year, and an empty column is blank, never 0: ${header.join(' / ')}`, () => {
      assert.ok(['8000', '8518', '8299'].every((code) => GIFI_CODES.has(code)));
      const rows = years(
        [
          gifiPage(1, header, [
            ['Trade sales 8000', '1,000,000', '900,000'],
            ['Cost of sales 8518', '-', '41,000'], // a dash this year: blank
            ['Other revenue 8299', '0', '_'], // a printed 0, last year's left empty
          ]),
        ],
        END,
      );
      assert.deepEqual(rows, [
        ['8000', '1000000', '2025', 'primary', null, []],
        ['8000', '900000', '2024', 'comparative', null, []],
        ['8518', null, '2025', 'primary', 'blank', []],
        ['8518', '41000', '2024', 'comparative', null, []],
        ['8299', '0', '2025', 'primary', null, []],
        ['8299', null, '2024', 'comparative', 'blank', []],
      ]);
    });
  }

  // adapted: main cites each row's year on its header or the tax year end; here the year is the
  // column #620 files the value under
  it('files a column named in words by the document’s year, and a page with no header as the document’s', () => {
    const pages = [gifiPage(1, ['Current year', 'Previous year'], [['Trade sales 8000', '100', '90']]), ret(2, 'Net income 300 52000')];
    assert.deepEqual(
      yearRows(pages, END).map((row) => [row.year.value, row.column]),
      [
        [2025, { kind: 'own' }],
        [2024, { kind: 'prior' }],
        [2025, { kind: 'own' }],
      ],
    );
  });

  it('gives a year printed over a column that year, as its own', () => {
    const rows = yearRows([gifiPage(1, ['2025', '2024'], [['Trade sales 8000', '100', '90']])]);
    assert.deepEqual(
      rows.map((row) => [row.year.value, row.column]),
      [
        [2025, { kind: 'printed', year: 2025 }],
        [2024, { kind: 'printed', year: 2024 }],
      ],
    );
  });

  it('reads a lone date or a sentence ending in "this year" as no header', () => {
    const rows = years(
      [
        placed(
          1,
          flow(`Tax year end ${END}`),
          cells('', '2024/12/31'), // a date alone on its line: a date, not a column
          flow('Is this the first return filed this year'), // one name, after other words
          cells('Net income 300', '52000', '48000'),
          flow('T2 E (24)'),
        ),
      ],
      END,
    );
    assert.deepEqual(rows, [['300', '52000', '2025', 'primary', null, []]]); // no header: the first only
  });

  it('gives one column named alone its amounts', () => {
    const rows = years([placed(1, flow(`Tax year end ${END}`), cells('', '_', 'Previous fiscal year'), cells('Dividends 320', '_', '7000'), flow(S1))], END);
    assert.deepEqual(rows, [['320', '7000', '2024', 'comparative', null, []]]);
  });

  const GAP_X = 0.66; // between X[0]'s column and X[1]'s: an amount over neither
  // the team (11-06; D3 rule 4): a page whose own amounts land off its columns has columns not to
  // trust, so none of its amounts takes one, and no amount is a conflict
  it('reads a page where an amount lands off its columns whole as with no header: between two columns', () => {
    const astray: Placed = [...flow('Net income 300'), [GAP_X, '52000'], [X[1], '48000']];
    const rows = years([placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Dividends 320', '7000', '6000'), astray, flow(S1))], END);
    assert.deepEqual(rows, [
      ['320', '7000', '2025', 'primary', null, []],
      ['300', '52000', '2025', 'primary', null, []],
    ]);
  });

  // changed with the advisor's audit of a real T2 (the coordinator, 11-20): a page naming only last
  // year's column prints the return's own amounts in the unnamed column left of it, so both are read
  it('reads the return’s own amounts left of a lone column naming last year, and that column’s as last year’s', () => {
    const rows = years(
      [placed(1, flow(`Tax year end ${END}`), cells('', '_', 'Previous fiscal year'), cells('Dividends 320', '7000', '6000'), cells('Net income 300', '52000', '48000'), flow(S1))],
      END,
    );
    assert.deepEqual(rows, [
      ['320', '7000', '2025', 'primary', null, []],
      ['320', '6000', '2024', 'comparative', null, []],
      ['300', '52000', '2025', 'primary', null, []],
      ['300', '48000', '2024', 'comparative', null, []],
    ]);
  });

  it('carries no columns to the page after one that fell back', () => {
    assert.ok(GIFI_CODES.has('8910'));
    const first = placed(
      1,
      flow(`Tax year end ${END}`),
      cells('Description GIFI', 'Current year', 'Previous year'),
      [...flow('Trade sales 8000'), [GAP_X, '100'], [X[1], '90']], // off its columns
      flow(S125),
    );
    const rest = placed(2, cells('Rent 8910', '12000', '11000'), flow(S125)); // same form, no header
    assert.deepEqual(years([first, rest], END), [
      ['8000', '100', '2025', 'primary', null, []],
      ['8910', '12000', '2025', 'primary', null, []], // no carry from a page that fell back
    ]);
  });

  // CR-1's N2 on main's #494: read as a header, the line's own row would be lost
  it('reads a code line ending in two year-shaped amounts as a row, never a header', () => {
    assert.ok(GIFI_CODES.has('8000') && GIFI_CODES.has('8910'));
    const rows = years(
      [placed(1, flow(`Tax year end ${END}`), cells('Trade sales 8000', '2015', '2009'), cells('Rent 8910', '12000', '11000'), flow(S125))],
      END,
    );
    assert.deepEqual(rows, [
      ['8000', '2015', '2025', 'primary', null, []], // no header: the first amount only
      ['8910', '12000', '2025', 'primary', null, []],
    ]);
  });

  it('never reads a code-shaped amount under a column as a code', () => {
    assert.ok(T2_LINES.has(t2Line('1', '300')));
    const rows = years([placed(1, flow(`Tax year end ${END}`), cells('', 'Current year', 'Previous year'), cells('Net income 300', '250', '240'), flow(S1))], END);
    assert.deepEqual(rows, [
      ['300', '250', '2025', 'primary', null, []],
      ['300', '240', '2024', 'comparative', null, []],
    ]);
  });

  it('keeps a continuation page’s columns, and another form never does', () => {
    assert.ok(GIFI_CODES.has('8910'));
    const first = gifiPage(1, ['Current year', 'Previous year'], [['Trade sales 8000', '100', '90']]);
    const rest = placed(2, cells('Rent 8910', '1200', '1100'), flow(S125)); // same form, no header
    const other = placed(3, cells('Net income 300', '52000', '48000'), flow(S1));
    assert.deepEqual(years([first, rest, other], END).slice(2), [
      ['8910', '1200', '2025', 'primary', null, []],
      ['8910', '1100', '2024', 'comparative', null, []],
      ['300', '52000', '2025', 'primary', null, []], // another form: no carry, the first only
    ]);
  });

  // the team’s ruling (11-05, CR-1's B1 on main's year check): an earlier year's amount whose year is
  // unknown is for a person, never the document's year, never the return's column
  it('gives a column in words no year with no tax year end, and last year’s amount no value', () => {
    const lone = gifiPage(1, ['Current year', 'Previous year'], [
      ['Trade sales 8000', '100', '90'],
      ['Rental revenue 8141', '70', '_'], // last year's cell empty: a blank, still no value
    ]);
    assert.deepEqual(years([lone]), [
      ['8000', '100', null, 'primary', null, []],
      ['8000', null, null, 'comparative', 'unreadable', []],
      ['8141', '70', null, 'primary', null, []],
      ['8141', null, null, 'comparative', 'blank', []],
    ]);
    // adapted: main's null for a person is an empty value held here, on its page and its words
    const read = t2RowFacts(asDocument([lone]), { today: TODAY });
    assert.deepEqual(
      read.facts.map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber, fact.boxWidth > 0]),
      [
        ['100.00', null, 1, true],
        ['', ROW_HOLDS[YEAR_UNKNOWN], 1, true],
        ['70.00', null, 1, true],
      ],
    );
    assert.equal(read.blankColumns, 1);
  });

  it('changes nothing for columns that name no year', () => {
    const rows = years([placed(1, flow(`Tax year end ${END}`), cells('Class', 'Opening', 'Additions'), cells('Net income 300', '52000', '48000'), flow(S1))], END);
    assert.deepEqual(rows, [['300', '52000', '2025', 'primary', null, []]]);
  });

  it('gives a checklist reference row the return’s year', () => {
    const rows = years([ret(1, `Tax year end ${END}`, 'Attachments Yes Schedule', 'Is a schedule attached 150 X 9')], END);
    assert.deepEqual(
      rows.map((row) => row[0]),
      ['150'],
    );
    assert.deepEqual(rows[0].slice(2, 4), ['2025', 'primary']);
  });

  it('reads one code word into two year columns as printed once', () => {
    const rows = years([placed(1, flow('Schedule 1'), cells('', '2025', '2024'), cells('Total additions 500', '3000', '2900'), flow(S1))]);
    assert.deepEqual(
      rows.map(([code, amount, year]) => [code, amount, year]),
      [
        ['500', '3000', '2025'],
        ['500', '2900', '2024'],
      ],
    );
    assert.ok(yearRows([placed(1, flow('Schedule 1'), cells('', '2025', '2024'), cells('Total additions 500', '3000', '2900'), flow(S1))]).every((row) => !row.flags.includes(PRINTED_TWICE)));
  });

  // two amounts under one column are a conflict, so the page's columns are not to trust
  it('reads a page with two amounts under one column again as with no header', () => {
    const rows = yearRows([placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), [...cells('Net income 300', '52000'), [X[0] + 0.04, '48000']], cells('Dividends 320', '_', '7000'), flow(S1))], END);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.state, row.column]),
      [
        ['300', '52000', 'read', { kind: 'unplaced' }],
        ['320', '7000', 'read', { kind: 'unplaced' }],
      ],
    );
  });
});

// -- rule 9: the tax year end, read with no AI (the team, 11-06, D4) --------------------------------

const PERIOD = 'To which tax year does this return apply?'; // never what finds it: the code does
const SHAPES: Readonly<Record<string, (date: string) => string>> = {
  'one digit a box': (date) => [...date.replace(/-/g, '')].join(' '),
  spaced: (date) => date.replace(/-/g, ' '),
  'one run': (date) => date.replace(/-/g, ''),
  dashes: (date) => date,
  slashes: (date) => date.replace(/-/g, '/'),
};

// the return's page printing its tax year: line 060's date, then line 061's
const taxYear = (start: string, end: string, footer = FOOTER, pageNumber = 1): PageWordsFile => page(pageNumber, JACKET, `${PERIOD} 060 ${start} 061 ${end}`, footer);

// main's year_end: the tax year end rule 9 decides (none: the model's stands), and the rows
const yearEndOf = (pages: readonly PageWordsFile[], { model, skip = () => [] }: { model?: string; skip?: (document: DocumentWords) => string[] } = {}) => {
  const document = asDocument(pages);
  const { ownYear, yearEnd } = taxYearEnd(document, { read: model === undefined ? [] : [ended(document, model)], today: TODAY, skip: new Set(skip(document)) });
  return { end: yearEnd, rows: readT2Rows(document, { ownYear }), document };
};

// the box of the words after line 061's code, `count` of them
const digitsBox = (document: DocumentWords, count: number) => {
  const at = document.words.findIndex((word) => word.text === '061');
  const words = document.words.slice(at + 1, at + 1 + count);
  const left = Math.min(...words.map((word) => word.boxX));
  return [left, Math.max(...words.map((word) => word.boxX + word.boxWidth)) - left];
};

describe('a T2’s lines: the tax year end read with no AI (rule 9)', () => {
  for (const [shape, printed] of Object.entries(SHAPES)) {
    it(`reads the tax year end as the date after its code in any printed shape: ${shape}`, () => {
      const { end, rows, document } = yearEndOf([taxYear(printed('2025-01-01'), printed('2025-12-31'))]);
      assert.ok(end !== undefined);
      assert.deepEqual([end.fieldName, end.extractedValue, end.holdReason, end.pageNumber], [YEAR_END, '2025-12-31', null, 1]);
      // cited on its digits (adapted: a fact here has a box, not word ids)
      const [left, width] = digitsBox(document, printed('2025-12-31').split(' ').length);
      assert.ok(Math.abs(end.boxX - left) < 1e-9 && Math.abs(end.boxWidth - width) < 1e-9);
      assert.deepEqual(rows, []); // its dates are never money: no one-digit row for 060 or 061 (D4 f)
    });
  }

  it('makes the rule’s tax year end the return’s year', () => {
    const { end, rows } = yearEndOf([taxYear('2 0 2 5 0 1 0 1', '2 0 2 5 1 2 3 1'), gifiPage(2, ['Current year', 'Previous year'], [['Trade sales 8000', '100', '90']])]);
    assert.equal(end?.extractedValue, '2025-12-31');
    assert.deepEqual(
      rows.map((row) => [row.year.value, row.year.kind]),
      [
        [2025, 'primary'],
        [2024, 'comparative'],
      ],
    );
  });

  for (const [name, end] of [
    ['month first, slashes', '12/31/2025'],
    ['month first, one digit a box', '1 2 3 1 2 0 2 5'],
    ['month first, spaced', '12 31 2025'],
    ['day first, slashes', '31/12/2025'],
    ['day first, one digit a box', '3 1 1 2 2 0 2 5'],
    ['day first, spaced', '31 12 2025'],
  ]) {
    // the team’s add (i), 11-06: no date, so the model's read stands as before
    it(`never reads a date whose order would be a guess: ${name}`, () => {
      assert.equal(yearEndOf([taxYear('2025 01 01', end)]).end, undefined);
    });
  }

  it('reads 29 February in a leap year only', () => {
    assert.equal(yearEndOf([taxYear('2023 03 01', '2024 02 29')]).end?.extractedValue, '2024-02-29');
    assert.equal(yearEndOf([taxYear('2024 03 01', '2025 02 29')]).end, undefined);
  });

  for (const [why, start, end] of [
    ['month 13', '2025 01 01', '2 0 2 5 1 3 3 1'],
    ['a digit too few', '2025 01 01', '2 0 2 5 1 2 3'],
    ['a digit too many', '2025 01 01', '2 0 2 5 1 2 3 1 1'],
    ['an OCR "O" for a 0: never mended', '2025 01 01', '2 O 2 5 1 2 3 1'],
    ['another split', '2025 01 01', '2025 1231'],
    ['another separator', '2025 01 01', '2025.12.31'],
    ['two separators', '2025 01 01', '2025-12/31'],
    ['the tax year starts after it ends', '2026 01 01', '2025 12 31'],
    ['372 days: over 53 weeks', '2024 12 24', '2025 12 31'],
    ['before the field’s range', '2005 01 01', '2005 12 31'],
    ['after today', '2026 01 01', '2026 12 31'],
    ['nothing printed after 061', '2025 01 01', ''],
  ]) {
    it(`reads anything else after 061 as no date, never a guess: ${why}`, () => {
      assert.equal(yearEndOf([taxYear(start, end)]).end, undefined);
    });
  }

  it('takes 53 weeks as the longest tax year', () => {
    assert.equal(yearEndOf([taxYear('2024 12 25', '2025 12 31')]).end?.extractedValue, '2025-12-31'); // 371 days
  });

  it('checks nothing against an unread start, and reads a start line alone as no end', () => {
    assert.equal(yearEndOf([taxYear('2 0 2 5', '2025 12 31')]).end?.extractedValue, '2025-12-31'); // 060 does not read
    assert.equal(yearEndOf([page(1, JACKET, `${PERIOD} 060 2025 01 01`, FOOTER)]).end, undefined);
  });

  it('ends the date at a masked or withheld digit', () => {
    const pages = [taxYear('2025 01 01', '2 0 2 5 1 2 3 1')];
    const lastThree = (document: DocumentWords) => idsOf(document, '3').slice(-1);
    assert.equal(yearEndOf(pages, { skip: lastThree }).end, undefined);
    const words = pages[0].words.map((word) => ({ ...word }));
    const at = words.map((word) => word.text).lastIndexOf('3');
    words[at] = { ...words[at], text: SIN_TOKEN };
    assert.equal(yearEndOf([{ ...pages[0], words }]).end, undefined);
  });

  it('needs two end lines to read the same date', () => {
    const first = taxYear('2025 01 01', '2025 12 31');
    const both = yearEndOf([first, taxYear('2025 01 01', '2 0 2 5 1 2 3 1', FOOTER, 2)]).end;
    assert.deepEqual([both?.extractedValue, both?.pageNumber], ['2025-12-31', 1]);
    assert.equal(yearEndOf([first, taxYear('2024 01 01', '2024 12 31', FOOTER, 2)]).end, undefined);
    assert.equal(yearEndOf([first, taxYear('2025 01 01', '2025 13 31', FOOTER, 2)]).end, undefined);
  });

  it('reads 061 on the return’s own page only, never by its words', () => {
    assert.equal(yearEndOf([taxYear('2025 01 01', '2025 12 31', S1)]).end, undefined);
    assert.equal(yearEndOf([page(1, JACKET, `${PERIOD} 060 2025 01 01 061 2025 12 31`)]).end, undefined);
    assert.equal(yearEndOf([ret(1, 'Tax year end 2025 12 31')]).end, undefined); // label words, no code
    assert.equal(yearEndOf([ret(1, 'see line 061 2025 12 31')]).end, undefined);
  });

  // rule 3, D4 (f): before, each box date was a one-digit amount with no flag
  it('never reads a date printed one digit a box after any code as money', () => {
    // #1143: line 070 is a yes or no question, so it is held, empty, never left out
    assert.deepEqual(pairs(read([ret(1, 'Date of incorporation 070 2 0 1 9 0 6 1 5')])), [['070', null]]);
    assert.deepEqual(pairs(read([ret(1, 'Net income 300 5')])), [['300', '5']]); // one digit alone is money
  });
});

// -- rule 9: the rule and the model combined (the team, 11-06) ---------------------------------------

const MODEL_PAGE = page(9, 'Schedule 50 Tax year end 2025-12-31');
const OTHER_PAGE = page(9, 'Schedule 50 Tax year end 2024-12-31');

describe('a T2’s lines: the rule’s tax year end and the model’s combined (rule 9)', () => {
  it('reads the rule and the model agreeing as the rule’s, on its digits', () => {
    const { end } = yearEndOf([taxYear('2025 01 01', '2 0 2 5 1 2 3 1'), MODEL_PAGE], { model: '2025-12-31' });
    assert.deepEqual([end?.extractedValue, end?.holdReason, end?.pageNumber], ['2025-12-31', null, 1]);
  });

  // adapted: main's null with conflict is an empty value held here
  it('leaves the rule and the model disagreeing empty, held, never one picked', () => {
    const pages = [taxYear('2025 01 01', '2 0 2 5 1 2 3 1'), gifiPage(2, ['Current year', 'Previous year'], [['Trade sales 8000', '100', '90']]), OTHER_PAGE];
    const { end, rows } = yearEndOf(pages, { model: '2024-12-31' });
    assert.deepEqual([end?.extractedValue, end?.holdReason, end?.pageNumber], ['', YEAR_END_HOLDS[CONFLICT], 1]);
    // the return's year is unknown: last year's amount is for a person (rule 8)
    assert.deepEqual(
      rows.map((row) => [row.year.value, row.year.kind]),
      [
        [null, 'primary'],
        [null, 'comparative'],
      ],
    );
  });

  it('lets the model’s alone stand as before', () => {
    const { end, rows } = yearEndOf([ret(1, 'Net income 300 52000'), MODEL_PAGE], { model: '2025-12-31' });
    assert.equal(end, undefined); // no line 061: the model's fact stays as it is
    assert.deepEqual(
      rows.map((row) => row.year.value),
      [2025],
    );
  });

  // the team (11-06): the model's date stands, and the advisor sees it was never checked
  it('holds the model’s date beside a printed 061 that does not read', () => {
    const pages = [taxYear('2025 01 01', '12/31/2025'), MODEL_PAGE];
    const { end, rows, document } = yearEndOf(pages, { model: '2025-12-31' });
    const model = ended(document, '2025-12-31');
    assert.deepEqual(end, { ...model, holdReason: YEAR_END_HOLDS[PRINTED_NOT_READ] });
    assert.deepEqual(rows, []);
    // the model read nothing: its null stands, nothing of the rule's
    assert.equal(yearEndOf([taxYear('2025 01 01', '12/31/2025')]).end, undefined);
  });
});

describe('a T2’s lines as facts: years, names read twice, the SIN wall', () => {
  it('files each column’s fact by its column', () => {
    const pages = [gifiPage(1, ['2025', '2024'], [['Trade sales 8000', '100', '90']]), gifiPage(2, ['Current year', 'Previous year'], [['Rent 8910', '12', '11']])];
    const document = asDocument(pages);
    const read = t2RowFacts(document, { read: [ended(document, END)], today: TODAY });
    assert.deepEqual(
      read.facts.map((fact) => [fact.extractedValue, fact.column, fact.holdReason]),
      [
        ['100.00', { kind: 'printed', year: 2025 }, null],
        ['90.00', { kind: 'printed', year: 2024 }, null],
        ['12.00', { kind: 'own' }, null],
        ['11.00', { kind: 'prior' }, null],
      ],
    );
  });

  // CR-2's N1 on #661: one name read twice, pages apart, is two facts; the second is held
  it('holds the second of two unheld facts with one name and one year', () => {
    const twice = t2RowFacts(asDocument([page(1, 'Schedule 1', LINE_300, S1), page(2, 'Schedule 1', 'Net income 300 48000', S1)]));
    assert.deepEqual(
      twice.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['t2_schedule_50.schedule_1_line_300', '52000.00', null],
        ['t2_schedule_50.schedule_1_line_300', '48000.00', ROW_HOLDS[NAME_READ_TWICE]],
      ],
    );
    assert.equal(twice.namesReadTwice, 1);
    // #1026: the name is the form and code alone, so another label on the same line code is the same line
    const relabelled = t2RowFacts(asDocument([page(1, 'Schedule 1', LINE_300, S1), page(2, 'Schedule 1', 'Taxable income 300 48000', S1)]));
    assert.deepEqual(
      relabelled.facts.map((fact) => fact.holdReason),
      [null, ROW_HOLDS[NAME_READ_TWICE]],
    );
    // another year's column is another value: neither held
    const columns = t2RowFacts(asDocument([gifiPage(1, ['2025', '2024'], [['Trade sales 8000', '100', '90']])]));
    assert.deepEqual(
      columns.facts.map((fact) => [fact.fieldName, fact.holdReason]),
      [
        ['t2_schedule_50.schedule_125_line_8000', null],
        ['t2_schedule_50.schedule_125_line_8000', null],
      ],
    );
  });

  // CR-2's K2 on #661: rule 6 bars every SIN-shaped run these pages print before a row reads it,
  // so the wall behind it is pinned on rows made by hand, as if rule 6 had missed one
  it('drops a row whose value, amount words or label show a SIN', () => {
    const document = asDocument([ret(1, LINE_300)]);
    const [row] = readT2Rows(document);
    assert.ok(rowFact(row) !== undefined);
    const shown: Array<[string, T2Row]> = [
      ['value', { ...row, amount: '046454286' }],
      ['amount words', { ...row, amountRaw: '046 454 286' }],
      ['label', { ...row, labelWords: [{ ...row.labelWords[0], text: '046454286' }] }],
      ['checklist entry', { ...row, amount: null, reference: '046454286', entryWords: [{ ...row.codeWord, text: '046454286' }] }],
    ];
    for (const [where, sin] of shown) assert.equal(rowFact(sin), undefined, where);
  });
});

// -- ruling 118 (CR-1's N1 on #662): a page read again with no columns ----------------------------

describe('a T2’s lines: a page whose columns are not to trust is held (ruling 118)', () => {
  const GAP_X = 0.66; // between X[0]'s column and X[1]'s: an amount over neither
  const between = [...flow('Net income 300'), [GAP_X, '52000']] as Placed;
  const factsOf = (pages: readonly PageWordsFile[]) => {
    const document = asDocument(pages);
    return t2RowFacts(document, { read: [ended(document, END)], today: TODAY }).facts.map((fact) => [fact.extractedValue, fact.column, fact.holdReason]);
  };
  const HELD = ROW_HOLDS[COLUMNS_NOT_TRUSTED];
  const HELD_BEFORE = ROW_HOLDS[COLUMNS_BEFORE_NOT_TRUSTED];

  // CR-1's N2 on #662: an amount between two columns, and no other, is a conflict too
  it('reads a page again when a line’s only amount sits between two columns', () => {
    const rows = yearRows([placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Total additions 500', '7000', '6000'), between, flow(S1))], END);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.state, row.column, row.columnsNotTrusted]),
      [
        ['500', '7000', 'read', { kind: 'unplaced' }, 'page'],
        ['300', '52000', 'read', { kind: 'unplaced' }, 'page'],
      ],
    );
  });

  it('holds last year’s amount read first, in a column on the left, with no year', () => {
    assert.deepEqual(factsOf([placed(1, flow(`Tax year end ${END}`), cells('', '2024', '2025'), cells('Total additions 500', '6000', '7000'), between, flow(S1))]), [
      ['6000.00', { kind: 'unplaced' }, HELD],
      ['52000.00', { kind: 'unplaced' }, HELD],
    ]);
  });

  it('holds a line whose only amount sits in last year’s column', () => {
    assert.deepEqual(factsOf([placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Total additions 500', '_', '7000'), between, flow(S1))]), [
      ['7000.00', { kind: 'unplaced' }, HELD],
      ['52000.00', { kind: 'unplaced' }, HELD],
    ]);
  });

  it('holds the lines of a page whose carried columns it reads again', () => {
    const first = placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Total additions 500', '7000', '6000'), flow(S1));
    const rest = placed(2, cells('Other additions 101', '_', '41000'), between, flow(S1)); // same form, no header
    assert.deepEqual(factsOf([first, rest]).slice(2), [
      ['41000.00', { kind: 'unplaced' }, HELD],
      ['52000.00', { kind: 'unplaced' }, HELD],
    ]);
  });

  // ruling 124 (CR-2's B1 on #663): the page after one read again carries no columns, so its
  // amounts are held too, page after page, until one prints its own header
  const untrusted = placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Total additions 500', '7000', '6000'), between, flow(S1));
  const trustedFirst = placed(1, flow(`Tax year end ${END}`), cells('', '2025', '2024'), cells('Total additions 500', '7000', '6000'), flow(S1));
  const lastYearOnly = (pageNumber: number, code: string): PageWordsFile => placed(pageNumber, cells(`Other additions ${code}`, '_', '41000'), flow(S1));

  // ruling 130: each in its own words, the page read again's and the page after's
  it('holds the page after one read again, its last-year amount with no year', () => {
    assert.deepEqual(factsOf([untrusted, lastYearOnly(2, '101')]), [
      ['7000.00', { kind: 'unplaced' }, HELD],
      ['52000.00', { kind: 'unplaced' }, HELD],
      ['41000.00', { kind: 'unplaced' }, HELD_BEFORE],
    ]);
    assert.equal(HELD_BEFORE, 'The year columns on this page or the page before it don’t line up, so this amount was given no year. Check its year on the page.');
  });

  it('holds a chain of pages after one read again, until a page prints its own header', () => {
    const own = placed(4, cells('', '2025', '2024'), cells('Other deductions 201', '9000', '8000'), flow(S1));
    assert.deepEqual(factsOf([untrusted, lastYearOnly(2, '101'), lastYearOnly(3, '102'), own]).slice(2), [
      ['41000.00', { kind: 'unplaced' }, HELD_BEFORE],
      ['41000.00', { kind: 'unplaced' }, HELD_BEFORE],
      ['9000.00', { kind: 'printed', year: 2025 }, null],
      ['8000.00', { kind: 'printed', year: 2024 }, null],
    ]);
  });

  // the control: after a page whose columns are trusted, the next keeps its printed year, unheld
  it('holds nothing on the page after one whose columns are trusted', () => {
    assert.deepEqual(factsOf([trustedFirst, lastYearOnly(2, '101')]).slice(2), [['41000.00', { kind: 'printed', year: 2024 }, null]]);
  });

  // ruling 129: unlike main, a blank page carries the columns on, and their trust with them
  it('carries a trusted page’s columns across a blank page', () => {
    assert.deepEqual(factsOf([trustedFirst, lastYearOnly(3, '101')]).slice(2), [['41000.00', { kind: 'printed', year: 2024 }, null]]);
  });

  it('holds the page after a blank one when the page before it was read again', () => {
    assert.deepEqual(factsOf([untrusted, lastYearOnly(3, '101')]).slice(2), [['41000.00', { kind: 'unplaced' }, HELD_BEFORE]]);
  });

  // ruling 121: a checklist entry is read with no column, so a page read again leaves it unheld
  it('holds the amounts of a page read again, never its checklist entry', () => {
    const [ANSWER_X, TICK_X, ENTRY_X] = [0.875, 0.88, 0.91];
    const page = placed(
      1,
      flow(`Tax year end ${END}`),
      cells('', '2025', '2024'),
      cells('Prior item 043', '12', '11'),
      [...flow('Taxable income 360'), [GAP_X, '41000']],
      [...flow('Attachments Schedule'), [ANSWER_X, 'Yes']],
      [...flow('Related corporations'), [0.857, '150'], [TICK_X, 'X'], [ENTRY_X, '9']],
      flow(FOOTER),
    );
    const document = asDocument([page]);
    const facts = t2RowFacts(document, { read: [ended(document, END)], today: TODAY });
    assert.equal(facts.checklistRows, 1);
    assert.deepEqual(
      facts.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['t2_schedule_50.t2_line_043', '12.00', HELD],
        ['t2_schedule_50.t2_line_360', '41000.00', HELD],
        // #1143: the question's line is held for its answer, never for the page's columns
        ['t2_schedule_50.t2_line_150', '', ROW_HOLDS[NOT_AN_ANSWER]],
      ],
    );
    // the entry is read unheld, then left out (#1023)
    assert.deepEqual(
      readT2Rows(document, { ownYear: 2025 }).filter((row) => row.reference !== undefined).map((row) => [row.reference, row.flags, row.columnsNotTrusted]),
      [['9', [], null]],
    );
  });

  // the control: a plain page, one amount a line and no header, is read as before
  it('holds nothing on a page with no header and one amount a line', () => {
    assert.deepEqual(factsOf([ret(1, `Tax year end ${END}`, LINE_300, 'Taxable income 360 41000')]), [
      ['52000.00', { kind: 'own' }, null],
      ['41000.00', { kind: 'own' }, null],
    ]);
  });
});

// -- rule 1: a form's continuation page (main's test_t2_continuation.py) ---------------------------

describe('a T2’s lines: a form’s continuation page (rule 1; main’s test_t2_continuation.py)', () => {
  const S141 = 'T2 SCH 141 E (24)';
  const formWords = (schedule: string): string[] => [...(T2_WORDS.get(schedule) ?? [])];
  const elsewhere = new Set([...T2_WORDS].filter(([schedule]) => schedule !== '141').flatMap(([, words]) => [...words]));
  // words only Schedule 141's blank editions print: on this page they score 1.0 for it, 0 elsewhere
  const ONLY_141 = formWords('141')
    .filter((word) => !elsewhere.has(word))
    .sort();
  // words Schedule 141 and the return both print: the two schedules tie
  const BOTH = formWords('141')
    .filter((word) => T2_WORDS.get('T2')?.has(word))
    .sort()
    .slice(0, 30);
  const NONSENSE = ['blorf', 'snerg', 'quazzle', 'frobbit']; // on no form

  const ownPage = (pageNumber: number): PageWordsFile => page(pageNumber, 'Schedule 141', `${ONLY_141.slice(0, 5).join(' ')} 210 75`, S141);
  const body = (words: readonly string[]): [string, string] => {
    const half = Math.floor(words.length / 2);
    return [words.slice(0, half).join(' '), `${words.slice(half).join(' ')} 211 40`];
  };
  const bare = (pageNumber: number, words: readonly string[], ...extra: string[]): PageWordsFile => page(pageNumber, ...body(words), ...extra);
  const p2 = (rows: readonly Shaped[]) => rows.filter((row) => row.page === 2).map((row) => [row.schedule, row.code, row.flags]);
  const ON_141 = [['141', '211', []]];
  const NONE = [[null, '211', [NOT_ON_LIST]]];

  it('stands on its premises', () => {
    assert.ok(ONLY_141.length >= 20 && BOTH.length === 30);
    assert.ok(T2_LINES.has(t2Line('141', '210')) && T2_LINES.has(t2Line('141', '211')));
    assert.ok(!NONSENSE.some((word) => [...T2_WORDS.values()].some((words) => words.has(word))));
  });

  // adapted: main also checks the schedule's raw text and page; here a row stores no raw text
  it('reads a continuation page as its form', () => {
    assert.deepEqual(p2(read([ownPage(1), bare(2, ONLY_141)])), ON_141);
  });

  it('1: never continues a page after another form', () => {
    assert.deepEqual(p2(read([ret(1, LINE_300), bare(2, ONLY_141)])), NONE);
  });

  it('1: never continues a page after a continued page', () => {
    const rows = read([ownPage(1), bare(2, ONLY_141), bare(3, ONLY_141)]);
    assert.deepEqual(
      rows.filter((row) => row.page > 1).map((row) => [row.page, row.schedule, row.flags]),
      [
        [2, '141', []],
        [3, null, [NOT_ON_LIST]],
      ],
    );
  });

  for (const [ownWords, others, expected] of [
    [19, 1, ON_141], // 0.95: the threshold itself
    [18, 2, NONE], // 0.90
    [10, 4, NONE], // a page half its own
  ] as const) {
    it(`2: never continues a page whose words are not the form’s (${ownWords} of ${ownWords + others})`, () => {
      assert.deepEqual(p2(read([ownPage(1), bare(2, [...ONLY_141.slice(0, ownWords), ...NONSENSE.slice(0, others)])])), expected);
    });
  }

  it('2: never counts a name’s line', () => {
    // the corporation's name is the client's words: without leaving its line out, 0.93
    assert.deepEqual(p2(read([ownPage(1), bare(2, ONLY_141.slice(0, 24), 'Blorf Snerg Holdings Ltd')])), ON_141);
  });

  it('3: never continues a page two forms print alike', () => {
    const shares = new Map([...T2_WORDS].map(([schedule, words]) => [schedule, BOTH.filter((word) => words.has(word)).length / BOTH.length]));
    assert.ok(shares.get('141') === 1 && shares.get('T2') === 1); // the premise: the two tie
    assert.deepEqual(p2(read([ownPage(1), bare(2, BOTH)])), NONE);
  });

  for (const heading of ['Summary', 'Comparative', 'Historical']) {
    it(`4: never continues a page headed as a summary: ${heading}`, () => {
      assert.deepEqual(p2(read([ownPage(1), page(2, heading, ...body(ONLY_141))])), NONE);
    });
  }

  it('4: counts a summary word in the last lines too', () => {
    assert.deepEqual(p2(read([ownPage(1), bare(2, ONLY_141, 'Historical')])), NONE);
  });

  it('4: never continues a page with year columns', () => {
    assert.deepEqual(p2(read([ownPage(1), bare(2, ONLY_141, '2024 2023')])), NONE);
  });

  it('never reads a page titled Schedule 50, even in a form’s words', () => {
    const rows = read([ownPage(1), page(2, 'Annexe 50', ONLY_141.join(' '), 'Holder 211 40')]);
    assert.deepEqual(
      rows.map((row) => row.page),
      [1],
    );
  });

  // ruling 126 (CR-2's N2 on #663): a Schedule 50 page between them breaks the chain
  it('never continues a form across a Schedule 50 page', () => {
    const rows = read([ownPage(1), page(2, 'Annexe 50', 'Holder 211 40'), bare(3, ONLY_141)]);
    assert.deepEqual(
      rows.filter((row) => row.page > 1).map((row) => [row.page, row.schedule, row.flags]),
      [[3, null, [NOT_ON_LIST]]],
    );
  });

  // ruling 125 (CR-2's N1 on #663): main walks every page, so a blank one breaks the chain too
  it('never continues a form across a blank page', () => {
    const rows = read([ownPage(1), bare(3, ONLY_141)]);
    assert.deepEqual(
      rows.filter((row) => row.page > 1).map((row) => [row.page, row.schedule, row.flags]),
      [[3, null, [NOT_ON_LIST]]],
    );
  });

  // rule 11's: a continuation page is a form page, never a summary
  it('keeps a continuation page’s rows as a form page’s, never split', () => {
    const { kept, duplicates } = splitSummaries(readT2Rows(asDocument([ownPage(1), bare(2, ONLY_141)])));
    assert.deepEqual(duplicates, []);
    assert.deepEqual(
      kept.map((row) => [row.page, row.schedule, row.flags]),
      [
        [1, '141', []],
        [2, '141', []],
      ],
    );
  });
});

// -- rule 11: a summary page split (main's test_t2_summary_split.py; #651, ruling 62) --------------

describe('a T2’s lines: a summary page split (rule 11; main’s test_t2_summary_split.py)', () => {
  const SUMMARY = 'T2 summary'; // a program's page: no form number of its own
  const formPages = (): PageWordsFile[] => [taxYear('2025-01-01', '2025-12-31'), ret(2, LINE_300, 'Taxable income 360 41000')];
  const rowsOf = (pages: readonly PageWordsFile[]): T2Row[] => {
    const document = asDocument(pages);
    return readT2Rows(document, { ownYear: taxYearEnd(document, { today: TODAY }).ownYear });
  };
  const split = (pages: readonly PageWordsFile[]) => splitSummaries(rowsOf(pages));
  // each row as [page, schedule, code, amount, year, flags]
  const table = (rows: readonly T2Row[]) => rows.map((row) => [row.page, row.schedule, row.code, row.amount, row.year.value, row.flags]);

  it('stands on its premises', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '300')) && T2_LINES.has(t2Line('T2', '360')) && !T2_LINES.has(t2Line('T2', '999')));
  });

  // adapted: main's verified duplicate is a page notice; here it is dropped and counted (#651, ruling 62)
  it('drops a verified duplicate, never a row', () => {
    const { kept, duplicates } = split([...formPages(), page(3, LINE_300, SUMMARY)]);
    assert.deepEqual(
      table(kept).map((row) => row.slice(0, 3)),
      [
        [2, 'T2', '300'],
        [2, 'T2', '360'],
      ],
    );
    assert.deepEqual(
      duplicates.map((row) => [row.page, row.code, row.amount, row.year.value]),
      [[3, '300', '52000', 2025]],
    );
  });

  // ruling 127 (CR-2's N3 on #663): main's notice cites the code and amount in 9 words at most
  it('drops a duplicate cited in nine words, and holds one in ten', () => {
    const rows = rowsOf([...formPages(), page(3, LINE_300, SUMMARY)]);
    const summary = rows.find((row) => row.page === 3);
    assert.ok(summary !== undefined);
    const cited = (count: number): T2Row => ({ ...summary, amountWords: Array.from({ length: count }, () => summary.amountWords[0]) });
    assert.equal(splitSummaries([...rows.filter((row) => row !== summary), cited(8)]).duplicates.length, 1);
    const { kept, duplicates } = splitSummaries([...rows.filter((row) => row !== summary), cited(9)]);
    assert.equal(duplicates.length, 0);
    assert.deepEqual(kept.find((row) => row.page === 3)?.flags, [SUMMARY_ONLY]);
  });

  it('holds a code printed twice on a summary, never verified', () => {
    const { kept, duplicates } = split([...formPages(), page(3, LINE_300, 'Again 300 52000', SUMMARY)]);
    assert.deepEqual(duplicates, []);
    const held = table(kept).filter((row) => row[0] === 3);
    assert.equal(held.length, 2);
    assert.ok(held.every((row) => JSON.stringify(row[5]) === JSON.stringify([PRINTED_TWICE, SUMMARY_ONLY].sort())));
  });

  it('drops one row a page and codes, and holds a second, never lost', () => {
    const rows = rowsOf([...formPages(), page(3, LINE_300, SUMMARY)]);
    const summary = rows.find((row) => row.page === 3);
    assert.ok(summary !== undefined);
    const again = { ...summary, codeWord: { ...summary.codeWord, id: `${summary.codeWord.id}-again` } };
    const { kept, duplicates } = splitSummaries([...rows, again]);
    assert.equal(duplicates.length, 1);
    const held = table(kept).filter((row) => row[0] === 3);
    assert.deepEqual(
      held.map((row) => [row[2], row[3], row[5]]),
      [['300', '52000', [SUMMARY_ONLY]]],
    );
  });

  // main's _notice_roles: codes L3's table would refuse hold the row instead
  for (const [form, formPage, sent] of [
    ['T2', 2, true],
    ['141', 9999, true],
    ['T2SCH', 2, false],
    ['1000', 2, false],
    ['T2', 0, false],
  ] as const) {
    it(`verifies a row only with codes of the table’s shape: ${form} page ${formPage}`, () => {
      assert.equal(summaryCodes(['300', 2025], [form, formPage]) !== undefined, sent);
    });
  }

  for (const printed of [
    'Net income 300 52001', // the code and year, another amount
    'Net income 360 52000', // the amount and year, another code
    'Other 999 52000', // a code no form page prints
    'Net income 300 52000.01', // a cent apart
  ]) {
    it(`keeps and holds any partial match: ${printed}`, () => {
      const { kept, duplicates } = split([...formPages(), page(3, printed, SUMMARY)]);
      assert.deepEqual(duplicates, []);
      const [last = []] = table(kept).slice(-1);
      assert.deepEqual([last[0], last[4], last[5]], [3, 2025, [SUMMARY_ONLY]]);
    });
  }

  it('drops the same amount to the cent', () => {
    assert.deepEqual(
      split([...formPages(), page(3, 'Net income 300 52000.00', SUMMARY)]).duplicates.map((row) => row.code),
      ['300'],
    );
  });

  it('holds another year’s column, never a duplicate of this year’s', () => {
    // the summary prints 2024's column with this year's amount: the year differs, so it is held
    const summary = placed(3, flow(SUMMARY), cells('Year', '2025', '2024'), cells('Net 300', '1', '52000'));
    const { kept, duplicates } = split([...formPages(), summary]);
    assert.deepEqual(duplicates, []);
    assert.deepEqual(
      table(kept)
        .filter((row) => row[0] === 3)
        .map((row) => row.slice(2)),
      [
        ['300', '1', 2025, [SUMMARY_ONLY]],
        ['300', '52000', 2024, [SUMMARY_ONLY]],
      ],
    );
  });

  it('holds a summary row with no year, never verified', () => {
    // no tax year end read: no row has a year, so nothing can be verified
    const { kept, duplicates } = split([ret(1, LINE_300), page(2, LINE_300, SUMMARY)]);
    assert.deepEqual(duplicates, []);
    assert.deepEqual(
      table(kept).map((row) => [row[0], row[4], row[5]]),
      [
        [1, null, []],
        [2, null, [SUMMARY_ONLY]],
      ],
    );
  });

  it('never changes a form page’s rows', () => {
    const pages = [...formPages(), page(3, LINE_300, 'Other 999 5', SUMMARY)];
    const before = rowsOf(pages).filter((row) => row.page < 3);
    assert.deepEqual(
      split(pages).kept.filter((row) => row.page < 3),
      before,
    );
  });

  // main's "through the extract step": a duplicate is never a fact, a summary-only row is held
  it('makes no fact of a duplicate, and holds a summary-only fact', () => {
    const document = asDocument([...formPages(), page(3, LINE_300, 'Other 999 7', SUMMARY)]);
    const read = t2RowFacts(document, { today: TODAY });
    assert.equal(read.summaryDuplicates, 1);
    assert.ok(!read.facts.some((fact) => fact.pageNumber === 3 && fact.extractedValue === '52000.00'));
    const held = read.facts.filter((fact) => fact.pageNumber === 3);
    assert.deepEqual(
      held.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [['t2_schedule_50.line_999', '7.00', ROW_HOLDS[SUMMARY_ONLY]]],
    );
    assert.ok(read.facts.some((fact) => fact.pageNumber === 2 && fact.extractedValue === '52000.00' && fact.holdReason === null));
  });
});

// #1026 (the team’s ruling on #1027): a row is named by its form and code alone, never by its label's
// words: a label can carry a person's name, here made up, even one that is also a form word ("May").
describe('a T2 row’s field name never carries its label’s words', () => {
  const read = (pages: PageWordsFile[]) => t2RowFacts(asDocument(pages)).facts.map((fact) => [fact.fieldName, fact.fieldLabel]);
  const SIGNER = ['First name May 951 1200', 'Last name Banks 950 1300'];

  it('names the signing officer’s lines by code, with the printed words beside them, on a page with a form number', () => {
    assert.deepEqual(read([ret(1, ...SIGNER)]), [
      ['t2_schedule_50.t2_line_951', 'First name May'],
      ['t2_schedule_50.t2_line_950', 'Last name Banks'],
    ]);
  });

  it('names them by code alone on a page with no form number too', () => {
    assert.deepEqual(read([page(1, ...SIGNER)]), [
      ['t2_schedule_50.line_951', 'First name May'],
      ['t2_schedule_50.line_950', 'Last name Banks'],
    ]);
  });

  it('names a listed line by code whatever its label says, and shows the label beside it', () => {
    assert.deepEqual(read([ret(1, LINE_300, 'Zorblax Quillfeather taxable income 360 41000')]), [
      ['t2_schedule_50.t2_line_300', 'Net income'],
      ['t2_schedule_50.t2_line_360', 'Zorblax Quillfeather taxable income'],
    ]);
  });

  it('no name carries a word of any label, on any form or none', () => {
    for (const schedule of [null, 'T2', '1', '125']) assert.match(rowFieldName({ schedule, code: '951' }), /^t2_schedule_50\.([a-z0-9]+_)*line_951$/, String(schedule));
  });
});

// #1022 and #1023 (PM, 18 Nov; CR-1's review): a number the form prints beside a line, another
// row's code, a rate or a yes or no line's schedule number, is never the line's amount. The line is
// held, empty, never dropped. A page here prints its codes in one column and amounts right-aligned.
describe('a T2’s lines: a number the form prints is never an amount (#1022, #1023)', () => {
  const [CODE_COLUMN, SECOND_CODE, AMOUNT_RIGHT] = [0.6, 0.72, 0.95];
  const amount = (text: string) => [AMOUNT_RIGHT - CH * length(text), text] as const;
  // "label, code, amount": the layout of the T2 return page and most schedules
  const row = (label: string, code: string, ...rest: Array<readonly [number, string]>): Placed => [...flow(label), [CODE_COLUMN, code], ...rest];
  const formPage = (footer: string, ...rows: Placed[]): PageWordsFile => placed(1, flow(footer === FOOTER ? JACKET : 'Schedule'), ...rows, flow(footer));
  const shaped = (pages: readonly PageWordsFile[]) => read(pages).map((found) => [found.code, found.amount, found.flags]);

  it('holds an empty line that takes the next row’s code, printed where the page prints its codes', () => {
    assert.deepEqual(
      shaped([
        formPage(FOOTER, row('Net income', '300', amount('52000')), [...flow('Income paid'), [0.45, '500'], [CODE_COLUMN, '510']], row('Taxable income', '360', amount('41000'))),
      ]),
      [
        ['300', '52000', []],
        ['500', null, [NUMBER_IS_CODE]],
        ['360', '41000', []],
      ],
    );
    // two code columns (Schedule 141's 210 and 211): the second column's codes read with amounts elsewhere
    assert.deepEqual(
      shaped([
        formPage(
          'T2 SCH 141 E (24)',
          [...flow('Property, plant, and equipment'), [CODE_COLUMN, '210'], [SECOND_CODE, '211']],
          [...flow('Intangible assets'), [CODE_COLUMN, '230'], [0.66, '3'], [SECOND_CODE, '231'], amount('4')],
          [...flow('Other'), [CODE_COLUMN, '235'], [0.66, '1'], [SECOND_CODE, '236'], amount('2')],
        ),
      ]).filter(([code]) => code === '210'),
      [['210', null, [NUMBER_IS_CODE]]],
    );
  });

  // L2's replay of a2749c692: the next row's code was the only token of its row, so no other row in
  // that column had an amount; every code the page prints sets the column
  it('holds an empty line that takes the next row’s code when no row in that column has an amount', () => {
    assert.deepEqual(
      shaped([
        formPage(FOOTER, [...flow('Income paid'), [0.45, '500'], [CODE_COLUMN, '505']], row('Business limit total', '510'), row('Income paid total', '515'), [...flow('Net income'), [0.45, '300'], amount('52000')]),
      ]),
      [
        ['500', null, [NUMBER_IS_CODE]],
        ['300', '52000', []],
      ],
    );
    // the same, the next row's code printed a little below, on the reader's same line
    const pages = [formPage(FOOTER, [...flow('Income paid'), [0.45, '500'], [CODE_COLUMN, '505']], row('Business limit total', '510'), row('Income paid total', '515'))];
    const below = pages[0].words.find((word) => word.text === '505');
    assert.ok(below !== undefined);
    below.boxY += 0.01;
    assert.deepEqual(shaped(pages), [['500', null, [NUMBER_IS_CODE]]]);
  });

  it('holds a listed code in the code column even where the reader takes it for no code', () => {
    assert.deepEqual(
      shaped([formPage(FOOTER, [...flow('Income paid'), [0.45, '500'], [0.55, 'line'], [CODE_COLUMN, '510']], row('Other', '515'), row('Total', '520'))]),
      [['500', null, [NUMBER_IS_LISTED_CODE]]],
    );
  });

  it('holds a number starting with a zero, which no amount does (Schedule 125 0002)', () => {
    assert.deepEqual(shaped([page(1, 'Schedule 125', 'Description of the operation 0002 0003', 'T2 SCH 125 E (24)')]), [['0002', null, [NUMBER_STARTS_WITH_ZERO]]]);
  });

  it('holds a listed code only when the page prints it as a row’s code too', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '250')));
    const lines = [row('Net income', '300', amount('250')), row('Taxable income', '360', amount('41000'))];
    assert.deepEqual(shaped([formPage(FOOTER, ...lines)])[0], ['300', '250', []]);
    // "250" in the amount column, and line 250 read as a row on this page
    assert.deepEqual(shaped([formPage(FOOTER, ...lines, row('Member of a group', '250', amount('1,000')))])[0], ['300', null, [NUMBER_IS_LISTED_CODE]]);
  });

  // CR-1: a three-digit amount that starts a line, carried down or a table's first cell, prints where
  // amounts go; it never marks a code column, so an amount right-aligned under it stays an amount
  it('never takes a code column from an amount carried down or a table’s first cell', () => {
    const [x] = amount('450');
    const lines: Placed[] = [row('Net income', '300', amount('250')), [[x, '450']], [[x, '450'], [0.98, '12']], row('Taxable income', '360', amount('41000'))];
    assert.deepEqual(
      shaped([formPage(FOOTER, ...lines)]).filter(([code]) => code === '300'),
      [['300', '250', []]],
    );
  });

  // CR-1 (4ab20bb88): a total or a reference prints a code-less number inside the amount column. A code
  // column needs two codes lined up, none on an amount's right edge, so the amounts under it stay amounts.
  it('never takes a code column from a total or a reference printed in the amount column', () => {
    const lines: Placed[] = [row('Net income', '300', amount('250')), row('Taxable income', '360', amount('41000'))];
    const marker = (words: string): Placed => [...flow(words), amount('450')];
    const net = (...pages: PageWordsFile[]) => shaped(pages).filter(([code]) => code === '300');
    for (const words of ['Total', 'Subtotal', 'Balance carried forward', 'Enter the amount from box', 'see', 'page']) {
      assert.deepEqual(net(formPage(FOOTER, marker(words), ...lines)), [['300', '250', []]], `${words} above`);
      assert.deepEqual(net(formPage(FOOTER, ...lines, marker(words))), [['300', '250', []]], `${words} below`);
      assert.deepEqual(net(formPage(FOOTER, marker(words), ...lines, marker('Total'))), [['300', '250', []]], `${words} and Total`);
    }
    // a page of three-digit amounts only: one total marks no column
    assert.deepEqual(net(formPage(FOOTER, row('Net income', '300', amount('250')), row('Taxable income', '360', amount('410')), marker('Total'))), [['300', '250', []]]);
  });

  for (const rate of ['× 30 2/3 %', 'x 38', 'X 15', '* 15', '÷ 2', '@ 38', 'multiplied by 38', '30 2/3 %', '10 2/3%', '30 ⅔ %', '15 per cent', '15 percent', '30 2/3 per cent', '133 1/3 %', '150 per cent']) {
    it(`holds a line that takes a printed rate (T2 440): ${rate}`, () => {
      assert.deepEqual(shaped([ret(1, `Aggregate investment income 440 ${rate}`)]), [['440', null, [NUMBER_IS_RATE]]]);
    });
  }

  it('never reads a rate printed with "%" after it as an amount (at n %)', () => {
    assert.deepEqual(shaped([ret(1, 'Aggregate investment income 440 at 15 %', LINE_300)]), [['300', '52000', []]]);
  });

  it('holds a yes or no line with a number beside it, and stores no number (T2 265 to 278)', () => {
    const document = asDocument([ret(1, 'Did the corporation pay taxable dividends 265 55', 'Air quality credit 275 65', 'Net income 300 52000')]);
    const facts = t2RowFacts(document);
    assert.deepEqual(
      facts.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['t2_schedule_50.t2_line_265', '', ROW_HOLDS[NOT_AN_ANSWER]],
        ['t2_schedule_50.t2_line_275', '', ROW_HOLDS[NOT_AN_ANSWER]],
        ['t2_schedule_50.t2_line_300', '52000.00', null],
      ],
    );
    // its box is the number's, so a person sees what was left out
    const fact = facts.facts[0];
    const number = document.words.find((word) => word.text === '55');
    assert.ok(number !== undefined);
    assert.deepEqual([fact.pageNumber, fact.boxX, fact.boxY], [number.pageNumber, number.boxX, number.boxY]);
  });

  // #1141 (PM): the schedule a question's CRA label names ("Yes. Attach Schedule 9") is printed beside
  // the line ticked or not, so it says nothing of the answer; with no header read the line keeps its
  // held fact, and an amount printed after it keeps the line in front of a person
  it('keeps the held fact on a yes or no line whose number is the schedule its label names', () => {
    for (const line of ['Did the corporation pay taxable dividends 265 55', 'Is the corporation related 150 9', 'Taxable capital over ten million 233 34', 'Is the corporation related 150 9 1,000']) {
      const facts = t2RowFacts(asDocument([ret(1, line)]));
      assert.equal(facts.checklistRows, 0, line);
      assert.deepEqual(
        facts.facts.map((fact) => [fact.extractedValue, fact.extractionState, fact.holdReason]),
        [['', undefined, ROW_HOLDS[NOT_AN_ANSWER]]],
        line,
      );
    }
  });

  // #1143 (11-21): the "Yes / Schedule" header proves the number is the schedule's print, and
  // a tick beside it is never read as the answer, so the line is held there too, boxed on the number
  it('counts a checklist line’s schedule entry, and holds its question’s line (#1143)', () => {
    const document = asDocument([
      placed(
        1,
        flow(JACKET),
        [...flow('Attachments Schedule'), [0.875, 'Yes']],
        [...flow('Related corporations'), [0.857, '150'], [0.88, 'X'], [0.91, '9']],
        // a line that asks no question keeps main's checklist entry, left out
        [...flow('Taxable income'), [0.857, '360'], [0.91, '9']],
        flow(LINE_300),
        flow(FOOTER),
      ),
    ]);
    const facts = t2RowFacts(document);
    assert.equal(facts.checklistRows, 2);
    assert.deepEqual(
      facts.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.extractionState, fact.holdReason]),
      [
        ['t2_schedule_50.t2_line_150', '', undefined, ROW_HOLDS[NOT_AN_ANSWER]],
        ['t2_schedule_50.t2_line_300', '52000.00', undefined, null],
      ],
    );
    const number = document.words.find((word) => word.text === '9');
    assert.ok(number !== undefined);
    assert.deepEqual([facts.facts[0].pageNumber, facts.facts[0].boxX, facts.facts[0].boxY], [number.pageNumber, number.boxX, number.boxY]);
  });

  it('holds a yes or no line printed with its Yes and No, or with nothing beside it, boxed on its code (#1143)', () => {
    const lines = ['Is the corporation a resident of Canada 080 1 Yes 2 No', 'Is the corporation related 150', 'Did the corporation pay taxable dividends 265 Yes No'];
    for (const line of lines) {
      const document = asDocument([ret(1, line)]);
      const facts = t2RowFacts(document);
      assert.deepEqual(
        facts.facts.map((fact) => [fact.extractedValue, fact.extractionState, fact.holdReason]),
        [['', undefined, ROW_HOLDS[ANSWER_NOT_READ]]],
        line,
      );
      const code = document.words.find((word) => word.text === line.match(/\b\d{3}\b/)?.[0]);
      assert.deepEqual([facts.facts[0].boxX, facts.facts[0].boxY], [code?.boxX, code?.boxY], line);
    }
  });

  it('makes no line of a code that asks no question, a code another row took, or a number in a sentence (#1143)', () => {
    const none = (line: string) => t2RowFacts(asDocument([ret(1, line)])).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, fact.holdReason]);
    // 040 and 300 ask no question: Yes or No words after a code leave its line out, as on main (line
    // 300's amount too: main's, a separate question)
    assert.deepEqual(none('Is the corporation resident 040 Yes No'), []);
    assert.deepEqual(none('Net income 300 52000 Incorporation 070 1 Yes 2 No'), [['t2_line_070', '', ROW_HOLDS[ANSWER_NOT_READ]]]);
    // line 250 is a question, but here it is line 300's amount, or a number with no label of its own
    assert.deepEqual(none('Net income 300 250'), [['t2_line_300', '250.00', null]]);
    assert.deepEqual(none('Taxable income 360 41000 250'), [['t2_line_360', '41000.00', null]]);
    assert.deepEqual(none('Net income 300 paid out 250'), [['t2_line_300', '250.00', null]]);
  });

  // L2's real return: every missed row read its own code, then one bare word on its form's list that
  // is a nearby code of the series (500 then 505, 210 then 211), on a page with no code column to see
  it('holds a row’s next code in its series, with nothing else on the line (T2 500 then 505)', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '505')));
    assert.deepEqual(shaped([ret(1, 'Income paid 500 505')]), [['500', null, [NUMBER_IS_NEARBY_CODE]]]);
    assert.deepEqual(shaped([s1('Net income 101 103')]), [['101', null, [NUMBER_IS_NEARBY_CODE]]]);
  });

  // L2's replay: every stolen code was above its own line's code, up to twelve, in the same hundred
  it('holds a code up to twelve past the line’s own in its hundred, never one before it or further on', () => {
    assert.ok(['111', '113', '106', '114', '199', '201'].every((code) => T2_LINES.has(t2Line('1', code))));
    const cases: Array<[string, string | null, string[]]> = [
      ['Line ten past 101 111', null, [NUMBER_IS_NEARBY_CODE]],
      ['Line twelve past 101 113', null, [NUMBER_IS_NEARBY_CODE]],
      ['Line five before 111 106', '106', []],
      ['Line thirteen past 101 114', '114', []],
      ['Line in the next hundred 199 201', '201', []],
    ];
    for (const [line, value, flags] of cases) assert.deepEqual(shaped([s1(line)]).map(([, amount, held]) => [amount, held]), [[value, flags]], line);
  });

  it('holds a nearby code on a page with only one row-start code', () => {
    const lines: Placed[] = [[...flow('Income paid'), [0.45, '500'], [CODE_COLUMN, '505']], row('Taxable income', '360', amount('41000'))];
    assert.deepEqual(shaped([formPage(FOOTER, ...lines)])[0], ['500', null, [NUMBER_IS_NEARBY_CODE]]);
  });

  it('holds the codes rows took as amounts when they line up as the page’s code column (Schedule 141, page 5)', () => {
    const pairs = [['Land', '210', '211'], ['Buildings', '215', '216'], ['Intangible assets', '230', '231'], ['Other', '235', '236']];
    const page = formPage('T2 SCH 141 E (24)', ...pairs.map(([label, code, next]): Placed => [...flow(label), [CODE_COLUMN, code], [SECOND_CODE, next]]));
    assert.deepEqual(
      shaped([page]),
      pairs.map(([, code]) => [code, null, [NUMBER_IS_CODE]]),
    );
    // listed codes of the series past the nearby reach, right-aligned with amounts that can't be codes:
    // amounts, no code column
    const amounts = [['Land', '210', '225'], ['Buildings', '215', '231'], ['Intangible assets', '230', '41500'], ['Other', '235', '52500']];
    assert.ok(T2_LINES.has(t2Line('141', '225')) && T2_LINES.has(t2Line('141', '231')));
    assert.deepEqual(
      shaped([formPage('T2 SCH 141 E (24)', ...amounts.map(([label, code, value]): Placed => [...flow(label), [CODE_COLUMN, code], amount(value)]))]),
      amounts.map(([, code, value]) => [code, value, []]),
    );
  });

  it('keeps an amount fifty past its code, one off the list, and one with cents', () => {
    assert.ok(T2_LINES.has(t2Line('T2', '350')) && !T2_LINES.has(t2Line('T2', '305')));
    assert.deepEqual(
      shaped([ret(1, 'Net income 300 350', 'Net income 300 305', 'Income paid 500 505.00')]).map(([code, value]) => [code, value]),
      [
        ['300', '350'],
        ['300', '305'],
        ['500', '505.00'],
      ],
    );
  });

  // the controls: a right value stays right (CR-1's sweep shapes)
  it('keeps an amount after label words, an amount after a tick or a mark, and amounts under a year column', () => {
    assert.ok(!T2_LINES.has(t2Line('T2', '999')) && T2_LINES.has(t2Line('T2', '450')));
    assert.deepEqual(
      shaped([
        ret(1, LINE_300, 'Taxable income 360 41000', 'Small amount 700 999', 'Rate after 440 12345 × 30 2/3 %', 'Code first 700 Small amount 450', 'Ticked 300 X 52000', 'Marked 300 * 52000'),
      ]).map(([code, value]) => [code, value]),
      [
        ['300', '52000'],
        ['360', '41000'],
        ['700', '999'],
        ['440', '12345'],
        ['700', '450'],
        ['300', '52000'],
        ['300', '52000'],
      ],
    );
    // an amount right-aligned in the amount column, on a page with a code column
    assert.deepEqual(shaped([formPage(FOOTER, row('Net income', '300', amount('52000')), row('Small amount', '700', amount('450')))])[1], ['700', '450', []]);
    const columns = read([placed(1, flow(JACKET), cells('', '2025', '2024'), cells('Net income 300', '450', '440'), flow(FOOTER))]);
    assert.deepEqual(
      columns.map((found) => [found.code, found.amount, found.flags]),
      [
        ['300', '450', []],
        ['300', '440', []],
      ],
    );
  });
});

// #1151: a table's heading row prints its column codes (CRA labels "Column …") side by side, its
// cells on the lines below; a column code never takes another column code of its form as money
describe('a T2’s table heading row: a column code far from the next column’s code (#1151)', () => {
  const S3 = 'T2 SCH 3 E (24)';
  const table = (...lines: Placed[]): PageWordsFile[] => [placed(1, flow('Schedule 3'), flow('Dividends received'), ...lines, flow(S3))];
  const shaped = (pages: readonly PageWordsFile[]) => read(pages).map((found) => [found.code, found.amount, found.flags]);
  const facts = (pages: readonly PageWordsFile[]) => t2RowFacts(asDocument(pages));
  const HELD = ['', undefined, ROW_HOLDS[NUMBER_IS_COLUMN_CODE]];

  it('holds each column code that took the next column’s code, and stores neither code as money (the issue’s page)', () => {
    assert.ok(['200', '205', '240', '242', '260'].every((code) => T2_LINES.has(t2Line('3', code))));
    const pages = table([[0.1, '200'], [0.3, '205'], [0.5, '240'], [0.7, '242'], [0.9, '260']]);
    assert.deepEqual(shaped(pages), [
      ['205', null, [NUMBER_IS_COLUMN_CODE]],
      ['242', null, [NUMBER_IS_COLUMN_CODE]],
    ]);
    const result = facts(pages);
    assert.deepEqual(
      result.facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.extractionState, fact.holdReason]),
      [
        ['t2_schedule_50.schedule_3_line_205', ...HELD],
        ['t2_schedule_50.schedule_3_line_242', ...HELD],
      ],
    );
    // held, never an empty box stored blank: the column's cells print below, unread here
    assert.equal(result.emptyBoxes, 0);
  });

  it('holds it with the columns’ titles printed between the codes, in any order, and on the return’s own table', () => {
    const titled = table([[0.05, 'Connected'], [0.2, '205'], [0.3, 'Taxable'], [0.4, 'dividends'], [0.55, '240']]);
    assert.deepEqual(shaped(titled), [['205', null, [NUMBER_IS_COLUMN_CODE]]]);
    assert.deepEqual(shaped(table([[0.3, '240'], [0.5, '205']])), [['240', null, [NUMBER_IS_COLUMN_CODE]]]);
    // T2 490 (column L) then 505 (column N), fifteen apart
    assert.ok(T2_LINES.has(t2Line('T2', '490')) && T2_LINES.has(t2Line('T2', '505')));
    assert.deepEqual(shaped([ret(1, 'Income paid 490 505')]), [['490', null, [NUMBER_IS_COLUMN_CODE]]]);
  });

  it('changes nothing else: a nearby code keeps its hold, and money or a code that is no column stays a value', () => {
    // 210 is five past 205: #1022's nearby hold, as before
    assert.deepEqual(shaped(table([[0.3, '205'], [0.5, '210']])), [['205', null, [NUMBER_IS_NEARBY_CODE]]]);
    // an amount
    assert.deepEqual(shaped(table([[0.3, '205'], [0.5, '1,500']])), [['205', '1500', []]]);
    assert.deepEqual(shaped(table([[0.3, '205'], [0.5, '240.00']])), [['205', '240.00', []]]);
    // Schedule 3's 450 is a listed line but no column (Schedule 6's 450 is one)
    assert.ok(T2_LINES.has(t2Line('3', '450')));
    assert.deepEqual(shaped(table([[0.3, '205'], [0.5, '450']])), [['205', '450', []]]);
    // Schedule 3's 330 is no column, so its number is no column's heading
    assert.deepEqual(shaped(table([...flow('Current-year non-capital loss'), [0.6, '330'], [0.75, '240']])), [['330', '240', []]]);
  });
});

// -- #1044: a page's own English form code proves comma thousands -----------------------------------

describe('a T2’s lines: a page printing an English form code reads "41,500" (#1044)', () => {
  const S100 = 'T2 SCH 100 E (24)';
  const amountOf = (rows: readonly Shaped[], code: string) => {
    const row = rows.find((candidate) => candidate.code === code);
    assert.ok(row !== undefined, code);
    return [row.amount, row.flags.includes(AMBIGUOUS_NUMBER)];
  };

  for (const [name, pages] of [
    ['the return’s code', [page(1, JACKET, 'Taxable income 360 41,500', FOOTER)]],
    ['a schedule’s code', [page(1, 'Schedule 1', 'Net income 300 41,500', S1)]],
  ] as const) {
    it(`reads one comma and 3 digits as thousands with no other proof: ${name}`, () => {
      const rows = read(pages);
      assert.deepEqual(amountOf(rows, rows[0].code), ['41500', false]);
    });
  }

  it('reads a bracketed amount as negative, as before', () => {
    assert.deepEqual(amountOf(read([page(1, 'Schedule 1', 'Net income 300 (12,345)', S1)]), '300'), ['-12345', false]);
  });

  for (const [name, pages] of [
    ['a French code', [page(1, JACKET, 'Taxable income 360 41,500', FRENCH_FOOTER)]],
    ['no code', [page(1, 'Taxable income 360 41,500')]],
    ['a code with no year', [page(1, 'Schedule 1', 'Net income 300 41,500', 'T2 SCH 1 E')]],
    ['an English and a French code', [page(1, JACKET, 'Taxable income 360 41,500', 'T2 E (24) T2 F (24)')]],
    ['a page with no code after an English one', [page(1, 'Schedule 1', LINE_300, S1), page(2, 'Net income 300 41,500')]],
  ] as const) {
    it(`keeps one comma and 3 digits held on a page with ${name}`, () => {
      const rows = read(pages);
      assert.deepEqual(amountOf([rows[rows.length - 1]], rows[rows.length - 1].code), [null, true]);
    });
  }

  for (const [name, other] of [
    ['on another page', page(2, 'Rate 12,5')],
    ['on a French page', page(2, 'Taux 12,5', FRENCH_FOOTER)],
    ['as a split pair', page(2, 'Total 1 234,56')],
  ] as const) {
    it(`keeps it held when the document prints a decimal comma ${name}`, () => {
      assert.deepEqual(amountOf(read([page(1, JACKET, 'Taxable income 360 41,500', FOOTER), other]), '360'), [null, true]);
    });
  }

  it('reads no language from a form code with a barred word', () => {
    const pages = [page(1, 'Schedule 1', 'Net income 300 41,500', S1)];
    assert.deepEqual(amountOf(read(pages, (document) => idsOf(document, 'E')), '300'), [null, true]);
  });

  // the team (#1044, 4): a two-year schedule's current year is stored as the current year, never last year's
  const yearFacts = (pages: readonly PageWordsFile[]) => {
    const document = asDocument(pages);
    const { facts } = t2RowFacts(document, { read: [ended(document, END)], today: TODAY });
    return facts.map((fact) => [fact.fieldName, fact.extractedValue, valueYearFor(fact, 2025).valueYear, fact.holdReason]);
  };

  for (const [layout, header, amounts, expected] of [
    ['current year on the left', ['Current year', 'Prior year'], ['41,500', '38,250'], [['41500.00', 2025], ['38250.00', 2024]]],
    ['current year on the right', ['Prior year', 'Current year'], ['38,250', '41,500'], [['38250.00', 2024], ['41500.00', 2025]]],
    ['years printed, current year on the right', ['2024', '2025'], ['38,250', '41,500'], [['38250.00', 2024], ['41500.00', 2025]]],
  ] as const) {
    it(`stores each column under its own year: ${layout}`, () => {
      assert.ok(GIFI_CODES.has('1599'));
      const facts = yearFacts([gifiPage(1, header, [['Total current assets 1599', ...amounts]], S100)]);
      assert.deepEqual(
        facts,
        expected.map(([value, year]) => ['t2_schedule_50.schedule_100_line_1599', value, year, null]),
      );
    });
  }

  it('holds a year schedule’s line with two amounts and no columns, and stores neither as clean', () => {
    assert.ok(GIFI_CODES.has('8000'));
    const facts = yearFacts([placed(1, flow(`Tax year end ${END}`), cells('Trade sales 8000', '38,250', '41,500'), flow(S125))]);
    assert.deepEqual(facts, [['t2_schedule_50.schedule_125_line_8000', '38250.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]]]);
  });

  it('keeps a year schedule’s line with one amount and no columns clean, and another form’s line as before', () => {
    assert.ok(GIFI_CODES.has('8000'));
    const gifi = yearFacts([placed(1, flow(`Tax year end ${END}`), cells('Trade sales 8000', '41,500'), flow(S125))]);
    assert.deepEqual(gifi, [['t2_schedule_50.schedule_125_line_8000', '41500.00', 2025, null]]);
    const other = yearFacts([placed(1, flow(`Tax year end ${END}`), cells('Net income 300', '41,500', '38,250'), flow(S1))]);
    assert.deepEqual(other, [['t2_schedule_50.schedule_1_line_300', '41500.00', 2025, null]]);
  });

  // CR-1's P1 on #1045: a blank or a dash before the line's one amount shows it is in last year's column
  const BALANCE = [
    ['Cash 1001', '12,345', '10,000'],
    ['Accounts receivable 1060', '_', '5,000'],
    ['Inventory 1120', '-', '7,500'],
  ] as const;
  it('holds every amount on a year schedule with no columns once one line prints two years', () => {
    assert.ok(['1001', '1060', '1120'].every((code) => GIFI_CODES.has(code)));
    const facts = yearFacts([placed(1, flow(`Tax year end ${END}`), ...BALANCE.map(([left, ...amounts]) => cells(left, ...amounts)), flow(S100))]);
    assert.deepEqual(facts, [
      ['t2_schedule_50.schedule_100_line_1001', '12345.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]],
      ['t2_schedule_50.schedule_100_line_1060', '5000.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]],
      ['t2_schedule_50.schedule_100_line_1120', '7500.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]],
    ]);
  });

  it('counts a dash before a line’s one amount as this year’s empty column', () => {
    const facts = yearFacts([placed(1, flow(`Tax year end ${END}`), ...BALANCE.slice(1).map(([left, ...amounts]) => cells(left, ...amounts)), flow(S100))]);
    assert.deepEqual(facts, [
      ['t2_schedule_50.schedule_100_line_1060', '5000.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]],
      ['t2_schedule_50.schedule_100_line_1120', '7500.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]],
    ]);
  });

  it('files the same page’s amounts under last year once its header is read', () => {
    const facts = yearFacts([gifiPage(1, ['Current year', 'Prior year'], BALANCE, S100)]);
    assert.deepEqual(facts, [
      ['t2_schedule_50.schedule_100_line_1001', '12345.00', 2025, null],
      ['t2_schedule_50.schedule_100_line_1001', '10000.00', 2024, null],
      ['t2_schedule_50.schedule_100_line_1060', '5000.00', 2024, null],
      ['t2_schedule_50.schedule_100_line_1120', '7500.00', 2024, null],
    ]);
  });

  // CR-1's P2 on #1045: under a header printing last year first, the first of two amounts off every
  // column may be last year's
  it('holds two amounts on a line that land in none of the header’s columns', () => {
    const facts = yearFacts([
      placed(1, flow(`Tax year end ${END}`), cells('Description GIFI', '_', 'Prior year', 'Current year'), [...flow('Trade sales 8000'), [0.36, '38,250'], [0.44, '41,500']], flow(S125)),
    ]);
    assert.deepEqual(facts, [['t2_schedule_50.schedule_125_line_8000', '38250.00', null, ROW_HOLDS[COLUMNS_NOT_TRUSTED]]]);
  });
});

// #1047 (the team’s rulings on L2's audit of a real T2): an empty box, a table's column codes, and an
// amount outside every column a page names
describe('a T2’s lines: empty boxes, column codes, and amounts off the named columns (#1047)', () => {
  const [CODE_COLUMN, AMOUNT_RIGHT] = [0.6, 0.95];
  const amount = (text: string) => [AMOUNT_RIGHT - CH * length(text), text] as const;
  const row = (label: string, code: string, ...rest: Array<readonly [number, string]>): Placed => [...flow(label), [CODE_COLUMN, code], ...rest];
  const formPage = (...rows: Placed[]): PageWordsFile => placed(1, flow(JACKET), ...rows, flow(FOOTER));
  const outcomes = (pages: readonly PageWordsFile[]) =>
    t2RowFacts(asDocument(pages)).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, fact.extractionState ?? null, fact.holdReason]);
  const BLANK = ['', 'blank', BLANK_LINE_SENTENCE];

  const codeColumnPage = (label: string) => formPage(row('Net income', '300', amount('52000')), [...flow(label), [0.45, '500'], [CODE_COLUMN, '510']], row('Taxable income', '360', amount('41000')));

  it('stores a line blank when the only number beside it is printed where the page prints its codes', () => {
    const facts = t2RowFacts(asDocument([codeColumnPage('Income paid')]));
    const fact = facts.facts.find((one) => one.fieldName === 't2_schedule_50.t2_line_500');
    assert.ok(fact !== undefined);
    assert.deepEqual([fact.extractedValue, fact.extractionState, fact.holdReason], BLANK);
    assert.equal(facts.emptyBoxes, 1);
  });

  // CR-1's P1 on #1054: a nearby, listed or zero-led number may be a real amount, so it stays a visible hold
  it('keeps main’s hold when the number is only near its code, a listed code, or starts with a zero', () => {
    const S1_PAGE = (...lines: string[]) => page(1, 'Schedule 1', 'Net income (loss) for income tax purposes', ...lines, S1);
    const cases: Array<[string, PageWordsFile, string, string]> = [
      ['a listed code the page prints', formPage([...flow('Income paid'), [0.45, '500'], [0.55, 'line'], [CODE_COLUMN, '510']], row('Other', '515'), row('Total', '520')), 't2_line_500', NUMBER_IS_LISTED_CODE],
      ['the next code of its series', ret(1, 'Income paid 500 505'), 't2_line_500', NUMBER_IS_NEARBY_CODE],
      ['starting with a zero', page(1, 'Schedule 125', 'Description of the operation 0002 0003', S125), 'schedule_125_line_0002', NUMBER_STARTS_WITH_ZERO],
      ['a real 102 dollars on Schedule 1 line 101', S1_PAGE('Some addition 101 102', 'Net income after taxes 300 41,500'), 'schedule_1_line_101', NUMBER_IS_NEARBY_CODE],
      ['a real 107 dollars, the only line', S1_PAGE('Some addition 101 107'), 'schedule_1_line_101', NUMBER_IS_NEARBY_CODE],
      ['a real amount printed with a leading zero', S1_PAGE('Some addition 101 002'), 'schedule_1_line_101', NUMBER_STARTS_WITH_ZERO],
    ];
    for (const [name, pages, field, flag] of cases) {
      const facts = t2RowFacts(asDocument([pages]));
      const fact = facts.facts.find((one) => one.fieldName === `t2_schedule_50.${field}`);
      assert.ok(fact !== undefined, name);
      assert.deepEqual([fact.extractedValue, fact.extractionState, fact.holdReason], ['', undefined, ROW_HOLDS[flag]], name);
      assert.equal(facts.emptyBoxes, 0, name);
    }
  });

  // #1141: two empty lines printed on one line of words, the second line's label then its code. A
  // label starts the line, and the words between share two rare CRA label words with the code taken
  const S1_LINE = (line: string) => page(1, 'Schedule 1', 'Net income (loss) for income tax purposes', line, S1);
  it('stores a line blank when the number beside it is the next row’s code after that row’s own label', () => {
    const cases: Array<[string, PageWordsFile, string]> = [
      ['a nearby code', S1_LINE('Provision for income taxes current 101 Provision for income taxes deferred 102'), 'schedule_1_line_101'],
      ['the short printing', S1_LINE('Provision current 101 Provision deferred 102'), 'schedule_1_line_101'],
    ];
    for (const [name, pages, field] of cases) {
      const facts = t2RowFacts(asDocument([pages]));
      const fact = facts.facts.find((one) => one.fieldName === `t2_schedule_50.${field}`);
      assert.deepEqual([fact?.extractedValue, fact?.extractionState, fact?.holdReason], BLANK, name);
      assert.equal(facts.emptyBoxes, 1, name);
    }
  });

  // CR-1 on #1142: a real amount equal to a listed code, after a word, must never turn blank
  it('keeps main’s hold when the words between are no label of the code taken, or no label starts the line', () => {
    const held = (pages: PageWordsFile, field: string, flag: string, name: string) => {
      const facts = t2RowFacts(asDocument([pages]));
      const fact = facts.facts.find((one) => one.fieldName === `t2_schedule_50.${field}`);
      assert.deepEqual([fact?.extractedValue, fact?.extractionState, fact?.holdReason], ['', undefined, ROW_HOLDS[flag]], name);
      assert.equal(facts.emptyBoxes, 0, name);
    };
    const lines: Array<[string, string]> = [
      ['101 Provision for income taxes current 104', 'schedule_1_line_101'],
      ['Amortization of tangible assets 104 Depreciation 105', 'schedule_1_line_104'],
      ['Provision for income taxes current 101 Dollars 104', 'schedule_1_line_101'],
      ['101 Provision for income taxes deferred 102', 'schedule_1_line_101'],
      ['Some addition 101 102', 'schedule_1_line_101'],
      ['Some addition 101 for 102', 'schedule_1_line_101'],
      ['Some addition 101 plus 102', 'schedule_1_line_101'],
      ['Some addition 101 deferred line 102', 'schedule_1_line_101'],
      ['Part 2 provision current 101 Provision deferred 102', 'schedule_1_line_101'],
      // CR-1 on #1142 round 2: one shared word, or only common ones ("income", "from"), is no label
      ['Provision current 101 Income 102', 'schedule_1_line_101'],
      ['Provision current 101 from 107', 'schedule_1_line_101'],
      ['Amortization 104 Assets 105', 'schedule_1_line_104'],
      // a number after "line" is a reference, never a code; a word under four letters is no label
      ['Provision for income taxes current 101 Provision for income taxes deferred line 102', 'schedule_1_line_101'],
      ['Tax 101 Provision for income taxes deferred 102', 'schedule_1_line_101'],
    ];
    for (const [line, field] of lines) held(S1_LINE(line), field, NUMBER_IS_NEARBY_CODE, line);
    for (const between of [['Other', 'income'], ['Total', 'column']] as const) {
      const pages = formPage([...flow('Income paid'), [0.45, '500'], [0.5, between[0]], [0.54, between[1]], [0.65, '515']], row('Other', '515', amount('7,000')), row('Total', '520', amount('9,000')));
      held(pages, 't2_line_500', NUMBER_IS_LISTED_CODE, between.join(' '));
    }
    // a label between makes no other hold a blank: a yes or no line, or a number starting with a zero
    held(ret(1, 'Is the corporation related 150 Does the corporation have resident shareholders 151'), 't2_line_150', NOT_AN_ANSWER, 'yes or no');
    held(S1_LINE('Provision current 101 Provision deferred 012'), 'schedule_1_line_101', NUMBER_STARTS_WITH_ZERO, 'zero');
  });

  it('places a blank line on its own code, never on the code it took', () => {
    const document = asDocument([codeColumnPage('Income paid')]);
    const fact = t2RowFacts(document).facts.find((one) => one.fieldName === 't2_schedule_50.t2_line_500');
    const own = document.words.find((word) => word.text === '500');
    assert.ok(fact !== undefined && own !== undefined);
    assert.deepEqual([fact.extractionState, fact.pageNumber, fact.boxX, fact.boxY], ['blank', own.pageNumber, own.boxX, own.boxY]);
  });

  it('keeps the hold when the line prints any other number that is no code, or isn’t on its list', () => {
    for (const label of ['Paid 12000 of income', 'Part 2 income paid']) {
      const facts = t2RowFacts(asDocument([codeColumnPage(label)]));
      const fact = facts.facts.find((one) => one.fieldName === 't2_schedule_50.t2_line_500');
      assert.deepEqual([fact?.extractedValue, fact?.extractionState, fact?.holdReason], ['', undefined, ROW_HOLDS[NUMBER_IS_CODE]], label);
      assert.equal(facts.emptyBoxes, 0, label);
    }
    // a yes or no line's number and a printed rate are no codes: both stay held
    assert.deepEqual(outcomes([ret(1, 'Did the corporation pay taxable dividends 265 55', 'Aggregate investment income 440 × 30 2/3 %')]), [
      ['t2_line_265', '', null, ROW_HOLDS[NOT_AN_ANSWER]],
      ['t2_line_440', '', null, ROW_HOLDS[NUMBER_IS_RATE]],
    ]);
  });

  it('keeps the hold on an empty box whose page’s columns aren’t placed', () => {
    // a line's only amount between the two columns: the page is read again with none (ruling 118)
    const pages = [
      placed(1, flow(JACKET), cells('', '2025', '2024'), [...flow('Total additions'), [0.3, '210'], [0.62, '7,000']], row('Net income', '300', amount('52000')), [...flow('Income paid'), [0.45, '500'], [CODE_COLUMN, '510']], row('Taxable income', '360', amount('41000')), flow(FOOTER)),
    ];
    const lines = read(pages).map((row) => [row.code, row.flags]);
    assert.deepEqual(lines.find(([code]) => code === '500'), ['500', [NUMBER_IS_CODE]]);
    const facts = t2RowFacts(asDocument(pages));
    assert.equal(facts.emptyBoxes, 0);
    const fact = facts.facts.find((one) => one.fieldName === 't2_schedule_50.t2_line_500');
    assert.deepEqual([fact?.extractionState, fact?.holdReason], [undefined, `${ROW_HOLDS[NUMBER_IS_CODE]} ${ROW_HOLDS[COLUMNS_NOT_TRUSTED]}`]);
  });

  // the team’s ruling on #1054 (CR-1's third round): no off-list line is ever left out; a table's header
  // codes stay held as on main, so a printed amount can never vanish
  const offList = (pages: readonly PageWordsFile[]) => t2RowFacts(asDocument(pages)).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, fact.holdReason]);
  const S1_PAGE = (...lines: string[]) => page(1, 'Schedule 1', 'Net income (loss) for income tax purposes', ...lines, S1);

  it('keeps main’s hold, value included, on a table’s column codes off its form’s list', () => {
    assert.ok(T2_LINES.has(t2Line('8', '125')) && !T2_LINES.has(t2Line('8', '201')));
    const pages = [page(1, 'Schedule 8', 'Class 200 Cost 201 Proceeds 203 Balance 205', 'Capital cost allowance 125 4000', 'Class ten cost 210 52,000', 'T2 SCH 8 E (24)')];
    assert.deepEqual(offList(pages), [
      ['schedule_8_line_200', '201.00', ROW_HOLDS[NOT_ON_LIST]],
      ['schedule_8_line_203', '205.00', ROW_HOLDS[NOT_ON_LIST]],
      ['schedule_8_line_125', '4000.00', null],
      ['schedule_8_line_210', '52000.00', ROW_HOLDS[NOT_ON_LIST]],
    ]);
  });

  // software printouts drop the thousands comma, so bare numbers on an off-list line are amounts
  it('keeps main’s hold, value included, on an off-list line with comma-less amounts, one or several', () => {
    assert.ok(!T2_LINES.has(t2Line('1', '388')));
    for (const amounts of ['2500', '450', '2500 2400', '2500 2400 2300']) {
      assert.deepEqual(
        offList([S1_PAGE(`An addition 388 ${amounts}`, 'Net income after taxes 300 41,500')]),
        [
          ['schedule_1_line_388', `${amounts.split(' ')[0]}.00`, ROW_HOLDS[NOT_ON_LIST]],
          ['schedule_1_line_300', '41500.00', null],
        ],
        amounts,
      );
    }
  });

  it('keeps main’s hold, value included, on an off-list line whose one number is a code its form lists', () => {
    assert.ok(!T2_LINES.has(t2Line('8', '388')) && T2_LINES.has(t2Line('8', '125')));
    assert.deepEqual(offList([page(1, 'Schedule 8', 'Class 388 125', 'Class ten cost 210 52,000', 'T2 SCH 8 E (24)')]), [
      ['schedule_8_line_388', '125.00', ROW_HOLDS[NOT_ON_LIST]],
      ['schedule_8_line_210', '52000.00', ROW_HOLDS[NOT_ON_LIST]],
    ]);
  });

  it('gives no year to the one amount on a line that fits none of the columns its page names', () => {
    const pages = [placed(1, flow(`Tax year end ${END}`), [[X[1], 'Prior'], [X[1] + 0.04, 'year']], cells('Net income 300', '_', '48000'), cells('Other 403', '41000'), flow(S1))];
    const rows = yearRows(pages, END);
    assert.deepEqual(
      rows.map((row) => [row.code, row.amount, row.column, row.columnsNotTrusted]),
      [
        ['300', '48000', { kind: 'prior' }, null],
        ['403', '41000', { kind: 'unplaced' }, 'page'],
      ],
    );
    const document = asDocument(pages);
    const held = t2RowFacts(document, { read: [ended(document, END)], today: TODAY }).facts.find((fact) => fact.fieldName.startsWith('t2_schedule_50.schedule_1_line_403'));
    assert.equal(held?.holdReason, ROW_HOLDS[COLUMNS_NOT_TRUSTED]);
    assert.deepEqual(valueYearFor(held, 2025), { valueYear: null, valueYearBasis: null });
  });
});

// -- #1046: a financial statement's note number is never an amount -----------------------------------

describe('a T2’s lines: a note number printed before the amount (#1046)', () => {
  const S100 = 'T2 SCH 100 E (24)';
  const outcomes = (pages: readonly PageWordsFile[]) => t2RowFacts(asDocument(pages)).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, fact.holdReason]);
  const yearOutcomes = (pages: readonly PageWordsFile[]) => {
    const document = asDocument(pages);
    return t2RowFacts(document, { read: [ended(document, END)], today: TODAY }).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, valueYearFor(fact, 2025).valueYear, fact.holdReason]);
  };
  // a GIFI page with no columns holds a line printing two numbers already, its first number kept
  const COLUMNS_HELD = (value: string) => ['schedule_100_line_1001', value, ROW_HOLDS[COLUMNS_NOT_TRUSTED]];
  const titled = (...lines: Placed[]) => placed(1, flow('Schedule 100'), [...flow('Description GIFI'), [0.45, 'Note'], [0.7, 'Amount']], ...lines, flow(S100));
  const cash = (...rest: Array<readonly [number, string]>): Placed => [...flow('Cash'), [0.3, '1001'], ...rest];

  it('skips a number after the word Note or Notes right after the code and reads the amount after it', () => {
    assert.deepEqual(outcomes([page(1, 'Schedule 1', 'Net income 300 Note 5 41,500', S1)]), [['schedule_1_line_300', '41500.00', null]]);
  });

  // CR-1 on #1069: the word alone cannot tell a note from last year's amount, so a GIFI page with no
  // columns keeps its two-year hold, now on the amount after the note
  it('keeps a GIFI page’s two-year hold when only the word Note marks the skipped number', () => {
    const held = ROW_HOLDS[COLUMNS_NOT_TRUSTED];
    assert.deepEqual(outcomes([page(1, 'Schedule 100', 'Cash 1001 Note 3 12,345', 'Inventory 1120 7,500', S100)]), [
      ['schedule_100_line_1001', '12345.00', held],
      ['schedule_100_line_1120', '7500.00', held],
    ]);
    assert.deepEqual(outcomes([page(1, 'Schedule 125', 'Trade sales 8000 Notes 4 41,500', S125)]), [['schedule_125_line_8000', '41500.00', held]]);
  });

  it('never joins a note number into the amount after it', () => {
    assert.deepEqual(outcomes([page(1, 'Schedule 100', 'Cash 1001 Note 3 345', S100)]), [COLUMNS_HELD('345.00')]);
  });

  // CR-1 on #1069: printed code first, "notes" ends the label ("Promissory notes"), so the number after
  // it is never skipped: main's holds stand, value kept, and a lone one is held
  it('never skips a number after “Notes” ending a label printed after its code', () => {
    const held = (code: string, value: string) => [`schedule_100_line_${code}`, value, ROW_HOLDS[COLUMNS_NOT_TRUSTED]];
    assert.deepEqual(outcomes([page(1, 'Schedule 100', '2701 Promissory notes 45 50', S100)]), [held('2701', '45.00')]);
    assert.deepEqual(outcomes([page(1, 'Schedule 100', '2701 Convertible notes 1 234', S100)]), [held('2701', '1.00')]);
    assert.deepEqual(outcomes([page(1, 'Schedule 100', '1001 Note 3 12,345', S100)]), [held('1001', '3.00')]);
    assert.deepEqual(outcomes([page(1, 'Schedule 100', '2701 Shareholder notes 45', S100)]), [['schedule_100_line_2701', '', ROW_HOLDS[NUMBER_MAY_BE_NOTE]]]);
  });

  // CR-1 on #1069: a year column's cell is its amount, whatever word is printed before it
  it('never takes a number in a year column for a note', () => {
    for (const line of [['Cash 1001 Note', '12', '15'], ['Cash 1001 Note', '12']]) {
      const facts = yearOutcomes([gifiPage(1, ['Current year', 'Prior year'], [line], S100)]);
      assert.deepEqual(facts[0], ['schedule_100_line_1001', '12.00', 2025, null], line.join(' '));
    }
  });

  it('skips a number under a Note column’s title, beside year columns', () => {
    assert.deepEqual(yearOutcomes([gifiPage(1, ['Note', 'Current year', 'Prior year'], [['Cash 1001', '3', '12,345', '10,000']], S100)]), [
      ['schedule_100_line_1001', '12345.00', 2025, null],
      ['schedule_100_line_1001', '10000.00', 2024, null],
    ]);
  });

  it('skips a small number before the amount that ends within a Note column’s title', () => {
    assert.deepEqual(outcomes([titled(cash([0.44, '3'], [0.7, '12,345']))]), [['schedule_100_line_1001', '12345.00', null]]);
  });

  // a real amount must never vanish: a note number with nothing after it is a visible hold
  it('holds a lone note number with no amount after it', () => {
    const held = ['schedule_100_line_1001', '', ROW_HOLDS[NUMBER_MAY_BE_NOTE]];
    assert.deepEqual(outcomes([page(1, 'Schedule 100', 'Cash 1001 Note 3', S100)]), [held]);
    assert.deepEqual(outcomes([titled(cash([0.45, '3']))]), [held]);
  });

  // main reads no columns from this header and holds the line; a far Note title changes nothing
  it('never skips a small amount far left of a Note column’s title', () => {
    const pages = [placed(1, flow(`Tax year end ${END}`), cells('Description GIFI', '2025', '2024', 'Note'), cash([X[0], '12'], [X[1], '11']), flow(S100))];
    assert.deepEqual(outcomes(pages), [COLUMNS_HELD('12.00')]);
  });

  it('keeps a small amount right of a Note column', () => {
    assert.deepEqual(outcomes([titled(cash([0.7, '45']))]), [['schedule_100_line_1001', '45.00', null]]);
  });

  it('holds a form line’s small number followed by an amount when nothing on the page names a note', () => {
    assert.deepEqual(outcomes([page(1, 'Schedule 1', 'Net income 300 5 41,500', S1)]), [['schedule_1_line_300', '', ROW_HOLDS[NUMBER_MAY_BE_NOTE]]]);
    assert.deepEqual(outcomes([page(1, 'Schedule 100', 'Cash 1001 3 12,345', S100)]), [COLUMNS_HELD('3.00')]);
  });

  it('names no Note column from “Notes to the financial statements” or a footnote’s “Note:”', () => {
    const notesTo: Placed = [[0.43, 'Notes'], [0.47, 'to'], [0.5, 'the'], [0.54, 'financial'], [0.62, 'statements']];
    const footnote: Placed = [[0.43, 'Note:'], [0.48, 'Amounts'], [0.55, 'are'], [0.59, 'in'], [0.62, 'dollars']];
    const yearThenNotes: Placed = [[0.37, '2025'], ...notesTo];
    for (const heading of [notesTo, footnote, yearThenNotes]) {
      const pages = [placed(1, flow('Schedule 100'), heading, cash([0.44, '7'], [0.7, '12,345']), flow(S100))];
      assert.deepEqual(outcomes(pages), [COLUMNS_HELD('7.00')], heading[0][1]);
    }
  });

  // CR-1 on #1069: a Note title sits on the column header, beside another column's title
  it('names no Note column from prose over the amounts', () => {
    const amounts = cash([0.78, '45'], [0.9, '50']);
    const prose: Placed[] = [
      [[0.7, 'Refer'], [0.74, 'to'], [0.78, 'Note']],
      [[0.78, 'NOTE']],
      [[0.73, 'See'], [0.78, 'Note']],
    ];
    for (const line of prose) {
      const above = placed(1, flow('Schedule 100'), line, amounts, flow(S100));
      const below = placed(1, flow('Schedule 100'), amounts, line, flow(S100));
      for (const pages of [[above], [below]]) assert.deepEqual(outcomes(pages), [COLUMNS_HELD('45.00')], line.map(([, text]) => text).join(' '));
    }
    const headed = placed(1, flow('Schedule 100'), [[0.78, 'NOTE'], [0.82, 'A']], cash([0.78, '45']), flow(S100));
    assert.deepEqual(outcomes([headed]), [['schedule_100_line_1001', '45.00', null]]);
  });

  // CR-1's P2 on #1069: the small number's line ends at the next code
  it('never holds a form line’s small amount for another code’s amount after it', () => {
    assert.deepEqual(outcomes([page(1, 'Schedule 1', 'Interest 104 12 Dividends 105 3,400', S1)]), [
      ['schedule_1_line_104', '12.00', null],
      ['schedule_1_line_105', '3400.00', null],
    ]);
  });

  // CR-1's P3 on #1045: one amount right of both named columns is in neither, so it is held
  it('holds one amount right of both columns its page names', () => {
    const pages = [placed(1, flow(`Tax year end ${END}`), cells('Description GIFI', 'Current year', 'Prior year'), cash([0.97, '12,345']), flow(S100))];
    assert.deepEqual(outcomes(pages), [COLUMNS_HELD('12345.00')]);
  });
});
