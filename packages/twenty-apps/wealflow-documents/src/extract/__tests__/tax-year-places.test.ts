import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { ANSWER_DIFFERS_FROM_PRINT_HOLD, checkFacts, NO_ANSWER_FOR_PRINT_HOLD, PRINTED_PLACES_DIFFER_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { SCHEMA_PACK, taxYearPlaces } from '../schema-pack.ts';

// #978. Made-up pages: each row is its height on the page, then its words left to right.
type Row = [number, string];
const page = (pageNumber: number, rows: Row[]): PageWordsFile => ({
  pageNumber,
  words: rows.flatMap(([boxY, text], rowIndex) =>
    text.split(' ').map((word, wordIndex) => ({
      text: word,
      line: `p${pageNumber}-l${rowIndex}`,
      boxX: 0.05 + wordIndex * 0.07,
      boxY,
      boxWidth: 0.06,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const words = (...pages: PageWordsFile[]): DocumentWords => documentWords(pages) as DocumentWords;
const idOf = (document: DocumentWords, text: string, pageNumber = 1): string =>
  (document.words.find((word) => word.text === text && word.pageNumber === pageNumber) as { id: string }).id;

const TITLE: Row = [0.07, 'Income Tax and Benefit Return'];
const BODY: Row[] = [
  [0.2, 'Step 1 Identification and other information'],
  [0.5, 'Tax owing for 2023 carried'],
];
// the software's header on every page: a date glued to letters, never a bare year
const HEADER: Row = [0.02, 'abcd2022-01-31 12:00'];
const first = (...top: Row[]): PageWordsFile => page(1, [HEADER, ...top, ...BODY]);
const marked = words(first([0.054, 'Protected B T1 2024'], TITLE), page(2, [HEADER, [0.5, 'Total income 15000 1.00']]));

const T1 = SCHEMA_PACK.T1;
const answer = (document: DocumentWords, year?: string, pageNumber = 1) => ({
  tax_year: year === undefined ? { raw_text: '', word_ids: [], confidence: 0 } : { raw_text: year, word_ids: [idOf(document, year, pageNumber)], confidence: 0.9 },
});
const outcome = (document: DocumentWords, year?: string) => {
  const checked = checkFacts(answer(document, year), T1, document);
  const fact = checked.facts.find((one) => one.fieldName === 't1.tax_year');
  return { value: fact?.extractedValue, hold: fact?.holdReason ?? null, single: checked.singles['t1.tax_year'], fromPage: checked.fromPage.includes('t1.tax_year'), confidence: fact?.confidence };
};
const placesOf = (document: DocumentWords): string[] => taxYearPlaces(document).map((place) => place.raw);

describe('the tax year’s printed places on the return’s own first page', () => {
  it('finds the bare year right after the form’s T1 mark, and never the glued header date', () => {
    assert.deepEqual(placesOf(marked), ['2024']);
    assert.deepEqual(placesOf(words(first([0.054, 'T1 General 2009'], TITLE))), ['2009']);
  });

  it('finds a bare year right before or right after the title', () => {
    assert.deepEqual(placesOf(words(first([0.07, '2025 Income Tax and Benefit Return']))), ['2025']);
    assert.deepEqual(placesOf(words(first([0.07, 'Income Tax and Benefit Return 2024']))), ['2024']);
    assert.deepEqual(placesOf(words(first([0.07, 'T1 2024 Income Tax and Benefit Return']))), ['2024']);
  });

  it('finds no place on a page that only names the return, or below the page’s top', () => {
    const none: Row[][] = [
      [TITLE],
      [[0.054, 'T1 2024']],
      [[0.054, 'T1 2024 Schedule 3'], TITLE],
      [[0.054, 'T1 2024 Summary'], TITLE],
      [[0.07, 'Attach to your 2024 Income Tax and Benefit Return']],
      [[0.054, 'T183 2024'], [0.07, 'Electronic Filing of an Individual’s Income Tax and Benefit Return']],
      [[0.4, 'T1 2024'], [0.42, 'Income Tax and Benefit Return']],
      [[0.054, 'T1 abcd2024-01-31'], TITLE],
      [[0.054, 'T1 20245'], TITLE],
    ];
    for (const top of none) assert.deepEqual(placesOf(words(first(...top))), [], top.map(([, text]) => text).join(' / '));
  });
});

describe('a T1’s tax year, checked against its printed place', () => {
  // product ruling on #981: a print with no answer beside it is held, the print the value
  it('reads the printed year, held, when the reader answers nothing', () => {
    assert.deepEqual(outcome(marked), { value: '2024', hold: NO_ANSWER_FOR_PRINT_HOLD, single: 'held', fromPage: true, confidence: null });
  });

  // CR-2's P2 on #981: an answer that fails its own citation checks is no answer, even when it
  // says the printed year; on main such an answer is dropped
  for (const [how, ids] of [
    ['cites nothing', []],
    ['cites a word id that isn’t in the file', ['p1-w9999']],
    ['cites a word that doesn’t read as the year', ['Protected']],
  ] as Array<[string, string[]]>) {
    it(`holds the printed year when the reader’s answer agrees with it but ${how}`, () => {
      const word_ids = ids.map((id) => (id === 'Protected' ? idOf(marked, id) : id));
      const checked = checkFacts({ tax_year: { raw_text: '2024', word_ids, confidence: 0.9 } }, T1, marked);
      const fact = checked.facts.find((one) => one.fieldName === 't1.tax_year');
      assert.deepEqual([fact?.extractedValue, fact?.holdReason, fact?.confidence, checked.fromPage.includes('t1.tax_year')], ['2024', NO_ANSWER_FOR_PRINT_HOLD, null, true]);
    });
  }

  it('holds the printed year when the reader’s answer reads as no year', () => {
    const checked = checkFacts({ tax_year: { raw_text: 'Protected', word_ids: [idOf(marked, 'Protected')], confidence: 0.9 } }, T1, marked);
    const fact = checked.facts.find((one) => one.fieldName === 't1.tax_year');
    assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['2024', NO_ANSWER_FOR_PRINT_HOLD]);
  });

  // CR-2 on #981: two sources disagree, so a person looks; the print is the value they see
  it('holds the printed year when the reader answers another year', () => {
    assert.deepEqual(outcome(marked, '2023'), { value: '2024', hold: ANSWER_DIFFERS_FROM_PRINT_HOLD, single: 'held', fromPage: true, confidence: null });
  });

  it('keeps the reader’s answer, with its confidence, when it agrees with the printed place', () => {
    assert.deepEqual(outcome(marked, '2024'), { value: '2024', hold: null, single: 'kept', fromPage: false, confidence: 0.9 });
  });

  it('holds the year when two printed places differ, on the one the reader agrees with', () => {
    const two = words(first([0.054, 'T1 2023'], [0.07, '2024 Income Tax and Benefit Return']));
    assert.deepEqual(placesOf(two), ['2024', '2023']);
    assert.deepEqual(outcome(two), { value: '2024', hold: PRINTED_PLACES_DIFFER_HOLD, single: 'held', fromPage: true, confidence: null });
    const agreed = checkFacts({ tax_year: { raw_text: '2023', word_ids: [idOf(two, '2023')], confidence: 0.9 } }, T1, two);
    const fact = agreed.facts.find((one) => one.fieldName === 't1.tax_year');
    assert.deepEqual([fact?.extractedValue, fact?.holdReason, agreed.singles['t1.tax_year']], ['2023', PRINTED_PLACES_DIFFER_HOLD, 'held']);
  });

  it('does not hold the same year printed in two places', () => {
    const same = words(first([0.054, 'T1 2024'], [0.07, '2024 Income Tax and Benefit Return']));
    assert.deepEqual(outcome(same, '2024'), { value: '2024', hold: null, single: 'kept', fromPage: false, confidence: 0.9 });
  });

  it('leaves the reader’s answer as it was when the page prints no place', () => {
    const bare = words(first(TITLE));
    assert.deepEqual(outcome(bare, '2023'), { value: '2023', hold: null, single: 'kept', fromPage: false, confidence: 0.9 });
    assert.equal(outcome(bare).single, 'notPrinted');
  });
});

// CR-2 on #981: "the return's first page" means the first page whose top is a return's title.
describe('a file with more than one page that prints a year at its top', () => {
  const earlierReturn = (pageNumber: number): PageWordsFile => page(pageNumber, [HEADER, [0.054, 'T1 2023'], TITLE, ...BODY]);
  const twoYearPage = (pageNumber: number): PageWordsFile => page(pageNumber, [HEADER, [0.07, 'Income Tax and Benefit Return 2023 2024'], ...BODY]);
  const filler = page(2, [HEADER, [0.5, 'Total income 15000 1.00']]);
  const good = first([0.054, 'Protected B T1 2024'], TITLE);

  it('takes the first return’s print only, in a file of two returns', () => {
    const two = words(good, filler, earlierReturn(3));
    assert.deepEqual(placesOf(two), ['2024']);
    assert.deepEqual(outcome(two, '2024'), { value: '2024', hold: null, single: 'kept', fromPage: false, confidence: 0.9 });
    assert.deepEqual(outcome(two), { value: '2024', hold: NO_ANSWER_FOR_PRINT_HOLD, single: 'held', fromPage: true, confidence: null });
    assert.equal(outcome(two, '2023').hold, ANSWER_DIFFERS_FROM_PRINT_HOLD);
  });

  it('takes the first page’s print, not a later two-year page’s first column', () => {
    const withTwoYears = words(good, filler, twoYearPage(3));
    assert.deepEqual(placesOf(withTwoYears), ['2024']);
    assert.deepEqual(outcome(withTwoYears, '2024').hold, null);
  });

  // the title is read on page 1 and its year is not: main's behaviour, never a later page's year
  for (const [how, top] of [
    ['the mark and the year are glued', [0.054, 'T12024']],
    ['the mark is read as “TI”', [0.054, 'TI 2024']],
    ['the year has a dot after it', [0.054, 'T1 2024.']],
  ] as Array<[string, Row]>) {
    it(`stores no later page’s year when ${how} on the first page`, () => {
      const missed = words(first(top, TITLE, [0.3, 'For the year 2024']), filler, earlierReturn(3), twoYearPage(4));
      assert.deepEqual(placesOf(missed), [], how);
      assert.deepEqual(outcome(missed, '2024'), { value: '2024', hold: null, single: 'kept', fromPage: false, confidence: 0.9 });
      assert.equal(outcome(missed).single, 'notPrinted');
    });
  }

  // the title itself is missed on page 1, so the later return's page is the first title page
  for (const [how, top] of [
    ['is broken over two lines', [[0.06, 'T1 2024 Income Tax and'], [0.08, 'Benefit Return']]],
    ['sits just below the top zone', [[0.16, 'T1 2024 Income Tax and Benefit Return']]],
    ['is in French', [[0.07, 'T1 2024 Déclaration de revenus et de prestations']]],
  ] as Array<[string, Row[]]>) {
    it(`holds the year when page 1’s title ${how} and the reader answers the year a later return doesn’t print`, () => {
      const missed = words(first(...top, [0.3, 'For the year 2024']), filler, earlierReturn(3));
      assert.deepEqual(placesOf(missed), ['2023'], how);
      assert.deepEqual(outcome(missed, '2024'), { value: '2023', hold: ANSWER_DIFFERS_FROM_PRINT_HOLD, single: 'held', fromPage: true, confidence: null });
    });
  }

  // product ruling on #981: no title read on page 1 and no answer at all; a later return's year is held
  it('holds a later return’s year when page 1’s title is missed and the reader answers nothing', () => {
    const missed = words(first([0.16, 'T1 2024 Income Tax and Benefit Return']), filler, earlierReturn(3));
    assert.deepEqual(outcome(missed), { value: '2023', hold: NO_ANSWER_FOR_PRINT_HOLD, single: 'held', fromPage: true, confidence: null });
  });

  it('holds a two-year page that is itself the first title page, when both years are places', () => {
    const both = words(page(1, [HEADER, [0.054, 'T1 2023'], [0.07, 'Income Tax and Benefit Return 2024'], ...BODY]));
    assert.equal(outcome(both).hold, PRINTED_PLACES_DIFFER_HOLD);
  });
});
