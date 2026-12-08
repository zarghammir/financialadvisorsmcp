import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkStoredFile, type StoredFileFacts } from '../check-stored-file.ts';
import { INTAKE_LIMIT_DEFAULTS } from '../intake-limits.ts';
import {
  makeIsoMediaHead,
  makeJpeg,
  makePdf,
  makePng,
  makeWindowsExecutable,
  makeZipBomb,
} from './fixtures.ts';

const LIMITS = { ...INTAKE_LIMIT_DEFAULTS };

const factsFor = (fileName: string, content: Uint8Array): StoredFileFacts => ({
  fileName,
  sizeInBytes: content.length,
  head: content,
  isOverUploadCap: false,
});

const reasonOf = (facts: StoredFileFacts): string => {
  const verdict = checkStoredFile(facts, LIMITS);
  return verdict.accepted ? `accepted:${verdict.kind}` : verdict.reason;
};

describe('checkStoredFile', () => {
  it('accepts a PDF, a JPEG and a PNG whose names agree with their bytes', () => {
    assert.equal(reasonOf(factsFor('t1-2025.pdf', makePdf())), 'accepted:pdf');
    assert.equal(reasonOf(factsFor('noa.jpg', makeJpeg(2000, 3000))), 'accepted:jpeg');
    assert.equal(reasonOf(factsFor('scan.png', makePng(2000, 3000))), 'accepted:png');
  });

  it('rejects a 0-byte file as empty', () => {
    assert.equal(reasonOf(factsFor('t1.pdf', new Uint8Array(0))), 'empty');
  });

  it('rejects a renamed executable by its bytes, whatever its name says', () => {
    for (const name of ['invoice.pdf', 'photo.jpg', 'scan.png', 'no-extension']) {
      assert.equal(reasonOf(factsFor(name, makeWindowsExecutable())), 'unsupported_type');
    }
  });

  it('refuses a HEIC photo by its bytes with its own reason and a way forward (#515)', () => {
    for (const brand of ['heic', 'heix', 'mif1']) {
      for (const name of ['photo.heic', 'photo.jpg', 'photo.pdf', 'no-extension']) {
        const verdict = checkStoredFile(factsFor(name, makeIsoMediaHead(brand)), LIMITS);
        assert.equal(verdict.accepted ? undefined : verdict.reason, 'heic_not_supported', `${brand} named ${name}`);
        assert.match(verdict.accepted ? '' : verdict.message, /JPEG/);
      }
    }
  });

  it('keeps the generic reason for other ISO media files: a video, an AVIF', () => {
    for (const brand of ['isom', 'mp42', 'avif']) {
      assert.equal(reasonOf(factsFor('clip.mov', makeIsoMediaHead(brand, ['isom']))), 'unsupported_type', brand);
    }
  });

  it('rejects a zip bomb as an unsupported type without inflating it', () => {
    const bomb = makeZipBomb(10 * 1024 * 1024);
    assert.ok(bomb.length < 64 * 1024, 'the bomb is small on disk');
    assert.equal(reasonOf(factsFor('t2.pdf', bomb)), 'unsupported_type');
    assert.equal(reasonOf(factsFor('archive.zip', bomb)), 'unsupported_type');
  });

  it('rejects a real picture renamed to .pdf as a type mismatch', () => {
    const verdict = checkStoredFile(factsFor('t1.pdf', makePng(800, 600)), LIMITS);
    assert.deepEqual(verdict.accepted ? undefined : verdict.reason, 'type_mismatch');
    assert.match(verdict.accepted ? '' : verdict.message, /says PDF, but it is a PNG/);
  });

  it('rejects a file over the size limit with the sizes in plain words', () => {
    const verdict = checkStoredFile(
      { ...factsFor('t1.pdf', makePdf()), sizeInBytes: LIMITS.maxFileBytes + 1 },
      LIMITS,
    );
    assert.equal(verdict.accepted ? undefined : verdict.reason, 'too_large');
    assert.match(verdict.accepted ? '' : verdict.message, /The limit is 50 MB\./);
    assert.equal(
      reasonOf({ ...factsFor('t1.pdf', makePdf()), sizeInBytes: LIMITS.maxFileBytes }),
      'accepted:pdf',
    );
  });

  it('rejects a picture over the pixel limit and accepts one exactly at it', () => {
    assert.equal(reasonOf(factsFor('big.png', makePng(10_000, 5_001))), 'image_too_large');
    assert.equal(reasonOf(factsFor('edge.png', makePng(10_000, 5_000))), 'accepted:png');
    assert.equal(reasonOf(factsFor('big.jpg', makeJpeg(65_535, 1_000))), 'image_too_large');
  });

  it('finds a JPEG frame header behind 70 KB of metadata', () => {
    assert.equal(reasonOf(factsFor('phone.jpg', makeJpeg(4032, 3024, 70 * 1024))), 'accepted:jpeg');
  });

  it('rejects a picture whose size is not in the bytes read', () => {
    const cutJpeg = makeJpeg(4032, 3024, 70 * 1024).subarray(0, 4096);
    assert.equal(reasonOf({ ...factsFor('cut.jpg', cutJpeg), sizeInBytes: 900_000 }), 'image_size_unreadable');
    assert.equal(reasonOf(factsFor('cut.png', makePng(10, 10).subarray(0, 20))), 'image_size_unreadable');
  });

  it('rejects a picture with a zero side, as main does', () => {
    assert.equal(reasonOf(factsFor('flat.jpg', makeJpeg(65_535, 0))), 'image_size_unreadable');
    assert.equal(reasonOf(factsFor('thin.png', makePng(0, 1000))), 'image_size_unreadable');
  });

  it('refuses the picture shapes main refuses, at both edges', () => {
    assert.equal(reasonOf(factsFor('tall.png', makePng(1000, 12_500))), 'accepted:png');
    assert.equal(reasonOf(factsFor('taller.png', makePng(1000, 12_501))), 'image_wrong_shape');
    assert.equal(reasonOf(factsFor('wide.png', makePng(5000, 97))), 'accepted:png');
    assert.equal(reasonOf(factsFor('wider.png', makePng(5000, 96))), 'image_wrong_shape');
  });

  it('fails closed on a stored size that is not a whole, finite number of bytes', () => {
    for (const sizeInBytes of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      assert.equal(reasonOf({ ...factsFor('t1.pdf', makePdf()), sizeInBytes }), 'file_unreadable');
    }
  });

  it('rejects a file over the upload cap before looking at its type', () => {
    assert.equal(
      reasonOf({ ...factsFor('t1.pdf', makePdf()), isOverUploadCap: true }),
      'too_many_at_once',
    );
  });
});
