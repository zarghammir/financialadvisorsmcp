import { inflateSync } from 'node:zlib';

import { checkPictureSize } from '../intake/check-picture-size.ts';
import { readImageSize } from '../intake/read-image-size.ts';
import { SinGateRefusedError } from './errors.ts';
import { crc32 } from './redact.ts';

// The page reader's pictures, read without a PNG library (L1 on #520): only the one form the
// reader writes (8-bit RGBA, no interlace, filter 0 on every row, chunks IHDR, IDAT..., IEND).
// The size is checked with intake's rules before anything is inflated, and the inflate is capped
// at exactly the bytes that size needs.

export type DecodedPicture = { width: number; height: number; pixels: Uint8Array };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEAD_BYTES = 33; // signature, then the whole IHDR chunk

const refuse = (reason: string): never => {
  throw new SinGateRefusedError(`a page picture ${reason}`);
};

type Chunk = { type: string; data: Buffer };

const readChunks = (png: Buffer): Chunk[] => {
  const chunks: Chunk[] = [];
  let at = SIGNATURE.length;
  while (at < png.length) {
    if (at + 12 > png.length) refuse('cut short');
    const length = png.readUInt32BE(at);
    if (length > png.length - at - 12) refuse('with a chunk past its end');
    const typed = png.subarray(at + 4, at + 8 + length);
    if (crc32(typed) !== png.readUInt32BE(at + 8 + length)) refuse('with a bad checksum');
    chunks.push({ type: typed.subarray(0, 4).toString('latin1'), data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
};

export const decodeStrictPng = (bytes: Uint8Array, maxImagePixels: number): DecodedPicture => {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png.length < HEAD_BYTES || !SIGNATURE.every((byte, at) => png[at] === byte)) {
    refuse('that is not a PNG');
  }
  const size = readImageSize('png', png.subarray(0, HEAD_BYTES)) ?? refuse('without a size');
  const problem = checkPictureSize(size.width, size.height, maxImagePixels);
  if (problem !== undefined) refuse(`refused by intake (${problem})`);
  const chunks = readChunks(png);
  const types = chunks.map((chunk) => chunk.type).join(',');
  if (!/^IHDR(,IDAT)+,IEND$/.test(types)) refuse('with chunks the reader does not write');
  const header = chunks[0].data;
  // bit depth 8, colour type 6 (RGBA), compression 0, filter 0, no interlace
  if (header.length !== 13 || !header.subarray(8).equals(Buffer.from([8, 6, 0, 0, 0]))) {
    refuse('in a form the reader does not write');
  }
  const { width, height } = size;
  const stride = width * 4 + 1;
  const compressed = Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data));
  let rows: Buffer;
  try {
    rows = inflateSync(compressed, { maxOutputLength: stride * height });
  } catch {
    return refuse('whose pixels do not inflate to its size');
  }
  if (rows.length !== stride * height) refuse('whose pixels do not match its size');
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    if (rows[y * stride] !== 0) refuse('with a row filter the reader does not write');
    pixels.set(rows.subarray(y * stride + 1, (y + 1) * stride), y * width * 4);
  }
  return { width, height, pixels };
};
