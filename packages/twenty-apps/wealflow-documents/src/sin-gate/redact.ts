import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

import { SinGateRefusedError } from './errors.ts';
import { type PageWord, sinWordIndexes } from './views.ts';

// The only way a page picture may leave: redactPage blacks out every word a SIN shows in, then
// the after-check reads the words still visible and refuses the page on any SIN-shaped run.
// The README says what the after-check cannot see.

export type PagePicture = {
  width: number;
  height: number;
  // RGBA, 4 bytes a pixel, rows top to bottom
  pixels: Uint8Array;
  words: readonly PageWord[];
};

export type GatedPage = {
  readonly dataUrl: string;
  readonly wordsBlackedOut: number;
};

const MARGIN_PIXELS = 2;
// a long-running server forgets the oldest; a forgotten page is refused, never sent
const MAX_CLEARED_PAGES = 512;
const DATA_URL_PREFIX = 'data:image/png;base64,';
const CLEARED_PAGES = new Set<string>();

const digest = (base64: string): string => createHash('sha256').update(base64).digest('hex');

const register = (base64: string): void => {
  CLEARED_PAGES.add(digest(base64));
  if (CLEARED_PAGES.size > MAX_CLEARED_PAGES) {
    const oldest = CLEARED_PAGES.values().next().value;
    if (oldest !== undefined) CLEARED_PAGES.delete(oldest);
  }
};

export const isClearedPage = (text: string): boolean => {
  const base64 = text.startsWith(DATA_URL_PREFIX) ? text.slice(DATA_URL_PREFIX.length) : text;
  return CLEARED_PAGES.has(digest(base64));
};

type Box = { left: number; top: number; right: number; bottom: number };

const paddedBox = (picture: PagePicture, word: PageWord): Box => {
  const [left, top, right, bottom] = word.box;
  return {
    left: Math.max(0, Math.floor(left) - MARGIN_PIXELS),
    top: Math.max(0, Math.floor(top) - MARGIN_PIXELS),
    right: Math.min(picture.width, Math.ceil(right) + MARGIN_PIXELS),
    bottom: Math.min(picture.height, Math.ceil(bottom) + MARGIN_PIXELS),
  };
};

const paintBlack = (pixels: Uint8Array, width: number, box: Box): void => {
  for (let y = box.top; y < box.bottom; y += 1) {
    for (let x = box.left; x < box.right; x += 1) {
      pixels.set([0, 0, 0, 255], (y * width + x) * 4);
    }
  }
};

const isBlack = (pixels: Uint8Array, width: number, box: Box): boolean => {
  for (let y = box.top; y < box.bottom; y += 1) {
    for (let x = box.left; x < box.right; x += 1) {
      const at = (y * width + x) * 4;
      if (pixels[at] !== 0 || pixels[at + 1] !== 0 || pixels[at + 2] !== 0) return false;
    }
  }
  return true;
};

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

export const crc32 = (bytes: Uint8Array): number => {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, checksum]);
};

// 8-bit RGBA, no interlace, filter 0 on every row
export const encodePng = (width: number, height: number, pixels: Uint8Array): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    rows.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', new Uint8Array()),
  ]);
};

const assertPicture = (picture: PagePicture): void => {
  const { width, height } = picture;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new SinGateRefusedError('a page picture with no size');
  }
  if (picture.pixels.length !== width * height * 4) {
    throw new SinGateRefusedError('a page picture whose pixels do not match its size');
  }
  // a scan has no text layer, so nothing here could find its SIN
  if (picture.words.length === 0) throw new SinGateRefusedError('a page with no words');
};

// the SIN words, read on the whole page: a crop alone loses the label and the straddling words.
// `alsoMarked`: words another reader already masked, whose text no longer shows the SIN.
const markedOnPage = (picture: PagePicture, alsoMarked: ReadonlySet<number> = new Set()): Set<number> => {
  if (![...alsoMarked].every((index) => Number.isInteger(index) && index >= 0 && index < picture.words.length)) {
    throw new SinGateRefusedError('a marked word that is not on the page');
  }
  const marked = new Set([...sinWordIndexes(picture.words), ...alsoMarked]);
  const visible = picture.words.filter((_, index) => !marked.has(index));
  if (sinWordIndexes(visible).size > 0) {
    throw new SinGateRefusedError('a SIN-shaped run still visible after redaction');
  }
  return marked;
};

const blackOutAndEncode = (picture: PagePicture, marked: Set<number>): GatedPage => {
  const pixels = Uint8Array.from(picture.pixels);
  const boxes = [...marked].map((index) => paddedBox(picture, picture.words[index]));
  boxes.forEach((box) => paintBlack(pixels, picture.width, box));
  if (!boxes.every((box) => isBlack(pixels, picture.width, box))) {
    throw new SinGateRefusedError('a SIN word not blacked out');
  }
  const base64 = encodePng(picture.width, picture.height, pixels).toString('base64');
  register(base64);
  return Object.freeze({ dataUrl: DATA_URL_PREFIX + base64, wordsBlackedOut: marked.size });
};

export const redactPage = (
  picture: PagePicture,
  alsoMarked: ReadonlySet<number> = new Set(),
): GatedPage => {
  assertPicture(picture);
  return blackOutAndEncode(picture, markedOnPage(picture, alsoMarked));
};

export type CropRectangle = { left: number; top: number; right: number; bottom: number };

// A part of a page (#527's crops). Every word touching the rectangle comes along, clipped.
export const redactCrop = (picture: PagePicture, rectangle: CropRectangle): GatedPage => {
  assertPicture(picture);
  const { left, top, right, bottom } = rectangle;
  const inside =
    [left, top, right, bottom].every(Number.isInteger) &&
    left >= 0 &&
    top >= 0 &&
    right <= picture.width &&
    bottom <= picture.height &&
    left < right &&
    top < bottom;
  if (!inside) throw new SinGateRefusedError('a crop outside its page');
  const markedOnWholePage = markedOnPage(picture);
  const width = right - left;
  const height = bottom - top;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = ((top + y) * picture.width + left) * 4;
    pixels.set(picture.pixels.subarray(from, from + width * 4), y * width * 4);
  }
  const words: PageWord[] = [];
  const marked = new Set<number>();
  picture.words.forEach((word, index) => {
    const [x0, y0, x1, y1] = word.box;
    if (x1 <= left || x0 >= right || y1 <= top || y0 >= bottom) return;
    if (markedOnWholePage.has(index)) marked.add(words.length);
    words.push({ ...word, box: [x0 - left, y0 - top, x1 - left, y1 - top] });
  });
  if (words.length === 0) throw new SinGateRefusedError('a crop with no words');
  const crop = { width, height, pixels, words };
  // the crop's own reading too: what it shows must be clean on its own
  const visible = words.filter((_, index) => !marked.has(index));
  if (sinWordIndexes(visible).size > 0) {
    throw new SinGateRefusedError('a SIN-shaped run still visible in the crop');
  }
  return blackOutAndEncode(crop, marked);
};
