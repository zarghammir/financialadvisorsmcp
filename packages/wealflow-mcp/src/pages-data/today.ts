import { createHash } from 'node:crypto';
import { isDemoMode } from '../config.ts';
import type { WealFlowConfig } from '../config.ts';
import { crmFetch } from '../crm.ts';
import type { CrmClient, CrmOverview } from '../crm.ts';
import { demoToday } from '../ui/demo/today.ts';

// The Today page's data (#1306): what needs the advisor now.
// - documentsRead and linesToCheck are what_needs_me's counts (#1298), taken from crm.overview() so they always agree:
//   READY documents, and the lines the dashboard's Check answers queue shows to check (crm.ts checkQueueRows).
// - documentsUnmatched is the dashboard upload list's "Needs a client": a READY document on no person and no company
//   (packages/twenty-apps/wealflow-documents/src/upload/upload-widget-model.ts, rowStatus).
// - beingRead and failed (#1326): documents still being read (uploaded, reading, or waiting for the reading budget) and
//   documents that could not be read, as the client page's document notes name them (pages-data/client.ts).
// Only ids, titles, the two join columns and names are asked for: never page words, values or fingerprints.

export type TodayCounts = {
  documentsRead: number;
  linesToCheck: number;
  documentsUnmatched: number;
  beingRead: number;
  failed: number;
  // only when the lines could not be counted and linesToCheck is the values waiting instead
  linesNote?: string;
};

export type TodayData = TodayCounts & {
  // Up to PREVIEW_SIZE of the latest read documents, such as "Wei Chen T1 2025". For the page only.
  latestRead: string[];
  // Up to PREVIEW_SIZE titles of documents with no client, such as "NOA 2025". For the page only.
  unmatched: string[];
};

export const PREVIEW_SIZE = 3;

export const READ_FILTER = 'status[in]:[READY]';
export const UNMATCHED_FILTER = 'and(status[in]:[READY],personId[is]:NULL,companyId[is]:NULL)';
export const BEING_READ_STATUSES = ['UPLOADED', 'PROCESSING', 'WAITING_FOR_BUDGET'] as const;
export const BEING_READ_FILTER = `status[in]:[${BEING_READ_STATUSES.join(',')}]`;
export const FAILED_FILTER = 'status[in]:[FAILED]';
// Newest first in both previews: pagesReadAt is stamped when the reading job has read every page.
export const LATEST_ORDER = 'pagesReadAt[DescNullsLast]';
const DOCUMENT_FIELDS = 'id,title,person,company';

type RawRecord = Record<string, unknown>;
type Few = { records: RawRecord[]; totalCount: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is RawRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// One page of a collection, newest first when an order is given. Twenty answers
// { data: { <plural>: [...] }, totalCount } (rest-api-find-many.handler.ts), totalCount over the whole filter.
const readFew = async (config: WealFlowConfig, collection: string, options: { fields: string; filter: string; limit: number; orderBy?: string }): Promise<Few> => {
  const params = [`limit=${options.limit}`, `fields=${encodeURIComponent(options.fields)}`, `filter=${encodeURIComponent(options.filter)}`];
  if (options.orderBy !== undefined) params.push(`order_by=${encodeURIComponent(options.orderBy)}`);
  const body = await crmFetch(config, `/rest/${collection}?${params.join('&')}`);
  if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data[collection])) {
    throw new Error(`CRM response for ${collection} had an unexpected shape`);
  }
  const totalCount = body.totalCount;
  if (typeof totalCount !== 'number' || !Number.isInteger(totalCount) || totalCount < 0) {
    throw new Error(`CRM response for ${collection} had no record count`);
  }
  return { records: (body.data[collection] as unknown[]).filter(isRecord), totalCount };
};

// How many documents a filter matches: one record asked for, Twenty's totalCount read.
const countOf = async (config: WealFlowConfig, filter: string): Promise<number> =>
  (await readFew(config, 'extractedDocuments', { fields: 'id', filter, limit: 1 })).totalCount;

const idsIn = (ids: readonly string[]): string => `id[in]:[${ids.map((id) => `"${id}"`).join(',')}]`;

// Names for a handful of ids; ids that are not UUIDs are never sent.
export const namesOf = async (config: WealFlowConfig, collection: 'people' | 'companies', rawIds: readonly string[]): Promise<Map<string, string>> => {
  const ids = [...new Set(rawIds.filter((id) => UUID.test(id)))];
  if (ids.length === 0) return new Map();
  const { records } = await readFew(config, collection, { fields: 'id,name', filter: idsIn(ids), limit: ids.length });
  const names = new Map<string, string>();
  for (const record of records) {
    const name = isRecord(record.name)
      ? [textOf(record.name.firstName), textOf(record.name.lastName)].filter((part) => part !== '').join(' ')
      : textOf(record.name);
    if (name !== '') names.set(textOf(record.id), name);
  }
  return names;
};

const titleOf = (document: RawRecord): string => textOf(document.title) || 'Untitled document';

export const todayCountsText = (counts: TodayCounts): string => {
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return `Today in WealFlow: ${plural(counts.documentsRead, 'document read', 'documents read')}, `
    + `${plural(counts.linesToCheck, 'line to check', 'lines to check')}, `
    + `${plural(counts.documentsUnmatched, 'document with no client match', 'documents with no client match')}, `
    + `${plural(counts.beingRead, 'document being read', 'documents being read')}, `
    + `${plural(counts.failed, 'document that could not be read', 'documents that could not be read')}.`
    + (counts.linesNote === undefined ? '' : ` ${counts.linesNote}`);
};

export const countsOnly = (data: TodayCounts): TodayCounts => ({
  documentsRead: data.documentsRead,
  linesToCheck: data.linesToCheck,
  documentsUnmatched: data.documentsUnmatched,
  beingRead: data.beingRead,
  failed: data.failed,
  ...(data.linesNote === undefined ? {} : { linesNote: data.linesNote }),
});

export type TodayDeps = { config: WealFlowConfig; crm: CrmClient };

// The model tool counts once; the page's first load, within 30 s, takes that count instead of counting the whole firm
// again (the Family page does the same, ui/pages/family.ts). Taken once: a later load (Retry, Refresh) counts afresh.
const HANDOFF_MS = 30000;
const handoff = new Map<string, { overview: CrmOverview; at: number }>();
// Kept per CRM and API key, so a count is only ever handed to a load made with the same key. The key itself is never
// kept: only a hash of it.
const handoffKey = (config: WealFlowConfig): string =>
  createHash('sha256').update(config.apiUrl).update('\0').update(config.apiKey ?? '').digest('hex');
const keepForPage = (config: WealFlowConfig, overview: CrmOverview): void => {
  const now = Date.now();
  for (const [key, kept] of handoff) if (now - kept.at >= HANDOFF_MS) handoff.delete(key);
  handoff.set(handoffKey(config), { overview, at: now });
};
const takeForPage = (config: WealFlowConfig): CrmOverview | null => {
  const key = handoffKey(config);
  const kept = handoff.get(key);
  handoff.delete(key);
  return kept !== undefined && Date.now() - kept.at < HANDOFF_MS ? kept.overview : null;
};
const overviewFor = async (deps: TodayDeps): Promise<CrmOverview> => takeForPage(deps.config) ?? deps.crm.overview();

// Demo mode (WEALFLOW_MCP_DEMO=1) answers made-up data and never calls the CRM.
export const loadToday = async (deps: TodayDeps, env: Record<string, string | undefined> = process.env): Promise<TodayData> => {
  if (isDemoMode(env) || deps.config.demo === true) return demoToday();
  const [overview, latest, unmatched, beingRead, failed] = await Promise.all([
    overviewFor(deps),
    readFew(deps.config, 'extractedDocuments', { fields: DOCUMENT_FIELDS, filter: READ_FILTER, limit: PREVIEW_SIZE, orderBy: LATEST_ORDER }),
    readFew(deps.config, 'extractedDocuments', { fields: DOCUMENT_FIELDS, filter: UNMATCHED_FILTER, limit: PREVIEW_SIZE, orderBy: LATEST_ORDER }),
    countOf(deps.config, BEING_READ_FILTER),
    countOf(deps.config, FAILED_FILTER),
  ]);
  const [people, companies] = await Promise.all([
    namesOf(deps.config, 'people', latest.records.map((document) => textOf(document.personId))),
    namesOf(deps.config, 'companies', latest.records.map((document) => textOf(document.companyId))),
  ]);
  const latestRead = latest.records.slice(0, PREVIEW_SIZE).map((document) => {
    const who = people.get(textOf(document.personId)) ?? companies.get(textOf(document.companyId));
    return who === undefined ? titleOf(document) : `${who} ${titleOf(document)}`;
  });
  return {
    documentsRead: overview.documentsReadyForCheck,
    linesToCheck: overview.factsWaiting,
    documentsUnmatched: unmatched.totalCount,
    beingRead,
    failed,
    ...(overview.note === undefined ? {} : { linesNote: overview.note }),
    latestRead,
    unmatched: unmatched.records.slice(0, PREVIEW_SIZE).map(titleOf),
  };
};

// The model tool needs only the counts; in demo mode they come from the demo data, never the CRM.
export const loadTodayCounts = async (deps: TodayDeps, env: Record<string, string | undefined> = process.env): Promise<TodayCounts> => {
  if (isDemoMode(env) || deps.config.demo === true) return countsOnly(await demoToday());
  const [overview, documentsUnmatched, beingRead, failed] = await Promise.all([
    deps.crm.overview(),
    countOf(deps.config, UNMATCHED_FILTER),
    countOf(deps.config, BEING_READ_FILTER),
    countOf(deps.config, FAILED_FILTER),
  ]);
  keepForPage(deps.config, overview);
  return countsOnly({ documentsRead: overview.documentsReadyForCheck, linesToCheck: overview.factsWaiting, documentsUnmatched, beingRead, failed, linesNote: overview.note });
};
