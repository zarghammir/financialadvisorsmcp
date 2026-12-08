import { pageLines } from '../extract/document-words.ts';
import { type CreationFacts } from '../intake/may-process.ts';
import { OcrFailedError, ocrRequestTimeoutMs, type PageText, REDACTION_LEAK_SUSPECTED } from '../ocr/read-page-text.ts';
import {
  ANSWERED_LATE_CODES,
  claimForReading,
  errorClass,
  type FailureCode,
  PAGE_STORE_SENTENCES,
  type PageStoreDependencies,
  PAGE_TOO_SLOW,
  PageStoreFailure,
  ReaderBusyError,
  readRange,
  type PageStoreOutcome,
  pageLabel,
  storeRange,
  type StoredRange,
} from '../pages/store-pages.ts';
import { type ShownPage, type ShownWord, SinGateRefusedError } from '../sin-gate/gate.ts';
import { modelDestinationId } from '../sin-gate/destinations.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { maskedPictures, type PageRefusal, type RefusalCause, refusalCode, refusalText } from '../sin-gate/refusal-reason.ts';
import { maskSins } from '../sin-gate/sin-rule.ts';
import { maskCombs } from '../sin-gate/views.ts';
import { MAX_PAGES_PER_REQUEST } from '../sin-gate/reader-protocol.ts';
import { WaitingForBudgetError } from '../sin-gate/spend.ts';
import {
  afterWithdrawal,
  FILER_PAGE_NOT_SEEN,
  type FilerFingerprint,
  type FilerProgress,
  filerAtEnd,
  filerPage,
  filerProgress,
  NO_FILER_YET,
  SEVERAL_FILERS,
} from '../sin-fingerprint/filer-fingerprint.ts';
import { readSealedFingerprint, sealFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';

// The reading job (#520, ADR 0002 item 7): a range of pages through the page store, then Mistral OCR
// on each shown page of it (a product decision), in order, each answer kept as a words file beside its picture.
// A run that has pages left near Twenty's stop pauses, and a following run goes on (#788).

export const READER_NOT_CONFIGURED = 'reader_not_configured';
export const WAITING_FOR_BUDGET = 'WAITING_FOR_BUDGET';
// Twenty stops a run at 300 s. No range starts after this: the gate waits up to 140 s + 10 s a page for a
// range (180 s for four), and its pages then go to OCR, so a range started here ends inside the run.
export const RANGE_START_LIMIT_MS = 110_000;
// no new page is sent after this, so what was paid for is kept; the pages left wait for the next run
export const OCR_TIME_LIMIT_MS = 240_000;
// and no OCR send outlives this, so a hung one is cut off with time left to save and set the status (#638)
export const OCR_RUN_DEADLINE_MS = 280_000;

// Mistral keeps the 240 s above. A page to the local Claude adapter may wait 180 s, so none is sent
// after 100 s: it would be cut off at the deadline, and the rest go on in the next run instead.
export const ocrSendLimitMs = (environment: Record<string, string | undefined>): number =>
  modelDestinationId(environment) === 'claude' ? OCR_RUN_DEADLINE_MS - ocrRequestTimeoutMs(environment) : OCR_TIME_LIMIT_MS;

// Ranges asked from the reader while earlier ones are in OCR. Its helper parses at most three at once.
export const READ_AHEAD = 3;
// a read that takes longer than this says the machine is stuck, so reads go one at a time. A page of a
// drawn form takes 10 to 20 s and three reads run at once, so this is well above that (it was 12 s,
// which one ordinary page passed, and reads then ran one at a time for the rest of the run).
export const SLOW_READ_MS = 60_000;

export const READ_SENTENCES = {
  noPageRead: 'Pages couldn’t be read.',
};

// A reading goes on after a pause at most this many times (#788), so one that never moves still ends.
// #826: the owner set no time limit; the intake's 300 pages at one page a run is 300 runs.
export const MAX_CONTINUED_RUNS = 1_000;

// #988 (CR-1 on #992, product ruling): a first page the reader takes and never answers would otherwise
// pause run after run up to the limit above (hours). From the first run it was answered late, the
// file waits this long, then fails with the reader's own sentence so a person can press Read again.
export const FIRST_PAGE_LATE_MS = 10 * 60_000;
// a mark this old is no chain of late runs (a run stopped and failed by a sweep, then Read again):
// it starts over. A chain that goes on fails at about FIRST_PAGE_LATE_MS + one run.
export const FIRST_PAGE_LATE_STALE_MS = 30 * 60_000;

// confidence is null: neither Mistral nor the reader gives one (product ruling 19)
export type PageWord = ShownWord & { confidence: number | null };

export type PageWordsFile = {
  pageNumber: number;
  words: PageWord[];
  text: string;
  blocks: PageText['blocks'];
  flags: string[];
};

export type ReadDocumentDependencies = PageStoreDependencies & {
  readerConfigured: () => boolean;
  pagesPerRange?: number;
  // ranges asked from the reader ahead of the one in OCR; 0 or unset reads one range at a time
  readAhead?: number;
  // pages of one range sent to OCR at once; unset sends one at a time. Answers are used in page order either way.
  ocrConcurrency?: number;
  // no page is sent to OCR after this long into the run; unset is OCR_TIME_LIMIT_MS
  ocrSendLimitMs?: number;
  // waits between tries when the reader answers slow or busy; [] fails on the first answer
  retryDelaysMs?: readonly number[];
  // the wait between two asks for a turn at a busy reader (#976); unset waits TURN_RETRY_MS
  turnRetryMs?: number;
  readPageText: (page: ShownPage, requestId: string, options: { deadlineAt: number }) => Promise<PageText>;
  uploadPageWords: (json: Uint8Array, fileName: string) => Promise<{ fileId: string }>;
  // the review seal key: a fingerprint is stored only sealed to its document (#671)
  readSealKey?: () => string | undefined;
  now?: () => number;
};

export type OcrSummary = {
  read: number;
  failed: number;
  refused: number;
  withdrawn: number;
  unread: number;
  waitingForBudget: boolean;
  // pages are left for a following run
  paused: boolean;
};

export type ReadDocumentOutcome =
  | { skipped: typeof READER_NOT_CONFIGURED }
  | { store: PageStoreOutcome; ocr: 'not_run' | 'not_saved' | OcrSummary };

type StoredFile = { fileId: string; label: string };

export const pageWordsLabel = (pageNumber: number): string => pageLabel(pageNumber).replace(/\.png$/, '-words.json');

// Each string alone, and the page's pieces joined: a SIN split over two blocks or words passes
// every piece on its own (CR-1 B1 on #636, product ruling 22).
const REASONS_A_PAGE = 6;
// #977: the first view that holds one, named, with a picture of the run (never a digit of it).
export const pageSinCause = (page: ShownPage, text: PageText): RefusalCause | undefined => {
  const blocks = text.blocks.map((block) => block.text);
  const words = page.words.map((word) => word.text);
  // Both orders: reading order is the one the extract path joins (#655); stored order can still
  // join pieces that reading order separates, as on a two-column page. Never weaker than either.
  const inReadingOrder = pageLines(page.words)
    .flat()
    .map((word) => word.text);
  const views: [string, string][] = [
    ['page text', text.text],
    ['blocks joined', blocks.join('\n')],
    ['words in stored order', words.join(' ')],
    ['words in reading order', inReadingOrder.join(' ')],
    ...blocks.map((block): [string, string] => ['one block', block]),
    ...words.map((word): [string, string] => ['one word', word]),
  ];
  const held = views.find(([, view]) => holdsSin(view));
  if (held === undefined) return undefined;
  const [name, view] = held;
  const [shape = ''] = [...maskedPictures(view, maskSins(view).text), ...maskedPictures(view, maskCombs(view).text)];
  return { code: refusalCode(name), shape };
};
export const pageShowsSin = (page: ShownPage, text: PageText): boolean => pageSinCause(page, text) !== undefined;

const pageWordsFile = (page: ShownPage, text: PageText): Uint8Array => {
  const file: PageWordsFile = {
    pageNumber: page.pageNumber,
    words: page.words.map((word) => ({ ...word, confidence: null })),
    text: text.text,
    blocks: text.blocks,
    flags: text.flags,
  };
  return Buffer.from(JSON.stringify(file));
};

class WordsNotSaved extends Error {}

type Log = (fields: Record<string, unknown>) => void;

// 'unknown': a stored value this run can't read (no seal key, a seal that fails), so it writes none.
type FilerState = FilerProgress | { by: 'unknown' };

// The first page rule's choice is stored behind one of these while a reading goes on, so nothing
// reads it as a fingerprint before the end checks the marks (#1048).
const FIRST_PAGE_CHOICE = 'first:';
const FIRST_PAGE_CHOICE_MARKED = 'first+marks:';

// What sinFingerprint holds for a choice; undefined for a filer with no seal key to store it under.
const storedValueOf = (documentId: string, progress: FilerProgress, sealKey: string | undefined): string | null | undefined => {
  const { found } = progress;
  const sealed = found.state === 'one' && sealKey !== undefined ? sealFingerprint(documentId, found.fingerprint, sealKey) : undefined;
  const bare = found.state === 'one' ? sealed : found.state === 'several' ? SEVERAL_FILERS : found.state === 'unseen' ? FILER_PAGE_NOT_SEEN : '';
  if (bare === undefined) return undefined;
  if (progress.by === 'identification' || (!progress.marked && bare === '')) return bare === '' ? null : bare;
  return `${progress.marked ? FIRST_PAGE_CHOICE_MARKED : FIRST_PAGE_CHOICE}${bare}`;
};

// What a finished reading stores: its choice bare, or why it made none.
const endValueOf = (documentId: string, progress: FilerProgress, sealKey: string | undefined) =>
  storedValueOf(documentId, { by: 'identification', found: filerAtEnd(progress) }, sealKey);

const FILER_LOG: Record<FilerProgress['found']['state'], string> = { one: 'stored', several: 'several', unseen: 'page_not_seen', none: 'none' };

// What a run starts from: empty for a new document, the stored fields for one that goes on.
type ReadingState = {
  pageCount: number | undefined;
  pageImages: StoredFile[];
  refusedPages: string[];
  refusalReasons?: string[];
  pageWords: StoredFile[];
  ocrFailed: number[];
  filer: FilerState;
  // #988: the stored mark of the first run whose first page was answered late
  firstPageLateAt?: string | null;
};

type ReadingRun = {
  documentId: string;
  requestId: string;
  // read once, and only by a run that needs the reader
  file: () => Promise<Uint8Array>;
  state: ReadingState;
  // stored pages no run has sent yet, in page order
  pending: ShownPage[];
  // the first page no run has put through the reader
  nextPage: number;
  startedAt: number;
  now: () => number;
  dependencies: Pick<
    ReadDocumentDependencies,
    'updateDocument' | 'readPages' | 'uploadPage' | 'readPageText' | 'uploadPageWords' | 'readSealKey' | 'pagesPerRange' | 'readAhead' | 'ocrConcurrency' | 'ocrSendLimitMs' | 'retryDelaysMs' | 'turnRetryMs'
  >;
  log: Log;
};

type Stop = 'none' | 'time' | 'budget';

type ReadingOutcome = { stored: number; refused: number; ocr: OcrSummary | 'not_saved' } | { failed: FailureCode };

const byNumber = (left: string, right: string): number => Number(left) - Number(right);

// The filer's choice so far, stored before this range's pages go out (#816, #1048), and written only
// when it moved. The log says which case, never the value. Fingerprints that name no filer clear an
// earlier value; a range with none at all (the reader may run with none) proves nothing.
const storeFilerFingerprint = async (
  documentId: string,
  pages: readonly ShownPage[],
  refusedPages: readonly string[],
  known: FilerState,
  dependencies: Pick<ReadDocumentDependencies, 'updateDocument' | 'readSealKey'>,
  log: Log,
): Promise<FilerState> => {
  if (known.by === 'unknown') return known;
  const progress = filerProgress(known, pages, refusedPages.map(Number));
  const sealKey = dependencies.readSealKey?.();
  const value = storedValueOf(documentId, progress, sealKey);
  if (value === undefined) {
    log({ sinFingerprint: 'no_seal_key' });
    return { by: 'unknown' };
  }
  const interim = progress.by === 'first' ? { chosenBy: 'first_page', marked: progress.marked } : {};
  if (value !== storedValueOf(documentId, known, sealKey)) {
    await dependencies.updateDocument(documentId, { sinFingerprint: value });
    log({ sinFingerprint: FILER_LOG[progress.found.state], ...interim });
  } else if (progress.found.state === 'none' && pages.some((page) => (page.sinFingerprints?.length ?? 0) > 0)) {
    await dependencies.updateDocument(documentId, { sinFingerprint: value });
    log({ sinFingerprint: 'not_the_filers', ...interim });
  }
  return progress;
};

// Range by range: the reader, the pictures stored and named, the fingerprint, then each shown page to
// OCR once with its words saved before the next. Then the document's status, or a pause.
const readOn = async ({
  documentId,
  requestId,
  file,
  state,
  pending,
  nextPage: firstUnread,
  startedAt,
  now,
  dependencies,
  log,
}: ReadingRun): Promise<ReadingOutcome> => {
  let { pageCount, pageImages, refusedPages, filer } = state;
  const pageWords = [...state.pageWords];
  const ocrFailed = [...state.ocrFailed];
  let nextPage = firstUnread;
  let stored = 0;
  let refusedByReader = 0;
  let read = 0;
  let failed = 0;
  let refused = 0;
  let withdrawn = 0;
  let unsent = 0;
  let stop: Stop = 'none';
  // #977: why each refused page was refused, a few a page; a text off the alphabet is left out
  const reasons = [...(state.refusalReasons ?? [])];
  const addReasons = (refusals: readonly PageRefusal[]): void => {
    for (const refusal of refusals) {
      const text = refusalText(refusal);
      const onPage = reasons.filter((reason) => reason.startsWith(`${refusal.pageNumber} `)).length;
      if (text !== undefined && onPage < REASONS_A_PAGE && !reasons.includes(text)) reasons.push(text);
    }
  };
  const reasonFields = () => (reasons.length > 0 ? { refusedPageReasons: [...reasons] } : {});
  // written after every page: a run cut off at the timeout keeps what it paid for (CR-1 N3)
  const save = () =>
    dependencies.updateDocument(documentId, {
      pageImages,
      refusedPages,
      ...reasonFields(),
      pageWords: [...pageWords],
      ocrFailedPages: ocrFailed.map(String),
    });
  // The page that named the filer, while this run still sends it. Undefined for one an earlier run
  // sent: pages go out in page order, so no page this run withdraws comes before it.
  let namedOn = filer.by === 'unknown' ? undefined : filerPage(pending, refusedPages.map(Number), filer);
  // Pages to OCR at once, and how many answers may wait to be used. Answers are used in page order, one
  // at a time, by the run itself, so more at once changes the time and not the result.
  const ocrLimit = Math.max(1, dependencies.ocrConcurrency ?? 1);
  const MAX_WAITING_ANSWERS = ocrLimit * 3;
  // One page to OCR and, when it is clean, its words saved. Made at once and used later, in page order.
  type OcrAnswer =
    // not sent: the run's time limit passed, or the run had stopped
    | { kind: 'skipped' }
    | { kind: 'failed'; error: unknown }
    | { kind: 'text'; text: PageText; sinCause: RefusalCause | undefined; uploaded?: { fileId: string }; uploadFailed?: unknown };
  type Waiting = { page: ShownPage; answer: Promise<OcrAnswer>; settled: boolean };
  const waitingAnswers: Waiting[] = [];
  let halted = false;
  let busy = 0;
  const turns: (() => void)[] = [];
  // no page not yet sent is sent from here; the pages waiting for a turn go on to be skipped
  const halt = (): void => {
    halted = true;
    for (const resume of turns.splice(0)) resume();
  };
  const ocrPage = async (page: ShownPage): Promise<OcrAnswer> => {
    while (busy >= ocrLimit && !halted) await new Promise<void>((resolve) => turns.push(resolve));
    if (halted || now() - startedAt >= (dependencies.ocrSendLimitMs ?? OCR_TIME_LIMIT_MS)) {
      turns.shift()?.();
      return { kind: 'skipped' };
    }
    busy += 1;
    try {
      const text = await dependencies.readPageText(page, requestId, { deadlineAt: startedAt + OCR_RUN_DEADLINE_MS });
      const sinCause = pageSinCause(page, text);
      // withdrawn when it is used, so nothing of it is kept
      if (sinCause !== undefined || text.flags.includes(REDACTION_LEAK_SUSPECTED)) return { kind: 'text', text, sinCause };
      try {
        return { kind: 'text', text, sinCause, uploaded: await dependencies.uploadPageWords(pageWordsFile(page, text), pageWordsLabel(page.pageNumber)) };
      } catch (error) {
        return { kind: 'text', text, sinCause, uploadFailed: error };
      }
    } catch (error) {
      // at the cap, or an error that stops the run: no later page is sent, as when pages went one by one
      if (!(error instanceof OcrFailedError || error instanceof SinGateRefusedError)) halt();
      return { kind: 'failed', error };
    } finally {
      busy -= 1;
      turns.shift()?.();
    }
  };
  // The range's pages go to OCR now; the range's own filer choice was stored before this is called.
  const startOcr = (pages: readonly ShownPage[]): void => {
    for (const page of pages) {
      const waiting: Waiting = { page, settled: false, answer: ocrPage(page) };
      void waiting.answer.then(() => {
        waiting.settled = true;
      });
      waitingAnswers.push(waiting);
    }
  };
  // Uses the answers in page order. Answers already in are used at once; an answer still out is waited
  // for only while more than `keep` wait, so the reader runs ahead of OCR by a few pages and no more.
  const useAnswers = async (keep: number): Promise<Stop> => {
    while (waitingAnswers.length > 0) {
      const head = waitingAnswers[0];
      if (waitingAnswers.length <= keep && !head.settled) break;
      // the pages not yet used, this one included
      unsent = waitingAnswers.length;
      const { page } = head;
      used: {
        const answer = await head.answer;
        if (answer.kind === 'skipped') { halt(); return 'time'; }
        if (answer.kind === 'failed') {
          const { error } = answer;
          if (error instanceof WaitingForBudgetError) { halt(); return 'budget'; }
          // a gate refusal (no key, a SIN left) is unread too; the log keeps the two apart
          if (error instanceof OcrFailedError || error instanceof SinGateRefusedError) {
            if (error instanceof SinGateRefusedError) refused += 1;
            else failed += 1;
            ocrFailed.push(page.pageNumber);
            await save();
            break used;
          }
          throw error;
        }
        const { text, sinCause } = answer;
        const showsSin = sinCause !== undefined;
        // Mistral read a SIN in the redacted picture, or the answer still holds one: the picture is
        // withdrawn and the page refused, so nothing of it is shown or kept (product rulings 22, 24)
        if (showsSin || text.flags.includes(REDACTION_LEAK_SUSPECTED)) {
          withdrawn += 1;
          if (showsSin) {
            ocrFailed.push(page.pageNumber);
            failed += 1;
          }
          pageImages = pageImages.filter((shownFile) => shownFile.label !== pageLabel(page.pageNumber));
          refusedPages = [...new Set([...refusedPages, String(page.pageNumber)])].sort(byNumber);
          addReasons([
            ...(text.refusalCauses ?? []).map((cause) => ({ ...cause, pageNumber: page.pageNumber, stage: 'answer' as const })),
            ...(sinCause === undefined ? [] : [{ ...sinCause, pageNumber: page.pageNumber, stage: 'page' as const }]),
          ]);
          // the filer was named at or after this page: this page may be the filer's own (CR-1 on #822)
          const left = filer.by === 'unknown' ? filer : afterWithdrawal(filer, namedOn, page.pageNumber);
          if (left !== filer && left.by !== 'unknown') {
            filer = left;
            await dependencies.updateDocument(documentId, { sinFingerprint: storedValueOf(documentId, left, dependencies.readSealKey?.()) ?? null });
            log({ sinFingerprint: 'withdrawn_page' });
          }
          await save();
          break used;
        }
        if (answer.uploaded === undefined) {
          log({ outcome: 'upload_failed', pageNumber: page.pageNumber, errorClass: errorClass(answer.uploadFailed) });
          throw new WordsNotSaved();
        }
        pageWords.push({ fileId: answer.uploaded.fileId, label: pageWordsLabel(page.pageNumber) });
        read += 1;
        await save();
      }
      waitingAnswers.shift();
    }
    unsent = waitingAnswers.length;
    return 'none';
  };
  const lastShown = () => pageCount ?? 1;
  // Read ahead: the reader's helper parses three ranges at once, so later ranges are asked while
  // the earlier ones go to OCR. Their results are used strictly in page order, and a range is only
  // named in pageImages when it is used, so a run that stops early leaves nothing named.
  // once the reader has been slow, one read at a time: three at once only slow it further
  let readerSlow = false;
  // #988: written with the pause when this run starts a chain of late first-page answers
  let lateMark: string | undefined;
  // one gate in front of the reader, shared by every range and every try: it holds the reads at the
  // read-ahead count, and once any read is slow it holds them at one, retries included
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  const allowed = () => (readerSlow ? 1 : Math.max(1, dependencies.readAhead ?? 0));
  // the write that said "waiting for the reader", so the next stored range can take it back
  let waitingNoted: Promise<unknown> | undefined;
  const noLongerWaiting = async (): Promise<{ waitingForReaderAt?: null }> => {
    if (waitingNoted === undefined) return {};
    await waitingNoted;
    waitingNoted = undefined;
    return { waitingForReaderAt: null };
  };
  const readerDependencies = {
    ...dependencies,
    readPages: async (request: Parameters<typeof dependencies.readPages>[0]) => {
      while (inFlight >= allowed()) await new Promise<void>((resolve) => waiting.push(resolve));
      inFlight += 1;
      const began = Date.now();
      try {
        return await dependencies.readPages(request);
      } finally {
        inFlight -= 1;
        if (Date.now() - began > SLOW_READ_MS) readerSlow = true;
        waiting.shift()?.();
      }
    },
    onReaderSlow: () => { readerSlow = true; },
    // #988: left out, held on review as a page not read; the file goes on
    onPageTooSlow: (pageNumber: number) => log({ outcome: PAGE_TOO_SLOW, pageNumber }),
    // #976: a read waits for its turn at the reader until no range may start, then the run pauses
    waitUntil: startedAt + RANGE_START_LIMIT_MS,
    now,
    onWaiting: () => {
      waitingNoted ??= dependencies.updateDocument(documentId, { waitingForReaderAt: new Date(now()).toISOString() }).catch(() => undefined);
    },
  };
  type Ahead = { lastPage: number; result: Promise<{ range: StoredRange } | { error: unknown }> };
  const ahead: Ahead[] = [];
  let askedTo = firstUnread - 1;
  const ask = (firstPage: number, lastPage: number): void => {
    const knownCount = pageCount;
    askedTo = lastPage;
    ahead.push({
      lastPage,
      result: (async () => {
        try {
          return { range: await storeRange({ requestId, file: await file(), firstPage, lastPage }, knownCount, readerDependencies, log) };
        } catch (error) {
          return { error };
        }
      })(),
    });
  };
  const topUp = (): void => {
    const per = dependencies.pagesPerRange ?? MAX_PAGES_PER_REQUEST;
    // the first page alone: its answer gives the count every later range is checked against
    if (pageCount === undefined) {
      if (ahead.length === 0) ask(firstUnread, firstUnread);
      return;
    }
    // without read-ahead, one range at a time and only when the loop needs it
    while (ahead.length < (readerSlow ? 1 : Math.max(1, dependencies.readAhead ?? 0)) && askedTo < lastShown()) {
      const firstPage = askedTo + 1;
      ask(firstPage, Math.min(firstPage + per - 1, lastShown()));
    }
  };
  try {
    startOcr(pending);
    stop = await useAnswers(ocrLimit > 1 ? MAX_WAITING_ANSWERS : 0);
    while (stop === 'none' && nextPage <= lastShown()) {
      if (now() - startedAt >= RANGE_START_LIMIT_MS) {
        stop = 'time';
        break;
      }
      topUp();
      const next = ahead.shift();
      if (next === undefined) break;
      const answer = await next.result;
      // the reader had others ahead for as long as this run could wait: a pause, never a failure
      if ('error' in answer && answer.error instanceof ReaderBusyError) {
        log({ outcome: 'reader_busy', readerCode: answer.error.readerCode ?? null });
        // #988: the first page taken and answered late again: past the bound, the file fails
        if (pageCount === undefined && ANSWERED_LATE_CODES.has(answer.error.readerCode ?? '')) {
          const since = Date.parse(state.firstPageLateAt ?? '');
          const chain = Number.isFinite(since) && now() - since <= FIRST_PAGE_LATE_STALE_MS;
          if (chain && now() - since >= FIRST_PAGE_LATE_MS) throw new PageStoreFailure('reader_not_answering', answer.error.readerCode);
          if (!chain) lateMark = new Date(startedAt).toISOString();
        }
        stop = 'time';
        break;
      }
      if ('error' in answer) throw answer.error;
      const { range } = answer;
      const lastPage = next.lastPage;
      if (pageCount === undefined) {
        pageCount = range.pageCount;
        // #988: the first page answered, so a late mark from earlier runs is taken back
        await dependencies.updateDocument(documentId, { pageCount, ...(typeof state.firstPageLateAt === 'string' ? { firstPageLateAt: null } : {}) });
      }
      if ((dependencies.readAhead ?? 0) > 0) topUp();
      pageImages = [...pageImages, ...range.pageImages];
      refusedPages = [...new Set([...refusedPages, ...range.refusedPages.map(String)])].sort(byNumber);
      // A picture is named only here, after the reader masked it and it was stored.
      addReasons(range.refusals ?? []);
      await dependencies.updateDocument(documentId, { pageImages, refusedPages, ...reasonFields(), ...(await noLongerWaiting()) });
      stored += range.pageImages.length;
      refusedByReader += range.refusedPages.length;
      nextPage = lastPage + 1;
      const before = filer;
      filer = await storeFilerFingerprint(documentId, range.pages, refusedPages, filer, dependencies, log);
      if (filer !== before && filer.by !== 'unknown' && filer.found.state === 'one') namedOn = filer.pageNumber ?? namedOn;
      startOcr(range.pages);
      stop = await useAnswers(ocrLimit > 1 ? MAX_WAITING_ANSWERS : 0);
    }
    // what is still out is used before the status is set
    const rest = await useAnswers(0);
    if (rest !== 'none') stop = rest;
    // READY is the extraction step's to set; a good run leaves the document PROCESSING (ruling 26)
    if (stop === 'time') {
      // its own write: this field's update event starts the run that goes on
      await dependencies.updateDocument(documentId, { readingPausedAt: new Date(now()).toISOString(), ...(lateMark === undefined ? {} : { firstPageLateAt: lateMark }) });
    } else if (stop === 'budget') {
      await dependencies.updateDocument(documentId, { status: WAITING_FOR_BUDGET });
    } else if (pageWords.length === 0) {
      // the reader showed no page at all, as far as this run can tell; a withdrawn one was shown
      const noneShown = stored === 0 && state.pageImages.length === 0 && ocrFailed.length === 0;
      if (noneShown) throw new PageStoreFailure('no_page_shown');
      await dependencies.updateDocument(documentId, { status: 'FAILED', failureReason: READ_SENTENCES.noPageRead });
    } else {
      if (filer.by === 'first') {
        const sealKey = dependencies.readSealKey?.();
        const end = endValueOf(documentId, filer, sealKey);
        if (end !== storedValueOf(documentId, filer, sealKey)) {
          await dependencies.updateDocument(documentId, { sinFingerprint: end ?? null });
          log({ sinFingerprint: `end_${FILER_LOG[filerAtEnd(filer).state]}`, marked: filer.marked });
        }
      }
      // its own write, last: this field's update event starts the extraction step (#523)
      await dependencies.updateDocument(documentId, { pagesReadAt: new Date(now()).toISOString() });
    }
  } catch (error) {
    // no page is sent from here, and every page already out is finished before the status is written,
    // so nothing writes to a document that has failed
    halt();
    await Promise.allSettled(waitingAnswers.map((waiting) => waiting.answer));
    // never left PROCESSING: an unexpected error fails the document too, then is thrown on
    const notSaved = error instanceof WordsNotSaved;
    const failure = error instanceof PageStoreFailure ? error : new PageStoreFailure(notSaved ? 'page_not_saved' : 'job_failed');
    await dependencies.updateDocument(documentId, {
      status: 'FAILED',
      failureReason: PAGE_STORE_SENTENCES[failure.failureCode],
      // #988: Read again starts a new wait
      ...(failure.failureCode === 'reader_not_answering' ? { firstPageLateAt: null } : {}),
    });
    // codes only: the reader's codes are value-free by its protocol
    log({ outcome: notSaved ? 'not_saved' : 'failed', failureCode: failure.failureCode, readerCode: failure.readerCode ?? null });
    if (notSaved) return { stored, refused: refusedByReader, ocr: 'not_saved' };
    if (failure !== error) throw error;
    return { failed: failure.failureCode };
  }
  // pages not sent: the rest of the range that stopped, and every page after it
  const unread = stop === 'none' ? 0 : unsent + Math.max(0, lastShown() - nextPage + 1);
  const summary: OcrSummary = {
    read,
    failed,
    refused,
    withdrawn,
    unread,
    waitingForBudget: stop === 'budget',
    paused: stop === 'time',
  };
  // counts only: page text never goes to a log
  const outcome = stop === 'time' ? 'paused' : stop === 'budget' ? 'waiting_for_budget' : 'read';
  log({ outcome, pageCount: pageCount ?? null, stored, ...summary, refusedByReader });
  return { stored, refused: refusedByReader, ocr: summary };
};

const once = <TValue>(load: () => Promise<TValue>): (() => Promise<TValue>) => {
  let loaded: Promise<TValue> | undefined;
  return () => (loaded ??= load());
};

export const readDocument = async (
  documentId: string,
  requestId: string,
  creation: CreationFacts,
  dependencies: ReadDocumentDependencies,
): Promise<ReadDocumentOutcome> => {
  const logger = dependencies.logger ?? console;
  // no ids: an unset reader is a setup fact, not a document's
  if (!dependencies.readerConfigured()) {
    logger.info(JSON.stringify({ event: 'read_document', outcome: READER_NOT_CONFIGURED }));
    return { skipped: READER_NOT_CONFIGURED };
  }
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const log: Log = (fields) => logger.info(JSON.stringify({ event: 'ocr_document', requestId, ...fields }));

  const claim = await claimForReading(documentId, creation, dependencies, log);
  if (claim !== 'claimed') return { store: claim, ocr: 'not_run' };
  const outcome = await readOn({
    documentId,
    requestId,
    file: once(async () => (await dependencies.readDocument(documentId)).bytes),
    state: { pageCount: undefined, pageImages: [], refusedPages: [], pageWords: [], ocrFailed: [], filer: NO_FILER_YET },
    pending: [],
    nextPage: 1,
    startedAt,
    now,
    dependencies,
    log,
  });
  if ('failed' in outcome) return { store: outcome, ocr: 'not_run' };
  return { store: { stored: outcome.stored, refused: outcome.refused }, ocr: outcome.ocr };
};

// The stored fields a run that goes on starts from (#635, #788).
export type StoredPages = {
  pageCount: number | null;
  pageImages: StoredFile[];
  refusedPages: string[];
  refusedPageReasons?: string[];
  pageWords: StoredFile[];
  ocrFailedPages: string[];
  sinFingerprint?: string | null;
  readingRuns?: number | null;
  firstPageLateAt?: string | null;
};

type GoOnDependencies = Pick<
  ReadDocumentDependencies,
  | 'readerConfigured'
  | 'pagesPerRange'
  | 'readAhead'
  | 'ocrConcurrency'
  | 'ocrSendLimitMs'
  | 'retryDelaysMs'
  | 'turnRetryMs'
  | 'readDocument'
  | 'readPages'
  | 'uploadPage'
  | 'readPageText'
  | 'uploadPageWords'
  | 'updateDocument'
  | 'readSealKey'
  | 'logger'
  | 'now'
> & {
  readStoredPages: (documentId: string) => Promise<StoredPages | undefined>;
};

export type ResumeReadingDependencies = GoOnDependencies & {
  // One update, WAITING_FOR_BUDGET to PROCESSING, only while its pages are unread: true for the one
  // run that moved it, so of two runs only one reads.
  claimWaitingRead: (documentId: string) => Promise<boolean>;
};

export type ContinueReadingDependencies = GoOnDependencies & {
  // One update that empties readingPausedAt, only while it is set and the pages are unread: true for
  // the one run that emptied it, so of two runs only one reads (#788).
  claimPausedRead: (documentId: string) => Promise<boolean>;
};

export type ResumeReadingOutcome =
  | { skipped: typeof READER_NOT_CONFIGURED | 'not_claimed' }
  | { failed: FailureCode }
  | { ocr: OcrSummary | 'not_saved' };

const pageNumberOf = (label: string): number | undefined => {
  const match = /^page-(\d+)(?:-words\.json|\.png)$/.exec(label);
  return match === null ? undefined : Number(match[1]);
};

// The choice a run goes on from, back from the field storedValueOf wrote.
const storedFiler = (documentId: string, stored: StoredPages['sinFingerprint'], sealKey: string | undefined): FilerState => {
  if (stored === undefined || stored === null || stored === '') return NO_FILER_YET;
  const prefix = [FIRST_PAGE_CHOICE_MARKED, FIRST_PAGE_CHOICE].find((start) => stored.startsWith(start));
  const bare = prefix === undefined ? stored : stored.slice(prefix.length);
  const fingerprint = readSealedFingerprint(documentId, bare, sealKey);
  const found: FilerFingerprint | undefined =
    bare === '' ? { state: 'none' } : bare === SEVERAL_FILERS ? { state: 'several' } : bare === FILER_PAGE_NOT_SEEN ? { state: 'unseen' } : fingerprint && { state: 'one', fingerprint };
  if (found === undefined) return { by: 'unknown' };
  return prefix === undefined ? { by: 'identification', found } : { by: 'first', marked: prefix === FIRST_PAGE_CHOICE_MARKED, found };
};

// A reading goes on from the stored fields. A page with a words file, an OCR failure, or a withdrawn
// picture was sent and paid for once, so it is never sent again. A page with a picture was through
// the reader, so its picture is not stored again; pages no run has read go range by range.
const goOnReading = async (
  documentId: string,
  requestId: string,
  event: string,
  claim: (documentId: string) => Promise<boolean>,
  dependencies: GoOnDependencies,
  afterPause = false,
): Promise<ResumeReadingOutcome> => {
  const logger = dependencies.logger ?? console;
  if (!dependencies.readerConfigured()) {
    logger.info(JSON.stringify({ event, outcome: READER_NOT_CONFIGURED }));
    return { skipped: READER_NOT_CONFIGURED };
  }
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const log: Log = (fields) => logger.info(JSON.stringify({ event, requestId, ...fields }));
  if (!(await claim(documentId))) {
    log({ outcome: 'not_claimed' });
    return { skipped: 'not_claimed' };
  }
  const fail = async (failureCode: FailureCode, readerCode: string | null): Promise<ResumeReadingOutcome> => {
    await dependencies.updateDocument(documentId, { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES[failureCode] });
    log({ outcome: 'failed', failureCode, readerCode });
    return { failed: failureCode };
  };
  const unreadable = (readerCode: string) => fail('unreadable', readerCode);
  const file = once(async () => (await dependencies.readDocument(documentId)).bytes);
  // the stored fields, and the reader again for the unsent pages only: it gives their words, which no field keeps
  type Prepared = { stored: StoredPages; pageCount: number | undefined; pages: ShownPage[]; nextPage: number };
  const prepare = async (): Promise<Prepared | ResumeReadingOutcome> => {
    const stored = await dependencies.readStoredPages(documentId);
    if (stored === undefined) return unreadable('stored_pages');
    // counted before anything else (#976): a run that waited for the reader and stored nothing
    // is a run too, so a reading that never moves still ends
    if (afterPause) {
      const runs = (stored.readingRuns ?? 0) + 1;
      if (runs > MAX_CONTINUED_RUNS) return fail('too_many_runs', null);
      await dependencies.updateDocument(documentId, { readingRuns: runs });
    }
    // The first page never finished (the reader was slow or down), so nothing is stored: read it all.
    if (stored.pageCount === null) {
      const none = stored.pageImages.length + stored.pageWords.length + stored.ocrFailedPages.length + stored.refusedPages.length;
      if (none > 0) return unreadable('stored_pages');
      return { stored, pageCount: undefined, pages: [], nextPage: 1 };
    }
    const sent = new Set([
      ...stored.pageWords.map((storedFile) => pageNumberOf(storedFile.label)),
      ...stored.ocrFailedPages.map(Number),
    ]);
    const numbers = stored.pageImages.map((storedFile) => pageNumberOf(storedFile.label));
    const shownNumbers = numbers.filter((pageNumber): pageNumber is number => pageNumber !== undefined);
    if (shownNumbers.length !== numbers.length) return unreadable('page_label');
    // Every page up to the last one answered is shown, refused or sent, or the next page can't be known.
    const known = [...shownNumbers, ...stored.refusedPages.map(Number), ...sent];
    const answered = [...new Set(known)].sort((left, right) => Number(left) - Number(right));
    if (answered.some((pageNumber, index) => pageNumber !== index + 1)) return unreadable('stored_pages_gap');
    const nextPage = answered.length + 1;
    const toSend = shownNumbers.filter((pageNumber) => !sent.has(pageNumber)).sort((left, right) => left - right);
    const pages: ShownPage[] = [];
    // grouped by range, not by count: a page left out (refused, sent) can sit between two that go (CR-1 B1)
    for (let start = 0; start < toSend.length; ) {
      const wanted = toSend.slice(start).filter((pageNumber) => pageNumber < toSend[start] + (dependencies.pagesPerRange ?? MAX_PAGES_PER_REQUEST));
      start += wanted.length;
      const result = await readRange({ ...dependencies, waitUntil: startedAt + RANGE_START_LIMIT_MS, now }, {
        requestId,
        file: await file(),
        firstPage: wanted[0],
        lastPage: wanted[wanted.length - 1],
      });
      // the same file must give the same pages: a count that moved or a page it now refuses stops the run
      if (result.pageCount !== stored.pageCount) return unreadable('page_count_changed');
      for (const pageNumber of wanted) {
        const page = result.pages.find((candidate) => candidate.pageNumber === pageNumber);
        if (page === undefined) return unreadable('page_not_shown');
        pages.push(page);
      }
    }
    return { stored, pageCount: stored.pageCount, pages, nextPage };
  };
  let prepared: Awaited<ReturnType<typeof prepare>>;
  try {
    prepared = await prepare();
  } catch (error) {
    // #976: the reader had others ahead for as long as this run could wait. Paused again, nothing
    // sent, nothing failed: the next run starts from the same stored pages.
    if (error instanceof ReaderBusyError) {
      await dependencies.updateDocument(documentId, { readingPausedAt: new Date(now()).toISOString() });
      log({ outcome: 'reader_busy', readerCode: error.readerCode ?? null });
      return { ocr: { read: 0, failed: 0, refused: 0, withdrawn: 0, unread: 0, waitingForBudget: false, paused: true } };
    }
    // the reader down, or its refusal: the reader's own sentence, as for a range, and no throw
    if (error instanceof PageStoreFailure) return fail(error.failureCode, error.readerCode ?? null);
    // never left PROCESSING: nothing else would move it, and nothing was sent yet
    await dependencies.updateDocument(documentId, { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.job_failed });
    log({ outcome: 'failed', errorClass: errorClass(error) });
    throw error;
  }
  if (!('stored' in prepared)) return prepared;
  const { stored, pageCount, pages, nextPage } = prepared;
  const outcome = await readOn({
    documentId,
    requestId,
    file,
    state: {
      pageCount,
      pageImages: stored.pageImages,
      refusedPages: stored.refusedPages,
      refusalReasons: stored.refusedPageReasons,
      pageWords: stored.pageWords,
      ocrFailed: stored.ocrFailedPages.map(Number),
      filer: storedFiler(documentId, stored.sinFingerprint, dependencies.readSealKey?.()),
      firstPageLateAt: stored.firstPageLateAt ?? null,
    },
    pending: pages,
    nextPage,
    startedAt,
    now,
    dependencies,
    log,
  });
  return 'failed' in outcome ? outcome : { ocr: outcome.ocr };
};

// A document the cap stopped mid-read (#635), from its first page no run has sent.
export const resumeReading = (documentId: string, requestId: string, dependencies: ResumeReadingDependencies) =>
  goOnReading(documentId, requestId, 'resume_reading', dependencies.claimWaitingRead, dependencies);

// A document a run paused with pages left (#788), from where that run stopped.
export const continueReading = (documentId: string, requestId: string, dependencies: ContinueReadingDependencies) =>
  goOnReading(documentId, requestId, 'continue_reading', dependencies.claimPausedRead, dependencies, true);
