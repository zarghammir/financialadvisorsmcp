import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkPictureSize } from '../check-picture-size.ts';

// Each expected answer is what main's image_too_large returns for the same picture.
describe('checkPictureSize', () => {
  it('agrees with main on sizes, shapes and edges', () => {
    const cases: [number, number, ReturnType<typeof checkPictureSize>][] = [
      [2000, 3000, undefined],
      [4032, 3024, undefined],
      [10_000, 5000, undefined],
      [10_000, 5001, 'too_large'],
      [1000, 12_500, undefined],
      [1000, 12_501, 'wrong_shape'],
      [5000, 97, undefined],
      [5000, 96, 'wrong_shape'],
      [65_535, 0, 'unreadable'],
      [0, 1000, 'unreadable'],
      [Number.NaN, 1000, 'unreadable'],
      [1000, Number.POSITIVE_INFINITY, 'unreadable'],
    ];
    for (const [width, height, expected] of cases) {
      assert.equal(checkPictureSize(width, height, 50_000_000), expected, `${width} × ${height}`);
    }
  });

  it('rounds a half to even, as Python does, under a raised pixel limit', () => {
    // 40001 × 1600 / 3200 is 20000.5: main rounds it to 20000, inside the 20000 px render limit.
    assert.equal(checkPictureSize(3200, 40_001, 200_000_000), undefined);
  });
});
