import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  assertMasked,
  foldNumberChars,
  labelsNextNumber,
  luhnOk,
  maskSins,
  SIN_TOKEN,
  sinSpans,
  UnmaskedSinError,
} from './sin-rule.ts';

// Synthetic numbers only: CRA's published sample SIN and Luhn-built ones, never a real SIN.
const SAMPLE_SIN = '046454286';
const NOT_LUHN = '046454287';

const withCheckDigit = (eightDigits: string): string => {
  for (let check = 0; check <= 9; check += 1) {
    if (luhnOk(`${eightDigits}${check}`)) return `${eightDigits}${check}`;
  }
  throw new Error('no check digit');
};

const SECOND_SIN = withCheckDigit('13069254');

const groups = (digits: string, gap: string): string =>
  `${digits.slice(0, 3)}${gap}${digits.slice(3, 6)}${gap}${digits.slice(6)}`;

const toScript = (digits: string, zero: number): string =>
  [...digits].map((digit) => String.fromCodePoint(zero + Number(digit))).join('');

describe('luhnOk', () => {
  it('passes the sample and fails its neighbour', () => {
    assert.equal(luhnOk(SAMPLE_SIN), true);
    assert.equal(luhnOk(NOT_LUHN), false);
    assert.equal(luhnOk(SECOND_SIN), true);
  });
});

describe('the shapes a SIN is written in', () => {
  const cases: Array<[string, string]> = [
    ['no separator', SAMPLE_SIN],
    ['spaces', groups(SAMPLE_SIN, ' ')],
    ['dashes', groups(SAMPLE_SIN, '-')],
    ['dashes with spaces', groups(SAMPLE_SIN, ' - ')],
    ['split over two lines', `${SAMPLE_SIN.slice(0, 3)} ${SAMPLE_SIN.slice(3, 6)}\n${SAMPLE_SIN.slice(6)}`],
    ['wrapped over three lines', groups(SAMPLE_SIN, '\n')],
    ['a carriage return and line feed', groups(SAMPLE_SIN, '\r\n')],
    ['dots', groups(SAMPLE_SIN, '.')],
    ['an en dash', groups(SAMPLE_SIN, '–')],
    ['a soft hyphen', groups(SAMPLE_SIN, '­')],
    ['a zero-width space', groups(SAMPLE_SIN, '​')],
    ['a slash', groups(SAMPLE_SIN, '/')],
    ['a bar between groups', groups(SAMPLE_SIN, '|')],
    ['a letter O for the zero', `O${SAMPLE_SIN.slice(1)}`],
    ['Arabic-Indic digits', toScript(SAMPLE_SIN, 0x0660)],
    ['fullwidth digits and dash', groups(toScript(SAMPLE_SIN, 0xff10), '－')],
    ['astral mathematical digits', toScript(SAMPLE_SIN, 0x1d7ce)],
    ['inside a sentence', `Client number ${groups(SECOND_SIN, ' ')} on file.`],
    ['word ids between the groups', `p1-w4:${SAMPLE_SIN.slice(0, 3)} p1-w5:${SAMPLE_SIN.slice(3, 6)} p1-w6:${SAMPLE_SIN.slice(6)}`],
  ];

  for (const [name, text] of cases) {
    it(`masks a SIN with ${name}`, () => {
      const result = maskSins(text);
      assert.equal(result.maskedCount, 1);
      assert.ok(result.text.includes(SIN_TOKEN));
      assert.equal(sinSpans(result.text).length, 0);
      assert.doesNotThrow(() => assertMasked(result.text, 'the test'));
    });
  }

  it('masks two SINs in one text and keeps the words around them', () => {
    const result = maskSins(`a ${SAMPLE_SIN} b ${groups(SECOND_SIN, '-')} c`);
    assert.equal(result.maskedCount, 2);
    assert.equal(result.text, `a ${SIN_TOKEN} b ${SIN_TOKEN} c`);
  });
});

describe('what is not a SIN', () => {
  const cases: Array<[string, string]> = [
    ['a run that fails Luhn', groups(NOT_LUHN, ' ')],
    ['eight digits', SAMPLE_SIN.slice(0, 8)],
    ['ten digits', `${SAMPLE_SIN}1`],
    ['a full business number', `${SAMPLE_SIN}RT0001`],
    ['a comma number', `1,${groups(SAMPLE_SIN, ',')}`],
    ['a split amount with a dollar sign', `${groups(SAMPLE_SIN, ' ')} $`],
    ['a split amount in dollars', `${groups(SAMPLE_SIN, ' ')} dollars`],
    ['a gap holding a money mark', groups(SAMPLE_SIN, '$')],
    ['mostly look-alike letters', 'OIl SBO lIS'],
    ['groups more than three marks apart', groups(SAMPLE_SIN, ' -- -- ')],
  ];

  for (const [name, text] of cases) {
    it(`leaves ${name}`, () => {
      assert.equal(maskSins(text).maskedCount, 0);
    });
  }

  it('lets a SIN label win over the money exception', () => {
    assert.equal(maskSins(`SIN: ${groups(SAMPLE_SIN, ' ')} $`).maskedCount, 1);
    assert.equal(maskSins(`Box 12 ${groups(SAMPLE_SIN, ' ')} dollars`).maskedCount, 1);
  });

  it('treats an unsplit run beside money as a SIN', () => {
    assert.equal(maskSins(`${SAMPLE_SIN}$`).maskedCount, 1);
  });
});

describe('foldNumberChars', () => {
  it('maps every folded position back to the input, astral digits included', () => {
    const input = `x${toScript(SAMPLE_SIN, 0x1d7ce)}y`;
    const folded = foldNumberChars(input);
    assert.equal(folded.text, `x${SAMPLE_SIN}y`);
    assert.equal(folded.originalIndex.length, folded.text.length + 1);
    assert.equal(folded.originalIndex[folded.text.length], input.length);
    assert.equal(folded.originalIndex[folded.text.length - 1], input.length - 1);
  });
});

describe('assertMasked', () => {
  it('refuses an unmasked SIN with a message that holds no value', () => {
    assert.throws(
      () => assertMasked(`note ${groups(SAMPLE_SIN, ' ')}`, 'the test'),
      (error: unknown) =>
        error instanceof UnmaskedSinError &&
        error.code === 'UNMASKED_IDENTIFIER' &&
        !/[0-9]{3}/.test(error.message),
    );
  });
});

// CR-2 on #738 (B2), #744
describe('labelsNextNumber', () => {
  const LABELLED: Array<[string, string]> = [
    ['a bare label', 'SIN'],
    ['a colon', 'SIN:'],
    ['a number sign', 'SIN #'],
    ['a full stop', 'S.I.N.'],
    ['"No." after the label', 'NAS no.'],
    ['a label that ends in "No."', 'Social Insurance No.'],
    ['a closing bracket, as the T1 prints it', 'Social insurance number (SIN)'],
    ['the short label in brackets', '(SIN)'],
    ['a dash word', 'SIN -'],
    ['an equals sign', 'SIN='],
    ['a table cell', '| SIN |'],
    ['"number" after the label', 'SIN number'],
    ['dots and no last one', 'S.I.N'],
    ['a degree sign for "No"', 'N° d’assurance sociale'],
    ['short words', 'Soc. Ins. No.'],
    ['a number sign after "Social insurance"', 'Social insurance #'],
    ['words after it', 'SIN of the employee on file:'],
    ['a number in the label', 'Box 12'],
    // the last label counts: the first one's number came already (#754 N1)
    ['a second label after a masked number', `SIN ${SIN_TOKEN} Spouse SIN`],
    // #754
    ['a footnote mark', 'SIN¹'],
    ['a footnote mark and a colon', 'SIN²:'],
    ['a footnote number in brackets', 'SIN (1)'],
    ['a box number in brackets', 'SIN (box 3)'],
    ["a person's number", 'SIN of spouse 2:'],
    ['spaced letters with dots', 'S. I. N.'],
    ['spaced letters', 'S I N'],
    ['short words with no spaces', 'Soc.Ins.No.'],
    ['short words with no dots', 'Soc Ins No'],
    // CR-1 on #759: two digits are still a footnote or a person's number, not the SIN's start
    ['a two-digit number', 'SIN 12'],
    ...[...'⁰⁴⁵⁶⁷⁸⁹'].map((digit): [string, string] => [`the footnote mark ${digit}`, `SIN${digit}`]),
  ];
  for (const [name, words] of LABELLED) {
    it(`reads a SIN label with ${name}`, () => {
      assert.equal(labelsNextNumber(words), true);
    });
  }

  it('reads no label in other words, or in a label whose number came already', () => {
    assert.equal(labelsNextNumber('Total income'), false);
    assert.equal(labelsNextNumber('casino'), false);
    assert.equal(labelsNextNumber(`SIN ${SIN_TOKEN} Total income`), false);
    assert.equal(labelsNextNumber('SIN 123 Total income'), false);
    assert.equal(labelsNextNumber('SIN¹ 123 Total income'), false);
  });
});
