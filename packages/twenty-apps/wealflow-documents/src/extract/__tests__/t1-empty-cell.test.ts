import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DocumentWords, documentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { LINE_NOT_READ_HOLD, t1RowFacts, walkT1 } from '../t1-rows.ts';

// #969 (the team’s test of a real return, 17 Nov): a list page prints the line number at the left,
// the answer cell after it, then a description. A year, a form's name or a rate in the
// description is not a number printed in the cell: an empty cell ends with no "couldn't read" row.
// The layout is the measured one, in thousandths of the page width; the words are made up.
const THOUSANDTHS = 1000;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
const CODE_X = 50;
const CODE_WIDTH = 37;
const CELL_X = 152;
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
const DESCRIPTION_X = 234;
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

const LISTED = [...T1_CODES].sort()[0];
const OTHER_LISTED = [...T1_CODES].sort()[1];
const OFF_LIST = '99999';
const RETURN_TITLE = sentence('2025 Income Tax and Benefit Return', CODE_X);
const LIST_TITLE = sentence('Other information', CODE_X);
// the measured shapes: a year ends the words, two years with a mark between, digits joined by a
// bracket and a point, a letter glued before four digits, four digits glued before letters
const DESCRIPTIONS = [
  'Total paid for 2024',
  'Amounts carried forward from earlier years between 2019 & 2024',
  'Instalment 100(12.5) interest charged',
  'Paid under the election made on form T2057',
  'Carried to the 2024provincial form',
];
const unreadRows = (document: DocumentWords, code: string) =>
  t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes(code) && fact.holdReason?.startsWith(LINE_NOT_READ_HOLD) === true);
const layouts = (lines: Put[][]): Array<[label: string, document: DocumentWords]> => [
  ['the list page alone', documentOf([LIST_TITLE, ...lines])],
  ['the list page after a return page', documentOf([RETURN_TITLE, listLine('10100', 'Employment income', '61,300.00')], [LIST_TITLE, ...lines])],
];

describe('an empty answer cell is blank, not an unread number (#969)', () => {
  for (const description of DESCRIPTIONS) {
    it(`calls no place unread for an empty cell before "${description}"`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const [label, document] of layouts([listLine(code, description)])) {
          assert.deepEqual(unreadRows(document, code), [], `${code}, ${label}`);
          assert.equal(walkT1(document).unreadAt.length, 0, `${code}, ${label}`);
        }
      }
    });
  }

  // something printed in the cell that no rule reads whole still ends held, whatever follows it
  for (const cell of ['2024', '1.234.56', '12 345', '100(12.5)', '2024ab']) {
    it(`still holds the place when the cell prints "${cell}" before the description`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const description of DESCRIPTIONS) {
          for (const [label, document] of layouts([listLine(code, description, cell)])) {
            assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}, ${description}`);
          }
        }
      }
    });
  }

  // letters after a number make no sentence of it: a mark such as "CR" follows amounts too. So a
  // description that starts with a year, right after an empty cell, still ends held (not measured)
  it('still holds a number with words only after it', () => {
    for (const code of [OFF_LIST, LISTED]) {
      for (const [label, document] of layouts([listLine(code, '2024 instalment payments')])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
      for (const [label, document] of layouts([listLine(code, 'Total paid for 2024', '1.234.56 CR')])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
    }
  });

  // CR-1's blocker A on #974: a number before the amount found leaves it unknown which is the
  // line's own, whatever words it follows. Main held these; the second amount is never kept.
  for (const first of ['(1,234.56)', '2024', '3500']) {
    it(`holds the line when "${first}" ends the description and an amount stands farther right`, () => {
      const description = sentence(`Total paid ${first}`, DESCRIPTION_X);
      const amountX = DESCRIPTION_X + CHARACTER * 40;
      // a listed line the return page of `layouts` does not print
      for (const code of [OFF_LIST, OTHER_LISTED]) {
        const line: Put[] = [[code, CODE_X, CODE_WIDTH], ...description, ['5,000.00', amountX, 8 * CHARACTER]];
        for (const [label, document] of layouts([line])) {
          const stored = t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes(code));
          assert.deepEqual(stored.map((fact) => fact.extractedValue).filter((value) => value !== ''), [], `${code}, ${label}`);
          assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
        }
      }
    });
  }

  // CR-1's note B, ruled in by the team: only shapes that are no money are part of a sentence.
  // Anything money-shaped a space after the description stays held, as on main
  for (const money of ['(1,234.56)', '(2024)', '-2024', '1.234.56', '12 345', '1,2a4.56', '3500']) {
    it(`still holds the place when "${money}" is printed a space after the description`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const [label, document] of layouts([listLine(code, `Total paid for ${money}`)])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
      }
    });
  }

  // a short word of letters in front, in the cell itself, never excuses what follows it
  for (const cell of ['CR 1.234.56', 'DR (1,234.56)', 'CAD 12 345', 'approx 1.234.56', 'CR 2024', 'DR T2057']) {
    it(`still holds the place when the cell prints "${cell}"`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const [label, document] of layouts([listLine(code, 'Total paid', cell)])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
      }
    });
  }

  // CR-1's note A on #974, ruled in by the team: "CR" and "DR" mark money, and only a CRA form's
  // own shape (T and three or four digits) is a form's name
  for (const tail of ['CR1234', 'DR12345', 'US1234', 'AB1234', 'DR 2024', 'CR T2057', '2024 CR']) {
    it(`still holds the place when "${tail}" is printed a space after the description`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const [label, document] of layouts([listLine(code, `Total paid for ${tail}`)])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
      }
    });
  }

  it('never counts "CR" or "DR" as a word of the sentence', () => {
    for (const code of [OFF_LIST, LISTED]) {
      for (const [label, document] of layouts([listLine(code, 'DR for 2024')])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}`);
      // control: two plain words before the year are a sentence
      for (const [label, document] of layouts([listLine(code, 'due for 2024')])) assert.equal(unreadRows(document, code).length, 0, `${code}, ${label}`);
    }
  });

  // and what stands in the cell's place is never a sentence, however many words it has
  for (const cell of ['approx 2024', 'Amount 2024', 'net of 2024', 'approx T2057', 'approx CR1234', 'paid for the year 2024']) {
    it(`still holds the place when the cell prints "${cell}"`, () => {
      for (const code of [OFF_LIST, LISTED]) {
        for (const description of ['', 'Total paid']) {
          for (const [label, document] of layouts([listLine(code, description, cell)])) assert.equal(unreadRows(document, code).length, 1, `${code}, ${label}, "${description}"`);
        }
      }
    });
  }

  it('still reads an amount printed in the cell before a description with a year in it', () => {
    for (const [label, document] of layouts([listLine(OFF_LIST, DESCRIPTIONS[0], '1,200.00')])) {
      const stored = t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes(OFF_LIST));
      assert.deepEqual(stored.map((fact) => fact.extractedValue), ['1200.00'], label);
    }
  });

  // one space from a word of letters is the sentence; farther off the number stands alone
  it('holds a number that stands apart from the words, and not one a space from them', () => {
    const SPACE = CHARACTER;
    const wordsEnd = DESCRIPTION_X + CHARACTER * 'Total paid'.length;
    for (const [gap, held] of [[1, 0], [3, 1], [12, 1]] as const) {
      const line: Put[] = [[OFF_LIST, CODE_X, CODE_WIDTH], ...sentence('Total paid', DESCRIPTION_X), ['2024', wordsEnd + gap * SPACE, 4 * CHARACTER]];
      assert.equal(unreadRows(documentOf([LIST_TITLE, line]), OFF_LIST).length, held, `${gap} characters`);
    }
  });
});
