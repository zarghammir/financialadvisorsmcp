import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainText } from './plain-text.ts';

describe('plainText', () => {
  it('reads the longest known name of an entity with no ";" and keeps the rest', () => {
    assert.equal(plainText('12&nbsp34'), '12 34');
    assert.equal(plainText('12&ampx'), '12&x');
  });

  it('undoes markup written as entities, layer after layer', () => {
    assert.equal(plainText('12&amp;amp;nbsp;34'), '12 34');
    assert.equal(plainText('12&amp;lt;br&amp;gt;34'), '12\n34');
  });

  it('undoes as many layers as its bound allows, not only two (CR-2 on #738)', () => {
    for (let layers = 4; layers <= 8; layers += 1) {
      assert.equal(plainText(`ab&${'amp;'.repeat(layers - 1)}nbsp;cd`), 'ab cd');
    }
  });

  it('stops at its bound and leaves no entity for a later reader to decode', () => {
    const deep = `12&${'amp;'.repeat(20)}nbsp;34`;
    assert.equal(plainText(deep).includes('&'), false);
    // #754: past the bound, the whole entity is one space, so the digits stay apart only by it
    assert.equal(plainText(deep), '12 34');
  });

  it('turns an unknown entity with its ";" into a space and leaves a lone "&" as it is', () => {
    assert.equal(plainText('12&bogus;34'), '12 34');
    assert.equal(plainText('Smith & Sons'), 'Smith & Sons');
  });
});
