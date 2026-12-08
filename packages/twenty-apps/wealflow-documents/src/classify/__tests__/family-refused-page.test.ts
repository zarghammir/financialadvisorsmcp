import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAMILY_NOTES, familyNote, refusedPageNote } from '../family-note.ts';
import { carriesFirstStepOn, decideFamily, type FamilyDecision, isT1SecondPage, returnPagePlaceOf } from '../family.ts';
import { type ClassifyPage, type ClassifyWord } from '../rules.ts';

// #977: a file whose return's first page was refused. Public form wording only; nothing here is
// a client's, and no page carries an amount.

// A page with header lines in the title zone, body lines below, and footer lines at the bottom.
const formPage = (pageNumber: number, header: readonly string[], body: readonly string[], footer: readonly string[] = []): ClassifyPage => {
  const rows: Array<[string, number]> = [
    ...header.map((text, index): [string, number] => [text, 0.03 + 0.02 * index]),
    ...body.map((text, index): [string, number] => [text, 0.2 + 0.03 * index]),
    ...footer.map((text, index): [string, number] => [text, 0.93 + 0.02 * index]),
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
const SECOND_TOP = ['Protected B when completed', 'Step 1 – Identification and other information (continued)'];
const SECOND_BODY = ['Residency information', 'Elections Canada', 'Foreign property', ...FULL_PAGE];
const SECOND_FOOT = ['5006-R E (24)', 'Page 2 of 8'];
const secondPage = (pageNumber: number, top = SECOND_TOP, foot = SECOND_FOOT): ClassifyPage => formPage(pageNumber, top, SECOND_BODY, foot);
// `returnPage`: the page number the return prints at its bottom, the file page by default
const laterPage = (pageNumber: number, returnPage = pageNumber): ClassifyPage =>
  formPage(pageNumber, ['Protected B when completed', 'Step 3 – Net income'], ['Step 4 – Taxable income', ...FULL_PAGE], ['5006-R E (24)', `Page ${returnPage} of 8`]);
// a slip: no return form number, no step
const slipPage = (pageNumber: number): ClassifyPage =>
  formPage(pageNumber, ['T4 Statement of Remuneration Paid'], ['Employment income', 'Income tax deducted', ...FULL_PAGE], ['T4 (24)']);
const noticePage = (pageNumber: number): ClassifyPage =>
  formPage(pageNumber, ['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your income tax and benefit return', 'Account summary', ...FULL_PAGE]);

const shown = (decision: FamilyDecision) => [decision.kind, decision.kind === 'classified' ? decision.family : decision.reason, decision.kind === 'held' ? decision.refusedPage : undefined];

describe('the marks a T1 return’s second page prints (#977)', () => {
  it('knows the page by all three marks together', () => {
    assert.equal(isT1SecondPage(secondPage(2)), true);
    assert.equal(isT1SecondPage(secondPage(2, ['Protégé B une fois rempli', 'Étape 1 – Identification et autres renseignements (suite)'], ['5005-R F (24)', 'Page 2 de 8'])), true);
  });

  const lacking: Array<[string, ClassifyPage]> = [
    ['the first step carried on at the top', secondPage(2, ['Protected B when completed'])],
    ['“continued”', secondPage(2, ['Step 1 – Identification and other information'])],
    ['the first step, another step carried on', secondPage(2, ['Step 3 – Net income (continued)'])],
    ['the return’s form number at the bottom', secondPage(2, SECOND_TOP, ['Page 2 of 8'])],
    ['“Page 2 of” at the bottom', secondPage(2, SECOND_TOP, ['5006-R E (24)'])],
    ['page 2: it is page 3', secondPage(3, SECOND_TOP, ['5006-R E (24)', 'Page 3 of 8'])],
    ['the return’s number: a schedule’s is there', secondPage(2, SECOND_TOP, ['5000-S7 E (24)', 'Page 2 of 8'])],
    ['“Page 2 of” on one line: the words sit on three', secondPage(2, SECOND_TOP, ['5006-R E (24)', 'Page', '2', 'of 8'])],
    ['the marks at the bottom: they are in the body', formPage(2, SECOND_TOP, [...SECOND_BODY, ...SECOND_FOOT])],
  ];
  for (const [what, page] of lacking) {
    it(`does not know a page without ${what}`, () => assert.equal(isT1SecondPage(page), false));
  }
});

describe('sorting a file with a refused page (#977)', () => {
  const afterRefusedFirst = [secondPage(2), laterPage(3), laterPage(4)];

  it('holds the file without the refused page named, as it did: the baseline this change moves', () => {
    const decision = decideFamily(afterRefusedFirst);
    assert.equal(decision.kind, 'held', JSON.stringify(decision));
  });

  it('sorts it as a T1 when the page after the refused one prints that it is the return’s page 2', () => {
    assert.deepEqual(shown(decideFamily(afterRefusedFirst, [1])), ['classified', 'T1', undefined]);
  });

  it('lets the refused page stand in wherever the return sits in the file', () => {
    const pages = [secondPage(6), laterPage(7, 3)];
    assert.deepEqual(shown(decideFamily(pages, [5])), ['classified', 'T1', undefined]);
  });

  for (const [what, page] of [
    ['“Page 2 of”', secondPage(2, SECOND_TOP, ['5006-R E (24)'])],
    ['the first step carried on', secondPage(2, ['Protected B when completed'])],
  ] as Array<[string, ClassifyPage]>) {
    it(`holds it on the refused page when the next page lacks ${what}, with a sentence naming the page`, () => {
      const decision = decideFamily([page, laterPage(3), laterPage(4)], [1]);
      assert.deepEqual(shown(decision), ['held', 'UNSURE', 1]);
      assert.equal(decision.kind === 'held' && decision.mixedFromPage, null);
      assert.equal(familyNote('UNSURE', 1), refusedPageNote(1));
    });
  }

  it('holds it on the refused page when the refused page is not the one before the return’s page 2', () => {
    assert.deepEqual(shown(decideFamily(afterRefusedFirst, [3])), ['held', 'UNSURE', 3]);
  });

  it('holds it on the refused page when another document starts in the file, never as two documents', () => {
    const decision = decideFamily([secondPage(2), laterPage(3), noticePage(4)], [1]);
    assert.deepEqual(shown(decision), ['held', 'UNSURE', 1]);
  });

  // CR-1 on #982: two page-2 pages are two returns; the stand-in is for a file with exactly one.
  // With no refused pages named, the sort takes main's path: that is the "main" column here.
  describe('only a file with exactly one page-2 page is stood in for', () => {
    const files: Array<[string, ClassifyPage[], number[], 'T1' | 'UNSURE']> = [
      ['one return, its first page refused', afterRefusedFirst, [1], 'T1'],
      ['two returns, both first pages refused', [secondPage(2), laterPage(3), secondPage(10), laterPage(11, 3)], [1, 9], 'UNSURE'],
      ['one refused first page, and a second page-2 page later in the file', [secondPage(2), laterPage(3), secondPage(10), laterPage(11, 3)], [1], 'UNSURE'],
      ['two page-2 pages, the refused page in front of the later one', [secondPage(2), laterPage(3), secondPage(10), laterPage(11, 3)], [9], 'UNSURE'],
    ];
    for (const [what, pages, refused, expected] of files) {
      it(`${what}: ${expected === 'T1' ? 'sorted as one T1' : 'held on the refused page'}`, () => {
        const onMain = decideFamily(pages);
        assert.deepEqual(shown(onMain), ['held', 'UNSURE', undefined], 'main holds it as unsure');
        const decision = decideFamily(pages, refused);
        assert.deepEqual(shown(decision), expected === 'T1' ? ['classified', 'T1', undefined] : ['held', 'UNSURE', Math.min(...refused)]);
      });
    }
  });

  // CR-1 on #982, A2 (product ruling): the whole file is looked at, refused pages included. A file that
  // shows a sign of a second return, or any doubt, is held. Every row is held by main too.
  describe('the whole file, refused pages included, must fit one return (CR-1 A2)', () => {
    const files: Array<[string, ClassifyPage[], number[], 'T1' | 'UNSURE']> = [
      // CR-1's four rows
      ['two returns: first return’s page 1 refused; second return’s pages 1 and 2 refused; both returns’ pages 3 and 4 read',
        [secondPage(2), laterPage(3), laterPage(4), laterPage(7, 3), laterPage(8, 4)], [1, 5, 6], 'UNSURE'],
      ['the same, second return’s page 3 refused too',
        [secondPage(2), laterPage(3), laterPage(4), laterPage(8, 4)], [1, 5, 6, 7], 'UNSURE'],
      ['one return, page 1 refused, a slip page refused later', [secondPage(2), laterPage(3), laterPage(4), slipPage(5), slipPage(7)], [1, 6], 'T1'],
      ['one return, page 1 refused only', [secondPage(2), laterPage(3), laterPage(4)], [1], 'T1'],
      // more signs of a second return
      ['two returns, second return’s pages 1 and 2 refused and nothing more of it read', [secondPage(2), laterPage(3), laterPage(4)], [1, 5, 6], 'UNSURE'],
      ['two returns, second return’s page 1 refused, its page 3 read', [secondPage(2), laterPage(3), laterPage(4), slipPage(5), laterPage(7, 3)], [1, 6], 'UNSURE'],
      ['one return whose read pages print two different page counts', [secondPage(2), formPage(3, ['Step 3 – Net income'], FULL_PAGE, ['5006-R E (24)', 'Page 3 of 6'])], [1], 'UNSURE'],
      ['a return page whose own number can’t be read', [secondPage(2), laterPage(3), formPage(4, ['Step 4 – Taxable income'], FULL_PAGE, ['5006-R E (24)', 'Page'])], [1], 'UNSURE'],
      ['a refused page right in front of the stood-in page', [secondPage(3), laterPage(4, 3)], [1, 2], 'UNSURE'],
      // a whole return read fine, page 1 refused, slips refused one by one after it
      ['a whole return with page 1 refused and two lone refused slips after it',
        [secondPage(2), ...[3, 4, 5, 6, 7, 8].map((page) => laterPage(page)), slipPage(10), slipPage(12)], [1, 9, 11], 'T1'],
    ];
    for (const [what, pages, refused, expected] of files) {
      it(`${what}: ${expected === 'T1' ? 'sorted as one T1' : 'held on the refused page'}`, () => {
        assert.equal(decideFamily(pages).kind, 'held', 'main holds it');
        const decision = decideFamily(pages, refused);
        assert.deepEqual(shown(decision), expected === 'T1' ? ['classified', 'T1', undefined] : ['held', 'UNSURE', Math.min(...refused)]);
      });
    }

    it('places a return page by its own print, and says when it can’t', () => {
      assert.deepEqual(returnPagePlaceOf(laterPage(7, 3)), { page: 3, of: 8 });
      assert.deepEqual(returnPagePlaceOf(secondPage(2, SECOND_TOP, ['5005-R F (24)', 'Page 2 de 8'])), { page: 2, of: 8 });
      assert.equal(returnPagePlaceOf(slipPage(5)), null);
      for (const foot of [['5006-R E (24)'], ['5006-R E (24)', 'Page 9 of 8'], ['5006-R E (24)', 'Page 2 of'], ['5006-R E (24)', 'Page 2 of 8', 'Page 3 of 8']]) {
        assert.equal(returnPagePlaceOf(formPage(2, [], FULL_PAGE, foot)), 'unplaced', foot.join(' / '));
      }
    });
  });

  // CR-2 on #982, A3: a page carrying the first step on is a return's page 2 by its title alone,
  // bottom marks or not. One that is not the stand-in's page 2 is another return's: held.
  describe('a second return’s page 2 counts by its title alone (CR-2 A3)', () => {
    const returnOf = (start: number, marks: boolean): ClassifyPage[] =>
      [1, 2, 3, 4].map((place) => {
        const pageNumber = start + place - 1;
        const foot = marks ? ['5006-R E (24)', `Page ${place} of 4`] : [];
        if (place === 1) return formPage(pageNumber, ['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'], ['Step 1 – Identification and other information', 'Step 2 – Total income', ...FULL_PAGE], foot);
        if (place === 2) return secondPage(pageNumber, SECOND_TOP, foot);
        return formPage(pageNumber, ['Protected B when completed', 'Step 3 – Net income'], ['Step 4 – Taxable income', ...FULL_PAGE], foot);
      });
    const everyRefusedSet = (file: readonly ClassifyPage[]): number[][] =>
      Array.from({ length: (1 << file.length) - 2 }, (_, index) => file.map((page) => page.pageNumber).filter((_, bit) => ((index + 1) & (1 << bit)) !== 0));
    const isT1 = (decision: FamilyDecision): boolean => decision.kind === 'classified' && decision.family === 'T1';
    // sorted as one T1 where main, given the same read pages and no refused list, does not
    const newlyT1 = (file: readonly ClassifyPage[]): string[] =>
      everyRefusedSet(file)
        .filter((refused) => {
          const read = file.filter((page) => !refused.includes(page.pageNumber));
          return isT1(decideFamily(read, refused)) && !isT1(decideFamily(read));
        })
        .map((refused) => refused.join(','));

    it('knows the carried-on first step by the title alone, English or French', () => {
      assert.equal(carriesFirstStepOn(secondPage(6, SECOND_TOP, [])), true);
      assert.equal(carriesFirstStepOn(secondPage(6, ['Protégé B une fois rempli', 'Étape 1 – Identification et autres renseignements (suite)'], [])), true);
      assert.equal(carriesFirstStepOn(secondPage(6, ['Step 3 – Net income (continued)'], [])), false);
    });

    const twoReturns: Array<[string, ClassifyPage[]]> = [
      ['two returns, both with bottom marks', [...returnOf(1, true), ...returnOf(5, true)]],
      ['two returns, the second printing no bottom marks', [...returnOf(1, true), ...returnOf(5, false)]],
      ['the same with a slip between the returns', [...returnOf(1, true), slipPage(5), ...returnOf(6, false)]],
      ['the same with a slip after each return', [...returnOf(1, true), slipPage(5), ...returnOf(6, false), slipPage(10)]],
    ];
    for (const [what, file] of twoReturns) {
      it(`${what}: no set of refused pages newly sorts it as one T1`, () => assert.deepEqual(newlyT1(file), []));
    }

    it('holds the file on the refused page when the second return’s page 2 is read with no bottom marks', () => {
      const file = [...returnOf(1, true), slipPage(5), ...returnOf(6, false)];
      const read = file.filter((page) => ![1, 6].includes(page.pageNumber));
      assert.equal(isT1SecondPage(read.find((page) => page.pageNumber === 7) as ClassifyPage), false);
      assert.deepEqual(shown(decideFamily(read, [1, 6])), ['held', 'UNSURE', 1]);
    });

    it('still sorts one return as a T1: page 1 alone refused, or with a lone refused slip later', () => {
      const one = [...returnOf(1, true), slipPage(5), slipPage(6), slipPage(7)];
      for (const refused of [[1], [1, 6]]) {
        assert.deepEqual(shown(decideFamily(one.filter((page) => !refused.includes(page.pageNumber)), refused)), ['classified', 'T1', undefined], refused.join(','));
      }
      assert.ok(newlyT1(returnOf(1, true)).includes('1'));
    });
  });

  it('names the first refused page when several were refused', () => {
    const decision = decideFamily([secondPage(2, ['Protected B when completed']), laterPage(4)], [5, 3, 1]);
    assert.deepEqual(shown(decision), ['held', 'UNSURE', 1]);
  });

  it('changes nothing for a file with no refused page', () => {
    for (const pages of [afterRefusedFirst, [noticePage(1)], [secondPage(2), laterPage(3), noticePage(4)]]) {
      assert.deepEqual(decideFamily(pages, []), decideFamily(pages));
      assert.equal(shown(decideFamily(pages))[2], undefined);
    }
  });

  describe('which refused page the sentence names', () => {
    // a cover letter: a full page naming no form, so the word scoring is unsure of it
    const letter = (pageNumber: number): ClassifyPage => formPage(pageNumber, ['Dear client,'], FULL_PAGE);
    // a short e-file page: too few words to use up one of the two pages the scoring reads
    const shortPage = (pageNumber: number): ClassifyPage => formPage(pageNumber, ['Electronic filing'], ['Transmission summary']);

    it('names none when the refused page sits behind the pages the sort read: the same hold, the plain unsure sentence', () => {
      const pages = [letter(1), letter(2), letter(3)];
      const decision = decideFamily(pages, [12]);
      assert.deepEqual(shown(decision), ['held', 'UNSURE', undefined]);
      assert.deepEqual(decision, decideFamily(pages));
      assert.equal(familyNote('UNSURE', null), FAMILY_NOTES.UNSURE);
    });

    it('names a refused page among the first pages the sort reads', () => {
      assert.deepEqual(shown(decideFamily([letter(1), letter(3), letter(4)], [2])), ['held', 'UNSURE', 2]);
    });

    it('names a refused page behind short e-file pages: they do not use up the pages the sort reads', () => {
      assert.deepEqual(shown(decideFamily([shortPage(1), shortPage(2), shortPage(3), letter(5), letter(6)], [4])), ['held', 'UNSURE', 4]);
    });

    it('names none behind as many short pages as the sort reads at most', () => {
      const pages = [shortPage(1), shortPage(2), shortPage(3), shortPage(4), shortPage(5), letter(7)];
      assert.deepEqual(shown(decideFamily(pages, [6])), ['held', 'UNSURE', undefined]);
    });
  });

  it('still sorts a file that is surely another family, refused page or not', () => {
    const notice = [noticePage(1), noticePage(2)];
    assert.deepEqual(decideFamily(notice, [3]), decideFamily(notice));
  });
});

// #995: one return's first page read, the other return's refused or missing. Every set of refused
// pages over made-up files; public form wording only.
describe('a second return whose first page is refused or missing (#995)', () => {
  const returnOf = (start: number, marks: boolean, length = 4): ClassifyPage[] =>
    Array.from({ length }, (_, index) => index + 1).map((place) => {
      const pageNumber = start + place - 1;
      const foot = marks ? ['5006-R E (24)', `Page ${place} of ${length}`] : [];
      if (place === 1) return formPage(pageNumber, ['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'], ['Step 1 – Identification and other information', 'Step 2 – Total income', ...FULL_PAGE], foot);
      if (place === 2) return secondPage(pageNumber, SECOND_TOP, foot);
      return formPage(pageNumber, ['Protected B when completed', 'Step 3 – Net income'], ['Step 4 – Taxable income', ...FULL_PAGE], foot);
    });
  const schedulePage = (pageNumber: number): ClassifyPage =>
    formPage(pageNumber, ['T1-2024', 'Federal Tax', 'Schedule 1', 'Step 1 – Federal non-refundable tax credits', 'Protected B when completed'], FULL_PAGE, ['5000-S1 E (24)', 'Page 1 of 2']);
  const isT1 = (decision: FamilyDecision): boolean => decision.kind === 'classified' && decision.family === 'T1';
  // every set of refused pages that leaves exactly one return's first page read
  const oneFirstPageRead = (file: readonly ClassifyPage[], firsts: readonly number[]): number[][] =>
    Array.from({ length: (1 << file.length) - 2 }, (_, index) => file.map((page) => page.pageNumber).filter((_, bit) => ((index + 1) & (1 << bit)) !== 0)).filter(
      (refused) => firsts.filter((first) => !refused.includes(first)).length === 1,
    );
  const sortedOneT1 = (file: readonly ClassifyPage[], refusedSets: readonly number[][]): string[] =>
    refusedSets.filter((refused) => isT1(decideFamily(file.filter((page) => !refused.includes(page.pageNumber)), refused))).map((refused) => refused.join(','));

  // both people's return pages read: one person's lines could land on the other
  const bothRead = (refused: readonly number[], first: readonly ClassifyPage[], second: readonly ClassifyPage[]): boolean =>
    [first, second].every((pages) => pages.some((page) => !refused.includes(page.pageNumber)));
  const twoReturns: Array<[string, ClassifyPage[], ClassifyPage[], ClassifyPage[]]> = [
    ['two returns', [], returnOf(1, true), returnOf(5, true)],
    ['two returns with a slip after each', [slipPage(5), slipPage(10)], returnOf(1, true), returnOf(6, true)],
    ['a slip, then two returns', [slipPage(1)], returnOf(2, true), returnOf(6, true)],
    ['two returns of different lengths', [], returnOf(1, true, 8), returnOf(9, true, 3)],
  ];
  for (const [what, others, first, second] of twoReturns) {
    it(`${what}, both with bottom marks: none sorts as one T1 while both people’s pages are read`, () => {
      const file = [...others, ...first, ...second].sort((left, right) => left.pageNumber - right.pageNumber);
      const sets = oneFirstPageRead(file, [first[0].pageNumber, second[0].pageNumber]).filter((refused) => bothRead(refused, first, second));
      assert.ok(sets.length > 0);
      assert.deepEqual(sortedOneT1(file, sets), []);
    });
  }

  const oneReturn: Array<[string, ClassifyPage[]]> = [
    ['one return', returnOf(1, true)],
    ['one return and two slips', [...returnOf(1, true), slipPage(5), slipPage(6)]],
    ['a slip, one return, a slip', [slipPage(1), ...returnOf(2, true), slipPage(6)]],
    ['one return with no bottom marks and two slips', [...returnOf(1, false), slipPage(5), slipPage(6)]],
    ['one return and its Schedule 1', [...returnOf(1, true), schedulePage(5), slipPage(6)]],
    ['Schedule 1, then the return', [schedulePage(1), ...returnOf(2, true)]],
  ];
  for (const [what, file] of oneReturn) {
    it(`${what}, printed in order: still one T1 whenever its first page is read`, () => {
      const first = file.find((page) => page.words.some((word) => word.text === 'Benefit'))?.pageNumber as number;
      const sets = Array.from({ length: (1 << file.length) - 2 }, (_, index) => file.map((page) => page.pageNumber).filter((_, bit) => ((index + 1) & (1 << bit)) !== 0)).filter(
        (refused) => !refused.includes(first),
      );
      assert.deepEqual(
        sets.filter((refused) => !isT1(decideFamily(file.filter((page) => !refused.includes(page.pageNumber)), refused))).map((refused) => refused.join(',')),
        [],
      );
    });
  }

  it('holds the issue’s shape: the second return’s page 1 refused, its page 2 read with no bottom marks', () => {
    const file = [...returnOf(1, true), ...returnOf(5, false)];
    const decision = decideFamily(
      file.filter((page) => page.pageNumber !== 5),
      [5],
    );
    assert.deepEqual(decision.kind === 'held' && [decision.reason, decision.mixedFromPage, decision.secondT1Return], ['MIXED', 6, true]);
  });

  it('holds the first return’s page 1 missing: its marked pages sit off the read return', () => {
    const file = [...returnOf(1, true), ...returnOf(5, true)].filter((page) => page.pageNumber !== 1);
    const decision = decideFamily(file);
    assert.deepEqual(decision.kind === 'held' && [decision.reason, decision.mixedFromPage, decision.secondT1Return], ['MIXED', 2, true]);
  });

  it('holds one return with a slip between its pages 1 and 2, the safe side (product ruling)', () => {
    const [first, ...rest] = returnOf(1, true);
    const file = [first, slipPage(2), ...rest.map((page) => ({ ...page, pageNumber: page.pageNumber + 1 }))];
    assert.equal(isT1(decideFamily(file)), false);
  });

  it('takes a mark the reader garbled as no sign', () => {
    const file = returnOf(1, true).map((page) => (page.pageNumber === 3 ? formPage(3, ['Protected B when completed', 'Step 3 – Net income'], FULL_PAGE, ['5006-R E (24)', 'Page 3 ot 4']) : page));
    assert.equal(returnPagePlaceOf(file[2]), 'unplaced');
    assert.equal(isT1(decideFamily(file)), true);
  });
});
