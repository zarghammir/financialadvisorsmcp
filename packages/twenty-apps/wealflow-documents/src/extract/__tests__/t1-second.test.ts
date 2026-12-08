import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { luhnOk } from '../../sin-gate/sin-rule.ts';
import { CENTS_MISSING_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { LINE_NOT_READ_HOLD, MAY_BE_NEGATIVE, NOT_CONFIRMED, PLAIN_DIGITS, SECOND_ONLY, T1_ROW_HOLDS, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';
import { type CodePrint, secondAmounts, secondChoices, secondConfirms, secondFilled, secondListedDigits, secondReading } from '../t1-second.ts';

// one made-up page-word print of a code: its line (0.02 of the page each), whether it starts it, and its
// middle; its answer place from its right edge to the page's, over the line on either side
const printAt = (line: number, starts: boolean, x: number): CodePrint => ({
  line,
  starts,
  x,
  y: line * 0.02,
  place: { x0: x + 0.02, x1: Number.POSITIVE_INFINITY, y0: line * 0.02 - 0.036, y1: line * 0.02 + 0.036 },
});

// #818, second PR: the outside OCR's text of a page as a second witness. Its shapes were measured
// on a real return (counts only): rows as lines, cells apart by bars, dollars and cents in two
// cells, the row number a separate last word. Every number here is made up.

const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
const ROW_X = 0.925;
type Put = [text: string, x: number];
const rightAt = (text: string, right = AMOUNT_RIGHT): Put => [text, right - CH * [...text].length];
const row = (number: number): Put => [String(number), ROW_X];
const label: Put[] = [['Some', 0.05], ['words', 0.1]];
const code = (text: string, x = CODE_X): Put => [text, x];
const blank = (lineCode: string, number: number): Put[] => [...label, code(lineCode), row(number)];
const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((line, at) =>
    line.map(([text, x]) => ({
      text,
      line: `p${pageNumber}-l${at}`,
      boxX: x,
      boxY: 0.03 * (at + 1),
      boxWidth: CH * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
});
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;
// the local words' own proof that the document glues its cents
const PROOF: Put[][] = [
  [...label, code('10100'), rightAt('85,26100'), row(1)],
  [...label, code('10400'), rightAt('6,53517'), row(2)],
];
const PROOF_TEXT = [
  '| Some words | 10100 | 85,261 | 00 | 1 |',
  '| Some words | 10400 | 6,535 | 17 | 2 |',
];
const page = (pageNumber: number, lines: string[]) => ({ pageNumber, text: lines.join('\n') });
const filled = (lines: string[]) => secondFilled(secondReading([page(1, lines)]), 1).map(({ code: lineCode, amount }) => [lineCode, amount.amount, amount.centsMissing]);
const held = (document: DocumentWords, second: ReturnType<typeof page>[]) =>
  t1RowFacts(document, { second }).facts.map((fact) => [fact.fieldName.slice(0, 13), fact.extractedValue, fact.holdReason]);

describe('the second reading of a page, as text (#818)', () => {
  it('reads a list code’s amount from the cells after it: dollars and cents apart, the row number last', () => {
    assert.deepEqual(
      filled([
        '| Some words | 23600 | 41,250 | 58 | 38 |',
        'Some words 12100 317 58 44',
        '| Some words | 13000 | 7,000.25 | 40 |',
        '| Gross | 13499 | 3,348 | 00 | Net | 13500 | 5,703 | 50 | 41 |',
      ]),
      [['23600', '41250.58', false], ['12100', '317.58', false], ['13000', '7000.25', false], ['13499', '3348.00', false], ['13500', '5703.50', false]],
    );
  });

  it('reads nothing from a blank row, a row number, a line named in a sentence, or a number that is no list line', () => {
    assert.deepEqual(
      filled([
        '| Some words | 12000 | | | 37 |',
        '| Some words | 12100 | + | •112 |',
        'Some words 12200 38',
        'Line 23600 minus line 25700 | 7,986 | 56 | 40 |',
        // the French form names its lines the same way
        'Ligne 23600 moins ligne 25700 | 7,986 | 56 | 40 |',
        // lines joined by "and" or a comma are named too
        'Lines 23600 and 25700 | 7,986 | 56 | 40 |',
        'Lines 23600, 25700 | 7,986 | 56 | 40 |',
        '| Some words | 55321 | 7,986 | 56 | 41 |',
        // a "$" is the form's own print: a threshold, never a filled box
        '| Some words | 12200 | $7,986 | 56 | 42 |',
        'Some words 13000 $50,000 $25,000. 43',
        '| --- | --- | --- |',
      ]),
      [],
    );
  });

  // L2, measured: a label ending "(line A)" before the row's own number: a bracket joins nothing
  it('reads the row after a line named in brackets: only a comma joins two numbers', () => {
    assert.deepEqual(
      filled([
        '| Amount (line 23600) | 25700 | 7,986 | 56 | 40 |',
      ]),
      [['25700', '7986.56', false]],
    );
  });

  it('never relies on two digits that end the line as cents: they can be the row number', () => {
    const lines = ['| Some words | 12000 | 861 | 58 |', '| Some words | 12100 | 7,175 | 40 |'];
    assert.deepEqual(filled(lines), []);
    // still a witness for an amount the local words read
    assert.deepEqual(secondConfirms(secondReading([page(1, lines)]), 1, '12000', '861.58'), { signed: false });
  });

  it('reads comma dollars whose cents cell is empty as dollars alone, never with cents made up', () => {
    assert.deepEqual(filled(['| Some words | 12000 | 7,175 | | 40 |']), [['12000', '7175', true]]);
  });

  it('confirms an amount on the code’s own line or on a line near it with no code, and nowhere else', () => {
    const reading = secondReading([page(1, [
      '| Some words | 12000 | 85,261 | 00 | 1 |',
      '',
      '| | 6,535 | 17 | |',
      '| Some words | 12100 | | | 2 |',
      '| x |',
      '| x |',
      '| 9,999 | 99 | 5 |',
    ])]);
    assert.deepEqual(secondConfirms(reading, 1, '12000', '85261.00'), { signed: false });
    assert.deepEqual(secondConfirms(reading, 1, '12000', '6535.17'), { signed: false });
    assert.equal(secondConfirms(reading, 1, '12000', '9999.99'), undefined);
    assert.equal(secondConfirms(reading, 1, '12100', '85261.00'), undefined);
    assert.equal(secondConfirms(reading, 2, '12000', '85261.00'), undefined);
  });

  // CR-1 on #820: a loss shown as income is the worst wrong value
  it('marks an amount printed with a minus or brackets, and not one with a minus alone in another cell', () => {
    const signs = (line: string) => secondFilled(secondReading([page(1, [line])]), 1).map(({ amount }) => [amount.amount, amount.signed]);
    for (const cells of ['-5,703 | 50', '−5,703 | 50', '5,703 | 50-', '(5,703 | 50)', '- 5,703 | 50', '(5,703.50)', '5,703.50-'])
      assert.deepEqual(signs(`| Some words | 12000 | ${cells} | 3 |`), [['5703.50', true]], cells);
    assert.deepEqual(signs('| Some words | 12000 | (7,175) | | 3 |'), [['7175', true]]);
    for (const cells of ['5,703 | 50', '- | 5,703 | 50', '5,703 | 50 | -', '+ 5,703 | 50', '= | 5,703.50'])
      assert.deepEqual(signs(`| Some words | 12000 | ${cells} | 3 |`), [['5703.50', false]], cells);
  });

  // measured: the second text often writes a row as "Line NNNNN" or "(line NNNNN)"
  it('confirms from a "line NNNNN" mention, but never fills from one', () => {
    for (const line of ['Line 12000 Some words 5,703 50 3', 'Some words (line 12000) | 5,703 | 50 | 3 |', 'Some words (lines 12000 and 12100): 5,703.50']) {
      const reading = secondReading([page(1, [line])]);
      assert.deepEqual(secondConfirms(reading, 1, '12000', '5703.50'), { signed: false }, line);
      assert.deepEqual(secondFilled(reading, 1), [], line);
    }
    // a line near it that mentions another line gives it no amount
    const near = secondReading([page(1, [
      'Line 12000 Some words',
      'Some words line 13000 5,703 50 3',
    ])]);
    assert.equal(secondConfirms(near, 1, '12000', '5703.50'), undefined);
  });

  it('leaves out, and counts, a page whose text shows a SIN', () => {
    // made here, never written: eight digits and the check digit that completes them
    const body = ['1', '3', '0', '6', '9', '2', '5', '4'].join('');
    const sin = `${body}${['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].find((digit) => luhnOk(`${body}${digit}`))}`;
    const reading = secondReading([page(1, [...PROOF_TEXT, `Number ${sin.slice(0, 3)} ${sin.slice(3, 6)} ${sin.slice(6)}`]), page(2, PROOF_TEXT), page(3, ['  '])]);
    assert.deepEqual([[...reading.pages.keys()], reading.sinPages], [[2], 1]);
  });
});

// The team’s bar: the reader must work on prints it has never seen. Each shape below is a print
// from other software, a phone photo or a CRA form filled in, made up here, never measured.
describe('the second reading on other prints (#818)', () => {
  it('reads dollars with a decimal mark, dollars with no comma, and a space as thousands mark', () => {
    assert.deepEqual(filled(['| Some words | 12000 | 5,703.50 | 3 |']), [['12000', '5703.50', false]]);
    // a CRA form filled by hand: dollars with no comma, the cents in their own box
    assert.deepEqual(filled([
      '| Some words | 12000 | 5703 | 50 | 3 |',
      '| Some words | 12100 | 7867284 | 89 | 4 |',
    ]), [['12000', '5703.50', false], ['12100', '7867284.89', false]]);
    // a space as the thousands mark: either reading confirms, neither fills
    const spaced = secondReading([page(1, ['Line 12000 Some words 5 703.50 3'])]);
    assert.deepEqual(secondFilled(spaced, 1), []);
    assert.deepEqual(secondConfirms(spaced, 1, '12000', '5703.50'), { signed: false });
    assert.deepEqual(secondConfirms(spaced, 1, '12000', '703.50'), { signed: false });
    // five digits that are a line of the list are never dollars, even when named in a sentence
    assert.deepEqual(filled(['Some words 12000 from line 12100 50 3']), []);
    // a space as the thousands mark after a list code: not relied on to fill
    assert.deepEqual(filled(['| Some words | 12000 | 5 703.50 | 3 |']), []);
  });

  it('keeps an amount both readings agree on, on a print with a text layer, a photo’s spacing or a filled-in form', () => {
    for (const [words, text] of [
      [[rightAt('5,703.50')], '| Some words | 12000 | 5,703.50 | 3 |'],
      [[rightAt('5,703', AMOUNT_RIGHT - CH * 3), rightAt('50')], 'Line 12000 Some words 5 703.50 3'],
      [[rightAt('5703', AMOUNT_RIGHT - CH * 3), rightAt('50')], '| Some words | 12000 | 5703 | 50 | 3 |'],
    ] as [Put[], string][]) {
      // no glued cents in these prints, so no proof lines: the row is read by main's shapes
      const document = documentOf([[...label, code('12000'), ...words, row(3)]]);
      const facts = held(document, [page(1, [text])]);
      assert.deepEqual(facts, [['t1.line_12000', '5703.50', null]], text);
      // and a second reading that shows another amount holds it
      assert.equal(held(document, [page(1, ['| Some words | 12000 | 4,152 | 50 | 3 |'])])[0][2], T1_ROW_HOLDS[NOT_CONFIRMED], text);
    }
  });
});

describe('a T1’s rows after the second reading (#818)', () => {
  it('keeps an amount both readings show, and no longer holds a plain-digit one they agree on', () => {
    const document = documentOf([...PROOF, [...label, code('12000'), rightAt('86158'), row(3)]]);
    assert.equal(t1RowFacts(document).facts[2].holdReason, T1_ROW_HOLDS[PLAIN_DIGITS]);
    const second = [page(1, [...PROOF_TEXT, '| Some words | 12000 | 861 | 58 | 3 |'])];
    assert.deepEqual(held(document, second), [
      ['t1.line_10100', '85261.00', null],
      ['t1.line_10400', '6535.17', null],
      ['t1.line_12000', '861.58', null],
    ]);
    assert.deepEqual(t1RowFacts(document, { second }).second, { pages: 1, agreed: 3, onlyLocal: 0, onlySecond: 0, noPlace: 0, sinPages: 0 });
    assert.deepEqual(t1LineOutcomes(document, { second }).read, [
      '10100',
      '10400',
      '12000',
    ]);
  });

  it('holds an amount the second reading doesn’t show, with its own reason', () => {
    const document = documentOf([...PROOF, [...label, code('12000'), rightAt('86158'), row(3)]]);
    const second = [page(1, [
      PROOF_TEXT[0],
      '| Some words | 10400 | 6,535 | 71 | 2 |',
      '| Some words | 12000 | | | 3 |',
    ])];
    assert.deepEqual(held(document, second).map(([, , reason]) => reason), [
      null,
      T1_ROW_HOLDS[NOT_CONFIRMED],
      `${T1_ROW_HOLDS[PLAIN_DIGITS]} ${T1_ROW_HOLDS[NOT_CONFIRMED]}`,
    ]);
    assert.deepEqual(t1LineOutcomes(document, { second }).held, ['10400', '12000']);
    assert.equal(t1RowFacts(document, { second }).second?.onlyLocal, 2);
  });

  it('makes a held fact, never a clean one, for a list line only the second reading shows filled, placed at the line’s code', () => {
    const document = documentOf([...PROOF, blank('12000', 3), blank('12100', 4), blank('12200', 5)]);
    const second = [page(1, [
      ...PROOF_TEXT,
      '| Some words | 12000 | 5,703 | 50 | 3 |',
      '| Some words | 12100 | 7,175 | | 4 |',
      '| Some words | 12200 | | | 5 |',
      '| Some words | 13000 | 800 | 00 | 6 |',
    ])];
    const { facts, second: counts } = t1RowFacts(document, { second });
    assert.deepEqual(facts.slice(2).map((fact) => [fact.fieldName.slice(0, 13), fact.extractedValue, fact.holdReason]), [
      ['t1.line_12000', '5703.50', T1_ROW_HOLDS[SECOND_ONLY]],
      ['t1.line_12100', '7175.00', `${T1_ROW_HOLDS[SECOND_ONLY]} ${CENTS_MISSING_HOLD}`],
      // #937: held with no place for an amount is still a row, with no value, on the whole page
      ['t1.line_13000', '', LINE_NOT_READ_HOLD],
    ]);
    assert.deepEqual([facts[4].boxX, facts[4].boxY, facts[4].boxWidth, facts[4].boxHeight], [0, 0, 1, 1]);
    // the box is the local code word's: the second reading has no positions
    assert.ok(Math.abs(facts[2].boxX - CODE_X) < 1e-9);
    assert.equal(facts[2].pageNumber, 1);
    // 13000 is not in the local words of the page: no place to point at, so no fact, counted
    assert.deepEqual(counts, { pages: 1, agreed: 2, onlyLocal: 0, onlySecond: 2, noPlace: 1, sinPages: 0 });
    const outcomes = t1LineOutcomes(document, { second });
    // 13000 too: the second reading shows a number after it, so it is never called blank
    assert.deepEqual([outcomes.held, outcomes.blank], [
      ['12000', '12100', '13000'],
      ['12200'],
    ]);
  });

  // CR-2 on #942 (P3): the held row's place when the rules see no line number in the local words
  it('places a held row on a word that holds the line’s five digits in a row, never on an amount that spells them', () => {
    const second = [page(1, [...PROOF_TEXT, '| Some words | 13000 | 800 | 00 | 6 |'])];
    const heldRow = (local: Put[]) => t1RowFacts(documentOf([...PROOF, local]), { second }).facts.find((fact) => fact.fieldName.startsWith('t1.line_13000'));
    const inWord = heldRow([...label, ['no13000a', CODE_X], row(6)]);
    assert.deepEqual([inWord?.extractedValue, inWord?.holdReason], ['', LINE_NOT_READ_HOLD]);
    assert.ok(Math.abs((inWord?.boxX ?? 0) - CODE_X) < 1e-9);
    const amount = heldRow([...label, ['13,000', CODE_X], row(6)]);
    assert.deepEqual([amount?.boxX, amount?.boxY, amount?.boxWidth, amount?.boxHeight], [0, 0, 1, 1]);
  });

  it('never shows a clean positive amount where a minus or brackets are printed against it', () => {
    const NEGATIVE = T1_ROW_HOLDS[MAY_BE_NEGATIVE];
    // the local words: a minus after the amount is read and held; one before it, or brackets, make no fact
    const local = documentOf([
      ...PROOF,
      [...label, code('12000'), rightAt('5,70350-'), row(3)],
      [...label, code('12100'), rightAt('86158−'), row(4)],
      [...label, code('12200'), rightAt('-5,70350'), row(5)],
      [...label, code('13000'), rightAt('(5,70350)'), row(6)],
    ]);
    assert.deepEqual(held(local, []).slice(2), [
      ['t1.line_12000', '5703.50', NEGATIVE],
      ['t1.line_12100', '861.58', `${T1_ROW_HOLDS[PLAIN_DIGITS]} ${NEGATIVE}`],
      // #937: the two no rule reads are held rows with no value, never nothing
      ['t1.line_12200', '', LINE_NOT_READ_HOLD],
      ['t1.line_13000', '', LINE_NOT_READ_HOLD],
    ]);
    const alone = t1LineOutcomes(local);
    assert.deepEqual([alone.read, alone.held], [
      ['10100', '10400'],
      [
        '12000',
        '12100',
        '12200',
        '13000',
      ],
    ]);
    // the second reading: an amount both show is still held when the second prints a sign on it
    const clean = documentOf([...PROOF, [...label, code('12000'), rightAt('5,70350'), row(3)], blank('12100', 4)]);
    const second = [page(1, [...PROOF_TEXT, '| Some words | 12000 | (5,703 | 50) | 3 |', '| Some words | 12100 | -7,175 | 75 | 4 |'])];
    assert.deepEqual(held(clean, second).slice(2), [
      ['t1.line_12000', '5703.50', NEGATIVE],
      ['t1.line_12100', '7175.75', `${T1_ROW_HOLDS[SECOND_ONLY]} ${NEGATIVE}`],
    ]);
    assert.deepEqual(t1RowFacts(clean, { second }).second, { pages: 1, agreed: 3, onlyLocal: 0, onlySecond: 1, noPlace: 0, sinPages: 0 });
    // the second reading agreeing never takes a local sign hold away
    const signed = documentOf([...PROOF, [...label, code('12000'), rightAt('5,70350-'), row(3)]]);
    assert.deepEqual(held(signed, [page(1, [...PROOF_TEXT, '| Some words | 12000 | 5,703 | 50 | 3 |'])])[2], ['t1.line_12000', '5703.50', NEGATIVE]);
  });

  // CR-1 on #820: glued, an amount under a thousand dollars is five digits, and they can equal a list line
  it('holds a line whose small amount’s digits equal a list line: a held fact when the second reading shows it, never "blank"', () => {
    for (const amountWord of [rightAt('15000'), ['150003', ROW_X - CH * 5] as Put]) {
      const glued = amountWord[0].length === 6;
      const document = documentOf([...PROOF, [...label, code('12000'), amountWord, ...(glued ? [] : [row(3)])], blank('12100', 4)]);
      // the local words alone: no amount for the line (five list digits are never an amount), and it is
      // held: since #937 as one row with no value
      assert.deepEqual(held(document, []).slice(2), [['t1.line_12000', '', LINE_NOT_READ_HOLD]], amountWord[0]);
      assert.equal(t1LineOutcomes(document).held.includes('12000'), true, amountWord[0]);
      assert.equal(t1LineOutcomes(document).blank.includes('12000'), false, amountWord[0]);
      const second = [page(1, [...PROOF_TEXT, '| Some words | 12000 | 150 | 00 | 3 |', '| Some words | 12100 | | | 4 |'])];
      assert.deepEqual(held(document, second).slice(2), [['t1.line_12000', '150.00', T1_ROW_HOLDS[SECOND_ONLY]]], amountWord[0]);
    }
  });

  it('says held, not blank, for a line the second reading shows a number after that it can’t rely on', () => {
    const document = documentOf([...PROOF, blank('12000', 3), blank('12100', 4)]);
    // two digits that end the line may be the row number: no fact from them, but the line is not blank
    const second = [page(1, [
      ...PROOF_TEXT,
      '| Some words | 12000 | 861 | 58 |',
      '| Some words | 12100 | | | 4 |',
    ])];
    // since #937 the held line is one row with no value
    assert.deepEqual(held(document, second).slice(2), [['t1.line_12000', '', LINE_NOT_READ_HOLD]]);
    const outcomes = t1LineOutcomes(document, { second });
    assert.deepEqual([outcomes.held, outcomes.blank], [['12000'], ['12100']]);
    assert.deepEqual(t1LineOutcomes(document).blank, ['12000', '12100']);
  });

  // #873: a minus is the form's operator too, on a line it subtracts. It was "no place, counted".
  it('places a fill at a local code word that has the form’s =, + or minus glued after it', () => {
    const document = documentOf([...PROOF, [...label, code('12000='), row(3)], [...label, code('12100+'), row(4)], [...label, code('12200-'), row(5)]]);
    const second = [page(1, [
      ...PROOF_TEXT,
      '| Some words | 12000 | 5,703 | 50 | 3 |',
      '| Some words | 12100 | 7,175 | 75 | 4 |',
      '| Some words | 12200 | 800 | 25 | 5 |',
    ])];
    const { facts, second: counts } = t1RowFacts(document, { second });
    assert.deepEqual(facts.slice(2).map((fact) => [fact.fieldName.slice(0, 13), fact.extractedValue, fact.holdReason]), [
      ['t1.line_12000', '5703.50', T1_ROW_HOLDS[SECOND_ONLY]],
      ['t1.line_12100', '7175.75', T1_ROW_HOLDS[SECOND_ONLY]],
      ['t1.line_12200', '800.25', T1_ROW_HOLDS[SECOND_ONLY]],
    ]);
    assert.equal(counts?.noPlace, 0);
  });

  it('changes nothing where a page has no second reading, or its text shows a SIN', () => {
    const document = documentOf([...PROOF, [...label, code('12000'), rightAt('86158'), row(3)]]);
    const alone = t1RowFacts(document);
    for (const second of [[], [page(1, [''])], [page(2, PROOF_TEXT)]]) {
      const withSecond = t1RowFacts(document, { second });
      assert.deepEqual(withSecond.facts, alone.facts);
    }
    assert.equal(t1RowFacts(document, { second: [] }).second, undefined);
  });

  it('never fills a line from the second reading on a page the local words already read that line on', () => {
    const document = documentOf([...PROOF, [...label, code('12000'), rightAt('5,70350'), row(3)]]);
    const second = [page(1, [...PROOF_TEXT, '| Some words | 12000 | 5,703 | 05 | 3 |'])];
    const facts = held(document, second);
    assert.deepEqual(facts[2], ['t1.line_12000', '5703.50', T1_ROW_HOLDS[NOT_CONFIRMED]]);
    assert.equal(facts.length, 3);
  });
});

// 12-06: tick boxes the outside OCR prints with their answer after a listed code. Made-up text only.
describe('the second reading reads tick boxes as a yes or no, never as digits (12-06)', () => {
  const choices = (text: string) =>
    [...secondChoices(secondReading([{ pageNumber: 1, text }]), 1)].map(([code, { offered, ticked }]) => [code, [...offered].sort(), [...ticked].sort()]);

  it('each box shape: ticked or not', () => {
    for (const [text, ticked] of [
      ['Foreign property 26600 1 ☐ Yes 2 ☑ No', ['No']],
      ['Foreign property 26600 1 ☒ Yes 2 ☐ No', ['Yes']],
      ['| Foreign property | 26600 | 1 [X] Yes | 2 [ ] No |', ['Yes']],
      ['Foreign property 26600 [ ] Yes [x] No', ['No']],
      ['Foreign property 26600 1 ☐ Yes 2 ☐ No', []],
      ['Foreign property 26600 1 ☑ Yes 2 ☒ No', ['No', 'Yes']],
    ] as const) {
      assert.deepEqual(choices(text), [['26600', ['No', 'Yes'], ticked]], text);
    }
  });

  it('a box belongs to the last listed code before it, never to one named after "line"', () => {
    assert.deepEqual(choices('Elections Canada 55555 see line 26600 1 ☐ Yes 2 ☑ No'), []);
    assert.deepEqual(choices('Foreign property, see line 26600 1 ☐ Yes 2 ☑ No'), []);
    assert.deepEqual(choices('Foreign property 26600 1 ☐ Yes 2 ☑ No | Another question 49000 1 ☑ Yes 2 ☐ No'), [
      ['26600', ['No', 'Yes'], ['No']],
      ['49000', ['No', 'Yes'], ['Yes']],
    ]);
  });

  it('control: words with no box, or a box with no answer word, are no choice', () => {
    assert.deepEqual(choices('Foreign property 26600 1 Yes 2 No'), []);
    assert.deepEqual(choices('Foreign property 26600 ☑ 12.00'), []);
    assert.deepEqual(choices('Foreign property ☐ Yes ☑ No'), []);
  });

  it('a box’s option number is never a number printed after the code', () => {
    const listed = (text: string) => [...secondListedDigits(secondReading([{ pageNumber: 1, text }]), 1)];
    assert.deepEqual(listed('Foreign property 26600 1 ☐ Yes 2 ☑ No'), []);
    assert.deepEqual(listed('Foreign property 26600 1 [ ] Yes 2 [X] No'), []);
    // control: without boxes the digits are still counted, as on main
    assert.deepEqual(listed('Foreign property 26600 1 Yes 2 No'), ['26600']);
  });
});

// 12-06 merge: the tick boxes and the page words' own codes on one text line. Made-up text only.
describe('a text line with tick boxes and several codes (12-06)', () => {
  const listed = (text: string, printed?: string[]) =>
    [
      ...secondListedDigits(
        // each printed code starts its own page-word line
        secondReading([{ pageNumber: 1, text }], printed === undefined ? undefined : new Map([[1, new Map(printed.map((code, at) => [code, [printAt(at + 10, true, 0.05)]]))]])),
        1,
      ),
    ];
  const choices = (text: string) =>
    [...secondChoices(secondReading([{ pageNumber: 1, text }]), 1)].map(([code, { offered, ticked }]) => [code, [...offered].sort(), [...ticked].sort()]);

  it('the option numbers are gone and a code the page words print ends the digits: nothing after the code', () => {
    assert.deepEqual(listed('Foreign property 26600 1 ☐ Yes 2 ☑ No 55555 7', ['55555']), []);
    assert.deepEqual(listed('Foreign property 26600 55555 1 ☐ Yes 2 ☑ No', ['55555']), []);
  });

  it('control: either one alone still leaves digits after the code', () => {
    // boxes, but the other code is not one the page words print
    assert.deepEqual(listed('Foreign property 26600 1 ☐ Yes 2 ☑ No 55555 7'), ['26600']);
    // the page words print the other code, but the option numbers have no box
    assert.deepEqual(listed('Foreign property 26600 1 Yes 2 No 55555 7', ['55555']), ['26600']);
  });

  it('the OCR’s bold around a box or its answer is not the form’s: the tick is still read', () => {
    assert.deepEqual(choices('**Foreign property** 26600 1 ☐ Yes 2 **☑** No'), [['26600', ['No', 'Yes'], ['No']]]);
    assert.deepEqual(choices('**26600** 1 ☐ Yes 2 ☑ **No**'), [['26600', ['No', 'Yes'], ['No']]]);
  });
});

// #1278 review B2: a code takes only its own run of boxes, read from its glued shapes too. Made-up text only.
describe('a code takes only its own run of tick boxes (#1278)', () => {
  const choice = (text: string, code = '26600') => {
    const found = secondChoices(secondReading([{ pageNumber: 1, text }]), 1, code).get(code);
    return found === undefined ? undefined : { offered: [...found.offered].sort(), ticked: [...found.ticked].sort(), unclear: found.unclear, refused: found.refused };
  };
  const clear = (ticked: string[]) => ({ offered: ['No', 'Yes'], ticked, unclear: false, refused: false });

  it('reads glued boxes and answers as apart ones', () => {
    assert.deepEqual(choice('Was a fee charged? 26600 1☑Yes 2☐No'), clear(['Yes']));
    assert.deepEqual(choice('Was a fee charged? 26600 1 ☐Yes 2 ☒No'), clear(['No']));
    assert.deepEqual(choice('| 26600 | Was a fee charged? | 1 ☑ Yes  2 ☐ No |'), clear(['Yes']));
  });

  it('refuses a second run of boxes after the code, or the same answer twice', () => {
    assert.equal(choice('Foreign property 26600 1 ☐ Yes 2 ☐ No Another question ☐ Yes ☑ No')?.refused, true);
    assert.equal(choice('Foreign property 26600 1 ☐ Yes 2 ☐ No | Another question | ☑ Yes | ☐ No')?.refused, true);
    assert.equal(choice('Foreign property 26600 1 ☑ Yes 2 ☐ No ☐ Yes')?.refused, true);
    // control: a run before the code is an uncoded question's, never the code's
    assert.deepEqual(choice('Another question ☑ Yes ☐ No Foreign property 26600 1 ☐ Yes 2 ☑ No'), clear(['No']));
  });

  // #1278 re-review S1: the words between the code and its run are kept for the page words to own, and
  // the code's answers printed unboxed before a run make the run another question's
  it('keeps the words between the code and its run, and refuses a run after the code’s own unboxed answers', () => {
    const between = (text: string) => [...(secondChoices(secondReading([{ pageNumber: 1, text }]), 1, '26600').get('26600')?.between ?? [])];
    assert.deepEqual(between('Foreign property 26600 Another question ☐ Yes ☑ No'), ['another', 'question']);
    assert.deepEqual(between('| 26600 | Was a fee charged? | 1 ☑ Yes  2 ☐ No |'), ['was', 'a', 'fee', 'charged']);
    assert.deepEqual(between('Foreign property 26600 1 ☐ Yes 2 ☑ No'), []);
    assert.equal(choice('Foreign property 26600 1 Yes 2 No Are you a resident ☐ Yes ☑ No')?.refused, true);
    // control: the words alone refuse nothing
    assert.equal(choice('Foreign property 26600 Another question ☐ Yes ☑ No')?.refused, false);
  });

  it('a dark box is unclear, never ticked', () => {
    assert.deepEqual(choice('Foreign property 26600 1 ■ Yes 2 ☐ No'), { offered: ['No', 'Yes'], ticked: [], unclear: true, refused: false });
  });

  it('reads the boxes of an off-list code it is asked for', () => {
    assert.deepEqual(choice('Did you sell a unit? 99999 ☐ Yes ☒ No', '99999'), clear(['No']));
    assert.equal(choice('Did you sell a unit? 99999 ☐ Yes ☒ No', '99998'), undefined);
  });
});

// #1278 review nit: markdown bold is a space, so it never glues two words; nothing before a closing mark
describe('the OCR’s bold marks part words, never glue them (#1278)', () => {
  const amounts = (text: string) => secondAmounts(secondReading([{ pageNumber: 1, text }]), 1).map((one) => [one.code, one.amount]);
  it('reads an amount bolded against the code', () => {
    assert.deepEqual(amounts('Some label 26600**1,234.56**'), [['26600', '1234.56']]);
    assert.deepEqual(amounts('Some label 26600 (**1,234.56**)'), amounts('Some label 26600 (1,234.56)'));
  });
});

// #1278 review B1: a page code ends the code before it only when the page words print it apart: on other
// lines (or starting one the code before is not on), and never in the code before's answer place. Made-up
// prints: a line is 0.02 of the page, the answer place reaches the line on either side
describe('a page code ends the digits of the code before it only when printed apart from it (#1278 B1)', () => {
  const listed = (text: string, printed: [string, CodePrint[]][]) =>
    [...secondListedDigits(secondReading([{ pageNumber: 1, text }], new Map([[1, new Map(printed)]])), 1)];
  const CODE = printAt(3, true, 0.05);
  it('keeps five digits the page words print on the code’s own line as digits after the code', () => {
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [CODE]], ['55555', [printAt(3, false, 0.3)]]]), ['26600']);
    // a line both share says nothing, even where the five digits start it
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [printAt(3, false, 0.3)]], ['55555', [printAt(3, true, 0.05)]]]), ['26600']);
  });
  it('ends the digits at a code printed in a code column on another line', () => {
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [CODE]], ['55555', [printAt(10, false, 0.05)]]]), []);
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [CODE]], ['55555', [printAt(10, true, 0.05)]]]), []);
    // or starting a line of its own, printed left of the code where they share one
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [CODE]], ['55555', [printAt(3, false, 0.01), printAt(10, true, 0.05)]]]), []);
  });
  it('keeps the digits of five digits alone in the answer place on the line under the code (shape a)', () => {
    assert.deepEqual(listed('26600 Some label 55555', [['26600', [CODE]], ['55555', [printAt(4, true, 0.6)]]]), ['26600']);
    assert.deepEqual(listed('| 26600 | Some label | 55555 |', [['26600', [CODE]], ['55555', [printAt(4, true, 0.6)]]]), ['26600']);
    // control: the same print far below is another line's code
    assert.deepEqual(listed('26600 Some label 55555', [['26600', [CODE]], ['55555', [printAt(20, true, 0.6)]]]), []);
  });
  it('keeps the digits where they are printed on the code’s line too, whatever line they start elsewhere (shape b)', () => {
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [CODE]], ['55555', [printAt(3, false, 0.3), printAt(10, true, 0.05)]]]), ['26600']);
  });
  it('where the code before is not in the page words, only a print that starts a line ends its digits', () => {
    assert.deepEqual(listed('26600 55555 Some label', [['55555', [printAt(10, false, 0.3)]]]), ['26600']);
    assert.deepEqual(listed('26600 55555 Some label', [['55555', [printAt(10, true, 0.05)]]]), []);
  });
  it('past the row number that closes the code’s answer place, a code ends the digits', () => {
    const closed: CodePrint = { ...CODE, place: { ...CODE.place, x1: 0.5 } };
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [closed]], ['55555', [printAt(4, true, 0.7)]]]), []);
    assert.deepEqual(listed('26600 55555 Some label', [['26600', [closed]], ['55555', [printAt(4, true, 0.3)]]]), ['26600']);
  });
});
