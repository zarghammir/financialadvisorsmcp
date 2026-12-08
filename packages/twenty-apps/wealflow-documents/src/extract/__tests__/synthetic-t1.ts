// Test support only. A made-up two-page T1, written by hand for #523: the schema pack (#512) is
// not in this repo, so it has no synthetic T1. Made-up person, no real SIN: the identification
// line holds the gate's mask, as a real words file would.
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

// Word ids run over the whole document in page order: w0 to w25 on page 1, w26 to w56 on page 2.
export const SYNTHETIC_T1_PAGES: PageWordsFile[] = [
  page(1, [
    { line: 'l1', words: ['Income', 'Tax', 'and', 'Benefit', 'Return', '2024'] },
    { line: 'l2', words: ['First', 'name', 'Avery'] },
    { line: 'l3', words: ['Last', 'name', 'Testcase'] },
    { line: 'l4', words: ['Social', 'insurance', 'number', SIN_TOKEN] },
    { line: 'l5', words: ['Date', 'of', 'birth', '1980-05-17'] },
    { line: 'l6', words: ['Email', 'address', 'avery@example.com'] },
    { line: 'l7', words: ['5010-R', 'E', '(24)'] },
  ]),
  page(2, [
    { line: 'l1', words: ['Employment', 'income', '10100', '62,000.00'] },
    { line: 'l2', words: ['Interest', 'and', 'other', 'investment', 'income', '12100', '1,234.56'] },
    // a dollars|cents box: two words, one amount
    { line: 'l3', words: ['Total', 'income', '15000', '63,234', '56'] },
    { line: 'l4', words: ['RRSP', 'deduction', '20800', '5,000.00'] },
    { line: 'l5', words: ['Net', 'income', '23600', '58,234.56'] },
    { line: 'l6', words: ['Taxable', 'income', '26000', '58,234.56'] },
    { line: 'l7', words: ['Refund', '48400', '1,204.11'] },
  ]),
];

const field = (rawText: string, wordIds: string[], confidence = 0.95) => ({
  raw_text: rawText,
  word_ids: wordIds,
  confidence,
});

const line = (code: string, codeWord: string, amount: string, amountWords: string[]) => ({
  line_code: code,
  code_word_ids: [codeWord],
  amount_raw_text: amount,
  amount_word_ids: amountWords,
  confidence: 0.9,
});

// What a model that reads it right answers: the fake model returns this.
export const SYNTHETIC_T1_ANSWER = {
  tax_year: field('2024', ['w5']),
  first_name: field('Avery', ['w8']),
  last_name: field('Testcase', ['w11']),
  date_of_birth: field('1980-05-17', ['w19']),
  email: field('avery@example.com', ['w22']),
  lines: [
    line('10100', 'w28', '62,000.00', ['w29']),
    line('12100', 'w35', '1,234.56', ['w36']),
    line('15000', 'w39', '63,234 56', ['w40', 'w41']),
    line('20800', 'w44', '5,000.00', ['w45']),
    line('23600', 'w48', '58,234.56', ['w49']),
    line('26000', 'w52', '58,234.56', ['w53']),
    line('48400', 'w55', '1,204.11', ['w56']),
  ],
};

// The facts the synthetic T1 must give, in order: the "How to verify" of #523.
export const SYNTHETIC_T1_EXPECTED = [
  { fieldName: 't1.tax_year', extractedValue: '2024', pageNumber: 1 },
  { fieldName: 't1.first_name', extractedValue: 'Avery', pageNumber: 1 },
  { fieldName: 't1.last_name', extractedValue: 'Testcase', pageNumber: 1 },
  { fieldName: 't1.date_of_birth', extractedValue: '1980-05-17', pageNumber: 1 },
  { fieldName: 't1.email', extractedValue: 'avery@example.com', pageNumber: 1 },
  { fieldName: 't1.line_10100_employment_income', extractedValue: '62000.00', pageNumber: 2 },
  { fieldName: 't1.line_12100_interest_and_other_investment_income', extractedValue: '1234.56', pageNumber: 2 },
  { fieldName: 't1.line_15000_total_income', extractedValue: '63234.56', pageNumber: 2 },
  { fieldName: 't1.line_20800_registered_retirement_savings_plan_deduction', extractedValue: '5000.00', pageNumber: 2 },
  { fieldName: 't1.line_23600_net_income', extractedValue: '58234.56', pageNumber: 2 },
  { fieldName: 't1.line_26000_taxable_income', extractedValue: '58234.56', pageNumber: 2 },
  { fieldName: 't1.line_48400_refund', extractedValue: '1204.11', pageNumber: 2 },
];

export const pageWordsBytes = (file: PageWordsFile): Uint8Array => Buffer.from(JSON.stringify(file));
