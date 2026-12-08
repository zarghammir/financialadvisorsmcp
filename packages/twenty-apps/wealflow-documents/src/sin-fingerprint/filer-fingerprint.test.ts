import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type ShownPage, type ShownWord } from '../sin-gate/gate.ts';
import { SIN_TOKEN } from '../sin-gate/sin-rule.ts';
import { afterWithdrawal, type FilerProgress, filerAtEnd, filerFingerprint, filerPage, filerProgress, NO_FILER_YET } from './filer-fingerprint.ts';
import { type PageFingerprint } from './sin-fingerprint.ts';

const FILER = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
const SPOUSE = { keyId: 'abcdefgh', hash: 'a'.repeat(64) };

// One line a row, words left to right; a SIN is three masked words.
const row = (line: number, ...texts: string[]): ShownWord[] =>
  texts.map((text, at) => ({
    text,
    line: `l${line}`,
    boxX: 0.05 + at * 0.1,
    boxY: line * 0.05,
    boxWidth: 0.08,
    boxHeight: 0.03,
  }));

const page = (pageNumber: number, rows: ShownWord[][], fingerprints: { fingerprint: typeof FILER; row: number }[]): ShownPage => {
  const words = rows.flat();
  const sinFingerprints: PageFingerprint[] = fingerprints.map(({ fingerprint, row: line }) => ({
    ...fingerprint,
    wordIndexes: words.flatMap((word, index) => (word.line === `l${line}` && word.text === SIN_TOKEN ? [index] : [])),
  }));
  return { pageNumber, dataUrl: 'data:image/png;base64,', widthPx: 10, heightPx: 10, words, sinFingerprints };
};

const T1_FIRST_PAGE = [
  row(1, 'Identification'),
  row(2, 'Social', 'insurance', 'number', '(SIN)', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN),
  row(3, 'Marital', 'status'),
  row(4, 'Information', 'about', 'your', 'spouse', 'or', 'common-law', 'partner'),
  row(5, 'Enter', 'their', 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN),
];

describe('the filer’s fingerprint', () => {
  it('is the SIN in the identification area, not the spouse’s below it', () => {
    const first = page(1, T1_FIRST_PAGE, [
      { fingerprint: FILER, row: 2 },
      { fingerprint: SPOUSE, row: 5 },
    ]);
    assert.deepEqual(filerFingerprint([first]), { state: 'one', fingerprint: FILER });
  });

  it('is one when the same SIN is printed on several pages', () => {
    const later = page(2, [row(1, 'Your', 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: FILER, row: 1 }]);
    const first = page(1, T1_FIRST_PAGE, [{ fingerprint: FILER, row: 2 }]);
    assert.deepEqual(filerFingerprint([first, later]), { state: 'one', fingerprint: FILER });
  });

  it('is none of two unlabelled SINs: either could be the filer’s', () => {
    const two = page(
      1,
      [row(1, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN), row(5, 'Holder'), row(8, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)],
      [
        { fingerprint: FILER, row: 1 },
        { fingerprint: SPOUSE, row: 8 },
      ],
    );
    assert.deepEqual(filerFingerprint([two]), { state: 'several' });
  });

  // The label window: its own line and the two above, no further.
  it('takes a label one or two lines above a bare SIN line, and not one three lines above', () => {
    const under = (gap: number) =>
      page(1, [row(1, 'Spouse'), ...Array.from({ length: gap - 1 }, (_, at) => row(2 + at, 'Amount')), row(1 + gap, SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [
        { fingerprint: SPOUSE, row: 1 + gap },
      ]);
    assert.deepEqual(filerFingerprint([under(1)]), { state: 'none' });
    assert.deepEqual(filerFingerprint([under(2)]), { state: 'none' });
    assert.deepEqual(filerFingerprint([under(3)]), { state: 'one', fingerprint: SPOUSE });
  });

  it('is none when the only SIN is labelled for someone else, or no SIN was fingerprinted', () => {
    const spouseOnly = page(1, T1_FIRST_PAGE, [{ fingerprint: SPOUSE, row: 5 }]);
    assert.deepEqual(filerFingerprint([spouseOnly]), { state: 'none' });
    assert.deepEqual(filerFingerprint([page(1, T1_FIRST_PAGE, [])]), { state: 'none' });
    const noField: ShownPage = page(1, T1_FIRST_PAGE, []);
    delete noField.sinFingerprints;
    assert.equal('sinFingerprints' in noField, false);
    assert.deepEqual(filerFingerprint([noField]), { state: 'none' });
  });

  // #816: a real package prints another SIN after the return's first page (a slip, a schedule).
  describe('the first page that shows a filer’s SIN decides', () => {
    const slip = (pageNumber: number, fingerprint: typeof FILER) =>
      page(pageNumber, [row(1, 'Statement'), row(2, 'Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint, row: 2 }]);
    const first = page(1, T1_FIRST_PAGE, [
      { fingerprint: FILER, row: 2 },
      { fingerprint: SPOUSE, row: 5 },
    ]);

    it('keeps the first page’s SIN when a later page shows a different unlabelled one', () => {
      assert.deepEqual(filerFingerprint([first, slip(9, SPOUSE)]), { state: 'one', fingerprint: FILER });
      assert.deepEqual(filerFingerprint([first, slip(2, SPOUSE), slip(3, { ...SPOUSE, hash: 'c'.repeat(64) })]), {
        state: 'one',
        fingerprint: FILER,
      });
    });

    it('goes by page number, not by the order the pages are given in', () => {
      assert.deepEqual(filerFingerprint([slip(9, SPOUSE), first]), { state: 'one', fingerprint: FILER });
    });

    it('passes over pages with no SIN, or only another person’s, to the first that names one', () => {
      const cover = page(1, [row(1, 'Client', 'copy')], []);
      const spouseOnly = page(2, T1_FIRST_PAGE, [{ fingerprint: SPOUSE, row: 5 }]);
      assert.deepEqual(filerFingerprint([cover, spouseOnly, slip(3, FILER), slip(4, SPOUSE)]), { state: 'one', fingerprint: FILER });
    });

    it('stays unclear for two unlabelled SINs on that one page, whatever later pages show', () => {
      const two = page(
        1,
        [row(1, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN), row(5, 'Holder'), row(8, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)],
        [
          { fingerprint: FILER, row: 1 },
          { fingerprint: SPOUSE, row: 8 },
        ],
      );
      assert.deepEqual(filerFingerprint([two, slip(2, FILER)]), { state: 'several' });
    });
  });

  // #816: a page the reader or the mask refused shows nothing, so it may be the filer's own page.
  describe('a refused page before the page that would decide', () => {
    const slip = (pageNumber: number, fingerprint: typeof FILER) =>
      page(pageNumber, [row(1, 'Statement'), row(2, 'Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint, row: 2 }]);
    const first = page(1, T1_FIRST_PAGE, [{ fingerprint: FILER, row: 2 }]);

    it('names no filer from two different unlabelled SINs on later pages', () => {
      assert.deepEqual(filerFingerprint([slip(2, SPOUSE), slip(3, FILER)], [1]), { state: 'unseen' });
    });

    it('names no filer from one SIN on a later page, or from two on one', () => {
      assert.deepEqual(filerFingerprint([slip(2, FILER)], [1]), { state: 'unseen' });
      assert.deepEqual(filerFingerprint([slip(4, FILER)], [3]), { state: 'unseen' });
      const two = page(2, T1_FIRST_PAGE, [{ fingerprint: FILER, row: 2 }]);
      assert.deepEqual(filerFingerprint([{ ...two, sinFingerprints: [...(two.sinFingerprints ?? []), ...(slip(2, SPOUSE).sinFingerprints ?? [])] }], [1]), {
        state: 'unseen',
      });
    });

    it('still names the filer when the refused page comes after the deciding page', () => {
      assert.deepEqual(filerFingerprint([first, slip(9, SPOUSE)], [2]), { state: 'one', fingerprint: FILER });
      assert.deepEqual(filerFingerprint([first], [2, 30]), { state: 'one', fingerprint: FILER });
    });

    // a page shown and then withdrawn after Mistral read a SIN in it counts as refused too (CR-1 on #822)
    it('names no filer from the refused page itself', () => {
      assert.deepEqual(filerFingerprint([first], [1]), { state: 'unseen' });
      assert.deepEqual(filerFingerprint([slip(3, FILER), slip(4, SPOUSE)], [3]), { state: 'unseen' });
    });

    it('is none, not unseen, when no shown page would have decided', () => {
      assert.deepEqual(filerFingerprint([page(2, [row(1, 'Client', 'copy')], [])], [1]), { state: 'none' });
    });
  });

  // The tie-break for two on one page: a heading straight above, up to six lines, in the SIN's own columns.
  describe('two unlabelled SINs on one page', () => {
    // words placed by column: the SIN sits in columns 4 to 6
    const at = (line: number, column: number, text: string): ShownWord => ({
      text,
      line: `l${line}`,
      boxX: 0.05 + column * 0.1,
      boxY: line * 0.05,
      boxWidth: 0.08,
      boxHeight: 0.03,
    });
    const sinAt = (line: number) => [at(line, 4, SIN_TOKEN), at(line, 5, SIN_TOKEN), at(line, 6, SIN_TOKEN)];
    const filler = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => [at(from + index, 0, 'Amount')]);
    const twoWith = (heading: ShownWord[], headingGap: number) =>
      page(
        1,
        [sinAt(1), heading, ...filler(4, 2 + headingGap), sinAt(3 + headingGap)],
        [
          { fingerprint: FILER, row: 1 },
          { fingerprint: SPOUSE, row: 3 + headingGap },
        ],
      );

    it('names the one that stands under no other person’s heading', () => {
      assert.deepEqual(filerFingerprint([twoWith([at(3, 5, 'Spouse')], 3)]), { state: 'one', fingerprint: FILER });
      assert.deepEqual(filerFingerprint([twoWith([at(3, 5, 'Spouse')], 6)]), { state: 'one', fingerprint: FILER });
    });

    it('stays unclear when the heading is over another column, or more than six lines up', () => {
      assert.deepEqual(filerFingerprint([twoWith([at(3, 0, 'Spouse')], 3)]), { state: 'several' });
      assert.deepEqual(filerFingerprint([twoWith([at(3, 5, 'Spouse')], 7)]), { state: 'several' });
    });

    it('stays unclear when both stand under such a heading', () => {
      const both = page(
        1,
        [[at(1, 5, 'Dependant')], ...filler(2, 4), sinAt(5), [at(6, 5, 'Spouse')], ...filler(7, 9), sinAt(10)],
        [
          { fingerprint: FILER, row: 5 },
          { fingerprint: SPOUSE, row: 10 },
        ],
      );
      assert.deepEqual(filerFingerprint([both]), { state: 'several' });
    });

    it('never uses the heading against a SIN that is alone on its page', () => {
      const alone = page(1, [[at(1, 5, 'Spouse')], ...filler(2, 4), sinAt(5)], [{ fingerprint: FILER, row: 5 }]);
      assert.deepEqual(filerFingerprint([alone]), { state: 'one', fingerprint: FILER });
    });
  });
});

// #1048: made-up pages. A T1's foot prints its form code and its place on the form; a notice prints
// its title at the top. Line 18 sits in the foot band, line 1 in the title band.
const t1Foot = (placeOnForm: number) => row(18, '5000-R', 'E', '(24)', 'Page', String(placeOnForm), 'of', '8');
const t1Page = (pageNumber: number, placeOnForm: number, rows: ShownWord[][], fingerprints: { fingerprint: typeof FILER; row: number }[]) =>
  page(pageNumber, [...rows, t1Foot(placeOnForm)], fingerprints);
const identificationPage = (pageNumber: number, fingerprints: { fingerprint: typeof FILER; row: number }[]) => t1Page(pageNumber, 1, T1_FIRST_PAGE, fingerprints);
const FILER_AND_SPOUSE = [
  { fingerprint: FILER, row: 2 },
  { fingerprint: SPOUSE, row: 5 },
];
// the tax software's summary: both people's SINs, no label on either
const summaryPage = (pageNumber: number, first: typeof FILER, second?: typeof FILER) =>
  page(
    pageNumber,
    [row(1, 'Summary'), row(3, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN), row(9, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)],
    [{ fingerprint: first, row: 3 }, ...(second === undefined ? [] : [{ fingerprint: second, row: 9 }])],
  );
const inRanges = (...ranges: ShownPage[][]): FilerProgress => ranges.reduce((known, pages) => filerProgress(known, pages), NO_FILER_YET);

describe('the filer’s identification page (#1048)', () => {
  it('chooses the T1 identification page’s filer over a summary page before it that shows the spouse’s SIN first', () => {
    const pages = [summaryPage(1, SPOUSE), identificationPage(2, FILER_AND_SPOUSE)];
    assert.deepEqual(filerFingerprint(pages), { state: 'one', fingerprint: FILER });
  });

  it('chooses it over a summary page that shows two SINs, the 11-18 case', () => {
    const pages = [summaryPage(1, SPOUSE, FILER), t1Page(2, 2, [row(1, 'Income')], []), identificationPage(3, FILER_AND_SPOUSE)];
    assert.deepEqual(filerFingerprint(pages), { state: 'one', fingerprint: FILER });
  });

  it('decides in a later range, over a choice an earlier range made by the first page rule', () => {
    const progress = inRanges([summaryPage(1, SPOUSE)], [summaryPage(2, SPOUSE, FILER)], [identificationPage(6, FILER_AND_SPOUSE)]);
    assert.deepEqual(progress, { by: 'identification', found: { state: 'one', fingerprint: FILER }, pageNumber: 6 });
  });

  it('never makes a spouse’s labelled SIN the filer, on the identification page or after it', () => {
    const spouseOnly = identificationPage(1, [{ fingerprint: SPOUSE, row: 5 }]);
    assert.deepEqual(filerFingerprint([spouseOnly, t1Page(2, 2, [], [])]), { state: 'unseen' });
  });

  it('names no filer from two identification pages with different filers, in one range or two', () => {
    const other = identificationPage(9, [{ fingerprint: SPOUSE, row: 2 }]);
    assert.deepEqual(filerFingerprint([identificationPage(1, FILER_AND_SPOUSE), other]), { state: 'several' });
    assert.deepEqual(filerAtEnd(inRanges([identificationPage(1, FILER_AND_SPOUSE)], [other])), { state: 'several' });
  });

  it('keeps one filer that two identification pages share, and one a later page’s other SIN does not unseat', () => {
    const again = identificationPage(9, [{ fingerprint: FILER, row: 2 }]);
    const slip = page(12, [row(1, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: SPOUSE, row: 1 }]);
    assert.deepEqual(filerAtEnd(inRanges([identificationPage(1, FILER_AND_SPOUSE)], [again], [slip])), { state: 'one', fingerprint: FILER });
  });

  it('names no filer when the identification page shows two SINs, neither labelled', () => {
    const two = t1Page(1, 1, [row(1, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN), row(5, 'Holder'), row(8, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [
      { fingerprint: FILER, row: 1 },
      { fingerprint: SPOUSE, row: 8 },
    ]);
    assert.deepEqual(filerFingerprint([two]), { state: 'several' });
  });

  describe('an identification page not seen: waits, never a guess', () => {
    const laterT1Pages = [t1Page(3, 2, [row(1, 'Income')], []), t1Page(4, 3, [row(1, 'Deductions')], [])];

    it('waits when the identification page is refused, though a page before it names one filer', () => {
      assert.deepEqual(filerFingerprint([summaryPage(1, FILER), ...laterT1Pages], [2]), { state: 'unseen' });
    });

    it('waits when the identification page shows no SIN the reader could fingerprint', () => {
      assert.deepEqual(filerFingerprint([summaryPage(1, FILER), identificationPage(2, []), ...laterT1Pages]), { state: 'unseen' });
    });

    it('waits when the identification page was withdrawn after it was shown, and is shown again', () => {
      assert.deepEqual(filerFingerprint([identificationPage(2, FILER_AND_SPOUSE), ...laterT1Pages], [2]), { state: 'unseen' });
    });

    it('holds the first page rule’s choice until the end, which drops it once a T1 mark was seen', () => {
      const progress = inRanges([summaryPage(1, FILER)], laterT1Pages);
      assert.deepEqual(progress, { by: 'first', found: { state: 'one', fingerprint: FILER }, pageNumber: 1, marked: true });
      assert.deepEqual(filerAtEnd(progress), { state: 'unseen' });
    });
  });

  it('chooses from a notice’s first page, the one that prints its title, over a cover letter before it', () => {
    const cover = page(1, [row(4, 'Dear'), row(6, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: SPOUSE, row: 6 }]);
    const notice = page(2, [row(1, 'Notice', 'of', 'assessment'), row(4, 'Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: FILER, row: 4 }]);
    assert.deepEqual(filerFingerprint([cover, notice]), { state: 'one', fingerprint: FILER });
    assert.deepEqual(filerProgress(NO_FILER_YET, [cover, notice]).by, 'identification');
  });

  it('keeps today’s rule for a file with no T1 or notice mark, a slip or a French notice', () => {
    const slip = page(1, [row(4, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: FILER, row: 4 }]);
    const french = page(1, [row(1, 'Avis', 'de', 'cotisation'), row(4, 'NAS', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: FILER, row: 4 }]);
    for (const shown of [slip, french]) {
      assert.deepEqual(filerProgress(NO_FILER_YET, [shown]), { by: 'first', found: { state: 'one', fingerprint: FILER }, pageNumber: 1, marked: false });
      assert.deepEqual(filerFingerprint([shown, summaryPage(2, SPOUSE)]), { state: 'one', fingerprint: FILER });
    }
  });

  it('reads no hidden word as a mark', () => {
    const hiddenFoot = t1Foot(1).map((word) => ({ ...word, hidden: true }));
    const shown = page(1, [...T1_FIRST_PAGE, hiddenFoot], [{ fingerprint: SPOUSE, row: 2 }]);
    assert.deepEqual(filerProgress(NO_FILER_YET, [shown]).by, 'first');
  });

  describe('a page withdrawn after the choice', () => {
    const identified = inRanges([summaryPage(1, SPOUSE, FILER), identificationPage(3, FILER_AND_SPOUSE)]);
    const byFirstPage = inRanges([summaryPage(3, FILER)]);

    it('takes an identification page’s choice back with that page only', () => {
      assert.equal(filerPage([summaryPage(1, SPOUSE, FILER), identificationPage(3, FILER_AND_SPOUSE)], [], identified), 3);
      assert.deepEqual(afterWithdrawal(identified, 3, 1), identified, 'the summary page withdrawn');
      assert.deepEqual(afterWithdrawal(identified, 3, 3).found, { state: 'unseen' });
    });

    it('takes the first page rule’s choice back with any page at or before its own', () => {
      assert.deepEqual(afterWithdrawal(byFirstPage, 3, 2).found, { state: 'unseen' });
      assert.deepEqual(afterWithdrawal(byFirstPage, 3, 4), byFirstPage);
    });
  });
});

// CR-2 on #1050: the ways a wrong person could still be chosen from an identification page.
describe('a file whose identification pages could still name the wrong person', () => {
  const continuation = (pageNumber: number, placeOnForm = 2) => t1Page(pageNumber, placeOnForm, [row(1, 'Total', 'income')], []);
  const ownPageOne = (pageNumber: number, fingerprint: typeof FILER) => identificationPage(pageNumber, [{ fingerprint, row: 2 }]);
  const blankPageOne = (pageNumber: number) => t1Page(pageNumber, 1, [row(1, 'Identification')], []);
  // the filer's own SIN not fingerprinted; the spouse's labelled only "SIN", three rows under the heading
  const loneUnderHeading = [
    row(1, 'Identification'),
    row(3, 'Information', 'about', 'your', 'spouse', 'or', 'common-law', 'partner'),
    row(4, 'Net', 'income'),
    row(5, 'Amount'),
    row(6, 'Repaid'),
    row(7, 'SIN', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN),
  ];

  it('drops a lone SIN under another person’s heading on the identification page, so the file waits (B2)', () => {
    assert.deepEqual(filerFingerprint([t1Page(1, 1, loneUnderHeading, [{ fingerprint: SPOUSE, row: 7 }]), continuation(2)]), { state: 'unseen' });
    const notice = page(1, [row(1, 'Notice', 'of', 'assessment'), ...loneUnderHeading.slice(1)], [{ fingerprint: SPOUSE, row: 7 }]);
    assert.deepEqual(filerFingerprint([notice]), { state: 'unseen' });
    // a page with no T1 or notice mark keeps today's rule
    assert.deepEqual(filerFingerprint([page(1, loneUnderHeading, [{ fingerprint: SPOUSE, row: 7 }])]), { state: 'one', fingerprint: SPOUSE });
  });

  it('waits when a T1 page 1 shows no filer and another page 1 does, whichever return comes first (B3)', () => {
    const blankFirst = [[blankPageOne(1), continuation(2)], [ownPageOne(9, SPOUSE), continuation(10)]];
    const blankSecond = [[ownPageOne(1, FILER), continuation(2)], [blankPageOne(9), continuation(10)]];
    for (const ranges of [blankFirst, blankSecond]) {
      assert.deepEqual(filerFingerprint(ranges.flat()), { state: 'unseen' });
      assert.deepEqual(filerAtEnd(inRanges(...ranges)), { state: 'unseen' });
    }
  });

  it('passes over a notice page that repeats the title with no SIN', () => {
    const notice = page(1, [row(1, 'Notice', 'of', 'assessment'), row(4, 'Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN)], [{ fingerprint: FILER, row: 4 }]);
    const repeated = page(2, [row(1, 'Notice', 'of', 'assessment'), row(4, 'Explanation', 'of', 'changes')], []);
    assert.deepEqual(filerFingerprint([notice, repeated]), { state: 'one', fingerprint: FILER });
  });

  it('waits when a refused page is proven a second return’s page 1 by the page 2 after it, in one range or across two (low)', () => {
    assert.deepEqual(filerFingerprint([ownPageOne(1, FILER), continuation(2), continuation(10)], [9]), { state: 'unseen' });
    const chose = filerProgress(NO_FILER_YET, [ownPageOne(1, FILER), continuation(2)]);
    const upToNine = filerProgress(chose, [continuation(6, 6), continuation(7, 7), continuation(8, 8)], [9]);
    assert.deepEqual(upToNine, chose, 'nothing proves page 9 a page 1 yet');
    assert.deepEqual(filerAtEnd(filerProgress(upToNine, [continuation(10)], [9])), { state: 'unseen' });
  });

  it('keeps the choice when a refused page sits inside the form', () => {
    assert.deepEqual(filerFingerprint([ownPageOne(1, FILER), continuation(2), continuation(4, 4)], [3]), { state: 'one', fingerprint: FILER });
  });
});
