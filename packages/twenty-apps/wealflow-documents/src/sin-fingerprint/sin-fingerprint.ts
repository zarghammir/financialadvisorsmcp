import { createHmac, timingSafeEqual } from 'node:crypto';

// #671: a SIN's fingerprint is the reader's keyed hash of a whole SIN, under a key only the reader
// holds. It comes as letters a to p for 0 to f, so no run of it can pass a SIN check, with the id
// of the key that made it. The app never sees the key and can't make or reverse one.
export type SinFingerprint = { keyId: string; hash: string };

export const KEY_ID_SHAPE = /^[a-p]{8}$/;
export const HASH_SHAPE = /^[a-p]{64}$/;
const SEALED_SHAPE = /^([a-p]{8})\.([a-p]{64})\.([a-p]{64})$/;

export const isSinFingerprint = (value: unknown): value is SinFingerprint => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { keyId, hash, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof keyId === 'string' &&
    KEY_ID_SHAPE.test(keyId) &&
    typeof hash === 'string' &&
    HASH_SHAPE.test(hash)
  );
};

const asLetters = (hex: string): string => hex.replace(/[0-9a-f]/g, (digit) => 'abcdefghijklmnop'[parseInt(digit, 16)]);

// Bound to the record it is stored on: a fingerprint copied onto another record fails its seal, so
// a write by hand can't make a document or person match someone else.
const seal = (recordId: string, fingerprint: SinFingerprint, sealKey: string): string =>
  asLetters(
    createHmac('sha256', sealKey)
      .update(JSON.stringify(['wealflow-sin-fingerprint-v1', recordId, fingerprint.keyId, fingerprint.hash]))
      .digest('hex'),
  );

export const sealFingerprint = (recordId: string, fingerprint: SinFingerprint, sealKey: string): string =>
  `${fingerprint.keyId}.${fingerprint.hash}.${seal(recordId, fingerprint, sealKey)}`;

// The stored value, only when its seal holds for this record; anything else counts as no fingerprint.
export const readSealedFingerprint = (
  recordId: string,
  stored: unknown,
  sealKey: string | undefined,
): SinFingerprint | undefined => {
  if (sealKey === undefined || typeof stored !== 'string') return undefined;
  const match = SEALED_SHAPE.exec(stored);
  if (match === null) return undefined;
  const fingerprint = { keyId: match[1], hash: match[2] };
  const expected = Buffer.from(seal(recordId, fingerprint, sealKey));
  const given = Buffer.from(match[3]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? fingerprint : undefined;
};

// 'unknown' whenever either is missing or the keys differ: a missing fingerprint never means a different SIN.
export const compareFingerprints = (
  left: SinFingerprint | undefined,
  right: SinFingerprint | undefined,
): 'same' | 'different' | 'unknown' => {
  if (left === undefined || right === undefined || left.keyId !== right.keyId) return 'unknown';
  return left.hash === right.hash ? 'same' : 'different';
};

// One SIN on a page: its fingerprint and the page words it was printed in.
export type PageFingerprint = SinFingerprint & { wordIndexes: readonly number[] };
