import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DocumentWords, documentWords, pageLines } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { printedPage } from '../t1-printed.ts';
import { LINE_NOT_READ_HOLD, readFromPagesHold, t1BlankPlaces, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';
import { secondListedDigits, secondReading } from '../t1-second.ts';

// #1004 (CR-1's P1 on #1002): a listed line the page words print empty ended blank although the
// page's second reading printed a number after its code. Any digits there that are no row number
// now hold it, as #1001 does for a line off the list. The layout is #969's measured one; the words
// are made up.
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
// not 10100, which other tests' return pages print
const LISTED = [...T1_CODES].sort().find((code) => code !== '10100') ?? '';
const LIST_TITLE = sentence('Other information', CODE_X);
const pageOf = (line: Put[]): DocumentWords => documentOf([LIST_TITLE, line]);
const secondOf = (...lines: string[]) => [{ pageNumber: 1, text: ['Other information', ...lines].join('\n') }];
const outcomeOf = (document: DocumentWords, second: ReturnType<typeof secondOf>) => {
  const outcomes = t1LineOutcomes(document, { second });
  return outcomes.read.includes(LISTED) ? 'read' : outcomes.held.includes(LISTED) ? 'held' : outcomes.blank.includes(LISTED) ? 'blank' : 'none';
};
const heldRows = (document: DocumentWords, second: ReturnType<typeof secondOf>) =>
  t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${LISTED}`) && fact.extractedValue === '' && fact.holdReason === LINE_NOT_READ_HOLD);
const blankPlaces = (document: DocumentWords, second: ReturnType<typeof secondOf>) => t1BlankPlaces(document, { second }).filter((place) => place.code === LISTED);
// #969's measured descriptions: their numbers are sentence text on the page words and on the page text
const IN_WORDS = [
  'Total paid for 2024',
  'Amounts carried forward from earlier years between 2019 & 2024',
  'Instalment 100(12.5) interest charged',
  'Paid under the election made on form T2057',
  'Carried to the 2024provincial form',
];

describe('a listed line its second reading prints a number for is held, never blank (#1004)', () => {
  it('is blank with no second reading, as on main (control)', () => {
    assert.equal(outcomeOf(pageOf(listLine(LISTED, 'Total paid')), []), 'blank');
  });

  for (const shows of [`Line ${LISTED} Total paid 1,234.56`, `${LISTED} Total paid 1234`, `${LISTED} Total paid 1 234,56`, `${LISTED} Total paid 45 3`, `${LISTED} DR for 2024`]) {
    it(`holds the line when the second reading prints "${shows}"`, () => {
      const document = pageOf(listLine(LISTED, 'Total paid'));
      const second = secondOf(shows);
      assert.equal(outcomeOf(document, second), 'held');
      assert.equal(heldRows(document, second).length, 1);
      assert.deepEqual(blankPlaces(document, second), []);
    });
  }

  for (const [shows, why] of [
    [`${LISTED} Total paid`, 'no digits'],
    [`${LISTED} Total paid 3`, 'only the row number, the line’s last word'],
    [`Enter this amount on line ${LISTED} 1,234.56`, 'the line named in a sentence'],
    [`Total from lines 10100 and ${LISTED} 1,234.56`, 'the line named after another in a sentence'],
  ] as const) {
    it(`keeps the line blank when the second reading prints ${why}`, () => {
      const document = pageOf(listLine(LISTED, 'Total paid'));
      const second = secondOf(shows);
      assert.equal(outcomeOf(document, second), 'blank');
      assert.equal(blankPlaces(document, second).length, 1);
    });
  }

  for (const description of IN_WORDS) {
    it(`keeps #969's blank when both readings print "${description}"`, () => {
      const document = pageOf(listLine(LISTED, description));
      for (const second of [[], secondOf(`${LISTED} ${description}`), secondOf(`Line ${LISTED} ${description}`), secondOf(`${LISTED} ${description} 7`)]) {
        assert.equal(outcomeOf(document, second), 'blank', JSON.stringify(second));
        assert.deepEqual(heldRows(document, second), []);
      }
    });
  }

  it('changes no line that reads clean today', () => {
    const document = pageOf(listLine(LISTED, 'Total paid', '1,200.00'));
    const facts = (second: ReturnType<typeof secondOf>) => t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${LISTED}`)).map((fact) => [fact.extractedValue, fact.holdReason]);
    for (const shows of [`${LISTED} Total paid 1,200.00 4`, `Line ${LISTED} Total paid 1,200.00`, `${LISTED} Total paid 1,200.00 2024 7`]) {
      assert.equal(outcomeOf(document, secondOf(shows)), 'read', shows);
      assert.deepEqual(facts(secondOf(shows)), [['1200.00', null]], shows);
    }
  });

  it('follows the page rule a printed amount already has', () => {
    const document = documentOf([LIST_TITLE, listLine(LISTED, 'Total paid')], [LIST_TITLE, listLine('99999', 'Other')]);
    for (const pageNumber of [1, 2]) {
      const asAmount = outcomeOf(document, [{ pageNumber, text: `${LISTED} Total paid 1,234.56` }]);
      assert.equal(outcomeOf(document, [{ pageNumber, text: `${LISTED} Total paid 1234` }]), asAmount, `page ${pageNumber}`);
      assert.equal(outcomeOf(document, [{ pageNumber, text: `${LISTED} Total paid 45 3` }]), asAmount, `page ${pageNumber}`);
    }
  });

  it('notes the digits for this check only: no row takes a value from them', () => {
    const reading = secondReading(secondOf(`Line ${LISTED} Total paid 1234`));
    assert.deepEqual([...secondListedDigits(reading, 1)], [LISTED]);
    const facts = t1RowFacts(pageOf(listLine(LISTED, 'Total paid')), { second: secondOf(`Line ${LISTED} Total paid 1234`) }).facts;
    assert.deepEqual(facts.map((fact) => fact.extractedValue).filter((value) => value !== ''), []);
  });
});

// #1158: CRA's long forms number their rows past 99. A listed line printed empty but for a "+" and
// its three-digit row number was held, since the page text prints that number after the code.
// Made-up rows in the measured shape: words, the code, a mark, the row number at the right margin.
const ROW_CODES = ['31200', '31217', '31260', '31900', '32300'];
const TARGET = ROW_CODES[2];
const ROW_X = 780;
const rowLine = (code: string, row: string, cell = '', before = 'Amount for something'): Put[] => [
  ...sentence(before, CODE_X),
  [code, 600, CODE_WIDTH],
  ['+', 645, CHARACTER],
  ...(cell === '' ? [] : sentence(cell, 680)),
  ...(row === '' ? [] : [[row, ROW_X, CHARACTER * row.length] as Put]),
];
const TITLE = sentence('Step 2 Federal non-refundable tax credits', CODE_X);
// each line's row number and printed cell, on both readings; `text` overrides the target's page text
const tablePage = (rows: readonly string[], cells: Record<string, string> = {}, text: Record<string, string> = {}) => {
  const document = documentOf([TITLE, ...ROW_CODES.map((code, at) => rowLine(code, rows[at], cells[code] ?? ''))]);
  const second = [{ pageNumber: 1, text: ['Step 2 Federal non-refundable tax credits', ...ROW_CODES.map((code, at) => text[code] ?? ['Amount for something', code, '+', cells[code] ?? '', rows[at]].filter((part) => part !== '').join(' '))].join('\n') }];
  return { document, second };
};
const outcome = (document: DocumentWords, second: { pageNumber: number; text: string }[], code = TARGET) => {
  const outcomes = t1LineOutcomes(document, { second });
  return outcomes.read.includes(code) ? 'read' : outcomes.held.includes(code) ? 'held' : outcomes.blank.includes(code) ? 'blank' : 'none';
};
const notRead = (document: DocumentWords, second: { pageNumber: number; text: string }[]) =>
  t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${TARGET}`) && fact.holdReason === LINE_NOT_READ_HOLD);
const RUN = ['118', '119', '120', '121', '122'];

describe('a listed line printed empty but for its three-digit row number is blank (#1158)', () => {
  it('uses list codes', () => {
    for (const code of ROW_CODES) assert.ok(T1_CODES.has(code), code);
  });

  it('stores the line blank when both readings print only its code and the page’s row number', () => {
    const { document, second } = tablePage(RUN);
    for (const code of ROW_CODES) assert.equal(outcome(document, second, code), 'blank', code);
    assert.deepEqual(notRead(document, second), []);
    assert.equal(t1BlankPlaces(document, { second }).filter((place) => place.code === TARGET).length, 1);
  });

  it('keeps two-digit row numbers blank, as before (control)', () => {
    const { document, second } = tablePage(['18', '19', '20', '21', '22']);
    assert.equal(outcome(document, second), 'blank');
  });

  for (const [why, rows, cells, text] of [
    ['a three-digit amount with no cents where the row number goes', ['118', '119', '500', '121', '122'], {}, {}],
    ['row numbers that do not run one after another', ['118', '140', '163', '187', '205'], {}, {}],
    ['an amount the page text prints beside the row number', RUN, {}, { [TARGET]: `Amount for something ${TARGET} + 1,234.56 120` }],
    // #1158's label rule: a small number in the words is the label's ("Amount for 3 children"); an amount is not
    ['an amount in the page text’s words', RUN, {}, { [TARGET]: `Amount for 1,234.56 ${TARGET} + 120` }],
    ['a page text row number that is not the page words’ one', RUN, {}, { [TARGET]: `Amount for something ${TARGET} + 121` }],
    ['an amount the page words print in the cell, the page text not', RUN, { [TARGET]: '45' }, { [TARGET]: `Amount for something ${TARGET} + 120` }],
  ] as const) {
    it(`keeps the hold with ${why}`, () => {
      const { document, second } = tablePage(rows, cells, text);
      assert.equal(outcome(document, second), 'held');
    });
  }

  it('keeps the hold when the page words print an amount in the line’s words', () => {
    const lines = ROW_CODES.map((code, at) => rowLine(code, RUN[at], '', code === TARGET ? 'Amount for 1,234.56 children' : 'Amount for something'));
    const document = documentOf([TITLE, ...lines]);
    const second = [{ pageNumber: 1, text: ['Step 2', ...ROW_CODES.map((code, at) => `Amount for something ${code} + ${RUN[at]}`)].join('\n') }];
    assert.equal(outcome(document, second), 'held');
  });

  it('keeps the hold when the page prints the code again with an amount', () => {
    const lines = [TITLE, ...ROW_CODES.map((code, at) => rowLine(code, RUN[at])), sentence('Carried over', CODE_X), [[TARGET, 600, CODE_WIDTH], ['1,234.56', 700, 56]] as Put[]];
    const document = documentOf(lines);
    const second = [{ pageNumber: 1, text: ['Step 2', ...ROW_CODES.map((code, at) => `Amount for something ${code} + ${RUN[at]}`), `${TARGET} 1,234.56`].join('\n') }];
    assert.notEqual(outcome(document, second), 'blank');
  });

  it('keeps the hold when the page words print the code again on a line with another number', () => {
    const lines = [TITLE, ...ROW_CODES.map((code, at) => rowLine(code, RUN[at])), [...sentence('See 3 notes', CODE_X), [TARGET, 600, CODE_WIDTH]] as Put[]];
    const document = documentOf(lines);
    const second = [{ pageNumber: 1, text: ['Step 2', ...ROW_CODES.map((code, at) => `Amount for something ${code} + ${RUN[at]}`), `See 3 notes ${TARGET}`].join('\n') }];
    assert.equal(outcome(document, second), 'held');
  });

  it('keeps the hold when the page text prints the code again with other digits', () => {
    const { document } = tablePage(RUN);
    const second = [{ pageNumber: 1, text: ['Step 2', ...ROW_CODES.map((code, at) => `Amount for something ${code} + ${RUN[at]}`), `${TARGET} 45 3`].join('\n') }];
    assert.equal(outcome(document, second), 'held');
  });

  // CR-1 on #1162: the scan misses the line's row number, and its box prints a whole-dollar amount
  // that fits the run. It stands in the amount column, not the row numbers'
  it('keeps the hold for a whole-dollar amount that fits the run but not the row-number column', () => {
    const { document, second } = tablePage(['118', '119', '', '121', '122'], { [TARGET]: '120' });
    assert.equal(outcome(document, second), 'held');
  });

  const shifted = (x: number) => {
    const lines = ROW_CODES.map((code, at) => (code === TARGET ? [...rowLine(code, ''), ['120', x, CHARACTER * 3] as Put] : rowLine(code, RUN[at])));
    return { document: documentOf([TITLE, ...lines]), second: tablePage(RUN).second };
  };
  it('keeps the hold when the row number stands out of line with the others', () => {
    const { document, second } = shifted(ROW_X - 3 * CHARACTER);
    assert.equal(outcome(document, second), 'held');
  });
  it('is blank when the row number sits within a character of the others (control)', () => {
    const { document, second } = shifted(ROW_X + 5);
    assert.equal(outcome(document, second), 'blank');
  });

  // CR-1's P3 on #1162, the team’s ruling: the return's line printed with only its row number prints
  // nothing, so #964 answers it from the page that prints this year's amount
  it('answers a return line printed with only its row number from the page with its amount (#964)', () => {
    const FOOTER = sentence('5010-R E (24) Page 1 of 2', CODE_X);
    const worksheet = [sentence('Credits worksheet', CODE_X), [...sentence('Some words', CODE_X), [TARGET, 600, CODE_WIDTH], ['1,234.56', 700, 56]] as Put[], sentence('Credits worksheet Page 1 of 1', CODE_X)];
    const document = documentOf(worksheet, [TITLE, ...ROW_CODES.map((code, at) => rowLine(code, RUN[at])), FOOTER]);
    const returnText = tablePage(RUN).second[0].text;
    const second = [{ pageNumber: 1, text: `Credits worksheet\nSome words ${TARGET} 1,234.56` }, { pageNumber: 2, text: returnText }];
    const facts = t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${TARGET}`));
    assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason]), [['1234.56', 1, null]]);
    assert.equal(outcome(document, second), 'read');
    // control: the return's page text prints an amount for it: the line stays held
    const withAmount = [second[0], { pageNumber: 2, text: returnText.replace(`${TARGET} + 120`, `${TARGET} + 45 120`) }];
    assert.equal(outcome(document, withAmount), 'held');
  });

  it('changes no line that reads clean today', () => {
    const { document, second } = tablePage(RUN, { [TARGET]: '1,200.00' });
    assert.equal(outcome(document, second), 'read');
    const facts = t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${TARGET}`));
    assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['1200.00', null]]);
  });
});

// #1158: a rate after a times sign and a whole-dollar sum with its bracket are the form's own text,
// as the page words already rule (#946): printed after an empty line's code, they hold it no more
describe('the form’s own rate or bracketed sum after a code holds no line (#1158)', () => {
  for (const shows of [`${LISTED} Total paid × 15% = 3`, `${LISTED} Total paid x 5.06% = 3`, `${LISTED} Total paid (maximum $500)`, `${LISTED} Total paid ($2,000)`]) {
    it(`keeps the line blank when the page text prints "${shows}"`, () => {
      const document = pageOf(listLine(LISTED, 'Total paid'));
      const second = secondOf(shows);
      assert.equal(outcomeOf(document, second), 'blank');
      assert.equal(blankPlaces(document, second).length, 1);
      assert.deepEqual(heldRows(document, second), []);
    });
  }

  for (const [shows, why] of [
    [`${LISTED} Total paid $1,234.56`, 'a "$" amount with cents and no bracket'],
    [`${LISTED} Total paid ($1,234.56)`, 'a "$" amount with cents in brackets'],
    [`${LISTED} Total paid $500`, 'a "$" sum with no bracket'],
    [`${LISTED} Total paid 15% 3`, 'a percent with no times sign before it'],
    [`${LISTED} Total paid = 15% 3`, 'a percent after another sign'],
    [`${LISTED} Total paid × 15% = 1,234.56`, 'a real amount beside the rate'],
    [`${LISTED} Total paid (maximum $500) 45 3`, 'another number beside the bracketed sum'],
  ] as const) {
    it(`keeps the hold with ${why}`, () => {
      const document = pageOf(listLine(LISTED, 'Total paid'));
      const second = secondOf(shows);
      assert.equal(outcomeOf(document, second), 'held');
      assert.deepEqual(blankPlaces(document, second), []);
    });
  }

  for (const cell of ['× 15% =', '(maximum $500)']) {
    it(`stores the line blank with "${cell}" and a three-digit row number on both readings`, () => {
      const { document, second } = tablePage(RUN, { [TARGET]: cell });
      assert.equal(outcome(document, second), 'blank');
      assert.deepEqual(notRead(document, second), []);
    });
  }

  for (const [cell, why] of [
    ['15%', 'a percent with no times sign'],
    ['$500', 'a "$" sum with no bracket'],
    ['× 15% = 45', 'a number after the rate'],
  ] as const) {
    it(`keeps the hold beside a three-digit row number with ${why}`, () => {
      const { document, second } = tablePage(RUN, { [TARGET]: cell });
      assert.notEqual(outcome(document, second), 'blank');
    });
  }

  it('reads a clean amount after the rate the same as on main', () => {
    const document = pageOf(listLine(LISTED, 'Total paid', '1,200.00'));
    const facts = t1RowFacts(document, { second: secondOf(`${LISTED} Total paid × 15% = 1,200.00`) }).facts.filter((fact) => fact.fieldName.includes(`line_${LISTED}`));
    assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['1200.00', null]]);
  });
});

// #1158: some returns print a row number with a star before it, like a bullet. It is a row number
// only in the page's run and where the page's other row numbers end: anything else stays held
describe('a row number printed with a star before it is a row number (#1158)', () => {
  // the target line's last word, its right edge `offset` characters from the other row numbers'
  const marked = (word: string, offset = 0, text = `Amount for something ${TARGET} + 120`) => {
    const right = ROW_X + CHARACTER * 3 + offset * CHARACTER;
    const lines = ROW_CODES.map((code, at) => (code === TARGET ? [...rowLine(code, ''), [word, right - CHARACTER * [...word].length, CHARACTER * [...word].length] as Put] : rowLine(code, RUN[at])));
    return { document: documentOf([TITLE, ...lines]), second: tablePage(RUN, {}, { [TARGET]: text }).second };
  };

  for (const word of ['*120', '•120']) {
    for (const text of [`Amount for something ${TARGET} + 120`, `Amount for something ${TARGET} + ${word}`]) {
      it(`is blank for "${word}" in the run and the column, page text "${text}"`, () => {
        const { document, second } = marked(word, 0, text);
        assert.equal(outcome(document, second), 'blank');
        assert.deepEqual(notRead(document, second), []);
      });
    }

    it(`keeps the hold for "${word}" out of line with the other row numbers`, () => {
      const { document, second } = marked(word, -3);
      assert.equal(outcome(document, second), 'held');
    });
  }

  // the page words alone never hold a short number (#946), so the reader's own column check is
  // seen here: a starred word out of line is no row number, and adds no edge to the column
  it('takes a starred word as the row number only in line with the others', () => {
    const rows = (text: string, offset = 0) => {
      const document = marked(text, offset).document;
      const page = printedPage(pageLines(document.words.filter((word) => word.pageNumber === 1)), false);
      const word = document.words.find((one) => one.text === text);
      return { isRow: word !== undefined && page.rowNumbers.has(word.id), edges: page.rowNumberRights.length };
    };
    assert.deepEqual(rows('*120'), { isRow: true, edges: ROW_CODES.length });
    assert.deepEqual(rows('*120', -3), { isRow: false, edges: ROW_CODES.length - 1 });
    // controls: the star after the digits, or another mark before them
    for (const text of ['120*', '■120']) assert.deepEqual(rows(text), { isRow: false, edges: ROW_CODES.length - 1 }, text);
  });

  for (const [why, word, text] of [
    ['a starred number that is not in the run', '*500', `Amount for something ${TARGET} + *500`],
    ['a starred number of four digits', '*1200', `Amount for something ${TARGET} + *1200`],
    ['a star after the row number', '120*', `Amount for something ${TARGET} + 120*`],
    ['another mark before the row number', '■120', `Amount for something ${TARGET} + ■120`],
  ] as const) {
    it(`keeps the hold for ${why}`, () => {
      const { document, second } = marked(word, 0, text);
      assert.equal(outcome(document, second), 'held');
    });
  }

  it('changes no line that reads clean today', () => {
    const lines = ROW_CODES.map((code, at) => rowLine(code, code === TARGET ? '*120' : RUN[at], code === TARGET ? '1,200.00' : ''));
    const document = documentOf([TITLE, ...lines]);
    const second = tablePage(RUN, { [TARGET]: '1,200.00' }).second;
    assert.equal(outcome(document, second), 'read');
    const facts = t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.includes(`line_${TARGET}`));
    assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['1200.00', null]]);
  });
});

// #1158, L2's replay of #1172: a line read empty but for its row number, whose amount the OCR put on
// a line of its own, ended blank. A line just above or below that prints an amount and no code of
// its own now keeps it held, on either reading. Made-up rows in the same table as above.
describe('an amount on a line of its own beside a row-number-only line keeps it held (#1158)', () => {
  const AMOUNT: Put[] = [['1,234.56', 700, 56]];
  // the target's label words, and what each reading prints on its own line above and below it
  const beside = (
    words: string,
    {
      wordsAbove = [],
      wordsBelow = [AMOUNT],
      textAbove = [],
      textBelow = ['1,234.56'],
    }: { wordsAbove?: readonly Put[][]; wordsBelow?: readonly Put[][]; textAbove?: readonly string[]; textBelow?: readonly string[] } = {},
    codes: readonly string[] = ROW_CODES,
    target = TARGET,
  ) => {
    const lines = codes.flatMap((code, at) => (code === target ? [...wordsAbove, rowLine(code, RUN[at], '', words), ...wordsBelow] : [rowLine(code, RUN[at])]));
    const text = [
      'Step 2 Federal non-refundable tax credits',
      ...codes.flatMap((code, at) => (code === target ? [...textAbove, `${words} ${code} + ${RUN[at]}`, ...textBelow] : [`Amount for something ${code} + ${RUN[at]}`])),
    ].join('\n');
    return { document: documentOf([TITLE, ...lines]), second: [{ pageNumber: 1, text }] };
  };

  for (const words of ['Add lines 130 to 136', 'Amount for something']) {
    it(`keeps "${words}" held when both readings print its amount on the line below`, () => {
      const { document, second } = beside(words);
      assert.equal(outcome(document, second), 'held');
      assert.deepEqual(t1BlankPlaces(document, { second }).filter((place) => place.code === TARGET), []);
      // held as a row of its own, never gone: an empty value with the not-read hold
      assert.deepEqual(notRead(document, second).map((fact) => [fact.extractedValue, fact.pageNumber]), [['', 1]]);
    });
  }

  for (const [why, options] of [
    ['both readings print it on the line above', { wordsAbove: [AMOUNT], wordsBelow: [], textAbove: ['1,234.56'], textBelow: [] }],
    ['only the page words print it below', { textBelow: [] }],
    ['only the page text prints it below', { wordsBelow: [] }],
    ['only the page words print it above', { wordsAbove: [AMOUNT], wordsBelow: [], textBelow: [] }],
    ['only the page text prints it above', { wordsBelow: [], textAbove: ['1,234.56'], textBelow: [] }],
    ['only the page text prints it, after an empty line', { wordsBelow: [], textBelow: ['', '1,234.56'] }],
    ['only the page text prints it, after an empty line above', { wordsBelow: [], textAbove: ['1,234.56', ''], textBelow: [] }],
    // CR-2 on #1174: a filled amount prints no "$", so a label before it doesn't make it the form's text
    ['both readings print it after a label', { wordsBelow: [[...sentence('Total', 600), ['1,234.56', 700, 56]] as Put[]], textBelow: ['Total 1,234.56'] }],
    ['both readings print it after a short label', { wordsBelow: [[...sentence('Net', 650), ['850.00', 700, 42]] as Put[]], textBelow: ['Net 850.00'] }],
    [
      'both readings print it in the column after a label wrapped on the left',
      { wordsBelow: [[...sentence('of your spouse or partner', CODE_X), ['1,234.56', 700, 56]] as Put[]], textBelow: ['of your spouse or partner 1,234.56'] },
    ],
    ['both readings print it in thousands, no cents', { wordsBelow: [[['1,234', 700, 28]] as Put[]], textBelow: ['1,234'] }],
    ['both readings print it with a dollar sign, no cents', { wordsBelow: [[['$85', 700, 21]] as Put[]], textBelow: ['$85'] }],
    ['both readings print it bracketed, under ten dollars', { wordsBelow: [[['(9.50)', 700, 42]] as Put[]], textBelow: ['(9.50)'] }],
    ['both readings print it with a minus', { wordsBelow: [[['-850.00', 700, 49]] as Put[]], textBelow: ['-850.00'] }],
    ['only the page words print it, bracketed', { wordsBelow: [[['(9.50)', 700, 42]] as Put[]], textBelow: [] }],
    ['only the page text prints it, with a dollar sign', { wordsBelow: [], textBelow: ['$85'] }],
    ['only the page text prints it, bracketed', { wordsBelow: [], textBelow: ['(9.50)'] }],
  ] as const) {
    it(`keeps the line held when ${why}`, () => {
      const { document, second } = beside('Amount for something', options);
      assert.equal(outcome(document, second), 'held');
    });
  }

  // the codes L2's replay found in this shape: the amount below on 31400 and 31800, above on 31900
  for (const [target, side] of [
    ['31400', 'below'],
    ['31800', 'below'],
    ['31900', 'above'],
  ] as const) {
    const codes = ['31200', '31217', '31260', target, '32300'];
    const options = side === 'below' ? {} : { wordsAbove: [AMOUNT], wordsBelow: [], textAbove: ['1,234.56'], textBelow: [] };
    it(`keeps ${target} held with its amount on the row ${side}, and blank with none (control)`, () => {
      for (const code of codes) assert.ok(T1_CODES.has(code), code);
      const { document, second } = beside('Amount for something', options, codes, target);
      assert.equal(outcome(document, second, target), 'held');
      const bare = beside('Amount for something', { wordsBelow: [], textBelow: [] }, codes, target);
      assert.equal(outcome(bare.document, bare.second, target), 'blank');
    });
  }

  it('stays blank with nothing on its own line beside it (control)', () => {
    const { document, second } = beside('Amount for something', { wordsBelow: [], textBelow: [] });
    assert.equal(outcome(document, second), 'blank');
  });

  // L2's count can't see a whole-dollar amount with no comma, sign or cents, so it isn't taken as one
  it('stays blank when the line beside it prints a bare whole number (control)', () => {
    const { document, second } = beside('Amount for something', { wordsBelow: [[['1234', 700, 28]] as Put[]], textBelow: ['1234'] });
    assert.equal(outcome(document, second), 'blank');
  });

  // CR-2 on #1174: where it sits and what it says count, not only its shape
  for (const [why, options] of [
    ['the page words print it in the left column', { wordsBelow: [[['9,999.99', 100, 56]] as Put[]], textBelow: [] }],
    ['the page words print it three line steps below', { wordsBelow: [[] as Put[], [] as Put[], AMOUNT], textBelow: [] }],
    // past the 1.5 line steps the page words allow: a widening to 3 goes red here
    ['the page words print it two line steps below', { wordsBelow: [[] as Put[], AMOUNT], textBelow: [] }],
    ['the page text prints it after two empty lines', { wordsBelow: [], textBelow: ['', '', '1,234.56'] }],
    ['the page text prints it after two empty lines above', { wordsBelow: [], textAbove: ['1,234.56', '', ''], textBelow: [] }],
    ['both readings print a "$" sum after a label', { wordsBelow: [[...sentence('Total', 600), ['$1,234.56', 700, 63]] as Put[]], textBelow: ['Total $1,234.56'] }],
    ['both readings print the form\'s bracketed sum', { wordsBelow: [[['($1,433)', 700, 56]] as Put[]], textBelow: ['($1,433)'] }],
    ['both readings print a wrapped label with its maximum', { wordsBelow: [sentence('(maximum $1,433)', 680)], textBelow: ['(maximum $1,433)'] }],
    ['both readings print a sum after a word', { wordsBelow: [sentence('Claim up to $85', 680)], textBelow: ['Claim up to $85'] }],
  ] as const) {
    it(`stays blank when ${why} (control)`, () => {
      const { document, second } = beside('Amount for something', options);
      assert.equal(outcome(document, second), 'blank');
    });
  }

  it('stays blank when the line beside it prints words and a small number (control)', () => {
    const { document, second } = beside('Amount for something', { wordsBelow: [sentence('See note 3', CODE_X)], textBelow: ['See note 3'] });
    assert.equal(outcome(document, second), 'blank');
  });

  it('stays blank when the row beside it prints its own code and amount (control)', () => {
    const { document, second } = tablePage(RUN, { [ROW_CODES[3]]: '1,200.00' });
    assert.equal(outcome(document, second), 'blank');
    assert.equal(outcome(document, second, ROW_CODES[3]), 'read');
  });
});

// CR-2 on #1174 (P1): a line held for an amount line beside it stayed among the lines the return
// prints, so #964 stopped passing over to the page that prints its amount. Its #964 answer stands.
describe('an amount line beside a return line leaves its #964 answer from another page (#1158)', () => {
  const FOOTER = sentence('5010-R E (24) Page 1 of 2', CODE_X);
  const worksheet = [
    sentence('Credits worksheet', CODE_X),
    [...sentence('Some words', CODE_X), [TARGET, 600, CODE_WIDTH], ['1,234.56', 700, 56]] as Put[],
    sentence('Credits worksheet Page 1 of 1', CODE_X),
  ];
  const run = (besideWords: Put[] | null, besideText: string | null) => {
    const rows = ROW_CODES.flatMap((code, at) => (code === TARGET && besideWords ? [rowLine(code, RUN[at]), besideWords] : [rowLine(code, RUN[at])]));
    const document = documentOf(worksheet, [TITLE, ...rows, FOOTER]);
    const returnLines = [
      'Step 2 Federal non-refundable tax credits',
      ...ROW_CODES.flatMap((code, at) => [`Amount for something ${code} + ${RUN[at]}`, ...(code === TARGET && besideText ? [besideText] : [])]),
    ];
    const second = [
      { pageNumber: 1, text: `Credits worksheet\nSome words ${TARGET} 1,234.56` },
      { pageNumber: 2, text: returnLines.join('\n') },
    ];
    const facts = t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${TARGET}`));
    return { outcome: outcome(document, second), facts: facts.map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason ?? null]) };
  };
  const pin = run(null, null);

  it('reads the line from the worksheet with nothing beside it (the #964 pin)', () => {
    assert.equal(pin.outcome, 'read');
    assert.ok(pin.facts.length > 0 && pin.facts.every(([, page, hold]) => page === 1 && hold === null), JSON.stringify(pin.facts));
  });

  for (const [why, words, text] of [
    ['its own amount on the line below, both readings', [['1,234.56', 700, 56]], '1,234.56'],
    ['an unrelated amount in the left column below, both readings', [['9,999.99', 100, 56]], '9,999.99'],
    ['an unrelated amount below, page words only', [['9,999.99', 100, 56]], null],
    ['an unrelated amount below, page text only', null, '9,999.99'],
    ['a dollar word in a sentence below, page text only', null, 'Claim up to $85 here'],
    ['an amount in the row\'s column below, both readings', [['9,999.99', 700, 56]], '9,999.99'],
  ] as [string, Put[] | null, string | null][]) {
    it(`reads it the same with ${why}`, () => assert.deepEqual(run(words, text), pin));
  }
});

// #1158's label rule (an advisor checks about 1 in 10 answers): a line whose label cites the
// form ("Add lines 130 to 136") was held as "printed with a number", though its row prints no amount.
// Real T1 label wording; the rows, codes and amounts are made up in the #1162 table's shape.
describe('a line whose label only cites the form, its row printing no amount, is blank (#1158)', () => {
  const LABELS = [
    'Add lines 130 to 136',
    'Amount for 3 children',
    'Amount from line 128 of the previous page',
    'Federal tax on split income (from line 9 of Form T1206)',
    'Line 40600 minus line 40900 (if negative, enter "0")',
    'Amount from lines 33099 and 33199',
    'Your tuition amounts (attach Schedule 11)',
    'Medical expenses for your dependent children born in 2006 or later',
    'Disability amount (Claim $9,872 or, if under 18, use the worksheet)',
    'Federal political contribution tax credit (maximum $650)',
    'Multiply the amount on line 135 by 15%',
  ];
  type Row = { words?: Put[]; text?: string };
  // the target's label, what its row prints after the code on each reading, and lines beside it
  const labelPage = (label: string, { words = [], text = '', below = null as Row | null }: { words?: Put[]; text?: string; below?: Row | null } = {}) => {
    const lines = ROW_CODES.flatMap((code, at) =>
      code === TARGET
        ? [[...sentence(label, CODE_X), [code, 600, CODE_WIDTH], ['+', 645, CHARACTER], ...words, [RUN[at], ROW_X, CHARACTER * 3]] as Put[], ...(below?.words ? [below.words] : [])]
        : [rowLine(code, RUN[at])],
    );
    const second = [
      {
        pageNumber: 1,
        text: [
          'Step 2 Federal non-refundable tax credits',
          ...ROW_CODES.flatMap((code, at) =>
            code === TARGET ? [[label, code, '+', text, RUN[at]].filter((part) => part !== '').join(' '), ...(below?.text ? [below.text] : [])] : [`Amount for something ${code} + ${RUN[at]}`],
          ),
        ].join('\n'),
      },
    ];
    return { document: documentOf([TITLE, ...lines]), second };
  };

  for (const label of LABELS) {
    it(`is blank with "${label}" and nothing after its code`, () => {
      const { document, second } = labelPage(label);
      assert.equal(outcome(document, second), 'blank');
      assert.deepEqual(notRead(document, second), []);
      assert.equal(t1BlankPlaces(document, { second }).filter((place) => place.code === TARGET).length, 1);
    });
  }

  for (const label of ['Add lines 130 to 136', 'Disability amount (Claim $9,872 or, if under 18, use the worksheet)']) {
    it(`reads the row's amount with "${label}", as before (control)`, () => {
      const { document, second } = labelPage(label, { words: [['1,234.56', 700, 56]], text: '1,234.56' });
      assert.equal(outcome(document, second), 'read');
      // the same facts as the row with no digits in its label
      const plain = labelPage('Amount for something', { words: [['1,234.56', 700, 56]], text: '1,234.56' });
      const factsOf = (page: ReturnType<typeof labelPage>) =>
        t1RowFacts(page.document, { second: page.second }).facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${TARGET}`)).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason ?? null]);
      assert.deepEqual(factsOf({ document, second }), factsOf(plain));
      assert.equal(factsOf(plain).length, 1);
    });
  }

  for (const [why, options] of [
    ['the page text prints an amount after the code', { text: '1,234.56' }],
    ['the page words print an amount after the code', { words: [['1,234.56', 700, 56]] as Put[] }],
    ['an amount is on its own line below (#1174)', { below: { words: [['1,234.56', 700, 56]] as Put[], text: '1,234.56' } }],
  ] as const) {
    it(`stays held when ${why} (control)`, () => {
      const { document, second } = labelPage('Add lines 130 to 136', options);
      assert.equal(outcome(document, second), 'held');
    });
  }

  // digits in the label that may be an amount: never taken as the label's
  for (const label of ['Amount for 2500 people', 'Amount of 500 $ claimed', 'Amount -850 claimed', 'Amount - 850 claimed', 'Amount 1,234.56 claimed', 'Amount 12.50 claimed', '$1,234.56 claimed', 'Amount 850 00 claimed', 'Amount (850) claimed', 'Amount 850- claimed', 'Amount 850 - claimed', 'Amount 1 433 claimed', 'Amount ( 850 ) claimed']) {
    it(`stays held with "${label}" before the code (control)`, () => {
      const { document, second } = labelPage(label);
      assert.equal(outcome(document, second), 'held');
    });
  }

  it('stays held when only one reading prints the label alone (control)', () => {
    const { document } = labelPage('Add lines 130 to 136');
    const second = [{ pageNumber: 1, text: ['Step 2', ...ROW_CODES.map((code, at) => (code === TARGET ? `Add lines 130 to 136 ${code} + 45 ${RUN[at]}` : `Amount for something ${code} + ${RUN[at]}`))].join('\n') }];
    assert.equal(outcome(document, second), 'held');
  });

  // #964: a lower page that prints the line's amount keeps every value as before: the rule only
  // stops a hold where no page has a row for the line
  it('keeps the line and its value from another page as before (control)', () => {
    const worksheet = [
      sentence('Credits worksheet', CODE_X),
      [...sentence('Some words', CODE_X), [TARGET, 600, CODE_WIDTH], ['1,234.56', 700, 56]] as Put[],
      sentence('Credits worksheet Page 1 of 1', CODE_X),
    ];
    const lines = ROW_CODES.map((code, at) =>
      code === TARGET ? ([...sentence('Add lines 130 to 136', CODE_X), [code, 600, CODE_WIDTH], ['+', 645, CHARACTER], [RUN[at], ROW_X, CHARACTER * 3]] as Put[]) : rowLine(code, RUN[at]),
    );
    const document = documentOf(worksheet, [TITLE, ...lines, sentence('5010-R E (24) Page 1 of 2', CODE_X)]);
    const second = [
      { pageNumber: 1, text: `Credits worksheet\nSome words ${TARGET} 1,234.56` },
      { pageNumber: 2, text: ['Step 2 Federal non-refundable tax credits', ...ROW_CODES.map((code, at) => `${code === TARGET ? 'Add lines 130 to 136' : 'Amount for something'} ${code} + ${RUN[at]}`)].join('\n') },
    ];
    const facts = t1RowFacts(document, { second }).facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${TARGET}`));
    // the return line answers, held; #1190: with the one other page's amount, read from there only
    assert.equal(outcome(document, second), 'held');
    assert.deepEqual(
      facts.map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason ?? null]).sort(),
      [
        ['1234.56', 1, null],
        ['1234.56', 2, readFromPagesHold([1])],
      ],
    );
  });
});
