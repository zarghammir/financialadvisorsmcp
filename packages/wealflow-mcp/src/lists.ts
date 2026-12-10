import { isDemoMode, type WealFlowConfig } from './config.ts';
import { readPage, type RawRecord } from './crm.ts';
import {
  clientName,
  clientPlace,
  clientSourceFor,
  documentLabel,
  familyRank,
  findOneClient,
  formName,
  howManyMatch,
  pickMessage,
  withIgnored,
  UUID,
  yearOf,
  type ClientFound,
  type ClientKind,
  type ClientMatch,
  type ClientSource,
} from './pages-data/client.ts';
import { BEING_READ_FILTER, BEING_READ_STATUSES, FAILED_FILTER, LATEST_ORDER, namesOf, READ_FILTER } from './pages-data/today.ts';
import { DEMO_CLIENT_SOURCE } from './ui/demo/client.ts';
import { demoFirmDocuments, demoListCompanies, demoListPeople, DEMO_TODAY } from './ui/demo/lists.ts';

// #1326: the documents and clients lists in the chat. Three questions, three model tools (tools.ts):
// - one client's documents: kind of form, year, status and read date;
// - the firm's documents that were read, are still being read, could not be read, or are new since yesterday;
// - every client, people and companies, with a total and pages.
// Reads only, with the request shapes the server already uses (Twenty REST lists with fields, filter, order_by and
// starting_after). No value, page word, image, fingerprint or file name (title) is ever asked for.

export class ListError extends Error {}

export type DocumentShow = 'read' | 'being_read' | 'failed' | 'new';
export const DOCUMENT_SHOWS: readonly DocumentShow[] = ['read', 'being_read', 'failed', 'new'];
export type ClientsKind = 'all' | 'people' | 'companies';
export const CLIENTS_KINDS: readonly ClientsKind[] = ['all', 'people', 'companies'];

export const DOCUMENT_PAGE = 25;
export const CLIENT_PAGE = 50;

export type ListPage = { records: RawRecord[]; totalCount: number; hasNextPage: boolean; endCursor: string | null };

// Where the lists come from: the CRM's REST API, or the made-up demo firm (WEALFLOW_MCP_DEMO=1).
export type ListSource = {
  clients: ClientSource;
  documents: (show: DocumentShow, since: string | undefined, limit: number, after: string | null) => Promise<ListPage>;
  everyone: (kind: ClientKind, limit: number, after: string | null) => Promise<ListPage>;
  names: (kind: ClientKind, ids: readonly string[]) => Promise<Map<string, string>>;
  now: () => Date;
};

// The one place a list tool turns the advisor's words (a name, part of one, or a client id) into one client: the shared
// client finder (#1323, src/finder.ts) through the client page's findOneClient, people and companies. Its answer
// carries everything the finder knows: a pick says whether more match than are listed (more) and whether its only
// match is part of the name (partial); no match carries the closest names (suggestions).
export const lookUpClient = (source: ClientSource, asked: string): Promise<ClientFound> => findOneClient(source, asked);

// ---- the CRM ----

// fields=person and fields=company answer the join columns personId and companyId (README "What Twenty returns").
export const LIST_DOCUMENT_FIELDS = 'id,documentFamily,year,status,pagesReadAt,createdAt,failureReason,person,company';
export const NEWEST_UPLOAD_ORDER = 'createdAt[DescNullsLast]';
const CLIENT_FIELDS: Record<ClientKind, string> = { person: 'id,name,city', company: 'id,name,address' };
const COLLECTION: Record<ClientKind, 'people' | 'companies'> = { person: 'people', company: 'companies' };

// #1331 review: a moment that goes into a CRM filter is one this server wrote, in exactly the shape toISOString
// writes, and the same after a round trip. Date.parse alone is not enough: it skips text in brackets as a comment, so
// "Dec 1 2026 (anything)" parses, and the brackets could carry filter words.
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const isoMoment = (value: unknown): string | null => {
  if (typeof value !== 'string' || !ISO_MOMENT.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) || new Date(parsed).toISOString() !== value ? null : value;
};

// New since a moment: uploaded or read since then. The filter gets the moment as written here, never the text passed.
export const newFilter = (since: string): string => {
  const checked = isoMoment(since);
  if (checked === null) throw new ListError('a list of new documents needs a moment this server wrote');
  const moment = new Date(Date.parse(checked)).toISOString();
  return `or(createdAt[gte]:"${moment}",pagesReadAt[gte]:"${moment}")`;
};
export const documentFilter = (show: DocumentShow, since: string | undefined): string => {
  if (show === 'read') return READ_FILTER;
  if (show === 'being_read') return BEING_READ_FILTER;
  if (show === 'failed') return FAILED_FILTER;
  if (since === undefined) throw new ListError('a list of new documents needs a day');
  return newFilter(since);
};
const documentOrder = (show: DocumentShow): string => (show === 'read' ? LATEST_ORDER : NEWEST_UPLOAD_ORDER);

const counted = (page: ListPage, collection: string): ListPage => {
  if (!Number.isInteger(page.totalCount) || page.totalCount < 0) throw new Error(`CRM response for ${collection} had no record count`);
  return page;
};

export const crmListSource = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): ListSource => ({
  clients: clientSourceFor(config, env),
  documents: async (show, since, limit, after) => counted(await readPage(config, 'extractedDocuments', {
    fields: LIST_DOCUMENT_FIELDS,
    filter: documentFilter(show, since),
    limit,
    after,
    orderBy: documentOrder(show),
  }), 'extractedDocuments'),
  everyone: async (kind, limit, after) => counted(await readPage(config, COLLECTION[kind], { fields: CLIENT_FIELDS[kind], limit, after }), COLLECTION[kind]),
  names: (kind, ids) => namesOf(config, COLLECTION[kind], ids),
  now: () => new Date(),
});

// ---- the demo firm ----

const time = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Date.parse(value) : value instanceof Date ? value.getTime() : Number.NaN;
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};
const byOffset = (records: readonly RawRecord[], limit: number, after: string | null): ListPage => {
  const start = after === null ? 0 : Number(after);
  if (!Number.isInteger(start) || start < 0) throw new ListError('That page of the list is not known. Ask for the list again.');
  const page = records.slice(start, start + limit).map((record) => structuredClone(record));
  const end = start + page.length;
  return { records: page, totalCount: records.length, hasNextPage: end < records.length, endCursor: String(end) };
};
const demoMatches = (show: DocumentShow, since: string | undefined) => (record: RawRecord): boolean => {
  const status = String(record.status);
  if (show === 'read') return status === 'READY';
  if (show === 'being_read') return (BEING_READ_STATUSES as readonly string[]).includes(status);
  if (show === 'failed') return status === 'FAILED';
  const from = time(since);
  return time(record.createdAt) >= from || time(record.pagesReadAt) >= from;
};

export const DEMO_LIST_SOURCE: ListSource = {
  clients: DEMO_CLIENT_SOURCE,
  documents: async (show, since, limit, after) => {
    const sortKey = show === 'read' ? 'pagesReadAt' : 'createdAt';
    const found = demoFirmDocuments().filter(demoMatches(show, since)).sort((left, right) => time(right[sortKey]) - time(left[sortKey]));
    return byOffset(found, limit, after);
  },
  everyone: async (kind, limit, after) => byOffset(kind === 'person' ? demoListPeople() : demoListCompanies(), limit, after),
  names: async (kind, ids) => {
    const records = kind === 'person' ? demoListPeople() : demoListCompanies();
    return new Map(records.filter((record) => ids.includes(String(record.id))).map((record) => [String(record.id), clientName(kind, record)]));
  },
  // the demo's own day, so "new since yesterday" always finds some of the made-up documents
  now: () => new Date(DEMO_TODAY),
};

// Demo mode never builds a CRM source at all (the CRM helper also refuses every request in demo mode).
export const listSourceFor = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): ListSource =>
  config.demo === true || isDemoMode(env) ? DEMO_LIST_SOURCE : crmListSource(config, env);

// ---- the next page ----

// A list's next page is a word made only of the letters a to p (each byte as two letters), so no digit run in it can
// ever look like a SIN to the mask and be changed on its way through the chat. It holds the CRM's own cursor, how
// many rows were shown already, and for a list of new documents its start, so every page counts from the same moment.
type Cursor = { list: string; after: string | null; shown: number; kind?: ClientKind; since?: string };
const LETTERS = 'abcdefghijklmnop';
const MAX_CURSOR = 4000;
const BAD_PAGE = 'That page of the list is not known. Ask for the list again.';

const encodeCursor = (cursor: Cursor): string =>
  [...Buffer.from(JSON.stringify(cursor), 'utf8')].map((byte) => LETTERS[byte >> 4] + LETTERS[byte & 15]).join('');

const decodeCursor = (text: string, list: string): Cursor => {
  if (text.length > MAX_CURSOR || !/^(?:[a-p]{2})+$/.test(text)) throw new ListError(BAD_PAGE);
  const bytes = Buffer.from(Array.from({ length: text.length / 2 }, (_, index) => LETTERS.indexOf(text[index * 2]) * 16 + LETTERS.indexOf(text[index * 2 + 1])));
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ListError(BAD_PAGE);
  }
  const cursor = parsed as Partial<Cursor> | null;
  if (typeof cursor !== 'object' || cursor === null || cursor.list !== list) throw new ListError('That page belongs to another list. Ask for this list again.');
  const afterOk = cursor.after === null || (typeof cursor.after === 'string' && /^[A-Za-z0-9+/=_\-.:]{1,500}$/.test(cursor.after));
  const shownOk = typeof cursor.shown === 'number' && Number.isInteger(cursor.shown) && cursor.shown >= 0;
  const kindOk = cursor.kind === undefined || cursor.kind === 'person' || cursor.kind === 'company';
  // #1344: a list of new documents starts at the start of a day here, so a made-up start cannot shift its day
  const sinceOk = cursor.since === undefined || (isoMoment(cursor.since) !== null && isDayStart(cursor.since));
  if (!afterOk || !shownOk || !kindOk || !sinceOk) throw new ListError(BAD_PAGE);
  return cursor as Cursor;
};

// ---- shaping ----

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const pad = (value: number): string => String(value).padStart(2, '0');

// A day in the advisor's own time zone, such as 2026-12-07; null when there is none.
export const dayOf = (value: unknown): string | null => {
  const parsed = time(value);
  if (parsed === Number.NEGATIVE_INFINITY) return null;
  const date = new Date(parsed);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const STATUS_WORDS: Record<string, string> = {
  READY: 'read',
  FAILED: 'could not be read',
  REJECTED: 'turned down',
  UPLOADED: 'being read',
  PROCESSING: 'being read',
  WAITING_FOR_BUDGET: 'being read',
};
export const statusWords = (status: unknown): string => STATUS_WORDS[textOf(status)] ?? 'status not known';

// #1325: a client's documents by status in the words the client page and the lists use: "3 read, 1 being read".
export const documentsInWords = (byStatus: Readonly<Record<string, number>>): string => {
  const counts = new Map<string, number>();
  for (const [status, count] of Object.entries(byStatus)) {
    if (count > 0) counts.set(statusWords(status), (counts.get(statusWords(status)) ?? 0) + count);
  }
  return counts.size === 0 ? 'no documents' : [...counts].map(([words, count]) => `${count} ${words}`).join(', ');
};

// The app writes a fixed sentence when a document could not be read (twenty-apps/.../pages/store-pages.ts).
const MAX_WHY = 200;
const NO_WHY = 'No reason was saved.';

export type DocumentRow = {
  document: string;
  form: string;
  year: number | null;
  status: string;
  read: string | null;
  uploaded?: string | null;
  // whose it is; null: on no client yet
  client?: string | null;
  why?: string;
};

// why: only where the reason was asked for (the firm lists); a client's documents are read without it.
const rowOf = (record: RawRecord, withWhy: boolean): DocumentRow => {
  const family = textOf(record.documentFamily);
  const year = yearOf(record.year);
  const row: DocumentRow = {
    document: documentLabel(family, year),
    form: formName(family),
    year: year ?? null,
    status: statusWords(record.status),
    read: dayOf(record.pagesReadAt),
  };
  if (withWhy && textOf(record.status) === 'FAILED') row.why = textOf(record.failureReason).slice(0, MAX_WHY) || NO_WHY;
  return row;
};

// ---- the three answers ----

export type ClientDocumentsAnswer =
  | { found: 'none'; message: string; suggestions: ClientMatch[] }
  | { found: 'pick'; message: string; matches: ClientMatch[]; more: boolean }
  | { found: 'one'; client: { id: string; kind: ClientKind; name: string }; summary: string; total: number; documents: DocumentRow[] };

// Newest year first, then T1, NOA, T2 and the rest; a document with no year yet goes last.
export const clientDocuments = async (source: ListSource, asked: string): Promise<ClientDocumentsAnswer> => {
  const found = await lookUpClient(source.clients, asked);
  if (found.found === 'none') return { found: 'none', message: found.message, suggestions: found.suggestions };
  if (found.found === 'pick') {
    // #1332: never a count of a cut list (it would say 10 when more match); a part-name match is asked about by name
    const message = found.partial ? pickMessage(found) : withIgnored(howManyMatch(found, { ask: 'Ask the advisor which one, then ask again with that client\'s id.' }), found.ignored);
    return { found: 'pick', message, matches: found.matches, more: found.more };
  }
  const id = textOf(found.record.id);
  const name = clientName(found.kind, found.record);
  const records = await source.clients.documents(found.kind, id);
  const documents = records
    .map((record) => ({ record, year: yearOf(record.year) ?? 0, rank: familyRank(textOf(record.documentFamily)) }))
    .sort((left, right) => right.year - left.year || left.rank - right.rank || time(right.record.pagesReadAt) - time(left.record.pagesReadAt))
    .map(({ record }) => rowOf(record, false));
  const byStatus = new Map<string, number>();
  for (const row of documents) byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
  const parts = [...byStatus].map(([status, count]) => `${count} ${status}`);
  const summary = documents.length === 0
    ? `${name} has no documents in WealFlow yet.`
    : `${name} has ${plural(documents.length, 'document', 'documents')}: ${parts.join(', ')}.`;
  return { found: 'one', client: { id, kind: found.kind, name }, summary: withIgnored(summary, found.ignored), total: documents.length, documents };
};

export type DocumentsAnswer = {
  show: DocumentShow;
  summary: string;
  total: number;
  showing: string;
  documents: DocumentRow[];
  // the next page's word, to pass back as `page`; null: this is the last page
  next: string | null;
  since?: string;
};

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// The start of a day in the advisor's own time zone: the day asked for (2026-12-07), else yesterday.
export const startOfDay = (asked: string | undefined, now: Date): Date => {
  if (asked === undefined || asked.trim() === '') return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const match = DAY.exec(asked.trim());
  const date = match === null ? null : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (match === null || date === null || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) {
    throw new ListError('since must be a day such as 2026-12-07.');
  }
  return date;
};

// The start of the day a moment is in, here: the only start a list of new documents is given.
const isDayStart = (moment: string): boolean => {
  const day = dayOf(moment);
  return day !== null && new Date(Date.parse(moment)).getTime() === startOfDay(day, new Date()).getTime();
};

// #1344: how many rows came before this page, never more than the list holds; a made-up page word cannot make a page
// say "10000 to 10004 of 6". A total the CRM left out (#1348 review) clamps nothing, and is never NaN.
export const shownBefore = (shown: number, count: number, total: number): number => {
  const before = Number.isFinite(shown) ? Math.max(0, shown) : 0;
  return Number.isFinite(total) && Number.isFinite(count) ? Math.max(0, Math.min(before, total - count)) : before;
};

// #1348 review: a total the CRM left out is not said (never "of NaN")
const showingOf = (shown: number, count: number, total: number): string =>
  count === 0 ? (shown === 0 ? 'none' : `none past ${shown}`) : `${shown + 1} to ${shown + count}${Number.isFinite(total) ? ` of ${total}` : ''}`;

const documentsSummary = (show: DocumentShow, total: number, since: string | undefined): string => {
  if (!Number.isFinite(total)) {
    const words: Record<DocumentShow, string> = {
      read: 'Documents WealFlow read. Newest first.',
      being_read: 'Documents still being read. Newest upload first.',
      failed: 'Documents that could not be read. Each one says why.',
      new: `Documents uploaded or read since ${since}. Newest upload first.`,
    };
    return words[show];
  }
  if (show === 'read') return total === 0 ? 'WealFlow has read no documents yet.' : `WealFlow read ${plural(total, 'document', 'documents')}. Newest first.`;
  if (show === 'being_read') return total === 0 ? 'No document is being read right now.' : `${plural(total, 'document is', 'documents are')} still being read. Newest upload first.`;
  if (show === 'failed') return total === 0 ? 'Every document could be read.' : `${plural(total, 'document', 'documents')} could not be read. Each one says why.`;
  return total === 0 ? `Nothing new since ${since}.` : `${plural(total, 'document', 'documents')} uploaded or read since ${since}. Newest upload first.`;
};

export const firmDocuments = async (source: ListSource, options: { show: DocumentShow; since?: string; page?: string }): Promise<DocumentsAnswer> => {
  const list = `documents:${options.show}`;
  const cursor = options.page === undefined || options.page === '' ? null : decodeCursor(options.page, list);
  const since = options.show !== 'new' ? undefined : cursor?.since ?? startOfDay(options.since, source.now()).toISOString();
  const result = await source.documents(options.show, since, DOCUMENT_PAGE, cursor?.after ?? null);
  const personIds = result.records.map((record) => textOf(record.personId)).filter((id) => UUID.test(id));
  const companyIds = result.records.map((record) => textOf(record.companyId)).filter((id) => UUID.test(id));
  const [people, companies] = await Promise.all([
    personIds.length === 0 ? new Map<string, string>() : source.names('person', personIds),
    companyIds.length === 0 ? new Map<string, string>() : source.names('company', companyIds),
  ]);
  const documents = result.records.map((record): DocumentRow => ({
    ...rowOf(record, true),
    uploaded: dayOf(record.createdAt),
    client: people.get(textOf(record.personId)) ?? companies.get(textOf(record.companyId)) ?? null,
  }));
  const shown = shownBefore(cursor?.shown ?? 0, documents.length, result.totalCount);
  const next = result.hasNextPage && result.endCursor !== null && documents.length > 0
    ? encodeCursor({ list, after: result.endCursor, shown: shown + documents.length, ...(since === undefined ? {} : { since }) })
    : null;
  const sinceDay = since === undefined ? undefined : dayOf(since) ?? undefined;
  return {
    show: options.show,
    summary: documentsSummary(options.show, result.totalCount, sinceDay),
    total: result.totalCount,
    showing: showingOf(shown, documents.length, result.totalCount),
    documents,
    next,
    ...(sinceDay === undefined ? {} : { since: sinceDay }),
  };
};

export type ClientRow = { id: string; kind: ClientKind; name: string; place: string };
export type ClientsAnswer = {
  summary: string;
  total: number;
  people: number | null;
  companies: number | null;
  showing: string;
  clients: ClientRow[];
  next: string | null;
};

const clientRow = (kind: ClientKind) => (record: RawRecord): ClientRow => ({
  id: textOf(record.id),
  kind,
  name: clientName(kind, record),
  place: clientPlace(kind, record),
});

// People first, then companies, CLIENT_PAGE a page. On the people's last page, the room left is filled with companies.
export const listClients = async (source: ListSource, options: { kind?: ClientsKind; page?: string }): Promise<ClientsAnswer> => {
  const kind = options.kind ?? 'all';
  const list = `clients:${kind}`;
  const cursor = options.page === undefined || options.page === '' ? null : decodeCursor(options.page, list);
  const at: ClientKind = cursor?.kind ?? (kind === 'companies' ? 'company' : 'person');
  if ((kind === 'people' && at !== 'person') || (kind === 'companies' && at !== 'company')) throw new ListError(BAD_PAGE);
  const shown = cursor?.shown ?? 0;
  const rows: ClientRow[] = [];
  let peopleTotal: number | null = null;
  let companiesTotal: number | null = null;
  let next: Cursor | null = null;

  if (at === 'person') {
    const people = await source.everyone('person', CLIENT_PAGE, cursor?.after ?? null);
    peopleTotal = people.totalCount;
    rows.push(...people.records.map(clientRow('person')));
    if (people.hasNextPage && people.endCursor !== null && people.records.length > 0) {
      next = { list, after: people.endCursor, shown: shown + rows.length, kind: 'person' };
      // the companies' total, for the answer's total: one record asked for
      if (kind === 'all') companiesTotal = (await source.everyone('company', 1, null)).totalCount;
    } else if (kind === 'all') {
      const room = CLIENT_PAGE - rows.length;
      const companies = await source.everyone('company', Math.max(room, 1), null);
      companiesTotal = companies.totalCount;
      if (room > 0) {
        rows.push(...companies.records.map(clientRow('company')));
        if (companies.hasNextPage && companies.endCursor !== null) next = { list, after: companies.endCursor, shown: shown + rows.length, kind: 'company' };
      } else if (companies.records.length > 0) {
        next = { list, after: null, shown: shown + rows.length, kind: 'company' };
      }
    }
  } else {
    const companies = await source.everyone('company', CLIENT_PAGE, cursor?.after ?? null);
    companiesTotal = companies.totalCount;
    rows.push(...companies.records.map(clientRow('company')));
    if (companies.hasNextPage && companies.endCursor !== null && companies.records.length > 0) next = { list, after: companies.endCursor, shown: shown + rows.length, kind: 'company' };
    if (kind === 'all') peopleTotal = (await source.everyone('person', 1, null)).totalCount;
  }

  // #1348 review: a total the CRM left out stays unknown (NaN), never 0, and is not said
  const totals = [peopleTotal, companiesTotal].filter((count): count is number => count !== null);
  const total = totals.every((count) => Number.isFinite(count)) ? totals.reduce((sum, count) => sum + count, 0) : Number.NaN;
  const before = shownBefore(shown, rows.length, total);
  if (next !== null) next = { ...next, shown: before + rows.length };
  const what = kind === 'people' ? ['person', 'people'] : kind === 'companies' ? ['company', 'companies'] : ['client', 'clients'];
  const split = kind === 'all' && Number.isFinite(total) ? ` (${plural(peopleTotal ?? 0, 'person', 'people')}, ${plural(companiesTotal ?? 0, 'company', 'companies')})` : '';
  const summary = !Number.isFinite(total) ? `WealFlow's ${what[1]}${split}.${next === null ? '' : ' Pass next as page for more.'}` : total === 0 ? `WealFlow has no ${what[1]} yet.` : `WealFlow has ${plural(total, what[0], what[1])}${split}.${next === null ? '' : ' Pass next as page for more.'}`;
  return {
    summary,
    total,
    people: peopleTotal,
    companies: companiesTotal,
    showing: showingOf(before, rows.length, total),
    clients: rows,
    next: next === null ? null : encodeCursor(next),
  };
};
