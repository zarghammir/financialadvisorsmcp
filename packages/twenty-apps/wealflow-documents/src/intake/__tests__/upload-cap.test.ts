import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { INTAKE_LIMIT_DEFAULTS } from '../intake-limits.ts';
import { isOverUploadCap, type CreatedDocument } from '../upload-cap.ts';

const LIMITS = { ...INTAKE_LIMIT_DEFAULTS };
const START = Date.parse('2026-11-09T12:00:00.000Z');

const documentAt = (index: number, secondsAfterStart: number): CreatedDocument => ({
  id: `document-${String(index).padStart(2, '0')}`,
  createdAt: new Date(START + secondsAfterStart * 1000).toISOString(),
});

describe('isOverUploadCap', () => {
  const burst = Array.from({ length: 11 }, (_, index) => documentAt(index + 1, index));

  it('accepts the first 10 files in the window and rejects the 11th', () => {
    const verdicts = burst.map((document) => isOverUploadCap(document, burst, LIMITS));
    assert.deepEqual(verdicts, [...Array(10).fill(false), true]);
  });

  it('accepts one more file once the window has passed', () => {
    const later = documentAt(12, 70);
    assert.equal(isOverUploadCap(later, [...burst, later], LIMITS), false);
  });

  it('breaks a tie on the same millisecond by id, so the order is stable', () => {
    const sameInstant = Array.from({ length: 11 }, (_, index) => documentAt(index + 1, 0));
    const overCap = sameInstant.filter((document) =>
      isOverUploadCap(document, sameInstant, LIMITS),
    );
    assert.deepEqual(overCap.map((document) => document.id), ['document-11']);
  });

  it('follows a configured cap and window', () => {
    const limits = { ...LIMITS, maxFilesPerWindow: 2, filesWindowSeconds: 5 };
    const three = [documentAt(1, 0), documentAt(2, 1), documentAt(3, 2)];
    assert.equal(isOverUploadCap(three[2], three, limits), true);
    assert.equal(isOverUploadCap(documentAt(4, 6), [...three, documentAt(4, 6)], limits), false);
  });
});
