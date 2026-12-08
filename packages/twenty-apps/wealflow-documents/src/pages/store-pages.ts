import {
  DocumentRefusedError,
  type GateLogger,
  MAX_SHOWN_PAGES,
  type ReadPagesRequest,
  type ReadPagesResult,
  type ShownPage,
  TOO_MANY_PAGES_TO_SHOW,
  TOO_MANY_PAGES_TO_SHOW_SENTENCE,
} from '../sin-gate/gate.ts';
import { type CreationFacts } from '../intake/may-process.ts';
import { SinGateRefusedError } from '../sin-gate/errors.ts';
import { ReaderNotReachedError, ReaderTimeoutError } from '../sin-gate/reader-protocol.ts';
import { type PageRefusal } from '../sin-gate/refusal-reason.ts';

// The page store (#520): the reader's redacted pages into the document's pageImages, for the viewer.
// One range of pages at a time (#788): a range's pictures are stored before the field names them.

export const PAGE_STORE_SENTENCES = {
  [TOO_MANY_PAGES_TO_SHOW]: TOO_MANY_PAGES_TO_SHOW_SENTENCE,
  unreadable: 'This document couldn’t be read. Upload it again.',
  reader_unavailable: 'Pages couldn’t be prepared just now. Try again in a few minutes.',
  page_not_saved: 'This document’s pages couldn’t be saved. Upload it again.',
  no_page_shown: 'No page of this document could be shown safely, so it wasn’t read.',
  job_failed: 'Something went wrong while reading this document. Upload it again.',
  run_stopped: 'Reading this document stopped before it finished. Upload it again.',
  too_many_runs: 'This document took too long to read, so reading was stopped. Upload it again.',
  // #988 (CR-1 on #992): the reader took the first page and never answered it, run after run
  reader_not_answering: 'The page reader is not answering, so this document wasn’t read. Press Read again to try again.',
} as const;

export type FailureCode = keyof typeof PAGE_STORE_SENTENCES;

export type DocumentFields = {
  status?: 'PROCESSING' | 'FAILED' | 'WAITING_FOR_BUDGET';
  failureReason?: string;
  pageCount?: number;
  pageImages?: { fileId: string; label: string }[];
  refusedPages?: string[];
  // #977: one text a refusal (refusalText): page, stage, code, shape
  refusedPageReasons?: string[];
  pageWords?: { fileId: string; label: string }[];
  ocrFailedPages?: string[];
  pagesReadAt?: string;
  // #671: the filer's SIN fingerprint, sealed to this document
  sinFingerprint?: string | null;
  // #788: set when a run stops with pages left, emptied by the run that goes on
  readingPausedAt?: string | null;
  readingRuns?: number;
  // #976: set while a read waits for its turn at the reader, emptied when a range is stored
  waitingForReaderAt?: string | null;
  // #988: when the reader first took the first page and answered it late; emptied once it answers
  firstPageLateAt?: string | null;
};

// 'claimed': this run moved it UPLOADED to PROCESSING. 'reclaimed': this run took it from a run
// stopped mid-read (#571). Anything else, another run holds it or it is done.
export type Claim = 'claimed' | 'reclaimed' | 'not_claimed';

export type PageStoreDependencies = {
  // L1's mayProcess with the create event's facts: the record is made true, then judged (CR-1 N1)
  checkDocument: (documentId: string, creation: CreationFacts) => Promise<{ accepted: boolean }>;
  // One conditional update, UPLOADED to PROCESSING, only while still UPLOADED (e.g. Twenty's
  // update-many filtered on id and status): 'claimed' only when this run made the change. Two
  // deliveries of one event can both read UPLOADED; only one can make this change (CR-2 B1).
  // A stale claim is taken the same way, by one run only: 'reclaimed' (#571).
  claimDocument: (documentId: string) => Promise<Claim>;
  readDocument: (documentId: string) => Promise<{ bytes: Uint8Array }>;
  updateDocument: (documentId: string, fields: DocumentFields) => Promise<void>;
  uploadPage: (png: Uint8Array, fileName: string) => Promise<{ fileId: string }>;
  readPages: (request: ReadPagesRequest) => Promise<ReadPagesResult>;
  logger?: GateLogger;
};

export type ClaimOutcome = { skipped: 'not_accepted' | 'not_uploaded' } | { failed: 'run_stopped' };

export type PageStoreOutcome = { stored: number; refused: number } | ClaimOutcome | { failed: FailureCode };

export type StoredRange = {
  pageCount: number;
  // in page order, as are their pictures
  pages: ShownPage[];
  pageImages: { fileId: string; label: string }[];
  refusedPages: number[];
  refusals?: PageRefusal[];
};

const PNG_DATA_URL = 'data:image/png;base64,';

export const pageLabel = (pageNumber: number): string => `page-${String(pageNumber).padStart(4, '0')}.png`;

// the class only: an upload error's message can carry a file name or a server's words
export const errorClass = (error: unknown): string => (error instanceof Error ? error.constructor.name : typeof error);

export class PageStoreFailure extends Error {
  readonly failureCode: FailureCode;
  readonly readerCode: string | undefined;

  constructor(failureCode: FailureCode, readerCode?: string) {
    super(failureCode);
    this.failureCode = failureCode;
    this.readerCode = readerCode;
  }
}

const readerFailure = (error: unknown): PageStoreFailure => {
  if (error instanceof DocumentRefusedError) {
    const code = error.reason === TOO_MANY_PAGES_TO_SHOW ? TOO_MANY_PAGES_TO_SHOW
      : ['timeout', 'busy', 'error'].includes(error.reason) ? 'reader_unavailable' : 'unreadable';
    return new PageStoreFailure(code, error.reason);
  }
  return new PageStoreFailure('reader_unavailable');
};

// A reader that is slow or busy is not a bad file. On a loaded machine one page can pass the
// helper's own 25 s limit, so a temporary answer gets another try before the document fails.
export const READER_RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000, 15_000];

const isTemporary = (error: unknown): boolean => {
  if (error instanceof DocumentRefusedError) return ['timeout', 'busy', 'error'].includes(error.reason);
  return !(error instanceof SinGateRefusedError);
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// #976 (the five-file case at once, 17 Nov): the reader has others ahead of this read. Its line
// was not left in the wait given, or it said `busy`. Nothing is wrong with the file or the reader.
const waitsForTurn = (error: unknown): boolean =>
  error instanceof ReaderNotReachedError || (error instanceof DocumentRefusedError && error.reason === 'busy');

// #988 (the five-file case, 17 Nov): the reader took the pages and ran past its own time limit, or
// past the gate's wait for its answer. It answered, so it is alive and loaded: the read waits and
// asks again, as for a turn, and is never failed for it.
const ranPastLimit = (error: unknown): boolean =>
  (error instanceof DocumentRefusedError && error.reason === 'timeout') ||
  (error instanceof ReaderTimeoutError && !(error instanceof ReaderNotReachedError));

// #988 (CR-1 on #992): the codes a run pauses with when the reader took the pages and answered
// late (its own `timeout`, or no answer in the gate's wait), not when it had others ahead.
export const ANSWERED_LATE_CODES: ReadonlySet<string> = new Set(['timeout', 'answer_late']);

// The run has no time left to wait for a turn. The document is paused, never failed: the next
// run goes on from the pages already read.
export class ReaderBusyError extends PageStoreFailure {
  constructor(readerCode?: string) {
    super('reader_unavailable', readerCode);
  }
}

// between two asks for a turn, when the reader's own line was full or it said busy
export const TURN_RETRY_MS = 2_000;
// every ask ended at the reader's door for this long: it is not running, which is no busy reader
export const READER_GONE_MS = 60_000;

// #988: slow answers a lone page gets in one run before it is left out, so one page the reader
// stays too slow for never holds the file. Two are enough when the run's time is up after them.
export const MAX_SLOW_ANSWERS = 3;
export const SLOW_ANSWERS_AT_TIME_UP = 2;
export const PAGE_TOO_SLOW = 'page_too_slow';

export type ReaderWait = {
  retryDelaysMs?: readonly number[];
  onReaderSlow?: () => void;
  // the document's page count, once known: only then is a page left out for slowness (a refused
  // page needs the count beside it), and a slow range of several is asked again page by page
  knownPageCount?: number;
  onPageTooSlow?: (pageNumber: number) => void;
  // the time (as `now` tells it) until which a read waits for its turn; unset fails as before #976
  waitUntil?: number;
  turnRetryMs?: number;
  // this read is waiting for its turn
  onWaiting?: () => void;
  now?: () => number;
};

export const readRange = async (
  dependencies: Pick<PageStoreDependencies, 'readPages'> & ReaderWait,
  request: ReadPagesRequest,
): Promise<ReadPagesResult> => {
  const delays = dependencies.retryDelaysMs ?? READER_RETRY_DELAYS_MS;
  const now = dependencies.now ?? Date.now;
  const { waitUntil } = dependencies;
  const began = now();
  let reached = false;
  let slowAnswers = 0;
  for (let attempt = 0; ; ) {
    try {
      const turn = waitUntil === undefined ? undefined : { waitMs: Math.max(0, waitUntil - now()), onSlow: dependencies.onWaiting };
      return await dependencies.readPages(turn === undefined ? request : { ...request, turn });
    } catch (error) {
      if (waitUntil !== undefined && waitsForTurn(error)) {
        const closed = error instanceof ReaderNotReachedError && error.how === 'closed';
        reached ||= !closed;
        dependencies.onReaderSlow?.();
        dependencies.onWaiting?.();
        if (!reached && now() - began >= READER_GONE_MS) throw readerFailure(error);
        const pause = dependencies.turnRetryMs ?? TURN_RETRY_MS;
        if (now() + pause >= waitUntil) throw new ReaderBusyError(error instanceof DocumentRefusedError ? error.reason : `turn_${closed ? 'closed' : 'waited'}`);
        await sleep(pause);
        continue;
      }
      if (waitUntil !== undefined && ranPastLimit(error)) {
        reached = true;
        dependencies.onReaderSlow?.();
        // longer each time, then steady: asking again at once only loads a slow reader further
        const pause = delays[Math.min(slowAnswers, delays.length - 1)] ?? dependencies.turnRetryMs ?? TURN_RETRY_MS;
        slowAnswers += 1;
        const timeUp = now() + pause >= waitUntil;
        const { knownPageCount } = dependencies;
        if (knownPageCount !== undefined) {
          // one slow page must not hold its neighbours
          if (request.lastPage > request.firstPage) return readPageByPage(dependencies, request, knownPageCount);
          if (slowAnswers >= MAX_SLOW_ANSWERS || (timeUp && slowAnswers >= SLOW_ANSWERS_AT_TIME_UP)) {
            dependencies.onPageTooSlow?.(request.firstPage);
            return { pageCount: knownPageCount, pages: [], refusedPages: [request.firstPage] };
          }
        }
        if (timeUp) throw new ReaderBusyError(error instanceof DocumentRefusedError ? error.reason : 'answer_late');
        await sleep(pause);
        continue;
      }
      if (attempt >= delays.length || !isTemporary(error)) throw readerFailure(error);
      // the caller can ease off: more reads at once only make a slow reader slower
      dependencies.onReaderSlow?.();
      await sleep(delays[attempt] ?? 0);
      attempt += 1;
    }
  }
};

// A count that moved on any page is passed on, so the caller's check of it still stops the run.
async function readPageByPage(
  dependencies: Pick<PageStoreDependencies, 'readPages'> & ReaderWait,
  request: ReadPagesRequest,
  knownPageCount: number,
): Promise<ReadPagesResult> {
  const combined: ReadPagesResult = { pageCount: knownPageCount, pages: [], refusedPages: [] };
  for (let pageNumber = request.firstPage; pageNumber <= request.lastPage; pageNumber += 1) {
    const alone = await readRange(dependencies, { ...request, firstPage: pageNumber, lastPage: pageNumber });
    if (alone.pageCount !== knownPageCount) combined.pageCount = alone.pageCount;
    combined.pages.push(...alone.pages);
    combined.refusedPages.push(...alone.refusedPages);
  }
  return combined;
}

type Log = (fields: Record<string, unknown>) => void;

// The gate and the claim, before anything is read: 'claimed' only for the one run that may read.
export const claimForReading = async (
  documentId: string,
  // from the create event, set by the server; the job runs on no other event, so it never
  // judges a record whose sender and time were not first made true
  creation: CreationFacts,
  dependencies: Pick<PageStoreDependencies, 'checkDocument' | 'claimDocument' | 'updateDocument'>,
  log: Log,
): Promise<'claimed' | ClaimOutcome> => {
  // a throw is a refusal, never a pass (CR-1 on #553)
  const verdict = await dependencies.checkDocument(documentId, creation).catch(() => ({ accepted: false }));
  if (!verdict.accepted) {
    log({ outcome: 'not_accepted' });
    return { skipped: 'not_accepted' };
  }
  const claim = await dependencies.claimDocument(documentId);
  // The run that held it was stopped (#571). It may have paid for a page whose words it never
  // saved, and it may have withdrawn a page's picture for a SIN that a new read would show again,
  // so nothing is read or sent again: the document fails, and no money is spent twice.
  if (claim === 'reclaimed') {
    await dependencies.updateDocument(documentId, { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped });
    log({ outcome: 'failed', failureCode: 'run_stopped', readerCode: null });
    return { failed: 'run_stopped' };
  }
  // another run already holds it, or it is finished: only 'claimed' goes on (true, "" and null don't)
  if (claim !== 'claimed') {
    log({ outcome: 'not_uploaded' });
    return { skipped: 'not_uploaded' };
  }
  return 'claimed';
};

// One range through the reader, its pictures stored. The caller names them in pageImages after.
export const storeRange = async (
  request: ReadPagesRequest,
  // undefined on the first range, which learns it
  knownPageCount: number | undefined,
  dependencies: Pick<PageStoreDependencies, 'readPages' | 'uploadPage'> & ReaderWait,
  log: Log,
): Promise<StoredRange> => {
  const result = await readRange({ ...dependencies, knownPageCount }, request);
  const { pageCount } = result;
  if (!Number.isInteger(pageCount) || pageCount < 1) throw new PageStoreFailure('unreadable', 'page_count');
  // the gate refuses it too; here so a count over the limit stores nothing, whatever answered
  if (pageCount > MAX_SHOWN_PAGES) throw new PageStoreFailure(TOO_MANY_PAGES_TO_SHOW, 'page_count');
  if (knownPageCount !== undefined && pageCount !== knownPageCount) {
    throw new PageStoreFailure('unreadable', 'page_count_changed');
  }
  const pages = [...result.pages].sort((left, right) => left.pageNumber - right.pageNumber);
  // a count that lies (CR-1, N1): every page of the range, each once, or nothing
  const answered = [...pages.map((page) => page.pageNumber), ...result.refusedPages].sort((left, right) => left - right);
  const asked = request.lastPage - request.firstPage + 1;
  if (answered.length !== asked || answered.some((pageNumber, index) => pageNumber !== request.firstPage + index)) {
    throw new PageStoreFailure('unreadable', 'pages_not_matching_count');
  }
  const pageImages: { fileId: string; label: string }[] = [];
  for (const page of pages) {
    if (!page.dataUrl.startsWith(PNG_DATA_URL)) throw new PageStoreFailure('page_not_saved');
    const label = pageLabel(page.pageNumber);
    const png = Buffer.from(page.dataUrl.slice(PNG_DATA_URL.length), 'base64');
    const uploaded = await dependencies.uploadPage(png, label).catch((error: unknown) => {
      log({ outcome: 'upload_failed', pageNumber: page.pageNumber, errorClass: errorClass(error) });
      throw new PageStoreFailure('page_not_saved');
    });
    pageImages.push({ fileId: uploaded.fileId, label });
  }
  const refusals = result.refusals ?? [];
  return { pageCount, pages, pageImages, refusedPages: [...result.refusedPages].sort((left, right) => left - right), ...(refusals.length > 0 ? { refusals } : {}) };
};
