import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type CheckedFact, checkFacts } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import {
  LETTERED_ROW_HOLD,
  NOA_ROW_BOOK,
  noaLineOutcomes,
  OFF_BOOK_HOLD,
  ROW_MISMATCH_HOLD,
  ROW_NOT_READ_HOLD,
  ROW_OTHER_LINE_HOLD,
  ROW_PRINTED_TWICE_HOLD,
  ROW_SIN_HOLD,
  ROW_UNREADABLE_HOLD,
  rowDropHold,
} from '../noa-rows.ts';
import { BALANCE_AMOUNT_UNREAD_HOLD } from '../noa-rules.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { noticeRow, SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';

// #833: every row the notice prints ends as one
// outcome, and a row's name is the official list's, never the words printed near it.

const NOA = SCHEMA_PACK.NOA;
const WORDS = documentWords(SYNTHETIC_NOA_PAGES) as DocumentWords;
const READ_CODES = ['15000', '23600', '26000', '43500', '48200'];
// the codes every notice prints that the synthetic one doesn't: always held (noa-row-book.test.ts)
const MISSING_CODES = ['35000', '42000', '42800', '61500'];
const heldWith = (...codes: string[]) => [...codes, ...MISSING_CODES].sort();
// the RRSP statement's lettered rows whose label isn't confirmed, held until a real notice shows them
// (noa-row-book.test.ts); the confirmed limit row with one year and one amount is kept (ruling A); a
// notice's whole dollars hold nothing (#841)
const LETTERED_ROWS = [
  ['noa.row_unused_rrsp_contributions', '2750.00', LETTERED_ROW_HOLD, 2],
  ['noa.row_available_contribution_room', '15750.00', LETTERED_ROW_HOLD, 2],
];

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const withLines = (lines: ReturnType<typeof noticeRow>[]) => ({ ...SYNTHETIC_NOA_ANSWER, lines });
const rowNames = (facts: readonly CheckedFact[]) =>
  facts.filter((fact) => fact.fieldName.startsWith('noa.line_') || fact.fieldName.startsWith('noa.row_'));
const heldRows = (facts: readonly CheckedFact[]) =>
  rowNames(facts)
    .filter((fact) => fact.holdReason !== null)
    .map(({ fieldName, extractedValue, holdReason, pageNumber }) => [fieldName, extractedValue, holdReason, pageNumber]);

// the synthetic notice with a third page of made-up lines, words 0.1 of the page apart, and some of
// its own words printed differently (ids stay the same)
const withPage3 = (lines: string[][], texts: Record<string, string> = {}): DocumentWords => {
  const page3: PageWordsFile = {
    pageNumber: 3,
    words: lines.flatMap((words, lineIndex) =>
      words.map((text, wordIndex) => ({
        text,
        line: `l${lineIndex + 1}`,
        boxX: 0.05 + wordIndex * 0.1,
        boxY: 0.05 + lineIndex * 0.05,
        boxWidth: 0.08,
        boxHeight: 0.03,
        confidence: null,
      })),
    ),
    text: '',
    blocks: [],
    flags: [],
  };
  return documentWords([...reprintedPages(texts), page3]) as DocumentWords;
};

const reprintedPages = (texts: Record<string, string>): PageWordsFile[] => {
  let id = 0;
  return SYNTHETIC_NOA_PAGES.map((page) => ({
    ...page,
    words: page.words.map((word) => {
      const text = texts[`w${id}`] ?? word.text;
      id += 1;
      return { ...word, text };
    }),
  }));
};
const reprinted = (texts: Record<string, string>): DocumentWords => documentWords(reprintedPages(texts)) as DocumentWords;

describe('the NOA’s row book: the official list its coded rows are named from', () => {
  it('is data: the team’s book over the CRA’s T1 line list', () => {
    assert.equal(NOA_ROW_BOOK.codes.size, T1_CODES.size);
    assert.equal(NOA.rowBook, NOA_ROW_BOOK);
    assert.deepEqual(
      READ_CODES.map((code) => NOA_ROW_BOOK.name(code)),
      ['total_income', 'net_income', 'taxable_income', 'total_payable', 'total_credits'],
    );
  });

  it('names a coded row from the book, never from the words printed before its code', () => {
    // the same notice printed with French labels: the rows keep the book's names
    const french = reprinted({ w16: 'Revenu', w17: 'total', w20: 'Revenu', w21: 'net' });
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, french);
    assert.deepEqual(
      rowNames(checked.facts)
        .filter((fact) => fact.fieldName.startsWith('noa.line_'))
        .map((fact) => fact.fieldName),
      ['noa.line_15000_total_income', 'noa.line_23600_net_income', 'noa.line_26000_taxable_income', 'noa.line_43500_total_payable', 'noa.line_48200_total_credits'],
    );
  });

  it('holds a row whose code is not in the book, named by its code alone', () => {
    const offBook = reprinted({ w30: '99999' });
    const checked = checkFacts(
      withLines([noticeRow({ line_code: cell('99999', ['w30']), description: cell('Total payable', ['w28', 'w29']), amount: cell('11,250.40', ['w31']) })]),
      NOA,
      offBook,
    );
    const row = checked.facts.find((fact) => fact.fieldName === 'noa.line_99999');
    assert.equal(row?.extractedValue, '11250.40');
    assert.equal(row?.holdReason, OFF_BOOK_HOLD);
    assert.equal(noaLineOutcomes(offBook, { read: checked.facts, book: NOA_ROW_BOOK }).offList, 1);
  });

  it('keeps a row with no code under its own printed label, with no outcome against the book (PM, 11-13)', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(
      rowNames(checked.facts)
        .filter((fact) => fact.fieldName.startsWith('noa.row_'))
        .map((fact) => fact.fieldName),
      [
        'noa.row_refund_from_this_assessment',
        'noa.row_balance_from_previous_assessment',
        'noa.row_account_balance',
        'noa.row_rrsp_deduction_limit_for',
        'noa.row_unused_rrsp_contributions',
        'noa.row_available_contribution_room',
      ],
    );
  });
});

describe('every printed row of the book ends as one outcome', () => {
  it('reads the synthetic notice: its five coded rows read, every other code of the book not in the file', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(heldRows(checked.facts), LETTERED_ROWS);
    assert.deepEqual(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }), {
      listed: T1_CODES.size,
      read: READ_CODES,
      blank: [],
      held: MISSING_CODES,
      notPrinted: T1_CODES.size - READ_CODES.length - MISSING_CODES.length,
      offList: 0,
      // five of the synthetic notice's six labels aren't the book's
      rowsOffBook: 5,
    });
  });

  // #988 (CR-1 on #992, product ruling): with a page of the notice unread, no code is "not in file"
  it('holds every code no read page prints when a page of the notice was not read, naming the page', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    const whole = noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK, unreadPages: [] });
    const missingPage = noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK, unreadPages: [9] });
    assert.equal(whole.heldPageNotRead, undefined);
    assert.equal(missingPage.notPrinted, 0);
    assert.equal(missingPage.heldPageNotRead?.length, whole.notPrinted);
    assert.deepEqual(missingPage.pagesNotRead, [9]);
    assert.deepEqual([missingPage.read, missingPage.blank, missingPage.held], [whole.read, whole.blank, whole.held]);
  });

  // #841: the one amount after its code, last on its line, as the rules read it
  it('reads a printed coded row the reader left out from its printed line, and checks the balance with it', () => {
    const checked = checkFacts(withLines(SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500')), NOA, WORDS);
    assert.deepEqual(heldRows(checked.facts), LETTERED_ROWS);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_43500_total_payable').map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber]),
      [['11250.40', null, 1]],
    );
    assert.deepEqual(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }).read, READ_CODES);
  });

  it('holds, empty, a printed coded row the reader left out whose amount the rules can’t read, on its own printed line', () => {
    const words = reprinted({ w31: 'II,250.40' });
    const checked = checkFacts(withLines(SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500')), NOA, words);
    // the refund below it is held unchecked too (CR-1 on #712): its total payable was never read
    assert.deepEqual(heldRows(checked.facts), [
      ['noa.row_refund_from_this_assessment', '1204.11', BALANCE_AMOUNT_UNREAD_HOLD, 1],
      ...LETTERED_ROWS,
      ['noa.line_43500_total_payable', '', ROW_NOT_READ_HOLD, 1],
    ]);
    // its box is the printed line from the code on: the code and its amount (w30, w31)
    const held = checked.facts.find((fact) => fact.fieldName === 'noa.line_43500_total_payable');
    const code = WORDS.byId.get('w30');
    assert.equal(held?.boxX, code?.boxX);
    assert.equal(held?.boxY, code?.boxY);
    const outcomes = noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.read, outcomes.held], [['15000', '23600', '26000', '48200'], heldWith('43500')]);
  });

  it('reads every printed coded row as the reader would when the reader gave no rows at all', () => {
    const lineFacts = (facts: readonly CheckedFact[]) =>
      facts.filter((fact) => fact.fieldName.startsWith('noa.line_')).map(({ fieldName, extractedValue, holdReason }) => [fieldName, extractedValue, holdReason]);
    const checked = checkFacts(withLines([]), NOA, WORDS);
    assert.deepEqual(lineFacts(checked.facts), lineFacts(checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS).facts));
    const outcomes = noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.read, outcomes.held], [READ_CODES, MISSING_CODES]);
  });

  it('calls a printed code with no number after it on its line blank, and holds nothing for it', () => {
    const words = withPage3([['Other', 'deductions', '23200']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(rowNames(checked.facts).some((fact) => fact.fieldName.startsWith('noa.line_23200')), false);
    const outcomes = noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.blank, outcomes.held, outcomes.read], [['23200'], MISSING_CODES, READ_CODES]);
    assert.equal(outcomes.notPrinted, T1_CODES.size - READ_CODES.length - MISSING_CODES.length - 1);
  });

  it('does not take a code named in a sentence ("line 21900") for a printed row', () => {
    const words = withPage3([['We', 'changed', 'line', '21900', 'to', '500.00']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(rowNames(checked.facts).some((fact) => fact.fieldName.startsWith('noa.line_21900')), false);
    const outcomes = noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.blank, outcomes.held, outcomes.read], [[], MISSING_CODES, READ_CODES]);
    // control: the same line printed as a row is a row, read by the rules
    const row = withPage3([['Moving', 'expenses', '21900', '500.00']]);
    const asRow = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, row);
    assert.deepEqual(noaLineOutcomes(row, { read: asRow.facts, book: NOA_ROW_BOOK }).read, [...READ_CODES, '21900'].sort());
  });

  it('keeps two codes printed on one line apart: each takes only the amount after it', () => {
    const words = withPage3([['Moving', 'expenses', '21900', '500.00', 'Other', 'deductions', '23200', '75.00']]);
    // page 3's words follow page 2's last (w72): w73 to w80
    const moving = noticeRow({ line_code: cell('21900', ['w75']), description: cell('Moving expenses', ['w73', 'w74']), amount: cell('500.00', ['w76']) });
    const checked = checkFacts(withLines([...SYNTHETIC_NOA_ANSWER.lines, moving]), NOA, words);
    const valueOf = (fieldName: string) => checked.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
    assert.deepEqual([valueOf('noa.line_21900_moving_expenses'), valueOf('noa.line_23200_other_deductions')], [[['500.00', null]], [['75.00', null]]]);
    // the answer skipped the first instead: a row the answer read shares its line, so it is held, empty
    const other = noticeRow({ line_code: cell('23200', ['w79']), description: cell('Other deductions', ['w77', 'w78']), amount: cell('75.00', ['w80']) });
    const skipped = checkFacts(withLines([...SYNTHETIC_NOA_ANSWER.lines, other]), NOA, words);
    assert.deepEqual(heldRows(skipped.facts).slice(LETTERED_ROWS.length), [['noa.line_21900_moving_expenses', '', ROW_NOT_READ_HOLD, 3]]);
  });

  // CR-2's N3 on #834: one fact a code, however many times the code is printed unread
  it('reads a code printed twice and skipped by the answer once, from its first print', () => {
    const words = withPage3([['Total', 'payable', '43500', '11,250.40']]);
    const checked = checkFacts(withLines(SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500')), NOA, words);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_43500_total_payable').map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber]),
      [['11250.40', null, 1]],
    );
  });

  it('holds a code skipped by the answer and printed twice with two amounts (#841)', () => {
    const words = withPage3([['Total', 'payable', '43500', '11,999.40']]);
    const checked = checkFacts(withLines(SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500')), NOA, words);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_43500_total_payable').map((fact) => [fact.extractedValue, fact.holdReason]),
      [['11250.40', ROW_PRINTED_TWICE_HOLD]],
    );
  });

  it('NEGATIVE: holds, empty, a code skipped by the answer whose first print the rules can’t read', () => {
    const unread = withPage3([['Total', 'payable', '43500', '11,250.40']], { w31: 'II,250.40' });
    const checked = checkFacts(withLines(SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500')), NOA, unread);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_43500_total_payable').map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber]),
      [['', ROW_NOT_READ_HOLD, 1]],
    );
  });

  // CR-2's N2 on #834: a code the answer read once needs no empty note for its other print
  it('adds no note for a second print of a code the answer read', () => {
    const words = withPage3([['Total', 'income', '15000', '62,000.00']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_15000_total_income').map((fact) => [fact.extractedValue, fact.holdReason]),
      [['62000.00', null]],
    );
    assert.deepEqual(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).read, READ_CODES);
  });

  // CR-2's N5 on #834: a code whose amount a check dropped has its note, so its other print needs none
  it('adds no second note for a code whose dropped amount is already held, printed again', () => {
    const words = withPage3([['Total', 'payable', '43500', '11,250.40']]);
    const otherLine = noticeRow({ line_code: cell('43500', ['w30']), description: cell('Total payable', ['w28', 'w29']), amount: cell('12,454.51', ['w35']) });
    const lines = [...SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '43500'), otherLine];
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_43500_total_payable').map((fact) => [fact.extractedValue, fact.holdReason, fact.pageNumber]),
      [['', ROW_OTHER_LINE_HOLD, 1]],
    );
  });

  // PM, 11-13 (CR-2's N6 on #834): the T1's "pages differ" for a notice; the same amount stays silent (above)
  it('holds a code the answer read when the notice prints it again with another amount', () => {
    const words = withPage3([['Total', 'income', '15000', '61,000.00']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_15000_total_income').map((fact) => [fact.extractedValue, fact.holdReason]),
      [['62000.00', ROW_PRINTED_TWICE_HOLD]],
    );
    assert.deepEqual(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).held, heldWith('15000'));
  });

  it('holds both amounts when the answer read a code twice with two amounts', () => {
    const words = withPage3([['Total', 'income', '15000', '61,000.00']]);
    // page 3's words follow page 2's last (w72): the code and its amount are w75 and w76
    const again = noticeRow({ line_code: cell('15000', ['w75']), description: cell('Total income', ['w73', 'w74']), amount: cell('61,000.00', ['w76']) });
    const checked = checkFacts(withLines([...SYNTHETIC_NOA_ANSWER.lines, again]), NOA, words);
    assert.equal(checked.conflictingLines, 1);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName === 'noa.line_15000_total_income').map((fact) => [fact.extractedValue, fact.holdReason]),
      [
        ['62000.00', ROW_PRINTED_TWICE_HOLD],
        ['61000.00', ROW_PRINTED_TWICE_HOLD],
      ],
    );
  });

  // CR-2's N7 on #836: the amount is read off the whole line too, as a French print splits it in two
  it('NEGATIVE: holds nothing for a code printed again with the same amount split into two words', () => {
    const words = withPage3([['Revenu', 'total', '15000', '62', '000,00']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.line_15000_total_income')?.holdReason, null);
  });

  // CR-2's C6 on #836: a reprint with nothing after its code is blank there, not a second amount
  it('NEGATIVE: holds nothing for a code printed again with no amount after it', () => {
    const words = withPage3([['Total', 'income', '15000']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.line_15000_total_income')?.holdReason, null);
  });

  it('NEGATIVE: holds nothing for a code printed again with the same amount in other words', () => {
    const words = withPage3([['Total', 'income', '15000', '62,000.00', 'CR']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.line_15000_total_income')?.holdReason, null);
  });

  it('counts a five-digit number off the book with a number after it as off the list, never as a row', () => {
    const words = withPage3([['Reference', '98765', '12.00']]);
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    assert.equal(rowNames(checked.facts).some((fact) => fact.fieldName.includes('98765')), false);
    assert.equal(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).offList, 1);
  });

  it('a printed code read under its label alone (its code cell failed) is covered: no second, held row', () => {
    const checked = checkFacts(
      withLines([noticeRow({ line_code: cell('Total income', ['w16', 'w17']), description: cell('Total income', ['w16', 'w17']), amount: cell('62,000.00', ['w19']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.codeMismatch, 1);
    assert.equal(rowNames(checked.facts).some((fact) => fact.fieldName.startsWith('noa.line_15000')), false);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.row_total_income')?.holdReason, null);
    // the other four the rules read from their printed lines (#841)
    assert.deepEqual(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }).read, READ_CODES);
  });
});

describe('a row whose amount a check dropped is held, empty, never only counted', () => {
  it('holds a coded row whose amount is printed on another line, on its own code’s line', () => {
    const checked = checkFacts(
      withLines([
        ...SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.line_code.raw_text !== '26000'),
        noticeRow({ line_code: cell('26000', ['w26']), description: cell('Taxable income', ['w24', 'w25']), amount: cell('11,250.40', ['w31']) }),
      ]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.otherLine, 1);
    assert.deepEqual(heldRows(checked.facts), [
      ...LETTERED_ROWS,
      ['noa.line_26000_taxable_income', '', ROW_OTHER_LINE_HOLD, 1],
    ]);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.line_26000_taxable_income')?.boxY, WORDS.byId.get('w26')?.boxY);
    assert.deepEqual(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }).held, heldWith('26000'));
  });

  it('holds a row with no code whose amount is printed on another line, under its label', () => {
    const checked = checkFacts(
      withLines([noticeRow({ description: cell('Account balance', ['w48', 'w49']), amount: cell('300.00', ['w46']), cr_dr: cell('CR', ['w51']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.otherLine, 1);
    const held = checked.facts.find((fact) => fact.fieldName === 'noa.row_account_balance');
    assert.deepEqual([held?.extractedValue, held?.holdReason], ['', ROW_OTHER_LINE_HOLD]);
  });

  it('holds a row whose amount doesn’t read as its cited words', () => {
    const checked = checkFacts(
      withLines([noticeRow({ description: cell('Refund from this assessment', ['w36', 'w37', 'w38', 'w39']), amount: cell('4.11', ['w40']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.evidenceMismatch, 1);
    const held = checked.facts.find((fact) => fact.fieldName === 'noa.row_refund_from_this_assessment');
    assert.deepEqual([held?.extractedValue, held?.holdReason], ['', ROW_MISMATCH_HOLD]);
  });

  it('holds a row dropped twice once, and none when the answer also gave it with an amount that stood', () => {
    const bad = noticeRow({ description: cell('Account balance', ['w48', 'w49']), amount: cell('300.00', ['w46']), cr_dr: cell('CR', ['w51']) });
    const twice = checkFacts(withLines([bad, bad]), NOA, WORDS);
    // the second copy is skipped as read twice before its amount is checked
    assert.deepEqual([twice.dropped.otherLine, twice.dropped.duplicate], [1, 1]);
    assert.equal(twice.facts.filter((fact) => fact.fieldName === 'noa.row_account_balance').length, 1);
    const good = SYNTHETIC_NOA_ANSWER.lines.find((row) => row.description.raw_text === 'Account balance');
    assert.notEqual(good, undefined);
    const both = checkFacts(withLines([bad, good as ReturnType<typeof noticeRow>]), NOA, WORDS);
    // no note for the dropped copy; #852: the balance checks now start from the totals the rules read,
    // and the dropped copy in the chain holds the kept balance unread
    assert.deepEqual(
      both.facts.filter((fact) => fact.fieldName === 'noa.row_account_balance').map((fact) => [fact.extractedValue, fact.holdReason]),
      [['904.11', BALANCE_AMOUNT_UNREAD_HOLD]],
    );
  });

  it('NEGATIVE: a row with no amount cell at all is not held: the printed line decides, blank or held', () => {
    const checked = checkFacts(withLines([noticeRow({ description: cell('Account balance', ['w48', 'w49']) })]), NOA, WORDS);
    assert.equal(checked.dropped.unknownWord, 1);
    assert.equal(checked.facts.some((fact) => fact.fieldName === 'noa.row_account_balance'), false);
  });

  it('NEGATIVE: a row read twice is kept once and held never', () => {
    const row = SYNTHETIC_NOA_ANSWER.lines[0];
    const checked = checkFacts(withLines([...SYNTHETIC_NOA_ANSWER.lines, row]), NOA, WORDS);
    assert.equal(checked.dropped.duplicate, 1);
    assert.equal(checked.facts.filter((fact) => fact.fieldName === 'noa.line_15000_total_income').length, 1);
    assert.deepEqual(heldRows(checked.facts), LETTERED_ROWS);
  });

  it('keeps a dropped row’s amount out of the balance checks: the held note is no row’s fact', () => {
    // the account balance row is wrong only if its amount is read; dropped, nothing is checked against it
    const checked = checkFacts(
      withLines([
        ...SYNTHETIC_NOA_ANSWER.lines.filter((row) => row.description.raw_text !== 'Account balance'),
        noticeRow({ description: cell('Account balance', ['w48', 'w49']), amount: cell('300.00', ['w46']), cr_dr: cell('CR', ['w51']) }),
      ]),
      NOA,
      WORDS,
    );
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.row_account_balance')?.holdReason, ROW_OTHER_LINE_HOLD);
  });

  it('says why in words: a SIN, a value it couldn’t read, another line, or words that don’t match', () => {
    assert.equal(rowDropHold('sinShown'), ROW_SIN_HOLD);
    assert.equal(rowDropHold('unreadableValue'), ROW_UNREADABLE_HOLD);
    for (const reason of ['otherLine', 'twoPages'] as const) assert.equal(rowDropHold(reason), ROW_OTHER_LINE_HOLD, reason);
    for (const reason of ['unknownWord', 'evidenceMismatch'] as const) assert.equal(rowDropHold(reason), ROW_MISMATCH_HOLD, reason);
  });
});

// CR-2's F1 and F2 on #844: a notice's columns interleave, so one OCR line can carry two rows
describe('a code whose line carries another row reads no amount by the rules', () => {
  // one page alone, words 0.1 of the page apart, and an answer with only the rows given
  const onePage = (words: string[]): DocumentWords => {
    const page: PageWordsFile = {
      pageNumber: 1,
      words: words.map((text, index) => ({ text, line: 'l1', boxX: 0.05 + index * 0.1, boxY: 0.05, boxWidth: 0.08, boxHeight: 0.03, confidence: null })),
      text: '',
      blocks: [],
      flags: [],
    };
    return documentWords([page]) as DocumentWords;
  };
  const line15000 = (facts: readonly CheckedFact[]) =>
    facts.filter((fact) => fact.fieldName === 'noa.line_15000_total_income').map((fact) => [fact.extractedValue, fact.holdReason]);

  it('holds a code when another row’s label sits between it and the amount: "15000 Total income Refund 1,204"', () => {
    const words = onePage(['15000', 'Total', 'income', 'Refund', '1,204']);
    const checked = checkFacts({ lines: [] }, NOA, words);
    assert.deepEqual(line15000(checked.facts), [['', ROW_NOT_READ_HOLD]]);
    assert.deepEqual(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).held.includes('15000'), true);
    // control: its own label alone, the rules read it
    assert.deepEqual(line15000(checkFacts({ lines: [] }, NOA, onePage(['15000', 'Total', 'income', '1,204'])).facts), [['1204.00', null]]);
  });

  it('holds a code when the row with no code on its line is another row’s (F2): it never vanishes', () => {
    const words = onePage(['15000', 'Total', 'income', 'Refund', '1,204']);
    const refund = noticeRow({ description: cell('Refund', ['w3']), amount: cell('1,204', ['w4']) });
    const checked = checkFacts(withLines([refund]), NOA, words);
    assert.deepEqual(
      rowNames(checked.facts)
        .filter((fact) => fact.fieldName === 'noa.row_refund' || fact.fieldName.startsWith('noa.line_15000'))
        .map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [['noa.row_refund', '1204.00', null], ['noa.line_15000_total_income', '', ROW_NOT_READ_HOLD]],
    );
    const outcomes = noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.read.includes('15000'), outcomes.held.includes('15000')], [false, true]);
  });

  it('holds a code when the only amount after it is another row’s, even with no label of the book between', () => {
    const words = onePage(['15000', 'Total', 'income', 'Spare', 'line', '1,204']);
    const spare = noticeRow({ description: cell('Spare line', ['w3', 'w4']), amount: cell('1,204', ['w5']) });
    assert.deepEqual(line15000(checkFacts(withLines([spare]), NOA, words).facts), [['', ROW_NOT_READ_HOLD]]);
  });

  it('holds a code whose only amount after it another row of the answer cited, on a line with no row of no code', () => {
    const words = onePage(['23600', 'Net', 'income', '15000', 'Total', 'income', '1,204']);
    const net = noticeRow({ line_code: cell('23600', ['w0']), description: cell('Net income', ['w1', 'w2']), amount: cell('1,204', ['w6']) });
    assert.deepEqual(line15000(checkFacts(withLines([net]), NOA, words).facts), [['', ROW_NOT_READ_HOLD]]);
  });

  it('holds a code on a line a row of no code also reads, even when that row’s amount is before the code', () => {
    const words = onePage(['Refund', '2,000', '15000', 'Total', 'income', '1,204']);
    const refund = noticeRow({ description: cell('Refund', ['w0']), amount: cell('2,000', ['w1']) });
    assert.deepEqual(line15000(checkFacts(withLines([refund]), NOA, words).facts), [['', ROW_NOT_READ_HOLD]]);
  });

  it('NEGATIVE: a code’s own name is no other row’s label: "48400 Refund 1,204" reads', () => {
    const checked = checkFacts({ lines: [] }, NOA, onePage(['48400', 'Refund', '1,204']));
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('noa.line_48400')).map((fact) => [fact.extractedValue, fact.holdReason]),
      [['1204.00', null]],
    );
  });

  // CR-2's N1 on #844: a column's wording the book doesn't have, or cut short, is still another row's
  it('holds a code when any words but its own name sit between it and the amount, in the book or not', () => {
    for (const between of [['Amount', 'you', 'owe'], ['Balance', 'owing'], ['Direct', 'deposit'], ['income', 'Total']]) {
      assert.deepEqual(line15000(checkFacts({ lines: [] }, NOA, onePage(['15000', ...between, '1,204'])).facts), [['', ROW_NOT_READ_HOLD]], between.join(' '));
    }
  });

  it('NEGATIVE: reads a code with nothing between, or its own name shortened: "15000 1,204", "61500 Total provincial credits 250"', () => {
    assert.deepEqual(line15000(checkFacts({ lines: [] }, NOA, onePage(['15000', '1,204'])).facts), [['1204.00', null]]);
    const short = checkFacts({ lines: [] }, NOA, onePage(['61500', 'Total', 'provincial', 'credits', '250']));
    assert.deepEqual(
      short.facts.filter((fact) => fact.fieldName.startsWith('noa.line_61500')).map((fact) => [fact.extractedValue, fact.holdReason]),
      [['250.00', null]],
    );
  });

  // L2's count of #848 on the real notice: a notice prints the province where the book says "provincial"
  it('reads a code whose own name is printed with its province or territory, a name or a short form', () => {
    const lineOf = (words: string[]) =>
      checkFacts({ lines: [] }, NOA, onePage(words)).facts.filter((fact) => fact.fieldName.includes(words[0])).map((fact) => [fact.extractedValue, fact.holdReason]);
    for (const words of [['42800', 'Net', 'Ontario', 'tax'], ['42800', 'Net', 'British', 'Columbia', 'tax'], ['42800', 'Net', 'territorial', 'tax'], ['61500', 'Total', 'BC', 'non-refundable', 'credits']]) {
      assert.deepEqual(lineOf([...words, '250']), [['250.00', null]], words.join(' '));
    }
    // NEGATIVE: a province stands in for "provincial" only; any other word still holds the code
    for (const words of [['42800', 'Net', 'Ontario', 'tax', 'payable'], ['15000', 'Total', 'Ontario', 'income']]) {
      assert.deepEqual(lineOf([...words, '250']), [['', ROW_NOT_READ_HOLD]], words.join(' '));
    }
  });

  // CR-2's J12 on #844: a held row with no code still sits on its line, so the code's amount isn't taken for it
  it('holds a code on a line whose row with no code was held, even with only its own name between', () => {
    const words = onePage(['Spare', 'row', '15000', 'Total', 'income', '1,204']);
    const spare = noticeRow({ description: cell('Spare row', ['w0', 'w1']), amount: cell('9,999', ['w5']) });
    const checked = checkFacts(withLines([spare]), NOA, words);
    assert.deepEqual(rowNames(checked.facts).find((fact) => fact.fieldName === 'noa.row_unknown_label_p1_1')?.holdReason, ROW_MISMATCH_HOLD);
    assert.deepEqual(line15000(checked.facts), [['', ROW_NOT_READ_HOLD]]);
  });

  // CR-2's J5 and J10 on #844: a row that took the code word for its amount no longer hides the code
  it('holds a code whose code word another row took for its amount, never leaves it with no fact', () => {
    const words = onePage(['15000', 'Total', 'income', 'Refund', '1,204']);
    const refund = noticeRow({ description: cell('Refund', ['w3']), amount: cell('15000', ['w0']) });
    const checked = checkFacts(withLines([refund]), NOA, words);
    assert.deepEqual(line15000(checked.facts), [['', ROW_NOT_READ_HOLD]]);
    assert.equal(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).held.includes('15000'), true);
  });

  // CR-2's K4 and K5 on #844: the side word and the SIN check in the rules' read are pinned
  it('reads a rule amount past a CR or DR printed after it', () => {
    assert.deepEqual(line15000(checkFacts({ lines: [] }, NOA, onePage(['15000', 'Total', 'income', '1,204.00', 'CR'])).facts), [['1204.00', null]]);
  });

  it('NEGATIVE: holds a rule amount that reads like a SIN, empty', () => {
    assert.deepEqual(line15000(checkFacts({ lines: [] }, NOA, onePage(['15000', 'Total', 'income', SAMPLE_SIN])).facts), [['', ROW_NOT_READ_HOLD]]);
  });
});
