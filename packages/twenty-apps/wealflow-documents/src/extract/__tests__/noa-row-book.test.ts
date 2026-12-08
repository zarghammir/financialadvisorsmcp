import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type CheckedFact, checkFacts, slug } from '../check-facts.ts';
import NOA_BOOK_FILE from '../codes/noa-rows.json' with { type: 'json' };
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES, t1LineSlug } from '../line-codes.ts';
import {
  LETTERED_ROW_HOLD,
  MISSING_LINE_HOLD,
  missingLines,
  NOA_BOOK_ROWS,
  NOA_ROW_BOOK,
  noaBookLabels,
  noaLineOutcomes,
  UNCONFIRMED_ROW_HOLD,
} from '../noa-rows.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { noticeRow, SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';

// #833, the team’s NOA row book (11-13, a draft under ChatGPT's check): the codes a notice always
// prints, and the labels of its rows with no code. Its RRSP lettered rows and FHSA labels are
// unconfirmed, so a row under them is held until a real notice shows them (PM, 11-13).

const NOA = SCHEMA_PACK.NOA;
const WORDS = documentWords(SYNTHETIC_NOA_PAGES) as DocumentWords;
const ALWAYS = ['15000', '23600', '26000', '35000', '42000', '42800', '43500', '48200', '61500'];
const PRINTED = ['15000', '23600', '26000', '43500', '48200'];
const NOT_ON_SYNTHETIC = ['35000', '42000', '42800', '61500'];

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const holds = (facts: readonly CheckedFact[]) =>
  facts.filter((fact) => fact.holdReason !== null && /^noa\.(row|line)_/.test(fact.fieldName)).map((fact) => [fact.fieldName, fact.holdReason]);

const withPage3 = (lines: string[][]): DocumentWords => {
  const page3: PageWordsFile = {
    pageNumber: 3,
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
  };
  return documentWords([...SYNTHETIC_NOA_PAGES, page3]) as DocumentWords;
};

describe('the NOA row book is the team’s file, as data', () => {
  it('holds the book’s 53 rows byte for byte', () => {
    assert.equal(NOA_BOOK_ROWS.length, 53);
    assert.equal(createHash('sha256').update(NOA_BOOK_FILE.csv, 'utf8').digest('hex'), NOA_BOOK_FILE.sha256);
  });

  it('keeps every T1 code as a row code (any line can show on a notice) and adds the book’s own', () => {
    for (const code of T1_CODES) assert.equal(NOA_ROW_BOOK.codes.has(code), true, code);
    for (const row of NOA_BOOK_ROWS.filter((one) => /^summary\.[0-9]{5}$/.test(one.row_id))) {
      assert.equal(NOA_ROW_BOOK.codes.has(row.row_id.slice('summary.'.length)), true, row.row_id);
    }
  });

  it('knows the nine codes every notice prints', () => {
    assert.deepEqual([...NOA_ROW_BOOK.alwaysPrinted].sort(), ALWAYS);
  });

  // PM, 11-13, (a): one name a code, the T1's, whatever the notice's own label says
  it('names a code as the T1 does', () => {
    for (const code of [...ALWAYS, '43700']) assert.equal(NOA_ROW_BOOK.name(code), t1LineSlug(code), code);
  });

  it('never makes the book’s SIN row, or any of the notice’s own fields, a row label', () => {
    assert.equal(
      NOA_BOOK_ROWS.some((row) => row.row_id === 'notice.sin_last4'),
      true,
    );
    for (const label of noaBookLabels().keys()) assert.equal(/(^|_)(sin|social|insurance|tax_year|address)(_|$)/.test(label), false, label);
  });

  it('marks the FHSA labels and the RRSP rows its notes call unconfirmed, and only those', () => {
    const unconfirmed = [...noaBookLabels()].filter(([, confirmed]) => !confirmed).map(([label]) => label);
    assert.equal(unconfirmed.includes('fhsa_participation_room_for'), true);
    // #971: the statement's rows seen on a real notice are confirmed, whatever the book's note says
    assert.equal(unconfirmed.includes('pension_adjustment_pa'), false);
    assert.equal(NOA_ROW_BOOK.label('pension_adjustment_pa'), true);
    assert.equal(NOA_ROW_BOOK.label('previous_account_balance'), true);
    assert.equal(NOA_ROW_BOOK.label('balance_from_this_assessment'), true);
    assert.equal(NOA_ROW_BOOK.label('rrsp_deduction_limit_for'), true);
    assert.equal(NOA_ROW_BOOK.label('account_balance'), undefined);
  });

  // #1026 (PM): off the book, so still held when the rules read them, but each names its row exactly
  it('names the five standard notice wordings off the book by their exact words, and nothing near them', () => {
    for (const label of ['account_balance', 'refund_from_this_assessment', 'balance_from_previous_assessment', 'unused_rrsp_contributions', 'available_contribution_room']) {
      assert.equal(NOA_ROW_BOOK.printedName?.(label), true, label);
      assert.equal(NOA_ROW_BOOK.label(label), undefined, label);
    }
    for (const label of ['green_account_balance', 'account', 'account_balance_may']) assert.equal(NOA_ROW_BOOK.printedName?.(label), false, label);
  });

  it('turns a book label into the same name a printed row gets', () => {
    const words = withPage3([['Balance', 'from', 'this', 'assessment', '904.11']]);
    const printed = words.words.filter((word) => word.pageNumber === 3).slice(0, 4);
    assert.equal(NOA_ROW_BOOK.label(slug(printed)), true);
  });
});

describe('a code every notice prints but the file doesn’t show is held', () => {
  it('holds, empty, each always-printed code the synthetic notice doesn’t print', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    const notes = missingLines(WORDS, { read: checked.facts, book: NOA_ROW_BOOK, prefix: 'noa' });
    assert.deepEqual(
      notes.map(({ fieldName, extractedValue, holdReason, pageNumber }) => [fieldName, extractedValue, holdReason, pageNumber]),
      NOT_ON_SYNTHETIC.map((code) => [`noa.line_${code}_${t1LineSlug(code)}`, '', MISSING_LINE_HOLD, 1]),
    );
    const outcomes = noaLineOutcomes(WORDS, { read: [...checked.facts, ...notes], book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.read, outcomes.held], [PRINTED, NOT_ON_SYNTHETIC]);
    assert.equal(outcomes.notPrinted, NOA_ROW_BOOK.codes.size - ALWAYS.length);
  });

  it('counts the missing codes held even before their notes are added', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }).held, NOT_ON_SYNTHETIC);
  });

  it('NEGATIVE: holds nothing for an always-printed code printed blank, or one read', () => {
    const words = withPage3([
      ['Net', 'federal', 'tax', '42000'],
      ['Total', 'federal', 'non-refundable', 'tax', 'credits', '35000', '2,350.00'],
      ['Net', 'provincial', 'tax', '42800', '1,700.00'],
      ['Total', 'provincial', 'non-refundable', 'tax', 'credits', '61500', '1,100.00'],
    ]);
    // page 3's words follow page 2's last (w72): line 2's code and amount are w82 and w83
    const lines = [
      ...SYNTHETIC_NOA_ANSWER.lines,
      noticeRow({ line_code: cell('35000', ['w82']), amount: cell('2,350.00', ['w83']) }),
      noticeRow({ line_code: cell('42800', ['w87']), amount: cell('1,700.00', ['w88']) }),
      noticeRow({ line_code: cell('61500', ['w94']), amount: cell('1,100.00', ['w95']) }),
    ];
    const checked = checkFacts({ ...SYNTHETIC_NOA_ANSWER, lines }, NOA, words);
    assert.deepEqual(missingLines(words, { read: checked.facts, book: NOA_ROW_BOOK, prefix: 'noa' }), []);
    const outcomes = noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });
    assert.deepEqual([outcomes.blank, outcomes.held], [['42000'], []]);
  });

  it('NEGATIVE: holds nothing for an always-printed code the answer read where the rules see no printed code', () => {
    // "Line 35000" reads as prose to the rules (no printed row), but the answer read its row
    const words = withPage3([['Line', '35000', 'Total', 'federal', 'non-refundable', 'tax', 'credits', '2,350.00']]);
    const lines = [...SYNTHETIC_NOA_ANSWER.lines, noticeRow({ line_code: cell('35000', ['w74']), amount: cell('2,350.00', ['w80']) })];
    const checked = checkFacts({ ...SYNTHETIC_NOA_ANSWER, lines }, NOA, words);
    const notes = missingLines(words, { read: checked.facts, book: NOA_ROW_BOOK, prefix: 'noa' });
    assert.deepEqual(
      notes.map((note) => note.fieldName),
      ['42000', '42800', '61500'].map((code) => `noa.line_${code}_${t1LineSlug(code)}`),
    );
    assert.equal(noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK }).read.includes('35000'), true);
  });
});

describe('a row with no code is checked against the book’s labels', () => {
  // ruling A: the confirmed limit row, one year and one amount, is kept
  it('holds the RRSP statement’s lettered rows whose label isn’t confirmed on a real notice yet', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(holds(checked.facts), [
      ['noa.row_unused_rrsp_contributions', LETTERED_ROW_HOLD],
      ['noa.row_available_contribution_room', LETTERED_ROW_HOLD],
    ]);
  });

  it('NEGATIVE: the same rows printed with no letter are kept', () => {
    const lines = SYNTHETIC_NOA_ANSWER.lines.map((row) => ({ ...row, item: cell('', []) }));
    const checked = checkFacts({ ...SYNTHETIC_NOA_ANSWER, lines }, NOA, WORDS);
    // a notice's whole dollars hold nothing (#841)
    assert.deepEqual(holds(checked.facts), []);
  });

  // CR-2's C15 on #836: a letter beside a coded row says nothing about it; the book names the code
  it('NEGATIVE: keeps a coded row the answer gave a letter', () => {
    const lines = SYNTHETIC_NOA_ANSWER.lines.map((row) => (row.line_code.raw_text === '15000' ? { ...row, item: cell('A', []) } : row));
    const checked = checkFacts({ ...SYNTHETIC_NOA_ANSWER, lines }, NOA, WORDS);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.line_15000_total_income')?.holdReason, null);
  });

  it('holds a row under an FHSA label: its printed label isn’t confirmed yet', () => {
    const words = withPage3([['FHSA', 'participation', 'room', 'for', '2025', '8,000.00']]);
    const fhsa = noticeRow({ description: cell('FHSA participation room for 2025', ['w73', 'w74', 'w75', 'w76', 'w77']), amount: cell('8,000.00', ['w78']) });
    const checked = checkFacts({ ...SYNTHETIC_NOA_ANSWER, lines: [fhsa] }, NOA, words);
    assert.deepEqual(holds(checked.facts).filter(([fieldName]) => fieldName === 'noa.row_fhsa_participation_room_for'), [
      ['noa.row_fhsa_participation_room_for', UNCONFIRMED_ROW_HOLD],
    ]);
  });

  // PM, 11-13: counted, not held, until the real notice shows its labels
  it('counts the rows whose label the book doesn’t know, and holds none of them for it', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    // the book knows "RRSP deduction limit for [year]" only; the other five labels are the synthetic notice's own
    assert.equal(noaLineOutcomes(WORDS, { read: checked.facts, book: NOA_ROW_BOOK }).rowsOffBook, 5);
    assert.equal(checked.facts.find((fact) => fact.fieldName === 'noa.row_account_balance')?.holdReason, null);
  });
});
