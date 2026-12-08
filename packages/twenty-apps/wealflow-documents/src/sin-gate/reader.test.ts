import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { inflateSync } from 'node:zlib';

import { INTAKE_LIMIT_DEFAULTS } from '../intake/intake-limits.ts';
import { READER_DESTINATION, sendsUnmasked } from './destinations.ts';
import {
  DocumentRefusedError,
  gateRequest,
  MAX_SHOWN_PAGES,
  readPages,
  TOO_MANY_PAGES_TO_SHOW,
  TOO_MANY_PAGES_TO_SHOW_SENTENCE,
} from './gate.ts';
import { ReaderTimeoutError } from './reader-protocol.ts';
import { READER_SECRET_VARIABLE, READER_SOCKET_VARIABLE } from './reader-variables.ts';
import { encodePng, isClearedPage } from './redact.ts';
import { SIN_TOKEN } from './sin-rule.ts';
import { askReader } from './transport.ts';

// A stand-in for main's pages_helper.py on a real Unix socket, in a 0700 folder of this user's.
// Synthetic only: CRA's published sample SIN.

const SECRET = 'k'.repeat(32);
const SAMPLE_SIN = ['046', '454', '286'];
const WIDTH = 400;
const HEIGHT = 300;
const QUIET = { info: () => {} };

type Proof = 'right' | 'wrong' | 'short' | 'none';
type Answer = (header: { first: number; last: number }) => Buffer | 'hold';
type Seen = { connections: number; bytesAfterNonce: number };

const frame = (payload: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload]);
};

const okAnswer = (meta: unknown, pngs: Buffer[]): Buffer =>
  Buffer.concat([Buffer.from([0]), frame(Buffer.from(JSON.stringify(meta))), ...pngs.map(frame)]);

const refusedAnswer = (code: string): Buffer => Buffer.concat([Buffer.from([1]), frame(Buffer.from(code))]);

const startHelper = async (proof: Proof, answer: Answer): Promise<{ path: string; seen: Seen; stop: () => Promise<void> }> => {
  const folder = mkdtempSync('/tmp/wfr-');
  chmodSync(folder, 0o700);
  const path = join(folder, 's');
  const seen: Seen = { connections: 0, bytesAfterNonce: 0 };
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => {
    sockets.push(socket);
    seen.connections += 1;
    let buffer = Buffer.alloc(0);
    let proved = false;
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!proved) {
        if (buffer.length < 32) return;
        const nonce = buffer.subarray(0, 32);
        buffer = buffer.subarray(32);
        proved = true;
        const mac = createHmac('sha256', SECRET).update('wealflow-reader-v1').update(nonce).digest();
        if (proof === 'right') socket.write(mac);
        if (proof === 'wrong') socket.write(randomBytes(32));
        if (proof === 'short') socket.end(mac.subarray(0, 16));
      }
      seen.bytesAfterNonce = buffer.length;
      if (buffer.length < 4) return;
      const headerLength = buffer.readUInt32BE(0);
      if (buffer.length < 8 + headerLength) return;
      const fileLength = buffer.readUInt32BE(4 + headerLength);
      if (buffer.length < 8 + headerLength + fileLength) return;
      const reply = answer(JSON.parse(buffer.subarray(4, 4 + headerLength).toString()));
      if (reply !== 'hold') socket.end(reply);
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    path,
    seen,
    stop: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(folder, { recursive: true, force: true });
    },
  };
};

// a white page with the words drawn as grey blocks, so a blacked-out word reads black
const pageWithWords = (boxes: number[][]): Buffer => {
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4).fill(255);
  for (const [x0, y0, x1, y1] of boxes) {
    for (let y = Math.floor(y0 * HEIGHT); y < Math.ceil(y1 * HEIGHT); y += 1) {
      for (let x = Math.floor(x0 * WIDTH); x < Math.ceil(x1 * WIDTH); x += 1) {
        pixels.set([128, 128, 128, 255], (y * WIDTH + x) * 4);
      }
    }
  }
  return encodePng(WIDTH, HEIGHT, pixels);
};

const word = (id: string, text: string, line: string, left: number, top: number, masked = false) => ({
  id,
  text,
  line,
  box: [left, top, left + 0.08, top + 0.04],
  masked,
});

// the helper missed the SIN on line 1 (its text shows), and masked the one on line 2
const WORDS = [
  word('1', 'Social', '1', 0.05, 0.1),
  word('2', 'insurance', '1', 0.15, 0.1),
  word('3', 'number', '1', 0.25, 0.1),
  word('4', SAMPLE_SIN[0], '1', 0.35, 0.1),
  word('5', SAMPLE_SIN[1], '1', 0.45, 0.1),
  word('6', SAMPLE_SIN[2], '1', 0.55, 0.1),
  word('7', 'Spouse', '2', 0.05, 0.3),
  word('8', SIN_TOKEN, '2', 0.15, 0.3, true),
  word('9', 'Statement', '3', 0.05, 0.6),
];

const shownPage = (pageNumber: number) => {
  const png = pageWithWords(WORDS.map((entry) => entry.box));
  return { meta: { pageNumber, source: 'text', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: png.length, words: WORDS }, png };
};

const decodeDataUrl = (dataUrl: string): Uint8Array => {
  const png = Buffer.from(dataUrl.split(',')[1], 'base64');
  let at = 8;
  const data: Buffer[] = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    if (png.subarray(at + 4, at + 8).toString() === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const rows = inflateSync(Buffer.concat(data));
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    pixels.set(rows.subarray(y * (WIDTH * 4 + 1) + 1, (y + 1) * (WIDTH * 4 + 1)), y * WIDTH * 4);
  }
  return pixels;
};

const pixelAt = (pixels: Uint8Array, box: number[]): number[] => {
  const x = Math.floor(((box[0] + box[2]) / 2) * WIDTH);
  const y = Math.floor(((box[1] + box[3]) / 2) * HEIGHT);
  return [...pixels.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3)];
};

const FILE = Buffer.from('%PDF-1.7 synthetic');
const request = (firstPage = 1, lastPage = 2) => ({ requestId: 'req-1', file: FILE, firstPage, lastPage });

describe('readPages through the page reader', () => {
  let helper: Awaited<ReturnType<typeof startHelper>> | undefined;
  const saved = { socket: process.env[READER_SOCKET_VARIABLE], secret: process.env[READER_SECRET_VARIABLE] };

  const useHelper = async (proof: Proof, answer: Answer) => {
    helper = await startHelper(proof, answer);
    process.env[READER_SOCKET_VARIABLE] = helper.path;
    return helper;
  };

  beforeEach(() => {
    process.env[READER_SECRET_VARIABLE] = SECRET;
  });

  afterEach(async () => {
    await helper?.stop();
    helper = undefined;
    process.env[READER_SOCKET_VARIABLE] = saved.socket;
    process.env[READER_SECRET_VARIABLE] = saved.secret;
    if (saved.socket === undefined) delete process.env[READER_SOCKET_VARIABLE];
    if (saved.secret === undefined) delete process.env[READER_SECRET_VARIABLE];
  });

  it('shows each page blacked out again, words masked, boxes as fractions', async () => {
    const page = shownPage(1);
    await useHelper('right', () =>
      okAnswer({ pageCount: 2, pages: [page.meta, { pageNumber: 2, refused: 'no_words' }] }, [page.png]),
    );
    const result = await readPages(request(), { logger: QUIET });
    assert.equal(result.pageCount, 2);
    assert.deepEqual(result.refusedPages, [2]);
    // #977: the reader's own code is kept beside the page
    assert.deepEqual(result.refusals, [{ pageNumber: 2, stage: 'reader', code: 'no_words', shape: '' }]);
    const [shown] = result.pages;
    assert.equal(shown.pageNumber, 1);
    assert.ok(isClearedPage(shown.dataUrl));
    assert.deepEqual(
      shown.words.map((entry) => entry.text),
      ['Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN, 'Spouse', SIN_TOKEN, 'Statement'],
    );
    assert.deepEqual(
      [shown.words[8].boxX, shown.words[8].boxY, shown.words[8].boxWidth, shown.words[8].boxHeight].map((value) =>
        Number(value.toFixed(6)),
      ),
      [0.05, 0.6, 0.08, 0.04],
    );
    const pixels = decodeDataUrl(shown.dataUrl);
    for (const index of [3, 4, 5, 7]) assert.deepEqual(pixelAt(pixels, WORDS[index].box), [0, 0, 0], `word ${index}`);
    assert.deepEqual(pixelAt(pixels, WORDS[8].box), [128, 128, 128]);
  });

  // #714: the reader marks words it saw no ink for (white on white, tiny, off the page, invisible)
  it('keeps the reader’s hidden flag on each word, and still blacks out a hidden SIN', async () => {
    const hiddenAt = new Set([3, 4, 5, 8]);
    const page = shownPage(1);
    const words = WORDS.map((entry, index) => (index === 0 ? entry : { ...entry, hidden: hiddenAt.has(index) }));
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [{ ...page.meta, words }] }, [page.png]));
    const [shown] = (await readPages(request(1, 1), { logger: QUIET })).pages;
    assert.deepEqual(
      shown.words.map((entry) => entry.hidden),
      WORDS.map((_, index) => hiddenAt.has(index)),
    );
    assert.deepEqual(
      shown.words.map((entry) => entry.text),
      ['Social', 'insurance', 'number', SIN_TOKEN, SIN_TOKEN, SIN_TOKEN, 'Spouse', SIN_TOKEN, 'Statement'],
    );
    const pixels = decodeDataUrl(shown.dataUrl);
    for (const index of [3, 4, 5, 7]) assert.deepEqual(pixelAt(pixels, WORDS[index].box), [0, 0, 0], `word ${index}`);
  });

  // #734: a comb whose every box came with its own line id, no label
  it('blacks out and masks a comb whose every box has its own line id', async () => {
    const boxes = [...SAMPLE_SIN.join('')].map((digit, index) => word(`b${index}`, digit, `b${index}`, 0.05 + index * 0.09, 0.2));
    const png = pageWithWords(boxes.map((entry) => entry.box));
    const meta = { pageNumber: 1, source: 'text', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: png.length, words: boxes };
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [meta] }, [png]));
    const [shown] = (await readPages(request(1, 1), { logger: QUIET })).pages;
    assert.ok(shown.words.every((entry) => entry.text === SIN_TOKEN));
    const pixels = decodeDataUrl(shown.dataUrl);
    for (const entry of boxes) assert.deepEqual(pixelAt(pixels, entry.box), [0, 0, 0]);
  });

  // #774 pins what the app does today: it blacks out words, not ink. A SIN the reader never read
  // leaves the page cleared, its ink as drawn; the fix is in the reader, which reads that ink.
  it('shows a page whose SIN ink the reader did not read, that ink left as drawn', async () => {
    const title = word('1', 'Total', '1', 0.05, 0.1);
    const unreadSin = [0.6, 0.85, 0.85, 0.89];
    const png = pageWithWords([title.box, unreadSin]);
    const meta = { pageNumber: 1, source: 'ocr', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: png.length, words: [title] };
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [meta] }, [png]));
    const result = await readPages(request(1, 1), { logger: QUIET });
    assert.deepEqual(result.refusedPages, []);
    const [shown] = result.pages;
    assert.ok(isClearedPage(shown.dataUrl));
    assert.deepEqual(shown.words.map((entry) => entry.text), ['Total']);
    assert.deepEqual(pixelAt(decodeDataUrl(shown.dataUrl), unreadSin), [128, 128, 128]);
  });

  // #774: a page the reader sent with no words at all is refused alone, never shown
  it('refuses one page alone when the reader sent it with no words', async () => {
    const png = pageWithWords([[0.6, 0.85, 0.85, 0.89]]);
    const meta = { pageNumber: 1, source: 'ocr', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: png.length, words: [] };
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [meta] }, [png]));
    const result = await readPages(request(1, 1), { logger: QUIET });
    assert.deepEqual(result.pages, []);
    assert.deepEqual(result.refusedPages, [1]);
    // #977: the gate's own check, by its fixed words
    assert.deepEqual(result.refusals, [{ pageNumber: 1, stage: 'gate', code: 'a_page_with_no_words', shape: '' }]);
  });

  it('refuses an answer whose hidden flag is not true or false', async () => {
    const page = shownPage(1);
    const words = WORDS.map((entry, index) => (index === 8 ? { ...entry, hidden: 'yes' } : entry));
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [{ ...page.meta, words }] }, [page.png]));
    await assert.rejects(readPages(request(1, 1), { logger: QUIET }), /bad box or mark/);
  });

  // #671: a whole SIN's keyed hash, letters only, on the words the reader masked
  const FINGERPRINT = { keyId: 'abcdefgh', hash: 'p'.repeat(64) };
  const fingerprinted = () => {
    const page = shownPage(1);
    const words = WORDS.map((entry, index) =>
      index >= 3 && index <= 5 ? { ...entry, text: SIN_TOKEN, masked: true, fingerprint: FINGERPRINT } : entry,
    );
    return { ...page, meta: { ...page.meta, words } };
  };

  it('keeps a whole SIN’s fingerprint apart from the words, once for its three words', async () => {
    const page = fingerprinted();
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [page.meta] }, [page.png]));
    const [shown] = (await readPages(request(1, 1), { logger: QUIET })).pages;
    assert.deepEqual(shown.sinFingerprints, [{ ...FINGERPRINT, wordIndexes: [3, 4, 5] }]);
    // never on a word: the words file, OCR and the review screen get the words alone
    assert.ok(shown.words.every((entry) => !('fingerprint' in entry)));
    assert.equal(JSON.stringify(shown.words).includes(FINGERPRINT.hash), false);
    assert.equal(/[0-9]{9}/.test(JSON.stringify(shown.sinFingerprints)), false);
  });

  it('has no fingerprints from a reader with no key', async () => {
    const page = shownPage(1);
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [page.meta] }, [page.png]));
    const [shown] = (await readPages(request(1, 1), { logger: QUIET })).pages;
    assert.equal(shown.sinFingerprints, undefined);
  });

  for (const [why, change] of [
    ['on a word the reader did not mask', { masked: false }],
    ['with a digit in it', { fingerprint: { ...FINGERPRINT, hash: `${'p'.repeat(63)}7` } }],
    ['with a field it does not know', { fingerprint: { ...FINGERPRINT, group: 'g-4' } }],
    ['that is not an object', { fingerprint: FINGERPRINT.hash }],
  ] as const) {
    it(`refuses the answer for a fingerprint ${why}`, async () => {
      const page = fingerprinted();
      const words = page.meta.words.map((entry, index) => (index === 4 ? { ...entry, ...change } : entry));
      await useHelper('right', () => okAnswer({ pageCount: 1, pages: [{ ...page.meta, words }] }, [page.png]));
      await assert.rejects(readPages(request(1, 1), { logger: QUIET }), /fingerprint that is malformed/);
    });
  }

  it('sends the reader nothing but a nonce when its proof is wrong', async () => {
    const seen = (await useHelper('wrong', () => okAnswer({}, []))).seen;
    await assert.rejects(readPages(request(), { logger: QUIET }), /could not prove itself/);
    assert.equal(seen.connections, 1);
    assert.equal(seen.bytesAfterNonce, 0);
  });

  it('sends nothing past the nonce when the proof is cut short', async () => {
    const seen = (await useHelper('short', () => okAnswer({}, []))).seen;
    await assert.rejects(readPages(request(), { logger: QUIET }), /ended early/);
    assert.equal(seen.bytesAfterNonce, 0);
  });

  it('sends nothing past the nonce when no proof comes in time', async () => {
    const seen = (await useHelper('none', () => okAnswer({}, []))).seen;
    await assert.rejects(readPages(request(), { logger: QUIET }), ReaderTimeoutError);
    assert.equal(seen.bytesAfterNonce, 0);
  });

  it('refuses an answer frame over its cap from its length alone, without waiting for it', async () => {
    await useHelper('right', () => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(4 * 1024 * 1024 + 1);
      return Buffer.concat([Buffer.from([0]), length]);
    });
    const started = Date.now();
    await assert.rejects(readPages(request(), { logger: QUIET }), /over its cap/);
    assert.ok(Date.now() - started < 2_000);
  });

  it('refuses a page whose picture is longer than it declared', async () => {
    const page = shownPage(1);
    await useHelper('right', () =>
      okAnswer({ pageCount: 1, pages: [{ ...page.meta, pngBytes: page.png.length - 1 }] }, [page.png]),
    );
    await assert.rejects(readPages(request(1, 1), { logger: QUIET }), /over its cap/);
  });

  it('refuses one page alone when its picture is not the reader’s form', async () => {
    const page = shownPage(1);
    const broken = Buffer.from(page.png);
    broken[broken.length - 20] ^= 0xff;
    await useHelper('right', () => okAnswer({ pageCount: 1, pages: [page.meta] }, [broken]));
    const result = await readPages(request(1, 1), { logger: QUIET });
    assert.deepEqual(result.pages, []);
    assert.deepEqual(result.refusedPages, [1]);
  });

  it('passes on the reader’s own refusal code for the whole document', async () => {
    await useHelper('right', () => refusedAnswer('encrypted_pdf'));
    await assert.rejects(
      readPages(request(), { logger: QUIET }),
      (error) => error instanceof DocumentRefusedError && error.reason === 'encrypted_pdf',
    );
  });

  // #826: the owner raised Twenty's most files in one field to 1,000
  it('shows page 100 of a 100-page document, and holds 1,000 at most', async () => {
    assert.equal(MAX_SHOWN_PAGES, 1_000);
    const page = shownPage(100);
    await useHelper('right', () => okAnswer({ pageCount: 100, pages: [page.meta] }, [page.png]));
    const result = await readPages(request(100, 100), { logger: QUIET });
    assert.deepEqual([result.pageCount, result.pages.map((shown) => shown.pageNumber)], [100, [100]]);
  });

  it('refuses a document over the most a page field holds before any page is read or kept', async () => {
    const page = shownPage(1);
    await useHelper('right', () => okAnswer({ pageCount: MAX_SHOWN_PAGES + 1, pages: [page.meta] }, [page.png]));
    await assert.rejects(
      readPages(request(1, 1), { logger: QUIET }),
      (error) => error instanceof DocumentRefusedError && error.reason === TOO_MANY_PAGES_TO_SHOW,
    );
    assert.match(TOO_MANY_PAGES_TO_SHOW_SENTENCE, /more than 1000 pages\. Split it/);
  });

  it('checks the request before connecting at all', async () => {
    const seen = (await useHelper('right', () => okAnswer({}, []))).seen;
    for (const bad of [request(1, 5), request(INTAKE_LIMIT_DEFAULTS.maxPdfPages, INTAKE_LIMIT_DEFAULTS.maxPdfPages + 1), request(2, 1), { ...request(), file: Buffer.alloc(0) }]) {
      await assert.rejects(readPages(bad, { logger: QUIET }), /page range|intake size/);
    }
    const tiny = { maxFileBytes: 4, maxFilesPerWindow: 10, filesWindowSeconds: 60, maxPdfPages: 300, maxImagePixels: 50_000_000 };
    await assert.rejects(readPages(request(), { limits: tiny, logger: QUIET }), /intake size/);
    assert.equal(seen.connections, 0);
  });

  it('refuses a socket path or secret that breaks the rules, before connecting', async () => {
    const seen = (await useHelper('right', () => okAnswer({}, []))).seen;
    const real = process.env[READER_SOCKET_VARIABLE] ?? '';
    for (const path of ['relative/s', '/tmp/../tmp/s', `/${'a'.repeat(103)}`]) {
      process.env[READER_SOCKET_VARIABLE] = path;
      await assert.rejects(readPages(request(), { logger: QUIET }), /socket path/);
    }
    process.env[READER_SOCKET_VARIABLE] = real;
    process.env[READER_SECRET_VARIABLE] = 'k'.repeat(31);
    await assert.rejects(readPages(request(), { logger: QUIET }), /secret shorter/);
    assert.equal(seen.connections, 0);
  });
});

describe('only the page reader gets a document’s own bytes', () => {
  it('knows the reader by identity, not by a look-alike naming the same socket', () => {
    assert.equal(sendsUnmasked(READER_DESTINATION), true);
    assert.equal(sendsUnmasked({ ...READER_DESTINATION }), false);
    assert.equal(sendsUnmasked({ id: 'mistral', socketVariable: READER_DESTINATION.socketVariable }), false);
  });

  it('refuses raw bytes to a look-alike before reading any setting', async () => {
    const lookAlike = { id: 'mistral', socketVariable: READER_DESTINATION.socketVariable };
    await assert.rejects(
      askReader({ destination: lookAlike, firstPage: 1, lastPage: 1, file: FILE, handshakeMs: 100, answerMs: 100 }),
      /not the page reader/,
    );
  });

  it('keeps the masked path off the reader: it is no destination there', () => {
    assert.throws(
      () => gateRequest({ requestId: 'r', destination: 'reader', path: '/', body: { text: 'x' }, estimateUsd: 0 }, QUIET),
      /unknown destination/,
    );
  });
});
