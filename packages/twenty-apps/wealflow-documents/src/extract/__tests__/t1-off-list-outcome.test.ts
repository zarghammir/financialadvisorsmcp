import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BLANK_LINE_SENTENCE } from '../check-facts.ts';
import { type DocumentWords, documentWords } from '../document-words.ts';
import { onlySaysBlank } from '../../review/plain-blank.ts';
import { T1_CODES } from '../line-codes.ts';
import { LINE_NOT_READ_HOLD, LINE_WORDS_ONLY_HOLD, OFF_LIST_BLANK_HOLD, T1_ROW_HOLDS, t1BlankPlaces, t1LineOutcomes, t1RowFacts, walkT1 } from '../t1-rows.ts';
import { NOT_ON_LIST } from '../t2-rows.ts';
import { secondOffListDigits, secondReading } from '../t1-second.ts';

// #1001 (the product rule: every line ends as an amount, blank, not in the file or held): since #969 a
// number inside a line's words is sentence text, so a line off the CRA list printed with only
// words beside it had no row at all. Now it is held when a number stands in its words, else blank.
// The layout is #969's measured one, in thousandths of the page width; the words are made up.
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

// not 10100, which the return page of `layouts` prints
const LISTED = [...T1_CODES].sort().find((code) => code !== '10100') ?? '';
const OFF_LIST = '99999';
const OTHER_OFF_LIST = '99998';
const RETURN_TITLE = sentence('2025 Income Tax and Benefit Return', CODE_X);
const LIST_TITLE = sentence('Other information', CODE_X);
// #969's measured shapes: each is sentence text, never an amount
const NUMBER_IN_WORDS = [
  'Total paid for 2024',
  'Amounts carried forward from earlier years between 2019 & 2024',
  'Paid under the election made on form T2057',
  'Carried to the 2024provincial form',
];
const NO_NUMBER = ['', 'Total paid', 'Credits carried forward'];
const layouts = (...lines: Put[][]): Array<[label: string, document: DocumentWords]> => [
  ['the list page alone', documentOf([LIST_TITLE, ...lines])],
  ['the list page after a return page', documentOf([RETURN_TITLE, listLine('10100', 'Employment income', '61,300.00')], [LIST_TITLE, ...lines])],
];
type Second = Array<{ pageNumber: number; text: string }>;
const rowsOf = (document: DocumentWords, code: string, second?: Second) => t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${code}`));
const blanksOf = (document: DocumentWords, code: string, second?: Second) => t1BlankPlaces(document, { second }).filter((place) => place.code === code);
const WORDS_ONLY_OFF_LIST = `${LINE_WORDS_ONLY_HOLD} ${T1_ROW_HOLDS[NOT_ON_LIST]}`;

describe('a line off the list printed with no amount still gets an outcome (#1001)', () => {
  for (const description of NUMBER_IN_WORDS) {
    it(`holds the line, with no value, when only "${description}" is printed beside it`, () => {
      for (const [label, document] of layouts(listLine(OFF_LIST, description))) {
        const rows = rowsOf(document, OFF_LIST);
        assert.deepEqual(rows.map((fact) => fact.holdReason), [WORDS_ONLY_OFF_LIST], label);
        assert.deepEqual(rows.map((fact) => fact.extractedValue), [''], label);
        assert.equal(rows[0].pageNumber, document.words.find((word) => word.text === OFF_LIST)?.pageNumber, label);
        assert.deepEqual(blanksOf(document, OFF_LIST), [], label);
        // #969 stays: the number is never called unread
        assert.equal(rows.filter((fact) => fact.holdReason?.startsWith(LINE_NOT_READ_HOLD) === true).length, 0, label);
      }
    });
  }

  for (const description of NO_NUMBER) {
    it(`ends the line blank when ${description === '' ? 'nothing' : `only "${description}"`} is printed beside it`, () => {
      for (const [label, document] of layouts(listLine(OFF_LIST, description))) {
        assert.deepEqual(rowsOf(document, OFF_LIST), [], label);
        const blanks = blanksOf(document, OFF_LIST);
        // owner, 12-06: a plain blank, as a listed one; the unlisted number asks nothing of a blank
        assert.deepEqual(blanks.map((place) => place.holdReason), [undefined], label);
        assert.notDeepEqual(blanks.map((place) => place.holdReason), [OFF_LIST_BLANK_HOLD], label);
        const word = document.words.find((one) => one.text === OFF_LIST);
        assert.deepEqual([blanks[0].pageNumber, blanks[0].boxX, blanks[0].boxY], [word?.pageNumber, word?.boxX, word?.boxY], label);
      }
    });
  }

  it('leaves a listed line as it was: blank by the outcomes, with the usual reason', () => {
    for (const description of [...NUMBER_IN_WORDS, ...NO_NUMBER]) {
      for (const [label, document] of layouts(listLine(LISTED, description))) {
        assert.deepEqual(rowsOf(document, LISTED), [], `${label}, "${description}"`);
        assert.ok(t1LineOutcomes(document).blank.includes(LISTED), `${label}, "${description}"`);
        assert.deepEqual(blanksOf(document, LISTED).map((place) => place.holdReason), [undefined], `${label}, "${description}"`);
      }
    }
  });

  it('adds nothing for an off-list line whose amount is read, on its page or another', () => {
    for (const [label, document] of layouts(listLine(OFF_LIST, 'Total paid', '1,200.00'))) {
      assert.deepEqual(rowsOf(document, OFF_LIST).map((fact) => fact.extractedValue), ['1200.00'], label);
      assert.deepEqual(blanksOf(document, OFF_LIST), [], label);
    }
    const twice = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Total paid', '1,200.00')], [LIST_TITLE, listLine(OFF_LIST, 'Total paid for 2024')]);
    assert.deepEqual(rowsOf(twice, OFF_LIST).map((fact) => fact.extractedValue), ['1200.00']);
    assert.deepEqual(blanksOf(twice, OFF_LIST), []);
  });

  it('adds nothing for a line number named in a sentence', () => {
    const named: Put[] = sentence(`Enter this amount on line ${OFF_LIST} of your return`, CODE_X);
    for (const [label, document] of layouts(named)) {
      assert.deepEqual(rowsOf(document, OFF_LIST), [], label);
      assert.deepEqual(blanksOf(document, OFF_LIST), [], label);
    }
  });

  it('keeps one outcome a line, held over blank, wherever it is printed', () => {
    const heldAndEmpty = documentOf([LIST_TITLE, listLine(OFF_LIST, '')], [LIST_TITLE, listLine(OFF_LIST, 'Total paid for 2024')]);
    assert.deepEqual(rowsOf(heldAndEmpty, OFF_LIST).map((fact) => [fact.pageNumber, fact.holdReason]), [[2, WORDS_ONLY_OFF_LIST]]);
    assert.deepEqual(blanksOf(heldAndEmpty, OFF_LIST), []);
    const emptyTwice = documentOf([LIST_TITLE, listLine(OFF_LIST, '')], [LIST_TITLE, listLine(OFF_LIST, 'Total paid')]);
    assert.deepEqual(rowsOf(emptyTwice, OFF_LIST), []);
    assert.deepEqual(blanksOf(emptyTwice, OFF_LIST).map((place) => place.pageNumber), [1]);
  });

  it('gives each off-list line its own outcome, whatever its number', () => {
    for (const [label, document] of layouts(listLine(OFF_LIST, 'Total paid for 2024'), listLine(OTHER_OFF_LIST, 'Total paid'))) {
      assert.equal(rowsOf(document, OFF_LIST).length, 1, label);
      assert.deepEqual(rowsOf(document, OTHER_OFF_LIST), [], label);
      assert.equal(blanksOf(document, OTHER_OFF_LIST).length, 1, label);
    }
  });

  it('still holds a number in the cell as unread, once, with no second row', () => {
    for (const [label, document] of layouts(listLine(OFF_LIST, 'Total paid for 2024', '1.234.56'))) {
      assert.deepEqual(rowsOf(document, OFF_LIST).map((fact) => fact.holdReason), [`${LINE_NOT_READ_HOLD} ${T1_ROW_HOLDS[NOT_ON_LIST]}`], label);
      assert.deepEqual(blanksOf(document, OFF_LIST), [], label);
    }
  });

  it('counts the new held rows with the other held empty rows', () => {
    for (const [label, document] of layouts(listLine(OFF_LIST, 'Total paid for 2024'))) {
      const facts = t1RowFacts(document);
      assert.equal(facts.heldEmpty, facts.facts.filter((fact) => fact.extractedValue === '' && fact.holdReason !== null).length, label);
      assert.ok(facts.heldEmpty >= 1, label);
    }
  });

  // CR-1's B1 on #1002: the page text is the second witness. Digits it prints after the line's
  // number keep the line held, never blank: a printed amount never vanishes behind "blank"
  for (const shows of ['Total paid 1,234.56', 'Total paid 1234', 'Total paid (1,234.56) 7', 'Total paid 2024', 'LINE Total paid 1,234.56']) {
    it(`holds an off-list line the page words print empty when its second reading shows "${shows}"`, () => {
      const document = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Total paid')]);
      // #1004: "Line NNNNN" opening the page text's line is the row itself
      const printed = shows.startsWith('LINE ') ? `Line ${OFF_LIST} ${shows.slice('LINE '.length)}` : `${OFF_LIST} ${shows}`;
      const second = [{ pageNumber: 1, text: ['Other information', printed].join('\n') }];
      assert.deepEqual(rowsOf(document, OFF_LIST, second).map((fact) => [fact.extractedValue, fact.holdReason]), [['', `${LINE_NOT_READ_HOLD} ${T1_ROW_HOLDS[NOT_ON_LIST]}`]]);
      assert.deepEqual(blanksOf(document, OFF_LIST, second), []);
    });
  }

  for (const [shows, why] of [
    ['Total paid', 'no digits'],
    ['Total paid 3', 'only the row number, the line’s last word'],
    [`Enter this on line ${OFF_LIST} 1,234.56`, 'the number named in a sentence'],
  ] as const) {
    it(`keeps the line blank when the second reading prints ${why}`, () => {
      const document = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Total paid')]);
      const text = shows.includes(OFF_LIST) ? shows : `${OFF_LIST} ${shows}`;
      const second = [{ pageNumber: 1, text: ['Other information', text].join('\n') }];
      assert.deepEqual(rowsOf(document, OFF_LIST, second), []);
      assert.equal(blanksOf(document, OFF_LIST, second).length, 1);
    });
  }

  it('reads only that page’s second reading', () => {
    const document = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Total paid')], [LIST_TITLE, listLine(OTHER_OFF_LIST, 'Total paid')]);
    const second = [{ pageNumber: 2, text: `${OFF_LIST} Total paid 1,234.56` }];
    assert.equal(blanksOf(document, OFF_LIST, second).length, 1);
    assert.deepEqual(rowsOf(document, OFF_LIST, second), []);
  });

  it('notes off-list digits for this check only: the second reading makes no row of them', () => {
    const reading = secondReading([{ pageNumber: 1, text: `${OFF_LIST} Total paid 1,234.56\n${LISTED} Other 45.00` }]);
    assert.deepEqual([...secondOffListDigits(reading, 1)], [OFF_LIST]);
    assert.deepEqual([...secondOffListDigits(reading, 2)], []);
    // an off-list number is never a listed code's amount or a filled line
    const document = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Total paid')]);
    const facts = t1RowFacts(document, { second: [{ pageNumber: 1, text: `${OFF_LIST} Total paid 1,234.56` }] }).facts;
    assert.deepEqual(facts.map((fact) => fact.extractedValue).filter((value) => value !== ''), []);
  });
});

// 12-06: a text line can print several box codes (a table row of the claude-local OCR); a code the page
// words print as a line's own ends the one before it, as a listed code does, unless cents follow it
describe('a code the page words print ends the digits of the code before it on the text (12-06)', () => {
  const document = documentOf([LIST_TITLE, listLine(OFF_LIST, 'Do not use this area'), listLine(OTHER_OFF_LIST, '')]);
  const textOf = (row: string): Second => [{ pageNumber: 1, text: ['Other information', row].join('\n') }];
  const rows: [string, string][] = [
    ['a table row', `| Do not use this area. | ${OFF_LIST} | | | | ${OTHER_OFF_LIST} | |`],
    ['tick boxes', `${OFF_LIST} ☐ ${OTHER_OFF_LIST} ☐`],
  ];
  for (const [why, row] of rows) {
    it(`ends both lines blank when the text prints them on ${why}`, () => {
      for (const code of [OFF_LIST, OTHER_OFF_LIST]) {
        assert.deepEqual(rowsOf(document, code, textOf(row)), [], code);
        assert.equal(blanksOf(document, code, textOf(row)).length, 1, code);
      }
      // the second reading alone, with no page codes, still sees digits after the first (control)
      assert.ok(secondOffListDigits(secondReading(textOf(row)), 1).has(OFF_LIST));
    });
  }

  it('holds the first when cents follow the second: they may be its dollars', () => {
    const second = textOf(`Do not use this area ${OFF_LIST} ${OTHER_OFF_LIST} 50`);
    assert.deepEqual(blanksOf(document, OFF_LIST, second), []);
    assert.deepEqual(rowsOf(document, OFF_LIST, second).map((fact) => fact.extractedValue), ['']);
  });

  it('holds the first when an amount stands between them', () => {
    const second = textOf(`| Do not use this area. | ${OFF_LIST} | 1,234.56 | ${OTHER_OFF_LIST} | |`);
    assert.deepEqual(blanksOf(document, OFF_LIST, second), []);
  });

  // owner, 12-06: a blank, on the list or off it, is no row to check
  it('stores the off-list blank with the plain blank reason, so it is not counted to check', () => {
    const [place] = blanksOf(document, OFF_LIST, textOf(rows[0][1]));
    assert.equal(onlySaysBlank(place.holdReason ?? BLANK_LINE_SENTENCE), true);
    assert.equal(onlySaysBlank(OFF_LIST_BLANK_HOLD), false);
  });
});

// #1278 review B1: five plain digits the page words print after a listed code on its own line may be its
// amount (a lost comma, an empty cents box), even where the page words take them for an off-list code.
// They end the listed code's digits on the text only when printed apart from it. Made-up values.
describe('five digits after a listed code on its own line never end its digits on the text (#1278 B1)', () => {
  const AMOUNT_LIKE = '55555';
  const document = documentOf([LIST_TITLE, listLine(LISTED, 'Some label', AMOUNT_LIKE)]);
  const texts: [string, string][] = [
    ['a plain line', `${LISTED} ${AMOUNT_LIKE} Some label`],
    ['a table row', `| ${LISTED} | ${AMOUNT_LIKE} | Some label |`],
    ['label first', `Some label ${LISTED} ${AMOUNT_LIKE}`],
  ];
  for (const [shape, row] of texts) {
    it(`holds the listed line, never a plain blank, on ${shape}`, () => {
      const second: Second = [{ pageNumber: 1, text: ['Other information', row].join('\n') }];
      const outcomes = t1LineOutcomes(document, { second });
      assert.equal(outcomes.blank.includes(LISTED), false, shape);
      assert.equal(outcomes.held.includes(LISTED), true, shape);
      assert.deepEqual(
        blanksOf(document, LISTED, second).filter((place) => place.code === LISTED),
        [],
        shape,
      );
    });
  }
});

// #1278 re-review B1: the same, where the page words print the five digits on a line of their own (a), or
// on the code's line and starting another line too (b). Each stays held: the digits sit in the listed
// code's answer place. Made-up values.
describe('five digits in a listed code’s answer place never end its digits, wherever else they print (#1278 B1)', () => {
  const AMOUNT_LIKE = '55555';
  const AMOUNT_X = 600;
  const heldNotBlank = (document: DocumentWords, row: string, shape: string) => {
    const second: Second = [{ pageNumber: 1, text: ['Other information', row].join('\n') }];
    const outcomes = t1LineOutcomes(document, { second });
    assert.equal(outcomes.blank.includes(LISTED), false, shape);
    assert.equal(outcomes.held.includes(LISTED), true, shape);
    assert.deepEqual(blanksOf(document, LISTED, second), [], shape);
  };
  // (a) the amount alone in the amount column, on the line under the label
  const alone = documentOf([LIST_TITLE, listLine(LISTED, 'Some label'), [[AMOUNT_LIKE, AMOUNT_X, CODE_WIDTH]]]);
  for (const [shape, row] of [
    ['a plain line', `${LISTED} Some label ${AMOUNT_LIKE}`],
    ['a table row', `| ${LISTED} | Some label | ${AMOUNT_LIKE} |`],
  ] as const) {
    it(`holds the listed line when the digits print alone under its label, on ${shape} (shape a)`, () => heldNotBlank(alone, row, shape));
  }
  // (b) on the code's line, and starting another line further down the page
  const twice = documentOf([LIST_TITLE, listLine(LISTED, 'Some label', AMOUNT_LIKE), ...Array.from({ length: 8 }, () => sentence('Other words', DESCRIPTION_X)), listLine(AMOUNT_LIKE, 'Other label')]);
  it('holds the listed line when the digits print on its line and start another (shape b)', () => heldNotBlank(twice, `${LISTED} ${AMOUNT_LIKE} Some label`, 'b'));

  // the walk keeps each print's own line and whether it starts it: the comparison above runs on these
  it('the walk records each print’s page-word line, whether it starts it, and its answer place', () => {
    const printed = walkT1(twice).printedOn.get(1);
    const [code] = printed?.get(LISTED) ?? [];
    const prints = printed?.get(AMOUNT_LIKE) ?? [];
    assert.equal(code.starts, true);
    assert.deepEqual(
      prints.map((print) => [print.line === code.line, print.starts]),
      [
        [true, false],
        [false, true],
      ],
    );
    assert.equal(prints[1].line - code.line, 9);
    // the code's answer place runs from its right edge, over the lines beside it, to the page's edge here
    assert.equal(code.place.x0, (CODE_X + CODE_WIDTH) / THOUSANDTHS);
    assert.equal(code.place.x1, Number.POSITIVE_INFINITY);
    assert.equal(prints[0].x > code.place.x0 && prints[0].y >= code.place.y0 && prints[0].y <= code.place.y1, true);
    assert.equal(prints[1].y > code.place.y1, true);
  });

  it('the code’s answer place reaches one and a half lines above and below it, no further', () => {
    const below = (gap: number) => documentOf([LIST_TITLE, listLine(LISTED, 'Some label'), ...Array.from({ length: gap - 1 }, () => sentence('Other words', DESCRIPTION_X)), [[AMOUNT_LIKE, AMOUNT_X, CODE_WIDTH]]]);
    const placed = (gap: number) => {
      const printed = walkT1(below(gap)).printedOn.get(1);
      const [code] = printed?.get(LISTED) ?? [];
      const [print] = printed?.get(AMOUNT_LIKE) ?? [];
      return { code, inside: print.y >= code.place.y0 && print.y <= code.place.y1 };
    };
    const { code, inside } = placed(1);
    assert.ok(Math.abs(code.place.y1 - code.y - (LINE_HEIGHT / 2 + 1.5 * LINE_STEP)) < 1e-9);
    assert.ok(Math.abs(code.y - code.place.y0 - (LINE_HEIGHT / 2 + 1.5 * LINE_STEP)) < 1e-9);
    assert.equal(inside, true);
    // two lines under is past it (three steps would take it in)
    assert.equal(placed(2).inside, false);
  });

  it('a line ending in its row number closes the code’s answer place at the row number', () => {
    const ROW_X = 900;
    const numbered = documentOf([LIST_TITLE, [...listLine(LISTED, 'Some label'), ['12', ROW_X, 14]], [...listLine(OFF_LIST, 'Other label'), ['13', ROW_X, 14]], [...listLine(OTHER_OFF_LIST, 'More words'), ['14', ROW_X, 14]]]);
    const [code] = walkT1(numbered).printedOn.get(1)?.get(LISTED) ?? [];
    assert.equal(code.place.x1, ROW_X / THOUSANDTHS);
  });
});
