import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CENTS_MISSING_HOLD } from '../check-facts.ts';
import KINDS_FILE from '../codes/t1-page-kinds.json' with { type: 'json' };
import { documentWords, type DocumentWords } from '../document-words.ts';
import {
  loadPageKinds,
  PAGE_BLANK_HOLD,
  PLAIN_DIGITS_HOLD,
  PRINTED_TWICE_HOLD,
  SEVERAL_HOLD,
  t1PageKindFacts,
  CODE_NOT_PRINTED_HOLD,
  CODE_UNREADABLE_HOLD,
  LINE_REFERENCE_HOLD,
  MID_ROW_HOLD,
  MINUS_AFTER_HOLD,
  MORE_WORDS_HOLD,
  ROW_SIN_HOLD,
  UNREADABLE_HOLD,
  YEAR_NOT_PRINTED_HOLD,
  YEAR_SHAPED_HOLD,
} from '../t1-pages.ts';
import { isSettledBlank, lineRows, paneRows } from '../../review/line-rows.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { luhnOk } from '../../sin-gate/sin-rule.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';
import { SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';
import { flowLine, type PlacedLine, SYNTHETIC_T2_PAGES } from './synthetic-t2.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';

// #1071: made-up pages only. A line is its words at a height on the page, 0.03 apart from the top
// unless placed; the foot is the bottom 15%.
type Line = string | PlacedLine | { y: number; line: string | PlacedLine };
const page = (pageNumber: number, lines: readonly Line[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) => {
    const placed = typeof line === 'object' && 'y' in line ? line : { y: 0.03 * (index + 1), line };
    return (typeof placed.line === 'string' ? flowLine(placed.line) : placed.line).map(([x, text]) => ({
      text,
      line: `p${pageNumber}-l${index + 1}`,
      boxX: x,
      boxY: placed.y,
      boxWidth: 0.006 * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    }));
  }),
  text: '',
  blocks: [],
  flags: [],
});
const foot = (line: string): Line => ({ y: 0.95, line });
const words = (...pages: PageWordsFile[]): DocumentWords => {
  const all = documentWords(pages);
  assert.ok(all !== undefined);
  return all;
};
const read = (...pages: PageWordsFile[]) => t1PageKindFacts(words(...pages));
const rows = (...pages: PageWordsFile[]) =>
  read(...pages).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason, fact.column?.kind === 'printed' ? fact.column.year : fact.column?.kind ?? null]);

const RRSP_PAGE = page(18, [
  'RRSP Deduction Limit Statement',
  'RRSP deduction limit for 2025 12,340',
  'Minus: Allowable RRSP contributions deducted for 2025 2,000',
  'Plus: 18% of 2025 earned income, to a maximum of $32,490 9,100',
  'Minus: 2025 pension adjustment (PA) 0',
  'RRSP deduction limit for 2026 19,440',
  'Available contribution room for 2026',
  'Your RRSP deduction limit for 2026 is shown on your notice 1',
]);

describe('the page kinds settings (#1071)', () => {
  it('every kind loads, and a typo fails at load', () => {
    const loaded = loadPageKinds(KINDS_FILE);
    assert.deepEqual(loaded.kinds.map((kind) => kind.kind), ['rrsp_limit', 'training_credit', 'benefits', 't5', 'investment_income', 'bc428', 't2125']);
    const kinds = KINDS_FILE.kinds as unknown as Record<string, unknown>[];
    const one = (change: Record<string, unknown>) => ({ neverOn: [], kinds: [{ ...kinds[0], ...change }] });
    assert.throws(() => loadPageKinds(one({ marks: [{ band: 'middle', pattern: 'x' }] })), /bad band/);
    assert.throws(() => loadPageKinds(one({ marks: [] })), /no marks/);
    assert.throws(() => loadPageKinds(one({ rows: [{ key: 'line_100', label: 'A' }] })), /bad key/);
    assert.throws(() => loadPageKinds(one({ rows: [{ key: 'sin', label: 'A' }] })), /bad key/);
    assert.throws(() => loadPageKinds(one({ rows: [{ key: 'a', label: 'A', year: 'next' }] })), /bad value/);
    assert.throws(() => loadPageKinds(one({ rows: [{ key: 'a', label: 'A' }, { key: 'a', label: 'B' }] })), /a key twice/);
  });
});

describe('an RRSP deduction limit statement in a T1 package (#1071)', () => {
  it('reads each row by its printed label, filed under the year it prints', () => {
    assert.deepEqual(rows(RRSP_PAGE), [
      ['t1.rrsp_limit.deduction_limit', '12340.00', null, 2025],
      ['t1.rrsp_limit.deduction_limit', '19440.00', null, 2026],
      ['t1.rrsp_limit.contributions_deducted', '2000.00', null, 2025],
      // the form's own maximum ($) and rate (%) are not the row's amount
      ['t1.rrsp_limit.earned_income', '9100.00', null, 2025],
      ['t1.rrsp_limit.pension_adjustment', '0.00', null, 2025],
      // printed with no amount: blank, never held
      ['t1.rrsp_limit.available_contribution_room', '', PAGE_BLANK_HOLD, null],
    ]);
    const facts = read(RRSP_PAGE).facts;
    assert.equal(facts[1].fieldLabel, 'RRSP deduction limit for 2026 (RRSP deduction limit statement)');
    assert.equal(facts[5].extractionState, 'blank');
    assert.ok(facts.every((fact) => fact.sourceMethod === 't1-page-kind' && fact.pageNumber === 18));
    assert.deepEqual(read(RRSP_PAGE).counts, { rrsp_limit: { pages: 1, kept: 5, blank: 1, held: 0, notFound: 5 } });
  });

  it('a row with no year printed beside it is held, its value kept', () => {
    const facts = rows(page(18, ['RRSP deduction limit statement', 'Unused RRSP contributions 1,500']));
    assert.deepEqual(facts, [['t1.rrsp_limit.unused_contributions', '1500.00', YEAR_NOT_PRINTED_HOLD, 'unplaced']]);
  });

  it('a row printed twice with different amounts is held, each print kept', () => {
    const facts = rows(RRSP_PAGE, page(19, ['RRSP deduction limit statement', 'RRSP deduction limit for 2026 19,000']));
    assert.deepEqual(
      facts.filter(([name, , , year]) => name === 't1.rrsp_limit.deduction_limit' && year === 2026),
      [
        ['t1.rrsp_limit.deduction_limit', '19440.00', PRINTED_TWICE_HOLD, 2026],
        ['t1.rrsp_limit.deduction_limit', '19000.00', PRINTED_TWICE_HOLD, 2026],
      ],
    );
  });

  it('a page that only names the limit in a sentence reads nothing', () => {
    assert.deepEqual(rows(page(5, ['Carryforward amounts', 'Your RRSP deduction limit for 2026 is on your notice'])), []);
  });
});

describe('controls: the kinds never fire on the return, a notice or a T2 (#1071)', () => {
  const sameRows = RRSP_PAGE.words.length;
  it('the same rows on the return’s own page read nothing', () => {
    const onReturn = page(3, [...['RRSP Deduction Limit Statement', 'RRSP deduction limit for 2025 12,340', 'Earned income 9,100'], foot('5010-R E (25) Page 3 of 8')]);
    assert.ok(sameRows > 0);
    assert.deepEqual(read(onReturn), { facts: [], counts: {} });
  });
  it('a notice of assessment’s RRSP statement reads nothing', () => {
    const notice = page(2, ['Notice of assessment', 'RRSP deduction limit statement', 'RRSP deduction limit for 2026 19,440', foot('T451 E (19)')]);
    assert.deepEqual(read(notice), { facts: [], counts: {} });
  });
  it('a notice heading stops its own page only; a row that names a notice is no heading', () => {
    const notice = page(1, ['Notice of assessment', 'RRSP deduction limit for 2025 18,500.00', foot('T451 E (19)')]);
    const statement = page(2, ['RRSP deduction limit statement', 'RRSP deduction limit for 2025 18,500.00']);
    const naming = page(3, ['RRSP deduction limit statement', 'Amounts from your 2024 notice of assessment', 'Unused RRSP contributions for 2025 1,500.00']);
    assert.deepEqual(rows(notice, statement, naming), [
      ['t1.rrsp_limit.deduction_limit', '18500.00', null, 2025],
      ['t1.rrsp_limit.unused_contributions', '1500.00', null, 2025],
    ]);
  });
  it('after a T2 page, its later pages read nothing until a form’s own foot code is printed', () => {
    const t2 = page(1, ['T2 Corporation Income Tax Return', 'Tax year end 2024']);
    const statement = page(2, ['RRSP deduction limit statement', 'RRSP deduction limit for 2025 18,500.00']);
    const slip = page(3, ['T5 Statement of Investment Income', 'Box 13 Interest from Canadian sources 120.50', foot('T5 (25)')]);
    assert.deepEqual(rows(t2, statement, slip), [['t1.t5.box_13', '120.50', null, null]]);
  });
  it('a Schedule 7 page reads nothing, by its title or its foot code', () => {
    const byTitle = page(6, ['Schedule 7', 'RRSP deduction limit statement', 'RRSP deduction limit for 2025 18,500.00']);
    const byFoot = page(7, ['RRSP deduction limit statement', 'RRSP deduction limit for 2025 18,500.00', foot('5000-S7 E (25)')]);
    assert.deepEqual(read(byTitle, byFoot), { facts: [], counts: {} });
  });
  it('a T2 page reads nothing, whatever its rows', () => {
    const t2 = page(4, ['T2 Corporation Income Tax Return', 'Interest from Canadian sources 1,200.00', 'Gross business income 8299 50,000.00', foot('T2 E (24) Page 4 of 9')]);
    assert.deepEqual(read(t2), { facts: [], counts: {} });
  });
  it('the existing T1 test return reads nothing, and only the T1 family reads page kinds', () => {
    assert.deepEqual(read(...SYNTHETIC_T1_PAGES), { facts: [], counts: {} });
    assert.deepEqual(Object.keys(SCHEMA_PACK).filter((family) => SCHEMA_PACK[family].pageKinds !== undefined), ['T1']);
    // a notice's own RRSP page prints no notice mark: the family is what keeps it out
    assert.ok(read(...SYNTHETIC_NOA_PAGES).facts.every((fact) => fact.pageNumber === 2));
    assert.deepEqual(read(...SYNTHETIC_T2_PAGES), { facts: [], counts: {} });
  });
  it('a page with no kind’s mark reads nothing', () => {
    assert.deepEqual(read(page(7, ['Federal worksheet', 'Interest from Canadian sources 1,200.00', 'Canada child benefit 6,500'])), { facts: [], counts: {} });
  });
});

describe('the other kinds (#1071)', () => {
  it('training credit limit: by its label on any page, filed under its year', () => {
    assert.deepEqual(rows(page(19, ['Carryforward summary', 'Canada training credit limit for 2026 500'])), [['t1.training_credit.limit', '500.00', null, 2026]]);
  });

  it('benefit estimates: whole dollars kept, an amount alone kept, two amounts held, no amount blank', () => {
    assert.deepEqual(
      rows(page(8, ['Benefit estimates', 'Canada child benefit (CCB) 6,500', 'GST/HST credit 519', 'Canada carbon rebate 120 480', 'BC family benefit'])),
      [
        ['t1.benefits.canada_child_benefit', '6500.00', null, null],
        ['t1.benefits.gst_hst_credit', '519.00', null, null],
        ['t1.benefits.canada_carbon_rebate', '', SEVERAL_HOLD, null],
        ['t1.benefits.bc_family_benefit', '', PAGE_BLANK_HOLD, null],
      ],
    );
  });

  it('T5 slips: each slip’s box its own row, read beside or under its caption', () => {
    const slips = page(44, [
      'T5 Statement of Investment Income',
      'Box 13 Interest from Canadian sources 120.50',
      'Box 10 Actual amount of dividends other than eligible dividends',
      [[0.05, '75.00']],
      'Box 13 Interest from Canadian sources 80.25',
      // whole dollars on a slip: the cents may be lost, so held
      'Box 18 Capital gains dividends 1,000',
    ]);
    assert.deepEqual(rows(slips), [
      ['t1.t5.box_13', '120.50', null, null],
      ['t1.t5.box_13_2', '80.25', null, null],
      ['t1.t5.box_10', '75.00', null, null],
      ['t1.t5.box_18', '1000.00', CENTS_MISSING_HOLD, null],
    ]);
    assert.deepEqual(read(slips).facts.map((fact) => fact.fieldLabel).slice(0, 2), ['Box 13: Interest from Canadian sources (T5 slip 1)', 'Box 13: Interest from Canadian sources (T5 slip 2)']);
  });

  it('interest by payer: each name under the heading and its amount, then the total', () => {
    const list = page(45, ['Investment income summary', 'Interest and other investment income', 'Payer Amount', 'Testland Savings Bank 120.50', 'North Credit Union 80.25', 'Total 200.75', 'Prepared by the software']);
    assert.deepEqual(rows(list), [
      ['t1.investment_income.interest_by_payer_1', '120.50', null, null],
      ['t1.investment_income.interest_by_payer_2', '80.25', null, null],
      ['t1.investment_income.interest_by_payer_total', '200.75', null, null],
    ]);
    assert.equal(read(list).facts[0].fieldLabel, 'Interest from Testland Savings Bank (Investment income statement)');
  });

  it('BC428: rows with no line code; a named line, a row number and a line code are never its amount', () => {
    const bc428 = page(39, [
      'British Columbia Tax BC428',
      'Basic personal amount 58040 12,932.00',
      'Line 75 multiplied by the rate on line 76 14.20 77',
      'Line 72 minus line 77 (if negative, enter 0) 0.00 78',
      'BC tax reduction: Enter the amount from line 71 or line 78, whichever is less 314.20 79',
      'Provincial foreign tax credit 1,000',
      foot('5010-C E (25) Page 2 of 3'),
    ]);
    assert.deepEqual(rows(bc428), [
      ['t1.bc428.bc_tax_reduction', '314.20', null, null],
      // a CRA form prints dollars and cents: no cents printed is held
      ['t1.bc428.provincial_foreign_tax_credit', '1000.00', CENTS_MISSING_HOLD, null],
    ]);
  });

  it('T2125: by label or by its code, the industry code by its shape, the home office carry-forward', () => {
    const t2125 = page(40, [
      'Statement of Business or Professional Activities',
      'Industry code 541510',
      'Gross business income 8299 50,000.00',
      'Adv. 8521 1,200.00',
      'Business-use-of-home expenses 9945 2,400.00',
      'Business-use-of-home expenses available to carry forward 1,500.00',
      'Office expenses 8810 450075',
      foot('T2125 E (25) Page 1 of 6'),
    ]);
    assert.deepEqual(rows(t2125), [
      ['t1.t2125.industry_code', '541510', null, null],
      ['t1.t2125.gross_business_income_8299', '50000.00', null, null],
      ['t1.t2125.advertising_8521', '1200.00', null, null],
      ['t1.t2125.business_use_of_home_expenses_9945', '2400.00', null, null],
      ['t1.t2125.home_expenses_to_carry_forward', '1500.00', null, null],
      // plain digits: their cents may be glued on, so never read
      ['t1.t2125.office_expenses_8810', '', PLAIN_DIGITS_HOLD, null],
    ]);
    const facts = read(t2125).facts;
    assert.equal(facts[1].fieldLabel, 'Line 8299: Gross business income (T2125 business statement)');
    assert.equal(facts[0].valueType, 'text');
  });
});

// #1230: a row's caption printed after a formula in words, its amount box and row number after it.
// Made-up BC428 page: a bare section heading, then the row; rows 77 to 80 end in their row numbers.
describe('a caption printed mid-row, with its amount box after it (#1230)', () => {
  const bc428 = (rowB: string, heading = true) =>
    page(39, [
      'British Columbia Tax BC428',
      ...(heading ? ['British Columbia tax reduction'] : []),
      'Line 75 multiplied by the rate on line 76 14.20 77',
      'Line 72 minus line 77 (if negative, enter 0) 0.00 78',
      rowB,
      'Provincial foreign tax credit 1,000.00 80',
      foot('5010-C E (25) Page 2 of 3'),
    ]);
  const LEAD = 'Line 73 minus line 78 (if negative, enter "0") British Columbia tax reduction';
  const reduction = (...pages: PageWordsFile[]) =>
    read(...pages).facts.filter((fact) => fact.fieldName === 't1.bc428.bc_tax_reduction').map((fact) => [fact.extractionState, fact.extractedValue, fact.holdReason]);

  it('the repro: the row’s two amounts are held, never a blank', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} = 12.50 - 12.50 79`)), [['present', '', SEVERAL_HOLD]]);
  });

  // round 3: a mid-row caption is weaker proof than a row-start one, so its value is always held
  it('one sure amount is its value, held, with or without the heading above it', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} = 12.50 79`)), [['present', '12.50', MID_ROW_HOLD]]);
    assert.deepEqual(reduction(bc428(`${LEAD} = 12.50 79`, false)), [['present', '12.50', MID_ROW_HOLD]]);
  });

  it('a digit run with no decimal mark is held', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} = 1250 79`)), [['present', '', PLAIN_DIGITS_HOLD]]);
  });

  it('a box number after the caption is held as a possible reference, never a blank', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} box 12 79`)), [['present', '', LINE_REFERENCE_HOLD]]);
  });

  it('the wording printed twice mid-row: the one right before the amount box is the caption', () => {
    assert.deepEqual(reduction(bc428(`Enter British Columbia tax reduction from line 73 minus line 78 ${LEAD} = 12.50 79`)), [['present', '12.50', MID_ROW_HOLD]]);
  });

  it('control: "=" and "-" with nothing in the boxes stays blank', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} = - 79`)), [['blank', '', PAGE_BLANK_HOLD]]);
    // with no heading, nothing was read for the row, as before
    assert.deepEqual(reduction(bc428(`${LEAD} = - 79`, false)), []);
  });

  it('control: a caption in brackets names another row, so it is no caption', () => {
    for (const named of ['(British Columbia tax reduction)', '(see the British Columbia tax reduction)']) {
      assert.deepEqual(reduction(bc428(`Line 70 minus line 71 ${named} 12.50 79`)), [['blank', '', PAGE_BLANK_HOLD]], named);
    }
    // a bracket closed before the caption is no bracket around it
    assert.deepEqual(reduction(bc428('Line 70 minus line 71 (if negative, enter 0) British Columbia tax reduction 12.50 79')), [['present', '12.50', MID_ROW_HOLD]]);
  });

  it('control: more words after the caption make it no caption, so the heading’s blank stands', () => {
    assert.deepEqual(reduction(bc428(`${LEAD} from line 47900 of your return 12.50 79`)), [['blank', '', PAGE_BLANK_HOLD]]);
  });

  it('control: a row whose own caption starts it keeps it, whatever caption it names later', () => {
    const page39 = bc428('Provincial foreign tax credit (not the British Columbia tax reduction) 12.50 79');
    assert.deepEqual(rows(page39).filter(([fieldName]) => fieldName === 't1.bc428.provincial_foreign_tax_credit'), [
      ['t1.bc428.provincial_foreign_tax_credit', '12.50', PRINTED_TWICE_HOLD, null],
      ['t1.bc428.provincial_foreign_tax_credit', '1000.00', PRINTED_TWICE_HOLD, null],
    ]);
    assert.deepEqual(reduction(page39), [['blank', '', PAGE_BLANK_HOLD]]);
  });

  // round 2: the RRSP statement prints the year's maximum with the field's words mid-row, above its own row
  it('a field whose row-start row prints an amount is never read mid-row too', () => {
    const statement = page(18, [
      'RRSP Deduction Limit Statement',
      'Earned income for 2025 50,000 5',
      'Maximum RRSP deduction limit for 2026 33,000 6',
      '2026 RRSP Deduction Limit = 12,345 7',
      'Unused RRSP contributions for 2025 0 8',
    ]);
    assert.deepEqual(rows(statement), [
      ['t1.rrsp_limit.earned_income', '50000.00', null, 2025],
      ['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026],
      ['t1.rrsp_limit.unused_contributions', '0.00', null, 2025],
    ]);
  });

  // round 4: a constant the form prints before the field's words is the form's, not the row
  it('a "Maximum" or "Base amount" row is never read as the field: the heading’s blank stands, as on main', () => {
    const statement = page(18, [
      'RRSP Deduction Limit Statement',
      'Earned income for 2025 50,000 5',
      'Maximum RRSP deduction limit for 2026 33,000 6',
      '2026 RRSP Deduction Limit 7',
      'Unused RRSP contributions for 2025 0 8',
    ]);
    assert.deepEqual(rows(statement).filter(([fieldName]) => fieldName === 't1.rrsp_limit.deduction_limit'), [['t1.rrsp_limit.deduction_limit', '', PAGE_BLANK_HOLD, null]]);
    const noYear = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'Maximum RRSP deduction limit 33,000 6', 'Unused RRSP contributions for 2025 0 7']);
    assert.deepEqual(rows(noYear).filter(([fieldName]) => fieldName === 't1.rrsp_limit.deduction_limit'), []);
    assert.deepEqual(reduction(bc428('Base amount for the British Columbia tax reduction 562.00 79')), [['blank', '', PAGE_BLANK_HOLD]]);
  });

  it('a mid-row row with no constant before its words is held; a stronger hold keeps its own words', () => {
    const noYear = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'Line 5 plus line 6 RRSP deduction limit 33,000 7', 'Unused RRSP contributions for 2025 0 8']);
    assert.deepEqual(rows(noYear).filter(([fieldName]) => fieldName === 't1.rrsp_limit.deduction_limit'), [['t1.rrsp_limit.deduction_limit', '33000.00', YEAR_NOT_PRINTED_HOLD, 'unplaced']]);
  });

  it('two mid-row rows for one field on a page are neither read: the heading’s blank stands', () => {
    const twice = page(39, [
      'British Columbia Tax BC428',
      'British Columbia tax reduction',
      'Line 75 multiplied by the rate on line 76 14.20 77',
      'Line 72 minus line 77 (if negative, enter 0) 0.00 78',
      `${LEAD} = 12.50 79`,
      'Line 79 minus line 72 (if negative, enter 0) British Columbia tax reduction = 3.00 80',
      foot('5010-C E (25) Page 2 of 3'),
    ]);
    assert.deepEqual(reduction(twice), [['blank', '', PAGE_BLANK_HOLD]]);
  });

  it('the held row reaches Check answers: it is a row, never a settled blank', () => {
    const facts = read(bc428(`${LEAD} = 12.50 - 12.50 79`)).facts.map((fact, index) => ({ ...fact, id: `f${index}`, status: 'PENDING', editedValue: null }));
    assert.ok(!facts.some((fact) => fact.fieldName === 't1.bc428.bc_tax_reduction' && isSettledBlank(fact)));
    assert.ok(lineRows(facts).some((row) => row.fact.fieldName === 't1.bc428.bc_tax_reduction'));
    assert.ok(paneRows(facts).listed.some((fact) => fact.fieldName === 't1.bc428.bc_tax_reduction'));
  });

  // the T2125 rows whose wording follows a long lead and print no amount after it read as today
  it('control: T2125 rows with prose before the wording and no amount after it are unchanged', () => {
    const part5 = (...lines: Line[]) => page(41, ['Part 5 – Net income (loss) before adjustments', 'Advertising 8521 1,200.00', ...lines, foot('T2125 E (24) Page 3 of 6')]);
    for (const line of [
      'Enter the business part of your Insurance',
      'Include in Other expenses only the business part',
      'Claim only half of your Meals and entertainment',
      'Enter on line 9369 your Net income (loss) before adjustments',
      'Enter on line 9369 your Net income (loss) before adjustments 9369',
    ]) {
      assert.deepEqual(rows(part5(line)), [['t1.t2125.advertising_8521', '1200.00', null, null]], line);
    }
  });
});

// #1230 round 4, from review: a mid-row read across pages and inside lists. Made-up pages only.
describe('a caption printed mid-row: other pages and lists (#1230 round 4)', () => {
  const statement = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'Unused RRSP contributions for 2025 0 6', 'RRSP deduction limit for 2026 12,345 7']);
  const worksheet = (row: string) => page(19, ['RRSP deduction limit worksheet', 'Earned income for 2025 50,000 5', row, 'Unused RRSP contributions for 2025 0 7']);
  const limit = (...pages: PageWordsFile[]) => rows(...pages).filter(([fieldName]) => fieldName === 't1.rrsp_limit.deduction_limit');

  it('another page’s mid-row print never demotes the statement’s clean row-start value', () => {
    assert.deepEqual(limit(statement, worksheet('Maximum RRSP deduction limit for 2026 33,000 6')), [['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026]]);
    // with no constant word before it, the row-start value still wins
    assert.deepEqual(limit(statement, worksheet('Line 5 plus line 6 RRSP deduction limit for 2026 33,000 6')), [['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026]]);
    // control: the worksheet alone is read mid-row, held
    assert.deepEqual(limit(worksheet('Line 5 plus line 6 RRSP deduction limit for 2026 33,000 6')), [['t1.rrsp_limit.deduction_limit', '33000.00', MID_ROW_HOLD, 2026]]);
  });

  it('a mid-row print for another year stands beside the row-start one, held', () => {
    assert.deepEqual(limit(statement, worksheet('Line 5 plus line 6 RRSP deduction limit for 2027 33,000 6')), [
      ['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026],
      ['t1.rrsp_limit.deduction_limit', '33000.00', MID_ROW_HOLD, 2027],
    ]);
  });

  it('on its own page a row-start amount wins whatever year the mid-row row prints', () => {
    const both = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'RRSP deduction limit for 2026 12,345 6', 'Line 5 plus line 6 RRSP deduction limit for 2027 33,000 7']);
    assert.deepEqual(limit(both), [['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026]]);
  });

  it('a mid-row print with no year never stands beside a row-start value, and the other way round', () => {
    assert.deepEqual(limit(statement, worksheet('Line 5 plus line 6 RRSP deduction limit 33,000 6')), [['t1.rrsp_limit.deduction_limit', '12345.00', null, 2026]]);
    const noYearStatement = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'Unused RRSP contributions for 2025 0 6', 'RRSP deduction limit 12,345 7']);
    assert.deepEqual(
      limit(noYearStatement, worksheet('Line 5 plus line 6 RRSP deduction limit for 2026 33,000 6')).map(([, value]) => value),
      ['12345.00'],
    );
  });

  it('T2125: Part 7’s "Business part of home Insurance" never demotes Part 5’s clean Insurance line', () => {
    const part5 = page(41, ['Part 5 – Net income (loss) before adjustments', 'Advertising 8521 1,200.00', 'Insurance 8690 800.00', foot('T2125 E (24) Page 3 of 6')]);
    const part7 = page(42, ['Part 7 – Calculation of business-use-of-home expenses', 'Heat 400.00', 'Business part of home Insurance 250.00', foot('T2125 E (24) Page 4 of 6')]);
    assert.deepEqual(rows(part5, part7).filter(([fieldName]) => fieldName === 't1.t2125.insurance_8690'), [['t1.t2125.insurance_8690', '800.00', null, null]]);
  });

  it('the year of a mid-row row is the one printed with its words, never one in the instruction before them', () => {
    const prose = page(18, ['RRSP Deduction Limit Statement', 'Earned income for 2025 50,000 5', 'Your limit at the end of 2025 carried into RRSP deduction limit 12,345 6', 'Unused RRSP contributions for 2025 0 7']);
    assert.deepEqual(limit(prose), [['t1.rrsp_limit.deduction_limit', '12345.00', YEAR_NOT_PRINTED_HOLD, 'unplaced']]);
  });

  it('a list’s row that names a slip’s box mid-row stays the list’s: every payer and the total are read, as on main', () => {
    const summary = page(5, ['Investment income summary - T5 slips', 'Interest income by payer', 'First Bank 120.00', 'Second Bank T5 slip Interest from Canadian sources 80.00', 'Third Bank 40.00', 'Total 240.00']);
    assert.deepEqual(rows(summary), [
      ['t1.investment_income.interest_by_payer_1', '120.00', null, null],
      ['t1.investment_income.interest_by_payer_2', '', SEVERAL_HOLD, null],
      ['t1.investment_income.interest_by_payer_3', '40.00', null, null],
      ['t1.investment_income.interest_by_payer_total', '240.00', null, null],
    ]);
  });

  it('the list’s own heading row is the list’s too, even when it ends in a slip’s box caption and an amount', () => {
    const summary = page(5, ['Investment income summary - T5 slips', 'Summary of Interest from Canadian sources 240.00', 'First Bank 120.00', 'Second Bank 80.00', 'Third Bank 40.00']);
    assert.deepEqual(rows(summary).filter(([fieldName]) => String(fieldName).startsWith('t1.t5.')), []);
  });
});

// The T2125 prints each line's code beside it. Its home office part (Part 7) and its motor vehicle part
// (Part 10) print "Insurance", "Property taxes" and "Other expenses" again with no code. Laid out like
// the CRA form; every value is made up.
describe('T2125: a row with no code printed is another part’s row (#1074)', () => {
  const part5 = (...lines: Line[]) => page(41, ['Part 5 – Net income (loss) before adjustments', ...lines, foot('T2125 E (24) Page 3 of 6')]);
  const part7 = (...lines: Line[]) => page(42, ['Part 7 – Calculation of business-use-of-home expenses', ...lines, foot('T2125 E (24) Page 4 of 6')]);

  it('a home office property tax is never kept as line 9180 when Part 5’s line is blank', () => {
    const facts = read(part5('Advertising 8521 1,200.00', 'Property taxes 9180'), part7('Heat 400.00', 'Property taxes 1,200.00')).facts;
    assert.deepEqual(
      facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason, fact.pageNumber]),
      [
        ['t1.t2125.advertising_8521', '1200.00', null, 41],
        ['t1.t2125.property_taxes_9180', '1200.00', CODE_NOT_PRINTED_HOLD, 42],
      ],
    );
  });

  it('nor Part 7’s or Part 10’s insurance and other expenses beside Part 5’s own', () => {
    const part10 = page(43, ['Part 10 – Details of other amounts', 'Insurance 640.00', 'Other expenses 75.00', foot('T2125 E (24) Page 5 of 6')]);
    const facts = read(part5('Insurance 8690 800.00', 'Other expenses (specify): Software 9270 600.00'), part7('Insurance 250.00'), part10).facts;
    assert.deepEqual(facts.filter((one) => one.pageNumber !== 41).map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber]), [
      ['t1.t2125.insurance_8690', '250.00', 42],
      ['t1.t2125.insurance_8690', '640.00', 43],
      ['t1.t2125.other_expenses_9270', '75.00', 43],
    ]);
    for (const fact of facts.filter((one) => one.pageNumber !== 41)) assert.match(fact.holdReason ?? '', /line number isn’t printed/, `${fact.fieldName} p${fact.pageNumber}`);
    assert.equal(facts.filter((fact) => fact.holdReason === null).length, 0);
  });

  it('a blank row with no code printed says nothing about the line', () => {
    assert.deepEqual(rows(part5('Advertising 8521 1,200.00'), part7('Property taxes')), [['t1.t2125.advertising_8521', '1200.00', null, null]]);
  });

  it('control: a row found by its words that prints its own code is kept, even after a line it names', () => {
    assert.deepEqual(rows(part5('Property taxes 9180 1,200.00', 'Capital cost allowance (from line 9936 of Area A) 9936 900.00'), part7('Heat 400.00')), [
      ['t1.t2125.property_taxes_9180', '1200.00', null, null],
      ['t1.t2125.capital_cost_allowance_9936', '900.00', null, null],
    ]);
  });

  it('control: a code named by "line" is not the row’s own code', () => {
    assert.deepEqual(rows(part7('Property taxes Line 9180 300.00')), [['t1.t2125.property_taxes_9180', '300.00', CODE_NOT_PRINTED_HOLD, null]]);
    assert.deepEqual(rows(part7('Property taxes, see line 9180 300.00')), [['t1.t2125.property_taxes_9180', '300.00', CODE_NOT_PRINTED_HOLD, null]]);
  });

  // the form prints no code for these, and their wording only in their own part
  it('a row with no code is kept only when it prints its wording and no other word', () => {
    assert.deepEqual(
      rows(
        page(40, ['Part 1 – Identification', 'Industry code 541510', 'Gross sales, commissions or fees 52,000.00', foot('T2125 E (24) Page 1 of 6')]),
        part7('Operating expenses carried forward from previous year 100.00', 'Business-use-of-home expenses available to carry forward 200.00'),
      ),
      [
        ['t1.t2125.industry_code', '541510', null, null],
        ['t1.t2125.gross_sales_3a', '52000.00', null, null],
        ['t1.t2125.home_expenses_carried_forward_from_last_year', '100.00', null, null],
        ['t1.t2125.home_expenses_to_carry_forward', '200.00', null, null],
      ],
    );
    assert.deepEqual(rows(part7('CCA available to carry forward 300.00')), [['t1.t2125.home_expenses_to_carry_forward', '300.00', MORE_WORDS_HOLD, null]]);
    assert.deepEqual(rows(part7('Amount carried forward from previous year of CCA 100.00')), [['t1.t2125.home_expenses_carried_forward_from_last_year', '100.00', MORE_WORDS_HOLD, null]]);
    assert.deepEqual(rows(part7('Heat 400.00', 'CCA available to carry forward')), []);
  });

  it('a row with no code printed twice with different amounts is held, both prints', () => {
    assert.deepEqual(rows(part7('Amount carried forward from previous year 100.00', 'Amount carried forward from previous year 250.00')), [
      ['t1.t2125.home_expenses_carried_forward_from_last_year', '100.00', PRINTED_TWICE_HOLD, null],
      ['t1.t2125.home_expenses_carried_forward_from_last_year', '250.00', PRINTED_TWICE_HOLD, null],
    ]);
    assert.deepEqual(rows(page(40, ['Part 1 – Identification', 'Industry code 541510', 'Industry code 722511', foot('T2125 E (24) Page 1 of 6')])), [
      ['t1.t2125.industry_code', '541510', PRINTED_TWICE_HOLD, null],
      ['t1.t2125.industry_code', '722511', PRINTED_TWICE_HOLD, null],
    ]);
  });

  // nothing else on the T2125 checks an amount right of the code, so it is never read clean from there
  it('an amount right of the row’s own code stays held (#1111)', () => {
    const held = rows(
      part5(
        'Gross business or professional income (total of lines 8000, 8290, and 8230) 8299 50,500.00',
        'Motor vehicle expenses (not including CCA) (amount 15 of Chart A) 9281 2,100.00',
        'Total expenses (total of lines 8521 to 9224, 9275, and 9281 to 9270) 9368 6,500.00',
      ),
    );
    assert.deepEqual(held.map(([fieldName]) => fieldName), ['t1.t2125.gross_business_income_8299', 't1.t2125.motor_vehicle_expenses_9281', 't1.t2125.total_expenses_9368']);
    for (const [fieldName, value, hold] of held) assert.ok(hold !== null && hold !== PAGE_BLANK_HOLD, `${fieldName} ${value}`);
    // an amount each side of the code: never the right one, clean
    const twoAmounts = rows(part5('Advertising 1,200.00 8521 300.00'));
    assert.equal(twoAmounts.length, 1);
    assert.ok(twoAmounts[0][2] !== null && twoAmounts[0][2] !== PAGE_BLANK_HOLD, String(twoAmounts[0]));
  });

  it('anything right of the row’s own code, an amount the reader garbled too, is no blank line (#1111)', () => {
    for (const line of ['Gross profit (line 8299 minus line 8518) 8519 5O', 'Total expenses (total of lines 8521 to 9270) 9368 4l', 'Advertising 8521 l,200.00']) {
      assert.ok(!rows(part5(line)).some(([, , hold]) => hold === PAGE_BLANK_HOLD || hold === null), line);
    }
  });

  // an amount the reader garbled, split in two boxes, short, or the same digits as a code is never a line's name
  it('a number left of the code that may be an amount is no blank line (#1111)', () => {
    for (const line of ['Advertising l,200.00 8521', 'Advertising 1,2S0.00 8521', 'Advertising 1O0 8521', 'Advertising 12 34 8521', 'Advertising 12 8521', 'Advertising 12. 8521', 'Advertising 8000 8521']) {
      const read = rows(part5(line));
      assert.ok(read.length === 1 && read[0][2] !== null && read[0][2] !== PAGE_BLANK_HOLD, `${line}: ${JSON.stringify(read)}`);
    }
    for (const line of ['Gross profit (line 8299 minus line 85l8) 8519', 'Gross profit (line 8299 minus line 8518) l,OOO.OO 8519', 'Gross profit (line 8299 minus line 8518) 3C 8519']) {
      assert.ok(!rows(part5(line)).some(([, , hold]) => hold === PAGE_BLANK_HOLD || hold === null), line);
    }
  });

  it('nothing right of the row’s own code is a blank line: the lines its label names are no amount (#1101)', () => {
    assert.deepEqual(rows(part5('Motor vehicle expenses (not including CCA) (amount 15 of Chart A) 9281', 'Gross business or professional income (total of lines 8000, 8290, and 8230) 8299')), [
      ['t1.t2125.motor_vehicle_expenses_9281', '', PAGE_BLANK_HOLD, null],
      ['t1.t2125.gross_business_income_8299', '', PAGE_BLANK_HOLD, null],
    ]);
    assert.deepEqual(read(part5('Net income (loss) before adjustments (line 8519 minus line 9368) 9369')).facts.map((fact) => [fact.extractionState, fact.holdReason]), [['blank', PAGE_BLANK_HOLD]]);
    // a line letter it names, and its code printed before its words as well as after them
    assert.deepEqual(rows(part5('Adjusted gross sales (line 3C minus line 3D) 8000')), [['t1.t2125.adjusted_gross_sales_8000', '', PAGE_BLANK_HOLD, null]]);
    assert.deepEqual(rows(part5('9369 Net income (loss) before adjustments (line 8519 minus line 9368) 9369')), [['t1.t2125.net_income_before_adjustments_9369', '', PAGE_BLANK_HOLD, null]]);
    // a comma, "and" or "to" carries on a list a line's name began
    for (const names of ['(total of lines 8000 to 8230)', '(line 8000, 12)', '(lines 3C, and 12)']) {
      assert.deepEqual(rows(part5(`Gross business or professional income ${names} 8299`)), [['t1.t2125.gross_business_income_8299', '', PAGE_BLANK_HOLD, null]], names);
    }
  });

  // a comma, "and" or "to" after a word, and "amount" before a code-shaped number, begin no list of lines
  it('a short amount after a comma, "and" or "to", or a code-shaped one after "amount", stays held (#1111)', () => {
    for (const line of ['Interest and bank charges, 12 8710', 'Interest and bank charges and 12 8710', 'Interest and bank charges to 12 8710', 'Interest and bank charges amount 8000 8710']) {
      assert.deepEqual(rows(part5(line)), [['t1.t2125.interest_and_bank_charges_8710', '', PLAIN_DIGITS_HOLD, null]], line);
    }
  });

  it('control: an amount left of the code, or a code before the words, reads the row as before (#1101)', () => {
    assert.deepEqual(rows(part5('Advertising 1,200.00 8521')), [['t1.t2125.advertising_8521', '1200.00', null, null]]);
    assert.deepEqual(rows(part5('Advertising 1200 8521')), [['t1.t2125.advertising_8521', '', PLAIN_DIGITS_HOLD, null]]);
    assert.deepEqual(rows(part5('Advertising 1,200 8521')), [['t1.t2125.advertising_8521', '1200.00', CENTS_MISSING_HOLD, null]]);
    // a number that is no code of the form, between the words and the code, is never taken for a line it names
    assert.deepEqual(rows(part5('Total expenses (total of lines 8521 to 4321) 9368')), [['t1.t2125.total_expenses_9368', '', PLAIN_DIGITS_HOLD, null]]);
    assert.deepEqual(rows(part5('8521 Advertising 1,200.00')), [['t1.t2125.advertising_8521', '1200.00', null, null]]);
  });

  it('control: a kind without the setting reads everything after the label, as before (#1101)', () => {
    const loaded = loadPageKinds(KINDS_FILE);
    const without = { neverOn: loaded.neverOn, kinds: loaded.kinds.map((kind) => ({ ...kind, codePrinted: false })) };
    assert.deepEqual(
      t1PageKindFacts(words(part5('Gross business or professional income (total of lines 8000, 8290, and 8230) 8299 50,500.00')), without).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [['t1.t2125.gross_business_income_8299', '', SEVERAL_HOLD]],
    );
  });

  it('control: a kind without the setting keeps a row found by its words alone', () => {
    const loaded = loadPageKinds(KINDS_FILE);
    const t2125 = loaded.kinds.find((kind) => kind.kind === 't2125');
    assert.equal(t2125?.codePrinted, true);
    assert.deepEqual(loaded.kinds.filter((kind) => kind.codePrinted).map((kind) => kind.kind), ['t2125']);
    const without = { neverOn: loaded.neverOn, kinds: loaded.kinds.map((kind) => ({ ...kind, codePrinted: false })) };
    assert.deepEqual(
      t1PageKindFacts(words(part7('Property taxes 1,200.00')), without).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [['t1.t2125.property_taxes_9180', '1200.00', null]],
    );
  });
});

describe('what each printed shape gives (#1071, CR-2 on #1074)', () => {
  const benefits = (...lines: Line[]) => page(8, ['Benefit estimates', ...lines]);
  const t2125 = (...lines: Line[]) => page(40, ['Statement of Business or Professional Activities', ...lines]);

  it('B1: whole dollars are kept only on a page that prints no cents', () => {
    assert.deepEqual(rows(benefits('GST/HST credit 519', 'Canada carbon rebate 1,200')), [
      ['t1.benefits.gst_hst_credit', '519.00', null, null],
      ['t1.benefits.canada_carbon_rebate', '1200.00', null, null],
    ]);
    // the page prints cents: a plain number may have lost its decimal mark
    assert.deepEqual(rows(benefits('Canada child benefit (CCB) 6,500.00', 'GST/HST credit 51900', 'Canada carbon rebate 1,200')), [
      ['t1.benefits.canada_child_benefit', '6500.00', null, null],
      ['t1.benefits.gst_hst_credit', '', PLAIN_DIGITS_HOLD, null],
      ['t1.benefits.canada_carbon_rebate', '1200.00', CENTS_MISSING_HOLD, null],
    ]);
    assert.deepEqual(rows(page(18, ['RRSP deduction limit statement', 'RRSP deduction limit for 2025 12,340.00', 'Earned income for 2025 910000'])), [
      ['t1.rrsp_limit.deduction_limit', '12340.00', null, 2025],
      ['t1.rrsp_limit.earned_income', '', PLAIN_DIGITS_HOLD, 2025],
    ]);
    // cents glued onto the dollars elsewhere on the page are the same proof
    assert.deepEqual(rows(benefits('GST/HST credit 519', 'Total paid 1,23456', 'Total owed 2,34567')), [['t1.benefits.gst_hst_credit', '', PLAIN_DIGITS_HOLD, null]]);
  });

  it('B1: whole dollars up to seven digits; more is held', () => {
    assert.deepEqual(rows(benefits('Canada child benefit 1234567')), [['t1.benefits.canada_child_benefit', '1234567.00', null, null]]);
    assert.deepEqual(rows(benefits('Canada child benefit 12345678')), [['t1.benefits.canada_child_benefit', '', PLAIN_DIGITS_HOLD, null]]);
  });

  it('B2: a year-shaped amount is held, never blank; a year after "for" is the row’s year', () => {
    assert.deepEqual(rows(benefits('Canada child benefit 2000')), [['t1.benefits.canada_child_benefit', '', YEAR_SHAPED_HOLD, null]]);
    assert.deepEqual(rows(page(18, ['RRSP deduction limit statement', 'Allowable RRSP contributions deducted for 2025 2000', 'Available contribution room for 2026'])), [
      ['t1.rrsp_limit.contributions_deducted', '', YEAR_SHAPED_HOLD, 2025],
      ['t1.rrsp_limit.available_contribution_room', '', PAGE_BLANK_HOLD, null],
    ]);
    assert.deepEqual(rows(benefits('Canada child benefit 2,000')), [['t1.benefits.canada_child_benefit', '2000.00', null, null]]);
  });

  it('B3: a box reads the row below only when that row prints no label or box of its own', () => {
    const slip = page(44, ['T5 Statement of Investment Income', 'Box 10 Actual amount of dividends other than eligible dividends', 'Box 13 Interest from Canadian sources 80.25']);
    assert.deepEqual(rows(slip), [
      ['t1.t5.box_10', '', PAGE_BLANK_HOLD, null],
      ['t1.t5.box_13', '80.25', null, null],
    ]);
    const coded = page(44, ['T5 Statement of Investment Income', 'Box 10 Actual amount of dividends other than eligible dividends', [[0.2, '13'], [0.3, '80.25']]]);
    assert.deepEqual(rows(coded), [['t1.t5.box_10', '', PAGE_BLANK_HOLD, null]]);
    // #1088: the list's heading is no box row, so no blank box 13 is read from it
    const both = page(45, ['Investment income summary', 'T5 slips', 'Interest from Canadian sources', 'Testland Savings Bank 120.50', 'Total 120.50']);
    assert.deepEqual(rows(both), [
      ['t1.investment_income.interest_by_payer_1', '120.50', null, null],
      ['t1.investment_income.interest_by_payer_total', '120.50', null, null],
    ]);
  });

  it('B3: an amount read under a caption is taken: a list under the same heading never reads it again', () => {
    const both = page(45, ['Investment income summary', 'T5 slips', 'Interest from Canadian sources', [[0.15, '120.50']], 'Total 120.50']);
    assert.deepEqual(rows(both), [['t1.t5.box_13', '120.50', null, null]]);
  });

  it('B3: an amount read under a caption is that box’s alone', () => {
    const slip = page(44, ['T5 slips', 'Box 10 Actual amount of dividends other than eligible dividends', [[0.15, '75.00']], 'Box 11 Taxable amount of dividends other than eligible dividends']);
    assert.deepEqual(rows(slip), [
      ['t1.t5.box_10', '75.00', null, null],
      ['t1.t5.box_11', '', PAGE_BLANK_HOLD, null],
    ]);
  });

  it('negatives in brackets or with a leading minus; a trailing minus is held', () => {
    assert.deepEqual(rows(t2125('Advertising 8521 (1,200.00)', 'Office expenses 8810 -45.10', 'Supplies 8811 300.00-')), [
      ['t1.t2125.advertising_8521', '-1200.00', null, null],
      ['t1.t2125.office_expenses_8810', '-45.10', null, null],
      ['t1.t2125.office_stationery_and_supplies_8811', '300.00', MINUS_AFTER_HOLD, null],
    ]);
  });

  it('a dollars box and its cents box side by side are one amount; apart, two', () => {
    const glued: PlacedLine = [...flowLine('Office expenses 8810'), [0.5, '1,200'], [0.535, '45']];
    const apart: PlacedLine = [...flowLine('Supplies 8811'), [0.5, '1,200'], [0.6, '45']];
    assert.deepEqual(rows(t2125(glued, apart)), [
      ['t1.t2125.office_expenses_8810', '1200.45', null, null],
      ['t1.t2125.office_stationery_and_supplies_8811', '', SEVERAL_HOLD, null],
    ]);
  });

  it('what reads as no amount is held: an amount’s odd shape, a code’s odd shape', () => {
    assert.deepEqual(rows(t2125('Industry code 5415', 'Office expenses 8810 1,23.45')), [
      ['t1.t2125.industry_code', '', CODE_UNREADABLE_HOLD, null],
      ['t1.t2125.office_expenses_8810', '', UNREADABLE_HOLD, null],
    ]);
  });

  it('a row or a payer that reads like a SIN keeps no value, and no nine-digit run in its label', () => {
    const grouped = `${SAMPLE_SIN.slice(0, 3)} ${SAMPLE_SIN.slice(3, 6)} ${SAMPLE_SIN.slice(6)}`;
    assert.deepEqual(rows(benefits(`Canada child benefit ${grouped}`)), [['t1.benefits.canada_child_benefit', '', ROW_SIN_HOLD, null]]);
    const list = page(45, [
      'Investment income summary',
      'Interest and other investment income',
      `Testland Bank ${grouped} 120.50`,
      `North Acct${SAMPLE_SIN} Union 80.25`,
    ]);
    const facts = read(list).facts;
    assert.deepEqual(
      facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]),
      [
        ['t1.investment_income.interest_by_payer_1', '', ROW_SIN_HOLD],
        ['t1.investment_income.interest_by_payer_2', '', ROW_SIN_HOLD],
      ],
    );
    assert.deepEqual(facts.map((fact) => fact.fieldLabel), ['Interest from (Investment income statement)', 'Interest from (Investment income statement)']);
    assert.doesNotMatch(JSON.stringify(facts.map(({ fieldName, fieldLabel, extractedValue, holdReason }) => [fieldName, fieldLabel, extractedValue, holdReason])), /\d{9}/);
    // nine digits that are no SIN: the amount is kept, the run never reaches the label
    const notSin = [...'0123456789'].map((last) => `${SAMPLE_SIN.slice(0, 8)}${last}`).find((digits) => !luhnOk(digits)) as string;
    const kept = read(page(45, ['Investment income summary', 'Interest and other investment income', `Testland Ref${notSin} Bank 50.00`])).facts;
    assert.deepEqual(kept.map((fact) => [fact.fieldLabel, fact.extractedValue, fact.holdReason]), [['Interest from Testland Bank (Investment income statement)', '50.00', null]]);
  });
});

// OCR can read an amount's digits as letters that look like them: 0 as O, 1 as l, I or |, 5 as S. Made-up
// amounts; on main each of these rows read blank, or was dropped.
describe('an amount OCR read as look-alike letters is held, never blank (#1120)', () => {
  const part5 = (...lines: Line[]) => page(41, ['Part 5 – Net income (loss) before adjustments', ...lines, foot('T2125 E (24) Page 3 of 6')]);
  const list = (row: string) => page(45, ['Investment income summary', 'Interest and other investment income', 'Payer Amount', row, 'North Credit Union 80.25', 'Total 200.75', 'Prepared by the software']);

  it('a word of look-alikes with money punctuation, a dollar sign, OO or | is held as unreadable', () => {
    for (const amount of ['l,OOO.OO', 'lOO.OO', '$l,OOO', '$SO', 'O.OO', 'lS.SO', 'SOO', '(l,OOO.OO)', '|S', '1OO', '5,OOO', '1,2OO.OO', 'l,OOO.OO-', 'lOO.OO-']) {
      assert.deepEqual(rows(part5(`Advertising 8521 ${amount}`)), [['t1.t2125.advertising_8521', '', UNREADABLE_HOLD, null]], amount);
      assert.deepEqual(rows(part5(`Advertising ${amount} 8521`)), [['t1.t2125.advertising_8521', '', UNREADABLE_HOLD, null]], amount);
    }
  });

  it('on every page kind: a payer in a list, and an RRSP limit', () => {
    assert.deepEqual(rows(list('Testland Savings Bank lOO.OO')), [
      ['t1.investment_income.interest_by_payer_1', '', UNREADABLE_HOLD, null],
      ['t1.investment_income.interest_by_payer_2', '80.25', null, null],
      ['t1.investment_income.interest_by_payer_total', '200.75', null, null],
    ]);
    assert.deepEqual(rows(list('Testland Savings Bank l2O.SO')).map(([, value, hold]) => [value, hold]), [['', UNREADABLE_HOLD], ['80.25', null], ['200.75', null]]);
    assert.deepEqual(rows(page(18, ['RRSP Deduction Limit Statement', 'RRSP deduction limit for 2025 lO,OOO', 'RRSP deduction limit for 2026 19,440'])).map(([, value, hold]) => [value, hold]), [
      ['', UNREADABLE_HOLD],
      ['19440.00', null],
    ]);
  });

  it('control: a real word of the same letters is a word, never an amount', () => {
    for (const word of ['Soil', 'Iso', 'Oil', 'SOIL', 'SILO', 'IOS', 'So', 'Is', 'I', 'loo', 'S.', 'I.O.U.', 'Sales', 'Other', '1990s']) {
      assert.deepEqual(rows(part5(`Advertising 8521 ${word} 1,200.00`)), [['t1.t2125.advertising_8521', '1200.00', null, null]], word);
    }
    // nothing right of the code, and only words left of it: the line is blank (#1101)
    assert.deepEqual(rows(part5('Advertising Soil 8521')), [['t1.t2125.advertising_8521', '', PAGE_BLANK_HOLD, null]]);
    assert.deepEqual(rows(list('Silo Savings Bank 120.50')).map(([, value, hold]) => [value, hold]), [['120.50', null], ['80.25', null], ['200.75', null]]);
  });

  it('control: an amount with a real digit and one look-alike is held as before, and a clean amount stays clean', () => {
    assert.deepEqual(rows(part5('Advertising 8521 1O0 1,200.00')), [['t1.t2125.advertising_8521', '', SEVERAL_HOLD, null]]);
    assert.deepEqual(rows(part5('Advertising 8521 1,2S0.00')), [['t1.t2125.advertising_8521', '', UNREADABLE_HOLD, null]]);
    assert.deepEqual(rows(part5('Advertising 8521 1,200.00')), [['t1.t2125.advertising_8521', '1200.00', null, null]]);
  });

  const payers = (...listRows: string[]) =>
    read(page(45, ['Investment income summary', 'Interest and other investment income', ...listRows, 'Total 200.75', 'Prepared by the software'])).facts.map((fact) => [fact.fieldName.replace('t1.investment_income.interest_by_payer_', ''), fact.extractedValue, fact.holdReason]);
  const THREE = [['1', '120.50', null], ['2', '80.25', null], ['total', '200.75', null]];

  it('a lone | is a table rule, never an amount: in a row, at its end, and in the list header', () => {
    assert.deepEqual(rows(part5('Advertising 8521 | 1,200.00')), [['t1.t2125.advertising_8521', '1200.00', null, null]]);
    // a rule with no amount after it reads like the row with nothing printed: blank, never held
    const blank = [['t1.t2125.advertising_8521', '', PAGE_BLANK_HOLD, null]];
    assert.deepEqual(rows(part5('Advertising 8521')), blank);
    assert.deepEqual(rows(part5('Advertising 8521 ||')), blank);
    assert.deepEqual(rows(part5('Advertising 8521 |')), blank);
    assert.deepEqual(payers('Payer | Amount', 'Testland Savings Bank 120.50', 'North Credit Union 80.25'), THREE);
  });

  it('a payer whose name starts with a look-alike word keeps its name and its amount, first or later in the list', () => {
    assert.deepEqual(payers('Payer Amount', '| Testland Savings Bank 120.50', 'North Credit Union 80.25'), THREE);
    assert.deepEqual(payers('Payer Amount', 'SOO Line Credit Union 120.50', 'North Credit Union 80.25'), THREE);
    const later = [['1', '80.25', null], ['2', '120.50', null], ['total', '200.75', null]];
    assert.deepEqual(payers('Payer Amount', 'North Credit Union 80.25', '| Testland Savings Bank 120.50'), later);
    assert.deepEqual(payers('Payer Amount', 'North Credit Union 80.25', 'S.O.S. Savings 120.50'), later);
    // control: the same look-alike word after the name is the payer's amount, held
    assert.deepEqual(payers('Payer Amount', 'North Credit Union 80.25', 'Testland Savings SOO'), [['1', '80.25', null], ['2', '', UNREADABLE_HOLD], ['total', '200.75', null]]);
  });
});

describe('a line number inside a row’s label is never its amount (#1207)', () => {
  // made-up layout of an RRSP worksheet's foot: label words at the left, "=" and the amount box
  // at the right, the printed row numbers 42, 43, 44 in the right margin; no cents on the page
  const worksheet = (label: string, box?: string) =>
    page(18, [
      'RRSP deduction limit statement',
      [...flowLine('Other applicable deductions (specify): +'), [0.77, '42']],
      [...flowLine('Add lines 38 to 42 ='), [0.8, '-'], [0.93, '43']],
      [...flowLine(label), [0.8, '='], ...(box === undefined ? [] : [[0.85, box] as const]), [0.93, '44']],
    ]);
  const earned = (label: string, box?: string) => rows(worksheet(label, box)).filter(([name]) => name === 't1.rrsp_limit.earned_income');
  const GLUED = '2025Earned income amount(Line 37 less Line 43)';
  // the label's own words left with no amount: a row that names lines, read as no row, as the spaced
  // form always was, so no value and nothing to accept
  const NONE: unknown[] = [];
  const value = (amount: string) => [['t1.rrsp_limit.earned_income', amount, null, 2025]];

  it('"amount(Line 37 less Line 43)" glued by OCR, box empty: no amount', () => {
    assert.deepEqual(earned(GLUED), NONE);
  });

  it('the spaced "amount (Line 37 less Line 43)", box empty: no amount', () => {
    assert.deepEqual(earned('2025Earned income amount (Line 37 less Line 43)'), NONE);
  });

  it('a real amount in the box equal to a line the label names is read', () => {
    assert.deepEqual(earned(GLUED, '37'), value('37.00'));
    assert.deepEqual(earned(GLUED, '43'), value('43.00'));
  });

  it('a different real amount in the box is read', () => {
    assert.deepEqual(earned(GLUED, '52,300'), value('52300.00'));
    assert.deepEqual(earned(GLUED, '9100'), value('9100.00'));
  });

  it('"add lines 38 to 42", box empty: the line after "to" is no amount, nor after a comma or "and"', () => {
    assert.deepEqual(earned('2025Earned income (add lines 38 to 42)'), NONE);
    assert.deepEqual(earned('2025Earned income (add lines 38, 39 and 42)'), NONE);
    assert.deepEqual(earned('2025Earned income (total of(lines 38 to 42)'), NONE);
  });

  it('a line or a worksheet named "from line N", glued or not, is no amount', () => {
    assert.deepEqual(earned('2025Earned income from line 12'), NONE);
    assert.deepEqual(earned('2025Earned income amount from line 20800'), NONE);
    assert.deepEqual(earned('2025Earned income amount(from-line 20800)'), NONE);
    assert.deepEqual(earned('2025Earned income of-Line 12'), NONE);
    assert.deepEqual(earned('2025Earned income amountLine 12'), NONE);
    assert.deepEqual(earned('2025Earned income AMOUNT(LINE 12'), NONE);
  });

  it('a 0 printed in the box is 0; a populated normal row reads as before', () => {
    assert.deepEqual(earned(GLUED, '0'), value('0.00'));
    assert.deepEqual(earned('Earned income for 2025', '9,100'), value('9100.00'));
    assert.deepEqual(rows(RRSP_PAGE).find(([name]) => name === 't1.rrsp_limit.earned_income'), ['t1.rrsp_limit.earned_income', '9100.00', null, 2025]);
  });

  it('several numbers on one row, label references and a real amount: only the amount', () => {
    assert.deepEqual(earned('2025Earned income amount(Line 37 less Line 43, of-Line 12)', '5,500'), value('5500.00'));
    assert.deepEqual(earned('2025Earned income (add lines 38 to 42)', '6,000'), value('6000.00'));
  });

  // review of #1208: a word ending in a capitalised line word ("PipeLines", "Pipe-Line") names no line
  // before money: only a number shaped like a line number is skipped after it
  it('a slip row: money after a glued payer word ending in "Lines" is read', () => {
    assert.deepEqual(rows(page(44, ['T5 Statement of Investment Income', 'Box 24 Actual amount of eligible dividends TC PipeLines 1,200.00'])), [['t1.t5.box_24', '1200.00', null, null]]);
  });

  it('an RRSP row: money after a glued "Pipe-Line" or "PipeLine" is read', () => {
    const rrsp = (line: string) => rows(page(18, ['RRSP deduction limit statement', line]));
    assert.deepEqual(rrsp('Earned income for 2025 Pipe-Line 120.50'), [['t1.rrsp_limit.earned_income', '120.50', null, 2025]]);
    assert.deepEqual(rrsp('Earned income for 2025 PipeLine 9,100'), [['t1.rrsp_limit.earned_income', '9100.00', null, 2025]]);
  });

  it('an ordinary camel-case or hyphenated word never blocks a money amount', () => {
    for (const word of ['PipeLines', 'McLine', 'XBox', 'SmartCase', 'HomePage', 'CounterPart', 'e-Form', 'on-line', 'Hot-Line', 'Step-by-step', 'PIPE-LINE']) {
      assert.deepEqual(rows(page(18, ['RRSP deduction limit statement', `Earned income for 2025 ${word} 9,100`])), [['t1.rrsp_limit.earned_income', '9100.00', null, 2025]], word);
    }
  });

  it('"à" or "a" joins a list of lines only as a whole word: "(a)", "a)" or "3A" join none', () => {
    assert.deepEqual(earned('2025Earned income (lignes 38 à 42)'), NONE);
    assert.deepEqual(earned('2025Earned income (lignes 38 a 42)'), NONE);
    for (const join of ['(a)', 'a)', '3A']) {
      // the number after it is kept: with the box's amount, two amounts are held, never one dropped
      assert.deepEqual(earned(`2025Earned income line 38 ${join} 42`, '5,500'), [['t1.rrsp_limit.earned_income', '', SEVERAL_HOLD, 2025]], join);
    }
  });

  it('control: a number after "to" or a comma that follows no named line is still a candidate', () => {
    // "to 37" names no line: the number is kept and, with the box, two amounts are held
    assert.deepEqual(earned('2025Earned income up to 37', '5,500'), [['t1.rrsp_limit.earned_income', '', SEVERAL_HOLD, 2025]]);
  });
});

describe('an unclear whole number after a line word, the row’s only number, is held (#1211)', () => {
  const rrsp = (line: string) => rows(page(18, ['RRSP deduction limit statement', line]));
  const HELD = [['t1.rrsp_limit.earned_income', '', LINE_REFERENCE_HOLD, 2025]];
  const value = (amount: string) => [['t1.rrsp_limit.earned_income', amount, null, 2025]];
  const NONE: unknown[] = [];
  const worksheet = (label: string, box?: string) =>
    page(18, ['RRSP deduction limit statement', [...flowLine(label), [0.8, '='], ...(box === undefined ? [] : [[0.85, box] as const])]]);

  it('glued: a whole number alone after "PipeLine", "PipeLines", "PIPE-LINE" or "pipe-line" is held', () => {
    for (const word of ['PipeLine', 'PipeLines', 'PIPE-LINE', 'pipe-line', 'Pipe-Lines']) {
      assert.deepEqual(rrsp(`Earned income for 2025 ${word} 500`), HELD, word);
    }
  });

  it('spaced: a whole number alone after "line" or "lines", any case, is held', () => {
    for (const word of ['Line', 'line', 'LINE', 'Lines', 'lines', 'LiNeS']) {
      assert.deepEqual(rrsp(`Earned income for 2025 ${word} 500`), HELD, word);
    }
  });

  it('never a verified blank: a number after a short "Box" word is held, not blank', () => {
    assert.deepEqual(rrsp('Earned income for 2025 Box 500'), HELD);
  });

  it('a printed "0" alone after the word is held; "0.00" is read', () => {
    assert.deepEqual(rrsp('Earned income for 2025 Line 0'), HELD);
    assert.deepEqual(rrsp('Earned income for 2025 PipeLine 0'), HELD);
    assert.deepEqual(rrsp('Earned income for 2025 Line 0.00'), value('0.00'));
  });

  it('decimals and comma amounts after the word are read, never held', () => {
    assert.deepEqual(rrsp('Earned income for 2025 Line 500.00'), value('500.00'));
    assert.deepEqual(rrsp('Earned income for 2025 lines 1,500'), value('1500.00'));
    assert.deepEqual(rrsp('Earned income for 2025 PipeLine 500.00'), value('500.00'));
    assert.deepEqual(rrsp('Earned income for 2025 PipeLine 1,500'), value('1500.00'));
  });

  it('the amount in the box after "=" is read, alone or after a line the label names', () => {
    assert.deepEqual(rows(worksheet('Earned income for 2025 PipeLine', '500')), value('500.00'));
    assert.deepEqual(rows(worksheet('Earned income for 2025 Line', '500')), value('500.00'));
    assert.deepEqual(rows(worksheet('Earned income for 2025 PipeLine 12', '500')), value('500.00'));
    // the number before "=" sits in the label, ahead of the box: an empty box is no amount, no hold
    assert.deepEqual(rows(worksheet('Earned income for 2025 PipeLine 12')), NONE);
  });

  it('a formula or a named line is no amount and no hold', () => {
    for (const label of [
      '(Line 37 less Line 43)',
      'amount(Line 37 less Line 43)',
      'amount (the total Line 43)',
      'amount(Line 37',
      'AMOUNT(LINE 12',
      'from line 12',
      'amount(from-line 20800)',
      'of-Line 12',
      'see line 12',
      '(add lines 38 to 42)',
      'lines 38, 39',
      'Line 12 of your return',
    ]) {
      assert.deepEqual(rrsp(`Earned income for 2025 ${label}`), NONE, label);
    }
  });

  it('a slip row: a whole number alone after a glued line word is held', () => {
    const slip = (...lines: Line[]) => rows(page(44, ['T5 Statement of Investment Income', ...lines]));
    assert.deepEqual(slip('Box 24 Actual amount of eligible dividends TC PipeLine 500'), [['t1.t5.box_24', '', LINE_REFERENCE_HOLD, null]]);
    // the amount printed under the caption is still the box's
    assert.deepEqual(slip('Box 24 Actual amount of eligible dividends TC PipeLine 7', [[0.2, '1,200.00']]), [['t1.t5.box_24', '1200.00', null, null]]);
  });
});

describe('review of #1214: an unclear number is never read through its cents, a stray letter or a pointed money word', () => {
  const rrsp = (line: Line) => rows(page(18, ['RRSP deduction limit statement', line]));
  const slip = (line: Line) => rows(page(44, ['T5 Statement of Investment Income', line]));
  const HELD = [['t1.rrsp_limit.earned_income', '', LINE_REFERENCE_HOLD, 2025]];
  const SLIP_HELD = [['t1.t5.box_24', '', LINE_REFERENCE_HOLD, null]];
  const value = (amount: string) => [['t1.rrsp_limit.earned_income', amount, null, 2025]];
  const NONE: unknown[] = [];
  // a dollars box and its cents box side by side, right after the label's words
  const boxes = (label: string, dollars: string, cents: string): Line => [...flowLine(label), [0.7, dollars], [0.72, cents]];

  it('a cents box after the unclear number is held with it, never read alone', () => {
    assert.deepEqual(slip(boxes('Box 24 Actual amount of eligible dividends TC PipeLine', '500', '00')), SLIP_HELD);
    assert.deepEqual(slip('Box 24 Actual amount of eligible dividends TC PipeLine 500 00'), SLIP_HELD);
    assert.deepEqual(rrsp(boxes('Earned income for 2025 Line', '500', '25')), HELD);
    assert.deepEqual(rrsp(boxes('Earned income for 2025 Line', '500', '00')), HELD);
  });

  it('a stray two-digit word after the cents box never makes the cents a dollars box', () => {
    const three = (label: string, ...cells: string[]): Line => [...flowLine(label), ...cells.map((cell, at) => [0.7 + 0.02 * at, cell] as const)];
    assert.deepEqual(slip(three('Box 24 Actual amount of eligible dividends TC PipeLine', '500', '00', '25')), SLIP_HELD);
    assert.deepEqual(rrsp(three('Earned income for 2025 Line', '500', '00', '12')), HELD);
    // control: a dollars box that starts with another digit, with its cents, is the amount
    assert.deepEqual(rrsp(three('Earned income for 2025 Line', '500', '25', '00')), value('25.00'));
  });

  it('control: a line number, then a dollars and cents box, reads the amount', () => {
    assert.deepEqual(rrsp(boxes('Earned income for 2025 Line 12', '500', '00')), value('500.00'));
    // a two-digit dollars box with its own cents box is the amount, not the line number's cents
    assert.deepEqual(rrsp(boxes('Earned income for 2025 Line 12', '50', '00')), value('50.00'));
  });

  it('money after a pointing word or an open bracket and a line word is held, never accepted', () => {
    for (const words of ['see line 1,200', 'see Box 1,200.00', '(Line 23,600', 'see page 12.50', 'from line 500.00']) {
      assert.deepEqual(rrsp(`Earned income for 2025 ${words}`), HELD, words);
    }
  });

  it('money after a line word with nothing pointing at it is read as money', () => {
    // the CRA prints no line, box or page number with cents or a thousands comma
    assert.deepEqual(rrsp('Earned income for 2025 Line 23,600'), value('23600.00'));
    assert.deepEqual(rrsp('Earned income for 2025 page 12.50'), value('12.50'));
  });

  it('a stray letter, CR or DR, or a capitalised name after the number is no label: held', () => {
    for (const after of ['o', 'l', 'CR', 'cr', 'DR']) {
      assert.deepEqual(rrsp(`Earned income for 2025 Line 500 ${after}`), HELD, after);
    }
    assert.deepEqual(slip('Box 24 Actual amount of eligible dividends TC PipeLine 500 Recipient name'), SLIP_HELD);
  });

  it('a box word and its number after the number end the label: held', () => {
    assert.deepEqual(slip('Box 24 Actual amount of eligible dividends TC PipeLine 500 box 21 report code'), SLIP_HELD);
  });

  it('a capitalised formula word after the number carries the label on: no amount, no hold', () => {
    assert.deepEqual(rrsp('Earned income for 2025 Line 12 Of Schedule 3'), NONE);
    assert.deepEqual(rrsp('Earned income for 2025 Line 12 Less'), NONE);
  });

  it('a number after a line word that is no whole number ("14.1") is no amount and no hold', () => {
    assert.deepEqual(rrsp('Earned income for 2025 Line 14.1'), NONE);
  });
});

// 12-06: a T2125 row that prints its amount twice, or names the line it takes away from glued to "minus". Made-up pages only.
describe('T2125: the same amount printed twice, and "minusline" glued (12-06)', () => {
  const part3 = (...lines: Line[]) => page(40, ['Part 3 – Business income', ...lines, foot('T2125 E (24) Page 2 of 6')]);
  const part5 = (...lines: Line[]) => page(41, ['Part 5 – Net income (loss) before adjustments', ...lines, foot('T2125 E (24) Page 3 of 6')]);

  it('one amount printed twice side by side is one value', () => {
    assert.deepEqual(rows(part5('Total expenses 9368 4,200.00 4,200.00')), [['t1.t2125.total_expenses_9368', '4200.00', null, null]]);
  });

  it('control: two different amounts, a sign between, or plain digits stay several', () => {
    for (const line of ['Total expenses 9368 4,200.00 4,300.00', 'Total expenses 9368 4,200.00 - 4,200.00', 'Total expenses 9368 420000 420000']) {
      assert.deepEqual(rows(part5(line)).map(([field, value]) => [field, value]), [['t1.t2125.total_expenses_9368', '']], line);
      assert.notEqual(rows(part5(line))[0][2], null, line);
    }
  });

  // #1278: "Total of amounts 9B to 9V" names the form's lines; on main the code was read as plain digits,
  // and with the code kept whole the row was dropped as words, with no outcome at all
  it('a total that names its amounts by letter ("amounts 9B to 9V") is blank, never missing', () => {
    assert.deepEqual(rows(part5('Total expenses: Total of amounts 9B to 9V 9368')), [['t1.t2125.total_expenses_9368', '', PAGE_BLANK_HOLD, null]]);
  });

  it('a row printing its own code whose words name no line is held, never missing', () => {
    for (const line of ['Total expenses: Total of things 9B or 9V 9368', 'Total expenses: Total of the 9B things 9368']) {
      assert.deepEqual(rows(part5(line)), [['t1.t2125.total_expenses_9368', '', UNREADABLE_HOLD, null]], line);
    }
  });

  // #1278 re-review nit: "amounts" names a line only by its letter; "amounts 12" may be an amount, held as on main
  it('"amounts" before a plain short number is no line name: held, never a blank', () => {
    const [[field, value, hold]] = rows(part5('Total expenses: Total of amounts 12 9368'));
    assert.deepEqual([field, value], ['t1.t2125.total_expenses_9368', '']);
    assert.notEqual(hold, PAGE_BLANK_HOLD);
    assert.notEqual(hold, null);
  });

  // #1278 re-review: after the row's own code, a row letter or a bracketed word with no digit is no amount
  it('a row letter or a bracketed word after the code is still a proven blank', () => {
    assert.deepEqual(rows(part5('Advertising 8521 AB')), [['t1.t2125.advertising_8521', '', PAGE_BLANK_HOLD, null]]);
    for (const line of ['Advertising 8521 OO', 'Advertising 8521 OO.']) {
      const [[, , hold]] = rows(part5(line));
      assert.notEqual(hold, PAGE_BLANK_HOLD, line);
      assert.notEqual(hold, null, line);
    }
    for (const line of ['Total expenses 9368 (specify)', 'Total expenses (specify): 9368 (specify):', 'Total expenses (specify):* 9368', 'Total expenses 9368 AB']) {
      assert.deepEqual(rows(part5(line)), [['t1.t2125.total_expenses_9368', '', PAGE_BLANK_HOLD, null]], line);
    }
  });

  it('control: a digit, or other words, after the code is never a blank', () => {
    // "OO" is a garbled amount (#1278 third review), never a row letter
    for (const line of ['Total expenses 9368 (12)', 'Total expenses 9368 See attached', 'Salaries, wages and benefits (including employer’s contributions) 9060 3N', 'Total expenses 9368 OO', 'Total expenses 9368 OO.']) {
      const found = rows(part5(line));
      assert.equal(found.length, 1, line);
      assert.notEqual(found[0][2], PAGE_BLANK_HOLD, line);
      assert.notEqual(found[0][2], null, line);
    }
  });

  // #1278 re-review S3: a print held empty for its words alone is no second amount beside a clean one
  it('a words-only print beside a clean amount on another page leaves the amount alone', () => {
    const other = page(42, ['Part 5 – Net income (loss) before adjustments', 'Total expenses: Total of things 9B or 9V 9368', foot('T2125 E (24) Page 4 of 6')]);
    assert.deepEqual(rows(part5('Total expenses 9368 4,200.00'), other), [['t1.t2125.total_expenses_9368', '4200.00', null, null]]);
    // control: alone, the words-only print is still held
    assert.deepEqual(rows(other), [['t1.t2125.total_expenses_9368', '', UNREADABLE_HOLD, null]]);
  });

  it('"minusline 8500" names a line, never an amount: the rows are blank', () => {
    assert.deepEqual(rows(part3('Cost of goods sold: Amount 9V minusline 8500 8518', 'Gross profit (or loss): Amount 9P minusline 8518 8519')), [
      ['t1.t2125.cost_of_goods_sold_8518', '', PAGE_BLANK_HOLD, null],
      ['t1.t2125.gross_profit_8519', '', PAGE_BLANK_HOLD, null],
    ]);
  });

  it('a row after "minusline" keeps its own amount', () => {
    assert.deepEqual(rows(part5('Your net income (loss): Amount 9D minusline 9945 9946 4,200.00')), [['t1.t2125.net_income_9946', '4200.00', null, null]]);
  });

  it('a caption that goes on into other words is another row, never the line', () => {
    assert.deepEqual(
      rows(part5('Your net income (loss) 9946 4,200.00'), page(42, ['Part 6 – Your net income (loss)', 'Net income (loss) after adjustments 3,100.00', foot('T2125 E (24) Page 4 of 6')])),
      [['t1.t2125.net_income_9946', '4200.00', null, null]],
    );
  });

  it('control: "online" and "inline" are words, never "line"', () => {
    for (const word of ['online', 'inline']) {
      assert.deepEqual(rows(part5(`Advertising ${word} 8521 1,200.00`)), [['t1.t2125.advertising_8521', '1200.00', null, null]], word);
    }
  });
});
