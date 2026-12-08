import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { holdsSin } from '../../sin-gate/holds-sin.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { ANSWER_DIFFERS_HOLD, CENTS_MISSING_HOLD, checkFacts, droppedCount, WIDE_CITATION_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { DATE_FROM_PAGE_HOLD, SCHEMA_PACK } from '../schema-pack.ts';
import { DATE_RUNS_ON_HOLD } from '../t1-rules.ts';
import { NOT_MONEY_HOLDS } from '../t1-rows.ts';
import { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_EXPECTED, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';

const T1 = SCHEMA_PACK.T1;
const WORDS = documentWords(SYNTHETIC_T1_PAGES) as DocumentWords;

type Line = (typeof SYNTHETIC_T1_ANSWER.lines)[number];

const withLines = (lines: Line[]) => ({ ...SYNTHETIC_T1_ANSWER, lines });
const line = (code: string, codeWords: string[], amount: string, amountWords: string[]): Line => ({
  line_code: code,
  code_word_ids: codeWords,
  amount_raw_text: amount,
  amount_word_ids: amountWords,
  confidence: 0.9,
});
const notPrinted = { raw_text: '', word_ids: [], confidence: 0 };
const lineFactsOf = (checked: ReturnType<typeof checkFacts>) => checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_'));

// the synthetic T1 with some words printed differently, or on another line; ids stay the same
const reprinted = (changes: Record<string, { text?: string; line?: string }>): DocumentWords => {
  let id = 0;
  return documentWords(
    SYNTHETIC_T1_PAGES.map((page) => ({
      ...page,
      words: page.words.map((word) => {
        const change = changes[`w${id}`] ?? {};
        id += 1;
        return { ...word, text: change.text ?? word.text, line: change.line ?? word.line };
      }),
    })),
  ) as DocumentWords;
};

describe('checking each value against the words it cites', () => {
  it('keeps every value of the synthetic T1, worked out from the printed words', () => {
    const checked = checkFacts(SYNTHETIC_T1_ANSWER, T1, WORDS);
    assert.deepEqual(
      checked.facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })),
      SYNTHETIC_T1_EXPECTED,
    );
    assert.equal(droppedCount(checked), 0);
    assert.equal(checked.conflictingLines, 0);
  });

  it('takes page and box from the cited words, never from the model', () => {
    const checked = checkFacts(SYNTHETIC_T1_ANSWER, T1, WORDS);
    const total = checked.facts.find((fact) => fact.fieldName === 't1.line_15000_total_income');
    const dollars = WORDS.byId.get('w40');
    const cents = WORDS.byId.get('w41');
    assert.ok(total && dollars && cents);
    assert.equal(total.pageNumber, 2);
    assert.equal(total.boxX, dollars.boxX);
    assert.equal(total.boxY, dollars.boxY);
    assert.equal(total.boxWidth, cents.boxX + cents.boxWidth - dollars.boxX);
    assert.equal(total.boxHeight, dollars.boxY + dollars.boxHeight - dollars.boxY);
  });

  it('drops and counts a value citing a word that is not there, never inventing one', () => {
    const answer = {
      ...SYNTHETIC_T1_ANSWER,
      first_name: { raw_text: 'Avery', word_ids: ['w999'], confidence: 0.9 },
      last_name: { raw_text: 'Testcase', word_ids: [], confidence: 0.9 },
    };
    const checked = checkFacts({ ...answer, lines: [line('30000', ['w9999'], '15,705.00', ['w9998'])] }, T1, WORDS);
    assert.equal(checked.dropped.unknownWord, 3);
    assert.equal(checked.facts.some((fact) => fact.fieldName === 't1.first_name'), false);
    assert.equal(checked.facts.some((fact) => fact.fieldName.startsWith('t1.line_30000')), false);
  });

  it('drops text the cited words do not read as: the value is the printed one or none', () => {
    const answer = withLines([line('10100', ['w28'], '99,999.99', ['w29'])]);
    const checked = checkFacts({ ...answer, first_name: { raw_text: 'Jordan', word_ids: ['w8'], confidence: 1 } }, T1, WORDS);
    assert.equal(checked.dropped.evidenceMismatch, 2);
    assert.equal(checked.facts.some((fact) => fact.extractedValue === '99999.99'), false);
    assert.equal(checked.facts.some((fact) => fact.extractedValue === 'Jordan'), false);
  });

  it('drops a value over two pages, and an amount on another page than its code', () => {
    const answer = {
      ...withLines([line('10100', ['w28'], '2024', ['w5'])]),
      last_name: { raw_text: 'Testcase Employment', word_ids: ['w11', 'w26'], confidence: 1 },
    };
    const checked = checkFacts(answer, T1, WORDS);
    assert.equal(checked.dropped.twoPages, 2);
  });

  it('drops a line code that is not the cited words’ own digits', () => {
    const checked = checkFacts(
      withLines([line('10101', ['w28'], '62,000.00', ['w29']), line('1', ['w28'], '62,000.00', ['w29']), line('10100', ['w29'], '62,000.00', ['w29'])]),
      T1,
      WORDS,
    );
    assert.equal(checked.dropped.codeMismatch, 3);
    assert.equal(checked.facts.filter((fact) => fact.fieldName.includes('line_')).length, 0);
  });

  it('drops a value it cannot read for sure', () => {
    const checked = checkFacts(
      { ...withLines([line('26000', ['w52'], 'Taxable', ['w50'])]), date_of_birth: { raw_text: 'birth', word_ids: ['w18'], confidence: 1 } },
      T1,
      WORDS,
    );
    assert.equal(checked.dropped.unreadableValue, 2);
  });

  it('keeps a line read twice once, and both amounts when they differ, counted', () => {
    // line 23600 printed a second time (a summary line), with another amount on that line: w57 to w60
    const [first, second] = SYNTHETIC_T1_PAGES;
    const again = ['Net', 'income', '23600', '1,204.11'].map((text, index) => ({
      ...second.words[0],
      text,
      line: 'l8',
      boxX: 0.05 + index * 0.1,
      boxY: 0.45,
    }));
    const words = documentWords([first, { ...second, words: [...second.words, ...again] }]) as DocumentWords;
    const checked = checkFacts(
      withLines([
        line('23600', ['w48'], '58,234.56', ['w49']),
        line('23600', ['w48'], '58,234.56', ['w49']),
        line('23600', ['w59'], '1,204.11', ['w60']),
      ]),
      T1,
      words,
    );
    assert.equal(checked.dropped.duplicate, 1);
    assert.equal(checked.conflictingLines, 1);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_23600')).map((fact) => fact.extractedValue),
      ['58234.56', '1204.11'],
    );
  });

  it('keeps a value whose words the reader stored right to left (#658)', () => {
    // a summary line: the amount's two words are stored right to left, so ids run against reading order
    const [first, second] = SYNTHETIC_T1_PAGES;
    const stored = [
      ['Net', 0.05],
      ['income', 0.15],
      ['23600', 0.25],
      ['.11', 0.45],
      ['1,204', 0.35],
    ] as const;
    const again = stored.map(([text, boxX]) => ({ ...second.words[0], text, line: 'l8', boxX, boxY: 0.45 }));
    const words = documentWords([first, { ...second, words: [...second.words, ...again] }]) as DocumentWords;
    // w57 Net, w58 income, w59 23600, w60 '.11', w61 '1,204'
    const checked = checkFacts(withLines([line('23600', ['w59'], '1,204.11', ['w60', 'w61'])]), T1, words);
    assert.equal(checked.dropped.evidenceMismatch, 0);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_23600')).map((fact) => fact.extractedValue),
      ['1204.11'],
    );
  });

  it('still keeps a label and a value on separate line ids at almost the same height (#658)', () => {
    // one printed row, two line ids: the value's box sits a hair above the label's, so reading
    // order puts it first; the id order is the printed one and must still match
    const [first, second] = SYNTHETIC_T1_PAGES;
    const row = [
      ['Born', 'la', 0.1, 0.212],
      ['1980-05-17', 'lb', 0.2, 0.21],
    ] as const;
    const added = row.map(([text, lineId, boxX, boxY]) => ({ ...second.words[0], text, line: lineId, boxX, boxY }));
    const words = documentWords([first, { ...second, words: [...second.words, ...added] }]) as DocumentWords;
    // w57 Born, w58 1980-05-17
    const checked = checkFacts(
      { ...SYNTHETIC_T1_ANSWER, date_of_birth: { raw_text: '1980-05-17', word_ids: ['w57', 'w58'], confidence: 1 } },
      T1,
      words,
    );
    assert.equal(checked.dropped.evidenceMismatch, 0);
  });

  it('counts a value that is not printed apart from a dropped one', () => {
    const checked = checkFacts({ ...withLines([]), email: notPrinted }, T1, WORDS);
    assert.equal(checked.notPrinted, 1);
    assert.equal(droppedCount(checked), 0);
  });

  it('drops a value that shows a SIN even when the words hold one', () => {
    const leaky = documentWords([
      { ...SYNTHETIC_T1_PAGES[0], words: [...SYNTHETIC_T1_PAGES[0].words, { ...SYNTHETIC_T1_PAGES[0].words[0], text: '046-454-286', line: 'l9' }] },
    ]) as DocumentWords;
    const checked = checkFacts({ ...withLines([]), email: { raw_text: '046-454-286', word_ids: ['w26'], confidence: 1 } }, T1, leaky);
    assert.equal(checked.dropped.sinShown, 1);
    assert.equal(checked.facts.some((fact) => fact.fieldName === 't1.email'), false);
    assert.equal(checked.singles['t1.email'], 'sinShown');
  });

  it('keeps confidence from 0 to 1', () => {
    const checked = checkFacts(
      { ...withLines([]), tax_year: { raw_text: '2024', word_ids: ['w5'], confidence: 7 }, email: { ...SYNTHETIC_T1_ANSWER.email, confidence: -1 } },
      T1,
      WORDS,
    );
    assert.equal(checked.facts.find((fact) => fact.fieldName === 't1.tax_year')?.confidence, 1);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 't1.email')?.confidence, 0);
  });
});

// CR-1 B1 on #644: main's _reads_as (life_policy.py). The cited words, in document order, must read
// exactly as the text, with at most one leading label word that holds no digit. Never a part of them.
describe('a value must read exactly as the words it cites (CR-1 B1)', () => {
  const linesOnly = (lines: Line[]) => checkFacts(withLines(lines), T1, WORDS);
  const lineFacts = (lines: Line[]) => linesOnly(lines).facts.filter((fact) => fact.fieldName.startsWith('t1.line_'));

  const probes: [string, Line][] = [
    ['"2,000.00" taken from 62,000.00', line('10100', ['w28'], '2,000.00', ['w29'])],
    ['"000.00" taken from 62,000.00', line('10100', ['w28'], '000.00', ['w29'])],
    ['"4.11" taken from 1,204.11', line('48400', ['w55'], '4.11', ['w56'])],
    ['"1,204" read as 1204.00 from 1,204.11', line('48400', ['w55'], '1,204', ['w56'])],
    ['"100" from line 10100 citing its whole line', line('10100', ['w28'], '100', ['w26', 'w27', 'w28', 'w29'])],
    ['"63,234" citing both boxes of 63,234|56', line('15000', ['w39'], '63,234', ['w40', 'w41'])],
  ];
  for (const [name, probe] of probes) {
    it(`drops ${name}`, () => {
      const checked = linesOnly([probe]);
      assert.deepEqual(lineFactsOf(checked), []);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });
  }

  it('drops "Ave" taken from Avery', () => {
    const checked = checkFacts({ ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: 'Ave', word_ids: ['w8'], confidence: 1 } }, T1, WORDS);
    assert.equal(checked.facts.some((fact) => fact.fieldName === 't1.first_name'), false);
    assert.equal(checked.dropped.evidenceMismatch, 1);
  });

  it('control: keeps a true exact read, spacing and case aside', () => {
    assert.deepEqual(
      lineFacts([line('10100', ['w28'], '62,000.00', ['w29']), line('15000', ['w39'], '63,234 56', ['w40', 'w41'])]).map(
        (fact) => fact.extractedValue,
      ),
      ['62000.00', '63234.56'],
    );
    const checked = checkFacts({ ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: 'AVERY', word_ids: ['w8'], confidence: 1 } }, T1, WORDS);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 't1.first_name')?.extractedValue, 'AVERY');
  });

  // CR-1 N5 on #644 (#645, D5): main's _evidence_form ignores "-" and "." only in a masked value
  it('NEGATIVE: ignores mask punctuation only in a masked value; in plain digits it is a mismatch', () => {
    const masked = checkFacts(
      { ...SYNTHETIC_T1_ANSWER, email: { raw_text: '**** 1234', word_ids: ['w22'], confidence: 1 } },
      T1,
      reprinted({ w22: { text: '****-1234' } }),
    );
    assert.equal(masked.facts.find((fact) => fact.fieldName === 't1.email')?.extractedValue, '**** 1234');
    assert.equal(droppedCount(masked), 0);
    const plain = checkFacts(
      { ...SYNTHETIC_T1_ANSWER, email: { raw_text: '5678 1234', word_ids: ['w22'], confidence: 1 } },
      T1,
      reprinted({ w22: { text: '5678-1234' } }),
    );
    assert.equal(plain.facts.some((fact) => fact.fieldName === 't1.email'), false);
    assert.equal(plain.dropped.evidenceMismatch, 1);
  });

  it('allows one leading label word with no digit, and no more', () => {
    const oneLabel = checkFacts({ ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: 'Avery', word_ids: ['w7', 'w8'], confidence: 1 } }, T1, WORDS);
    assert.equal(oneLabel.facts.find((fact) => fact.fieldName === 't1.first_name')?.extractedValue, 'Avery');
    const twoLabels = checkFacts(
      { ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: 'Avery', word_ids: ['w6', 'w7', 'w8'], confidence: 1 } },
      T1,
      WORDS,
    );
    // #948: two label words fail the check; the name among them is kept on its own word, held
    const held = twoLabels.facts.find((fact) => fact.fieldName === 't1.first_name');
    assert.deepEqual([held?.extractedValue, held?.holdReason, twoLabels.dropped.evidenceMismatch], ['Avery', WIDE_CITATION_HOLD, 1]);
    // the code is not a label word: it holds digits
    assert.deepEqual(lineFacts([line('10100', ['w28'], '62,000.00', ['w28', 'w29'])]), []);
  });
});

// CR-1 N1 on #644: an amount belongs to a line code only on the code's own printed line (main's t1.py amount_span).
describe('a line’s amount must sit on the code’s own printed line (CR-1 N1)', () => {
  it('drops line 10100 taking line 20800’s 5,000.00', () => {
    const checked = checkFacts(withLines([line('10100', ['w28'], '5,000.00', ['w45'])]), T1, WORDS);
    assert.deepEqual(lineFactsOf(checked), []);
    assert.equal(checked.dropped.otherLine, 1);
  });

  // CR-1 N5 on #644 (#645, D3): every amount word is checked, not only the first
  it('NEGATIVE: drops a boxed amount whose cents box is printed on another line than its code', () => {
    const words = reprinted({ w41: { line: 'l4' } });
    const checked = checkFacts(withLines([line('15000', ['w39'], '63,234 56', ['w40', 'w41'])]), T1, words);
    assert.deepEqual(lineFactsOf(checked), []);
    assert.equal(checked.dropped.otherLine, 1);
  });

  it('control: keeps 5,000.00 for line 20800, on its own line', () => {
    const checked = checkFacts(withLines([line('20800', ['w44'], '5,000.00', ['w45'])]), T1, WORDS);
    assert.deepEqual(lineFactsOf(checked).map((fact) => [fact.fieldName, fact.extractedValue]), [['t1.line_20800_registered_retirement_savings_plan_deduction', '5000.00']]);
    assert.equal(droppedCount(checked), 0);
  });
});

// #818: a tax-software print numbers its rows at the right margin. A model took four of them for
// amounts on the team’s first real T1. Such a value is dropped, never held: nothing to decide.
describe('a row number is never a line’s amount (#818)', () => {
  // line l3 printed as a blank row: "Total income 15000 <a word> <row number>"
  const blankRow = (rowNumber: string) => reprinted({ w40: { text: 'income' }, w41: { text: rowNumber } });

  it('drops a bare one-to-three digit number, last on its line with no number between it and the code', () => {
    for (const rowNumber of ['7', '12', '112', '●112', '•12']) {
      const checked = checkFacts(withLines([line('15000', ['w39'], rowNumber.replace(/[^0-9]/g, ''), ['w41'])]), T1, blankRow(rowNumber));
      assert.deepEqual(lineFactsOf(checked), [], rowNumber);
      assert.equal(checked.dropped.rowNumber, 1, rowNumber);
      assert.equal(droppedCount(checked), 1, rowNumber);
    }
  });

  it('control: keeps the cents box when the dollars sit between it and the code, and a number that is not last', () => {
    const cents = checkFacts(withLines([line('15000', ['w39'], '56', ['w41'])]), T1, WORDS);
    assert.equal(cents.dropped.rowNumber, 0);
    assert.equal(lineFactsOf(cents).length, 1);
    const notLast = checkFacts(withLines([line('15000', ['w39'], '12', ['w40'])]), T1, reprinted({ w40: { text: '12' }, w41: { text: 'only' } }));
    assert.equal(notLast.dropped.rowNumber, 0);
    assert.equal(lineFactsOf(notLast).length, 1);
    // four digits are never a row number
    const four = checkFacts(withLines([line('15000', ['w39'], '1234', ['w41'])]), T1, blankRow('1234'));
    assert.equal(four.dropped.rowNumber, 0);
  });

  it('names a line from the list for its code, never from the words printed before it', () => {
    const words = reprinted({ w46: { text: 'Enter' }, w47: { text: 'this' } });
    const checked = checkFacts(withLines([line('23600', ['w48'], '58,234.56', ['w49'])]), T1, words);
    assert.deepEqual(lineFactsOf(checked).map((fact) => fact.fieldName), ['t1.line_23600_net_income']);
  });
});

// CR-1 N2 on #644: main's flag_cents_missing (WF-177). An amount read without its cents is kept but
// held, so a person decides it alone and never in Approve all.
describe('an amount read without its cents is held for a person (CR-1 N2)', () => {
  it('holds 63,234 read from the dollars box alone', () => {
    const checked = checkFacts(withLines([line('15000', ['w39'], '63,234', ['w40'])]), T1, WORDS);
    const [fact] = lineFactsOf(checked);
    assert.equal(fact?.extractedValue, '63234.00');
    assert.equal(fact?.holdReason, CENTS_MISSING_HOLD);
  });

  it('control: holds no amount that shows its cents, boxed or not, and no single field', () => {
    const checked = checkFacts(SYNTHETIC_T1_ANSWER, T1, WORDS);
    assert.equal(checked.facts.length, SYNTHETIC_T1_EXPECTED.length);
    for (const fact of checked.facts) assert.equal(fact.holdReason, null, fact.fieldName);
  });
});


// #818 single fields, measured on a real return (shapes only): software prints the filer's name in
// every page's header as well as under "Identification", and the CRA form prints a date of birth
// in digit boxes, one digit a word, with no separator. Every name and date here is made up.
describe('a single field printed in more than one place, or in boxes', () => {
  // the synthetic T1 with words added on new lines of a page; w57 on is the first added word. #1212:
  // the page prints the return's form number at its foot, after the added words, so it is the main return's
  const withAdded = (pageNumber: number, rows: string[][], base = SYNTHETIC_T1_PAGES): DocumentWords =>
    documentWords(
      base.map((page) =>
        page.pageNumber !== pageNumber
          ? page
          : {
              ...page,
              words: [
                ...page.words,
                ...[...rows, ['5010-R', 'E', '(24)']].flatMap((row, rowIndex) =>
                  row.map((text, wordIndex) => ({ ...page.words[0], text, line: `added-${rowIndex}`, boxX: 0.05 + wordIndex * 0.04, boxY: 0.6 + rowIndex * 0.05 })),
                ),
              ],
            },
      ),
    ) as DocumentWords;
  const value = (checked: ReturnType<typeof checkFacts>, fieldName: string) => checked.facts.find((fact) => fact.fieldName === fieldName);

  it('keeps a value cited on two pages when one page’s words alone read as it, placed on the first such page', () => {
    // a page header on page 2 printing the same name: w57
    const words = withAdded(2, [['Name:', 'Avery', 'Testcase']]);
    for (const ids of [['w8', 'w58'], ['w58', 'w8']]) {
      const checked = checkFacts({ ...withLines([]), first_name: { raw_text: 'Avery', word_ids: ids, confidence: 1 } }, T1, words);
      const kept = value(checked, 't1.first_name');
      assert.equal(kept?.extractedValue, 'Avery', ids.join());
      assert.equal(kept?.pageNumber, 1);
      assert.equal(kept?.boxX, words.byId.get('w8')?.boxX);
      assert.equal(checked.dropped.twoPages, 0);
      assert.equal(checked.singles['t1.first_name'], 'kept');
    }
  });

  it('still drops a value over two pages that no one page’s words read as', () => {
    const checked = checkFacts({ ...withLines([]), last_name: { raw_text: 'Testcase Employment', word_ids: ['w11', 'w26'], confidence: 1 } }, T1, WORDS);
    assert.equal(checked.dropped.twoPages, 1);
    assert.equal(checked.singles['t1.last_name'], 'twoPages');
  });

  const DOB_BOXES = Array.from({ length: 8 }, (_, index) => `w${60 + index}`);

  it('reads a date of birth printed one digit a box, whatever separator the reader writes between them', () => {
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7']]);
    // after page 1's 26 words and page 2's 31: w57 Date, w58 of, w59 birth, w60 to w67 the digits
    const digits = DOB_BOXES;
    // one date a line: the SIN scan joins a line's digits
    const raws = [
      '1980-05-17',
      '1980/05/17',
      '1980.05.17',
      '19800517',
      '1 9 8 0 0 5 1 7',
      '1980 05 17',
    ];
    for (const raw of raws) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: raw, word_ids: digits, confidence: 1 } }, T1, words);
      assert.equal(value(checked, 't1.date_of_birth')?.extractedValue, '1980-05-17', raw);
      assert.equal(checked.singles['t1.date_of_birth'], 'kept', raw);
    }
  });

  it('never lets a date’s separators stand for its digits: other digits are still dropped', () => {
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7']]);
    const digits = DOB_BOXES;
    const raws = [
      '1980-05-18',
      '1980-15-07',
      '0517-1980',
    ];
    for (const raw of raws) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: raw, word_ids: digits, confidence: 1 } }, T1, words);
      // the answer drops; a date from the page may stand in after it (the team’s ruling on #850), never the answer
      assert.equal(checked.dropped.evidenceMismatch, 1, raw);
      assert.notEqual(value(checked, 't1.date_of_birth')?.confidence, 1, raw);
    }
  });

  // #840, from the team’s real T1s (shapes only): OCR glues a box's bar between two of a date's
  // digits, and a reader's citation of the date takes in the label before it or a word after it
  it('reads a date whose boxes come back with a bar glued between two digits', () => {
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '98', '0|0', '51', '7']]);
    const digits = ['w60', 'w61', 'w62', 'w63', 'w64'];
    for (const raw of ['1980-05-17', '1 98 0|0 51 7']) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: raw, word_ids: digits, confidence: 1 } }, T1, words);
      assert.equal(value(checked, 't1.date_of_birth')?.extractedValue, '1980-05-17', raw);
    }
  });

  it('leaves out the words with no digit a date’s citation takes in, and places the date on its digits', () => {
    // w57 Date, w58 of, w59 birth, w60 to w67 the digits, w68 a word after them
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Language']]);
    const citations = [
      ['w57', 'w58', 'w59', ...DOB_BOXES],
      [...DOB_BOXES, 'w68'],
      ['w58', ...DOB_BOXES, 'w68'],
    ];
    for (const ids of citations) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: ids, confidence: 1 } }, T1, words);
      const kept = value(checked, 't1.date_of_birth');
      assert.equal(kept?.extractedValue, '1980-05-17', ids.join());
      assert.equal(kept?.boxX, words.byId.get('w60')?.boxX, ids.join());
    }
  });

  // L2 on #842: a real page prints a word of digits and letters a few words before the boxes
  it('leaves out a word of digits and letters a date’s citation takes in before the boxes', () => {
    // w57 to w59 the label, w60 a word of digits and letters, w61 and w62 the legend, w63 to w70 the digits
    const words = withAdded(2, [['Date', 'of', 'birth', '12a', 'Year', 'Month', '1', '9', '8', '0', '0', '5', '1', '7']]);
    const boxes = Array.from({ length: 8 }, (_, index) => `w${63 + index}`);
    const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: ['w60', 'w61', 'w62', ...boxes], confidence: 1 } }, T1, words);
    assert.equal(value(checked, 't1.date_of_birth')?.extractedValue, '1980-05-17');
    assert.equal(value(checked, 't1.date_of_birth')?.boxX, words.byId.get('w63')?.boxX);
  });

  // the real re-read after #842 (shapes only): the citation took in a word and a number after the boxes
  it('reads a date on its one run of eight boxes when the citation takes in a word and a number after them', () => {
    // w57 to w59 the label, w60 to w67 the digits, w68 a word, w69 a number
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Day', '12']]);
    const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: [...DOB_BOXES, 'w68', 'w69'], confidence: 1 } }, T1, words);
    assert.equal(value(checked, 't1.date_of_birth')?.extractedValue, '1980-05-17');
    // #888: a word after one-digit boxes on their row, so the date is held with its value
    assert.equal(value(checked, 't1.date_of_birth')?.holdReason, DATE_RUNS_ON_HOLD);
    const kept = value(checked, 't1.date_of_birth');
    const [first, last] = [words.byId.get('w60'), words.byId.get('w67')];
    assert.equal(kept?.boxX, first?.boxX);
    // placed on the boxes alone: the word and the number after them are left out
    assert.ok(Math.abs((kept?.boxX ?? 0) + (kept?.boxWidth ?? 0) - ((last?.boxX ?? 0) + (last?.boxWidth ?? 0))) < 1e-9);
  });

  // the real re-read after #842 (shapes only): the reader answered nothing, on the page that prints the boxes
  // page 1 with its date's word put out: the same word ids, no date printed
  const UNDATED = SYNTHETIC_T1_PAGES.map((page) => ({ ...page, words: page.words.map((word) => (word.text === '1980-05-17' ? { ...word, text: 'English' } : word)) }));

  it('reads a date of birth from its boxes when the reader answers nothing, placed on them and named', () => {
    // the label and its legend on one line, the boxes on the next with a bar glued in: w67 to w71;
    // the page prints "Identification", so it is the filer's own (CR-1's B1)
    const words = withAdded(2, [['Date', 'of', 'birth', '(Year', 'Month', 'Day)', 'Language', 'of', 'correspondence', 'English'], ['1', '98', '0|0', '51', '7'], ['Identification']], UNDATED);
    const checked = checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words);
    const kept = value(checked, 't1.date_of_birth');
    assert.deepEqual([kept?.extractedValue, kept?.holdReason, kept?.confidence, kept?.pageNumber], ['1980-05-17', null, null, 2]);
    assert.equal(kept?.boxX, words.byId.get('w67')?.boxX);
    assert.equal(checked.singles['t1.date_of_birth'], 'kept');
    assert.deepEqual(checked.fromPage, ['t1.date_of_birth']);
    // read, so no drop is counted and the field is not "not printed"
    assert.equal(checked.dropped.evidenceMismatch, 0);
    // the same date printed again under another label reads as well
    const twice = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7'], ['Identification']], UNDATED);
    assert.equal(value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, twice), 't1.date_of_birth')?.extractedValue, '1980-05-17');
    // the real re-read of #850 (shapes only): a numbered choice after the boxes on their line is left
    // out of the date. #888: its word follows a one-digit last box on the row, so the date is held
    const choice = withAdded(2, [['Date', 'of', 'birth', '(Year', 'Month', 'Day)'], ['1', '98', '0|0', '51', '7', '1', 'Married'], ['Identification']], UNDATED);
    const chosen = value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, choice), 't1.date_of_birth');
    assert.deepEqual([chosen?.extractedValue, chosen?.holdReason], ['1980-05-17', DATE_RUNS_ON_HOLD]);
    // placed on the five box words alone (w63 to w67), not on the choice's number
    const [lastBox, choiceNumber] = [choice.byId.get('w67'), choice.byId.get('w68')];
    assert.equal(choiceNumber?.text, '1');
    assert.ok(Math.abs((chosen?.boxX ?? 0) + (chosen?.boxWidth ?? 0) - ((lastBox?.boxX ?? 0) + (lastBox?.boxWidth ?? 0))) < 1e-9);
    // a date typed in one word under its label reads too: the synthetic T1's own page 1
    assert.equal(value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, WORDS), 't1.date_of_birth')?.pageNumber, 1);
  });

  // CR-1's B1 on #850: the filer's own boxes don't read, and another page sent prints someone else's
  it('holds a date read from a page that is not the filer’s own, with its value, for a person to check', () => {
    const read = (words: DocumentWords) => value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words), 't1.date_of_birth');
    // a page with no "Identification": the synthetic T1's page 1, and a dependant's page
    const dependant = withAdded(2, [['Dependant', 'Date', 'of', 'birth', '2', '0', '1', '5', '0', '3', '1', '4']], UNDATED);
    // the filer's page, but another person's word just before the label
    const spouse = withAdded(2, [['Identification'], ['Spouse’s', 'date', 'of', 'birth', '1', '9', '8', '2', '1', '1', '0', '2']], UNDATED);
    for (const [words, date] of [[WORDS, '1980-05-17'], [dependant, '2015-03-14'], [spouse, '1982-11-02']] as const) {
      assert.deepEqual([read(words)?.extractedValue, read(words)?.holdReason], [date, DATE_FROM_PAGE_HOLD], date);
    }
    // the same date also on the filer's own page: read there, and kept
    const both = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7']]);
    assert.deepEqual([read(both)?.extractedValue, read(both)?.holdReason, read(both)?.pageNumber], ['1980-05-17', null, 2]);
    const checked = checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, dependant);
    assert.equal(checked.singles['t1.date_of_birth'], 'held');
    assert.deepEqual(checked.fromPage, ['t1.date_of_birth']);
  });

  // CR-1's B2 on #850: a box the reading lost lets the next question's choice number stand as the eighth digit
  it('holds a date whose last box may be a choice’s number, even on the filer’s own page', () => {
    const read = (words: DocumentWords) => value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words), 't1.date_of_birth');
    const page = (boxes: string[]) => withAdded(2, [['Identification'], ['Date', 'of', 'birth', ...boxes]], UNDATED);
    // one box lost: the choice's number would be the eighth digit, in English or French, split or grouped
    for (const boxes of [['1', '9', '8', '0', '0', '5', '1', '1', 'Married'], ['1980', '05', '1', '1', 'Married'], ['1', '9', '8', '0', '0', '5', '1', '1', 'Célibataire'], ['1', '9', '8', '0', '0', '5', '1', '1', 'Marié(e)']]) {
      assert.deepEqual([read(page(boxes))?.extractedValue, read(page(boxes))?.holdReason], ['1980-05-11', DATE_RUNS_ON_HOLD], boxes.join(' '));
    }
    // #888: another word after the boxes, or a choice after a whole run, is held as well
    for (const boxes of [['1', '9', '8', '0', '0', '5', '1', '7', 'Day'], ['1', '9', '8', '0', '0', '5', '1', '7', '1', 'Married']]) {
      assert.deepEqual([read(page(boxes))?.extractedValue, read(page(boxes))?.holdReason], ['1980-05-17', DATE_RUNS_ON_HOLD], boxes.join(' '));
    }
    // a choice word on the next line is not on the date's row: kept
    const nextLine = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7'], ['Married']], UNDATED);
    assert.deepEqual([read(nextLine)?.extractedValue, read(nextLine)?.holdReason], ['1980-05-17', null]);
  });

  // CR-1's N1 on #850 (#860): a mark between the box and the choice, or a misread choice word
  it('NEGATIVE: holds a date whose last box may be a choice’s number before a mark or a misread choice word', () => {
    const read = (words: DocumentWords) => value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words), 't1.date_of_birth');
    const page = (after: string[]) => withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '1', ...after]], UNDATED);
    for (const after of [['X', 'Married'], ['Marrled'], ['Maried'], ['x', 'Marié(e)'], ['Célibatair'], ['Separatd'], ['✓', 'Single'], ['Divor']]) {
      assert.deepEqual([read(page(after))?.extractedValue, read(page(after))?.holdReason], ['1980-05-11', DATE_RUNS_ON_HOLD], after.join(' '));
    }
  });

  // #888: these were kept; a whole date can't be told from one that took a box from the next word
  it('holds a whole date followed on its row by "Day", a short word, or a choice’s number and a mark', () => {
    const read = (words: DocumentWords) => value(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words), 't1.date_of_birth');
    const page = (after: string[]) => withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', ...after]], UNDATED);
    for (const after of [['Day'], ['X', 'Day'], ['Mar'], ['1', 'X', 'Married'], ['1', 'Marrled'], ['Day', 'Month', 'Married']]) {
      assert.deepEqual([read(page(after))?.extractedValue, read(page(after))?.holdReason], ['1980-05-17', DATE_RUNS_ON_HOLD], after.join(' '));
    }
  });

  // #888: a birth date whose last box is one digit with any word of letters after it on
  // its row is never kept unheld, however the date arrived; its value is still shown
  it('holds a birth date whose last box is one digit with a word after it on its row, and no other field (#888)', () => {
    const page = (row: string[], base = UNDATED) => withAdded(2, [['Identification'], ['Date', 'of', 'birth', ...row]], base);
    // after page 2's own words: w57 "Identification", w58 to w60 the label, then the row's words from w61
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `w${61 + index}`);
    const outcome = (checked: ReturnType<typeof checkFacts>) => [value(checked, 't1.date_of_birth')?.extractedValue, value(checked, 't1.date_of_birth')?.holdReason, checked.singles['t1.date_of_birth']];
    const fromPage = (row: string[]) => outcome(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, page(row)));
    const answered = (row: string[], raw: string, boxes: number) => outcome(checkFacts({ ...withLines([]), date_of_birth: { raw_text: raw, word_ids: ids(boxes), confidence: 1 } }, T1, page(row)));
    const BAD = [
      // a box lost, the choice's number read as the last box, and the status word misread past one letter
      ['1', '9', '8', '0', '0', '5', '1', '1', 'Mamed'],
      ['1', '9', '8', '0', '0', '5', '1', '1', 'Wldowed'],
      // stray single letters before the status word
      ['1', '9', '8', '0', '0', '5', '1', '1', 'x', 'l', 'I', 'Married'],
      ['1', '9', '8', '0', '0', '5', '1', '1', 'X', 'Y', 'Z', 'Q', 'Single'],
      // a letter far along the row, past numbers and marks
      ['1', '9', '8', '0', '0', '5', '1', '1', '|', '2', '✓', '3', 'Widowed'],
      // boxes grouped but for the last
      ['1980', '05', '1', '1', 'Mamed'],
    ];
    for (const row of BAD) {
      const boxes = row.findIndex((text) => !/^[0-9]+$/.test(text));
      // the reader answered nothing; the reader cited the boxes; the reader's answer dropped and the page stood in
      assert.deepEqual(fromPage(row), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
      assert.deepEqual(answered(row, row.slice(0, boxes).join(' '), boxes), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
      assert.deepEqual(answered(row, '1980-05-11', boxes), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
      assert.deepEqual(answered(row, row.join(' '), row.length), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
    }
    // a bar glued to the last box is the same shape; so is a citation that takes in the word after the boxes
    for (const row of [['1', '9', '8', '0', '0', '5', '1', '1|', 'Mamed'], ['1', '9', '8', '0', '0', '5', '1', '1-', 'x', 'Single']]) {
      assert.deepEqual(fromPage(row), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
      assert.deepEqual(answered(row, row.slice(0, 8).join(' '), 8), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
      assert.deepEqual(answered(row, row.slice(0, 8).join(' '), 9), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held'], row.join(' '));
    }
    // one stray letter alone after the last box is a word too (CR-2 on #889)
    const stray = ['1', '9', '8', '0', '0', '5', '1', '1', 'x'];
    assert.deepEqual(fromPage(stray), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held']);
    assert.deepEqual(answered(stray, stray.slice(0, 8).join(' '), 8), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held']);
    // boxes over two rows: the row looked at is the last box's, so a word after the second row holds (CR-2 on #889)
    const twoRows = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0'], ['0', '5', '1', '1', 'Mamed']], UNDATED);
    const cited = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1 9 8 0 0 5 1 1', word_ids: ids(8), confidence: 1 } }, T1, twoRows);
    assert.deepEqual(outcome(cited), ['1980-05-11', DATE_RUNS_ON_HOLD, 'held']);
    const glued = ['1', '9', '8', '0', '0', '5', '1', '1Mamed'];
    for (const raw of ['1 9 8 0 0 5 1 1', '1980-05-11', glued.join(' ')]) assert.equal(answered(glued, raw, 8)[0], undefined, raw);
    // good dates outside the shape are kept: nothing after the boxes, only numbers or marks after
    // them, a last box of two digits before a word, the date typed as one word
    const GOOD: [string[], number][] = [
      [['1', '9', '8', '0', '0', '5', '1', '7'], 8],
      [['1', '9', '8', '0', '0', '5', '1', '7', '|', '✓'], 8],
      [['1980', '05', '17', 'Married'], 3],
      [['1', '9', '8', '0', '0', '5', '17', 'Married'], 7],
      [['1980-05-17', 'Married'], 1],
    ];
    for (const [row, boxes] of GOOD) {
      assert.deepEqual(answered(row, row.slice(0, boxes).join(' '), boxes), ['1980-05-17', null, 'kept'], row.join(' '));
    }
    assert.deepEqual(fromPage(['1', '9', '8', '0', '0', '5', '1', '7']), ['1980-05-17', null, 'kept']);
    assert.deepEqual(fromPage(['1980', '05', '17', 'Married']), ['1980-05-17', null, 'kept']);
    // a word under the boxes, on the next row, is not on the date's row
    const under = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7'], ['Married', 'Single']], UNDATED);
    assert.deepEqual(outcome(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, under)), ['1980-05-17', null, 'kept']);
    // the same date printed twice, once with a word after it: the print with none is the one cited, kept
    const twice = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Married'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7']], UNDATED);
    assert.deepEqual(outcome(checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, twice)), ['1980-05-17', null, 'kept']);
    // no other field moves: with the date held, every other fact of the synthetic return is as it was
    const full = (row: string[]) => checkFacts({ ...SYNTHETIC_T1_ANSWER, date_of_birth: { raw_text: row.slice(0, 8).join(' '), word_ids: ids(8), confidence: 1 } }, T1, page(row, SYNTHETIC_T1_PAGES));
    const others = (checked: ReturnType<typeof checkFacts>) => checked.facts.filter((fact) => fact.fieldName !== 't1.date_of_birth').map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]);
    const [held, kept] = [full(BAD[0]), full(['1', '9', '8', '0', '0', '5', '1', '1'])];
    assert.deepEqual([value(held, 't1.date_of_birth')?.holdReason, value(kept, 't1.date_of_birth')?.holdReason], [DATE_RUNS_ON_HOLD, null]);
    assert.ok(others(held).length > 3);
    assert.deepEqual(others(held), others(kept));
  });

  it('reads no date from the page when it prints two, or none; an answer the checks keep is never replaced', () => {
    const two = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7'], ['Date', 'of', 'birth', '1', '9', '8', '1', '0', '5', '1', '7']], UNDATED);
    for (const words of [two, withAdded(2, [['Date', 'of', 'birth']], UNDATED)]) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: notPrinted }, T1, words);
      assert.equal(value(checked, 't1.date_of_birth'), undefined);
      assert.equal(checked.singles['t1.date_of_birth'], 'notPrinted');
      assert.deepEqual(checked.fromPage, []);
    }
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7']]);
    const answered = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: DOB_BOXES, confidence: 1 } }, T1, words);
    assert.deepEqual([value(answered, 't1.date_of_birth')?.confidence, answered.fromPage], [1, []]);
  });

  // the team’s ruling on #850 (the long T1's stored drop): an answer dropped as not matching the page
  it('puts the page’s date in place of an answer dropped as not matching, kept only on the filer’s own page with the answer’s digits', () => {
    const own = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Day', '12']], UNDATED);
    // after page 2's own words: w57 the "Identification" row when there is one, then the label, eight boxes, "Day" and "12"
    const cited = (from: number) => Array.from({ length: 10 }, (_, index) => `w${from + index}`);
    const answer = (words: DocumentWords, raw: string, from = 61) => checkFacts({ ...withLines([]), date_of_birth: { raw_text: raw, word_ids: cited(from), confidence: 1 } }, T1, words);
    // all ten cited words as the answer: dropped, then the page's run stands in, kept
    const ten = answer(own, '1 9 8 0 0 5 1 7 Day 12');
    assert.equal(ten.dropped.evidenceMismatch, 1);
    assert.deepEqual([value(ten, 't1.date_of_birth')?.extractedValue, value(ten, 't1.date_of_birth')?.holdReason, ten.singles['t1.date_of_birth'], ten.fromPage], ['1980-05-17', DATE_RUNS_ON_HOLD, 'held', ['t1.date_of_birth']]);
    // with no word of letters after the boxes on their row, the stand-in is kept
    const bare = withAdded(2, [['Identification'], ['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', '|', '12']], UNDATED);
    const clean = answer(bare, '1 9 8 0 0 5 1 7 | 12');
    assert.deepEqual([clean.dropped.evidenceMismatch, value(clean, 't1.date_of_birth')?.holdReason, clean.singles['t1.date_of_birth']], [1, null, 'kept']);
    // another date in the answer: the page's date, held
    const other = answer(own, '1980-05-18');
    assert.deepEqual([value(other, 't1.date_of_birth')?.extractedValue, value(other, 't1.date_of_birth')?.holdReason, other.singles['t1.date_of_birth']], ['1980-05-17', `${ANSWER_DIFFERS_HOLD} ${DATE_RUNS_ON_HOLD}`, 'held']);
    // the answer's digits, but not the filer's own page: held
    const notOwn = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Day', '12']], UNDATED);
    const held = answer(notOwn, '1 9 8 0 0 5 1 7 Day 12', 60);
    assert.deepEqual([value(held, 't1.date_of_birth')?.holdReason, held.singles['t1.date_of_birth']], [`${DATE_FROM_PAGE_HOLD} ${DATE_RUNS_ON_HOLD}`, 'held']);
    // a drop for another reason is no stand-in
    const unknown = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: ['w999'], confidence: 1 } }, T1, own);
    assert.deepEqual([value(unknown, 't1.date_of_birth'), unknown.fromPage], [undefined, []]);
  });

  it('still drops a date when no one run of boxes spells eight digits, or two runs do', () => {
    // w60 to w67 the digits, w68 a word, w69 to w76 the same digits again
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', 'Spouse', '1', '9', '8', '0', '0', '5', '1', '7', 'Day', '12']]);
    const again = Array.from({ length: 8 }, (_, index) => `w${69 + index}`);
    for (const ids of [[...DOB_BOXES.slice(0, 4), 'w77', 'w78'], [...DOB_BOXES, 'w68', ...again]]) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: ids, confidence: 1 } }, T1, words);
      // the answer drops; a date from the page may stand in after it (the team’s ruling on #850), never the answer
      assert.equal(checked.dropped.evidenceMismatch, 1, ids.join());
      assert.notEqual(value(checked, 't1.date_of_birth')?.confidence, 1, ids.join());
    }
  });

  it('still drops a date cited on part of its digits, or with another number', () => {
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '9', '8', '0', '0', '5', '1', '7', '2']]);
    for (const ids of [DOB_BOXES.slice(0, 4), [...DOB_BOXES, 'w68']]) {
      const checked = checkFacts({ ...withLines([]), date_of_birth: { raw_text: '1980-05-17', word_ids: ids, confidence: 1 } }, T1, words);
      // the answer drops; a date from the page may stand in after it (the team’s ruling on #850), never the answer
      assert.equal(checked.dropped.evidenceMismatch, 1, ids.join());
      assert.notEqual(value(checked, 't1.date_of_birth')?.confidence, 1, ids.join());
    }
    // a name's citation is never thinned: the label words before it still fail the check, and
    // the name is kept only held (#948)
    const named = checkFacts({ ...withLines([]), last_name: { raw_text: 'Testcase', word_ids: ['w9', 'w10', 'w11'], confidence: 1 } }, T1, WORDS);
    assert.deepEqual([named.singles['t1.last_name'], named.dropped.evidenceMismatch], ['held', 1]);
  });

  it('names the shapes of the words a dropped single field cited, never their text', () => {
    const words = withAdded(2, [['Date', 'of', 'birth', '1', '98', '0|0', '51', '7']]);
    const checked = checkFacts(
      {
        ...withLines([]),
        date_of_birth: { raw_text: '1980-05-17', word_ids: ['w60', 'w61', 'w62'], confidence: 1 },
        last_name: { raw_text: 'Testkase', word_ids: ['w11'], confidence: 1 },
      },
      T1,
      words,
    );
    assert.deepEqual(checked.dropShapes, {
      't1.date_of_birth': ['9', '99', '9|9'],
      't1.last_name': ['a'],
    });
    // a kept field names none
    assert.equal('t1.first_name' in checked.dropShapes, false);
  });

  it('ignores separators only in a date: a name the reader writes with a hyphen the page doesn’t print is dropped', () => {
    const checked = checkFacts({ ...withLines([]), last_name: { raw_text: 'Test-case', word_ids: ['w11'], confidence: 1 } }, T1, WORDS);
    assert.equal(value(checked, 't1.last_name'), undefined);
    assert.equal(checked.singles['t1.last_name'], 'evidenceMismatch');
  });

  it('says how each single field ended: kept, not printed, or the check that dropped it', () => {
    const checked = checkFacts(
      {
        ...withLines([]),
        first_name: { raw_text: 'Avery', word_ids: ['w999'], confidence: 1 },
        last_name: { raw_text: 'Testkase', word_ids: ['w11'], confidence: 1 },
        date_of_birth: notPrinted,
      },
      T1,
      // a page with no date printed: one printed is read from the page (above)
      documentWords(UNDATED) as DocumentWords,
    );
    assert.deepEqual(checked.singles, {
      't1.tax_year': 'kept',
      't1.first_name': 'unknownWord',
      't1.last_name': 'evidenceMismatch',
      't1.date_of_birth': 'notPrinted',
      't1.email': 'kept',
    });
  });
});

// #870: page 1 prints "First name Avery" (w6-w8) and "Last name Testcase" (w9-w11), a line each
describe('a text value cited with more than its own words is mended, never guessed (#870)', () => {
  const firstName = (rawText: string, wordIds: string[], document: DocumentWords) => {
    const checked = checkFacts({ ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: rawText, word_ids: wordIds, confidence: 1 } }, T1, document);
    return { checked, fact: checked.facts.find((one) => one.fieldName === 't1.first_name') };
  };

  it('keeps the value on its own words when every other cited word has no letter', () => {
    const numbered = reprinted({ w7: { text: '2' } });
    const { checked, fact } = firstName('Avery', ['w7', 'w8'], numbered);
    const own = numbered.byId.get('w8');
    assert.ok(fact !== undefined && own !== undefined);
    // placed on the value's own word, not on the number beside it
    assert.deepEqual([fact.extractedValue, fact.holdReason, fact.boxX], ['Avery', null, own.boxX]);
    assert.equal(droppedCount(checked), 0);
    assert.equal(checked.singles['t1.first_name'], 'kept');
    // two words side by side, a number after them and a mark from another line
    const twoWords = reprinted({ w6: { text: 'Avery' }, w7: { text: 'Lee' }, w8: { text: '14' }, w10: { text: '•' } });
    assert.equal(firstName('Avery Lee', ['w10', 'w8', 'w7', 'w6'], twoWords).fact?.extractedValue, 'Avery Lee');
  });

  it('a leftover word with a letter is never mended clean: the answer fails the check, and is kept only held (#948)', () => {
    for (const [ids, document] of [
      [['w6', 'w7', 'w8'], WORDS],
      [['w7', 'w8'], reprinted({ w7: { text: '12a' } })],
      [['w7', 'w8', 'w11'], reprinted({ w7: { text: '2' } })],
    ] as const) {
      const { checked, fact } = firstName('Avery', [...ids], document);
      assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['Avery', WIDE_CITATION_HOLD]);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    }
  });

  it('a value whose words run over two lines, or with another word printed between them, stays dropped', () => {
    const twoLines = firstName('Avery Testcase', ['w7', 'w8', 'w11'], reprinted({ w7: { text: '2' } }));
    assert.deepEqual([twoLines.fact, twoLines.checked.dropped.evidenceMismatch], [undefined, 1]);
    const apart = reprinted({ w6: { text: 'Avery' }, w7: { text: 'X.' }, w8: { text: 'Lee' }, w10: { text: '7' } });
    const between = firstName('Avery Lee', ['w6', 'w8', 'w10'], apart);
    assert.deepEqual([between.fact, between.checked.dropped.evidenceMismatch], [undefined, 1]);
  });

  it('a value the words do not print is never made from them', () => {
    const { checked, fact } = firstName('Ave', ['w7', 'w8'], reprinted({ w7: { text: '2' } }));
    assert.deepEqual([fact, checked.dropped.evidenceMismatch], [undefined, 1]);
  });

  // CR-1's N2 on #874
  it('a value with no letter is never mended', () => {
    const { checked, fact } = firstName('14', ['w7', 'w8'], reprinted({ w7: { text: '2' }, w8: { text: '14' } }));
    assert.deepEqual([fact, checked.dropped.evidenceMismatch], [undefined, 1]);
  });

  it('only a text field is mended: money, dates and a field of another kind never', () => {
    const date = checkFacts(
      { ...SYNTHETIC_T1_ANSWER, date_of_birth: { raw_text: '1980-05-17', word_ids: ['w18', 'w19'], confidence: 1 } },
      T1,
      reprinted({ w18: { text: '3' } }),
    );
    assert.equal(date.dropped.evidenceMismatch, 1);
    const notice = documentWords(SYNTHETIC_NOA_PAGES) as DocumentWords;
    const money = checkFacts({ ...SYNTHETIC_NOA_ANSWER, total_income: { raw_text: '62,000.00', word_ids: ['w18', 'w19'], confidence: 1 } }, SCHEMA_PACK.NOA, notice);
    assert.equal(money.facts.some((fact) => fact.fieldName === 'noa.total_income'), false);
    assert.equal(money.dropped.evidenceMismatch, 1);
    // a value with letters, of a kind that is not text: the notice's kind, cited with the year too
    const kind = checkFacts({ ...SYNTHETIC_NOA_ANSWER, kind: { raw_text: 'Notice of assessment', word_ids: ['w0', 'w1', 'w2', 'w5'], confidence: 1 } }, SCHEMA_PACK.NOA, notice);
    assert.equal(kind.dropped.evidenceMismatch, 1);
  });
});

describe('a T1 line that holds no money, read by the model (#890)', () => {
  it('stores the cited words as printed, held, never as an amount', () => {
    const asked = [line('48900', ['w55'], '123.45', ['w56'])];
    const checked = checkFacts(withLines(asked), T1, reprinted({ w55: { text: '48900' }, w56: { text: '123.45' } }));
    assert.deepEqual(
      lineFactsOf(checked).map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]),
      [['t1.line_48900_efile_number_if_applicable', '123.45', NOT_MONEY_HOLDS.code]],
    );
    // the value is the page's words, not the amount worked out from them (CR-2 on #894)
    const grouped = checkFacts(withLines([line('48900', ['w55'], '1,234.56', ['w56'])]), T1, reprinted({ w55: { text: '48900' }, w56: { text: '1,234.56' } }));
    assert.deepEqual(lineFactsOf(grouped).map(({ extractedValue, holdReason }) => [extractedValue, holdReason]), [['1,234.56', NOT_MONEY_HOLDS.code]]);
    // five plain digits the model calls dollars and cents are not what the words read as: dropped
    assert.deepEqual(lineFactsOf(checkFacts(withLines(asked), T1, reprinted({ w55: { text: '48900' }, w56: { text: '12345' } }))), []);
    // the money line on the same words is read as it was
    const money = lineFactsOf(checkFacts(withLines([line('48400', ['w55'], '1,204.11', ['w56'])]), T1, WORDS));
    assert.deepEqual(money.map(({ extractedValue, holdReason }) => [extractedValue, holdReason]), [['1204.11', null]]);
  });
});

// #948 (PM, 17 Nov): the reader answers a name right and cites more words than it. The answer still
// fails the check; the run of cited words that reads exactly as it is kept, as printed, held.
describe('an answer cited wider than its value is kept on its own words, held (#948)', () => {
  // line 2 of the synthetic return, reprinted: the name in capitals, a second word, a number
  const PRINTED = reprinted({ w6: { text: 'AVERY' }, w7: { text: 'LEE' }, w8: { text: '2024' } });
  const read = (field: 'first_name' | 'last_name' | 'email', rawText: string, wordIds: string[], document: DocumentWords = PRINTED) => {
    const checked = checkFacts({ ...SYNTHETIC_T1_ANSWER, [field]: { raw_text: rawText, word_ids: wordIds, confidence: 1 } }, T1, document);
    return { checked, fact: checked.facts.find((one) => one.fieldName === `t1.${field}`) };
  };

  it('keeps a citation of the value’s own words clean, with no reason noted', () => {
    const { checked, fact } = read('first_name', 'Avery', ['w6']);
    assert.deepEqual([fact?.extractedValue, fact?.holdReason, checked.singles['t1.first_name']], ['Avery', null, 'kept']);
    assert.deepEqual(checked.mismatchReasons, {});
  });

  it('keeps the page’s own words for the run, held, with the box on the run alone', () => {
    // two words and a number cited for one name, whichever of the two it is
    for (const [answer, id, printed] of [['Avery', 'w6', 'AVERY'], ['Lee', 'w7', 'LEE']] as const) {
      const { checked, fact } = read('first_name', answer, ['w6', 'w7', 'w8']);
      const own = PRINTED.byId.get(id);
      assert.ok(fact !== undefined && own !== undefined);
      assert.deepEqual([fact.extractedValue, fact.holdReason], [printed, WIDE_CITATION_HOLD]);
      assert.ok(Math.abs(fact.boxX - own.boxX) < 1e-9 && Math.abs(fact.boxWidth - own.boxWidth) < 1e-9);
      assert.deepEqual([checked.singles['t1.first_name'], checked.dropped.evidenceMismatch], ['held', 1]);
      assert.equal(checked.mismatchReasons['t1.first_name'], 'wideCitation');
    }
    // a value of two words, side by side, cited with a word of the next line
    assert.equal(read('first_name', 'avery lee', ['w6', 'w7', 'w9']).fact?.extractedValue, 'AVERY LEE');
  });

  it('takes the first run when the value is printed twice among the cited words', () => {
    const twice = reprinted({ w6: { text: 'AVERY' }, w7: { text: 'and' }, w8: { text: 'AVERY' } });
    const { fact } = read('first_name', 'Avery', ['w6', 'w7', 'w8'], twice);
    assert.deepEqual([fact?.boxX, fact?.holdReason], [twice.byId.get('w6')?.boxX, WIDE_CITATION_HOLD]);
  });

  it('drops the answer as before when no run of the cited words reads as it, and names why by shape', () => {
    const cases: Array<[string, string[], DocumentWords, string]> = [
      // not printed among them
      ['Aver', ['w6', 'w7', 'w8'], PRINTED, 'noRun'],
      // its words on two lines
      ['Lee Testcase', ['w7', 'w8', 'w11'], PRINTED, 'noRun'],
      // its words on one line with an uncited word between them
      ['Avery 2024', ['w6', 'w8', 'w9'], PRINTED, 'runApart'],
      // an accent or a mark the answer doesn’t have: named, never matched
      ['Helene', ['w6', 'w7'], reprinted({ w6: { text: 'Hélène' }, w7: { text: 'LEE' } }), 'accent'],
      ['Avery', ['w6', 'w7'], reprinted({ w6: { text: 'AVERY,' }, w7: { text: 'LEE' } }), 'punctuation'],
    ];
    for (const [answer, ids, document, reason] of cases) {
      const { checked, fact } = read('first_name', answer, ids, document);
      assert.equal(fact, undefined, answer);
      assert.deepEqual([checked.singles['t1.first_name'], checked.mismatchReasons['t1.first_name']], ['evidenceMismatch', reason], answer);
    }
  });

  it('never keeps a value with no letter this way: a number among the cited numbers may be a piece of another', () => {
    const amounts = reprinted({ w6: { text: '1,200.00' }, w7: { text: '12' }, w8: { text: 'x' } });
    const { checked, fact } = read('first_name', '12', ['w6', 'w7', 'w8'], amounts);
    assert.deepEqual([fact, checked.singles['t1.first_name']], [undefined, 'evidenceMismatch']);
    // the shape is still named
    assert.equal(checked.mismatchReasons['t1.first_name'], 'wideCitation');
  });

  it('keeps only text: money and a date cited wide stay dropped', () => {
    const notice = documentWords(SYNTHETIC_NOA_PAGES) as DocumentWords;
    const money = checkFacts({ ...SYNTHETIC_NOA_ANSWER, total_income: { raw_text: '62,000.00', word_ids: ['w17', 'w18', 'w19'], confidence: 1 } }, SCHEMA_PACK.NOA, notice);
    assert.equal(money.facts.some((fact) => fact.fieldName === 'noa.total_income'), false);
    assert.equal(money.singles['noa.total_income'], 'evidenceMismatch');
  });

  it('never keeps a run that reads like a SIN, in the answer or on the page', () => {
    const shown = reprinted({ w6: { text: 'AVERY' }, w7: { text: SAMPLE_SIN }, w8: { text: 'x' } });
    const { checked, fact } = read('first_name', `Avery ${SAMPLE_SIN}`, ['w6', 'w7', 'w8'], shown);
    assert.equal(fact, undefined);
    assert.equal(checked.facts.some((one) => one.extractedValue.includes(SAMPLE_SIN)), false);
    assert.equal(checked.singles['t1.first_name'], 'evidenceMismatch');
  });

  it('leaves the other names clean when one is cited wide', () => {
    const { checked } = read('first_name', 'Avery', ['w6', 'w7', 'w8']);
    const last = checked.facts.find((one) => one.fieldName === 't1.last_name');
    assert.deepEqual([last?.extractedValue, last?.holdReason], ['Testcase', null]);
  });
});

// #948 (PM, 17 Nov; CR-1's Notes A and C on #949): nine digits in a row are never kept, in any
// grouping, in the answer, the value or the page's words. Each case names the one check that sees it.
describe('nine digits in a row are never kept (#948)', () => {
  // one digit read wrong: the SIN rule's check digit fails, so the SIN check itself reads it as a number
  const MISREAD = `${SAMPLE_SIN.slice(0, 8)}${(Number(SAMPLE_SIN[8]) + 1) % 10}`;
  const pieces = (digits: string, sizes: number[]): string[] => {
    let at = 0;
    return sizes.map((size) => digits.slice(at, (at += size)));
  };
  const name = (rawText: string, wordIds: string[], texts: string[]) => {
    const document = reprinted({ w6: { text: texts[0] }, w7: { text: texts[1] }, w8: { text: texts[2] } });
    const checked = checkFacts({ ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: rawText, word_ids: wordIds, confidence: 1 } }, T1, document);
    return { checked, fact: checked.facts.find((one) => one.fieldName === 't1.first_name') };
  };
  const refused = (rawText: string, wordIds: string[], texts: string[], outcome = 'sinShown') => {
    const { checked, fact } = name(rawText, wordIds, texts);
    assert.deepEqual([fact, checked.singles['t1.first_name']], [undefined, outcome], rawText);
  };

  for (const sizes of [[5, 4], [4, 5], [6, 3], [2, 7]]) {
    it(`a word, then ${sizes.join(' and ')} digits, cited exactly: refused, the SIN’s digits or one read wrong`, () => {
      for (const digits of [SAMPLE_SIN, MISREAD]) {
        const [first, second] = pieces(digits, sizes);
        refused(`Avery ${first} ${second}`, ['w6', 'w7', 'w8'], ['AVERY', first, second]);
        refused(`Avery ${first}-${second}`, ['w6', 'w7'], ['AVERY', `${first}-${second}`, 'x']);
      }
    });
  }

  it('three groups of three, one word of nine, and nine glued to a letter: refused with a digit read wrong too', () => {
    const groups = pieces(MISREAD, [3, 3, 3]);
    refused(groups.join(' '), ['w6', 'w7', 'w8'], groups);
    refused(`Avery ${groups.join('.')}`, ['w6', 'w7'], ['AVERY', groups.join('.'), 'x']);
    refused(`Avery ${MISREAD}`, ['w6', 'w7'], ['AVERY', MISREAD, 'x']);
    refused(`Avery A${MISREAD}`, ['w6', 'w7'], ['AVERY', `A${MISREAD}`, 'x']);
    refused(`Avery ${MISREAD}B`, ['w6', 'w7'], ['AVERY', `${MISREAD}B`, 'x']);
  });

  // #956: any mark between the groups, inside one word, glued to a letter or not
  for (const [name, mark] of [['a slash', '/'], ['an upright bar', '|'], ['an underscore', '_'], ['a middle dot', '\u00b7'], ['a space that has no width', '\u200b'], ['a comma', ',']]) {
    it(`a word, then five digits and four joined by ${name} in one word, cited exactly: refused`, () => {
      for (const digits of [SAMPLE_SIN, MISREAD]) {
        const joined = pieces(digits, [5, 4]).join(mark);
        refused(`Avery ${joined}`, ['w6', 'w7'], ['AVERY', joined, 'x']);
        refused(`Avery A${joined}`, ['w6', 'w7'], ['AVERY', `A${joined}`, 'x']);
      }
    });
  }

  it('on the page side only: the answer groups the digits another way, the page’s words hold nine in a row', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    refused(`A1${first} ${second}`, ['w6', 'w7', 'w8'], ['A1', first, second]);
  });

  it('on the answer side only: the page’s words group them another way', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    refused(`Avery ${first} ${second} 1`, ['w6', 'w7', 'w8'], ['AVERY', first, `${second}1`]);
  });

  it('cited one word wider: never kept held either, whichever side holds the nine', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    // the run itself holds them
    refused(`Avery ${first} ${second}`, ['w6', 'w7', 'w8', 'w9'], ['AVERY', first, second], 'evidenceMismatch');
    // only the answer does: the run prints them five and five
    refused(`Avery ${first} ${second} 1`, ['w6', 'w7', 'w8', 'w9'], ['AVERY', first, `${second}1`], 'evidenceMismatch');
  });

  it('a name beside the digits is still kept on its own word, held, without them', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    const { checked, fact } = name('Avery', ['w6', 'w7', 'w8'], ['AVERY', first, second]);
    // words with no letter left over: the older mend (#870) keeps the name alone, clean
    assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['Avery', null]);
    assert.equal(checked.facts.some((one) => one.extractedValue.includes(second)), false);
  });

  it('an amount of nine dollar digits printed with commas: only the stored value holds them in a row', () => {
    // a leading zero is no dollar digit, so the nine start at the second digit and end on the first
    const dollars = `${MISREAD.slice(1)}${MISREAD[0]}`;
    assert.equal(holdsSin(dollars), false);
    const amount = `${pieces(dollars, [3, 3, 3]).join(',')}.00`;
    const total = (printed: string) => {
      const pages = SYNTHETIC_NOA_PAGES.map((page) => ({ ...page, words: page.words.map((word, index) => (page.pageNumber === 1 && index === 19 ? { ...word, text: printed } : word)) }));
      const answer = { ...SYNTHETIC_NOA_ANSWER, total_income: { raw_text: printed, word_ids: ['w19'], confidence: 1 } };
      const checked = checkFacts(answer, SCHEMA_PACK.NOA, documentWords(pages) as DocumentWords);
      return [checked.facts.find((fact) => fact.fieldName === 'noa.total_income')?.extractedValue, checked.singles['noa.total_income']];
    };
    assert.deepEqual(total(amount), [undefined, 'sinShown']);
    // control: seven dollar digits and cents are an amount, kept
    const million = `${pieces(dollars.slice(0, 7), [1, 3, 3]).join(',')}.${dollars.slice(7)}`;
    assert.deepEqual(total(million), [`${dollars.slice(0, 7)}.${dollars.slice(7)}`, 'kept']);
  });
});

