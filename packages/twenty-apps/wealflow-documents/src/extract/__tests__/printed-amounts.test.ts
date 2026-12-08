import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CENTS_MISSING_HOLD } from '../check-facts.ts';
import { type DocumentWords, documentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { NOA_ROW_BOOK } from '../noa-rows.ts';
import { AMOUNTS_NOT_READ, amountsNotReadHold, type CountedFact, countPrintedAmounts } from '../printed-amounts.ts';
import { flowLine, type PlacedLine, placedPage } from './synthetic-t2.ts';

// #843: synthetic pages only; every amount is made up
const pagesOf = (...pages: ReadonlyArray<ReadonlyArray<PlacedLine | string>>): DocumentWords => {
  const document = documentWords(pages.map((lines, index) => placedPage(index + 1, lines)));
  assert.ok(document !== undefined);
  return document;
};

// a value cited on the printed words `texts`, in a row, on its page
const factOn = (document: DocumentWords, pageNumber: number, texts: readonly string[], extractedValue: string, extra: Partial<CountedFact> = {}): CountedFact => {
  const words = document.words.filter((word) => word.pageNumber === pageNumber);
  const start = words.findIndex((_, index) => texts.every((text, offset) => words[index + offset]?.text === text));
  assert.ok(start >= 0, texts.join(' '));
  const cited = words.slice(start, start + texts.length);
  const left = Math.min(...cited.map((word) => word.boxX));
  const top = Math.min(...cited.map((word) => word.boxY));
  return {
    fieldName: 't1.line_10100',
    extractedValue,
    pageNumber,
    boxX: left,
    boxY: top,
    boxWidth: Math.max(...cited.map((word) => word.boxX + word.boxWidth)) - left,
    boxHeight: Math.max(...cited.map((word) => word.boxY + word.boxHeight)) - top,
    holdReason: null,
    valueYear: 2024,
    ...extra,
  };
};

const count = (document: DocumentWords, facts: readonly CountedFact[] = [], ownYear: number | null = 2024) =>
  countPrintedAmounts(document, facts, { codes: T1_CODES, ownYear, fieldPrefix: 't1' }).counts;

// pads a page so the lines under test are neither its first nor its last (a lone number there is a page number)
const padded = (...lines: ReadonlyArray<PlacedLine | string>) => ['Protected B when completed', ...lines, 'See the guide'];

describe('every printed amount accounted for (#843)', () => {
  it('a value read is read, a line code is no amount, and an amount nothing read is missed', () => {
    assert.ok(T1_CODES.has('10100') && T1_CODES.has('12100'));
    const document = pagesOf(padded('Step 1 Identification', 'Employment income 10100 52,000.00', 'Interest income 12100 1,250.00'));
    const counted = count(document, [factOn(document, 1, ['52,000.00'], '52000.00')]);
    assert.equal(counted.read, 1);
    assert.equal(counted.missed, 1);
    assert.equal(counted.notValues.lineCode, 2);
    assert.equal(counted.notValues.labelNumber, 1);
    assert.equal(counted.printed, 5);
    assert.deepEqual(counted.missedOnPages, { 1: 1 });
  });

  it('whole dollars: read against a whole-dollar value, and counted when nothing read them', () => {
    const document = pagesOf(padded('Total income 15000 52,000', 'Refund 48400 500', 'Balance owing 48500 2,500'));
    const counted = count(document, [factOn(document, 1, ['52,000'], '52000')]);
    assert.deepEqual([counted.read, counted.missed, counted.notValues.lineCode], [1, 2, 3]);
  });

  it('a two-column row: the column nothing read is missed; one filed under last year is another year', () => {
    const document = pagesOf(padded('Employment income 10100 52,000.00 51,000.00'));
    const first = factOn(document, 1, ['52,000.00'], '52000.00');
    assert.deepEqual([count(document, [first]).read, count(document, [first]).missed], [1, 1]);
    const both = count(document, [first, factOn(document, 1, ['51,000.00'], '51000.00', { valueYear: 2023 })]);
    assert.deepEqual([both.read, both.otherYear, both.missed], [1, 1, 0]);
    // with no year for the document, nothing is another year
    assert.equal(count(document, [first, factOn(document, 1, ['51,000.00'], '51000.00', { valueYear: 2023 })], null).otherYear, 0);
  });

  it('a held value, or a held note on its row, is for you to check; a note over the whole page covers nothing', () => {
    const document = pagesOf(padded('Employment income 10100 52,000.00 51,000.00', 'Interest income 12100 1,250.00'));
    const held = count(document, [factOn(document, 1, ['52,000.00'], '52000.00', { holdReason: 'Check it.' })]);
    assert.deepEqual([held.toCheck, held.missed], [1, 2]);
    const rowNote = factOn(document, 1, ['Employment', 'income', '10100', '52,000.00', '51,000.00'], '', { holdReason: 'Check this row.' });
    assert.deepEqual([count(document, [rowNote]).toCheck, count(document, [rowNote]).missed], [2, 1]);
    const pageNote = factOn(document, 1, document.words.map((word) => word.text), '', { holdReason: 'Check the page.' });
    assert.deepEqual([count(document, [pageNote]).toCheck, count(document, [pageNote]).missed], [0, 3]);
  });

  it('a "DR" or "CR" after an amount is part of it, never an amount of its own', () => {
    // a "DR" after the amount is no label word: the amount stays where the form prints its answers
    const document = pagesOf(padded('Balance owing 48500 1,234.56 DR', 'Refund 48400 1,234.56DR', 'Credit 48400 99.10 CR'));
    const none = count(document);
    assert.deepEqual([none.printed, none.missed, none.notValues.lineCode], [6, 3, 3]);
    const read = count(document, [
      factOn(document, 1, ['1,234.56', 'DR'], '-1234.56'),
      factOn(document, 1, ['1,234.56DR'], '-1234.56'),
      factOn(document, 1, ['99.10', 'CR'], '99.10'),
    ]);
    assert.deepEqual([read.read, read.missed], [3, 0]);
  });

  it('cents in their own box, or thousands a space apart, are one amount when the words sit close', () => {
    const boxed: PlacedLine = [
      [0.05, 'Interest'],
      [0.3, '12100'],
      [0.5, '52000'],
      [0.535, '00'],
    ];
    const spaced: PlacedLine = [
      [0.05, 'Total'],
      [0.3, '15000'],
      [0.5, '52'],
      [0.515, '000,00'],
    ];
    const document = pagesOf(padded(boxed, spaced));
    const counted = count(document, [factOn(document, 1, ['52000', '00'], '52000.00')]);
    assert.deepEqual([counted.printed, counted.read, counted.missed, counted.notValues.lineCode], [4, 1, 1, 2]);
    // with nothing read, the close cents box is still one missed amount, never two
    const unread = count(pagesOf(padded(boxed)));
    assert.deepEqual([unread.printed, unread.missed], [2, 1]);
    // apart, they are two numbers, both counted: none is left out
    const apart = count(pagesOf(padded('Total 15000 52000 00')));
    assert.deepEqual([apart.printed, apart.missed], [3, 2]);
  });

  it('row numbers: glued after the cents the value still reads; at the line ends in a run rising by one they are row numbers', () => {
    const glued = pagesOf(padded('Wages 52,000.0012'));
    assert.equal(count(glued, [factOn(glued, 1, ['52,000.0012'], '52000.00')]).read, 1);
    const document = pagesOf(padded('Wages 1,000.00 12', 'Tips 2,000.00 13', 'Other 3,000.00 14'));
    const facts = ['1,000.00', '2,000.00', '3,000.00'].map((text) => factOn(document, 1, [text], text.replace(',', '')));
    const counted = count(document, facts);
    assert.deepEqual([counted.read, counted.notValues.rowNumber, counted.missed], [3, 3, 0]);
  });

  it('a small whole-dollar amount at a line end with no rising run is no row number, and two in a row are no run', () => {
    assert.equal(count(pagesOf(padded('Dependants', 'Number of children 43700 2', 'Total'))).missed, 1);
    const two = count(pagesOf(padded('Gift 12000 5', 'Gift 12000 6')));
    assert.deepEqual([two.missed, two.notValues.rowNumber], [2, 0]);
  });

  // #873: the shapes of the team’s two returns, with made-up words. The form prints its row
  // numbers in one column at the right; three rows in a run, then one alone where rows were left out.
  const numbered = (text: string, rowNumber: string, x = 0.9): PlacedLine => [...flowLine(text), [x, rowNumber]];
  const RUN = [numbered('Wages 10100', '12'), numbered('Tips 10400', '13'), numbered('Other 10120', '14')];

  it('a small bare number in the page’s row-number column is a row number, though the rising run is broken', () => {
    const counted = count(pagesOf(padded(...RUN, numbered('Carry 20800', '31'), numbered('Line31285', '58'), numbered('Net 23600 =', '77'), numbered('Home 31270', '131'))));
    assert.deepEqual([counted.notValues.rowNumber, counted.missed], [7, 0]);
    // between two runs, more than the row number above it and less than the one below
    const LATER = [numbered('Rent 12600', '41'), numbered('Farm 14100', '42'), numbered('Fish 14300', '43')];
    assert.deepEqual(count(pagesOf(padded(...RUN, numbered('Carry 20800', '20'), ...LATER))).notValues.rowNumber, 7);
    // one digit and three: they start at the column's left edge and end two characters apart
    const single = [numbered('Wages 10100', '7'), numbered('Tips 10400', '8'), numbered('Other 10120', '9')];
    assert.equal(count(pagesOf(padded(...single, numbered('Home 31270', '131')))).notValues.rowNumber, 4);
  });

  it('outside that column, on another page, or with cents or grouped digits, it is no row number', () => {
    const outside = count(pagesOf(padded(...RUN, numbered('Carry 20800', '31', 0.6))));
    assert.deepEqual([outside.notValues.rowNumber, outside.missed], [3, 1]);
    const otherPage = count(pagesOf(padded(...RUN), padded(numbered('Carry 20800', '31'))));
    assert.deepEqual([otherPage.notValues.rowNumber, otherPage.missed], [3, 1]);
    // in the column but out of its order: less than the row number above it, or more than the one below
    const LATER = [numbered('Rent 12600', '41'), numbered('Farm 14100', '42'), numbered('Fish 14300', '43')];
    for (const lines of [
      [...RUN, numbered('Carry 20800', '5')],
      [...RUN, numbered('Carry 20800', '50'), ...LATER],
      [numbered('Carry 20800', '50'), ...RUN],
    ]) {
      const unordered = count(pagesOf(padded(...lines)));
      assert.deepEqual([unordered.notValues.rowNumber, unordered.missed], [lines.length - 1, 1]);
    }
    // in the column but not at its line's end: a word is printed after it
    const midLine = count(pagesOf(padded(...RUN, [...numbered('Carry 20800', '31'), [0.95, 'units']])));
    assert.equal(midLine.notValues.rowNumber, 3);
    const amounts = count(pagesOf(padded(...RUN, numbered('Carry 20800', '31.00'), numbered('Gift 34900', '1,031'))));
    assert.deepEqual([amounts.notValues.rowNumber, amounts.missed], [3, 2]);
  });

  it('a wrapped label: its number after "box" is a label, and the amount on the next line still reads', () => {
    const document = pagesOf(padded('Employment income from box 14 of all', 'T4 slips 10100 52,000.00'));
    const counted = count(document, [factOn(document, 1, ['52,000.00'], '52000.00')]);
    assert.deepEqual([counted.read, counted.notValues.labelNumber, counted.notValues.lineCode, counted.missed], [1, 1, 1, 0]);
  });

  it('dates: digit boxes, a dotted date, a day and year beside a month; a dashed date is no number at all', () => {
    const counted = count(pagesOf(padded('Date of birth 1 9 8 0 0 5 1 7', 'Signed 17 March 2024', 'Printed 1980.05.17', 'Filed 2024-05-17')));
    assert.deepEqual([counted.notValues.date, counted.printed], [4, 4]);
    // eight digits that are no real date are no date: each is counted
    const codes = count(pagesOf(padded('Codes 1 2 3 4 5 6 7 8', 'Boxes 1 9 8 0 1 3 1 7')));
    assert.deepEqual([codes.notValues.date, codes.missed + codes.formText], [0, 16]);
    // "may" is a word of the instructions, never a month
    assert.equal(count(pagesOf(padded('Amounts over 25 may be reduced'))).formText, 1);
  });

  // CR-2's N1 on #1036: a day-sized number beside "May" in the column of amounts is an amount's
  // place: one nothing read stays missed, never a date
  it('counts an unread day-sized number beside a month in the column of amounts as missed, not a date', () => {
    const RIGHT = 0.8;
    const atRight = (label: string, amount: string): PlacedLine => [...flowLine(label), [RIGHT - 0.006 * [...amount].length, amount]];
    assert.ok(T1_CODES.has('13000'));
    const column = [atRight('Employment income 10100', '52,000.00'), atRight('Interest income 12100', '1,250.00')];
    const document = pagesOf(padded(...column, atRight('Other income 13000 May', '15')));
    const counted = count(document, [factOn(document, 1, ['52,000.00'], '52000.00'), factOn(document, 1, ['1,250.00'], '1250.00')]);
    assert.deepEqual([counted.read, counted.missed, counted.notValues.date], [2, 1, 0]);
    // the same words in the text, away from the column, are still a date
    assert.equal(count(pagesOf(padded(...column, 'Other income 13000 May 15 see the guide'))).notValues.date, 1);
    // a held value of its digits whose box it sits in: to check, never a date
    const text = pagesOf(padded('Other income 13000 May 15 see the guide'));
    const held = count(text, [factOn(text, 1, ['15'], '15.00', { holdReason: 'Check it.' })]);
    assert.deepEqual([held.toCheck, held.notValues.date], [1, 0]);
    // a CR or DR after it, read or not: an amount's side, never a date's
    for (const line of ['Refund May 25 CR', 'Balance May 25DR']) assert.equal(count(pagesOf(padded(line))).notValues.date, 0, line);
  });

  // CR-2 on #1036: a held note without a value takes a number beside a month from the date rule only
  // when it is a row's note, at most two printed lines, as the counter's row-note match is
  const MARCH_LINES = ['Other text here', 'You paid this on March 14', 'More text here'];
  const noteOn = (document: DocumentWords, texts: readonly string[], lastTexts: readonly string[] = texts): CountedFact => {
    const first = factOn(document, 1, texts, '', { holdReason: 'Check this row.' });
    const last = factOn(document, 1, lastTexts, '', { holdReason: 'Check this row.' });
    return { ...first, boxWidth: Math.max(first.boxX + first.boxWidth, last.boxX + last.boxWidth) - first.boxX, boxHeight: last.boxY + last.boxHeight - first.boxY };
  };

  it('lets a held row note within two printed lines take a day beside a month as its own, to check', () => {
    const document = pagesOf(padded(...MARCH_LINES));
    const row = count(document, [noteOn(document, ['You', 'paid', 'this', 'on', 'March', '14'])]);
    assert.deepEqual([row.toCheck, row.notValues.date], [1, 0]);
  });

  it('keeps a day beside a month a date under a held note over the whole page', () => {
    const document = pagesOf(padded(...MARCH_LINES));
    const page = count(document, [{ ...noteOn(document, ['Protected', 'B', 'when', 'completed'], ['See', 'the', 'guide']), boxX: 0, boxWidth: 1 }]);
    assert.deepEqual([page.toCheck, page.notValues.date], [0, 1]);
  });

  it('page numbers: after "Page", in "Page 3 of 10", or alone at the page’s edge; alone mid-page is missed', () => {
    const counted = count(pagesOf(['Page 3 of 10', 'Income 15000 1,000.00', 'Other text', '7']));
    assert.deepEqual([counted.notValues.pageNumber, counted.missed], [3, 1]);
    // #885: alone mid-page it has no line number on its row, so it is scratch math
    const alone = count(pagesOf(['Header', '7', 'Footer text']));
    assert.deepEqual([alone.missed, alone.scratch], [0, 1]);
  });

  it('a listed line code is a code wherever it stands, after another code on its line too (#847)', () => {
    const counted = count(pagesOf(padded('Total income 15000 15000', 'Line 15000', 'Net income 23600 (from all slips) 23600')));
    assert.deepEqual([counted.notValues.lineCode, counted.missed], [5, 0]);
    // five digits no list names are still missed after a code
    assert.ok(!T1_CODES.has('52000'));
    assert.equal(count(pagesOf(padded('Total income 15000 52000'))).missed, 1);
  });

  it('years in labels: near the document’s year and followed by words or a number; alone at a line’s end, missed', () => {
    const document = pagesOf(padded('Your 2025 RRSP deduction limit 12,345', 'Income for 2023 52,000.00', 'Total 2024', 'Amount 1990 more'));
    const counted = count(document, [factOn(document, 1, ['52,000.00'], '52000.00')]);
    // nothing else claims them: counted in the form's text (no code or column marks an answer)
    assert.deepEqual([counted.notValues.yearInLabel, counted.read, counted.formText, counted.missed], [2, 1, 3, 0]);
    // after a code, a lone year at the line's end is missed
    assert.equal(count(pagesOf(padded('Total 15000 2024'))).missed, 1);
    // the tax year a value was read from is read
    const title = pagesOf(padded('2024 Income Tax and Benefit Return'));
    assert.equal(count(title, [factOn(title, 1, ['2024'], '2024', { fieldName: 't1.tax_year' })]).read, 1);
  });

  it('label numbers: after "Step", "Schedule", "ligne"; after any other word, missed', () => {
    const counted = count(pagesOf(padded('Step 2 Total income', 'Schedule 9 attached', 'ligne 3 montant', 'Total 2 more', 'Total 15000 2')));
    assert.deepEqual([counted.notValues.labelNumber, counted.formText, counted.missed], [3, 1, 1]);
  });

  it('references: five digits or more with no separator after their label, and the rest of a phone number', () => {
    const phone: PlacedLine = [
      [0.05, 'Telephone'],
      [0.3, '604'],
      [0.322, '555'],
      [0.36, '1234'],
    ];
    const counted = count(pagesOf(padded('Account number 1234567', phone)));
    assert.deepEqual([counted.notValues.reference, counted.missed], [3, 0]);
    // a count after "number", or an amount with separators after "account", is no reference
    const amounts = count(pagesOf(padded('Number of children 12 here', 'Account balance 48500 52,000.00')));
    assert.deepEqual([amounts.notValues.reference, amounts.formText, amounts.missed], [0, 1, 1]);
  });

  it('a value with no cents printed in whole dollars reads, and comma dollars take their cents box', () => {
    const document = pagesOf(padded('Unused RRSP contributions 2,750', 'Other 13000 2,750.12'));
    const counted = count(document, [factOn(document, 1, ['2,750'], '2750.00'), factOn(document, 1, ['2,750.12'], '2750.00')]);
    // printed cents that differ from the value's are no match
    assert.deepEqual([counted.read, counted.missed], [1, 1]);
    const row: PlacedLine = [
      [0.05, 'Total'],
      [0.3, '15000'],
      [0.5, '63,234'],
      [0.545, '56'],
    ];
    const boxed = pagesOf(padded(row));
    const cents = count(boxed, [factOn(boxed, 1, ['63,234', '56'], '63234.56')]);
    assert.deepEqual([cents.read, cents.missed], [1, 0]);
  });

  it('a form’s edition after its number is no amount; after any other word it is missed', () => {
    const counted = count(pagesOf(padded('5010-R E (24)', 'T1 (24) General', 'Total (24)')));
    assert.deepEqual([counted.notValues.formEdition, counted.formText], [2, 1]);
  });

  it('rates, postal codes and masked numbers', () => {
    const counted = count(pagesOf(padded('Rate 15 %', 'Rate 15%', 'Vancouver BC V6B 1A1', 'SIN ***-***-***')));
    assert.deepEqual([counted.notValues.rate, counted.printed], [2, 2]);
  });

  it('a value read from words too far apart to join reads them all, only when they spell exactly its digits', () => {
    const document = pagesOf(padded('Employment income 10100 63,234 56'));
    const joined = count(document, [factOn(document, 1, ['63,234', '56'], '63234.56')]);
    // one amount, printed in two words
    assert.deepEqual([joined.printed, joined.read, joined.missed, joined.notValues.lineCode], [2, 1, 0, 1]);
    assert.deepEqual([count(document, [factOn(document, 1, ['63,234', '56'], '63234.65')]).read, count(document, [factOn(document, 1, ['63,234', '56'], '63234.65')]).missed], [0, 2]);
    // a box over the code too spells no value: both amount words are missed, never guessed apart
    const wide = count(document, [factOn(document, 1, ['10100', '63,234', '56'], '63234.56')]);
    assert.deepEqual([wide.read, wide.missed, wide.notValues.lineCode], [0, 2, 1]);
  });

  it('the far cents box of dollars held for their cents is for you to check; after any other value it is missed', () => {
    const document = pagesOf(padded('Employment income 10100 63,234 56'));
    const dollars = (extra: Partial<CountedFact>) => count(document, [factOn(document, 1, ['63,234'], '63234.00', extra)]);
    const held = dollars({ holdReason: CENTS_MISSING_HOLD });
    assert.deepEqual([held.toCheck, held.missed], [2, 0]);
    const otherHold = dollars({ holdReason: 'Check it on the page.' });
    assert.deepEqual([otherHold.toCheck, otherHold.missed], [1, 1]);
    const kept = dollars({});
    assert.deepEqual([kept.read, kept.missed], [1, 1]);
  });

  it('a columns’ header of years is no amount; a year twice, or beside an amount, at a line’s end is missed', () => {
    const counted = count(pagesOf(padded('Line Description 2024 2025', 'Years 15000 2024 2024', 'Mixed 15000 2024 52,000.00 2025')), [], 2025);
    assert.deepEqual([counted.notValues.yearInLabel, counted.missed], [4, 3]);
    // a year twice alone on its line is no header: only the one before a number reads as a label
    const twice = count(pagesOf(padded('2024 2024')), [], 2025);
    assert.deepEqual([twice.notValues.yearInLabel, twice.missed, twice.scratch], [1, 0, 1]);
  });

  it('a kept value printed again on its line code’s row of another page is read; any other row or value is missed', () => {
    const document = pagesOf(padded('Total income 15000 53,380.00'), padded('Two-year comparison', 'Total income 15000 48,000.00 53,380.00', 'Net income 23600 53,380.00'));
    const kept = factOn(document, 1, ['53,380.00'], '53380.00', { fieldName: 't1.line_15000_total_income', valueYear: null });
    const counted = count(document, [kept]);
    assert.deepEqual([counted.read, counted.missed, counted.notValues.lineCode], [2, 2, 3]);
    assert.deepEqual(counted.missedOnPages, { 2: 2 });
    // a held value repeats nothing: the owner hasn't kept it yet
    const held = count(document, [{ ...kept, holdReason: 'Check it on the page.' }]);
    assert.deepEqual([held.toCheck, held.read, held.missed], [1, 0, 3]);
    // printed twice on its own page, on its code's row both times, both are read (#847)
    const twice = pagesOf(padded('Total income 15000 53,380.00', 'Total income 15000 53,380.00', 'Net income 23600 53,380.00'));
    const once = count(twice, [factOn(twice, 1, ['53,380.00'], '53380.00', { fieldName: 't1.line_15000_total_income', valueYear: null })]);
    assert.deepEqual([once.read, once.missed], [2, 1]);
  });

  it('a kept value repeated after its code glued to the label ("Line15000") is read; any other code or value is missed (#847)', () => {
    const document = pagesOf(
      padded('Total income 15000 53,380.00'),
      padded('Line15000 53,380.00', 'Line15000 48,000.00', 'Line23600 53,380.00', 'Line99999 53,380.00'),
    );
    const kept = factOn(document, 1, ['53,380.00'], '53380.00', { fieldName: 't1.line_15000_total_income', valueYear: null });
    const counted = countPrintedAmounts(document, [kept], { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1' }).counts;
    assert.ok(T1_CODES.has('23600') && !T1_CODES.has('99999'));
    assert.deepEqual([counted.read, counted.missed], [2, 3]);
    assert.deepEqual(counted.missedOnPages, { 2: 3 });
  });

  it('one held note for the document, naming each page with a missed amount, on the first page’s missed words; none when none is missed', () => {
    const document = pagesOf(
      padded('Employment income 10100 52,000.00'),
      padded('Interest income 12100 1,250.00', 'Other income 13000 2,500.00', 'Claim up to 500 dollars here'),
    );
    const { counts, notes } = countPrintedAmounts(document, [], { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1' });
    assert.deepEqual(counts.missedOnPages, { 1: 1, 2: 2 });
    assert.deepEqual(
      notes.map((note) => [note.fieldName, note.pageNumber, note.extractedValue, note.holdReason]),
      [[`t1.${AMOUNTS_NOT_READ}`, 1, '', amountsNotReadHold([1, 2], 3)]],
    );
    const amount = document.words.find((word) => word.text === '52,000.00');
    assert.equal(notes[0].boxX, amount?.boxX);
    assert.ok(Math.abs(notes[0].boxWidth - (amount?.boxWidth ?? 0)) < 1e-9);
    assert.equal(
      amountsNotReadHold([2], 1),
      'Page 2 prints 1 amount the reader didn’t read or explain, where the form prints its answers. Check it on the page.',
    );
    assert.equal(
      amountsNotReadHold([1, 3, 4], 5),
      'Pages 1, 3 and 4 print 5 amounts the reader didn’t read or explain, where the form prints its answers. Check them on those pages.',
    );
    const one = pagesOf(padded('Employment income 10100 52,000.00', 'Claim up to 500 dollars here'));
    assert.deepEqual(countPrintedAmounts(one, [factOn(one, 1, ['52,000.00'], '52000.00')], { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1' }).notes, []);
    assert.ok(T1_CODES.has('13000'));
    assert.equal(counts.line, '7 amounts printed: 0 read, 0 for you to check, 0 for another year, 3 not values, 1 in the form’s own text, 3 missed on numbered lines, 0 scratch math not read');
  });

  it('only where the form prints its answers is a number missed: after a code, on a line of numbers, or in a column; in its text, counted apart', () => {
    const aligned = (label: string, amount: string): PlacedLine => [
      [0.05, label],
      [0.8, amount],
    ];
    const document = pagesOf(
      padded(
        'Employment income 10100 52,000.00',
        '1,250.00 2,500.00',
        aligned('Refund', '1,250.00'),
        aligned('Balance', '2,500.00'),
        aligned('Credits', '3,750.00'),
        'Claim up to 500 dollars on this line',
        'The basic amount is 15,705',
        'Line 15000 of your return',
      ),
    );
    const counted = count(document);
    // the code's amount is missed; the two on the numbers' line and the three in the right-hand
    // column print no line number on their rows: scratch math (#885)
    assert.deepEqual([counted.missed, counted.scratch, counted.formText, counted.notValues.lineCode], [1, 5, 2, 2]);
    // two lines in a column are no column: a third is needed
    const two = count(pagesOf(padded(aligned('Refund', '1,250.00'), aligned('Balance', '2,500.00'))));
    assert.deepEqual([two.missed + two.scratch, two.formText], [0, 2]);
    // after a code, but words follow it on its line: the form's text, not its answer
    const worded = count(pagesOf(padded('Other income 13000 2,500.00 see the guide')));
    assert.deepEqual([worded.missed, worded.formText, worded.notValues.lineCode], [0, 1, 1]);
  });

  it('bar-glued cents read against dollars held for their cents; kept dollars explain no other cents', () => {
    const document = pagesOf(padded('Employment income 10100 63,234|56'));
    const held = count(document, [factOn(document, 1, ['63,234|56'], '63234.00', { holdReason: CENTS_MISSING_HOLD })]);
    assert.deepEqual([held.toCheck, held.missed], [1, 0]);
    const kept = count(document, [factOn(document, 1, ['63,234|56'], '63234.00')]);
    assert.deepEqual([kept.read, kept.missed], [0, 1]);
    // other dollars, held the same way, are no match
    const other = count(document, [factOn(document, 1, ['63,234|56'], '64234.00', { holdReason: CENTS_MISSING_HOLD })]);
    assert.deepEqual([other.toCheck, other.missed], [0, 1]);
    // the same dollars held for another reason: their cents were read, so these are other cents
    const otherHold = count(document, [factOn(document, 1, ['63,234|56'], '63234.00', { holdReason: 'Check it on the page.' })]);
    assert.deepEqual([otherHold.toCheck, otherHold.missed], [0, 1]);
    // more printed between the dollars and the cents than a glued row number: another number
    const long = pagesOf(padded('Employment income 10100 63,234|567|89'));
    const tail = count(long, [factOn(long, 1, ['63,234|567|89'], '63234.00', { holdReason: CENTS_MISSING_HOLD })]);
    assert.deepEqual([tail.toCheck, tail.missed], [0, 1]);
  });

  it('five plain digits after "line" name a line, listed or not; after a code alone they are missed', () => {
    const counted = count(pagesOf(padded('Taxable income 26000 enter the amount from line 15000).......', 'Credits 30499 see line 99999', 'Total income 15000 52000')));
    assert.deepEqual([counted.notValues.lineCode, counted.missed], [5, 1]);
  });
});

describe('a T1 holds only a miss on the CRA return’s own pages (#847, the team’s ruling)', () => {
  const t1 = (document: DocumentWords) => countPrintedAmounts(document, [], { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
  // the CRA prints a page's form number first on its last line
  const page = (footer: string, ...lines: string[]) => [...padded(...lines), `${footer} E (24)`];
  const document = pagesOf(
    page('5006-R', 'Interest income 12100 1,250.00'),
    page('5000-S9', 'Donations 34000 300.00'),
    page('5010-C', 'Interest income 12100 410.00'),
    page('5000-D1', 'Interest income 12100 75.00'),
    page('T2125', 'Interest income 12100 900.00'),
    padded('Tax return summary', 'Interest income 12100 640.00'),
    // a form number in a sentence, not the footer
    padded('Attach form 5006-R here', 'Interest income 12100 220.00'),
  );

  it('the main pages, a schedule, the provincial form and a CRA worksheet hold; a T-form, a summary or a page with no footer number count apart', () => {
    const { counts, notes } = t1(document);
    assert.deepEqual([counts.missed, counts.offReturn], [4, 3]);
    assert.deepEqual(counts.missedOnPages, { 1: 1, 2: 1, 3: 1, 4: 1 });
    assert.deepEqual(counts.offReturnOnPages, { 5: 1, 6: 1, 7: 1 });
    assert.deepEqual(
      notes.map((note) => note.holdReason),
      [amountsNotReadHold([1, 2, 3, 4], 4)],
    );
    assert.match(counts.line, /, 4 missed on numbered lines, 0 scratch math not read, 3 off the return’s pages$/);
  });

  it('only off the return’s pages: counted apart, no held note', () => {
    const { counts, notes } = t1(pagesOf(page('5006-R', 'Identification'), padded('Tax return summary', 'Interest income 12100 640.00')));
    assert.deepEqual([counts.missed, counts.offReturn, notes.length], [0, 1, 0]);
  });

  // #863 (CR-1's N1 on #847): no main page's footer read, perhaps every one lost, so no page is let off
  it('a T1 where no page reads as the return’s main page holds on every page', () => {
    for (const pages of [
      [padded('Tax return summary', 'Interest income 12100 640.00'), padded('Interest income 12100 220.00')],
      [page('T2125', 'Interest income 12100 640.00'), page('5000-S9', 'Donations 34000 300.00')],
    ]) {
      const { counts, notes } = t1(pagesOf(...pages));
      assert.deepEqual([counts.missed, counts.offReturn], [2, 0]);
      assert.deepEqual(counts.offReturnOnPages, {});
      assert.deepEqual(
        notes.map((note) => note.holdReason),
        [amountsNotReadHold([1, 2], 2)],
      );
    }
  });

  it('without the option (a notice of assessment) every page holds, as before', () => {
    const counts = count(document);
    assert.deepEqual([counts.missed, counts.offReturn], [7, 0]);
    assert.deepEqual(counts.offReturnOnPages, {});
    assert.match(counts.line, /, 7 missed on numbered lines, 0 scratch math not read$/);
  });
});

describe('a number the blank CRA form prints is the form’s own text (#865, the team’s ruling)', () => {
  const t1 = (document: DocumentWords, ownYear: number | null = 2024) =>
    countPrintedAmounts(document, [], { codes: T1_CODES, ownYear, fieldPrefix: 't1', returnPagesOnly: true }).counts;
  const page = (footer: string, ...lines: string[]) => [...padded(...lines), footer];
  // the 2024 BC return prints "(maximum $838.00)" in a label; three lines end at one right edge, a column
  const COLUMN = ['Employment income maximum 838.00', 'Charitable donations here 111.00', 'Charitable donations more 222.00'];

  it('in a column, beside the label words the blank form prints it with', () => {
    const counts = t1(pagesOf(page('5010-R E (24)', ...COLUMN)));
    // #885: the column's rows print no line number, so what isn't the form's text is scratch math
    assert.deepEqual([counts.formText, counts.missed, counts.scratch], [1, 0, 2]);
    assert.deepEqual(counts.scratchOnPages, { 1: 2 });
  });

  it('beside other words, some of the label’s words among others, or no word at all, it is missed', () => {
    const others = ['Charitable donations maximum 838.00', 'Charitable donations present 111.00', 'Charitable donations another 222.00', '838.00'];
    const counts = t1(pagesOf(page('5010-R E (24)', ...others)));
    assert.deepEqual([counts.formText, counts.missed, counts.scratch], [0, 0, others.length]);
  });

  // CR-1's B1 on #867, both rounds: after a line code is where an amount is typed. The blank prints
  // each of these numbers, the last four as that line's own maximum, beside these label words.
  it('a number after a line code on its line is never the form’s text', () => {
    for (const code of ['20800', '31270', '31350', '31400']) assert.ok(T1_CODES.has(code), code);
    const typed = [
      ...['1,000.00', '2,000', '10,000', '14.00', '20,000', '79,000'].map((amount) => `20800 RRSP deduction ${amount}`),
      'Pension income amount maximum 31400 2,000.00',
      'Home buyers amount maximum 31270 10,000.00',
      'Digital news subscription expenses maximum 31350 500.00',
      'Digital news subscription expenses maximum 31350 500',
    ];
    const counts = t1(pagesOf(page('5010-R E (24)', ...typed)));
    assert.deepEqual([counts.formText, counts.missed], [0, typed.length]);
  });

  it('another year’s form, a form with no blank text and a page off the return keep their outcome', () => {
    const other = t1(pagesOf(page('5010-R E (24)', 'Identification'), page('5010-R E (25)', ...COLUMN), page('5000-S9 E (24)', ...COLUMN), padded(...COLUMN)));
    assert.deepEqual([other.formText, other.missed, other.scratch, other.offReturn], [0, 0, 6, 3]);
  });

  // the column's rows print no line number (#885): what isn't the form's text is scratch math
  it('the footer’s edition names the year; without one, the document’s own year does', () => {
    const unread = (footer: string, ownYear: number | null) => {
      const counts = t1(pagesOf(page(footer, ...COLUMN)), ownYear);
      return [counts.formText, counts.missed, counts.scratch];
    };
    assert.deepEqual(unread('5010-R E (24)', 2025), [1, 0, 2]);
    assert.deepEqual(unread('5010-R', 2024), [1, 0, 2]);
    assert.deepEqual(unread('5010-R', 2025), [0, 0, 3]);
    assert.deepEqual(unread('5010-R', null), [0, 0, 3]);
  });

  it('a notice of assessment (no return pages) never asks the blank forms', () => {
    const counts = count(pagesOf(page('5010-R E (24)', ...COLUMN)));
    assert.deepEqual([counts.formText, counts.missed, counts.scratch], [0, 0, 3]);
  });
});

describe('check 1 counts in two piles: missed on numbered lines, and scratch math not read (#885, the team’s ruling)', () => {
  const OPTIONS = { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1' };
  // a label at the left and an amount in one right-hand column: three such lines are a column
  const aligned = (label: string, amount: string): PlacedLine => [...flowLine(label), [0.8, amount]];
  const SCRATCH = [aligned('Add the lines above', '1,250.00'), aligned('Multiply by the rate', '2,500.00'), aligned('Result', '3,750.00')];
  const total = (counts: ReturnType<typeof count>) =>
    counts.read + counts.toCheck + counts.otherYear + counts.formText + counts.missed + counts.scratch + counts.offReturn + Object.values(counts.notValues).reduce((sum, one) => sum + one, 0);
  // the one amount `text` of the page, moved to its own line id, and by `shift` of a row's height
  const offLine = (document: DocumentWords, text: string, shift = 0): DocumentWords => ({
    ...document,
    words: document.words.map((word) => (word.text === text ? { ...word, line: 'another', boxY: word.boxY + shift * word.boxHeight } : word)),
  });

  it('an amount on a row that prints no line number is scratch math; with a listed line number on its row it is missed', () => {
    const counts = count(pagesOf(padded(...SCRATCH, aligned('Total income 15000', '4,100.00'))));
    assert.deepEqual([counts.missed, counts.scratch, counts.notValues.lineCode], [1, 3, 1]);
    assert.deepEqual([counts.missedOnPages, counts.scratchOnPages], [{ 1: 1 }, { 1: 3 }]);
    assert.equal(total(counts), counts.printed);
    assert.equal(counts.line, '5 amounts printed: 0 read, 0 for you to check, 0 for another year, 1 not values, 0 in the form’s own text, 1 missed on numbered lines, 3 scratch math not read');
  });

  it('any line number that may be on the row keeps it missed: after the amount, glued to its label, or five plain digits no list names', () => {
    assert.ok(T1_CODES.has('48400') && !T1_CODES.has('99999'));
    for (const row of [
      [...aligned('Refund', '4,100.00'), [0.93, '48400']] as PlacedLine,
      aligned('Line15000', '4,100.00'),
      aligned('Item 99999', '4,100.00'),
      aligned('Line99999', '4,100.00'),
      aligned('Item (99999)', '4,100.00'),
    ]) {
      const counts = count(pagesOf(padded(...SCRATCH, row)));
      assert.deepEqual([counts.missed, counts.scratch], [1, 3], row.map(([, text]) => text).join(' '));
      assert.equal(total(counts), counts.printed);
    }
    // more digits than five, or digits of an amount, are no line number
    for (const label of ['Account 1234567', 'Basic 12345.67 less', 'Rate 0.12345 used', 'Ref 123456']) {
      const counts = count(pagesOf(padded(...SCRATCH, aligned(label, '4,100.00'))));
      assert.deepEqual([counts.missed, counts.scratch], [0, 4], label);
    }
    // the amount's own five digits are no line number beside it
    const own = count(pagesOf(padded('52000')));
    assert.deepEqual([own.missed, own.scratch], [0, 1]);
  });

  it('a line number at the amount’s height counts though the page’s words put it on another line; a row away it doesn’t', () => {
    const document = pagesOf(padded(...SCRATCH, aligned('Total income 15000', '4,100.00')));
    // same height or half a box off; or further off but overlapping, with no number of its own on
    // its line (CR-1's N1 on #887): still its row
    for (const shift of [0, 0.4, -0.4, 0.8, -0.8]) assert.deepEqual([count(offLine(document, '15000', shift)).missed, count(offLine(document, '15000', shift)).scratch], [1, 3], String(shift));
    // between its row and the next, or down on the next (the synthetic rows are 2.5 boxes apart): no row of an amount
    for (const shift of [1.25, 2.5]) assert.deepEqual([count(offLine(document, '15000', shift)).missed, count(offLine(document, '15000', shift)).scratch], [0, 4], String(shift));
    // half a box, by either box's middle, though the line number's line has a number of its own:
    // a taller box that takes in the amount's middle, and a small box near the amount's top
    const crowded = pagesOf(padded(...SCRATCH, aligned('Total income 15000', '4,100.00'), 'Note 12.50 here'));
    for (const [up, height] of [
      [1.2, 2.3],
      [-0.05, 0.2],
    ]) {
      const boxed = (word: DocumentWords['words'][number]) => (word.text === '15000' ? { ...word, line: 'another', boxY: word.boxY - up * word.boxHeight, boxHeight: height * word.boxHeight } : word);
      const counts = count({ ...crowded, words: crowded.words.map((word) => (word.text === '12.50' ? { ...word, line: 'another' } : boxed(word))) });
      // the number beside the line number on its line is missed too
      assert.deepEqual([counts.missed, counts.scratch], [2, 3], String(height));
    }
    // on the amount's own line id, though the page's words box it between two rows (a skewed scan)
    const skewed = { ...document, words: document.words.map((word) => (word.text === '15000' ? { ...word, boxY: word.boxY + 1.25 * word.boxHeight } : word)) };
    assert.deepEqual([count(skewed).missed, count(skewed).scratch], [1, 3]);
  });

  // L2's replay on #887 (the team’s ruling): neighbouring rows whose boxes just touch are two rows
  it('a line number past half a box off that overlaps the amount counts only when its own line has no number of its own', () => {
    // the page's line `id`, moved by `shift` of a box's height
    const moved = (document: DocumentWords, id: string, shift: number): DocumentWords => ({
      ...document,
      words: document.words.map((word) => (word.line === id ? { ...word, boxY: word.boxY + shift * word.boxHeight } : word)),
    });
    const piles = (row: PlacedLine | string, shift: number) => {
      const counts = count(moved(pagesOf(padded(...SCRATCH, row)), 'p1-l5', shift));
      assert.equal(total(counts), counts.printed);
      return [counts.missed, counts.scratch];
    };
    // rows are 2.5 boxes apart: moved up 1.7, the fourth row overlaps the third by a fifth of a box
    assert.deepEqual(piles(aligned('Total income 15000', '4,100.00'), -1.7), [1, 3]);
    // a code with no number on its line, or only another code: the third row's amount may be its own
    assert.deepEqual(piles('Total income 15000', -1.7), [1, 2]);
    assert.deepEqual(piles('Line 15000 minus line 23600', -1.7), [1, 2]);
    assert.deepEqual(piles('Total income Line15000', -1.7), [1, 2]);
    // five digits no list names are no number of their own line's
    assert.deepEqual(piles('Item 99999', -1.7), [1, 2]);
    // within half a box it is the same row, though its line has a number of its own
    assert.deepEqual(piles(aligned('Total income 15000', '4,100.00'), -2.1), [2, 2]);
    // boxes that don't overlap: no row
    assert.deepEqual(piles('Total income 15000', -1.4), [0, 3]);
  });

  // CR-1's N1 on #887 (the team’s ruling): a row whose amount wrapped under its line number
  it('an amount alone on the line after one ending in a listed line number is missed; after any other line, or not alone, scratch math', () => {
    const piles = (...lines: ReadonlyArray<PlacedLine | string>) => {
      const counts = count(pagesOf(padded(...lines)));
      assert.equal(total(counts), counts.printed);
      return [counts.missed, counts.scratch];
    };
    assert.deepEqual(piles('Total income 15000', '4,100.00'), [1, 0]);
    assert.deepEqual(piles('Total income Line15000', '4,100.00'), [1, 0]);
    // the line above ends in a word, in five digits no list names, or is two lines up
    assert.deepEqual(piles('Line 15000 of your return', '4,100.00'), [0, 1]);
    assert.deepEqual(piles('Item 99999', '4,100.00'), [0, 1]);
    assert.deepEqual(piles('Total income 15000', 'see the guide', '4,100.00'), [0, 1]);
    // not alone on its line: two amounts, or the line number is on the line below it
    assert.deepEqual(piles('Total income 15000', '4,100.00 1,250.00'), [0, 2]);
    assert.deepEqual(piles('4,100.00', 'Total income 15000'), [0, 1]);
  });

  it('the held note is the one it was: both piles, every page, the same words', () => {
    const mixed = pagesOf(padded('Interest income 12100 1,250.00'), padded(...SCRATCH));
    const both = countPrintedAmounts(mixed, [], OPTIONS);
    assert.deepEqual([both.counts.missed, both.counts.scratch], [1, 3]);
    assert.deepEqual(
      both.notes.map((note) => [note.fieldName, note.pageNumber, note.extractedValue, note.holdReason]),
      [[`t1.${AMOUNTS_NOT_READ}`, 1, '', amountsNotReadHold([1, 2], 4)]],
    );
    // scratch math alone still holds, on its own words
    const alone = pagesOf(padded('Identification'), padded(...SCRATCH));
    const only = countPrintedAmounts(alone, [], OPTIONS);
    assert.deepEqual([only.counts.missed, only.counts.scratch], [0, 3]);
    assert.deepEqual(
      only.notes.map((note) => [note.pageNumber, note.holdReason]),
      [[2, amountsNotReadHold([2], 3)]],
    );
    assert.equal(only.notes[0].boxX, alone.words.find((word) => word.text === '1,250.00')?.boxX);
  });

  it('a scratch amount a value was read from is read, and off a T1’s return pages it is off the return, as before', () => {
    const document = pagesOf(padded(...SCRATCH));
    const read = count(document, [factOn(document, 1, ['2,500.00'], '2500.00')]);
    assert.deepEqual([read.read, read.missed, read.scratch], [1, 0, 2]);
    const t1 = countPrintedAmounts(pagesOf([...padded('Identification'), '5006-R E (24)'], padded('Tax return summary', ...SCRATCH)), [], { ...OPTIONS, returnPagesOnly: true });
    assert.deepEqual([t1.counts.missed, t1.counts.scratch, t1.counts.offReturn, t1.notes.length], [0, 0, 3, 0]);
    assert.match(t1.counts.line, /, 0 missed on numbered lines, 0 scratch math not read, 3 off the return’s pages$/);
  });

  it('a notice of assessment counts the same two piles', () => {
    const noa = countPrintedAmounts(pagesOf(padded(...SCRATCH, aligned('Total income 15000', '4,100.00'))), [], { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    assert.deepEqual([noa.counts.missed, noa.counts.scratch], [1, 3]);
    assert.deepEqual(
      noa.notes.map((note) => [note.fieldName, note.holdReason]),
      [[`noa.${AMOUNTS_NOT_READ}`, amountsNotReadHold([1], 4)]],
    );
  });
});
