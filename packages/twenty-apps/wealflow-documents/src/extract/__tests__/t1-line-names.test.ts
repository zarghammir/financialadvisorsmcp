import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { documentWords } from '../document-words.ts';
import { T1_CODES, T1_LINE_NAMES } from '../line-codes.ts';
import { t1OfficialName } from '../t1-line-book.ts';
import { placeName, t1LineNames } from '../t1-line-names.ts';
import { t1RowFacts } from '../t1-rows.ts';
import { flowLine, type PlacedLine, placedPage } from './synthetic-t2.ts';

// #1085: Review's name for a T1 line is the page's own words. Made-up pages, no real return.

const CODE_X = 0.55;
const AMOUNT_X = 0.62;
const row = (label: string, code: string, amount = '', after = ''): PlacedLine => [
  ...(label === '' ? [] : flowLine(label)),
  [CODE_X, code],
  ...(after === '' ? [] : flowLine(after, CODE_X + 0.04)),
  ...(amount === '' ? [] : ([[AMOUNT_X + (after === '' ? 0 : 0.2), amount]] as PlacedLine)),
];

const namesOn = (pages: PageWordsFile[]) => {
  const document = documentWords(pages);
  assert.ok(document !== undefined);
  return t1LineNames(document);
};
// a heading with a number in it: rule 3 never reads it into the label of a bare row below it
const HEADING = 'Part 2 worksheet';
// a fact on the page's line `lineNumber` (1 on), as every reader places it: on its amount
const on = (fieldName: string, pageNumber: number, lineNumber: number) => ({ fieldName, pageNumber, boxY: 0.03 * lineNumber, boxHeight: 0.012 });

// a code the line book has no name for, and one the list doesn't know
const OFF_LIST = ['98765', '97531', '96420'].find((code) => !T1_CODES.has(code) && t1OfficialName(code) === undefined) ?? '';

describe('T1 line names: the page’s own words (#1085)', () => {
  it('a line is named by the words its page prints beside its number, never the book’s when they differ', () => {
    const names = namesOn([placedPage(1, [HEADING, row('Adjusted federal tax', '41700', '1,234.00')])]);
    assert.notEqual(t1OfficialName('41700'), 'Adjusted federal tax');
    assert.equal(names(on('t1.line_41700_minimum_tax', 1, 2)), 'Adjusted federal tax');
    // control: a line printed with no words before its number takes the book's name
    const bare = namesOn([placedPage(1, [HEADING, row('', '41700', '1,234.00')])]);
    assert.equal(bare(on('t1.line_41700_minimum_tax', 1, 2)), t1OfficialName('41700'));
  });

  it('of two prints of one code on a page, the name is the one on the fact’s own line', () => {
    const names = namesOn([placedPage(1, ['Summary', row('Minimum tax carryover', '41700', '10.00'), 'Notes', row('Adjusted federal tax', '41700', '20.00')])]);
    assert.equal(names(on('t1.line_41700_minimum_tax', 1, 2)), 'Minimum tax carryover');
    assert.equal(names(on('t1.line_41700_minimum_tax', 1, 4)), 'Adjusted federal tax');
    // control: a fact placed on no line of it takes the page's first print, never a sentence's
    const sentence = namesOn([placedPage(1, ['Enter the amount from line 41700 below', row('Adjusted federal tax', '41700', '20.00')])]);
    assert.equal(sentence({ fieldName: 't1.line_41700_minimum_tax', pageNumber: 1, boxY: 0, boxHeight: 1 }), 'Adjusted federal tax');
  });

  it('words that could show a SIN are never a name: the book’s name stands in', () => {
    // rule 3 stops a label at a word with 0-9 in it, so the guard is for digits of other scripts:
    // the SIN rule's own sample, and a nine-digit run made from it that fails the check digit
    const nine = `${SAMPLE_SIN.slice(0, 8)}${(Number(SAMPLE_SIN[8]) + 1) % 10}`;
    const wide = (digits: string) => [...digits].map((digit) => String.fromCodePoint(0xff10 + Number(digit))).join('');
    for (const shown of [wide(SAMPLE_SIN), wide(nine)]) {
      const names = namesOn([placedPage(1, [HEADING, row(`Payer ${shown}x interest`, '12100', '5.00')])]);
      const name = names(on('t1.line_12100_interest_and_other_investment_income', 1, 2));
      assert.equal(name, t1OfficialName('12100'), shown === wide(SAMPLE_SIN) ? 'sample' : 'nine digits');
      assert.doesNotMatch(name ?? '', /\p{Nd}/u);
    }
    // 0-9 digits never reach a name: the label starts after them, and words cut short there ("interest")
    // are the end of a sentence, so the book's name stands in (12-06)
    const plain = namesOn([placedPage(1, [HEADING, row(`Payer ${SAMPLE_SIN} interest`, '12100', '5.00')])]);
    assert.equal(plain(on('t1.line_12100_interest_and_other_investment_income', 1, 2)), t1OfficialName('12100'));
    // control: the same row with no digits in its words keeps them
    const clean = namesOn([placedPage(1, [HEADING, row('Payer interest', '12100', '5.00')])]);
    assert.equal(clean(on('t1.line_12100_interest_and_other_investment_income', 1, 2)), 'Payer interest');
  });

  it('a code the book doesn’t name takes the line’s other words, then its place on the page', () => {
    assert.notEqual(OFF_LIST, '');
    const field = `t1.line_${OFF_LIST}`;
    // its words after the number, digits left out
    const after = namesOn([placedPage(1, [HEADING, row('', OFF_LIST, '12.00', 'Made up wording')])]);
    assert.equal(after(on(field, 1, 2)), 'Made up wording');
    // control: words before the number are its label, first
    const before = namesOn([placedPage(1, [HEADING, row('Made up label', OFF_LIST, '12.00', 'Made up wording')])]);
    assert.equal(before(on(field, 1, 2)), 'Made up label');
    // nothing but numbers on its line: its place
    const bare = namesOn([placedPage(1, [HEADING, row('', OFF_LIST, '12.00')])]);
    assert.equal(bare(on(field, 1, 2)), placeName(1, 2));
    assert.equal(bare(on(field, 1, 2)), 'Row on page 1, line 2');
    // a page that doesn't print the code: the page alone; a listed code there takes the book's
    const elsewhere = namesOn([placedPage(1, [HEADING, row('Total income', '15000', '1.00')])]);
    assert.equal(elsewhere(on(field, 1, 2)), 'Row on page 1');
    assert.equal(elsewhere(on('t1.line_41700_minimum_tax', 1, 2)), t1OfficialName('41700'));
  });

  it('a copy kept from another page says which page it is from', () => {
    const names = namesOn([placedPage(1, [HEADING, row('Adjusted federal tax', '41700', '1,234.00')])]);
    assert.equal(names(on('t1.line_41700_minimum_tax.on_worksheet', 1, 2)), 'Adjusted federal tax (on a worksheet)');
    assert.equal(names(on('t1.line_41700_minimum_tax.on_t691', 1, 2)), 'Adjusted federal tax (on T691)');
  });

  it('a fact that is no line gets no line name', () => {
    const names = namesOn([placedPage(1, [HEADING, row('Adjusted federal tax', '41700', '1,234.00')])]);
    for (const fieldName of ['t1.tax_year', 't1.amounts_not_read', 't1.field_line_41700_p1_x', 'noa.line_41700', 't1.slip_t5.box_13']) {
      assert.equal(names(on(fieldName, 1, 2)), undefined, fieldName);
    }
  });

  it('every row the rules store is named in words, never a stored name', () => {
    const pages = [
      placedPage(1, [
        '2025 Income Tax and Benefit Return',
        row('Total income', '15000', '53,380.00'),
        row('Adjusted federal tax', '41700', '1,234.00'),
        row('', '42000', '6,705.00'),
        row('', OFF_LIST, '12.00', 'Made up wording'),
      ]),
    ];
    const document = documentWords(pages);
    assert.ok(document !== undefined);
    const names = t1LineNames(document);
    const facts = t1RowFacts(document).facts.filter((fact) => fact.fieldName.startsWith('t1.line_'));
    assert.ok(facts.length >= 4);
    const shown = new Map(facts.map((fact) => [fact.fieldName.slice(8, 13), names(fact)]));
    assert.deepEqual(Object.fromEntries(shown), {
      15000: 'Total income',
      41700: 'Adjusted federal tax',
      42000: t1OfficialName('42000'),
      [OFF_LIST]: 'Made up wording',
    });
    for (const name of shown.values()) assert.doesNotMatch(name ?? '', /_|^$/);
  });
});

// 12-06: a row cut at a number leaves its last words beside the line's number ("years of age"). Made-up pages.
describe('T1 line names: words that start mid-sentence are no name (12-06)', () => {
  const nameOf = (line: PlacedLine, code: string) => namesOn([placedPage(1, [HEADING, line])])(on(`t1.line_${code}_x`, 1, 2));

  it('lower-case words beside the number give the book’s name', () => {
    assert.ok(t1OfficialName('33099') !== undefined);
    assert.equal(nameOf(row('years of age', '33099', '5.00'), '33099'), t1OfficialName('33099'));
  });

  it('with no book name, the line list’s name', () => {
    assert.equal(t1OfficialName('32700'), undefined);
    assert.ok(T1_LINE_NAMES.get('32700') !== undefined);
    assert.equal(nameOf(row('of your return', '32700', '5.00'), '32700'), T1_LINE_NAMES.get('32700'));
  });

  it('a list name that is only a place ("Part 1") keeps the printed words', () => {
    assert.equal(t1OfficialName('50374'), undefined);
    assert.match(T1_LINE_NAMES.get('50374') ?? '', /^Part \d/);
    assert.equal(nameOf(row('slips', '50374', '5.00'), '50374'), 'slips');
  });

  it('control: words that start with a capital stay the name', () => {
    assert.equal(nameOf(row('Payer interest', '12100', '5.00'), '12100'), 'Payer interest');
  });

  it('a word glued to the number ("tax41700=") ends the printed name', () => {
    const glued: PlacedLine = [...flowLine('Adjusted federal'), [CODE_X, 'tax41700='], [AMOUNT_X, '1,234.00']];
    assert.equal(nameOf(glued, '41700'), 'Adjusted federal tax');
    // control: a glued word alone is no name: the book's stands in
    assert.equal(nameOf([[CODE_X, 'tax41700='], [AMOUNT_X, '1,234.00']], '41700'), t1OfficialName('41700'));
  });
});
