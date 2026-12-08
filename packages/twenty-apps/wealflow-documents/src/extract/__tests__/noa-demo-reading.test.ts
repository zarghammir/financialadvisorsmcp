import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type CheckedFacts, checkFacts, SIDE_UNREAD_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { LETTERED_ROW_HOLD, missingLines, NOA_ROW_BOOK, NOA_RULE_FIELDS, noaLineOutcomes, noaRuleAnswer, ROW_NOT_READ_HOLD, ROW_OTHER_LINE_HOLD, ROW_UNREADABLE_HOLD, UNKNOWN_LABEL_HOLD } from '../noa-rows.ts';
import { REFUND_ON_BALANCE_OWING_HOLD } from '../noa-rules.ts';
import { answerSchema, SCHEMA_PACK, withoutRuleRead } from '../schema-pack.ts';

// The notice for the Monday demo (PM, 11-20): a blank box never held, the refund read by the rules,
// a lettered row of a confirmed label kept (ruling A), and every row shown by its printed words
// (ruling B). Every page here is made up by hand; no real notice is read by these tests.

const NOA = SCHEMA_PACK.NOA;

const page = (pageNumber: number, lines: string[][]): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((words, lineIndex) =>
    words.map((text, wordIndex) => ({
      text,
      line: `l${lineIndex + 1}`,
      boxX: 0.03 + wordIndex * 0.06,
      boxY: 0.05 + lineIndex * 0.04,
      boxWidth: 0.05,
      boxHeight: 0.03,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

const HEAD = [
  ['Notice', 'of', 'assessment'],
  ['Tax', 'year', '2024'],
];
const wordsOf = (lines: string[][], second: string[][] = []): DocumentWords =>
  documentWords([page(1, [...HEAD, ...lines]), ...(second.length === 0 ? [] : [page(2, second)])]) as DocumentWords;
const read = (words: DocumentWords): CheckedFacts => checkFacts({ ...NOA.ruleAnswer?.read(words) }, NOA, words);
const named = (checked: CheckedFacts, fieldName: string) =>
  checked.facts.filter((fact) => fact.fieldName === fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
const outcomes = (words: DocumentWords, checked: CheckedFacts) => noaLineOutcomes(words, { read: checked.facts, book: NOA_ROW_BOOK });

describe('a blank coded row that shares its printed line with another row (#833)', () => {
  const SHARED = ['43700', 'Total', 'income', 'tax', 'deducted', '48200', 'Total', 'credits', '12,454.51'];

  it('ends blank, never held for the other row’s amount', () => {
    const words = wordsOf([SHARED]);
    const checked = read(words);
    assert.deepEqual(named(checked, 'noa.line_43700_total_income_tax_deducted'), []);
    assert.deepEqual(named(checked, 'noa.line_48200_total_credits'), [['12454.51', null]]);
    assert.ok(outcomes(words, checked).blank.includes('43700'));
    assert.ok(!outcomes(words, checked).held.includes('43700'));
    assert.ok(outcomes(words, checked).read.includes('48200'));
  });

  it('still reads a row printed with its own amount before the next code', () => {
    const checked = read(wordsOf([['43700', 'Total', 'income', 'tax', 'deducted', '99.00', '48200', 'Total', 'credits', '12,454.51']]));
    assert.deepEqual(named(checked, 'noa.line_43700_total_income_tax_deducted'), [['99.00', null]]);
    assert.deepEqual(named(checked, 'noa.line_48200_total_credits'), [['12454.51', null]]);
  });

  it('still holds a row whose own part prints two numbers', () => {
    const words = wordsOf([['43700', 'Total', 'income', 'tax', 'deducted', '250', '300', '48200', 'Total', 'credits', '12,454.51']]);
    const checked = read(words);
    assert.deepEqual(named(checked, 'noa.line_43700_total_income_tax_deducted'), [['', ROW_NOT_READ_HOLD]]);
    assert.ok(outcomes(words, checked).held.includes('43700'));
  });

  it('never takes a five-digit amount at the line’s end for the next row’s code', () => {
    const words = wordsOf([['43700', 'Total', 'income', 'tax', 'deducted', '12000']]);
    const checked = read(words);
    assert.ok(!outcomes(words, checked).blank.includes('43700'));
  });
});

describe('the refund read by the rules (#879)', () => {
  const REFUND = [
    ['Account', 'summary'],
    ['Refund:', '$1,204.11'],
  ];

  it('reads the refund from its own print, the same on every read, and no longer asks the AI', () => {
    const words = wordsOf(REFUND);
    assert.deepEqual(named(read(words), 'noa.refund'), [['1204.11', null]]);
    assert.deepEqual(read(words), read(words));
    assert.ok((NOA_RULE_FIELDS as readonly string[]).includes('refund'));
    const asked = answerSchema(withoutRuleRead(NOA)) as { properties: Record<string, unknown> };
    assert.deepEqual(Object.keys(asked.properties).sort(), ['taxpayer_name']);
  });

  it('reads it from the refund line when that is its print', () => {
    assert.deepEqual(named(read(wordsOf([['48400', 'Refund', '1,204.11']])), 'noa.refund'), [['1204.11', null]]);
  });

  // a refund is a credit: the summary's CR beside it is its own, a DR is a balance owing
  it('reads a refund row printed CR, and never one printed DR', () => {
    assert.deepEqual(named(read(wordsOf([['Refund', 'from', 'this', 'assessment', '1,204.11', 'CR']])), 'noa.refund'), [['1204.11', null]]);
    const owing = read(wordsOf([['Refund', 'from', 'this', 'assessment', '1,204.11', 'DR']]));
    assert.deepEqual([named(owing, 'noa.refund'), owing.singles['noa.refund']], [[], 'notPrinted']);
  });

  it('never keeps one of two refund prints that differ: the run holds the field, as for the incomes', () => {
    const checked = read(wordsOf([...REFUND, ['48400', 'Refund', '1,100.00']]));
    assert.deepEqual(named(checked, 'noa.refund'), []);
    assert.ok(['otherLine', 'twoPages', 'evidenceMismatch', 'unreadableValue'].includes(checked.singles['noa.refund']), checked.singles['noa.refund']);
    // the same amount at both prints is one refund, kept
    assert.deepEqual(named(read(wordsOf([...REFUND, ['48400', 'Refund', '1,204.11']])), 'noa.refund'), [['1204.11', null]]);
  });

  it('leaves the refund not printed on a notice with a balance owing', () => {
    const checked = read(wordsOf([['Amount', 'due:', '$250.00']]));
    assert.deepEqual(named(checked, 'noa.refund'), []);
    assert.equal(checked.singles['noa.refund'], 'notPrinted');
  });

  it('never reads a refund named in a sentence', () => {
    const checked = read(wordsOf([['Your', 'refund', 'is', '$1,204.11']]));
    assert.deepEqual(named(checked, 'noa.refund'), []);
  });

  // CR-2's B1 on #1078: one side rule for both prints, the "Refund:" row and the refund line
  const HOLDS = ['otherLine', 'twoPages', 'evidenceMismatch', 'unreadableValue'];
  const held = (checked: CheckedFacts) => {
    assert.deepEqual(named(checked, 'noa.refund'), []);
    assert.ok(HOLDS.includes(checked.singles['noa.refund']), checked.singles['noa.refund']);
  };
  const notPrinted = (checked: CheckedFacts) => assert.deepEqual([named(checked, 'noa.refund'), checked.singles['noa.refund']], [[], 'notPrinted']);

  it('never reads a refund line printed DR, its code first or its name first (R1, R1b)', () => {
    notPrinted(read(wordsOf([['48400', 'Refund', '1,204.11', 'DR']])));
    notPrinted(read(wordsOf([['Refund', '48400', '1,204.11', 'DR']])));
    assert.deepEqual(named(read(wordsOf([['48400', 'Refund', '1,204.11', 'CR']])), 'noa.refund'), [['1204.11', null]]);
  });

  it('holds a refund printed CR at one print and DR at the other, the same amount (R10)', () => {
    held(read(wordsOf([['Refund:', '$1,204.11', 'CR'], ['48400', 'Refund', '1,204.11', 'DR']])));
  });

  it('holds a refund printed DR at one print and unmarked at the other (R11)', () => {
    held(read(wordsOf([['Refund:', '$1,204.11', 'DR'], ['48400', 'Refund', '1,204.11']])));
  });

  it('holds a refund printed CR on one page and DR on another, the amounts differing (R16)', () => {
    held(read(wordsOf([['Refund:', '$1,204.11', 'CR']], [['Refund:', '$950.00', 'DR']])));
  });

  it('holds a refund row that prints two amounts, never reading it as not printed (R13)', () => {
    held(read(wordsOf([['Refund:', '$1,204.11', '$1,100.00']])));
    held(read(wordsOf([['Refund:', '$1,204.11', '$1,204.11']])));
  });

  it('still reads a DR alone as not printed, and a minus or brackets as held (R2, R9)', () => {
    notPrinted(read(wordsOf([['Refund:', '$1,204.11', 'DR']])));
    for (const amount of ['-1,204.11', '(1,204.11)']) {
      const facts = named(read(wordsOf([['Refund:', amount]])), 'noa.refund');
      assert.equal(facts.length, 1, amount);
      assert.notEqual(facts[0][1], null, amount);
    }
  });

  // #1113: the notice prints a refund there; the reader only couldn't read its amount
  const unreadable = (checked: CheckedFacts) => assert.deepEqual([named(checked, 'noa.refund'), checked.singles['noa.refund']], [[], 'unreadableValue']);

  it('holds a "Refund:" row whose amount can’t be read as unreadable, never not printed', () => {
    for (const amount of ['$1,2O4.1l', '1204Dr', '$#,###.##']) unreadable(read(wordsOf([['Refund:', amount]])));
    unreadable(read(wordsOf([['Refund:', '$', '1,2O4.11']])));
  });

  it('holds the same row printed CR, and the long label, as unreadable', () => {
    unreadable(read(wordsOf([['Refund:', '1,2O4.11', 'CR']])));
    unreadable(read(wordsOf([['Refund', 'from', 'this', 'assessment', '1,2O4.11', 'CR']])));
  });

  it('holds a refund line whose amount the rules can’t read as unreadable, its code first or its name first', () => {
    unreadable(read(wordsOf([['48400', 'Refund', '1,2O4.11']])));
    unreadable(read(wordsOf([['Refund', '48400', '1,2O4.11', 'CR']])));
    // read as a number, but not as the line's one amount: two amounts, or a word that isn't its name
    unreadable(read(wordsOf([['48400', 'Refund', '1,204.11', '1,100.00']])));
    unreadable(read(wordsOf([['48400', 'Refund', 'owing', '1,204.11']])));
  });

  it('never keeps a readable print when the other print of the refund can’t be read', () => {
    unreadable(read(wordsOf([...REFUND, ['48400', 'Refund', '1,2O4.11']])));
    unreadable(read(wordsOf([['48400', 'Refund', '1,204.11']], [['Refund:', '1,2O4.11']])));
  });

  it('still leaves the refund not printed with no amount tried, or a balance owing printed DR', () => {
    for (const line of [['Refund'], ['Refund', 'from', 'this', 'assessment'], ['Refund:', 'none'], ['Refund:', '$'], ['48400', 'Refund']]) notPrinted(read(wordsOf([line])));
    notPrinted(read(wordsOf([['Refund:', '1,2O4.11', 'DR']])));
    notPrinted(read(wordsOf([['48400', 'Refund', '1,2O4.11', 'DR']])));
    // another label with an unreadable amount is no refund print
    notPrinted(read(wordsOf([['Amount', 'due:', '$1,2O4.1l']])));
  });

  // CR-1 on #1126: a dash, pipe, full stop or asterisk alone is a leader, a box edge or a footnote mark
  const MARKS = ['-', '—', '|', '.', '*'];

  it('leaves a refund with only a mark where its amount would be not printed, coded or not', () => {
    for (const mark of MARKS) {
      notPrinted(read(wordsOf([['Refund:', mark]])));
      notPrinted(read(wordsOf([['48400', 'Refund', mark]])));
    }
  });

  it('keeps a clean coded refund clean when the page also prints a refund with only a mark', () => {
    for (const mark of MARKS) {
      for (const other of [['Refund:', mark], ['48400', 'Refund', mark]]) {
        assert.deepEqual(named(read(wordsOf([['48400', 'Refund', '1,204.11'], other])), 'noa.refund'), [['1204.11', null]], `${other.join(' ')}`);
      }
    }
  });

  it('holds a "Refund:" row with a readable amount and a mark after it, never not printed', () => {
    for (const mark of ['*', '|', '.']) unreadable(read(wordsOf([['Refund:', '$1,204.11', mark]])));
    unreadable(read(wordsOf([['Refund:', '1,204.11', '*']])));
    unreadable(read(wordsOf([['Refund:', '1,204.11', 'CR', '*']])));
    // a DR under the mark is still a balance owing
    notPrinted(read(wordsOf([['Refund:', '1,204.11', 'DR', '*']])));
  });

  it('holds a refund whose amount can’t be read beside a side printed but not read (#1089), never not printed', () => {
    unreadable(read(wordsOf([['Refund:', '$1,2O4.11', 'D.R:']])));
    unreadable(read(wordsOf([['48400', 'Refund', '1,2O4.11', '0R']])));
    // a trailing dash reads as a minus: held with its note, as a minus before the amount is (R9)
    const dashed = named(read(wordsOf([['Refund:', '$1,204.11', '-']])), 'noa.refund');
    assert.equal(dashed.length, 1);
    assert.notEqual(dashed[0][1], null);
  });
});

describe('a lettered row (the team’s ruling A, 11-20)', () => {
  const rowsOf = (line: string[]) => read(wordsOf([], [line])).facts.filter((fact) => fact.fieldName.startsWith('noa.row_'));

  it('keeps a lettered row whose label is confirmed, its year sure and its amount one', () => {
    const [row] = rowsOf(['A', 'RRSP', 'deduction', 'limit', 'for', '2024', '16,000']);
    assert.equal(row.fieldName, 'noa.row_rrsp_deduction_limit_for');
    assert.deepEqual([row.extractedValue, row.holdReason, row.column], ['16000.00', null, { kind: 'printed', year: 2024 }]);
    const [bracketed] = rowsOf(['(B)', 'Minus:', 'Allowable', 'RRSP', 'contributions', 'deducted', 'for', '2024', '3,000']);
    assert.deepEqual([bracketed.extractedValue, bracketed.holdReason], ['3000.00', null]);
  });

  it('control: holds a lettered row whose label is unknown', () => {
    const [row] = rowsOf(['C', 'Some', 'other', 'charge', 'for', '2024', '99.00']);
    assert.ok(row.holdReason?.includes(UNKNOWN_LABEL_HOLD));
  });

  it('control: holds a lettered row that prints two amounts', () => {
    const rows = rowsOf(['A', 'RRSP', 'deduction', 'limit', 'for', '2024', '16,000.00', '3,000.00']);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.holdReason !== null));
  });

  it('control: holds a lettered row whose label is in the book but not confirmed', () => {
    const [row] = rowsOf(['A', 'FHSA', 'participation', 'room', 'for', '2025', '8,000']);
    assert.equal(row.fieldName, 'noa.row_fhsa_participation_room_for');
    assert.notEqual(row.holdReason, null);
  });

  it('control: holds a lettered row the AI read when its line prints another amount', () => {
    const words = wordsOf([], [['A', 'RRSP', 'deduction', 'limit', 'for', '2024', '16,000.00', '3,000.00']]);
    const id = (text: string) => words.words.find((word) => word.text === text && word.pageNumber === 2)?.id ?? '';
    const cell = (texts: string[]) => ({ raw_text: texts.join(' '), word_ids: texts.map(id) });
    const none = { raw_text: '', word_ids: [] };
    const row = { section: none, line_code: none, item: cell(['A']), description: cell(['RRSP', 'deduction', 'limit', 'for', '2024']), amount: cell(['3,000.00']), cr_dr: none, confidence: 0.9 };
    const checked = checkFacts({ lines: [row] }, NOA, words);
    const [fact] = checked.facts.filter((one) => one.fieldName === 'noa.row_rrsp_deduction_limit_for');
    assert.equal(fact.extractedValue, '3000.00');
    assert.ok(fact.holdReason?.includes(LETTERED_ROW_HOLD));
  });

  it('control: holds a lettered row whose year is not sure', () => {
    for (const line of [
      ['A', 'RRSP', 'deduction', 'limit', 'for', '2024', 'and', '2025', '16,000'],
      ['A', 'Pension', 'adjustment', '(PA)', '1,200'],
    ]) {
      const rows = rowsOf(line);
      assert.ok(rows.length > 0, line.join(' '));
      assert.ok(rows.every((row) => row.holdReason !== null), line.join(' '));
    }
    const [noYear] = rowsOf(['A', 'Pension', 'adjustment', '(PA)', '1,200']);
    assert.ok(noYear.holdReason?.includes(LETTERED_ROW_HOLD));
  });
});

describe('every notice row shown by its printed words (the team’s ruling B, 11-20)', () => {
  const labelOf = (checked: CheckedFacts, fieldName: string) => checked.facts.find((fact) => fact.fieldName === fieldName)?.fieldLabel;

  it('shows a coded row by the words printed between its code and its amount', () => {
    const checked = read(wordsOf([['42800', 'Net', 'Ontario', 'tax', '3,200.00']]));
    assert.equal(labelOf(checked, 'noa.line_42800_provincial_or_territorial_tax'), 'Net Ontario tax');
  });

  // CR-2's N3 on #1078: the book's name, then the row's words, then its place; never a slug or empty
  it('shows a row the answer skipped, and a note for a line not found, by the book’s name', () => {
    const words = wordsOf([['15000', 'Total', 'income', '62,000.00']]);
    const skipped = checkFacts({ ...NOA.ruleAnswer?.read(words), lines: [] }, NOA, words);
    assert.equal(labelOf(skipped, 'noa.line_15000_total_income'), 'Total income');
    const notes = missingLines(words, { read: skipped.facts, book: NOA_ROW_BOOK, prefix: 'noa' });
    assert.ok(notes.length > 0);
    for (const fact of [...notes, ...skipped.facts.filter((one) => one.holdReason === ROW_NOT_READ_HOLD || one.fieldName.startsWith('noa.line_'))]) {
      assert.ok(typeof fact.fieldLabel === 'string' && fact.fieldLabel.trim() !== '', fact.fieldName);
      assert.ok(!/_/.test(fact.fieldLabel ?? '') && fact.fieldLabel !== fact.fieldName, fact.fieldLabel);
    }
  });

  it('shows a coded row that prints no words by the T1 book’s name, never by its stored name', () => {
    const checked = read(wordsOf([['15000', '62,000.00']]));
    assert.equal(labelOf(checked, 'noa.line_15000_total_income'), 'Total income');
  });

  it('shows a row with no code by its printed label, its year with it', () => {
    const checked = read(wordsOf([], [['RRSP', 'deduction', 'limit', 'for', '2025', '18,500']]));
    assert.equal(labelOf(checked, 'noa.row_rrsp_deduction_limit_for'), 'RRSP deduction limit for 2025');
    // a label's own colon ends it; a colon inside it stays
    const summary = read(wordsOf([['Refund:', '$1,204.11'], ['Minus:', 'Allowable', 'RRSP', 'contributions', 'deducted', 'for', '2024', '3,000.00']]));
    assert.deepEqual([labelOf(summary, 'noa.row_refund'), labelOf(summary, 'noa.row_minus_allowable_rrsp_contributions_deducted_for')], ['Refund', 'Minus: Allowable RRSP contributions deducted for 2024']);
  });

  it('shows the notice’s single fields by their own names', () => {
    const checked = read(wordsOf([['15000', 'Total', 'income', '62,000.00']], [['RRSP', 'deduction', 'limit', 'for', '2025', '18,500']]));
    assert.equal(labelOf(checked, 'noa.rrsp_deduction_limit'), 'RRSP deduction limit');
    assert.equal(labelOf(checked, 'noa.total_income'), 'Total income');
  });

  it('never shows a label the SIN guard withholds; the row is shown by its place', () => {
    const checked = read(wordsOf([['Reference', '123', '456', '789', 'charge', '99.00']]));
    const row = checked.facts.find((fact) => fact.fieldName.startsWith('noa.row_unknown_label_'));
    assert.ok(row !== undefined);
    assert.equal(row.fieldLabel, 'Row on page 1, line 3');
  });

});

describe('the rules reader on the book’s own row shapes', () => {
  it('reads two rows of one line under their own codes, each with its own words', () => {
    const answer = noaRuleAnswer(wordsOf([['42000', 'Net', 'federal', 'tax', '1.50', '42800', 'Net', 'provincial', 'tax', '12.00']]), NOA_ROW_BOOK);
    assert.deepEqual(
      answer.lines.map((row) => [row.line_code.raw_text, row.description.raw_text, row.amount.raw_text]),
      [
        ['42000', 'Net federal tax', '1.50'],
        ['42800', 'Net provincial tax', '12.00'],
      ],
    );
  });
});

// #1083 (CR-2's probe A1 on #1078): a printed line is the words at one height on one page, whatever
// line ids the OCR gave them. Each part below is its own OCR line; a row's parts print at one height.
describe('a printed line is the words at one height, whatever its OCR line ids (#1083)', () => {
  const splitWords = (rows: string[][][], head: string[][] = HEAD): DocumentWords => {
    const words = [...head.map((line) => [line]), ...rows].flatMap((parts, rowIndex) => {
      let column = 0;
      return parts.flatMap((part, partIndex) =>
        part.map((text) => ({
          text,
          line: `r${rowIndex}p${partIndex}`,
          boxX: 0.03 + (column++) * 0.06,
          // the OCR rarely gives two parts of one line the very same top
          boxY: 0.05 + rowIndex * 0.04 + partIndex * 0.004,
          boxWidth: 0.05,
          boxHeight: 0.03,
          confidence: null,
        })),
      );
    });
    return documentWords([{ pageNumber: 1, words, text: '', blocks: [], flags: [] } as PageWordsFile]) as DocumentWords;
  };
  const none = { raw_text: '', word_ids: [] };
  const answerRow = (words: DocumentWords, cells: Record<string, string[]>) => {
    const cell = (texts: string[] = []) => ({ raw_text: texts.join(' '), word_ids: texts.map((text) => [...words.words].reverse().find((word) => word.text === text)?.id ?? '') });
    return { section: none, line_code: cell(cells.line_code), item: cell(cells.item), description: cell(cells.description), amount: cell(cells.amount), cr_dr: none, confidence: 0.9 };
  };
  const LIMIT = ['A', 'RRSP', 'deduction', 'limit', 'for', '2024', '16,000'];

  it('holds a lettered row whose second amount prints at its height under another line id (probe A1)', () => {
    const rows = read(splitWords([[LIMIT, ['3,000.00']]])).facts.filter((fact) => fact.fieldName.startsWith('noa.row_'));
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.holdReason !== null), JSON.stringify(rows.map((row) => row.holdReason)));
  });

  it('holds the same row the AI read, for the amount it didn’t cite', () => {
    const words = splitWords([[LIMIT, ['3,000.00']]]);
    const row = answerRow(words, { item: ['A'], description: ['RRSP', 'deduction', 'limit', 'for', '2024'], amount: ['16,000'] });
    const [fact] = checkFacts({ lines: [row] }, NOA, words).facts.filter((one) => one.fieldName === 'noa.row_rrsp_deduction_limit_for');
    assert.equal(fact.extractedValue, '16000.00');
    assert.ok(fact.holdReason?.includes(LETTERED_ROW_HOLD), String(fact.holdReason));
  });

  it('reads a coded row’s amount printed at its height under another line id', () => {
    const words = splitWords([[['43700', 'Total', 'income', 'tax', 'deducted'], ['99.00']]]);
    const checked = read(words);
    assert.deepEqual(named(checked, 'noa.line_43700_total_income_tax_deducted'), [['99.00', null]]);
    assert.ok(outcomes(words, checked).read.includes('43700'));
    // the AI's citation of it is on the row's line, so it stands
    const row = answerRow(words, { line_code: ['43700'], description: ['Total', 'income', 'tax', 'deducted'], amount: ['99.00'] });
    assert.deepEqual(named(checkFacts({ lines: [row] }, NOA, words), 'noa.line_43700_total_income_tax_deducted'), [['99.00', null]]);
  });

  it('reads a row with no code, and the refund, whose amount prints at its height under another line id', () => {
    assert.deepEqual(named(read(splitWords([[['Balance', 'due'], ['$250.00']]])), 'noa.row_balance_due'), [['250.00', null]]);
    assert.deepEqual(named(read(splitWords([[['Refund:'], ['$1,204.11']]])), 'noa.refund'), [['1204.11', null]]);
  });

  it('reads a coded row the AI skipped whose amount prints at its height under another line id', () => {
    const words = splitWords([[['43700', 'Total', 'income', 'tax', 'deducted'], ['99.00']]]);
    assert.deepEqual(named(checkFacts({ lines: [] }, NOA, words), 'noa.line_43700_total_income_tax_deducted'), [['99.00', null]]);
  });

  it('holds a coded row printed at the height of a row the AI read, under another line id, as on one line', () => {
    const words = splitWords([[['Balance', 'due', '$250.00'], ['43700', 'Total', 'income', 'tax', 'deducted', '99.00']]]);
    const row = answerRow(words, { description: ['Balance', 'due'], amount: ['$250.00'] });
    assert.deepEqual(named(checkFacts({ lines: [row] }, NOA, words), 'noa.line_43700_total_income_tax_deducted'), [['', ROW_NOT_READ_HOLD]]);
  });

  it('holds a refund the AI read with a balance owing printed left of it under another line id', () => {
    const words = splitWords([[['Balance', 'owing'], ['Refund:', '$1,204.11']]]);
    const checked = checkFacts({ refund: { raw_text: '$1,204.11', word_ids: [words.words.find((word) => word.text === '$1,204.11')?.id ?? ''], confidence: 0.9 } }, NOA, words);
    assert.deepEqual(named(checked, 'noa.refund'), [['1204.11', REFUND_ON_BALANCE_OWING_HOLD]]);
  });

  it('holds a coded row the AI read with an unreadable amount at its height, the note on that amount too', () => {
    const words = splitWords([[['43700', 'Total', 'income', 'tax', 'deducted'], ['9O.00']]]);
    const row = answerRow(words, { line_code: ['43700'], description: ['Total', 'income', 'tax', 'deducted'], amount: ['9O.00'] });
    const [note] = checkFacts({ lines: [row] }, NOA, words).facts.filter((fact) => fact.fieldName === 'noa.line_43700_total_income_tax_deducted');
    assert.deepEqual([note.extractedValue, note.holdReason], ['', ROW_UNREADABLE_HOLD]);
    const amount = words.words.find((word) => word.text === '9O.00') as DocumentWords['words'][number];
    assert.ok(note.boxX + note.boxWidth >= amount.boxX + amount.boxWidth);
  });

  it('control: a tall word beside a row, reaching the rows below, is on none of their lines', () => {
    const words = splitWords([[['43700', 'Total', 'income', 'tax', 'deducted', '99.00']]]);
    // one OCR line of its own, three rows high, whose middle is below the row's
    const row = words.words.find((word) => word.text === '99.00') as DocumentWords['words'][number];
    const tall = { ...row, id: `w${words.words.length}`, text: '7', line: 'tall', boxX: 0.9, boxY: row.boxY - 0.005, boxHeight: 0.12 };
    const withTall = { ...words, words: [...words.words, tall], byId: new Map([...words.byId, [tall.id, tall]]) };
    assert.deepEqual(named(read(withTall), 'noa.line_43700_total_income_tax_deducted'), [['99.00', null]]);
  });

  it('control: an amount on the next line down is still another line’s', () => {
    const words = splitWords([[['43700', 'Total', 'income', 'tax', 'deducted']], [['99.00']]]);
    const checked = read(words);
    assert.deepEqual(named(checked, 'noa.line_43700_total_income_tax_deducted'), []);
    assert.ok(outcomes(words, checked).blank.includes('43700'));
    const row = answerRow(words, { line_code: ['43700'], description: ['Total', 'income', 'tax', 'deducted'], amount: ['99.00'] });
    assert.deepEqual(named(checkFacts({ lines: [row] }, NOA, words), 'noa.line_43700_total_income_tax_deducted'), [['', ROW_OTHER_LINE_HOLD]]);
    // and a lettered row with a number on the line below keeps its one amount
    const [limit] = read(splitWords([[LIMIT], [['3,000.00']]])).facts.filter((fact) => fact.fieldName === 'noa.row_rrsp_deduction_limit_for');
    assert.deepEqual([limit.extractedValue, limit.holdReason], ['16000.00', null]);
  });

  // CR-1 on #1130: two rows printed side by side at one height, each its own OCR line
  const heldNeverLost = (checked: CheckedFacts, fieldName: string) => {
    const facts = named(checked, fieldName);
    const outcome = checked.singles[fieldName];
    assert.ok(facts.length > 0 ? facts.every(([, hold]) => hold !== null) : outcome === 'unreadableValue', JSON.stringify([facts, outcome]));
  };

  it('holds a refund the joined line and its own part read otherwise, never not printed', () => {
    heldNeverLost(read(splitWords([[['48400', 'Refund', '1,204.11'], ['Balance', 'owing', '0.00']]])), 'noa.refund');
  });

  it('reads a refund printed in its own part beside another row as main does, never not printed', () => {
    for (const left of [['Balance', 'due'], ['43700', 'Total', 'income', 'tax', 'deducted']]) {
      assert.deepEqual(named(read(splitWords([[left, ['Refund:', '$1,204.11']]])), 'noa.refund'), [['1204.11', null]]);
    }
  });

  it('reads total income, net income and the tax year printed in their own part beside another row, as main does', () => {
    assert.deepEqual(named(read(splitWords([[['15000', 'Total', 'income', '62,000.00'], ['Made', 'up', 'thing', '10.00']]])), 'noa.total_income'), [['62000.00', null]]);
    assert.deepEqual(named(read(splitWords([[['23600', 'Net', 'income', '45,000.00'], ['Balance', 'due', '$250.00']]])), 'noa.net_income'), [['45000.00', null]]);
    const year = splitWords([[['Notice', 'of', 'assessment']], [['Tax', 'year', '2024'], ['Date', 'issued', '2025-03-03']]], []);
    assert.deepEqual(named(read(year), 'noa.tax_year'), [['2024', null]]);
  });

  it('control: a refund on a line of its own still reads when other rows print side by side', () => {
    const checked = read(splitWords([[['Balance', 'due'], ['$250.00']], [['Refund:', '$1,204.11']]]));
    assert.deepEqual(named(checked, 'noa.refund'), [['1204.11', null]]);
    // the same refund printed twice, once split at one height: both readings agree, so it reads
    assert.deepEqual(named(read(splitWords([[['48400', 'Refund'], ['1,204.11']], [['Refund:', '$1,204.11']]])), 'noa.refund'), [['1204.11', null]]);
    assert.deepEqual(named(read(splitWords([[['15000', 'Total', 'income', '85,000.00']], [['Balance', 'due'], ['$250.00']]])), 'noa.total_income'), [['85000.00', null]]);
  });
});

describe('a refund print marked DR is a balance owing, never a clean refund row (#1087)', () => {
  const rowsOf = (lines: string[][], prefix: string) =>
    read(wordsOf(lines))
      .facts.filter((fact) => fact.fieldName.startsWith(prefix))
      .map((fact) => [fact.fieldLabel, fact.printedSide, fact.extractedValue]);

  it('shows the refund line printed DR as "Balance owing" with its side, its code first or its name first', () => {
    assert.deepEqual(rowsOf([['48400', 'Refund', '1,204.11', 'DR']], 'noa.line_48400'), [['Balance owing (DR)', 'DR', '1204.11']]);
    assert.deepEqual(rowsOf([['Refund', '48400', '1,204.11', 'DR']], 'noa.line_48400'), [['Balance owing (DR)', 'DR', '1204.11']]);
  });

  it('shows the summary’s "Refund:" row printed DR the same way', () => {
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11', 'DR']], 'noa.row_refund'), [['Balance owing (DR)', 'DR', '1204.11']]);
  });

  it('keeps a refund printed CR, or with no side, by its own words; only a printed side is stored', () => {
    assert.deepEqual(rowsOf([['48400', 'Refund', '1,204.11', 'CR']], 'noa.line_48400'), [['Refund', 'CR', '1204.11']]);
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11']], 'noa.row_refund'), [['Refund', undefined, '1204.11']]);
  });

  it('never names a DR refund row by a word that says refund', () => {
    for (const lines of [[['48400', 'Refund', '1,204.11', 'DR']], [['Refund', 'from', 'this', 'assessment', '1,204.11', 'DR']], [['Refund:', '$1,204.11', 'DR']]]) {
      const labels = read(wordsOf(lines)).facts.filter((fact) => fact.printedSide === 'DR').map((fact) => fact.fieldLabel ?? '');
      assert.equal(labels.length, 1, lines[0].join(' '));
      assert.doesNotMatch(labels[0], /refund/i, lines[0].join(' '));
    }
  });
});

describe('a CR or DR printed with a full stop, or glued to its amount (#1089, CR-1 on #1089)', () => {
  const rowsOf = (lines: string[][], prefix: string) =>
    read(wordsOf(lines))
      .facts.filter((fact) => fact.fieldName.startsWith(prefix))
      .map((fact) => [fact.printedSide, fact.extractedValue, fact.holdReason]);

  it('reads the side apart with a full stop, any case, on the "Refund:" row and the refund line', () => {
    for (const side of ['DR.', 'dr.', 'Dr']) {
      assert.deepEqual(rowsOf([['Refund:', '$1,204.11', side]], 'noa.row_refund'), [['DR', '1204.11', null]], side);
      assert.deepEqual(rowsOf([['48400', 'Refund', '1,204.11', side]], 'noa.line_48400'), [['DR', '1204.11', null]], side);
    }
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11', 'CR.']], 'noa.row_refund'), [['CR', '1204.11', null]]);
    assert.deepEqual(named(read(wordsOf([['Refund:', '$1,204.11', 'CR.']])), 'noa.refund'), [['1204.11', null]]);
  });

  it('reads the side glued to the amount, a full stop after it or not', () => {
    for (const amount of ['$1,204.11DR', '$1,204.11dr.']) {
      assert.deepEqual(rowsOf([['Refund:', amount]], 'noa.row_refund'), [['DR', '1204.11', null]], amount);
      const owing = read(wordsOf([['Refund:', amount]]));
      assert.deepEqual([named(owing, 'noa.refund'), owing.singles['noa.refund']], [[], 'notPrinted'], amount);
    }
    assert.deepEqual(rowsOf([['48400', 'Refund', '1,204.11DR.']], 'noa.line_48400'), [['DR', '1204.11', null]]);
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11CR']], 'noa.row_refund'), [['CR', '1204.11', null]]);
    assert.deepEqual(named(read(wordsOf([['Refund:', '$1,204.11CR']])), 'noa.refund'), [['1204.11', null]]);
  });

  it('a side printed but not read keeps the amount, held, and the refund is held on its print', () => {
    for (const lines of [[['Refund:', '$1,204.11', 'D.R:']], [['48400', 'Refund', '1,204.11', 'D.R:']]]) {
      const checked = read(wordsOf(lines));
      const rows = checked.facts.filter((fact) => /^noa\.(row_refund|line_48400)/.test(fact.fieldName));
      assert.deepEqual(rows.map((fact) => [fact.printedSide, fact.extractedValue]), [[undefined, '1204.11']], lines[0].join(' '));
      assert.match(rows[0].holdReason ?? '', new RegExp(SIDE_UNREAD_HOLD.slice(0, 30)), lines[0].join(' '));
      assert.deepEqual(named(checked, 'noa.refund'), [], lines[0].join(' '));
      assert.notEqual(checked.singles['noa.refund'], 'notPrinted', lines[0].join(' '));
    }
    // glued and not read: the amount is held on its own print, never read clean, never dropped
    const glued = read(wordsOf([['Refund:', '$1,204.11DB']]));
    const rows = glued.facts.filter((fact) => fact.fieldName.startsWith('noa.row_refund'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].printedSide, undefined);
    assert.notEqual(rows[0].holdReason, null);
    assert.deepEqual(named(glued, 'noa.refund'), []);
    assert.notEqual(glued.singles['noa.refund'], 'notPrinted');
  });

  it('control: a side printed as before, no side, and an amount with a letter but no cents, read as before', () => {
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11', 'DR']], 'noa.row_refund'), [['DR', '1204.11', null]]);
    assert.deepEqual(rowsOf([['Refund:', '$1,204.11']], 'noa.row_refund'), [[undefined, '1204.11', null]]);
    assert.deepEqual(named(read(wordsOf([['Refund:', '$1,204.11']])), 'noa.refund'), [['1204.11', null]]);
    // "12ab" prints no cents or thousands mark: never an amount with a glued side
    assert.deepEqual(rowsOf([['Refund:', '12ab']], 'noa.row_refund'), []);
  });
});
