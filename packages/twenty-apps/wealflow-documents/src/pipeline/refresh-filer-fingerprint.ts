import { PageStoreFailure, type PageStoreDependencies, readRange } from '../pages/store-pages.ts';
import { filerAtEnd, type FilerProgress, filerProgress, NO_FILER_YET } from '../sin-fingerprint/filer-fingerprint.ts';
import { sealFingerprint } from '../sin-fingerprint/sin-fingerprint.ts';
import { MAX_PAGES_PER_REQUEST } from '../sin-gate/reader-protocol.ts';
import { RANGE_START_LIMIT_MS, READER_NOT_CONFIGURED } from './read-document.ts';

// #816: the filer's fingerprint worked out again for one document that finished reading without
// one. The stored original goes through the local reader only, by the reading's own rule, to the
// last page: a second return's page 1 anywhere after the first makes it several (CR-2 B1 on #1050).
// Nothing is sent out, nothing is paid, and no other field of the document is written. A document
// already confirmed to a person is refused (#825). The stored pictures can't serve: the SIN is
// blacked out in them.

export const REFRESH_EVENT = 'refresh_filer_fingerprint';

export type RefreshRefusal =
  | 'bad_request'
  | 'not_found'
  | 'still_reading'
  | 'already_set'
  // #825: a document confirmed to a person. Nothing here compares its fingerprint with the person's,
  // so it is never filled: the confirm route's check would be skipped (option 1)
  | 'already_linked'
  | 'no_seal_key'
  | typeof READER_NOT_CONFIGURED
  | 'reader_failed'
  | 'out_of_time'
  // the pages name no filer, or show two
  | 'no_filer'
  | 'several'
  // a page that may be the filer's own was refused, in the reading or here, or a T1's or a notice's
  // identification page was not read
  | 'page_not_seen'
  | 'changed_meanwhile';

export type RefreshOutcome = { ok: true; outcome: 'stored'; pagesRead: number } | { ok: false; code: RefreshRefusal; pagesRead: number };

export type RefreshState = { pagesReadAt: string | null; sinFingerprint: string | null; refusedPages: readonly string[]; personId: string | null };

export type RefreshDependencies = Pick<PageStoreDependencies, 'readDocument' | 'readPages'> & {
  // undefined when the caller can't see the document, or it is not there
  readStateAsCaller: (documentId: string) => Promise<RefreshState | undefined>;
  // one update, only while the field is still empty: true when this call filled it
  storeFingerprint: (documentId: string, sealed: string) => Promise<boolean>;
  readerConfigured: () => boolean;
  readSealKey: () => string | undefined;
  newRequestId: () => string;
  now?: () => number;
  logger?: { info: (line: string) => void };
};

const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An identification page that found several filers, or may hide one, stays so whatever comes after.
const settled = (progress: FilerProgress) => progress.by === 'identification' && progress.found.state !== 'one';

const documentIdOf = (body: unknown): string | undefined => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const { documentId } = body as Record<string, unknown>;
  return typeof documentId === 'string' && ID_SHAPE.test(documentId) ? documentId : undefined;
};

export const refreshFilerFingerprint = async (body: unknown, dependencies: RefreshDependencies): Promise<RefreshOutcome> => {
  const now = dependencies.now ?? Date.now;
  const logger = dependencies.logger ?? console;
  const startedAt = now();
  let pagesRead = 0;
  // codes and counts only: never an id's file, a name or a value
  const end = (outcome: RefreshOutcome): RefreshOutcome => {
    logger.info(JSON.stringify({ event: REFRESH_EVENT, outcome: outcome.ok ? outcome.outcome : outcome.code, pagesRead }));
    return outcome;
  };
  const refuse = (code: RefreshRefusal): RefreshOutcome => end({ ok: false, code, pagesRead });

  const documentId = documentIdOf(body);
  if (documentId === undefined) return refuse('bad_request');
  const state = await dependencies.readStateAsCaller(documentId);
  if (state === undefined) return refuse('not_found');
  // a reading still going on stores it itself
  if (state.pagesReadAt === null || state.pagesReadAt === '') return refuse('still_reading');
  if (state.sinFingerprint !== null && state.sinFingerprint !== '') return refuse('already_set');
  if (state.personId !== null) return refuse('already_linked');
  const sealKey = dependencies.readSealKey();
  if (sealKey === undefined) return refuse('no_seal_key');
  if (!dependencies.readerConfigured()) return refuse(READER_NOT_CONFIGURED);

  const requestId = dependencies.newRequestId();
  let progress = NO_FILER_YET;
  // the reading's refusals count too: a page it withdrew after showing it is shown again here
  const refusedPages = state.refusedPages.map(Number);
  try {
    const { bytes } = await dependencies.readDocument(documentId);
    let pageCount: number | undefined;
    let nextPage = 1;
    while (!settled(progress) && nextPage <= (pageCount ?? 1)) {
      if (now() - startedAt >= RANGE_START_LIMIT_MS) return refuse('out_of_time');
      // the same ranges a reading asks for, so the same page decides
      const lastPage = pageCount === undefined ? 1 : Math.min(nextPage + MAX_PAGES_PER_REQUEST - 1, pageCount);
      const range = await readRange(dependencies, { requestId, file: bytes, firstPage: nextPage, lastPage });
      if (pageCount !== undefined && range.pageCount !== pageCount) throw new PageStoreFailure('unreadable', 'page_count_changed');
      pageCount = range.pageCount;
      pagesRead += lastPage - nextPage + 1;
      nextPage = lastPage + 1;
      refusedPages.push(...range.refusedPages);
      progress = filerProgress(progress, range.pages, refusedPages);
    }
  } catch {
    return refuse('reader_failed');
  }
  const found = filerAtEnd(progress);
  if (found.state === 'none') return refuse('no_filer');
  if (found.state === 'several') return refuse('several');
  if (found.state === 'unseen') return refuse('page_not_seen');
  const filled = await dependencies.storeFingerprint(documentId, sealFingerprint(documentId, found.fingerprint, sealKey));
  return filled ? end({ ok: true, outcome: 'stored', pagesRead }) : refuse('changed_meanwhile');
};
