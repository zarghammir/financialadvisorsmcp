// The Check values page (#1296). Ways this could fail:
// - a line nobody needs to check is listed (approved, rejected, a plain blank, on a document still being read), or a
//   line Check answers shows open is missing; a line's two years show as two rows
// - a SIN (or business number) is shown, or its value is even asked of the CRM; a SIN-shaped value shows in clear
// - demo mode calls the CRM (the default address is the advisor's real CRM), or Approve and Fix do nothing in demo
// - with the CRM, a save pretends to work: until #1293 it must change nothing and say so
// - a SIN typed in any spacing or width is saved, or a value read that way shows in clear
// - a value with nothing read can be approved (#1220), alone or by Approve all
// - a page-only tool answers the model (no page key)
// - the page navigates away, shows a page image, or builds anything from data as HTML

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
import { PAGE_MIME_TYPE, PAGE_TOKEN_DATA_KEY, PAGE_TOKEN_KEY, UI_EXTENSION, enabledPages, handlePageToolCall, isAppOnly, modelVisibleTools, pageToolDefinitions } from '../src/pages.ts';
import { createCrmClient } from '../src/crm.ts';
import type { WealFlowConfig } from '../src/config.ts';
import type { ServerContext } from '../src/tools.ts';
import { CHECK_LOAD_TOOL, CHECK_OPEN_TOOL, CHECK_OTHER_CLIENT, CHECK_PAGE, CHECK_PAGE_URI, CHECK_SAVE_TOOL } from '../src/ui/pages/check.ts';
import { TODAY_ASKS } from '../src/ui/pages/today.ts';
import { checkSummary, editedText, isMoneyLine, loadCheckList, looksLikeSin, needsANumber, NO_VALUE_REFUSED, notANumber, NOT_WAITING, parseDecisions, refusalFor, SAVE_NOT_CONNECTED, saveCheckDecisions, SAVING_OFF_NOTE, SIN_EDIT_REFUSED, type CheckList } from '../src/pages-data/check.ts';
import type { ClientSource } from '../src/pages-data/client.ts';
import { demoDecisionFor, resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';

const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-check-state-'));
const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
const HTML_VALUE = '<img src=x onerror="alert(1)">';
const A_SIN = '046 454 286';

// ---------- a fake Twenty REST server (the same rules as the one in today.e2e.test.ts) ----------
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const P_AVERY = fakeId('aaaa0001');
const C_ACME = fakeId('cccc0001');

type Row = Record<string, unknown>;
const PEOPLE: Row[] = [{ id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' } }];
const COMPANIES: Row[] = [{ id: C_ACME, name: 'Example Holdings Ltd' }];
const D_T1 = fakeId('dddd0001');
const D_T2 = fakeId('dddd0002');
const D_READING = fakeId('dddd0003');
const DOCUMENTS: Row[] = [
  { id: D_T1, status: 'READY', personId: P_AVERY, companyId: null, title: 'T1 2025', documentFamily: 'T1', year: 2025 },
  { id: D_T2, status: 'READY', personId: null, companyId: C_ACME, title: 'T2 2025', documentFamily: 'T2', year: 2025 },
  { id: D_READING, status: 'PROCESSING', personId: P_AVERY, companyId: null, title: null, documentFamily: 'NOA', year: 2025 },
];
let created = 0;
const fact = (tag: string, documentId: string, fieldName: string, extractedValue: string | null, status: string, extra: Row = {}): Row => {
  created += 1;
  const owner = documentId === D_T2 ? { personId: null, companyId: C_ACME } : { personId: P_AVERY, companyId: null };
  return {
    id: fakeId(tag), ...owner, extractedDocumentId: documentId, fieldName, extractedValue, editedValue: null, status,
    pageNumber: 1, createdAt: `2026-12-01T10:00:${String(created).padStart(2, '0')}Z`, valueYear: 2025, valueYearBasis: 'DOCUMENT',
    holdReason: null, extractionState: null, subject: 'HOLDER', ...extra,
  };
};
const F_15000 = fakeId('ffff0001');
const F_10100_2025 = fakeId('ffff0003');
const F_SIN = fakeId('ffff0005');
const F_BN = fakeId('ffff000b');
const FACTS: Row[] = [
  // open: one line, one year
  fact('ffff0001', D_T1, 't1.line_15000_total_income', '84210.00', 'PENDING'),
  // open: one line in two years, one row
  fact('ffff0002', D_T1, 't1.line_10100_employment_income', '1000.00', 'PENDING', { valueYear: 2024, valueYearBasis: 'PRIOR_YEAR' }),
  fact('ffff0003', D_T1, 't1.line_10100_employment_income', '2000.00', 'PENDING'),
  // decided: not listed
  fact('ffff0004', D_T1, 't1.line_26000_taxable_income', '79640.00', 'APPROVED'),
  // a SIN: never read, never shown, counted in a note
  fact('ffff0005', D_T1, 't1.identification.sin', A_SIN, 'PENDING'),
  // a value shaped like a SIN on an ordinary line: listed hidden, decided in WealFlow only
  fact('ffff0006', D_T1, 't1.line_12000_taxable_dividends', '123,456,789', 'PENDING'),
  // held, with the reader's reason (and HTML in it, shown as text)
  fact('ffff0007', D_T1, 't1.line_30000_basic_personal_amount', '15705', 'PENDING', { holdReason: `Read as 15,705. One digit is smudged. ${HTML_VALUE}`, pageNumber: 2 }),
  // a plain blank line: an outcome already, not a line to check
  fact('ffff0008', D_T1, 't1.line_12100_interest', null, 'PENDING', { extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' }),
  // on a document still being read: not listed
  fact('ffff0009', D_READING, 'noa.net_income', '1.00', 'PENDING'),
  // the company's T2: one line to check, and a business number never read
  fact('ffff000a', D_T2, 't2_schedule_50.t2_line_300', '142600.00', 'PENDING'),
  fact('ffff000b', D_T2, 't2.business_number', ['12345', '6789RT0001'].join(''), 'PENDING'),
  // nothing read and no blank state: open, but only a Fix can decide it (#1220)
  fact('ffff000c', D_T1, 't1.line_13000_other_income', null, 'PENDING'),
  // a SIN read one digit per box on an ordinary line: hidden like the plain one
  fact('ffff000d', D_T1, 't1.line_12900_rrsp_income', '1 2 3 4 5 6 7 8 9', 'PENDING'),
];

const FIELDS: Record<string, string[]> = {
  people: ['id', 'name', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'title', 'person', 'company', 'status', 'documentFamily', 'year'],
  extractedFacts: ['id', 'person', 'company', 'extractedDocument', 'status', 'fieldName', 'extractedValue', 'editedValue', 'pageNumber', 'createdAt', 'valueYear', 'valueYearBasis', 'holdReason', 'extractionState', 'subject'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'status', 'personId', 'companyId'],
  extractedFacts: ['id', 'status', 'personId', 'companyId', 'extractedDocumentId', 'extractionState', 'holdReason', 'fieldName', 'extractedValue', 'editedValue'],
};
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
    // a dotted field (name.firstName) reads inside the record
    const actualOf = (record: Row): unknown => field.split('.').reduce<unknown>((value, part) => (typeof value === 'object' && value !== null ? (value as Row)[part] : undefined), record) ?? null;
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
  const methods: string[] = [];
  const facts = [...FACTS, ...(options.facts ?? [])];
  const collections: Record<string, Row[]> = { people: PEOPLE, companies: COMPANIES, extractedDocuments: [...DOCUMENTS, ...(options.documents ?? [])], extractedFacts: facts };
  const server = createServer(async (request, response) => {
    urls.push(request.url ?? '');
    methods.push(request.method ?? '');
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
  return { url: `http://127.0.0.1:${port}`, urls, methods, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

const contextFor = (apiUrl: string, demo = false): ServerContext => {
  const config = { apiUrl, stateDir: STATE_DIR, ...(demo ? { demo: true } : {}) } as unknown as WealFlowConfig;
  return { config, stateDir: STATE_DIR, crm: createCrmClient(config), checkProvider: async () => ({}) as never, isStateDirWritable: () => true };
};

const NO_DEMO = {};
const DEMO = { WEALFLOW_MCP_DEMO: '1' };

// The handlers read process.env; these runs make sure the demo flag is off (or on) for their length.
const withDemoEnv = async <T>(on: boolean, work: () => Promise<T>): Promise<T> => {
  const saved = process.env.WEALFLOW_MCP_DEMO;
  if (on) process.env.WEALFLOW_MCP_DEMO = '1';
  else delete process.env.WEALFLOW_MCP_DEMO;
  try {
    return await work();
  } finally {
    if (saved === undefined) delete process.env.WEALFLOW_MCP_DEMO;
    else process.env.WEALFLOW_MCP_DEMO = saved;
  }
};

type Summary = [string, string, string, string, Array<[string | null, string, boolean]>, boolean, boolean];
const summary = (list: CheckList): Summary[] => list.rows.map((row) =>
  [row.client, row.document, row.code, row.name, row.years.map((year): [string | null, string, boolean] => [year.year, year.value, year.open]), row.held, row.hidden]);

const keyOf = (result: { _meta?: Record<string, unknown> }): string => String(result._meta?.[PAGE_TOKEN_KEY]);

// ---------- tools ----------

test('Check values is on with WEALFLOW_MCP_PAGES=1 or demo mode; the model sees its opener, the load and save tools are page only', () => {
  assert.ok(!enabledPages({}).includes(CHECK_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(CHECK_PAGE));
  assert.ok(enabledPages(DEMO).includes(CHECK_PAGE));
  const tools = pageToolDefinitions([CHECK_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [CHECK_OPEN_TOOL]);
  for (const name of [CHECK_LOAD_TOOL, CHECK_SAVE_TOOL]) {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool !== undefined && isAppOnly(tool), `${name} is page only`);
  }
  assert.equal(tools.find((tool) => tool.name === CHECK_OPEN_TOOL)?._meta.ui.resourceUri, CHECK_PAGE_URI);
  // Today's button asks "Open WealFlow Check values."; the opener says it is that page (and still answers to the
  // dashboard's name, Check answers, for an advisor who types that)
  assert.ok(TODAY_ASKS.check.includes('Check values'));
  assert.ok(CHECK_PAGE.opener.description.startsWith('Open Check answers in the chat (the Check values page)'));
});

test('with the CRM, only the open lines are listed: code + name + value, a line\'s two years in one row, no SIN', async () => {
  const crm = await startFakeCrm();
  try {
    const context = contextFor(crm.url);
    const list = await loadCheckList(context.config, undefined, undefined, NO_DEMO);
    assert.deepEqual(summary(list), [
      // held first, as Check answers lists them; then the page's order
      ['Avery Example', 'T1 2025', '30000', 'Basic personal amount', [[null, '$15,705', true]], true, false],
      ['Avery Example', 'T1 2025', '15000', 'Total income', [[null, '$84,210', true]], false, false],
      ['Avery Example', 'T1 2025', '10100', 'Employment income', [['2024', '$1,000', true], ['2025', '$2,000', true]], false, false],
      ['Avery Example', 'T1 2025', '12000', 'Taxable amount of dividends (eligible and other than eligible) from taxable Canadian corporations', [[null, 'Hidden: looks like a SIN', true]], false, true],
      ['Avery Example', 'T1 2025', '13000', 'Other Income', [[null, 'Blank', true]], false, false],
      ['Avery Example', 'T1 2025', '12900', 'Registered retirement savings plan (RRSP) income', [[null, 'Hidden: looks like a SIN', true]], false, true],
      ['Example Holdings Ltd', 'T2 2025', '300', 'Net income or loss for income tax purposes', [[null, '$142,600', true]], false, false],
    ]);
    assert.equal(list.rows[0].reason, `Read as 15,705. One digit is smudged. ${HTML_VALUE}`);
    assert.deepEqual(list.notes, ['2 lines with a SIN or business number are checked in WealFlow only, never in the chat.']);
    assert.equal(list.saving, 'not-connected');
    // every line Check answers counts has an outcome here: a row, or the note; the total is Today's count
    const waiting = (await context.crm.overview()).factsWaiting;
    assert.equal(list.rows.length + 2, waiting);
    assert.equal(list.total, waiting);
    assert.ok(checkSummary(list).startsWith(`Check values: ${waiting} lines to check`));
    assert.ok(!checkSummary(list).includes('approves or fixes each line there'), 'real mode never says the chat saves');
    // nothing read: open, Fix only
    const nothingRead = list.rows.find((row) => row.code === '13000');
    assert.equal(nothingRead?.empty, true);
    assert.deepEqual(nothingRead?.years.map((year) => [year.value, year.empty, year.amount]), [['Blank', true, false]]);
    assert.ok(list.rows.filter((row) => row.code !== '13000').every((row) => row.empty === false));
    // the SIN's and the business number's values are never asked for; nothing is written
    const valueReads = crm.urls.map(decodeURIComponent).filter((url) => /fields=[^&]*Value/.test(url));
    assert.ok(valueReads.length > 0);
    for (const url of valueReads) {
      assert.ok(!url.includes(F_SIN) && !url.includes(F_BN), 'no SIN or business number value asked');
    }
    assert.ok(crm.methods.every((method) => method === 'GET'));
    assert.ok(!SIN_SHAPED.test(JSON.stringify(list)), 'nothing SIN-shaped in the list');
  } finally {
    await crm.stop();
  }
});

test('the model sees counts only; the page-only tools refuse a call without the page key; answers are masked', async () => {
  const crm = await startFakeCrm();
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const opened = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, {}, context);
      assert.equal(opened.content[0].text, `Check values: 9 lines to check (7 of them on the page). The page is open in the chat. Saving from the chat isn't connected yet, so the advisor approves or fixes the lines in WealFlow's Check answers.`);
      assert.deepEqual(opened.structuredContent, { [PAGE_TOKEN_DATA_KEY]: keyOf(opened) }, 'the page key and nothing else');
      for (const [name, args] of [[CHECK_LOAD_TOOL, {}], [CHECK_SAVE_TOOL, { decisions: JSON.stringify([{ factId: F_15000, action: 'approve' }]) }]] as const) {
        const asModel = await handlePageToolCall([CHECK_PAGE], name, { ...args }, context);
        assert.equal(asModel.isError, true, `${name} without the page key is refused`);
        const badKey = await handlePageToolCall([CHECK_PAGE], name, { ...args, pageToken: 'made-up' }, context);
        assert.equal(badKey.isError, true, `${name} with a made-up key is refused`);
      }
      const loaded = await handlePageToolCall([CHECK_PAGE], CHECK_LOAD_TOOL, { pageToken: keyOf(opened) }, context);
      assert.equal(loaded.isError, undefined);
      assert.equal((loaded.structuredContent as CheckList).rows.length, 7);
      assert.ok(!SIN_SHAPED.test(JSON.stringify(loaded)), 'masked');
      assert.ok(!JSON.stringify(loaded).includes(A_SIN));
    });
  } finally {
    await crm.stop();
  }
});

test('opened for one client, the page reads only that client\'s lines', async () => {
  const crm = await startFakeCrm();
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const opened = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, { client: 'Example Holdings' }, context);
      assert.equal(opened.content[0].text, `Check values for Example Holdings Ltd: 2 lines to check (1 of them on the page). The page is open in the chat. Saving from the chat isn't connected yet, so the advisor approves or fixes the lines in WealFlow's Check answers.`);
      assert.deepEqual(opened.structuredContent, { clientKind: 'company', clientId: C_ACME, [PAGE_TOKEN_DATA_KEY]: keyOf(opened) });
      const loaded = await handlePageToolCall([CHECK_PAGE], CHECK_LOAD_TOOL, { clientKind: 'company', clientId: C_ACME, pageToken: keyOf(opened) }, context);
      const list = loaded.structuredContent as CheckList;
      assert.equal(list.client, 'Example Holdings Ltd');
      assert.deepEqual(list.rows.map((row) => row.code), ['300']);
      const none = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, { client: 'Nobody' }, context);
      assert.match(String(none.content[0].text), /^No client matches that name/);
      // #1372: words that name no client are not the client the page was opened for
      const bad = await handlePageToolCall([CHECK_PAGE], CHECK_LOAD_TOOL, { clientKind: 'person', clientId: 'not-an-id', pageToken: keyOf(opened) }, context);
      assert.deepEqual([bad.isError, bad.content[0].text], [true, CHECK_OTHER_CLIENT]);
    });
  } finally {
    await crm.stop();
  }
});

test('with the CRM, saving is not connected yet: it changes nothing, calls nothing and says so', async () => {
  const crm = await startFakeCrm();
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const opened = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, {}, context);
      const before = crm.urls.length;
      for (const decisions of [[{ factId: F_15000, action: 'approve' }], [{ factId: F_10100_2025, action: 'edit', value: '2,100' }]]) {
        const saved = await handlePageToolCall([CHECK_PAGE], CHECK_SAVE_TOOL, { decisions: JSON.stringify(decisions), pageToken: keyOf(opened) }, context);
        assert.deepEqual(saved.structuredContent, { saved: false, message: SAVE_NOT_CONNECTED, decided: [] });
        assert.equal(saved.content[0].text, SAVE_NOT_CONNECTED);
      }
      assert.equal(crm.urls.length, before, 'no CRM request at all for a save');
      assert.ok(crm.methods.every((method) => method === 'GET'));
    });
  } finally {
    await crm.stop();
  }
});

test('demo: the Chen family\'s open lines; Approve and Fix change only the demo list; the CRM is never called', async () => {
  const crm = await startFakeCrm();
  resetDemoDecisions();
  try {
    const { config } = contextFor(crm.url, true);
    const first = await loadCheckList(config, undefined, undefined, DEMO);
    assert.deepEqual(first.rows.map((row) => [row.client, row.document, row.code, row.name, row.years.map((year) => year.value)]), [
      ['Chen Holdings Ltd', 'T2 2025', '300', 'Net income or loss for income tax purposes', ['$142,600']],
      ['Lin Chen', 'T1 2025', '15000', 'Total income', ['$61,480']],
      ['Lin Chen', 'T1 2025', '26000', 'Taxable income', ['$58,060']],
      ['Wei Chen', 'T1 2025', '26000', 'Taxable income', ['$79,640']],
    ]);
    assert.equal(first.saving, 'demo');
    const [holdings, , , wei] = first.rows;
    const approved = await saveCheckDecisions(config, [{ factId: holdings.years[0].factId, action: 'approve' }], DEMO);
    assert.deepEqual(approved, { saved: true, message: 'Approved 1 value. Demo: only this list changed, nothing in WealFlow.', decided: [{ factId: holdings.years[0].factId, how: 'approved', value: '$142,600' }] });
    const fixed = await saveCheckDecisions(config, [{ factId: wei.years[0].factId, action: 'edit', value: '$79,460' }], DEMO);
    assert.deepEqual(fixed.decided, [{ factId: wei.years[0].factId, how: 'changed', value: '$79,460' }]);
    assert.equal(fixed.saved, true);
    // what the demo list now holds: an approval, and the advisor's value stored as an edit
    assert.deepEqual(demoDecisionFor(holdings.years[0].factId), { status: 'APPROVED', editedValue: null });
    assert.deepEqual(demoDecisionFor(wei.years[0].factId), { status: 'EDITED', editedValue: '79460.00' });
    const after = await loadCheckList(config, undefined, undefined, DEMO);
    assert.deepEqual(after.rows.map((row) => [row.client, row.code]), [['Lin Chen', '15000'], ['Lin Chen', '26000']], 'decided lines leave the list');
    const again = await saveCheckDecisions(config, [{ factId: wei.years[0].factId, action: 'approve' }], DEMO);
    assert.deepEqual(again, { saved: false, message: NOT_WAITING, decided: [] }, 'a decided line is not decided twice');
    const scoped = await loadCheckList(config, { kind: 'person', id: DEMO_IDS.lin }, 'Lin Chen', DEMO);
    assert.deepEqual(scoped.rows.map((row) => row.code), ['15000', '26000']);
    assert.equal(crm.urls.length, 0, 'no request reached the CRM');
  } finally {
    resetDemoDecisions();
    await crm.stop();
  }
});

// #1343: Fix on an amount line takes a number only.
const NUMBERS: Array<[string, string]> = [['$61,000', '61000.00'], ['61000', '61000.00'], ['61,000', '61000.00'], ['61,000.50', '61000.50'], ['-1,200', '-1200.00'], ['$61000', '61000.00'], ['61 000', '61000.00'], ['1,234,567.89', '1234567.89']];
// #1343 review: a comma that does not split thousands is not a number ("61,00" was saved as $6,100)
const MISPLACED_COMMAS = ['61,00', '1,23', '610,00', '61,000,50', '6,1000', '1,2,3', ',61000', '61000,'];
const NOT_NUMBERS = ['sixty one thousand', 'Sixty-one thousand dollars', '61k', 'about 61,000', '61,000 dollars', '$61,000.505', 'N/A', '(1,200)', '61.000,50', '6l,000', ...MISPLACED_COMMAS];

test('#1343: Fix on an amount line saves a number however it is written, and refuses words with what to type', async () => {
  resetDemoDecisions();
  try {
    const { config } = contextFor('http://127.0.0.1:9', true);
    const list = await loadCheckList(config, undefined, undefined, DEMO);
    const income = list.rows.find((row) => row.name === 'Total income');
    const taxable = list.rows.find((row) => row.name === 'Taxable income');
    assert.ok(income && taxable && income.years[0].amount);
    const factId = income.years[0].factId;
    for (const value of NOT_NUMBERS) {
      assert.deepEqual(await saveCheckDecisions(config, [{ factId, action: 'edit', value }], DEMO), { saved: false, message: notANumber('Total income'), decided: [] }, value);
    }
    assert.equal(notANumber('Total income'), 'Total income needs a number, like 61000, $61,000 or 61,000.50 (a minus sign in front for a negative). Nothing was changed.');
    // one word among good fixes refuses the whole save
    const mixed = [{ factId: taxable.years[0].factId, action: 'edit' as const, value: '58,600' }, { factId, action: 'edit' as const, value: 'sixty one thousand' }];
    assert.deepEqual(await saveCheckDecisions(config, mixed, DEMO), { saved: false, message: notANumber('Total income'), decided: [] });
    assert.equal(demoDecisionFor(factId), undefined, 'nothing changed');
    assert.equal(demoDecisionFor(taxable.years[0].factId), undefined, 'nothing changed');
    // a SIN typed as a number still gets the SIN answer, first
    for (const value of ['046 454 286', '046-454-286', '046,454,286', 'SIN 046 454 286']) {
      assert.deepEqual(await saveCheckDecisions(config, [{ factId, action: 'edit', value }], DEMO), { saved: false, message: SIN_EDIT_REFUSED, decided: [] }, value);
    }
    // every way of writing a number saves, stored as plain digits and cents
    for (const [value, stored] of NUMBERS) {
      resetDemoDecisions();
      const fixed = await saveCheckDecisions(config, [{ factId, action: 'edit', value }], DEMO);
      assert.equal(fixed.saved, true, value);
      assert.deepEqual(demoDecisionFor(factId), { status: 'EDITED', editedValue: stored }, value);
    }
  } finally {
    resetDemoDecisions();
  }
});

test('#1343: a line not known as money is a number line when any year reads as a number; a line read as text takes text', () => {
  const list = fixture();
  const twoYears = list.rows.find((row) => row.code === '10100');
  assert.ok(twoYears);
  // a count: not money by its field, but the 2025 value reads as a number, so the blank 2024 one takes a number too
  Object.assign(twoYears, { code: '30499', name: 'Number of children', money: false });
  twoYears.years[0] = { ...twoYears.years[0], value: 'Blank', empty: true, amount: false };
  assert.equal(refusalFor(list, [{ factId: fid('0002'), action: 'edit', value: 'two' }]), needsANumber('Number of children'));
  assert.equal(needsANumber('Number of children'), 'Number of children needs a number. Nothing was changed.');
  assert.equal(refusalFor(list, [{ factId: fid('0002'), action: 'edit', value: '3' }]), null);
  // a line whose values all read as text (a note, a name) still takes text
  list.rows.push({ id: fid('0007'), client: 'Lin Chen', document: 'T1 2025', code: '', name: 'Identification note', years: [{ factId: fid('0007'), year: null, value: 'Moved in May', open: true, empty: false, amount: false }], held: false, hidden: false, empty: false, money: false });
  assert.equal(refusalFor(list, [{ factId: fid('0007'), action: 'edit', value: 'Moved in June' }]), null);
  // and a misplaced comma on a text line is text, stored as typed, never turned into a number
  assert.equal(refusalFor(list, [{ factId: fid('0007'), action: 'edit', value: '61,00' }]), null);
  for (const value of MISPLACED_COMMAS) assert.equal(editedText(value), value, value);
});

test('#1343 review: a money line takes a number even when nothing, or "Nil", was read in any year', () => {
  const list = fixture();
  const income = list.rows.find((row) => row.code === '10100');
  assert.ok(income);
  for (const value of ['Blank', 'Nil', 'N/A']) {
    income.years = income.years.map((year) => ({ ...year, value, empty: value === 'Blank', amount: false }));
    assert.equal(refusalFor(list, [{ factId: fid('0002'), action: 'edit', value: 'sixty one thousand' }]), notANumber('Employment income'), value);
    assert.equal(refusalFor(list, [{ factId: fid('0003'), action: 'edit', value: '61,00' }]), notANumber('Employment income'), value);
    assert.equal(refusalFor(list, [{ factId: fid('0002'), action: 'edit', value: '$61,000' }]), null, value);
  }
});

test('#1343 review: a money line is known by its field: key figures and the T1 line book\'s dollar lines, not names, counts or codes', () => {
  const money: Array<[string, string]> = [
    ['t1.line_15000_total_income', 'T1'], ['t1.line_23600', 'T1'], ['t1.line_10100_employment_income', 'T1'], ['t1.line_15000.on_worksheet', 'T1'],
    ['noa.total_income', 'NOA'], ['noa.rrsp_deduction_limit', 'NOA'], ['noa.line_15000_total_income', 'NOA'],
    ['t2_schedule_50.t2_line_300', 'T2'], ['t2_schedule_50.t2_line_770', 'T2'],
  ];
  for (const [field, family] of money) assert.equal(isMoneyLine(field, family), true, field);
  const notMoney: Array<[string, string]> = [
    ['t1.identification.first_name', 'T1'], ['t1.identification.city', 'T1'], ['t1.line_30499_number_of_children', 'T1'], ['t1.line_26600', 'T1'],
    ['noa.kind', 'NOA'], ['t2_schedule_50.tax_year_end', 'T2'], ['t2_schedule_50.parties.raw_name', 'T2'], ['t4.box_14', 'T4'],
    // a key figure of another kind of form is not this form's
    ['noa.total_income', 'T1'],
  ];
  for (const [field, family] of notMoney) assert.equal(isMoneyLine(field, family), false, field);
});

// The demo's own family, with more open lines on Wei's T1: a key figure and a book money line with nothing (or "Nil")
// read, a count read as a number, a text line with nothing read and one read as a place.
const NET_BLANK = fakeId('7777010a');
const EMPLOYMENT_NIL = fakeId('7777010b');
const CHILDREN = fakeId('7777010c');
const CITY_BLANK = fakeId('7777010d');
const CITY = fakeId('7777010e');
const withMoneyLines = async (): Promise<ClientSource> => {
  const t1 = (await DEMO_CLIENT_SOURCE.documents('person', DEMO_IDS.wei)).find((document) => document.documentFamily === 'T1' && document.year === 2025);
  assert.ok(t1);
  const line = (id: string, fieldName: string, extractedValue: string) => ({
    id, extractedDocumentId: t1.id, fieldName, extractedValue, editedValue: null, status: 'PENDING', holdReason: null, valueYear: null, valueYearBasis: 'DOCUMENT', subject: 'HOLDER',
  });
  return {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, search) => {
      const facts = await DEMO_CLIENT_SOURCE.facts(kind, owner, search);
      return owner !== DEMO_IDS.wei ? facts : [
        ...facts,
        line(NET_BLANK, 't1.line_23600_net_income', ''),
        line(EMPLOYMENT_NIL, 't1.line_10100_employment_income', 'Nil'),
        line(CHILDREN, 't1.line_30499_number_of_children', '2'),
        line(CITY_BLANK, 't1.identification.city', ''),
        line(CITY, 't1.identification.prior_city', 'Burnaby'),
      ];
    },
  };
};

test('#1343 review: on the real save path, a blank or "Nil" money line refuses words and takes a number; a count asks for a number; a text line takes text', async () => {
  resetDemoDecisions();
  try {
    const { config } = contextFor('http://127.0.0.1:9', true);
    const source = await withMoneyLines();
    const list = await loadCheckList(config, undefined, undefined, DEMO, undefined, source);
    const rowWith = (factId: string) => list.rows.find((row) => row.years.some((year) => year.factId === factId));
    const net = rowWith(NET_BLANK);
    const nil = rowWith(EMPLOYMENT_NIL);
    const children = rowWith(CHILDREN);
    assert.ok(net && nil && children && rowWith(CITY_BLANK) && rowWith(CITY));
    assert.deepEqual([net.money, net.years.some((year) => year.amount), nil.money, nil.years.some((year) => year.amount)], [true, false, true, false]);
    assert.deepEqual([children.money, children.years[0].amount, rowWith(CITY_BLANK)?.money, rowWith(CITY)?.money], [false, true, false, false]);
    const save = (factId: string, value: string) => saveCheckDecisions(config, [{ factId, action: 'edit', value }], DEMO, source);
    for (const [factId, row] of [[NET_BLANK, net], [EMPLOYMENT_NIL, nil]] as const) {
      for (const value of ['sixty one thousand', '61,00']) {
        assert.deepEqual(await save(factId, value), { saved: false, message: notANumber(row.name), decided: [] }, `${row.name} ${value}`);
      }
      assert.equal(demoDecisionFor(factId), undefined, 'nothing changed');
      assert.equal((await save(factId, '$61,000')).saved, true);
      assert.deepEqual(demoDecisionFor(factId), { status: 'EDITED', editedValue: '61000.00' });
    }
    assert.deepEqual(await save(CHILDREN, 'two'), { saved: false, message: needsANumber(children.name), decided: [] });
    assert.equal((await save(CHILDREN, '3')).saved, true);
    // text lines take text, with or without a value read; a misplaced comma there is stored as typed
    assert.equal((await save(CITY_BLANK, 'Vancouver')).saved, true);
    assert.deepEqual(demoDecisionFor(CITY_BLANK), { status: 'EDITED', editedValue: 'Vancouver' });
    assert.equal((await save(CITY, '61,00')).saved, true);
    assert.deepEqual(demoDecisionFor(CITY), { status: 'EDITED', editedValue: '61,00' });
  } finally {
    resetDemoDecisions();
  }
});

test('#1343: the page shows the server\'s answer when a Fix is not a number, and keeps the Fix box open', async () => {
  const refuse = () => answerData({ saved: false, message: notANumber('Taxable income'), decided: [] });
  const { page, settle, button, rowOf } = runCheck(pageAnswers(refuse));
  await settle();
  (rowOf('26000')?.all().find((node) => node.textContent === 'Fix'))?.listeners.click();
  await settle();
  const input = rowOf('26000')?.all().find((node) => node.tagName === 'input');
  assert.ok(input);
  input.value = 'sixty one thousand';
  button('Save').listeners.click();
  await settle();
  assert.ok(page.textContent.includes('Taxable income needs a number, like 61000, $61,000 or 61,000.50'));
  assert.ok(rowOf('26000')?.all().some((node) => node.tagName === 'input'), 'the Fix box stays open to type again');
});

test('a fix shaped like a SIN is refused; a malformed decision list is refused whole', async () => {
  resetDemoDecisions();
  const { config } = contextFor('http://127.0.0.1:9', true);
  const list = await loadCheckList(config, undefined, undefined, DEMO);
  const factId = list.rows[0].years[0].factId;
  for (const value of ['046 454 286', '046-454-286', '046,454,286']) {
    assert.deepEqual(await saveCheckDecisions(config, [{ factId, action: 'edit', value }], DEMO), { saved: false, message: SIN_EDIT_REFUSED, decided: [] });
  }
  assert.equal((await loadCheckList(config, undefined, undefined, DEMO)).rows.length, list.rows.length, 'nothing changed');
  const bad = [
    'not json',
    '[]',
    JSON.stringify([{ factId: 'x', action: 'approve' }]),
    JSON.stringify([{ factId, action: 'approve' }, { factId, action: 'approve' }]),
    JSON.stringify([{ factId, action: 'delete' }]),
    JSON.stringify([{ factId, action: 'edit', value: '  ' }]),
    JSON.stringify(Array.from({ length: 101 }, (_, index) => ({ factId: fakeId(`eeee${String(index).padStart(4, '0')}`), action: 'approve' }))),
  ];
  for (const raw of bad) assert.throws(() => parseDecisions(raw), Error, raw.slice(0, 40));
  assert.deepEqual(parseDecisions(JSON.stringify([{ factId: factId.toUpperCase(), action: 'edit', value: ' 12 ' }])), [{ factId, action: 'edit', value: '12' }]);
});

test('over stdio in demo mode: the page is served, open, load and save work, and the CRM is never called', async () => {
  const crm = await startFakeCrm();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url, WEALFLOW_STATE_DIR: join(tmpdir(), `wf-check-${process.pid}-${Date.now()}`) });
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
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
  type Result = { structuredContent: Record<string, unknown>; _meta: Record<string, string>; isError?: boolean };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
    const tools = ((await request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.ok(tools.some((tool) => tool.name === CHECK_OPEN_TOOL));
    assert.deepEqual(tools.find((tool) => tool.name === CHECK_SAVE_TOOL)?._meta?.ui?.visibility, ['app']);
    const read = (await request('resources/read', { uri: CHECK_PAGE_URI })).result as { contents: Array<{ mimeType: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const opened = (await request('tools/call', { name: CHECK_OPEN_TOOL, arguments: {} })).result as Result;
    const pageToken = opened._meta[PAGE_TOKEN_KEY];
    const loaded = (await request('tools/call', { name: CHECK_LOAD_TOOL, arguments: { pageToken } })).result as Result;
    const rows = (loaded.structuredContent as unknown as CheckList).rows;
    assert.equal(rows.length, 4);
    const decisions = JSON.stringify([{ factId: rows[0].years[0].factId, action: 'approve' }]);
    const saved = (await request('tools/call', { name: CHECK_SAVE_TOOL, arguments: { decisions, pageToken } })).result as Result;
    assert.equal(saved.structuredContent.saved, true);
    const reloaded = (await request('tools/call', { name: CHECK_LOAD_TOOL, arguments: { pageToken } })).result as Result;
    assert.equal((reloaded.structuredContent as unknown as CheckList).rows.length, 3);
    assert.equal(crm.urls.length, 0, 'demo mode never called the CRM');
    assert.ok(!stderr.includes('$') && !/\d{2},\d{3}/.test(stderr), 'no value in stderr');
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
  listeners: Record<string, (event?: unknown) => void> = {};
  static focusedNode: FakeNode | null = null;
  className = '';
  disabled = false;
  value = '';
  focused = false;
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
    if (name === 'value') this.value = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, handler: (event?: unknown) => void): void {
    this.listeners[type] = handler;
  }
  click(): void {
    if (!this.disabled) this.listeners.click?.();
  }
  key(key: string): void {
    this.listeners.keydown?.({ key, preventDefault: () => {} });
  }
  focus(): void {
    this.focused = true;
    FakeNode.focusedNode = this;
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

type ToolCall = { name: string; arguments: Record<string, unknown> };
type Answer = (call: ToolCall) => unknown;
const KEY_RESULT = { content: [], _meta: { [PAGE_TOKEN_KEY]: 'key-from-opener' } };

const runCheck = (answer: Answer, opened: Record<string, unknown> = KEY_RESULT) => {
  const page = new FakeNode('main');
  const calls: ToolCall[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        const reply = (result: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result } });
        if (message.method === 'ui/initialize') reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: { message: { text: {} } }, hostContext: {} });
        if (message.method === 'ui/notifications/initialized') onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: opened } });
        if (message.method === 'tools/call') {
          const call = message.params as ToolCall;
          calls.push(call);
          reply(answer(call));
        }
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
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, Date, JSON, isFinite });
  for (const script of [...CHECK_PAGE.html().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])) vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const buttons = () => page.all().filter((node) => node.tagName === 'button');
  const button = (label: string, index = 0) => {
    const found = buttons().filter((node) => node.textContent === label)[index];
    assert.ok(found, `button ${label}`);
    return found;
  };
  const rowOf = (code: string) => page.all().find((node) => node.tagName === 'li' && node.all().some((child) => child.className === 'code' && child.textContent === code));
  return { page, calls, sent, settle, buttons, button, rowOf };
};

const answerData = (data: unknown) => ({ content: [{ type: 'text', text: 'list' }], structuredContent: data });

const fid = (tag: string): string => fakeId(`9999${tag}`);
const FIXTURE: CheckList = {
  rows: [
    { id: fid('0001'), client: 'Wei Chen', document: 'T1 2025', code: '30000', name: 'Basic personal amount', years: [{ factId: fid('0001'), year: null, value: '$15,705', open: true, empty: false, amount: true }], reason: `Read as 15,705. One digit is smudged. ${HTML_VALUE}`, held: true, hidden: false, empty: false, money: true },
    { id: fid('0002'), client: 'Wei Chen', document: 'T1 2025', code: '10100', name: 'Employment income', years: [{ factId: fid('0002'), year: '2024', value: '$1,000', open: true, empty: false, amount: true }, { factId: fid('0003'), year: '2025', value: '$2,000', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false, money: true },
    { id: fid('0004'), client: 'Wei Chen', document: 'T1 2025', code: '12000', name: 'Taxable dividends', years: [{ factId: fid('0004'), year: null, value: 'Hidden: looks like a SIN', open: true, empty: false, amount: false }], held: false, hidden: true, empty: false, money: true },
    { id: fid('0005'), client: 'Lin Chen', document: 'T1 2025', code: '26000', name: 'Taxable income', years: [{ factId: fid('0005'), year: null, value: '$58,060', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false, money: true },
  ],
  total: 5,
  notes: ['1 line with a SIN or business number is checked in WealFlow only, never in the chat.'],
  saving: 'demo',
};
const fixture = (): CheckList => JSON.parse(JSON.stringify(FIXTURE)) as CheckList;

// What the demo save answers: every value it was sent, as saved.
const demoSave = (call: ToolCall) => {
  const decisions = JSON.parse(String(call.arguments.decisions)) as Array<{ factId: string; action: string; value?: string }>;
  return answerData({ saved: true, message: 'Saved. Demo: only this list changed, nothing in WealFlow.', decided: decisions.map((item) => ({ factId: item.factId, how: item.action === 'edit' ? 'changed' : 'approved', value: item.action === 'edit' ? `$${item.value}` : '$x' })) });
};
const pageAnswers = (save: Answer = demoSave, list: () => unknown = () => answerData(fixture())): Answer => (call) => (call.name === CHECK_LOAD_TOOL ? list() : save(call));

test('the page lists each line as code, name and value; two years in one row; a reason as text; no element from data', async () => {
  const { page, calls, settle, buttons, rowOf } = runCheck(pageAnswers());
  await settle();
  const text = page.textContent;
  assert.ok(text.includes('Check values'));
  assert.ok(text.includes('4 lines to check'));
  assert.ok(rowOf('10100')?.textContent.includes('Employment income'));
  assert.ok(rowOf('10100')?.textContent.includes('Wei Chen · T1 2025'));
  assert.ok(rowOf('10100')?.textContent.includes('2024$1,000'));
  assert.ok(rowOf('10100')?.textContent.includes('2025$2,000'));
  assert.equal(page.all().filter((node) => node.tagName === 'li').length, 4, 'one row per line, its two years in it');
  assert.ok(rowOf('30000')?.textContent.includes(`Read as 15,705. One digit is smudged. ${HTML_VALUE}`), 'HTML in data shows as text');
  assert.ok(!page.all().some((node) => ['img', 'a', 'script', 'iframe'].includes(node.tagName)), 'no element made from data, no link, no image');
  // the hidden row has no buttons; it is decided in WealFlow
  assert.ok(rowOf('12000')?.textContent.includes('Check this line in WealFlow.'));
  assert.ok(!rowOf('12000')?.all().some((node) => node.tagName === 'button'));
  assert.deepEqual(buttons().map((button) => button.textContent), ['Approve 2 lines', 'Approve', 'Fix', 'Reject', 'Approve', 'Fix', 'Reject', 'Approve', 'Fix', 'Reject']);
  // before anything is pressed, the head says which lines Approve all leaves
  assert.ok(page.all().find((node) => node.className === 'head')?.textContent.includes('2 lines are decided on their own: 1 with a reason, 1 to check in WealFlow.'));
  assert.deepEqual(buttons().filter((button) => button.className === 'pri').length, 1, 'one primary action');
  assert.ok(text.includes('1 line with a SIN or business number is checked in WealFlow only'));
  assert.deepEqual(calls.map((call) => call.name), [CHECK_LOAD_TOOL]);
  assert.equal(calls[0].arguments.pageToken, 'key-from-opener');
  assert.ok(!/NaN|undefined|null/.test(text));
});

test('Approve sends the row\'s open values, marks the row approved and lowers the count', async () => {
  const { page, calls, settle, button, rowOf } = runCheck(pageAnswers());
  await settle();
  const approveTwoYears = rowOf('10100')?.all().find((node) => node.tagName === 'button' && node.textContent === 'Approve');
  assert.ok(approveTwoYears);
  approveTwoYears.listeners.click();
  await settle();
  const save = calls.find((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(save?.arguments.decisions)), [{ factId: fid('0002'), action: 'approve' }, { factId: fid('0003'), action: 'approve' }]);
  assert.equal(save?.arguments.pageToken, 'key-from-opener');
  assert.match(rowOf('10100')?.textContent ?? '', /Approved · /);
  assert.ok(!rowOf('10100')?.all().some((node) => node.tagName === 'button'), 'a decided row has no buttons');
  assert.ok(page.textContent.includes('3 lines to check'));
  assert.ok(page.textContent.includes('Demo: only this list changed'));
  assert.ok(button('Approve 1 line'));
});

test('Fix opens the row\'s value in place; Save sends the edit; Cancel closes it; nothing leaves the page', async () => {
  const { page, calls, sent, settle, button, rowOf } = runCheck(pageAnswers());
  await settle();
  (rowOf('26000')?.all().find((node) => node.textContent === 'Fix'))?.listeners.click();
  await settle();
  let input = rowOf('26000')?.all().find((node) => node.tagName === 'input');
  assert.ok(input);
  assert.equal(input.value, '58,060');
  assert.ok(input.focused, 'the field takes focus');
  assert.ok(rowOf('26000')?.textContent.includes('Value'));
  button('Cancel').listeners.click();
  await settle();
  assert.ok(!rowOf('26000')?.all().some((node) => node.tagName === 'input'));
  (rowOf('26000')?.all().find((node) => node.textContent === 'Fix'))?.listeners.click();
  await settle();
  input = rowOf('26000')?.all().find((node) => node.tagName === 'input');
  assert.ok(input);
  input.value = '';
  button('Save').listeners.click();
  await settle();
  assert.ok(page.textContent.includes('Type a value to save, or press Cancel.'));
  assert.ok(!calls.some((call) => call.name === CHECK_SAVE_TOOL), 'an empty fix is not sent');
  input.value = '58,600';
  button('Save').listeners.click();
  await settle();
  const save = calls.find((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(save?.arguments.decisions)), [{ factId: fid('0005'), action: 'edit', value: '58,600' }]);
  assert.match(rowOf('26000')?.textContent ?? '', /\$58,600Changed · /);
  // a fix for a two-year row asks for each year
  (rowOf('10100')?.all().find((node) => node.textContent === 'Fix'))?.listeners.click();
  await settle();
  assert.deepEqual(rowOf('10100')?.all().filter((node) => node.tagName === 'label').map((node) => node.textContent), ['2024 value', '2025 value']);
  assert.ok(!sent.some((message) => ['ui/message', 'ui/open-link'].includes(String(message.method))), 'nothing navigates away');
});

test('with the CRM, the page says once at the top that saving is not connected, and offers no Approve, Fix or Approve all', async () => {
  const list = () => answerData({ ...fixture(), saving: 'not-connected' });
  const { page, settle, buttons, calls } = runCheck(pageAnswers(demoSave, list));
  await settle();
  const head = page.all().find((node) => node.className === 'head');
  assert.ok(head?.textContent.includes(SAVING_OFF_NOTE), 'said at the top');
  assert.equal(page.textContent.split(SAVING_OFF_NOTE).length, 2, 'said once');
  assert.deepEqual(buttons().map((button) => button.textContent), [], 'no Approve, Fix or Approve all');
  assert.ok(page.textContent.includes('4 lines to check'));
  assert.ok(page.textContent.includes('$58,060'));
  assert.ok(!calls.some((call) => call.name === CHECK_SAVE_TOOL));
});

test('Approve all approves only the rows with no reason and no hidden value, and says what is left', async () => {
  const { page, calls, settle, button } = runCheck(pageAnswers());
  await settle();
  button('Approve 2 lines').listeners.click();
  await settle();
  const save = calls.find((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(save?.arguments.decisions)).map((item: { factId: string }) => item.factId), [fid('0002'), fid('0003'), fid('0005')]);
  assert.ok(page.textContent.includes('2 lines are left for you to decide one by one.'));
  assert.ok(page.textContent.includes('2 lines to check'));
  assert.ok(!page.all().some((node) => node.className === 'pri'), 'nothing left for Approve all');
});

test('loading, empty and error each show a clear line; Retry and Refresh load again', async () => {
  let answer: unknown = { isError: true, content: [{ type: 'text', text: 'Error: The CRM did not answer within 20 seconds. Nothing was changed.' }] };
  const { page, settle, button, calls } = runCheck(pageAnswers(demoSave, () => answer));
  assert.ok(page.textContent.includes('Connecting to the chat app...'));
  await settle();
  assert.ok(page.textContent.includes('The lines to check could not be loaded: Error: The CRM did not answer within 20 seconds. Nothing was changed.'));
  answer = answerData({ rows: [], total: 0, notes: [], saving: 'demo' });
  button('Retry').listeners.click();
  await settle();
  assert.ok(page.textContent.includes('Nothing to check right now. Lines WealFlow is unsure about show here.'));
  answer = answerData(fixture());
  button('Refresh').listeners.click();
  await settle();
  assert.ok(page.textContent.includes('4 lines to check'));
  assert.equal(calls.filter((call) => call.name === CHECK_LOAD_TOOL).length, 3);
});

test('opened for one client, the page asks its load tool for that client; a message from the opener shows as is', async () => {
  const opened = { content: [], structuredContent: { clientKind: 'person', clientId: P_AVERY, [PAGE_TOKEN_DATA_KEY]: 'key-from-data' } };
  const { calls, settle } = runCheck(pageAnswers(), opened);
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].arguments)), { clientKind: 'person', clientId: P_AVERY, pageToken: 'key-from-data' });
  const message = { content: [], _meta: { [PAGE_TOKEN_KEY]: 'k' }, structuredContent: { message: 'No client matches that name.' } };
  const none = runCheck(pageAnswers(), message);
  await none.settle();
  assert.ok(none.page.textContent.includes('No client matches that name.'));
  assert.equal(none.calls.length, 0);
});

test('the Check values page is sealed and builds the page only through the frame helper', () => {
  const html = CHECK_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? '';
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', '<script', '<a ', '<img', '<iframe', 'ui/message', 'ui/open-link']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
});

// ---------- review of #1327 ----------

const SIN_FORMS = [
  '046 454 286',
  '1 2 3 4 5 6 7 8 9',
  '12 345 6789',
  '1234 56789',
  '123     456     789',
  '\uff10\uff14\uff16 \uff14\uff15\uff14 \uff12\uff18\uff16',
  '\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19',
  '12-34-56-789',
  '123\u2212456\u2212789',
  ['1234', '56789'].join(''),
  // #1329 review: dots, brackets, plus signs, zero-width spaces and digits from other scripts (the same helper as Edit)
  ['12', '345', '6789'].join('.'),
  `(${'12'}) ${'345'}-${'6789'}`,
  ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('+'),
  ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('\u200b'),
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => String.fromCharCode(0x0660 + digit)).join(''),
];
const NORMAL_FIXES = ['81,460', '$81,460.00', '1,234,567.89', '-1,265', '0', '12.5', '2024', 'Blank on the form', '+1 604 555 0199', '1979-03-14',
  // #1329 re-review: high-rise addresses the mask on main shows; Check values shows them too (one rule with the mask)
  '1203-10234 89 Ave NW', '#1203 10234 89 Ave NW', 'Suite 300, 10123 99 St NW', '301-10234 89 Ave NW', '1203 - 10234 89 Ave NW',
  'Unit 1203, 10234 89 Ave NW', '2105-10221 104 St NW', '#2302 10136 104 St NW', '1405 9909 104 St NW', '12 Street NE', '3615 49 St NW',
  '1001-1288 W Georgia St', '2502-1111 Alberni St', '1203-11 Bay St', 'PO Box 12345 Stn Main', 'RR 2 Site 5 Box 12', '12345 Range Road 221',
  '1203 12345 107 Ave NW', '5-10234 89 Ave NW', '120-10234 89 Ave NW', '1203-1023 89 Ave NW', '4507-10180 103 St NW', '10234 89 Ave NW, Unit 1203',
  '1203 - 1234 56 Ave', 'Unit 301, 1234 56 Ave', '604-555-0199 ext 12'];

test('a SIN in any spacing, grouping or width looks like a SIN; ordinary amounts do not', () => {
  for (const value of SIN_FORMS) assert.equal(looksLikeSin(value), true, JSON.stringify(value));
  for (const value of NORMAL_FIXES) assert.equal(looksLikeSin(value), false, value);
});

// The demo's own family, with two more open lines on Wei's T1: one read as a SIN one digit per box, one with nothing read.
const HIDDEN_FACT = fakeId('7777000a');
const EMPTY_FACT = fakeId('7777000b');
const withExtraLines = async (): Promise<ClientSource> => {
  const t1 = (await DEMO_CLIENT_SOURCE.documents('person', DEMO_IDS.wei)).find((document) => document.documentFamily === 'T1' && document.year === 2025);
  assert.ok(t1);
  const line = (id: string, fieldName: string, extractedValue: string) => ({
    id, extractedDocumentId: t1.id, fieldName, extractedValue, editedValue: null, status: 'PENDING', holdReason: null, valueYear: null, valueYearBasis: 'DOCUMENT', subject: 'HOLDER',
  });
  return {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, search) => {
      const facts = await DEMO_CLIENT_SOURCE.facts(kind, owner, search);
      return owner === DEMO_IDS.wei ? [...facts, line(HIDDEN_FACT, 't1.line_12900_rrsp_income', '1 2 3 4 5 6 7 8 9'), line(EMPTY_FACT, 't1.line_13000_other_income', '')] : facts;
    },
  };
};

test('the server refuses a SIN typed in any form, a hidden row, an Approve of nothing read, and a fix over 120 characters', async () => {
  resetDemoDecisions();
  try {
    const { config } = contextFor('http://127.0.0.1:9', true);
    const source = await withExtraLines();
    const list = await loadCheckList(config, undefined, undefined, DEMO, undefined, source);
    const hidden = list.rows.find((row) => row.years.some((year) => year.factId === HIDDEN_FACT));
    const empty = list.rows.find((row) => row.years.some((year) => year.factId === EMPTY_FACT));
    assert.ok(hidden?.hidden, 'read one digit per box, the value is hidden');
    assert.ok(!JSON.stringify(list).includes('1 2 3 4 5 6 7 8 9'));
    assert.ok(empty?.empty && empty.years[0].value === 'Blank');
    const open = list.rows.find((row) => !row.hidden && !row.empty)?.years[0].factId ?? '';
    // a SIN typed into Fix, in every form
    for (const value of SIN_FORMS) {
      assert.deepEqual(await saveCheckDecisions(config, [{ factId: open, action: 'edit', value }], DEMO, source), { saved: false, message: SIN_EDIT_REFUSED, decided: [] }, JSON.stringify(value));
    }
    // the hidden row's value can't be approved or fixed from the chat
    for (const decision of [{ factId: HIDDEN_FACT, action: 'approve' as const }, { factId: HIDDEN_FACT, action: 'edit' as const, value: '500' }]) {
      assert.deepEqual(await saveCheckDecisions(config, [decision], DEMO, source), { saved: false, message: NOT_WAITING, decided: [] });
    }
    // nothing read: no Approve, alone or with others; a Fix saves
    assert.deepEqual(await saveCheckDecisions(config, [{ factId: open, action: 'approve' }, { factId: EMPTY_FACT, action: 'approve' }], DEMO, source), { saved: false, message: NO_VALUE_REFUSED, decided: [] });
    assert.equal(demoDecisionFor(open), undefined, 'nothing changed');
    for (const value of NORMAL_FIXES.slice(0, 4)) assert.equal(looksLikeSin(value), false);
    const fixed = await saveCheckDecisions(config, [{ factId: EMPTY_FACT, action: 'edit', value: '$81,460.00' }], DEMO, source);
    assert.equal(fixed.saved, true);
    assert.deepEqual(demoDecisionFor(EMPTY_FACT), { status: 'EDITED', editedValue: '81460.00' });
    // the length limit
    assert.throws(() => parseDecisions(JSON.stringify([{ factId: open, action: 'edit', value: '1'.repeat(121) }])), /1 to 120 characters/);
    assert.equal(parseDecisions(JSON.stringify([{ factId: open, action: 'edit', value: 'x'.repeat(120) }]))[0].value?.length, 120);
  } finally {
    resetDemoDecisions();
  }
});

const withNothingRead = (): CheckList => {
  const list = fixture();
  list.rows.push({ id: fid('0006'), client: 'Lin Chen', document: 'T1 2025', code: '13000', name: 'Other income', years: [{ factId: fid('0006'), year: null, value: 'Blank', open: true, empty: true, amount: false }], held: false, hidden: false, empty: true, money: true });
  list.total += 1;
  return list;
};

test('a line with nothing read has Fix only: no Approve, not in Approve all, and its Fix box opens empty', async () => {
  const { page, calls, settle, button, rowOf } = runCheck(pageAnswers(demoSave, () => answerData(withNothingRead())));
  await settle();
  assert.deepEqual(rowOf('13000')?.all().filter((node) => node.tagName === 'button').map((node) => node.textContent), ['Fix', 'Reject']);
  assert.ok(page.all().find((node) => node.className === 'head')?.textContent.includes('3 lines are decided on their own: 1 with a reason, 1 with no value read, 1 to check in WealFlow.'));
  rowOf('13000')?.all().find((node) => node.tagName === 'button' && node.textContent === 'Fix')?.click();
  await settle();
  const input = rowOf('13000')?.all().find((node) => node.tagName === 'input');
  assert.equal(input?.value, '', 'never "Blank"');
  assert.equal(input?.attrs.inputmode, undefined, 'not an amount: no number keypad');
  button('Cancel').click();
  await settle();
  button('Approve 2 lines').click();
  await settle();
  const save = calls.find((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(save?.arguments.decisions)).map((item: { factId: string }) => item.factId), [fid('0002'), fid('0003'), fid('0005')]);
});

test('keyboard: Enter saves and Escape cancels in the Fix box; focus moves to the next sensible control; times are 24-hour', async () => {
  const { calls, settle, rowOf } = runCheck(pageAnswers());
  await settle();
  const fixOf = (code: string) => rowOf(code)?.all().find((node) => node.tagName === 'button' && node.textContent === 'Fix');
  fixOf('26000')?.click();
  await settle();
  let input = rowOf('26000')?.all().find((node) => node.tagName === 'input');
  assert.equal(input?.attrs.inputmode, 'decimal', 'an amount gets the number keypad');
  assert.equal(FakeNode.focusedNode, input);
  input?.key('Escape');
  await settle();
  assert.ok(!rowOf('26000')?.all().some((node) => node.tagName === 'input'), 'Escape closes the box');
  assert.equal(FakeNode.focusedNode, fixOf('26000'), 'focus goes back to Fix');
  fixOf('26000')?.click();
  await settle();
  input = rowOf('26000')?.all().find((node) => node.tagName === 'input');
  assert.ok(input);
  input.value = '58,600';
  input.key('Enter');
  await settle();
  assert.deepEqual(JSON.parse(String(calls.find((call) => call.name === CHECK_SAVE_TOOL)?.arguments.decisions)), [{ factId: fid('0005'), action: 'edit', value: '58,600' }]);
  assert.match(rowOf('26000')?.textContent ?? '', /Changed · \d{2}:\d{2}$/, '24-hour time, no AM or PM');
  // the last row was decided: focus wraps to the first row with a button
  assert.equal(FakeNode.focusedNode?.textContent, 'Approve');
  assert.ok(rowOf('30000')?.all().includes(FakeNode.focusedNode as FakeNode));
  // after an Approve, focus goes to the next row's first button
  rowOf('30000')?.all().find((node) => node.tagName === 'button' && node.textContent === 'Approve')?.click();
  await settle();
  assert.ok(rowOf('10100')?.all().includes(FakeNode.focusedNode as FakeNode));
});

test('held lines come first across the whole list, not only within a document', async () => {
  resetDemoDecisions();
  const { config } = contextFor('http://127.0.0.1:9', true);
  const source: ClientSource = {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, search) => (await DEMO_CLIENT_SOURCE.facts(kind, owner, search)).map((fact) =>
      fact.fieldName === 't1.line_26000_taxable_income' && owner === DEMO_IDS.wei && fact.status === 'PENDING' ? { ...fact, holdReason: 'Read twice with two values.' } : fact),
  };
  const list = await loadCheckList(config, undefined, undefined, DEMO, undefined, source);
  assert.deepEqual(list.rows.map((row) => [row.client, row.code, row.held]), [
    ['Wei Chen', '26000', true],
    ['Chen Holdings Ltd', '300', false],
    ['Lin Chen', '15000', false],
    ['Lin Chen', '26000', false],
  ]);
});

test('notes: a document cut at 1,000 values says finish it in WealFlow, apart from the note that asks for a reload', async () => {
  const D_LONG = fakeId('dddd0009');
  DOCUMENTS.push({ id: D_LONG, status: 'READY', personId: P_AVERY, companyId: null, title: 'T1 2024', documentFamily: 'T1', year: 2024 });
  const extra = Array.from({ length: 1001 }, (_, index) => fact(`aaa${String(index).padStart(5, '0')}`, D_LONG, `t1.line_${10000 + index}_x`, '1.00', index === 0 ? 'PENDING' : 'APPROVED', { pageNumber: 1 + Math.floor(index / 50) }));
  FACTS.push(...extra);
  const crm = await startFakeCrm();
  try {
    const { config } = contextFor(crm.url);
    const list = await loadCheckList(config, undefined, undefined, NO_DEMO);
    const cut = list.notes.find((note) => note.includes('1,000'));
    assert.ok(cut?.includes("Finish it in WealFlow's Check answers."));
    assert.ok(!cut?.includes('Reload'));
    for (const note of list.notes.filter((one) => one.includes('Reload'))) assert.ok(!note.includes('1,000'));
  } finally {
    await crm.stop();
    FACTS.splice(FACTS.length - extra.length, extra.length);
    DOCUMENTS.pop();
  }
});
