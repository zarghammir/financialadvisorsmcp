import { isDemoMode } from './config.ts';
import type { WealFlowConfig } from './config.ts';
// The dashboard's own row counting and filters (the documents app's code, used as is, never edited): the number Check
// answers shows.
import { MAX_VALUE_PAGES, openRowCount, PANE_MAX_PAGES, PANE_ORDER, PANE_PAGE_SIZE, ROW_FACTS, rowFactOf } from '../../twenty-apps/wealflow-documents/src/review/open-rows.ts';
import { NOT_A_BLANK_LINE } from '../../twenty-apps/wealflow-documents/src/clients/clients-model.ts';
import { companiesFilter, peopleFilter, relationOf, searchClients, SHOWN_LIMIT, UUID as RECORD_ID, type Candidate, type NameSource, type Relative } from './finder.ts';

const REQUEST_TIMEOUT_MS = 10000;

export type RawRecord = Record<string, unknown>;

const toText = (value: unknown): string => {
  return typeof value === 'string' ? value : '';
};

const toNullableText = (value: unknown): string | null => {
  return typeof value === 'string' ? value : null;
};

const isRecord = (value: unknown): value is RawRecord => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const buildUrl = (base: string, path: string): string => {
  return `${base.replace(/\/+$/, '')}${path}`;
};

export const DEMO_REFUSAL = 'demo mode: no CRM calls';

const crmFetch = async (config: WealFlowConfig, path: string): Promise<unknown> => {
  // Demo mode never reaches the CRM: the default address is the advisor's own CRM with real clients.
  if (config.demo === true || isDemoMode()) throw new Error(DEMO_REFUSAL);
  const headers: Record<string, string> = {};
  if (config.apiKey !== undefined) headers.Authorization = `Bearer ${config.apiKey}`;
  const response = await fetch(buildUrl(config.apiUrl, path), {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  // Name the path and status only: a response body can hold client data, and the query string holds the advisor's
  // typed search words, which URL-encoding can carry past the SIN mask.
  if (!response.ok) throw new Error(`CRM request to ${path.split('?')[0]} failed with status ${response.status}`);
  return response.json();
};

const PAGE_SIZE = 200;
const MAX_PAGES = 25;

type Page = { records: RawRecord[]; totalCount: number; hasNextPage: boolean; endCursor: string | null };

// Twenty answers { data: { <plural>: [...] }, totalCount, pageInfo: { hasNextPage, endCursor } }
// (packages/twenty-server/src/engine/api/rest/core/handlers/rest-api-find-many.handler.ts:91-99).
export const readPage = async (config: WealFlowConfig, collection: string, options: { fields: string; filter?: string; limit: number; after?: string | null; orderBy?: string }): Promise<Page> => {
  const params = [`limit=${options.limit}`, `fields=${encodeURIComponent(options.fields)}`];
  if (options.filter !== undefined) params.push(`filter=${encodeURIComponent(options.filter)}`);
  if (options.orderBy !== undefined) params.push(`order_by=${encodeURIComponent(options.orderBy)}`);
  if (typeof options.after === 'string') params.push(`starting_after=${encodeURIComponent(options.after)}`);
  const body = await crmFetch(config, `/rest/${collection}?${params.join('&')}`);
  if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data[collection])) {
    throw new Error(`CRM response for ${collection} had an unexpected shape`);
  }
  const records = (body.data[collection] as unknown[]).filter(isRecord);
  const pageInfo = isRecord(body.pageInfo) ? body.pageInfo : {};
  return {
    records,
    totalCount: typeof body.totalCount === 'number' ? body.totalCount : Number.NaN,
    hasNextPage: pageInfo.hasNextPage === true,
    endCursor: typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : null,
  };
};

// Pages by cursor through the records the filter lets through, never more than MAX_PAGES pages.
// With `atMost`, stops once that many records are in hand.
export const readFiltered = async (config: WealFlowConfig, collection: string, fields: string, filter: string | undefined, atMost?: number): Promise<RawRecord[]> => {
  const records: RawRecord[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const limit = atMost === undefined ? PAGE_SIZE : Math.min(PAGE_SIZE, atMost - records.length);
    const result = await readPage(config, collection, { fields, filter, limit, after: cursor });
    records.push(...result.records);
    if (atMost !== undefined && records.length >= atMost) return records.slice(0, atMost);
    if (!result.hasNextPage || result.endCursor === null) return records;
    cursor = result.endCursor;
  }
  throw new Error(`CRM collection ${collection} has more than ${MAX_PAGES * PAGE_SIZE} matching records`);
};

// Pages by cursor until `atMost` records are in hand; `complete` says whether that was all of them.
// With `open`, no page is asked for once it says no (the count's deadline); what is in hand is then not complete.
const readUpTo = async (config: WealFlowConfig, collection: string, fields: string, filter: string, atMost: number, orderBy?: string, open: () => boolean = () => true): Promise<{ records: RawRecord[]; complete: boolean }> => {
  const records: RawRecord[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  while (records.length < atMost) {
    if (!open()) return { records, complete: false };
    const result = await readPage(config, collection, { fields, filter, limit: Math.min(PAGE_SIZE, atMost - records.length), after: cursor, orderBy });
    records.push(...result.records);
    if (!result.hasNextPage) return { records, complete: true };
    if (result.endCursor === null || seen.has(result.endCursor)) return { records, complete: false };
    seen.add(result.endCursor);
    cursor = result.endCursor;
  }
  return { records, complete: false };
};

// One record is enough: Twenty counts every record the filter matches in totalCount, whatever the limit.
export const countFiltered = async (config: WealFlowConfig, collection: string, filter: string): Promise<number> => {
  const result = await readPage(config, collection, { fields: 'id', filter, limit: 1 });
  if (!Number.isInteger(result.totalCount) || result.totalCount < 0) {
    throw new Error(`CRM response for ${collection} had no record count`);
  }
  return result.totalCount;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Twenty refuses a personId filter that is not a UUID; say so in plain words instead of a 400.
const requireClientId = (clientId: string): string => {
  const trimmed = clientId.trim();
  if (!UUID.test(trimmed)) throw new Error('clientId must be a client id as find_client returns it');
  return trimmed.toLowerCase();
};

// Names are found by the one client finder (src/finder.ts), on the CRM's people and companies.
// #1366: a person's confirmed family ties (fields=person,relative answers personId and relativeId, as the family
// page reads them), at most this many.
const RELATIVE_TIES = 50;
const TIE_FIELDS = 'id,kind,status,person,relative';
export const restNameSource = (config: WealFlowConfig, personFields: string, companyFields: string): NameSource => ({
  findPeople: (words, limit) => readFiltered(config, 'people', personFields, peopleFilter(words), limit),
  findCompanies: (words, limit) => readFiltered(config, 'companies', companyFields, companiesFilter(words), limit),
  relatives: async (rawId): Promise<Relative[]> => {
    if (!RECORD_ID.test(rawId)) return [];
    const id = rawId.toLowerCase();
    const ties = await readFiltered(config, 'familyTies', TIE_FIELDS, `and(status[eq]:CONFIRMED,or(personId[eq]:"${id}",relativeId[eq]:"${id}"))`, RELATIVE_TIES);
    const found = ties
      .filter((tie) => toText(tie.status) === 'CONFIRMED')
      .flatMap((tie) => {
        const one = relationOf(toText(tie.kind), toText(tie.personId).toLowerCase(), toText(tie.relativeId).toLowerCase(), id);
        return one === null || !RECORD_ID.test(one.id) ? [] : [one];
      });
    if (found.length === 0) return [];
    const people = await readFiltered(config, 'people', personFields, `id[in]:[${[...new Set(found.map((one) => `"${one.id}"`))].join(',')}]`);
    return found.flatMap((one) => {
      const record = people.find((person) => toText(person.id).toLowerCase() === one.id);
      return record === undefined ? [] : [{ relation: one.relation, record }];
    });
  },
});

// Filter syntax: packages/twenty-server/src/engine/api/rest/input-request-parsers/filter-parser-utils/.
// A many-to-one relation is filtered on its join column, personId (twenty-server test/integration/rest/suites/rest-api-core-find-many.integration-spec.ts:208).
const personIn = (ids: readonly string[]): string => `personId[in]:[${ids.map((id) => `"${id}"`).join(',')}]`;
const personIs = (id: string): string => `personId[eq]:"${id}"`;

// Ask only for the fields the tools use, so page words, images, fingerprints and fact values never enter this process.
// fields=person makes Twenty select the join column and answer it as personId (see README "What Twenty returns").
const DOCUMENT_FIELDS = 'id,person,status';
const COMPANY_DOCUMENT_FIELDS = 'id,company,status';
const OWNER_DOCUMENT_FIELDS = 'id,person,company,status';

// Twenty's REST filter string for one of the app's own filter objects ({ or: [...] }, { field: { neq: 'x' } }), so the
// count asks the CRM the very question the dashboard asks (filter-parser-utils/ reads this syntax).
const restValue = (value: unknown): string => (typeof value === 'number' ? String(value) : `"${String(value)}"`);
export const restFilter = (filter: unknown): string => {
  if (!isRecord(filter)) throw new Error('a filter is an object');
  const parts = Object.entries(filter).map(([key, value]): string => {
    if (key === 'and' || key === 'or') return `${key}(${(value as readonly unknown[]).map(restFilter).join(',')})`;
    if (key === 'not') return `not(${restFilter(value)})`;
    const [[comparator, operand]] = Object.entries(value as RawRecord);
    if (comparator === 'is') return `${key}[is]:${String(operand)}`;
    if (comparator === 'in') return `${key}[in]:[${(operand as readonly unknown[]).map(restValue).join(',')}]`;
    return `${key}[${comparator}]:${restValue(operand)}`;
  });
  return parts.length === 1 ? parts[0] : `and(${parts.join(',')})`;
};

// "Lines to check" starts from the values the dashboard's Check answers queue counts (check-queue-model.ts
// PENDING_TO_CHECK, clients-model.ts NOT_A_BLANK_LINE): a PENDING value that is not a plain blank line, on a document.
export const VALUE_TO_CHECK = `and(status[in]:[PENDING],extractedDocumentId[is]:NOT_NULL,${restFilter(NOT_A_BLANK_LINE)})`;
// The values that can change a document's rows, as open-rows.ts reads them (every one but a plain blank still to decide).
export const ROW_FACTS_FILTER = restFilter(ROW_FACTS);
// A list of ids this long goes in one filter, like the dashboard's own reads (open-rows.ts DOCUMENTS_PER_READ).
const IDS_PER_READ = 100;
const idsIn = (field: string, ids: readonly string[]): string => `${field}[in]:[${ids.map((id) => `"${id}"`).join(',')}]`;
const inBatches = (ids: readonly string[]): string[][] => {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += IDS_PER_READ) batches.push(ids.slice(start, start + IDS_PER_READ));
  return batches;
};

// No fact value is ever asked for to count: only what folds a document's values into rows. Whether a value was read
// is asked of the CRM as a filter (SHOWN_PRESENT), so only the yes or no comes back, never the value. A copy is taken
// to agree with its line, and no tax year is read from a value (known gaps, README "Lines to check").
const ROW_SHAPE_FIELDS = 'id,extractedDocument,fieldName,status,pageNumber,createdAt,valueYear,valueYearBasis,holdReason,extractionState';
// The value the pane shows is there: an edit for an EDITED value, else the reading. Never unknown: each comparison is
// guarded by its own is NULL test, so not(SHOWN_PRESENT) takes exactly the rest.
const SHOWN_PRESENT = 'or(and(status[is]:NOT_NULL,status[eq]:EDITED,editedValue[is]:NOT_NULL,editedValue[neq]:""),'
  + 'and(or(status[is]:NULL,status[neq]:EDITED),extractedValue[is]:NOT_NULL,extractedValue[neq]:""))';
// What stands in for a value that is there but never read.
const VALUE_NOT_READ = 'value not read';
const PANE_ORDER_BY = PANE_ORDER.flatMap((item) => Object.entries(item).map(([field, direction]) => `${field}[${direction}]`)).join(',');
const PANE_VALUES = PANE_PAGE_SIZE * PANE_MAX_PAGES;
const VALUES_PER_READ = PANE_PAGE_SIZE * MAX_VALUE_PAGES;
// Twenty's REST group-by answers at most 200 groups a call (rest-api-group-by.handler.ts, QUERY_MAX_RECORDS).
const GROUPS_PER_READ = 200;
// When the CRM's group-by can't be called, the values waiting across the firm are read as ids up to this many.
export const MAX_WAITING_VALUES = 50000;
// A client's READY documents are read up to this many; past it, the count is "at least" and says so.
const MAX_CLIENT_DOCUMENTS = 5000;
// Reads at once, and one deadline for the whole count, as the Family page has (pages-data/family.ts).
const READS_AT_ONCE = 4;
export const COUNT_DEADLINE_MS = 20000;
export const SERVER_COUNT_NOTE = 'Not every line could be counted, so this is the number of values waiting. WealFlow\'s Check answers shows the lines.';
export const PART_COUNT_NOTE = 'Some documents could not be counted line by line, so their values waiting are counted instead. WealFlow\'s Check answers shows the lines.';

const PERSON_FIELDS = 'id,name,city';
const COMPANY_FIELDS = 'id,name,address';

export type ClientKind = 'person' | 'company';

export type CrmPersonSummary = {
  id: string;
  kind: ClientKind;
  displayName: string;
  city: string;
  documentsByStatus: Record<string, number>;
  factsWaiting: number;
  // only when not every line could be counted
  linesNote?: string;
};

// find_client's answer: up to ten clients; more: others match too; suggestions: nothing matched, these names are close.
// #1344: ignored: what was left out of the name as typed; unsure: the words cannot name one client alone (an initial,
// a Jr/Sr left out), so even one match is asked about.
export type CrmClientSearch = {
  clients: CrmPersonSummary[];
  more: boolean;
  suggestions: string[];
  ignored?: string[];
  unsure?: boolean;
  // #1348 review: why unsure: an initial; a Jr or Sr left out
  initial?: boolean;
  suffix?: boolean;
};

export type CrmDocumentCounts = {
  clientId: string;
  kind: ClientKind;
  byStatus: Record<string, number>;
  total: number;
  factsWaiting: number;
  linesNote?: string;
};

// One document on the Check answers queue: whose it is, and the rows it shows open.
export type QueueDocument = { id: string; personId: string | null; companyId: string | null; toCheck: number };
// complete: false when a document kept the server's count of its values waiting (a cut read, the deadline, a cap).
export type QueueCount = { rows: QueueDocument[]; complete: boolean };
export type ClientLines = { lines: number; note?: string };

export type CrmOverview = {
  documentsReadyForCheck: number;
  // the lines Check answers shows to check (the name is kept for the tools that already read it)
  factsWaiting: number;
  news: string;
  // only when not every line could be counted
  note?: string;
};

export type CrmClient = {
  findClients: (query: string) => Promise<CrmClientSearch>;
  documentCounts: (clientId: string) => Promise<CrmDocumentCounts>;
  overview: () => Promise<CrmOverview>;
};

const personDisplayName = (person: RawRecord): string => {
  // Twenty stores a person's name as { firstName, lastName }.
  const name = isRecord(person.name) ? person.name : person;
  const firstName = toText(name.firstName).trim();
  const lastName = toText(name.lastName).trim();
  const full = [firstName, lastName].filter((part) => part !== '').join(' ');
  return full !== '' ? full : 'Unnamed';
};

const countByStatus = (documents: readonly RawRecord[], ownerId: string, kind: ClientKind = 'person'): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const document of documents) {
    if (toNullableText(kind === 'person' ? document.personId : document.companyId) !== ownerId) continue;
    const status = toText(document.status);
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
};

export type CrmClientOptions = { maxWaitingValues?: number; deadlineMs?: number };

// The lines to check, shared by every tool and page that shows a waiting number (tools, Today, the Client page).
export type QueueScope = { kind: 'person' | 'company'; ids: readonly string[] };

// Runs `work` on each item, a few at a time, while `open()` says so. Never throws: a failed item gives undefined.
const inPool = async <T, R>(items: readonly T[], work: (item: T) => Promise<R>, open: () => boolean): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && open()) {
      const item = items[next];
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker));
};

export const createCheckQueue = (config: WealFlowConfig, options: CrmClientOptions = {}) => {
  const maxWaitingValues = options.maxWaitingValues ?? MAX_WAITING_VALUES;
  const deadlineMs = options.deadlineMs ?? COUNT_DEADLINE_MS;

  // Values per document, by the CRM's REST group-by (the dashboard counts the same way, load-queue.ts countToCheck).
  // Pages of at most 200 groups, after the last document id, until a page comes back empty. null when it can't.
  const groupCounts = async (filter: string, open: () => boolean): Promise<Map<string, number> | null> => {
    const counts = new Map<string, number>();
    try {
      let afterId: string | undefined;
      while (open()) {
        const paged = afterId === undefined ? filter : `and(${filter},extractedDocumentId[gt]:"${afterId}")`;
        const params = [
          `group_by=${encodeURIComponent(JSON.stringify([{ extractedDocument: { id: true } }]))}`,
          `order_by=${encodeURIComponent(JSON.stringify([{ extractedDocument: { id: 'AscNullsLast' } }]))}`,
          `aggregate=${encodeURIComponent(JSON.stringify(['totalCount']))}`,
          `filter=${encodeURIComponent(paged)}`,
          `limit=${GROUPS_PER_READ}`,
        ];
        const body = await crmFetch(config, `/rest/extractedFacts/groupBy?${params.join('&')}`);
        const groups = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.data) ? body.data : null;
        if (groups === null) return null;
        if (groups.length === 0) return counts;
        let lastId: string | undefined;
        for (const group of groups) {
          const dimension = isRecord(group) && Array.isArray(group.groupByDimensionValues) ? group.groupByDimensionValues[0] : undefined;
          const count = isRecord(group) ? group.totalCount : undefined;
          if (typeof dimension !== 'string' || !UUID.test(dimension) || typeof count !== 'number') return null;
          lastId = dimension;
          if (count > 0) counts.set(dimension, count);
        }
        if (lastId === undefined || (afterId !== undefined && lastId <= afterId)) return null;
        afterId = lastId;
      }
      return null;
    } catch {
      return null;
    }
  };

  // Each document's count under `filter`, for one batch of documents: the group-by, else the ids read, else one count
  // per document. null when none of them worked.
  const countsOn = async (filter: string, ids: readonly string[], open: () => boolean): Promise<Map<string, number> | null> => {
    const scoped = `and(${filter},${idsIn('extractedDocumentId', ids)})`;
    const grouped = await groupCounts(scoped, open);
    if (grouped !== null) return grouped;
    try {
      const read = await readUpTo(config, 'extractedFacts', 'id,extractedDocument', scoped, VALUES_PER_READ, undefined, open);
      const counts = new Map<string, number>();
      if (read.complete) {
        for (const fact of read.records) {
          const id = toText(fact.extractedDocumentId);
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return counts;
      }
      await inPool(ids, async (id) => {
        counts.set(id, await countFiltered(config, 'extractedFacts', `and(${filter},extractedDocumentId[eq]:"${id}")`));
      }, open);
      return ids.every((id) => counts.has(id)) ? counts : null;
    } catch {
      return null;
    }
  };

  // Values in the pane's order, with no value in them: whether each has one comes from a second read that asks the
  // CRM only for the ids of those that do.
  const readRowFacts = async (filter: string, atMost: number, open: () => boolean): Promise<{ facts: ReturnType<typeof rowFactOf>[]; complete: boolean }> => {
    const [all, present] = await Promise.all([
      readUpTo(config, 'extractedFacts', ROW_SHAPE_FIELDS, filter, atMost, PANE_ORDER_BY, open),
      readUpTo(config, 'extractedFacts', 'id', `and(${filter},${SHOWN_PRESENT})`, atMost, PANE_ORDER_BY, open),
    ]);
    if (!present.complete && present.records.length < atMost) return { facts: [], complete: false };
    const has = new Set(present.records.map((fact) => toText(fact.id)));
    const facts = all.records.map((fact) => {
      const value = has.has(toText(fact.id)) ? VALUE_NOT_READ : null;
      return rowFactOf({ ...fact, extractedValue: value, editedValue: value });
    });
    return { facts, complete: all.complete };
  };

  // One batch, as the dashboard counts it (open-rows.ts readBatch): a document with more values stored than the pane
  // reads is counted on its first 1,000 in the pane's order; the rest on their row values (ROW_FACTS), at most 10,000
  // for the batch. A cut read counts none of the batch; a long document with nothing open in its first 1,000 is not
  // counted either. A document missing from the answer keeps the server's count.
  const countBatch = async (ids: readonly string[], open: () => boolean): Promise<Map<string, number>> => {
    const counted = new Map<string, number>();
    try {
      const stored = await countsOn('id[is]:NOT_NULL', ids, open);
      if (stored === null) return counted;
      const long = ids.filter((id) => (stored.get(id) ?? 0) > PANE_VALUES);
      const short = ids.filter((id) => !long.includes(id));
      const [shortRead, ...longReads] = await Promise.all([
        short.length === 0 ? null : readRowFacts(`and(${idsIn('extractedDocumentId', short)},${ROW_FACTS_FILTER})`, VALUES_PER_READ, open),
        ...long.map((id) => readRowFacts(`extractedDocumentId[eq]:"${id}"`, PANE_VALUES, open)),
      ]);
      if (shortRead !== null && !shortRead.complete) return counted;
      for (const id of short) counted.set(id, openRowCount((shortRead?.facts ?? []).filter((fact) => fact.extractedDocumentId === id)));
      long.forEach((id, index) => {
        const lines = openRowCount(longReads[index].facts);
        if (lines > 0) counted.set(id, lines);
      });
      return counted;
    } catch {
      return new Map();
    }
  };

  // THE waiting count, used by every tool and page: the rows the dashboard's Check answers queue shows open
  // (check-queue/load-queue.ts loadQueue): per READY document with a value waiting, one row per line (a line's years in
  // one row), folded by the dashboard's own openRowCount. A document that could not be counted keeps the server's count
  // of its waiting values, as the queue does (withServerCounts), and `complete` says so. With a scope, only those
  // people's or companies' documents; without, the whole firm. Never throws; null when the values waiting could not be
  // counted per document at all. One deadline for all of it: what is counted by then stands, the rest keeps the
  // server's count.
  const checkQueueRows = async (scope?: QueueScope): Promise<QueueCount | null> => {
    const owner = new Map<string, { personId: string | null; companyId: string | null }>();
    const waiting = new Map<string, number>();
    const counted = new Map<string, number>();
    let known = false;
    let complete = true;
    let running = true;
    const open = (): boolean => running;
    const ownerOf = (document: RawRecord) => ({ personId: toNullableText(document.personId), companyId: toNullableText(document.companyId) });
    const work = async (): Promise<void> => {
      if (scope !== undefined) {
        const ownedBy = scope.kind === 'person' ? personIn(scope.ids) : idsIn('companyId', scope.ids);
        const ready = await readUpTo(config, 'extractedDocuments', 'id,person,company', `and(status[in]:[READY],${ownedBy})`, MAX_CLIENT_DOCUMENTS);
        if (!ready.complete) complete = false;
        for (const document of ready.records) owner.set(toText(document.id), ownerOf(document));
        let failed = false;
        await inPool(inBatches([...owner.keys()].filter((id) => UUID.test(id))), async (ids) => {
          const counts = await countsOn(VALUE_TO_CHECK, ids, open);
          if (counts === null) failed = true;
          else for (const [id, count] of counts) waiting.set(id, count);
        }, open);
        if (failed || !running) return;
      } else {
        let firm = await groupCounts(VALUE_TO_CHECK, open);
        if (firm === null && running) {
          const all = await readUpTo(config, 'extractedFacts', 'id,extractedDocument', VALUE_TO_CHECK, maxWaitingValues, undefined, open);
          if (!all.complete) return;
          firm = new Map();
          for (const fact of all.records) {
            const id = toText(fact.extractedDocumentId);
            if (id !== '') firm.set(id, (firm.get(id) ?? 0) + 1);
          }
        }
        if (firm === null || !running) return;
        for (const [id, count] of firm) waiting.set(id, count);
        let failed = false;
        await inPool(inBatches([...waiting.keys()].filter((id) => UUID.test(id))), async (ids) => {
          try {
            const ready = await readUpTo(config, 'extractedDocuments', 'id,person,company', `and(${idsIn('id', ids)},status[in]:[READY])`, ids.length);
            for (const document of ready.records) owner.set(toText(document.id), ownerOf(document));
          } catch {
            failed = true;
          }
        }, open);
        if (failed || !running) return;
      }
      known = true;
      const listed = [...owner.keys()].filter((id) => (waiting.get(id) ?? 0) > 0);
      await inPool(inBatches(listed), async (ids) => {
        for (const [id, count] of await countBatch(ids, open)) counted.set(id, count);
      }, open);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deadlineMs);
    });
    try {
      await Promise.race([work().catch(() => undefined), late]);
    } finally {
      // no read starts after the answer, or the deadline
      running = false;
      clearTimeout(timer);
    }
    if (!known) return null;
    const rows: QueueDocument[] = [];
    for (const [id, who] of owner) {
      const server = waiting.get(id) ?? 0;
      if (server === 0) continue;
      const lines = counted.get(id);
      if (lines === undefined) complete = false;
      const toCheck = lines ?? server;
      if (toCheck > 0) rows.push({ id, ...who, toCheck });
    }
    return { rows, complete };
  };

  // The server's count when the lines could not be counted: values waiting on READY documents. Past 5,000 documents
  // not READY, the ones past that are not taken off.
  const valuesWaitingOnReady = async (): Promise<number> => {
    const all = await countFiltered(config, 'extractedFacts', VALUE_TO_CHECK);
    if (all === 0) return 0;
    const notReady = await readUpTo(config, 'extractedDocuments', 'id', 'or(status[is]:NULL,status[neq]:READY)', MAX_CLIENT_DOCUMENTS);
    let onNotReady = 0;
    await inPool(inBatches(notReady.records.map((document) => toText(document.id)).filter((id) => UUID.test(id))), async (ids) => {
      onNotReady += await countFiltered(config, 'extractedFacts', `and(${VALUE_TO_CHECK},${idsIn('extractedDocumentId', ids)})`);
    }, () => true);
    return all - onNotReady;
  };

  // One client's lines to check, never an error past a cap: the lines counted, with a note when part of the number is
  // the server's count of values waiting; the client's values waiting with a note when no document could be counted.
  const clientLines = async (kind: QueueScope['kind'], id: string): Promise<ClientLines> => {
    const result = await checkQueueRows({ kind, ids: [id] });
    if (result === null) {
      const lines = await countFiltered(config, 'extractedFacts', `and(${kind === 'person' ? personIs(id) : `companyId[eq]:"${id}"`},${VALUE_TO_CHECK})`);
      return { lines, note: SERVER_COUNT_NOTE };
    }
    return { lines: linesFor(result.rows, kind, id), ...(result.complete ? {} : { note: PART_COUNT_NOTE }) };
  };

  return { checkQueueRows, valuesWaitingOnReady, clientLines };
};

// A client's lines to check: the rows on documents that are theirs.
export const linesFor = (rows: readonly QueueDocument[], kind: QueueScope['kind'], id: string): number =>
  rows.filter((row) => (kind === 'person' ? row.personId : row.companyId) === id).reduce((sum, row) => sum + row.toCheck, 0);

export const createCrmClient = (config: WealFlowConfig, options: CrmClientOptions = {}): CrmClient => {
  const { checkQueueRows, valuesWaitingOnReady, clientLines } = createCheckQueue(config, options);

  const names = restNameSource(config, PERSON_FIELDS, COMPANY_FIELDS);

  // Each client's documents by status and lines to check, read for all of one kind at once.
  const summariesOf = async (kind: ClientKind, records: readonly RawRecord[]): Promise<CrmPersonSummary[]> => {
    const ids = records.map((record) => toText(record.id)).filter((id) => UUID.test(id));
    if (ids.length === 0) return [];
    const documents = kind === 'person'
      ? await readFiltered(config, 'extractedDocuments', DOCUMENT_FIELDS, personIn(ids))
      : await readFiltered(config, 'extractedDocuments', COMPANY_DOCUMENT_FIELDS, idsIn('companyId', ids));
    const queue = await checkQueueRows({ kind, ids });
    const lines = new Map<string, ClientLines>();
    for (const id of ids) {
      lines.set(id, queue === null ? await clientLines(kind, id) : { lines: linesFor(queue.rows, kind, id), ...(queue.complete ? {} : { note: PART_COUNT_NOTE }) });
    }
    return records.filter((record) => UUID.test(toText(record.id))).map((record) => {
      const id = toText(record.id);
      const waiting = lines.get(id) ?? { lines: 0 };
      return {
        id,
        kind,
        displayName: kind === 'person' ? personDisplayName(record) : (toText(record.name).trim() || 'Unnamed company'),
        city: kind === 'person' ? toText(record.city) : toText(isRecord(record.address) ? record.address.addressCity : ''),
        documentsByStatus: countByStatus(documents, id, kind),
        factsWaiting: waiting.lines,
        ...(waiting.note === undefined ? {} : { linesNote: waiting.note }),
      };
    });
  };

  const findClients = async (query: string): Promise<CrmClientSearch> => {
    // #1344: a client id finds that client, a person or a company
    if (UUID.test(query.trim())) {
      const id = query.trim().toLowerCase();
      const person = await readFiltered(config, 'people', PERSON_FIELDS, `id[eq]:"${id}"`, 1);
      const company = person.length > 0 ? [] : await readFiltered(config, 'companies', COMPANY_FIELDS, `id[eq]:"${id}"`, 1);
      return { clients: [...(await summariesOf('person', person)), ...(await summariesOf('company', company))], more: false, suggestions: [] };
    }
    const search = await searchClients(names, query);
    const shown = search.matches.slice(0, SHOWN_LIMIT);
    const of = (kind: ClientKind) => shown.filter((candidate: Candidate) => candidate.kind === kind).map((candidate) => candidate.record);
    const clients = [...(await summariesOf('person', of('person'))), ...(await summariesOf('company', of('company')))];
    return {
      clients,
      more: search.more || search.matches.length > SHOWN_LIMIT,
      suggestions: search.suggestions.map(({ kind, record }) => (kind === 'person' ? personDisplayName(record) : toText(record.name).trim())),
      ignored: search.ignored,
      unsure: search.unsure,
      initial: search.initial,
      suffix: search.suffix,
    };
  };

  // A person's or a company's documents: one read finds the client's documents either way.
  const documentCounts = async (rawClientId: string): Promise<CrmDocumentCounts> => {
    const clientId = requireClientId(rawClientId);
    const documents = await readFiltered(config, 'extractedDocuments', OWNER_DOCUMENT_FIELDS, `or(${personIs(clientId)},companyId[eq]:"${clientId}")`);
    const kind: ClientKind = documents.some((document) => toNullableText(document.companyId) === clientId) ? 'company' : 'person';
    const byStatus = countByStatus(documents, clientId, kind);
    const total = Object.values(byStatus).reduce((sum, count) => sum + count, 0);
    const waiting = await clientLines(kind, clientId);
    return { clientId, kind, byStatus, total, factsWaiting: waiting.lines, ...(waiting.note === undefined ? {} : { linesNote: waiting.note }) };
  };

  const overview = async (): Promise<CrmOverview> => {
    const documentsReadyForCheck = await countFiltered(config, 'extractedDocuments', 'status[in]:[READY]');
    const result = await checkQueueRows();
    const factsWaiting = result === null ? await valuesWaitingOnReady() : result.rows.reduce((sum, row) => sum + row.toCheck, 0);
    const note = result === null ? SERVER_COUNT_NOTE : result.complete ? undefined : PART_COUNT_NOTE;
    const lines = `${factsWaiting} ${factsWaiting === 1 ? 'line' : 'lines'} to check`;
    return {
      documentsReadyForCheck,
      factsWaiting,
      news: `${documentsReadyForCheck} ${documentsReadyForCheck === 1 ? 'document' : 'documents'} read, ${lines}${note === undefined ? '' : `. ${note}`}`,
      ...(note === undefined ? {} : { note }),
    };
  };

  return { findClients, documentCounts, overview };
};
export { crmFetch }; // for the in-chat pages' own reads in src/pages-data/
