import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { isSinFingerprint, type SinFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { SinGateRefusedError } from './errors.ts';

// The page reader's wire, as main's pages_helper.py speaks it. Each frame is a 4-byte big-endian
// length, then that many bytes. Every length is checked against its cap before any byte of it is
// read, and the whole answer has a ceiling, so a broken or hostile reader cannot fill memory.

export const NONCE_BYTES = 32;
export const MAC_BYTES = 32;
const MAC_CONTEXT = Buffer.from('wealflow-reader-v1', 'ascii');
export const MAX_PAGES_PER_REQUEST = 4;
export const MAX_META_BYTES = 4 * 1024 * 1024;
export const MAX_PAGE_PNG_BYTES = 8 * 1024 * 1024;
const MAX_REFUSAL_BYTES = 64;
const MAX_ANSWER_BYTES =
  MAC_BYTES + 1 + 4 + MAX_META_BYTES + MAX_PAGES_PER_REQUEST * (4 + MAX_PAGE_PNG_BYTES);
const READER_OK = 0;
const READER_REFUSED = 1;
const REFUSAL_CODE = /^[a-z_]{1,40}$/;

export class ReaderTimeoutError extends SinGateRefusedError {}

// #976: the reader never took this connection: it did not prove itself in the wait given
// (`waited`: it is there, with others ahead in its line) or the connection ended first (`closed`:
// its line is full, or it is not running). Nothing of the file was sent.
export class ReaderNotReachedError extends ReaderTimeoutError {
  readonly how: 'waited' | 'closed';

  constructor(how: 'waited' | 'closed', reason: string) {
    super(reason);
    this.how = how;
  }
}

export const newNonce = (): Buffer => randomBytes(NONCE_BYTES);

export const readerMac = (secret: Buffer, nonce: Buffer): Buffer =>
  createHmac('sha256', secret).update(MAC_CONTEXT).update(nonce).digest();

export const macMatches = (secret: Buffer, nonce: Buffer, answer: Buffer): boolean =>
  answer.length === MAC_BYTES && timingSafeEqual(readerMac(secret, nonce), answer);

const frame = (payload: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload]);
};

export const requestFrames = (firstPage: number, lastPage: number, file: Uint8Array): Buffer =>
  Buffer.concat([
    frame(Buffer.from(JSON.stringify({ op: 'pages', first: firstPage, last: lastPage }))),
    frame(Buffer.from(file)),
  ]);

type ByteSource = {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'end' | 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
};

// Bytes as they arrive, read in exact amounts before a deadline.
export class ByteReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private received = 0;
  private finished = false;
  private wake: (() => void) | undefined;

  constructor(source: ByteSource) {
    source.on('data', (chunk) => {
      this.received += chunk.length;
      if (this.received > MAX_ANSWER_BYTES) this.finished = true;
      else {
        this.chunks.push(chunk);
        this.buffered += chunk.length;
      }
      this.wake?.();
    });
    const finish = (): void => {
      this.finished = true;
      this.wake?.();
    };
    source.on('end', finish);
    source.on('close', finish);
    source.on('error', finish);
  }

  async readExact(count: number, deadline: number): Promise<Buffer> {
    while (this.buffered < count) {
      if (this.finished) throw new SinGateRefusedError('a reader answer that ended early or ran long');
      const waitMs = deadline - Date.now();
      if (waitMs <= 0) throw new ReaderTimeoutError('a reader that did not answer in time');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
    }
    const all = Buffer.concat(this.chunks);
    this.chunks = all.length > count ? [all.subarray(count)] : [];
    this.buffered -= count;
    return all.subarray(0, count);
  }

  async readFrame(cap: number, deadline: number): Promise<Buffer> {
    const length = (await this.readExact(4, deadline)).readUInt32BE(0);
    if (length > cap) throw new SinGateRefusedError('a reader frame over its cap');
    return this.readExact(length, deadline);
  }
}

// [left, top, right, bottom], fractions of the page from its top left
export type ReaderBox = readonly [number, number, number, number];

// `hidden`: main's reader saw no ink for it on the page (#714); a reader from before sends none.
// `fingerprint`: a whole SIN's keyed hash (#671), on a masked word only; a reader with no key sends none.
export type ReaderWord = {
  id: string;
  text: string;
  line: string;
  box: ReaderBox;
  masked: boolean;
  hidden: boolean;
  fingerprint?: SinFingerprint;
};

export type ReaderPageMeta =
  | { pageNumber: number; refused: string }
  | {
      pageNumber: number;
      widthPx: number;
      heightPx: number;
      pngBytes: number;
      words: readonly ReaderWord[];
    };

export type ReaderAnswer =
  | { refused: string }
  | { pageCount: number; pages: readonly ReaderPageMeta[]; pngs: readonly Buffer[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;

const parseWord = (value: unknown): ReaderWord => {
  if (!isRecord(value)) throw new SinGateRefusedError('a reader word that is not an object');
  const { id, text, line, box, masked, hidden = false, fingerprint } = value;
  const boxOk =
    Array.isArray(box) &&
    box.length === 4 &&
    box.every((side) => typeof side === 'number' && side >= 0 && side <= 1) &&
    box[0] <= box[2] &&
    box[1] <= box[3];
  if (typeof id !== 'string' || typeof text !== 'string' || typeof line !== 'string') {
    throw new SinGateRefusedError('a reader word without its id, text or line');
  }
  if (!boxOk || typeof masked !== 'boolean' || typeof hidden !== 'boolean') {
    throw new SinGateRefusedError('a reader word with a bad box or mark');
  }
  if (fingerprint !== undefined && (!masked || !isSinFingerprint(fingerprint))) {
    throw new SinGateRefusedError('a reader fingerprint that is malformed or on an unmasked word');
  }
  const word: ReaderWord = { id, text, line, box: [box[0], box[1], box[2], box[3]], masked, hidden };
  return fingerprint === undefined ? word : { ...word, fingerprint: { keyId: fingerprint.keyId, hash: fingerprint.hash } };
};

// The shape of the answer, checked whole: anything unexpected refuses the request.
export const parseMeta = (raw: Buffer, firstPage: number, lastPage: number) => {
  let meta: unknown;
  try {
    meta = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new SinGateRefusedError('a reader answer that is not JSON');
  }
  if (!isRecord(meta) || !isCount(meta.pageCount, 100_000) || !Array.isArray(meta.pages)) {
    throw new SinGateRefusedError('a reader answer without its page count or pages');
  }
  const expected = Array.from({ length: lastPage - firstPage + 1 }, (_, at) => firstPage + at);
  const pages = meta.pages.map((page, at): ReaderPageMeta => {
    if (!isRecord(page) || page.pageNumber !== expected[at]) {
      throw new SinGateRefusedError('a reader page out of order');
    }
    if (page.refused !== undefined) {
      if (typeof page.refused !== 'string' || !REFUSAL_CODE.test(page.refused)) {
        throw new SinGateRefusedError('a reader refusal that is not a code');
      }
      return { pageNumber: page.pageNumber, refused: page.refused };
    }
    if (
      !isCount(page.widthPx, 100_000) ||
      !isCount(page.heightPx, 100_000) ||
      !isCount(page.pngBytes, MAX_PAGE_PNG_BYTES) ||
      !Array.isArray(page.words)
    ) {
      throw new SinGateRefusedError('a reader page without its size or words');
    }
    return {
      pageNumber: page.pageNumber,
      widthPx: page.widthPx,
      heightPx: page.heightPx,
      pngBytes: page.pngBytes,
      words: page.words.map(parseWord),
    };
  });
  if (pages.length !== expected.length) {
    throw new SinGateRefusedError('a reader answer with the wrong number of pages');
  }
  return { pageCount: meta.pageCount, pages };
};

export type ReaderExchange = {
  secret: Buffer;
  firstPage: number;
  lastPage: number;
  file: Uint8Array;
  handshakeMs: number;
  answerMs: number;
  // called once if the reader has not proved itself after this long: it has others ahead
  slowTurn?: { afterMs: number; notice: () => void };
};

type ByteSink = { write: (bytes: Buffer) => unknown };

// The client's half. The file is written only after the reader proved it holds the secret.
export const exchange = async (
  socket: ByteSource & ByteSink,
  { secret, firstPage, lastPage, file, handshakeMs, answerMs, slowTurn }: ReaderExchange,
): Promise<ReaderAnswer> => {
  const reader = new ByteReader(socket);
  const nonce = newNonce();
  socket.write(nonce);
  const noticed = slowTurn === undefined ? undefined : setTimeout(slowTurn.notice, slowTurn.afterMs);
  const proof = await reader
    .readExact(MAC_BYTES, Date.now() + handshakeMs)
    .catch((error: unknown) => {
      if (error instanceof ReaderTimeoutError) throw new ReaderNotReachedError('waited', 'a reader that did not answer in time');
      throw new ReaderNotReachedError('closed', 'a reader answer that ended early or ran long');
    })
    .finally(() => clearTimeout(noticed));
  if (!macMatches(secret, nonce, proof)) {
    throw new SinGateRefusedError('a reader that could not prove itself');
  }
  socket.write(requestFrames(firstPage, lastPage, file));
  const deadline = Date.now() + answerMs;
  const status = (await reader.readExact(1, deadline))[0];
  if (status === READER_REFUSED) {
    const code = (await reader.readFrame(MAX_REFUSAL_BYTES, deadline)).toString('ascii');
    if (!REFUSAL_CODE.test(code)) throw new SinGateRefusedError('a reader refusal that is not a code');
    return { refused: code };
  }
  if (status !== READER_OK) throw new SinGateRefusedError('a reader answer with an unknown status');
  const meta = parseMeta(await reader.readFrame(MAX_META_BYTES, deadline), firstPage, lastPage);
  const pngs: Buffer[] = [];
  for (const page of meta.pages) {
    if ('refused' in page) continue;
    const png = await reader.readFrame(page.pngBytes, deadline);
    if (png.length !== page.pngBytes) throw new SinGateRefusedError('a page shorter than declared');
    pngs.push(png);
  }
  return { ...meta, pngs };
};
