import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import BOOK_FILE from '../codes/t1-line-book.json' with { type: 'json' };
import { T1_BOOK, t1OfficialName } from '../t1-line-book.ts';

// #818 (PM, 13 Nov): the CRA's T1 line book, read from canada.ca, is data the app reads: each
// line's official name, kind and years. Its csv is the brief's file byte for byte, but for the one change
// its `source` names (line 41700's name, 12-06).

// a total the return prints no name for, and the lines it adds
const SUBTOTAL = '14700';
const FIRST_PART = '14400';
const LAST_PART = '14600';
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const KINDS = ['computed-total', 'credit', 'entered-amount', 'info-only', 'other', 'payment-or-refund'];
// the book's checks: e-text typos and old-list codes that are no line (U1), one a line
const NOT_LINES = [
  '10140',
  '10906',
  '30350',
  '458000',
  '4500',
  '2100',
  '3000',
  '440000',
  '10200',
  '43900',
  '25295',
];

describe('the CRA’s T1 line book', () => {
  it('carries the brief’s csv, with only the owner-approved 41700 name changed (12-06, the file’s `source`)', () => {
    // the brief's file, shasum -a 256, in short parts; 12-06 (approved plan): line 41700 named as the
    // return prints it, no printed name, not the web page's "Minimum tax"
    const BRIEF = [
      '9add7d45',
      'cf7904fc',
      '5366adf4',
      '22f78009',
      'a931bdca',
      '07da7bac',
      'ac03d55c',
      '7f784296',
    ];
    assert.equal(sha256(BOOK_FILE.csv), BRIEF.join(''));
    assert.match(BOOK_FILE.source, /41700/);
  });

  it('has one row a line code, each named, of a known kind, for its years', () => {
    assert.equal(T1_BOOK.size, 184);
    for (const line of T1_BOOK.values()) {
      assert.match(line.code, /^[1-9]\d{4}$/);
      assert.ok(line.name !== '', line.code);
      assert.ok(KINDS.includes(line.kind), line.code);
      assert.ok(line.years.length > 0 && line.years.every((year) => year >= 2023 && year <= 2025), line.code);
    }
    for (const code of NOT_LINES) assert.equal(T1_BOOK.has(code), false, code);
  });

  it('gives a line’s official name, and a total the return prints no name for by what it adds', () => {
    assert.equal(t1OfficialName('15000'), 'Total income');
    assert.equal(t1OfficialName('11300'), 'Old age security (OAS) pension');
    assert.equal(t1OfficialName(SUBTOTAL), `Add lines ${FIRST_PART} to ${LAST_PART}`);
    // a code the book doesn't have: no name
    assert.equal(t1OfficialName('61500'), undefined);
  });
});
