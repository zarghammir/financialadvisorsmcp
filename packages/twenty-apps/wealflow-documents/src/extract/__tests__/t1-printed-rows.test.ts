import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { CENTS_MISSING_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES, T1_LINE_NAMES, t1NameOfLabel } from '../line-codes.ts';
import { countPrintedAmounts } from '../printed-amounts.ts';
import { LINE_NOT_READ_HOLD, LINE_SIN_HOLD, MAY_BE_NEGATIVE, MINUS_ON_NUMBER, PLAIN_DIGITS, readT1Rows, SEVERAL_AMOUNTS, T1_ROW_HOLDS, t1BlankPlaces, t1LineOutcomes, t1OwnWordSigns, t1RowFacts } from '../t1-rows.ts';

// #818: a T1 as tax software prints it, in the shapes and places measured on a real return
// (counts and positions only). Every number here is made up. A row: the label, the boxed code at
// about three quarters of the width, the amount, and the form's row number at the far right.

const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
const ROW_X = 0.925;
type Put = [text: string, x: number];

// words by their left edge; `rightAt` puts a word by its right edge, as an amount sits in its box
const rightAt = (text: string, right = AMOUNT_RIGHT): Put => [text, right - CH * [...text].length];
const row = (number: number): Put => [String(number), ROW_X];
const label: Put[] = [['Some', 0.05], ['words', 0.1]];

const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((line, at) =>
    line.map(([text, x]) => ({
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
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;
const code = (text: string, x = CODE_X): Put => [text, x];
// blank rows around the tested ones: a code and the row number, so the numbers rise by one
const blank = (lineCode: string, number: number): Put[] => [...label, code(lineCode), row(number)];
// two comma amounts with glued cents: the document's own proof that it glues them
const PROOF: Put[][] = [
  [...label, code('10100'), rightAt('61,30000'), row(1)],
  [...label, code('10400'), rightAt('2,45017'), row(2)],
];
const read = (document: DocumentWords): [string, string | null][] => readT1Rows(document).map((one) => [one.code, one.amount]);

describe('a T1 printed by tax software (#818)', () => {
  // the team’s bar: no threshold is a share of this file's page. Each is in the print's own
  // characters, so a larger font, a crop or a photo moves them with the print.
  it('reads plain digits only against the row number, measured in the print’s own characters', () => {
    const at = (gap: number) => documentOf([...PROOF, [...label, code('12000'), rightAt('31258', ROW_X - gap * CH), row(3)]]);
    assert.deepEqual(read(at(2)).slice(2), [['12000', '312.58']]);
    assert.deepEqual(read(at(10)).slice(2), []);
  });

  it('never takes two digits in the row numbers’ column as cents, even when they break the rising run', () => {
    // "77" sits where the row numbers are printed but is not the next row number
    const document = documentOf([...PROOF, [...label, code('12000'), rightAt('4,125', 0.86), ['77', ROW_X]]]);
    assert.deepEqual(read(document).slice(2), [['12000', '4125']]);
  });

  it('reads comma dollars with the cents glued on, and never takes the row number for cents', () => {
    const document = documentOf([blank('12000', 37), [...label, code('23600'), rightAt('41,25058'), row(38)], blank('12100', 39)]);
    assert.deepEqual(read(document), [['23600', '41250.58']]);
    const [fact] = t1RowFacts(document).facts;
    assert.equal(fact.extractedValue, '41250.58');
    assert.equal(fact.holdReason, null);
    // the box is the amount's word alone
    assert.ok(Math.abs(fact.boxX + fact.boxWidth - AMOUNT_RIGHT) < 1e-9);
  });

  it('reads dollars and cents joined by the box’s bar', () => {
    const document = documentOf([blank('12000', 37), [...label, code('23600'), rightAt('41,250|58'), row(38)], [...label, code('15000'), rightAt('312|07'), row(39)]]);
    assert.deepEqual(read(document), [['23600', '41250.58'], ['15000', '312.07']]);
  });

  it('takes the row number off an amount it is glued to, behind a bar or not', () => {
    const document = documentOf([
      blank('12000', 37),
      [...label, code('23600'), rightAt('41,250|5838', 0.95)],
      [...label, code('15000'), rightAt('9,1040039', 0.95)],
      blank('12100', 40),
    ]);
    assert.deepEqual(read(document), [['23600', '41250.58'], ['15000', '9104.00']]);
  });

  it('reads plain digits beside the row number as dollars with glued cents, held for a person, once the document proves it glues them', () => {
    const rows: Put[][] = [[...label, code('12000'), rightAt('4258'), row(3)], [...label, code('12100'), rightAt('31258'), row(4)], [...label, code('12200'), rightAt('007'), row(5)]];
    assert.deepEqual(read(documentOf([...PROOF, ...rows])).slice(2), [['12000', '42.58'], ['12100', '312.58'], ['12200', '0.07']]);
    // no comma, bar or mark shows where the cents start: each is held, and its line ends held
    const proved = documentOf([...PROOF, ...rows]);
    assert.deepEqual(t1RowFacts(proved).facts.map((fact) => fact.holdReason), [null, null, T1_ROW_HOLDS[PLAIN_DIGITS], T1_ROW_HOLDS[PLAIN_DIGITS], T1_ROW_HOLDS[PLAIN_DIGITS]]);
    assert.deepEqual(t1LineOutcomes(proved).held, ['12000', '12100', '12200']);
    // no proof: the same words are a whole number, and a five-digit one a code not on the list
    const unproved = readT1Rows(documentOf([blank('10100', 1), blank('10400', 2), ...rows]));
    assert.deepEqual(unproved.filter((one) => one.amount !== null && T1_CODES.has(one.code)), []);
  });

  it('keeps five digits a line code when they are on the list, even beside the row number', () => {
    assert.equal(T1_CODES.has('10400'), true);
    const document = documentOf([...PROOF, [...label, code('13499', 0.57), ['13500', AMOUNT_RIGHT - CH * 5], row(3)], blank('12000', 4)]);
    assert.deepEqual(read(document).slice(2), []);
    // no fact either way; but five digits in the amount's place can be a small amount whose digits
    // equal a list line (150.00 glued), so the line before them is held, never called blank
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.blank, outcomes.held], [['12000', '13500'], ['13499']]);
  });

  it('reads nothing from a blank row: the row number is never an amount, alone, bulleted or after a sign', () => {
    const document = documentOf(
      [blank('10100', 37), [...label, code('10400'), ['+', 0.8], row(38)], [...label, code('12000', 0.33), code('12100', 0.57), row(39)], [...label, code('12200'), ['•40', ROW_X]], blank('12500', 41)],
      // a page whose numbers do not rise: a small number alone is still never an amount
      [[...label, code('12600'), row(88)], [...label, code('12700'), row(12)]],
    );
    assert.deepEqual(read(document), []);
    assert.deepEqual(t1LineOutcomes(document).blank, ['10100', '10400', '12000', '12100', '12200', '12500', '12600', '12700']);
  });

  it('never joins whole dollars to the row number as cents', () => {
    // today's reader says 500.38 here
    const rising = documentOf([blank('12000', 37), [...label, code('23600'), rightAt('500'), row(38)], blank('12100', 39)]);
    assert.deepEqual(read(rising), []);
    // a lone row whose number can't be seen rising: still too far from the dollars to be their cents
    assert.deepEqual(read(documentOf([[...label, code('23600'), ['500', 0.8], row(38)]])), []);
  });

  it('still reads a dollars box and a cents box, the cents against the dollars, with the row number after', () => {
    const cents: Put = ['38', AMOUNT_RIGHT + 0.004];
    const document = documentOf([blank('12000', 37), [...label, code('23600'), rightAt('500'), cents, ['38', 0.96]], [...label, code('15000'), rightAt('41,250'), ['07', AMOUNT_RIGHT + 0.004], ['39', 0.96]], [...label, code('12100'), ['40', 0.96]]]);
    assert.deepEqual(read(document), [['23600', '500.38'], ['15000', '41250.07']]);
  });

  it('reads comma dollars and a cents box apart from them, and tells the cents from the row number by its column', () => {
    // the code at three quarters, the dollars, the cents box well to the right, then the row number
    const cents = (text: string): Put => [text, 0.89];
    const document = documentOf([
      blank('12000', 37),
      [...label, code('23600'), rightAt('41,250', 0.86), cents('58'), ['38', 0.96]],
      // no cents box: the small word in the row numbers' column is the row number, so the cents are missing
      [...label, code('15000'), rightAt('9,104', 0.86), ['39', 0.96]],
      [...label, code('12100'), ['40', 0.96]],
    ]);
    assert.deepEqual(readT1Rows(document).map((one) => [one.code, one.amount, one.flags]), [['23600', '41250.58', []], ['15000', '9104', ['cents_missing']]]);
    // a lone row, no row numbers to place it by: a far two-digit word is not taken for cents
    const lone = readT1Rows(documentOf([[...label, code('23600'), rightAt('41,250', 0.86), ['58', 0.96]]]));
    assert.deepEqual(lone.map((one) => [one.amount, one.flags]), [['41250', ['cents_missing']]]);
  });

  it('gives each of two codes on one row the amount that follows it', () => {
    const document = documentOf([
      blank('12000', 37),
      [...label, code('13499', 0.33), rightAt('9,00000', 0.5), code('13500', 0.57), rightAt('4,12550', 0.75), row(38)],
      [...label, code('13699', 0.33), code('13700', 0.57), rightAt('7,00000', 0.75), row(39)],
      [...label, code('13899', 0.33), rightAt('6,00000', 0.5), code('13900', 0.57), row(40)],
    ]);
    assert.deepEqual(read(document), [['13499', '9000.00'], ['13500', '4125.50'], ['13700', '7000.00'], ['13899', '6000.00']]);
    assert.deepEqual(t1LineOutcomes(document).blank, ['12000', '13699', '13900']);
  });

  it('holds dollars printed with no cents, and never makes the cents up', () => {
    const document = documentOf([blank('12000', 37), [...label, code('23600'), rightAt('41,250'), row(38)], blank('12100', 39)]);
    const { facts } = t1RowFacts(document);
    assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['41250.00', CENTS_MISSING_HOLD]]);
    assert.deepEqual(t1LineOutcomes(document).held, ['23600']);
  });

  it('reads past a sign glued to the amount, and never reads the form’s own dollar figures', () => {
    const document = documentOf([
      blank('12000', 37),
      [...label, code('23600'), rightAt('41,25058+'), row(38)],
      [['is', 0.05], ['more', 0.08], ['than', 0.13], code('26000', 0.3), ['$111,733', 0.5], ['$173,205', 0.65], row(39)],
      blank('12100', 40),
    ]);
    assert.deepEqual(read(document), [['23600', '41250.58']]);
    assert.deepEqual(t1LineOutcomes(document).blank, ['12000', '12100', '26000']);
  });

  it('says how every line of the list ended: read, blank, held, or not printed', () => {
    const document = documentOf([
      blank('12000', 37),
      [...label, code('23600'), rightAt('41,25058'), row(38)],
      [...label, code('15000'), rightAt('41,250|5a'), row(39)],
      // named in a sentence: the line itself is not printed here
      [['Enter', 0.05], ['this', 0.1], ['amount', 0.14], ['on', 0.2], ['line', 0.23], ['26000', 0.27], ['of', 0.32], ['your', 0.35], ['return.', 0.4]],
      blank('12100', 40),
    ]);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual({ ...outcomes, notPrinted: undefined }, { listed: T1_CODES.size, read: ['23600'], blank: ['12000', '12100'], held: ['15000'], notPrinted: undefined, offList: 0, offListHeld: [], offListBlank: [] });
    assert.equal(outcomes.notPrinted, T1_CODES.size - 4);
    assert.equal(JSON.stringify(outcomes).includes('41'), false);
  });
});

describe('a T1 line’s name (#818)', () => {
  it('comes from the list for the code, never from the words beside it', () => {
    const stray: Put[] = [['Net', 0.05], ['Enter', 0.1], ['this', 0.16]];
    const document = documentOf([blank('12000', 37), [...stray, code('13700'), rightAt('41,25058'), row(38)], [...stray, code('26000'), rightAt('3,00000'), row(39)], [...stray, code('14700'), rightAt('2,00000'), row(40)]]);
    assert.deepEqual(t1RowFacts(document).facts.map((fact) => fact.fieldName), ['t1.line_13700_professional_income_net', 't1.line_26000_taxable_income', 't1.line_14700']);
  });

  it('is the tooltip’s first sentence after "Line N.", with the side of a gross and net pair', () => {
    assert.equal(t1NameOfLabel('Line 23. Self-employment income. See Guide T4002. Professional income. Net'), 'Professional income, net');
    assert.equal(t1NameOfLabel('Self-employment income. See Guide T4002. Business income. Gross'), 'Business income, gross');
    assert.equal(t1NameOfLabel('Line 56. Net income. Line 54 minus line 55. If negative, enter 0'), 'Net income');
    assert.equal(t1NameOfLabel('Line 13. Rental income. Complete Form T776. Net'), 'Rental income, net');
    // a first sentence that is no name gives none: the later ones are about something else
    assert.equal(t1NameOfLabel('Line 31. Add lines 28 to 30'), undefined);
    assert.equal(t1NameOfLabel('Line 53. Amount from line 23300'), undefined);
    assert.equal(t1NameOfLabel('Line 75. is more than $1 but not more than $2. Federal tax on taxable income'), undefined);
  });

  it('names the lines an advisor asks for', () => {
    const names = Object.fromEntries(['10100', '15000', '23600', '26000', '13499', '13500', '12599', '12600', '43500', '48400', '48500'].map((line) => [line, T1_LINE_NAMES.get(line)]));
    assert.deepEqual(names, {
      '10100': 'Employment income',
      '15000': 'Total income',
      '23600': 'Net income',
      '26000': 'Taxable income',
      '13499': 'Business income, gross',
      '13500': 'Business income, net',
      '12599': 'Rental income, gross',
      '12600': 'Rental income, net',
      '43500': 'Total payable',
      '48400': 'Refund',
      '48500': 'Balance owing',
    });
    for (const name of T1_LINE_NAMES.values()) assert.equal(/\d{5}|[$?]/.test(name.replace(/line \d{5}/g, '')), false, name);
  });

  // measured: small amounts in the form's middle column, far from the row number, with the form's
  // operator printed against them
  it('reads plain digits with the form’s operator against them as an amount, held for a person, in a document that glues its cents', () => {
    for (const printed of ['31258+', '|31258+', '31258|+', '31258=', '31258-', '+31258']) {
      const document = documentOf([...PROOF, [...label, code('12000', 0.3), [printed, 0.6], row(3)]]);
      assert.deepEqual(read(document).slice(2), [['12000', '312.58']], printed);
      // a minus after it can be the form's "subtract" or a negative amount: said so, never dropped
      const reason = printed.endsWith('-') ? `${T1_ROW_HOLDS[PLAIN_DIGITS]} ${T1_ROW_HOLDS[MAY_BE_NEGATIVE]}` : T1_ROW_HOLDS[PLAIN_DIGITS];
      assert.equal(t1RowFacts(document).facts[2].holdReason, reason, printed);
    }
    // no proof that this document glues cents: nothing is read, and the line is held
    const unproven = documentOf([[...label, code('12000', 0.3), ['31258+', 0.6], row(1)]]);
    assert.deepEqual(read(unproven), []);
    assert.deepEqual(t1LineOutcomes(unproven).held, ['12000']);
  });

  it('holds, and never reads, five plain digits away from the row number with no operator', () => {
    const document = documentOf([...PROOF, [...label, code('12000', 0.3), ['31258', 0.6], row(3)]]);
    assert.deepEqual(read(document).slice(2), []);
    assert.deepEqual(t1LineOutcomes(document).held, ['12000']);
  });

  // measured: on a real return these were lines named in a sum, seventeen of seventeen
  it('never reads a line of the list as an amount, operator against it or not, and holds nothing for it', () => {
    assert.equal(T1_CODES.has('12100'), true);
    for (const printed of ['12100+', '|12100+', '12100=', '12100-']) {
      const document = documentOf([...PROOF, [...label, code('12000', 0.3), [printed, 0.6], row(3)]]);
      assert.deepEqual(read(document).slice(2), [], printed);
      assert.deepEqual(t1LineOutcomes(document).held, [], printed);
      assert.equal(t1LineOutcomes(document).blank.includes('12000'), true, printed);
    }
  });

  it('never makes a row for five digits that are no line of the list, in a document that glues its cents', () => {
    const document = documentOf([...PROOF, [...label, ['55321', 0.57], rightAt('1,20000'), row(3)], [...label, code('12000', 0.3), ['55321', 0.6], ['+', 0.7], rightAt('1,20000'), row(4)]]);
    // the second line: an unread number sits between the code and an amount, so the amount is not
    // taken for the code's either
    assert.deepEqual(read(document).map(([lineCode]) => lineCode), ['10100', '10400']);
    assert.deepEqual(t1LineOutcomes(document).held, ['12000']);
    assert.equal(t1LineOutcomes(document).offList, 0);
  });


  // measured: a sum printed in a row's label ("line A minus line B") put seventeen held junk
  // values in front of the reviewer at one commit of this branch
  it('never reads digits after the word "line" as an amount, in the amount’s place or not, and holds nothing for them', () => {
    const sum: Put[] = [['Line', 0.05], ['23600', 0.09], ['minus', 0.14], ['line', 0.19]];
    // the French form's "ligne" names a line the same way
    for (const word of ['line', 'ligne'])
      for (const [printed, x] of [['31258', AMOUNT_RIGHT - CH * 5], ['31258+', 0.6], ['4258', AMOUNT_RIGHT - CH * 4]] as Put[]) {
        const document = documentOf([...PROOF, [...label, code('12000', 0.3), [word, x - 0.04], [printed, x], row(3)], [...sum, ['25700', 0.23], row(4)]]);
        assert.deepEqual(read(document).slice(2), [], `${word} ${printed}`);
        assert.deepEqual(t1LineOutcomes(document).held, [], `${word} ${printed}`);
      }
  });


  // "Check these first" lists held facts: a blank line makes no fact at all, so it is never there
  it('makes no fact, held or not, for a line that is printed and blank', () => {
    const document = documentOf([...PROOF, blank('12000', 3), [...label, code('12100'), ['+', 0.8], row(4)], [...label, code('12200'), ['•5', ROW_X]]]);
    assert.deepEqual(t1LineOutcomes(document).blank, ['12000', '12100', '12200']);
    const { facts } = t1RowFacts(document);
    assert.deepEqual(facts.map((fact) => fact.fieldName), ['t1.line_10100_employment_income', 't1.line_10400_other_employment_income']);
    assert.deepEqual(facts.filter((fact) => fact.holdReason !== null), []);
  });

});

// The team’s bar: a property of the CRA form and of OCR, not of one file. The T1 prints each
// line as "label ..... NNNNN + [box]" (or "=" on a total): OCR glues what sits close to the line
// number onto it, the label's last word or its dot leaders before it, the operator or the box's
// bar after it. Made-up shapes only.
describe('a line number with the form’s print glued to it', () => {
  const plain = (lines: Put[][]) => documentOf(lines);
  it('reads the line when the operator or the box’s bar is glued after its number', () => {
    for (const printed of ['12700+', '12700=', '12700|+', '|12700|=', '12700|']) {
      const document = plain([[...label, code(printed), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(document), [['12700', '4321.09']], printed);
      assert.deepEqual(t1LineOutcomes(document).read, ['12700'], printed);
    }
  });

  it('reads the line when the label’s last word or its dot leaders are glued before its number', () => {
    for (const printed of ['words12700', 'words.......12700', '.........12700+', 'Mots12700=', 'gains.12700']) {
      const document = plain([[['Some', 0.05], code(printed, 0.6), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(document), [['12700', '4321.09']], printed);
    }
  });

  // #873, measured (shapes only): on a line the form subtracts it prints "NNNNN −", and OCR glued
  // the minus onto the number. The line was then no line at all: it ended with no outcome.
  // The amount after it is read and held (the team’s call, 11-14): five digits and a minus can also be
  // a negative amount that happens to equal a line number, so a person looks.
  it('takes the line when the form’s minus is glued after its number: blank when nothing follows, held when an amount does', () => {
    assert.equal(T1_CODES.has('23500'), true);
    for (const printed of ['23500-', '23500–', '23500−', '23500|-', 'words23500-']) {
      // blank, as the real line was: a bullet and two small digits after it, far from the row numbers
      const empty = plain([...PROOF, [['Some', 0.05], code(printed, 0.6), ['•', 0.7], ['12', 0.72], row(3)]]);
      assert.deepEqual(read(empty).slice(2), [], printed);
      assert.deepEqual(t1LineOutcomes(empty).blank, ['23500'], printed);
      assert.deepEqual(t1LineOutcomes(empty).held, [], printed);
      assert.deepEqual(t1RowFacts(empty).facts.slice(2), [], printed);
      // and filled: the amount after it is read, and held with its own reason
      const filled = plain([[['Some', 0.05], code(printed, 0.6), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(filled), [['23500', '4321.09']], printed);
      assert.deepEqual(t1RowFacts(filled).facts.map((fact) => fact.holdReason), [T1_ROW_HOLDS[MINUS_ON_NUMBER]], printed);
      const outcomes = t1LineOutcomes(filled);
      assert.deepEqual([outcomes.read, outcomes.held], [[], ['23500']], printed);
    }
    // measured on the real line: its label ends by naming the line in a sentence, "line NNNNN.",
    // right before the number itself. A named number is no line number of the row.
    for (const word of ['line', 'ligne', 'lines']) {
      const sentence: Put[] = [['Some', 0.05], [word, 0.45], ['23500.', 0.5]];
      const empty = plain([...PROOF, [...sentence, code('23500-', 0.6), ['•', 0.7], ['12', 0.72], row(3)]]);
      assert.deepEqual(t1LineOutcomes(empty).blank, ['23500'], word);
      assert.deepEqual(read(empty).slice(2), [], word);
      const other = plain([...PROOF, [['Some', 0.05], [word, 0.45], ['12000,', 0.5], code('23500-', 0.6), rightAt('4,32109'), row(3)]]);
      // a comma joins named lines: the number after it is named too, so no row
      assert.deepEqual(read(other).slice(2), [], word);
      const filled = plain([...PROOF, [...sentence, code('23500-', 0.6), rightAt('4,32109'), row(3)]]);
      assert.deepEqual(read(filled).slice(2), [['23500', '4321.09']], word);
      assert.equal(t1RowFacts(filled).facts[2].holdReason, T1_ROW_HOLDS[MINUS_ON_NUMBER], word);
    }
    // NEGATIVE: the same line with a plus or nothing glued on is read clean, with no such hold
    for (const printed of ['23500+', '23500']) {
      const usual = plain([[['Some', 0.05], code(printed, 0.6), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(t1RowFacts(usual).facts.map((fact) => fact.holdReason), [null], printed);
      assert.deepEqual(t1LineOutcomes(usual).read, ['23500'], printed);
    }
    assert.equal(/\d/.test(T1_ROW_HOLDS[MINUS_ON_NUMBER]), false);
  });

  // a minus after digits may be a negative amount's: after a code on the same line the digits
  // stand where that code's amount does, so they are never taken for a line of their own
  it('never takes digits with a minus after them for a line when a code is printed before them on the line', () => {
    for (const printed of ['23500-', '23500–', '23500−']) {
      const document = plain([...PROOF, [...label, code('12000', 0.3), [printed, 0.6], row(3)]]);
      assert.deepEqual(read(document).slice(2), [], printed);
      const outcomes = t1LineOutcomes(document);
      assert.deepEqual([outcomes.blank, outcomes.held, outcomes.read], [['12000'], [], ['10100', '10400']], printed);
    }
    // an amount with the form's minus after it is still read for the code before it, and held
    const amount = plain([...PROOF, [...label, code('12000', 0.3), ['31258-', 0.6], row(3)]]);
    assert.deepEqual(read(amount).slice(2), [['12000', '312.58']]);
    assert.equal(t1RowFacts(amount).facts[2].holdReason, `${T1_ROW_HOLDS[PLAIN_DIGITS]} ${T1_ROW_HOLDS[MAY_BE_NEGATIVE]}`);
  });

  // CR-2's N1 on #876: in the amount's place, against the row number, digits and a minus are a
  // negative amount that happens to equal a line number. Taken for a line they would end it blank.
  it('never takes digits with a minus after them for a line when they stand in the amount’s place beside the row number', () => {
    assert.equal(T1_CODES.has('24640'), true);
    for (const printed of ['24640-', '24640–', '24640−']) {
      const placed = plain([...PROOF, [...label, rightAt(printed, ROW_X - 2 * CH), row(3)]]);
      const outcomes = t1LineOutcomes(placed);
      assert.deepEqual([outcomes.blank, outcomes.held, outcomes.read], [[], [], ['10100', '10400']], printed);
      assert.deepEqual(read(placed).slice(2), [], printed);
      // control: the same word in the line numbers' place is the line, and ends blank
      const line = plain([...PROOF, [...label, code(printed), row(3)]]);
      assert.deepEqual(t1LineOutcomes(line).blank, ['24640'], printed);
    }
    // NEGATIVE: a line number with nothing or a plus glued on stays a line there, as before
    for (const printed of ['24640', '24640+']) {
      const placed = plain([...PROOF, [...label, rightAt(printed, ROW_X - 2 * CH), row(3)]]);
      assert.deepEqual(t1LineOutcomes(placed).blank, ['24640'], printed);
    }
  });

  // CR-2's G1 on #876: a number with a minus counts as one printed before, like a plain one
  it('never takes a second number with a minus for a line of its own on one printed line', () => {
    const document = plain([...PROOF, [...label, code('23500-', 0.5), ['24640-', 0.62], row(3)]]);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.blank, outcomes.held, outcomes.read], [['23500'], [], ['10100', '10400']]);
    assert.deepEqual(read(document).slice(2), []);
  });

  it('never takes five digits with a minus after them for a line when they are no line of the list, or named in a sentence', () => {
    assert.equal(T1_CODES.has('55321'), false);
    const offList = plain([[...label, code('55321-', 0.6), rightAt('4,321.09'), row(1)]]);
    assert.deepEqual(read(offList), []);
    assert.equal(t1LineOutcomes(offList).offList, 0);
    for (const word of ['line', 'ligne']) {
      const named = plain([[['Amount', 0.05], ['from', 0.12], [word, 0.5], code('23500-', 0.6), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(named), [], word);
      const outcomes = t1LineOutcomes(named);
      assert.deepEqual([outcomes.read, outcomes.blank, outcomes.held], [[], [], []], word);
    }
    const glued = plain([[['Amount', 0.05], ['from', 0.12], code('line23500-', 0.6), rightAt('4,321.09'), row(1)]]);
    assert.deepEqual(read(glued), []);
  });

  it('never takes a line named in a sentence for a row, glued to "line" or not', () => {
    for (const printed of ['line12700', 'Line12700', 'lines12700+', 'ligne12700']) {
      const document = plain([[['Amount', 0.05], ['from', 0.12], code(printed, 0.6), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(document), [], printed);
      assert.deepEqual(t1LineOutcomes(document).read, [], printed);
    }
  });

  // #818, measured: worksheet lines that name a line of the return in a sentence ("Amount from line
  // NNNNN of your return") with an amount beside them were read as rows, and stored clean
  it('never takes a line named in a sentence for a row when "line" is its own word', () => {
    for (const [word, printed] of [
      ['line', '12700'],
      ['Line', '12700.'],
      ['lines', '12700,'],
      ['ligne', '12700)'],
      ['(line', '12700)'],
    ]) {
      const named: Put[] = [['Amount', 0.05], ['from', 0.12], [word, 0.2], code(printed, 0.26), ['of', 0.32], ['the', 0.35], ['return', 0.39]];
      const document = plain([[...named, rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(document), [], `${word} ${printed}`);
      assert.deepEqual(t1LineOutcomes(document).read, [], `${word} ${printed}`);
      // control: the same line with no "line" word before the number is a row
      const coded = plain([[['Amount', 0.05], ['from', 0.12], code(printed, 0.26), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(coded), [['12700', '4321.09']], `control ${printed}`);
    }
  });

  // #818 (CR-1): the form names several lines in one sentence, "lines A and B" or "lines A, B"; the
  // words "and", "or", "to" (French "et", "ou", "à") or a comma join them, as the second reading has it
  it('never takes the later lines of one sentence for a row when "and" or a comma joins them', () => {
    for (const joined of [
      [
        ['lines', 0.2],
        ['12000', 0.26],
        ['and', 0.32],
      ],
      [
        ['lines', 0.2],
        ['12000,', 0.26],
      ],
      [
        ['ligne', 0.2],
        ['12000', 0.26],
        ['et', 0.32],
      ],
      [
        ['lines', 0.2],
        ['11500,', 0.24],
        ['12000', 0.28],
        ['or', 0.32],
      ],
    ] as Put[][]) {
      const named: Put[] = [
        ['From', 0.05],
        ...joined,
        code('12700', 0.36),
        ['of', 0.42],
        ['the', 0.45],
        ['return', 0.49],
      ];
      const document = plain([[...named, rightAt('4,321.09'), row(1)]]);
      const shape = joined.map(([word]) => word).join(' ');
      assert.deepEqual(read(document), [], shape);
      assert.deepEqual(t1LineOutcomes(document).read, [], shape);
    }
    // control: a word that joins nothing between the two: the later number is a row
    const control: Put[] = [
      ['From', 0.05],
      ['lines', 0.2],
      ['12000', 0.26],
      ['see', 0.32],
      code('12700', 0.36),
    ];
    assert.deepEqual(read(plain([[...control, rightAt('4,321.09'), row(1)]])), [['12700', '4321.09']]);
    // L2, measured: a label that ends naming a line in brackets, "(line A)", then the row's own
    // number: only a comma joins two numbers, never a bracket or a stop
    for (const ended of ['12000)', '12000.']) {
      const bracketed: Put[] = [
        ['Amount', 0.05],
        ['(line', 0.2],
        [ended, 0.26],
        code('12700+', 0.36),
      ];
      assert.deepEqual(read(plain([[...bracketed, rightAt('4,321.09'), row(1)]])), [['12700', '4321.09']], ended);
    }
  });

  it('takes glued print only on a line of the list: other digits stay what they were', () => {
    assert.equal(T1_CODES.has('55321'), false);
    for (const printed of ['55321+', 'words55321', '55321|=']) {
      const document = plain([[...label, code(printed), rightAt('4,321.09'), row(1)]]);
      assert.deepEqual(read(document), [], printed);
    }
  });

  // #873 changed this on purpose. It was "never takes a minus glued after a number", nothing read:
  // that left a line the form subtracts with no outcome at all. The caution it stood for is kept:
  // the amount is held, never clean, and after a code on the same line nothing is taken (above).
  it('takes a minus glued after a number for the form’s operator when no line number is printed before it on its line, and holds the amount', () => {
    const document = plain([[...label, code('12700-'), rightAt('4,321.09'), row(1)]]);
    assert.deepEqual(read(document), [['12700', '4321.09']]);
    assert.equal(t1RowFacts(document).facts[0].holdReason, T1_ROW_HOLDS[MINUS_ON_NUMBER]);
  });
});

describe('several amounts after one line number', () => {
  it('holds the first, and says which it is, when more than one amount follows the number on its line', () => {
    const document = documentOf([[...label, code('12700', 0.4), ['4,321.09', 0.55], ['1,234.50', 0.7], rightAt('5,555.59'), row(1)]]);
    assert.deepEqual(read(document), [['12700', '4321.09']]);
    const [fact] = t1RowFacts(document).facts;
    assert.equal(fact.holdReason, T1_ROW_HOLDS[SEVERAL_AMOUNTS]);
    assert.deepEqual(t1LineOutcomes(document).held, ['12700']);
  });

  it('keeps one amount clean, and two codes each with its own amount clean', () => {
    const one = documentOf([[...label, code('12700'), rightAt('4,321.09'), row(1)]]);
    assert.equal(t1RowFacts(one).facts[0].holdReason, null);
    const two = documentOf([[...label, code('12700', 0.3), ['4,321.09', 0.4], code('12000', 0.6), rightAt('1,234.50'), row(1)]]);
    assert.deepEqual(read(two), [['12700', '4321.09'], ['12000', '1234.50']]);
    assert.deepEqual(t1RowFacts(two).facts.map((fact) => fact.holdReason), [null, null]);
  });
});

// #937 (the product rule): every line a return prints ends as an amount, blank or held. Two ways a line
// ended with nothing stored: a number beside its code that no rule read, and a blank line in a file
// with none of the return's own footers. Every number here is made up.
describe('no line ends with nothing (#937)', () => {
  const FOOTER: Put[] = [['5010-R', 0.05], ['E', 0.11], ['(24)', 0.13]];
  // five plain digits away from the row number: a number is there, and no rule reads it
  const unreadLine = (lineCode: string, number: number): Put[] => [...label, code(lineCode, 0.3), ['31258', 0.6], row(number)];
  const readLine = (lineCode: string, amount: string, number: number): Put[] => [...label, code(lineCode), rightAt(amount), row(number)];
  const ownFacts = (document: DocumentWords, lineCode: string) =>
    t1RowFacts(document).facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${lineCode}`) && !fact.fieldName.includes('.on_'));
  const page = (footed: boolean, ...lines: Put[][]): Put[][] => [...PROOF, ...lines, ...(footed ? [FOOTER] : [])];

  it('stores one held row with no value, on the line’s own number, for a number no rule read', () => {
    for (const footed of [true, false]) {
      const document = documentOf(page(footed, unreadLine('12000', 3)));
      const result = t1RowFacts(document);
      const [fact, ...others] = ownFacts(document, '12000');
      assert.deepEqual(others, [], String(footed));
      assert.deepEqual([fact.extractedValue, fact.holdReason, fact.pageNumber], ['', LINE_NOT_READ_HOLD, 1]);
      // placed on the code's own word and the number printed after it, the row number left out
      assert.ok(Math.abs(fact.boxX - 0.3) < 1e-9 && Math.abs(fact.boxX + fact.boxWidth - (0.6 + 5 * CH)) < 1e-9);
      // so the printed-amounts count sees that number as one to check, not one missed
      const counted = countPrintedAmounts(document, result.facts.map((one) => ({ ...one, valueYear: 2024 })), { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
      const before = countPrintedAmounts(document, result.facts.filter((one) => one.fieldName !== fact.fieldName).map((one) => ({ ...one, valueYear: 2024 })), { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
      assert.deepEqual([before.counts.missed, before.counts.toCheck, before.notes.length], [1, 0, 1], String(footed));
      assert.deepEqual([counted.counts.missed, counted.counts.toCheck, counted.notes.length], [0, 1, 0], String(footed));
      assert.equal(result.heldEmpty, 1);
      // no reading of the line: nothing to compare with the AI's or to add up
      assert.equal(result.lines.some((one) => one.code === '12000'), false);
      assert.deepEqual(t1LineOutcomes(document).held, ['12000']);
    }
  });

  it('adds no row to a line that already has one, clean or held, and none to a blank or absent line', () => {
    const document = documentOf(page(true, readLine('12000', '1,20000', 3), blank('12100', 4)));
    const result = t1RowFacts(document);
    assert.equal(result.heldEmpty, 0);
    assert.deepEqual(result.facts.map((fact) => fact.extractedValue), ['61300.00', '2450.17', '1200.00']);
    // a line held by its own reading keeps that one row
    const several = documentOf(page(true, [...label, code('12000', 0.3), ['1,20000', 0.5], rightAt('3,40000'), row(3)]));
    assert.equal(t1RowFacts(several).heldEmpty, 0);
    assert.equal(ownFacts(several, '12000').length, 1);
  });

  it('gives a line whose own row was dropped for reading like a SIN one held row, with no word of it', () => {
    // 48900 holds a number, not money: what is printed after it is stored as it is, unless it is a SIN
    const document = documentOf(page(true, [...label, code('48900'), [SAMPLE_SIN, 0.8]]));
    const result = t1RowFacts(document);
    assert.equal(result.sinShown, 1);
    assert.deepEqual(ownFacts(document, '48900').map((fact) => [fact.extractedValue, fact.holdReason]), [['', LINE_SIN_HOLD]]);
    assert.equal(result.heldEmpty, 1);
    assert.equal(JSON.stringify(result.facts).includes(SAMPLE_SIN), false);
  });

  it('places every blank line, with the return’s own footers or with none', () => {
    for (const footed of [true, false]) {
      const document = documentOf(page(footed, blank('12000', 3), readLine('12100', '1,20000', 4), blank('12200', 5)));
      const places = t1BlankPlaces(document);
      assert.deepEqual(places.map((place) => [place.code, place.pageNumber]), [['12000', 1], ['12200', 1]], String(footed));
      assert.ok(places.every((place) => Math.abs(place.boxX - CODE_X) < 1e-9 && Math.abs(place.boxWidth - 5 * CH) < 1e-9));
      assert.deepEqual(t1LineOutcomes(document).blank, ['12000', '12200']);
    }
  });

  // a copy on another page never leaves the line without its own row: the return's empty line is
  // held by its own rule, so no second held row is added
  it('adds no second row where the return’s empty line is already held for a copy on another page', () => {
    const worksheet: Put[][] = [[['Income', 0.05], ['worksheet', 0.12]], readLine('12000', '1,20000', 1)];
    const document = documentOf(worksheet, page(true, blank('12000', 3)));
    assert.equal(ownFacts(document, '12000').length, 1);
    assert.equal(t1RowFacts(document).heldEmpty, 0);
  });

  // CR-2 on #942: a blank fact's box is the line number alone. Were it wider, something printed
  // after the number would count as asked about, and the page's note on it would be lost
  it('places a blank on the line number only, whatever is printed after it', () => {
    for (const printed of ['15%', 'n/a', '36']) {
      const document = documentOf(page(true, [...label, code('12000'), rightAt(printed), row(3)]));
      const [place] = t1BlankPlaces(document).filter((one) => one.code === '12000');
      assert.ok(place !== undefined, printed);
      assert.ok(Math.abs(place.boxX - CODE_X) < 1e-9 && Math.abs(place.boxWidth - 5 * CH) < 1e-9, printed);
    }
  });

  it('a blank line printed on a worksheet and on the return is placed once, on the page that answers it', () => {
    const worksheet: Put[][] = [[['Income', 0.05], ['worksheet', 0.12]], blank('12000', 1)];
    const document = documentOf(worksheet, page(true, blank('12000', 3)));
    assert.deepEqual(t1BlankPlaces(document).map((place) => [place.code, place.pageNumber]), [['12000', 2]]);
  });

  // the bar: on a made-up return, each line code the pages print ends with exactly one outcome
  it('ends every printed line code with exactly one of amount, blank or held, footers or none', () => {
    for (const footed of [true, false]) {
      const document = documentOf(
        page(footed, readLine('12000', '1,20000', 3), blank('12100', 4), unreadLine('12200', 5), blank('13000', 6)),
        [[...label, code('14400'), rightAt('2,00000'), row(7)], unreadLine('14500', 8), blank('14600', 9), ...(footed ? [FOOTER] : [])],
      );
      const printed = ['10100', '10400', '12000', '12100', '12200', '13000', '14400', '14500', '14600'];
      const outcomes = t1LineOutcomes(document);
      assert.deepEqual([...outcomes.read, ...outcomes.blank, ...outcomes.held].sort(), printed, String(footed));
      const blankCodes = t1BlankPlaces(document).map((place) => place.code);
      for (const lineCode of printed) {
        const own = ownFacts(document, lineCode);
        const ended = [
          own.length === 1 && own[0].holdReason === null && own[0].extractedValue !== '' ? 'amount' : null,
          own.length === 1 && own[0].holdReason !== null ? 'held' : null,
          own.length === 0 && blankCodes.filter((one) => one === lineCode).length === 1 ? 'blank' : null,
        ].filter((one) => one !== null);
        assert.equal(ended.length, 1, `${lineCode} ${footed}`);
        const expected = outcomes.read.includes(lineCode) ? 'amount' : outcomes.blank.includes(lineCode) ? 'blank' : 'held';
        assert.equal(ended[0], expected, `${lineCode} ${footed}`);
      }
      // a handful of rows, never one a line: two unread numbers, two held rows
      assert.equal(t1RowFacts(document).heldEmpty, 2);
    }
  });
});

// #946: an amount is stored clean only when the rules read the whole printed number. `gap` is in
// the print's own characters; one is a printed space.
describe('a number read whole, or held (#946)', () => {
  const spaced = (printed: string, gap = 1): Put[] => {
    const parts = printed.split(' ');
    let x = AMOUNT_RIGHT - CH * (parts.join('').length + gap * (parts.length - 1));
    return parts.map((part) => {
      const put: Put = [part, x];
      x += CH * ([...part].length + gap);
      return put;
    });
  };
  const FOOTER: Put[] = [['5010-R', 0.05], ['E', 0.11], ['(24)', 0.13]];
  // a return with its row numbers and its footer, and a bare page with neither
  const pages = (printed: Put[]): DocumentWords[] => [
    documentOf([
      [...label, code('10100'), rightAt('61,300.00'), row(1)],
      [...label, code('10400'), rightAt('2,450.17'), row(2)],
      [...label, code('12000'), ...printed, row(3)],
      FOOTER,
    ]),
    documentOf([[...label, code('10100'), rightAt('61,300.00')], [...label, code('12000'), ...printed]]),
  ];
  const stored = (document: DocumentWords) =>
    t1RowFacts(document)
      .facts.filter((fact) => fact.fieldName.includes('12000'))
      .map((fact) => [fact.extractedValue, fact.holdReason]);

  it('reads thousands groups a space apart ending in comma cents as one amount, however many groups', () => {
    for (const [printed, amount] of [['1 200,00', '1200.00'], ['12 345 678,90', '12345678.90'], ['1200,00', '1200.00'], ['200,00', '200.00']]) {
      for (const document of pages(spaced(printed))) assert.deepEqual(stored(document), [[amount, null]], printed);
    }
  });

  it('reads the English shapes as before', () => {
    for (const [printed, amount] of [['1,200.00', '1200.00'], ['1200.00', '1200.00'], ['12,345,678.90', '12345678.90']]) {
      for (const document of pages(spaced(printed))) assert.deepEqual(stored(document), [[amount, null]], printed);
    }
  });

  it('never stores a piece of a longer printed number: the line is held with nothing read', () => {
    const pieces = ['5 3,38', '5 3.38', '7 1,200.00', '1 2 200,00', '53 380,0', '61 300 00', '1,2 00.00', '(1 200,00)', '2 400.00', '1,200.00 2024'];
    for (const printed of pieces) {
      for (const document of pages(spaced(printed))) {
        assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], printed);
        assert.deepEqual(t1LineOutcomes(document).held, ['12000'], printed);
      }
    }
  });

  // PM, 17 Nov (CR-2's P1-2): one rule for a number piece to the amount's left, whatever it reads
  // as: within four of its characters the line is held unless the whole reads as one amount
  it('holds the line for a number piece one to four characters left of the amount, and not one five away', () => {
    const shapes: Array<[printed: string, alone: string]> = [
      ['5 3,38', '3.38'],
      ['5 3.38', '3.38'],
      ['7 1,200.00', '1200.00'],
      ['12) 1,200.00', '1200.00'],
      ['7) 400.00', '400.00'],
    ];
    for (const [printed, alone] of shapes) {
      for (const gap of [1, 2, 3, 4]) {
        for (const document of pages(spaced(printed, gap))) assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], `${printed} at ${gap}`);
      }
      for (const document of pages(spaced(printed, 5))) assert.deepEqual(stored(document), [[alone, null]], `${printed} at 5`);
    }
  });

  // PM, 17 Nov: main left a group amount printed wide blank; its last group is never stored alone
  it('reads groups one space apart whole, and holds them printed wider, at any distance', () => {
    for (const document of pages(spaced('1 200,00', 1))) assert.deepEqual(stored(document), [['1200.00', null]]);
    for (const printed of ['1 200,00', '2 400.00', '-12 345,00', '1 2 200,00', '1 234 567,89']) {
      for (const gap of [2, 3, 4, 5, 7, 9]) {
        for (const document of pages(spaced(printed, gap))) assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], `${printed} at ${gap}`);
      }
    }
    // a far group before groups one space apart: the same
    const far: Put[] = [['1', 0.8], ...spaced('234 567,89')];
    for (const document of pages(far)) assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]]);
  });

  it('reads the amount alone when the far word before it could be no group of it', () => {
    const cases: Array<[printed: string, amount: string]> = [
      // a whole part of four digits, or of one, has no group before it; a bracket is no group
      ['7 1,200.00', '1200.00'],
      ['7 3,38', '3.38'],
      ['7) 200,00', '200.00'],
    ];
    for (const [printed, amount] of cases) {
      for (const document of pages(spaced(printed, 6))) assert.deepEqual(stored(document), [[amount, null]], printed);
    }
    // a number named after the word "line" is no group either
    for (const document of pages([['line', 0.78], ['9', 0.82], ...spaced('200,00')])) assert.deepEqual(stored(document), [['200.00', null]]);
  });

  it('reads a negative French amount with the minus on its first group, sign kept', () => {
    for (const [printed, amount] of [['-2 358,00', '-2358.00'], ['−2 358,00', '-2358.00'], ['-1 234 567,89', '-1234567.89']]) {
      for (const document of pages(spaced(printed))) assert.deepEqual(stored(document).map(([value]) => value), [amount], printed);
    }
  });

  it('joins only groups of the right size, drops the first group’s leading zeros, and boxes every group', () => {
    // a first group of four digits is no thousands group, with two groups or with three
    for (const printed of ['1234 567,00', '1234 567 890,00', '12 34 567,00']) {
      for (const document of pages(spaced(printed))) assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], printed);
    }
    for (const document of pages(spaced('012 345,00'))) assert.deepEqual(stored(document), [['12345.00', null]]);
    for (const document of pages(spaced('0 012 345,00'))) assert.deepEqual(stored(document), [['12345.00', null]]);
    const printed = spaced('1 234 567,89');
    const [document] = pages(printed);
    const fact = t1RowFacts(document).facts.find((one) => one.fieldName.includes('12000'));
    assert.ok(fact !== undefined);
    assert.ok(Math.abs(fact.boxX - printed[0][1]) < 1e-9 && Math.abs(fact.boxX + fact.boxWidth - AMOUNT_RIGHT) < 1e-9);
  });

  it('holds a line whose print set out to be a number and is none the rules read, never calls it blank', () => {
    for (const printed of ['53.3.80', '1/2', '53,38O.00', '53,380.0', '1 200']) {
      for (const document of pages(spaced(printed))) {
        assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], printed);
        assert.deepEqual(t1LineOutcomes(document).blank.includes('12000'), false, printed);
      }
    }
  });

  it('holds five digits off the list in the amount’s place, against the row number, for the line before them', () => {
    const [document] = pages(spaced('53380'));
    assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]]);
    assert.equal(t1LineOutcomes(document).offList, 0);
  });

  it('still calls a line blank beside a rate, a count or a word, and reads an amount with a small number after it', () => {
    for (const printed of ['15%', '12.5%', '$2,000', '36', '0', 'n/a']) {
      for (const document of pages(spaced(printed))) {
        assert.deepEqual(stored(document), [], printed);
        assert.equal(t1LineOutcomes(document).blank.includes('12000'), true, printed);
      }
    }
    for (const document of pages(spaced('1,200.00 36'))) assert.deepEqual(stored(document), [['1200.00', null]]);
  });

  it('never takes a line named beside the amount for a piece of it, nor digits after the word "line" for a number', () => {
    // a line subtracted in a sum, and a small number named after "line": the amount is whole
    for (const printed of [spaced('-23600 1,200.00'), [['line', 0.84] as Put, ...spaced('9 1,200.00')]]) {
      for (const document of pages(printed)) assert.deepEqual(stored(document), [['1200.00', null]], printed.map(([text]) => text).join(' '));
    }
    // digits a space apart, or joined by a mark, right after "line": a line named, the row is blank
    for (const printed of [[['from', 0.8] as Put, ['line', 0.84] as Put, ...spaced('12 345')], [['line', 0.84] as Put, ...spaced('1/2')]]) {
      for (const document of pages(printed)) {
        assert.deepEqual(stored(document), [], printed.map(([text]) => text).join(' '));
        assert.equal(t1LineOutcomes(document).blank.includes('12000'), true);
      }
    }
  });

  it('holds five digits off the list for the line before them only against the row number: mid-line they are a line off the list', () => {
    const [document] = pages([['53380', 0.8]]);
    assert.deepEqual(stored(document), []);
    assert.deepEqual([t1LineOutcomes(document).blank.includes('12000'), t1LineOutcomes(document).offList], [true, 1]);
  });

  // #951 (PM, 17 Nov): a minus or a bracket as its own word beside the amount. The amount is kept
  // as read, sign not flipped, and held: a negative amount or the form's own subtract mark
  describe('a minus or a bracket printed as its own word beside the amount (#951)', () => {
    const MAY = T1_ROW_HOLDS[MAY_BE_NEGATIVE];

    it('reads a minus glued to the amount as negative, clean, as before', () => {
      for (const document of pages(spaced('-1,200.00'))) assert.deepEqual(stored(document), [['-1200.00', null]]);
    });

    // PM, 17 Nov, from the count on real returns: the mark counts within four characters only
    const NEAR = [1, 4];
    const FAR = [5, 12];
    const before = (mark: string, amount: Put[], gap: number): Put[] => [[mark, amount[0][1] - CH * ([...mark].length + gap)], ...amount];
    const after = (mark: string, gap: number): Put[] => [rightAt('1,200.00', AMOUNT_RIGHT - CH * ([...mark].length + gap)), rightAt(mark)];

    it('keeps the amount positive and held when the minus, dash or hyphen is its own word before it, one to four characters away', () => {
      for (const printed of ['- 1,200.00', '− 1,200.00', '– 1,200.00', '- 1 200,00']) {
        const amount = printed.endsWith(',00') ? spaced('1 200,00') : spaced('1,200.00');
        for (const gap of NEAR) {
          for (const document of pages(before(printed[0], amount, gap))) assert.deepEqual(stored(document), [['1200.00', MAY]], `${printed} at ${gap}`);
        }
      }
    });

    it('leaves the amount as it was when that mark stands five characters away or more', () => {
      for (const mark of ['-', '−', '–', '(']) {
        for (const gap of FAR) {
          for (const document of pages(before(mark, spaced('1,200.00'), gap))) assert.deepEqual(stored(document), [['1200.00', null]], `${mark} at ${gap}`);
        }
      }
      for (const mark of ['-', ')']) {
        // the bare page only: on the other the mark would stand on the row number
        const [, bare] = pages(after(mark, 5));
        assert.deepEqual(stored(bare), [['1200.00', null]], mark);
      }
    });

    it('holds it the same with the minus as its own word after the amount, one to four characters away', () => {
      for (const mark of ['-', '−', '–']) {
        for (const gap of NEAR) {
          for (const document of pages(after(mark, gap))) assert.deepEqual(stored(document), [['1200.00', MAY]], `${mark} at ${gap}`);
        }
      }
    });

    // CR-1's Note A on #954: marks a page reader may give for a minus, each its own word
    for (const [name, mark] of [['a long dash', '\u2014'], ['the hyphen that is not the keyboard’s', '\u2010'], ['the hyphen that does not break', '\u2011'], ['two hyphens', '--'], ['a bracket and a minus', '(-']]) {
      it(`holds it for ${name} as one word before the amount`, () => {
        for (const gap of NEAR) {
          for (const document of pages(before(mark, spaced('1,200.00'), gap))) assert.deepEqual(stored(document), [['1200.00', MAY]], `at ${gap}`);
        }
      });
    }
    for (const [name, mark] of [['a long dash', '\u2014'], ['two hyphens', '--'], ['a minus and a bracket', '-)']]) {
      it(`holds it for ${name} as one word after the amount`, () => {
        for (const document of pages(after(mark, 1))) assert.deepEqual(stored(document), [['1200.00', MAY]]);
      });
    }

    // the line's number, the mark `markGap` characters after it, the amount `gap` after the mark
    const CODE_WIDTH = 5 * CH;
    const atCode = (mark: string, markGap: number, gap: number) => {
      const amount = spaced('1,200.00');
      const markX = amount[0][1] - CH * (1 + gap);
      const line: Put[] = [...label, code('12000', markX - markGap * CH - CODE_WIDTH), [mark, markX], ...amount];
      return documentOf([[...label, code('10100'), rightAt('61,300.00')], line]);
    };
    const AGAINST = 0.4;
    const MARKS = ['-', '−', '–', '('];

    // the shape on the real returns' count: the mark against the number, about twelve from the amount
    it('never counts a mark against the line’s own number and farther than four characters from the amount: the form’s subtract sign', () => {
      for (const mark of MARKS) {
        for (const gap of FAR) {
          const document = atCode(mark, AGAINST, gap);
          assert.deepEqual(stored(document), [['1200.00', null]], `${mark} at ${gap}`);
          const { againstCode, held, heldAtCode, far } = t1OwnWordSigns(document);
          assert.deepEqual({ againstCode, held, heldAtCode, far }, { againstCode: 1, held: 0, heldAtCode: 0, far: 0 });
        }
      }
    });

    // #960 (PM, 17 Nov): the two rules disagree on a tight line, and a real negative may not end clean
    it('holds the amount when the mark is against the line’s number and also within four characters of the amount', () => {
      for (const mark of MARKS) {
        for (const markGap of [AGAINST, 1]) {
          for (const gap of NEAR) {
            const document = atCode(mark, markGap, gap);
            assert.deepEqual(stored(document), [['1200.00', MAY]], `${mark}, ${markGap} after the number, ${gap} before the amount`);
            const { againstCode, held, heldAtCode, far } = t1OwnWordSigns(document);
            assert.deepEqual({ againstCode, held, heldAtCode, far }, { againstCode: 0, held: 1, heldAtCode: 1, far: 0 });
          }
        }
      }
    });

    // CR-1's Note B on #954: a minus before the next line's number on the same line is that line's
    it('leaves the first amount of a two-number line clean when a minus stands far from it, against the next number', () => {
      const NEXT_CODE_X = 0.5;
      const FIRST_RIGHT = 0.4;
      const line = (minusX: number): Put[] => [['Some', 0.05], code('12000', 0.2), rightAt('1,200.00', FIRST_RIGHT), ['-', minusX], code('12100', NEXT_CODE_X), rightAt('300.00')];
      const firstOf = (document: DocumentWords) => t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes('12000')).map((fact) => [fact.extractedValue, fact.holdReason]);
      assert.deepEqual(firstOf(documentOf([line(NEXT_CODE_X - 2 * CH)])), [['1200.00', null]]);
      // within four characters of the first amount it is held
      assert.deepEqual(firstOf(documentOf([line(FIRST_RIGHT + 2 * CH)])), [['1200.00', MAY]]);
    });

    it('holds it with brackets as their own words around it, or one bracket on either side', () => {
      const amount = rightAt('1,200.00', AMOUNT_RIGHT - 2 * CH);
      const open: Put = ['(', amount[1] - 2 * CH];
      const close = rightAt(')');
      for (const printed of [[open, amount, close], [open, amount], [amount, close]]) {
        for (const document of pages(printed)) assert.deepEqual(stored(document), [['1200.00', MAY]], printed.map(([text]) => text).join(' '));
      }
    });

    it('still holds brackets or a minus glued after the amount with nothing stored, as before', () => {
      for (const printed of ['(1,200.00)', '1,200.00-']) {
        for (const document of pages(spaced(printed))) assert.deepEqual(stored(document), [['', LINE_NOT_READ_HOLD]], printed);
      }
    });

    it('leaves an amount clean beside any other word or mark', () => {
      for (const printed of ['x 1,200.00', '= 1,200.00', '+ 1,200.00', '$ 1,200.00', '[ 1,200.00', '----- 1,200.00', '1,200.00 36', '1,200.00 CR', '1,200.00 ]']) {
        for (const document of pages(spaced(printed))) assert.deepEqual(stored(document), [['1200.00', null]], printed);
      }
    });

    it('counts them for a document, counts only', () => {
      const [document] = pages(spaced('- 1,200.00'));
      assert.deepEqual(t1OwnWordSigns(document), { amounts: 3, held: 1, minusBefore: 1, minusAfter: 0, bracketBefore: 0, bracketAfter: 0, far: 0, againstCode: 0, heldAtCode: 0 });
      const [far] = pages(before('(', spaced('1,200.00'), 5));
      assert.deepEqual(t1OwnWordSigns(far), { amounts: 3, held: 0, minusBefore: 0, minusAfter: 0, bracketBefore: 0, bracketAfter: 0, far: 1, againstCode: 0, heldAtCode: 0 });
    });
  });

  it('adds no hold where a line named in a sentence ends the line before it', () => {
    const printed: Put[] = [['minus', 0.8], ['line', 0.84], ...spaced('23600 1,200.00')];
    for (const document of pages(printed)) assert.deepEqual(stored(document), []);
  });
});
