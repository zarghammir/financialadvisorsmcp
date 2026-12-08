// Where the check screen was opened from. It rides in the address, so Previous and Next keep it,
// and the back link and the last button take the person back there. No imports: tests load it.
export type OriginPage = 'upload' | 'check-answers';

export type ReviewOrigin = { kind: 'dashboard'; dashboardId: string } | { kind: 'page'; page: OriginPage; pageLayoutId: string };

// An Upload widget on a dashboard still sends this one.
export const DASHBOARD_PARAM = 'uploadDashboardId';
export const PAGE_PARAM = 'reviewFrom';
export const PAGE_ID_PARAM = 'reviewPageId';

export const QUEUE_PARAM = 'reviewDocumentIds';

const ORIGIN_PAGES: readonly string[] = ['upload', 'check-answers'] satisfies OriginPage[];
const WORKSPACE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DOCUMENT_ID = /^[a-f0-9-]{36}$/i;

// Check answers sends this word, not its documents: the check screen reads that queue again itself,
// so the address stays the same length however many documents wait.
export const TO_CHECK_QUEUE = 'to-check';

export const readsQueueAgain = (search: URLSearchParams): boolean => search.get(QUEUE_PARAM) === TO_CHECK_QUEUE;

// Upload's own list, the files just uploaded, short enough to ride in the address.
export const reviewQueue = (search: URLSearchParams): string[] => [
  ...new Set((search.get(QUEUE_PARAM) ?? '').split(',').filter((id) => DOCUMENT_ID.test(id))),
];

// Previous and Next carry the queue on as it came: the word, or Upload's list.
export const queueParam = (search: URLSearchParams): string => (readsQueueAgain(search) ? TO_CHECK_QUEUE : reviewQueue(search).join(','));

// A page of its own sits at /page/<its workspace id>; anywhere else there is no page to go back to.
export const pageLayoutIdIn = (pathname: string | null | undefined): string | null => {
  const id = /\/page\/([^/?#]+)\/?$/.exec(pathname ?? '')?.[1];
  return id !== undefined && WORKSPACE_ID.test(id) ? id : null;
};

// The screen that opens the check screen names itself: a dashboard first, then its own page.
export const originOf = (page: OriginPage, pathname: string | null | undefined, dashboardId?: string | null): ReviewOrigin | null => {
  if (dashboardId) return { kind: 'dashboard', dashboardId };
  const pageLayoutId = pageLayoutIdIn(pathname);
  return pageLayoutId === null ? null : { kind: 'page', page, pageLayoutId };
};

export const reviewOrigin = (search: URLSearchParams): ReviewOrigin | null => {
  const dashboardId = search.get(DASHBOARD_PARAM);
  if (dashboardId) return { kind: 'dashboard', dashboardId };
  const page = search.get(PAGE_PARAM) ?? '';
  const pageLayoutId = search.get(PAGE_ID_PARAM) ?? '';
  return ORIGIN_PAGES.includes(page) && WORKSPACE_ID.test(pageLayoutId) ? { kind: 'page', page: page as OriginPage, pageLayoutId } : null;
};

export const originParams = (origin: ReviewOrigin | null): Record<string, string> => {
  if (origin === null) return {};
  if (origin.kind === 'dashboard') return { [DASHBOARD_PARAM]: origin.dashboardId };
  return { [PAGE_PARAM]: origin.page, [PAGE_ID_PARAM]: origin.pageLayoutId };
};

// Where the open document sits in its queue, and the documents either side of it. Not complete
// when the server's count was cut short, so the total may be low.
export type QueuePlace = { position: number; total: number; previousId?: string; nextId?: string; complete: boolean };

export const placeInList = (ids: readonly string[], currentId: string | null | undefined): QueuePlace | null => {
  const index = currentId ? ids.indexOf(currentId) : -1;
  if (index === -1) return null;
  return { position: index + 1, total: ids.length, previousId: ids[index - 1], nextId: ids[index + 1], complete: true };
};

// What the queue bar shows. Upload's place is in the address, so it is there at once; Check answers'
// is read for each document opened, and kept while it stays open, even if it gets its client.
export type PlaceRead = { documentId: string; place: QueuePlace | null } | { documentId: string; failed: true };
export type QueueBar = { kind: 'none' } | { kind: 'loading' } | { kind: 'failed' } | { kind: 'place'; place: QueuePlace };

export const queueBar = (search: URLSearchParams, documentId: string | null | undefined, read: PlaceRead | null): QueueBar => {
  if (!readsQueueAgain(search)) {
    const place = placeInList(reviewQueue(search), documentId);
    return place !== null && place.total > 1 ? { kind: 'place', place } : { kind: 'none' };
  }
  if (!documentId) return { kind: 'none' };
  if (read === null || read.documentId !== documentId) return { kind: 'loading' };
  if ('failed' in read) return { kind: 'failed' };
  return read.place === null ? { kind: 'none' } : { kind: 'place', place: read.place };
};

// Short, so finding takes the same room as the place it finds, even on a phone.
export const PLACE_LOADING_WORDS = 'Finding your place…';
export const PLACE_FAILED_WORDS = 'Couldn’t load your place in the list. Retry, or go back to Check answers.';
// The page's own warning, for a count cut short.
export const NOT_ALL_COUNTED_WORDS = 'Not every answer was counted, so the total may be low.';

export const fromCheckAnswers = (origin: ReviewOrigin | null): boolean => origin !== null && origin.kind === 'page' && origin.page === 'check-answers';

export const backWords = (origin: ReviewOrigin): string => (fromCheckAnswers(origin) ? 'Back to Check answers' : 'Back to uploads');

// The button a finished document shows: the next upload, or the rest of the documents to check.
export const nextStepWords = (origin: ReviewOrigin): string => (fromCheckAnswers(origin) ? 'See what’s left to check' : 'Upload the next document');
