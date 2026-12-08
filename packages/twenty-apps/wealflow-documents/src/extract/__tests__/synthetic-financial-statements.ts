// Test support only. Made-up financial statements, written by hand for #986: no real company,
// person or amount. Six pages: a cover, the accountant's report, a balance sheet, a statement of
// income and retained earnings, and two pages of notes. Both years balance and add up.
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { documentWords, type DocumentWord, type DocumentWords } from '../document-words.ts';
import { FS_MONEY_KEYS, statementPages } from '../financial-statements.ts';

const CH = 0.006;
const LINE_STEP = 0.035;
// the right edge of each amount column
export const FS_COLUMNS = [0.78, 0.93] as const;

type Put = readonly [x: number, text: string];
export type FsLine = Put[];

// words one character apart, from x
export const text = (words: string, x = 0.05): FsLine => {
  const out: Put[] = [];
  let left = x;
  for (const word of words.split(' ').filter((part) => part !== '')) {
    out.push([left, word]);
    left += CH * ([...word].length + 1);
  }
  return out;
};
// words one character apart, the last ending at `right`
const endingAt = (words: string, right: number): FsLine => {
  const parts = words.split(' ').filter((part) => part !== '');
  const width = CH * (parts.join('').length + parts.length - 1);
  return text(words, right - width);
};
// a label and one cell a column; '' leaves the column empty
export const row = (label: string, ...cells: string[]): FsLine => [
  ...text(label),
  ...cells.flatMap((cell, column) => (cell === '' ? [] : endingAt(cell, FS_COLUMNS[column]))),
];
export const yearHeadings = (...years: string[]): FsLine => row('', ...years);

export const fsPage = (pageNumber: number, lines: readonly FsLine[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    line.map(([x, word]) => ({
      text: word,
      line: `p${pageNumber}-l${index + 1}`,
      boxX: x,
      boxY: LINE_STEP * (index + 1),
      boxWidth: CH * [...word].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

export const FS_NAME = 'Birchwood Sample Trading Ltd.';

export const FS_COVER = fsPage(1, [text(FS_NAME, 0.3), text('Financial Statements', 0.35), text('December 31, 2024', 0.37), text('(Unaudited)', 0.4)]);

export const FS_REPORT = fsPage(2, [
  text('Compilation Engagement Report', 0.3),
  text(`To the management of ${FS_NAME}`),
  text('On the basis of information provided by management we have compiled the balance sheet'),
  text('as at December 31, 2024 and the statement of income and retained earnings for the year then ended.'),
  text('Fictional Accountants LLP'),
]);

export const balanceSheetLines = (): FsLine[] => [
  text(FS_NAME, 0.3),
  text('Balance Sheet', 0.4),
  text('As at December 31, 2024', 0.36),
  yearHeadings('2024', '2023'),
  text('Assets'),
  text('Current assets'),
  row('Cash', '42,300', '38,100'),
  row('Accounts receivable', '61,200', '55,400'),
  row('Total current assets', '103,500', '93,500'),
  row('Equipment', '96,500', '101,500'),
  row('Total assets', '200,000', '195,000'),
  text('Liabilities'),
  text('Current liabilities'),
  row('Accounts payable and accrued liabilities', '35,000', '44,000'),
  row('Total current liabilities', '35,000', '44,000'),
  row('Long-term debt', '45,000', '60,000'),
  row('Total liabilities', '80,000', '104,000'),
  text('Shareholders’ equity'),
  row('Share capital', '100', '100'),
  row('Retained earnings', '119,900', '90,900'),
  row('Total shareholders’ equity', '120,000', '91,000'),
  row('Total liabilities and shareholders’ equity', '200,000', '195,000'),
  text('See accompanying notes to the financial statements'),
];
export const FS_BALANCE_SHEET = fsPage(3, balanceSheetLines());

export const incomeLines = (): FsLine[] => [
  text(FS_NAME, 0.3),
  text('Statement of Income and Retained Earnings', 0.3),
  text('For the year ended December 31, 2024', 0.33),
  yearHeadings('2024', '2023'),
  row('Revenue', '480,000', '455,000'),
  row('Cost of sales', '310,000', '300,000'),
  row('Expenses', '120,000', '118,000'),
  row('Income before income taxes', '50,000', '37,000'),
  row('Income taxes', '6,000', '4,500'),
  row('Net income', '44,000', '32,500'),
  row('Retained earnings, beginning of year', '90,900', '68,400'),
  row('Dividends', '(15,000)', '(10,000)'),
  row('Retained earnings, end of year', '119,900', '90,900'),
  text('See accompanying notes to the financial statements'),
];
export const FS_INCOME = fsPage(4, incomeLines());

// the notes name a statement and print a table of amounts, and are still never sent
export const FS_NOTES = fsPage(5, [
  text(FS_NAME, 0.3),
  text('Notes to the Financial Statements', 0.33),
  text('December 31, 2024', 0.37),
  text('1. Equipment, as shown on the balance sheet'),
  yearHeadings('2024', '2023'),
  row('Cost', '150,000', '150,000'),
  row('Accumulated amortization', '53,500', '48,500'),
  row('Net book value', '96,500', '101,500'),
]);
export const FS_NOTES_ON = fsPage(6, [
  text(FS_NAME, 0.3),
  text('Notes to the Financial Statements', 0.33),
  text('2. Long-term debt is repayable in monthly instalments of 1,250 and is secured by the equipment.'),
]);

export const SYNTHETIC_FS_PAGES: PageWordsFile[] = [FS_COVER, FS_REPORT, FS_BALANCE_SHEET, FS_INCOME, FS_NOTES, FS_NOTES_ON];

// the same file with one page's lines changed
export const withPage = (page: PageWordsFile, pages: readonly PageWordsFile[] = SYNTHETIC_FS_PAGES): PageWordsFile[] =>
  pages.map((one) => (one.pageNumber === page.pageNumber ? page : one));
export const replaceLine = (lines: FsLine[], startsWith: string, replacement: FsLine): FsLine[] =>
  lines.map((line) => (line.map(([, word]) => word).join(' ').startsWith(startsWith) ? replacement : line));

// the words as the model is sent them: the pages the family picks, ids from w0
export const sentWords = (pages: readonly PageWordsFile[]): DocumentWords => documentWords(statementPages(pages)) as DocumentWords;

type Cited = { raw_text: string; word_ids: string[]; confidence: number };
export const NOT_PRINTED: Cited = { raw_text: '', word_ids: [], confidence: 0 };
const cite = (words: readonly DocumentWord[], rawText = words.map((word) => word.text).join(' ')): Cited => ({ raw_text: rawText, word_ids: words.map((word) => word.id), confidence: 0.9 });

const lineOf = (sent: DocumentWords, pageNumber: number, startsWith: string): DocumentWord[] => {
  const onPage = sent.words.filter((word) => word.pageNumber === pageNumber);
  const lines = [...new Set(onPage.map((word) => word.line))].map((line) => onPage.filter((word) => word.line === line));
  return lines.find((line) => line.map((word) => word.text).join(' ').startsWith(startsWith)) ?? [];
};
// the words of a row's cell in one column: those past the label that end nearest that column's edge
export const cellWords = (sent: DocumentWords, pageNumber: number, startsWith: string, column = 0): DocumentWord[] =>
  lineOf(sent, pageNumber, startsWith).filter((word) => {
    const right = word.boxX + word.boxWidth;
    const nearest = FS_COLUMNS.reduce((best, edge, index) => (Math.abs(edge - right) < Math.abs(FS_COLUMNS[best] - right) ? index : best), 0);
    return word.boxX > 0.55 && nearest === column;
  });
export const cell = (sent: DocumentWords, pageNumber: number, startsWith: string, column = 0): Cited => {
  const words = cellWords(sent, pageNumber, startsWith, column);
  return words.length === 0 ? NOT_PRINTED : cite(words);
};
export const phrase = (sent: DocumentWords, pageNumber: number, startsWith: string, wanted: string): Cited => {
  const line = lineOf(sent, pageNumber, startsWith);
  const parts = wanted.split(' ');
  const at = line.findIndex((_, index) => parts.every((part, offset) => line[index + offset]?.text === part));
  return at === -1 ? NOT_PRINTED : cite(line.slice(at, at + parts.length));
};

export type FsAnswer = Record<'legal_name' | 'year_end' | 'engagement_type' | 'business_number' | (typeof FS_MONEY_KEYS)[number], Cited>;

// What a model that reads the made-up statements right answers, from the latest year's column
export const fsAnswer = (pages: readonly PageWordsFile[] = SYNTHETIC_FS_PAGES, column = 0): FsAnswer => {
  const sent = sentWords(pages);
  return {
    legal_name: phrase(sent, 1, 'Birchwood', FS_NAME),
    year_end: phrase(sent, 3, 'As at', 'December 31, 2024'),
    engagement_type: phrase(sent, 2, 'Compilation', 'Compilation Engagement Report'),
    // the made-up statements print no business number, as most do
    business_number: NOT_PRINTED,
    cash: cell(sent, 3, 'Cash', column),
    total_current_assets: cell(sent, 3, 'Total current assets', column),
    total_assets: cell(sent, 3, 'Total assets', column),
    total_current_liabilities: cell(sent, 3, 'Total current liabilities', column),
    total_liabilities: cell(sent, 3, 'Total liabilities ', column),
    share_capital: cell(sent, 3, 'Share capital', column),
    retained_earnings: cell(sent, 3, 'Retained earnings', column),
    total_equity: cell(sent, 3, 'Total shareholders’ equity', column),
    total_liabilities_and_equity: cell(sent, 3, 'Total liabilities and', column),
    revenue: cell(sent, 4, 'Revenue', column),
    income_before_tax: cell(sent, 4, 'Income before', column),
    income_taxes: cell(sent, 4, 'Income taxes', column),
    net_income: cell(sent, 4, 'Net income', column),
    dividends: cell(sent, 4, 'Dividends', column),
  };
};

// The facts the made-up statements must give, in the schema's order, every one clean
export const SYNTHETIC_FS_EXPECTED = [
  ['legal_name', FS_NAME, 1],
  ['year_end', '2024-12-31', 3],
  ['engagement_type', 'compilation', 2],
  ['cash', '42300.00', 3],
  ['total_current_assets', '103500.00', 3],
  ['total_assets', '200000.00', 3],
  ['total_current_liabilities', '35000.00', 3],
  ['total_liabilities', '80000.00', 3],
  ['share_capital', '100.00', 3],
  ['retained_earnings', '119900.00', 3],
  ['total_equity', '120000.00', 3],
  ['total_liabilities_and_equity', '200000.00', 3],
  ['revenue', '480000.00', 4],
  ['income_before_tax', '50000.00', 4],
  ['income_taxes', '6000.00', 4],
  ['net_income', '44000.00', 4],
  ['dividends', '-15000.00', 4],
].map(([key, extractedValue, pageNumber]) => ({ fieldName: `financial_statements.${key}`, extractedValue, pageNumber }));
