import { type Page } from '../clients/read-all.ts';
import { type QueuePlace } from '../review/review-origin.ts';
import { readOpenRowCounts, withServerCounts } from '../review/open-rows.ts';
import { inReads, PENDING_TO_CHECK, type QueueDocument, queueOrder, type QueueRow, queueRows } from './check-queue-model.ts';

// The server counts the lines per document, so a long queue is never read line by line.
export const DOCUMENTS_PER_COUNT = 500;

export type QueueQuery = (request: object) => Promise<unknown>;
export type Queue = { rows: QueueRow[]; complete: boolean };
export type DocumentCount = { groupByDimensionValues?: unknown; totalCount?: number | null };
export type Counts = { counts: Record<string, number>; complete: boolean };

export const documentIdOf = ({ groupByDimensionValues }: DocumentCount): string | null => {
  const id: unknown = Array.isArray(groupByDimensionValues) ? groupByDimensionValues[0] : undefined;
  return typeof id === 'string' && id !== '' ? id : null;
};

// Ordered by document, so each read starts after the last document the one before it counted.
export const countRequest = (afterId: string | undefined) => ({
  extractedFactsGroupBy: {
    __args: {
      groupBy: [{ extractedDocument: { id: true } }],
      filter: afterId === undefined ? PENDING_TO_CHECK : { and: [PENDING_TO_CHECK, { extractedDocumentId: { gt: afterId } }] },
      orderBy: [{ extractedDocument: { id: 'AscNullsLast' } }],
      limit: DOCUMENTS_PER_COUNT,
    },
    groupByDimensionValues: true,
    totalCount: true,
  },
});

export const countToCheck = async (query: QueueQuery): Promise<Counts> => {
  const counts: Record<string, number> = {};
  let afterId: string | undefined;
  for (;;) {
    const result = (await query(countRequest(afterId))) as { extractedFactsGroupBy?: DocumentCount[] | null };
    const groups = result.extractedFactsGroupBy ?? [];
    let lastId: string | undefined;
    for (const group of groups) {
      const id = documentIdOf(group);
      if (id === null) continue;
      lastId = id;
      if ((group.totalCount ?? 0) > 0) counts[id] = group.totalCount ?? 0;
    }
    if (groups.length < DOCUMENTS_PER_COUNT) return { counts, complete: true };
    // a full read that does not move on would ask for the same documents again
    if (lastId === undefined || (afterId !== undefined && lastId <= afterId)) return { counts, complete: false };
    afterId = lastId;
  }
};

const documentRequest = (ids: string[]) => ({
  extractedDocuments: {
    __args: { filter: { and: [{ id: { in: ids } }, { status: { eq: 'READY' } }] }, first: ids.length },
    edges: {
      node: {
        id: true,
        name: true,
        status: true,
        title: true,
        year: true,
        documentFamily: true,
        classifierLabel: true,
        familyReason: true,
        pageCount: true,
        createdAt: true,
        person: { name: { firstName: true, lastName: true } },
        company: { name: true },
      },
    },
  },
});

// One count read per DOCUMENTS_PER_COUNT documents, then one document read per IDS_PER_READ, never one per row.
// export const loadQueue = async (query: QueueQuery): Promise<Queue> => {
//   const { counts, complete } = await countToCheck(query);
//   const reads = await Promise.all(
//     inReads(Object.keys(counts)).map(async (ids) => {
//       const result = (await query(documentRequest(ids))) as { extractedDocuments?: Page<QueueDocument> };
//       return result.extractedDocuments?.edges?.map((edge) => edge.node) ?? [];
//     }),
//   );
//   return { rows: queueRows(reads.flat(), counts), complete };
// };
// The documents with a value waiting, and the server's count of those values.
const waitingDocuments = async (query: QueueQuery): Promise<Counts & { documents: QueueDocument[] }> => {
  const { counts, complete } = await countToCheck(query);
  const reads = await Promise.all(
    inReads(Object.keys(counts)).map(async (ids) => {
      const result = (await query(documentRequest(ids))) as { extractedDocuments?: Page<QueueDocument> };
      return result.extractedDocuments?.edges?.map((edge) => edge.node) ?? [];
    }),
  );
  return { documents: reads.flat(), counts, complete };
};

// #1257: each read document shows the rows Check answers shows open for it, and the page's total is
// their sum. A value waiting is always an open row (a copy folds only under an undecided row), so
// who is listed is unchanged; a document whose count comes to 0 drops off as before.
export const loadQueue = async (query: QueueQuery): Promise<Queue> => {
  // const { documents, complete } = await waitingDocuments(query);
  const { documents, counts, complete } = await waitingDocuments(query);
  const ready = documents.filter((document) => document.status === 'READY').map((document) => document.id);
  const open = await readOpenRowCounts(query, ready);
  // return { rows: queueRows(documents, open.counts), complete: complete && open.complete };
  // #1259 review P2-b: a document whose rows could not be counted keeps the server's count, and the page says not all were counted
  return { rows: queueRows(documents, withServerCounts(counts, open.counts)), complete: complete && open.complete };
};

// The check screen needs only who is listed and in what order, which no count changes, so it never
// reads the values themselves.
const loadQueueOrder = async (query: QueueQuery): Promise<Queue> => {
  const { documents, counts, complete } = await waitingDocuments(query);
  return { rows: queueRows(documents, counts), complete };
};

// Where the open document sits among the page's own rows, in the page's own order.
export const placeInQueue = (rows: readonly QueueRow[], current: QueueRow, complete: boolean): QueuePlace => {
  const others = rows.filter((row) => row.id !== current.id);
  const before = others.filter((row) => queueOrder(row, current) < 0);
  const after = others.filter((row) => queueOrder(row, current) > 0);
  return { position: before.length + 1, total: others.length + 1, previousId: before[before.length - 1]?.id, nextId: after[0]?.id, complete };
};

// The check screen's queue from Check answers: the page's own read, again, so the address only names
// the open document. One just finished has left the count; it is placed as if a line still waited,
// so it keeps its place and Next goes on to the one after it.
export const loadReviewPlace = async (query: QueueQuery, currentId: string): Promise<QueuePlace | null> => {
  // const { rows, complete } = await loadQueue(query);
  const { rows, complete } = await loadQueueOrder(query);
  const listed = rows.find((row) => row.id === currentId);
  if (listed) return placeInQueue(rows, listed, complete);
  const result = (await query(documentRequest([currentId]))) as { extractedDocuments?: Page<QueueDocument> };
  const [current] = queueRows(result.extractedDocuments?.edges?.map((edge) => edge.node) ?? [], { [currentId]: 1 });
  return current ? placeInQueue(rows, current, complete) : null;
};
