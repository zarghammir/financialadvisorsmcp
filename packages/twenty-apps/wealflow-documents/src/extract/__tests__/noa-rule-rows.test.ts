import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type CheckedFact, type CheckedFacts, checkFacts } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import {
  BARE_NUMBER_HOLD,
  compareNoticeRows,
  labelYear,
  LETTERED_ROW_HOLD,
  NOA_ROW_BOOK,
  NOA_RULE_FIELDS,
  OFF_BOOK_HOLD,
  noaRuleAnswer,
  ROW_MISMATCH_HOLD,
  ROW_NOT_READ_HOLD,
  ROW_PRINTED_TWICE_HOLD,
  UNCONFIRMED_ROW_HOLD,
  UNKNOWN_LABEL_HOLD,
} from '../noa-rows.ts';
import { BALANCE_MISMATCH_HOLD, BALANCE_PAIR_DIFFERS_HOLD, LIMIT_ROWS_DIFFER_HOLD, NO_TAX_YEAR_HOLD } from '../noa-rules.ts';
import { countPrintedAmounts } from '../printed-amounts.ts';
import { answerSchema, SCHEMA_PACK, withoutRuleRead } from '../schema-pack.ts';
import { noticeRow, SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';

// #879: the rules read a notice's rows, its three incomes and its RRSP limit. Every page here is
// made up by hand; no real notice is read by these tests.

const NOA = SCHEMA_PACK.NOA;

// The made-up notice, in the shapes measured on a real one (counts and kinds only): the code first
// on its line, then its label, then the amount, most in whole dollars; balance rows with a CR or DR
// word; the RRSP limit printed for two years. No real person and no real value.
const rulePage = (pageNumber: number, lines: string[][]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((words, lineIndex) =>
    words.map((text, wordIndex) => ({
      text,
      line: `l${lineIndex + 1}`,
      boxX: 0.03 + wordIndex * 0.07,
      boxY: 0.05 + lineIndex * 0.05,
      boxWidth: 0.06,
      boxHeight: 0.03,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

const RULE_NOTICE_LINES: string[][][] = [
  [
    ['Notice', 'of', 'assessment'],
    ['Tax', 'year', '2024'],
    ['Avery', 'Testcase'],
    ['15000', 'Total', 'income', '62,000'],
    ['23600', 'Net', 'income', '57,000'],
    ['26000', 'Taxable', 'income', '57,000'],
    ['35000', 'Total', 'federal', 'non-refundable', 'tax', 'credits', '4,321'],
    // two rows on one printed line
    ['42000', 'Net', 'federal', 'tax', '1.50', '42800', 'Net', 'provincial', 'tax', '12.00'],
    ['43500', 'Total', 'payable', '11,250.40'],
    ['48200', 'Total', 'credits', '12,454.51'],
    ['Total', 'payable', 'minus', 'Total', 'credits', '1,204.11', 'CR'],
    ['Balance', 'from', 'this', 'assessment', '1,204.11', 'CR'],
    // two numbers after the code: which is the amount isn't sure
    ['61500', 'Total', 'provincial', 'credits', '250', '300'],
    // a label the row book doesn't have
    ['Some', 'other', 'charge', '99.00'],
  ],
  [
    ['RRSP', 'deduction', 'limit', 'for', '2024', '17,000'],
    ['RRSP', 'deduction', 'limit', 'for', '2025', '18,500'],
  ],
];

const RULE_NOTICE_PAGES: PageWordsFile[] = RULE_NOTICE_LINES.map((lines, index) => rulePage(index + 1, lines));
const wordsOf = (pages: PageWordsFile[]): DocumentWords => documentWords(pages) as DocumentWords;
// the rules' reading, checked as an answer is; the AI's fields are left out but where a test gives them
const read = (pages: PageWordsFile[], ai: Record<string, unknown> = {}): CheckedFacts => {
  const words = wordsOf(pages);
  return checkFacts({ ...ai, ...NOA.ruleAnswer?.read(words) }, NOA, words);
};
const shown = (facts: readonly CheckedFact[]) => facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);
const named = (checked: CheckedFacts, fieldName: string) => checked.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
const notice = (first: string[][], second: string[][] = []): PageWordsFile[] => [rulePage(1, first), ...(second.length === 0 ? [] : [rulePage(2, second)])];
const HEAD = [
  ['Notice', 'of', 'assessment'],
  ['Tax', 'year', '2024'],
];
const TAX_YEAR = { tax_year: { raw_text: '2024', word_ids: ['w5'], confidence: 0.9 } };
const withFirstPage = (change: (lines: string[][]) => string[][]): PageWordsFile[] => notice(change(RULE_NOTICE_LINES[0]), RULE_NOTICE_LINES[1]);

// #971: the RRSP statement's rows and the account's opening row, in the wording of a real notice.
// Every amount and year here is made up.
const STATEMENT: Array<[string[], string, number | null]> = [
  [['Unused', 'RRSP', 'deduction', 'room', 'at', 'the', 'end', 'of', '2023', '9,000'], 'unused_rrsp_deduction_room_at_the_end_of', 2023],
  [['Minus', 'employer’s', 'PRPP', 'contributions', 'for', '2024', '100'], 'minus_employer_s_prpp_contributions_for', 2024],
  [['Minus', 'allowable', 'RRSP', 'contributions', 'deducted', 'for', '2024', '2,000'], 'minus_allowable_rrsp_contributions_deducted_for', 2024],
  [['Equals', 'your', 'unused', 'RRSP', 'deduction', 'room', 'at', 'the', 'end', 'of', '2024', '6,900'], 'equals_your_unused_rrsp_deduction_room_at_the_end_of', 2024],
  [['Plus', 'additional', 'RRSP', 'deduction', 'limit', 'earned', 'in', '2024', '5,000'], 'plus_additional_rrsp_deduction_limit_earned_in', 2024],
  [['Pension', 'adjustment', '(PA)', '1,200'], 'pension_adjustment_pa', null],
  [['Pension', 'adjustment', 'reversal', '(PAR)', '300'], 'pension_adjustment_reversal_par', null],
  [['Net', 'past', 'service', 'pension', 'adjustment', '(PSPA)', '400'], 'net_past_service_pension_adjustment_pspa', null],
  [['Minus', 'prescribed', 'amount', 'for', 'connected', 'persons', '600'], 'minus_prescribed_amount_for_connected_persons', null],
  [['Equals', 'RRSP', 'deduction', 'limit', 'for', '2025', '10,000'], 'equals_rrsp_deduction_limit_for', 2025],
  [['Your', 'available', 'RRSP', 'contribution', 'room', 'for', '2025', '10,000'], 'your_available_rrsp_contribution_room_for', 2025],
  [['Previous', 'account', 'balance', '300.00', 'DR'], 'previous_account_balance', null],
];

describe('a notice’s rows read by the rules (#879)', () => {
  it('reads the same row facts, holds and hold text from the same page words on every run', () => {
    const first = read(RULE_NOTICE_PAGES, TAX_YEAR);
    const second = read(RULE_NOTICE_PAGES, TAX_YEAR);
    assert.deepEqual(second, first);
    assert.deepEqual(noaRuleAnswer(wordsOf(RULE_NOTICE_PAGES), NOA_ROW_BOOK), noaRuleAnswer(wordsOf(RULE_NOTICE_PAGES), NOA_ROW_BOOK));
    // the order the page words arrive in doesn't change the reading: each line is put in printed order
    const turned = RULE_NOTICE_PAGES.map((page) => ({ ...page, words: [...page.words].reverse() }));
    const rows = (checked: CheckedFacts) => shown(checked.facts.filter((fact) => fact.fieldName !== 'noa.tax_year')).sort();
    assert.deepEqual(rows(read(turned)), rows(read(RULE_NOTICE_PAGES)));
  });

  it('ends every printed row of the made-up notice as one outcome', () => {
    const checked = read(RULE_NOTICE_PAGES, TAX_YEAR);
    assert.deepEqual(shown(checked.facts), [
      ['noa.kind', 'assessment', 1, null],
      ['noa.tax_year', '2024', 1, null],
      ['noa.total_income', '62000.00', 1, null],
      ['noa.net_income', '57000.00', 1, null],
      ['noa.taxable_income', '57000.00', 1, null],
      ['noa.rrsp_deduction_limit', '18500.00', 2, null],
      ['noa.line_15000_total_income', '62000.00', 1, null],
      ['noa.line_23600_net_income', '57000.00', 1, null],
      ['noa.line_26000_taxable_income', '57000.00', 1, null],
      ['noa.line_35000_total_federal_non_refundable_tax_credits', '4321.00', 1, null],
      // two rows printed on one line
      ['noa.line_42000_net_federal_tax', '1.50', 1, null],
      ['noa.line_42800_provincial_or_territorial_tax', '12.00', 1, null],
      ['noa.line_43500_total_payable', '11250.40', 1, null],
      ['noa.line_48200_total_credits', '12454.51', 1, null],
      // no code: read under the row book's own label
      ['noa.row_total_payable_minus_total_credits', '1204.11', 1, null],
      ['noa.row_balance_from_this_assessment', '1204.11', 1, null],
      // a label the row book doesn't have: kept under its own words, held
      ['noa.row_unknown_label_p1_14', '99.00', 1, UNKNOWN_LABEL_HOLD],
      ['noa.row_rrsp_deduction_limit_for', '17000.00', 2, null],
      ['noa.row_rrsp_deduction_limit_for', '18500.00', 2, null],
      // two numbers after the code: held, never guessed
      ['noa.line_61500_provincial_non_refundable_tax_credits', '', 1, ROW_NOT_READ_HOLD],
    ]);
    assert.equal(Object.values(checked.dropped).reduce((sum, count) => sum + count, 0), 0);
  });

  it('carries the CR or DR beside a balance into the balance checks', () => {
    const balanceHolds = (pages: PageWordsFile[]) =>
      read(pages)
        .facts.filter((fact) => fact.fieldName.startsWith('noa.row_') && fact.holdReason !== null && fact.holdReason !== UNKNOWN_LABEL_HOLD)
        .map((fact) => [fact.fieldName, fact.holdReason]);
    assert.deepEqual(balanceHolds(RULE_NOTICE_PAGES), []);
    // the same amounts, the balance printed as owing: it no longer agrees with the totals above it
    const owing = withFirstPage((lines) => lines.map((line) => (line[0] === 'Balance' ? ['Balance', 'from', 'this', 'assessment', '1,204.11', 'DR'] : line)));
    assert.deepEqual(balanceHolds(owing), [
      ['noa.row_total_payable_minus_total_credits', BALANCE_MISMATCH_HOLD],
      ['noa.row_balance_from_this_assessment', BALANCE_MISMATCH_HOLD],
    ]);
  });

  // #881: the shape L2 traced on a real notice (kinds only): after total credits, the result of the
  // assessment printed on two rows, a previous balance off the row book, then the balance due
  it('adds the result of the assessment once when the notice prints it on two rows, one under the other (#881)', () => {
    const TOTALS = [...HEAD, ['43500', 'Total', 'payable', '11,250.40'], ['48200', 'Total', 'credits', '10,046.29']];
    const first = ['Total', 'payable', 'minus', 'Total', 'credits', '1,204.11', 'DR'];
    const second = ['Balance', 'from', 'this', 'assessment', '1,204.11', 'DR'];
    const previous = ['Previous', 'account', 'balance', '300.00', 'DR'];
    const holds = (rows: string[][]) =>
      read(notice([...TOTALS, ...rows]))
        .facts.filter((fact) => fact.fieldName.startsWith('noa.row_'))
        .map((fact) => [fact.fieldName.slice('noa.row_'.length), fact.extractedValue, fact.holdReason]);
    const due = (amount: string, side = 'DR') => ['Balance', 'due', amount, side];
    const dueOf = (rows: string[][]) => holds(rows).slice(-1)[0];
    const kept = [
      ['total_payable_minus_total_credits', '1204.11', null],
      ['balance_from_this_assessment', '1204.11', null],
      ['previous_account_balance', '300.00', null],
    ];
    // the balance due is the result once, plus the previous balance: kept, and the same on every run
    assert.deepEqual(holds([first, second, previous, due('1,504.11')]), [...kept, ['balance_due', '1504.11', null]]);
    assert.deepEqual(holds([first, second, previous, due('1,504.11')]), holds([first, second, previous, due('1,504.11')]));
    // rows that don't add up are still held: a wrong balance, the result counted twice, a wrong side
    for (const wrong of [due('1,600.00'), due('2,708.22'), due('1,504.11', 'CR')]) {
      assert.deepEqual(holds([first, second, previous, wrong]), [...kept, ['balance_due', wrong[2].replace(',', ''), BALANCE_MISMATCH_HOLD]], wrong.join(' '));
    }
    // never by fit: a balance that is some of the rows above it, not all, is held
    const other = ['Other', 'charge', '50.00', 'DR'];
    assert.deepEqual(dueOf([first, second, previous, other, due('1,504.11')]), ['balance_due', '1504.11', BALANCE_MISMATCH_HOLD]);
    assert.deepEqual(dueOf([first, second, previous, other, due('1,554.11')]), ['balance_due', '1554.11', null]);
    // the two result rows saying two figures: which is right the page doesn't say, so both are held,
    // and so is the balance below them, whichever of the two it fits (the team’s rulings, 11-15)
    const differs = ['Balance', 'from', 'this', 'assessment', '1,300.00', 'DR'];
    const heldSecond = ['balance_from_this_assessment', '1300.00', BALANCE_MISMATCH_HOLD];
    const heldFirst = ['total_payable_minus_total_credits', '1204.11', BALANCE_MISMATCH_HOLD];
    assert.deepEqual(holds([first, differs, previous, due('1,504.11')]), [heldFirst, heldSecond, kept[2], ['balance_due', '1504.11', BALANCE_PAIR_DIFFERS_HOLD]]);
    assert.deepEqual(dueOf([first, differs, previous, due('1,600.00')]), ['balance_due', '1600.00', `${BALANCE_PAIR_DIFFERS_HOLD} ${BALANCE_MISMATCH_HOLD}`]);
    // the first row refused by the totals, the second agreeing with them, the balance fitting the first
    const wrongFirst = ['Total', 'payable', 'minus', 'Total', 'credits', '1,300.00', 'DR'];
    assert.deepEqual(holds([wrongFirst, second, previous, due('1,600.00')]), [
      ['total_payable_minus_total_credits', '1300.00', BALANCE_MISMATCH_HOLD],
      ['balance_from_this_assessment', '1204.11', BALANCE_MISMATCH_HOLD],
      kept[2],
      ['balance_due', '1600.00', BALANCE_PAIR_DIFFERS_HOLD],
    ]);
    // the same figure on the other side is another figure
    const otherSide = ['Balance', 'from', 'this', 'assessment', '1,204.11', 'CR'];
    assert.deepEqual(holds([first, otherSide, previous, due('1,504.11')]), [heldFirst, ['balance_from_this_assessment', '1204.11', BALANCE_MISMATCH_HOLD], kept[2], ['balance_due', '1504.11', BALANCE_PAIR_DIFFERS_HOLD]]);
    // a second result row printed with no CR or DR is compared by its amount alone (CR-2's N2):
    // one that differs is held with the balance; one that agrees holds nothing and is not added
    const noSide = (amount: string) => ['Balance', 'from', 'this', 'assessment', amount];
    assert.deepEqual(holds([first, noSide('1,300.00'), previous, due('1,504.11')]), [heldFirst, heldSecond, kept[2], ['balance_due', '1504.11', BALANCE_PAIR_DIFFERS_HOLD]]);
    assert.deepEqual(holds([first, noSide('1,300.00')]), [heldFirst, heldSecond]);
    assert.deepEqual(holds([first, noSide('1,204.11'), previous, due('1,504.11')]), [...kept, ['balance_due', '1504.11', null]]);
    // a row with no CR or DR between the two is not in the sum, so they are still one under the other there
    assert.deepEqual(holds([first, ['Some', 'thing', '12.00'], differs, previous, due('1,504.11')]), [heldFirst, ['unknown_label_p1_6', '12.00', UNKNOWN_LABEL_HOLD], heldSecond, kept[2], ['balance_due', '1504.11', BALANCE_PAIR_DIFFERS_HOLD]]);
    // the first of the two with no CR or DR: both held all the same, though the second agrees with the totals
    const firstNoSide = (amount: string) => ['Total', 'payable', 'minus', 'Total', 'credits', amount];
    assert.deepEqual(holds([firstNoSide('1,204.11'), second, previous, due('1,504.11')]), [...kept, ['balance_due', '1504.11', null]]);
    assert.deepEqual(holds([firstNoSide('1,300.00'), second, previous, due('1,504.11')]), [['total_payable_minus_total_credits', '1300.00', BALANCE_MISMATCH_HOLD], ['balance_from_this_assessment', '1204.11', BALANCE_MISMATCH_HOLD], kept[2], ['balance_due', '1504.11', BALANCE_PAIR_DIFFERS_HOLD]]);
    // neither with a CR or DR: both held (the first row with a side then answers to the totals, as it always did)
    assert.deepEqual(holds([firstNoSide('1,300.00'), noSide('1,204.11'), previous, due('300.00')]), [['total_payable_minus_total_credits', '1300.00', BALANCE_MISMATCH_HOLD], ['balance_from_this_assessment', '1204.11', BALANCE_MISMATCH_HOLD], ['previous_account_balance', '300.00', BALANCE_MISMATCH_HOLD], ['balance_due', '300.00', BALANCE_PAIR_DIFFERS_HOLD]]);
    // only the two result labels, one directly under the other, are one figure. The same amount under
    // another label, or the second result row lower down, is added as every row is
    const sameFigure = ['Some', 'other', 'thing', '1,204.11', 'DR'];
    assert.deepEqual(dueOf([first, sameFigure, previous, due('1,504.11')]), ['balance_due', '1504.11', BALANCE_MISMATCH_HOLD]);
    assert.deepEqual(dueOf([first, sameFigure, previous, due('2,708.22')]), ['balance_due', '2708.22', null]);
    assert.deepEqual(dueOf([first, previous, second, due('1,504.11')]), ['balance_due', '1504.11', BALANCE_MISMATCH_HOLD]);
    // with only the two result rows, the second is still checked against the first
    assert.deepEqual(holds([first, second]), kept.slice(0, 2));
    assert.deepEqual(holds([first, differs]), [heldFirst, heldSecond]);
  });

  it('keeps a row whose label is not in the row book, held, under its printed label in the book’s words or else as an unknown label (#1026), wherever it sits on the page', () => {
    const count = (pages: PageWordsFile[]) =>
      countPrintedAmounts(wordsOf(pages), read(pages, TAX_YEAR).facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    assert.deepEqual(named(read(RULE_NOTICE_PAGES), 'noa.row_unknown_label_p1_14'), [['99.00', UNKNOWN_LABEL_HOLD]]);
    // read, so the printed-amounts count has nothing missed and nothing left as the form's own text
    const counted = count(RULE_NOTICE_PAGES);
    assert.deepEqual([counted.counts.missed, counted.counts.formText, counted.notes.length], [0, 0, 0]);
    // CR-2's D1: one such row, or two, alone on a page, where no column of amounts says it is a row
    const alone = read([rulePage(1, HEAD), rulePage(2, [['Some', 'other', 'charge', '99.00']]), rulePage(3, [['First', 'thing', '1,200'], ['Second', 'thing', '40.00', 'DR']])]);
    assert.deepEqual(
      alone.facts.filter((fact) => fact.fieldName.startsWith('noa.row_')).map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [
        ['noa.row_unknown_label_p2_1', '99.00', 2, UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p3_1', '1200.00', 3, UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p3_2', '40.00', 3, UNKNOWN_LABEL_HOLD],
      ],
    );
    // a long label, a year in it, a short whole amount, a dollar sign as its own word
    const shapes = read(notice([...HEAD, ['Some', 'other', 'charge', 'of', 'a', 'kind', 'not', 'known', '99.00'], ['Carried', 'from', '2023', '1,200.00'], ['Small', 'thing', '500'], ['Other', 'thing', '1433'], ['Paid', 'thing', '$', '12.00']]));
    assert.deepEqual(
      shapes.facts.filter((fact) => fact.fieldName.startsWith('noa.row_')).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['noa.row_unknown_label_p1_3', '99.00', UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p1_4', '1200.00', UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p1_5', '500.00', UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p1_6', '1433.00', UNKNOWN_LABEL_HOLD],
        ['noa.row_unknown_label_p1_7', '12.00', UNKNOWN_LABEL_HOLD],
      ],
    );
  });

  it('reads no row from a sentence that ends in a number', () => {
    const sentences = [
      // the word before the number says it is a place, a date or the end of a sentence
      ['For', 'more', 'see', 'page', '3'],
      ['Enter', 'this', 'on', 'line', '150'],
      ['You', 'paid', 'this', 'on', 'March', '14'],
      ['We', 'sent', 'you', 'a', 'payment', 'of', '250.00'],
      ['The', 'most', 'you', 'can', 'deduct', 'is', '33,810'],
      ['It', 'may', 'change', 'before', '2025'],
      // a bare year, or five digits and more with no comma: a date or a reference, not an amount
      ['Date', 'issued', 'in', '2025'],
      ['Your', 'reference', 'number', '12345'],
      ['Your', 'account', 'number', '1234567'],
      // more than one number that is no year
      ['Page', '2', 'of', '4'],
      ['Unit', '12', 'Main', 'Street', '400'],
      // no label words at all
      ['2024', '1,200.00'],
      // an address or a reference (CR-2's note on #880), and a street line led by five digits
      ['Apt', '12'],
      ['Reference', 'number', '42'],
      ['PO', 'Box', '310'],
      ['12345', 'Main', 'Street', '400'],
    ];
    const checked = read(notice([...HEAD, ...sentences]));
    assert.deepEqual(
      checked.facts.map((fact) => [fact.fieldName, fact.extractedValue]),
      [
        ['noa.kind', 'assessment'],
        ['noa.tax_year', '2024'],
      ],
    );
    // nor a row with no name, which would sit in the balance checks
    assert.equal(checked.dropped.unnamedRow, 0);
    // an address or reference word drops its line only before a bare number: before a printed
    // amount it ends a row's label, and the row is kept, held (CR-2's N3 on #882)
    const rows = (lines: string[][]) =>
      read(notice([...HEAD, ...lines]))
        .facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName))
        .map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]);
    assert.deepEqual(rows([['Payment', 'number', '3'], ['Instalment', 'unit', '12']]), []);
    assert.deepEqual(rows([['Instalment', 'number', '1,250.00'], ['Payment', 'no', '3,000'], ['Deposit', 'box', '40.00'], ['Benefit', 'unit', '$', '12.50'], ['Refund', 'reference', '7', 'CR']]), [
      ['noa.row_unknown_label_p1_3', '1250.00', UNKNOWN_LABEL_HOLD],
      ['noa.row_unknown_label_p1_4', '3000.00', UNKNOWN_LABEL_HOLD],
      ['noa.row_unknown_label_p1_5', '40.00', UNKNOWN_LABEL_HOLD],
      ['noa.row_unknown_label_p1_6', '12.50', UNKNOWN_LABEL_HOLD],
      ['noa.row_unknown_label_p1_7', '7.00', UNKNOWN_LABEL_HOLD],
    ]);
    // a street line led by five digits: a bare number last is no row, a CR or DR beside it makes one
    assert.deepEqual(rows([['12345', 'Main', 'Street', '400']]), []);
    assert.deepEqual(rows([['12345', 'Main', 'Street', '400', 'CR']]), [['noa.line_12345', '400.00', OFF_BOOK_HOLD]]);
  });

  it('holds a known label followed by a bare year or five bare digits, and keeps a printed amount', () => {
    const row = (line: string[]) => named(read(notice([...HEAD, line])), 'noa.row_balance_due');
    assert.deepEqual(row(['Balance', 'due', '2025']), [['2025.00', BARE_NUMBER_HOLD]]);
    // a code of the book as the last word of its line is no code: nothing follows it
    assert.deepEqual(row(['Balance', 'due', '15000']), [['15000.00', BARE_NUMBER_HOLD]]);
    assert.deepEqual(row(['Balance', 'due', '23600', 'DR']), [['23600.00', null]]);
    assert.deepEqual(row(['Balance', 'due', '15,000']), [['15000.00', null]]);
    assert.deepEqual(row(['Balance', 'due', '2,025.00']), [['2025.00', null]]);
    assert.deepEqual(row(['Balance', 'due', '150']), [['150.00', null]]);
  });

  it('takes five digits for a code only when the row book has them, and keeps a coded row’s CR or DR', () => {
    const pages = notice([...HEAD, ['Mystery', '99999', '1,234'], ['Mystery', '99999', 'amount', '1,234'], ['48200', 'Total', 'credits', '12,454.51', 'CR']]);
    const answer = noaRuleAnswer(wordsOf(pages), NOA_ROW_BOOK);
    assert.deepEqual(
      answer.lines.map((row) => [row.line_code.raw_text, row.amount.raw_text, row.cr_dr.raw_text]),
      [['48200', '12,454.51', 'CR']],
    );
    assert.equal(read(pages).facts.some((fact) => fact.fieldName.includes('99999') || fact.extractedValue === '1234.00'), false);
    // five digits off the book that start a line, then a label and one amount: kept under that code, held
    const led = read(notice([...HEAD, ['99999', 'Mystery', 'amount', '1,234'], ['88888', 'Other', 'amount', '40.00', 'DR'], ['77777', 'Main', 'Street', 'see', 'page', '3'], ['66666', '1,234']]));
    assert.deepEqual(
      led.facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName)).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['noa.line_99999', '1234.00', OFF_BOOK_HOLD],
        ['noa.line_88888', '40.00', OFF_BOOK_HOLD],
      ],
    );
  });

  it('reads the tax year only where one year is printed beside "Tax year"', () => {
    const year = (lines: string[][], second: string[][] = [], ai: Record<string, unknown> = {}) => {
      const checked = read(notice([['Notice', 'of', 'assessment'], ...lines], second), ai);
      return { facts: named(checked, 'noa.tax_year'), outcome: checked.singles['noa.tax_year'] };
    };
    assert.deepEqual(year([['Tax', 'year', '2024']]), { facts: [['2024', null]], outcome: 'kept' });
    // a colon after the label, the same year printed on two pages
    assert.deepEqual(year([['Tax', 'year:', '2024']]).facts, [['2024', null]]);
    assert.deepEqual(year([['Tax', 'year', '2024']], [['Tax', 'year', '2024']]).facts, [['2024', null]]);
    // the label and its year are the whole line. In a sentence the same words name another year:
    // never a print, alone (CR-2's N1 on #882) or beside the label line, which is then kept
    const sentences = [['A', 'loss', 'from', 'tax', 'year', '2023'], ['Tax', 'year', '2023', 'was', 'reassessed'], ['Date', 'issued', 'Tax', 'year:', '2023'], ['from', 'tax', 'year', '2023', 'is', 'applied']];
    for (const sentence of sentences) {
      assert.deepEqual(year([sentence]), { facts: [], outcome: 'notPrinted' }, sentence.join(' '));
      assert.deepEqual(year([['Tax', 'year', '2024'], sentence]), { facts: [['2024', null]], outcome: 'kept' }, sentence.join(' '));
    }
    // two prints that differ, on one page or two: neither is kept, and the run holds the field
    for (const two of [year([['Tax', 'year', '2024'], ['Tax', 'year', '2023']]), year([['Tax', 'year', '2024']], [['Tax', 'year', '2023']])]) {
      assert.deepEqual(two.facts, []);
      assert.ok(['twoPages', 'evidenceMismatch', 'unreadableValue'].includes(two.outcome), two.outcome);
    }
    // no year beside the label: a year elsewhere on the page is never taken for it
    for (const line of [['Tax', 'year'], ['Tax', 'year', 'ended', '2024'], ['Your', 'tax', 'year', '2024'], ['Tax', 'year', '2024', '2025'], ['Issued', 'in', '2025'], ['Your', 'year', '2024'], ['Tax', 'centre', '2024'], ['Tax', 'year', '(2024)'], ['Tax', 'year', '24']]) {
      assert.deepEqual(year([line, ['Date', 'issued', '2025']]), { facts: [], outcome: 'notPrinted' }, line.join(' '));
    }
    // an answer's tax year is never taken, with a year in its text or not (CR-2's gap on #880)
    for (const raw of ['2019', 'Tax year 2019', 'the year 2019']) {
      const said = { tax_year: { raw_text: raw, word_ids: ['w5'], confidence: 0.9 } };
      assert.deepEqual(year([['Tax', 'year', '2024']], [], said).facts, [['2024', null]], raw);
      assert.deepEqual(year([['Thank', 'you']], [], said), { facts: [], outcome: 'notPrinted' }, raw);
    }
  });

  it('reads the kind from the printed title, and keeps neither when two kinds are printed', () => {
    const kind = (lines: string[][], second: string[][] = []) => {
      const checked = read(notice([...lines, ['Tax', 'year', '2024']], second), { kind: { raw_text: 'Notice of reassessment', word_ids: ['w0'], confidence: 0.9 } });
      return { facts: named(checked, 'noa.kind'), outcome: checked.singles['noa.kind'] };
    };
    assert.deepEqual(kind([['Notice', 'of', 'assessment']]), { facts: [['assessment', null]], outcome: 'kept' });
    assert.deepEqual(kind([['Notice', 'of', 'reassessment']]).facts, [['reassessment', null]]);
    assert.deepEqual(kind([['Avis', 'de', 'nouvelle', 'cotisation']]).facts, [['reassessment', null]]);
    assert.deepEqual(kind([['Avis', 'de', 'cotisation']]).facts, [['assessment', null]]);
    // among other words on its line, and printed again on a second page
    assert.deepEqual(kind([['Your', 'notice', 'of', 'assessment', 'for', 'this', 'year']], [['Notice', 'of', 'assessment']]).facts, [['assessment', null]]);
    // both kinds printed: which is this notice's isn't sure
    for (const two of [kind([['Notice', 'of', 'reassessment'], ['It', 'replaces', 'your', 'notice', 'of', 'assessment']]), kind([['Notice', 'of', 'reassessment']], [['Notice', 'of', 'assessment']])]) {
      assert.deepEqual(two.facts, []);
      assert.ok(['twoPages', 'evidenceMismatch', 'unreadableValue'].includes(two.outcome), two.outcome);
    }
    // no title, or its words not side by side: nothing, whatever an answer says
    assert.deepEqual(kind([['Notice', 'details']]), { facts: [], outcome: 'notPrinted' });
    assert.deepEqual(kind([['Notice', 'of', 'your', 'assessment']]), { facts: [], outcome: 'notPrinted' });
  });

  it('tries the row book again without one lead word and a colon, and never without more', () => {
    const rows = (lines: string[][]) =>
      read(notice([...HEAD, ...lines]))
        .facts.filter((fact) => fact.fieldName.startsWith('noa.row_'))
        .map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]);
    assert.deepEqual(rows([['Minus:', 'Excess', 'contributions', '55.00']]), [['noa.row_excess_contributions', '55.00', null]]);
    assert.deepEqual(rows([['Plus:', 'FHSA', 'participation', 'room', 'for', '2025', '2,400.00']]), [['noa.row_fhsa_participation_room_for', '2400.00', UNCONFIRMED_ROW_HOLD]]);
    assert.deepEqual(rows([['Equals:', 'Balance', 'due', '12.00', 'DR']]), [['noa.row_balance_due', '12.00', null]]);
    // no match without the lead word: the full printed label, held as unknown
    assert.deepEqual(rows([['Minus:', 'Some', 'thing', '5.00']]), [['noa.row_unknown_label_p1_3', '5.00', UNKNOWN_LABEL_HOLD]]);
    // never more than one word dropped, never a word without its colon, never a glued one
    assert.deepEqual(rows([['Net', 'Minus:', 'Excess', 'contributions', '1.00']]), [['noa.row_unknown_label_p1_3', '1.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(rows([['Minus:', 'Plus:', 'Excess', 'contributions', '2.00']]), [['noa.row_unknown_label_p1_3', '2.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(rows([['Minus', 'Excess', 'contributions', '3.00']]), [['noa.row_unknown_label_p1_3', '3.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(rows([['Minus:Excess', 'contributions', '4.00']]), [['noa.row_unknown_label_p1_3', '4.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(rows([['Minus:', '2,400.00']]), [['noa.row_unknown_label_p1_3', '2400.00', UNKNOWN_LABEL_HOLD]]);
    // only a sum word is dropped: another word before a label may change what it means
    assert.deepEqual(rows([['Estimated:', 'Balance', 'due', '6.00']]), [['noa.row_unknown_label_p1_3', '6.00', UNKNOWN_LABEL_HOLD]]);
    // every sum word of the list
    assert.deepEqual(rows([['Less:', 'Excess', 'contributions', '7.00']]), [['noa.row_excess_contributions', '7.00', null]]);
    assert.deepEqual(rows([['Add:', 'Excess', 'contributions', '8.00']]), [['noa.row_excess_contributions', '8.00', null]]);
    // a lettered row keeps its lead word: its label stays as printed, held as unknown
    assert.deepEqual(rows([['A', 'Minus:', 'Excess', 'contributions', '9.00']]), [['noa.row_unknown_label_p1_3', '9.00', `${LETTERED_ROW_HOLD} ${UNKNOWN_LABEL_HOLD}`]]);
    assert.deepEqual(rows([['Minus:', 'A', 'Excess', 'contributions', '9.50']]), [['noa.row_unknown_label_p1_3', '9.50', UNKNOWN_LABEL_HOLD]]);
    // a known label keeps its bare-number hold under a lead word
    assert.deepEqual(rows([['Minus:', 'Balance', 'due', '2025']]), [['noa.row_balance_due', '2025.00', BARE_NUMBER_HOLD]]);
  });

  it('keeps a row with an unknown label printed before a code on its line, held (CR-2’s gap on #880)', () => {
    const checked = read(notice([...HEAD, ['Some', 'thing', '12.00', '15000', 'Total', 'income', '62,000']]));
    assert.deepEqual(named(checked, 'noa.row_unknown_label_p1_3'), [['12.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(named(checked, 'noa.line_15000_total_income'), [['62000.00', null]]);
  });

  it('holds a lettered row and a row whose label is not confirmed, with their own reasons', () => {
    const checked = read(
      notice([
        ...HEAD,
        ['A', 'Excess', 'contributions', '100.00'],
        ['FHSA', 'participation', 'room', 'for', '2025', '2,400.00'],
        ['Excess', 'contributions', '55.00'],
      ]),
    );
    assert.deepEqual(named(checked, 'noa.row_excess_contributions'), [
      ['100.00', LETTERED_ROW_HOLD],
      ['55.00', null],
    ]);
    assert.deepEqual(named(checked, 'noa.row_fhsa_participation_room_for'), [['2400.00', UNCONFIRMED_ROW_HOLD]]);
  });

  const statementRows = (lines: string[][]) =>
    read(notice([...HEAD, ...lines]), TAX_YEAR)
      .facts.filter((fact) => fact.fieldName.startsWith('noa.row_'))
      .map((fact) => [fact.fieldName.slice('noa.row_'.length), fact.holdReason, fact.column?.kind === 'printed' ? fact.column.year : null]);

  it('keeps each row of the RRSP statement under its own label, with no hold for the label, filed under the year its label prints (#971)', () => {
    assert.deepEqual(
      statementRows(STATEMENT.map(([line]) => line)),
      STATEMENT.map(([, name, year]) => [name, null, year]),
    );
  });

  it('reads the same statement rows whatever the year in the label, glued to the word before it or not (#971)', () => {
    for (const year of ['2019', '2031']) {
      assert.deepEqual(statementRows([['Minus', 'allowable', 'RRSP', 'contributions', 'deducted', 'for', year, '2,000']]), [['minus_allowable_rrsp_contributions_deducted_for', null, Number(year)]]);
      assert.deepEqual(statementRows([['Minus', 'allowable', 'RRSP', 'contributions', 'deducted', `for${year}`, '2,000']]), [['minus_allowable_rrsp_contributions_deducted_for', null, Number(year)]]);
    }
  });

  // CR-2's P2-1 on #975: which of two years the amount is for isn't sure
  it('holds a statement row whose label prints two years, in either order, and files it under neither (#971)', () => {
    const room = ['Unused', 'RRSP', 'deduction', 'room', 'at', 'the', 'end', 'of'];
    for (const years of [['2023', '2024'], ['2024', '2023'], ['2023', '(2024)']]) {
      assert.deepEqual(statementRows([[...room, ...years, '9,000']]), [['unused_rrsp_deduction_room_at_the_end_of', UNKNOWN_LABEL_HOLD, null]]);
    }
    // the limit's own row with next year second: no row and no single field stored clean under it
    const checked = read(notice([...HEAD, ['Equals', 'RRSP', 'deduction', 'limit', 'for', '2024', '2025', '10,000']]), TAX_YEAR);
    assert.deepEqual(named(checked, 'noa.row_equals_rrsp_deduction_limit_for'), [['10000.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(named(checked, 'noa.rrsp_deduction_limit').filter(([, hold]) => hold === null), []);
  });

  // CR-2's P2-2 on #975: a label's own year follows "for", "of" or "in", alone or glued to it
  it('takes no year from a year printed after a label that has none (#971)', () => {
    for (const [line, name] of [
      [['Pension', 'adjustment', '(PA)', '2025', '1,200'], 'pension_adjustment_pa'],
      [['Previous', 'account', 'balance', '2025', '300.00', 'DR'], 'previous_account_balance'],
      [['Minus', 'prescribed', 'amount', 'for', 'connected', 'persons', '2025', '600'], 'minus_prescribed_amount_for_connected_persons'],
    ] as const) {
      assert.deepEqual(statementRows([[...line]]), [[name, null, null]]);
    }
    // glued to a word that is no "for": a number in the label, held as one always was
    const [glued] = statementRows([['Pension', 'adjustment', '(PA)2025', '1,200']]);
    assert.equal(glued?.[2] ?? null, null);
    assert.notEqual(glued?.[1] ?? 'no row', null);
    for (const lead of ['for', 'of', 'in', 'For']) {
      assert.equal(labelYear([{ text: 'room' }, { text: lead }, { text: '2025' }]), 2025);
      assert.equal(labelYear([{ text: 'room' }, { text: `${lead}2025` }]), 2025);
    }
    assert.equal(labelYear([{ text: 'room' }, { text: '2025' }]), undefined);
    assert.equal(labelYear([{ text: 'for' }, { text: 'room2025' }]), undefined);
  });

  it('takes no year from a last word that only holds a year, and holds that row (#971)', () => {
    const [row] = statementRows([['Your', 'available', 'RRSP', 'contribution', 'room', 'for', '2025-26', '10,000']]);
    assert.equal(row?.[2] ?? null, null);
    assert.notEqual(row?.[1] ?? 'no row', null);
    assert.equal(labelYear([{ text: 'for' }, { text: '2025-26' }]), undefined);
  });

  // a row under a line number answers for the notice's year: its label's year is never taken
  it('files a row with a line number under no label year (#971)', () => {
    const words = wordsOf(notice([...HEAD, ['RRSP', 'deduction', 'limit', 'for', '2025', '43500', '100.00']]));
    const cell = (raw_text: string, word_ids: string[]) => ({ raw_text, word_ids });
    const none = cell('', []);
    const row = { section: none, line_code: cell('43500', ['w11']), item: none, description: cell('RRSP deduction limit for 2025', ['w6', 'w7', 'w8', 'w9', 'w10']), amount: cell('100.00', ['w12']), cr_dr: none, confidence: 0.9 };
    const [fact] = checkFacts({ ...TAX_YEAR, lines: [row] }, NOA, words).facts.filter((one) => one.extractedValue === '100.00');
    assert.equal(fact?.fieldName, 'noa.line_43500_total_payable');
    assert.equal(fact?.column, undefined);
  });

  // CR-2's P2-3 on #975: main held the "Equals" row, so somebody looked when the two disagreed
  it('holds both limit rows for one year when their amounts differ, and neither when they agree or are for two years (#971)', () => {
    const limits = (first: string, second: string, secondYear = '2025') =>
      statementRows([
        ['Equals', 'RRSP', 'deduction', 'limit', 'for', '2025', first],
        ['RRSP', 'deduction', 'limit', 'for', secondYear, second],
      ]);
    assert.deepEqual(limits('10,000', '9,000'), [
      ['equals_rrsp_deduction_limit_for', LIMIT_ROWS_DIFFER_HOLD, 2025],
      ['rrsp_deduction_limit_for', LIMIT_ROWS_DIFFER_HOLD, 2025],
    ]);
    assert.deepEqual(limits('10,000', '10,000').map(([, hold]) => hold), [null, null]);
    assert.deepEqual(limits('10,000', '9,000', '2026').map(([, hold, year]) => [hold, year]), [[null, 2025], [null, 2026]]);
  });

  it('still holds a statement row for every other reason, and a near label as unknown (#971)', () => {
    // a letter before it, a bare year in the amount's place, a second number in the label
    assert.deepEqual(statementRows([['A', 'Pension', 'adjustment', '(PA)', '1,200']]), [['pension_adjustment_pa', LETTERED_ROW_HOLD, null]]);
    assert.deepEqual(statementRows([['Pension', 'adjustment', '(PA)', '2024']]), [['pension_adjustment_pa', BARE_NUMBER_HOLD, null]]);
    assert.notEqual(statementRows([['Pension', 'adjustment', '(PA)', '12', '1,200']])[0]?.[1] ?? 'no row', null);
    // one word off the statement's wording: not known, and no year taken from it
    assert.deepEqual(statementRows([['Minus', 'allowable', 'TFSA', 'contributions', 'deducted', 'for', '2024', '2,000']]), [['unknown_label_p1_3', UNKNOWN_LABEL_HOLD, null]]);
    // an unconfirmed label keeps its hold and takes no year
    assert.deepEqual(statementRows([['FHSA', 'participation', 'room', 'for', '2025', '2,400.00']]), [['fhsa_participation_room_for', UNCONFIRMED_ROW_HOLD, null]]);
  });

  it('reads no row from a code named in a sentence, a code with no amount, or a label with nothing after it', () => {
    const checked = read(
      notice([
        ...HEAD,
        ['We', 'changed', 'line', '23600', 'to', '57,000'],
        ['Amount', 'from', 'line', '26000', '57,000'],
        ['See', 'your', 'return', 'at', '15000'],
        ['Balance', 'due'],
        ['43500', 'Total', 'payable'],
      ]),
    );
    assert.deepEqual(
      checked.facts.filter((fact) => fact.holdReason === null).map((fact) => fact.fieldName),
      ['noa.kind', 'noa.tax_year'],
    );
    assert.deepEqual(named(checked, 'noa.row_balance_due'), []);
  });

  it('holds a row with no code whose label carries another number', () => {
    const checked = read(notice([...HEAD, ['Balance', 'due', '30', '12,345.67']]));
    const facts = checked.facts.filter((fact) => fact.fieldName.startsWith('noa.row_'));
    assert.equal(facts.filter((fact) => fact.holdReason === null).length, 0);
    assert.equal(checked.facts.some((fact) => fact.extractedValue === '12345.67' && fact.holdReason === null), false);
  });

  it('holds both prints of a code printed twice with two amounts, and never keeps the income that is its row', () => {
    const first = [...HEAD, ['15000', 'Total', 'income', '62,000'], ['23600', 'Net', 'income', '57,000']];
    const again = ['15000', 'Total', 'income', '63,000'];
    for (const pages of [notice(first, [again]), notice([...first, again])]) {
      const checked = read(pages, TAX_YEAR);
      assert.deepEqual(
        named(checked, 'noa.line_15000_total_income').map(([value, hold]) => [value, hold]),
        [
          ['62000.00', ROW_PRINTED_TWICE_HOLD],
          ['63000.00', ROW_PRINTED_TWICE_HOLD],
        ],
      );
      // dropped here, and held empty with why by the run (extract-document)
      assert.deepEqual(named(checked, 'noa.total_income'), []);
      assert.ok(['twoPages', 'evidenceMismatch', 'unreadableValue'].includes(checked.singles['noa.total_income']), checked.singles['noa.total_income']);
      assert.deepEqual(named(checked, 'noa.net_income'), [['57000.00', null]]);
    }
  });

  it('reads the RRSP limit only from its own label line for the year after the tax year, and never keeps one of two that differ', () => {
    const limit = (second: string[][], third: string[][] = [], head: string[][] = HEAD) => {
      const checked = read([rulePage(1, head), rulePage(2, second), ...(third.length === 0 ? [] : [rulePage(3, third)])]);
      return { facts: named(checked, 'noa.rrsp_deduction_limit'), outcome: checked.singles['noa.rrsp_deduction_limit'], clean: checked.facts.filter((fact) => fact.holdReason === null).map((fact) => fact.extractedValue) };
    };
    const NO_YEAR = [['Notice', 'of', 'assessment']];
    const next = ['RRSP', 'deduction', 'limit', 'for', '2025', '18,500'];
    const last = ['RRSP', 'deduction', 'limit', 'for', '2024', '17,000'];
    const later = ['RRSP', 'deduction', 'limit', 'for', '2026', '33,810'];
    assert.deepEqual(limit([next, last]).facts, [['18500.00', null]]);
    assert.deepEqual(limit([last], [next]).facts, [['18500.00', null]]);
    // a later year's line never beats the next year's
    assert.deepEqual(limit([next, later]).facts, [['18500.00', null]]);
    assert.deepEqual(limit([later, last], [next]).facts, [['18500.00', null]]);
    // the year glued to "for", as OCR prints it; words before the label; a dollar sign as its own word
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', 'for2025', '18,500']]).facts, [['18500.00', null]]);
    assert.deepEqual(limit([['Your', 'RRSP', 'deduction', 'limit', 'for', '2025', '18,500']]).facts, [['18500.00', null]]);
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', 'for', '2025', '$', '18,500']]).facts, [['18500.00', null]]);
    // the same year on two lines with two amounts, on one page or two: which is the limit isn't sure
    const other = ['RRSP', 'deduction', 'limit', 'for', '2025', '19,000'];
    for (const twice of [limit([next, other]), limit([next], [other])]) {
      assert.deepEqual(twice.facts, []);
      assert.ok(['twoPages', 'evidenceMismatch', 'unreadableValue'].includes(twice.outcome), twice.outcome);
    }
    // only another year's line: not this notice's new limit
    assert.deepEqual([limit([last]).facts, limit([last]).outcome], [[], 'notPrinted']);
    assert.deepEqual([limit([later]).facts, limit([later]).outcome], [[], 'notPrinted']);
    assert.deepEqual(limit([['Thank', 'you']]), { facts: [], outcome: 'notPrinted', clean: ['assessment', '2024'] });
    // a label line with no year is no limit line, alone or beside one that has its year
    const noYear = ['RRSP', 'deduction', 'limit', '9,999'];
    assert.deepEqual(limit([noYear]).facts, []);
    assert.deepEqual(limit([noYear, next]).facts, [['18500.00', null]]);
    // nor a line whose label only starts as the limit's, though it ends at the year
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', 'for', 'earned', 'income', 'in', '2025', '9,000']]).facts, []);
    // nor one whose label doesn't end at a year, with or without a tax year read
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', 'for', '-', '9,999']]).facts, []);
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', 'for', '-', '9,999']], [], NO_YEAR).facts, []);
    // nor is a line that also carries a code
    assert.deepEqual(limit([[...next, '15000', 'Total', 'income', '62,000']]).facts, []);
    // another number in the label: not the limit's own line (CR-2's gap on #880)
    assert.deepEqual(limit([['RRSP', 'deduction', 'limit', '(18%)', 'for', '2025', '18,500']]).facts, []);
    // no tax year printed: one label line is held for its year, two that differ are not kept
    assert.deepEqual(limit([next], [], NO_YEAR).facts, [['18500.00', NO_TAX_YEAR_HOLD]]);
    assert.deepEqual(limit([next, last], [], NO_YEAR).facts, []);
    // two tax-year prints that differ: no tax year is kept, and the limit is never kept clean
    const TWO_YEARS = [...HEAD, ['Tax', 'year', '2023']];
    assert.deepEqual(limit([next], [], TWO_YEARS).facts, [['18500.00', NO_TAX_YEAR_HOLD]]);
    assert.deepEqual(limit([last], [], TWO_YEARS).facts, [['17000.00', NO_TAX_YEAR_HOLD]]);
    assert.deepEqual(limit([next, last], [], TWO_YEARS).facts, []);
    // a tax year named only in a sentence is no tax year: the limit for the year after it is held
    // (CR-2's N1 on #882). Beside the label line, the sentence changes nothing
    const SENTENCE = ['A', 'loss', 'from', 'tax', 'year', '2023'];
    const said = limit([last], [], [...NO_YEAR, SENTENCE]);
    assert.deepEqual([said.facts, said.clean.includes('2023')], [[['17000.00', NO_TAX_YEAR_HOLD]], false]);
    const both = limit([next, last], [], [...HEAD, SENTENCE]);
    assert.deepEqual([both.facts, both.clean.includes('2024'), both.clean.includes('2023')], [[['18500.00', null]], true, false]);
    // the tax year is the rules', whatever an answer says: the limit follows the printed year
    const answered = read([rulePage(1, HEAD), rulePage(2, [next, later])], { tax_year: { raw_text: '2025', word_ids: ['w5'], confidence: 0.9 } });
    assert.deepEqual([named(answered, 'noa.tax_year'), named(answered, 'noa.rrsp_deduction_limit')], [[['2024', null]], [['18500.00', null]]]);
  });

  it('never reads the RRSP limit from a sentence that names it (CR-2’s C1 on #880)', () => {
    const limit = (lines: string[][]) => {
      const checked = read([rulePage(1, HEAD), rulePage(2, lines)], TAX_YEAR);
      return { facts: named(checked, 'noa.rrsp_deduction_limit'), clean: checked.facts.filter((fact) => fact.holdReason === null).map((fact) => fact.extractedValue) };
    };
    const real = ['RRSP', 'deduction', 'limit', 'for', '2025', '18,500'];
    const mayChange = ['Your', 'RRSP', 'deduction', 'limit', 'for', '2025', 'may', 'change', 'before', '2025'];
    const seePage = ['Your', 'RRSP', 'deduction', 'limit', 'for', '2025', 'see', 'page', '3'];
    const atMost = ['The', 'RRSP', 'deduction', 'limit', 'for', '2026', 'is', 'at', 'most', '33,810'];
    assert.deepEqual(limit([mayChange]), { facts: [], clean: ['assessment', '2024'] });
    assert.deepEqual(limit([seePage]), { facts: [], clean: ['assessment', '2024'] });
    assert.deepEqual(limit([['Your', 'RRSP', 'deduction', 'limit', 'for', '2025', 'is', '$18,500.']]), { facts: [], clean: ['assessment', '2024'] });
    // beside the real line, the real limit is read and the sentence's number is never stored clean
    for (const sentence of [mayChange, seePage, atMost]) {
      const both = limit([sentence, real]);
      assert.deepEqual(both.facts, [['18500.00', null]]);
      assert.deepEqual(both.clean, ['assessment', '2024', '18500.00', '18500.00']);
    }
  });

  it('reads the notice that prints the label before the code as the recorded answer read it, but for the rows off the row book', () => {
    const words = wordsOf(SYNTHETIC_NOA_PAGES);
    const ai = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, words);
    const { kind, tax_year, taxpayer_name } = SYNTHETIC_NOA_ANSWER;
    const rules = checkFacts({ kind, tax_year, taxpayer_name, ...NOA.ruleAnswer?.read(words) }, NOA, words);
    // the labels this notice prints that the row book doesn't have: the rules keep each under its own words, held
    const offBook = ['refund_from_this_assessment', 'balance_from_previous_assessment', 'account_balance', 'unused_rrsp_contributions', 'available_contribution_room'].map((label) => `noa.row_${label}`);
    for (const fieldName of offBook) assert.equal(NOA_ROW_BOOK.label(fieldName.slice('noa.row_'.length)), undefined, fieldName);
    const held = (fact: CheckedFact): CheckedFact => (offBook.includes(fact.fieldName) ? { ...fact, holdReason: fact.holdReason === null ? UNKNOWN_LABEL_HOLD : `${fact.holdReason} ${UNKNOWN_LABEL_HOLD}` } : fact);
    assert.deepEqual(shown(rules.facts).sort(), shown(ai.facts.map(held)).sort());
    assert.deepEqual(rules.singles, ai.singles);
    // the refund is a rule field now (#879), the same on both
    assert.deepEqual(compareNoticeRows(ai.facts, rules.facts, 'noa'), { same: 13, differ: 0, holdOnly: offBook.length, onlyAi: 0, onlyRules: 0 });
  });

  it('counts where two readings differ, by field name only', () => {
    const fact = (fieldName: string, extractedValue: string, holdReason: string | null = null) => ({ fieldName, extractedValue, holdReason }) as CheckedFact;
    const ai = [fact('noa.line_15000_total_income', '1.00'), fact('noa.row_balance_due', '2.00'), fact('noa.total_income', '1.00'), fact('noa.taxpayer_name', 'A B'), fact('noa.row_refund', '5.00')];
    const rules = [fact('noa.line_15000_total_income', '1.00'), fact('noa.row_balance_due', '2.00', 'held'), fact('noa.total_income', '3.00'), fact('noa.line_23600_net_income', '4.00')];
    assert.deepEqual(compareNoticeRows(ai, rules, 'noa'), { same: 1, differ: 1, holdOnly: 1, onlyAi: 1, onlyRules: 1 });
  });

  it('asks the AI for no row and none of the fields the rules read', () => {
    const asked = withoutRuleRead(NOA);
    assert.deepEqual(
      asked.singleFields.map((field) => field.key),
      ['taxpayer_name'],
    );
    assert.deepEqual(Object.keys(answerSchema(asked).properties ?? {}).sort(), ['taxpayer_name']);
    assert.equal('lines' in (answerSchema(NOA).properties ?? {}), true);
    assert.ok(asked.maxOutputTokens < NOA.maxOutputTokens);
    for (const key of NOA_RULE_FIELDS) assert.equal(asked.instructions.includes(key), false, key);
    assert.equal(/\brow|\blines\b/i.test(asked.instructions), false);
    // a family with no rule reading is asked as it always was
    assert.equal(withoutRuleRead(SCHEMA_PACK.T1), SCHEMA_PACK.T1);
    assert.equal(SCHEMA_PACK.T1.ruleAnswer, undefined);
    assert.equal(SCHEMA_PACK.T2.ruleAnswer, undefined);
  });
});

// #1026: a notice row's field name comes from the row book, never from words only the page prints.
// A person's name (made up here: "Zorblax Quillfeather") on a label row reaches no field name.
describe('a notice row’s field name never carries a word off the page that the book doesn’t print', () => {
  const rowNamesOf = (checked: CheckedFacts) => checked.facts.map((fact) => fact.fieldName).filter((name) => /^noa\.(row|line)_/.test(name));
  const noName = (names: readonly string[]) => assert.equal(names.some((name) => /zorblax|quillfeather/.test(name)), false, names.join(' '));

  it('names a label row with a name in it by its place among the unknown labels, held, as the rules read it', () => {
    const checked = read(notice([...HEAD, ['Zorblax', 'Quillfeather', 'charge', '99.00'], ['Quillfeather', 'thing', '40.00', 'DR']]), TAX_YEAR);
    noName(rowNamesOf(checked));
    assert.deepEqual(named(checked, 'noa.row_unknown_label_p1_3'), [['99.00', UNKNOWN_LABEL_HOLD]]);
    assert.deepEqual(named(checked, 'noa.row_unknown_label_p1_4'), [['40.00', UNKNOWN_LABEL_HOLD]]);
  });

  it('names a coded row by the book, whatever words the page prints before its code', () => {
    const checked = read(notice([...HEAD, ['Zorblax', '15000', 'Total', 'income', '62,000']]), TAX_YEAR);
    noName(rowNamesOf(checked));
    assert.deepEqual(named(checked, 'noa.line_15000_total_income'), [['62000.00', null]]);
  });

  it('names the model’s label row with a name in it the same way, and a label the book has exactly by its words', () => {
    const words = wordsOf(notice([...HEAD, ['Zorblax', 'Quillfeather', '99.00'], ['Balance', 'due', '12.00', 'DR']]));
    const cell = (rawText: string, ids: string[]) => ({ raw_text: rawText, word_ids: ids });
    const row = (description: ReturnType<typeof cell>, amount: ReturnType<typeof cell>) => noticeRow({ description, amount });
    const checked = checkFacts({ ...TAX_YEAR, lines: [row(cell('Zorblax Quillfeather', ['w6', 'w7']), cell('99.00', ['w8'])), row(cell('Balance due', ['w9', 'w10']), cell('12.00', ['w11']))] }, NOA, words);
    const names = rowNamesOf(checked);
    noName(names);
    assert.ok(names.includes('noa.row_unknown_label_p1_3'), names.join(' '));
    assert.ok(names.includes('noa.row_balance_due'), names.join(' '));
  });
});

// #1026 (the team’s rulings on #1027): an unknown row's name is its printed place, the same whoever reads
// it and whichever pages are read with it; its printed words are shown beside it, never in its name;
// and the AI's is held as the rules' is, so neither side shows it as a clean value alone.
describe('a notice row named by its printed place', () => {
  const PAGE_2 = [['Zorblax', 'Quillfeather', 'charge', '99.00'], ['Balance', 'due', '12.00', 'DR']];
  const cell = (rawText: string, ids: string[]) => ({ raw_text: rawText, word_ids: ids });
  const idsOf = (words: DocumentWords, ...texts: string[]) => texts.map((text) => words.words.find((word) => word.text === text)?.id ?? '');
  const aiRows = (words: DocumentWords) => ({
    ...TAX_YEAR,
    lines: [noticeRow({ description: cell('Zorblax Quillfeather charge', idsOf(words, 'Zorblax', 'Quillfeather', 'charge')), amount: cell('99.00', idsOf(words, '99.00')) })],
  });
  const unknownOf = (checked: CheckedFacts) => checked.facts.filter((fact) => fact.fieldName.startsWith('noa.row_unknown_label_'));

  // ruling B (PM, 11-20): a row the book names shows its printed words too
  it('shows the printed words beside the value, never in the name, for every row', () => {
    const checked = read(notice(HEAD, PAGE_2), TAX_YEAR);
    assert.deepEqual(unknownOf(checked).map((fact) => [fact.fieldName, fact.fieldLabel, fact.holdReason]), [['noa.row_unknown_label_p2_1', 'Zorblax Quillfeather charge', UNKNOWN_LABEL_HOLD]]);
    assert.equal(named(checked, 'noa.row_balance_due').length, 1);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.row_balance_due')?.fieldLabel, 'Balance due');
  });

  it('gives the AI’s row and the rules’ row one name, whichever pages are read with it', () => {
    const whole = wordsOf(notice(HEAD, PAGE_2));
    const alone = wordsOf([rulePage(2, PAGE_2)]);
    const ai = checkFacts(aiRows(whole), NOA, whole);
    const rules = read(notice(HEAD, PAGE_2), TAX_YEAR);
    const aiAlone = checkFacts(aiRows(alone), NOA, alone);
    for (const checked of [ai, rules, aiAlone]) assert.deepEqual(unknownOf(checked).map((fact) => fact.fieldName), ['noa.row_unknown_label_p2_1']);
    // held on both sides: the compare finds the one row on both, never on one side alone
    assert.deepEqual(unknownOf(ai).map((fact) => fact.holdReason), [UNKNOWN_LABEL_HOLD]);
    const counts = compareNoticeRows(unknownOf(ai), unknownOf(rules), 'noa');
    assert.deepEqual([counts.same, counts.onlyAi, counts.onlyRules], [1, 0, 0]);
  });

  // N1 (CR-2 on #1027): the number counts the numbers printed before the label's left edge, read from
  // the page, so it is the same whichever rows a reader met first, or whether it met the other at all
  it('numbers a second unknown label on a printed line by where it starts on the line', () => {
    const words = wordsOf(notice([...HEAD, ['Zorblax', '99.00', 'Quillfeather', '40.00']]));
    const row = (label: string, amount: string) => noticeRow({ description: cell(label, idsOf(words, label)), amount: cell(amount, idsOf(words, amount)) });
    const both = checkFacts({ ...TAX_YEAR, lines: [row('Zorblax', '99.00'), row('Quillfeather', '40.00')] }, NOA, words);
    const PLACES = [['noa.row_unknown_label_p1_3', 'Zorblax'], ['noa.row_unknown_label_p1_3_2', 'Quillfeather']];
    assert.deepEqual(unknownOf(both).map((fact) => [fact.fieldName, fact.fieldLabel]), PLACES);
    const reversed = checkFacts({ ...TAX_YEAR, lines: [row('Quillfeather', '40.00'), row('Zorblax', '99.00')] }, NOA, words);
    assert.deepEqual(unknownOf(reversed).map((fact) => [fact.fieldName, fact.fieldLabel]), [PLACES[1], PLACES[0]]);
    const secondAlone = checkFacts({ ...TAX_YEAR, lines: [row('Quillfeather', '40.00')] }, NOA, words);
    assert.deepEqual(unknownOf(secondAlone).map((fact) => [fact.fieldName, fact.fieldLabel]), [PLACES[1]]);
  });

  // CR-2 B1 on #1027: a name that is also a word the book prints ("Green") names no row either; only
  // the book's exact label does
  it('names a label with a name in it by its place, even when every word of it is a book word', () => {
    const checked = read(notice([...HEAD, ['Green', 'account', 'balance', '12.00', 'CR']]), TAX_YEAR);
    assert.deepEqual(unknownOf(checked).map((fact) => [fact.fieldName, fact.fieldLabel, fact.holdReason]), [['noa.row_unknown_label_p1_3', 'Green account balance', UNKNOWN_LABEL_HOLD]]);
    assert.equal(checked.facts.some((fact) => /green/.test(fact.fieldName)), false);
    assert.equal(named(read(notice([...HEAD, ['Balance', 'due', '12.00', 'DR']]), TAX_YEAR), 'noa.row_balance_due').length, 1);
  });

  // L2's count of stored notices (#1027 follow-up): two printed wordings the book has, longer than the
  // five standard ones. Each keeps the name it is stored under, clean, on either reader; the RRSP one
  // whatever year it ends in. A name word added, or put in the year's place, names no row.
  const RRSP = ['Unused', 'RRSP', 'contributions', 'previously', 'reported', 'and', 'available', 'to', 'deduct', 'for'];
  const RRSP_NAME = 'noa.row_unused_rrsp_contributions_previously_reported_and_available_to_deduct_for';
  const rowsOf = (checked: CheckedFacts) => checked.facts.filter((fact) => fact.fieldName.startsWith('noa.row_')).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason, fact.fieldLabel]);
  const bothReaders = (line: string[], label: string[], amount: string) => {
    const words = wordsOf(notice([...HEAD, line]));
    const ai = checkFacts({ ...TAX_YEAR, lines: [noticeRow({ description: cell(label.join(' '), idsOf(words, ...label)), amount: cell(amount, idsOf(words, amount)) })] }, NOA, words);
    return [rowsOf(read(notice([...HEAD, line]), TAX_YEAR)), rowsOf(ai)];
  };

  it('keeps the stored name, clean, for the two longer wordings on stored notices, the RRSP one with any year', () => {
    const balance = ['Previous', 'account', 'balance'];
    // ruling B: each shows its printed words beside it
    for (const rows of bothReaders([...balance, '300.00', 'DR'], balance, '300.00')) assert.deepEqual(rows, [['noa.row_previous_account_balance', '300.00', null, 'Previous account balance']]);
    for (const year of ['1990', '2025', '2099']) {
      for (const rows of bothReaders([...RRSP, year, '1,500.00'], [...RRSP, year], '1,500.00')) assert.deepEqual(rows, [[RRSP_NAME, '1500.00', null, [...RRSP, year].join(' ')]], year);
    }
  });

  it('names neither wording’s row when a name is added to it or sits in the year’s place', () => {
    const place = (value: string, shown: string) => [['noa.row_unknown_label_p1_3', value, UNKNOWN_LABEL_HOLD, shown]];
    const balanceWith = (word: string) => ['Previous', 'account', 'balance', word];
    // a month's name ending a label is a word of it (#1030): held by its place on both readers
    for (const [label, amount, value] of [
      [balanceWith('Zorblax'), '300.00', '300.00'],
      [balanceWith('May'), '300.00', '300.00'],
      [[...RRSP, 'Green'], '1,500.00', '1500.00'],
    ] as const) {
      const [rules, ai] = bothReaders([...label, amount], [...label], amount);
      assert.deepEqual(rules, place(value, label.join(' ')), label.join(' '));
      assert.deepEqual(ai, place(value, label.join(' ')), label.join(' '));
    }
  });
});

// #1030: a month's name in a row's label ("Interest May") never takes the row or its amount away.
// Before a day or a year it is a date's, and that line is still no row. Every value is made up.
describe('a notice row whose label holds a month’s name', () => {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec'];
  const rows = (lines: string[][]) =>
    read(notice([...HEAD, ...lines]), TAX_YEAR)
      .facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName))
      .map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason, fact.fieldLabel]);
  const held = (value: string, label: string, line = 3) => ['noa.row_unknown_label_p1_' + String(line), value, UNKNOWN_LABEL_HOLD, label];

  it('keeps a row whose label ends in any month’s name, held with its amount shown, with a side or without', () => {
    for (const month of MONTHS) {
      assert.deepEqual(rows([['Interest', month, '300.00', 'DR'], ['Charge', month, '1,250.00']]), [held('300.00', `Interest ${month}`), held('1250.00', `Charge ${month}`, 4)], month);
    }
  });

  it('keeps "Interest May" and "Account balance May", held, and a short whole amount after a month too', () => {
    assert.deepEqual(rows([['Interest', 'May', '12.00', 'CR']]), [held('12.00', 'Interest May')]);
    assert.deepEqual(rows([['Account', 'balance', 'May', '904.11', 'CR']]), [held('904.11', 'Account balance May')]);
    assert.deepEqual(rows([['Previous', 'account', 'balance', 'May', '300.00', 'DR']]), [held('300.00', 'Previous account balance May')]);
    // no day is 300, and no year: an amount, so a row
    assert.deepEqual(rows([['Interest', 'May', '300']]), [held('300.00', 'Interest May')]);
  });

  it('keeps a row whose label prints a date, its day and its year never read as a second amount', () => {
    assert.deepEqual(rows([['Interest', 'from', 'March', '1', 'to', 'March', '31', '45.10']]), [held('45.10', 'Interest from March 1 to March 31')]);
    assert.deepEqual(rows([['Payment', 'received', 'May', '15,', '2024', '1,200.00']]), [held('1200.00', 'Payment received May 15, 2024')]);
  });

  it('still reads a real date as a date: a month’s name before a day or a year with nothing after is no row', () => {
    const dates = [
      ['You', 'paid', 'this', 'on', 'March', '14'],
      ['Payment', 'due', 'May', '15'],
      ['Date', 'issued', 'May', '15,', '2025'],
      ['Paid', 'in', 'June', '2025'],
      ['Notice', 'date', 'Sept', '3'],
      ['Mailed', 'December', '31,', '2024'],
    ];
    assert.deepEqual(rows(dates), []);
    const checked = read(notice([...HEAD, ...dates]), TAX_YEAR);
    assert.equal(checked.dropped.unnamedRow, 0);
    // the amounts counter calls the day beside a month's name a date, as before
    const { counts } = countPrintedAmounts(wordsOf(notice([...HEAD, dates[0]])), checked.facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    assert.equal(counts.notValues.date, 1);
  });

  // #1030's general rule: on every made-up notice here, each amount printed ends as a fact's value,
  // a held one, or a known non-value (a code, a year, a date), never unread
  it('ends every printed amount of each made-up notice as a fact, a hold or a known non-value', () => {
    const unread = (pages: PageWordsFile[]) => {
      const checked = read(pages);
      const { counts } = countPrintedAmounts(wordsOf(pages), checked.facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
      const accounted = counts.read + counts.toCheck + counts.otherYear + Object.values(counts.notValues).reduce((sum, count) => sum + count, 0);
      return { printed: counts.printed, unaccounted: counts.printed - accounted, missed: counts.missed, scratch: counts.scratch, formText: counts.formText };
    };
    const fixtures: Array<[string, PageWordsFile[]]> = [
      ['the rules notice', RULE_NOTICE_PAGES],
      ['the label-first notice', SYNTHETIC_NOA_PAGES],
      ['the RRSP statement', notice([...HEAD, ...STATEMENT.map(([line]) => line)])],
      ['the month rows', notice([...HEAD, ...MONTHS.map((month) => ['Interest', month, '300.00', 'DR'])])],
      ['a dated label', notice([...HEAD, ['Interest', 'from', 'March', '1', 'to', 'March', '31', '45.10'], ['Balance', 'due', '12.00', 'DR']])],
    ];
    for (const [name, pages] of fixtures) {
      const { printed, ...rest } = unread(pages);
      assert.ok(printed > 0, name);
      assert.deepEqual(rest, { unaccounted: 0, missed: 0, scratch: 0, formText: 0 }, name);
    }
  });
});

// #1035: another number in a row's label (no year, no date's day) leaves which number is its amount
// unsure. A line that still ends in cents or a CR or DR is a row's: kept, held, never left unread.
describe('a notice row whose label holds another number', () => {
  const rows = (lines: string[][]) =>
    read(notice([...HEAD, ...lines]), TAX_YEAR)
      .facts.filter((fact) => /^noa\.(line|row)_/.test(fact.fieldName))
      .map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason, fact.fieldLabel]);
  const unsure = (label: string) => ['noa.row_unknown_label_p1_3', '', ROW_MISMATCH_HOLD, label];
  const counted = (lines: string[][]) => {
    const pages = notice([...HEAD, ...lines]);
    const checked = read(pages, TAX_YEAR);
    const { counts } = countPrintedAmounts(wordsOf(pages), checked.facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    return { toCheck: counts.toCheck, date: counts.notValues.date, formText: counts.formText, missed: counts.missed + counts.scratch };
  };

  it('keeps the row, held with no value, when its line ends in cents or a CR or DR, and asks to check both numbers', () => {
    assert.deepEqual(rows([['Charge', '45', 'thing', '12.00']]), [unsure('Charge 45 thing')]);
    assert.deepEqual(rows([['Charge', 'May', '45', 'thing', '12.00']]), [unsure('Charge May 45 thing')]);
    assert.deepEqual(rows([['Charge', '45', 'thing', '1,200', 'DR']]), [unsure('Charge 45 thing')]);
    // the held row covers both numbers: the counter files them to check, never as the form's text
    assert.deepEqual(counted([['Charge', '45', 'thing', '12.00']]), { toCheck: 2, date: 0, formText: 0, missed: 0 });
    assert.deepEqual(counted([['Charge', 'May', '45', 'thing', '12.00']]), { toCheck: 2, date: 0, formText: 0, missed: 0 });
  });

  it('reads a day before its month’s name as the label’s date: the row is held with its amount shown', () => {
    assert.deepEqual(rows([['Balance', 'due', '15', 'May', '12.00']]), [['noa.row_unknown_label_p1_3', '12.00', UNKNOWN_LABEL_HOLD, 'Balance due 15 May']]);
    assert.deepEqual(counted([['Balance', 'due', '15', 'May', '12.00']]), { toCheck: 1, date: 1, formText: 0, missed: 0 });
  });

  // CR-2's N1 on #1036: a number beside a month's name that is a row's amount is never a date
  it('counts a held amount beside a month’s name, with a CR after it, to check, not as a date', () => {
    assert.deepEqual(rows([['Interest', 'May', '25', 'CR']]), [['noa.row_unknown_label_p1_3', '25.00', UNKNOWN_LABEL_HOLD, 'Interest May']]);
    assert.deepEqual(counted([['Interest', 'May', '25', 'CR']]), { toCheck: 1, date: 0, formText: 0, missed: 0 });
  });

  it('still reads no row from a sentence, an address or a reference, and a date stays a date', () => {
    assert.deepEqual(rows([['We', 'sent', 'you', 'a', 'payment', 'of', '250.00'], ['Unit', '12', 'Main', 'Street', '400'], ['Page', '2', 'of', '4'], ['Payment', 'due', 'May', '15']]), []);
    // "May" with its capital beside a day is a date's; "may" in a sentence is a word, as before
    assert.deepEqual(counted([['Payment', 'due', 'May', '15']]), { toCheck: 0, date: 1, formText: 0, missed: 0 });
    assert.deepEqual(counted([['Date', 'issued', 'May', '15,', '2025']]), { toCheck: 0, date: 2, formText: 0, missed: 0 });
    assert.equal(counted([['You', 'may', 'enter', 'up', 'to', 'may', '15']]).date, 0);
  });

  // #1030's every-amount check, on this ticket's shapes
  it('ends every printed amount of a notice with these shapes as a fact, a hold or a known non-value', () => {
    const lines = [['Charge', '45', 'thing', '12.00'], ['Charge', 'May', '45', 'thing', '12.00', 'CR'], ['Balance', 'due', '15', 'May', '12.00'], ['Payment', 'due', 'May', '15'], ['Date', 'issued', 'May', '15,', '2025'], ['Balance', 'due', '40.00', 'DR']];
    const pages = notice([...HEAD, ...lines]);
    const { counts } = countPrintedAmounts(wordsOf(pages), read(pages).facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    const accounted = counts.read + counts.toCheck + counts.otherYear + Object.values(counts.notValues).reduce((sum, count) => sum + count, 0);
    assert.ok(counts.printed > 0);
    assert.deepEqual([counts.printed - accounted, counts.missed, counts.scratch, counts.formText], [0, 0, 0, 0]);
  });
});
