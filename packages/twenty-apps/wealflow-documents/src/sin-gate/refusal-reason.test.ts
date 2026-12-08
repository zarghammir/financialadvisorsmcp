import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LISTED_SHAPES, SAMPLE_SIN } from './listed-shapes.ts';
import { digitPicture, maskedPictures, parseRefusal, refusalCode, refusalText } from './refusal-reason.ts';
import { maskSins, SIN_TOKEN } from './sin-rule.ts';
import { maskAsPageWords, maskCombs } from './views.ts';

// #977. The sample is CRA's published one, from the listed shapes; no other number is written here.
const GROUPS = [SAMPLE_SIN.slice(0, 3), SAMPLE_SIN.slice(3, 6), SAMPLE_SIN.slice(6)];
const NO_DIGIT = /^[^0-9]*$/;

describe('the picture of what tripped a SIN check', () => {
  it('draws where digits, letters, spaces, bars, marks and line ends sat, and no digit', () => {
    assert.equal(digitPicture(GROUPS.join(' | ')), 'ddd_|_ddd_|_ddd');
    assert.equal(digitPicture(`${GROUPS[0]}-${GROUPS[1]}\n${GROUPS[2]}`), 'ddd.ddd/ddd');
    assert.equal(digitPicture(`No ${GROUPS[0]}   ${GROUPS[1]}`), 'aa_ddd_ddd');
    assert.equal(digitPicture(SAMPLE_SIN.repeat(20)).length, 80);
  });

  it('pictures what each masking step replaced, in order', () => {
    const before = `Name ${GROUPS.join(' ')} and ${GROUPS.join('-')} end`;
    assert.deepEqual(maskedPictures(before, maskSins(before).text), ['ddd_ddd_ddd', 'ddd.ddd.ddd']);
    const comb = `Box ${[...SAMPLE_SIN].join(' ')} end`;
    assert.deepEqual(maskedPictures(comb, maskCombs(comb).text), ['d_d_d_d_d_d_d_d_d']);
  });

  it('gives no picture when nothing was masked, or the two texts can’t be lined up', () => {
    assert.deepEqual(maskedPictures('Total 12 34', 'Total 12 34'), []);
    assert.deepEqual(maskedPictures('one text', `another ${SIN_TOKEN} text`), []);
    assert.deepEqual(maskedPictures(`kept ${SIN_TOKEN} kept`, `kept ${SIN_TOKEN} kept`), []);
  });

  it('never puts a digit in a picture, for every listed SIN shape and every masking step', () => {
    let pictured = 0;
    for (const [name, lines] of LISTED_SHAPES) {
      const text = lines.join('\n');
      for (const mask of [maskSins, maskCombs, maskAsPageWords]) {
        for (const picture of maskedPictures(text, mask(text).text)) {
          pictured += 1;
          // no letter class either: a place read as a look-alike letter is drawn as a digit
          assert.match(picture, /^[d_|./]{1,80}$/, name);
        }
      }
    }
    assert.ok(pictured > 0);
  });
});

describe('a refusal as one stored text', () => {
  it('reads back as it was written', () => {
    const refusal = { pageNumber: 11, stage: 'answer' as const, code: 'comb_in_table_block', shape: 'ddd_|_ddd_|_ddd' };
    const text = refusalText(refusal) as string;
    assert.equal(text, '11 answer comb_in_table_block ddd_|_ddd_|_ddd');
    assert.deepEqual(parseRefusal(text), refusal);
    assert.equal(refusalText({ ...refusal, stage: 'reader', shape: '' }), '11 reader comb_in_table_block');
    assert.deepEqual(parseRefusal('11 reader comb_in_table_block'), { ...refusal, stage: 'reader', shape: '' });
  });

  it('stores nothing that is off its alphabet: a digit can never ride in a code or a shape', () => {
    const refusal = { pageNumber: 3, stage: 'page' as const, code: 'page_text', shape: 'ddd' };
    assert.equal(refusalText({ ...refusal, shape: GROUPS[0] }), undefined);
    assert.equal(refusalText({ ...refusal, code: `code_${GROUPS[0]}` }), undefined);
    assert.equal(refusalText({ ...refusal, code: 'two words' }), undefined);
    assert.equal(refusalText({ ...refusal, pageNumber: 0 }), undefined);
    assert.equal(refusalText({ ...refusal, stage: 'other' as never }), undefined);
    for (const text of ['', 'x page page_text ddd', '3 page', `3 page page_text ${GROUPS[0]}`, '3 page page_text ddd more', '0 page page_text ddd']) {
      assert.equal(parseRefusal(text), undefined, text);
    }
  });

  it('makes a code of letters only from any words', () => {
    assert.equal(refusalCode('a SIN-shaped run still visible after redaction'), 'a_sin_shaped_run_still_visible_after_redaction');
    assert.match(refusalCode(`found ${SAMPLE_SIN} in page 12`), NO_DIGIT);
    assert.equal(refusalCode(SAMPLE_SIN), 'unknown');
    assert.ok(refusalCode('x'.repeat(200)).length <= 60);
  });
});
