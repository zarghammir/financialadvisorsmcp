import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { familyNote } from '../family-note.ts';
import { decideFamily, HOLD_BELOW, isT1PackagePage, isT1ReturnLookAlike, mixedFromPage, printsT1FirstPage, t1PackageOf } from '../family.ts';
import { classify, type ClassifyPage, type ClassifyWord } from '../rules.ts';

// #817: a page of a T1 package is never a second document because its instructions mention one.
// Public form wording only; every amount is made up.

// A page with its header lines in the title zone and its body below it.
const formPage = (pageNumber: number, header: readonly string[], body: readonly string[]): ClassifyPage => {
  const rows: Array<[string, number]> = [
    ...header.map((text, index): [string, number] => [text, 0.03 + 0.02 * index]),
    ...body.map((text, index): [string, number] => [text, 0.2 + 0.03 * index]),
  ];
  const words: ClassifyWord[] = [];
  rows.forEach(([text, boxY], lineIndex) => {
    for (const token of text.split(/\s+/).filter((part) => part !== '')) {
      words.push({ id: `p${pageNumber}-w${words.length + 1}`, text: token, line: `p${pageNumber}-l${lineIndex + 1}`, boxY });
    }
  });
  return { pageNumber, words };
};

// A real form page is full: the whole-file sort reads the first two pages of 100 words or more.
const FULL_PAGE = Array.from({ length: 12 }, () => 'Enter the amount from the line above on this line');
const T1_FIRST = ['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'];
const T1_BODY = ['Step 1 – Identification and other information', 'Step 2 – Total income', ...FULL_PAGE];
const t1Then = (...later: Array<[readonly string[], readonly string[]]>): ClassifyPage[] => [
  formPage(1, T1_FIRST, T1_BODY),
  formPage(2, ['Protected B when completed'], ['Step 3 – Net income', 'Step 4 – Taxable income', ...FULL_PAGE]),
  ...later.map(([header, body], index) => formPage(index + 3, header, body)),
];

// The headers a T1 package's pages carry.
const PACKAGE_HEADERS: Array<[string, string[]]> = [
  ['Schedule 7', ['T1-2024', 'RRSP, PRPP and SPP Contributions and Transfers, and HBP and LLP Activities', 'Schedule 7', 'Protected B when completed']],
  ['Schedule 8', ['T1-2024', 'Canada Pension Plan Contributions and Overpayment', 'Schedule 8', 'Protected B when completed']],
  ['Schedule 9', ['T1-2024', 'Donations and Gifts', 'Schedule 9', 'Protected B when completed']],
  ['Schedule 11', ['T1-2024', 'Federal Tuition, Education, and Textbook Amounts and Canada Training Credit', 'Schedule 11']],
  ['the federal worksheet', ['T1-2024', 'Federal Worksheet', 'Protected B when completed']],
  ['a worksheet by its form number', ['5000-D', 'Protected B when completed']],
  ['form BC428', ['Form BC428', 'British Columbia Tax', 'Protected B when completed']],
  ['form ON479', ['Form ON479', 'Ontario Credits', 'Protected B when completed']],
  ['a provincial schedule', ['Schedule BC(S11)', 'British Columbia Tuition and Education Amounts']],
  ['form T2125', ['T2125', 'Statement of Business or Professional Activities', 'Protected B when completed']],
  ['form T776', ['T776', 'Statement of Real Estate Rentals', 'Protected B when completed']],
  ['a page of the return itself', ['Protected B when completed']],
];

// What such a page's instructions say, and the family each wording scores for.
const BODY_MENTIONS: Array<[string, string[]]> = [
  ['a notice of assessment or reassessment', ['Unused RRSP contributions shown on your latest notice of assessment or reassessment']],
  ['both notices', ['Enter the amount from your notice of assessment or notice of reassessment for last year']],
  ['a balance sheet', ['Attach a balance sheet for the business if you have one']],
  ['financial statements', ['Keep the financial statements of the business with your records']],
  ['a T2 return', ['A corporation reports this on its T2 Corporation Income Tax Return']],
];

describe('a T1 package’s own pages are never a second document (#817)', () => {
  // The team’s page: only the body speaks of a notice, and on today’s rule that was enough.
  it('scores a Schedule 7 alone as a notice of assessment, from its body only', () => {
    const page = formPage(9, PACKAGE_HEADERS[0][1], BODY_MENTIONS[0][1]);
    const alone = classify([page]);
    assert.deepEqual([alone.label, alone.confidence >= HOLD_BELOW], ['personal_tax.notice_of_assessment', true]);
    assert.equal(isT1PackagePage(page), true);
  });

  for (const [form, header] of PACKAGE_HEADERS) {
    for (const [mention, body] of BODY_MENTIONS) {
      it(`keeps a T1 one document when ${form} mentions ${mention}`, () => {
        const decision = decideFamily(t1Then([header, body]));
        assert.deepEqual(
          [decision.kind, decision.kind === 'classified' && decision.family],
          ['classified', 'T1'],
          JSON.stringify(decision),
        );
      });
    }
  }

  it('knows a package page by its top, and nothing else as one', () => {
    for (const [form, header] of PACKAGE_HEADERS.slice(0, -1)) assert.equal(isT1PackagePage(formPage(3, header, [])), true, form);
    const others = [
      ['Notice of assessment', 'Canada Revenue Agency'],
      ['Schedule 50', 'Shareholder Information'],
      ['Schedule 100', 'Balance Sheet Information'],
      ['T2 Corporation Income Tax Return'],
      ['Protected B when completed'],
    ];
    for (const header of others) assert.equal(isT1PackagePage(formPage(3, header, [])), false, header[0]);
    // the mark counts in the title zone only
    assert.equal(isT1PackagePage(formPage(3, ['Notice of assessment'], ['See Schedule 7 of your T1-2024'])), false);
  });

  // CR-2 on #819: each mark alone, with no other mark beside it to carry the page.
  it('knows a worksheet, and the return’s year mark, each on its own', () => {
    assert.equal(isT1PackagePage(formPage(3, ['Worksheet for the return'], [])), true);
    assert.equal(isT1PackagePage(formPage(3, ['T1 2024'], [])), true);
    assert.equal(isT1PackagePage(formPage(3, ['T1-2024'], [])), true);
    assert.equal(isT1PackagePage(formPage(3, ['T1'], ['2024'])), false);
    assert.equal(isT1PackagePage(formPage(3, ['2024'], [])), false);
  });

  for (const mark of ['Worksheet for the return', 'T1 2024']) {
    it(`keeps a T1 one document when a page marked only “${mark}” mentions a notice at its top`, () => {
      const header = [mark, 'See your latest notice of assessment or notice of reassessment'];
      const decision = decideFamily(t1Then([header, ['Part A – Contributions']]));
      assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
    });
  }

  // A sentence that starts in the top zone and wraps below it is body text, not a title.
  it('keeps a T1 one document when only the first word of a mention is in the top zone', () => {
    const pages = t1Then([['Page 3', 'See your latest notice'], ['of assessment for the amount to enter here']]);
    const alone = classify([pages[2]]);
    assert.deepEqual([alone.label, alone.confidence >= HOLD_BELOW], ['personal_tax.notice_of_assessment', true]);
    assert.equal(isT1PackagePage(pages[2]), false);
    const decision = decideFamily(pages);
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
  });

  // A page number, a form mark and a mention can share the top of a page: the form's mark wins.
  it('keeps a T1 one document when a schedule’s mention of a notice sits at the very top', () => {
    const header = ['T1-2024', 'Schedule 7', 'See your latest notice of assessment or notice of reassessment'];
    const decision = decideFamily(t1Then([header, ['Part A – Contributions']]));
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
  });

  const secondDocuments: Array<[string, string[], string[]]> = [
    ['a notice of assessment', ['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued']],
    ['a notice of reassessment', ['Notice of reassessment'], ['Explanation of changes']],
    ['a T2 return', ['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification']],
    ['a T2’s Schedule 50', ['Schedule 50', 'Shareholder Information'], ['Protected B when completed']],
    ['a company’s balance sheet', ['Balance Sheet', 'As at December 31'], ['Retained earnings 1.00']],
  ];
  for (const [name, header, body] of secondDocuments) {
    it(`still holds a T1 with ${name} behind it, naming its page`, () => {
      const pages = t1Then([PACKAGE_HEADERS[0][1], BODY_MENTIONS[0][1]], [header, body]);
      const decision = decideFamily(pages);
      assert.equal(decision.kind, 'held', JSON.stringify(decision));
      if (decision.kind === 'held') assert.deepEqual([decision.reason, decision.mixedFromPage], ['MIXED', 4]);
    });
  }

  it('still holds a notice of assessment with a T1 behind it', () => {
    const pages = [
      formPage(1, ['Notice of assessment'], ['We assessed your return', 'Balance from this assessment 1.00']),
      formPage(2, T1_FIRST, T1_BODY),
    ];
    assert.equal(mixedFromPage(pages, classify([pages[0]])), 2);
  });

  // A notice’s later pages say which return was assessed; that is not a T1 starting.
  it('keeps a notice of assessment one document when a later page names the return it assessed', () => {
    const pages = [
      formPage(1, ['Notice of assessment'], ['We assessed your return', 'Balance from this assessment 1.00']),
      formPage(2, ['Page 2'], ['We assessed your 2024 income tax and benefit return']),
    ];
    assert.equal(mixedFromPage(pages, classify(pages)), null);
    const decision = decideFamily(pages);
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'NOA']);
  });

  // The public blank T2’s page 3 asks about "financial statements" twice in its questions.
  it('keeps a T2 one document when a later page asks about its financial statements', () => {
    const pages = [
      formPage(1, ['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification', 'Business number']),
      formPage(2, ['Protected B when completed', 'Attachments (continued)'], ['Did the corporation prepare its financial statements itself?']),
    ];
    assert.equal(mixedFromPage(pages, classify(pages)), null);
  });
});
it('keeps a return continuation with a footer form number when its top instructions mention T4 slips',()=>{
 const page=formPage(3,['Step 4 - Taxable income','(box 43 of all T4 slips)'],['Enter the amount from the previous page']);
 page.words=[...page.words,{id:'footer',text:'5010-R',line:'footer',boxY:.96}];
 assert.equal(classify([page]).label,'personal_tax.t4_slip');
 const decision=decideFamily([...t1Then(),page]);
 assert.deepEqual([decision.kind,decision.kind==='classified'&&decision.family],['classified','T1']);
});
// #927 changed the outcome: the slip is still not a return continuation, but a slip in a T1 is not held.
it('does not treat a real T4 slip as a return continuation from a footer reference alone',()=>{
 const page=formPage(3,['T4','Statement of Remuneration Paid'],['Employment income']);
 page.words=[...page.words,{id:'footer',text:'5010-R',line:'footer',boxY:.96}];
 assert.equal(isT1PackagePage(page),false);
 const decision=decideFamily([...t1Then(),page]);
 assert.deepEqual([decision.kind,decision.kind==='classified'&&decision.family],['classified','T1']);
});

describe('a T1 package’s tax slips are part of the return (#927)', () => {
  const SLIPS: Array<[string, string[], string[]]> = [
    ['a T4', ['T4', 'Statement of Remuneration Paid'], ['Employment income', 'Box 14']],
    ['a T5', ['T5', 'Statement of Investment Income'], ['Actual amount of dividends']],
    ['a T4A', ['T4A', 'Statement of Pension, Retirement, Annuity, and Other Income'], ['Pension or superannuation']],
    ['a T3', ['T3', 'Statement of Trust Income Allocations and Designations'], ['Capital gains']],
  ];
  const NOTICE: [string[], string[]] = [['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued']];
  const T2_RETURN: [string[], string[]] = [['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification']];
  const slipPages = SLIPS.map(([, header, body]): [string[], string[]] => [header, body]);

  for (const [name, header, body] of SLIPS) {
    it(`sorts ${name} slip page alone, surely, as a tax slip, and keeps the T1 holding it one document`, () => {
      const pages = t1Then([header, body]);
      const alone = classify([pages[2]]);
      assert.deepEqual([alone.label.endsWith('_slip'), alone.confidence >= HOLD_BELOW], [true, true]);
      assert.deepEqual(decideFamily(pages), { kind: 'classified', family: 'T1', confidence: 1, label: 'personal_tax.t1_return' });
    });
  }

  it('keeps a T1 one document with several slip pages in its middle and a schedule after them', () => {
    const decision = decideFamily(t1Then(...slipPages, [PACKAGE_HEADERS[0][1], BODY_MENTIONS[0][1]]));
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
  });

  for (const [name, second] of [['a notice of assessment', NOTICE], ['a T2 return', T2_RETURN]] as const) {
    it(`still holds a T1 with slips when ${name} follows them, naming its page`, () => {
      const decision = decideFamily(t1Then(...slipPages, second));
      assert.equal(decision.kind, 'held', JSON.stringify(decision));
      if (decision.kind === 'held') assert.deepEqual([decision.reason, decision.mixedFromPage], ['MIXED', 7]);
    });
  }

  it('still holds a notice of assessment with a slip page behind it', () => {
    const pages = [formPage(1, NOTICE[0], [...NOTICE[1], 'Balance from this assessment 1.00']), formPage(2, SLIPS[0][1], SLIPS[0][2])];
    const decision = decideFamily(pages);
    assert.deepEqual([decision.kind, decision.kind === 'held' && decision.reason, decision.kind === 'held' && decision.mixedFromPage], ['held', 'MIXED', 2]);
  });

  // Slips in front of a return are the same package as slips behind it; only the page check alone still names page 2.
  it('sorts a slip page with a T1 return behind it as a T1', () => {
    const pages = [formPage(1, SLIPS[0][1], SLIPS[0][2]), formPage(2, T1_FIRST, T1_BODY)];
    assert.equal(mixedFromPage(pages, classify([pages[0]])), 2);
    assert.deepEqual(decideFamily(pages), { kind: 'classified', family: 'T1', confidence: 1, label: 'personal_tax.t1_return' });
  });

  // Known gap, older than #927: a second return of the same family is not seen as a second document.
  it('does not hold a T1 with another T1 return behind it (same family, never held)', () => {
    const pages = [...t1Then(), formPage(3, ['T1 2023', 'Income Tax and Benefit Return'], T1_BODY)];
    assert.equal(mixedFromPage(pages, classify(pages)), null);
  });
});

// The rule rests on the kind of page, never on where it sits or which package printed it. Each row
// is a made-up package: its pages, then what the sort decides. The limits are kept visible on
// purpose (ticket #927, "Why this is not specific to one file").
describe('the slip rule on varied made-up packages (#927)', () => {
  type Sheet = [readonly string[], readonly string[]];
  const build = (sheets: readonly Sheet[]): ClassifyPage[] => sheets.map(([header, body], index) => formPage(index + 1, header, body));
  const first = (year: string): Sheet => [[`T1 ${year}`, 'Income Tax and Benefit Return', 'Protected B when completed'], T1_BODY];
  const untitledYear: Sheet = [['Income Tax and Benefit Return'], T1_BODY];
  const titleInBody: Sheet = [['Protected B when completed'], ['Income Tax and Benefit Return', ...T1_BODY]];
  const second: Sheet = [['Protected B when completed'], ['Step 3 – Net income', 'Step 4 – Taxable income', ...FULL_PAGE]];
  const schedule: Sheet = [['T1-2024', 'Schedule 7'], FULL_PAGE];
  const t4: Sheet = [['T4', 'Statement of Remuneration Paid'], ['Employment income']];
  const t4Full: Sheet = [['T4', 'Statement of Remuneration Paid'], ['Employment income', ...FULL_PAGE]];
  const t4WithReturnMark: Sheet = [['T1 2024', 'T4 Statement of Remuneration Paid'], ['Employment income']];
  const t4InBody: Sheet = [['Client copy'], ['T4 Statement of Remuneration Paid', 'Employment income']];
  const t5: Sheet = [['T5', 'Statement of Investment Income'], ['Actual amount of dividends']];
  const t4a: Sheet = [['T4A', 'Statement of Pension, Retirement, Annuity, and Other Income'], ['Pension']];
  const t3: Sheet = [['T3', 'Statement of Trust Income Allocations and Designations'], ['Capital gains']];
  const ontario: Sheet = [['Form ON428', 'Ontario Tax', 'Protected B when completed'], FULL_PAGE];
  const alberta: Sheet = [['Form AB428', 'Alberta Tax and Credits', 'Protected B when completed'], FULL_PAGE];
  const thinCover: Sheet = [['Prepared for a made-up client'], ['Client copy']];
  const fullLetter: Sheet = [['Dear client'], ['Please sign where marked', ...FULL_PAGE]];
  const fullSummary: Sheet = [['Tax summary'], ['Total income 1.00', ...FULL_PAGE]];
  const worksheet: Sheet = [['Federal Worksheet', 'Protected B when completed'], FULL_PAGE];
  const notice: Sheet = [['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued']];
  const company: Sheet = [['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification']];
  const noticeTitledLow: Sheet = [['Canada Revenue Agency'], ['Notice of assessment', 'We assessed your return', 'Date issued']];
  const companyFull: Sheet =[company[0], ['Identification', ...FULL_PAGE]];
  const bank: Sheet = [['Chequing Account Statement'], ['Opening balance', 'Closing balance', ...FULL_PAGE]];
  const letterAboutNotice: Sheet = [['Dear client'], ['Keep your notice of assessment when it arrives', ...FULL_PAGE]];
  const unsurePage: Sheet = [['Investment Performance Report'], ['Your holdings', 'Market value']];

  const T1_SURE = 'T1 at 1';
  const T1_ON_THE_LINE = 'T1 at 0.5';
  const cases: Array<[string, Sheet[], string]> = [
    // slips, wherever they sit behind the return's first page
    ['slips in the middle', [first('2024'), second, t4, t5, schedule], T1_SURE],
    ['slips after every form', [first('2024'), second, schedule, t4, t5, t4a, t3], T1_SURE],
    ['a slip whose top carries the return’s mark', [first('2024'), second, t4WithReturnMark], T1_SURE],
    ['a slip named only in its body', [first('2024'), second, t4InBody], T1_SURE],
    ['a full slip page', [first('2024'), second, t4Full], T1_SURE],
    // other years, provinces and layouts
    ['another year’s return with slips', [first('2019'), second, t4, t3], T1_SURE],
    ['a return with no year mark, with slips', [untitledYear, second, t5], T1_SURE],
    ['an Ontario form and slips', [first('2024'), second, ontario, t4], T1_SURE],
    ['an Alberta form and slips', [first('2024'), second, alberta, t4a], T1_SURE],
    ['no provincial form, no cover page', [first('2024'), second, t4], T1_SURE],
    // pages in front of the return: the return's own first page carries the sort, wherever it sits
    ['one thin cover page, then the return and slips', [thinCover, first('2024'), second, t4], T1_SURE],
    ['three thin cover pages', [thinCover, thinCover, thinCover, first('2024'), second, t4], T1_SURE],
    ['five thin cover pages', [thinCover, thinCover, thinCover, thinCover, thinCover, first('2024'), second], T1_SURE],
    ['one full letter in front', [fullLetter, first('2024'), second, t4], T1_SURE],
    ['two full pages in front', [fullSummary, worksheet, first('2024'), second], T1_SURE],
    ['a letter, a summary, a worksheet and slips in front', [fullLetter, fullSummary, worksheet, t4, t5, first('2024'), second, ontario], T1_SURE],
    ['a front letter with a sentence about a notice', [letterAboutNotice, first('2024'), second], T1_SURE],
    ['one slip in front of the return', [t4, first('2024'), second], T1_SURE],
    ['three slips in front of the return', [t4, t5, t4a, first('2024'), second], T1_SURE],
    ['two full slip pages in front of the return', [t4Full, t4Full, first('2024'), second], T1_SURE],
    ['a French return behind a cover page', [thinCover, [['T1 2024', 'Déclaration de revenus et de prestations'], FULL_PAGE], second], T1_SURE],
    ['pages the sort is unsure of in front of the return', [unsurePage, unsurePage, first('2024'), second], T1_SURE],
    ['a page the sort only half takes for a notice, behind a cover page and the return', [thinCover, first('2024'), second, [['Explanation of changes'], ['Part A']]], T1_SURE],
    // the one layout still on the hold line: no page carries the return's title at its top
    ['the title below the top of page 1', [titleInBody, second, t4], T1_ON_THE_LINE],
    ['a cover page, then the title below the top', [thinCover, titleInBody, second], T1_ON_THE_LINE],
    // still held: another kind of document inside the file
    ['a notice after the slips', [first('2024'), second, t4, notice], 'held MIXED at 4'],
    ['a company return after the slips', [first('2024'), second, t4, t5, company], 'held MIXED at 5'],
    ['a notice with a slip behind it', [notice, t4], 'held MIXED at 2'],
    ['a notice behind a package with pages in front', [thinCover, t4, first('2024'), second, notice], 'held MIXED at 5'],
    ['a notice in front of the return, behind a cover page', [thinCover, notice, first('2024'), second], 'held MIXED at 3'],
    ['a notice with a T1 behind it', [notice, first('2024')], 'held MIXED at 2'],
    ['a notice behind a return whose title is below the top of its page', [titleInBody, second, t4, notice], 'held MIXED at 4'],
    ['slips, a company return, then a T1', [t4, company, first('2024')], 'held MIXED at 3'],
    ['a company return with one T1 page inside', [companyFull, second, first('2024')], 'held MIXED at 3'],
    ['three bank statement pages and one T1 page', [bank, bank, bank, first('2024')], 'held MIXED at 4'],
    ['worksheets and forms with no return’s first page', [worksheet, schedule, ontario], 'held UNSURE at null'],
    ['three slips and no return', [t4, t5, t4a], 'held UNSURE at null'],
    // not a T1 and not held: what the file is on its own
    ['one slip and no return', [t4], 'TAX_FORM at 1'],
    ['a notice alone', [[notice[0], [...notice[1], 'Balance from this assessment 1.00']]], 'NOA at 1'],
    ['a plain return', [first('2024'), second], T1_SURE],
    ['a notice whose title sits below the top of its page, with a return behind it', [thinCover, noticeTitledLow, first('2024'), second], 'held MIXED at 3'],
    // limits of the rules as they are: not held though a person should look
    ['the same low-titled notice behind the return (older, #817)', [first('2024'), second, noticeTitledLow], T1_SURE],
    // #933: a second return is held, its first page named
    ['a spouse’s return inside the package', [first('2024'), second, first('2024'), second], 'held MIXED at 3'],
    ['another tax year’s return inside the file', [first('2024'), second, first('2021'), second], 'held MIXED at 3'],
  ];
  const outcome = (pages: ClassifyPage[]): string => {
    const decision = decideFamily(pages);
    return decision.kind === 'held' ? `held ${decision.reason} at ${decision.mixedFromPage}` : `${decision.family} at ${decision.confidence}`;
  };
  for (const [name, sheets, expected] of cases) {
    it(`${name}: ${expected}`, () => assert.equal(outcome(build(sheets)), expected));
  }

  // The shape of a long tax-software package: two dozen pages and the slips in front of the return.
  it('sorts a 44-page package with its return starting on page 25 as a T1 at 1, where the first pages alone sit on the line', () => {
    const letter: Sheet = [['Dear client'], ['Enclosed is your income tax and benefit return for the year', ...FULL_PAGE]];
    const sheets: Sheet[] = [
      thinCover, letter, fullSummary,
      ...Array.from({ length: 9 }, (): Sheet => worksheet),
      t4, t4, t5, t4a, t3,
      ...Array.from({ length: 7 }, (): Sheet => schedule),
      first('2024'),
      ...Array.from({ length: 7 }, (): Sheet => second),
      ontario,
      ...Array.from({ length: 11 }, (): Sheet => schedule),
    ];
    const pages = build(sheets);
    assert.deepEqual([pages.length, sheets.indexOf(sheets.find((sheet) => sheet[0][0] === 'T1 2024') as Sheet) + 1], [44, 25]);
    assert.deepEqual([classify(pages).label, classify(pages).confidence], ['personal_tax.t1_return', HOLD_BELOW]);
    assert.equal(outcome(pages), T1_SURE);
    assert.equal(outcome(build([...sheets, notice])), 'held MIXED at 45');
  });

  // The line is drawn at what the sort is sure of: one unsure foreign page does not outweigh a return.
  it('sorts one unsure bank page with a T1 behind it as a T1, and holds it once the file is surely bank statements', () => {
    assert.equal(outcome(build([bank, first('2024')])), T1_SURE);
    assert.equal(outcome(build([bank, bank, bank, first('2024')])), 'held MIXED at 4');
  });

  // #934: a summary page is not the return. As page 1 it still sorts the file, as it always did.
  it('takes a page whose top says T1 Summary for the file’s kind only where the whole-file sort reads it', () => {
    const summaryTitled: Sheet = [['T1 Summary'], ['Total income 1.00', ...FULL_PAGE]];
    assert.equal(outcome(build([summaryTitled, worksheet])), 'T1 at 0.8');
    assert.equal(outcome(build([thinCover, worksheet, worksheet, summaryTitled])), 'held MIXED at 4');
  });

  it('reads the package itself: the return’s first page, a second document’s first page, or neither', () => {
    const reading = (sheets: Sheet[]) => {
      const pages = build(sheets);
      return t1PackageOf(pages, classify(pages));
    };
    assert.deepEqual(reading([t4, fullSummary, worksheet, first('2024'), second]), { kind: 't1', confidence: 1 });
    assert.deepEqual(reading([thinCover, t4, first('2024'), second, notice]), { kind: 'mixed', fromPage: 5 });
    assert.equal(reading([t4, t5]), null);
    assert.equal(reading([notice, first('2024')]), null);
    assert.equal(reading([companyFull, second, first('2024')]), null);
  });
});

// The whole-file sort reads the first two full pages. A return's title on a later page counts once.
// #934: a form that names the return at its top is not the return. Public form wording only.
describe('a page that only names the return is not its first page (#934)', () => {
  type Sheet = [string[], string[]];
  const build = (sheets: readonly Sheet[]): ClassifyPage[] => sheets.map(([header, body], index) => formPage(index + 1, header, body));
  const outcome = (sheets: readonly Sheet[]): string => {
    const decision = decideFamily(build(sheets));
    return decision.kind === 'held' ? `held ${decision.reason} at ${decision.mixedFromPage}` : `${decision.family} at ${decision.confidence}`;
  };
  // The pages the package rule counts as a return's own first page, each asked alone.
  const firstPagesOf = (pages: readonly ClassifyPage[]): number[] =>
    pages.filter((page) => t1PackageOf([page], classify([page]))?.kind === 't1').map((page) => page.pageNumber);
  const first: Sheet = [['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'], T1_BODY];
  const firstOlder: Sheet = [['T1 General 2009', 'Income Tax and Benefit Return'], T1_BODY];
  const firstNumbered: Sheet = [['5006-R', 'Income Tax and Benefit Return'], T1_BODY];
  const firstFrench: Sheet = [['T1 2022', 'Déclaration de revenus et de prestations'], T1_BODY];
  const second: Sheet = [['Protected B when completed'], ['Step 3 – Net income', 'Step 4 – Taxable income', ...FULL_PAGE]];
  const eFile: Sheet = [['T183', 'Information Return for Electronic Filing of an Individual’s Income Tax and Benefit Return'], FULL_PAGE];
  const eFileUnnumbered: Sheet = [['Information Return for Electronic Filing of an Individual’s Income Tax and Benefit Return'], FULL_PAGE];
  const eFileFrench: Sheet = [['Transmission électronique d’une déclaration de revenus et de prestations'], FULL_PAGE];
  const business: Sheet = [['T2125', 'Statement of Business or Professional Activities', 'Attach to your Income Tax and Benefit Return'], FULL_PAGE];
  const businessUnnamed: Sheet = [['T2125', 'Statement of Business or Professional Activities'], FULL_PAGE];
  const scheduleNaming: Sheet = [['Schedule 3', 'Capital Gains or Losses', 'Attach to your Income Tax and Benefit Return'], FULL_PAGE];
  const scheduleNumbered: Sheet = [['5000-S3', 'Capital Gains or Losses', 'Income Tax and Benefit Return'], FULL_PAGE];
  const scheduleUnnamed: Sheet = [['Schedule 3', 'Capital Gains or Losses'], FULL_PAGE];
  const provincialNaming: Sheet = [['Form BC428', 'Income Tax and Benefit Return'], FULL_PAGE];
  const summaryTitled: Sheet = [['T1 Summary'], ['Total income 1.00', ...FULL_PAGE]];
  const summaryFrench: Sheet = [['Sommaire T1'], ['Revenu total 1.00', ...FULL_PAGE]];
  const worksheetNaming: Sheet = [['Worksheet for the Income Tax and Benefit Return'], FULL_PAGE];
  const t4: Sheet = [['T4', 'Statement of Remuneration Paid'], ['Employment income']];
  const t5: Sheet = [['T5', 'Statement of Investment Income'], ['Actual amount of dividends']];
  const t4a: Sheet = [['T4A', 'Statement of Pension, Retirement, Annuity, and Other Income'], ['Pension']];
  const slips: Sheet[] = [t4, t5, t4a];
  const notice: Sheet = [['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued']];
  const bank: Sheet = [['Chequing Account Statement'], ['Opening balance', 'Closing balance', ...FULL_PAGE]];
  const worksheet: Sheet = [['Federal Worksheet', 'Protected B when completed'], FULL_PAGE];
  const thinCover: Sheet = [['Prepared for a made-up client'], ['Client copy']];
  const lookAlikes: Array<[string, Sheet]> = [
    ['an e-file form', eFile],
    ['an e-file form with no form number', eFileUnnumbered],
    ['a French e-file form', eFileFrench],
    ['a business statement naming the return', business],
    ['a schedule naming the return', scheduleNaming],
    ['a schedule under its form number', scheduleNumbered],
    ['a provincial form naming the return', provincialNaming],
    ['a summary-titled page', summaryTitled],
    ['a French summary-titled page', summaryFrench],
    ['a worksheet naming the return', worksheetNaming],
  ];

  for (const [name, sheet] of lookAlikes) {
    it(`knows ${name} for a look-alike, and holds it beside slips`, () => {
      assert.equal(isT1ReturnLookAlike(build([sheet])[0]), true);
      assert.match(outcome([...slips, sheet]), /^held /);
      assert.match(outcome([t4, sheet]), /^held /);
      assert.match(outcome([thinCover, ...slips, sheet, worksheet]), /^held /);
    });
    it(`sorts a return with ${name} in front of it as a T1 at 1, and only the return’s own page counts`, () => {
      const pages = build([thinCover, sheet, ...slips, first, second]);
      assert.equal(outcome([thinCover, sheet, ...slips, first, second]), 'T1 at 1');
      assert.equal(outcome([first, second, sheet, t4]), 'T1 at 1');
      assert.deepEqual(firstPagesOf(pages), [6]);
    });
  }

  for (const [name, sheet] of [['this year’s', first], ['an older year’s', firstOlder], ['a numbered', firstNumbered], ['a French', firstFrench]] as Array<[string, Sheet]>) {
    it(`does not take ${name} return’s own first page for a look-alike`, () => {
      assert.equal(isT1ReturnLookAlike(build([sheet])[0]), false);
      assert.equal(outcome([thinCover, worksheet, worksheet, ...slips, sheet, second]), 'T1 at 1');
    });
  }

  const held: Array<[string, Sheet[], string]> = [
    ['three slips then the e-file form', [...slips, eFile], 'held MIXED at 4'],
    ['the e-file form then three slips', [eFile, ...slips], 'held MIXED at 2'],
    ['one slip then the e-file form', [t4, eFile], 'held MIXED at 2'],
    ['three slips then a business statement naming the return', [...slips, business], 'held MIXED at 4'],
    ['a business statement naming the return then three slips', [business, ...slips], 'held MIXED at 2'],
    ['three slips then a schedule naming the return', [...slips, scheduleNaming], 'held MIXED at 4'],
    ['three slips then a summary-titled page', [...slips, summaryTitled], 'held MIXED at 4'],
    ['a summary-titled page then three slips', [summaryTitled, ...slips], 'held UNSURE at null'],
    ['three slips and a business statement that does not name the return', [...slips, businessUnnamed], 'held UNSURE at null'],
    ['three slips and a schedule that does not name the return', [...slips, scheduleUnnamed], 'held UNSURE at null'],
    ['a notice then the e-file form', [notice, eFile], 'held MIXED at 2'],
    ['the e-file form then a notice', [eFile, notice], 'held MIXED at 2'],
    ['three bank pages then the e-file form', [bank, bank, bank, eFile], 'held MIXED at 4'],
    ['a notice between a look-alike and the return', [eFile, notice, first, second], 'held MIXED at 3'],
  ];
  for (const [name, sheets, expected] of held) {
    it(`${name}, no return in the file: ${expected}`, () => assert.equal(outcome(sheets), expected));
  }

  // Not widened here: a look-alike that is the whole file sorts as the whole-file sort always did.
  it('leaves a look-alike alone as the whole file where main had it', () => {
    assert.equal(outcome([eFile]), 'T1 at 1');
    assert.equal(outcome([business]), 'T1 at 1');
    assert.equal(outcome([scheduleNaming]), 'T1 at 1');
    assert.equal(outcome([summaryTitled]), 'T1 at 0.8');
    assert.equal(outcome([summaryTitled, worksheet]), 'T1 at 0.8');
  });

  // The long package's known look-alikes sit in front; the return's own first page is page 25.
  it('counts only page 25 of a 44-page package with four pages that name the return', () => {
    const schedule: Sheet = [['T1-2024', 'Schedule 7'], FULL_PAGE];
    const softwarePage: Sheet = [['Client summary', 'Income Tax and Benefit Return'], [...FULL_PAGE, 'T183']];
    const sheets: Sheet[] = [
      thinCover, softwarePage, eFile, summaryTitled,
      ...Array.from({ length: 8 }, (): Sheet => worksheet),
      t4, t4, t5, t4a, t5,
      ...Array.from({ length: 7 }, (): Sheet => schedule),
      first,
      ...Array.from({ length: 7 }, (): Sheet => second),
      business,
      ...Array.from({ length: 11 }, (): Sheet => schedule),
    ];
    const pages = build(sheets);
    assert.equal(pages.length, 44);
    assert.deepEqual(firstPagesOf(pages), [25]);
    assert.equal(outcome(sheets), 'T1 at 1');
    assert.equal(outcome(sheets.filter((sheet) => sheet !== first)).startsWith('T1 at 1'), false);
    assert.equal(outcome([...sheets, notice]), 'held MIXED at 45');
  });

  // A real first page wins over what is stamped above its title. Each sits behind a cover,
  // worksheets and slips, where the whole-file sort never reads it.
  const title = 'Income Tax and Benefit Return';
  const bare = FULL_PAGE;
  const olderBody = ['Identification', 'Information about you', 'Marital status', 'Date of birth', 'Your province or territory of residence on December 31', ...FULL_PAGE];
  const frenchBody = ['Étape 1 – Identification et autres renseignements', ...FULL_PAGE];
  const olderFrenchBody = ['État civil', 'Date de naissance', 'Votre province ou territoire de résidence le 31 décembre', ...FULL_PAGE];
  const realFirstPages: Array<[string, Sheet]> = [
    ['the year glued to T1, with no first-step heading read', [['T12024', title], bare]],
    ['the year glued to T1', [['T12024', title], T1_BODY]],
    ['an EFILE stamp above the title, with no first-step heading read', [['EFILE', 'T1 2024', title], bare]],
    ['an EFILE stamp above the title', [['EFILE', 'T1 2024', title], T1_BODY]],
    ['its own form number, with no first-step heading read', [['5006-R', title], bare]],
    ['a client copy stamp',[['Client copy', 'T1 2024', title], bare]],
    ['a duplicate stamp', [['Duplicate', 'T1 2024', title], bare]],
    ['a preparer’s name line', [['Prepared by Made-Up Tax Services', 'T1 2024', title], bare]],
    ['a filed-electronically stamp', [['Filed electronically', 'T1 2024', title], bare]],
    ['a stamp that says summary', [['Summary copy', 'T1 2024', title], T1_BODY]],
    ['a stamp that says electronic', [['Electronic copy', 'T1 2024', title], T1_BODY]],
    ['a stamp with another form’s number', [['See T183', 'T1 2024', title], T1_BODY]],
    ['a schedule stamp on an older year’s page', [['Schedule copy', 'T1 General 2009', title], olderBody]],
    ['a French page with a sommaire stamp', [['Sommaire', 'T1 2022', 'Déclaration de revenus et de prestations'], frenchBody]],
    ['an older French page with a stamp', [['Copie électronique', 'T1 Générale 2009', 'Déclaration de revenus et de prestations'], olderFrenchBody]],
  ];
  for (const [name, sheet] of realFirstPages) {
    it(`counts a real first page with ${name}`, () => {
      const sheets = [thinCover, worksheet, worksheet, ...slips, sheet, second];
      assert.equal(isT1ReturnLookAlike(build([sheet])[0]), false);
      assert.deepEqual(firstPagesOf(build(sheets)), [7]);
      assert.equal(outcome(sheets), 'T1 at 1');
    });
  }

  it('knows the first page by its first step’s heading or its three identification labels, never by one label', () => {
    const prints = (body: string[]) => printsT1FirstPage(build([[[title], body]])[0]);
    assert.equal(prints(T1_BODY), true);
    assert.equal(prints(olderBody), true);
    assert.equal(prints(frenchBody), true);
    assert.equal(prints(olderFrenchBody), true);
    assert.equal(prints(bare), false);
    assert.equal(prints(['Identification', 'Marital status', ...FULL_PAGE]), false);
    assert.equal(prints(['Part A – Identification and address as shown on your tax return', 'Date of birth', ...FULL_PAGE]), false);
  });

  // The stamp words do not carry a look-alike past the test: its own top still decides.
  it('still takes a look-alike for one when it prints none of the first page’s own wording', () => {
    assert.equal(isT1ReturnLookAlike(build([[['EFILE', 'T183', title], ['Part A – Identification and address as shown on your tax return', ...FULL_PAGE]]])[0]), true);
    assert.equal(isT1ReturnLookAlike(build([[['T1 Summary'], ['Marital status', 'Total income 1.00', ...FULL_PAGE]]])[0]), true);
  });

  for (const [name, top] of [['an adjustment request', 'T1-ADJ'], ['a moving-expenses form', 'T1-M']] as Array<[string, string]>) {
    it(`knows ${name}, numbered T1 with a dash and letters, for a look-alike`, () => {
      const sheet: Sheet = [[top, title], FULL_PAGE];
      assert.equal(isT1ReturnLookAlike(build([sheet])[0]), true);
      assert.match(outcome([...slips, sheet]), /^held /);
      assert.equal(outcome([thinCover, sheet, ...slips, first, second]), 'T1 at 1');
    });
  }

  // the team’s ruling on #934: one sentence about a notice in a front letter still holds the package
  // when another page sits between the letter and the return, as on main. Nothing new is let in.
  it('holds a return behind a letter about a notice once a page sits between them, as before', () => {
    const letterAboutNotice: Sheet = [['Dear client'], ['Keep your notice of assessment when it arrives', ...FULL_PAGE]];
    assert.equal(outcome([letterAboutNotice, first, second]), 'T1 at 1');
    assert.equal(outcome([letterAboutNotice, worksheet, first, second]), 'held MIXED at 3');
    assert.equal(outcome([letterAboutNotice, worksheet, ...slips]), 'held MIXED at 3');
  });
});

// #933: two T1 returns in one file are held before reading. Public form wording only.
describe('a file with more than one T1 return is held (#933)', () => {
  type Sheet = [string[], string[]];
  const build = (sheets: readonly Sheet[]): ClassifyPage[] => sheets.map(([header, body], index) => formPage(index + 1, header, body));
  const decide = (sheets: readonly Sheet[]) => decideFamily(build(sheets));
  const outcome = (sheets: readonly Sheet[]): string => {
    const decision = decide(sheets);
    if (decision.kind !== 'held') return `${decision.family} at ${decision.confidence}`;
    return `held ${decision.reason} at ${decision.mixedFromPage}${decision.secondT1Return === true ? ', a second return' : ''}`;
  };
  const title = 'Income Tax and Benefit Return';
  const first = (year: string): Sheet => [[`T1 ${year}`, title, 'Protected B when completed'], T1_BODY];
  const firstFrench: Sheet = [['T1 2024', 'Déclaration de revenus et de prestations'], ['Étape 1 – Identification et autres renseignements', ...FULL_PAGE]];
  const firstOlder: Sheet = [
    ['T1 General 2009', title],
    ['Identification', 'Marital status', 'Date of birth', 'Your province or territory of residence on December 31', ...FULL_PAGE],
  ];
  // the reader got the title but none of the first page's own wording
  const firstNoWording: Sheet = [['T1 2024', title], FULL_PAGE];
  const second: Sheet = [['Protected B when completed'], ['Step 3 – Net income', 'Step 4 – Taxable income', ...FULL_PAGE]];
  // page 2 of some returns prints the first step's heading again, under no title
  const secondWithHeading: Sheet = [['Protected B when completed'], ['Step 1 – Identification and other information (continued)', ...T1_BODY]];
  // a running header: the return's title on each of its pages
  const secondTitled: Sheet = [['T1 2024', title], ['Step 3 – Net income', ...FULL_PAGE]];
  const titledCover: Sheet = [['T1 2024', title, 'Client copy'], ['Prepared for a made-up client']];
  const schedule: Sheet = [['T1-2024', 'Schedule 7'], FULL_PAGE];
  const worksheet: Sheet = [['Federal Worksheet', 'Protected B when completed'], FULL_PAGE];
  const thinCover: Sheet = [['Prepared for a made-up client'], ['Client copy']];
  const t4: Sheet = [['T4', 'Statement of Remuneration Paid'], ['Employment income']];
  const t5: Sheet = [['T5', 'Statement of Investment Income'], ['Actual amount of dividends']];
  const eFile: Sheet = [['T183', 'Information Return for Electronic Filing of an Individual’s Income Tax and Benefit Return'], FULL_PAGE];
  const summaryTitled: Sheet = [['T1 Summary'], ['Total income 1.00', ...FULL_PAGE]];
  const notice: Sheet = [['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued']];
  const one: Sheet[] = [first('2024'), second, schedule];

  const heldCases: Array<[string, Sheet[], number]> = [
    ['a couple, one return right behind the other', [...one, ...one], 4],
    ['a couple, each with slips and schedules', [thinCover, first('2024'), second, t4, schedule, worksheet, first('2024'), second, t5, schedule], 7],
    ['two years of one person', [first('2024'), second, first('2023'), second], 3],
    ['three returns', [...one, ...one, ...one], 4],
    ['a second return behind the slips', [first('2024'), second, schedule, t4, t5, first('2024'), second], 6],
    ['a second return in French', [first('2024'), second, schedule, firstFrench, second], 4],
    ['a second return far behind, in a long package', [thinCover, ...Array.from({ length: 9 }, (): Sheet => worksheet), ...one, ...Array.from({ length: 12 }, (): Sheet => schedule), first('2024'), second], 26],
    ['a second return behind look-alikes', [eFile, summaryTitled, first('2024'), second, eFile, first('2024'), second], 6],
    ['the same return printed twice, as a client copy and a duplicate', [...one, ...one], 4],
    ['two returns that each print their title on every page', [first('2024'), secondTitled, schedule, first('2024'), secondTitled], 4],
  ];
  for (const [name, sheets, page] of heldCases) {
    it(`holds ${name}, naming page ${page}`, () => assert.equal(outcome(sheets), `held MIXED at ${page}, a second return`));
  }

  const oneReturn: Array<[string, Sheet[]]> = [
    ['one return', one],
    ['one return whose next page prints the first step’s heading again', [first('2024'), secondWithHeading, second, schedule]],
    ['one return with look-alikes around it', [thinCover, eFile, summaryTitled, t4, first('2024'), second, eFile, schedule]],
    ['one return whose title prints on each of its pages', [first('2024'), secondTitled, secondTitled, schedule]],
    ['one return whose title page is printed twice in a row', [first('2024'), first('2024'), second]],
    ['one return behind a cover sheet that carries its title', [titledCover, worksheet, t4, first('2024'), second]],
    ['one return with a titled divider sheet behind it', [first('2024'), second, schedule, titledCover, worksheet]],
  ];
  for (const [name, sheets] of oneReturn) {
    it(`does not hold ${name}`, () => assert.equal(outcome(sheets), 'T1 at 1'));
  }

  it('does not take a page that prints the first step’s heading under no title for a first page', () => {
    const page = build([secondWithHeading])[0];
    assert.equal(printsT1FirstPage(page), true);
    assert.equal(t1PackageOf([page], classify([page])), null);
  });

  // Limit: a second return whose first page the reader got no first-page wording from is missed.
  it('misses a second return whose first page prints none of the first page’s own wording', () => {
    assert.equal(outcome([first('2024'), second, schedule, firstNoWording, second]), 'T1 at 1');
    assert.equal(outcome([firstNoWording, second, schedule, firstNoWording, second]), 'T1 at 1');
  });

  // Pages of one person's package that name the return at their top and print the first page's
  // wording: none is a second return, in front of the return or behind it.
  const labels = ['Marital status', 'Date of birth', 'Your province or territory of residence on December 31', ...FULL_PAGE];
  const heading = ['Step 1 – Identification and other information', ...FULL_PAGE];
  const wordingPages: Array<[string, Sheet]> = [
    ['a summary that repeats the identification labels', [['T1 Summary', title], labels]],
    ['a summary that repeats the first step’s heading', [['T1 Summary', title], heading]],
    ['a client-information page with the labels', [['T1 2024', title, 'Client information'], labels]],
    ['a spouse-information page with the labels', [['T1 2024', title, 'Information about your spouse'], labels]],
    ['an e-file form with the labels', [['T183', 'Information Return for Electronic Filing of an Individual’s Income Tax and Benefit Return'], labels]],
    ['a provincial form with the heading', [['T1 2024', title, 'Form ON428'], heading]],
    ['a worksheet with the heading', [['T1 2024', title, 'Federal Worksheet'], heading]],
    ['a titled cover with the labels', [['T1 2024', title, 'Client copy'], labels]],
  ];
  for (const [name, sheet] of wordingPages) {
    it(`does not hold one return for ${name}`, () => {
      const page = build([sheet])[0];
      assert.equal(printsT1FirstPage(page), true);
      assert.deepEqual(t1PackageOf([page], classify([page])), { kind: 't1', confidence: 1 });
      assert.equal(outcome([first('2024'), second, schedule, sheet, worksheet]), 'T1 at 1');
      assert.equal(outcome([thinCover, sheet, t4, first('2024'), second, schedule]), 'T1 at 1');
      // and it does not hide a real second return
      assert.equal(outcome([sheet, t4, first('2024'), second, schedule, first('2024'), second]), 'held MIXED at 6, a second return');
    });
  }

  // Limits, the cost of the rule above: such a pair is read as one return.
  it('misses a second return of a year whose first page prints the labels without the heading', () => {
    assert.equal(outcome([first('2024'), second, firstOlder, second]), 'T1 at 1');
    assert.equal(outcome([firstOlder, second, first('2024'), second]), 'T1 at 1');
  });

  it('misses a second return right behind a return of one page, or of pages that all carry the title', () => {
    assert.equal(outcome([first('2024'), first('2023'), second]), 'T1 at 1');
    assert.equal(outcome([first('2024'), secondTitled, first('2023'), secondTitled]), 'T1 at 1');
  });

  it('names a titled cover that sits right in front of the second return', () => {
    assert.equal(outcome([...one, titledCover, first('2024'), second]), 'held MIXED at 4, a second return');
  });

  it('misses a second return whose first page is stamped with a look-alike’s word', () => {
    const stamped: Sheet = [['Summary copy', 'T1 2024', title], T1_BODY];
    assert.equal(outcome([first('2024'), second, schedule, stamped, second]), 'T1 at 1');
    assert.equal(outcome([stamped, second]), 'T1 at 1');
  });

  it('keeps the two-documents hold when another kind of document is inside as well', () => {
    assert.equal(outcome([...one, ...one, notice]), 'held MIXED at 7');
    assert.equal(outcome([notice, ...one, ...one]), 'held MIXED at 2');
  });

  it('reads the package as returns, with the second return’s first page', () => {
    const pages = build([...one, t4, ...one]);
    assert.deepEqual(t1PackageOf(pages, classify(pages)), { kind: 'returns', fromPage: 5 });
  });

  it('tells the advisor both ways forward: one file per person and year, or the T1 pick', () => {
    const decision = decide([...one, ...one]);
    assert.equal(decision.kind, 'held');
    if (decision.kind !== 'held') return;
    const sentence = familyNote(decision.reason, decision.mixedFromPage, decision.secondT1Return === true);
    assert.equal(sentence, 'Second tax return on page 4. Upload one file per person and year, or pick T1 if it’s one return.');
    // the "Documents to sort" cell never wraps: no longer than the sentence its width was measured for
    assert.equal(familyNote('MIXED', 144, true).length <= familyNote('MIXED', 44).length, true);
    assert.equal(familyNote('MIXED', 4), 'This file may hold two documents. The second starts on page 4. Pick the main one’s document family.');
    assert.equal(familyNote('UNSURE', null, true), familyNote('UNSURE', null));
  });
});

describe('a tax-software T1 package with pages in front of the return (#927)', () => {
  const cover = (pageNumber: number) => formPage(pageNumber, ['Prepared for a made-up client'], ['Client copy', 'Tax year 2024']);
  const summary = (pageNumber: number, title: string) => formPage(pageNumber, [title], ['Total income 1.00', 'Net income 1.00', ...FULL_PAGE]);
  const worksheet = (pageNumber: number) => formPage(pageNumber, ['Federal Worksheet', 'Protected B when completed'], FULL_PAGE);

  const T1_AT_ONE = { kind: 'classified', family: 'T1', confidence: 1, label: 'personal_tax.t1_return' };

  it('sorts a package with thin cover pages and a summary in front as a T1, off the hold line', () => {
    const pages = [cover(1), summary(2, 'Tax summary'), formPage(3, T1_FIRST, T1_BODY), formPage(4, ['T4', 'Statement of Remuneration Paid'], ['Employment income'])];
    assert.equal(classify(pages).confidence, HOLD_BELOW);
    assert.deepEqual(decideFamily(pages), T1_AT_ONE);
  });

  it('sorts the same package as a T1 when the pages read first score under the hold line', () => {
    const pages = [cover(1), summary(2, 'T1 Summary'), worksheet(3), formPage(4, T1_FIRST, T1_BODY)];
    assert.equal(classify(pages).confidence, 0.4);
    assert.deepEqual(decideFamily(pages), T1_AT_ONE);
  });

  it('sorts a package with two full pages in front of the return as a T1, though the pages read first say nothing', () => {
    const pages = [summary(1, 'Tax summary'), worksheet(2), formPage(3, T1_FIRST, T1_BODY)];
    assert.equal(classify(pages).label, 'unknown');
    assert.deepEqual(decideFamily(pages), T1_AT_ONE);
  });
});
