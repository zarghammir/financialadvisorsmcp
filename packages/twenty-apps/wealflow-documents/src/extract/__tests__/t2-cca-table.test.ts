import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { factTitle } from '../../review/facts-pane-model.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { CCA_HOLDS, CCA_TABLE, parseCcaSettings, readCcaTable, t2RowsAndCcaTable } from '../t2-cca-table.ts';
import { t2RowFacts } from '../t2-rows.ts';

// Made-up Schedule 8 pages laid out as CRA's T2 SCH 8 E (24) prints Part 2: three blocks of eight
// columns, each with its column numbers, its headings and its codes over the rows; only the first
// block prints the class. Money is printed flush right in its column, as tax software prints it.

const CH = 0.006;
const FOOTER = 'T2 SCH 8 E (24)';
// eight columns' edges, as a page fraction; centres halfway
const EDGES = [0.04, 0.12, 0.22, 0.34, 0.46, 0.58, 0.7, 0.82, 0.94];
const CENTRES = EDGES.slice(1).map((edge, at) => (EDGES[at] + edge) / 2);

type Placed = Array<readonly [number, string]>;

const width = (text: string): number => CH * [...text].length;
const right = (word: { boxX: number; boxWidth: number }): number => word.boxX + word.boxWidth;
const pageOf = (pageNumber: number, lines: readonly Placed[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    line.map(([x, text]) => ({ text, line: `p${pageNumber}-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: width(text), boxHeight: 0.012, confidence: null })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const flow = (text: string): Placed => {
  const out: Placed = [];
  let x = 0.05;
  for (const word of text.split(' ')) {
    out.push([x, word]);
    x += width(word) + 0.03;
  }
  return out;
};
const centred = (column: number, text: string): readonly [number, string] => [CENTRES[column] - width(text) / 2, text];
const flush = (column: number, text: string): readonly [number, string] => [EDGES[column + 1] - 0.005 - width(text), text];
// a header line: each column's code centred over it, '' for a column printing none
const codes = (...printed: string[]): Placed => printed.flatMap((code, column) => (code === '' ? [] : [centred(column, code)]));
const numbered = (first: number): Placed => CENTRES.map((_, column) => centred(column, String(first + column)));
// a row: the class centred in column 1, then [column, amount] pairs printed flush right
const row = (classText: string | null, ...cells: Array<readonly [number, string]>): Placed => [
  ...(classText === null ? [] : [centred(0, classText)]),
  ...cells.map(([column, amount]) => flush(column, amount)),
];

const BLOCK_1 = codes('200', '201', '203', '232', '205', '221', '222', '207');
const BLOCK_2 = codes('234', '', '236', '238', '', '225', '', '');
const BLOCK_3 = codes('', '', '224', '212', '213', '215', '217', '220');

const asDocument = (pages: readonly PageWordsFile[]): DocumentWords => documentWords(pages) as DocumentWords;

// the CRA layout: blocks 1 and 2 on the form's page 2, block 3 on its page 3
const craPages = ({ blockOneNumbers = true, blockThreeRows = [row(null, [3, '20'], [6, '2,100'], [7, '9,400']), row(null, [3, '30'], [6, '6,000'], [7, '14,000'])] } = {}): PageWordsFile[] => [
  pageOf(1, [
    flow('Part 2 – CCA calculation'),
    ...(blockOneNumbers ? [numbered(1)] : []),
    flow('Class Undepreciated capital Cost of acquisitions Proceeds of'),
    BLOCK_1,
    row('8', [1, '10,000'], [2, '2,000'], [7, '500']),
    row('10', [1, '20,000']),
    numbered(9),
    flow('Proceeds of dispositions UCC of the DIEP Immediate expensing'),
    BLOCK_2,
    row(null, [1, '11,500']),
    row(null, [1, '20,000']),
    flow('Totals'),
    flow(FOOTER),
  ]),
  pageOf(2, [
    flow('Part 2 – CCA calculation (continued)'),
    numbered(17),
    flow('Net capital cost CCA rate % Recapture of CCA Terminal loss CCA UCC at the end of the year'),
    BLOCK_3,
    ...blockThreeRows,
    [[0.05, 'Totals'], flush(6, '8,100')],
    flow('Enter the total of column 23 on line 403 of Form T2 SCH 1.'),
    flow(FOOTER),
  ]),
];

const cells = (document: DocumentWords) =>
  readCcaTable(document).facts.map((fact) => [fact.fieldName.replace('t2_schedule_50.', ''), fact.extractedValue, fact.holdReason]);

describe('a T2’s Schedule 8 class table, read as rows', () => {
  it('reads each class’s cells under their printed codes, the class from the first block, row for row', () => {
    const document = asDocument(craPages());
    assert.deepEqual(cells(document), [
      ['schedule_8_class_8_line_201', '10000.00', null],
      ['schedule_8_class_8_line_203', '2000.00', null],
      ['schedule_8_class_8_line_207', '500.00', null],
      ['schedule_8_class_10_line_201', '20000.00', null],
      ['schedule_8_class_8_line_212', '20', null],
      ['schedule_8_class_8_line_217', '2100.00', null],
      ['schedule_8_class_8_line_220', '9400.00', null],
      ['schedule_8_class_10_line_212', '30', null],
      ['schedule_8_class_10_line_217', '6000.00', null],
      ['schedule_8_class_10_line_220', '14000.00', null],
    ]);
    const { facts, ...counts } = readCcaTable(document);
    // column 10 (UCC) prints no code: never a line. Lines of words that print a number are left out,
    // counted: the totals with an amount, the note under the table and the form's footer
    assert.deepEqual(counts, { cells: 10, held: 0, classRows: 6, skippedLines: 4, maskedLines: 0, uncodedCells: 2, sinShown: 0 });
    const ucc = facts.find((fact) => fact.fieldName.endsWith('class_8_line_201'));
    assert.equal(ucc?.fieldLabel, 'Class 8: Undepreciated capital cost (UCC) at the beginning of the year');
    assert.deepEqual(ucc?.column, { kind: 'own' });
    assert.equal(ucc?.pageNumber, 1);
    assert.deepEqual(factTitle(ucc?.fieldName ?? ''), { name: 'Schedule 8 class 8', line: '201' });
  });

  it('reads the class from each block that prints one, a decimal class too', () => {
    const page = pageOf(1, [
      numbered(17),
      codes('200', '', '224', '212', '213', '215', '217', '220'),
      row('10.1', [3, '30'], [6, '9,000'], [7, '21,000']),
      flow(FOOTER),
    ]);
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_10_1_line_212', '30', null],
      ['schedule_8_class_10_1_line_217', '9000.00', null],
      ['schedule_8_class_10_1_line_220', '21000.00', null],
    ]);
  });

  it('holds every cell of a block printing no column numbers: a column with no code could sit unseen', () => {
    const held = cells(asDocument(craPages({ blockOneNumbers: false }))).filter(([name]) => /_line_20[137]$/.test(String(name)));
    assert.deepEqual(held.map(([, , hold]) => hold), [CCA_HOLDS.columnsNotKnown, CCA_HOLDS.columnsNotKnown, CCA_HOLDS.columnsNotKnown, CCA_HOLDS.columnsNotKnown]);
  });

  it('holds a block’s rows when they can’t be matched to the classes row for row', () => {
    const facts = cells(asDocument(craPages({ blockThreeRows: [row(null, [6, '2,100'])] })));
    assert.deepEqual(facts.slice(4), [['schedule_8_line_217', '2100.00', CCA_HOLDS.classNotKnown]]);
  });

  it('holds an amount across two columns, and two amounts in one column', () => {
    const page = pageOf(1, [
      numbered(1),
      BLOCK_1,
      [centred(0, '8'), [CENTRES[1] - 0.01, '10,000']],
      row('10', [1, '5,000'], [1, '6,000']),
      flow(FOOTER),
    ]);
    // 10,000 reaches past the centres of columns 2 and 3; 5,000 sits left of 6,000 in column 2
    const wide = page.words.find((word) => word.text === '10,000');
    if (wide !== undefined) wide.boxWidth = CENTRES[2] + 0.02 - wide.boxX;
    const left = page.words.find((word) => word.text === '5,000');
    if (left !== undefined) left.boxX -= 0.035;
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_203', '10000.00', CCA_HOLDS.acrossColumns],
      ['schedule_8_class_10_line_201', '5000.00', CCA_HOLDS.twoInColumn],
      ['schedule_8_class_10_line_201', '6000.00', CCA_HOLDS.twoInColumn],
    ]);
  });

  // a class row under codes('200', '', '224', '212', '213', '215', '217', '220'), the codes placed by `code`
  const classBlock = (code: (column: number, text: string) => readonly [number, string], ...cells: Array<readonly [number, string]>) =>
    pageOf(1, [
      numbered(17),
      ['200', '', '224', '212', '213', '215', '217', '220'].flatMap((printed, column) => (printed === '' ? [] : [code(column, printed)])),
      [centred(0, '8'), ...cells],
      flow(FOOTER),
    ]);
  const atLeft = (column: number, text: string): readonly [number, string] => [EDGES[column] + 0.005, text];
  const atRight = (column: number, text: string): readonly [number, string] => [EDGES[column + 1] - 0.005 - width(text), text];

  it('holds a rate printed at the left of its column, the column before it empty: never clean in that column', () => {
    assert.deepEqual(cells(asDocument([classBlock(centred, atLeft(3, '20'), atRight(6, '2,100'))])), [
      ['schedule_8_class_8_line_224', '20.00', CCA_HOLDS.offCode],
      ['schedule_8_class_8_line_217', '2100.00', null],
    ]);
  });

  it('holds a centred rate under codes printed at the right of each column', () => {
    const page = classBlock(atRight, centred(3, '20'), atRight(6, '2,100'));
    const numbers = page.words.filter((word) => /^\d{2}$/.test(word.text) && word.boxY === 0.03);
    for (const word of numbers) word.boxX = EDGES[Number(word.text) - 16] - 0.005 - word.boxWidth;
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_224', '20.00', CCA_HOLDS.offCode],
      ['schedule_8_class_8_line_217', '2100.00', null],
    ]);
  });

  it('holds a short CCA amount printed at the left of its column: never a clean terminal loss', () => {
    assert.deepEqual(cells(asDocument([classBlock(centred, atRight(3, '20'), atLeft(6, '900'))])), [
      ['schedule_8_class_8_line_212', '20', null],
      ['schedule_8_class_8_line_215', '900.00', CCA_HOLDS.offCode],
    ]);
  });

  it('control: a rate centred under centred codes, and a wide amount reaching into the column before, stay clean in their own columns', () => {
    const page = classBlock(centred, centred(3, '20'), atRight(6, '1,234,567,890.00'));
    // printed in a bigger type: it starts in column 6, past column 5's centre
    const wide = page.words.find((word) => word.text === '1,234,567,890.00');
    if (wide !== undefined) {
      const end = right(wide);
      wide.boxX = EDGES[6] - 0.02;
      wide.boxWidth = end - wide.boxX;
    }
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_212', '20', null],
      ['schedule_8_class_8_line_217', '1234567890.00', null],
    ]);
  });

  // a class row with its column numbers and codes both placed by `at`, the numbers `scale` times as wide
  type At = (column: number, wide: number) => number;
  const AT_LEFT: At = (column) => EDGES[column] + 0.005;
  const AT_CENTRE: At = (column, wide) => CENTRES[column] - wide / 2;
  const AT_RIGHT: At = (column, wide) => EDGES[column + 1] - 0.005 - wide;
  const laidOut = (at: At, scale: number, ...cells: Array<readonly [number, string]>) => {
    const page = classBlock((column, text) => [at(column, width(text)), text], ...cells);
    for (const word of page.words.filter((word) => word.line === 'p1-l1')) {
      word.boxWidth = width(word.text) * scale;
      word.boxX = at(Number(word.text) - 17, word.boxWidth);
    }
    return page;
  };

  it('holds a rate printed at the left of its column under codes and numbers printed at the right: never clean in the column before', () => {
    assert.deepEqual(cells(asDocument([laidOut(AT_RIGHT, 1, atLeft(3, '20'), atRight(6, '2,100'))])), [
      ['schedule_8_class_8_line_224', '20.00', CCA_HOLDS.offCode],
      ['schedule_8_class_8_line_217', '2100.00', null],
    ]);
  });

  it('control: under codes and numbers printed at the right, a rate and an amount printed flush right stay clean, one ending just past its number', () => {
    const page = laidOut(AT_RIGHT, 1, atRight(3, '20'), [AT_RIGHT(6, width('2,100')) + CH / 2, '2,100']);
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_212', '20', null],
      ['schedule_8_class_8_line_217', '2100.00', null],
    ]);
  });

  it('holds a rate printed at the left of its column when the column numbers print as wide as the codes: nothing tells how the headings are printed', () => {
    // the amount is held too: printed at the right, it could end in the column after
    assert.deepEqual(cells(asDocument([laidOut(AT_RIGHT, 1.5, atLeft(3, '20'), atRight(6, '2,100'))])), [
      ['schedule_8_class_8_line_224', '20.00', CCA_HOLDS.offCode],
      ['schedule_8_class_8_line_217', '2100.00', CCA_HOLDS.offCode],
    ]);
  });

  it('control: with wide column numbers centred, a centred rate stays clean, and an amount flush right is held', () => {
    assert.deepEqual(cells(asDocument([laidOut(AT_CENTRE, 1.5, centred(3, '20'), atRight(6, '2,100'))])), [
      ['schedule_8_class_8_line_212', '20', null],
      ['schedule_8_class_8_line_217', '2100.00', CCA_HOLDS.offCode],
    ]);
  });

  it('holds a rate when the codes line up with their numbers no one way', () => {
    const page = laidOut(AT_RIGHT, 1, atLeft(3, '20'), atRight(6, '2,100'));
    const shifted = page.words.find((word) => word.text === '213');
    if (shifted !== undefined) shifted.boxX -= CH * 1.5;
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_224', '20.00', CCA_HOLDS.offCode],
      ['schedule_8_class_8_line_217', '2100.00', CCA_HOLDS.offCode],
    ]);
  });

  it('holds a one-digit rate printed a character before its number under codes and numbers printed at the left: never clean in the column before', () => {
    assert.deepEqual(cells(asDocument([laidOut(AT_LEFT, 1, [AT_LEFT(3, CH) - CH * 1.2, '5'])])), [['schedule_8_class_8_line_224', '5.00', CCA_HOLDS.offCode]]);
  });

  it('control: under codes and numbers printed at the left, a rate starting half a character before its number stays clean', () => {
    assert.deepEqual(cells(asDocument([laidOut(AT_LEFT, 1, [AT_LEFT(3, CH) - CH / 2, '20'])])), [['schedule_8_class_8_line_212', '20', null]]);
  });

  it('holds an amount starting more than a character before its column under codes printed at the left: it reaches into the column before', () => {
    const page = laidOut(AT_LEFT, 1, [AT_LEFT(6, CH) - CH * 2.5, '12,345,678.00']);
    assert.deepEqual(cells(asDocument([page])), [['schedule_8_class_8_line_217', '12345678.00', CCA_HOLDS.offCode]]);
  });

  it('holds a class printed on two rows, the second time', () => {
    const page = pageOf(1, [numbered(1), BLOCK_1, row('8', [1, '10,000']), row('8', [1, '12,000']), flow(FOOTER)]);
    assert.deepEqual(cells(asDocument([page])), [
      ['schedule_8_class_8_line_201', '10000.00', null],
      ['schedule_8_class_8_line_201', '12000.00', CCA_HOLDS.readTwice],
    ]);
  });

  it('never reads a line with a hidden word, nor stores a value that shows a SIN', () => {
    const page = pageOf(1, [
      numbered(1),
      BLOCK_1,
      [centred(0, '8'), flush(1, '***-***-***'), flush(2, '2,000')],
      row('10', [1, '046454286']),
      row('12', [1, '046']),
      flow(FOOTER),
    ]);
    // the SIN's three groups, printed a space apart, read as one number
    const groups = page.words.find((word) => word.text === '046');
    if (groups !== undefined) {
      page.words.push({ ...groups, text: '454', boxX: right(groups) + 0.002 }, { ...groups, text: '286', boxX: right(groups) + 0.002 + width('454') + 0.002 });
    }
    const { facts, maskedLines, sinShown } = readCcaTable(asDocument([page]));
    // the page's own SIN guard bars a SIN-shaped word before the table sees its line
    assert.deepEqual([facts.length, maskedLines + sinShown], [0, 3]);
  });

  it('counts a second number in the class column, never a line', () => {
    const page = pageOf(1, [numbered(1), BLOCK_1, row('8', [0, '7'], [1, '10,000']), flow(FOOTER)]);
    const { facts, uncodedCells } = readCcaTable(asDocument([page]));
    assert.deepEqual([facts.map((fact) => fact.fieldName), uncodedCells], [['t2_schedule_50.schedule_8_class_8_line_201'], 1]);
  });

  it('reads nothing off a Schedule 8 page, or on a page with no table', () => {
    const elsewhere = pageOf(1, [numbered(1), BLOCK_1, row('8', [1, '10,000']), flow('T2 SCH 1 E (24)')]);
    const notes = pageOf(1, [flow('Note 3: If a class number has not been provided in Schedule II'), flow(FOOTER)]);
    assert.deepEqual([cells(asDocument([elsewhere])), cells(asDocument([notes]))], [[], []]);
  });

  it('takes its columns from the settings entry: a code the settings don’t list is a column never read', () => {
    const settings = parseCcaSettings({ ...CCA_TABLE, columns: CCA_TABLE.columns.filter((column) => column.code !== '203') });
    const { facts, uncodedCells } = readCcaTable(asDocument(craPages()), { settings });
    assert.equal(facts.some((fact) => fact.fieldName.endsWith('_line_203')), false);
    assert.equal(facts.find((fact) => fact.fieldName.endsWith('class_8_line_207'))?.extractedValue, '500.00');
    assert.equal(uncodedCells, 3);
  });

  it('refuses a settings entry with a code twice, a bad code or an unknown kind', () => {
    for (const broken of [
      { ...CCA_TABLE, columns: [...CCA_TABLE.columns, CCA_TABLE.columns[0]] },
      { ...CCA_TABLE, columns: [{ code: '21', kind: 'money', name: 'x' }] },
      { ...CCA_TABLE, columns: [{ code: '201', kind: 'count', name: 'x' }] },
    ]) {
      assert.throws(() => parseCcaSettings(broken));
    }
  });

  it('adds the table’s cells to the T2 family’s rows, and to no other family’s', () => {
    const document = asDocument(craPages());
    const both = t2RowsAndCcaTable(document, {});
    const rows = t2RowFacts(document, {});
    assert.equal(both.facts.length, rows.facts.length + 10);
    assert.equal(both.ccaTable.cells, 10);
    assert.equal(SCHEMA_PACK.T2?.rows, t2RowsAndCcaTable);
    for (const family of ['T1', 'NOA', 'TAX_FORM', 'CORPORATE_FINANCIALS']) assert.notEqual(SCHEMA_PACK[family]?.rows, t2RowsAndCcaTable);
  });
});
