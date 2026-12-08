import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';

import { holdsSin } from './holds-sin.ts';

// A static scan: the SIN check is written once, in holds-sin.ts, so a fix to it reaches every caller (#704).
const APP_ROOT = join(import.meta.dirname, '..', '..');
const SHARED_FILE = 'src/sin-gate/holds-sin.ts';
const OWN_CHECK = [/maskCombs\([^)]*\)\.maskedCount/, /\bconst holdsSin\s*=/];

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe('one shared SIN check (#704)', () => {
  it('no app file outside holds-sin.ts writes its own copy of the check', () => {
    const copies = sourceFiles(join(APP_ROOT, 'src'))
      .map((path) => ({ file: relative(APP_ROOT, path), text: readFileSync(path, 'utf8') }))
      .filter(({ file, text }) => file !== SHARED_FILE && OWN_CHECK.some((pattern) => pattern.test(text)))
      .map(({ file }) => file);
    assert.deepEqual(copies, []);
  });

  it('the scan sees a copy written the way the old ones were', () => {
    const copy =
      'const holdsSin = (text: string): boolean => sinSpans(text).length > 0 || maskCombs(text).maskedCount > 0;';
    assert.ok(OWN_CHECK.every((pattern) => pattern.test(copy)));
  });

  it('finds a SIN plain, labelled or as a comb, and nothing in clean words', () => {
    for (const text of ['046-454-286', 'SIN 046 454 286', '0 4 6 4 5 4 2 8 6']) assert.equal(holdsSin(text), true);
    for (const text of ['52,000.00', 'Wrong year, it is 2024', '']) assert.equal(holdsSin(text), false);
  });
});

describe('one word of single digits joined by marks (#708)', () => {
  // The app's synthetic test SIN, one digit at a time.
  const DIGITS = '046454286'.split('');
  const MARKS = ['-', '.', ',', '/', '_', '--', '–'];

  for (const mark of MARKS) {
    it(`finds nine single digits joined by "${mark}", alone or labelled`, () => {
      assert.equal(holdsSin(DIGITS.join(mark)), true);
      assert.equal(holdsSin(`SIN: ${DIGITS.join(mark)}.`), true);
    });
  }

  it('control: one-decimal rows and rate tables still pass', () => {
    const row = ['1.5', '2.0', '0.5', '3.5', '4.5', '1.0', '2.5', '6.0'].join(' ');
    for (const text of [row, `${row}\n${row}`, 'Rate 1.5 2.0 0.5 3.5 4.5']) assert.equal(holdsSin(text), false, text);
  });

  it('control: d/d/yyyy dates, other dates and amounts still pass', () => {
    const dates = ['5/7/2024 1/2/2023 3/4/2025', '1980-05-17', '2024/12/31'];
    const texts = [...dates, '46,454,286.00', '0,464,542.86', '52,000.00'];
    for (const text of texts) assert.equal(holdsSin(text), false, text);
  });

  it('control: nine single digits that fail the check digit still pass', () => {
    const failing = [...DIGITS.slice(0, 8), String((Number(DIGITS[8]) + 1) % 10)];
    for (const mark of MARKS) assert.equal(holdsSin(failing.join(mark)), false, mark);
  });
});
