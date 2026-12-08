import { errorClass, PAGE_STORE_SENTENCES } from '../pages/store-pages.ts';
import { type GateLogger } from '../sin-gate/gate.ts';

// #749: the reading job runs once, on create. Dropped over Twenty's per-minute job limit, or thrown
// before its claim, it leaves the document UPLOADED with no message, and no other pass takes UPLOADED.

export const UPLOAD_CANDIDATES = 5;
// A reading may send OCR for up to 280 s from its own start; one started later than this into the
// tick could outlive Twenty's 300 s stop, so no further document is tried after it.
export const READ_START_WINDOW_MS = 5_000;

// What the trigger's reading run did from the sweep's claim: 'read' once it claimed the document,
// however the reading ended; the others wrote and paid for nothing.
export type UploadRead =
  | { outcome: 'read'; errorClass?: string }
  | { outcome: 'not_claimed' }
  | { outcome: 'rejected'; message: string }
  | { outcome: 'gate_failed' };

export type ReadDroppedUploadsDependencies = {
  // no reader: the trigger leaves a document UPLOADED on purpose, so the sweep does too
  readerConfigured: () => boolean;
  // UPLOADED, never claimed, created over the grace ago; oldest first
  listDroppedUploads: (first: number) => Promise<string[]>;
  readUpload: (documentId: string) => Promise<UploadRead>;
  // one update, only while it is still UPLOADED and never claimed: false when a run took it first
  endUpload: (documentId: string, fields: { status: 'REJECTED' | 'FAILED'; failureReason: string }) => Promise<boolean>;
  // #788: paused over the grace ago, so its update event was lost; longest paused first
  listPausedReads: (first: number) => Promise<string[]>;
  // true only for the one run that took the document from its pause
  continuePausedRead: (documentId: string) => Promise<boolean>;
  now: () => number;
  logger?: GateLogger;
};

export type ReadDroppedUploadsSummary = {
  found: number;
  continued: number;
  read: number;
  rejected: number;
  failed: number;
  skipped: number;
  errors: string[];
};

export const readDroppedUploads = async (
  dependencies: ReadDroppedUploadsDependencies,
): Promise<ReadDroppedUploadsSummary | { skipped: 'reader_not_configured' }> => {
  const logger = dependencies.logger ?? console;
  if (!dependencies.readerConfigured()) {
    logger.info(JSON.stringify({ event: 'read_dropped_uploads', outcome: 'reader_not_configured' }));
    return { skipped: 'reader_not_configured' };
  }
  const startedAt = dependencies.now();
  const summary: ReadDroppedUploadsSummary = { found: 0, continued: 0, read: 0, rejected: 0, failed: 0, skipped: 0, errors: [] };
  // First, and the only reading of the tick when one is taken: a paused document is half read.
  for (const documentId of await dependencies.listPausedReads(UPLOAD_CANDIDATES)) {
    if (dependencies.now() - startedAt > READ_START_WINDOW_MS) break;
    try {
      if (await dependencies.continuePausedRead(documentId)) summary.continued += 1;
    } catch (error) {
      // it may have taken the document before it threw, so the tick's one reading is spent
      summary.errors.push(errorClass(error));
      summary.continued += 1;
    }
    if (summary.continued > 0) {
      logger.info(JSON.stringify({ event: 'read_dropped_uploads', ...summary }));
      return summary;
    }
  }
  const documentIds = await dependencies.listDroppedUploads(UPLOAD_CANDIDATES);
  summary.found = documentIds.length;
  for (const documentId of documentIds) {
    if (dependencies.now() - startedAt > READ_START_WINDOW_MS) break;
    try {
      const read = await dependencies.readUpload(documentId);
      if (read.outcome === 'read') {
        summary.read += 1;
        if (read.errorClass !== undefined) summary.errors.push(read.errorClass);
        break;
      }
      if (read.outcome === 'not_claimed') {
        summary.skipped += 1;
        continue;
      }
      // ended here, so a document whose check keeps failing is never tried again and blocks no other
      const fields =
        read.outcome === 'rejected'
          ? ({ status: 'REJECTED', failureReason: read.message } as const)
          : ({ status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.job_failed } as const);
      if (await dependencies.endUpload(documentId, fields)) {
        summary[read.outcome === 'rejected' ? 'rejected' : 'failed'] += 1;
      } else {
        summary.skipped += 1;
      }
    } catch (error) {
      // the claim itself threw: nothing was read, so the next document is tried
      summary.errors.push(errorClass(error));
    }
  }
  logger.info(JSON.stringify({ event: 'read_dropped_uploads', ...summary }));
  return summary;
};
