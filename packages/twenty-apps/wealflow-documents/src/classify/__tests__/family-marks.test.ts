import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import MARKS_FILE from '../../extract/codes/family-marks.json' with { type: 'json' };
import { fold } from '../../extract/read-values.ts';
import { decideFamily, HOLD_BELOW } from '../family.ts';
import { familyFromMarks, formLanguageOf, pageMarksOf } from '../family-marks.ts';
import { classify, type ClassifyPage, type ClassifyWord } from '../rules.ts';

// #1040: a file the word scoring can't sort is sorted by the codes its forms print in their foot
// or title. Public form wording only; the letters and amounts are made up.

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
// an accountant's letter that names other families too, so the word scoring gives up
const COVER_LETTER: Sheet = [
  ['Example and Partners Chartered Accountants', '100 Example Street'],
  ['Dear client', 'Enclosed are your T2 corporate return and the financial statements for the year.', 'When the notice of assessment arrives please send us a copy.', ...FULL_PAGE],
];
const formSheet = (...foot: readonly string[]): Sheet => [['Protected B when completed'], FULL_PAGE, foot];
const T2_PAGE_1 = formSheet('T2 E (24)', 'Page 1 of 9');
const T2_PAGE_2 = formSheet('T2 E (24)', 'Page 2 of 9');
const T2_PAGE_3 = formSheet('T2 E (24)', 'Page 3 of 9');
const T2_TITLE_PAGE: Sheet = [['T2 Corporation Income Tax Return', 'Protected B when completed'], ['Identification', ...FULL_PAGE], ['T2 E (24)', 'Page 1 of 9']];
const NOTICE: Sheet = [['Notice of assessment', 'Tax year 2024'], ['We assessed your return for the tax year', 'Total income 41500', ...FULL_PAGE], ['T451 E (19)']];
const BALANCE_SHEET: Sheet = [['Balance sheet', 'As at December 31 2024'], ['Total assets 41500', ...FULL_PAGE]];

// sheets in file order from page 1; a refused page's number is skipped, as it has no words
const build = (sheets: readonly Sheet[], refused: readonly number[] = []): ClassifyPage[] => {
  const numbers = Array.from({ length: sheets.length + refused.length }, (_, index) => index + 1).filter((page) => !refused.includes(page));
  return sheets.map(([header, body, footer], index) => formPage(numbers[index], header, body, footer));
};

const outcome = (pages: readonly ClassifyPage[], refused: readonly number[] = []): string => {
  const decision = decideFamily(pages, refused);
  return decision.kind === 'classified' ? `${decision.family} ${decision.label}` : `held ${decision.reason} at ${decision.mixedFromPage ?? decision.refusedPage ?? null}`;
};

// the rescue is only for these: today's word scoring, on its own, would hold the file
const scoringIsUnsure = (pages: readonly ClassifyPage[]): boolean => {
  const whole = classify(pages);
  return whole.abstained || whole.confidence < HOLD_BELOW;
};

describe('a file the word scoring holds is sorted by its forms’ printed codes (#1040)', () => {
  it('sorts a cover letter followed by T2 pages with their foot codes as a T2, saying why', () => {
    const pages = build([COVER_LETTER, T2_PAGE_1, T2_PAGE_2, T2_PAGE_3]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), "T2 marks.T2 (page 2 prints the T2 form code on the form's first page; pages marked: 3)");
    const decision = decideFamily(pages);
    assert.equal(decision.confidence, 1);
  });

  it('sorts it as a T2 with a refused page too', () => {
    const pages = build([COVER_LETTER, T2_PAGE_1, T2_PAGE_3], [3]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.match(outcome(pages, [3]), /^T2 marks\.T2 \(page 2 prints/);
  });

  // CR-1 on #1041: a refused page may hide a person's notice or return; it joins the T2 only
  // between two T2-marked pages, otherwise the file keeps main's refused-page hold (#977)
  const REFUSED_PAGE_SHAPES: Array<[string, Sheet[], number[], string]> = [
    ['a letter, two T2 pages, then a refused last page', [COVER_LETTER, T2_PAGE_1, T2_PAGE_2], [4], 'held UNSURE at 4'],
    ['two T2 pages, a refused page, then a letter', [T2_PAGE_1, T2_PAGE_2, COVER_LETTER], [3], 'held UNSURE at 3'],
    ['a letter, a refused page, then two T2 schedule pages', [COVER_LETTER, formSheet('T2 SCH 50 E (19)'), formSheet('T2 SCH 100 E (20)')], [2], 'held UNSURE at 2'],
    ['a letter, a T2 page, a refused page, then the letter again', [COVER_LETTER, T2_PAGE_1, COVER_LETTER], [3], 'held UNSURE at 3'],
  ];
  for (const [name, sheets, refused, expected] of REFUSED_PAGE_SHAPES) {
    it(`keeps main's refused-page hold for ${name}`, () => {
      const pages = build(sheets, refused);
      assert.equal(scoringIsUnsure(pages), true);
      assert.equal(familyFromMarks(pages)?.kind, 'one', 'the marks alone would sort it');
      assert.equal(outcome(pages, refused), expected);
    });
  }

  // the form's own page numbers prove what a refused page is (the brief's section 4, #977 made general)
  const STATEMENTS_PAGE: Sheet = [['Example Holdings Ltd'], ['Statement of retained earnings', 'Year ended December 31 2024', 'Retained earnings beginning of year 41500', ...FULL_PAGE]];
  const SCHEDULES: Sheet[] = [formSheet('T2 SCH 50 E (19)'), formSheet('T2 SCH 100 E (20)')];
  const NUMBERED_REFUSED_PAGES: Array<[string, Sheet[], number[], string]> = [
    [
      'the next page prints page 2: the refused page is the T2’s first page',
      [COVER_LETTER, STATEMENTS_PAGE, STATEMENTS_PAGE, T2_PAGE_2, ...SCHEDULES],
      [4],
      "T2 marks.T2 (page 4 is refused, and page 5 prints the T2 form code as the form's page 2; pages marked: 3)",
    ],
    ['the next page prints page 3: unproven', [COVER_LETTER, STATEMENTS_PAGE, STATEMENTS_PAGE, T2_PAGE_3, ...SCHEDULES], [4], 'held UNSURE at 4'],
    ['the pages around it print page 2 and page 4', [COVER_LETTER, T2_PAGE_2, formSheet('T2 E (24)', 'Page 4 of 9')], [3], 'T2 marks.T2 (page 2 prints the T2 form code; pages marked: 2)'],
    ['the pages around it print page 2 and page 5: a page is missing', [COVER_LETTER, T2_PAGE_2, formSheet('T2 E (24)', 'Page 5 of 9')], [3], 'held UNSURE at 3'],
    ['the pages around it print two page counts', [COVER_LETTER, T2_PAGE_2, formSheet('T2 E (24)', 'Page 4 of 8')], [3], 'held UNSURE at 3'],
    // a refused first page with the return's own first page already read: two returns, main's hold
    ['a T2 read from its page 1, then a refused page before another page 2', [COVER_LETTER, T2_PAGE_1, T2_PAGE_2, T2_PAGE_2], [4], 'held UNSURE at 4'],
  ];
  for (const [name, sheets, refused, expected] of NUMBERED_REFUSED_PAGES) {
    it(`reads a refused page by its neighbours' page numbers: ${name}`, () => {
      const pages = build(sheets, refused);
      assert.equal(scoringIsUnsure(pages), true);
      assert.equal(outcome(pages, refused), expected);
    });
  }

  it('keeps main’s refused-page hold when the marks name two families, the sentence naming no page: the two families hold it, not the refused page', () => {
    const pages = build([COVER_LETTER, T2_PAGE_1, T2_PAGE_2, formSheet('5000-R E (24)', 'Page 1 of 8')], [5]);
    assert.equal(outcome(pages, [5]), 'held UNSURE at null');
  });

  // The codes take the refused page for a T2's page 1, since the next page prints page 2, then see
  // a second page 1: "two documents". Left out, the file sorts, so the hold is the refused page's.
  it('names the refused page when the codes read it as a second document but sort the file without it', () => {
    const pages = build([COVER_LETTER, COVER_LETTER, T2_PAGE_2, T2_PAGE_1], [3]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(build([COVER_LETTER, COVER_LETTER, T2_PAGE_2, T2_PAGE_1])).split(' ')[0], 'T2');
    assert.equal(outcome(pages, [3]), 'held UNSURE at 3');
  });

  // Only the second-document rule names this page: two full pages before it, so the scoring would
  // not have read it, and with it left out the balance sheet still keeps the codes from one family.
  it('names the refused page the codes start a second document on, though the file stays held without it', () => {
    const pages = build([T2_PAGE_1, T2_PAGE_2, T2_PAGE_2, BALANCE_SHEET], [3]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(build([T2_PAGE_1, T2_PAGE_2, T2_PAGE_2, BALANCE_SHEET])).startsWith('held'), true);
    assert.equal(outcome(pages, [3]), 'held UNSURE at 3');
  });

  it('sorts a T2 whose first page is not there by its foot code on two pages', () => {
    const pages = build([COVER_LETTER, T2_PAGE_2, T2_PAGE_3]);
    assert.equal(outcome(pages), 'T2 marks.T2 (page 2 prints the T2 form code; pages marked: 2)');
  });

  it('holds T2 marks and T1 marks in one file as two documents, from the T1’s first marked page', () => {
    const pages = build([COVER_LETTER, T2_PAGE_1, T2_PAGE_2, formSheet('5000-R E (24)', 'Page 1 of 8'), formSheet('5000-R E (24)', 'Page 2 of 8')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), 'held MIXED at 4');
  });

  it('still holds a cover letter alone as unsure, and with a refused page on that page', () => {
    assert.equal(outcome(build([COVER_LETTER])), 'held UNSURE at null');
    assert.equal(outcome(build([COVER_LETTER], [2]), [2]), 'held UNSURE at 2');
  });

  it('holds two T2 first pages as two documents, from the second', () => {
    const pages = build([COVER_LETTER, T2_PAGE_1, T2_PAGE_2, T2_PAGE_1, T2_PAGE_2]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), 'held MIXED at 4');
  });

  // a T1 is sorted by its package rules (#927, #977), which hold a file that may be two returns
  it('never sorts a file by T1 marks alone', () => {
    const pages = build([COVER_LETTER, formSheet('5000-R E (24)', 'Page 1 of 8'), formSheet('5000-R E (24)', 'Page 2 of 8')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), 'held UNSURE at null');
  });

  it('still holds a file with one marked page that is not the form’s first', () => {
    assert.equal(outcome(build([COVER_LETTER, T2_PAGE_3])), 'held UNSURE at null');
  });

  it('sorts a file of T2 schedules only as a T2 (ruling 72)', () => {
    const pages = build([formSheet('T2 SCH 50 E (19)'), formSheet('T2 SCH 100 E (20)'), formSheet('T2 SCH 125 E (23)')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), "T2 marks.T2 (page 1 prints a T2 schedule's form code; pages marked: 3)");
  });

  it('sorts a French T2 by "T2 F (yy)" and "Page 1 de n"', () => {
    const pages = build([COVER_LETTER, formSheet('T2 F (24)', 'Page 1 de 9'), formSheet('T2 F (24)', 'Page 2 de 9')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.match(outcome(pages), /^T2 marks\.T2 \(page 2 prints the T2 form code on the form's first page/);
  });

  it('reads foot codes that OCR split into pieces or joined into one word', () => {
    const pages = build([COVER_LETTER, formSheet('T 2 E ( 2 4 )', 'Page 1 of 9'), formSheet('T2E(24) Page 2 of 9'), formSheet('T2 SCH55 E')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.match(outcome(pages), /^T2 marks\.T2 \(page 2 prints the T2 form code on the form's first page; pages marked: 3\)$/);
  });

  it('never changes a file the word scoring already sorted, even with a stray T2 schedule foot', () => {
    const pages = build([NOTICE, formSheet('T2 SCH 1 E (24)'), formSheet('T451 E (19)')]);
    assert.equal(scoringIsUnsure(pages), false);
    assert.equal(familyFromMarks(pages)?.kind, 'mixed', 'the marks alone would hold it');
    assert.equal(outcome(pages), 'NOA personal_tax.notice_of_assessment');
  });
});

// today an unsure whole takes a later page that sorts alone, by its title, for a second document
describe('a two-documents hold that came only from an unsure whole is sorted by the printed codes (#1040)', () => {
  it('sorts a cover letter, then a T2 whose first page prints its title, as a T2', () => {
    const pages = build([COVER_LETTER, T2_TITLE_PAGE, T2_PAGE_2, T2_PAGE_3]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), "T2 marks.T2 (page 2 prints the T2 form code on the form's first page; pages marked: 3)");
  });

  it('sorts a cover letter, then a notice of assessment, as a notice', () => {
    const pages = build([COVER_LETTER, NOTICE]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), "NOA marks.NOA (page 2 prints the notice's title on the form's first page; pages marked: 1)");
  });

  it('still holds it as two documents when a T1 follows the T2', () => {
    const pages = build([COVER_LETTER, T2_TITLE_PAGE, T2_PAGE_2, formSheet('5000-R E (24)', 'Page 1 of 8'), formSheet('5000-R E (24)', 'Page 2 of 8')]);
    assert.equal(scoringIsUnsure(pages), true);
    assert.equal(outcome(pages), 'held MIXED at 2');
  });

  it('still holds it when a later page sorts alone as another family, marked or not', () => {
    const pages = build([COVER_LETTER, T2_TITLE_PAGE, T2_PAGE_2, BALANCE_SHEET]);
    assert.equal(familyFromMarks(pages)?.kind, 'one', 'the marks alone name the T2 only');
    assert.equal(outcome(pages), 'held MIXED at 2');
  });

  // L2: real T1 packages carry a notice's title in the top band on one page
  it('never sorts a T1 package as a notice by a notice title inside it', () => {
    const t1Pages = [formSheet('5000-R E (24)', 'Page 1 of 8'), formSheet('5000-R E (24)', 'Page 2 of 8')];
    assert.equal(outcome(build([COVER_LETTER, ...t1Pages, NOTICE])), 'held MIXED at 4');
    const eFile: Sheet = [['T183', 'Information Return for Electronic Filing of an Individual’s Income Tax and Benefit Return'], FULL_PAGE];
    const pages = build([eFile, NOTICE]);
    assert.equal(familyFromMarks(pages)?.kind, 'one', 'the marks alone name the notice only');
    assert.equal(outcome(pages), 'held MIXED at 2');
  });

  it('never changes a two-documents hold from a whole the scoring is sure of', () => {
    const pages = build([T2_TITLE_PAGE, T2_PAGE_2, BALANCE_SHEET]);
    assert.equal(scoringIsUnsure(pages), false);
    assert.equal(familyFromMarks(pages)?.kind, 'one', 'the marks alone would sort it');
    assert.equal(outcome(pages), 'held MIXED at 3');
  });
});

describe('a page is labelled only by its foot and title bands (#1040)', () => {
  const families = (page: ClassifyPage): string => pageMarksOf(page).map((mark) => `${mark.family}${mark.isFirstPage ? ' first' : ''}`).join(', ');

  it('labels each family’s marks', () => {
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T2 E (24)', 'Page 1 of 9'])), 'T2 first');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T2 E (24)', 'Page 10 of 12'])), 'T2');
    assert.equal(families(formPage(1, ['T2 Corporation Income Tax Return'], FULL_PAGE)), 'T2 first');
    assert.equal(families(formPage(1, ['T2 Déclaration de revenus des sociétés'], FULL_PAGE)), 'T2 first');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T2 SCH 1 (24)'])), 'T2');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['5000-R E (24)', 'Page 1 of 8'])), 'T1 first');
    assert.equal(families(formPage(1, ['Notice of reassessment'], FULL_PAGE)), 'NOA first');
    assert.equal(families(formPage(1, ['Avis de cotisation'], FULL_PAGE)), 'NOA');
    assert.equal(families(formPage(1, ['Déclaration de revenus des sociétés T2'], FULL_PAGE)), 'T2 first');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T451 E (19)'])), 'NOA');
  });

  it('gives no mark to a cover letter, running text, another form’s code or a code above the foot', () => {
    assert.equal(families(formPage(1, ...COVER_LETTER)), '');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['see T2 SCH 1 e.g. line 300'])), '');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T2125 E (24)', 'Page 1 of 6'])), '');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['5000-S1 E (24)'])), '');
    assert.equal(families(formPage(1, ['Re: Notice of assessment for 2024'], FULL_PAGE)), '');
    // CR-1 on #1041: Revenu Québec's CO-17 shares the French title, without "T2"
    assert.equal(families(formPage(1, ['Déclaration de revenus des sociétés'], FULL_PAGE)), '');
    assert.equal(families(formPage(1, ['CO-17 Déclaration de revenus des sociétés'], FULL_PAGE)), '');
    assert.equal(families(formPage(1, [], FULL_PAGE, ['T4 51'])), '');
    assert.equal(families(formPage(1, ['Your T2 Corporation Income Tax Return'], FULL_PAGE)), '');
    assert.equal(families(formPage(1, [], ['T2 E (24)', 'Page 1 of 9', ...FULL_PAGE])), '');
  });
});

describe('the language a page’s form code prints (#1044)', () => {
  for (const foot of ['T2 E (24)', 'T2 SCH 125 E (24)', 'T2SCH1E(24)', '5000-R E (24)', 'T451 E (23)', 'Page 2 of 9 T2 E (24)']) {
    it(`reads English from ${foot}`, () => assert.equal(formLanguageOf(['Protected B when completed', foot]), 'en'));
  }

  for (const foot of ['T2 F (24)', 'T2 SCH 125 F (24)', '5000-R F (24)']) {
    it(`reads French from ${foot}`, () => assert.equal(formLanguageOf([foot]), 'fr'));
  }

  for (const lines of [[], ['T2 SCH 125 E'], ['T2 E'], ['Schedule 3 E (24)'], ['T4 E (24)'], ['T2 E (24)', 'T2 F (24)'], ['T2 # (24)'], ['ST2 E (24)']]) {
    it(`reads no language from ${JSON.stringify(lines)}`, () => assert.equal(formLanguageOf(lines), null));
  }
});

// CR-1's P3 on #1045: a language pattern is its mark's pattern narrowed to the letter and "(yy)"; any
// page it reads a language from must print the mark itself, so the two can't drift apart
describe('each foot mark’s language pattern stays inside its mark (#1044)', () => {
  const CODES = ['T2', 't 2', 'T2 SCH 1', 'T2 SCH 125', 'T2SCH50', 'T2 SCH 0 50', '5000-R', '5006 - R', '50 15-R', 'T451', 'T4 51', 'ST2', 'XT451'];
  const LETTERS = ['E', 'F', 'e', 'f', '', 'EF', 'X'];
  const YEARS = ['(24)', '( 2 4)', '[24]', '{24}', '24', '(2)', ''];
  const PREFIXES = ['', 'Page 2 of 9 ', '#', 'Protected B '];
  const lines = PREFIXES.flatMap((prefix) => CODES.flatMap((code) => LETTERS.flatMap((letter) => YEARS.map((year) => fold(`${prefix}${code} ${letter} ${year}`.trim())))));
  const marks = MARKS_FILE.families.flatMap(({ marks: familyMarks }) => familyMarks.flatMap((mark) => ('language' in mark && typeof mark.language === 'string' ? [{ ...mark, language: mark.language }] : [])));

  it('has a language on each foot code of the three families', () => assert.equal(marks.length, 4));

  for (const mark of marks) {
    it(`reads a language only where "${mark.mark}" matches, and reads one somewhere`, () => {
      const [language, pattern] = [new RegExp(mark.language, 'iu'), new RegExp(mark.pattern, 'iu')];
      const read = lines.filter((line) => language.test(line));
      assert.ok(read.length > 0);
      assert.deepEqual(read.filter((line) => !pattern.test(line)), []);
    });
  }
});
