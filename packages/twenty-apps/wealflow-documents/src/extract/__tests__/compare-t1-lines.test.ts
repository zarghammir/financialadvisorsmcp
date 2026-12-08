import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type CheckedFact } from '../check-facts.ts';
import {
  aiLineCode,
  compareT1Lines,
  READ_BY_RULES,
  RULES_HOLDS,
} from '../compare-t1-lines.ts';
import { COMPARATIVE, PRIMARY, type T1Line } from '../t1-rows.ts';

// #650 PR 3: the AI's and the rules' T1 lines, compared by line code (N1), each code's amounts a set (N2)

const fact = (
  fieldName: string,
  value: string,
  holdReason: string | null = null,
): CheckedFact => ({
  fieldName,
  extractedValue: value,
  pageNumber: 1,
  boxX: 0,
  boxY: 0,
  boxWidth: 0.1,
  boxHeight: 0.01,
  confidence: null,
  holdReason,
});
const ruled = (
  code: string,
  label: string,
  value: string,
  kind: T1Line['kind'] = PRIMARY,
  holdReason: string | null = null,
): T1Line => ({
  code,
  kind,
  fact: fact(`t1.line_${code}_${label}`, value, holdReason),
});

describe('comparing a T1’s lines read by the AI and by the rules', () => {
  it('keys on the code, never the name: the two name one line from different words', () => {
    assert.equal(aiLineCode('t1.line_15000_total_income'), '15000');
    assert.equal(aiLineCode('t1.line_15000'), '15000');
    assert.equal(aiLineCode('t1.tax_year'), undefined);
    assert.equal(aiLineCode('t1.first_name'), undefined);
    // #1212 review P1-1: a copy the AI read is still the AI's line, so rules mode never stores it
    assert.equal(aiLineCode('t1.line_15000_total_income.on_summary'), '15000');
    assert.equal(aiLineCode('t1.line_15000.on_summary'), '15000');
    const { counts, differing } = compareT1Lines(
      [
        fact('t1.tax_year', '2025'),
        fact('t1.line_15000_total_income', '53380.00'),
      ],
      { lines: [ruled('15000', 'income', '53380.00')], sinShown: 0 },
    );
    assert.deepEqual(
      [counts.agreed, counts.disagreed, counts.onlyAi, counts.onlyRules],
      [1, 0, 0, 0],
    );
    assert.deepEqual(differing, []);
  });

  it('counts a line printed twice once (N2): the rules keep both copies, the AI one', () => {
    const { counts } = compareT1Lines(
      [fact('t1.line_15000_total_income', '53380.00')],
      {
        lines: [
          ruled('15000', 'total_income', '53380.00'),
          ruled('15000', 'total_income', '53380.00'),
        ],
        sinShown: 0,
      },
    );
    assert.equal(counts.agreed, 1);
    assert.equal(counts.disagreed, 0);
  });

  // #692 B1: on a code that differs, every rules' amount is stored, held, even one the AI read too,
  // so Review always marks the line
  it('stores all the rules’ amounts on a code where the AI read more', () => {
    const { counts, differing } = compareT1Lines(
      [
        fact('t1.line_15000_total_income', '53380.00'),
        fact('t1.line_15000_total_income', '48000.00'),
      ],
      { lines: [ruled('15000', 'total_income', '53380.00')], sinShown: 0 },
    );
    assert.equal(counts.disagreed, 1);
    assert.deepEqual(
      differing.map((line) => [
        line.fieldName,
        line.extractedValue,
        line.holdReason,
      ]),
      [
        [
          `t1.line_15000_total_income_${READ_BY_RULES}`,
          '53380.00',
          RULES_HOLDS.differs,
        ],
      ],
    );
  });

  it('stores all the rules’ amounts on a code where the rules read more', () => {
    const { counts, differing } = compareT1Lines(
      [fact('t1.line_15000_total_income', '53380.00')],
      {
        lines: [
          ruled('15000', 'total_income', '53380.00'),
          ruled('15000', 'total_income', '48000.00'),
        ],
        sinShown: 0,
      },
    );
    assert.equal(counts.disagreed, 1);
    assert.deepEqual(
      differing.map((line) => [line.extractedValue, line.holdReason]),
      [
        ['53380.00', RULES_HOLDS.differs],
        ['48000.00', RULES_HOLDS.differs],
      ],
    );
  });

  it('sets aside last year’s column, counted, never compared or stored', () => {
    const { counts, differing } = compareT1Lines(
      [fact('t1.line_42000_tax', '6705.00')],
      {
        lines: [
          ruled('42000', 'tax', '6705.00', COMPARATIVE),
          ruled('42000', 'tax', '7129.00'),
        ],
        sinShown: 2,
      },
    );
    assert.deepEqual(counts, {
      agreed: 0,
      disagreed: 1,
      onlyRules: 0,
      onlyAi: 0,
      aiHeld: 0,
      rulesHeld: 0,
      rulesEarlierYear: 1,
      rulesSinShown: 2,
    });
    assert.deepEqual(
      differing.map(({ fieldName, extractedValue, holdReason }) => [
        fieldName,
        extractedValue,
        holdReason,
      ]),
      [[`t1.line_42000_tax_${READ_BY_RULES}`, '7129.00', RULES_HOLDS.differs]],
    );
  });

  it('counts held codes on each side, and keeps the rules’ own hold after its own sentence', () => {
    const { counts, differing } = compareT1Lines(
      [
        fact('t1.line_10100_employment', '62000.00', 'held'),
        fact('t1.line_10100_employment', '6200.00'),
      ],
      {
        lines: [ruled('20800', 'rrsp', '5000.00', PRIMARY, 'its own hold')],
        sinShown: 0,
      },
    );
    assert.deepEqual(
      [counts.aiHeld, counts.rulesHeld, counts.onlyAi, counts.onlyRules],
      [1, 1, 1, 1],
    );
    assert.deepEqual(
      differing.map(({ holdReason }) => holdReason),
      [`${RULES_HOLDS.onlyRules} its own hold`],
    );
  });
});
