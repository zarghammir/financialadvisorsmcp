import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { CENTS_MISSING_HOLD, type CheckedFact, checkFacts } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { NOA_ROW_BOOK, noaLineOutcomes, ROW_MISMATCH_HOLD, ROW_NOT_READ_HOLD, rowName } from '../noa-rows.ts';
import { countPrintedAmounts } from '../printed-amounts.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { noticeRow } from './synthetic-noa.ts';

// #841: the shapes the team’s first real notice printed (11-13, counts only), made up by hand. The
// code comes first on its line, then its label, then the amount; most amounts are whole dollars.

const NOA = SCHEMA_PACK.NOA;
const T1 = SCHEMA_PACK.T1;

type Line = string[];
const page = (pageNumber: number, lines: Line[]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((words, lineIndex) =>
    words.map((text, wordIndex) => ({
      text,
      line: `l${lineIndex + 1}`,
      boxX: 0.05 + wordIndex * 0.1,
      boxY: 0.05 + lineIndex * 0.05,
      boxWidth: 0.08,
      boxHeight: 0.03,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

// word ids run over the whole notice in page order
const NOTICE = [
  page(1, [
    ['Notice', 'of', 'assessment'], // w0-w2
    ['Tax', 'year', '2024'], // w3-w5
    ['15000', 'Total', 'income', '62,000'], // w6-w9
    ['23600', 'Net', 'income', '57,000'], // w10-w13
    ['35000', 'Total', 'federal', 'non-refundable', 'tax', '4,321'], // w14-w19
    ['credits'], // w20
    ['61500', 'Total', 'provincial', 'credits', '250'], // w21-w25
    ['42000', 'Net', 'federal', 'tax', '1.50'], // w26-w30
    ['43500', 'Total', 'payable', '11,250.40'], // w31-w34
    ['Balance', 'due', '12,345.67', 'DR'], // w35-w38
    ['26000', 'Taxable', 'income', '57,000', '00'], // w39-w43
    ['42800', 'Provincial', 'tax', '12.00', '13.00'], // w44-w48
  ]),
  page(2, [
    ['RRSP', 'deduction', 'limit', 'for', '2025', '18,500'], // w49-w54
  ]),
];
const WORDS = documentWords(NOTICE) as DocumentWords;

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const field = (rawText: string, wordIds: string[]) => ({ ...cell(rawText, wordIds), confidence: 0.95 });
const coded = (code: string, codeId: string, raw: string, amountIds: string[]) =>
  noticeRow({ line_code: cell(code, [codeId]), amount: cell(raw, amountIds) });
const BALANCE_DUE = (raw: string, amountIds: string[]) =>
  noticeRow({ description: cell('Balance due', ['w35', 'w36']), amount: cell(raw, amountIds), cr_dr: cell('DR', ['w38']) });

const answer = (lines: ReturnType<typeof noticeRow>[], singles: Record<string, ReturnType<typeof field>> = {}) => ({
  kind: field('Notice of assessment', ['w0', 'w1', 'w2']),
  tax_year: field('2024', ['w5']),
  ...singles,
  lines,
});
const named = (facts: readonly CheckedFact[], fieldName: string) =>
  facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
const lineName = (code: string) => `noa.${rowName(NOA_ROW_BOOK, code)}`;

describe('a coded row the answer skipped is read by the rules when its amount is clean (#841, 1)', () => {
  const checked = checkFacts(answer([coded('15000', 'w6', '62,000', ['w9'])]), NOA, WORDS);

  it('reads each skipped row with its code as its own word and one amount, last on its line', () => {
    assert.deepEqual(named(checked.facts, lineName('35000')), [['4321.00', null]]);
    assert.deepEqual(named(checked.facts, lineName('61500')), [['250.00', null]]);
    assert.deepEqual(named(checked.facts, lineName('42000')), [['1.50', null]]);
    assert.deepEqual(named(checked.facts, lineName('23600')), [['57000.00', null]]);
  });

  it('boxes the read row from its code to its amount, on its printed line', () => {
    const [fact] = checked.facts.filter((one) => one.fieldName === lineName('35000'));
    const [code, amount] = [WORDS.byId.get('w14'), WORDS.byId.get('w19')];
    assert.equal(fact.boxX, code?.boxX);
    assert.equal(fact.boxY, code?.boxY);
    assert.equal(fact.boxX + fact.boxWidth, (amount?.boxX ?? 0) + (amount?.boxWidth ?? 0));
  });

  it('counts the rows the rules read as read in the line outcomes', () => {
    const outcomes = noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK });
    for (const code of ['15000', '23600', '35000', '61500', '42000', '43500']) assert.ok(outcomes.read.includes(code), code);
  });

  it('NEGATIVE: holds, empty, a skipped row with two numbers after its code', () => {
    assert.deepEqual(named(checked.facts, lineName('42800')), [['', ROW_NOT_READ_HOLD]]);
  });

  it('NEGATIVE: holds, empty, a skipped row whose cents sit in a box of their own', () => {
    assert.deepEqual(named(checked.facts, lineName('26000')), [['', ROW_NOT_READ_HOLD]]);
  });

  it('NEGATIVE: holds, empty, a skipped row whose amount is not the last word on its line', () => {
    const words = documentWords([page(1, [['35000', '4,321', 'Total', 'federal', 'credits']])]) as DocumentWords;
    const read = checkFacts(answer([]), NOA, words);
    assert.deepEqual(named(read.facts, lineName('35000')), [['', ROW_NOT_READ_HOLD]]);
  });
});

describe('a notice prints whole dollars: the cents hold is only for cents printed and not read (#841, 2)', () => {
  it('keeps a whole-dollar row amount and a whole-dollar single field with no hold', () => {
    const checked = checkFacts(answer([coded('15000', 'w6', '62,000', ['w9'])], { total_income: field('62,000', ['w9']) }), NOA, WORDS);
    assert.deepEqual(named(checked.facts, lineName('15000')), [['62000.00', null]]);
    assert.deepEqual(named(checked.facts, 'noa.total_income'), [['62000.00', null]]);
    assert.equal(checked.singles['noa.total_income'], 'kept');
  });

  it('holds an amount whose cents are printed beside it but not cited', () => {
    const checked = checkFacts(answer([coded('26000', 'w39', '57,000', ['w42'])]), NOA, WORDS);
    assert.deepEqual(named(checked.facts, lineName('26000')), [['57000.00', CENTS_MISSING_HOLD]]);
  });

  it('NEGATIVE: a return still holds a whole-dollar amount for its cents (main’s WF-177)', () => {
    const checked = checkFacts(
      { lines: [{ line_code: '15000', code_word_ids: ['w6'], amount_raw_text: '62,000', amount_word_ids: ['w9'], confidence: 0.9 }] },
      T1,
      WORDS,
    );
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.extractedValue, fact.holdReason]),
      [['62000.00', CENTS_MISSING_HOLD]],
    );
  });
});

describe('a notice’s money check reads past a CR or DR word, a dollar sign and thousands commas (#841, 3)', () => {
  const due = (raw: string, amountIds: string[]) => named(checkFacts(answer([BALANCE_DUE(raw, amountIds)]), NOA, WORDS).facts, 'noa.row_balance_due');

  it('keeps balance due whether the answer and its words carry the DR or not', () => {
    assert.deepEqual(due('12,345.67 DR', ['w37', 'w38']), [['12345.67', null]]);
    assert.deepEqual(due('12,345.67', ['w37', 'w38']), [['12345.67', null]]);
    assert.deepEqual(due('12,345.67 DR', ['w37']), [['12345.67', null]]);
  });

  it('keeps an amount the answer wrote with a dollar sign or without its thousands comma', () => {
    assert.deepEqual(due('$12,345.67', ['w37']), [['12345.67', null]]);
    assert.deepEqual(due('12345.67', ['w37']), [['12345.67', null]]);
  });

  it('NEGATIVE: a minus the page doesn’t print still doesn’t match: the side is the CR/DR cell’s', () => {
    assert.deepEqual(due('-12,345.67', ['w37']), [['', ROW_MISMATCH_HOLD]]);
  });

  it('NEGATIVE: a comma before two digits is a decimal mark, not a thousands comma', () => {
    const checked = checkFacts(answer([coded('15000', 'w6', '620,00', ['w9'])]), NOA, WORDS);
    assert.deepEqual(named(checked.facts, lineName('15000')), [['', ROW_MISMATCH_HOLD]]);
  });

  it('NEGATIVE: one CR or DR only: the amount alone must still read as the answer', () => {
    assert.deepEqual(due('12,345.67 DR DR', ['w37', 'w38']), [['', ROW_MISMATCH_HOLD]]);
  });
});

describe('a year cited from an amount’s label doesn’t break its match (#841, 4)', () => {
  const limit = (raw: string, ids: string[]) => {
    const checked = checkFacts(answer([], { rrsp_deduction_limit: field(raw, ids) }), NOA, WORDS);
    return [named(checked.facts, 'noa.rrsp_deduction_limit'), checked.singles['noa.rrsp_deduction_limit']];
  };

  it('keeps the RRSP deduction limit cited with the year of its label, or with "for" and the year', () => {
    assert.deepEqual(limit('18,500', ['w53', 'w54']), [[['18500.00', null]], 'kept']);
    assert.deepEqual(limit('18,500', ['w52', 'w53', 'w54']), [[['18500.00', null]], 'kept']);
  });

  it('keeps it cited with its whole label and the year (L2 on the real notice)', () => {
    assert.deepEqual(limit('18,500', ['w49', 'w50', 'w51', 'w52', 'w53', 'w54']), [[['18500.00', null]], 'kept']);
  });

  // L2 on the team’s notice: the label's year can be one word with the word before it
  it('keeps it cited with the year glued to the label word before it, "for2025"', () => {
    const top = [['Notice', 'of', 'assessment'], ['Tax', 'year', '2024']];
    const words = documentWords([page(1, [...top, ['RRSP', 'deduction', 'limit', 'for2025', '18,500']])]) as DocumentWords;
    for (const ids of [['w9', 'w10'], ['w10', 'w9'], ['w6', 'w7', 'w8', 'w9', 'w10']]) {
      const checked = checkFacts(answer([], { rrsp_deduction_limit: field('18,500', ids) }), NOA, words);
      assert.deepEqual(named(checked.facts, 'noa.rrsp_deduction_limit'), [['18500.00', null]], ids.join(' '));
    }
  });

  it('NEGATIVE: a year glued to anything but letters before it still doesn’t match: "for1234", "12025", "2025x"', () => {
    for (const glued of ['for1234', '12025', '2025x']) {
      const words = documentWords([page(1, [['RRSP', 'limit', glued, '18,500']])]) as DocumentWords;
      const checked = checkFacts(answer([], { rrsp_deduction_limit: field('18,500', ['w2', 'w3']) }), NOA, words);
      assert.equal(checked.singles['noa.rrsp_deduction_limit'], 'evidenceMismatch', glued);
    }
  });

  it('keeps it cited with the glued word in capitals, "FOR2025"', () => {
    const top = [['Notice', 'of', 'assessment'], ['Tax', 'year', '2024']];
    const words = documentWords([page(1, [...top, ['RRSP', 'LIMIT', 'FOR2025', '18,500']])]) as DocumentWords;
    const checked = checkFacts(answer([], { rrsp_deduction_limit: field('18,500', ['w8', 'w9']) }), NOA, words);
    assert.deepEqual(named(checked.facts, 'noa.rrsp_deduction_limit'), [['18500.00', null]]);
  });

  it('NEGATIVE: only the first number is passed over as the year, never a second one', () => {
    const words = documentWords([page(1, [['RRSP', 'limit', '2025', '2024', '18,500']])]) as DocumentWords;
    const checked = checkFacts(answer([], { rrsp_deduction_limit: field('18,500', ['w0', 'w1', 'w2', 'w3', 'w4']) }), NOA, words);
    assert.equal(checked.singles['noa.rrsp_deduction_limit'], 'evidenceMismatch');
  });

  it('keeps a row with no code cited the same way', () => {
    const row = noticeRow({ description: cell('RRSP deduction limit for', ['w49', 'w50', 'w51', 'w52']), amount: cell('18,500', ['w53', 'w54']) });
    const checked = checkFacts(answer([row]), NOA, WORDS);
    assert.deepEqual(named(checked.facts, 'noa.row_rrsp_deduction_limit_for').map(([value]) => value), ['18500.00']);
  });

  it('NEGATIVE: the year read as the amount still doesn’t match', () => {
    assert.deepEqual(limit('2025', ['w53', 'w54']), [[], 'evidenceMismatch']);
  });

  it('NEGATIVE: a number that isn’t a year before the amount still doesn’t match', () => {
    const words = documentWords([page(1, [['RRSP', 'limit', '1234', '18,500']])]) as DocumentWords;
    const checked = checkFacts(answer([], { rrsp_deduction_limit: field('18,500', ['w2', 'w3']) }), NOA, words);
    assert.equal(checked.singles['noa.rrsp_deduction_limit'], 'evidenceMismatch');
  });
});

// #1030's general rule, on this notice's shapes: the rules read every amount it prints to a fact's
// value or a held one, or know it as no value (a code, a year): none is left unread
describe('every amount the real-shapes notice prints ends as one outcome (#1030)', () => {
  it('leaves no printed amount unread after the rules read the notice', () => {
    const checked = checkFacts({ ...NOA.ruleAnswer?.read(WORDS) }, NOA, WORDS);
    const { counts } = countPrintedAmounts(WORDS, checked.facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: NOA_ROW_BOOK.codes, ownYear: 2024, fieldPrefix: 'noa' });
    const accounted = counts.read + counts.toCheck + counts.otherYear + Object.values(counts.notValues).reduce((sum, count) => sum + count, 0);
    assert.ok(counts.printed > 0);
    assert.deepEqual([counts.printed - accounted, counts.missed, counts.scratch, counts.formText], [0, 0, 0, 0]);
  });
});
