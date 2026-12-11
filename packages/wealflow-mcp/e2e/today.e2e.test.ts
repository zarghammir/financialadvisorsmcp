// The Today page (#1306). Ways this could fail:
// - the page-only load tool reaches the model, or the model tool answers more than the five counts
// - a count disagrees with #1298's what_needs_me (READY documents, PENDING facts) or the dashboard's "Needs a client"
//   (a READY document on no person and no company)
// - a name or title with HTML in it runs as HTML; a SIN-shaped title reaches the page
// - demo mode calls the CRM (the default address is the advisor's real CRM)
// - a button does nothing in a chat app that cannot send a message: it must show the next step to type
// - loading, empty and error each leave the page blank instead of a clear line

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { issuePageKey } from '../src/page-key.ts';
import { EXPIRED_TEXT, PAGE_KEY_EXPIRED, PAGE_MIME_TYPE, PAGE_TOKEN_DATA_KEY, PAGE_TOKEN_KEY, UI_EXTENSION, enabledPages, handlePageToolCall, isAppOnly, modelVisibleTools, pageToolDefinitions } from '../src/pages.ts';
import { PAGE_EXPIRED_WORDS } from '../src/ui/frame/messenger.ts';
import { createCrmClient, PART_COUNT_NOTE, SERVER_COUNT_NOTE } from '../src/crm.ts';
import type { WealFlowConfig } from '../src/config.ts';
import type { ServerContext } from '../src/tools.ts';
import { MATCH_SOON, TODAY_ASKS, TODAY_LOAD_TOOL, TODAY_OPEN_TOOL, TODAY_PAGE, TODAY_PAGE_URI } from '../src/ui/pages/today.ts';
import { demoToday } from '../src/ui/demo/today.ts';
import { CHECK_PAGE } from '../src/ui/pages/check.ts';
import { loadToday } from '../src/pages-data/today.ts';

// What the demo's Today shows when nothing was checked or saved yet (the page tests below only need its shape).
const TODAY_DEMO = await demoToday();

// This file's own state folder (the page key secret is made there), never the system temp folder itself.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-today-state-'));

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
const HTML_VALUE = '<img src=x onerror="alert(1)"><b>bold</b>';

// ---------- a fake Twenty REST server for the objects this page reads ----------
// Same rules as the fake in stdio.e2e.test.ts: only real field names, a many-to-one relation asked by its name answers
// its join column (person -> personId, company -> companyId), totalCount counts the whole filter.
// It also knows `is NULL`, `id[in]` and order_by, which this page uses.
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const P_AVERY = fakeId('aaaa0001');
const P_HTML = fakeId('aaaa0002');
const C_ACME = fakeId('cccc0001');

type Row = Record<string, unknown>;
const PEOPLE: Row[] = [
  { id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' } },
  { id: P_HTML, name: { firstName: HTML_VALUE, lastName: '' } },
];
const COMPANIES: Row[] = [{ id: C_ACME, name: 'Example Holdings Ltd' }];
const doc = (tag: string, status: string, personId: string | null, companyId: string | null, title: string | null, readAt: string | null): Row =>
  ({ id: fakeId(tag), status, personId, companyId, title, pagesReadAt: readAt });
const DOCUMENTS: Row[] = [
  doc('dddd0001', 'READY', P_AVERY, null, 'T1 2025', '2026-12-08T10:00:00Z'),
  doc('dddd0002', 'READY', null, C_ACME, 'T2 2025', '2026-12-08T11:00:00Z'),
  doc('dddd0003', 'READY', P_HTML, null, 'T1 2024', '2026-12-07T09:00:00Z'),
  doc('dddd0004', 'READY', null, null, 'NOA 2025', '2026-12-06T09:00:00Z'),
  // A SIN-shaped title must never reach the page unmasked.
  doc('dddd0005', 'READY', null, null, 'Slip 123 456 789', '2026-12-01T09:00:00Z'),
  doc('dddd0006', 'READY', null, null, null, null),
  doc('dddd0007', 'READY', null, null, 'T4 2025', '2026-11-30T09:00:00Z'),
  // Not read yet: neither counted as read nor as waiting for a client.
  doc('dddd0008', 'PROCESSING', null, null, null, null),
  doc('dddd0009', 'UPLOADED', P_AVERY, null, null, null),
  doc('dddd000a', 'FAILED', null, null, null, null),
];
const fact = (tag: string, status: string, documentTag: string | null, extra: Row = {}): Row =>
  ({ id: fakeId(tag), status, personId: P_AVERY, extractedDocumentId: documentTag === null ? null : fakeId(documentTag), fieldName: `line ${tag}`, extractedValue: '10', pageNumber: 1, extractionState: null, holdReason: null, ...extra });
const FACTS: Row[] = [
  // On the Check answers queue: PENDING, not a plain blank, on a READY document.
  fact('ffff0001', 'PENDING', 'dddd0001'),
  fact('ffff0002', 'PENDING', 'dddd0003', { extractionState: 'blank', holdReason: 'Two different values on this line.', extractedValue: null }),
  // One line in two years: two values, one row on Check answers.
  fact('ffff0008', 'PENDING', 'dddd0001', { fieldName: '10100', valueYear: 2024 }),
  fact('ffff0009', 'PENDING', 'dddd0001', { fieldName: '10100', valueYear: 2025, extractedValue: '20' }),
  // Not on it: decided, a plain blank line, on a document still being read, on no document.
  fact('ffff0003', 'APPROVED', 'dddd0001'),
  fact('ffff0004', 'REJECTED', 'dddd0001'),
  fact('ffff0005', 'PENDING', 'dddd0001', { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form. This field is blank on the uploaded form.', extractedValue: null }),
  fact('ffff0006', 'PENDING', 'dddd0008'),
  fact('ffff0007', 'PENDING', null),
];
// 4 values waiting on the queue, 3 rows: Check answers shows rows, and so does every waiting number.
// Being read: one PROCESSING, one UPLOADED. Could not be read: one FAILED (#1326).
const EXPECTED = { documentsRead: 7, linesToCheck: 3, documentsUnmatched: 4, beingRead: 2, failed: 1 };

const FIELDS: Record<string, string[]> = {
  people: ['id', 'name'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'title', 'person', 'company', 'status'],
  extractedFacts: ['id', 'person', 'extractedDocument', 'status', 'fieldName', 'extractedValue', 'editedValue', 'pageNumber', 'createdAt', 'valueYear', 'valueYearBasis', 'holdReason', 'extractionState'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id'],
  companies: ['id'],
  extractedDocuments: ['id', 'status', 'personId', 'companyId'],
  extractedFacts: ['id', 'status', 'personId', 'extractedDocumentId', 'extractionState', 'holdReason', 'fieldName', 'extractedValue', 'editedValue'],
};
// Twenty answers at most 200 records, and 200 groups, a call (QUERY_MAX_RECORDS).
const MAX_PER_CALL = 200;
const ORDERABLE: Record<string, string[]> = { extractedDocuments: ['pagesReadAt'], extractedFacts: ['pageNumber', 'createdAt', 'id'] };

class BadRequest extends Error {}

const splitTop = (content: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inBrackets = false;
  let quote: string | null = null;
  for (const character of content) {
    if (quote !== null) {
      if (character === quote) quote = null;
      current += character;
      continue;
    }
    if (character === '"') quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === '[' || character === ']') inBrackets = !inBrackets;
    else if (character === ',' && depth === 0 && !inBrackets) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
};

const unquote = (value: string): string => (/^(["']).*\1$/.test(value) ? value.slice(1, -1) : value);

type Test = (record: Row) => boolean;
const compiled = new Map<string, Test>();
// A filter is parsed once, then tried on every record.
const compile = (filter: string, collection: string): Test => {
  const key = `${collection}|${filter}`;
  const known = compiled.get(key);
  if (known !== undefined) return known;
  let test: Test;
  const group = /^(and|or|not)\((.*)\)$/.exec(filter);
  if (group !== null) {
    const parts = splitTop(group[2]).map((part) => compile(part, collection));
    test = group[1] === 'not' ? (record) => !parts[0](record)
      : group[1] === 'and' ? (record) => parts.every((part) => part(record)) : (record) => parts.some((part) => part(record));
  } else {
    const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(filter);
    if (base === null) throw new BadRequest(`bad filter ${filter}`);
    const [, field, comparator, raw] = base;
    if (!FILTERABLE[collection].includes(field)) throw new BadRequest(`unknown filter field ${field}`);
    const value = unquote(raw);
    const actualOf = (record: Row) => record[field] ?? null;
    if (comparator === 'is') {
      if (raw !== 'NULL' && raw !== 'NOT_NULL') throw new BadRequest('is takes NULL or NOT_NULL');
      test = raw === 'NULL' ? (record) => actualOf(record) === null : (record) => actualOf(record) !== null;
    } else if (comparator === 'in') {
      if (!raw.startsWith('[') || !raw.endsWith(']')) throw new BadRequest('in needs an array');
      const values = new Set(splitTop(raw.slice(1, -1)).map(unquote));
      test = (record) => actualOf(record) !== null && values.has(String(actualOf(record)));
    } else if (comparator === 'neq') test = (record) => actualOf(record) !== null && String(actualOf(record)) !== value;
    else if (comparator === 'eq') test = (record) => actualOf(record) !== null && String(actualOf(record)) === value;
    else if (comparator === 'gt') test = (record) => actualOf(record) !== null && String(actualOf(record)) > value;
    else if (comparator === 'ilike') {
      const pattern = new RegExp(`^${value.replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'is');
      test = (record) => actualOf(record) !== null && pattern.test(String(actualOf(record)));
    } else throw new BadRequest(`the fake does not know ${comparator}`);
  }
  compiled.set(key, test);
  return test;
};
const matches = (record: Row, filter: string, collection: string): boolean => compile(filter, collection)(record);

// groupBy: whether the CRM answers /rest/extractedFacts/groupBy (Twenty's REST group-by, rest-api-group-by.handler.ts).
// documents, facts: more records on top of the ones above. slowRowReads: how long a read of row shapes takes, in ms.
type FakeOptions = { failStatus?: number; groupBy?: boolean; documents?: Row[]; facts?: Row[]; slowRowReads?: number };
const startFakeCrm = async (options: FakeOptions = {}) => {
  const urls: string[] = [];
  const facts = [...FACTS, ...(options.facts ?? [])];
  const collections: Record<string, Row[]> = { people: PEOPLE, companies: COMPANIES, extractedDocuments: [...DOCUMENTS, ...(options.documents ?? [])], extractedFacts: facts };
  const server = createServer(async (request, response) => {
    urls.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    if (options.failStatus !== undefined) {
      response.statusCode = options.failStatus;
      response.end('{}');
      return;
    }
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/rest/extractedFacts/groupBy') {
      if (options.groupBy !== true) {
        response.statusCode = 403;
        response.end('{}');
        return;
      }
      const filter = url.searchParams.get('filter') ?? '';
      if (url.searchParams.get('group_by') !== JSON.stringify([{ extractedDocument: { id: true } }])) throw new Error('unexpected group_by');
      const counts = new Map<string, number>();
      for (const record of facts.filter((row) => matches(row, /^(and|or)\(/.test(filter) ? filter : `and(${filter})`, 'extractedFacts'))) {
        const id = String(record.extractedDocumentId);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 50), MAX_PER_CALL);
      const groups = [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit).map(([id, totalCount]) => ({ groupByDimensionValues: [id], totalCount }));
      response.end(JSON.stringify(groups));
      return;
    }
    const collection = url.pathname.replace('/rest/', '');
    const records = collections[collection];
    try {
      if (records === undefined) throw new BadRequest('no such collection');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      if (fields.length === 0 || fields.some((name) => !FIELDS[collection].includes(name))) throw new BadRequest(`bad fields ${fields.join(',')}`);
      const filter = url.searchParams.get('filter');
      let rows = filter === null ? [...records] : records.filter((record) => matches(record, /^(and|or)\(/.test(filter) ? filter : `and(${filter})`, collection));
      const orderBy = url.searchParams.get('order_by');
      if (orderBy !== null) {
        const orders = orderBy.split(',').map((item) => {
          const order = /^([a-zA-Z]+)\[(AscNullsFirst|AscNullsLast|DescNullsFirst|DescNullsLast)\]$/.exec(item);
          if (order === null || !(ORDERABLE[collection] ?? []).includes(order[1])) throw new BadRequest(`bad order_by ${orderBy}`);
          return { field: order[1], sign: order[2].startsWith('Desc') ? -1 : 1, nullsLast: order[2].endsWith('NullsLast') };
        });
        rows = rows.sort((left, right) => {
          for (const { field, sign, nullsLast } of orders) {
            const a = (left[field] ?? null) as string | number | null;
            const b = (right[field] ?? null) as string | number | null;
            if (a === b) continue;
            if (a === null || b === null) return (a === null) === nullsLast ? 1 : -1;
            return a < b ? -sign : sign;
          }
          return 0;
        });
      }
      if (options.slowRowReads !== undefined && collection === 'extractedFacts' && fields.includes('pageNumber')) {
        await new Promise((resolve) => setTimeout(resolve, options.slowRowReads));
      }
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 60), MAX_PER_CALL);
      const after = url.searchParams.get('starting_after');
      const start = after === null ? 0 : Number(after);
      const page = rows.slice(start, start + limit).map((record) => {
        const picked: Row = { id: record.id };
        for (const field of fields) {
          if (field === 'person' || field === 'company' || field === 'extractedDocument') picked[`${field}Id`] = record[`${field}Id`] ?? null;
          else picked[field] = record[field];
        }
        return picked;
      });
      const end = start + page.length;
      response.end(JSON.stringify({ data: { [collection]: page }, totalCount: rows.length, pageInfo: { hasNextPage: end < rows.length, endCursor: String(end) } }));
    } catch (error) {
      if (!(error instanceof BadRequest)) throw error;
      response.statusCode = 400;
      response.end(JSON.stringify({ messages: [error.message] }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, urls, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

const contextFor = (apiUrl: string, maxWaitingValues?: number, deadlineMs?: number, apiKey?: string): ServerContext => {
  const config = { apiUrl, apiKey, stateDir: STATE_DIR } as unknown as WealFlowConfig;
  return { config, stateDir: STATE_DIR, crm: createCrmClient(config, { maxWaitingValues, deadlineMs }), checkProvider: async () => ({}) as never, isStateDirWritable: () => true };
};

const NO_DEMO = {};
const DEMO = { WEALFLOW_MCP_DEMO: '1' };

// ---------- tools ----------

test('Today is on only with WEALFLOW_MCP_PAGES=1 or demo mode; its model tool is listed, its load tool is not', () => {
  assert.ok(!enabledPages({}).includes(TODAY_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(TODAY_PAGE));
  assert.ok(enabledPages(DEMO).includes(TODAY_PAGE));
  const tools = pageToolDefinitions([TODAY_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [TODAY_OPEN_TOOL]);
  const load = tools.find((tool) => tool.name === TODAY_LOAD_TOOL);
  assert.ok(load !== undefined && isAppOnly(load));
  assert.deepEqual(load._meta.ui.visibility, ['app']);
  assert.equal(tools.find((tool) => tool.name === TODAY_OPEN_TOOL)?._meta.ui.resourceUri, TODAY_PAGE_URI);
});

test('with the CRM, the counts match #1298 and the dashboard, and the previews are the latest read and the unmatched', async () => {
  const crm = await startFakeCrm();
  try {
    const context = contextFor(crm.url);
    const data = await loadToday(context, NO_DEMO);
    const overview = await context.crm.overview();
    assert.equal(data.documentsRead, overview.documentsReadyForCheck, 'same as what_needs_me');
    assert.equal(data.linesToCheck, overview.factsWaiting, 'same as what_needs_me');
    assert.deepEqual({ documentsRead: data.documentsRead, linesToCheck: data.linesToCheck, documentsUnmatched: data.documentsUnmatched, beingRead: data.beingRead, failed: data.failed }, EXPECTED);
    assert.deepEqual(data.latestRead, ['Example Holdings Ltd T2 2025', 'Avery Example T1 2025', `${HTML_VALUE} T1 2024`]);
    assert.deepEqual(data.unmatched, ['NOA 2025', 'Slip 123 456 789', 'T4 2025']);
    // No fact value is ever asked for (not to count, not for the page); page words and fingerprints never.
    for (const url of crm.urls) {
      const asked = decodeURIComponent(url);
      assert.ok(!/fields=[^&]*(word|fingerprint)/i.test(asked), `no page words asked: ${url}`);
      assert.ok(!/fields=[^&]*Value/.test(asked), `no value asked: ${url.split('?')[0]}`);
    }
    // Every waiting number is the same count: what_needs_me, Today and each client's document_status.
    const perClient = (await context.crm.documentCounts(P_AVERY)).factsWaiting + (await context.crm.documentCounts(P_HTML)).factsWaiting;
    assert.equal(perClient, data.linesToCheck, 'the clients add up to Today');
  } finally {
    await crm.stop();
  }
});

// The CRM's group-by counts the values waiting per document first. When the API key can't call it, they are read as
// ids, up to 50,000 (1 here); past that, the count is the values waiting, and the page and the model say so.
test('the group-by counts first; without it the ids are read; past them, the server count shows with a note', async () => {
  const withGroupBy = await startFakeCrm({ groupBy: true });
  try {
    const data = await loadToday(contextFor(withGroupBy.url, 1), NO_DEMO);
    assert.equal(data.linesToCheck, EXPECTED.linesToCheck);
    assert.equal(data.linesNote, undefined);
    assert.ok(withGroupBy.urls.some((url) => url.startsWith('/rest/extractedFacts/groupBy?')), 'the group-by was asked');
  } finally {
    await withGroupBy.stop();
  }
  const idsRead = await startFakeCrm();
  try {
    const data = await loadToday(contextFor(idsRead.url), NO_DEMO);
    assert.equal(data.linesToCheck, EXPECTED.linesToCheck);
    assert.equal(data.linesNote, undefined);
  } finally {
    await idsRead.stop();
  }
  const without = await startFakeCrm();
  try {
    const context = contextFor(without.url, 1);
    const data = await loadToday(context, NO_DEMO);
    // the 4 values waiting on READY documents, not the 3 lines
    assert.equal(data.linesToCheck, 4);
    assert.equal(data.linesNote, SERVER_COUNT_NOTE);
    const overview = await context.crm.overview();
    assert.equal(overview.note, SERVER_COUNT_NOTE);
    assert.ok(overview.news.endsWith(SERVER_COUNT_NOTE));
    const page = runToday({ canMessage: false, toolAnswers: [answerWith(data)] });
    await page.settle();
    assert.ok(page.page.textContent.includes(SERVER_COUNT_NOTE), 'the page says the lines were not all counted');
  } finally {
    await without.stop();
  }
});

// ---------- the count against the dashboard's own rules, past its caps ----------

let made = 0;
const nextId = (kind: 'd' | 'f'): string => {
  made += 1;
  return `${kind === 'd' ? 'dd' : 'ff'}${made.toString(16).padStart(6, '0')}-beef-4bad-8ace-facefeedbead`;
};
const readyDocument = (): Row => ({ id: nextId('d'), status: 'READY', personId: P_AVERY, companyId: null, title: 'T1 2025', pagesReadAt: null });
const value = (documentId: string, fieldName: string, extra: Row = {}): Row => ({
  id: nextId('f'), status: 'PENDING', personId: P_AVERY, extractedDocumentId: documentId, fieldName, extractedValue: '10', editedValue: null,
  pageNumber: 1, createdAt: '2026-12-01T00:00:00Z', valueYear: 2025, valueYearBasis: 'DOCUMENT', extractionState: null, holdReason: null, ...extra,
});
const plainBlank = (documentId: string, fieldName: string): Row =>
  value(documentId, fieldName, { extractedValue: null, extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' });
// The documents of a test, and what the dashboard's Check answers queue shows open for them (open-rows.ts).
type Firm = { documents: Row[]; facts: Row[] };
const firmOf = (count: number, factsOf: (documentId: string) => Row[]): Firm => {
  const documents = Array.from({ length: count }, readyDocument);
  return { documents, facts: documents.flatMap((document) => factsOf(String(document.id))) };
};
const linesOn = async (firm: Firm, options: FakeOptions = {}, deadlineMs?: number) => {
  const crm = await startFakeCrm({ groupBy: true, ...options, documents: firm.documents, facts: firm.facts });
  try {
    const started = Date.now();
    const data = await loadToday(contextFor(crm.url, undefined, deadlineMs), NO_DEMO);
    return { lines: data.linesToCheck - EXPECTED.linesToCheck, note: data.linesNote, urls: crm.urls, ms: Date.now() - started };
  } finally {
    await crm.stop();
  }
};

test('past 200 documents, the group-by reads every page: 253 documents, 253 lines', async () => {
  const counted = await linesOn(firmOf(253, (id) => [value(id, 't1.line_15000')]));
  assert.equal(counted.lines, 253);
  assert.equal(counted.note, undefined);
  assert.ok(counted.urls.filter((url) => url.startsWith('/rest/extractedFacts/groupBy?') && !url.includes('extractedDocumentId%5Bin%5D')).length >= 2, 'more than one page of groups');
});

test('plain blank lines take no room: 100 T1s, each line 15000 with its copy and 99 plain blanks, are 100 lines', async () => {
  const counted = await linesOn(firmOf(100, (id) => [
    value(id, 't1.line_15000_total_income', { pageNumber: 2 }),
    value(id, 't1.line_15000_total_income.on_p3', { pageNumber: 3 }),
    ...Array.from({ length: 99 }, (_, line) => plainBlank(id, `t1.line_${20000 + line}`)),
  ]));
  assert.equal(counted.lines, 100);
  assert.equal(counted.note, undefined);
});

test('a cut read counts none of its batch: those documents keep the values waiting, with a note', async () => {
  // 11 documents of 500 lines and their 500 copies: 11,000 row values, past the 10,000 one read takes
  const counted = await linesOn(firmOf(11, (id) => Array.from({ length: 500 }, (_, line) => [
    value(id, `t1.line_${10000 + line}`, { pageNumber: 1 }),
    value(id, `t1.line_${10000 + line}.on_p2`, { pageNumber: 2 }),
  ]).flat()));
  // the 11,000 values waiting, as Check answers shows them then, not 5,500 lines; the firm's other documents are in the
  // same batch, so Avery's T1 shows its 3 values waiting too, not its 2 lines
  assert.equal(counted.lines, 11000 + 1);
  assert.equal(counted.note, PART_COUNT_NOTE);
});

test('a document past 1,000 values is counted on its first 1,000 in the pane order', async () => {
  // 1,100 lines: the pane shows the first 1,000
  const long = await linesOn(firmOf(1, (id) => Array.from({ length: 1100 }, (_, line) => value(id, `t1.line_${10000 + line}`, { pageNumber: 1 + Math.floor(line / 100) }))));
  assert.equal(long.lines, 1000);
  assert.equal(long.note, undefined);
  // Three lines and their copies wait on page 9, after 1,000 checked values on page 1. They come first by id and by
  // when they were made, so only the pane's order (page, then when made, then id) leaves them past the first 1,000:
  // nothing open there, so the document keeps its 6 values waiting, with a note.
  const late = await linesOn(firmOf(1, (id) => [
    ...Array.from({ length: 3 }, (_, line) => [
      value(id, `t1.line_${30000 + line}`, { pageNumber: 9, createdAt: '2026-11-01T00:00:00Z' }),
      value(id, `t1.line_${30000 + line}.on_p10`, { pageNumber: 10, createdAt: '2026-11-01T00:00:00Z' }),
    ]).flat(),
    ...Array.from({ length: 1000 }, (_, line) => value(id, `t1.line_${40000 + line}`, { status: 'APPROVED', pageNumber: 1 })),
  ]));
  assert.equal(late.lines, 6);
  assert.equal(late.note, PART_COUNT_NOTE);
});

test('whether a value is there is asked of the CRM: a long document with 5 lines and 1,095 plain blanks is 5 lines', async () => {
  // past 1,000 values the pane's first 1,000 are read with no row filter, so the plain blanks come back; only the
  // second read (ids of the values that have one) tells them apart from lines to check
  const counted = await linesOn(firmOf(1, (id) => [
    ...Array.from({ length: 5 }, (_, line) => value(id, `t1.line_${10000 + line}`, { pageNumber: 1 })),
    ...Array.from({ length: 1095 }, (_, line) => plainBlank(id, `t1.line_${20000 + line}`)),
  ]));
  assert.equal(counted.lines, 5);
  assert.equal(counted.note, undefined);
});

test('one deadline for the whole count: what is not counted by then keeps the values waiting, with a note', async () => {
  const counted = await linesOn({ documents: [], facts: [] }, { slowRowReads: 2000 }, 300);
  assert.ok(counted.ms < 1500, `answered at the deadline, not after the slow reads (${counted.ms} ms)`);
  // the 4 values waiting on the READY documents above, not their 3 lines
  assert.equal(counted.lines + EXPECTED.linesToCheck, 4);
  assert.equal(counted.note, PART_COUNT_NOTE);
});

test('the model tool counts once; the page\'s first load takes that count, a later load counts again', async () => {
  const crm = await startFakeCrm({ groupBy: true });
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    const context = contextFor(crm.url);
    let counts = 0;
    const real = context.crm;
    const counting = { ...context, crm: { ...real, overview: () => { counts += 1; return real.overview(); } } } as ServerContext;
    const opened = await handlePageToolCall([TODAY_PAGE], TODAY_OPEN_TOOL, {}, counting);
    const pageToken = (opened._meta as Record<string, string>)[PAGE_TOKEN_KEY];
    const first = await handlePageToolCall([TODAY_PAGE], TODAY_LOAD_TOOL, { pageToken }, counting);
    assert.equal(counts, 1, 'one open, one count');
    assert.equal((first.structuredContent as { linesToCheck: number }).linesToCheck, EXPECTED.linesToCheck);
    await handlePageToolCall([TODAY_PAGE], TODAY_LOAD_TOOL, { pageToken }, counting);
    assert.equal(counts, 2, 'Retry or Refresh counts afresh');
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

// Opens Today with one context, then loads it with another; counts how many times each counted the firm.
const handoffRun = async (crmUrl: string, keys: { open: string; load: string }, between?: () => void) => {
  const counts = { open: 0, load: 0 };
  const counting = (apiKey: string, which: 'open' | 'load'): ServerContext => {
    const context = contextFor(crmUrl, undefined, undefined, apiKey);
    const real = context.crm;
    return { ...context, crm: { ...real, overview: () => { counts[which] += 1; return real.overview(); } } } as ServerContext;
  };
  const opened = await handlePageToolCall([TODAY_PAGE], TODAY_OPEN_TOOL, {}, counting(keys.open, 'open'));
  const pageToken = (opened._meta as Record<string, string>)[PAGE_TOKEN_KEY];
  between?.();
  const loaded = await handlePageToolCall([TODAY_PAGE], TODAY_LOAD_TOOL, { pageToken }, counting(keys.load, 'load'));
  assert.equal((loaded.structuredContent as { linesToCheck: number }).linesToCheck, EXPECTED.linesToCheck);
  return counts;
};

test('the handoff is kept per CRM and API key: a load with another key counts for itself', async () => {
  const crm = await startFakeCrm({ groupBy: true });
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    assert.deepEqual(await handoffRun(crm.url, { open: 'key-one', load: 'key-two' }), { open: 1, load: 1 }, 'another key: counted again');
    assert.deepEqual(await handoffRun(crm.url, { open: 'key-one', load: 'key-one' }), { open: 1, load: 0 }, 'the same key: handed over');
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

test('the handoff lasts 30 s: a first load after that counts again', async (t) => {
  const crm = await startFakeCrm({ groupBy: true });
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const keys = { open: 'key-three', load: 'key-three' };
    assert.deepEqual(await handoffRun(crm.url, keys, () => t.mock.timers.tick(29999)), { open: 1, load: 0 }, 'just inside 30 s: handed over');
    assert.deepEqual(await handoffRun(crm.url, keys, () => t.mock.timers.tick(30000)), { open: 1, load: 1 }, 'at 30 s: counted again');
  } finally {
    t.mock.timers.reset();
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

test('the model sees only the counts; the page tool needs the page key; text and data are masked', async () => {
  const crm = await startFakeCrm();
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    const context = contextFor(crm.url);
    const opened = await handlePageToolCall([TODAY_PAGE], TODAY_OPEN_TOOL, {}, context);
    assert.deepEqual(opened.structuredContent, { ...EXPECTED, [PAGE_TOKEN_DATA_KEY]: opened._meta?.[PAGE_TOKEN_KEY] }, 'the five counts plus the page key, nothing else');
    assert.equal(opened.content[0].text, 'Today in WealFlow: 7 documents read, 3 lines to check, 4 documents with no client match, 2 documents being read, 1 document that could not be read.');
    const asModel = await handlePageToolCall([TODAY_PAGE], TODAY_LOAD_TOOL, {}, context);
    assert.equal(asModel.isError, true, 'no page key: refused');
    const pageToken = (opened._meta as Record<string, string>)[PAGE_TOKEN_KEY];
    const loaded = await handlePageToolCall([TODAY_PAGE], TODAY_LOAD_TOOL, { pageToken }, context);
    assert.equal(loaded.isError, undefined);
    const text = JSON.stringify(loaded);
    assert.ok(!SIN_SHAPED.test(text), 'masked');
    assert.ok((loaded.structuredContent as { unmatched: string[] }).unmatched.includes('Slip ***-***-***'));
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

test('demo mode answers the made-up Chen data and never calls the CRM', async () => {
  const crm = await startFakeCrm();
  try {
    const context = contextFor(crm.url);
    context.crm = { findClients: () => assert.fail('CRM called'), documentCounts: () => assert.fail('CRM called'), overview: () => assert.fail('CRM called') };
    const data = await loadToday(context, DEMO);
    assert.deepEqual(data, await demoToday());
    data.latestRead.push('changed');
    assert.notDeepEqual((await demoToday()).latestRead, data.latestRead, 'the demo data is a copy');
    assert.equal(crm.urls.length, 0, 'no request reached the CRM');
    assert.ok(!/\d{9}/.test(JSON.stringify(TODAY_DEMO)));
  } finally {
    await crm.stop();
  }
});

test('over stdio in demo mode: the page is served, the model tool answers counts, the page tool answers the demo, no CRM call', async () => {
  const crm = await startFakeCrm();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url, WEALFLOW_STATE_DIR: join(tmpdir(), `wf-today-${process.pid}-${Date.now()}`) });
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  let buffer = '';
  let nextId = 0;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as Record<string, unknown>;
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<Record<string, unknown>> => {
    const id = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
    const tools = ((await request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.ok(tools.some((tool) => tool.name === TODAY_OPEN_TOOL));
    assert.deepEqual(tools.find((tool) => tool.name === TODAY_LOAD_TOOL)?._meta?.ui?.visibility, ['app']);
    const read = (await request('resources/read', { uri: TODAY_PAGE_URI })).result as { contents: Array<{ mimeType: string; text: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const opened = (await request('tools/call', { name: TODAY_OPEN_TOOL, arguments: {} })).result as { structuredContent: unknown; _meta: Record<string, string> };
    assert.deepEqual(opened.structuredContent, { documentsRead: 6, linesToCheck: 4, documentsUnmatched: 1, beingRead: 1, failed: 1, [PAGE_TOKEN_DATA_KEY]: opened._meta[PAGE_TOKEN_KEY] });
    const needs = (await request('tools/call', { name: 'what_needs_me', arguments: {} })).result as { content: Array<{ text: string }> };
    const overview = JSON.parse(needs.content[0].text) as { documentsReadyForCheck: number; factsWaiting: number };
    assert.deepEqual([overview.documentsReadyForCheck, overview.factsWaiting], [6, 4], 'Today and what_needs_me agree in demo mode too');
    const loaded = (await request('tools/call', { name: TODAY_LOAD_TOOL, arguments: { pageToken: opened._meta[PAGE_TOKEN_KEY] } })).result as { structuredContent: unknown };
    assert.deepEqual(loaded.structuredContent, { ...TODAY_DEMO, matchOpens: true });
    assert.equal(crm.urls.length, 0, 'demo mode never called the CRM');
  } finally {
    child.kill();
    await crm.stop();
  }
});

// ---------- the page itself, on a stand-in DOM and chat app ----------

class FakeNode {
  tagName: string;
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, () => void> = {};
  className = '';
  disabled = false;
  private ownText = '';
  constructor(tagName: string, text = '') {
    this.tagName = tagName;
    this.ownText = text;
  }
  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.ownText = String(value);
    this.children = [];
  }
  set innerHTML(_value: string) {
    throw new Error('innerHTML was used');
  }
  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeNode): void {
    this.children = this.children.filter((item) => item !== child);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, handler: () => void): void {
    this.listeners[type] = handler;
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

// keyIn: where the chat app puts the page key in the opening tool's result. 'data' = structuredContent only
// (a chat app that drops _meta); 'late' = the result comes only when the test calls deliverKey(), and the page's
// 30-second waits run in 60 ms so the wait can run out first.
type ChatOptions = { canMessage: boolean; messageAnswer?: Record<string, unknown>; toolAnswers: unknown[]; keyIn?: 'meta' | 'data' | 'late' };

const KEY_RESULT = { content: [], _meta: { [PAGE_TOKEN_KEY]: 'key-from-opener' } };

const runToday = (options: ChatOptions) => {
  const page = new FakeNode('main');
  const sent: Array<Record<string, unknown>> = [];
  const answers = [...options.toolAnswers];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        const reply = (result: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result } });
        if (message.method === 'ui/initialize') reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: options.canMessage ? { message: { text: {} } } : {}, hostContext: {} });
        if (message.method === 'ui/notifications/initialized' && options.keyIn !== 'late') {
          const params = options.keyIn === 'data' ? { content: [], structuredContent: { documentsRead: 4, [PAGE_TOKEN_DATA_KEY]: 'key-from-data' } } : KEY_RESULT;
          onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params } });
        }
        if (message.method === 'tools/call') reply(answers.length > 1 ? answers.shift() : answers[0]);
        if (message.method === 'ui/message') reply(options.messageAnswer ?? {});
      }, 0);
    },
  };
  const root = new FakeNode('html') as FakeNode & { style: { setProperty: () => void } };
  root.style = { setProperty: () => {} };
  const window: Record<string, unknown> = { parent, addEventListener: (_type: string, handler: (event: unknown) => void) => { onMessage = handler; } };
  const document = {
    getElementById: (id: string) => (id === 'page' ? page : null),
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    documentElement: root,
    body: new FakeNode('body'),
  };
  const pageTimeout = options.keyIn === 'late' ? (run: () => void, ms: number) => setTimeout(run, ms >= 30000 ? 60 : ms) : setTimeout;
  const context = vm.createContext({ window, document, setTimeout: pageTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, Date, isFinite });
  for (const script of [...TODAY_PAGE.html().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])) vm.runInContext(script, context);
  // long enough for the page's chain of answers when two test files run at once
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  const buttons = () => page.all().filter((node) => node.tagName === 'button');
  const deliverKey = (params: unknown = KEY_RESULT) => onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params } });
  return { page, sent, settle, buttons, deliverKey, window };
};

const answerWith = (data: unknown) => ({ content: [{ type: 'text', text: 'counts' }], structuredContent: data });

test('the page shows five rows with their counts, previews as text, and one button each', async () => {
  const data = { ...TODAY_DEMO, latestRead: [HTML_VALUE, 'Lin Chen T1 2025'], documentsRead: 5, beingRead: 2 };
  const { page, sent, settle, buttons } = runToday({ canMessage: true, toolAnswers: [answerWith(data)] });
  await settle();
  const text = page.textContent;
  assert.ok(text.includes('Today'));
  // the date alone: documents and lines are not added up into one number
  // (the row's count follows the sub-line with no space, so no \b after the word)
  assert.ok(!/\bitems?(?![a-z])/i.test(text), text);
  assert.ok(text.includes('5Documents read'));
  assert.ok(text.includes(`${HTML_VALUE} · Lin Chen T1 2025 · and 3 more`), 'HTML in data shows as text');
  assert.ok(text.includes('4Lines to check'));
  assert.ok(text.includes('1Document with no client matchNOA 2024'));
  assert.ok(!page.all().some((node) => ['img', 'b', 'a', 'script'].includes(node.tagName)), 'no element made from data');
  assert.ok(text.includes('1Document could not be readIt needs a next step from you.'));
  assert.ok(text.includes('2Documents being readNothing to do yet. They move up once read.'));
  assert.deepEqual(buttons().map((button) => button.textContent), ['Open documents', 'Open Check values', 'Match it', 'See why', 'See them']);
  assert.deepEqual(buttons().map((button) => button.className), ['', 'pri', '', '', '']);
  const call = sent.find((message) => message.method === 'tools/call');
  assert.equal(JSON.stringify(call?.params), JSON.stringify({ name: TODAY_LOAD_TOOL, arguments: { pageToken: 'key-from-opener' } }));
});

test('a button asks the chat to open the matching page when the chat app can take a message', async () => {
  const { page, sent, settle, buttons } = runToday({ canMessage: true, toolAnswers: [answerWith(TODAY_DEMO)] });
  await settle();
  buttons()[1].listeners.click();
  await settle();
  const message = sent.find((item) => item.method === 'ui/message');
  assert.equal(JSON.stringify(message?.params), JSON.stringify({ role: 'user', content: [{ type: 'text', text: TODAY_ASKS.check }] }));
  assert.ok(page.textContent.includes(`Sent to the chat: “${TODAY_ASKS.check}”`));
});

test('the lines button says the name of the page it opens: "Open" and the Check page\'s own title and heading', async () => {
  const checkHtml = CHECK_PAGE.html();
  const title = /<title>WealFlow · ([^<]+)<\/title>/.exec(checkHtml)?.[1];
  assert.equal(title, 'Check values');
  assert.ok(checkHtml.includes(`r.el('h1', { text: '${title}' })`), 'the page\'s heading is its title');
  const { settle, buttons } = runToday({ canMessage: true, toolAnswers: [answerWith(TODAY_DEMO)] });
  await settle();
  // the button that asks for the lines to check, and the words it sends, both name that page
  assert.equal(buttons()[1].textContent, `Open ${title}`);
  assert.equal(TODAY_ASKS.check, `Open WealFlow ${title}.`);
});

test('without message support, or when the chat app says no, a button shows the next step to type', async () => {
  // (Match asks only once this server has a Match page: matchOpens)
  const plain = runToday({ canMessage: false, toolAnswers: [answerWith({ ...TODAY_DEMO, matchOpens: true })] });
  await plain.settle();
  plain.buttons()[2].listeners.click();
  await plain.settle();
  assert.ok(!plain.sent.some((item) => item.method === 'ui/message'));
  assert.ok(plain.page.textContent.includes(`To open it, type this in the chat: “${TODAY_ASKS.match}”`));
  const refused = runToday({ canMessage: true, messageAnswer: { isError: true }, toolAnswers: [answerWith(TODAY_DEMO)] });
  await refused.settle();
  refused.buttons()[0].listeners.click();
  await refused.settle();
  assert.ok(refused.page.textContent.includes(`To open it, type this in the chat: “${TODAY_ASKS.read}”`));
});

test('#1325: until this server has a Match page, Match it shows as coming soon: disabled, with the reason, nothing to press', async () => {
  const { page, sent, settle, buttons } = runToday({ canMessage: true, toolAnswers: [answerWith({ ...TODAY_DEMO, documentsUnmatched: 1, matchOpens: false })] });
  await settle();
  const match = buttons().find((button) => button.textContent === 'Match it') as FakeNode;
  assert.equal(match.attrs.disabled, '');
  assert.equal(match.attrs['aria-describedby'], 'match-soon');
  const why = page.all().find((node) => node.attrs.id === 'match-soon') as FakeNode;
  assert.equal(why.textContent, MATCH_SOON);
  assert.equal(match.listeners.click, undefined, 'nothing to press');
  assert.ok(!/#\d/.test(page.textContent), 'no ticket number on the page');
  assert.ok(!sent.some((item) => item.method === 'ui/message'));
  // the other buttons still ask
  assert.ok(buttons().filter((button) => button !== match).every((button) => button.attrs.disabled === undefined));
});

test('loading, empty and error each show a clear line; Retry loads again', async () => {
  const loading = runToday({ canMessage: false, toolAnswers: [answerWith(TODAY_DEMO)] });
  assert.ok(loading.page.textContent.includes('Connecting to the chat app'));
  const empty = runToday({ canMessage: false, toolAnswers: [answerWith({ documentsRead: 0, linesToCheck: 0, documentsUnmatched: 0, latestRead: [], unmatched: [] })] });
  await empty.settle();
  assert.ok(empty.page.textContent.includes('Nothing needs you right now.'));
  assert.deepEqual(empty.buttons().map((button) => button.textContent), ['Refresh']);
  const failing = { isError: true, content: [{ type: 'text', text: 'Error: CRM request to /rest/extractedDocuments failed with status 503' }] };
  const broken = runToday({ canMessage: false, toolAnswers: [failing, answerWith(TODAY_DEMO)] });
  await broken.settle();
  assert.ok(broken.page.textContent.includes('Could not load today’s list (CRM request to /rest/extractedDocuments failed with status 503). Press Retry to try again.'));
  const retry = broken.buttons().find((button) => button.textContent === 'Retry');
  assert.ok(retry);
  retry.listeners.click();
  await broken.settle();
  assert.ok(broken.page.textContent.includes('Lines to check'));
  // follow-up to #1325: a page open past 30 minutes that cannot renew shows one line with one next step, and Retry
  const late = { isError: true, content: [{ type: 'text', text: EXPIRED_TEXT }], structuredContent: { [PAGE_KEY_EXPIRED]: true }, _meta: { 'wealflow/pageKey': 'expired' } };
  const expired = runToday({ canMessage: false, toolAnswers: [late] });
  await expired.settle();
  assert.ok(expired.page.textContent.includes(`Could not load today’s list: ${PAGE_EXPIRED_WORDS}.`), expired.page.textContent);
  assert.ok(!expired.page.textContent.includes('Press Retry'), 'one next step, not a second "Press Retry"');
  assert.ok(expired.buttons().some((button) => button.textContent === 'Retry'));
});

test('a count of zero shows the row with no button; odd values never show as NaN or undefined', async () => {
  const { page, settle, buttons } = runToday({ canMessage: false, toolAnswers: [answerWith({ documentsRead: 2, linesToCheck: 0, documentsUnmatched: 'x', latestRead: 'nope' })] });
  await settle();
  assert.deepEqual(buttons().map((button) => button.textContent), ['Open documents']);
  assert.ok(page.textContent.includes('Read by WealFlow.'));
  assert.ok(!/NaN|undefined|null/.test(page.textContent));
  // #1331 review: could not be read and being read show only when there is one, so "None right now." is not repeated
  assert.equal(page.all().filter((node) => node.tagName === 'li').length, 3);
  assert.ok(!/could not be read|being read/i.test(page.textContent), page.textContent);
  assert.equal(page.textContent.split('None right now.').length - 1, 2);
});

test('could not be read and being read each show on their own once there is one', async () => {
  for (const [counts, shown, hidden] of [
    [{ failed: 1, beingRead: 0 }, 'Document could not be read', 'being read'],
    [{ failed: 0, beingRead: 1 }, 'Document being read', 'could not be read'],
  ] as const) {
    const { page, settle, buttons } = runToday({ canMessage: false, toolAnswers: [answerWith({ documentsRead: 2, linesToCheck: 0, documentsUnmatched: 0, ...counts })] });
    await settle();
    assert.ok(page.textContent.includes(`1${shown}`), page.textContent);
    assert.ok(!page.textContent.includes(hidden), page.textContent);
    assert.equal(buttons().length, 2);
  }
});

test('at phone width every row\'s button sits under its text, the short "See it" too', () => {
  const html = TODAY_PAGE.html();
  assert.match(html, /@media \(max-width: 600px\) \{ \.rows > li > \.grow \{ flex-basis: calc\(100% - 52px\); \} \}/);
});

test('the Today page is sealed and its script builds the page only through the frame helper', () => {
  const html = TODAY_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? '';
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', '<script', '<a ', '<img', '<iframe']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
});

test('the page takes its key from structuredContent when the chat app drops _meta', async () => {
  const { page, sent, settle } = runToday({ canMessage: false, keyIn: 'data', toolAnswers: [answerWith(TODAY_DEMO)] });
  await settle();
  const call = sent.find((message) => message.method === 'tools/call');
  assert.equal(JSON.stringify(call?.params), JSON.stringify({ name: TODAY_LOAD_TOOL, arguments: { pageToken: 'key-from-data' } }));
  assert.ok(page.textContent.includes('Lines to check'));
});

test('a key that arrives after the page stopped waiting is kept, so Retry loads the list', async () => {
  const { page, sent, settle, buttons, deliverKey } = runToday({ canMessage: false, keyIn: 'late', toolAnswers: [answerWith(TODAY_DEMO)] });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(page.textContent.includes('The page has no key from the chat app yet'), page.textContent);
  assert.ok(!sent.some((message) => message.method === 'tools/call'), 'no call goes out without a key');
  deliverKey();
  await settle();
  const retry = buttons().find((button) => button.textContent === 'Retry');
  assert.ok(retry);
  retry.listeners.click();
  await settle();
  const call = sent.find((message) => message.method === 'tools/call');
  assert.equal(JSON.stringify(call?.params), JSON.stringify({ name: TODAY_LOAD_TOOL, arguments: { pageToken: 'key-from-opener' } }));
  assert.ok(page.textContent.includes('Lines to check'));
});

test('once the page holds a key, a key for another page never replaces it; a new key for this page does', async () => {
  const secret = Buffer.alloc(32, 7);
  const now = Date.now();
  const first = issuePageKey(secret, TODAY_PAGE_URI, now);
  const otherPage = issuePageKey(secret, 'ui://wealflow/family', now);
  const fresher = issuePageKey(secret, TODAY_PAGE_URI, now + 1000);
  const { sent, settle, deliverKey, window } = runToday({ canMessage: false, keyIn: 'late', toolAnswers: [answerWith(TODAY_DEMO)] });
  const keyOf = (result: unknown) => ({ content: [], _meta: { [PAGE_TOKEN_KEY]: result } });
  const lastKey = () => ((sent.filter((message) => message.method === 'tools/call').at(-1)?.params as { arguments: { pageToken: string } }).arguments.pageToken);
  const callLoad = () => (window.wealflow as { callTool: (name: string, args: unknown) => Promise<unknown> }).callTool(TODAY_LOAD_TOOL, {});
  await settle();
  deliverKey(keyOf(first));
  await settle();
  assert.equal(lastKey(), first, 'the page loads with its key');
  deliverKey(keyOf(otherPage));
  await callLoad();
  assert.equal(lastKey(), first, 'a key for another page is ignored');
  deliverKey(keyOf(fresher));
  await callLoad();
  assert.equal(lastKey(), fresher, 'a newer key for this page replaces it');
});
