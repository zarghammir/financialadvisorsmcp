// Test support only. A made-up five-page T2, written by hand for #522 (the #512 pack files are not
// in this app): no real company, person, value or SIN; line 300 holds the gate's mask. Pages 3-4 are
// its Schedule 50 (4 runs on with codes, no title). Page 1 names the schedule in a list (a title
// alone), page 2 prints the line codes with no title, page 5 is another schedule.
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SIN_TOKEN } from '../../sin-gate/sin-rule.ts';

type Row = { line: string; words: string[] };

// Each line's words left to right, 0.1 of the page apart; lines 0.05 apart from the top.
// The same page with its lines stored bottom line first: boxes unchanged, only the file's order.
// A reader may store words so; the request still reads them top to bottom (CR-1 B1' on #655).
export const storedBottomFirst = (page: PageWordsFile): PageWordsFile => {
  const lines = [...new Set(page.words.map((word) => word.line))].reverse();
  return { ...page, words: lines.flatMap((line) => page.words.filter((word) => word.line === line)) };
};

export const t2Page = (pageNumber: number, rows: Row[]): PageWordsFile => ({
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

// a made-up business number: its nine digits pass the SIN rule's check digit, as a real one's do,
// and the program and account right after them keep it from reading as a SIN
export const SYNTHETIC_BN = '123456782RC0001';
const HOLDER_BN = '987654321RC0001';

export const T2_JACKET = t2Page(1, [
  { line: 'l1', words: ['T2', 'Corporation', 'Income', 'Tax', 'Return'] },
  { line: 'l2', words: ['Business', 'number', SYNTHETIC_BN] },
  { line: 'l3', words: ['Schedules', 'filed', 'Schedule', '50'] },
  { line: 'l4', words: ['Taxable', 'income', '360', '125,000.00'] },
]);

export const T2_CODES_ONLY = t2Page(2, [
  { line: 'l1', words: ['Capital', 'cost', 'allowance'] },
  { line: 'l2', words: ['100', '200', '300', '400', '500'] },
]);

// Word ids run over the pages sent, from w0: w0 to w41 on page 3, w42 to w51 on page 4.
export const T2_SCHEDULE_50 = t2Page(3, [
  { line: 'l1', words: ['Schedule', '50', 'Shareholder', 'information'] }, // w0-w3
  { line: 'l2', words: ['Corporation’s', 'name', 'Maple', 'Test', 'Holdings', 'Inc.'] }, // w4-w9
  { line: 'l3', words: ['Business', 'number', SYNTHETIC_BN] }, // w10-w12
  { line: 'l4', words: ['Tax', 'year-end', '2024-12-31'] }, // w13-w15
  { line: 'l5', words: ['Name', 'of', 'shareholder', '100', '200', '300', '350', '400', '500'] }, // w16-w24
  // one holder with both classes, one company holder with its number, one with "NR" on line 200
  { line: 'l6', words: ['1', 'Avery', 'Testcase', SIN_TOKEN, '60.000', '25.000'] }, // w25-w30
  { line: 'l7', words: ['2', 'Birch', 'Test', 'Corp.', HOLDER_BN, '40.000'] }, // w31-w36
  { line: 'l8', words: ['3', 'Cedar', 'Sample', 'NR', '75.000'] }, // w37-w41
]);

export const T2_SCHEDULE_50_RUNS_ON = t2Page(4, [
  { line: 'l1', words: ['100', '200', '300', '350', '400', '500'] }, // w42-w47
  // a holder with no percentage printed
  { line: 'l2', words: ['4', 'Dogwood', 'Example', SIN_TOKEN] }, // w48-w51
]);

export const T2_OTHER_SCHEDULE = t2Page(5, [
  { line: 'l1', words: ['Schedule', '125', 'Income', 'statement'] },
  { line: 'l2', words: ['8000', 'Total', 'revenue', '250,000.00'] },
]);

export const SYNTHETIC_T2_PAGES: PageWordsFile[] = [T2_JACKET, T2_CODES_ONLY, T2_SCHEDULE_50, T2_SCHEDULE_50_RUNS_ON, T2_OTHER_SCHEDULE];

// The same return with no Schedule 50: the jacket's title alone, and codes with no title.
export const T2_WITHOUT_SCHEDULE_50: PageWordsFile[] = [T2_JACKET, T2_CODES_ONLY, T2_OTHER_SCHEDULE];

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const field = (rawText: string, wordIds: string[], confidence = 0.95) => ({ ...cell(rawText, wordIds), confidence });
const none = cell('', []);

export type PartyAnswer = {
  raw_name: { raw_text: string; word_ids: string[] };
  share_pct: { raw_text: string; word_ids: string[] };
  share_class: 'common' | 'preferred' | '';
  business_number: { raw_text: string; word_ids: string[] };
  confidence: number;
};

export const party = (cells: Partial<Omit<PartyAnswer, 'confidence'>>): PartyAnswer => ({
  raw_name: none,
  share_pct: none,
  share_class: '',
  business_number: none,
  ...cells,
  confidence: 0.9,
});

const AVERY = cell('Avery Testcase', ['w26', 'w27']);

// What a model that reads it right answers: the fake model returns this.
export const SYNTHETIC_T2_ANSWER = {
  legal_name: field('Maple Test Holdings Inc.', ['w6', 'w7', 'w8', 'w9']),
  business_number: field(SYNTHETIC_BN, ['w12']),
  tax_year_end: field('2024-12-31', ['w15']),
  parties: [
    party({ raw_name: AVERY, share_pct: cell('60.000', ['w29']), share_class: 'common' }),
    party({ raw_name: AVERY, share_pct: cell('25.000', ['w30']), share_class: 'preferred' }),
    party({
      raw_name: cell('Birch Test Corp.', ['w32', 'w33', 'w34']),
      share_pct: cell('40.000', ['w36']),
      share_class: 'common',
      business_number: cell(HOLDER_BN, ['w35']),
    }),
    party({
      raw_name: cell('Cedar Sample', ['w38', 'w39']),
      share_pct: cell('75.000', ['w41']),
      share_class: 'preferred',
      business_number: cell('NR', ['w40']),
    }),
    party({ raw_name: cell('Dogwood Example', ['w49', 'w50']) }),
  ],
};

// The facts the synthetic T2 must give, in order: the "How to verify" of #522's first part.
// partyIndex is the row's place in the answer, from 1 (main's check_fields), so one holder's two
// classes are two parties.
export const SYNTHETIC_T2_EXPECTED = [
  { fieldName: 't2_schedule_50.legal_name', extractedValue: 'Maple Test Holdings Inc.', pageNumber: 3, partyIndex: undefined },
  { fieldName: 't2_schedule_50.business_number', extractedValue: SYNTHETIC_BN, pageNumber: 3, partyIndex: undefined },
  { fieldName: 't2_schedule_50.tax_year_end', extractedValue: '2024-12-31', pageNumber: 3, partyIndex: undefined },
  { fieldName: 't2_schedule_50.parties.raw_name', extractedValue: 'Avery Testcase', pageNumber: 3, partyIndex: 1 },
  { fieldName: 't2_schedule_50.parties.share_pct', extractedValue: '60.000', pageNumber: 3, partyIndex: 1 },
  { fieldName: 't2_schedule_50.parties.share_class', extractedValue: 'common', pageNumber: 3, partyIndex: 1 },
  { fieldName: 't2_schedule_50.parties.raw_name', extractedValue: 'Avery Testcase', pageNumber: 3, partyIndex: 2 },
  { fieldName: 't2_schedule_50.parties.share_pct', extractedValue: '25.000', pageNumber: 3, partyIndex: 2 },
  { fieldName: 't2_schedule_50.parties.share_class', extractedValue: 'preferred', pageNumber: 3, partyIndex: 2 },
  { fieldName: 't2_schedule_50.parties.raw_name', extractedValue: 'Birch Test Corp.', pageNumber: 3, partyIndex: 3 },
  { fieldName: 't2_schedule_50.parties.share_pct', extractedValue: '40.000', pageNumber: 3, partyIndex: 3 },
  { fieldName: 't2_schedule_50.parties.share_class', extractedValue: 'common', pageNumber: 3, partyIndex: 3 },
  { fieldName: 't2_schedule_50.parties.business_number', extractedValue: HOLDER_BN, pageNumber: 3, partyIndex: 3 },
  { fieldName: 't2_schedule_50.parties.raw_name', extractedValue: 'Cedar Sample', pageNumber: 3, partyIndex: 4 },
  { fieldName: 't2_schedule_50.parties.share_pct', extractedValue: '75.000', pageNumber: 3, partyIndex: 4 },
  { fieldName: 't2_schedule_50.parties.share_class', extractedValue: 'preferred', pageNumber: 3, partyIndex: 4 },
  { fieldName: 't2_schedule_50.parties.raw_name', extractedValue: 'Dogwood Example', pageNumber: 4, partyIndex: 5 },
];

// The rows read with no model (#522 PR 3), after the schedule's facts. Page 1's and page 2's
// numbers stand 0.1 apart, joined as one number's groups, so they are no code; page 5 names its
// schedule in a title only, so its line has no schedule: a summary's, held (rule 11).
export const SYNTHETIC_T2_ROW_EXPECTED = [
  { fieldName: 't2_schedule_50.line_8000', extractedValue: '250000.00', pageNumber: 5, partyIndex: undefined },
];

// main's test_t2_rows layout: one character 0.006 wide, words a column (0.03) apart, so no two
// numbers read as one number's groups; a placed line's words stand where given.
const CH = 0.006;
const GAP = 0.03;
export type PlacedLine = Array<readonly [number, string]>;
export const flowLine = (text: string, x = 0.05): PlacedLine => {
  const out: PlacedLine = [];
  let left = x;
  for (const word of text.split(' ').filter((part) => part !== '')) {
    out.push([left, word]);
    left += CH * [...word].length + GAP;
  }
  return out;
};
export const placedPage = (pageNumber: number, lines: ReadonlyArray<PlacedLine | string>): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    (typeof line === 'string' ? flowLine(line) : line).map(([x, text]) => ({
      text,
      line: `p${pageNumber}-l${index + 1}`,
      boxX: x,
      boxY: 0.03 * (index + 1),
      boxWidth: CH * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
