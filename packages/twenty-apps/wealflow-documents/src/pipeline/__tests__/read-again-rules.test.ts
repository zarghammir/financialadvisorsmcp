import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_READ_AGAINS, readAgain, type ReadAgainDocument } from '../read-again-rules.ts';

const failed = (over: Partial<ReadAgainDocument> = {}): ReadAgainDocument => ({
  status: 'FAILED',
  readAgainCount: 0,
  ...over,
});

describe('Read again (#629)', () => {
  it('puts a failed document back to UPLOADED with no failure message and no claim, and counts the try', () => {
    assert.deepEqual(readAgain(failed()), {
      ok: true,
      update: { status: 'UPLOADED', failureReason: null, claimedAt: null, readAgainCount: 1 },
    });
  });

  it('never clears pagesReadAt, so a page already read is not paid for twice', () => {
    const result = readAgain(failed());
    assert.ok(result.ok);
    assert.ok(!('pagesReadAt' in result.update));
  });

  it('refuses every status but FAILED', () => {
    for (const status of ['UPLOADED', 'PROCESSING', 'READY', 'REJECTED', 'WAITING_FOR_BUDGET']) {
      assert.deepEqual(readAgain(failed({ status })), { ok: false, code: 'not_failed' }, status);
    }
  });

  it('stops after the limit, because each try can pay for OCR again', () => {
    assert.ok(MAX_READ_AGAINS >= 1 && MAX_READ_AGAINS <= 3);
    assert.equal(readAgain(failed({ readAgainCount: MAX_READ_AGAINS - 1 })).ok, true);
    assert.deepEqual(readAgain(failed({ readAgainCount: MAX_READ_AGAINS })), { ok: false, code: 'limit_reached' });
  });

  it('counts a missing or bad counter as zero', () => {
    for (const readAgainCount of [null, undefined, Number.NaN, -3]) {
      const result = readAgain(failed({ readAgainCount }));
      assert.ok(result.ok);
      assert.equal(result.update.readAgainCount, 1);
    }
  });
});
