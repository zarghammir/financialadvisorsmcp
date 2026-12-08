import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DocumentWord, type DocumentWords, documentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import type { CheckedFact } from '../check-facts.ts';
import { LINE_NOT_READ_HOLD, RETURN_EMPTY, T1_ROW_HOLDS, t1RowFacts, walkT1 } from '../t1-rows.ts';
import { NOT_ON_LIST } from '../t2-rows.ts';
import { SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';

// PM, 17 Nov (L2's control on #947): whole or held, never gone. A stray number printed beside
// an amount may stop the rules reading it; the printed place must then end as a held row, never
// as no row, and never as another value stored clean.
const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
const ROW_X = 0.925;
const WORD_STEP = 0.06;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
type Put = [text: string, x: number];
const amountAt = (printed: string, right = AMOUNT_RIGHT): Put[] => {
  const parts = printed.split(' ');
  let x = right - CH * (parts.join('').length + parts.length - 1);
  return parts.map((part) => {
    const put: Put = [part, x];
    x += CH * ([...part].length + 1);
    return put;
  });
};
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * WORD_STEP]);
const line = (code: string, printed: string, row?: number): Put[] => [
  ...words('Some words'),
  [code, CODE_X],
  ...(printed === '' ? [] : amountAt(printed)),
  ...(row === undefined ? [] : [[String(row), ROW_X] as Put]),
];
const FOOTER: Put[] = words('5010-R E (24) Page 1 of 2');
const documentOf = (...pages: Put[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x]) => ({
          text,
          line: `p${page + 1}-l${at}`,
          boxX: x,
          boxY: LINE_STEP * (at + 1),
          boxWidth: CH * [...text].length,
          boxHeight: LINE_HEIGHT,
          confidence: null,
        })),
      ),
      text: '',
      blocks: [],
      flags: [],
    })),
  ) as DocumentWords;
const TAX_YEAR: CheckedFact = { fieldName: 't1.tax_year', extractedValue: '2025', pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0.1, boxHeight: 0.1, confidence: 0.9, holdReason: null };
const facts = (document: DocumentWords): CheckedFact[] => t1RowFacts(document, { read: [TAX_YEAR] }).facts;

const CODES = [...T1_CODES].sort();
const UNIT = 1234.56;
const english = (n: number): string => (n * UNIT).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const french = (n: number): string => english(n).replace(/,/g, ' ').replace('.', ',');
const OFF_LIST = '99999';
const RETURN_TITLE = words('2025 Income Tax and Benefit Return');
const WORKSHEET_TITLE = words('Federal Worksheet');
const PRIOR_RIGHT = 0.62;
const THIS_RIGHT = 0.9;
const COMPARED_CODE_X = 0.3;
const compared = (code: string, prior: string, current: string): Put[] => [...words('Some words'), [code, COMPARED_CODE_X], ...amountAt(prior, PRIOR_RIGHT), ...amountAt(current, THIS_RIGHT)];
const YEARS: Put[] = [...words('Line Description'), ['2024', PRIOR_RIGHT - 4 * CH], ['2025', THIS_RIGHT - 4 * CH]];

const full = (shape: (n: number) => string, rows: boolean): DocumentWords =>
  documentOf(
    ...[0, 1].map((page) => [
      RETURN_TITLE,
      ...Array.from({ length: 40 }, (_, at) => line(CODES[page * 40 + at], at % 3 === 2 ? '' : shape(at + 1 + page * 40), rows ? at + 1 : undefined)),
      FOOTER,
    ]),
  );
// a return page, then a page that compares two years: five lines the return's twins, the rest not
const twoYear = (shape: (n: number) => string): DocumentWords =>
  documentOf(
    [RETURN_TITLE, ...Array.from({ length: 10 }, (_, at) => line(CODES[at], shape(at + 1), at + 1)), FOOTER],
    [words('Two-year comparison'), YEARS, ...Array.from({ length: 20 }, (_, at) => compared(CODES[at], shape(at + 3), shape(at < 5 ? at + 1 : at + 7)))],
  );
// the return prints five lines filled and five empty; a worksheet prints all ten, and a number on no list
const withWorksheet = (shape: (n: number) => string): DocumentWords =>
  documentOf(
    [RETURN_TITLE, ...Array.from({ length: 10 }, (_, at) => line(CODES[at], at < 5 ? shape(at + 1) : '', at + 1)), FOOTER],
    [WORKSHEET_TITLE, ...Array.from({ length: 10 }, (_, at) => line(CODES[at], shape(at + 1))), line(OFF_LIST, shape(3))],
  );
// no return page: one line printed twice on the page
const worksheetOnly = (shape: (n: number) => string): DocumentWords =>
  documentOf([WORKSHEET_TITLE, ...Array.from({ length: 10 }, (_, at) => line(CODES[at], shape(at + 1))), line(CODES[2], shape(3)), line(OFF_LIST, shape(3))]);

const DOCUMENTS: Array<[label: string, document: DocumentWords]> = [
  ['the fixture return', documentWords(SYNTHETIC_T1_PAGES) as DocumentWords],
  ['english, row numbers', full(english, true)],
  ['english, bare', full(english, false)],
  ['french, row numbers', full(french, true)],
  ['french, bare', full(french, false)],
  ['two years, english', twoYear(english)],
  ['two years, french', twoYear(french)],
  ['return and worksheet, english', withWorksheet(english)],
  ['return and worksheet, french', withWorksheet(french)],
  ['worksheet only, english', worksheetOnly(english)],
  ['worksheet only, french', worksheetOnly(french)],
];

type Tally = { tried: number; clean: number; held: number; gone: string[]; other: string[] };
// one stray number at a time, `gap` characters left or right of each amount stored clean
const control = (document: DocumentWords, side: 'left' | 'right', gap: number, piece: string): Tally => {
  const tally: Tally = { tried: 0, clean: 0, held: 0, gone: [], other: [] };
  const base = facts(document);
  const done = new Set<DocumentWord>();
  for (const row of walkT1(document, { read: [TAX_YEAR] }).rows) {
    if (row.amount === null || done.has(row.amountWords[0])) continue;
    const [first, last] = [row.amountWords[0], row.amountWords[row.amountWords.length - 1]];
    const onLine = (fact: CheckedFact): boolean => fact.pageNumber === first.pageNumber && fact.boxY <= first.boxY + 1e-9 && fact.boxY + fact.boxHeight >= first.boxY + first.boxHeight - 1e-9 && fact.boxHeight < 2 * first.boxHeight;
    const over = (fact: CheckedFact): boolean => fact.boxX <= last.boxX + last.boxWidth && first.boxX <= fact.boxX + fact.boxWidth;
    const mine = base.filter((fact) => fact.extractedValue !== '' && fact.holdReason === null && onLine(fact) && over(fact));
    if (mine.length !== 1) continue;
    done.add(first);
    const character = first.boxWidth / [...first.text].length;
    const width = character * [...piece].length;
    const boxX = side === 'left' ? first.boxX - gap * character - width : last.boxX + last.boxWidth + gap * character;
    const others = document.words.filter((word) => word.pageNumber === first.pageNumber && word.line === first.line && !row.amountWords.includes(word));
    // on top of another word, or less than two characters from one: another control. Against the
    // line's own number main's box rule reads the two as dollars and cents (ticketed, same on main)
    const clear = 2 * character;
    if (others.some((word) => word.boxX - clear < boxX + width && boxX < word.boxX + word.boxWidth + clear)) continue;
    tally.tried += 1;
    const list = [...document.words];
    list.splice(list.indexOf(side === 'left' ? first : last) + (side === 'left' ? 0 : 1), 0, { ...first, id: 'added', text: piece, boxX, boxWidth: width });
    const after = facts({ ...document, words: list, byId: new Map(list.map((word) => [word.id, word])) });
    const here = after.filter((fact) => onLine(fact) && fact.fieldName.includes(row.code) && (fact.extractedValue === '' || over(fact)));
    const name = `line ${row.code} on page ${first.pageNumber}, ${side} ${gap}`;
    if (here.some((fact) => fact.holdReason === null && fact.extractedValue === mine[0].extractedValue)) tally.clean += 1;
    else if (here.some((fact) => fact.holdReason === null && fact.extractedValue !== '')) tally.other.push(name);
    else if (here.length > 0) tally.held += 1;
    else tally.gone.push(name);
  }
  return tally;
};

const GAPS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
describe('a stray number beside a clean amount: the place ends whole or held, never gone (#946)', () => {
  for (const [side, piece] of [['left', '47'], ['left', '4.5'], ['right', '47'], ['right', '4.5']] as const) {
    it(`"${piece}" one to nine characters to the ${side} of each clean amount, on every made-up return`, () => {
      const total = { tried: 0, clean: 0, held: 0 };
      for (const [label, document] of DOCUMENTS) {
        for (const gap of GAPS) {
          const tally = control(document, side, gap, piece);
          assert.deepEqual([tally.gone, tally.other], [[], []], label);
          total.tried += tally.tried;
          total.clean += tally.clean;
          total.held += tally.held;
        }
      }
      // the control bites: it tries many places, and each ends one of the two ways
      assert.ok(total.tried > 1000, String(total.tried));
      assert.equal(total.clean + total.held, total.tried);
      if (side === 'left' || piece === '4.5') assert.ok(total.held > 100, String(total.held));
    });
  }
});

describe('a number no rule reads gets a held row at its own place (#946)', () => {
  const NOT_READ = '53,38O.00';
  const stored = (document: DocumentWords, code: string) =>
    facts(document)
      .filter((fact) => fact.fieldName.includes(code))
      .map((fact) => [fact.fieldName.includes('.on_') ? fact.fieldName.slice(fact.fieldName.indexOf('.on_')) : '', fact.extractedValue, fact.holdReason, fact.pageNumber]);
  const [FILLED, EMPTY] = [CODES[0], CODES[1]];
  const AMOUNT = english(1);

  it('on a page beside the return: held there, named by its form, and the return’s own answer stays', () => {
    const document = documentOf([RETURN_TITLE, line(FILLED, AMOUNT, 1), FOOTER], [WORKSHEET_TITLE, line(FILLED, NOT_READ)]);
    assert.deepEqual(stored(document, FILLED), [
      ['', english(1).replace(',', ''), null, 1],
      ['.on_worksheet', '', LINE_NOT_READ_HOLD, 2],
    ]);
  });

  it('beside a line the return prints empty: the return’s line is held too, never blank', () => {
    const document = documentOf([RETURN_TITLE, line(FILLED, AMOUNT, 1), line(EMPTY, '', 2), FOOTER], [WORKSHEET_TITLE, line(EMPTY, NOT_READ)]);
    assert.deepEqual(stored(document, EMPTY), [
      ['', '', T1_ROW_HOLDS[RETURN_EMPTY], 1],
      ['.on_worksheet', '', LINE_NOT_READ_HOLD, 2],
    ]);
  });

  it('on a line printed twice, one copy read: the other copy is held at its own place', () => {
    const document = documentOf([WORKSHEET_TITLE, line(FILLED, AMOUNT), line(EMPTY, AMOUNT), line(FILLED, NOT_READ)]);
    const rows = facts(document).filter((fact) => fact.fieldName.includes(FILLED));
    assert.deepEqual(rows.map((fact) => [fact.extractedValue, fact.holdReason]), [[english(1).replace(',', ''), null], ['', LINE_NOT_READ_HOLD]]);
    assert.ok(rows[1].boxY > rows[0].boxY + LINE_STEP);
  });

  it('beside a number on no list: held, and said to be on no list', () => {
    const document = documentOf([WORKSHEET_TITLE, line(FILLED, AMOUNT), line(OFF_LIST, NOT_READ)]);
    assert.deepEqual(stored(document, OFF_LIST), [['', '', `${LINE_NOT_READ_HOLD} ${T1_ROW_HOLDS[NOT_ON_LIST]}`, 1]]);
  });

  it('stores one row, not two, where the line’s number is read and nothing else is wrong', () => {
    const document = documentOf([RETURN_TITLE, line(FILLED, AMOUNT, 1), line(EMPTY, NOT_READ, 2), FOOTER]);
    assert.deepEqual(stored(document, FILLED), [['', english(1).replace(',', ''), null, 1]]);
    assert.deepEqual(stored(document, EMPTY), [['', '', LINE_NOT_READ_HOLD, 1]]);
  });
});
