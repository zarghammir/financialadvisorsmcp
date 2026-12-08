// #629 "Read again": which documents may be read again, and what the document looks like after.
// The owner allowed paying for OCR again (13 Nov). To keep that bounded, a document gets a small
// number of tries. Plain values in and out; no server imports. The route and the button that call
// this are not built yet.

export const MAX_READ_AGAINS = 2;

export type ReadAgainDocument = {
  status: string;
  readAgainCount?: number | null;
};

export type ReadAgainResult =
  | {
      ok: true;
      // pagesReadAt is left alone: a page already read is never paid for twice (#635)
      update: { status: 'UPLOADED'; failureReason: null; claimedAt: null; readAgainCount: number };
    }
  | { ok: false; code: 'not_failed' | 'limit_reached' };

export const readAgain = (document: ReadAgainDocument): ReadAgainResult => {
  // a REJECTED file is the wrong kind of file, reading it again changes nothing; a PROCESSING or
  // WAITING_FOR_BUDGET document is already moving
  if (document.status !== 'FAILED') return { ok: false, code: 'not_failed' };
  const count = Number.isSafeInteger(document.readAgainCount) && (document.readAgainCount as number) > 0 ? (document.readAgainCount as number) : 0;
  if (count >= MAX_READ_AGAINS) return { ok: false, code: 'limit_reached' };
  return { ok: true, update: { status: 'UPLOADED', failureReason: null, claimedAt: null, readAgainCount: count + 1 } };
};
