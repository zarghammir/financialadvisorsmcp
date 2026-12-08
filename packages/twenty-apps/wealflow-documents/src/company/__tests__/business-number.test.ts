import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normalizeBusinessNumber } from '../business-number.ts';

// Synthetic only: made-up numbers, not real companies.
describe('company business number (#619)', () => {
  it('accepts nine digits, or nine digits with a program and account', () => {
    assert.deepEqual(normalizeBusinessNumber('123456789'), { ok: true, value: '123456789' });
    assert.deepEqual(normalizeBusinessNumber('123456789RC0001'), { ok: true, value: '123456789RC0001' });
  });

  it('writes it one way: no spaces or dashes, program in capitals', () => {
    assert.deepEqual(normalizeBusinessNumber(' 123 456 789 rc 0001 '), { ok: true, value: '123456789RC0001' });
    assert.deepEqual(normalizeBusinessNumber('123-456-789-RT-0002'), { ok: true, value: '123456789RT0002' });
  });

  it('reads an empty value as no number, so two companies without one never clash', () => {
    for (const raw of [null, undefined, '', '   ']) {
      assert.deepEqual(normalizeBusinessNumber(raw), { ok: true, value: null }, String(raw));
    }
  });

  it('refuses anything else', () => {
    for (const raw of [
      '12345678',
      '1234567890',
      '123456789R0001',
      '123456789RCX0001',
      '123456789RC001',
      '123456789RC00001',
      '12345678ARC0001',
      '123456789١٢',
      123456789,
    ]) {
      assert.deepEqual(normalizeBusinessNumber(raw), { ok: false }, String(raw));
    }
  });

  it('refuses letters that only become A-Z when upper-cased', () => {
    for (const raw of ['123456789ﬀ0001', '123456789ıC0001', '123456789ſT0001', '123456789ＲＣ0001']) {
      assert.deepEqual(normalizeBusinessNumber(raw), { ok: false }, raw);
    }
  });
});
