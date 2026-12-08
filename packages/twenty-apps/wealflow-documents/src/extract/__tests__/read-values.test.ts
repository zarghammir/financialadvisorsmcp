import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readDate, readMoney, readText, readYear, toCents } from '../read-values.ts';

describe('reading an amount from the text it is printed as', () => {
  it('reads English, French, boxed and signed amounts as digits and cents', () => {
    const cases: Array<[string, string]> = [
      ['62,000.00', '62000.00'],
      ['$1,234.56', '1234.56'],
      ['1 234,56 $', '1234.56'],
      ['1 234,56', '1234.56'],
      ['63,234 56', '63234.56'],
      ['63 234 | 56', '63234.56'],
      ['5000', '5000.00'],
      ['0.00', '0.00'],
      ['(1,204.11)', '-1204.11'],
      ['-1,204.11', '-1204.11'],
      ['1,204.11-', '-1204.11'],
      ['007.50', '7.50'],
    ];
    for (const [raw, amount] of cases) assert.equal(readMoney(raw), amount, raw);
  });

  it('reads nothing it would have to guess', () => {
    for (const raw of ['', 'nil', '1.2.3', '12,34,567', '1,23,456.00', '62,000.0', '$', '1 2 3', '12.345']) {
      assert.equal(readMoney(raw), undefined, raw);
    }
  });
});

// CR-1 N2 on #648: the NOA's balance sums run on whole cents, so a cent lost here is a missed hold
describe('an amount as whole cents', () => {
  it('keeps every cent and the sign; reads only what readMoney gives', () => {
    const cases: Array<[string, number]> = [
      ['1234.56', 123456],
      ['0.05', 5],
      ['0.00', 0],
      ['-1204.11', -120411],
      ['62000.00', 6200000],
    ];
    for (const [value, cents] of cases) assert.equal(toCents(value), cents, value);
    for (const value of ['', '12.3', '12.345', '1,234.56', '1234', '$12.00', '--1.00']) assert.equal(toCents(value), null, value);
  });
});

describe('reading a year, a date and text', () => {
  it('reads a four-digit year from 1900 to 2200 only', () => {
    assert.equal(readYear(' 2024 '), '2024');
    for (const raw of ['24', '1899', '2201', '2024-01-01', 'twenty']) assert.equal(readYear(raw), undefined, raw);
  });

  it('reads a date year first only, as the person record does', () => {
    assert.equal(readDate('1980-05-17'), '1980-05-17');
    assert.equal(readDate('19800517'), '1980-05-17');
    assert.equal(readDate('17/05/1980'), undefined);
    assert.equal(readDate('1980-02-30'), undefined);
  });

  it('reads a date printed one digit a box, however the reader spaces or separates its digits', () => {
    // one date a line: the SIN scan joins a line's digits
    const boxed = [
      '1 9 8 0 0 5 1 7',
      '1980.05.17',
      '1980 05 17',
      '1980 - 05 - 17',
      // #840: OCR glues a box's bar between two digits
      '1 98 0|0 51 7',
      '1 98 0│0 51 7',
    ];
    for (const raw of boxed) assert.equal(readDate(raw), '1980-05-17', raw);
    // still year first, still a real date, still eight digits and nothing else
    const never = [
      '17.05.1980',
      '1 7 0 5 1 9 8 0',
      '1980.02.30',
      '1 9 8 0 0 5 1',
      '1980 05 17 1',
      'born 1980 05 17',
    ];
    for (const raw of never) assert.equal(readDate(raw), undefined, raw);
  });

  it('keeps text as printed, with its spaces made single', () => {
    assert.equal(readText('  Avery   Testcase '), 'Avery Testcase');
    assert.equal(readText('   '), undefined);
  });
});
