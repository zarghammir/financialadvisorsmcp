// Test support only. A made-up two-page notice of assessment, written by hand for #524: no real
// person, no real values, no real SIN (the identification line holds the gate's mask, as a real
// words file would). It has a refund row, two balance rows with CR or DR, the RRSP deduction limit
// statement and one row printed without its cents.
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SIN_TOKEN } from '../../sin-gate/sin-rule.ts';

type Row = { line: string; words: string[] };

// Each line's words left to right, 0.1 of the page apart; lines 0.05 apart from the top.
const page = (pageNumber: number, rows: Row[]): PageWordsFile => ({
  pageNumber,
  words: rows.flatMap((row, rowIndex) =>
    row.words.map((text, wordIndex) => ({
      text,
      line: row.line,
      boxX: 0.05 + wordIndex * 0.1,
      boxY: 0.05 + rowIndex * 0.05,
      boxWidth: 0.08,
      boxHeight: 0.03,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

// Word ids run over the whole document in page order: w0 to w51 on page 1, w52 to w72 on page 2.
export const SYNTHETIC_NOA_PAGES: PageWordsFile[] = [
  page(1, [
    { line: 'l1', words: ['Notice', 'of', 'assessment'] }, // w0-w2
    { line: 'l2', words: ['Tax', 'year', '2024'] }, // w3-w5
    { line: 'l3', words: ['Name', 'Avery', 'Testcase'] }, // w6-w8
    { line: 'l4', words: ['Social', 'insurance', 'number', SIN_TOKEN] }, // w9-w12
    { line: 'l5', words: ['Tax', 'assessment', 'summary'] }, // w13-w15
    { line: 'l6', words: ['Total', 'income', '15000', '62,000.00'] }, // w16-w19
    { line: 'l7', words: ['Net', 'income', '23600', '57,000.00'] }, // w20-w23
    { line: 'l8', words: ['Taxable', 'income', '26000', '57,000.00'] }, // w24-w27
    { line: 'l9', words: ['Total', 'payable', '43500', '11,250.40'] }, // w28-w31
    { line: 'l10', words: ['Total', 'credits', '48200', '12,454.51'] }, // w32-w35
    // the refund row: total payable less total credits, CR
    { line: 'l11', words: ['Refund', 'from', 'this', 'assessment', '1,204.11', 'CR'] }, // w36-w41
    // the balance rows: the one carried, and the account's balance after this notice
    { line: 'l12', words: ['Balance', 'from', 'previous', 'assessment', '300.00', 'DR'] }, // w42-w47
    { line: 'l13', words: ['Account', 'balance', '904.11', 'CR'] }, // w48-w51
  ]),
  page(2, [
    { line: 'l1', words: ['RRSP', 'deduction', 'limit', 'statement'] }, // w52-w55
    { line: 'l2', words: ['A', 'RRSP', 'deduction', 'limit', 'for', '2025', '18,500.00'] }, // w56-w62
    // printed without its cents
    { line: 'l3', words: ['B', 'Unused', 'RRSP', 'contributions', '2,750'] }, // w63-w67
    { line: 'l4', words: ['C', 'Available', 'contribution', 'room', '15,750.00'] }, // w68-w72
  ]),
];

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const field = (rawText: string, wordIds: string[], confidence = 0.95) => ({ ...cell(rawText, wordIds), confidence });
const none = cell('', []);

const SUMMARY = cell('Tax assessment summary', ['w13', 'w14', 'w15']);
const RRSP = cell('RRSP deduction limit statement', ['w52', 'w53', 'w54', 'w55']);

export type NoticeRowAnswer = {
  section: { raw_text: string; word_ids: string[] };
  line_code: { raw_text: string; word_ids: string[] };
  item: { raw_text: string; word_ids: string[] };
  description: { raw_text: string; word_ids: string[] };
  amount: { raw_text: string; word_ids: string[] };
  cr_dr: { raw_text: string; word_ids: string[] };
  confidence: number;
};

export const noticeRow = (cells: Partial<Omit<NoticeRowAnswer, 'confidence'>>): NoticeRowAnswer => ({
  section: none,
  line_code: none,
  item: none,
  description: none,
  amount: none,
  cr_dr: none,
  ...cells,
  confidence: 0.9,
});

// What a model that reads it right answers: the fake model returns this.
export const SYNTHETIC_NOA_ANSWER = {
  kind: field('Notice of assessment', ['w0', 'w1', 'w2']),
  tax_year: field('2024', ['w5']),
  taxpayer_name: field('Avery Testcase', ['w7', 'w8']),
  total_income: field('62,000.00', ['w19']),
  net_income: field('57,000.00', ['w23']),
  taxable_income: field('57,000.00', ['w27']),
  refund: field('1,204.11', ['w40']),
  rrsp_deduction_limit: field('18,500.00', ['w62']),
  lines: [
    noticeRow({ section: SUMMARY, line_code: cell('15000', ['w18']), description: cell('Total income', ['w16', 'w17']), amount: cell('62,000.00', ['w19']) }),
    noticeRow({ section: SUMMARY, line_code: cell('23600', ['w22']), description: cell('Net income', ['w20', 'w21']), amount: cell('57,000.00', ['w23']) }),
    noticeRow({ section: SUMMARY, line_code: cell('26000', ['w26']), description: cell('Taxable income', ['w24', 'w25']), amount: cell('57,000.00', ['w27']) }),
    noticeRow({ section: SUMMARY, line_code: cell('43500', ['w30']), description: cell('Total payable', ['w28', 'w29']), amount: cell('11,250.40', ['w31']) }),
    noticeRow({ section: SUMMARY, line_code: cell('48200', ['w34']), description: cell('Total credits', ['w32', 'w33']), amount: cell('12,454.51', ['w35']) }),
    noticeRow({
      section: SUMMARY,
      description: cell('Refund from this assessment', ['w36', 'w37', 'w38', 'w39']),
      amount: cell('1,204.11', ['w40']),
      cr_dr: cell('CR', ['w41']),
    }),
    noticeRow({
      section: SUMMARY,
      description: cell('Balance from previous assessment', ['w42', 'w43', 'w44', 'w45']),
      amount: cell('300.00', ['w46']),
      cr_dr: cell('DR', ['w47']),
    }),
    noticeRow({ section: SUMMARY, description: cell('Account balance', ['w48', 'w49']), amount: cell('904.11', ['w50']), cr_dr: cell('CR', ['w51']) }),
    noticeRow({
      section: RRSP,
      item: cell('A', ['w56']),
      description: cell('RRSP deduction limit for 2025', ['w57', 'w58', 'w59', 'w60', 'w61']),
      amount: cell('18,500.00', ['w62']),
    }),
    noticeRow({ section: RRSP, item: cell('B', ['w63']), description: cell('Unused RRSP contributions', ['w64', 'w65', 'w66']), amount: cell('2,750', ['w67']) }),
    noticeRow({
      section: RRSP,
      item: cell('C', ['w68']),
      description: cell('Available contribution room', ['w69', 'w70', 'w71']),
      amount: cell('15,750.00', ['w72']),
    }),
  ],
};

// The facts the synthetic notice must give, in order: the "How to verify" of #524.
export const SYNTHETIC_NOA_EXPECTED = [
  { fieldName: 'noa.kind', extractedValue: 'assessment', pageNumber: 1 },
  { fieldName: 'noa.tax_year', extractedValue: '2024', pageNumber: 1 },
  { fieldName: 'noa.taxpayer_name', extractedValue: 'Avery Testcase', pageNumber: 1 },
  { fieldName: 'noa.total_income', extractedValue: '62000.00', pageNumber: 1 },
  { fieldName: 'noa.net_income', extractedValue: '57000.00', pageNumber: 1 },
  { fieldName: 'noa.taxable_income', extractedValue: '57000.00', pageNumber: 1 },
  { fieldName: 'noa.refund', extractedValue: '1204.11', pageNumber: 1 },
  { fieldName: 'noa.rrsp_deduction_limit', extractedValue: '18500.00', pageNumber: 2 },
  { fieldName: 'noa.line_15000_total_income', extractedValue: '62000.00', pageNumber: 1 },
  { fieldName: 'noa.line_23600_net_income', extractedValue: '57000.00', pageNumber: 1 },
  { fieldName: 'noa.line_26000_taxable_income', extractedValue: '57000.00', pageNumber: 1 },
  { fieldName: 'noa.line_43500_total_payable', extractedValue: '11250.40', pageNumber: 1 },
  { fieldName: 'noa.line_48200_total_credits', extractedValue: '12454.51', pageNumber: 1 },
  { fieldName: 'noa.row_refund_from_this_assessment', extractedValue: '1204.11', pageNumber: 1 },
  { fieldName: 'noa.row_balance_from_previous_assessment', extractedValue: '300.00', pageNumber: 1 },
  { fieldName: 'noa.row_account_balance', extractedValue: '904.11', pageNumber: 1 },
  { fieldName: 'noa.row_rrsp_deduction_limit_for', extractedValue: '18500.00', pageNumber: 2 },
  { fieldName: 'noa.row_unused_rrsp_contributions', extractedValue: '2750.00', pageNumber: 2 },
  { fieldName: 'noa.row_available_contribution_room', extractedValue: '15750.00', pageNumber: 2 },
];
