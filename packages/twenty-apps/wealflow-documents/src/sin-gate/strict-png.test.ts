import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';

import { crc32, encodePng } from './redact.ts';
import { decodeStrictPng } from './strict-png.ts';

const MAX_PIXELS = 50_000_000;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const chunk = (type: string, data: Buffer): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, checksum]);
};

const header = (width: number, height: number, form = [8, 6, 0, 0, 0]): Buffer => {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set(form, 8);
  return data;
};

const build = (width: number, height: number, rows: Buffer, options: { form?: number[]; extra?: Buffer } = {}): Buffer =>
  Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header(width, height, options.form)),
    ...(options.extra ? [options.extra] : []),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);

const rowsOf = (width: number, height: number, filter = 0): Buffer => {
  const rows = Buffer.alloc(height * (width * 4 + 1), 200);
  for (let y = 0; y < height; y += 1) rows[y * (width * 4 + 1)] = filter;
  return rows;
};

describe('the strict PNG reader', () => {
  it('reads back what the redactor writes, pixel for pixel', () => {
    const pixels = new Uint8Array(40 * 30 * 4).map((_, at) => at % 251);
    const decoded = decodeStrictPng(encodePng(40, 30, pixels), MAX_PIXELS);
    assert.deepEqual([decoded.width, decoded.height], [40, 30]);
    assert.deepEqual(decoded.pixels, pixels);
  });

  it('refuses a size intake refuses, before inflating anything', () => {
    // a header for 100,000 x 100,000 pixels over an IDAT that is not even zlib
    const huge = Buffer.concat([
      SIGNATURE,
      chunk('IHDR', header(100_000, 100_000)),
      chunk('IDAT', Buffer.from('not zlib')),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    assert.throws(() => decodeStrictPng(huge, MAX_PIXELS), /refused by intake \(too_large\)/);
  });

  it('refuses pixels that inflate past the size', () => {
    const tooMany = Buffer.concat([rowsOf(40, 30), Buffer.alloc(1_000)]);
    assert.throws(() => decodeStrictPng(build(40, 30, tooMany), MAX_PIXELS), /do not inflate to its size/);
  });

  it('refuses pixels that stop short of the size', () => {
    assert.throws(() => decodeStrictPng(build(40, 30, rowsOf(40, 29)), MAX_PIXELS), /do not match its size/);
  });

  it('refuses a row filter other than 0', () => {
    assert.throws(() => decodeStrictPng(build(40, 30, rowsOf(40, 30, 1)), MAX_PIXELS), /row filter/);
  });

  it('refuses any other form: colour type, bit depth, interlace', () => {
    for (const form of [[8, 2, 0, 0, 0], [16, 6, 0, 0, 0], [8, 6, 0, 0, 1]]) {
      assert.throws(() => decodeStrictPng(build(40, 30, rowsOf(40, 30), { form }), MAX_PIXELS), /form the reader/);
    }
  });

  it('refuses a chunk the reader does not write', () => {
    const extra = chunk('tEXt', Buffer.from('Comment\0hello'));
    assert.throws(() => decodeStrictPng(build(40, 30, rowsOf(40, 30), { extra }), MAX_PIXELS), /chunks the reader/);
  });

  it('refuses a bad checksum, a cut file and a non-PNG', () => {
    const good = encodePng(40, 30, new Uint8Array(40 * 30 * 4));
    const flipped = Buffer.from(good);
    flipped[flipped.length - 20] ^= 0xff;
    assert.throws(() => decodeStrictPng(flipped, MAX_PIXELS), /checksum|chunk past its end/);
    assert.throws(() => decodeStrictPng(good.subarray(0, good.length - 6), MAX_PIXELS), /cut short|past its end/);
    assert.throws(() => decodeStrictPng(Buffer.from('GIF89a and more bytes than thirty three'), MAX_PIXELS), /not a PNG/);
  });
});
