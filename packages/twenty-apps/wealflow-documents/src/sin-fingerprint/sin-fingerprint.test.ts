import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { holdsSin } from '../sin-gate/holds-sin.ts';
import {
  compareFingerprints,
  isSinFingerprint,
  readSealedFingerprint,
  sealFingerprint,
  type SinFingerprint,
} from './sin-fingerprint.ts';

// Made-up fingerprints: letters only, as the reader sends them. No SIN is needed to test a seal.
const SEAL_KEY = 's'.repeat(32);
const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
const OTHER: SinFingerprint = { keyId: 'abcdefgh', hash: 'a'.repeat(64) };

describe('a SIN fingerprint', () => {
  it('takes only letters a to p in the reader’s two fields', () => {
    assert.ok(isSinFingerprint(FILER));
    for (const bad of [
      { ...FILER, hash: `${'p'.repeat(63)}1` },
      { ...FILER, hash: 'p'.repeat(63) },
      { ...FILER, keyId: 'abcdefgz' },
      { ...FILER, group: 'g-1' },
      'abcdefgh',
      null,
    ]) {
      assert.equal(isSinFingerprint(bad), false, JSON.stringify(bad));
    }
  });

  it('is stored sealed to its record and read back only there', () => {
    const stored = sealFingerprint('document-1', FILER, SEAL_KEY);
    assert.deepEqual(readSealedFingerprint('document-1', stored, SEAL_KEY), FILER);
    // copied onto another record, or written with another key, it counts as none
    assert.equal(readSealedFingerprint('document-2', stored, SEAL_KEY), undefined);
    assert.equal(readSealedFingerprint('document-1', stored, 't'.repeat(32)), undefined);
    assert.equal(readSealedFingerprint('document-1', stored, undefined), undefined);
  });

  it('counts a changed hash, key id or seal as none', () => {
    const stored = sealFingerprint('document-1', FILER, SEAL_KEY);
    const [keyId, hash, seal] = stored.split('.');
    for (const changed of [
      `${keyId}.${OTHER.hash}.${seal}`,
      `abcdefgg.${hash}.${seal}`,
      `${keyId}.${hash}.${seal.slice(1)}a`,
      `${keyId}.${hash}`,
      `${stored}.`,
      42,
      null,
    ]) {
      assert.equal(readSealedFingerprint('document-1', changed, SEAL_KEY), undefined, String(changed));
    }
  });

  it('holds no digit, so no run of it can pass a SIN check', () => {
    const stored = sealFingerprint('document-1', FILER, SEAL_KEY);
    assert.match(stored, /^[a-p.]+$/);
    assert.equal(/[0-9]{9}/.test(stored), false);
    assert.equal(holdsSin(stored), false);
  });

  it('is the same SIN only for equal hashes under one key; anything missing is unknown, never different', () => {
    assert.equal(compareFingerprints(FILER, { ...FILER }), 'same');
    assert.equal(compareFingerprints(FILER, OTHER), 'different');
    assert.equal(compareFingerprints(FILER, { ...FILER, keyId: 'hgfedcba' }), 'unknown');
    assert.equal(compareFingerprints(FILER, undefined), 'unknown');
    assert.equal(compareFingerprints(undefined, undefined), 'unknown');
  });
});
