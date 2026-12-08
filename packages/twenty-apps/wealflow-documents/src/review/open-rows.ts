// No server imports here: Check answers, Upload and Find bundle this file into the browser.
import { NOT_A_BLANK_LINE } from '../clients/clients-model.ts';
import { PAGE_INFO, type Page } from '../clients/read-all.ts';
import { tableRows, tableYear } from './check-answers-words.ts';
import { readTaxYear, rowYearTag } from './facts-pane-model.ts';
// import { openRowCount } from './line-rows.ts';
import { paneRows } from './line-rows.ts';

// #1257: the number a list shows beside a document is the rows Check answers shows still to decide
// for it: the pane's own folding over the document's values, decided ones too, since a decided row
// changes how its copies fold. Counting only; nothing is held or approved here.

// The table the pane draws (facts-review: listed, then tableRows with its yearOf): one row per
// line, a line's years in one row. A row is open while any of its values is still to decide.
// A SIN row counts; a settled blank is no row.
export const openRowCount = <TFact extends RowFact>(facts: readonly TFact[]): number => {
  const { listed } = paneRows(facts);
  const readYear = readTaxYear(facts);
  return tableRows(listed, (fact) => tableYear(rowYearTag(fact, true, readYear))).filter((row) => row.facts.some((fact) => fact.status === 'PENDING')).length;
};

// The pane's own read (facts-review loadFacts): this order, 200 a page, at most 5 pages. Rows fold
// by the order values come in, so the count reads in the same order.
export const PANE_ORDER = [{ pageNumber: 'AscNullsLast' }, { createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }] as const;
export const PANE_PAGE_SIZE = 200;
export const PANE_MAX_PAGES = 5;
// A read for the count stops here (10,000 values for 100 documents) and falls back to the server's count.
export const MAX_VALUE_PAGES = 50;

export type OpenRowsQuery = (request: object) => Promise<unknown>;
export type OpenRowCounts = { counts: Record<string, number>; complete: boolean };

// The values that can change a document's rows: every one but a plain blank still to decide with
// nothing read, which the pane leaves out before folding (isSettledBlank). The pane drops a few
// more (a value of spaces); it does so itself, from what is read.
export const ROW_FACTS = {
  or: [
    NOT_A_BLANK_LINE,
    { status: { neq: 'PENDING' } },
    { and: [{ extractedValue: { is: 'NOT_NULL' } }, { extractedValue: { neq: '' } }] },
  ],
} as const;

const ROW_FACT_FIELDS = {
  id: true,
  extractedDocumentId: true,
  fieldName: true,
  status: true,
  extractedValue: true,
  editedValue: true,
  pageNumber: true,
  valueYear: true,
  valueYearBasis: true,
  holdReason: true,
  extractionState: true,
} as const;

type RowFactNode = { [field in keyof typeof ROW_FACT_FIELDS]?: unknown };

export type RowFact = {
  id: string;
  extractedDocumentId: string | null;
  fieldName: string;
  status: string;
  extractedValue: string | null;
  editedValue: string | null;
  pageNumber: number | null;
  valueYear: number | null;
  valueYearBasis: string | null;
  holdReason: string | null;
  extractionState: string | null;
};

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// A stored value as Check answers reads it: an empty text is none, and no status is PENDING.
export const rowFactOf = (node: RowFactNode): RowFact => ({
  id: String(node.id),
  extractedDocumentId: textOrNull(node.extractedDocumentId),
  fieldName: textOrNull(node.fieldName) ?? '',
  status: textOrNull(node.status) ?? 'PENDING',
  extractedValue: textOrNull(node.extractedValue),
  editedValue: textOrNull(node.editedValue),
  pageNumber: numberOrNull(node.pageNumber),
  valueYear: numberOrNull(node.valueYear),
  valueYearBasis: textOrNull(node.valueYearBasis),
  holdReason: textOrNull(node.holdReason),
  extractionState: textOrNull(node.extractionState),
});

// Every asked document gets a count, 0 included.
export const openRowsByDocument = (documentIds: readonly string[], facts: readonly RowFact[]): Record<string, number> => {
  const byDocument = new Map<string, RowFact[]>(documentIds.map((id) => [id, []]));
  for (const fact of facts) if (fact.extractedDocumentId !== null) byDocument.get(fact.extractedDocumentId)?.push(fact);
  return Object.fromEntries([...byDocument].map(([id, own]) => [id, openRowCount(own)]));
};

// The server takes a list of ids this long in one filter.
const DOCUMENTS_PER_READ = 100;

type Pages = { facts: RowFact[]; complete: boolean; capped: boolean };

// Page by page in the pane's order. It stops, and says so, at the cap or on a page it was given before.
const readPages = async (query: OpenRowsQuery, filter: object, maxPages: number): Promise<Pages> => {
  const facts: RowFact[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = (await query({
      extractedFacts: {
        __args: { first: PANE_PAGE_SIZE, orderBy: PANE_ORDER, filter, ...(after === undefined ? {} : { after }) },
        pageInfo: PAGE_INFO,
        edges: { node: ROW_FACT_FIELDS },
      },
    })) as { extractedFacts?: Page<RowFactNode> };
    const read = result.extractedFacts;
    facts.push(...(read?.edges ?? []).map((edge) => rowFactOf(edge.node)));
    if (read?.pageInfo?.hasNextPage !== true) return { facts, complete: true, capped: false };
    const next = read.pageInfo.endCursor ?? undefined;
    if (next === undefined || seen.has(next)) return { facts, complete: false, capped: false };
    seen.add(next);
    after = next;
  }
  return { facts, complete: false, capped: true };
};

const idOf = (dimension: unknown): string | null => {
  const id: unknown = Array.isArray(dimension) ? dimension[0] : undefined;
  return typeof id === 'string' && id !== '' ? id : null;
};

// How many values each document has stored, plain blanks too: the pane reads only its first 1,000.
const storedCounts = async (query: OpenRowsQuery, ids: readonly string[]): Promise<Map<string, number>> => {
  const result = (await query({
    extractedFactsGroupBy: {
      __args: { groupBy: [{ extractedDocument: { id: true } }], filter: { extractedDocumentId: { in: ids } }, orderBy: [{ extractedDocument: { id: 'AscNullsLast' } }], limit: ids.length },
      groupByDimensionValues: true,
      totalCount: true,
    },
  })) as { extractedFactsGroupBy?: { groupByDimensionValues?: unknown; totalCount?: number | null }[] | null };
  const counts = new Map<string, number>();
  for (const group of result.extractedFactsGroupBy ?? []) {
    const id = idOf(group.groupByDimensionValues);
    if (id !== null) counts.set(id, group.totalCount ?? 0);
  }
  return counts;
};

// One batch of documents. A failed or cut read gives no count for any of them, so each list falls
// back to the server's count, never to a wrong one.
const readBatch = async (query: OpenRowsQuery, ids: readonly string[]): Promise<OpenRowCounts> => {
  try {
    const stored = await storedCounts(query, ids);
    // a document longer than the pane reads is counted on the values the pane shows, in its order
    const long = ids.filter((id) => (stored.get(id) ?? 0) > PANE_PAGE_SIZE * PANE_MAX_PAGES);
    const short = ids.filter((id) => !long.includes(id));
    const reads = await Promise.all([
      ...(short.length === 0 ? [] : [readPages(query, { and: [{ extractedDocumentId: { in: short } }, ROW_FACTS] }, MAX_VALUE_PAGES)]),
      ...long.map(async (id) => {
        const read = await readPages(query, { extractedDocumentId: { eq: id } }, PANE_MAX_PAGES);
        return { ...read, complete: read.complete || read.capped };
      }),
    ]);
    if (!reads.every((read) => read.complete)) return { counts: {}, complete: false };
    // return { counts: openRowsByDocument(ids, reads.flatMap((read) => read.facts)), complete: true };
    const counts = openRowsByDocument(ids, reads.flatMap((read) => read.facts));
    // a long document with nothing open in the pane's first 1,000 still has values waiting past
    // them: it keeps the server's count, and the list says not every answer was counted
    const unseen = long.filter((id) => counts[id] === 0);
    for (const id of unseen) delete counts[id];
    return { counts, complete: unseen.length === 0 };
  } catch {
    return { counts: {}, complete: false };
  }
};

// Never throws. A document missing from `counts` could not be counted: show the server's count for it.
export const readOpenRowCounts = async (query: OpenRowsQuery, documentIds: readonly string[]): Promise<OpenRowCounts> => {
  const batches: string[][] = [];
  for (let start = 0; start < documentIds.length; start += DOCUMENTS_PER_READ) batches.push(documentIds.slice(start, start + DOCUMENTS_PER_READ));
  const reads = await Promise.all(batches.map((ids) => readBatch(query, ids)));
  return { counts: Object.assign({}, ...reads.map((read) => read.counts)) as Record<string, number>, complete: reads.every((read) => read.complete) };
};

// The server's count where the rows could not be counted; 0 stays 0.
export const withServerCounts = (waiting: Readonly<Record<string, number>>, open: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(waiting).map(([id, count]) => [id, count > 0 ? (open[id] ?? count) : 0]));

// Upload asks again every 3 seconds. A document's rows are read again only when its waiting count
// moved; otherwise the last count stands.
export type OpenRowsCache = Map<string, { waiting: number; open: number }>;
export const cachedOpenRowCounts = async (query: OpenRowsQuery, waiting: Readonly<Record<string, number>>, cache: OpenRowsCache): Promise<Record<string, number>> => {
  const stale = Object.keys(waiting).filter((id) => waiting[id] > 0 && cache.get(id)?.waiting !== waiting[id]);
  const { counts } = await readOpenRowCounts(query, stale);
  for (const id of stale) if (id in counts) cache.set(id, { waiting: waiting[id], open: counts[id] });
  const known: Record<string, number> = {};
  for (const [id, entry] of cache) if (entry.waiting === waiting[id]) known[id] = entry.open;
  return withServerCounts(waiting, known);
};
