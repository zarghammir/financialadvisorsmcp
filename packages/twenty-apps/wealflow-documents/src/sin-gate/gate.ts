import { type IntakeLimits, readIntakeLimits } from '../intake/intake-limits.ts';
import { MAX_PAGE_FILES } from '../pipeline/page-fields.ts';
import { type PageFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { type HttpMethod, READER_DESTINATION, resolveRoute } from './destinations.ts';
import { SinGateRefusedError } from './errors.ts';
import { placesFolder, type ReaderPlaces, sharedReaderPlaces } from './reader-places.ts';
import { MAX_PAGES_PER_REQUEST, ReaderNotReachedError, type ReaderPageMeta, type ReaderWord } from './reader-protocol.ts';
import { READER_SOCKET_VARIABLE } from './reader-variables.ts';
import { isClearedPage, redactPage } from './redact.ts';
import { type PageRefusal, refusalCode } from './refusal-reason.ts';
import { assertMasked, maskSins, SIN_TOKEN, UnmaskedSinError } from './sin-rule.ts';
import { decodeStrictPng } from './strict-png.ts';
import { askDocling, askReader, type NetworkResponse, type SendOptions, sendRequest } from './transport.ts';
import { type UsagePrices } from './usage-cost.ts';
import { maskAsPageWords, maskCombs, type PageWord, sinWordIndexes } from './views.ts';

// The stored-file read lives in transport.ts so the network stays in one file (PM, 11-09).
export { readStoredFile, type StoredFileFetch } from './transport.ts';

// Every outside OCR or AI call is callOutside(gateRequest(...)); the README says why and how.

export type OutsideRequest = {
  requestId: string;
  destination: string;
  path: string;
  method?: HttpMethod;
  // a GET carries none
  body?: unknown;
  // a caller's estimate can only raise the destination's floor (destinations.ts), never lower it
  estimateUsd?: number;
  // the configured prices an answer is settled at by its own usage (#637)
  prices?: UsagePrices;
};

export type GateLogger = { info: (line: string) => void };

export { SinGateRefusedError };
export type { Network, NetworkResponse, SendOptions } from './transport.ts';

const GATE_TOKEN = Symbol('sin-gate');
const GATED_REQUESTS = new WeakSet<object>();
// text masking would corrupt an encoded image or file and miss the SIN drawn in it
const ENCODED_FILE = /^data:[^,]*;base64,|[A-Za-z0-9+/_-]{200,}={0,2}/;

export class GatedRequest {
  readonly requestId: string;
  readonly destination: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly body: string | undefined;
  readonly pages: readonly string[];
  readonly estimateUsd: number;
  readonly prices: UsagePrices | undefined;

  constructor(
    token: symbol,
    fields: {
      requestId: string;
      destination: string;
      method: HttpMethod;
      path: string;
      body: string | undefined;
      pages: string[];
      estimateUsd: number;
      prices?: UsagePrices;
    },
  ) {
    if (token !== GATE_TOKEN) throw new SinGateRefusedError('a request the gate did not make');
    this.requestId = fields.requestId;
    this.destination = fields.destination;
    this.method = fields.method;
    this.path = fields.path;
    this.body = fields.body;
    this.pages = Object.freeze([...fields.pages]);
    this.estimateUsd = fields.estimateUsd;
    this.prices = fields.prices === undefined ? undefined : Object.freeze({ ...fields.prices });
    Object.freeze(this);
    GATED_REQUESTS.add(this);
  }
}

class EncodedFileError extends Error {}

type Counter = { masked: number; combsMasked: number; pages: string[] };

const maskValue = (value: unknown, counter: Counter): unknown => {
  if (typeof value === 'string') {
    if (isClearedPage(value)) {
      counter.pages.push(value);
      return value;
    }
    if (ENCODED_FILE.test(value)) throw new EncodedFileError();
    const result = maskSins(value);
    // the #519 ruling: in text a comb is masked; on a page picture it refuses the page
    const combs = maskCombs(result.text);
    // read as a page's words too, so text meets every shape a page does (#572)
    const shapes = maskAsPageWords(combs.text);
    counter.masked += result.maskedCount;
    counter.combsMasked += combs.maskedCount + shapes.maskedCount;
    return shapes.text;
  }
  if (Array.isArray(value)) return value.map((item) => maskValue(item, counter));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        // a key is checked, never masked: two keys masked alike would collide
        assertMasked(key, 'a body key');
        return [key, maskValue(item, counter)];
      }),
    );
  }
  return value;
};

// a cleared page's base64 can hold a digit run the text rule would read as a SIN
const PAGE_PLACEHOLDER = '<page>';

const withoutPages = (value: unknown): unknown => {
  if (typeof value === 'string') return isClearedPage(value) ? PAGE_PLACEHOLDER : value;
  if (Array.isArray(value)) return value.map(withoutPages);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPages(item)]));
  }
  return value;
};

const collectStrings = (value: unknown, strings: string[]): string[] => {
  if (typeof value === 'string') strings.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, strings));
  else if (typeof value === 'object' && value !== null)
    Object.values(value).forEach((item) => collectStrings(item, strings));
  return strings;
};

const isSafeRequestId = (requestId: unknown): requestId is string => {
  if (typeof requestId !== 'string') return false;
  try {
    assertMasked(requestId, 'the request id');
    return true;
  } catch {
    return false;
  }
};

const logLine = (
  logger: GateLogger,
  requestId: string,
  counter: Counter,
  refused: boolean,
): void => {
  logger.info(
    JSON.stringify({
      event: 'sin_gate',
      requestId,
      textRunsMasked: counter.masked,
      combRunsMasked: counter.combsMasked,
      pages: counter.pages.length,
      refused,
    }),
  );
};

export const gateRequest = (
  request: OutsideRequest,
  logger: GateLogger = console,
): GatedRequest => {
  const counter: Counter = { masked: 0, combsMasked: 0, pages: [] };
  const requestId = isSafeRequestId(request.requestId) ? request.requestId : '?';
  try {
    if (requestId === '?') throw new UnmaskedSinError('the request id');
    const method = request.method ?? 'POST';
    const { destination, url } = resolveRoute(request.destination, method, request.path);
    assertMasked(url, 'the url');
    const estimateUsd = request.estimateUsd ?? 0;
    if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
      throw new SinGateRefusedError('a cost estimate that is not an amount');
    }
    if ((method === 'GET') !== (request.body === undefined)) {
      throw new SinGateRefusedError('a GET with a body, or a POST without one');
    }
    let serialized: string | undefined;
    if (request.body !== undefined) {
      const body = maskValue(request.body, counter);
      // checked before serializing too: JSON writes a line break as "\n", which splits a run
      const checked = withoutPages(body);
      collectStrings(checked, []).forEach((text) => assertMasked(text, 'a body string'));
      assertMasked(JSON.stringify(checked) ?? 'null', 'the serialized body');
      destination.checkBody(request.path, body);
      serialized = JSON.stringify(body) ?? 'null';
    }
    const gated = new GatedRequest(GATE_TOKEN, {
      requestId,
      destination: destination.id,
      method,
      path: request.path,
      body: serialized,
      pages: counter.pages,
      estimateUsd,
      prices: request.prices,
    });
    logLine(logger, requestId, counter, false);
    return gated;
  } catch (error) {
    logLine(logger, requestId, counter, true);
    if (error instanceof UnmaskedSinError) throw new SinGateRefusedError('a SIN remained');
    if (error instanceof EncodedFileError) {
      throw new SinGateRefusedError('an encoded image or file; pages go through the redactor');
    }
    throw error;
  }
};

export const callOutside = (
  request: GatedRequest,
  options?: SendOptions,
): Promise<NetworkResponse> => {
  if (!GATED_REQUESTS.has(request)) {
    return Promise.reject(new SinGateRefusedError('a request the gate did not make'));
  }
  // only the network and the time limit are forwarded: a caller's ledger would step around the one cap (CR-1 B2)
  return sendRequest(request, { network: options?.network, timeoutMs: options?.timeoutMs });
};

// A document's pages all sit in one FILES field. Checked before any page is stored or any spend reserved.
export const MAX_SHOWN_PAGES = MAX_PAGE_FILES;
export const TOO_MANY_PAGES_TO_SHOW = 'too_many_pages_to_show';
export const TOO_MANY_PAGES_TO_SHOW_SENTENCE = `This document has more than ${MAX_SHOWN_PAGES} pages. Split it into smaller files and upload them again.`;

// The whole document is refused: `reason` is a value-free code (the reader's or ours).
export class DocumentRefusedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`DOCUMENT_REFUSED: ${reason}`);
    this.reason = reason;
  }
}

export type ShownWord = {
  text: string;
  line: string;
  // fractions of the page from its top left (L5's viewer)
  boxX: number;
  boxY: number;
  boxWidth: number;
  boxHeight: number;
  // the reader saw no ink for it (#714): stored, and read by every SIN check, but never sorted on or read from
  hidden?: boolean;
};

export type ShownPage = {
  pageNumber: number;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  words: readonly ShownWord[];
  // #671: each whole SIN the reader fingerprinted, by word index. Kept apart from the words, so it
  // never reaches the words file, OCR or a log; only the filer's is stored, sealed, on the document.
  sinFingerprints?: readonly PageFingerprint[];
};

export type ReadPagesRequest = {
  requestId: string;
  file: Uint8Array;
  firstPage: number;
  lastPage: number;
  // #976: how long this read may wait for its turn at the reader, others being ahead of it;
  // `onSlow` is called once when the turn has not come after READER_TURN_NOTICE_MS
  turn?: { waitMs: number; onSlow?: () => void };
};

export type ReadPagesResult = {
  pageCount: number;
  pages: ShownPage[];
  refusedPages: number[];
  // #977: why each was refused, by stage, code and shape; never a value
  refusals?: PageRefusal[];
};

const HANDSHAKE_MS = 1_000;
// #976 (the five-file case at once, 17 Nov): the reader takes eight connections and parses three
// at a time. Reads past that wait in a line here, never at its door, with two left for the other
// jobs that ask it. One line a process, for the order; the six places themselves are shared by
// every process (#988, reader-places.ts), so the server and the worker together stay at six.
export const READER_CONNECTIONS = 6;
export const READER_TURN_NOTICE_MS = 3_000;
const MAX_TURN_WAIT_MS = 300_000;

export type ReaderLine = { take: (waitMs: number) => Promise<boolean>; leave: () => void };

// first come, first served; `take` is false when the wait ran out before a place came free
export const readerLine = (places: number): ReaderLine => {
  let taken = 0;
  const waiting: Array<(got: boolean) => void> = [];
  return {
    take: (waitMs) => {
      if (taken < places) {
        taken += 1;
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(turn), 1);
          resolve(false);
        }, waitMs);
        const turn = (got: boolean): void => {
          clearTimeout(timer);
          resolve(got);
        };
        waiting.push(turn);
      });
    },
    // the place goes straight to the next in line
    leave: () => {
      const next = waiting.shift();
      if (next === undefined) taken -= 1;
      else next(true);
    },
  };
};

const PROCESS_LINE = readerLine(READER_CONNECTIONS);
// keyed by the reader's socket, read when a place is asked for: each reader has its own six
const PLACES_BY_FOLDER = new Map<string, ReaderPlaces>();
const SHARED_PLACES: ReaderPlaces = {
  take: (waitMs) => {
    const folder = placesFolder(process.env[READER_SOCKET_VARIABLE] ?? '');
    let places = PLACES_BY_FOLDER.get(folder);
    if (places === undefined) {
      places = sharedReaderPlaces(folder, READER_CONNECTIONS, {
        onUnavailable: (code) => console.warn(JSON.stringify({ event: 'reader_places', outcome: 'unavailable', code })),
      });
      PLACES_BY_FOLDER.set(folder, places);
    }
    return places.take(waitMs);
  },
};
// The reader's parse may take up to (100 + 10 x pages) s on a busy machine (45 + 10 x pages on a quiet
// one), after up to 30 s in its line, and its send takes 5 s: this is longer than all three, so the
// reader always answers before the app gives up. Keep it the same number as the reader's
// APP_ANSWER_BASE_S (packages/wealflow-reader, pages_helper.py): the reader's own tests prove the sum fits.
export const ANSWER_BASE_MS = 140_000;
const answerMs = (pages: number): number => ANSWER_BASE_MS + 10_000 * pages;

const showPage = (meta: Exclude<ReaderPageMeta, { refused: string }>, png: Buffer, limits: IntakeLimits): ShownPage => {
  const picture = decodeStrictPng(png, limits.maxImagePixels);
  if (picture.width !== meta.widthPx || picture.height !== meta.heightPx) {
    throw new SinGateRefusedError('a page picture whose size is not the declared one');
  }
  const { width, height } = picture;
  const words: PageWord[] = meta.words.map((word) => ({
    id: word.id,
    text: word.text,
    line: word.line,
    box: [word.box[0] * width, word.box[1] * height, word.box[2] * width, word.box[3] * height],
  }));
  // the reader masked these already: their text no longer shows the SIN, so our own reading
  // cannot find them, and they are blacked out a second time on its word
  const readerMarked = new Set(meta.words.flatMap((word, index) => (word.masked ? [index] : [])));
  const gated = redactPage({ ...picture, words }, readerMarked);
  const masked = new Set([...sinWordIndexes(words), ...readerMarked]);
  const shownWords = meta.words.map((word, index): ShownWord => {
    const text = masked.has(index) ? SIN_TOKEN : word.text;
    assertMasked(text, 'a shown word');
    assertMasked(word.line, 'a line id');
    return {
      text,
      line: word.line,
      boxX: word.box[0],
      boxY: word.box[1],
      boxWidth: word.box[2] - word.box[0],
      boxHeight: word.box[3] - word.box[1],
      hidden: word.hidden,
    };
  });
  const page: ShownPage = { pageNumber: meta.pageNumber, dataUrl: gated.dataUrl, widthPx: width, heightPx: height, words: shownWords };
  const sinFingerprints = pageFingerprints(meta.words);
  return sinFingerprints.length === 0 ? page : { ...page, sinFingerprints };
};

// One entry a SIN: the words that carry the same fingerprint, in page order.
const pageFingerprints = (words: readonly ReaderWord[]): PageFingerprint[] => {
  const bySin = new Map<string, PageFingerprint>();
  words.forEach(({ fingerprint }, index) => {
    if (fingerprint === undefined) return;
    const at = `${fingerprint.keyId}.${fingerprint.hash}`;
    const known = bySin.get(at);
    bySin.set(at, { ...fingerprint, wordIndexes: [...(known?.wordIndexes ?? []), index] });
  });
  return [...bySin.values()];
};

const assertPageRequest = (request: ReadPagesRequest, limits: IntakeLimits): void => {
  const { firstPage, lastPage, file } = request;
  const rangeOk =
    Number.isInteger(firstPage) &&
    Number.isInteger(lastPage) &&
    firstPage >= 1 &&
    firstPage <= lastPage &&
    lastPage <= Math.min(limits.maxPdfPages, MAX_SHOWN_PAGES) &&
    lastPage - firstPage + 1 <= MAX_PAGES_PER_REQUEST;
  if (!rangeOk) throw new SinGateRefusedError('a page range the reader is not asked for');
  if (!(file instanceof Uint8Array) || file.length < 1 || file.length > limits.maxFileBytes) {
    throw new SinGateRefusedError('a file over the intake size, or empty');
  }
};

// Pages for the viewer and for OCR: the reader's redacted renders, each read again here and
// blacked out on every SIN word before it may be shown or sent. A page that fails any check is
// refused alone; it never shows, and the viewer says so in its place.
export const readPages = async (
  request: ReadPagesRequest,
  {
    limits = readIntakeLimits(process.env),
    logger = console,
    line = PROCESS_LINE,
    places = SHARED_PLACES,
    turnNoticeMs = READER_TURN_NOTICE_MS,
  }: { limits?: IntakeLimits; logger?: GateLogger; line?: ReaderLine; places?: ReaderPlaces; turnNoticeMs?: number } = {},
): Promise<ReadPagesResult> => {
  const requestId = isSafeRequestId(request.requestId) ? request.requestId : '?';
  if (requestId === '?') throw new SinGateRefusedError('a request id that holds a SIN');
  assertPageRequest(request, limits);
  const waitMs = Math.min(Math.max(request.turn?.waitMs ?? HANDSHAKE_MS, HANDSHAKE_MS), MAX_TURN_WAIT_MS);
  const asked = Date.now();
  let noticed = false;
  const notice = (): void => {
    if (noticed) return;
    noticed = true;
    request.turn?.onSlow?.();
  };
  // the notice covers every wait for a turn: this process's line, a shared place, then the reader's own
  const slow = setTimeout(notice, turnNoticeMs);
  let release: (() => void) | undefined;
  try {
    if (await line.take(waitMs)) {
      release = await places.take(Math.max(0, waitMs - (Date.now() - asked))).catch(() => undefined);
      if (release === undefined) line.leave();
    }
  } finally {
    clearTimeout(slow);
  }
  if (release === undefined) throw new ReaderNotReachedError('waited', 'a reader that did not answer in time');
  let answer: Awaited<ReturnType<typeof askReader>>;
  try {
    const waited = Date.now() - asked;
    answer = await askReader({
      destination: READER_DESTINATION,
      firstPage: request.firstPage,
      lastPage: request.lastPage,
      file: request.file,
      // what is left of the wait once this process's own line let it through
      handshakeMs: Math.max(HANDSHAKE_MS, waitMs - waited),
      answerMs: answerMs(request.lastPage - request.firstPage + 1),
      slowTurn: { afterMs: Math.max(0, turnNoticeMs - waited), notice },
    });
  } finally {
    release();
    line.leave();
  }
  if ('refused' in answer) throw new DocumentRefusedError(answer.refused);
  if (answer.pageCount > MAX_SHOWN_PAGES) throw new DocumentRefusedError(TOO_MANY_PAGES_TO_SHOW);
  const pages: ShownPage[] = [];
  const refusedPages: number[] = [];
  const refusals: PageRefusal[] = [];
  let png = 0;
  for (const meta of answer.pages) {
    if ('refused' in meta) {
      refusedPages.push(meta.pageNumber);
      refusals.push({ pageNumber: meta.pageNumber, stage: 'reader', code: refusalCode(meta.refused), shape: '' });
      continue;
    }
    const picture = answer.pngs[png];
    png += 1;
    try {
      pages.push(showPage(meta, picture, limits));
    } catch (error) {
      if (!(error instanceof SinGateRefusedError || error instanceof UnmaskedSinError)) throw error;
      refusedPages.push(meta.pageNumber);
      // the error's own fixed words, letters only: its message never carries a value
      const words = error.message.replace(/^[A-Z_]+: /, '').replace(/\([^()]*\)$/, '');
      refusals.push({ pageNumber: meta.pageNumber, stage: 'gate', code: refusalCode(words), shape: '' });
    }
  }
  logger.info(
    JSON.stringify({ event: 'reader_pages', requestId, shown: pages.length, refused: refusedPages.length }),
  );
  return { pageCount: answer.pageCount, pages, refusedPages, refusals };
};

export const localDocling = (header: Record<string, unknown>, payload?: Uint8Array) => askDocling(header, payload);
