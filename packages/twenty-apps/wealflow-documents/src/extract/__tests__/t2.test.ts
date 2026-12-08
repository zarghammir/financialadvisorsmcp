import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type CheckedFact, checkFacts, droppedCount } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { readPercent } from '../read-values.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { schedulePages } from '../t2-schedule-50.ts';
import {
  party,
  SYNTHETIC_T2_ANSWER,
  SYNTHETIC_T2_EXPECTED,
  SYNTHETIC_T2_PAGES,
  T2_CODES_ONLY,
  T2_JACKET,
  T2_OTHER_SCHEDULE,
  T2_SCHEDULE_50,
  T2_SCHEDULE_50_RUNS_ON,
  t2Page,
} from './synthetic-t2.ts';

const T2 = SCHEMA_PACK.T2;
const SENT = documentWords([T2_SCHEDULE_50, T2_SCHEDULE_50_RUNS_ON]) as DocumentWords;

const cell = (rawText: string, wordIds: string[]) => ({ raw_text: rawText, word_ids: wordIds });
const withParties = (parties: ReturnType<typeof party>[]) => ({ ...SYNTHETIC_T2_ANSWER, parties });
const partyFacts = (facts: readonly CheckedFact[]) =>
  facts.filter((fact) => fact.partyIndex !== undefined).map((fact) => [fact.partyIndex, fact.fieldName.split('.').pop(), fact.extractedValue]);

// the schedule page with some words printed differently; ids stay the same
const reprinted = (texts: Record<string, string>): DocumentWords => {
  let id = 0;
  const pages: PageWordsFile[] = [T2_SCHEDULE_50, T2_SCHEDULE_50_RUNS_ON].map((page) => ({
    ...page,
    words: page.words.map((word) => {
      const text = texts[`w${id}`] ?? word.text;
      id += 1;
      return { ...word, text };
    }),
  }));
  return documentWords(pages) as DocumentWords;
};

describe('finding a T2’s Schedule 50 pages (main’s schedule_pages)', () => {
  it('keeps the schedule and the page it runs on to, and nothing else of the return', () => {
    assert.deepEqual(
      schedulePages(SYNTHETIC_T2_PAGES).map((page) => page.pageNumber),
      [3, 4],
    );
  });

  it('refuses a title alone, codes alone, and codes on a page that follows no schedule page', () => {
    assert.deepEqual(schedulePages([T2_JACKET]), []);
    assert.deepEqual(schedulePages([T2_CODES_ONLY]), []);
    assert.deepEqual(schedulePages([T2_JACKET, T2_CODES_ONLY, T2_OTHER_SCHEDULE]), []);
    // the run-on page alone has the codes, but no schedule page before it
    assert.deepEqual(schedulePages([T2_SCHEDULE_50_RUNS_ON]), []);
  });

  it('keeps a title with the column heading when masking starred the codes, in English or French', () => {
    const starred = t2Page(7, [
      { line: 'l1', words: ['Schedule', '50'] },
      { line: 'l2', words: ['Name', 'of', 'shareholder', '***-***-***'] },
    ]);
    const french = t2Page(8, [
      { line: 'l1', words: ['Annexe', '50', 'Renseignements', 'sur', 'les', 'actionnaires'] },
      { line: 'l2', words: ['Nom', 'de', 'l’actionnaire'] },
    ]);
    assert.deepEqual(schedulePages([starred, french]).map((page) => page.pageNumber), [7, 8]);
  });

  it('reads a page after the schedule as its run-on only with four of the six codes', () => {
    const three = t2Page(4, [{ line: 'l1', words: ['100', '200', '400'] }]);
    assert.deepEqual(schedulePages([T2_SCHEDULE_50, three]).map((page) => page.pageNumber), [3]);
  });
});

describe('reading a percentage (main’s normalise.percent)', () => {
  it('keeps the printed digits and takes a % or a decimal comma', () => {
    assert.equal(readPercent('60.000'), '60.000');
    assert.equal(readPercent('25 %'), '25');
    assert.equal(readPercent('33,33'), '33.33');
    assert.equal(readPercent('.5'), '0.5');
    assert.equal(readPercent('100'), '100');
  });

  it('refuses what is not one percentage from 0 to 100', () => {
    for (const raw of ['150', '100.01', '-5', '+5', '1e2', '12.5.0', '', '%', 'NR', '1,000.5']) {
      assert.equal(readPercent(raw), undefined, raw);
    }
  });
});

describe('checking a Schedule 50 answer', () => {
  it('gives the synthetic schedule’s header and every party row, numbered by its place in the answer', () => {
    const checked = checkFacts(SYNTHETIC_T2_ANSWER, T2, SENT);
    assert.deepEqual(
      checked.facts.map(({ fieldName, extractedValue, pageNumber, partyIndex }) => ({ fieldName, extractedValue, pageNumber, partyIndex })),
      SYNTHETIC_T2_EXPECTED,
    );
    assert.equal(droppedCount(checked), 0);
    // three holders with no number (one "NR"), and the last one's blank percentage, class and number
    assert.equal(checked.notPrinted, 6);
    // a class's place and box are its percentage's
    const [share, shareClass] = checked.facts.filter((fact) => fact.partyIndex === 1).slice(1);
    assert.deepEqual([shareClass.boxX, shareClass.boxY, shareClass.pageNumber], [share.boxX, share.boxY, share.pageNumber]);
  });

  // negative: a value taken from another row. Not on main (its check_fields has no row rule).
  it('drops a percentage or number read from another holder’s row, and keeps the row’s name', () => {
    const checked = checkFacts(
      withParties([
        party({ raw_name: cell('Avery Testcase', ['w26', 'w27']), share_pct: cell('40.000', ['w36']), share_class: 'common' }),
        party({ raw_name: cell('Cedar Sample', ['w38', 'w39']), business_number: cell('987654321RC0001', ['w35']) }),
      ]),
      T2,
      SENT,
    );
    assert.equal(checked.dropped.otherLine, 2);
    assert.deepEqual(partyFacts(checked.facts), [
      [1, 'raw_name', 'Avery Testcase'],
      [2, 'raw_name', 'Cedar Sample'],
    ]);
  });

  it('control: the same values from their own rows are kept', () => {
    const checked = checkFacts(
      withParties([
        party({ raw_name: cell('Birch Test Corp.', ['w32', 'w33', 'w34']), share_pct: cell('40.000', ['w36']), share_class: 'common' }),
        party({ raw_name: cell('Birch Test Corp.', ['w32', 'w33', 'w34']), business_number: cell('987654321RC0001', ['w35']) }),
      ]),
      T2,
      SENT,
    );
    assert.equal(droppedCount(checked), 0);
    assert.deepEqual(partyFacts(checked.facts), [
      [1, 'raw_name', 'Birch Test Corp.'],
      [1, 'share_pct', '40.000'],
      [1, 'share_class', 'common'],
      [2, 'raw_name', 'Birch Test Corp.'],
      [2, 'business_number', '987654321RC0001'],
    ]);
  });

  // CR-1 N2 on #655: a holder's name printed over two lines
  describe('a name printed over two lines', () => {
    const WRAPPED = documentWords([
      t2Page(3, [
        { line: 'l1', words: ['Schedule', '50'] }, // w0-w1
        { line: 'l2', words: ['1', 'Avery', 'Quentin', '60.000'] }, // w2-w5
        { line: 'l3', words: ['Testcase'] }, // w6
        { line: 'l4', words: ['2', 'Birch', 'Ann'] }, // w7-w9
        { line: 'l5', words: ['Example', '40.000'] }, // w10-w11
        { line: 'l6', words: ['3', 'Cedar', 'Sample', '75.000'] }, // w12-w15
      ]),
    ]) as DocumentWords;
    const AVERY_WRAPPED = cell('Avery Quentin Testcase', ['w3', 'w4', 'w6']);
    const BIRCH_WRAPPED = cell('Birch Ann Example', ['w8', 'w9', 'w10']);
    const CEDAR = cell('Cedar Sample', ['w13', 'w14']);

    it('keeps the percentage on either of the name’s lines', () => {
      const checked = checkFacts(
        withParties([
          party({ raw_name: AVERY_WRAPPED, share_pct: cell('60.000', ['w5']), share_class: 'common' }),
          party({ raw_name: BIRCH_WRAPPED, share_pct: cell('40.000', ['w11']), share_class: 'common' }),
          party({ raw_name: CEDAR, share_pct: cell('75.000', ['w15']), share_class: 'common' }),
        ]),
        T2,
        WRAPPED,
      );
      // the return's own fields cite words this short page doesn't print; no row cell is dropped
      assert.deepEqual([checked.dropped.otherLine, checked.dropped.twoPages, checked.dropped.unnamedRow], [0, 0, 0]);
      assert.deepEqual(
        partyFacts(checked.facts).filter(([, name]) => name === 'share_pct'),
        [
          [1, 'share_pct', '60.000'],
          [2, 'share_pct', '40.000'],
          [3, 'share_pct', '75.000'],
        ],
      );
    });

    it('never lets a name reaching onto the next holder’s line carry that holder’s percentage', () => {
      const checked = checkFacts(
        withParties([
          // onto the next holder's second line, then onto the next holder's first line
          party({ raw_name: cell('Avery Quentin Testcase Example', ['w3', 'w4', 'w6', 'w10']), share_pct: cell('40.000', ['w11']), share_class: 'common' }),
          party({ raw_name: BIRCH_WRAPPED, share_pct: cell('40.000', ['w11']), share_class: 'common' }),
          party({ raw_name: cell('Birch Ann Example 3 Cedar', ['w8', 'w9', 'w10', 'w12', 'w13']), share_pct: cell('75.000', ['w15']), share_class: 'common' }),
          party({ raw_name: CEDAR, share_pct: cell('75.000', ['w15']), share_class: 'common' }),
        ]),
        T2,
        WRAPPED,
      );
      // fail closed: a line two names cite is neither's, so the true holders' values go too, counted
      assert.deepEqual(
        partyFacts(checked.facts).filter(([, name]) => name === 'share_pct'),
        [],
      );
      assert.equal(checked.dropped.otherLine, 4);
    });
  });

  it('drops a row value read from the next page, where the name is not', () => {
    const checked = checkFacts(
      withParties([party({ raw_name: cell('Avery Testcase', ['w26', 'w27']), share_pct: cell('100', ['w42']), share_class: 'common' })]),
      T2,
      SENT,
    );
    assert.equal(checked.dropped.twoPages, 1);
    assert.deepEqual(partyFacts(checked.facts), [[1, 'raw_name', 'Avery Testcase']]);
  });

  // negative: a percentage taken from part of a number
  it('drops a percentage that is only part of the printed number', () => {
    const words = reprinted({ w29: '12.5', w30: '112.5' });
    for (const [raw, id] of [
      ['12', 'w29'],
      ['5', 'w29'],
      ['12.5', 'w30'],
      ['112', 'w30'],
    ]) {
      const checked = checkFacts(withParties([party({ raw_name: cell('Avery Testcase', ['w26', 'w27']), share_pct: cell(raw, [id]), share_class: 'common' })]), T2, words);
      assert.equal(checked.dropped.evidenceMismatch, 1, `${raw} from ${id}`);
      assert.deepEqual(partyFacts(checked.facts), [[1, 'raw_name', 'Avery Testcase']], `${raw} from ${id}`);
    }
  });

  it('control: the whole printed number is kept, and one over 100 is unreadable', () => {
    const words = reprinted({ w29: '12.5', w30: '112.5' });
    const kept = checkFacts(withParties([party({ raw_name: cell('Avery Testcase', ['w26', 'w27']), share_pct: cell('12.5', ['w29']), share_class: 'common' })]), T2, words);
    assert.deepEqual(partyFacts(kept.facts).slice(1), [
      [1, 'share_pct', '12.5'],
      [1, 'share_class', 'common'],
    ]);
    const over = checkFacts(withParties([party({ raw_name: cell('Avery Testcase', ['w26', 'w27']), share_pct: cell('112.5', ['w30']), share_class: 'preferred' })]), T2, words);
    assert.equal(over.dropped.unreadableValue, 1);
    assert.equal(partyFacts(over.facts).length, 1);
  });

  // negative: "NR" on line 200 (main's postprocess)
  it('reads "NR" on line 200 as no number: no fact, counted as not printed, the row kept', () => {
    const answer = withParties([
      party({ raw_name: cell('Cedar Sample', ['w38', 'w39']), share_pct: cell('75.000', ['w41']), share_class: 'preferred', business_number: cell('NR', ['w40']) }),
      party({ raw_name: cell('Cedar Sample', ['w38', 'w39']), business_number: cell(' nr ', []) }),
    ]);
    const checked = checkFacts(answer, T2, SENT);
    assert.equal(droppedCount(checked), 0);
    assert.equal(checked.facts.some((fact) => fact.fieldName === 't2_schedule_50.parties.business_number'), false);
    assert.deepEqual(partyFacts(checked.facts), [
      [1, 'raw_name', 'Cedar Sample'],
      [1, 'share_pct', '75.000'],
      [1, 'share_class', 'preferred'],
      [2, 'raw_name', 'Cedar Sample'],
    ]);
    // one "NR" each, and the second row's blank percentage and class
    assert.equal(checked.notPrinted, 4);
  });

  it('control: a number printed on line 200 is kept, as the company field stores it', () => {
    const words = reprinted({ w35: '987654321 rc0001' });
    const checked = checkFacts(
      withParties([party({ raw_name: cell('Birch Test Corp.', ['w32', 'w33', 'w34']), business_number: cell('987654321 rc0001', ['w35']) })]),
      T2,
      words,
    );
    assert.deepEqual(partyFacts(checked.facts)[1], [1, 'business_number', '987654321RC0001']);
  });

  it('drops a value citing a page that was not sent', () => {
    const legalName = { ...cell('Maple Test Holdings Inc.', ['w60']), confidence: 1 };
    const checked = checkFacts({ ...SYNTHETIC_T2_ANSWER, legal_name: legalName, parties: [] }, T2, SENT);
    assert.equal(checked.dropped.unknownWord, 1);
  });

  it('drops a class given with no percentage, and a row with no name', () => {
    const checked = checkFacts(
      withParties([
        party({ raw_name: cell('Dogwood Example', ['w49', 'w50']), share_class: 'common' }),
        party({ share_pct: cell('60.000', ['w29']), share_class: 'common' }),
        party({ raw_name: cell('Nobody Printed', ['w26', 'w27']), share_pct: cell('60.000', ['w29']), share_class: 'common' }),
      ]),
      T2,
      SENT,
    );
    assert.equal(checked.dropped.unknownWord, 1);
    // the nameless row once, and the row whose name is not what its words read, once for its cells
    assert.equal(checked.dropped.unnamedRow, 2);
    assert.equal(checked.dropped.evidenceMismatch, 1);
    assert.deepEqual(partyFacts(checked.facts), [[1, 'raw_name', 'Dogwood Example']]);
  });

  it('never keeps a number that reads as a SIN, and a masked one is unreadable', () => {
    const words = reprinted({ w35: '046454286', w12: '***-***-*** RC0001' });
    const checked = checkFacts(
      {
        ...withParties([party({ raw_name: cell('Birch Test Corp.', ['w32', 'w33', 'w34']), business_number: cell('046454286', ['w35']) })]),
        business_number: { ...cell('***-***-*** RC0001', ['w12']), confidence: 0.9 },
      },
      T2,
      words,
    );
    assert.equal(checked.dropped.sinShown, 1);
    assert.equal(checked.dropped.unreadableValue, 1);
    assert.equal(checked.facts.some((fact) => /business_number/.test(fact.fieldName)), false);
  });
});
