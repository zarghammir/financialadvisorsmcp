import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SAMPLE_SIN } from './listed-shapes.ts';
import { holdsNineDigits } from './nine-digits.ts';

// one digit read wrong: the SIN rule's check digit fails, so only this check can refuse it
const MISREAD = `${SAMPLE_SIN.slice(0, 8)}${(Number(SAMPLE_SIN[8]) + 1) % 10}`;
const GROUPINGS = [[3, 3, 3], [5, 4], [4, 5], [6, 3], [2, 7], [9]];
const pieces = (digits: string, sizes: number[]): string[] => {
  let at = 0;
  return sizes.map((size) => digits.slice(at, (at += size)));
};

describe('nine digits in a row, in any grouping (#948)', () => {
  for (const sizes of GROUPINGS) {
    it(`finds them grouped ${sizes.join('-')}, spaced, hyphened or dotted, glued to a letter or not`, () => {
      for (const digits of [SAMPLE_SIN, MISREAD]) {
        for (const joiner of [' ', '-', '.', ' - ', ' ', '‑']) {
          const printed = pieces(digits, sizes).join(joiner);
          for (const text of [printed, `Avery ${printed}`, `A${printed}`, `${printed}B`, `No.${printed} x`]) assert.equal(holdsNineDigits(text), true, text);
        }
      }
    });
  }

  it('finds them among other numbers on either side', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    assert.equal(holdsNineDigits(`12 ${first} ${second}`), true);
    assert.equal(holdsNineDigits(`${first} ${second} 12`), true);
  });

  it('leaves alone what cannot be nine digits in a row', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    const clean = [
      'Avery Lee',
      MISREAD.slice(1),
      `${MISREAD}0`,
      `${first} and ${second}`,
      `${first}x${second}`,
      '2024-12-31',
      '2024/12/31',
      '604 555 0123',
      '(604) 555-0123',
      '604.555.0123',
      '604/555/0123',
      '+1 604 555 0123',
      '1-604-555-0123',
      '62,000.00',
      '75.000',
    ];
    for (const text of clean) assert.equal(holdsNineDigits(text), false, text);
  });

  it('reads an amount’s cents after its point as cents, for an amount only', () => {
    const million = `${MISREAD.slice(0, 7)}.${MISREAD.slice(7)}`;
    assert.equal(holdsNineDigits(million), true);
    assert.equal(holdsNineDigits(million, true), false);
    // the cents part the dollars from a number printed after the amount, as they did
    assert.equal(holdsNineDigits(`${million} 12`, true), false);
    // nine digits of dollars are still nine digits
    assert.equal(holdsNineDigits(`${MISREAD}.00`, true), true);
    assert.equal(holdsNineDigits(pieces(MISREAD, [3, 3, 3]).join('.'), true), true);
  });
});

// #956 (PM, 17 Nov; CR-1's Note E on #949): any mark between the groups, or any run of them
describe('nine digits in a row with any mark between the groups (#956)', () => {
  const MARKS: Array<[name: string, mark: string]> = [
    ['a slash', '/'],
    ['a backslash', '\\'],
    ['an upright bar', '|'],
    ['an underscore', '_'],
    ['a middle dot', '\u00b7'],
    ['a bullet', '\u2022'],
    ['a space that has no width', '\u200b'],
    ['a word joiner', '\u2060'],
    ['a space that does not break', '\u00a0'],
    ['a tab', '\t'],
    ['a comma', ','],
    ['a colon', ':'],
    ['a semicolon', ';'],
    ['an apostrophe', '\''],
    ['a star', '*'],
    ['a number sign', '#'],
    ['a plus', '+'],
    ['an equals sign', '='],
    ['a tilde', '~'],
    ['a closing and an opening bracket', ')('],
    ['a slash between spaces', ' / '],
    ['a run of three different marks', '_/|'],
  ];
  for (const [name, mark] of MARKS) {
    it(`finds five digits and four joined by ${name}, the sample or one digit misread, glued to a letter or not`, () => {
      for (const digits of [SAMPLE_SIN, MISREAD]) {
        for (const sizes of [[5, 4], [3, 3, 3]]) {
          const printed = pieces(digits, sizes).join(mark);
          for (const text of [printed, `Avery ${printed}`, `A${printed}`, `${printed}B`]) assert.equal(holdsNineDigits(text), true, JSON.stringify(text));
        }
      }
    });
  }

  it('for an amount, every mark but the comma counts the same', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    for (const [name, mark] of MARKS) assert.equal(holdsNineDigits(`${first}${mark}${second}`, true), mark !== ',', name);
    assert.equal(holdsNineDigits(`${first},${second}`, true), false);
    assert.equal(holdsNineDigits(`${first}, ${second}`, true), false);
    // as text the comma is a mark like any other
    assert.equal(holdsNineDigits(`${first}, ${second}`), true);
  });

  it('a letter between the groups still parts them', () => {
    const [first, second] = pieces(MISREAD, [5, 4]);
    for (const between of [' and ', 'x', ' / a / ', '-A-']) assert.equal(holdsNineDigits(`${first}${between}${second}`), false, between);
  });

  // what it newly refuses that is no SIN: a date written with slashes with a single digit beside it
  it('refuses a date with one more digit beside it, with slashes as with hyphens, and leaves it alone with two', () => {
    for (const date of ['2024-01-15', '2024/01/15', '2024.01.15']) {
      assert.equal(holdsNineDigits(date), false, date);
      assert.equal(holdsNineDigits(`${date} 5`), true, date);
      assert.equal(holdsNineDigits(`${date} 52`), false, date);
      assert.equal(holdsNineDigits(`${date} to ${date}`), false, date);
      assert.equal(holdsNineDigits(`${date} - ${date}`), false, date);
    }
  });
});
