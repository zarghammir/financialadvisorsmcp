import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { documentWords } from '../document-words.ts';
import { COLUMNS_HOLD, PAGE_BLANK_HOLD, SEVERAL_HOLD, t1PageKindFacts } from '../t1-pages.ts';
import { flowLine, type PlacedLine } from './synthetic-t2.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { holdsSin } from '../../sin-gate/holds-sin.ts';

// #1088: made-up slip pages only. Each line is its words at a height, 0.03 apart from the top.
const page = (pageNumber: number, lines: readonly (string | PlacedLine)[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    (typeof line === 'string' ? flowLine(line) : line).map(([x, text]) => ({
      text,
      line: `p${pageNumber}-l${index + 1}`,
      boxX: x,
      boxY: 0.03 * (index + 1),
      boxWidth: 0.006 * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const rows = (...pages: PageWordsFile[]) => {
  const words = documentWords(pages);
  assert.ok(words !== undefined);
  return t1PageKindFacts(words).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]);
};

const TITLE = 'T5 Statement of Investment Income';
// two box captions side by side on one printed row: box 13 from 0.05, box 18 from 0.5
const SIDE_BY_SIDE: PlacedLine = [...flowLine('Box 13 Interest from Canadian sources', 0.05), ...flowLine('Box 18 Capital gains dividends', 0.5)];

describe('a slip row with two box captions side by side (#1088, CR-2 P3-a on #1074)', () => {
  it('each amount under its own caption is that box’s', () => {
    assert.deepEqual(rows(page(44, [TITLE, SIDE_BY_SIDE, [[0.25, '120.50'], [0.65, '1,000.00']]])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });

  it('one amount under one caption: that box only; the other is blank', () => {
    assert.deepEqual(rows(page(44, [TITLE, SIDE_BY_SIDE, [[0.65, '1,000.00']]])), [
      ['t1.t5.box_13', '', PAGE_BLANK_HOLD],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });

  it('an amount under neither caption, or across both, holds both and keeps neither', () => {
    // across the line where box 18's column starts; left of box 13's caption; right past box 18's
    for (const amounts of [[[0.47, '120.50']],[[0.02, '120.50'], [0.65, '1,000.00']], [[0.25, '120.50'], [0.95, '1,000.00']]] as PlacedLine[]) {
      const read = rows(page(44, [TITLE, SIDE_BY_SIDE, amounts]));
      assert.deepEqual(
        read.map(([name]) => name),
        ['t1.t5.box_13', 't1.t5.box_18'],
      );
      assert.ok(read.every(([, value, hold]) => value === '' && hold === COLUMNS_HOLD));
    }
  });

  it('two amounts under one caption hold that box; the other box keeps its own', () => {
    assert.deepEqual(rows(page(44, [TITLE, SIDE_BY_SIDE, [[0.1, '120.50'], [0.3, '9.00'], [0.65, '1,000.00']]])), [
      ['t1.t5.box_13', '', SEVERAL_HOLD],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });

  it('amounts printed on the caption row itself are each read in their own column', () => {
    const row: PlacedLine = [...flowLine('Box 13 Interest from Canadian sources 120.50', 0.05), ...flowLine('Box 18 Capital gains dividends 1,000.00', 0.55)];
    assert.deepEqual(rows(page(44, [TITLE, row])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });

  it('control: one caption a row still reads beside or under it, as before', () => {
    assert.deepEqual(rows(page(44, [TITLE, 'Box 13 Interest from Canadian sources', [[0.15, '120.50']], 'Box 18 Capital gains dividends 1,000.00'])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });
});

// CR-1 on #1123: a box the settings don't list, printed right of the last known caption
const WITH_BOX_19: PlacedLine = [
  ...flowLine('Box 13 Interest from Canadian sources', 0.02),
  ...flowLine('Box 18 Capital gains dividends', 0.38),
  ...flowLine('Box 19 Accrued income: Annuities', 0.68),
];

describe('a box with no setting printed beside known ones lends its amount to none (#1088, CR-1 on #1123)', () => {
  it('amounts under the first and third captions: box 13 has its own, box 18 never takes box 19’s', () => {
    assert.deepEqual(rows(page(44, [TITLE, WITH_BOX_19, [[0.15, '120.50'], [0.75, '45.00']]])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '', PAGE_BLANK_HOLD],
    ]);
  });

  it('an amount under the third caption only: no known box takes it', () => {
    assert.deepEqual(rows(page(44, [TITLE, WITH_BOX_19, [[0.75, '45.00']]])), [
      ['t1.t5.box_13', '', PAGE_BLANK_HOLD],
      ['t1.t5.box_18', '', PAGE_BLANK_HOLD],
    ]);
  });

  it('an amount under all three: each known box has its own, box 19’s is left out', () => {
    assert.deepEqual(rows(page(44, [TITLE, WITH_BOX_19, [[0.15, '120.50'], [0.45, '1,000.00'], [0.75, '45.00']]])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '1000.00', null],
    ]);
  });

  it('a nine-digit number under an unknown box is never box 18’s value', () => {
    // made-up, and fails the SIN check, so the run reads on
    const number = '123,456,780';
    assert.equal(holdsSin(number.replace(/,/g, ' ')), false);
    const captions: PlacedLine = [...flowLine('Box 13 Interest from Canadian sources', 0.02), ...flowLine('Box 18 Capital gains dividends', 0.38), ...flowLine('Box 22 Recipient identification number', 0.68)];
    const read = rows(page(44, [TITLE, captions, [[0.75, number]]]));
    assert.deepEqual(read, [
      ['t1.t5.box_13', '', PAGE_BLANK_HOLD],
      ['t1.t5.box_18', '', PAGE_BLANK_HOLD],
    ]);
  });

  it('a box number printed without the box word ends the column too', () => {
    const captions: PlacedLine = [...flowLine('Box 13 Interest from Canadian sources', 0.02), ...flowLine('Box 18 Capital gains dividends', 0.38), ...flowLine('19 Accrued income: Annuities', 0.68)];
    assert.deepEqual(rows(page(44, [TITLE, captions, [[0.75, '45.00']]])), [
      ['t1.t5.box_13', '', PAGE_BLANK_HOLD],
      ['t1.t5.box_18', '', PAGE_BLANK_HOLD],
    ]);
  });

  it('an amount printed on the caption row after an unknown box is not the known box’s', () => {
    const row: PlacedLine = [...flowLine('Box 13 Interest from Canadian sources 120.50', 0.02), ...flowLine('Box 18 Capital gains dividends', 0.45), ...flowLine('Box 19 Accrued 45.00', 0.75)];
    assert.deepEqual(rows(page(44, [TITLE, row])), [
      ['t1.t5.box_13', '120.50', null],
      ['t1.t5.box_18', '', PAGE_BLANK_HOLD],
    ]);
  });
});

describe('a heading worded like a box caption is no box row (#1088, CR-2 P3-b on #1074)', () => {
  it('a list’s heading on a slip page gives no blank box; the list still reads', () => {
    assert.deepEqual(rows(page(45, ['Investment income summary', 'T5 slips', 'Interest from Canadian sources', 'Testland Savings Bank 120.50', 'Total 120.50'])), [
      ['t1.investment_income.interest_by_payer_1', '120.50', null],
      ['t1.investment_income.interest_by_payer_total', '120.50', null],
    ]);
  });

  it('control: the same words with an amount under them are still the box’s', () => {
    assert.deepEqual(rows(page(45, ['Investment income summary', 'T5 slips', 'Interest from Canadian sources', [[0.15, '120.50']], 'Total 120.50'])), [['t1.t5.box_13', '120.50', null]]);
  });

  it('control: a caption with nothing printed is still a blank box when no list is headed by it', () => {
    assert.deepEqual(rows(page(44, [TITLE, 'Box 13 Interest from Canadian sources'])), [['t1.t5.box_13', '', PAGE_BLANK_HOLD]]);
  });
});
