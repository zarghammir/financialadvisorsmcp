import assert from 'node:assert/strict';
import { it } from 'node:test';

import { maskCombs } from './views.ts';

// How often text with no SIN loses a number to the comb mask (the #519 ruling asks for the count):
// tax-form rows of small numbers, amounts printed in French groups ("12 345 678") and dates.
// Seeded, so the count is the same on every run.
const ROWS = 2000;

const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const syntheticRows = (): string[] => {
  const random = seededRandom(519);
  const upTo = (limit: number): number => Math.floor(random() * limit);
  const groups = (amount: number): string => amount.toLocaleString('fr-CA').replace(/\s/g, ' ');
  const rows: string[] = [];
  for (let index = 0; index < ROWS; index += 1) {
    const kind = index % 4;
    if (kind === 0) {
      rows.push(Array.from({ length: 3 + upTo(6) }, () => String(1 + upTo(999))).join(' '));
    } else if (kind === 1) {
      rows.push(`Line ${100 + upTo(900)} ${groups(upTo(999_999_999))} ${groups(upTo(99_999))}`);
    } else if (kind === 2) {
      rows.push(`${2000 + upTo(30)} ${1 + upTo(12)} ${1 + upTo(28)} page ${1 + upTo(40)} of 40`);
    } else {
      rows.push(Array.from({ length: 9 + upTo(4) }, () => String(upTo(10))).join(' '));
    }
  }
  return rows;
};

it('reports how many SIN-free rows the comb mask changes', (context) => {
  const rows = syntheticRows();
  const changed = rows.filter((row) => maskCombs(row).maskedCount > 0).length;
  context.diagnostic(`over-masked rows: ${changed} of ${rows.length}`);
  // a ceiling, not the measure: the measured count is in the pull request
  assert.ok(changed < rows.length * 0.2);
});
