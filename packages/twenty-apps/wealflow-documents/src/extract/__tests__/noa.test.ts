import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { fileFactYears } from '../../fact-year/fact-year.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import {
  type CheckedFact,
  checkFacts,
  droppedCount,
  type NoticeRow,
} from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import {
  BALANCE_MISMATCH_HOLD,
  BELOW_ZERO_HOLD,
  NO_TAX_YEAR_HOLD,
  noaRules,
  REFUND_ON_BALANCE_OWING_HOLD,
  TAXABLE_OVER_NET_HOLD,
} from '../noa-rules.ts';
import { LETTERED_ROW_HOLD, ROW_MISMATCH_HOLD, ROW_NOT_READ_HOLD, ROW_OTHER_LINE_HOLD } from '../noa-rows.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { noticeRow, SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_EXPECTED, SYNTHETIC_NOA_PAGES } from './synthetic-noa.ts';

const NOA = SCHEMA_PACK.NOA;
const WORDS = documentWords(SYNTHETIC_NOA_PAGES) as DocumentWords;

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const field = (rawText: string, wordIds: string[]) => ({ ...cell(rawText, wordIds), confidence: 0.9 });
const notPrinted = { raw_text: '', word_ids: [], confidence: 0 };
const withLines = (lines: ReturnType<typeof noticeRow>[]) => ({ ...SYNTHETIC_NOA_ANSWER, lines });

const named = (facts: readonly CheckedFact[], fieldName: string) => facts.filter((fact) => fact.fieldName === fieldName);
const holdOf = (facts: readonly CheckedFact[], fieldName: string) => named(facts, fieldName)[0]?.holdReason;
// #833: a row whose amount was dropped is held, empty, never kept with a value
const heldEmpty = (facts: readonly CheckedFact[], fieldName: string) => named(facts, fieldName).map((fact) => [fact.extractedValue, fact.holdReason]);
const holdsOf = (facts: readonly CheckedFact[]) => facts.filter((fact) => fact.holdReason !== null).map((fact) => [fact.fieldName, fact.holdReason]);
// a literal, not the constant: the red-first controls swap in a noa-rules.ts without it
const AMOUNT_UNREAD = 'An amount above this balance couldn’t be read, so it wasn’t checked. Check it.';

// the NOA rules run alone on rows built by hand; their holds as [name, sentence]
const ruleHolds = (rows: NoticeRow[]) => {
  noaRules({ facts: [], rows, document: WORDS, readDocument: WORDS, citedWordsOf: () => [] });
  return rows.flatMap(({ fact }) => (fact !== null && fact.holdReason !== null ? [[fact.fieldName, fact.holdReason]] : []));
};
const BASE_FACT = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS).facts[0];
const testFact = (name: string): CheckedFact => ({ ...BASE_FACT, fieldName: `noa.row_${name}`, holdReason: null });

// the synthetic notice with some words printed differently; ids stay the same
const reprinted = (texts: Record<string, string>): DocumentWords => {
  let id = 0;
  const pages: PageWordsFile[] = SYNTHETIC_NOA_PAGES.map((page) => ({
    ...page,
    words: page.words.map((word) => {
      const text = texts[`w${id}`] ?? word.text;
      id += 1;
      return { ...word, text };
    }),
  }));
  return documentWords(pages) as DocumentWords;
};

// the synthetic notice's pages with some words printed differently, or lower on the page by a fraction
const documentWordsPages = (texts: Record<string, string>, lower: Record<string, number>): PageWordsFile[] => {
  let id = 0;
  return SYNTHETIC_NOA_PAGES.map((page) => ({
    ...page,
    words: page.words.map((word) => {
      const key = `w${id}`;
      id += 1;
      return { ...word, text: texts[key] ?? word.text, boxY: word.boxY + (lower[key] ?? 0) };
    }),
  }));
};

describe('the NOA: a value taken from part of a longer number is dropped', () => {
  it('drops an RRSP deduction limit read from part of the printed amount', () => {
    const checked = checkFacts({ ...withLines([]), rrsp_deduction_limit: field('8,500.00', ['w62']) }, NOA, WORDS);
    assert.equal(named(checked.facts, 'noa.rrsp_deduction_limit').length, 0);
    assert.equal(checked.dropped.evidenceMismatch, 1);
  });

  // the team’s ruling of 11-14: one amount printed several times, cited at its prints
  describe('an RRSP deduction limit cited where its amount is printed several times', () => {
    const limitOf = (words: DocumentWords, ids: string[], value = '18,500.00') => {
      const checked = checkFacts({ ...withLines([]), rrsp_deduction_limit: field(value, ids) }, NOA, words);
      return { checked, facts: named(checked.facts, 'noa.rrsp_deduction_limit') };
    };
    // the limit's amount printed again on the unused-contributions and available-room lines
    const COPIES = reprinted({ w67: '18,500.00', w72: '18,500.00' });

    it('keeps three copies of the value, citing the one on its own label’s line', () => {
      const { facts } = limitOf(COPIES, ['w67', 'w62', 'w72']);
      assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['18500.00', null]]);
      const label = COPIES.byId.get('w62');
      assert.deepEqual([facts[0].pageNumber, facts[0].boxY], [label?.pageNumber, label?.boxY]);
    });

    it('keeps three copies when the label line’s year is glued to "for"', () => {
      const words = reprinted({ w60: 'for2025', w61: '-', w67: '18,500.00', w72: '18,500.00' });
      assert.deepEqual(limitOf(words, ['w67', 'w62', 'w72']).facts.map((fact) => fact.extractedValue), ['18500.00']);
    });

    // CR-2's C1 on #854: last year's limit line prints the label too, with this year
    it('NEGATIVE: drops copies when the label line prints another year than the one after the tax year', () => {
      const words = reprinted({ w61: '2024', w67: '18,500.00', w72: '18,500.00' });
      const { checked, facts } = limitOf(words, ['w67', 'w62', 'w72']);
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    // line B printed as last year's limit line; tax year 2024, so 2025 is the year that counts
    const lastYearsLine = (amount: string) =>
      reprinted({ w64: 'deduction', w65: 'limit', w66: 'for2024', w67: amount, w72: amount });

    it('NEGATIVE: drops last year’s limit printed twice and cited at both prints (CR-2’s Y1)', () => {
      const { checked, facts } = limitOf(lastYearsLine('15,000.00'), ['w67', 'w72'], '15,000.00');
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops both years’ equal limits cited at last year’s line and a copy (CR-2’s Y2b)', () => {
      const { checked, facts } = limitOf(lastYearsLine('18,500.00'), ['w67', 'w72']);
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops copies when the year after the tax year is printed only inside an amount', () => {
      const words = reprinted({ w61: '$2025.00', w67: '18,500.00', w72: '18,500.00' });
      assert.equal(limitOf(words, ['w67', 'w62', 'w72']).facts.length, 0);
    });

    it('NEGATIVE: drops copies when no tax year was read, so the label line’s year can’t be told', () => {
      const checked = checkFacts(
        { ...withLines([]), tax_year: notPrinted, rrsp_deduction_limit: field('18,500.00', ['w67', 'w62', 'w72']) },
        NOA,
        COPIES,
      );
      assert.equal(named(checked.facts, 'noa.rrsp_deduction_limit').length, 0);
    });

    // #855: CR-2's Y1b on #854, last year's limit cited at its one print
    it('NEGATIVE: drops last year’s limit cited at its one print on last year’s line', () => {
      const { checked, facts } = limitOf(lastYearsLine('15,000.00'), ['w67'], '15,000.00');
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops it too when last year’s line prints its year apart from "for"', () => {
      const words = reprinted({ w63: 'deduction', w64: 'limit', w65: 'for', w66: '2024', w67: '15,000.00' });
      const { checked, facts } = limitOf(words, ['w67'], '15,000.00');
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops it when its one print is cited twice (CR-2’s C1 on #856)', () => {
      const { checked, facts } = limitOf(lastYearsLine('15,000.00'), ['w67', 'w67'], '15,000.00');
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops it when cited with its line’s year word, which is not a print of the value', () => {
      const words = reprinted({ w63: 'deduction', w64: 'limit', w65: 'for', w66: '2024', w67: '15,000.00' });
      const { checked, facts } = limitOf(words, ['w66', 'w67'], '15,000.00');
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('keeps one print on a label line that prints no year, another year, or both years, as before', () => {
      for (const texts of [{ w61: '-' }, { w61: '2023' }, { w56: '2024' }] as Record<string, string>[]) {
        assert.deepEqual(limitOf(reprinted(texts), ['w62']).facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['18500.00', null]]);
      }
    });

    it('keeps one print on a line that prints the tax year but isn’t a label line, as before', () => {
      const words = reprinted({ w66: '2024', w67: '15,000.00' });
      assert.deepEqual(limitOf(words, ['w67'], '15,000.00').facts.map((fact) => [fact.extractedValue, fact.holdReason]), [['15000.00', null]]);
    });

    it('keeps one copy as before', () => {
      assert.equal(limitOf(COPIES, ['w62']).facts[0]?.extractedValue, '18500.00');
    });

    it('NEGATIVE: drops copies of a value none of which is on the label’s line', () => {
      const { checked, facts } = limitOf(COPIES, ['w67', 'w72']);
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops a citation mixing the value with another amount', () => {
      const { checked, facts } = limitOf(reprinted({ w72: '18,500.00' }), ['w62', 'w67', 'w72']);
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });

    it('NEGATIVE: drops copies when two cited prints sit on label lines', () => {
      // the available-room line printed as a second "deduction limit for" line
      const words = reprinted({ w67: '18,500.00', w69: 'deduction', w70: 'limit', w71: 'for', w72: '18,500.00' });
      const { checked, facts } = limitOf(words, ['w62', 'w67', 'w72']);
      assert.equal(facts.length, 0);
      assert.equal(checked.dropped.evidenceMismatch, 1);
    });
  });

  it('drops a row amount read from part of the printed amount', () => {
    const checked = checkFacts(
      withLines([noticeRow({ description: cell('Refund from this assessment', ['w36', 'w37', 'w38', 'w39']), amount: cell('4.11', ['w40']) })]),
      NOA,
      WORDS,
    );
    assert.deepEqual(heldEmpty(checked.facts, 'noa.row_refund_from_this_assessment'), [['', ROW_MISMATCH_HOLD]]);
    assert.equal(checked.dropped.evidenceMismatch, 1);
  });

  it('drops a kind that is not the printed title, and a title that names no kind', () => {
    const reassessment = checkFacts({ ...withLines([]), kind: field('Notice of reassessment', ['w0', 'w1', 'w2']) }, NOA, WORDS);
    assert.equal(named(reassessment.facts, 'noa.kind').length, 0);
    assert.equal(reassessment.dropped.evidenceMismatch, 1);
    const summary = checkFacts({ ...withLines([]), kind: field('Tax assessment summary', ['w13', 'w14', 'w15']) }, NOA, WORDS);
    assert.equal(named(summary.facts, 'noa.kind').length, 0);
    assert.equal(summary.dropped.unreadableValue, 1);
  });
});

describe('the NOA: a value taken from another line is dropped', () => {
  it('drops a coded row whose amount is printed on another line', () => {
    const checked = checkFacts(
      withLines([noticeRow({ line_code: cell('26000', ['w26']), description: cell('Taxable income', ['w24', 'w25']), amount: cell('11,250.40', ['w31']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.otherLine, 1);
    assert.deepEqual(heldEmpty(checked.facts, 'noa.line_26000_taxable_income'), [['', ROW_OTHER_LINE_HOLD]]);
  });

  it('drops a row with no code whose amount is printed on another line', () => {
    const checked = checkFacts(
      withLines([noticeRow({ description: cell('Account balance', ['w48', 'w49']), amount: cell('300.00', ['w46']), cr_dr: cell('CR', ['w51']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.otherLine, 1);
    assert.deepEqual(heldEmpty(checked.facts, 'noa.row_account_balance'), [['', ROW_OTHER_LINE_HOLD]]);
  });

  it('drops a row amount on another page than its label', () => {
    const checked = checkFacts(
      withLines([noticeRow({ description: cell('Unused RRSP contributions', ['w64', 'w65', 'w66']), amount: cell('904.11', ['w50']) })]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.twoPages, 1);
  });
});

describe('the NOA: the RRSP deduction limit is filed under the next year', () => {
  const yearsOf = (facts: readonly CheckedFact[], taxYearStatus: string) =>
    fileFactYears(
      facts.map((fact, index) =>
        withReviewSeal({
          id: `noa-fact-${index}`,
          fieldName: fact.fieldName,
          status: fact.fieldName === 'noa.tax_year' ? taxYearStatus : 'PENDING',
          extractedValue: fact.extractedValue,
          editedValue: null,
          // The review route's stamp and seal, which an approved year needs.
          reviewedById: 'advisor',
          reviewedAt: new Date().toISOString(),
        }),
      ),
      TEST_SEAL_KEY,
    ).facts;

  it('files the limit as next year’s: 2025 on a 2024 notice once its tax year is approved', () => {
    const { facts } = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    const years = yearsOf(facts, 'APPROVED');
    const yearOf = (fieldName: string) => years[facts.findIndex((fact) => fact.fieldName === fieldName)];
    assert.deepEqual(yearOf('noa.rrsp_deduction_limit'), { valueYear: 2025, valueYearBasis: 'NEXT_YEAR' });
    // controls: the notice's own values, and the limit's printed row, keep the notice's year (main: a row's year is in its words)
    assert.deepEqual(yearOf('noa.total_income'), { valueYear: 2024, valueYearBasis: 'DOCUMENT' });
    assert.deepEqual(yearOf('noa.row_rrsp_deduction_limit_for'), { valueYear: 2024, valueYearBasis: 'DOCUMENT' });
  });

  it('gives the limit no year while the tax year waits, and holds it when no tax year was read', () => {
    const pending = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    const index = pending.facts.findIndex((fact) => fact.fieldName === 'noa.rrsp_deduction_limit');
    assert.deepEqual(yearsOf(pending.facts, 'PENDING')[index], { valueYear: null, valueYearBasis: 'NEXT_YEAR' });
    assert.equal(holdOf(pending.facts, 'noa.rrsp_deduction_limit'), null);

    const noYear = checkFacts({ ...SYNTHETIC_NOA_ANSWER, tax_year: notPrinted }, NOA, WORDS);
    assert.equal(holdOf(noYear.facts, 'noa.rrsp_deduction_limit'), NO_TAX_YEAR_HOLD);
  });
});

describe('reading the synthetic NOA', () => {
  it('keeps every value and every printed row, worked out from the printed words', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(
      checked.facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })),
      SYNTHETIC_NOA_EXPECTED,
    );
    assert.equal(droppedCount(checked), 0);
    assert.equal(checked.conflictingLines, 0);
  });

  // #833: the RRSP statement's lettered rows with an unconfirmed label, held until a real notice shows
  // them (noa-row-book.test.ts); the confirmed limit row is kept (ruling A);
  // #841: a row printed in whole dollars, as a notice prints it, holds nothing
  it('holds only the lettered rows: the totals and balances agree', () => {
    const checked = checkFacts(SYNTHETIC_NOA_ANSWER, NOA, WORDS);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.holdReason !== null).map((fact) => [fact.fieldName, fact.holdReason]),
      [
          ['noa.row_unused_rrsp_contributions', LETTERED_ROW_HOLD],
        ['noa.row_available_contribution_room', LETTERED_ROW_HOLD],
      ],
    );
  });

  it('reads a reassessment and the French titles from the printed words', () => {
    const french = reprinted({ w0: 'Avis', w1: 'de', w2: 'cotisation' });
    const checked = checkFacts({ ...withLines([]), kind: field('Avis de cotisation', ['w0', 'w1', 'w2']) }, NOA, french);
    assert.equal(named(checked.facts, 'noa.kind')[0]?.extractedValue, 'assessment');
    const again = reprinted({ w2: 'reassessment' });
    const reread = checkFacts({ ...withLines([]), kind: field('Notice of reassessment', ['w0', 'w1', 'w2']) }, NOA, again);
    assert.equal(named(reread.facts, 'noa.kind')[0]?.extractedValue, 'reassessment');
  });

  it('drops a code that is not its words’ digits and names the row by its label instead', () => {
    const checked = checkFacts(
      withLines([
        noticeRow({ line_code: cell('15001', ['w18']), description: cell('Total income', ['w16', 'w17']), amount: cell('62,000.00', ['w19']) }),
        noticeRow({ line_code: cell('Net income', ['w20', 'w21']), description: cell('Net income', ['w20', 'w21']), amount: cell('57,000.00', ['w23']) }),
      ]),
      NOA,
      WORDS,
    );
    assert.equal(checked.dropped.evidenceMismatch, 1);
    assert.equal(checked.dropped.codeMismatch, 1);
    const rowsOf = (holdReason: string | null) =>
      checked.facts.filter((fact) => /^noa\.(row|line)_/.test(fact.fieldName) && fact.holdReason === holdReason).map((fact) => fact.fieldName);
    // #841: the printed coded rows the answer left out are read by the rules; the two read by label are not again
    assert.deepEqual(rowsOf(null), [
      'noa.row_total_income',
      'noa.row_net_income',
      'noa.line_26000_taxable_income',
      'noa.line_43500_total_payable',
      'noa.line_48200_total_credits',
    ]);
    assert.deepEqual(rowsOf(ROW_NOT_READ_HOLD), []);
  });

  it('drops a row with neither a code nor a label, which has no name to file it under', () => {
    const checked = checkFacts(withLines([noticeRow({ amount: cell('904.11', ['w50']), cr_dr: cell('CR', ['w51']) })]), NOA, WORDS);
    assert.equal(checked.dropped.unnamedRow, 1);
  });

  it('keeps a row read twice once', () => {
    const row = SYNTHETIC_NOA_ANSWER.lines[0];
    const checked = checkFacts(withLines([row, row]), NOA, WORDS);
    assert.equal(checked.dropped.duplicate, 1);
    assert.equal(named(checked.facts, 'noa.line_15000_total_income').length, 1);
  });
});

describe('the NOA’s own checks (main’s noa_rules and refund check)', () => {
  it('holds a refund read on a balance owing line', () => {
    for (const [first, second] of [
      ['Balance', 'owing'],
      ['Solde', 'dû'],
    ]) {
      const words = reprinted({ w36: first, w37: second });
      const checked = checkFacts({ ...withLines([]), refund: field('1,204.11', ['w40']) }, NOA, words);
      assert.equal(holdOf(checked.facts, 'noa.refund'), REFUND_ON_BALANCE_OWING_HOLD, first);
    }
  });

  it('holds taxable income above net income, and only it', () => {
    const words = reprinted({ w27: '58,000.00' });
    const checked = checkFacts({ ...withLines([]), taxable_income: field('58,000.00', ['w27']) }, NOA, words);
    assert.equal(holdOf(checked.facts, 'noa.taxable_income'), TAXABLE_OVER_NET_HOLD);
    assert.equal(holdOf(checked.facts, 'noa.net_income'), null);
  });

  it('holds a refund or limit below zero', () => {
    const words = reprinted({ w40: '-1,204.11', w62: '(18,500.00)' });
    const checked = checkFacts(
      { ...withLines([]), refund: field('-1,204.11', ['w40']), rrsp_deduction_limit: field('(18,500.00)', ['w62']) },
      NOA,
      words,
    );
    assert.equal(holdOf(checked.facts, 'noa.refund'), BELOW_ZERO_HOLD);
    assert.equal(holdOf(checked.facts, 'noa.rrsp_deduction_limit'), BELOW_ZERO_HOLD);
  });

  it('holds this assessment’s balance when it is not total payable less total credits', () => {
    const words = reprinted({ w35: '12,000.00' });
    const lines = SYNTHETIC_NOA_ANSWER.lines.map((row) =>
      row.line_code.raw_text === '48200' ? { ...row, amount: cell('12,000.00', ['w35']) } : row,
    );
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.equal(holdOf(checked.facts, 'noa.row_refund_from_this_assessment'), BALANCE_MISMATCH_HOLD);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), null);
  });

  it('holds the balance carried when it is not the rows above it', () => {
    const words = reprinted({ w50: '950.00' });
    const lines = SYNTHETIC_NOA_ANSWER.lines.map((row) =>
      row.description.raw_text === 'Account balance' ? { ...row, amount: cell('950.00', ['w50']) } : row,
    );
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
    assert.equal(holdOf(checked.facts, 'noa.row_refund_from_this_assessment'), null);
  });

  it('checks nothing it cannot read: a balance row with no CR or DR is left alone', () => {
    const lines = SYNTHETIC_NOA_ANSWER.lines.map((row) => ({ ...row, cr_dr: cell('', []), item: cell('', []) }));
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.fieldName),
      [],
    );
  });
});

// CR-1 N1 and N2 on #648 (#649): main's _rows keeps a row whatever its cells' checks said, so a
// dropped amount leaves its row in the balance checks with no amount, and no row moves up.
describe('the NOA’s balance checks keep a row whose amount was dropped (CR-1 N1 on #648)', () => {
  const SUMMARY_ROWS = SYNTHETIC_NOA_ANSWER.lines.slice(0, 8);
  const heldNames = (facts: readonly CheckedFact[]) => facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.fieldName);

  it('NEGATIVE: with total credits’ amount dropped, a wrong account balance is still held', () => {
    const words = reprinted({ w50: '950.00' });
    const lines = SUMMARY_ROWS.map((row) => {
      // 48200's amount taken from total payable's line: dropped as another line's
      if (row.line_code.raw_text === '48200') return { ...row, amount: cell('11,250.40', ['w31']) };
      if (row.description.raw_text === 'Account balance') return { ...row, amount: cell('950.00', ['w50']) };
      return row;
    });
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.equal(checked.dropped.otherLine, 1);
    assert.deepEqual(heldEmpty(checked.facts, 'noa.line_48200_total_credits'), [['', ROW_OTHER_LINE_HOLD]]);
    // the balance carried still runs: the refund and the balance before it don't sum to 950.00
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
    // this assessment's balance needs total credits, so it is held unchecked (CR-1 on #712)
    assert.equal(holdOf(checked.facts, 'noa.row_refund_from_this_assessment'), AMOUNT_UNREAD);
  });

  it('NEGATIVE: a dropped refund amount moves no row up: the account balance is held unchecked, not as a mismatch', () => {
    // the refund row's amount taken from the next line: dropped as another line's
    const lines = SUMMARY_ROWS.map((row) =>
      row.description.raw_text === 'Refund from this assessment' ? { ...row, amount: cell('300.00', ['w46']) } : row,
    );
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.equal(checked.dropped.otherLine, 1);
    // #833: the dropped row's own note is held, empty; the balance below it is held unchecked, not as a mismatch
    assert.deepEqual(holdsOf(checked.facts), [
      ['noa.row_account_balance', AMOUNT_UNREAD],
      ['noa.row_refund_from_this_assessment', ROW_OTHER_LINE_HOLD],
    ]);
    assert.deepEqual(heldEmpty(checked.facts, 'noa.row_refund_from_this_assessment'), [['', ROW_OTHER_LINE_HOLD]]);
  });

  // ruling 68, as the team’s ruling (a) of 11-13 refines it: a row with no name is no fact, but an amount
  // that matches its words on one line counts in the balance arithmetic
  it('checks the balance past a row read with neither a code nor a label, by its amount alone (ruling 68, (a))', () => {
    // the refund row read with only its amount and CR: no name, so no fact, but its amount is carried
    const unnamed = (amount: ReturnType<typeof cell>) =>
      SUMMARY_ROWS.map((row) => (row.description.raw_text === 'Refund from this assessment' ? { ...row, description: cell('', []), amount } : row));
    const checked = checkFacts(withLines(unnamed(cell('1,204.11', ['w40']))), NOA, WORDS);
    assert.equal(checked.dropped.unnamedRow, 1);
    assert.equal(named(checked.facts, 'noa.row_refund_from_this_assessment').length, 0);
    assert.deepEqual(holdsOf(checked.facts), []);
    // NEGATIVE: the sums still hold the balance when they disagree
    const wrong = checkFacts(withLines(unnamed(cell('1,204.11', ['w40'])).map((row) => (row.description.raw_text === 'Account balance' ? { ...row, amount: cell('950.00', ['w50']) } : row))), NOA, reprinted({ w50: '950.00' }));
    assert.deepEqual(holdsOf(wrong.facts), [['noa.row_account_balance', BALANCE_MISMATCH_HOLD]]);
  });

  it('NEGATIVE: holds the balance unchecked past a row with no name whose amount is split over two lines', () => {
    // "1,204" ends one line and ".11" the next: together they read as the amount, but no one line prints it
    const words = reprinted({ w40: '1,204', w46: '.11' });
    const lines = SUMMARY_ROWS.map((row) =>
      row.description.raw_text === 'Refund from this assessment' ? { ...row, description: cell('', []), amount: cell('1,204.11', ['w40', 'w46']) } : row,
    ).filter((row) => row.description.raw_text !== 'Balance from previous assessment');
    assert.deepEqual(holdsOf(checkFacts(withLines(lines), NOA, words).facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
  });

  it('NEGATIVE: holds the balance unchecked past a row with no name whose amount doesn’t match its words, or sits on two lines', () => {
    for (const amount of [cell('1,204.00', ['w40']), cell('1,204.11', ['w40', 'w46']), cell('', [])]) {
      const lines = SUMMARY_ROWS.map((row) => (row.description.raw_text === 'Refund from this assessment' ? { ...row, description: cell('', []), amount } : row));
      const checked = checkFacts(withLines(lines), NOA, WORDS);
      assert.equal(checked.dropped.unnamedRow, 1);
      assert.deepEqual(holdsOf(checked.facts), [['noa.row_account_balance', AMOUNT_UNREAD]], amount.word_ids.join(' '));
    }
  });

  it('counts a nameless amount read as the notice prints it, past its CR', () => {
    // the raw carries the CR the row's side cell also gives: only the notice's own reading drops it
    for (const amount of [cell('1,204.11 CR', ['w40', 'w41']), cell('1,204.11 CR', ['w40'])]) {
      const lines = SUMMARY_ROWS.map((row) => (row.description.raw_text === 'Refund from this assessment' ? { ...row, description: cell('', []), amount } : row));
      assert.deepEqual(holdsOf(checkFacts(withLines(lines), NOA, WORDS).facts), [], amount.word_ids.join(' '));
    }
  });

  // CR-2's C1 on #851: a printed line the answer left out is missing from the sums, so the balance
  // can't be checked; it is held unread, not as a mismatch
  const without = (description: string) => SUMMARY_ROWS.filter((row) => row.description.raw_text !== description);
  const nameless = (rows: typeof SUMMARY_ROWS, amount: ReturnType<typeof cell>) =>
    rows.map((row) => (row.description.raw_text === 'Refund from this assessment' ? { ...row, description: cell('', []), amount } : row));

  it('holds the balance unread, not as a mismatch, when a printed line between it and total credits wasn’t given', () => {
    const named = checkFacts(withLines(without('Balance from previous assessment')), NOA, WORDS);
    assert.deepEqual(holdsOf(named.facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
    const unnamed = checkFacts(withLines(nameless(without('Balance from previous assessment'), cell('1,204.11', ['w40']))), NOA, WORDS);
    assert.deepEqual(holdsOf(unnamed.facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
    // the left-out amount printed with its DR glued on
    const glued = checkFacts(withLines(without('Balance from previous assessment')), NOA, reprinted({ w46: '300.00DR' }));
    assert.deepEqual(holdsOf(glued.facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
  });

  // CR-2's C3 on #851: the line left out is the first after total credits, above both balance rows
  it('holds both balances unread when the refund line, the first after total credits, wasn’t given', () => {
    const checked = checkFacts(withLines(without('Refund from this assessment')), NOA, WORDS);
    assert.equal(holdOf(checked.facts, 'noa.row_balance_from_previous_assessment'), AMOUNT_UNREAD);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), AMOUNT_UNREAD);
  });

  // CR-2's C4 on #851: a coded line the rules read has no side, so it is never in the sums
  it('holds both balances unread when the refund line prints a code and only the rules read it', () => {
    const words = reprinted({ w39: '48400' });
    const checked = checkFacts({ ...withLines(without('Refund from this assessment')), refund: notPrinted }, NOA, words);
    assert.ok(checked.facts.some((fact) => fact.extractedValue === '1204.11' && fact.holdReason === null), 'the rules read the refund line');
    assert.equal(holdOf(checked.facts, 'noa.row_balance_from_previous_assessment'), AMOUNT_UNREAD);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), AMOUNT_UNREAD);
  });

  it('NEGATIVE: a line left out with no amount with cents on it leaves a wrong balance held as a mismatch', () => {
    // the previous balance's line printed with no word, a whole-dollar word or a date where its amount was
    for (const printed of ['none', '300', '2025-03-14']) {
      const words = reprinted({ w46: printed, w50: '1,204.11' });
      const lines = without('Balance from previous assessment').map((row) =>
        row.description.raw_text === 'Account balance' ? { ...row, amount: cell('1,204.11', ['w50']) } : row,
      );
      assert.deepEqual(holdsOf(checkFacts(withLines(lines), NOA, words).facts), [], printed);
      // the account balance off by the line's 300.00
      const wrong = lines.map((row) => (row.description.raw_text === 'Account balance' ? { ...row, amount: cell('904.11', ['w50']) } : row));
      assert.deepEqual(holdsOf(checkFacts(withLines(wrong), NOA, reprinted({ w46: printed })).facts), [['noa.row_account_balance', BALANCE_MISMATCH_HOLD]], printed);
    }
  });

  it('NEGATIVE: a nameless amount another row also cites is a copy, and isn’t counted', () => {
    const copy = { ...SUMMARY_ROWS[5], description: cell('', []) };
    // the nameless row given twice, and a named row with a nameless copy of it
    for (const lines of [[...nameless(SUMMARY_ROWS, cell('1,204.11', ['w40'])).slice(0, 6), copy, ...SUMMARY_ROWS.slice(6)], [...SUMMARY_ROWS.slice(0, 6), copy, ...SUMMARY_ROWS.slice(6)]]) {
      assert.deepEqual(holdOf(checkFacts(withLines(lines), NOA, WORDS).facts, 'noa.row_account_balance'), AMOUNT_UNREAD);
    }
  });

  // CR-2's C2 on #851
  it('NEGATIVE: a nameless copy of the account balance can’t pass it when the lines above weren’t given', () => {
    const lines = [
      ...without('Refund from this assessment').filter((row) => row.description.raw_text !== 'Balance from previous assessment' && row.description.raw_text !== 'Account balance'),
      { ...SUMMARY_ROWS[7], description: cell('', []) },
      SUMMARY_ROWS[7],
    ];
    assert.deepEqual(holdsOf(checkFacts(withLines(lines), NOA, WORDS).facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
  });

  it('NEGATIVE: a nameless first balance that disagrees with the totals holds the last balance', () => {
    // the refund printed and read nameless as 1,000.00, not total payable less credits; the rows below carry it
    const words = reprinted({ w40: '1,000.00', w50: '700.00' });
    const lines = nameless(SUMMARY_ROWS, cell('1,000.00', ['w40'])).map((row) =>
      row.description.raw_text === 'Account balance' ? { ...row, amount: cell('700.00', ['w50']) } : row,
    );
    assert.deepEqual(holdsOf(checkFacts(withLines(lines), NOA, words).facts), [['noa.row_account_balance', BALANCE_MISMATCH_HOLD]]);
  });

  it('holds this assessment’s balance unchecked when total payable’s amount was dropped (CR-1 on #712)', () => {
    // 43500's amount taken from total credits' line: dropped as another line's
    const lines = SUMMARY_ROWS.map((row) => (row.line_code.raw_text === '43500' ? { ...row, amount: cell('12,454.51', ['w35']) } : row));
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.equal(checked.dropped.otherLine, 1);
    // #833: total payable's own row is held, empty, on its line
    assert.deepEqual(holdsOf(checked.facts), [
      ['noa.row_refund_from_this_assessment', AMOUNT_UNREAD],
      ['noa.line_43500_total_payable', ROW_OTHER_LINE_HOLD],
    ]);
  });

  // #841: total payable the answer skipped is read off its printed line, and the balance checked with it
  it('checks this assessment’s balance against a total payable the rules read', () => {
    const checked = checkFacts(withLines(SUMMARY_ROWS.filter((row) => row.line_code.raw_text !== '43500')), NOA, WORDS);
    assert.deepEqual(holdsOf(checked.facts), []);
    const wrong = checkFacts(withLines(SUMMARY_ROWS.filter((row) => row.line_code.raw_text !== '43500')), NOA, reprinted({ w31: '11,999.40' }));
    assert.deepEqual(holdsOf(wrong.facts), [['noa.row_refund_from_this_assessment', BALANCE_MISMATCH_HOLD]]);
  });

  it('holds this assessment’s balance unchecked when no total payable was read at all (CR-1 on #712)', () => {
    const checked = checkFacts(withLines(SUMMARY_ROWS.filter((row) => row.line_code.raw_text !== '43500')), NOA, reprinted({ w31: 'II,250.40' }));
    // #833: total payable is printed with an amount the rules can't read either, so its line is held, empty
    assert.deepEqual(holdsOf(checked.facts), [
      ['noa.row_refund_from_this_assessment', AMOUNT_UNREAD],
      ['noa.line_43500_total_payable', ROW_NOT_READ_HOLD],
    ]);
  });

  it('NEGATIVE: a balance row printed with no section is still checked with its summary (main: section or none)', () => {
    const words = reprinted({ w50: '950.00' });
    const unsectioned = cell('', []);
    const lines = SUMMARY_ROWS.map((row) => {
      if (row.cr_dr.raw_text === '') return row;
      const amount = row.description.raw_text === 'Account balance' ? cell('950.00', ['w50']) : row.amount;
      return { ...row, section: unsectioned, amount };
    });
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.deepEqual(heldNames(checked.facts), ['noa.row_account_balance']);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
  });
});

// #653 (CR-2 N1 and N2 on #652): a printed CR or DR that fails its check keeps its row in the
// balance chain with either sign, a row the model repeats is counted once, and a row adds one
// reason to the dropped count. Holds only go away where no reading of the row explains them.
describe('the NOA’s balance chain keeps a row whose CR or DR failed its check (#653)', () => {
  const SUMMARY_ROWS = SYNTHETIC_NOA_ANSWER.lines.slice(0, 8);
  const REFUND = 'Refund from this assessment';
  const PREVIOUS = 'Balance from previous assessment';
  const heldNames = (facts: readonly CheckedFact[]) => facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.fieldName);
  type Row = (typeof SUMMARY_ROWS)[number];
  const changed = (rows: readonly Row[], description: string, cells: Partial<Row>) =>
    rows.map((row) => (row.description.raw_text === description ? { ...row, ...cells } : row));
  // the CR or DR cell printed, but read as words that aren't there or don't say it
  const FAILED_SIDES = [
    ['a CR read as DR', cell('DR', ['w41'])],
    ['a CR citing a word that isn’t there', cell('CR', ['w999'])],
  ] as const;
  const accountBalanceOf = (amount: string) =>
    changed(SUMMARY_ROWS, 'Account balance', { amount: cell(amount, ['w50']) });

  for (const [name, failedSide] of FAILED_SIDES) {
    it(`NEGATIVE: the refund row with ${name} holds no correct row, and keeps its value`, () => {
      const checked = checkFacts(withLines(changed(SUMMARY_ROWS, REFUND, { cr_dr: failedSide })), NOA, WORDS);
      assert.deepEqual(heldNames(checked.facts), []);
      assert.equal(named(checked.facts, 'noa.row_refund_from_this_assessment')[0]?.extractedValue, '1204.11');
      assert.equal(droppedCount(checked), 1);
    });
  }

  it('NEGATIVE: the previous balance row with a DR read as CR doesn’t hold the account balance', () => {
    const checked = checkFacts(withLines(changed(SUMMARY_ROWS, PREVIOUS, { cr_dr: cell('CR', ['w47']) })), NOA, WORDS);
    assert.deepEqual(heldNames(checked.facts), []);
    assert.equal(checked.dropped.evidenceMismatch, 1);
  });

  it('NEGATIVE: a row the model repeats is summed once, so the account balance isn’t held', () => {
    const previous = SUMMARY_ROWS.find((row) => row.description.raw_text === PREVIOUS) as Row;
    const lines = SUMMARY_ROWS.flatMap((row) => (row === previous ? [row, row] : [row]));
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.deepEqual(heldNames(checked.facts), []);
    assert.equal(named(checked.facts, 'noa.row_balance_from_previous_assessment').length, 1);
    assert.equal(checked.dropped.duplicate, 1);
    assert.equal(droppedCount(checked), 1);
  });

  // the controls: a real mismatch is still held whatever the unread side or the repeat
  it('control: with the refund’s CR unread, a wrong account balance is still held', () => {
    const words = reprinted({ w50: '950.00' });
    const checked = checkFacts(withLines(changed(accountBalanceOf('950.00'), REFUND, { cr_dr: cell('DR', ['w41']) })), NOA, words);
    assert.deepEqual(heldNames(checked.facts), ['noa.row_account_balance']);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
  });

  it('control: with the refund’s CR unread, a refund that isn’t payable less credits either way is still held', () => {
    const words = reprinted({ w35: '12,000.00' });
    const lines = changed(
      SUMMARY_ROWS.map((row) => (row.line_code.raw_text === '48200' ? { ...row, amount: cell('12,000.00', ['w35']) } : row)),
      REFUND,
      { cr_dr: cell('DR', ['w41']) },
    );
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.deepEqual(heldNames(checked.facts), ['noa.row_refund_from_this_assessment']);
  });

  it('control: with the previous balance repeated, a wrong account balance is still held', () => {
    const words = reprinted({ w50: '950.00' });
    const rows = accountBalanceOf('950.00');
    const previous = rows.find((row) => row.description.raw_text === PREVIOUS) as Row;
    const checked = checkFacts(withLines(rows.flatMap((row) => (row === previous ? [row, row] : [row]))), NOA, words);
    assert.deepEqual(heldNames(checked.facts), ['noa.row_account_balance']);
  });

  it('control: an untouched notice still holds nothing, and a correct one with the refund unread too', () => {
    assert.deepEqual(heldNames(checkFacts(withLines(SUMMARY_ROWS), NOA, WORDS).facts), []);
    const checked = checkFacts(withLines(changed(SUMMARY_ROWS, REFUND, { cr_dr: cell('DR', ['w41']) })), NOA, WORDS);
    assert.deepEqual(heldNames(checked.facts), []);
  });
});

describe('the NOA’s dropped count records one reason per row (CR-2 N2 on #652)', () => {
  const SUMMARY_ROWS = SYNTHETIC_NOA_ANSWER.lines.slice(0, 8);
  const refundWith = (cells: Partial<(typeof SUMMARY_ROWS)[number]>) =>
    SUMMARY_ROWS.map((row) => (row.description.raw_text === 'Refund from this assessment' ? { ...row, ...cells } : row));

  it('counts an unnamed row whose section also failed as one unnamed row', () => {
    const lines = refundWith({ description: cell('', []), section: cell('Tax assessment summary', ['w13', 'w14']) });
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.equal(checked.dropped.unnamedRow, 1);
    assert.equal(checked.dropped.evidenceMismatch, 0);
    assert.equal(droppedCount(checked), 1);
  });

  it('counts a row whose amount and CR both failed by the reason its value was lost', () => {
    const checked = checkFacts(withLines(refundWith({ amount: cell('300.00', ['w46']), cr_dr: cell('DR', ['w41']) })), NOA, WORDS);
    assert.equal(checked.dropped.otherLine, 1);
    assert.equal(checked.dropped.evidenceMismatch, 0);
    assert.equal(droppedCount(checked), 1);
  });

  it('counts a repeated row with a failed CR as one repeat', () => {
    const refund = refundWith({ cr_dr: cell('DR', ['w41']) });
    const row = refund.find((line) => line.description.raw_text === 'Refund from this assessment');
    const checked = checkFacts(withLines([...refund, row as (typeof refund)[number]]), NOA, WORDS);
    assert.equal(checked.dropped.evidenceMismatch, 1);
    assert.equal(checked.dropped.duplicate, 1);
    assert.equal(droppedCount(checked), 2);
  });

  it('control: two rows that each fail count twice', () => {
    const lines = refundWith({ cr_dr: cell('DR', ['w41']) }).map((row) =>
      row.description.raw_text === 'Balance from previous assessment' ? { ...row, cr_dr: cell('CR', ['w47']) } : row,
    );
    const checked = checkFacts(withLines(lines), NOA, WORDS);
    assert.equal(checked.dropped.evidenceMismatch, 2);
  });
});

// CR-2 on #712: a repeat is the same name AND the same amount words; a name alone merges two rows
describe('the NOA keeps two rows with one name that cite different amounts (CR-2 on #712)', () => {
  const ROOM = 'noa.row_available_contribution_room';
  const room = SYNTHETIC_NOA_ANSWER.lines.find((row) => row.description.raw_text === 'Available contribution room');

  it('NEGATIVE: keeps both entries, and counts the second as a conflicting line', () => {
    // the room line printed with a second amount where its item letter was
    const words = reprinted({ w68: '1,000.00' });
    const first = { ...(room as NonNullable<typeof room>), item: cell('', []) };
    const checked = checkFacts(withLines([first, { ...first, amount: cell('1,000.00', ['w68']) }]), NOA, words);
    assert.deepEqual(named(checked.facts, ROOM).map((fact) => fact.extractedValue), ['15750.00', '1000.00']);
    assert.equal(checked.conflictingLines, 1);
    assert.equal(checked.dropped.duplicate, 0);
    assert.equal(droppedCount(checked), 0);
  });
});

// CR-2's nit on #712: past MAX_UNREAD_SIDES the carried check fails closed instead of passing
describe('the NOA’s carried check with too many unread sides (CR-2 on #712)', () => {
  // literals, not the constants: the base the red-first control swaps in has neither
  const UNREAD = 'UNREAD';
  const UNCHECKED = 'Too many CR or DR marks above this balance couldn’t be read, so it wasn’t checked. Check it.';
  // total payable 100.00 and credits 0, then unread rows of 100.00; the last is 200.00 or 100.00 so some signs agree
  const chainOf = (unread: number, lastCents: number): NoticeRow[] => [
    { code: '43500', section: null, side: null, amountCents: 10_000, fact: null },
    { code: '48200', section: null, side: null, amountCents: 0, fact: null },
    ...Array.from({ length: unread }, (_, index) => ({
      code: null,
      section: null,
      side: UNREAD,
      amountCents: index === unread - 1 ? lastCents : 10_000,
      fact: testFact(`test_${index}`),
    })),
  ];

  it('holds the last row unchecked past 8 unread sides, though some signs would agree', () => {
    assert.deepEqual(ruleHolds(chainOf(9, 20_000)), [['noa.row_test_8', UNCHECKED]]);
  });

  it('control: with 8 unread sides it still tries every sign, and holds nothing when some agree', () => {
    assert.deepEqual(ruleHolds(chainOf(8, 10_000)), []);
  });
});

// CR-1 on #712: an amount the balance checks need that wasn't read holds the balance, never passes it
describe('the NOA’s balance checks with an amount that wasn’t read (CR-1 on #712)', () => {
  // total payable 500.00 less credits 400.00 is 100.00 owing; that plus the middle row is the last row
  const chainWith = (middleCents: number | null, creditsCents: number | null = 40_000, lastCents: number | null = 30_000): NoticeRow[] => [
    { code: '43500', section: null, side: null, amountCents: 50_000, fact: null },
    { code: '48200', section: null, side: null, amountCents: creditsCents, fact: null },
    { code: null, section: null, side: 'DR', amountCents: 10_000, fact: testFact('this_assessment') },
    // a row whose amount was dropped keeps its place with no amount and no fact
    { code: null, section: null, side: 'DR', amountCents: middleCents, fact: middleCents === null ? null : testFact('middle') },
    { code: null, section: null, side: 'DR', amountCents: lastCents, fact: lastCents === null ? null : testFact('balance') },
  ];

  it('holds the last balance unchecked when an amount above it wasn’t read', () => {
    assert.deepEqual(ruleHolds(chainWith(null)), [['noa.row_balance', AMOUNT_UNREAD]]);
  });

  it('holds this assessment’s balance unchecked when total credits’ amount wasn’t read, and still checks the rows carried', () => {
    assert.deepEqual(ruleHolds(chainWith(20_000, null)), [['noa.row_this_assessment', AMOUNT_UNREAD]]);
  });

  it('NEGATIVE: a balance whose own amount wasn’t read has no value to hold, and holds no other row', () => {
    assert.deepEqual(ruleHolds(chainWith(20_000, 40_000, null)), []);
  });

  it('control: with every amount read and agreeing, it holds nothing', () => {
    assert.deepEqual(ruleHolds(chainWith(20_000)), []);
  });

  it('control: with every amount read, a wrong balance is still held as a mismatch, not unchecked', () => {
    assert.deepEqual(ruleHolds(chainWith(25_000)), [['noa.row_balance', BALANCE_MISMATCH_HOLD]]);
  });
});

// #852 (CR-2's N3 on #851): a total credits row only the rules read goes where it is printed, so the
// balance checks still start from it; before, it went last and no balance check ran
describe('the NOA’s balance checks from a total credits row only the rules read (#852)', () => {
  const SUMMARY_ROWS = SYNTHETIC_NOA_ANSWER.lines.slice(0, 8);
  const withoutCredits = SUMMARY_ROWS.filter((row) => row.line_code.raw_text !== '48200');
  const accountBalance = (amount: string) =>
    withoutCredits.map((row) => (row.description.raw_text === 'Account balance' ? { ...row, amount: cell(amount, ['w50']) } : row));

  it('holds a wrong account balance when the answer left out total credits', () => {
    const checked = checkFacts(withLines(accountBalance('990.11')), NOA, reprinted({ w50: '990.11' }));
    assert.deepEqual(heldEmpty(checked.facts, 'noa.line_48200_total_credits'), [['12454.51', null]]);
    assert.deepEqual(holdsOf(checked.facts), [['noa.row_account_balance', BALANCE_MISMATCH_HOLD]]);
  });

  it('NEGATIVE: holds nothing when the answer left out total credits and every balance adds up', () => {
    const checked = checkFacts(withLines(withoutCredits), NOA, WORDS);
    assert.deepEqual(heldEmpty(checked.facts, 'noa.line_48200_total_credits'), [['12454.51', null]]);
    assert.deepEqual(holdsOf(checked.facts), []);
  });

  it('NEGATIVE: a row printed with a side above total credits stays out of the balances that start from it', () => {
    // net income read with a DR: printed above total credits, so never a balance below it
    const words = reprinted({ w21: 'DR' });
    const lines = withoutCredits.map((row) =>
      row.line_code.raw_text === '23600' ? { ...row, description: cell('Net', ['w20']), cr_dr: cell('DR', ['w21']) } : row,
    );
    const checked = checkFacts(withLines(lines), NOA, words);
    assert.equal(named(checked.facts, 'noa.line_23600_net_income').length, 1);
    assert.deepEqual(holdsOf(checked.facts), []);
  });

  // CR-2's C1 on #853: a row the rules read has no amount words, so the page check starts from its box
  it('holds the balances unread when the rules read total credits and a line below it was left out', () => {
    const noPrevious = withoutCredits.filter((row) => row.description.raw_text !== 'Balance from previous assessment');
    assert.deepEqual(holdsOf(checkFacts(withLines(noPrevious), NOA, WORDS).facts), [['noa.row_account_balance', AMOUNT_UNREAD]]);
    const noRefund = withoutCredits.filter((row) => row.description.raw_text !== 'Refund from this assessment');
    const checked = checkFacts(withLines(noRefund), NOA, WORDS);
    assert.equal(holdOf(checked.facts, 'noa.row_balance_from_previous_assessment'), AMOUNT_UNREAD);
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), AMOUNT_UNREAD);
  });

  // CR-2's N1 on #853 (S13): the next page's rows listed between total payable and the balances
  it('holds a wrong account balance when the next page’s rows are listed between total payable and the balances', () => {
    const rrsp = SYNTHETIC_NOA_ANSWER.lines[8];
    const lines = accountBalance('990.11');
    const checked = checkFacts(withLines([...lines.slice(0, 4), rrsp, ...lines.slice(4)]), NOA, reprinted({ w50: '990.11' }));
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
  });

  it('NEGATIVE: total credits’ own amount, printed a little lower on its line, is no line left out', () => {
    // OCR puts a line's words at slightly different heights; the rules' box spans the whole line
    const words = documentWords(documentWordsPages({ w50: '990.11' }, { w35: 0.005 })) as DocumentWords;
    const checked = checkFacts(withLines(accountBalance('990.11')), NOA, words);
    assert.deepEqual(holdsOf(checked.facts), [['noa.row_account_balance', BALANCE_MISMATCH_HOLD]]);
  });

  it('holds a wrong account balance when the next page’s rows are listed after the balances', () => {
    // page 2 is below page 1: total credits goes before its balances, not after the last row listed
    const checked = checkFacts(withLines([...accountBalance('990.11'), SYNTHETIC_NOA_ANSWER.lines[8]]), NOA, reprinted({ w50: '990.11' }));
    assert.equal(holdOf(checked.facts, 'noa.row_account_balance'), BALANCE_MISMATCH_HOLD);
  });

  it('holds the first balance unread when total credits is printed but the rules couldn’t read its amount', () => {
    // a letter glued on: the rules hold the row, and the balance checks have no total credits to start from
    const checked = checkFacts(withLines(withoutCredits), NOA, reprinted({ w35: '12,454.51x' }));
    assert.deepEqual(holdsOf(checked.facts), [
      ['noa.row_refund_from_this_assessment', AMOUNT_UNREAD],
      ['noa.line_48200_total_credits', ROW_NOT_READ_HOLD],
    ]);
  });
});
