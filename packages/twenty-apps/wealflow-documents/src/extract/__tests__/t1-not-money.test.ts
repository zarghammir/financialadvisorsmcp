import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { countPrintedAmounts } from '../printed-amounts.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { T1_BOOK, T1_NOT_MONEY, t1NotMoneyLines } from '../t1-line-book.ts';
import { LINE_SIN_HOLD, NOT_MONEY_HOLDS, PLAIN_DIGITS, T1_ROW_HOLDS, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';
import { NOT_ON_LIST } from '../t2-rows.ts';

// #890: line 48900 holds the EFILE number, a code, and was stored as dollars and
// cents. A line the book says holds no money is never stored as an amount. The page here is the
// shape L2 measured (counts and shapes only): a return's last page, as tax software prints it.
// Every word and number is made up.

const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
const ROW_X = 0.925;
type Put = [text: string, x: number];

const rightAt = (text: string, right = AMOUNT_RIGHT): Put => [text, right - CH * [...text].length];
const row = (number: number): Put => [String(number), ROW_X];
const label: Put[] = [['Some', 0.05], ['words', 0.1]];
const code = (text: string, x = CODE_X): Put => [text, x];
const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((line, at) =>
    line.map(([text, x]) => ({ text, line: `p${pageNumber}-l${at}`, boxX: x, boxY: 0.03 * (at + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null })),
  ),
});
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
const footer = (form: string): Put[] => words(`${form} E (24) Page 8 of 8`);
// two comma amounts with glued cents: the print's own proof that it glues them, so five plain
// digits against the row number read as dollars and cents by their place
const PROOF: Put[][] = [
  [...label, code('10100'), rightAt('61,30000'), row(1)],
  [...label, code('10400'), rightAt('2,45017'), row(2)],
];
const PROOF_FACTS = [
  ['t1.line_10100_employment_income', '61300.00', null],
  ['t1.line_10400_other_employment_income', '2450.17', null],
];
// against the row number, where the print puts an amount
const AT_AMOUNT = ROW_X - 2 * CH;
const returnPage = (...rows: Put[][]): Put[][] => [words('Protected B when completed'), ...PROOF, ...rows, footer('5010-R')];
const second = (pageNumber: number, lines: string[]) => ({ pageNumber, text: lines.join('\n') });
const PROOF_TEXT = ['Some words 10100 61,300.00 1', 'Some words 10400 2,450.17 2'];
const factsOf = (document: DocumentWords, seconds: ReturnType<typeof second>[] = []) =>
  t1RowFacts(document, { second: seconds }).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]);
const EFILE = 't1.line_48900_efile_number_if_applicable';

describe('the lines of the T1 that hold no money, as the book marks them (#890)', () => {
  it('names nine lines, each with the audit’s quote, and never guesses one the audit could not settle', () => {
    assert.deepEqual(
      [...T1_NOT_MONEY].map(([lineCode, { value }]) => [lineCode, value]),
      [
        ['17100', 'unverified'],
        ['17200', 'unverified'],
        ['17700', 'yes-no'],
        ['26600', 'yes-no'],
        ['30499', 'count'],
        ['48700', 'unverified'],
        ['48800', 'unverified'],
        ['48900', 'code'],
        ['49000', 'choice'],
      ],
    );
    for (const lineCode of T1_NOT_MONEY.keys()) assert.ok(T1_BOOK.has(lineCode), lineCode);
    // the form asks for five digits on 48900, and no other line has a shape to be kept by
    assert.deepEqual([...T1_NOT_MONEY].filter(([, line]) => line.shape !== undefined).map(([lineCode]) => lineCode), ['48900']);
    assert.ok(T1_NOT_MONEY.get('48900')?.shape?.test('12345'));
    for (const not of ['1234', '123456', 'A1B', 'A1B 12345', '12 345']) assert.equal(T1_NOT_MONEY.get('48900')?.shape?.test(not), false, not);
    // money lines are not in it: a total, an entered amount, an info-only amount, the amount enclosed
    for (const money of ['15000', '10100', '12599', '48600', '30500']) assert.equal(T1_NOT_MONEY.has(money), false, money);
    // a row not marked VERIFIED is unverified whatever kind it claims; so is a kind the code doesn't know
    const made = t1NotMoneyLines('code,value,shape,status,evidence\n11111,code,[0-9]{5},UNVERIFIED,x\n22222,amount,,VERIFIED,x\n33333,count,,VERIFIED,x\n');
    assert.deepEqual([...made].map(([lineCode, { value }]) => [lineCode, value]), [['11111', 'unverified'], ['22222', 'unverified'], ['33333', 'count']]);
  });
});

describe('a T1 line that holds no money is never stored as an amount (#890)', () => {
  it('stores the EFILE line’s printed words as text, held, where the rules read dollars and cents', () => {
    // L2's shape: after the number, one token of letters and digits, then five plain digits
    const document = documentOf(returnPage([...label, code('48900'), ['A1B', 0.8], rightAt('12345', AT_AMOUNT), row(3)]));
    assert.deepEqual(factsOf(document), [...PROOF_FACTS, [EFILE, 'A1B 12345', NOT_MONEY_HOLDS.code]]);
    // the real exposure: a second reading that shows the same five digits kept it as money, unheld
    const agreeing = [second(1, [...PROOF_TEXT, 'Some words 48900 A1B 123.45 3'])];
    assert.deepEqual(factsOf(document, agreeing), [...PROOF_FACTS, [EFILE, 'A1B 12345', NOT_MONEY_HOLDS.code]]);
    // the fact sits on the printed words, not on the number of the line
    const fact = t1RowFacts(document).facts.find((one) => one.fieldName === EFILE);
    assert.ok(fact !== undefined && Math.abs(fact.boxX - 0.8) < 1e-9 && Math.abs(fact.boxX + fact.boxWidth - AT_AMOUNT) < 1e-9);
    assert.deepEqual(t1LineOutcomes(document).held, ['48900']);
    assert.equal(t1LineOutcomes(document).read.includes('48900'), false);
  });

  it('keeps the code only when the page prints the five digits the form asks for, alone, with no doubt', () => {
    const alone = documentOf(returnPage([...label, code('48900'), rightAt('12345', AT_AMOUNT), row(3)]));
    assert.deepEqual(factsOf(alone), [...PROOF_FACTS, [EFILE, '12345', null]]);
    assert.ok(t1LineOutcomes(alone).read.includes('48900'));
    // a second reading that agrees keeps it; one that doesn't show it holds it
    assert.deepEqual(factsOf(alone, [second(1, [...PROOF_TEXT, 'Some words 48900 12345 3'])])[2], [EFILE, '12345', null]);
    assert.deepEqual(factsOf(alone, [second(1, PROOF_TEXT)])[2], [EFILE, '12345', NOT_MONEY_HOLDS.code]);
    // the second reading agreeing on dollars and cents is no agreement on a code
    assert.deepEqual(factsOf(alone, [second(1, [...PROOF_TEXT, 'Some words 48900 123.45 3'])])[2], [EFILE, '12345', NOT_MONEY_HOLDS.code]);
    // away from the amount's place the money rules read nothing: still the code, as text
    const elsewhere = documentOf(returnPage([...label, code('48900'), ['12345', 0.8]]));
    assert.deepEqual(factsOf(elsewhere)[2], [EFILE, '12345', null]);
    // there too, never clean on one source: a second reading of the page must show it on the line
    assert.deepEqual(factsOf(elsewhere, [second(1, [...PROOF_TEXT, 'Some words 48900 12345'])])[2], [EFILE, '12345', null]);
    for (const other of [PROOF_TEXT, [...PROOF_TEXT, 'Some words 48900 12845'], [...PROOF_TEXT, 'Some words 48900', '12345']]) {
      assert.deepEqual(factsOf(elsewhere, [second(1, other)])[2], [EFILE, '12345', NOT_MONEY_HOLDS.code]);
      assert.deepEqual(t1LineOutcomes(elsewhere, { second: [second(1, other)] }).held, ['48900']);
    }
    // any other print is held with its words shown: letters, four or six digits, two tokens, a word after
    for (const printed of [['A1B2C'], ['1234'], ['123456'], ['12345', 'Yes'], ['No.', '12345']]) {
      const document = documentOf(returnPage([...label, code('48900'), ...printed.map((text, at): Put => [text, 0.8 + at * 0.05])]));
      assert.deepEqual(factsOf(document)[2], [EFILE, printed.join(' '), NOT_MONEY_HOLDS.code], printed.join(' '));
      assert.ok(t1LineOutcomes(document).held.includes('48900'), printed.join(' '));
    }
    // the code is shown whole: a last digit that could be the next row number is never cut off
    const total: Put[] = [...label, code('15000'), rightAt('63,75017'), row(3)];
    for (const [printed, hold] of [['12344', null], ['1234', NOT_MONEY_HOLDS.code], ['123454', NOT_MONEY_HOLDS.code]] as const) {
      const document = documentOf(returnPage(total, [...label, code('48900'), [printed, 0.8]]));
      assert.deepEqual(factsOf(document).find(([name]) => name === EFILE), [EFILE, printed, hold], printed);
    }
    // a second reading that doesn't show the line holds it, and the line's outcome says so too
    assert.deepEqual(t1LineOutcomes(alone, { second: [second(1, PROOF_TEXT)] }).held, ['48900']);
    // a known gap, as before this change: five digits and two more read as a dollars box and a
    // cents box, so the line's number is not seen as one. Nothing is stored, and never money
    const boxes = documentOf(returnPage([...label, code('48900'), ['12', 0.8], ['345', 0.85]]));
    assert.deepEqual(factsOf(boxes), PROOF_FACTS);
    // up to the next line number, never past it
    const next = documentOf(returnPage([...label, code('48900', 0.3), ['12345', 0.36], code('15000'), rightAt('63,75017'), row(3)]));
    assert.deepEqual(factsOf(next).slice(2), [['t1.line_15000_total_income', '63750.17', null], [EFILE, '12345', null]]);
  });

  it('stores nothing for the line printed empty, or named in a sentence', () => {
    const empty = documentOf(returnPage([...label, code('48900'), row(3)]));
    assert.deepEqual(factsOf(empty), PROOF_FACTS);
    assert.ok(t1LineOutcomes(empty).blank.includes('48900'));
    const sentence: Put[] = [...words('See line'), ['48900', 0.2], ['12345', 0.3]];
    assert.deepEqual(factsOf(documentOf(returnPage(sentence))), PROOF_FACTS);
    // the sentence's words are never the line's own, where the page prints the line too
    assert.deepEqual(factsOf(documentOf(returnPage(sentence, [...label, code('48900'), row(3)]))), PROOF_FACTS);
    // a row number the page's run of them doesn't prove is still no code: it starts where they do
    assert.deepEqual(factsOf(documentOf(returnPage([...label, code('48900'), row(7)]))), PROOF_FACTS);
    assert.deepEqual(factsOf(documentOf(returnPage([...label, code('48900'), ['5', 0.8]])))[2], [EFILE, '5', NOT_MONEY_HOLDS.code]);
  });

  it('drops and counts the line when its printed words show a SIN', () => {
    const found = t1RowFacts(documentOf(returnPage([...label, code('48900'), [SAMPLE_SIN, 0.8]])));
    // #937: the line is not left with nothing. One held row, no value, none of the digits
    assert.deepEqual(found.facts.filter((fact) => fact.fieldName.includes('48900')).map((fact) => [fact.extractedValue, fact.holdReason]), [['', LINE_SIN_HOLD]]);
    assert.equal(JSON.stringify(found.facts).includes(SAMPLE_SIN), false);
    assert.equal(found.sinShown, 1);
  });

  it('holds a choice, a yes or no, a count and an unexplained box where the rules read an amount', () => {
    const at = (lineCode: string, printed: string) => factsOf(documentOf(returnPage([...label, code(lineCode), rightAt(printed), row(3)]))).slice(2);
    assert.deepEqual(at('49000', '1.00'), [['t1.line_49000', '1.00', NOT_MONEY_HOLDS.choice]]);
    assert.deepEqual(at('26600', '250.00').map(([, value, hold]) => [value, hold]), [['250.00', NOT_MONEY_HOLDS['yes-no']]]);
    assert.deepEqual(at('17700', '1.00').map(([, value, hold]) => [value, hold]), [['1.00', NOT_MONEY_HOLDS['yes-no']]]);
    assert.deepEqual(at('30499', '2,61600').map(([, value, hold]) => [value, hold]), [['2,61600', NOT_MONEY_HOLDS.count]]);
    // a box off the CRA's list keeps that reason too
    // (in a print with a decimal mark: one that glues its cents takes five digits off the list
    // for an amount, never a line)
    for (const box of ['17100', '17200', '48700', '48800']) {
      assert.equal(T1_CODES.has(box), false, box);
      const plain = documentOf([words('Protected B when completed'), [...label, code(box), rightAt('250.00')], footer('5010-R')]);
      assert.deepEqual(factsOf(plain), [[`t1.line_${box}`, '250.00', `${NOT_MONEY_HOLDS.unverified} ${T1_ROW_HOLDS[NOT_ON_LIST]}`]], box);
      assert.deepEqual(factsOf(documentOf(returnPage([...label, code(box), rightAt('250.00'), row(3)]))).filter(([name]) => String(name).includes(box)), [], box);
    }
    // the value is the page's words, not an amount worked out from them
    assert.equal(at('30499', '2,61600')[0][1] === '2616.00', false);
  });

  it('holds the line on a page beside the return too, as text', () => {
    const worksheet: Put[][] = [words('Preparer worksheet'), [...label, code('48900'), rightAt('543.21')], words('Preparer worksheet Page 1 of 1')];
    const document = documentOf(returnPage([...label, code('48900'), row(3)]), worksheet);
    const stored = factsOf(document).slice(2);
    assert.equal(stored.some(([, value]) => value === '543.21' || value === ''), true);
    for (const [name, , hold] of stored) assert.ok(String(name).startsWith(EFILE) && hold !== null, String(name));
    assert.ok(stored.some(([name, value, hold]) => String(name).includes('.on_') && value === '543.21' && String(hold).includes(NOT_MONEY_HOLDS.code)));
  });

  it('shows the return’s own code where another page prints an amount for the line', () => {
    const worksheet: Put[][] = [words('Preparer worksheet'), [...label, code('48900'), rightAt('543.21')], words('Preparer worksheet Page 1 of 1')];
    const stored = factsOf(documentOf(returnPage([...label, code('48900'), ['A1B2C', 0.8]]), worksheet)).slice(2);
    assert.ok(stored.some(([name, value, hold]) => name === EFILE && value === 'A1B2C' && String(hold).startsWith(NOT_MONEY_HOLDS.code)), JSON.stringify(stored));
    for (const [, , hold] of stored) assert.ok(hold !== null);
  });

  it('moves no money line: the same facts with the lines that hold no money on the page or off it', () => {
    const money: Put[][] = [
      [...label, code('15000'), rightAt('63,75017'), row(3)],
      [...label, code('12599'), rightAt('1,20000'), row(4)],
      [...label, code('30500'), rightAt('5,23200'), row(5)],
      [...label, code('48400'), rightAt('31258', AT_AMOUNT), row(6)],
    ];
    const notMoney: Put[][] = [
      [...label, code('48900'), ['A1B', 0.8], rightAt('12345', AT_AMOUNT), row(7)],
      [...label, code('49000'), rightAt('1.00'), row(8)],
      [...label, code('30499'), rightAt('2.00'), row(9)],
    ];
    const isMoney = ([name]: (string | null)[]) => !/line_(48900|49000|30499)/.test(String(name));
    const without = factsOf(documentOf(returnPage(...money)));
    const withThem = factsOf(documentOf(returnPage(...money, ...notMoney)));
    assert.equal(without.length, 6);
    assert.deepEqual(withThem.filter(isMoney), without);
    assert.equal(withThem.filter((fact) => !isMoney(fact)).length, 3);
    // plain digits read by their place are still an amount on a money line
    assert.deepEqual(without[5], ['t1.line_48400_refund', '312.58', T1_ROW_HOLDS[PLAIN_DIGITS]]);
  });

  it('counts the printed digits of a text line once, for the person to check, and misses none', () => {
    const document = documentOf(returnPage([...label, code('48900'), ['A1B', 0.8], rightAt('12345', AT_AMOUNT), row(3)]));
    const facts = t1RowFacts(document).facts.map((fact) => ({ ...fact, valueYear: 2024 }));
    const { counts } = countPrintedAmounts(document, facts, { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
    assert.deepEqual([counts.read, counts.toCheck, counts.missed], [2, 1, 0]);
    // only a line's fact: the same words stored under another name explain no number
    const renamed = facts.map((fact) => (fact.fieldName.includes('48900') ? { ...fact, fieldName: 't1.first_name' } : fact));
    const other = countPrintedAmounts(document, renamed, { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true }).counts;
    assert.deepEqual([other.read, other.toCheck, other.missed], [2, 0, 1]);
  });
});
