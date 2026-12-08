import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decideFamily, FAMILY_OF_LABEL, HOLD_BELOW, isT2SchedulePage } from '../family.ts';
import { classify, type ClassifyPage, type ClassifyWord } from '../rules.ts';

// #990: a T2's own schedules are the T2's, though Schedule 1 alone sorts as a statement.
// Public form wording only; every amount is made up.

const formPage = (pageNumber: number, header: readonly string[], body: readonly string[], footer: readonly string[] = []): ClassifyPage => {
  const rows: Array<[string, number]> = [
    ...header.map((text, index): [string, number] => [text, 0.03 + 0.02 * index]),
    ...body.map((text, index): [string, number] => [text, 0.2 + 0.03 * index]),
    ...footer.map((text, index): [string, number] => [text, 0.95 + 0.01 * index]),
  ];
  const words: ClassifyWord[] = [];
  rows.forEach(([text, boxY], lineIndex) => {
    for (const token of text.split(/\s+/).filter((part) => part !== '')) {
      words.push({ id: `p${pageNumber}-w${words.length + 1}`, text: token, line: `p${pageNumber}-l${lineIndex + 1}`, boxY });
    }
  });
  return { pageNumber, words };
};

const FULL_PAGE = Array.from({ length: 12 }, () => 'Enter the amount from the line above on this line');
type Sheet = readonly [readonly string[], readonly string[], (readonly string[])?];
const T2_FIRST: Sheet = [['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification', ...FULL_PAGE], ['T2 E (24)']];
const T2_SECOND: Sheet = [['Protected B when completed', 'Attachments (continued)'], FULL_PAGE, ['T2 E (24)', 'Page 2 of 9']];
const build = (...sheets: readonly Sheet[]): ClassifyPage[] => sheets.map(([header, body, footer], index) => formPage(index + 1, header, body, footer));
const t2Then = (...later: readonly Sheet[]): ClassifyPage[] => build(T2_FIRST, T2_SECOND, ...later);

const outcome = (pages: readonly ClassifyPage[]): string => {
  const decision = decideFamily(pages);
  return decision.kind === 'classified' ? `${decision.family}` : `held ${decision.reason} at ${decision.mixedFromPage}`;
};

// the page alone sorts, surely, as a company's statements, and says so at its top
const sortsAloneAsStatements = (page: ClassifyPage): boolean => {
  const alone = classify([page]);
  return alone.label === 'corporate.financial_statement' && alone.confidence >= HOLD_BELOW;
};

describe('a T2’s own schedules do not make the file two documents (#990)', () => {
  // each prints its CRA form number at the foot, as the CRA's own schedules do
  const SCHEDULES: Array<[string, Sheet]> = [
    ['Schedule 1 with its CRA form number', [['Schedule 1', 'Net income (loss) per financial statements'], ['Net Income (Loss) for Income Tax Purposes', 'Amount 500'], ['T2 SCH 1 E (24)']]],
    ['Schedule 1 marked only by its CRA form number', [['Net income (loss) per financial statements'], ['Amount 500'], ['T2 SCH 1 E (24)']]],
    ['Annexe 1 with its French form number', [['Annexe 1', 'Revenu net selon les etats financiers'], ['Montant 500'], ['T2 SCH 1 F (24)']]],
    ['Schedule 3 with its CRA form number', [['Schedule 3', 'Dividends received per financial statements'], ['Amount 500'], ['T2 SCH 3 E (24)']]],
    ['Schedule 8 with its CRA form number', [['Schedule 8', 'Capital cost allowance and the balance sheet'], ['Amount 500'], ['T2 SCH 8 E (24)']]],
    ['Schedule 141 with its CRA form number', [['Schedule 141', 'Financial statement information and notice to reader'], ['Amount 500'], ['T2 SCH 141 E (24)']]],
    // the feet L2 counted on a real T2 (shapes only): the number joined to SCH, or a version code and no letter
    ['Schedule 55 with its foot "T2 SCH55 E", the number joined', [['Schedule 55', 'Net income per financial statements'], ['Amount 500'], ['T2 SCH55 E']]],
    ['Schedule 1 with its foot "T2 SCH 1 (24)", a version code and no letter', [['Schedule 1', 'Net income (loss) per financial statements'], ['Amount 500'], ['T2 SCH 1 (24)']]],
  ];
  const SCHEDULE_1 = SCHEDULES[0][1];
  for (const [name, sheet] of SCHEDULES) {
    it(`keeps a T2 one document with ${name} behind it`, () => {
      const pages = t2Then(sheet);
      assert.equal(sortsAloneAsStatements(pages[2]), true, 'the page alone sorts as statements');
      assert.equal(isT2SchedulePage(pages[2]), true);
      assert.equal(outcome(pages), 'T2');
    });
  }

  it('keeps a T2 one document with several schedules, the statement-like one last', () => {
    const pages = t2Then([['Schedule 50', 'Shareholder Information'], ['Name 1']], SCHEDULES[3][1], SCHEDULE_1);
    assert.equal(outcome(pages), 'T2');
  });

  // a "Schedule n" title alone is not the T2's: T1 schedules and statements print one too (CR-2 on #991)
  const SECOND_DOCUMENTS: Array<[string, Sheet]> = [
    ['a company’s balance sheet', [['Balance Sheet', 'As at December 31'], ['Retained earnings 1.00']]],
    ['the statements’ own schedules page, with no number', [['Schedules to the financial statements'], ['Operating expenses 1.00']]],
    ['a page with a T1 schedule’s mark', [['T1-2024', 'Schedule 1', 'Balance sheet'], ['Amount 500']]],
    ['Schedule 1 by its title alone', [['Schedule 1', 'Net income (loss) per financial statements'], ['Net Income (Loss) for Income Tax Purposes', 'Amount 500']]],
    ['Annexe 1 by its title alone', [['Annexe 1', 'Revenu net selon les etats financiers'], ['Montant 500']]],
    ['Schedule 3 by its title alone', [['Schedule 3', 'Dividends received per financial statements'], ['Amount 500']]],
    ['Schedule 8 by its title alone', [['Schedule 8', 'Capital cost allowance and the balance sheet'], ['Amount 500']]],
    ['Schedule 141 by its title alone', [['Schedule 141', 'Financial statement information and notice to reader'], ['Amount 500']]],
    ['Schedule 1 with its form number printed higher up, not in the foot', [['Schedule 1', 'Net income (loss) per financial statements'], ['Amount 500', 'T2 SCH 1 E (24)']]],
  ];
  for (const [name, sheet] of SECOND_DOCUMENTS) {
    it(`still holds a T2 with ${name} behind it, naming its page`, () => {
      const pages = t2Then(sheet);
      assert.equal(sortsAloneAsStatements(pages[2]), true, 'the page alone sorts as statements');
      assert.equal(isT2SchedulePage(pages[2]), false);
      assert.equal(outcome(pages), 'held MIXED at 3');
    });
  }

  it('still holds a T2 with statements behind it when their later page is titled Schedule 1', () => {
    const pages = t2Then(SECOND_DOCUMENTS[0][1], [['Schedule 1', 'Operating expenses per financial statements'], ['Rent 1.00']]);
    assert.equal(outcome(pages), 'held MIXED at 3');
  });

  // CR-2 on #991 (product ruling): five made-up pages a T2 must not swallow; each sorts alone, surely,
  // as another family, and main holds every one as two documents
  const NOT_THE_T2S: Array<[string, Sheet, string]> = [
    ['a T1 schedule with an older title, "T1 General" then the year', [['T1 General 2019', 'Schedule 1 Federal Tax'], ['Federal tax on taxable income', 'Enter your taxable income from line 26000 of your return', ...FULL_PAGE]], 'personal_tax.t1_return'],
    ['a T1 return’s first page that says "Schedule 1" at its top, with no T1 year mark', [['Income Tax and Benefit Return', 'Schedule 1 attached'], ['Step 1 – Identification and other information', 'Marital status on December 31', 'Your date of birth', 'Province or territory of residence', ...FULL_PAGE]], 'personal_tax.t1_return'],
    ['a statements first page titled "Schedule 1 Balance Sheet"', [['Schedule 1', 'Balance Sheet', 'As at December 31'], ['Retained earnings 1.00', 'Total assets 2.00']], 'corporate.financial_statement'],
    ['a Notice to Reader whose title names "Schedule 1"', [['Notice to Reader', 'Schedule 1'], ['On the basis of information provided by management, we have compiled the balance sheet']], 'corporate.financial_statement'],
    ['a balance sheet that says "see T2 SCH 1" in a sentence', [['Balance Sheet', 'As at December 31'], ['Retained earnings 1.00', 'see T2 SCH 1 for the net income for tax purposes']], 'corporate.financial_statement'],
  ];
  for (const [name, sheet, label] of NOT_THE_T2S) {
    it(`still holds a T2 with ${name} behind it, naming its page`, () => {
      const pages = t2Then(sheet);
      const alone = classify([pages[2]]);
      assert.deepEqual([alone.label, alone.confidence >= HOLD_BELOW], [label, true], 'the page alone sorts surely as another family');
      assert.equal(isT2SchedulePage(pages[2]), false);
      assert.equal(outcome(pages), 'held MIXED at 3');
    });
  }

  it('reads the CRA form number in the foot as printed, its words split or the number joined to SCH', () => {
    const onFoot = (foot: string) => isT2SchedulePage(formPage(3, ['Net income (loss) per financial statements'], ['Amount 500'], [foot]));
    const shapes: Array<[string, boolean]> = [
      ['T2 SCH 1 E (24)', true],
      ['T2 SCH 1 F (24)', true],
      ['T2 SCH 1 E', true],
      ['T2 SCH55 E', true],
      ['T2 SCH 50 (99)', true],
      ['T2 SCH 1 E(24)', true],
      ['T2 SCH 1', false],
      ['see T2 SCH 1 for details', false],
      ['T2 SCH E (24)', false],
      ['T2 SCH 1 Employer', false],
      ['T2 SCH 1 (2024)', false],
      // the letter counts only before a space, "(" or the line's end (CR-2 P3 on #991)
      ['see T2 SCH 1 e.g. the reconciliation', false],
      ['T2 SCH 1 E.', false],
      ['T2 SCH 1 F-24', false],
      ['T2 SCH 1 F', true],
    ];
    assert.deepEqual(shapes.map(([foot]) => [foot, onFoot(foot)]), shapes);
  });

  it('never reads the form number higher up the page, in its title or its running text', () => {
    const inTitle = formPage(3, ['T2 SCH 1 E (24)', 'Net income (loss) per financial statements'], ['Amount 500']);
    const inText = formPage(3, ['Net income (loss) per financial statements'], ['Amount 500', 'as shown on T2 SCH 1 E (24)']);
    assert.deepEqual([isT2SchedulePage(inTitle), isT2SchedulePage(inText)], [false, false]);
  });

  // made-up, in the shape L2 counted on a real T2: return pages with no form number, schedules footed
  // split or joined, and Schedule 50 footed with a version code only
  it('keeps a file shaped like a real T2 one document', () => {
    const returnPage: Sheet = [['Protected B when completed'], FULL_PAGE, ['T2 E (24)']];
    const pages = t2Then(
      returnPage,
      SCHEDULE_1,
      [['Schedule 50', 'Shareholder Information'], ['Name 1'], ['T2 SCH 50 (99)']],
      SCHEDULES[6][1],
      returnPage,
    );
    assert.equal(outcome(pages), 'T2');
  });

  // the rule is a T2's: a file that sorts as something else keeps a T2 schedule as a second document
  it('leaves a notice with a T2 schedule behind it held as two documents', () => {
    const notice: Sheet = [['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your income tax and benefit return', 'Account summary', ...FULL_PAGE]];
    const pages = build(notice, notice, SCHEDULE_1);
    assert.equal(isT2SchedulePage(pages[2]), true);
    assert.equal(FAMILY_OF_LABEL[classify(pages).label], 'NOA');
    assert.equal(outcome(pages), 'held MIXED at 3');
  });

  it('leaves a T1 with a T2 schedule behind it held as two documents', () => {
    const t1: Sheet = [['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'], ['Step 1 – Identification and other information', ...FULL_PAGE]];
    const pages = build(t1, [['Schedule 50', 'Shareholder Information'], ['Protected B when completed']]);
    assert.equal(outcome(pages), 'held MIXED at 2');
  });
});
