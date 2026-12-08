import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { readT2Rows } from '../t2-rows.ts';

// Made-up Schedule 1 pages as tax software prints them with last year beside: the form's own amount
// column, unnamed, and one more column headed "Prior year" on its own line.

const CH = 0.006;
const OWN = 0.55;
const PRIOR = 0.7;

type Placed = Array<readonly [number, string]>;

const pageOf = (lines: readonly Placed[], pageNumber = 1): PageWordsFile => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    line.map(([x, text]) => ({ text, line: `p${pageNumber}-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const flow = (text: string): Placed => {
  const out: Placed = [];
  let x = 0.05;
  for (const word of text.split(' ')) {
    out.push([x, word]);
    x += CH * [...word].length + 0.03;
  }
  return out;
};
const line = (label: string, ...amounts: Array<readonly [number, string]>): Placed => [...flow(label), ...amounts];
const schedule1 = (header: Placed, ...lines: Placed[]): DocumentWords =>
  documentWords([pageOf([flow('Schedule 1'), header, ...lines, flow('T2 SCH 1 E (24)')])]) as DocumentWords;
const PRIOR_YEAR: Placed = [[PRIOR, 'Prior'], [PRIOR + 0.04, 'year']];

// A held row's column is unplaced (#1047): its amount gets no year, never the return's.
const shaped = (document: DocumentWords) =>
  readT2Rows(document, { ownYear: 2025 }).map((row) => [row.code, row.amount, row.year.value, row.column.kind, row.state, row.columnsNotTrusted]);

describe('a T2 page naming only last year’s column: the return’s own amounts in the unnamed column left of it', () => {
  it('reads both years on a line printing both, and last year’s alone where only it is printed', () => {
    const document = schedule1(
      PRIOR_YEAR,
      line('Amortization of tangible assets 104', [OWN, '12,000'], [PRIOR, '11,000']),
      line('Capital cost allowance from Schedule 8 403', [PRIOR, '9,000']),
      line('Total (lines 401 to 499) 510', [OWN, '9,500'], [PRIOR, '9,000']),
    );
    assert.deepEqual(shaped(document), [
      ['104', '12000', 2025, 'own', 'read', null],
      ['104', '11000', 2024, 'prior', 'read', null],
      ['403', '9000', 2024, 'prior', 'read', null],
      ['510', '9500', 2025, 'own', 'read', null],
      ['510', '9000', 2024, 'prior', 'read', null],
    ]);
  });

  it('reads one amount carried out to the right once more as one amount', () => {
    const document = schedule1(PRIOR_YEAR, line('Total (lines 101 to 199) 500', [0.42, '12,000'], [OWN, '12,000'], [PRIOR, '11,000']));
    assert.deepEqual(shaped(document), [
      ['500', '12000', 2025, 'own', 'read', null],
      ['500', '11000', 2024, 'prior', 'read', null],
    ]);
  });

  it('keeps the hold when two different amounts sit left of the named column', () => {
    const document = schedule1(PRIOR_YEAR, line('Amortization of tangible assets 104', [0.42, '1,000'], [OWN, '2,000'], [PRIOR, '3,000']));
    assert.deepEqual(shaped(document), [['104', '1000', 2025, 'unplaced', 'read', 'page']]);
  });

  it('keeps the hold when the page names the return’s own column too', () => {
    const header: Placed = [[OWN, 'Current'], [OWN + 0.05, 'year'], [PRIOR, 'Prior'], [PRIOR + 0.04, 'year']];
    const document = schedule1(header, line('Amortization of tangible assets 104', [0.4, '12,000'], [PRIOR, '11,000']));
    assert.deepEqual(shaped(document), [['104', '12000', 2025, 'unplaced', 'read', 'page']]);
  });

  it('never on a page carrying the column from the page before: its own heading is not read there', () => {
    const page = (pageNumber: number, ...lines: Placed[]) => pageOf([flow('Schedule 1'), ...lines, flow('T2 SCH 1 E (24)')], pageNumber);
    const document = documentWords([
      page(1, PRIOR_YEAR, line('Amortization of tangible assets 104', [OWN, '12,000'], [PRIOR, '11,000'])),
      page(2, line('Total (lines 401 to 499) 510', [OWN, '9,500'], [PRIOR, '9,000'])),
    ]) as DocumentWords;
    assert.deepEqual(shaped(document), [
      ['104', '12000', 2025, 'own', 'read', null],
      ['104', '11000', 2024, 'prior', 'read', null],
      ['510', '9500', 2025, 'unplaced', 'read', 'page'],
    ]);
  });

  it('keeps the hold for an amount right of the named column', () => {
    const document = schedule1(PRIOR_YEAR, line('Amortization of tangible assets 104', [PRIOR, '11,000'], [0.85, '12,000']));
    assert.deepEqual(shaped(document), [['104', '11000', 2025, 'unplaced', 'read', 'page']]);
  });
});
