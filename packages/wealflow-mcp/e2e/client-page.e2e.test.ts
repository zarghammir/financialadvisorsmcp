// #1307 client page. Ways this could fail:
// - the page-only open tool reaches the model, or a model call opens a client without the page key
// - the model gets values: it must see the name and a one-line summary only
// - a SIN-shaped name, city or value reaches the page: text and data pass the mask
// - a value with HTML in it runs as HTML on the page
// - wrong values: another person's value, a turned-down value, a spouse's value, a copy another page prints,
//   a wrong year column, a waiting value shown as checked, or an edited value hidden behind the reading
// - a notice's RRSP limit (stored under the next year) opens a column of its own or lands in the wrong notice
// - a held value, or one that is not an amount, shows an amount
// - "Check N lines" differs from Today and the Check answers queue: counts a line's copy or its other year as a
//   second line, counts plain blank lines or values on documents not yet read, or asks the CRM for a SIN value
// - "Show me <name>" guesses when several clients match
// - demo mode calls the CRM (it holds real client data)
// - the page asks the CRM for a field that does not exist, or for the SIN fingerprint or business number

process.env.WEALFLOW_MCP_DEMO = '';
process.env.WEALFLOW_MCP_PAGES = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import {
  PAGE_MIME_TYPE,
  PAGE_TOKEN_KEY,
  UI_EXTENSION,
  enabledPages,
  handlePageToolCall,
  isAppOnly,
  listedTools,
  modelVisibleTools,
  pageToolDefinitions,
} from '../src/pages.ts';
import { CLIENT_PAGE, CLIENT_PAGE_URI, OPEN_CLIENT_TOOL, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { crmClientSource, openClient, loadClient, summaryOf, type ClientPageData, type ClientProfile, type ClientSource } from '../src/pages-data/client.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { DEMO_PEOPLE, createDemoCrmClient } from '../src/demo/crm.ts';
import { demoOverview } from '../src/ui/demo/today.ts';
import { maskDeep } from '../src/mask.ts';
import { randomUUID } from 'node:crypto';
import type { ServerContext } from '../src/tools.ts';
import type { WealFlowConfig } from '../src/config.ts';
import { createCrmClient, SERVER_COUNT_NOTE } from '../src/crm.ts';
import { PLAIN_BLANK_REASONS } from '../../twenty-apps/wealflow-documents/src/review/plain-blank.ts';
import { TODAY_OPEN_TOOL, TODAY_PAGE } from '../src/ui/pages/today.ts';
import { isSinFact } from '../../twenty-apps/wealflow-documents/src/review/facts-pane-model.ts';

// This file's own state folder (the page key secret is made there), never the system temp folder itself.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-client-state-'));

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHOWS_PAGES = { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } };
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
const HTML_VALUE = '<img src=x onerror="alert(1)"><b>bold</b>';
const NOW = new Date('2026-12-08T20:00:00Z');

// ---- a fake CRM that answers like Twenty's REST API (same rules as e2e/stdio.e2e.test.ts) ----

type FakeRecord = Record<string, unknown>;
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const AVERY = fakeId('aaaa0001');
const RILEY = fakeId('aaaa0002');
const MASKED = fakeId('aaaa0003');
const HOLDINGS = fakeId('cccc0001');
const doc = (tag: string): string => fakeId(`dddd${tag}`);

const PEOPLE: FakeRecord[] = [
  { id: AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Toronto', dateOfBirth: '1980-01-05', sinFingerprint: 'never-asked' },
  { id: RILEY, name: { firstName: 'Riley', lastName: 'Example' }, city: 'Ottawa', dateOfBirth: null },
  { id: MASKED, name: { firstName: '123-456-789', lastName: 'Masked' }, city: '987 654 321', dateOfBirth: null },
];
const COMPANIES: FakeRecord[] = [
  { id: HOLDINGS, name: 'Example Holdings Inc', address: { addressCity: 'Toronto', addressState: 'ON' }, taxYearEnd: '2025-06-30', businessNumber: 'never-asked' },
];
const DOCUMENTS: FakeRecord[] = [
  { id: doc('0001'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-01T18:00:00Z' },
  { id: doc('0002'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2024, status: 'READY', pagesReadAt: '2025-11-03T18:00:00Z' },
  { id: doc('0003'), personId: AVERY, companyId: null, documentFamily: 'NOA', year: 2025, status: 'PROCESSING', pagesReadAt: null },
  { id: doc('0004'), personId: AVERY, companyId: null, documentFamily: 'T1', year: 2023, status: 'REJECTED', pagesReadAt: null },
  { id: doc('0005'), personId: RILEY, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: null },
  { id: doc('0006'), personId: null, companyId: HOLDINGS, documentFamily: 'T2', year: 2025, status: 'READY', pagesReadAt: null },
  { id: doc('0007'), personId: MASKED, companyId: null, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: null },
];

let factCount = 0;
const fact = (owner: { personId?: string; companyId?: string }, document: string, fieldName: string, extractedValue: string, status: string, valueYear: number | null, extra: FakeRecord = {}): FakeRecord => {
  factCount += 1;
  return {
    id: fakeId(`ffff${factCount.toString(16).padStart(4, '0')}`),
    personId: owner.personId ?? null,
    companyId: owner.companyId ?? null,
    extractedDocumentId: document,
    fieldName,
    extractedValue,
    editedValue: null,
    status,
    holdReason: null,
    valueYear,
    valueYearBasis: 'DOCUMENT',
    subject: owner.companyId === undefined ? 'HOLDER' : 'COMPANY',
    ...extra,
  };
};
const avery = { personId: AVERY };
const FACTS: FakeRecord[] = [
  fact(avery, doc('0001'), 't1.line_15000_total_income', '50000.00', 'APPROVED', 2025),
  fact(avery, doc('0001'), 't1.line_26000', '45000.00', 'EDITED', 2025, { editedValue: '45,500' }),
  fact(avery, doc('0001'), 't1.line_48500', '120.00', 'PENDING', null),
  // a copy another page prints, a turned-down value and the spouse's value never count
  fact(avery, doc('0001'), 't1.line_15000.on_schedule_1', '999.00', 'APPROVED', 2025),
  fact(avery, doc('0001'), 't1.line_23600', '1.00', 'REJECTED', 2025),
  fact(avery, doc('0001'), 't1.line_15000', '7777.00', 'APPROVED', 2025, { subject: 'SPOUSE' }),
  fact(avery, doc('0001'), 't1.line_10100', '40000.00', 'PENDING', null),
  // a line found blank whose reason only says so is no row and waits for nobody; one whose reason says more waits
  fact(avery, doc('0001'), 't1.line_23600', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' }),
  fact(avery, doc('0001'), 't1.line_12000', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form. Page 3 may show it.' }),
  fact(avery, doc('0002'), 't1.line_15000_total_income', '48000.00', 'APPROVED', 2024),
  fact(avery, doc('0002'), 't1.line_26000', '43000.00', 'APPROVED', 2024),
  // the year before, printed on the 2024 form for comparison: not 2024's value
  fact(avery, doc('0002'), 't1.line_15000_total_income', '40000.00', 'APPROVED', 2023),
  fact(avery, doc('0003'), 'noa.total_income', '50000.00', 'PENDING', null),
  fact({ personId: RILEY }, doc('0005'), 't1.line_15000', '1.00', 'APPROVED', 2025),
  fact({ personId: MASKED }, doc('0007'), 't1.line_15000', '123456789', 'APPROVED', 2025),
  fact({ companyId: HOLDINGS }, doc('0006'), 't2_schedule_50.t2_line_300', '9000.00', 'APPROVED', 2025),
  fact({ companyId: HOLDINGS }, doc('0006'), 't2_schedule_50.t2_line_360', '100.00', 'PENDING', null),
  fact({ companyId: HOLDINGS }, doc('0006'), 't2_schedule_50.t2_line_360', '200.00', 'PENDING', null),
];

const COLLECTIONS: Record<string, FakeRecord[]> = { people: PEOPLE, companies: COMPANIES, extractedDocuments: DOCUMENTS, extractedFacts: FACTS };
// Real field names per object (twenty-apps/wealflow-documents objects and fields, Twenty's standard people/companies).
const FIELD_NAMES: Record<string, string[]> = {
  people: ['id', 'name', 'city', 'dateOfBirth', 'sinFingerprint'],
  companies: ['id', 'name', 'address', 'taxYearEnd', 'businessNumber'],
  extractedDocuments: ['id', 'title', 'person', 'company', 'documentFamily', 'year', 'status', 'pagesReadAt', 'pageWords', 'pageImages'],
  extractedFacts: ['id', 'person', 'company', 'extractedDocument', 'fieldName', 'extractedValue', 'editedValue', 'status', 'holdReason', 'extractionState', 'valueYear', 'valueYearBasis', 'subject', 'pageNumber', 'createdAt'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'personId', 'companyId', 'status'],
  extractedFacts: ['id', 'personId', 'companyId', 'extractedDocumentId', 'fieldName', 'extractedValue', 'editedValue', 'status', 'extractionState', 'holdReason'],
};
const MANY_TO_ONE = new Set(['person', 'company', 'extractedDocument']);
const NEVER_ASKED = ['sinFingerprint', 'businessNumber', 'pageWords', 'pageImages'];
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class BadRequest extends Error {}
type Filter = { conjunction: 'and' | 'or' | 'not'; children: Filter[] } | { path: string; comparator: string; value: string | string[] };

const splitTopLevel = (content: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inBrackets = false;
  let inQuote = false;
  for (const character of content) {
    if (character === '"') inQuote = !inQuote;
    else if (!inQuote && character === '(') depth += 1;
    else if (!inQuote && character === ')') depth -= 1;
    else if (!inQuote && (character === '[' || character === ']')) inBrackets = !inBrackets;
    else if (!inQuote && character === ',' && depth === 0 && !inBrackets) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
};
const unquote = (value: string): string => (/^".*"$/.test(value) ? value.slice(1, -1) : value);
const parseFilter = (text: string): Filter => {
  const group = /^(and|or|not)\((.*)\)$/.exec(text);
  if (group !== null) {
    const children = splitTopLevel(group[2]).map(parseFilter);
    if (group[1] === 'not' && children.length !== 1) throw new BadRequest('not takes one condition');
    return { conjunction: group[1] as 'and' | 'or' | 'not', children };
  }
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(text);
  if (base === null) throw new BadRequest(`bad filter ${text}`);
  const [, path, comparator, raw] = base;
  if (comparator === 'in') return { path, comparator, value: splitTopLevel(raw.slice(1, -1)).map(unquote) };
  return { path, comparator, value: unquote(raw) };
};
const likeToRegex = (pattern: string, flags: string): RegExp => new RegExp(`^${pattern.replace(/[.*+?^${}()|\\[\]]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, flags);
// Postgres logic with NULL: a comparison against an empty field is unknown (null), never true, and "not unknown" stays
// unknown. Only [is]:NULL / [is]:NOT_NULL look at an empty field.
const decide = (record: FakeRecord, filter: Filter, collection: string): boolean | null => {
  if ('conjunction' in filter) {
    const results = filter.children.map((child) => decide(record, child, collection));
    if (filter.conjunction === 'not') return results[0] === null ? null : !results[0];
    if (filter.conjunction === 'and') return results.includes(false) ? false : results.includes(null) ? null : true;
    return results.includes(true) ? true : results.includes(null) ? null : false;
  }
  if (!FILTERABLE[collection].includes(filter.path)) throw new BadRequest(`unknown filter field ${filter.path}`);
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  if (filter.comparator !== 'is' && /Id$|^id$/.test(filter.path) && !values.every((value) => UUID_SHAPE.test(value))) throw new BadRequest(`${filter.path} must be a UUID`);
  let actual: unknown = record;
  for (const key of filter.path.split('.')) actual = (actual as FakeRecord | null | undefined)?.[key];
  const empty = actual === null || actual === undefined;
  if (filter.comparator === 'is') {
    if (filter.value !== 'NULL' && filter.value !== 'NOT_NULL') throw new BadRequest('is takes NULL or NOT_NULL');
    return filter.value === 'NULL' ? empty : !empty;
  }
  if (empty) return null;
  const text = typeof actual === 'string' ? actual : String(actual);
  switch (filter.comparator) {
    case 'eq': return text === filter.value;
    case 'neq': return text !== filter.value;
    case 'in': return values.includes(text);
    case 'like': return likeToRegex(String(filter.value), 's').test(text);
    case 'ilike': return likeToRegex(String(filter.value), 'is').test(text);
    default: throw new BadRequest(`unknown comparator ${filter.comparator}`);
  }
};
const matches = (record: FakeRecord, filter: Filter, collection: string): boolean => decide(record, filter, collection) === true;

// order_by=field[AscNullsLast],... as Twenty parses it (order-by-parser-utils/).
const orderBy = (text: string | null) => (left: FakeRecord, right: FakeRecord): number => {
  for (const item of (text ?? '').split(',').filter((part) => part !== '')) {
    const [, field, direction] = /^([^[]+)\[((?:Asc|Desc)Nulls(?:Last|First))\]$/.exec(item) ?? [];
    if (field === undefined) throw new BadRequest(`the fake does not know order_by ${item}`);
    const [a, b] = [left[field], right[field]];
    if (a === b) continue;
    if (a === null || a === undefined) return direction.endsWith('NullsLast') ? 1 : -1;
    if (b === null || b === undefined) return direction.endsWith('NullsLast') ? -1 : 1;
    return ((a as string | number) < (b as string | number) ? -1 : 1) * (direction.startsWith('Desc') ? -1 : 1);
  }
  return 0;
};

// sinValuesServed: every SIN fact whose value the fake ever sent back. The server must never ask for one.
type FakeCrm = { url: string; requests: string[]; sinValuesServed: string[]; close: () => Promise<void> };
const startFakeCrm = async (collections: Record<string, FakeRecord[]> = COLLECTIONS): Promise<FakeCrm> => {
  const requests: string[] = [];
  const sinValuesServed: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    requests.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    const collection = url.pathname.replace('/rest/', '');
    const records = collections[collection];
    try {
      if (records === undefined) throw new BadRequest('unknown collection');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      for (const field of fields) if (!FIELD_NAMES[collection].includes(field)) throw new BadRequest(`unknown field ${field}`);
      const rawFilter = url.searchParams.get('filter');
      const filter = rawFilter === null ? undefined : parseFilter(rawFilter);
      const found = records.filter((record) => filter === undefined || matches(record, filter, collection)).toSorted(orderBy(url.searchParams.get('order_by')));
      const after = url.searchParams.get('starting_after');
      const start = after === null ? 0 : found.findIndex((record) => record.id === after) + 1;
      // Twenty serves at most 200 records a call, whatever the limit asks.
      const limit = Math.min(Number(url.searchParams.get('limit') ?? '60'), 200);
      const slice = found.slice(start, start + limit);
      const data = slice.map((record) => {
        const picked: FakeRecord = { id: record.id };
        for (const field of fields) {
          if (MANY_TO_ONE.has(field)) picked[`${field}Id`] = record[`${field}Id`];
          else picked[field] = record[field];
        }
        const valueSent = fields.includes('extractedValue') || fields.includes('editedValue');
        if (collection === 'extractedFacts' && valueSent && isSinFact(String(record.fieldName ?? ''))) sinValuesServed.push(String(record.id));
        return picked;
      });
      response.end(JSON.stringify({
        data: { [collection]: data },
        totalCount: found.length,
        pageInfo: { hasNextPage: start + limit < found.length, endCursor: slice.length > 0 ? slice[slice.length - 1].id : null },
      }));
    } catch (error) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: (error as Error).message }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests, sinValuesServed, close: () => new Promise((resolve) => server.close(() => resolve())) };
};

// The CRM reads that asked for a fact value but are not the page's read of its key values (by field name).
const countsAskingValues = (crm: FakeCrm): string[] => crm.requests
  .map((url) => decodeURIComponent(url))
  .filter((url) => url.startsWith('/rest/extractedFacts') && /fields=[^&]*Value/.test(url) && !/fieldName\[(in|like)\]/.test(url));

const configFor = (apiUrl: string): WealFlowConfig => ({
  apiUrl,
  apiKey: undefined,
  modelProvider: 'claude-local',
  claudeAdapterPort: 0,
  modelBaseUrl: '',
  modelApiKey: undefined,
  modelName: undefined,
  stateDir: STATE_DIR,
  demo: false,
});
const contextFor = (apiUrl: string): ServerContext => ({ config: configFor(apiUrl) } as ServerContext);

const rowOf = (client: ClientProfile, title: string, code: string) => {
  const section = client.sections.find((item) => item.title === title);
  return section?.rows.find((row) => row.code === code);
};

// ---- tool listing ----

const ON = { WEALFLOW_MCP_DEMO: '1' };

test('the client page is off unless WEALFLOW_MCP_PAGES or WEALFLOW_MCP_DEMO is 1', () => {
  assert.ok(!enabledPages({}).includes(CLIENT_PAGE));
  assert.ok(!enabledPages({ WEALFLOW_MCP_PAGE_TEST: '1' }).includes(CLIENT_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(CLIENT_PAGE));
  assert.ok(enabledPages(ON).includes(CLIENT_PAGE));
});

test('the model gets the show tool; the open tool is page only and needs the page key', () => {
  const tools = pageToolDefinitions(enabledPages(ON));
  const forModel = modelVisibleTools(tools).map((tool) => tool.name);
  assert.ok(forModel.includes(SHOW_CLIENT_TOOL));
  assert.ok(!forModel.includes(OPEN_CLIENT_TOOL));
  const open = tools.find((tool) => tool.name === OPEN_CLIENT_TOOL);
  assert.ok(open !== undefined && isAppOnly(open));
  assert.deepEqual(open._meta.ui.visibility, ['app']);
  assert.ok(open.inputSchema.required?.includes('pageToken'));
  assert.equal(tools.find((tool) => tool.name === SHOW_CLIENT_TOOL)?._meta.ui.resourceUri, CLIENT_PAGE_URI);
  assert.ok(!listedTools(tools, false).some((tool) => tool.name === OPEN_CLIENT_TOOL));
});

// ---- real data through the fake CRM ----

test('with the fake CRM, the client page shows the right stored values, two years side by side', async () => {
  const crm = await startFakeCrm();
  try {
    const source = crmClientSource(configFor(crm.url));
    const opened = await openClient(source, 'Avery Example', NOW) as Extract<ClientPageData, { view: 'client' }>;
    assert.equal(opened.view, 'client');
    const client = opened.client;
    assert.equal(client.name, 'Avery Example');
    assert.deepEqual(client.details, ['Person', 'Born January 5, 1980', 'Toronto']);
    // the lines to check, as Check answers lists them: 48500, 10100 and the blank 12000 whose reason asks a check.
    // Not the plain blank line, and not the notice still being read.
    assert.equal(client.waiting, 3);
    // newest year first; the turned-down document is left out
    assert.deepEqual(client.documents, [
      { label: 'T1 2025', note: 'read Dec 1' },
      { label: 'NOA 2025', note: 'being read' },
      { label: 'T1 2024', note: 'read Nov 3, 2025' },
    ]);
    const t1 = client.sections.find((section) => section.title === 'T1 return');
    assert.deepEqual(t1?.years, ['2025', '2024']);
    assert.deepEqual(t1?.rows.map((row) => row.code), ['15000', '26000', '48500']);
    // not 999 (a copy), not 7777 (spouse), not 1.00 (Riley's), and not 40,000 (2023's, printed on the 2024 form)
    assert.deepEqual(rowOf(client, 'T1 return', '15000')?.cells, [{ text: '$50,000', state: 'checked' }, { text: '$48,000', state: 'checked' }]);
    // the advisor's edit is the stored value
    assert.deepEqual(rowOf(client, 'T1 return', '26000')?.cells, [{ text: '$45,500', state: 'checked' }, { text: '$43,000', state: 'checked' }]);
    // waiting for a check, placed in its document's year
    assert.deepEqual(rowOf(client, 'T1 return', '48500')?.cells, [{ text: '$120', state: 'waiting' }, { text: '', state: 'none' }]);
    assert.equal(rowOf(client, 'T1 return', '23600'), undefined);
    assert.deepEqual(rowOf(client, 'Notice of assessment', '15000')?.cells, [{ text: '$50,000', state: 'waiting' }]);

    const company = await openClient(source, 'holdings', NOW) as Extract<ClientPageData, { view: 'client' }>;
    assert.equal(company.client.kind, 'company');
    assert.deepEqual(company.client.details, ['Company', 'Tax year ends June 30', 'Toronto, ON']);
    assert.deepEqual(rowOf(company.client, 'T2 return', '300')?.cells, [{ text: '$9,000', state: 'checked' }]);
    assert.deepEqual(rowOf(company.client, 'T2 return', '360')?.cells, [{ text: 'Two readings differ', state: 'differs' }]);

    const byId = await loadClient(source, 'person', AVERY, NOW);
    assert.equal(byId?.name, 'Avery Example');
    assert.equal(await loadClient(source, 'company', AVERY, NOW), undefined);
    for (const url of crm.requests) for (const field of NEVER_ASKED) assert.ok(!url.includes(field), `never asks for ${field}`);
  } finally {
    await crm.close();
  }
});

test('several matches are listed to pick from, never guessed; an id opens the client', async () => {
  const crm = await startFakeCrm();
  try {
    const source = crmClientSource(configFor(crm.url));
    const picked = await openClient(source, 'Example', NOW);
    assert.equal(picked.view, 'pick');
    assert.deepEqual((picked as Extract<ClientPageData, { view: 'pick' }>).matches.map((match) => [match.name, match.kind, match.note]), [
      ['Avery Example', 'person', 'Person · Toronto'],
      ['Riley Example', 'person', 'Person · Ottawa'],
      ['Example Holdings Inc', 'company', 'Company · Toronto, ON'],
    ]);
    const byId = await openClient(source, HOLDINGS.toUpperCase(), NOW);
    assert.equal(byId.view === 'client' && byId.client.name, 'Example Holdings Inc');
    assert.equal((await openClient(source, 'Nobody Here', NOW)).view, 'none');
    assert.equal((await openClient(source, '%"_', NOW)).view, 'none');
  } finally {
    await crm.close();
  }
});

test('the model sees the name and one line; text and data are masked; a model call cannot use the open tool', async () => {
  const crm = await startFakeCrm();
  try {
    const context = contextFor(crm.url);
    const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Avery' }, context);
    assert.equal(shown.content[0].text, 'Avery Example (person): 3 documents, 3 lines to check. The details are on the page.');
    assert.ok(!/\$|50,000|50000/.test(shown.content[0].text), 'no value in the text');
    const token = shown._meta?.[PAGE_TOKEN_KEY];
    assert.equal(typeof token, 'string');

    const masked = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Masked' }, context);
    assert.ok(!SIN_SHAPED.test(JSON.stringify(masked)), 'no SIN-shaped run in text or data');
    assert.ok(JSON.stringify(masked.structuredContent).includes('***-***-***'));
    assert.ok(masked.content[0].text.startsWith('***-***-*** Masked'));
    const maskedClient = (masked.structuredContent as { client: ClientProfile }).client;
    assert.deepEqual(rowOf(maskedClient, 'T1 return', '15000')?.cells, [{ text: 'Hidden: looks like a SIN', state: 'hidden' }]);

    const refused = await handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: AVERY, kind: 'person' }, context);
    assert.equal(refused.isError, true);
    const opened = await handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: AVERY, kind: 'person', pageToken: token }, context);
    assert.equal((opened.structuredContent as { client: ClientProfile }).client.name, 'Avery Example');
    await assert.rejects(handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: AVERY, kind: 'robot', pageToken: token }, context));
  } finally {
    await crm.close();
  }
});

test('a CRM that is down gives a plain answer the page can retry, with its page key', async () => {
  const crm = await startFakeCrm();
  await crm.close();
  const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Avery' }, contextFor(crm.url));
  assert.ok(shown.content[0].text.startsWith('Could not reach WealFlow'));
  assert.equal((shown.structuredContent as { view: string }).view, 'error');
  assert.equal(typeof shown._meta?.[PAGE_TOKEN_KEY], 'string');
});

// ---- demo mode ----

test('demo mode shows the made-up Chen family and never calls the CRM', async () => {
  const crm = await startFakeCrm();
  process.env.WEALFLOW_MCP_DEMO = '1';
  try {
    const context = contextFor(crm.url);
    const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Chen' }, context);
    assert.equal(shown.content[0].text, 'Wei Chen (person): 3 documents, 1 line to check. The details are on the page.');
    const client = (shown.structuredContent as { client: ClientProfile }).client;
    assert.deepEqual(rowOf(client, 'T1 return', '26000')?.cells, [{ text: '$79,640', state: 'waiting' }, { text: '$75,300', state: 'checked' }]);
    const pick = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Chen' }, context);
    assert.equal((pick.structuredContent as { matches: unknown[] }).matches.length, 5);
    const token = pick._meta?.[PAGE_TOKEN_KEY];
    const company = await handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: DEMO_IDS.holdings, kind: 'company', pageToken: token }, context);
    assert.equal((company.structuredContent as { client: ClientProfile }).client.name, 'Chen Holdings Ltd');
    assert.ok(!/\d{9}/.test(JSON.stringify([shown, pick, company])), 'no long digit run in demo data');
    assert.deepEqual(crm.requests, [], 'demo mode made no CRM request');
  } finally {
    process.env.WEALFLOW_MCP_DEMO = '';
    await crm.close();
  }
});

test('over stdio in demo mode, the page and both tools work and the CRM is never called', async () => {
  const crm = await startFakeCrm();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  env.WEALFLOW_STATE_DIR = join(tmpdir(), `wf-mcp-client-${process.pid}-${Date.now()}`);
  env.WEALFLOW_API_URL = crm.url;
  env.WEALFLOW_MCP_DEMO = '1';
  const child: ChildProcess = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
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
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: SHOWS_PAGES, clientInfo: { name: 'test', version: '0' } });
    const tools = ((await request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.deepEqual(tools.find((tool) => tool.name === OPEN_CLIENT_TOOL)?._meta?.ui?.visibility, ['app']);
    const resources = ((await request('resources/list')).result as { resources: Array<{ uri: string }> }).resources;
    assert.ok(resources.some((resource) => resource.uri === CLIENT_PAGE_URI));
    const read = (await request('resources/read', { uri: CLIENT_PAGE_URI })).result as { contents: Array<{ mimeType: string; text: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const shown = (await request('tools/call', { name: SHOW_CLIENT_TOOL, arguments: { client: 'Wei' } })).result as { content: Array<{ text: string }>; _meta: Record<string, string> };
    assert.ok(shown.content[0].text.startsWith('Wei Chen (person)'));
    const opened = (await request('tools/call', { name: OPEN_CLIENT_TOOL, arguments: { clientId: DEMO_IDS.lin, kind: 'person', pageToken: shown._meta[PAGE_TOKEN_KEY] } })).result as { content: Array<{ text: string }> };
    assert.ok(opened.content[0].text.startsWith('Lin Chen (person)'));
    assert.deepEqual(crm.requests, []);
  } finally {
    child.kill();
    await crm.close();
  }
});

// ---- the page itself, in a stand-in browser and chat app ----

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

const scriptsOf = (html: string): string[] => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

// Runs the page against a fake DOM and a fake chat app: it answers ui/initialize, ui/message and tools/call,
// then sends the opening tool's result (with its page key) the way a chat app does.
const runClientPage = (opened: unknown, toolAnswer: unknown) => {
  const page = new FakeNode('main');
  const sent: Array<Record<string, unknown>> = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        if (message.method === 'ui/initialize') {
          onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: {}, hostContext: {} } } });
          setTimeout(() => onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: opened } }), 0);
        }
        if (message.method === 'ui/message') onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result: {} } });
        if (message.method === 'tools/call') onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result: toolAnswer } });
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
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, isFinite });
  for (const script of scriptsOf(CLIENT_PAGE.html())) vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const buttons = () => page.all().filter((node) => node.tagName === 'button');
  return { page, sent, settle, buttons };
};

const TOKEN_META = { [PAGE_TOKEN_KEY]: 'abcdefghijklmnopqrstuvwxyzABCDEF' };

// ---- review fixes on #1312 ----

// Only the shaping is under test here: the records come straight from memory, in the CRM's shape.
const memorySource = (documents: FakeRecord[], facts: FakeRecord[]): ClientSource => ({
  findPeople: async () => [],
  findCompanies: async () => [],
  person: async (id) => (id === AVERY ? PEOPLE[0] : undefined),
  company: async () => undefined,
  documents: async () => documents,
  facts: async () => facts,
  waitingCount: async () => ({ lines: 0 }),
});

test('two notices: columns are the notices\' years, and each RRSP limit sits in its own notice\'s column, for the next year', async () => {
  const notice2024 = doc('0101');
  const notice2023 = doc('0102');
  const documents = [
    { id: notice2024, personId: AVERY, documentFamily: 'NOA', year: 2024, status: 'READY', pagesReadAt: null },
    { id: notice2023, personId: AVERY, documentFamily: 'NOA', year: 2023, status: 'READY', pagesReadAt: null },
  ];
  const facts = [
    fact(avery, notice2024, 'noa.total_income', '60000.00', 'APPROVED', 2024),
    fact(avery, notice2023, 'noa.total_income', '55000.00', 'APPROVED', 2023),
    // the RRSP limit is stored under the year after its notice (fact-year.ts NEXT_YEAR_FIELDS)
    fact(avery, notice2024, 'noa.rrsp_deduction_limit', '16000.00', 'APPROVED', 2025, { valueYearBasis: 'NEXT_YEAR' }),
    fact(avery, notice2023, 'noa.rrsp_deduction_limit', '15000.00', 'APPROVED', 2024, { valueYearBasis: 'NEXT_YEAR' }),
  ];
  const client = await loadClient(memorySource(documents, facts), 'person', AVERY, NOW);
  assert.ok(client !== undefined);
  const noa = client.sections.find((section) => section.title === 'Notice of assessment');
  assert.deepEqual(noa?.years, ['2024', '2023'], 'no 2025 column for the limit alone, and 2023 is kept');
  assert.deepEqual(rowOf(client, 'Notice of assessment', '15000')?.cells, [{ text: '$60,000', state: 'checked' }, { text: '$55,000', state: 'checked' }]);
  const rrsp = noa?.rows.find((row) => row.name === 'RRSP deduction limit');
  assert.deepEqual(rrsp?.cells, [
    { text: '$16,000', state: 'checked', note: 'for 2025' },
    { text: '$15,000', state: 'checked', note: 'for 2024' },
  ]);
});

test('a held value and a value that is not an amount show Held, with no amount', async () => {
  const t1 = doc('0201');
  const documents = [{ id: t1, personId: AVERY, documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: null }];
  const facts = [
    // waiting, with a hold reason: held, its amount not shown
    fact(avery, t1, 't1.line_15000', '5432.00', 'PENDING', 2025, { holdReason: 'Two pages print different amounts.' }),
    // checked, but not an amount
    fact(avery, t1, 't1.line_23600', 'See statement', 'APPROVED', 2025),
    // waiting, not an amount
    fact(avery, t1, 't1.line_26000', 'Nil', 'PENDING', 2025),
    // found blank, with a reason that asks a check: held
    fact(avery, t1, 't1.line_43500', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form. Page 3 may show it.' }),
    // found blank, and the reason only says so: no row
    fact(avery, t1, 't1.line_48400', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' }),
    // a checked amount settles the cell over a held reading
    fact(avery, t1, 't1.line_48500', '250.00', 'APPROVED', 2025),
    fact(avery, t1, 't1.line_48500', '9876.00', 'PENDING', 2025, { holdReason: 'Unclear print.' }),
  ];
  const client = await loadClient(memorySource(documents, facts), 'person', AVERY, NOW);
  assert.ok(client !== undefined);
  const held = [{ text: 'Held', state: 'held' }];
  assert.deepEqual(rowOf(client, 'T1 return', '15000')?.cells, held);
  assert.deepEqual(rowOf(client, 'T1 return', '23600')?.cells, held);
  assert.deepEqual(rowOf(client, 'T1 return', '26000')?.cells, held);
  assert.deepEqual(rowOf(client, 'T1 return', '43500')?.cells, held);
  assert.equal(rowOf(client, 'T1 return', '48400'), undefined);
  // every sentence the app's list (review/plain-blank.ts) has for a plain blank, alone or two together: no row
  for (const reason of PLAIN_BLANK_REASONS) {
    const blank = fact(avery, t1, 't1.line_48400', '', 'PENDING', 2025, { extractionState: 'blank', holdReason: reason });
    const only = await loadClient(memorySource(documents, [blank]), 'person', AVERY, NOW);
    assert.equal(only === undefined ? 'no client' : rowOf(only, 'T1 return', '48400'), undefined, reason);
  }
  assert.deepEqual(rowOf(client, 'T1 return', '48500')?.cells, [{ text: '$250', state: 'checked' }]);
  const data = JSON.stringify(client);
  for (const hidden of ['5,432', '5432', 'See statement', 'Nil', '9,876', '9876']) assert.ok(!data.includes(hidden), `${hidden} is not shown`);
});

test('"Check N lines" counts the lines Check answers lists: no plain blank, no document still being read', async () => {
  const crm = await startFakeCrm();
  try {
    const source = crmClientSource(configFor(crm.url));
    assert.deepEqual(await source.waitingCount('person', AVERY), { lines: 3 });
    // two readings of line 360 for the same year are two rows on Check answers too (open-rows.ts openRowCount)
    assert.deepEqual(await source.waitingCount('company', HOLDINGS), { lines: 2 });
    assert.deepEqual(await source.waitingCount('person', RILEY), { lines: 0 });
    assert.deepEqual(countsAskingValues(crm), [], 'the count never asks for a fact value');
  } finally {
    await crm.close();
  }
});

// The coordinator's two cases (#1311): a line and its Schedule 1 copy, and a line with the year before printed beside
// it. Each is one line on Check answers, so one on the client page and one on Today. A SIN line waits too: it counts
// as a line, and its value is never sent.
const CASE_PERSON = fakeId('eeee0001');
const CASE_COMPANY = fakeId('eeee0002');
const caseCrm = (facts: FakeRecord[]): Record<string, FakeRecord[]> => ({
  people: [{ id: CASE_PERSON, name: { firstName: 'Casey', lastName: 'Example' }, city: 'Halifax', dateOfBirth: null }],
  companies: [{ id: CASE_COMPANY, name: 'Casey Holdings Inc', address: null, taxYearEnd: null }],
  extractedDocuments: [
    { id: doc('e001'), personId: CASE_PERSON, companyId: null, title: 'T1 2025', documentFamily: 'T1', year: 2025, status: 'READY', pagesReadAt: '2026-12-07T18:00:00Z' },
    { id: doc('e002'), personId: null, companyId: CASE_COMPANY, title: 'T2 2025', documentFamily: 'T2', year: 2025, status: 'READY', pagesReadAt: '2026-12-07T18:00:00Z' },
  ],
  extractedFacts: facts,
});
const casey = { personId: CASE_PERSON };
const caseyCompany = { companyId: CASE_COMPANY };
const CASES: Array<{ name: string; facts: FakeRecord[]; person: number; company: number }> = [
  {
    name: 'line 15000 on page 2 and its Schedule 1 copy on page 12',
    facts: [
      fact(casey, doc('e001'), 't1.line_15000_total_income', '50000.00', 'PENDING', 2025, { pageNumber: 2 }),
      fact(casey, doc('e001'), 't1.line_15000_total_income.on_schedule_1', '50000.00', 'PENDING', 2025, { pageNumber: 12 }),
    ],
    person: 1,
    company: 0,
  },
  {
    name: 'a 2025 value and the 2024 value printed beside it',
    facts: [
      fact(casey, doc('e001'), 't1.line_10100', '40000.00', 'PENDING', 2025, { pageNumber: 1 }),
      fact(casey, doc('e001'), 't1.line_10100', '38000.00', 'PENDING', 2024, { pageNumber: 1 }),
      fact(caseyCompany, doc('e002'), 't2_schedule_100.t2_line_105', '9000.00', 'PENDING', 2025, { pageNumber: 3 }),
      fact(caseyCompany, doc('e002'), 't2_schedule_100.t2_line_105', '8000.00', 'PENDING', 2024, { pageNumber: 3 }),
    ],
    person: 1,
    company: 1,
  },
  {
    name: 'a waiting SIN line with its copy, and a SIN line found blank',
    facts: [
      fact(casey, doc('e001'), 't1.sin', ['123', '456', '789'].join(' '), 'PENDING', 2025, { pageNumber: 1 }),
      fact(casey, doc('e001'), 't1.sin.on_p2', ['123', '456', '789'].join(' '), 'PENDING', 2025, { pageNumber: 2 }),
      fact(casey, doc('e001'), 'social_insurance_number', '', 'PENDING', 2025, { pageNumber: 1, extractionState: 'blank', holdReason: 'This field is blank on the uploaded form.' }),
    ],
    person: 1,
    company: 0,
  },
];

for (const item of CASES) {
  test(`the client page and Today show the same lines to check: ${item.name}`, async () => {
    const crm = await startFakeCrm(caseCrm(item.facts));
    try {
      const config = configFor(crm.url);
      const person = await loadClient(crmClientSource(config), 'person', CASE_PERSON, NOW);
      const company = await loadClient(crmClientSource(config), 'company', CASE_COMPANY, NOW);
      const today = await handlePageToolCall([TODAY_PAGE], TODAY_OPEN_TOOL, {}, { config, crm: createCrmClient(config) } as unknown as ServerContext);
      const todayLines = (today.structuredContent as { linesToCheck: number }).linesToCheck;
      assert.equal(person?.waiting, item.person, 'the person\'s lines, as Check answers lists them');
      assert.equal(company?.waiting, item.company, 'the company\'s lines');
      assert.equal(todayLines, item.person + item.company, 'Today: the same lines, firm-wide');
      const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: CASE_PERSON }, contextFor(crm.url));
      assert.ok(shown.content[0].text.includes(`${item.person} line${item.person === 1 ? '' : 's'} to check`), shown.content[0].text);
      assert.deepEqual(crm.sinValuesServed, [], 'no SIN value was sent to the server');
      assert.deepEqual(countsAskingValues(crm), [], 'the count never asks for a fact value');
    } finally {
      await crm.close();
    }
  });
}


test('past the old 5,000 cap the client page still counts: a T1 with 5,001 lines waiting shows the pane\'s first 1,000', async () => {
  const many = Array.from({ length: 5001 }, (_, line) => fact(casey, doc('e001'), `t1.line_${10000 + line}`, '1.00', 'PENDING', 2025, { pageNumber: 1 + Math.floor(line / 100) }));
  const crm = await startFakeCrm(caseCrm(many));
  try {
    const client = await loadClient(crmClientSource(configFor(crm.url)), 'person', CASE_PERSON, NOW);
    assert.equal(client?.waiting, 1000);
    assert.equal(client?.waitingNote, undefined);
  } finally {
    await crm.close();
  }
});

test('when the lines can\'t be counted in time, the client page shows the values waiting with a note, never an error', async () => {
  const crm = await startFakeCrm(caseCrm(CASES[0].facts));
  try {
    const source = crmClientSource(configFor(crm.url), { deadlineMs: 0 });
    const opened = await openClient(source, CASE_PERSON, NOW) as Extract<ClientPageData, { view: 'client' }>;
    assert.equal(opened.view, 'client');
    // the line and its copy: 2 values waiting
    assert.equal(opened.client.waiting, 2);
    assert.equal(opened.client.waitingNote, SERVER_COUNT_NOTE);
    assert.ok(summaryOf(opened).includes(`2 lines to check. ${SERVER_COUNT_NOTE}`), summaryOf(opened));
    const { page, settle } = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: opened, _meta: TOKEN_META }, {});
    await settle();
    assert.ok(page.textContent.includes(SERVER_COUNT_NOTE), 'the page says so');
  } finally {
    await crm.close();
  }
});

test('demo mode: each client\'s lines to check match find_client, and they add up to Today\'s', async () => {
  const people = (await Promise.all(DEMO_PEOPLE.map((person) => DEMO_CLIENT_SOURCE.waitingCount('person', person.id)))).map((waiting) => waiting.lines);
  const found = (await createDemoCrmClient().findClients('Chen')).clients;
  assert.deepEqual(people, DEMO_PEOPLE.map((person) => found.find((client) => client.id === person.id)?.factsWaiting));
  const company = (await DEMO_CLIENT_SOURCE.waitingCount('company', DEMO_IDS.holdings)).lines;
  assert.equal(found.find((client) => client.id === DEMO_IDS.holdings)?.factsWaiting, company);
  assert.equal(people.reduce((sum, count) => sum + count, 0) + company, (await demoOverview()).factsWaiting);
});

test('the mask never changes a client id on the page, in a profile or in a pick list', () => {
  // At cc2c97783 about 2% of random ids lost digits to the SIN mask; the base's UUID exemption (1a45cff4e) ended that.
  let changed = 0;
  for (let round = 0; round < 2000; round += 1) {
    const matches = Array.from({ length: 10 }, () => ({ id: randomUUID(), kind: 'person', name: 'Avery Example', note: 'Person · Toronto' }));
    const pick = maskDeep({ view: 'pick', matches }) as { matches: Array<{ id: string }> };
    changed += pick.matches.filter((match, index) => match.id !== matches[index].id).length;
    const id = randomUUID();
    const profile = maskDeep({ view: 'client', client: { id, kind: 'person', name: 'Avery Example' } }) as { client: { id: string } };
    if (profile.client.id !== id) changed += 1;
  }
  assert.equal(changed, 0, 'of 22,000 random ids');
});

test('the page script builds only through the render helper and has no way to load or link anything', () => {
  const html = CLIENT_PAGE.html();
  const script = scriptsOf(html)[2];
  assert.ok(!/createElement|setAttribute|innerHTML|\.href\s*=|\.src\s*=|location|<script|<a |<img|<iframe/.test(script));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
});

test('HTML in data renders as text, a waiting value is marked, and the buttons ask in the chat', async () => {
  const client: ClientProfile = {
    id: AVERY,
    kind: 'person',
    name: HTML_VALUE,
    details: ['Person', HTML_VALUE],
    waiting: 2,
    documents: [{ label: 'T1 2025', note: HTML_VALUE }],
    sections: [{ title: 'T1 return', years: ['2025', '2024'], rows: [
      { code: '15000', name: 'Total income', cells: [{ text: '$50,000', state: 'checked' }, { text: '', state: 'none' }] },
      { code: '26000', name: HTML_VALUE, cells: [{ text: '$45,000', state: 'waiting' }, { text: 'Two readings differ', state: 'differs' }] },
      { code: '43500', name: 'Total payable', cells: [{ text: 'Held', state: 'held' }, { text: '', state: 'none' }] },
      { code: '', name: 'RRSP deduction limit', cells: [{ text: '$16,000', state: 'checked', note: 'for 2026' }, { text: '', state: 'none' }] },
    ] }],
  };
  const { page, sent, settle, buttons } = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'client', client }, _meta: TOKEN_META }, {});
  await settle();
  const text = page.textContent;
  assert.ok(text.includes(HTML_VALUE), 'HTML shows as text');
  assert.ok(!page.all().some((node) => node.tagName === 'img' || node.tagName === 'b' && node.textContent === 'bold'), 'no element made from data');
  assert.ok(text.includes('Key values · T1 return') && text.includes('$50,000') && text.includes('Waiting for check') && text.includes('Two readings differ'));
  assert.ok(text.includes('Held') && text.includes('$16,000') && text.includes('for 2026'), 'a held mark, and the year a next-year value is for');
  assert.deepEqual(buttons().map((button) => button.textContent), ['Family', 'Edit details', 'Check 2 lines']);
  assert.equal(buttons().filter((button) => button.className === 'pri').length, 1);
  buttons()[2].listeners.click();
  await settle();
  const asked = sent.find((message) => message.method === 'ui/message');
  assert.ok(asked !== undefined);
  assert.ok(text.length > 0 && page.textContent.includes('Asked in the chat:'));
});

test('a pick list opens the chosen client through the page-only tool, with the page key', async () => {
  const opened = { content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'pick', matches: [
    { id: AVERY, kind: 'person', name: 'Avery Example', note: 'Person · Toronto' },
    { id: HOLDINGS, kind: 'company', name: 'Example Holdings Inc', note: 'Company' },
  ] }, _meta: TOKEN_META };
  const client: ClientProfile = { id: HOLDINGS, kind: 'company', name: 'Example Holdings Inc', details: ['Company'], waiting: 0, documents: [], sections: [] };
  const { page, sent, settle, buttons } = runClientPage(opened, { content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'client', client } });
  await settle();
  assert.ok(page.textContent.includes('Pick a client'));
  buttons()[1].listeners.click();
  await settle();
  const call = sent.find((message) => message.method === 'tools/call');
  assert.deepEqual(JSON.parse(JSON.stringify(call?.params)), { name: OPEN_CLIENT_TOOL, arguments: { clientId: HOLDINGS, kind: 'company', pageToken: TOKEN_META[PAGE_TOKEN_KEY] } });
  assert.ok(page.textContent.includes('Example Holdings Inc'));
  assert.ok(page.textContent.includes('No documents yet.') && page.textContent.includes('No T2 values read yet.'));
  // #1323: a company's Family button leads to its owners' family.
  assert.deepEqual(buttons().map((button) => button.textContent), ['Owners’ family', 'Edit details']);
});

test('#1334: the pick page shows the server\'s line over the list, so a cut list is never counted', async () => {
  const matches = [
    { id: AVERY, kind: 'person', name: 'Avery Example', note: 'Person · Toronto' },
    { id: HOLDINGS, kind: 'company', name: 'Example Holdings Inc', note: 'Company' },
  ];
  const cutLine = 'More clients match than are listed here. Open the one you meant, or ask again with more of the name.';
  const cut = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'pick', matches, more: true, count: cutLine }, _meta: TOKEN_META }, {});
  await cut.settle();
  assert.ok(cut.page.textContent.includes(cutLine));
  assert.ok(!/\d+ clients? match/.test(cut.page.textContent), 'no count of a cut list');
  const whole = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'pick', matches, more: false, count: '2 clients match that name. Open the one you meant.' }, _meta: TOKEN_META }, {});
  await whole.settle();
  assert.ok(whole.page.textContent.includes('2 clients match that name. Open the one you meant.'));
});

test('#1332 review: a partial single match is asked about, with its one row to open', async () => {
  const opened = { content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'pick', message: 'Did you mean Avery Example? Only part of that name matches, so nothing was opened. Ask the advisor.', matches: [
    { id: AVERY, kind: 'person', name: 'Avery Example', note: 'Person · Toronto' },
  ] }, _meta: TOKEN_META };
  const { page, settle, buttons } = runClientPage(opened, {});
  await settle();
  assert.ok(page.textContent.includes('Did you mean?'));
  assert.ok(page.textContent.includes('Only part of that name matches. Open it if it is the one you meant.'));
  assert.ok(!page.textContent.includes('Pick a client'));
  assert.deepEqual(buttons().map((button) => button.textContent), ['Open']);
});

test('no match and a CRM error show their own states', async () => {
  const none = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'none', message: 'No client matches that name.' }, _meta: TOKEN_META }, {});
  await none.settle();
  assert.ok(none.page.textContent.includes('No client matches that name.'));
  const down = runClientPage({ content: [{ type: 'text', text: 'x' }], structuredContent: { view: 'error', message: 'Could not reach WealFlow' }, _meta: TOKEN_META }, {});
  await down.settle();
  assert.ok(down.page.textContent.includes('Could not reach WealFlow'));
  assert.deepEqual(down.buttons().map((button) => button.textContent), ['Retry']);
});
