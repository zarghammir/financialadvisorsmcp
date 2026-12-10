// Family tree page (#1308). Ways this could fail:
// - a page-only tool (tree data, Link a person) reaches the model: it must be app-only and need the page key
// - the model is told more than names, relation words, ages and ownership shares (birthdays, ids, values, a SIN)
// - a value with HTML in it runs as HTML on the page, or the script writes to the DOM itself
// - a SIN-shaped value reaches the page or the text answer
// - the tree differs from the dashboard's: a suggested or undone tie counts, a relation word or row is wrong,
//   an older T2 names the owners, or a holder is linked by a name two people share
// - demo mode calls the CRM
// - Link a person changes anything

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WealFlowConfig } from '../src/config.ts';
import type { ServerContext } from '../src/tools.ts';
import { PAGE_MIME_TYPE, PAGE_TOKEN_DATA_KEY, PAGE_TOKEN_KEY, UI_EXTENSION, enabledPages, handlePageToolCall, isAppOnly, listedTools, modelVisibleTools, pageToolDefinitions } from '../src/pages.ts';
import { FAMILY_DATA_TOOL, FAMILY_LINK_TOOL, FAMILY_OPEN_TOOL, FAMILY_PAGE, FAMILY_PAGE_URI, LINK_NOT_CONNECTED } from '../src/ui/pages/family.ts';
import { openFamilyTree, readFamilyTree, type FamilyTreeView } from '../src/pages-data/family.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';

// This file's own state folder (the page key secret is made there), never the system temp folder itself.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-family-state-'));

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const NOW = new Date('2026-12-08T12:00:00Z');
const HTML_VALUE = '<img src=x onerror="alert(1)"><b>bold</b>';
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;

// ---------- a fake Twenty REST API (same rules as e2e/stdio.e2e.test.ts: real field names only, relations
// answered as their join column, and/or filters, two records a page so the cursor is used)

type Rec = Record<string, unknown>;
const id = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const CLIENT = id('aaaa0001');
const SPOUSE = id('aaaa0002');
const CHILD = id('aaaa0003');
const SPOUSE_PARENT = id('aaaa0004');
const SUGGESTED_ONLY = id('aaaa0005');
const UNDONE_ONLY = id('aaaa0006');
const STRANGER = id('aaaa0007');
const NAMESAKE_A = id('aaaa0008');
const NAMESAKE_B = id('aaaa0009');
const MASKED = id('aaaa000a');

const person = (personId: string, firstName: string, lastName: string, dateOfBirth: string | null = null): Rec => ({ id: personId, name: { firstName, lastName }, dateOfBirth });
const tie = (tag: string, kind: string, status: string, personId: string, relativeId: string): Rec => ({ id: id(`eeee${tag}`), kind, status, confirmedAt: status === 'CONFIRMED' ? `2026-11-0${tag.slice(-1)}T10:00:00Z` : null, personId, relativeId });
const fact = (tag: string, companyId: string, documentId: string, fieldName: string, extractedValue: string, partyIndex: number | null, extra: Rec = {}): Rec => ({
  id: id(`ffff${tag}`), fieldName, extractedValue, editedValue: null, status: 'APPROVED', holdReason: null, partyIndex,
  pageNumber: 1, boxX: 0.1, boxY: 0.1 + (partyIndex ?? 0) / 10, boxWidth: 0.3, boxHeight: 0.02, extractedDocumentId: documentId, companyId, ...extra,
});

const P50 = 't2_schedule_50.parties';
const COMPANY_A = id('cccc0001');
const COMPANY_B = id('cccc0002');
const COMPANY_C = id('cccc0003');

const makeCollections = (): Record<string, Rec[]> => ({
  people: [
    person(CLIENT, 'Avery', 'Example', '1980-06-01'),
    person(SPOUSE, 'Robin', 'Example', '1982-12-09'),
    person(CHILD, 'Sam', 'Example', '2015-01-15'),
    person(SPOUSE_PARENT, 'Dale', 'Sample'),
    person(SUGGESTED_ONLY, 'Kit', 'Example'),
    person(UNDONE_ONLY, 'Lee', 'Example'),
    person(STRANGER, 'Jordan', 'Smith'),
    person(NAMESAKE_A, 'Pat', 'Twin'),
    // outside the family, with the child's name: a Schedule 50 "Sam Example" can't say which one it is
    person(NAMESAKE_B, 'Sam', 'Example'),
  ],
  familyTies: [
    tie('0001', 'SPOUSE_OR_PARTNER', 'CONFIRMED', CLIENT, SPOUSE),
    tie('0002', 'CHILD', 'CONFIRMED', CLIENT, CHILD),
    // reached through the spouse: one generation up from them
    tie('0003', 'PARENT', 'CONFIRMED', SPOUSE, SPOUSE_PARENT),
    tie('0004', 'CHILD', 'SUGGESTED', CLIENT, SUGGESTED_ONLY),
    tie('0005', 'CHILD', 'UNDONE', CLIENT, UNDONE_ONLY),
    tie('0006', 'SPOUSE_OR_PARTNER', 'CONFIRMED', STRANGER, NAMESAKE_A),
  ],
  companies: [
    { id: COMPANY_A, name: 'Example Holdings Ltd' },
    { id: COMPANY_B, name: 'Stranger Co' },
    { id: COMPANY_C, name: 'Twin Ventures Inc' },
  ],
  extractedFacts: [
    // Company A, T2 2024: the older owners, which must not show
    fact('0001', COMPANY_A, id('dddd0001'), 't2_schedule_50.tax_year_end', '2024-12-31', null),
    fact('0002', COMPANY_A, id('dddd0001'), `${P50}.raw_name`, 'AVERY EXAMPLE', 0),
    fact('0003', COMPANY_A, id('dddd0001'), `${P50}.share_pct`, '100', 0),
    // Company A, T2 2025: Avery 60, Robin 40 (Robin's share was edited by an advisor)
    fact('0011', COMPANY_A, id('dddd0002'), 't2_schedule_50.tax_year_end', '2025-12-31', null),
    fact('0012', COMPANY_A, id('dddd0002'), `${P50}.raw_name`, 'EXAMPLE AVERY', 0),
    fact('0013', COMPANY_A, id('dddd0002'), `${P50}.share_pct`, '60', 0),
    fact('0014', COMPANY_A, id('dddd0002'), `${P50}.raw_name`, 'Robin Example', 1),
    fact('0015', COMPANY_A, id('dddd0002'), `${P50}.share_pct`, '4O', 1, { status: 'EDITED', editedValue: '40' }),
    // Company B: owned by someone outside the family
    fact('0021', COMPANY_B, id('dddd0003'), `${P50}.raw_name`, 'Jordan Smith', 0),
    fact('0022', COMPANY_B, id('dddd0003'), `${P50}.share_pct`, '100', 0),
    // Company C: a family name two people in the CRM share, so it links to nobody; plus a rejected row
    fact('0031', COMPANY_C, id('dddd0004'), `${P50}.raw_name`, 'Sam Example', 0),
    fact('0032', COMPANY_C, id('dddd0004'), `${P50}.share_pct`, '100', 0),
    fact('0033', COMPANY_C, id('dddd0004'), `${P50}.raw_name`, 'Robin Example', 1, { status: 'REJECTED' }),
  ],
});

const FIELD_NAMES: Record<string, string[]> = {
  // city, address and taxYearEnd: the one client finder (#1323) reads them
  people: ['id', 'name', 'dateOfBirth', 'city'],
  familyTies: ['id', 'kind', 'status', 'confirmedAt', 'person', 'relative'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedFacts: ['id', 'fieldName', 'extractedValue', 'editedValue', 'status', 'holdReason', 'partyIndex', 'pageNumber', 'boxX', 'boxY', 'boxWidth', 'boxHeight', 'extractedDocument', 'company'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  familyTies: ['id', 'status', 'personId', 'relativeId'],
  companies: ['id', 'name'],
  extractedFacts: ['fieldName', 'companyId'],
};
const MANY_TO_ONE = new Set(['person', 'relative', 'extractedDocument', 'company']);

type Filter = { conjunction: 'and' | 'or'; children: Filter[] } | { path: string[]; comparator: string; value: string | string[] };
class BadRequest extends Error {}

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
    } else if ((character === '"' || character === "'") && [':', '[', ','].includes(previous)) quote = character;
    else if (character === '(') depth += 1;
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
const unquote = (value: string): string => (/^(["']).*\1$/.test(value) ? value.slice(1, -1) : value);
const parseFilter = (text: string): Filter => {
  const group = /^(and|or)\((.*)\)$/.exec(text);
  if (group !== null) return { conjunction: group[1] as 'and' | 'or', children: splitTopLevel(group[2]).map(parseFilter) };
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(text);
  if (base === null) throw new BadRequest(`bad filter ${text}`);
  const [, path, comparator, raw] = base;
  if (comparator === 'in') {
    if (!raw.startsWith('[') || !raw.endsWith(']')) throw new BadRequest('in needs an array');
    return { path: path.split('.'), comparator, value: splitTopLevel(raw.slice(1, -1)).map(unquote) };
  }
  return { path: path.split('.'), comparator, value: unquote(raw) };
};
const matches = (record: Rec, filter: Filter, collection: string): boolean => {
  if ('conjunction' in filter) {
    const results = filter.children.map((child) => matches(record, child, collection));
    return filter.conjunction === 'and' ? results.every(Boolean) : results.some(Boolean);
  }
  const dotted = filter.path.join('.');
  if (!FILTERABLE[collection].includes(dotted)) throw new BadRequest(`unknown filter field ${dotted}`);
  let actual: unknown = record;
  for (const key of filter.path) actual = (actual as Rec | undefined)?.[key];
  const text = typeof actual === 'string' ? actual : '';
  if (filter.comparator === 'eq') return text === filter.value;
  if (filter.comparator === 'in') return (filter.value as string[]).includes(text);
  if (filter.comparator === 'ilike') {
    const pattern = String(filter.value).replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
    return new RegExp(`^${pattern}$`, 'is').test(text);
  }
  throw new BadRequest(`unknown comparator ${filter.comparator}`);
};

const startFakeCrm = async (collections: Record<string, Rec[]> = makeCollections(), options: { slowWholeReadMs?: number } = {}) => {
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    requests.push(request.url ?? '');
    if (options.slowWholeReadMs !== undefined && !(request.url ?? '').includes('filter=')) await new Promise((resolve) => setTimeout(resolve, options.slowWholeReadMs));
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://localhost');
    const collection = url.pathname.replace('/rest/', '');
    const records = collections[collection];
    if (request.method !== 'GET' || records === undefined) {
      response.statusCode = request.method !== 'GET' ? 405 : 404;
      response.end('{}');
      return;
    }
    try {
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      const unknown = fields.filter((name) => !FIELD_NAMES[collection].includes(name));
      if (fields.length === 0 || unknown.length > 0) throw new BadRequest(`bad fields ${unknown.join(',')}`);
      const filterText = url.searchParams.get('filter');
      const filter = filterText === null ? null : parseFilter(/^(and|or)\(.*\)$/.test(filterText) ? filterText : `and(${filterText})`);
      const matching = filter === null ? records : records.filter((record) => matches(record, filter, collection));
      const limit = Number(url.searchParams.get('limit') ?? 60);
      const start = Number(url.searchParams.get('starting_after') ?? 0);
      const page = matching.slice(start, start + Math.min(limit, 2));
      const end = start + page.length;
      response.end(JSON.stringify({
        data: {
          [collection]: page.map((record) => {
            const picked: Rec = { id: record.id };
            for (const field of fields) picked[MANY_TO_ONE.has(field) ? `${field}Id` : field] = record[MANY_TO_ONE.has(field) ? `${field}Id` : field];
            return picked;
          }),
        },
        totalCount: matching.length,
        pageInfo: { hasNextPage: end < matching.length, endCursor: String(end) },
      }));
    } catch (error) {
      if (!(error instanceof BadRequest)) throw error;
      response.statusCode = 400;
      response.end(JSON.stringify({ error: 'BadRequestException' }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, requests, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

const configFor = (apiUrl: string): WealFlowConfig => ({
  apiUrl, apiKey: 'test-key', modelProvider: 'claude-local', claudeAdapterPort: 3499, modelBaseUrl: 'http://127.0.0.1:1/v1', modelApiKey: undefined, modelName: undefined, stateDir: STATE_DIR, demo: false,
});
const contextFor = (apiUrl: string): ServerContext => ({ config: configFor(apiUrl) } as ServerContext);
const NO_DEMO = {};

// ---------- tools

test('the family page has one model tool; its data and Link tools are page-only and need the page key', async () => {
  assert.equal(enabledPages({}).some((page) => page.uri === FAMILY_PAGE_URI), false, 'off without a flag');
  const pages = enabledPages({ WEALFLOW_MCP_PAGES: '1' });
  assert.ok(pages.includes(FAMILY_PAGE));
  const tools = pageToolDefinitions([FAMILY_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [FAMILY_OPEN_TOOL]);
  for (const name of [FAMILY_DATA_TOOL, FAMILY_LINK_TOOL]) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool !== undefined && isAppOnly(tool), `${name} is page only`);
    assert.ok(!listedTools(tools, false).some((candidate) => candidate.name === name), `${name} is not listed where pages are off`);
    const refused = await handlePageToolCall([FAMILY_PAGE], name, { clientId: CLIENT }, contextFor('http://127.0.0.1:1'));
    assert.equal(refused.isError, true, `${name} refused without the page key`);
  }
  assert.equal(tools.find((tool) => tool.name === FAMILY_OPEN_TOOL)?._meta.ui.resourceUri, FAMILY_PAGE_URI);
});

test('the family page is sealed and its script draws only through the frame helper', () => {
  const html = FAMILY_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|wss?:|\/\/[a-z0-9]/i.test(html), 'no outside address');
  assert.ok(!/\s(src|href|action)\s*=/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? '';
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', '<script', '<a ', '<img', '<iframe']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
});

// ---------- the data, against the fake CRM

test('the real read gives the same family as the dashboard: confirmed ties only, rows by generation, latest T2 owners', async () => {
  const crm = await startFakeCrm();
  try {
    const tree = await readFamilyTree(configFor(crm.url), CLIENT.toUpperCase(), NO_DEMO, NOW);
    assert.equal(tree.title, 'Example family');
    assert.equal(tree.subline, '4 people · 1 company');
    assert.deepEqual(tree.rows, [
      { heading: 'Parents', members: [{ name: 'Dale Sample', words: 'Robin’s parent', relation: 'Robin’s parent', isClient: false }] },
      { heading: null, members: [
        { name: 'Avery Example', words: 'This client · age 46', relation: 'This client', isClient: true },
        { name: 'Robin Example', words: 'Spouse or partner · age 43', relation: 'Spouse or partner', isClient: false },
      ] },
      { heading: 'Children', members: [{ name: 'Sam Example', words: 'Child · age 11', relation: 'Child', isClient: false }] },
    ]);
    // the 2025 return, Robin's edited share; Stranger Co and the two-namesake company are not here
    assert.deepEqual(tree.companies, [{ name: 'Example Holdings Ltd', words: 'Company · owned by Avery 60%, Robin 40%' }]);
    assert.deepEqual(tree.notes, []);
    assert.ok(crm.requests.every((url) => url.includes('fields=')), 'every read names its fields');
    assert.ok(crm.requests.some((url) => decodeURIComponent(url).includes('status[eq]:CONFIRMED')), 'ties are filtered to confirmed ones');
  } finally {
    await crm.stop();
  }
});

// Review of #1313: the owner link must follow the app's linkOf exactly, over the whole CRM.
const ownersOf = async (collections: Record<string, Rec[]>, options?: { directoryCap?: number; directoryDeadlineMs?: number }) => {
  const crm = await startFakeCrm(collections);
  try {
    return await readFamilyTree(configFor(crm.url), CLIENT, NO_DEMO, NOW, options);
  } finally {
    await crm.stop();
  }
};

test('an outside namesake with an accent stops the link, as the app folds accents', async () => {
  const collections = makeCollections();
  // a search for "Avery" does not find "Ávery" (the CRM search keeps accents); the app's name key folds them
  collections.people.push(person(id('aaaa0010'), 'Ávery', 'Example'));
  const tree = await ownersOf(collections);
  assert.deepEqual(tree.companies, [{ name: 'Example Holdings Ltd', words: 'Company · owned by Robin 40%' }]);
});

test('a namesake past the first 20 name matches stops the link', async () => {
  const collections = makeCollections();
  // 25 "Robinson Example" match a search for Robin and Example, so a capped search never reaches the last "Robin Example"
  for (let index = 0; index < 25; index += 1) collections.people.push(person(id(`bbbb${String(index).padStart(4, '0')}`), 'Robinson', 'Example'));
  collections.people.push(person(id('aaaa0011'), 'Robin', 'Example'));
  const tree = await ownersOf(collections);
  assert.deepEqual(tree.companies, [{ name: 'Example Holdings Ltd', words: 'Company · owned by Avery 60%' }]);
});

test('when the CRM has more people than the page reads, no owner is linked and the page says so', async () => {
  const tree = await ownersOf(makeCollections(), { directoryCap: 5 });
  assert.deepEqual(tree.companies, []);
  assert.match(tree.notes.join(' '), /could not be matched/);
  assert.equal(tree.subline, '4 people');
});

// Whole-CRM reads (no filter) of people or companies: the name check's directory.
const wholeReads = (requests: string[], collection: string): number =>
  requests.filter((url) => url.startsWith(`/rest/${collection}?`) && !url.includes('filter=')).length;

test('each printed owner name is checked on its own: a company named like a person stops only that line', async () => {
  const COMPANY_D = id('cccc0004');
  const COMPANY_E = id('cccc0005');
  const ROBIN_CO = id('cccc0006');
  const printed = [
    // Alpha prints "EXAMPLE, ROBIN": no company is named that way round, so only Robin has it
    fact('0051', COMPANY_D, id('dddd0006'), `${P50}.raw_name`, 'EXAMPLE, ROBIN', 0),
    fact('0052', COMPANY_D, id('dddd0006'), `${P50}.share_pct`, '100', 0),
    // Beta prints "Robin Example": a company record carries that very name, so it could be either
    fact('0061', COMPANY_E, id('dddd0007'), `${P50}.raw_name`, 'Robin Example', 0),
    fact('0062', COMPANY_E, id('dddd0007'), `${P50}.share_pct`, '100', 0),
  ];
  for (const order of ['new facts first', 'new facts last']) {
    const collections = makeCollections();
    collections.companies.push({ id: COMPANY_D, name: 'Alpha Ltd' }, { id: COMPANY_E, name: 'Beta Ltd' }, { id: ROBIN_CO, name: 'Robin Example' });
    collections.extractedFacts = order === 'new facts first' ? [...printed, ...collections.extractedFacts] : [...collections.extractedFacts, ...printed];
    const tree = await ownersOf(collections);
    assert.deepEqual(tree.companies, [
      { name: 'Alpha Ltd', words: 'Company · owned by Robin 100%' },
      // Example Holdings prints "Robin Example" too, so Robin is not linked there either
      { name: 'Example Holdings Ltd', words: 'Company · owned by Avery 60%' },
    ], order);
  }
});

test('over the cap the name check stops at the first page and never reads companies', async () => {
  const crm = await startFakeCrm();
  try {
    const tree = await readFamilyTree(configFor(crm.url), CLIENT, NO_DEMO, NOW, { directoryCap: 5 });
    assert.deepEqual(tree.companies, []);
    assert.equal(wholeReads(crm.requests, 'people'), 1, 'one page of people, then it stops');
    assert.equal(wholeReads(crm.requests, 'companies'), 0, 'companies are not read');
  } finally {
    await crm.stop();
  }
});

test('a name check slower than its deadline links nobody and the page says so', async () => {
  const crm = await startFakeCrm(makeCollections(), { slowWholeReadMs: 150 });
  try {
    const started = Date.now();
    const tree = await readFamilyTree(configFor(crm.url), CLIENT, NO_DEMO, NOW, { directoryDeadlineMs: 100 });
    assert.ok(Date.now() - started < 1000, 'the read gives up at its deadline');
    assert.deepEqual(tree.companies, []);
    assert.match(tree.notes.join(' '), /could not be matched/);
  } finally {
    await crm.stop();
  }
});

test('opening the page and its first data call share one CRM read', async () => {
  const crm = await startFakeCrm();
  try {
    const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: CLIENT }, contextFor(crm.url));
    const afterOpen = crm.requests.length;
    const pageToken = String(opened._meta?.[PAGE_TOKEN_KEY]);
    const first = await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: CLIENT, pageToken }, contextFor(crm.url));
    assert.equal(crm.requests.length, afterOpen, 'the first data call uses the read the opener made');
    assert.equal((first.structuredContent as FamilyTreeView).companies[0]?.name, 'Example Holdings Ltd');
    await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: CLIENT, pageToken }, contextFor(crm.url));
    assert.ok(crm.requests.length > afterOpen, 'a later data call (Reload) reads the CRM again');
  } finally {
    await crm.stop();
  }
});

test('the opener\'s read is handed only to the same client: asking for another client reads that client', async () => {
  const crm = await startFakeCrm();
  try {
    const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: CLIENT }, contextFor(crm.url));
    const pageToken = String(opened._meta?.[PAGE_TOKEN_KEY]);
    const other = await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: SPOUSE, pageToken }, contextFor(crm.url));
    const tree = other.structuredContent as FamilyTreeView;
    assert.equal(tree.clientId, SPOUSE);
    const lead = tree.rows.flatMap((row) => row.members).find((member) => member.isClient);
    assert.equal(lead?.name, 'Robin Example', 'the page shows the asked client, not the one opened before');
  } finally {
    await crm.stop();
  }
});

test('a data call more than 30 s after the opener reads the CRM afresh', async () => {
  const crm = await startFakeCrm();
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: CLIENT }, contextFor(crm.url));
    const afterOpen = crm.requests.length;
    mock.timers.tick(31000);
    await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: CLIENT, pageToken: String(opened._meta?.[PAGE_TOKEN_KEY]) }, contextFor(crm.url));
    assert.ok(crm.requests.length > afterOpen, 'an old read is not handed on');
  } finally {
    mock.timers.reset();
    await crm.stop();
  }
});

test('after the name check\'s deadline, no further page is asked for', async () => {
  const crm = await startFakeCrm(makeCollections(), { slowWholeReadMs: 150 });
  try {
    await readFamilyTree(configFor(crm.url), CLIENT, NO_DEMO, NOW, { directoryDeadlineMs: 100 });
    // the page asked for before the deadline still answers at 150 ms; nothing may follow it
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(wholeReads(crm.requests, 'people') + wholeReads(crm.requests, 'companies'), 1);
  } finally {
    await crm.stop();
  }
});

test('a newer T2 whose only Schedule 50 fact is a rejected "no shareholders" leaves the older owners', async () => {
  const collections = makeCollections();
  collections.extractedFacts.push(
    fact('0041', COMPANY_A, id('dddd0005'), 't2_schedule_50.tax_year_end', '2026-12-31', null),
    fact('0042', COMPANY_A, id('dddd0005'), P50, 'none', null, { status: 'REJECTED' }),
  );
  const tree = await ownersOf(collections);
  assert.deepEqual(tree.companies, [{ name: 'Example Holdings Ltd', words: 'Company · owned by Avery 60%, Robin 40%' }]);
});

test('an owner whose printed name is held for checking shows "(to check)"', async () => {
  const collections = makeCollections();
  const robinName = collections.extractedFacts.find((one) => one.id === id('ffff0014')) as Rec;
  Object.assign(robinName, { status: 'PENDING', holdReason: 'name read with low confidence' });
  const tree = await ownersOf(collections);
  assert.deepEqual(tree.companies, [{ name: 'Example Holdings Ltd', words: 'Company · owned by Avery 60%, Robin 40% (to check)' }]);
});

test('a client with no confirmed ties is a family of one, and an unknown or malformed id is refused', async () => {
  const crm = await startFakeCrm();
  try {
    const alone = await readFamilyTree(configFor(crm.url), SUGGESTED_ONLY, NO_DEMO, NOW);
    assert.equal(alone.subline, '1 person');
    assert.equal(alone.rows.length, 1);
    assert.match(alone.notes.join(' '), /No confirmed family ties yet/);
    await assert.rejects(readFamilyTree(configFor(crm.url), id('aaaa00ff'), NO_DEMO, NOW), /No client with that id/);
    const before = crm.requests.length;
    await assert.rejects(readFamilyTree(configFor(crm.url), 'Avery', NO_DEMO, NOW), /client id/);
    assert.equal(crm.requests.length, before, 'a malformed id never reaches the CRM');
  } finally {
    await crm.stop();
  }
});

// #1334: more clients match than one read takes: the family opener never counts the cut list.
test('#1334: a family asked for by a name that matches more clients than are listed never counts them', async () => {
  const collections = makeCollections();
  for (let index = 0; index < 55; index += 1) collections.people.push(person(id(`dddd${String(index).padStart(4, '0')}`), `Sam${index}`, 'Crowd'));
  const crm = await startFakeCrm(collections);
  try {
    const cut = await openFamilyTree(configFor(crm.url), 'Crowd', NO_DEMO, NOW);
    assert.ok('message' in cut);
    assert.match(cut.message, /^More clients match than are listed here: Sam\d+ Crowd(, Sam\d+ Crowd){9}\. Ask the advisor for more of the name\.$/, '#1338: one ask');
    assert.ok(!/\d+ clients? match/.test(cut.message), 'no count of a cut list');
  } finally {
    await crm.stop();
  }
});

// #1323: "show the family of <name>" goes through the one client finder; a company leads to its owners' family.
test('the family opens from a name as said, a company name or a company id; a company shows its owners\' family', async () => {
  const crm = await startFakeCrm();
  try {
    const config = configFor(crm.url);
    const byName = await openFamilyTree(config, 'Mr. avery example.', NO_DEMO, NOW);
    assert.ok('tree' in byName && byName.tree.title === 'Example family' && byName.tree.clientId === CLIENT);
    assert.deepEqual(byName.tree.notes, [], 'a person opens with no company note');
    // Company A's latest T2 prints Avery first, then Robin: the family of Avery, with a note naming the company
    const company = await openFamilyTree(config, 'example holdings limited', NO_DEMO, NOW);
    assert.ok('tree' in company && company.tree.clientId === CLIENT);
    assert.equal(company.tree.notes[0], 'Example Holdings Ltd is a company. This is the family of its owner Avery Example, from its latest T2.');
    // Company B's only holder is Jordan Smith: Jordan's family
    const stranger = await openFamilyTree(config, COMPANY_B, NO_DEMO, NOW);
    assert.ok('tree' in stranger && stranger.tree.clientId === STRANGER);
    // Company C: "Sam Example" is two people and Robin's line is rejected, so no owner links
    const noOwner = await openFamilyTree(config, 'Twin Ventures', NO_DEMO, NOW);
    assert.ok('message' in noOwner && /^Twin Ventures Inc is a company, and no owner on its latest T2 is linked to a client/.test(noOwner.message));
    const two = await openFamilyTree(config, 'Sam Example', NO_DEMO, NOW);
    assert.ok('message' in two);
    assert.equal(two.message, '2 clients match that name: Sam Example, Sam Example. Ask the advisor which one they mean.');
    const none = await openFamilyTree(config, 'Avory Exampel', NO_DEMO, NOW);
    assert.ok('message' in none && none.message.includes('Did you mean Avery Example'), 'the closest name is offered');
    assert.ok(!SIN_SHAPED.test(JSON.stringify([byName, company, stranger, noOwner, two, none])));
  } finally {
    await crm.stop();
  }
});

test('the family page opener takes a name or a company id; a company with no linked owner says so; an unknown id is refused', async () => {
  const crm = await startFakeCrm();
  try {
    const byName = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Example Holdings Ltd' }, contextFor(crm.url));
    assert.match(byName.content[0].text, /^Example family: /);
    assert.equal((byName.structuredContent as { clientId: string }).clientId, CLIENT, 'the page opens the owner\'s family');
    const byCompanyId = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: COMPANY_A }, contextFor(crm.url));
    assert.equal((byCompanyId.structuredContent as { clientId: string }).clientId, CLIENT, 'a company id is not refused as "no client"');
    const noOwner = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: COMPANY_C }, contextFor(crm.url));
    assert.match(noOwner.content[0].text, /^Twin Ventures Inc is a company/);
    assert.equal((noOwner.structuredContent as { clientId?: string }).clientId, undefined, 'no family: the page has no client to draw');
    await assert.rejects(handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: id('aaaa00ff') }, contextFor(crm.url)), /No client with that id/);
    // a name with several matches and an id: the id opens only when it is one of the matches (follow-up to #1325)
    const several = async (clientId: string) => (await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Example', clientId }, contextFor(crm.url)));
    const amongThem = await several(SPOUSE);
    assert.match(amongThem.content[0].text, /^Example family: .*Robin Example \(this client/);
    const notAmongThem = await several(SPOUSE_PARENT);
    assert.match(notAmongThem.content[0].text, /clients? match/);
    assert.equal((notAmongThem.structuredContent as { clientId?: string }).clientId, undefined, 'no family opened for an id the name did not find');
    // #1351 review: the id is matched whatever its letter case
    const upper = await several(SPOUSE.toUpperCase());
    assert.match(upper.content[0].text, /^Example family: .*Robin Example \(this client/);
    // #1351 review: a company name with no family to show and a person's id: the company's own words, never the
    // person's family (only a name with several matches lets the id decide)
    const companyAndSpouse = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { client: 'Twin Ventures', clientId: SPOUSE }, contextFor(crm.url));
    assert.match(companyAndSpouse.content[0].text, /^Twin Ventures Inc is a company, and no owner on its latest T2 is linked to a client/);
    assert.equal((companyAndSpouse.structuredContent as { clientId?: string }).clientId, undefined, 'the spouse\'s family is not opened');
  } finally {
    await crm.stop();
  }
});

test('demo mode: the Chen family opens by a person\'s name or by Chen Holdings, with no CRM call', async () => {
  const crm = await startFakeCrm();
  try {
    const demo = { WEALFLOW_MCP_DEMO: '1' };
    const person = await openFamilyTree(configFor(crm.url), 'wei chen', demo, NOW);
    assert.ok('tree' in person && person.tree.title === 'Chen family' && person.tree.notes.length === 0);
    const company = await openFamilyTree(configFor(crm.url), 'Chen Holdings Limited', demo, NOW);
    assert.ok('tree' in company && company.tree.title === 'Chen family');
    // #1325: the same words as a real company: the family of the owner printed first on its latest T2
    assert.equal(company.tree.notes[0], 'Chen Holdings Ltd is a company. This is the family of its owner Wei Chen, from its latest T2.');
    // #1325: the family centres on the client that was asked for
    for (const [asked, centre] of [['Lin Chen', DEMO_IDS.lin], ['Amy Chen', DEMO_IDS.amy], ['Ben Chen', DEMO_IDS.ben]]) {
      const opened = await openFamilyTree(configFor(crm.url), asked, demo, NOW);
      assert.ok('tree' in opened && opened.tree.clientId === centre, `${asked} is the centre`);
      assert.deepEqual(opened.tree.rows.flatMap((row) => row.members.filter((member) => member.isClient).map((member) => member.name)), [asked]);
    }
    assert.equal(crm.requests.length, 0, 'the CRM was never called');
  } finally {
    await crm.stop();
  }
});

test('the model is told names, relation words, ages and shares, as the page shows them, never an id or a SIN; text and data are masked', async () => {
  const collections = makeCollections();
  collections.people.push(person(MASKED, '123 456 789', 'Example', '2016-02-02'));
  collections.familyTies.push(tie('0007', 'CHILD', 'CONFIRMED', CLIENT, MASKED));
  const crm = await startFakeCrm(collections);
  try {
    const opened = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: CLIENT }, contextFor(crm.url));
    const text = opened.content[0].text;
    // WealFlow hides only the SIN, so the ages the page shows are told too (counted from today)
    assert.match(text, new RegExp('^Example family: Dale Sample \\(Robin’s parent\\), Avery Example \\(this client, age \\d+\\), '
      + 'Robin Example \\(spouse or partner, age \\d+\\), Sam Example \\(child, age \\d+\\), \\*\\*\\*-\\*\\*\\*-\\*\\*\\* Example \\(child, age \\d+\\)\\. '
      + 'Companies: Example Holdings Ltd \\(owned by Avery 60%, Robin 40%\\)\\. The family page is open in the chat\\.$'), text);
    assert.ok(!/aaaa|cccc|[0-9a-f]{8}-[0-9a-f]{4}/i.test(text), 'no id in what the model reads');
    assert.ok(!SIN_SHAPED.test(text), 'no SIN in what the model reads');
    // #1325: a chat app that shows no pages gets the same words, without "on the page"
    const plain = await handlePageToolCall([FAMILY_PAGE], FAMILY_OPEN_TOOL, { clientId: CLIENT }, contextFor(crm.url), Date.now(), false);
    assert.equal(plain.content[0].text, text.replace(' The family page is open in the chat.', ''));
    const token = String(opened._meta?.[PAGE_TOKEN_KEY]);
    assert.deepEqual(opened.structuredContent, { clientId: CLIENT, [PAGE_TOKEN_DATA_KEY]: token }, 'the id plus the page key (also in data, for chat apps that drop _meta)');
    const data = await handlePageToolCall([FAMILY_PAGE], FAMILY_DATA_TOOL, { clientId: CLIENT, pageToken: token }, contextFor(crm.url));
    assert.ok(!SIN_SHAPED.test(JSON.stringify(data)), 'page data is masked');
    assert.ok(JSON.stringify(data.structuredContent).includes('***-***-*** Example'));
    const link = await handlePageToolCall([FAMILY_PAGE], FAMILY_LINK_TOOL, { clientId: CLIENT, pageToken: token }, contextFor(crm.url));
    assert.equal(link.content[0].text, LINK_NOT_CONNECTED);
  } finally {
    await crm.stop();
  }
});

test('demo mode shows the Chen family with the client page\'s own birthdays and never calls the CRM', async () => {
  const crm = await startFakeCrm();
  try {
    await assert.rejects(readFamilyTree(configFor(crm.url), 'anything', { WEALFLOW_MCP_DEMO: '1' }, NOW), /No client with that id/);
    const tree = await readFamilyTree(configFor(crm.url), DEMO_IDS.wei, { WEALFLOW_MCP_DEMO: '1' }, NOW);
    assert.equal(tree.title, 'Chen family');
    assert.equal(tree.subline, '4 people · 1 company');
    assert.deepEqual(tree.companies, [{ name: 'Chen Holdings Ltd', words: 'Company · owned by Wei 60%, Lin 40%' }]);
    assert.deepEqual(tree.rows.map((row) => row.members.map((member) => `${member.name} | ${member.words}`)), [
      ['Wei Chen | This client · age 47', 'Lin Chen | Spouse or partner · age 45'],
      // born 2014-05-20 and 2017-10-09 on the client page
      ['Amy Chen | Child · age 12', 'Ben Chen | Child · age 9'],
    ]);
    assert.ok(!/\d{9}/.test(JSON.stringify(tree)));
    assert.equal(crm.requests.length, 0, 'the CRM was never called');
  } finally {
    await crm.stop();
  }
});

test('over stdio in demo mode: open, read with the page key, Link answers, a keyless call is refused, no CRM call', async () => {
  const crm = await startFakeCrm();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url, WEALFLOW_STATE_DIR: join(tmpdir(), `wf-mcp-family-${process.pid}-${Date.now()}`) });
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  const pending = new Map<number, (message: Rec) => void>();
  let buffer = '';
  let nextId = 0;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as Rec;
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<Rec> => {
    const messageId = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: messageId, method, params }) + '\n');
    return new Promise((resolve) => pending.set(messageId, resolve));
  };
  const call = async (name: string, args: Rec) => (await request('tools/call', { name, arguments: args })).result as { content: Array<{ text: string }>; structuredContent?: Rec; isError?: boolean; _meta?: Rec };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
    const read = (await request('resources/read', { uri: FAMILY_PAGE_URI })).result as { contents: Array<{ mimeType: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const several = await call(FAMILY_OPEN_TOOL, { clientId: 'Chen' });
    assert.equal(several.content[0].text, '5 clients match that name: Wei Chen, Lin Chen, Amy Chen, Ben Chen, Chen Holdings Ltd. Ask the advisor which one they mean.');
    const opened = await call(FAMILY_OPEN_TOOL, { clientId: 'Wei Chen' });
    // ages as the page shows them, counted from today (only the SIN is hidden)
    assert.match(opened.content[0].text, new RegExp('^Chen family: Wei Chen \\(this client, age \\d+\\), Lin Chen \\(spouse or partner, age \\d+\\), '
      + 'Amy Chen \\(child, age \\d+\\), Ben Chen \\(child, age \\d+\\)\\. Companies: Chen Holdings Ltd \\(owned by Wei 60%, Lin 40%\\)\\. '
      + 'The family page is open in the chat\\.$'));
    const token = String(opened._meta?.[PAGE_TOKEN_KEY]);
    const keyless = await call(FAMILY_DATA_TOOL, { clientId: DEMO_IDS.wei });
    assert.equal(keyless.isError, true);
    const data = await call(FAMILY_DATA_TOOL, { clientId: String(opened.structuredContent?.clientId), pageToken: token });
    assert.equal((data.structuredContent as unknown as FamilyTreeView).companies[0].name, 'Chen Holdings Ltd');
    // #1370: in the demo Link answers with a proposal, saves nothing until the confirm it gave comes back
    const ask = { clientId: DEMO_IDS.amy, relation: 'parent', relative: 'Lin Chen', pageToken: token };
    const proposed = await call(FAMILY_LINK_TOOL, ask);
    assert.equal(proposed.content[0].text, 'Link Lin Chen as Amy Chen’s parent? Nothing is saved until the advisor says yes.');
    const linked = await call(FAMILY_LINK_TOOL, { ...ask, confirm: String(proposed.structuredContent?.confirm) });
    assert.equal(linked.structuredContent?.state, 'linked');
    assert.equal(crm.requests.length, 0, 'demo mode never calls the CRM');
  } finally {
    child.kill();
    await crm.stop();
  }
});

// ---------- the page script, on a stand-in DOM and chat app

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

const runFamilyPage = (tree: Rec, messageAnswer: 'ok' | 'refused', opened: Rec = { clientId: 'demo-wei' }) => {
  const page = new FakeNode('main');
  const sent: Rec[] = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Rec) => {
      sent.push(message);
      setTimeout(() => {
        const answer = (result: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result } });
        if (message.method === 'ui/initialize') answer({ protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: {}, hostContext: { theme: 'light' } });
        if (message.method === 'ui/notifications/initialized') {
          onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'opened' }], structuredContent: opened, _meta: { [PAGE_TOKEN_KEY]: 'key-from-opener' } } } });
        }
        if (message.method === 'tools/call') {
          const name = (message.params as Rec).name;
          answer(name === FAMILY_DATA_TOOL ? { content: [{ type: 'text', text: 'tree' }], structuredContent: tree } : { content: [{ type: 'text', text: LINK_NOT_CONNECTED }], structuredContent: { message: LINK_NOT_CONNECTED } });
        }
        if (message.method === 'ui/message') {
          if (messageAnswer === 'ok') answer({});
          else onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Message sending denied' } } });
        }
      }, 0);
    },
  };
  const root = new FakeNode('html') as FakeNode & { style: { setProperty: () => void } };
  root.style = { setProperty: () => {} };
  const window: Rec = { parent, addEventListener: (_type: string, handler: (event: unknown) => void) => { onMessage = handler; } };
  const document = {
    getElementById: (elementId: string) => (elementId === 'page' ? page : null),
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    documentElement: root,
    body: new FakeNode('body'),
  };
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, isFinite });
  for (const script of [...FAMILY_PAGE.html().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])) vm.runInContext(script, context);
  return { page, sent, settle: () => new Promise((resolve) => setTimeout(resolve, 30)) };
};

const PAGE_TREE = {
  clientId: 'demo-wei',
  title: 'Chen family',
  subline: '2 people · 1 company',
  companies: [{ name: HTML_VALUE, words: 'Company · owned by Wei 60%' }],
  rows: [{ heading: null, members: [{ name: 'Wei Chen', words: 'This client · age 47', isClient: true }, { name: 'Lin Chen', words: 'Spouse or partner · age 45', isClient: false }] }],
  notes: [],
};

test('#1332 review: the opener\'s message (a company with no owner linked, a pick, nobody) shows as plain words, not as a fault', async () => {
  const words = 'Twin Ventures Inc is a company, and no owner on its latest T2 is linked to a client in WealFlow yet, so there is no family to show.';
  const { page, sent, settle } = runFamilyPage(PAGE_TREE, 'ok', { message: words });
  await settle();
  assert.ok(page.textContent.includes(words));
  assert.ok(!page.all().some((node) => node.attrs.role === 'alert' || node.className.includes('error')), 'not drawn as an error');
  assert.ok(!sent.some((message) => message.method === 'tools/call'), 'no family read without a client');
});

test('the page draws the tree as text, opens a member by asking Claude, and Link a person shows as coming soon', async () => {
  const { page, sent, settle } = runFamilyPage(PAGE_TREE, 'ok');
  await settle();
  assert.ok(page.textContent.includes('Chen family'));
  assert.ok(page.textContent.includes(HTML_VALUE), 'HTML in data shows as text');
  assert.ok(!page.all().some((node) => ['img', 'b', 'script', 'a'].includes(node.tagName)), 'no element made from data');
  const dataCall = sent.find((message) => message.method === 'tools/call') as Rec;
  assert.equal(JSON.stringify((dataCall.params as Rec).arguments), JSON.stringify({ clientId: 'demo-wei', pageToken: 'key-from-opener' }), 'the page sends its key back');
  const buttons = page.all().filter((node) => node.tagName === 'button');
  const lin = buttons.find((node) => node.textContent.includes('Lin Chen')) as FakeNode;
  lin.listeners.click();
  await settle();
  const asked = sent.find((message) => message.method === 'ui/message') as Rec;
  assert.equal(JSON.stringify(asked.params), JSON.stringify({ role: 'user', content: [{ type: 'text', text: 'Show me the WealFlow client page for Lin Chen.' }] }));
  assert.ok(page.textContent.includes('Asked Claude to open Lin Chen.'));
  // a company opens on the same Client page (#1307 shows companies), asked in the same words
  const company = buttons.find((node) => node.className.includes('co')) as FakeNode;
  company.listeners.click();
  await settle();
  const askedCompany = sent.filter((message) => message.method === 'ui/message').at(-1) as Rec;
  assert.equal(JSON.stringify(askedCompany.params), JSON.stringify({ role: 'user', content: [{ type: 'text', text: `Show me the WealFlow client page for ${HTML_VALUE}.` }] }));
  // #1325: Link a person leads nowhere yet: natively disabled, not primary, with the reason beside it, no ticket number
  const link = buttons.find((node) => node.textContent.includes('Link a person')) as FakeNode;
  assert.equal(link.attrs.disabled, '');
  assert.ok(!link.className.includes('pri'));
  assert.equal(link.attrs['aria-describedby'], 'link-soon');
  const why = page.all().find((node) => node.attrs.id === 'link-soon') as FakeNode;
  assert.equal(why.textContent, 'Coming soon');
  assert.equal(link.listeners.click, undefined, 'nothing to press');
  assert.ok(!/#\d/.test(page.textContent), 'no ticket number on the page');
  assert.ok(!sent.some((message) => message.method === 'tools/call' && (message.params as Rec).name === FAMILY_LINK_TOOL));
});

test('when the chat app refuses the message, the page says what to ask', async () => {
  const { page, settle } = runFamilyPage(PAGE_TREE, 'refused');
  await settle();
  const wei = page.all().find((node) => node.tagName === 'button' && node.textContent.includes('Wei Chen')) as FakeNode;
  wei.listeners.click();
  await settle();
  // the words to type are the words the page would have sent
  assert.ok(page.textContent.includes('To open Wei Chen, ask Claude: "Show me the WealFlow client page for Wei Chen."'));
});
