import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inflateSync } from 'node:zlib';

import { SinGateRefusedError } from './errors.ts';
import { isClearedPage, type PagePicture, redactCrop, redactPage } from './redact.ts';
import { type PageWord, sinWordIndexes } from './views.ts';

// Synthetic only: CRA's published sample SIN.
const SAMPLE_SIN = '046454286';
const COMB_OF_SAMPLE = [...SAMPLE_SIN].join(' ');
const WIDTH = 400;
const HEIGHT = 80;
const WHITE = 255;

const pageWords = (lines: string[]): PageWord[] =>
  lines.flatMap((line, lineIndex) =>
    line.split(' ').map((text, wordIndex) => ({
      id: `w${lineIndex}-${wordIndex}`,
      text,
      line: `l${lineIndex}`,
      box: [wordIndex * 40 + 5, lineIndex * 20 + 4, wordIndex * 40 + 35, lineIndex * 20 + 16] as const,
    })),
  );

const whitePicture = (words: PageWord[]): PagePicture => ({
  width: WIDTH,
  height: HEIGHT,
  pixels: new Uint8Array(WIDTH * HEIGHT * 4).fill(WHITE),
  words,
});

// reads back what encodePng writes: 8-bit RGBA, filter 0 on every row
const decodePng = (dataUrl: string): { width: number; height: number; pixels: Uint8Array } => {
  const png = Buffer.from(dataUrl.split(',')[1], 'base64');
  let at = 8;
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
    }
    if (type === 'IDAT') data.push(body);
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(data));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const start = y * (width * 4 + 1);
    assert.equal(rows[start], 0);
    pixels.set(rows.subarray(start + 1, start + 1 + width * 4), y * width * 4);
  }
  return { width, height, pixels };
};

// CR-1 on #549: combs read with dividers, borders or uneven pieces (main's SPLIT_SEPARATORS)
const DIVIDED_COMBS: Array<[string, string]> = [
  ['dash words between box groups', '0 4 6 - 4 5 4 - 2 8 6'],
  ['slash words between box groups', '0 4 6 / 4 5 4 / 2 8 6'],
  ['box borders read as words', '| 0 | 4 | 6 | 4 | 5 | 4 | 2 | 8 | 6 |'],
  ['a dash stuck to a digit', '0 4 6- 4 5 4- 2 8 6'],
  ['a bar between two long pieces', '0464542 | 86'],
  ['a slash between two long pieces', '0464542 / 86'],
  ['uneven pieces', '0 46454 2 8 6'],
];

// CR-1 on #549 (B1'): a number just before a comb whose digits and the comb's first boxes are a
// SIN by the rule (synthetic; the old scan took that false window and sent the page)
const NUMBERS_BEFORE_A_COMB: Array<[string, string]> = [
  ['a 7-digit number', '1000005'],
  ['a 6-digit number', '100007'],
  ['a 3-digit number', '103'],
  ['a date-of-birth comb of 8 single boxes', '1 9 5 0 0 1 0 2'],
];

// one line of narrow words, so a 20-word comb fits the page
const narrowWords = (line: string): PageWord[] =>
  line.split(' ').map((text, index) => ({
    id: `w${index}`,
    text,
    line: 'l0',
    box: [index * 18 + 3, 4, index * 18 + 15, 16] as const,
  }));

const pixelAt = (pixels: Uint8Array, x: number, y: number): number[] => [
  ...pixels.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4),
];

const middleOf = (word: PageWord): [number, number] => [
  Math.round((word.box[0] + word.box[2]) / 2),
  Math.round((word.box[1] + word.box[3]) / 2),
];

describe('redactPage', () => {
  it('blacks out every SIN word and nothing else, and registers the page', () => {
    const words = pageWords([`SIN ${SAMPLE_SIN} on file`, 'SIN 0 4 6 4 5 4 2 8 6']);
    const page = redactPage(whitePicture(words));
    const decoded = decodePng(page.dataUrl);
    assert.equal(decoded.width, WIDTH);
    assert.equal(page.wordsBlackedOut, 10);
    const sinWords = words.filter((word) => /^[0-9]+$/.test(word.text));
    const otherWords = words.filter((word) => !/^[0-9]+$/.test(word.text));
    for (const word of sinWords) {
      assert.deepEqual(pixelAt(decoded.pixels, ...middleOf(word)), [0, 0, 0, 255]);
    }
    for (const word of otherWords) {
      assert.deepEqual(pixelAt(decoded.pixels, ...middleOf(word)), [255, 255, 255, 255]);
    }
    assert.equal(isClearedPage(page.dataUrl), true);
  });

  it('keeps the caller’s pixels as they were', () => {
    const picture = whitePicture(pageWords([`SIN ${SAMPLE_SIN}`]));
    redactPage(picture);
    assert.ok(picture.pixels.every((value) => value === WHITE));
  });

  it('refuses a page with no words: a scan fails closed', () => {
    assert.throws(() => redactPage(whitePicture([])), SinGateRefusedError);
  });

  it('refuses pixels that do not match the size', () => {
    const picture = { ...whitePicture(pageWords(['Page 1'])), pixels: new Uint8Array(12) };
    assert.throws(() => redactPage(picture), SinGateRefusedError);
  });

  for (const [name, comb] of DIVIDED_COMBS) {
    it(`blacks out every digit of a comb with ${name}`, () => {
      const words = narrowWords(`SIN ${comb}`);
      const decoded = decodePng(redactPage(whitePicture(words)).dataUrl);
      const digitWords = words.filter((word) => /[0-9]/.test(word.text));
      assert.ok(digitWords.length >= 2);
      for (const word of digitWords) {
        assert.deepEqual(pixelAt(decoded.pixels, ...middleOf(word)), [0, 0, 0, 255]);
      }
    });
  }

  for (const [name, before] of NUMBERS_BEFORE_A_COMB) {
    it(`blacks out every box of a comb with ${name} printed just before it`, () => {
      const words = narrowWords(`Acct ${before} ${COMB_OF_SAMPLE}`);
      const decoded = decodePng(redactPage(whitePicture(words)).dataUrl);
      const combWords = words.slice(-SAMPLE_SIN.length);
      assert.deepEqual(combWords.map((word) => word.text), [...SAMPLE_SIN]);
      for (const word of combWords) {
        assert.deepEqual(pixelAt(decoded.pixels, ...middleOf(word)), [0, 0, 0, 255]);
      }
    });
  }

  // #734: by its row of boxes, not by the reader's line ids
  it('blacks out every box of a comb whose every box came with its own line id', () => {
    const words = narrowWords(`SIN ${COMB_OF_SAMPLE}`).map((word) => ({ ...word, line: word.id }));
    const decoded = decodePng(redactPage(whitePicture(words)).dataUrl);
    for (const word of words.slice(1)) {
      assert.deepEqual(pixelAt(decoded.pixels, ...middleOf(word)), [0, 0, 0, 255]);
    }
  });

  it('refuses a page whose redaction leaves another SIN visible (the after-check)', () => {
    // blacking out 046 454 286 leaves 130 692 544 side by side: a SIN by the rule
    const words = pageWords(['130 046 454 286 692 544']);
    assert.throws(
      () => redactPage(whitePicture(words)),
      (error: unknown) =>
        error instanceof SinGateRefusedError && /still visible after redaction/.test(error.message),
    );
  });

  it('never clears a picture it did not make', () => {
    const page = redactPage(whitePicture(pageWords(['Page 1'])));
    const changed = `${page.dataUrl.slice(0, -4)}AAAA`;
    assert.equal(isClearedPage(changed), false);
  });
});

describe('redactCrop', () => {
  it('blacks out a SIN whose label lies outside the crop', () => {
    // two pieces, so no comb: three short pieces are masked whatever is beside them (#519)
    const words = pageWords(['SIN 046454 286 $']);
    const numbers = words.filter((word) => /^[0-9]+$/.test(word.text));
    // the test's teeth: without its label, money next to it makes the split run no SIN
    assert.equal(sinWordIndexes(words.slice(1)).size, 0);
    const crop = redactCrop(whitePicture(words), { left: 40, top: 0, right: 200, bottom: 20 });
    const decoded = decodePng(crop.dataUrl);
    assert.equal(crop.wordsBlackedOut, 2);
    for (const word of numbers) {
      const [x, y] = middleOf(word);
      const at = (y * decoded.width + (x - 40)) * 4;
      assert.deepEqual([...decoded.pixels.subarray(at, at + 4)], [0, 0, 0, 255]);
    }
    assert.equal(isClearedPage(crop.dataUrl), true);
  });

  it('blacks out a SIN word the crop edge cuts through', () => {
    const words = pageWords([`SIN ${SAMPLE_SIN}`]);
    const crop = redactCrop(whitePicture(words), { left: 0, top: 0, right: 60, bottom: 20 });
    const decoded = decodePng(crop.dataUrl);
    const at = (10 * decoded.width + 50) * 4;
    assert.deepEqual([...decoded.pixels.subarray(at, at + 4)], [0, 0, 0, 255]);
  });

  it('refuses a crop whose own words show a SIN the whole page does not', () => {
    // on the page, money beside the split run makes it no SIN; the crop leaves the money out
    const words = pageWords(['130692 544 $']);
    assert.doesNotThrow(() => redactPage(whitePicture(words)));
    assert.throws(
      () => redactCrop(whitePicture(words), { left: 0, top: 0, right: 80, bottom: 20 }),
      (error: unknown) =>
        error instanceof SinGateRefusedError && /still visible in the crop/.test(error.message),
    );
  });

  it('refuses a crop outside its page, and one with no words', () => {
    const picture = whitePicture(pageWords(['Page 1']));
    assert.throws(() => redactCrop(picture, { left: 0, top: 0, right: WIDTH + 1, bottom: 10 }), SinGateRefusedError);
    assert.throws(() => redactCrop(picture, { left: 300, top: 60, right: 390, bottom: 79 }), SinGateRefusedError);
  });
});
