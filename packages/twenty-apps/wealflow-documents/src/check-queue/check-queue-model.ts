import { NOT_A_BLANK_LINE } from '../clients/clients-model.ts';
import {
  GROUP_ORDER,
  linesWords,
  personNameOf,
  rowStatus,
  type UploadGroup,
  type UploadRow,
} from '../upload/upload-widget-model.ts';

// The same values Clients and Upload count: PENDING and not a blank line, held or not.
export const PENDING_TO_CHECK = { and: [{ status: { eq: 'PENDING' } }, NOT_A_BLANK_LINE] } as const;

// The server takes a list of ids this long in one filter.
export const IDS_PER_READ = 100;

export type QueueDocument = {
  id: string;
  name?: string | null;
  status?: string | null;
  title?: string | null;
  year?: number | null;
  documentFamily?: string | null;
  classifierLabel?: string | null;
  familyReason?: string | null;
  pageCount?: number | null;
  createdAt?: string | null;
  person?: { name?: { firstName?: string | null; lastName?: string | null } | null } | null;
  company?: { name?: string | null } | null;
};

export type QueueRow = UploadRow & { group: UploadGroup; statusWords: string; toCheck: number; createdAt?: string | null };

type Ordered = Pick<QueueRow, 'id' | 'group' | 'createdAt'>;

// The one order for the page and the check screen: needs a client first, then the longest waiting.
export const queueOrder = (left: Ordered, right: Ordered): number =>
  GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group) ||
  (left.createdAt ?? '').localeCompare(right.createdAt ?? '') ||
  (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

export const inReads = (ids: readonly string[]): string[][] => {
  const reads: string[][] = [];
  for (let start = 0; start < ids.length; start += IDS_PER_READ) reads.push(ids.slice(start, start + IDS_PER_READ));
  return reads;
};

// Whose it is comes first, as on Upload; a count rides along even then, since it is the work waiting.
const queueStatus = (row: UploadRow, toCheck: number) => {
  const status = rowStatus(row, toCheck);
  return status.group === 'needsClient' ? { ...status, words: `${status.words} · ${linesWords(toCheck)}` } : status;
};

// Only a read document can be checked; one still reading drops off until it is ready again.
// Needs a client first, then the longest waiting.
export const queueRows = (documents: readonly QueueDocument[], counts: Readonly<Record<string, number>>): QueueRow[] => {
  const rows = documents
    .filter((document) => document.status === 'READY' && (counts[document.id] ?? 0) > 0)
    .map((document): QueueRow => {
      const row: UploadRow = {
        id: document.id,
        name: document.name ?? 'Document',
        status: 'uploaded',
        documentStatus: 'READY',
        title: document.title,
        year: document.year,
        documentFamily: document.documentFamily,
        classifierLabel: document.classifierLabel,
        familyReason: document.familyReason,
        pageCount: document.pageCount,
        personName: personNameOf(document),
        companyName: document.company?.name ?? null,
      };
      const toCheck = counts[document.id];
      const status = queueStatus(row, toCheck);
      return { ...row, group: status.group, statusWords: status.words, toCheck, createdAt: document.createdAt };
    });
  return rows.sort(queueOrder);
};

export const queueSummaryWords = (rows: readonly Pick<QueueRow, 'toCheck'>[]): string => {
  if (rows.length === 0) return 'Nothing is waiting to be checked.';
  const lines = rows.reduce((sum, row) => sum + row.toCheck, 0);
  const documents = rows.length === 1 ? '1 document' : `${rows.length} documents`;
  return `${documents} · ${linesWords(lines)} to check`;
};

export type QueueLoad = 'loading' | 'loaded' | 'failed';

export type PageLayoutIds = { id: string; universalIdentifier: string };

// A page's id differs per workspace; the app only knows its universal id.
export const pageLayoutIdOf = (layouts: readonly PageLayoutIds[], universalIdentifier: string): string | undefined =>
  layouts.find((layout) => layout.universalIdentifier === universalIdentifier)?.id;
