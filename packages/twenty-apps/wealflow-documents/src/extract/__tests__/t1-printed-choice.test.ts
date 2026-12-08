import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DocumentWords, documentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { T1_NOT_MONEY } from '../t1-line-book.ts';
import { BLANK_LINE_SENTENCE } from '../check-facts.ts';
import {
  CHOICES_DIFFER_HOLD,
  choiceHold,
  LINE_NOT_READ_HOLD,
  OFF_LIST_BLANK_HOLD,
  T1_PRINTED_CHOICE,
  T1_ROW_HOLDS,
  t1BlankPlaces,
  t1LineOutcomes,
  t1BookNamesForm,
  t1RowFacts,
  TICK_ANSWERS_HELD,
  tickHold,
  UNSURE_CHOICE_HOLD,
} from '../t1-rows.ts';
import { NOT_ON_LIST } from '../t2-rows.ts';

// #1203 (Ticket 5): a condensed summary page prints a line's number first, then its answer cell,
// then its words. A cell can print "No" (or "Yes"). That is the line's answer, never a blank line
// and never an unreadable one. The layout is #969's measured one, in thousandths of the page
// width; every word and number here is made up.
const THOUSANDTHS = 1000;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
const CODE_X = 50;
const CODE_WIDTH = 37;
const CELL_X = 152;
const DESCRIPTION_X = 234;
const END_X = 700;
const CHARACTER = 7;
type Put = [text: string, x: number, width: number];
const sentence = (text: string, x: number): Put[] => {
  let next = x;
  return text.split(' ').map((word) => {
    const put: Put = [word, next, CHARACTER * [...word].length];
    next += CHARACTER * ([...word].length + 1);
    return put;
  });
};
// code | cell | words, as #969 measured
const cellLine = (code: string, cell: string, description: string): Put[] => [
  [code, CODE_X, CODE_WIDTH],
  ...(cell === '' ? [] : sentence(cell, CELL_X)),
  ...(description === '' ? [] : sentence(description, DESCRIPTION_X)),
];
// code | words | answer at the line's end
const endLine = (code: string, description: string, answer: string): Put[] => [
  [code, CODE_X, CODE_WIDTH],
  ...sentence(description, CELL_X),
  ...(answer === '' ? [] : sentence(answer, END_X)),
];
const documentOf = (...pages: Put[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x, width]) => ({
          text,
          line: `p${page + 1}-l${at}`,
          boxX: x / THOUSANDTHS,
          boxY: LINE_STEP * (at + 1),
          boxWidth: width / THOUSANDTHS,
          boxHeight: LINE_HEIGHT,
          confidence: null,
        })),
      ),
      text: '',
      blocks: [],
      flags: [],
    })),
  ) as DocumentWords;

const SUMMARY_TITLE = sentence('Condensed summary', CODE_X);
// a CRA return page's footer: the form number first on the page's last line
const returnFooter = (): Put[] => sentence('5006-R E (25) Page 3 of 8', CODE_X);
// a line the book verifies as a yes or no question, and one it doesn't know
const YES_NO = [...T1_NOT_MONEY].find(([code, book]) => book.value === 'yes-no' && T1_CODES.has(code))?.[0] ?? '';
const OFF_LIST = '99999';
const MONEY = '10100';
type Second = Array<{ pageNumber: number; text: string }>;
const placesOf = (document: DocumentWords, code: string, second?: Second) => t1BlankPlaces(document, { second }).filter((place) => place.code === code);

describe('a printed Yes or No beside a line number is the line’s answer (#1203)', () => {
  it('the test data holds a verified yes or no line on the list', () => {
    assert.match(YES_NO, /^\d{5}$/);
    assert.equal(T1_CODES.has(OFF_LIST), false);
  });

  it('a verified yes or no line printing "No" on a summary page is stored as No, unheld', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')]);
    const [place, ...rest] = placesOf(document, YES_NO);
    assert.equal(rest.length, 0);
    assert.deepEqual(place.choice, { fieldName: place.choice?.fieldName, value: 'No', state: 'unchecked', holdReason: null });
    assert.match(place.choice?.fieldName ?? '', new RegExp(`^t1\\.line_${YES_NO}`));
    assert.equal(place.sourceMethod, T1_PRINTED_CHOICE);
    const outcomes = t1LineOutcomes(document);
    assert.equal(outcomes.blank.includes(YES_NO), false);
    assert.equal(outcomes.read.includes(YES_NO), true);
  });

  it('"Yes" is stored as Yes, checked', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'Yes', 'Foreign property')]);
    assert.equal(placesOf(document, YES_NO)[0].choice?.value, 'Yes');
    assert.equal(placesOf(document, YES_NO)[0].choice?.state, 'checked');
  });

  it('the answer printed at the line’s end, after the words, reads the same', () => {
    const document = documentOf([SUMMARY_TITLE, endLine(YES_NO, 'Foreign property', 'No')]);
    assert.equal(placesOf(document, YES_NO)[0].choice?.value, 'No');
    assert.equal(placesOf(document, YES_NO)[0].choice?.holdReason, null);
  });

  it('a line off the CRA’s list printing "No" is No, held, never a blank', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(OFF_LIST, 'No', 'Refund transfer')]);
    const [place, ...rest] = placesOf(document, OFF_LIST);
    assert.equal(rest.length, 0);
    assert.equal(place.choice?.value, 'No');
    assert.equal(place.choice?.state, 'unchecked');
    assert.equal(place.choice?.holdReason, `${choiceHold('No')} ${T1_ROW_HOLDS[NOT_ON_LIST]}`);
    assert.notEqual(place.holdReason, OFF_LIST_BLANK_HOLD);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.offListBlank.includes(OFF_LIST), outcomes.offListHeld.includes(OFF_LIST)], [false, true]);
  });

  it('a money line printing "No" is held: the page doesn’t answer it as the book says', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(MONEY, 'No', 'Employment income')]);
    const [place] = placesOf(document, MONEY);
    assert.equal(place.choice?.value, 'No');
    assert.equal(place.choice?.holdReason, choiceHold('No'));
    assert.equal(t1LineOutcomes(document).held.includes(MONEY), true);
  });

  it('held when the second reading doesn’t show the word', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')]);
    const shown = placesOf(document, YES_NO, [{ pageNumber: 1, text: `Condensed summary\n${YES_NO} No Foreign property` }])[0];
    assert.equal(shown.choice?.holdReason, null);
    const missing = placesOf(document, YES_NO, [{ pageNumber: 1, text: `Condensed summary\n${YES_NO} Foreign property` }])[0];
    assert.equal(missing.choice?.holdReason, choiceHold('No'));
    assert.equal(missing.choice?.value, 'No');
  });

  it('held on a CRA form page: a tick box’s words are no answer we can trust alone', () => {
    const document = documentOf([sentence('Step 2', CODE_X), cellLine(YES_NO, 'No', 'Foreign property'), returnFooter()]);
    assert.equal(placesOf(document, YES_NO)[0].choice?.holdReason, choiceHold('No'));
  });

  it('two pages printing different answers are held', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')], [SUMMARY_TITLE, cellLine(YES_NO, 'Yes', 'Foreign property')]);
    const places = placesOf(document, YES_NO);
    assert.equal(places.length, 1);
    assert.equal(places[0].choice?.holdReason, `${choiceHold('No')} ${CHOICES_DIFFER_HOLD}`);
  });

  it('an answer that only looks like Yes or No ("N0") is unreadable, held, never a blank or a No', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'N0', 'Foreign property')]);
    const [place] = placesOf(document, YES_NO);
    assert.deepEqual(
      { value: place.choice?.value, state: place.choice?.state, holdReason: place.choice?.holdReason },
      { value: '', state: 'unreadable', holdReason: UNSURE_CHOICE_HOLD },
    );
    assert.equal(t1LineOutcomes(document).held.includes(YES_NO), true);
    assert.equal(t1LineOutcomes(document).blank.includes(YES_NO), false);
  });

  it('a line with nothing in its cell stays a blank, as on main', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, '', 'Foreign property')]);
    const [place, ...rest] = placesOf(document, YES_NO);
    assert.equal(rest.length, 0);
    assert.equal(place.choice, undefined);
    assert.equal(t1LineOutcomes(document).blank.includes(YES_NO), true);
    const offList = placesOf(documentOf([SUMMARY_TITLE, cellLine(OFF_LIST, '', 'Refund transfer')]), OFF_LIST);
    // owner, 12-06: an off-list blank takes the plain blank reason
    assert.deepEqual(offList.map((one) => [one.choice, one.holdReason]), [[undefined, undefined]]);
  });

  it('a printed zero is an amount, never an answer', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(MONEY, '0.00', 'Employment income')]);
    assert.equal(placesOf(document, MONEY).length, 0);
    assert.equal(t1LineOutcomes(document).read.includes(MONEY), true);
  });

  it('a Yes or No inside the line’s words is no answer: both offered, or run on in a sentence', () => {
    const offered = documentOf([SUMMARY_TITLE, endLine(YES_NO, 'Foreign property Yes No', '')]);
    const inSentence = documentOf([SUMMARY_TITLE, endLine(YES_NO, 'If no, skip this part', '')]);
    for (const document of [offered, inSentence]) assert.equal(placesOf(document, YES_NO).some((place) => place.choice !== undefined), false);
    // #1278 re-review S2: a line offering both answers is a Yes or No line whose tick wasn't read: held, never
    // a plain blank; one "no" in a sentence offers nothing
    assert.deepEqual([t1LineOutcomes(offered).blank.includes(YES_NO), t1LineOutcomes(offered).held.includes(YES_NO)], [false, true]);
    assert.equal(t1LineOutcomes(inSentence).blank.includes(YES_NO), true);
  });

  it('a blank still says only that it is blank', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, '', 'Foreign property')]);
    assert.equal(placesOf(document, YES_NO)[0].holdReason ?? BLANK_LINE_SENTENCE, BLANK_LINE_SENTENCE);
  });
  it('Yes and No each in a cell of their own are the form’s two offers, no answer', () => {
    const document = documentOf([SUMMARY_TITLE, [[YES_NO, CODE_X, CODE_WIDTH], ...sentence('Yes', CELL_X), ...sentence('No', DESCRIPTION_X), ...sentence('Foreign property', END_X)]]);
    assert.equal(placesOf(document, YES_NO).some((place) => place.choice !== undefined), false);
  });

  it('a No that ends the line’s words, with no gap before it, is part of the words', () => {
    const document = documentOf([SUMMARY_TITLE, endLine(YES_NO, 'Property held abroad No', '')]);
    assert.equal(placesOf(document, YES_NO).some((place) => place.choice !== undefined), false);
  });

  it('words in the cell that start with No ("No. of days") are the line’s words, no answer', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No. of days abroad', '')]);
    assert.equal(placesOf(document, YES_NO).some((place) => place.choice !== undefined), false);
  });

  it('a line the book says holds something other than a Yes or No (a count) is held when it prints one', () => {
    const COUNT = [...T1_NOT_MONEY].find(([code, book]) => book.value === 'count' && T1_CODES.has(code))?.[0] ?? '';
    assert.match(COUNT, /^\d{5}$/);
    const document = documentOf([SUMMARY_TITLE, cellLine(COUNT, 'No', 'Children claimed')]);
    assert.equal(placesOf(document, COUNT)[0].choice?.holdReason, choiceHold('No'));
  });

  it('a summary’s No for a line the return’s own page prints is that page’s copy, held', () => {
    const document = documentOf(
      [sentence('Step 2', CODE_X), endLine(YES_NO, 'Foreign property', ''), returnFooter()],
      [SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')],
    );
    const [place] = placesOf(document, YES_NO).filter((one) => one.choice !== undefined);
    assert.match(place.choice?.fieldName ?? '', /\.on_summary$/);
    assert.equal(place.choice?.holdReason, choiceHold('No'));
    assert.equal(t1LineOutcomes(document).blank.includes(YES_NO), false);
  });

  // #1203 (scope addition): the reader's side of the five outcomes, each its own
  it('the reader keeps a No, a zero, a blank, an unreadable answer and a page not read apart', () => {
    const BLANK_CODE = ['17700', '26600'].find((code) => code !== YES_NO) ?? '';
    const NOT_PRINTED = [...T1_CODES].sort().find((code) => ![YES_NO, MONEY, '26000', BLANK_CODE].includes(code)) ?? '';
    const page = [SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property'), cellLine(MONEY, '0.00', 'Employment income'), cellLine(BLANK_CODE, '', 'Deemed resident'), cellLine('26000', 'N0', 'Taxable income')];
    const document = documentOf(page);
    const outcomes = t1LineOutcomes(document, { unreadPages: [2] });
    const places = t1BlankPlaces(document);
    const ending = (code: string): string[] => [
      ...(['read', 'blank', 'held', 'heldPageNotRead'] as const).filter((bucket) => outcomes[bucket]?.includes(code) === true),
      ...places.filter((place) => place.code === code).map((place) => place.choice?.state ?? 'blank place'),
    ];
    const endings = { no: ending(YES_NO), zero: ending(MONEY), blank: ending(BLANK_CODE), unreadable: ending('26000'), notProcessed: ending(NOT_PRINTED) };
    assert.deepEqual(endings, {
      no: ['read', 'unchecked'],
      zero: ['read'],
      blank: ['blank', 'blank place'],
      unreadable: ['held', 'unreadable'],
      notProcessed: ['heldPageNotRead'],
    });
    assert.equal(new Set(Object.values(endings).map((one) => one.join())).size, 5);
  });

  // #1250 review P1: a number the reader couldn't read is still a number. A Yes or No beside it
  // never wins over main's hold.
  it('a No beside a number no rule read is no answer: the line stays held, as on main', () => {
    for (const number of ['12,3A4.00', '1234']) {
      const document = documentOf([SUMMARY_TITLE, [...cellLine(YES_NO, 'No', 'Foreign property'), ...sentence(number, END_X)]]);
      assert.equal(placesOf(document, YES_NO).some((place) => place.choice !== undefined), false, number);
      const outcomes = t1LineOutcomes(document);
      assert.deepEqual([outcomes.read.includes(YES_NO), outcomes.held.includes(YES_NO)], [false, true], number);
    }
  });

  it('a No on one page and a number no rule read on another page are held together', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')], [SUMMARY_TITLE, endLine(YES_NO, 'Foreign property', '12,3A4.00')]);
    const choices = placesOf(document, YES_NO).filter((place) => place.choice !== undefined);
    assert.equal(choices.length, 1);
    assert.equal(choices[0].choice?.holdReason, `${choiceHold('No')} ${LINE_NOT_READ_HOLD}`);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.read.includes(YES_NO), outcomes.held.includes(YES_NO)], [false, true]);
  });

  it('a No is held when the second reading prints a number on that line', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')]);
    const [place] = placesOf(document, YES_NO, [{ pageNumber: 1, text: `Condensed summary\n${YES_NO} No Foreign property 1,234.56` }]);
    assert.equal(place?.choice?.holdReason, `${choiceHold('No')} ${LINE_NOT_READ_HOLD}`);
    assert.equal(t1LineOutcomes(document, { second: [{ pageNumber: 1, text: `Condensed summary\n${YES_NO} No Foreign property 1,234.56` }] }).read.includes(YES_NO), false);
  });

  // #1250 review P2-a: each keep condition, on its own
  it('held when the line doesn’t start with its number', () => {
    const document = documentOf([SUMMARY_TITLE, [...sentence('Foreign property', CODE_X), [YES_NO, DESCRIPTION_X, CODE_WIDTH], ...sentence('No', END_X)]]);
    const [place] = placesOf(document, YES_NO).filter((one) => one.choice !== undefined);
    assert.equal(place?.choice?.value, 'No');
    assert.equal(place?.choice?.holdReason, choiceHold('No'));
  });

  it('held when another page prints an amount for the line', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')], [SUMMARY_TITLE, endLine(YES_NO, 'Foreign property', '1,234.56')]);
    const [place] = placesOf(document, YES_NO).filter((one) => one.choice !== undefined);
    assert.equal(place?.choice?.value, 'No');
    assert.notEqual(place?.choice?.holdReason, null);
    assert.equal(t1LineOutcomes(document).read.includes(YES_NO) && place?.choice?.holdReason === null, false);
  });

  it('every page that prints the answer must pass, not only the first', () => {
    const document = documentOf([SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')], [SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')]);
    const second = (onPageTwo: string): Second => [
      { pageNumber: 1, text: `Condensed summary\n${YES_NO} No Foreign property` },
      { pageNumber: 2, text: `Condensed summary\n${YES_NO} ${onPageTwo}Foreign property` },
    ];
    assert.equal(placesOf(document, YES_NO, second('No '))[0].choice?.holdReason, null);
    assert.equal(placesOf(document, YES_NO, second(''))[0].choice?.holdReason, choiceHold('No'));
  });

  // #1250 review P2-b: the return's own blank row stays beside the summary's held copy
  it('a summary’s No never takes the place of the return’s own blank row', () => {
    const document = documentOf(
      [SUMMARY_TITLE, cellLine(YES_NO, 'No', 'Foreign property')],
      [sentence('Step 2', CODE_X), endLine(YES_NO, 'Foreign property', ''), returnFooter()],
    );
    const places = placesOf(document, YES_NO);
    const own = places.filter((place) => place.choice === undefined);
    assert.deepEqual(own.map((place) => [place.pageNumber, place.holdReason ?? BLANK_LINE_SENTENCE]), [[2, BLANK_LINE_SENTENCE]]);
    const copies = places.filter((place) => place.choice !== undefined);
    assert.deepEqual(copies.map((place) => [place.pageNumber, place.choice?.holdReason]), [[1, choiceHold('No')]]);
    assert.match(copies[0].choice?.fieldName ?? '', /\.on_summary$/);
    // the line counts once, held, by its held copy; no row of the rules' own is stored for it
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.held.includes(YES_NO), outcomes.blank.includes(YES_NO), outcomes.read.includes(YES_NO)], [true, false, false]);
    assert.equal(t1RowFacts(document).facts.some((fact) => fact.fieldName.includes(YES_NO)), false);
  });
});

// 12-06: a CRA form page prints a yes or no line as two tick boxes, each with its option number ("1 Yes
// 2 No"). The page words print no tick, or glue one to its answer ("1✓Yes"); the second reading's text
// prints them ("1 ☐ Yes 2 ☑ No"). One box ticked is the answer, filled in and held for the person while
// TICK_ANSWERS_HELD stands (#1278 review); none, both, unclear, or the two readings disagreeing is no
// answer, held. A line printing tick boxes never ends as a plain blank.
describe('a tick box the second reading shows ticked answers a yes or no line on a CRA page (12-06)', () => {
  const formPage = (options = '1 Yes 2 No', code = YES_NO): DocumentWords =>
    documentOf([sentence('Step 2', CODE_X), [...sentence('Foreign property', CODE_X), [code, DESCRIPTION_X, CODE_WIDTH], ...sentence(options, END_X)], returnFooter()]);
  const text = (boxes: string, code = YES_NO): Second => [{ pageNumber: 1, text: `Step 2\nForeign property ${code} ${boxes}` }];
  const answer = (second?: Second, document = formPage(), code = YES_NO) => {
    const [place, ...rest] = placesOf(document, code, second).filter((one) => one.choice !== undefined);
    assert.equal(rest.length, 0);
    const outcomes = t1LineOutcomes(document, { second });
    return {
      value: place?.choice?.value,
      state: place?.choice?.state,
      holdReason: place?.choice?.holdReason,
      ending: outcomes.read.includes(code)
        ? 'read'
        : outcomes.held.includes(code) || outcomes.offListHeld.includes(code)
          ? 'held'
          : outcomes.blank.includes(code) || outcomes.offListBlank.includes(code)
            ? 'blank'
            : 'other',
      notRead: t1RowFacts(document, { second }).facts.some((fact) => fact.fieldName.includes(code) && fact.holdReason?.startsWith(LINE_NOT_READ_HOLD) === true),
    };
  };
  // as main held the option numbers: a number not read, no answer stored
  const AS_MAIN = { value: undefined, state: undefined, holdReason: undefined, ending: 'held', notRead: true };
  const ticked = (value: 'Yes' | 'No') => ({ value, state: value === 'No' ? 'unchecked' : 'checked', holdReason: tickHold(value), ending: 'held', notRead: false });
  const UNSURE = { value: '', state: 'unreadable', holdReason: UNSURE_CHOICE_HOLD, ending: 'held', notRead: false };

  it('decided by the owner (12-06): a tick answer is held, the ticked answer filled in (the one switch)', () => {
    assert.equal(TICK_ANSWERS_HELD, true);
  });

  it('control: with no second reading the line is held as main held its numbers, never a plain blank', () => {
    assert.deepEqual(answer(), AS_MAIN);
  });

  it('one box ticked is the answer, filled in and held, and the option numbers are no number not read', () => {
    assert.deepEqual(answer(text('1 ☐ Yes 2 ☑ No')), ticked('No'));
    assert.deepEqual(answer(text('1 ☒ Yes 2 ☐ No')), ticked('Yes'));
  });

  it('every tick shape reads alike: ☑, ☒, [X], [x] ticked; ☐ and [ ] not', () => {
    for (const [boxes, value] of [
      ['1 ☑ Yes 2 ☐ No', 'Yes'],
      ['1 ☐ Yes\t\t2 ☒ No', 'No'],
      ['| 1 [X] Yes | 2 [ ] No |', 'Yes'],
      ['1 [ ] Yes 2 [x] No', 'No'],
    ] as const) {
      assert.deepEqual(answer(text(boxes)), ticked(value), boxes);
    }
  });

  it('both ticked, or none, is no answer: held for a person, never guessed', () => {
    for (const boxes of ['1 ☑ Yes 2 ☒ No', '1 [X] Yes 2 [X] No', '1 ☐ Yes 2 ☐ No', '1 [ ] Yes 2 [ ] No']) {
      assert.deepEqual(answer(text(boxes)), UNSURE, boxes);
    }
  });

  it('a text with no boxes for the line, or boxes for another line only, holds it as main did', () => {
    assert.deepEqual(answer(text('1 Yes 2 No')), AS_MAIN);
    assert.deepEqual(answer([{ pageNumber: 1, text: `Step 2\nForeign property ${YES_NO}\nSomething else 1 ☐ Yes 2 ☑ No` }]), AS_MAIN);
    assert.deepEqual(answer([{ pageNumber: 1, text: `Step 2\nForeign property, see line ${YES_NO} 1 ☐ Yes 2 ☑ No` }]), AS_MAIN);
  });

  it('page words that offer more than the two options, or another number, are no answer: held', () => {
    for (const options of ['1 Yes 2 No other', '1 Yes 12 No', 'Yes 2 1 No']) {
      assert.deepEqual(answer(text('1 ☐ Yes 2 ☑ No'), formPage(options)), AS_MAIN, options);
    }
    // one option where the text prints two: the readings disagree
    assert.deepEqual(answer(text('1 ☐ Yes 2 ☑ No'), formPage('1 Yes')), UNSURE);
  });

  // #1278 blocker: the reader glues the option number, its tick and the answer into one word
  it('a tick the page words glue to its answer reads as that answer when the text agrees', () => {
    for (const [options, boxes, value] of [
      ['1✓Yes 2 No', '1 ☑ Yes 2 ☐ No', 'Yes'],
      ['1☑Yes 2 No', '1 ☑ Yes 2 ☐ No', 'Yes'],
      ['1 ✓Yes 2 No', '1 ☑ Yes 2 ☐ No', 'Yes'],
      ['1 Yes 2 ☒No', '1 ☐ Yes 2 ☑ No', 'No'],
      ['1☐Yes 2☒No', '1 ☐ Yes 2 ☑ No', 'No'],
      ['[X] Yes [ ] No', '[X] Yes [ ] No', 'Yes'],
    ] as const) {
      assert.deepEqual(answer(text(boxes), formPage(options)), ticked(value), options);
    }
  });

  it('a glued tick is never a plain blank: both ticked, none ticked, a disagreement or no text is held', () => {
    for (const [options, second] of [
      ['1✓Yes 2✓No', text('1 ☑ Yes 2 ☑ No')],
      ['1✓Yes 2 No', text('1 ☐ Yes 2 ☐ No')],
      ['1✓Yes 2 No', text('1 ☐ Yes 2 ☑ No')],
      ['1✓Yes 2✓No', text('1 ☑ Yes 2 ☐ No')],
      ['1✓Yes 2 No', undefined],
      ['1✓Yes 2 No', text('1 Yes 2 No')],
    ] as const) {
      const got = answer(second, formPage(options));
      assert.equal(got.ending, 'held', options);
      assert.notEqual(got.holdReason, null, options);
      assert.notEqual(got.value, 'Yes', options);
    }
  });

  // #1278 review B2: only the code's own boxes count
  it('boxes of another question on the same text line, a repeated answer or a dark box give no answer', () => {
    for (const boxes of [
      '1 ☐ Yes 2 ☐ No Another question ☐ Yes ☑ No',
      '1 ☐ Yes 2 ☐ No | Another question | ☑ Yes | ☐ No',
      '1 ☑ Yes 2 ☐ No ☐ Yes',
      '1 ■ Yes 2 ☐ No',
    ]) {
      const got = answer(text(boxes));
      assert.equal(got.ending, 'held', boxes);
      assert.notEqual(got.value, 'Yes', boxes);
      assert.notEqual(got.value, 'No', boxes);
    }
  });

  // #1278 (PM): an off-list line asked as tick boxes ("☐ Yes ☑ No", no option numbers) reads its tick,
  // held as an off-list line; with no tick it keeps its hold, never a plain blank
  it('an off-list line with tick boxes reads the ticked answer, held; with none it stays held', () => {
    const offList = formPage('Yes No', OFF_LIST);
    const got = answer(text('☐ Yes ☒ No', OFF_LIST), offList, OFF_LIST);
    assert.deepEqual([got.value, got.ending], ['No', 'held']);
    assert.match(got.holdReason ?? '', new RegExp(T1_ROW_HOLDS[NOT_ON_LIST].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const second of [text('☐ Yes ☐ No', OFF_LIST), text('☑ Yes ☒ No', OFF_LIST)]) {
      const none = answer(second, offList, OFF_LIST);
      assert.deepEqual([none.value, none.ending], ['', 'held'], second[0].text);
    }
    const noBoxes = placesOf(offList, OFF_LIST, text('Yes No', OFF_LIST));
    assert.equal(noBoxes.some((place) => place.choice === undefined && place.holdReason === undefined), false);
    assert.equal(t1LineOutcomes(offList, { second: text('Yes No', OFF_LIST) }).offListHeld.includes(OFF_LIST), true);
  });

  // #1278 re-review S1: a run is the code's only when the words the text prints between them are the code's
  // own on its page-word line; another question's words, or the code's answers printed unboxed first, are not
  it('boxes after another question’s words give no answer, whatever the switch says', () => {
    for (const boxes of ['Another question ☐ Yes ☑ No', '1 Yes 2 No Are you a resident ☐ Yes ☑ No', '| Are you a resident | ☐ Yes ☑ No |']) {
      const got = answer(text(boxes));
      assert.equal(got.ending, 'held', boxes);
      assert.equal(got.value === 'Yes' || got.value === 'No', false, boxes);
    }
    // control: the code's own words between it and its boxes, as a table prints them, still read
    assert.deepEqual(answer([{ pageNumber: 1, text: `Step 2\n| ${YES_NO} | Foreign property | 1 ☑ Yes 2 ☐ No |` }]), ticked('Yes'));
  });

  // #1278 re-review S2: tick shapes the page words print outside the tick grammar, with no second reading,
  // offer both answers: a Yes or No line, held, never a plain blank
  it('a line offering both answers in any tick shape is held with no second reading', () => {
    for (const options of ['✓1 Yes 2 No', '1 Yes ✓ 2 No', '1 X Yes 2 No', '1 Yes 2 No ✓', '1 Yes 2 No 3 N/A']) {
      const got = answer(undefined, formPage(options));
      assert.deepEqual([got.ending, got.value], ['held', undefined], options);
    }
  });

  // #1278 re-review S4: each part of the agreement, pinned
  it('an unclear box, an empty page box on the ticked answer, or a dark page box gives no answer', () => {
    for (const [options, boxes] of [
      ['1 Yes 2 No', '1 ■ Yes 2 ☑ No'],
      ['1☐Yes 2 No', '1 ☑ Yes 2 ☐ No'],
      ['1■Yes 2 No', '1 ☐ Yes 2 ☑ No'],
    ] as const) {
      const got = answer(text(boxes), formPage(options));
      assert.equal(got.ending, 'held', `${options} / ${boxes}`);
      assert.equal(got.value === 'Yes' || got.value === 'No', false, `${options} / ${boxes}`);
    }
  });

  it('page words ending on an option number or a box are no tick options: held, no answer', () => {
    // a number alone at the line's end is its row number, so the trailing one here is glued on
    for (const options of ['1 Yes 2 No3', '1 Yes 2 No ✓']) {
      const got = answer(text('1 ☐ Yes 2 ☑ No'), formPage(options));
      assert.deepEqual([got.ending, got.value], ['held', undefined], options);
    }
  });

  it('a tick answer is kept unheld only on a page whose form the line book names (when the switch allows)', () => {
    assert.equal(t1BookNamesForm(YES_NO, { rank: 1, name: 'return', form: '5006-R' }), true);
    assert.equal(t1BookNamesForm(YES_NO, { rank: 3, name: 'summary' }), false);
    assert.equal(t1BookNamesForm(OFF_LIST, { rank: 1, name: 'return', form: '5006-R' }), false);
    assert.equal(t1BookNamesForm(YES_NO, undefined), false);
  });
});
