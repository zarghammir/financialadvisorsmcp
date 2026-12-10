// Ways this test could fail:
// - bad JSON line: the server must answer -32700 and stay alive
// - unknown method: must answer -32601
// - tool throws: tools/call must answer with isError true, server stays alive
// - CRM down: find_client must return a tool error and the server stays alive
// - SIN in a result: every tool result must mask SIN-shaped runs
// - state file perms: onboarding.json must be mode 0600, state dir 0700
// - answer not allowed for step: onboarding_answer must refuse, step must not advance
// - multi-select with unknown id: choose_features/choose_documents must refuse unknown ids

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { openRowCount, rowFactOf } from '../../twenty-apps/wealflow-documents/src/review/open-rows.ts';
import { SIN_NOT_SEARCHED } from '../src/pages-data/client.ts';

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

type ToolCallResult = { content: Array<{ type: string; text: string }> } | { isError: boolean; content: Array<{ type: string; text: string }> };

type ToolCallOutcome = {
  payload: Record<string, unknown>;
  rawText: string;
  isError: boolean;
};

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

const EXPECTED_TOOL_NAMES = [
  'onboarding_start',
  'onboarding_status',
  'onboarding_answer',
  'onboarding_reset',
  'doctor',
  'list_features',
  'guidelines',
  'find_client',
  'document_status',
  'what_needs_me',
  'client_values',
  'client_documents',
  'list_documents',
  'list_clients',
  'link_family_member',
  'upload_help',
  'reject_value',
  'client_notes',
  'add_client_note',
];

class ServerHandle {
  child: ChildProcess;
  private buffer = '';
  private pending = new Map<number, (message: JsonRpcMessage) => void>();
  private queue: JsonRpcMessage[] = [];
  private resolvers: Array<(message: JsonRpcMessage) => void> = [];
  private nextId = 0;

  constructor(child: ChildProcess) {
    this.child = child;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let index: number;
      while ((index = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (line.trim() !== '') this.emitLine(line);
      }
    });
  }

  private emitLine(line: string): void {
    const message = JSON.parse(line) as JsonRpcMessage;
    if (typeof message.id === 'number') {
      const resolve = this.pending.get(message.id);
      if (resolve !== undefined) {
        this.pending.delete(message.id);
        resolve(message);
        return;
      }
    }
    const waiting = this.resolvers.shift();
    if (waiting !== undefined) {
      waiting(message);
      return;
    }
    this.queue.push(message);
  }

  send(message: unknown): void {
    this.child.stdin?.write(JSON.stringify(message) + '\n');
  }

  sendRaw(line: string): void {
    this.child.stdin?.write(line + '\n');
  }

  request(method: string, params?: unknown): Promise<JsonRpcMessage> {
    const id = ++this.nextId;
    this.send({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
    });
  }

  waitForMessage(): Promise<JsonRpcMessage> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
    });
  }

  stop(): void {
    this.child.kill();
  }
}

const startServer = async (envOverrides: Record<string, string>) => {
  const stateDir = join(tmpdir(), `wf-mcp-e2e-${process.pid}-${Date.now()}`);
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  env.WEALFLOW_STATE_DIR = stateDir;
  for (const key of Object.keys(envOverrides)) {
    if (envOverrides[key] === undefined) delete env[key];
    else env[key] = envOverrides[key] as string;
  }
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  return { handle: new ServerHandle(child), stateDir };
};

// The fake CRM answers like Twenty's REST API (the rest module in Twenty's server engine), so the counts below mean
// something on a real server:
// - fields: only real field names (common-select-fields-builder.ts:201-215, else 400). A many-to-one relation asked
//   as `person` is selected as its join column and answered as `personId` (build-field-selection.util.ts:99-110,
//   pick-rest-response-fields.util.ts:12-19); at the default depth 0 no `person` object comes back
//   (parse-depth-rest-request.util.ts:12-13, build-relation-selection-from-depth.util.ts:57-59). `id` always comes back.
// - filter: and/or groups of field[comparator]:value (filter-parser-utils/), relation filtered on personId, which must be a UUID.
// - totalCount counts every record the filter matches, whatever the limit (rest-api-find-many.handler.ts:91-99).
type FakePerson = { id: string; name: { firstName: string; lastName: string }; city: string };
type FakeDocument = { id: string; personId: string | null; companyId?: string; status: string };
type FakeCompany = { id: string; name: string; address: { addressCity: string } };
// The rest of a fact's fields feed the Check answers queue's rows behind every waiting count: which document, which
// line and year, the value, the page, and whether it is a blank line.
type FakeFact = {
  id: string; personId: string; status: string; extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null;
  fieldName?: string; extractedValue?: string | null; editedValue?: string | null; pageNumber?: number | null; valueYear?: number | null; valueYearBasis?: string | null;
};

const SIN_VALUE = ['123', '456', '789'].join(' ');

// Made-up UUIDs with no long digit runs.
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const AVERY = fakeId('aaaa0001');
const MASKED = fakeId('aaaa0002');
// Two clients one search finds together, with different counts, so each must get its own.
const TWIN_A = fakeId('aaaa0008');
const TWIN_B = fakeId('aaaa0009');
// #1323: a name with accents and a hyphen, and two companies (one with an accent), none of them on the queue.
const HELENE = fakeId('aaaa000a');
const QUILLFERN = fakeId('cccc0001');
const CEDAR = fakeId('cccc0002');
const FAKE_COMPANIES: FakeCompany[] = [
  { id: QUILLFERN, name: 'Quillfern Brook Holdings Ltd', address: { addressCity: 'Toronto' } },
  { id: CEDAR, name: 'C\u00e9dar Holdings Inc', address: { addressCity: 'Kelowna' } },
];

const FAKE_PEOPLE: FakePerson[] = [
  { id: AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Toronto' },
  { id: MASKED, name: { firstName: '123-456-789', lastName: 'Masked' }, city: 'Ottawa' },
  { id: fakeId('aaaa0003'), name: { firstName: 'Jordan', lastName: 'Smith' }, city: 'Vancouver' },
  { id: fakeId('aaaa0004'), name: { firstName: '123.456.789', lastName: 'Dotted' }, city: 'Halifax' },
  { id: fakeId('aaaa0005'), name: { firstName: '123\u2013456\u2013789', lastName: 'EnDash' }, city: 'Regina' },
  { id: fakeId('aaaa0006'), name: { firstName: '123  456  789', lastName: 'TwoSpaces' }, city: 'Calgary' },
  { id: fakeId('aaaa0007'), name: { firstName: '123/456/789', lastName: 'Slashed' }, city: 'Quebec' },
  { id: TWIN_A, name: { firstName: 'Riley', lastName: 'Twin' }, city: 'Victoria' },
  { id: TWIN_B, name: { firstName: 'Morgan', lastName: 'Twin' }, city: 'Victoria' },
  { id: HELENE, name: { firstName: 'H\u00e9l\u00e8ne', lastName: 'C\u00f4t\u00e9-Roy' }, city: 'Montreal' },
];

const FAKE_DOCUMENTS: FakeDocument[] = [
  { id: fakeId('dddd0001'), personId: AVERY, status: 'READY' },
  { id: fakeId('dddd0002'), personId: AVERY, status: 'PROCESSING' },
  { id: fakeId('dddd0003'), personId: MASKED, status: 'READY' },
  { id: fakeId('dddd0004'), personId: TWIN_A, status: 'READY' },
  { id: fakeId('dddd0005'), personId: TWIN_A, status: 'UPLOADED' },
  { id: fakeId('dddd0006'), personId: TWIN_B, status: 'PROCESSING' },
  // a company's document, still uploading: counted by status, never on the queue
  { id: fakeId('dddd0007'), personId: null, companyId: QUILLFERN, status: 'UPLOADED' },
];

const FAKE_FACTS: FakeFact[] = [
  { id: fakeId('ffff0001'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: 'line one', extractedValue: '5', pageNumber: 1 },
  { id: fakeId('ffff0002'), personId: AVERY, status: 'APPROVED', extractedDocumentId: fakeId('dddd0001'), fieldName: 'line two', extractedValue: '6', pageNumber: 1 },
  // One line, two years: one row on Check answers.
  { id: fakeId('ffff0007'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: '10100', extractedValue: '100', valueYear: 2024, pageNumber: 1 },
  { id: fakeId('ffff0008'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: '10100', extractedValue: '200', valueYear: 2025, pageNumber: 1 },
  // A line and its copy printed on another page: one row.
  { id: fakeId('ffff0009'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: '15000', extractedValue: '300', pageNumber: 2 },
  { id: fakeId('ffff000a'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: '15000.on_p3', extractedValue: '300', pageNumber: 3 },
  // A SIN line and its copy: one row, and its value must never leave the CRM. A name with "sin" in it that is no SIN.
  { id: fakeId('ffff000b'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: 't1.sin', extractedValue: SIN_VALUE, pageNumber: 1 },
  { id: fakeId('ffff000c'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: 't1.sin.on_p2', extractedValue: SIN_VALUE, pageNumber: 2 },
  { id: fakeId('ffff000d'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: 'business_income', extractedValue: '40', pageNumber: 2 },
  // A blank SIN box that only says it is blank: no row.
  { id: fakeId('ffff000e'), personId: AVERY, status: 'PENDING', extractedDocumentId: fakeId('dddd0001'), fieldName: 'social_insurance_number', extractedValue: null, pageNumber: 4, extractionState: 'blank', holdReason: 'This field is blank on the uploaded form.' },
  // A plain blank line on a READY document: waits for nobody on the Check answers queue.
  { id: fakeId('ffff0003'), personId: MASKED, status: 'PENDING', extractedDocumentId: fakeId('dddd0003'), extractionState: 'blank', holdReason: 'This line is blank on the uploaded form.' },
  { id: fakeId('ffff0004'), personId: TWIN_A, status: 'PENDING', extractedDocumentId: fakeId('dddd0004'), extractionState: 'present' },
  // On a document still uploading: not on the queue yet.
  { id: fakeId('ffff0005'), personId: TWIN_A, status: 'PENDING', extractedDocumentId: fakeId('dddd0005') },
  { id: fakeId('ffff0006'), personId: TWIN_B, status: 'APPROVED', extractedDocumentId: fakeId('dddd0006') },
];

// A bigger firm around them: 30 more clients with 3 documents and 4 facts each.
for (let index = 1; index <= 30; index += 1) {
  const tag = index.toString(16).padStart(4, '0');
  const personId = fakeId(`bbbb${tag}`);
  FAKE_PEOPLE.push({ id: personId, name: { firstName: 'Filler', lastName: `Client${String.fromCharCode(64 + (index % 26) + 1)}` }, city: 'Winnipeg' });
  for (const [slot, status] of ['READY', 'READY', 'UPLOADED'].entries()) {
    FAKE_DOCUMENTS.push({ id: fakeId(`dd${tag}${slot}a`), personId, status });
  }
  for (const [slot, status] of ['PENDING', 'PENDING', 'PENDING', 'REJECTED'].entries()) {
    // slot 0 on a READY document; slot 1 a blank line on a READY document, asking a check on even clients only;
    // slot 2 on the UPLOADED document; slot 3 decided.
    const blank = slot === 1 ? { extractionState: 'blank', holdReason: index % 2 === 0 ? 'Two different values on this line.' : 'This tax line is blank on the uploaded form.' } : {};
    FAKE_FACTS.push({ id: fakeId(`ff${tag}${slot}a`), personId, status, extractedDocumentId: fakeId(`dd${tag}${Math.min(slot, 2)}a`), ...blank });
  }
}

// Every other value is its own line.
for (const fact of FAKE_FACTS) fact.fieldName ??= `line ${fact.id.slice(0, 8)}`;

type FakeRecord = Record<string, unknown>;
type FakeFilter = { conjunction: 'and' | 'or' | 'not'; children: FakeFilter[] } | { path: string[]; comparator: string; value: string | string[] };

class FakeBadRequest extends Error {}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Splits on commas at depth 0, outside quotes and brackets, the way parse-filter-content.util.ts does.
const splitTopLevel = (content: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inBrackets = false;
  let quote: string | null = null;
  let previous = '';
  for (const character of content) {
    if (quote !== null) {
      if (character === quote) quote = null;
    } else if ((character === '"' || character === "'") && [':', '[', ','].includes(previous)) {
      quote = character;
    } else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === '[' || character === ']') inBrackets = !inBrackets;
    else if (character === ',' && depth === 0 && !inBrackets) {
      parts.push(current);
      current = '';
      previous = character;
      continue;
    }
    current += character;
    previous = character;
  }
  parts.push(current);
  return parts;
};

const unquote = (value: string): string => {
  return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
};

const parseFakeFilter = (text: string): FakeFilter => {
  const group = /^(and|or|not)\((.*)\)$/.exec(text);
  if (group !== null) {
    const children = splitTopLevel(group[2]).map(parseFakeFilter);
    if (group[1] === 'not' && children.length !== 1) throw new FakeBadRequest('not takes one condition');
    return { conjunction: group[1] as 'and' | 'or' | 'not', children };
  }
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(text);
  if (base === null) throw new FakeBadRequest(`'filter' invalid for '${text}'`);
  const [, path, comparator, rawValue] = base;
  if (comparator === 'in') {
    if (!rawValue.startsWith('[') || !rawValue.endsWith(']')) throw new FakeBadRequest('in needs an array');
    return { path: path.split('.'), comparator, value: splitTopLevel(rawValue.slice(1, -1)).map(unquote) };
  }
  return { path: path.split('.'), comparator, value: unquote(rawValue) };
};

const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName', 'city'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'personId', 'companyId', 'status'],
  extractedFacts: ['id', 'personId', 'companyId', 'status', 'extractedDocumentId', 'extractionState', 'holdReason', 'fieldName', 'extractedValue', 'editedValue'],
};

const matchesFilter = (record: FakeRecord, filter: FakeFilter, collection: string): boolean => {
  if ('conjunction' in filter) {
    const results = filter.children.map((child) => matchesFilter(record, child, collection));
    if (filter.conjunction === 'not') return !results[0];
    return filter.conjunction === 'and' ? results.every(Boolean) : results.some(Boolean);
  }
  const dotted = filter.path.join('.');
  if (!FILTERABLE[collection].includes(dotted)) throw new FakeBadRequest(`unknown filter field ${dotted}`);
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  if (dotted === 'personId' && !values.every((value) => UUID_SHAPE.test(value))) throw new FakeBadRequest('personId must be a UUID');
  let actual: unknown = record;
  for (const key of filter.path) actual = (actual as FakeRecord | undefined)?.[key];
  // As in SQL: an empty field matches only `is NULL`; eq, neq, in and ilike are false on it.
  if (filter.comparator === 'is') {
    if (filter.value === 'NULL') return actual === null || actual === undefined;
    if (filter.value === 'NOT_NULL') return actual !== null && actual !== undefined;
    throw new FakeBadRequest('is takes NULL or NOT_NULL');
  }
  if (actual === null || actual === undefined) return false;
  const text = typeof actual === 'string' ? actual : '';
  switch (filter.comparator) {
    case 'neq':
      return text !== filter.value;
    case 'eq':
      return text === filter.value;
    case 'in':
      return values.includes(text);
    case 'ilike': {
      const pattern = String(filter.value).replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      return new RegExp(`^${pattern}$`, 'is').test(text);
    }
    default:
      throw new FakeBadRequest(`the fake does not know comparator ${filter.comparator}`);
  }
};

// Real field names per object; `person` is a many-to-one relation whose join column is personId.
const FIELD_NAMES: Record<string, string[]> = {
  people: ['id', 'name', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'person', 'company', 'status'],
  extractedFacts: ['id', 'person', 'extractedDocument', 'status', 'fieldName', 'extractedValue', 'editedValue', 'pageNumber', 'createdAt', 'valueYear', 'valueYearBasis', 'holdReason', 'extractionState'],
};
const MANY_TO_ONE = new Set(['person', 'company', 'extractedDocument']);

// order_by=field[AscNullsLast],... as Twenty parses it (order-by-parser-utils/); the fake knows the ascending kinds.
const orderBy = (text: string | null) => (left: FakeRecord, right: FakeRecord): number => {
  for (const item of (text ?? '').split(',').filter((part) => part !== '')) {
    const [, field, direction] = /^([^[]+)\[(AscNullsLast|AscNullsFirst)\]$/.exec(item) ?? [];
    if (field === undefined) throw new FakeBadRequest(`the fake does not know order_by ${item}`);
    const [a, b] = [left[field], right[field]];
    if (a === b) continue;
    if (a === null || a === undefined) return direction === 'AscNullsLast' ? 1 : -1;
    if (b === null || b === undefined) return direction === 'AscNullsLast' ? -1 : 1;
    return (a as string | number) < (b as string | number) ? -1 : 1;
  }
  return 0;
};

const project = (record: FakeRecord, fields: readonly string[], joinKeyFor: (relation: string) => string): FakeRecord => {
  const picked: FakeRecord = { id: record.id };
  for (const field of fields) {
    if (MANY_TO_ONE.has(field)) picked[joinKeyFor(field)] = record[`${field}Id`];
    else picked[field] = record[field];
  }
  return picked;
};

type FakeCrmOptions = { joinKeyFor?: (relation: string) => string; failStatus?: number; extraPeople?: FakePerson[] };

const startFakeCrm = async (options: FakeCrmOptions = {}) => {
  const joinKeyFor = options.joinKeyFor ?? ((relation: string) => `${relation}Id`);
  const requests: Array<{ url: string; authorization?: string; served: number }> = [];
  // Every fact this CRM answered with a value field (extractedValue, editedValue): a count must leave it empty.
  const valuesServed: string[] = [];
  const collections: Record<string, FakeRecord[]> = {
    people: [...FAKE_PEOPLE, ...(options.extraPeople ?? [])],
    companies: FAKE_COMPANIES,
    extractedDocuments: FAKE_DOCUMENTS,
    extractedFacts: FAKE_FACTS,
  };
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405);
      response.end();
      return;
    }
    const entry = { url: request.url ?? '', authorization: request.headers.authorization, served: 0 };
    requests.push(entry);
    const url = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('content-type', 'application/json');
    if (options.failStatus !== undefined) {
      response.statusCode = options.failStatus;
      response.end(JSON.stringify({ error: 'ServiceUnavailable' }));
      return;
    }
    const collection = url.pathname.replace('/rest/', '');
    const records = collections[collection];
    if (!url.pathname.startsWith('/rest/') || records === undefined) {
      response.statusCode = 404;
      response.end('{}');
      return;
    }
    try {
      const fields = (url.searchParams.get('fields') ?? '').split(',').map((name) => name.trim()).filter((name) => name !== '');
      if (fields.length === 0) throw new FakeBadRequest('this client must always ask for fields');
      const unknown = fields.filter((name) => !FIELD_NAMES[collection].includes(name));
      if (unknown.length > 0) throw new FakeBadRequest(`'fields' parameter invalid. Unknown or unreadable fields: ${unknown.join(', ')}`);
      const filterText = url.searchParams.get('filter');
      const filter = filterText === null ? null : parseFakeFilter(/^(and|or)\(.*\)$/.test(filterText) ? filterText : `and(${filterText})`);
      const matching = (filter === null ? records : records.filter((record) => matchesFilter(record, filter, collection))).toSorted(orderBy(url.searchParams.get('order_by')));
      const limit = Number(url.searchParams.get('limit') ?? 60);
      const start = Number(url.searchParams.get('starting_after') ?? 0);
      const page = matching.slice(start, start + Math.min(limit, 2));
      const end = start + page.length;
      entry.served = page.length;
      if (collection === 'extractedFacts' && fields.some((field) => /Value$/.test(field))) {
        for (const record of page) valuesServed.push(String(record.id));
      }
      response.end(JSON.stringify({
        data: { [collection]: page.map((record) => project(record, fields, joinKeyFor)) },
        totalCount: matching.length,
        pageInfo: { hasNextPage: end < matching.length, endCursor: String(end) },
      }));
    } catch (error) {
      if (!(error instanceof FakeBadRequest)) throw error;
      response.statusCode = 400;
      response.end(JSON.stringify({ error: 'BadRequestException', messages: [error.message] }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    valuesServed,
    stop: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
  };
};

const connectServer = async (server: ServerHandle) => {
  const message = await server.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  assert.equal(message.error, undefined);
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
};

const callTool = async (server: ServerHandle, name: string, args?: Record<string, unknown>): Promise<ToolCallOutcome> => {
  const message = await server.request('tools/call', { name, arguments: args ?? {} });
  assert.equal(message.error, undefined);
  const result = message.result as ToolCallResult;
  const first = result.content[0] as { type: string; text: string };
  assert.equal(first.type, 'text');
  if ((result as { isError?: boolean }).isError === true) {
    return { payload: {}, rawText: first.text, isError: true };
  }
  return { payload: JSON.parse(first.text) as Record<string, unknown>, rawText: first.text, isError: false };
};

const callToolExpectingError = async (server: ServerHandle, name: string, args?: Record<string, unknown>): Promise<string> => {
  const outcome = await callTool(server, name, args);
  assert.equal(outcome.isError, true);
  return outcome.rawText;
};

test('initialize, tools/list, ping, unknown method and invalid JSON; no Node module-type warning at start', async () => {
  const { handle } = await startServer({});
  let stderr = '';
  handle.child.stderr?.setEncoding('utf8');
  handle.child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  try {
    const initMessage = await handle.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(initMessage.error, undefined);
    const initResult = initMessage.result as Record<string, unknown>;
    assert.equal(initResult.protocolVersion, '2025-06-18');
    assert.equal(typeof initResult.instructions, 'string');
    assert.ok((initResult.instructions as string).length < 1500);
    handle.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const pingMessage = await handle.request('ping');
    assert.equal(pingMessage.error, undefined);
    const toolsMessage = await handle.request('tools/list');
    const toolsResult = toolsMessage.result as { tools: Array<{ name: string }> };
    const names = toolsResult.tools.map((tool) => tool.name);
    assert.deepEqual([...names].sort(), [...EXPECTED_TOOL_NAMES].sort());
    const unknownMessage = await handle.request('bogus/method');
    assert.equal(unknownMessage.error?.code, -32601);
    handle.sendRaw('not json');
    const parseMessage = await handle.waitForMessage();
    assert.equal(parseMessage.error?.code, -32700);
    const pingAfter = await handle.request('ping');
    assert.equal(pingAfter.error, undefined);
    // #1325: the start printed a MODULE_TYPELESS_PACKAGE_JSON warning; only that one is dropped (src/server.ts)
    assert.ok(!stderr.includes('MODULE_TYPELESS_PACKAGE_JSON'), stderr);
  } finally {
    handle.stop();
  }
});

test('full onboarding walk to done', async () => {
  const { handle, stateDir } = await startServer({});
  await connectServer(handle);
  const view = await callTool(handle, 'onboarding_start');
  assert.equal(view.payload.currentStep, 'welcome');
  const answers: Record<string, string> = {
    welcome: 'yes',
    connect_crm: 'yes',
    choose_provider: 'claude-local',
    choose_features: 'find_client,what_needs_me',
    choose_documents: 'T1,T2',
    guidelines: 'yes',
    first_check: 'yes',
  };
  const stepOrder = ['welcome', 'connect_crm', 'choose_provider', 'choose_features', 'choose_documents', 'guidelines', 'first_check', 'done'];
  for (let index = 0; index < stepOrder.length - 1; index += 1) {
    const step = stepOrder[index];
    const outcome = await callTool(handle, 'onboarding_answer', { step, answer: answers[step] });
    assert.equal(outcome.isError, false);
    assert.equal(outcome.payload.currentStep, stepOrder[index + 1]);
  }
  const status = await callTool(handle, 'onboarding_status');
  assert.equal(status.payload.currentStep, 'done');
  assert.equal(status.payload.done, true);
  const fileStats = statSync(join(stateDir, 'onboarding.json'));
  assert.equal(fileStats.mode & 0o777, 0o600);
  const dirStats = statSync(stateDir);
  assert.equal(dirStats.mode & 0o777, 0o700);
  handle.stop();
});

test('bad answers are refused and the step does not advance', async () => {
  const { handle } = await startServer({});
  await connectServer(handle);
  await callTool(handle, 'onboarding_start');
  const refused = await callToolExpectingError(handle, 'onboarding_answer', { step: 'welcome', answer: 'maybe' });
  assert.ok(refused.includes('not allowed'));
  const status = await callTool(handle, 'onboarding_status');
  assert.equal(status.payload.currentStep, 'welcome');
  await callTool(handle, 'onboarding_answer', { step: 'welcome', answer: 'yes' });
  await callTool(handle, 'onboarding_answer', { step: 'connect_crm', answer: 'yes' });
  await callTool(handle, 'onboarding_answer', { step: 'choose_provider', answer: 'claude-local' });
  const unknownId = await callToolExpectingError(handle, 'onboarding_answer', { step: 'choose_features', answer: 'Bogus' });
  assert.ok(unknownId.includes('Unknown id'));
  const unknownIdInList = await callToolExpectingError(handle, 'onboarding_answer', { step: 'choose_features', answer: 'T1,BOGUS' });
  assert.ok(unknownIdInList.includes('Unknown id'));
  const statusAfter = await callTool(handle, 'onboarding_status');
  assert.equal(statusAfter.payload.currentStep, 'choose_features');
  const wrongStep = await callToolExpectingError(handle, 'onboarding_answer', { step: 'welcome', answer: 'yes' });
  assert.ok(wrongStep.includes('not the current step'));
  const ok = await callTool(handle, 'onboarding_answer', { step: 'choose_features', answer: 'find_client' });
  assert.equal(ok.payload.currentStep, 'choose_documents');
  handle.stop();
});

test('find_client masks SIN-shaped names', async (t) => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  // Stop both even when an assert fails, so a red test cannot hang the run.
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);
  const masked = await callTool(handle, 'find_client', { query: 'Masked' });
  assert.equal(masked.isError, false);
  assert.ok(!masked.rawText.includes('123-456-789'));
  const maskedClients = masked.payload.clients as Array<Record<string, unknown>>;
  assert.equal(maskedClients.length, 1);
  assert.equal(maskedClients[0].displayName, '***-***-*** Masked');
  for (const last of ['Dotted', 'EnDash', 'TwoSpaces', 'Slashed']) {
    const other = await callTool(handle, 'find_client', { query: last });
    assert.ok(!/123\D{1,3}456\D{1,3}789/.test(other.rawText), `SIN-shaped name with ${last} separators must be masked`);
    assert.equal((other.payload.clients as Array<Record<string, unknown>>)[0].displayName, `***-***-*** ${last}`);
  }
});

// Expected numbers come from the fake data itself, so a firm of any size checks the same way.
const countWhere = <T extends { status: string; personId: string | null }>(rows: readonly T[], status: string, personId?: string): number => {
  return rows.filter((row) => row.status === status && (personId === undefined || row.personId === personId)).length;
};

// What the dashboard's Check answers queue shows open, worked out on the fake data with the dashboard's own row
// counting: per READY document, its values in the pane's order (page, then id here), one row per line and year.
const paneOrder = (left: FakeFact, right: FakeFact): number =>
  (left.pageNumber ?? Number.MAX_SAFE_INTEGER) - (right.pageNumber ?? Number.MAX_SAFE_INTEGER) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
const queueRowsFor = (personId?: string): number => FAKE_DOCUMENTS
  .filter((document) => document.status === 'READY' && (personId === undefined || document.personId === personId))
  .reduce((sum, document) => sum + openRowCount(FAKE_FACTS.filter((fact) => fact.extractedDocumentId === document.id).toSorted(paneOrder).map((fact) => rowFactOf(fact))), 0);

test('counts are right on the real Twenty answer shape, and each lookup is filtered', async (t) => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  // Stop both even when an assert fails, so a red test cannot hang the run.
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);

  const byName = await callTool(handle, 'find_client', { query: 'Avery Example' });
  assert.equal(byName.isError, false, byName.rawText);
  const clients = byName.payload.clients as Array<Record<string, unknown>>;
  assert.equal(clients.length, 1);
  assert.equal(clients[0].id, AVERY);
  assert.equal(clients[0].displayName, 'Avery Example');
  assert.equal(clients[0].city, 'Toronto');
  assert.deepEqual(clients[0].documentsByStatus, { READY: 1, PROCESSING: 1 });
  // 5 values waiting fold into 3 rows on Check answers: a line's two years are one row, a line and its copy are one.
  assert.equal(clients[0].factsWaiting, queueRowsFor(AVERY));
  // + the SIN line with its copy (1 row) and business_income (1 row); the blank SIN box is no row
  assert.equal(clients[0].factsWaiting, 5);

  const before = crm.requests.length;
  const counts = await callTool(handle, 'document_status', { clientId: AVERY });
  assert.equal(counts.isError, false, counts.rawText);
  assert.equal(counts.payload.total, 2);
  assert.deepEqual(counts.payload.byStatus, { READY: 1, PROCESSING: 1 });
  assert.equal(counts.payload.factsWaiting, 5);
  // One client's lookup reads that client's records only, not the firm's 90 documents and 124 facts. Each at most four
  // times: this CRM has no group-by, so values waiting and values stored are read as ids, then the row shapes, then
  // the ids of those with a value.
  const servedForOneClient = crm.requests.slice(before).reduce((sum, entry) => sum + entry.served, 0);
  const averyRecords = FAKE_DOCUMENTS.filter((document) => document.personId === AVERY).length + FAKE_FACTS.filter((fact) => fact.personId === AVERY).length;
  assert.ok(servedForOneClient <= 4 * averyRecords, `document_status read ${servedForOneClient} records for a client with ${averyRecords}`);

  const overview = await callTool(handle, 'what_needs_me');
  assert.equal(overview.isError, false, overview.rawText);
  assert.equal(overview.payload.documentsReadyForCheck, countWhere(FAKE_DOCUMENTS, 'READY'));
  // factsWaiting is the rows the dashboard's Check answers queue shows open, not the values waiting.
  assert.equal(overview.payload.factsWaiting, queueRowsFor());
  assert.equal(overview.payload.documentsReadyForCheck, 63);
  // Avery's 5 rows + Twin A's 1 + 30 fillers' first value + 15 blank lines that ask a check; not the 102 PENDING values.
  assert.equal(overview.payload.factsWaiting, 51);
  assert.equal(countWhere(FAKE_FACTS, 'PENDING'), 102);

  // A busy client from the bigger firm: 3 documents (paged two at a time) and 3 values waiting, 1 row on Check answers.
  const filler = fakeId('bbbb0007');
  const fillerCounts = await callTool(handle, 'document_status', { clientId: filler });
  assert.deepEqual(fillerCounts.payload.byStatus, { READY: countWhere(FAKE_DOCUMENTS, 'READY', filler), UPLOADED: 1 });
  assert.equal(fillerCounts.payload.total, 3);
  assert.equal(fillerCounts.payload.factsWaiting, queueRowsFor(filler));
  assert.equal(fillerCounts.payload.factsWaiting, 1);

  // find_client stops at 10 clients even when 30 match, and each client gets its own counts, not the batch's.
  const many = await callTool(handle, 'find_client', { query: 'Filler' });
  assert.equal(many.isError, false, many.rawText);
  const fillers = many.payload.clients as Array<Record<string, unknown>>;
  assert.equal(fillers.length, 10);
  for (const client of fillers) {
    const id = String(client.id);
    assert.deepEqual(client.documentsByStatus, { READY: countWhere(FAKE_DOCUMENTS, 'READY', id), UPLOADED: countWhere(FAKE_DOCUMENTS, 'UPLOADED', id) });
    assert.deepEqual(client.documentsByStatus, { READY: 2, UPLOADED: 1 });
    assert.equal(client.factsWaiting, queueRowsFor(id));
    assert.ok(client.factsWaiting === 1 || client.factsWaiting === 2);
  }

  // One search, two clients with different counts: each gets its own documents and its own waiting facts.
  const twins = await callTool(handle, 'find_client', { query: 'Twin' });
  assert.equal(twins.isError, false, twins.rawText);
  const twinClients = twins.payload.clients as Array<Record<string, unknown>>;
  assert.deepEqual(twinClients.map((client) => client.id).sort(), [TWIN_A, TWIN_B].sort());
  const twinA = twinClients.find((client) => client.id === TWIN_A);
  const twinB = twinClients.find((client) => client.id === TWIN_B);
  assert.deepEqual(twinA?.documentsByStatus, { READY: 1, UPLOADED: 1 });
  assert.equal(twinA?.factsWaiting, 1);
  assert.deepEqual(twinB?.documentsByStatus, { PROCESSING: 1 });
  assert.equal(twinB?.factsWaiting, 0);

  // Every read of documents and facts carried a filter; none read the whole firm.
  const recordReads = crm.requests.filter((entry) => /\/rest\/extracted(Documents|Facts)/.test(entry.url));
  assert.ok(recordReads.length > 0);
  for (const entry of recordReads) {
    assert.ok(new URL(entry.url, 'http://x').searchParams.has('filter'), `unfiltered read: ${entry.url}`);
  }
  for (const entry of crm.requests) assert.equal(entry.authorization, 'Bearer test-api-key-123');
});

// Every waiting number the chat shows is the Check answers queue's: one shared count behind what_needs_me,
// find_client and document_status (and the Today page, in today.e2e.test.ts).
test('every waiting number equals what Check answers shows, on every tool', async (t) => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);
  const overview = await callTool(handle, 'what_needs_me');
  assert.equal(overview.payload.factsWaiting, queueRowsFor());
  let perClient = 0;
  for (const person of FAKE_PEOPLE) {
    const status = await callTool(handle, 'document_status', { clientId: person.id });
    assert.equal(status.isError, false, status.rawText);
    assert.equal(status.payload.factsWaiting, queueRowsFor(person.id), `document_status for ${person.id}`);
    perClient += Number(status.payload.factsWaiting);
  }
  // every READY document here has a client, so the clients' rows add up to the firm's
  assert.equal(perClient, overview.payload.factsWaiting);
  assert.equal(overview.payload.note, undefined, 'every line was counted');
  for (const query of ['Avery', 'Twin', 'Filler', 'Masked']) {
    const found = await callTool(handle, 'find_client', { query });
    for (const client of found.payload.clients as Array<Record<string, unknown>>) {
      assert.equal(client.factsWaiting, queueRowsFor(String(client.id)), `find_client for ${String(client.id)}`);
    }
  }
  // No count asked for a fact value, to any tool: not a SIN, not an amount.
  assert.deepEqual(crm.valuesServed, []);
  const askedValues = crm.requests.filter((entry) => /fields=[^&]*Value/.test(decodeURIComponent(entry.url)));
  assert.deepEqual(askedValues.map((entry) => entry.url.split('?')[0]), [], 'no request asks for extractedValue or editedValue');
});

test('document_status refuses an id that is not a client id', async (t) => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  // Stop both even when an assert fails, so a red test cannot hang the run.
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);
  const refused = await callToolExpectingError(handle, 'document_status', { clientId: 'Avery' });
  assert.ok(refused.includes('clientId'));
  assert.equal(crm.requests.length, 0);
});

// #1323: one finder for find_client and document_status, on people and companies, taking a name as said.
test('find_client and document_status take a name as said: titles, full stops, accents, Ltd/Limited/Inc, hyphens, Last, First', async (t) => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);
  const clientsOf = async (query: string) => {
    const outcome = await callTool(handle, 'find_client', { query });
    assert.equal(outcome.isError, false, outcome.rawText);
    return outcome.payload;
  };
  const idsOf = (payload: Record<string, unknown>) => (payload.clients as Array<Record<string, unknown>>).map((client) => client.id);
  // a title and a full stop, accents the advisor did not type, a hyphenated surname, last name first
  for (const query of ['Ms. Helene Cote.', 'Mrs H\u00e9l\u00e8ne C\u00f4t\u00e9-Roy', 'Roy, Helene', 'Cote Roy', 'helene cote-roy']) {
    assert.deepEqual(idsOf(await clientsOf(query)), [HELENE], query);
  }
  // companies are found, Ltd, Limited and Inc alike, accents folded both ways
  for (const query of ['Quillfern Brook Holdings Limited', 'quillfern brook holdings inc.', 'Quillfern Brook Holdings Ltd.']) {
    const payload = await clientsOf(query);
    assert.deepEqual(idsOf(payload), [QUILLFERN], query);
    const [company] = payload.clients as Array<Record<string, unknown>>;
    assert.equal(company.kind, 'company');
    assert.equal(company.displayName, 'Quillfern Brook Holdings Ltd');
    assert.deepEqual(company.documentsByStatus, { UPLOADED: 1 });
    assert.equal(company.factsWaiting, 0);
  }
  assert.deepEqual(idsOf(await clientsOf('Cedar Holdings Corp')), [CEDAR]);
  assert.deepEqual(idsOf(await clientsOf('Holdings')).sort(), [QUILLFERN, CEDAR].sort());
  // nothing matches: the closest names, never a value
  const missed = await clientsOf('Avary Exampel');
  assert.deepEqual(missed.clients, []);
  assert.deepEqual(missed.suggestions, ['Avery Example']);
  assert.match(String(missed.message), /Did you mean Avery Example\?/);

  // document_status by name, by company name and by a company id
  const avery = await callTool(handle, 'document_status', { client: 'Mr. Avery Example.' });
  assert.equal(avery.isError, false, avery.rawText);
  assert.equal(avery.payload.clientId, AVERY);
  assert.equal(avery.payload.name, 'Avery Example');
  assert.equal(avery.payload.total, 2);
  assert.equal(avery.payload.factsWaiting, queueRowsFor(AVERY));
  for (const args of [{ client: 'Quillfern Brook Holdings Limited' }, { clientId: QUILLFERN }, { client: QUILLFERN }]) {
    const company = await callTool(handle, 'document_status', args);
    assert.equal(company.isError, false, company.rawText);
    assert.equal(company.payload.clientId, QUILLFERN);
    assert.equal(company.payload.kind, 'company');
    assert.deepEqual(company.payload.byStatus, { UPLOADED: 1 });
    assert.equal(company.payload.total, 1);
  }
  // several match: they are listed to pick from, with no counts and no values
  const twins = await callTool(handle, 'document_status', { client: 'Twin' });
  assert.equal(twins.isError, false, twins.rawText);
  assert.equal(twins.payload.found, 'pick');
  assert.deepEqual((twins.payload.matches as Array<Record<string, unknown>>).map((match) => match.id).sort(), [TWIN_A, TWIN_B].sort());
  for (const key of ['byStatus', 'total', 'factsWaiting']) assert.ok(!(key in twins.payload), `a pick shows no ${key}`);
  const nobody = await callTool(handle, 'document_status', { client: 'Avary Example' });
  assert.equal(nobody.payload.found, 'none');
  assert.match(String(nobody.payload.message), /Did you mean Avery Example\?/);

  // the request shape the CRM already had: every name filter is ilike on a value of letters, digits, % and _ only
  const nameValues = crm.requests
    .filter((entry) => /\/rest\/(people|companies)\?/.test(entry.url))
    .flatMap((entry) => [...(new URL(entry.url, 'http://x').searchParams.get('filter') ?? '').matchAll(/\[(\w+)\]:"([^"]*)"/g)]);
  assert.ok(nameValues.length > 0);
  for (const [, comparator, value] of nameValues) {
    assert.ok(comparator === 'ilike' || comparator === 'eq', comparator);
    if (comparator === 'ilike') assert.match(value, /^[\p{L}\p{N}%_]+$/u, value);
  }
});

// #1332 review: a tool opens only the client the words name. Each case runs on its own fake CRM.
test('document_status opens the whole-name winner, asks about a partial single match, and never picks past a cut read', async () => {
  const statusFor = async (extraPeople: FakePerson[], client: string) => {
    const crm = await startFakeCrm({ extraPeople });
    const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
    try {
      await connectServer(handle);
      const outcome = await callTool(handle, 'document_status', { client });
      assert.equal(outcome.isError, false, outcome.rawText);
      return outcome.payload;
    } finally {
      handle.stop();
      await crm.stop();
    }
  };
  // "Avery Examples" fits "Avery Example" too; the one with the whole name opens
  const examples = { id: fakeId('aaaa00e1'), name: { firstName: 'Avery', lastName: 'Examples' }, city: 'Toronto' };
  const winner = await statusFor([examples], 'Avery Example');
  assert.equal(winner.clientId, AVERY);
  assert.equal(winner.name, 'Avery Example');
  // the only match carries "Ril" as part of a word: asked about, not opened
  const partial = await statusFor([], 'Ril Twin');
  assert.equal(partial.found, 'pick');
  assert.match(String(partial.message), /^Did you mean Riley Twin\? Only part of that name matches/);
  assert.deepEqual((partial.matches as Array<Record<string, unknown>>).map((match) => match.id), [TWIN_A]);
  for (const key of ['byStatus', 'total', 'factsWaiting']) assert.ok(!(key in partial), `a pick shows no ${key}`);
  // more Averys than one read takes: the whole-name Avery Example is never chosen, another may be past the read
  const crowd = Array.from({ length: 55 }, (_, index) => ({ id: fakeId(`aaab${String(index).padStart(4, '0')}`), name: { firstName: `Averyson${index}`, lastName: 'Example' }, city: 'Toronto' }));
  const cut = await statusFor(crowd, 'Avery Example');
  assert.equal(cut.found, 'pick');
  assert.match(String(cut.message), /More clients match than are listed here/);
});

test('a CRM error answer never repeats the typed search words', async (t) => {
  const crm = await startFakeCrm({ failStatus: 503 });
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  // Stop both even when an assert fails, so a red test cannot hang the run.
  t.after(async () => {
    handle.stop();
    await crm.stop();
  });
  await connectServer(handle);
  // Built here so no file holds the run. Plain, and with en dashes, which URL-encoding turns into %E2%80%93
  // so the SIN mask would not see them as one run.
  const groups = ['123', '456', '789'];
  // #1366: a SIN typed as the client is never searched for, so it never reaches the CRM or its error at all
  for (const query of ['1234' + '56789', groups.join('\u2013')]) {
    const outcome = await callTool(handle, 'find_client', { query });
    assert.equal(outcome.isError, false);
    assert.equal(outcome.payload.message, SIN_NOT_SEARCHED);
    assert.ok(!/\d{9}/.test(outcome.rawText), 'no 9-digit run in the answer');
    const digitsOnly = outcome.rawText.replace(/%[0-9a-f]{2}/gi, '').replace(/\D/g, '');
    assert.ok(!digitsOnly.includes(groups.join('')), 'the typed digits must not come back, even URL-encoded');
  }
  assert.equal(crm.requests.length, 0, 'a SIN is never sent to the CRM');
  // a name with digits still reaches the CRM; its error names the path and status, never the typed words
  const typed = ['Avery', '1234'].join(' ');
  const text = await callToolExpectingError(handle, 'find_client', { query: typed });
  assert.ok(text.includes('/rest/people') && text.includes('503'), 'the error still names the path and status');
  assert.ok(!text.includes('?'), 'the error must not carry the query string');
  assert.ok(!text.includes('Avery') && !text.includes('1234'), 'the typed words must not come back');
  assert.ok(crm.requests.length >= 1, 'the CRM was asked');
});

test('CRM down gives a tool error and the server stays alive', async () => {
  const { handle } = await startServer({ WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  await connectServer(handle);
  const outcome = await callTool(handle, 'find_client', { query: 'Avery' });
  assert.equal(outcome.isError, true);
  const ping = await handle.request('ping');
  assert.equal(ping.error, undefined);
  handle.stop();
});

test('doctor reports set or missing and never echoes the key', async () => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  await connectServer(handle);
  const outcome = await callTool(handle, 'doctor');
  assert.equal(outcome.isError, false);
  assert.ok(!outcome.rawText.includes('test-api-key-123'));
  assert.equal(outcome.payload.apiKey, 'set');
  assert.equal(outcome.payload.crmReachable, true);
  assert.equal(outcome.payload.stateDirWritable, true);
  handle.stop();
  const { handle: handle2 } = await startServer({ WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  await connectServer(handle2);
  const outcome2 = await callTool(handle2, 'doctor');
  assert.equal(outcome2.payload.apiKey, 'missing');
  assert.ok(!outcome2.rawText.includes('test-api-key-123'));
  handle2.stop();
  await crm.stop();
});
