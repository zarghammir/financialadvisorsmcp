// The documents and clients lists in chat (#1326). Ways this could fail:
// - a client's documents miss the form, year, status or read day, or come back for the wrong client or kind
// - a firm list counts the wrong statuses (being read is uploaded, reading and waiting for the budget), or "new" moves
//   its start between pages
// - the clients list stops at 10, leaves out companies, or its total and pages disagree with the rows
// - a list asks the CRM for a value, a file name (title), page words or the fingerprint, or a SIN-shaped name leaves unmasked
// - a page word from one list is taken by another, or a made-up one reaches the CRM
// - demo mode calls the CRM, or its lists disagree with the demo Today page
// - Today's "Open documents", "See why" and "See them" have no tool that answers them

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { closeAtEnd } from './server-exit.ts';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WealFlowConfig } from '../src/config.ts';
import { createCrmClient } from '../src/crm.ts';
import {
  CLIENT_PAGE,
  clientDocuments,
  crmListSource,
  dayOf,
  DEMO_LIST_SOURCE,
  DOCUMENT_PAGE,
  firmDocuments,
  isoMoment,
  ListError,
  listClients,
  newFilter,
  shownBefore,
  startOfDay,
  type ListSource,
  type ListPage,
  DOCUMENT_SHOWS,
  CLIENTS_KINDS,
} from '../src/lists.ts';
import { handleToolCall, ToolError, TOOLS, type ServerContext } from '../src/tools.ts';
import { TODAY_ASKS } from '../src/ui/pages/today.ts';
import { demoOverview, demoToday } from '../src/ui/demo/today.ts';
import { DEMO_ADVISOR, recordDemoDetail, resetDemoEdits } from '../src/demo/edits.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { handlePageToolCall } from '../src/pages.ts';
import { CLIENT_PAGE as SHOW_CLIENT_PAGE, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { FAMILY_OPEN_TOOL, FAMILY_PAGE } from '../src/ui/pages/family.ts';
import { CHECK_OPEN_TOOL, CHECK_PAGE } from '../src/ui/pages/check.ts';
import { EDIT_OPEN_TOOL, EDIT_PAGE } from '../src/ui/pages/edit.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
// A made-up SIN-shaped name, built at run time so no nine-digit run sits in this file.
const SIN_NAME = ['123', '456', '789'].join(' ');

// ---------- a fake Twenty REST server for the objects the lists read ----------
// Same rules as the fakes in today.e2e.test.ts and stdio.e2e.test.ts: only real field names, a many-to-one relation
// asked by its name answers its join column (person -> personId, company -> companyId), totalCount counts the whole
// filter, starting_after is the CRM's own cursor. It also knows gte on a date and a composite name's parts.
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
type Row = Record<string, unknown>;

const NOW = new Date(2026, 11, 8, 12, 0);
// local times, so the test means the same in every time zone
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString();

const P_AVERY = fakeId('aaaa0001');
const P_SIN = fakeId('aaaa0002');
const C_ACME = fakeId('cccc0001');
const basePeople: Row[] = [
  { id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Victoria', dateOfBirth: '1979-03-14' },
  { id: P_SIN, name: { firstName: 'Slip', lastName: SIN_NAME }, city: '' },
];
const baseCompanies: Row[] = [{ id: C_ACME, name: 'Example Holdings Ltd', address: { addressCity: 'Kelowna', addressState: 'BC' } }];
const doc = (tag: string, fields: Row): Row => ({
  id: fakeId(tag), documentFamily: 'UNKNOWN', year: null, status: 'READY', pagesReadAt: null, createdAt: null, failureReason: null,
  personId: null, companyId: null, title: `${SIN_NAME} file name`, ...fields,
});
const baseDocuments: Row[] = [
  doc('dddd0001', { documentFamily: 'T1', year: 2025, personId: P_AVERY, createdAt: at(5, 9), pagesReadAt: at(5, 10) }),
  doc('dddd0002', { documentFamily: 'NOA', year: 2025, personId: P_AVERY, createdAt: at(7, 9), pagesReadAt: at(7, 9, 30) }),
  doc('dddd0003', { documentFamily: 'T1', year: 2024, personId: P_AVERY, createdAt: at(1, 9), pagesReadAt: at(1, 10) }),
  doc('dddd0004', { documentFamily: 'T2', year: 2025, companyId: C_ACME, createdAt: at(6, 8), pagesReadAt: at(6, 11) }),
  doc('dddd0005', { documentFamily: 'NOA', year: 2024, createdAt: at(8, 7), pagesReadAt: at(8, 8) }),
  doc('dddd0006', { documentFamily: 'TAX_FORM', status: 'PROCESSING', personId: P_AVERY, createdAt: at(8, 9) }),
  doc('dddd0007', { status: 'UPLOADED', createdAt: at(8, 10) }),
  doc('dddd0008', { status: 'WAITING_FOR_BUDGET', createdAt: at(6, 10) }),
  doc('dddd0009', { status: 'FAILED', personId: P_SIN, createdAt: at(4, 9), failureReason: 'This document couldn’t be read. Upload it again.' }),
  doc('dddd000a', { status: 'FAILED', createdAt: at(7, 23, 59), failureReason: null }),
  doc('dddd000b', { status: 'REJECTED', personId: P_AVERY, documentFamily: 'T1', year: 2023, createdAt: at(2, 9), failureReason: 'Not a tax document.' }),
  // Uploaded before yesterday, read yesterday: new.
  doc('dddd000c', { documentFamily: 'T2', year: 2024, companyId: C_ACME, createdAt: at(6, 23), pagesReadAt: at(7, 0, 10) }),
];

const FIELDS: Record<string, string[]> = {
  people: ['id', 'name', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'title', 'person', 'company', 'status', 'documentFamily', 'year', 'pagesReadAt', 'createdAt', 'failureReason'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'status', 'personId', 'companyId', 'createdAt', 'pagesReadAt'],
};
const ORDERABLE: Record<string, string[]> = { extractedDocuments: ['pagesReadAt', 'createdAt'] };
const MAX_PER_CALL = 200;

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
const valueAt = (record: Row, field: string): unknown => field.split('.').reduce<unknown>((value, key) => (value !== null && typeof value === 'object' ? (value as Row)[key] : undefined), record) ?? null;

const matches = (record: Row, filter: string, collection: string): boolean => {
  const group = /^(and|or|not)\((.*)\)$/.exec(filter);
  if (group !== null) {
    const parts = splitTop(group[2]);
    if (group[1] === 'not') return !matches(record, parts[0], collection);
    return group[1] === 'and' ? parts.every((part) => matches(record, part, collection)) : parts.some((part) => matches(record, part, collection));
  }
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(filter);
  if (base === null) throw new BadRequest(`bad filter ${filter}`);
  const [, field, comparator, raw] = base;
  if (!FILTERABLE[collection].includes(field)) throw new BadRequest(`unknown filter field ${field}`);
  const actual = valueAt(record, field);
  const value = unquote(raw);
  if (comparator === 'is') return raw === 'NULL' ? actual === null : actual !== null;
  if (actual === null) return false;
  if (comparator === 'in') return splitTop(raw.slice(1, -1)).map(unquote).includes(String(actual));
  if (comparator === 'eq') return String(actual) === value;
  if (comparator === 'gte') {
    if (Number.isNaN(Date.parse(value))) throw new BadRequest('gte takes a date here');
    return Date.parse(String(actual)) >= Date.parse(value);
  }
  if (comparator === 'ilike') {
    const pattern = new RegExp(`^${value.replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'is');
    return pattern.test(String(actual));
  }
  throw new BadRequest(`the fake does not know ${comparator}`);
};

type FakeOptions = { people?: Row[]; companies?: Row[]; documents?: Row[] };
const startFakeCrm = async (options: FakeOptions = {}) => {
  const urls: string[] = [];
  const collections: Record<string, Row[]> = {
    people: options.people ?? basePeople,
    companies: options.companies ?? baseCompanies,
    extractedDocuments: options.documents ?? baseDocuments,
  };
  const server = createServer((request, response) => {
    urls.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://localhost');
    const collection = url.pathname.replace('/rest/', '');
    // #1344: no facts here; find_client's counts read them and get none (a group-by answers no groups)
    if (collection === 'extractedFacts/groupBy') return void response.end('[]');
    if (collection === 'extractedFacts') return void response.end(JSON.stringify({ data: { extractedFacts: [] }, totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null } }));
    const records = collections[collection];
    try {
      if (records === undefined) throw new BadRequest('no such collection');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      if (fields.length === 0 || fields.some((name) => !FIELDS[collection].includes(name))) throw new BadRequest(`bad fields ${fields.join(',')}`);
      const filter = url.searchParams.get('filter');
      let rows = filter === null ? [...records] : records.filter((record) => matches(record, filter, collection));
      const orderBy = url.searchParams.get('order_by');
      if (orderBy !== null) {
        const order = /^([a-zA-Z]+)\[(DescNullsLast)\]$/.exec(orderBy);
        if (order === null || !(ORDERABLE[collection] ?? []).includes(order[1])) throw new BadRequest(`bad order_by ${orderBy}`);
        const key = (row: Row) => (row[order[1]] === null ? Number.NEGATIVE_INFINITY : Date.parse(String(row[order[1]])));
        rows = rows.sort((left, right) => key(right) - key(left));
      }
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 60), MAX_PER_CALL);
      const after = url.searchParams.get('starting_after');
      const start = after === null ? 0 : Number(after);
      const page = rows.slice(start, start + limit).map((record) => {
        const picked: Row = { id: record.id };
        for (const field of fields) {
          if (field === 'person' || field === 'company') picked[`${field}Id`] = record[`${field}Id`] ?? null;
          else picked[field] = record[field] ?? null;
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

const NO_DEMO = {};
const configFor = (apiUrl: string): WealFlowConfig => ({ apiUrl, apiKey: undefined, demo: false } as unknown as WealFlowConfig);
// The CRM source with the test's own clock.
const sourceFor = (apiUrl: string): ListSource => ({ ...crmListSource(configFor(apiUrl), NO_DEMO), now: () => new Date(NOW) });
const contextFor = (config: WealFlowConfig): ServerContext =>
  ({ config, stateDir: '', crm: createCrmClient(config), checkProvider: async () => ({}) as never, isStateDirWritable: () => true });

// No list ever asks for a value, a file name, page words, images or the fingerprint. The client lookup is the client
// page's own (findOneClient), which also reads a person's date of birth for its pick list; no list answer carries it.
const assertAskedNothingPrivate = (urls: readonly string[]) => {
  for (const url of urls) {
    const fields = new URL(url, 'http://localhost').searchParams.get('fields') ?? '';
    assert.ok(!/title|Value|word|fingerprint|image|sin/i.test(fields), `asked only plain fields: ${url.split('?')[0]} ${fields}`);
  }
};

// ---------- a client's documents ----------

test('a client\'s documents: form, year, status and read day, newest year first, found by name or by id', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    const avery = await clientDocuments(source, 'avery');
    assert.equal(avery.found, 'one');
    if (avery.found !== 'one') return;
    assert.deepEqual(avery.client, { id: P_AVERY, kind: 'person', name: 'Avery Example' });
    assert.deepEqual(avery.documents.map((row) => [row.document, row.form, row.year, row.status, row.read]), [
      ['T1 2025', 'T1', 2025, 'read', dayOf(at(5, 10))],
      ['NOA 2025', 'NOA', 2025, 'read', dayOf(at(7, 9, 30))],
      ['T1 2024', 'T1', 2024, 'read', dayOf(at(1, 10))],
      ['T1 2023', 'T1', 2023, 'turned down', null],
      ['Tax slip year not set', 'Tax slip', null, 'being read', null],
    ]);
    assert.equal(avery.total, 5);
    assert.ok(!/birth|1979|city/i.test(JSON.stringify(avery)), 'only the name, kind and id of the client');
    assert.equal(avery.summary, 'Avery Example has 5 documents: 3 read, 1 turned down, 1 being read.');
    // a turned-down document's reason is not a failure reason: none given
    assert.ok(avery.documents.every((row) => row.why === undefined));

    const acme = await clientDocuments(source, C_ACME.toUpperCase());
    assert.equal(acme.found, 'one');
    if (acme.found !== 'one') return;
    assert.deepEqual(acme.client, { id: C_ACME, kind: 'company', name: 'Example Holdings Ltd' });
    assert.deepEqual(acme.documents.map((row) => row.document), ['T2 2025', 'T2 2024']);
    assert.ok(crm.urls.some((url) => decodeURIComponent(url).includes(`companyId[eq]:"${C_ACME}"`)), 'a company\'s documents by companyId');

    const failed = await clientDocuments(source, P_SIN);
    assert.equal(failed.found, 'one');
    // the reason is not read for one client's list: list_documents with show=failed gives it
    if (failed.found === 'one') assert.deepEqual(failed.documents.map((row) => [row.status, row.why]), [['could not be read', undefined]]);
    assertAskedNothingPrivate(crm.urls);
  } finally {
    await crm.stop();
  }
});

test('a client\'s documents: several matches are a pick list, none is a plain sentence, no client is ever guessed', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    const several = await clientDocuments(source, 'Example');
    assert.equal(several.found, 'pick');
    if (several.found === 'pick') {
      assert.deepEqual(several.matches.map((match) => [match.name, match.kind]), [['Avery Example', 'person'], ['Example Holdings Ltd', 'company']]);
      assert.match(several.message, /2 clients match/);
    }
    const before = crm.urls.length;
    assert.deepEqual(await clientDocuments(source, 'Nobody'), { found: 'none', message: 'No client matches that name. Ask again with another spelling, or part of the name.', suggestions: [] });
    assert.ok(crm.urls.slice(before).every((url) => !url.startsWith('/rest/extractedDocuments')), 'no documents read without one client');
    assert.deepEqual(await clientDocuments(source, fakeId('ffff0000')), { found: 'none', message: 'No client has that id.', suggestions: [] });
  } finally {
    await crm.stop();
  }
});

// The lists look a client up from one place only, through the shared finder (#1323).
test('the lists find a client through one call, lookUpClient, the shared finder', () => {
  const text = readFileSync(`${SRC}lists.ts`, 'utf8');
  assert.equal(text.match(/findOneClient\(/g)?.length, 1, 'findOneClient is called once');
  assert.equal(text.match(/const lookUpClient = /g)?.length, 1, 'lookUpClient is defined once');
  assert.equal(text.match(/lookUpClient\(/g)?.length, 1, 'and called once');
});

// #1334: no tool or page looks a client up its own way. Every name lookup goes through the finder (finder.ts), read
// through the client page's source (pages-data/client.ts clientSourceFor, the only place findPeople and
// findCompanies are wired) or crm.ts's. Scanned: the tools, the lists, client_values, pages-data and ui/pages.
// A people or companies read here is by id only (id[eq] or id[in]), or with the finder's own filters.
const LOOKUP_SCANNED = (): string[] => [
  'tools.ts', 'lists.ts', 'client-values.ts',
  ...readdirSync(`${SRC}pages-data`).filter((name) => name.endsWith('.ts')).map((name) => `pages-data/${name}`),
  ...readdirSync(`${SRC}ui/pages`).filter((name) => name.endsWith('.ts')).map((name) => `ui/pages/${name}`),
];
// #1338: the whole file is scanned with its spaces folded (none around punctuation) and 'a' + 'b' strings joined, so a call split over
// lines or an operator built from pieces is still seen. Flagged:
// - ilike (or like) anywhere outside the finder, but fieldName[ilike] (a line code on facts, not a name);
// - a comparison on a name field (name[eq], name.firstName[...]);
// - searchClients, lookUpClient, findPeople / findCompanies wired anywhere but their one place;
// - a readFiltered, readPage or crmFetch call (or a file's own reader around one, GENERIC_READERS) on people or
//   companies, or on a collection held in a variable, whose filter is not by id alone (id[eq], id[in], idsIn('id',
//   ...)) and not the finder's own filters; a whole-list read with no filter only where a whole list is the job
//   (WHOLE_LISTS);
// - #1348 review: a reader called through .call, .apply or .bind, renamed on import, or passed around by name; 'il'
//   and 'ike' joined any way (a template piece, an array join): the letters alone are scanned too;
// - #1348 review (2): a reader reached as a member (a namespace import, (await import(...)).readPage); the lists'
//   whole-list read (everyone) outside lists.ts; findClients called anywhere but find_client's one call in tools.ts
//   (crm.ts wires it to the finder, and is not scanned);
// - #1363: a raw fetch (global, globalThis.fetch, a member .fetch, or built from pieces) anywhere but the doctor's one
//   reachability check in tools.ts, and Node's own HTTP client (node:http, node:https, node:http2, node:net; #1373:
//   also named without "node:", and node:tls).
//   Known limit: other ways to reach the network (a child process, a WebSocket) are not looked for. #1373: this scan
//   is a tripwire for a mistake, not a guarantee: it reads only the files named above, drops each line that starts
//   with a comment mark, and code written on purpose to slip past it can.
const GENERIC_READERS: Record<string, { reader: string; inner: string }> = {
  // today.ts reads through readFew, which wraps the one crmFetch; its calls are checked instead
  'pages-data/today.ts': { reader: 'readFew', inner: "crmFetch(config,`/rest/${collection}?${params.join('&')}`)" },
};
// the files whose job is a whole list of people or companies (every client, the family tree's directory)
const WHOLE_LISTS: ReadonlySet<string> = new Set(['lists.ts', 'pages-data/family.ts']);
const foldSource = (text: string): string => text
  .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
  .replace(/\s+/g, ' ')
  .replace(/ ?([^\w$ ]) ?/g, '$1')
  .replace(/(['"`])\+\1/g, '')
  .replace(/\$\{(['"`])\1\}/g, '');
// The text of a call's arguments, from just after its "(" to its own ")".
const argsAt = (text: string, open: number): string => {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === '`') quote = character;
    else if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  return text.slice(open + 1);
};
const topArgs = (args: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  for (let index = 0; index < args.length; index += 1) {
    const character = args[index];
    current += character;
    if (quote !== null) {
      if (character === '\\') { current += args[index + 1] ?? ''; index += 1; } else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === '`') quote = character;
    else if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) depth -= 1;
    else if (character === ',' && depth === 0) { parts.push(current.slice(0, -1)); current = ''; }
  }
  parts.push(current);
  return parts;
};
const NOT_CLIENTS = /^['"`](?:\/rest\/)?(?!people\b|companies\b)[a-z][A-Za-z]*(?:['"`/?]|$)/;
// #1348 review: a filter by id alone: one id[eq] or id[in] and nothing else (an id[in] beside a name is not), or the
// id helpers, or (round 4: only in the client page's source, pages-data/client.ts, where the finder's reads are
// wired) the finder's own filters, each the whole filter.
const FINDER_WIRING = 'pages-data/client.ts';
const byIdOnly = (file: string, filter: string): boolean => {
  if (file === FINDER_WIRING && (filter === 'peopleFilter(words)' || filter === 'companiesFilter(words)')) return true;
  if (filter === 'idsIn(ids)') return true;
  if (filter.startsWith("idsIn('id',")) return `idsIn(${argsAt(filter, 5)})` === filter;
  const quote = filter[0];
  if (!/^['"`]$/.test(quote ?? '') || filter[filter.length - 1] !== quote) return false;
  const body = filter.slice(1, -1);
  return /^id\[(?:eq|in)\]:/.test(body) && (body.match(/\]:/g) ?? []).length === 1 && !/(?:^|[^A-Za-z])(?:or|and|not)\(/.test(body);
};
const optionOf = (options: string, key: string): string | null | undefined => {
  if (!options.startsWith('{')) return null;
  const parts = topArgs(argsAt(options, 0));
  const found = parts.find((part) => part === key || part.startsWith(`${key}:`));
  return found === undefined ? undefined : found === key ? null : found.slice(key.length + 1);
};
// find_client's one call to the CRM's finder, folded (the only findClients allowed; counted once, round 4)
const FIND_CLIENT_CALL = 'const found=await context.crm.findClients(query);';
// #1363: the doctor's one reachability check, folded (the only raw fetch allowed; counted once)
const DOCTOR_FETCH = 'fetch(url,{signal:AbortSignal.timeout(2000)});';
const ownLookups = (file: string, text: string): string[] => {
  const found: string[] = [];
  const folded = foldSource(text);
  const at = (index: number) => `${file}: ${folded.slice(Math.max(0, index - 30), index + 60)}`;
  const each = (pattern: RegExp, flag: (index: number, match: RegExpExecArray) => string | null) => {
    for (const match of folded.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))) {
      const said = flag(match.index ?? 0, match as RegExpExecArray);
      if (said !== null) found.push(`${at(match.index ?? 0)} ${said}`);
    }
  };
  // fieldName[like] / [ilike]: a line code on facts, not a name; taken out before the look
  const likes = folded.replace(/fieldName\[i?like\]/g, 'fieldName[codes]');
  const before = found.length;
  for (const match of likes.matchAll(/i?like\]|\[i?like|ilike/gi)) found.push(`${file}: ${likes.slice(Math.max(0, (match.index ?? 0) - 30), (match.index ?? 0) + 60)} builds its own like filter`);
  // #1348 review: the letters alone, so 'il' and 'ike' joined by a template or an array join are seen too
  if (found.length === before && /ilike/.test(likes.replace(/[^A-Za-z]/g, ''))) found.push(`${file}: builds "ilike" from pieces`);
  // #1348 review: a reader renamed, called indirectly or passed around by name
  each(/\b(?:readFiltered|readPage|crmFetch|readFew)\s+as\b/, () => 'renames a CRM reader on import');
  each(/(?<![A-Za-z])name(?:\.\w+)?\[/, () => 'compares a name field itself');
  // #1348 review (2): through a namespace or a dynamic import; the whole list; the CRM's finder called a second way
  each(/(?<=[\w$)\]])\.(?:readFiltered|readPage|crmFetch|readFew)\b/, () => 'reaches a CRM reader as a member (a namespace or a dynamic import)');
  each(/\beveryone\b/, () => (file === 'lists.ts' ? null : 'reads the whole client list outside the lists'));
  each(/\bfindClients\b/, (index) => (file === 'tools.ts' && folded.startsWith(FIND_CLIENT_CALL, index - 'const found=await context.crm.'.length) ? null : 'calls the CRM\'s finder itself'));
  // round 4: the name built from pieces (a template key): the letters alone hold findClients more often than the code
  if ((folded.replace(/[^A-Za-z]/g, '').match(/findClients/g) ?? []).length > (folded.match(/\bfindClients\b/g) ?? []).length) found.push(`${file}: builds "findClients" from pieces`);
  // #1363: a raw fetch (the global one, globalThis.fetch, a member .fetch, or "fetch" built from pieces) or Node's own
  // HTTP client could read the REST path with no CRM reader at all. Only the doctor's one reachability check
  // (isUrlReachable in tools.ts, counted once below) calls fetch.
  each(/(?<![\w$])fetch\b/, (index) => (file === 'tools.ts' && folded.startsWith(DOCTOR_FETCH, index) ? null : 'calls fetch itself, not a CRM reader'));
  if ((folded.replace(/[^A-Za-z]/g, '').match(/fetch/g) ?? []).length > (folded.match(/(?<![\w$])fetch\b/g) ?? []).length) found.push(`${file}: builds "fetch" from pieces`);
  each(/['"`](?:node:)?(?:https?|http2|net|tls)['"`]/, () => 'uses Node\'s own HTTP client');
  each(/(?<![\w.])searchClients\(/, () => (file === 'pages-data/client.ts' ? null : 'calls searchClients itself'));
  each(/(?<![\w.])lookUpClient\(/, () => (file === 'lists.ts' ? null : 'calls the lists\' lookup'));
  each(/\b(?:findPeople|findCompanies)\b/, (index) => (file === 'pages-data/client.ts' && /^find(?:People|Companies):\(words,limit\)=>readFiltered\(config,'(?:people|companies)',(?:PERSON|COMPANY)_FIELDS,(?:people|companies)Filter\(words\),limit\)/.test(folded.slice(index)) ? null : 'wires its own name read'));
  const generic = GENERIC_READERS[file];
  const readers = ['readFiltered', 'readPage', 'crmFetch', ...(generic === undefined ? [] : [generic.reader])];
  const imports = [...folded.matchAll(/import(?: type)?\{[^}]*\}/g)].map((match) => [match.index ?? 0, (match.index ?? 0) + match[0].length]);
  // a file's own reader is defined here: "const readFew=async ..." is its definition, not a use
  each(new RegExp(`(?<![\\w.]|const |function )(${readers.join('|')})(?![\\w(]|\\.call\\()`), (index) => (imports.some(([from, to]) => index >= from && index < to)
    ? null
    : 'uses a CRM reader by name, not by a call (.apply, .bind, or passed around)'));
  each(new RegExp(`(?<![\\w.])(${readers.join('|')})(\\.call)?\\(`), (index, match) => {
    const args = argsAt(folded, index + match[1].length + (match[2] ?? '').length);
    if (generic !== undefined && `${match[1]}(${args})` === generic.inner) return null;
    // .call: the first argument is "this"
    const parts = topArgs(args).slice(match[2] === undefined ? 0 : 1);
    if (NOT_CLIENTS.test(parts[1] ?? '')) return null;
    if (match[1] === 'readFiltered' && byIdOnly(file, parts[3] ?? '')) return null;
    if (match[1] === 'readPage' || match[1] === generic?.reader) {
      const filter = optionOf(parts[2] ?? '', 'filter');
      if (filter === undefined && WHOLE_LISTS.has(file)) return null;
      if (filter !== undefined && filter !== null && byIdOnly(file, filter)) return null;
    }
    if (match[1] === 'crmFetch' && /id\[(?:eq|in)\]:/.test(args) && (args.match(/\]:/g) ?? []).length === 1 && !/(?:or|and)\(/.test(args)) return null;
    return 'reads people or companies (or a collection in a variable) by something other than an id alone';
  });
  return found;
};

test('#1334 #1338: no tool or page looks a client up its own way: no like, no own people or companies read', () => {
  const files = LOOKUP_SCANNED();
  assert.ok(files.includes('pages-data/family.ts') && files.includes('ui/pages/edit.ts') && files.includes('tools.ts'));
  assert.deepEqual(files.flatMap((file) => ownLookups(file, readFileSync(`${SRC}${file}`, 'utf8'))), []);
  // the check sees each way a tool could build its own lookup
  for (const [code, file] of [
    ["const rows = await readFiltered(config, 'people', PERSON_FIELDS, `name.firstName[ilike]:\"%${word}%\"`);", 'pages-data/family.ts'],
    ["const rows = await readFiltered(config, 'companies', 'id,name', `name[eq]:\"${asked}\"`);", 'ui/pages/edit.ts'],
    ["const found = await searchClients(source, asked);", 'tools.ts'],
    ["const found = await lookUpClient(source, asked);", 'pages-data/check.ts'],
    ["findPeople: (words, limit) => readFiltered(config, 'people', FIELDS, ownFilter(words), limit),", 'ui/pages/client.ts'],
    // #1338: split over lines, the operator built from pieces
    ["const rows = await readFiltered(\n  config,\n  'people',\n  PERSON_FIELDS,\n  `name.firstName[${'il' + 'ike'}]:\"%${word}%\"`,\n);", 'pages-data/family.ts'],
    ["const op = 'il' +\n 'ike';", 'tools.ts'],
    ["const rows = await readFiltered(config, 'peo' +\n  'ple', 'id,name', ownFilter(asked));", 'tools.ts'],
    // #1338: readPage and crmFetch
    ["const page = await readPage(config, 'people', { fields: 'id,name', filter: ownFilter(asked), limit: 5 });", 'lists.ts'],
    ["const body = await crmFetch(config, `/rest/people?filter=${encodeURIComponent(own)}`);", 'pages-data/check.ts'],
    // #1338: the collection held in a name
    ["const PEOPLE = 'people';\nconst rows = await readFiltered(config, PEOPLE, 'id,name', ownFilter(asked));", 'tools.ts'],
    ["const rows = await readFew(config, collection, { fields: 'id,name', filter: ownFilter(asked), limit: 5 });", 'pages-data/today.ts'],
    // #1348 review: the reviewer's ways round the check
    ["import { readFiltered as rows } from '../../crm.ts';\nconst found = await rows(config, 'people', 'id,name', ownFilter(asked));", 'ui/pages/edit.ts'],
    ["const op = ['il', 'ike'].join('');", 'ui/pages/edit.ts'],
    ["const found = await readFiltered.call(null, config, 'people', 'id,name', ownFilter(asked));", 'ui/pages/check.ts'],
    ["const found = await readFiltered.apply(null, [config, 'people', 'id,name', ownFilter(asked)]);", 'ui/pages/check.ts'],
    ["const read = readFiltered;\nconst found = await read(config, 'people', 'id,name', ownFilter(asked));", 'ui/pages/check.ts'],
    ["const op = `il${''}ike`;", 'tools.ts'],
    ["const found = await readFiltered(config, 'people', 'id,name', `or(id[in]:[],${field}[${op}]:\"%${asked}%\")`);", 'ui/pages/edit.ts'],
    ["const found = await readPage(config, 'people', { fields: 'id,name', filter: `or(id[in]:[],${own})`, limit: 5 });", 'ui/pages/edit.ts'],
    ["const all = await readPage(config, 'people', { fields: 'id,name', limit: 200 });\nconst hit = all.records.find((r) => r.name.lastName === asked);", 'ui/pages/edit.ts'],
    // #1348 review (2)
    ["import * as crm from '../../crm.ts';\nconst rows = await crm.readFiltered(config, 'people', 'id,name', ownFilter(asked));", 'ui/pages/check.ts'],
    ["const rows = await (await import('../../crm.ts')).readPage(config, 'people', { fields: 'id,name' });", 'ui/pages/check.ts'],
    ["const { crmFetch: fetchIt } = await import('../crm.ts');", 'tools.ts'],
    ["const page = await source.everyone('person', 60, null);", 'pages-data/family.ts'],
    ["const found = await context.crm.findClients(asked);", 'ui/pages/edit.ts'],
    ["const again = await context.crm.findClients(`${query} Ltd`);", 'tools.ts'],
    // #1348 review, round 4: the finder's own filter, rebuilt by an opener (it would open the first row)
    ["const words = strictPatterns(wordsQuery(askedWords(asked).typed, 'person'));\nconst own = await readFiltered(context.config, 'people', 'id,name', peopleFilter(words), 1);", 'ui/pages/edit.ts'],
    ["const page = await readPage(config, 'companies', { fields: 'id,name', filter: companiesFilter(words), limit: 1 });", 'tools.ts'],
    ["const found = await context.crm[`find${'Clients'}`](asked);", 'tools.ts'],
    // #1363: a raw fetch to the REST path, or Node's own HTTP client
    ["const body = await fetch(`${config.apiUrl}/rest/people?filter=${own}`);", 'pages-data/check.ts'],
    ["const body = await globalThis.fetch(new URL('/rest/companies', config.apiUrl));", 'ui/pages/edit.ts'],
    ["const get = globalThis['fe' +\n 'tch'];", 'tools.ts'],
    ["const get = (globalThis as Record<string, unknown>)[['fe', 'tch'].join('')];", 'lists.ts'],
    ["const body = await fetch(`${apiUrl}/rest/people`, { signal: AbortSignal.timeout(2000) });", 'tools.ts'],
    ["import { request } from 'node:https';", 'pages-data/family.ts'],
    // #1373: without the "node:" prefix, and TLS
    ["import { request } from 'https';", 'pages-data/check.ts'],
    ["import http from \"http\";", 'tools.ts'],
    ["const { connect } = await import(`tls`);", 'ui/pages/edit.ts'],
    ["import { connect } from 'node:tls';", 'lists.ts'],
  ]) assert.equal(ownLookups(file, code).length > 0, true, code);
  // and lets the reads by id and the whole lists through
  for (const [code, file] of [
    ["const [record] = await readFiltered(config, collection, fields, `id[eq]:\"${id.toLowerCase()}\"`, 1);", 'pages-data/client.ts'],
    ["const page = await readPage(config, collection, { fields: 'id,name', filter: idsIn('id', wanted), limit: 5 });", 'pages-data/check.ts'],
    ["const page = await readPage(config, collection, { fields: 'id,name', limit: 50, after });", 'pages-data/family.ts'],
    ["const facts = await readFiltered(config, 'extractedFacts', FACT_FIELDS, `fieldName[ilike]:\"%${code}%\"`);", 'client-values.ts'],
  ]) assert.deepEqual(ownLookups(file, code), [], code);
  // #1348 review, round 4: find_client's one call to the CRM's finder is there exactly once (a second copy of the
  // allowed line is a second lookup)
  assert.equal(foldSource(readFileSync(`${SRC}tools.ts`, 'utf8')).split(FIND_CLIENT_CALL).length - 1, 1, 'find_client calls the CRM\'s finder once');
  // #1363: and the doctor's reachability check is the one raw fetch, there once
  assert.equal(foldSource(readFileSync(`${SRC}tools.ts`, 'utf8')).split(DOCTOR_FETCH).length - 1, 1, 'the doctor\'s reachability check is there once');
});

// #1348 review, round 4: the finder's own pieces (its words, its patterns, its filters) are used only by the finder,
// the client page's source (pages-data/client.ts) and the CRM's wiring (crm.ts); every other file of src is scanned,
// so no opener can rebuild the finder's reads and open a row of its own. The finder is never imported whole (a
// namespace or a dynamic import) outside those files either. client-values.ts has its own askedWords (the line's
// words, field-words.ts), a different function: there a plain call to it is its own.
const FINDER_PIECES = ['strictPatterns', 'accentPatterns', 'nearPatterns', 'wordsQuery', 'readSteps', 'peopleFilter', 'companiesFilter', 'askedWords'];
const FINDER_OWNERS: ReadonlySet<string> = new Set(['finder.ts', FINDER_WIRING, 'crm.ts']);
const finderPieces = (file: string, text: string): string[] => {
  if (FINDER_OWNERS.has(file)) return [];
  const folded = foldSource(text);
  const at = (index: number) => `${file}: ${folded.slice(Math.max(0, index - 30), index + 60)}`;
  const found: string[] = [];
  const ownAsked = /import\{[^}]*\baskedWords\b[^}]*\}from['"`][^'"`]*\/field-words\.ts['"`]/.test(folded);
  for (const match of folded.matchAll(new RegExp(`(?<![\\w$])(${FINDER_PIECES.join('|')})(?![\\w$])`, 'g'))) {
    // a member (finder.askedWords) is never the file's own
    if (match[1] === 'askedWords' && ownAsked && folded[(match.index ?? 0) - 1] !== '.') continue;
    found.push(`${at(match.index ?? 0)} uses the finder's own ${match[1]}`);
  }
  for (const match of folded.matchAll(/import\*as [\w$]+ from['"`][^'"`]*\bfinder(?:\.ts)?['"`]|import\(['"`][^'"`]*\bfinder(?:\.ts)?['"`]\)/g)) {
    found.push(`${at(match.index ?? 0)} imports the finder whole`);
  }
  return found;
};
const ALL_SOURCES = (): string[] => (readdirSync(SRC, { recursive: true }) as string[]).filter((name) => name.endsWith('.ts')).map((name) => name.split('\\').join('/'));

test('#1348 review, round 4: the finder\'s own words, patterns and filters are used only by the finder and its two wirings', () => {
  const files = ALL_SOURCES();
  assert.ok(files.includes('ui/pages/edit.ts') && files.includes('client-values.ts') && files.includes('demo/crm.ts') && files.includes('finder.ts'));
  assert.deepEqual(files.flatMap((file) => finderPieces(file, readFileSync(`${SRC}${file}`, 'utf8'))), []);
  for (const [code, file] of [
    // the reviewer's break: the finder's strict filter, rebuilt in Edit and its first row opened
    ["const own = await readFiltered(context.config, 'people', 'id,name', peopleFilter(strictPatterns(wordsQuery(askedWords(asked).typed, 'person'))), 1);", 'ui/pages/edit.ts'],
    ["import { readSteps } from '../../finder.ts';", 'ui/pages/check.ts'],
    ["const filter = companiesFilter([[`%${asked}%`]]);", 'tools.ts'],
    ["import * as F from '../finder.ts';\nconst words = F['strict' + 'Patterns'](query);", 'lists.ts'],
    ["const { askedWords: words } = await import('../finder.ts');", 'client-values.ts'],
    ["import { askedWords } from '../../twenty-apps/wealflow-documents/src/client-values/field-words.ts';\nconst typed = finder.askedWords(asked);", 'client-values.ts'],
    ["import { askedWords as typedWords } from '../finder.ts';", 'demo/crm.ts'],
    // the finder imported whole: its pieces could be reached by a name built from parts
    ["const finder = await import('../../finder.ts');", 'ui/pages/edit.ts'],
    ["import * as F from '../finder.ts';", 'tools.ts'],
  ]) assert.equal(finderPieces(file, code).length > 0, true, code);
  for (const [code, file] of [
    ["import { askedWords, fieldWords } from '../../twenty-apps/wealflow-documents/src/client-values/field-words.ts';\nconst allWords = askedWords(english);", 'client-values.ts'],
    ["import { memoryNameSource, searchClients, SHOWN_LIMIT, UUID } from '../finder.ts';", 'demo/crm.ts'],
    ["findPeople: (words, limit) => readFiltered(config, 'people', PERSON_FIELDS, peopleFilter(words), limit),", FINDER_WIRING],
  ]) assert.deepEqual(finderPieces(file, code), [], code);
});

// Every opener that takes a client's name, as the model calls it: the tools and the pages' openers (#1348 review:
// Edit and Check too). Each answer is kept, whole, for the checks below; an opener that stops on the fake's missing
// facts is past its name read, which is all these look at.
const OPENER_PAGES = [SHOW_CLIENT_PAGE, FAMILY_PAGE, CHECK_PAGE, EDIT_PAGE];
const OPENER_STATE = mkdtempSync(join(tmpdir(), 'wf-openers-'));
const runOpeners = async (context: ServerContext, asked: string): Promise<string[]> => {
  const answers: string[] = [];
  const quietly = async (run: () => Promise<unknown>) => {
    try { answers.push(JSON.stringify(await run())); } catch (error) { answers.push(String(error)); }
  };
  const withState = { ...context, stateDir: OPENER_STATE };
  await quietly(() => handleToolCall('find_client', { query: asked }, context));
  await quietly(() => handleToolCall('document_status', { client: asked }, context));
  await quietly(() => handleToolCall('client_documents', { client: asked }, context));
  await quietly(() => handleToolCall('client_values', { client: asked, line: 'total income' }, context));
  for (const tool of [SHOW_CLIENT_TOOL, FAMILY_OPEN_TOOL, CHECK_OPEN_TOOL, EDIT_OPEN_TOOL]) {
    await quietly(() => handlePageToolCall(OPENER_PAGES, tool, { client: asked, name: asked }, withState));
  }
  return answers;
};

// #1338: the same, by behaviour. Every opener that takes a name is run against the fake CRM. Before a client is
// chosen, every people or companies read it makes is one the finder itself builds for those words: a whole-list read
// compared in memory, or a filter of its own, fails here.
// #1357 (the guard's scope): none of these asks opens a client, so every read is looked at, not only people and
// companies. A people or companies read by an id list (to compare names in memory) fails, and a documents or facts
// read must be keyed by the ids of the clients the finder listed (find_client's counts) or of their documents: one
// through a document's name or an extracted fact, or with no filter, fails. Any other collection fails.
// Known limit: this sees only what the openers do for the asks below, against the fake's few clients; an opener that
// looked a client up its own way only for some other ask (a longer name, a client with no documents) is caught by the
// source scan above or not at all.
// #1363 known limit: a documents or facts read keyed by the ids of the clients find_client listed (or of their
// documents) is allowed, even if its rows are then compared to the name in memory: the check sees the reads, not what
// is done with the rows. Such a read returns only rows of clients the finder listed, so it cannot find a client the
// finder did not; an opener that picked one of those clients that way is not seen here.
const CLIENT_KEYED = /(?:^|[(,])(?:personId|companyId|extractedDocumentId)\[(?:eq|in)\]:/;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
test('#1338: every people or companies read the openers make before a client is chosen is by id or the finder\'s own', async () => {
  const { askedWords, readSteps, wordsQuery, strictPatterns, accentPatterns, nearPatterns, peopleFilter, companiesFilter } = await import('../src/finder.ts');
  const crm = await startFakeCrm();
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    const context = contextFor(configFor(crm.url));
    // several match, and nothing matches (a slip): neither opens a client, so every read is a name read. #1348 review
    // (2): three words, and words with digits (a year left out, a number kept), so a lookup that waits for a longer
    // or a numbered name is run too. Allowed: the finder's filters for every read it makes (as typed, then with
    // words left out).
    for (const asked of ['Example', 'Exampel Avery', 'Exampel Avery Example', 'Example 2025', 'Example Avery 2']) {
      const before = crm.urls.length;
      const answers = await runOpeners(context, asked);
      // #1348 review, round 4: "Example" names two clients (Avery Example, Example Holdings Ltd): every one of the
      // eight openers ends in the pick (find_client lists both), so an opener that reads the finder's own filter
      // and opens a row of it is seen here too
      if (asked === 'Example') {
        assert.equal(answers.length, 8);
        const listed = JSON.parse(JSON.parse(answers[0]).content[0].text) as { clients: { id: string }[]; sure?: boolean };
        assert.deepEqual(listed.clients.map((client) => client.id), [P_AVERY, C_ACME], `find_client: ${answers[0].slice(0, 300)}`);
        for (const answer of answers.slice(1)) assert.match(answer, /2 clients match that name/, answer.slice(0, 300));
      }
      const allowed = new Set<string>();
      for (const step of readSteps(askedWords(asked))) {
        const person = wordsQuery(step.words, 'person');
        const company = wordsQuery(step.words, 'company');
        for (const patterns of [strictPatterns(person), accentPatterns(person), nearPatterns(person)]) if (patterns !== null) allowed.add(`people ${peopleFilter(patterns)}`);
        for (const patterns of [strictPatterns(company), accentPatterns(company), nearPatterns(company)]) if (patterns !== null) allowed.add(`companies ${companiesFilter(patterns)}`);
      }
      const all = crm.urls.slice(before).map((url) => new URL(url, 'http://localhost'));
      const reads = all.filter((url) => /^\/rest\/(people|companies)$/.test(url.pathname));
      assert.ok(reads.filter((url) => /like/i.test(url.searchParams.get('filter') ?? '')).length >= 8, `${asked}: the openers asked by name (${reads.length})`);
      for (const url of reads) {
        const filter = url.searchParams.get('filter');
        assert.ok(filter !== null && allowed.has(`${url.pathname.slice(6)} ${filter}`), `${asked}: ${url.pathname} ${filter}`);
      }
      // #1357: the clients find_client listed, and their documents: the only ids a documents or facts read may name
      const listed = (JSON.parse(JSON.parse(answers[0]).content[0].text) as { clients: { id: string }[] }).clients.map((client) => client.id);
      const known = new Set([...listed, ...baseDocuments.filter((row) => listed.includes(String(row.personId)) || listed.includes(String(row.companyId))).map((row) => String(row.id))]);
      const words = asked.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);
      for (const url of all.filter((one) => !reads.includes(one))) {
        const filter = url.searchParams.get('filter');
        const what = `${asked}: ${url.pathname} ${filter}`;
        assert.ok(/^\/rest\/(?:extractedDocuments|extractedFacts(?:\/groupBy)?)$/.test(url.pathname), `${what}: reads another collection before a client is chosen`);
        assert.ok(filter !== null && CLIENT_KEYED.test(filter), `${what}: not keyed by a client's or document's id`);
        assert.ok(!/like/i.test(filter) && !words.some((word) => filter.toLowerCase().includes(word)), `${what}: looks for the name`);
        assert.ok((filter.match(UUIDS) ?? []).every((one) => known.has(one.toLowerCase())), `${what}: names an id the finder did not list`);
      }
    }
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

// #1348 review: digits typed after a name are never said back, even as three short groups in separate strings.
test('#1348 review: no opener says back digit groups typed with a name (a SIN in pieces)', async () => {
  const groups = ['046', '454', '286'];
  const crm = await startFakeCrm();
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    const context = contextFor(configFor(crm.url));
    const [a, b, c] = groups;
    for (const asked of [`Avery Example ${a} ${b} ${c}`, `Avery Example ${a}-${b}-${c}`, `Avery Example (SIN ${a} ${b} ${c})`, `Avery Example ${a} ${b} ${c} 2025`, `Avery Example 2025 ${a}${b} ${c}`]) {
      const answers = await runOpeners(context, asked);
      assert.equal(answers.length, 8);
      for (const answer of answers) {
        const runs = answer.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '').match(/\d+/g) ?? [];
        assert.ok(!runs.some((run) => groups.some((group) => run.includes(group))), `${asked}: ${answer.slice(0, 300)}`);
      }
    }
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

// ---------- the firm's documents ----------

test('read: every READY document, newest read first, with whose it is or no client yet', async () => {
  const crm = await startFakeCrm();
  try {
    const answer = await firmDocuments(sourceFor(crm.url), { show: 'read' });
    assert.equal(answer.total, 6);
    assert.equal(answer.showing, '1 to 6 of 6');
    assert.equal(answer.next, null);
    assert.equal(answer.summary, 'WealFlow read 6 documents. Newest first.');
    assert.deepEqual(answer.documents.map((row) => [row.document, row.client]), [
      ['NOA 2024', null],
      ['NOA 2025', 'Avery Example'],
      ['T2 2024', 'Example Holdings Ltd'],
      ['T2 2025', 'Example Holdings Ltd'],
      ['T1 2025', 'Avery Example'],
      ['T1 2024', 'Avery Example'],
    ]);
    assert.ok(answer.documents.every((row) => row.status === 'read' && row.read !== null && row.uploaded !== null));
    assertAskedNothingPrivate(crm.urls);
    assert.ok(crm.urls.some((url) => decodeURIComponent(url).includes('order_by=pagesReadAt[DescNullsLast]')));
  } finally {
    await crm.stop();
  }
});

test('being read is uploaded, reading and waiting for the budget; failed says why, or that no reason was saved', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    const reading = await firmDocuments(source, { show: 'being_read' });
    assert.equal(reading.total, 3);
    assert.deepEqual(reading.documents.map((row) => [row.uploaded, row.status, row.client]), [
      [dayOf(at(8, 10)), 'being read', null],
      [dayOf(at(8, 9)), 'being read', 'Avery Example'],
      [dayOf(at(6, 10)), 'being read', null],
    ]);
    assert.equal(reading.summary, '3 documents are still being read. Newest upload first.');
    const failed = await firmDocuments(source, { show: 'failed' });
    assert.equal(failed.total, 2);
    assert.deepEqual(failed.documents.map((row) => row.why), ['No reason was saved.', 'This document couldn’t be read. Upload it again.']);
    // The client's name is SIN-shaped: the tool answer masks it (below); here it is as the CRM has it.
    assert.equal(failed.documents[1].client, `Slip ${SIN_NAME}`);
  } finally {
    await crm.stop();
  }
});

test('new: uploaded or read since the start of yesterday, or since a day asked for; a bad day is refused', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    const fresh = await firmDocuments(source, { show: 'new' });
    assert.equal(fresh.since, dayOf(new Date(2026, 11, 7)));
    // the NOA 2025 read on the 7th, the T2 2024 uploaded on the 6th but read on the 7th, the failed one at 23:59,
    // and the 8th's three
    assert.deepEqual(fresh.documents.map((row) => row.document).sort(), ['Document year not set', 'Document year not set', 'NOA 2024', 'NOA 2025', 'T2 2024', 'Tax slip year not set'].sort());
    assert.equal(fresh.total, 6);
    assert.equal(fresh.summary, `6 documents uploaded or read since ${dayOf(new Date(2026, 11, 7))}. Newest upload first.`);
    const sinceThe8th = await firmDocuments(source, { show: 'new', since: '2026-12-08' });
    assert.equal(sinceThe8th.total, 3);
    for (const bad of ['yesterday', '2026-02-30', '2026-13-01', '07-12-2026']) {
      await assert.rejects(firmDocuments(source, { show: 'new', since: bad }), ListError, bad);
    }
    assert.deepEqual(startOfDay(undefined, new Date(2026, 0, 1, 9)), new Date(2025, 11, 31), 'yesterday across a new year');
  } finally {
    await crm.stop();
  }
});

test('pages: 25 at a time with the total; the next word has no digit, keeps "new" on its start, and fits only its own list', async () => {
  const many: Row[] = Array.from({ length: 30 }, (_, index) => doc(`eeee${String(index).padStart(4, '0')}`, {
    documentFamily: 'T1', year: 2025, createdAt: at(8, 0, index), pagesReadAt: at(8, 1, index),
  }));
  const crm = await startFakeCrm({ documents: many });
  try {
    const source = sourceFor(crm.url);
    const first = await firmDocuments(source, { show: 'new' });
    assert.equal(first.documents.length, DOCUMENT_PAGE);
    assert.equal(first.showing, '1 to 25 of 30');
    assert.ok(first.next !== null && /^[a-p]+$/.test(first.next), 'letters only');
    // A day later the same next word still counts from the first page's start.
    const later: ListSource = { ...source, now: () => new Date(2026, 11, 20) };
    const second = await firmDocuments(later, { show: 'new', page: first.next ?? '' });
    assert.equal(second.showing, '26 to 30 of 30');
    assert.equal(second.next, null);
    assert.equal(second.since, first.since);
    assert.equal(new Set([...first.documents, ...second.documents].map((row) => row.uploaded + String(row.read))).size, 1, 'all the same day');
    await assert.rejects(firmDocuments(source, { show: 'read', page: first.next ?? '' }), /another list/);
    await assert.rejects(listClients(source, { page: first.next ?? '' }), /another list/);
    const asked = crm.urls.length;
    for (const bad of ['xyz', 'abc', '123', 'ab'.repeat(3000), Buffer.from('{"list":"documents:new"}').toString('hex')]) {
      await assert.rejects(firmDocuments(source, { show: 'new', page: bad }), ListError, bad.slice(0, 20));
    }
    assert.equal(crm.urls.length, asked, 'a made-up page word never reaches the CRM');
  } finally {
    await crm.stop();
  }
});

// #1331 review: the page word is not signed, so a made-up one that names the right list must still never put its own
// text into a CRM filter. Date.parse alone takes "Dec 1 2026 (anything)": the brackets are skipped as a comment.
const LETTERS = 'abcdefghijklmnop';
const pageWord = (cursor: Record<string, unknown>): string =>
  [...Buffer.from(JSON.stringify(cursor), 'utf8')].map((byte) => LETTERS[byte >> 4] + LETTERS[byte & 15]).join('');
const FORGED_MOMENTS = [
  'Dec 1 2026 (",status[eq]:"READY)',
  '2026-12-07T05:00:00.000Z (",status[eq]:"READY)',
  '2026-12-07T05:00:00Z',
  '2026-12-07',
  '2026-02-30T05:00:00.000Z',
  ' 2026-12-07T05:00:00.000Z',
];

test('a made-up page word or day never reaches the CRM: only a moment this server wrote goes into a filter', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    // a real word works, so the made-up ones below fail for their start alone
    const good = pageWord({ list: 'documents:new', after: null, shown: 0, since: new Date(2026, 11, 7).toISOString() });
    assert.equal((await firmDocuments(source, { show: 'new', page: good })).total, 6);
    const asked = crm.urls.length;
    for (const since of FORGED_MOMENTS) {
      const forged = pageWord({ list: 'documents:new', after: null, shown: 0, since });
      await assert.rejects(firmDocuments(source, { show: 'new', page: forged }), /That page of the list is not known/, since);
      assert.equal(isoMoment(since), null, since);
      assert.throws(() => newFilter(since), ListError, since);
    }
    for (const since of ['Dec 1 2026 (",status[eq]:"READY)', '2026-12-07 (",status[eq]:"READY)', '2026-12-07T00:00:00.000Z', '2026-12-07"']) {
      await assert.rejects(firmDocuments(source, { show: 'new', since }), /since must be a day/, since);
    }
    assert.equal(crm.urls.length, asked, 'no forged word or day made a CRM call');
    const moment = new Date(2026, 11, 7).toISOString();
    assert.equal(newFilter(moment), `or(createdAt[gte]:"${moment}",pagesReadAt[gte]:"${moment}")`);
  } finally {
    await crm.stop();
  }
});

// #1344: a made-up page word cannot make a page count past its list ("10000 to 10004 of 6"), and a made-up start
// that is not the start of a day here is refused, so it cannot shift the day the list says.
test('#1348 review: a total the CRM left out never makes the count NaN', () => {
  assert.equal(shownBefore(25, 5, undefined as unknown as number), 25);
  assert.equal(shownBefore(25, 5, Number.NaN), 25);
  assert.equal(shownBefore(Number.NaN, 5, 30), 0);
  assert.equal(shownBefore(9999, 5, 6), 1);
});

test('#1348 review: with the total left out, the summaries and the showing line never say NaN', async () => {
  const noTotal = (page: ListPage): ListPage => ({ ...page, totalCount: undefined as unknown as number });
  const source: ListSource = {
    ...DEMO_LIST_SOURCE,
    documents: async (...args) => noTotal(await DEMO_LIST_SOURCE.documents(...args)),
    everyone: async (...args) => noTotal(await DEMO_LIST_SOURCE.everyone(...args)),
  };
  const answers: { summary: string; showing: string }[] = [];
  for (const show of DOCUMENT_SHOWS) answers.push(await firmDocuments(source, { show }));
  for (const kind of CLIENTS_KINDS) answers.push(await listClients(source, { kind }));
  for (const answer of answers) {
    assert.doesNotMatch(`${answer.summary} ${answer.showing}`, /NaN|undefined|null/, JSON.stringify(answer));
    assert.doesNotMatch(answer.showing, / of /, answer.showing);
  }
  assert.equal(answers[0].summary, 'Documents WealFlow read. Newest first.');
  assert.equal(answers[DOCUMENT_SHOWS.length].summary.startsWith("WealFlow's clients."), true, answers[DOCUMENT_SHOWS.length].summary);
});

test('#1344: a made-up count is clamped to the list; a made-up start must be the start of a day', async () => {
  const crm = await startFakeCrm();
  try {
    const source = sourceFor(crm.url);
    const read = await firmDocuments(source, { show: 'read', page: pageWord({ list: 'documents:read', after: '1', shown: 9999 }) });
    assert.equal(read.documents.length, 5);
    assert.equal(read.showing, '2 to 6 of 6');
    const past = await firmDocuments(source, { show: 'read', page: pageWord({ list: 'documents:read', after: '50', shown: 9999 }) });
    assert.equal(past.showing, 'none past 6');
    const clients = await listClients(source, { page: pageWord({ list: 'clients:all', after: null, shown: 9999, kind: 'company' }) });
    assert.equal(clients.showing, '3 to 3 of 3');
    // the start of a day here is taken and said as that day; any other moment is refused before the CRM is asked
    const day = await firmDocuments(source, { show: 'new', page: pageWord({ list: 'documents:new', after: null, shown: 0, since: new Date(2020, 0, 1).toISOString() }) });
    assert.equal(day.since, '2020-01-01');
    const asked = crm.urls.length;
    for (const since of [new Date(2020, 0, 1, 12).toISOString(), new Date(2020, 0, 1, 0, 0, 1).toISOString()]) {
      await assert.rejects(firmDocuments(source, { show: 'new', page: pageWord({ list: 'documents:new', after: null, shown: 0, since }) }), /That page of the list is not known/, since);
    }
    assert.equal(crm.urls.length, asked);
  } finally {
    await crm.stop();
  }
});

// ---------- every client ----------

test('every client: people then companies, 50 a page, with the totals; never stops at 10', async () => {
  const people: Row[] = Array.from({ length: 60 }, (_, index) => ({ id: fakeId(`b${String(index).padStart(7, '0')}`), name: { firstName: `Person${index}`, lastName: 'Filler' }, city: 'Nanaimo' }));
  const companies: Row[] = Array.from({ length: 3 }, (_, index) => ({ id: fakeId(`c${String(index).padStart(7, '0')}`), name: `Company ${index} Ltd`, address: { addressCity: 'Surrey', addressState: 'BC' } }));
  const crm = await startFakeCrm({ people, companies });
  try {
    const source = sourceFor(crm.url);
    const first = await listClients(source, {});
    assert.equal(first.clients.length, CLIENT_PAGE);
    assert.deepEqual([first.total, first.people, first.companies, first.showing], [63, 60, 3, '1 to 50 of 63']);
    assert.ok(first.clients.every((client) => client.kind === 'person'));
    assert.equal(first.summary, 'WealFlow has 63 clients (60 people, 3 companies). Pass next as page for more.');
    const second = await listClients(source, { page: first.next ?? '' });
    assert.equal(second.showing, '51 to 63 of 63');
    assert.deepEqual(second.clients.map((client) => client.kind), [...Array(10).fill('person'), 'company', 'company', 'company']);
    assert.deepEqual(second.clients.at(-1), { id: fakeId('c0000002'), kind: 'company', name: 'Company 2 Ltd', place: 'Surrey, BC' });
    assert.equal(second.next, null);
    const ids = new Set([...first.clients, ...second.clients].map((client) => client.id));
    assert.equal(ids.size, 63, 'every client once');

    const onlyCompanies = await listClients(source, { kind: 'companies' });
    assert.deepEqual([onlyCompanies.total, onlyCompanies.people, onlyCompanies.companies, onlyCompanies.clients.length], [3, null, 3, 3]);
    const onlyPeople = await listClients(source, { kind: 'people' });
    assert.deepEqual([onlyPeople.total, onlyPeople.companies, onlyPeople.clients.length], [60, null, 50]);
    await assert.rejects(listClients(source, { kind: 'all', page: onlyPeople.next ?? '' }), /another list/);
    assertAskedNothingPrivate(crm.urls);
  } finally {
    await crm.stop();
  }
});

test('every client: a people page that ends exactly full goes on to the companies; no clients is said plainly', async () => {
  const people: Row[] = Array.from({ length: 50 }, (_, index) => ({ id: fakeId(`b${String(index).padStart(7, '0')}`), name: { firstName: `P${index}`, lastName: 'Filler' }, city: '' }));
  const crm = await startFakeCrm({ people });
  try {
    const source = sourceFor(crm.url);
    const first = await listClients(source, {});
    assert.deepEqual([first.total, first.clients.length, first.showing], [51, 50, '1 to 50 of 51']);
    assert.ok(first.next !== null);
    const second = await listClients(source, { page: first.next ?? '' });
    assert.deepEqual(second.clients.map((client) => client.name), ['Example Holdings Ltd']);
    assert.deepEqual([second.showing, second.total, second.next], ['51 to 51 of 51', 51, null]);
  } finally {
    await crm.stop();
  }
  const empty = await startFakeCrm({ people: [], companies: [] });
  try {
    const none = await listClients(sourceFor(empty.url), {});
    assert.deepEqual([none.summary, none.total, none.showing, none.next], ['WealFlow has no clients yet.', 0, 'none', null]);
  } finally {
    await empty.stop();
  }
});

// ---------- the tools ----------

test('the three tools answer through the mask; a SIN-shaped name never leaves; a wrong choice is a tool error', async () => {
  const crm = await startFakeCrm();
  const saved = process.env.WEALFLOW_MCP_DEMO;
  delete process.env.WEALFLOW_MCP_DEMO;
  try {
    const context = contextFor(configFor(crm.url));
    const answers = [
      await handleToolCall('client_documents', { client: P_SIN }, context),
      await handleToolCall('list_documents', { show: 'failed' }, context),
      await handleToolCall('list_documents', {}, context),
      await handleToolCall('list_clients', {}, context),
    ];
    for (const answer of answers) assert.ok(!SIN_SHAPED.test(answer.content[0].text), answer.content[0].text);
    assert.ok(answers[1].content[0].text.includes('Slip ***-***-***'));
    assert.equal(JSON.parse(answers[2].content[0].text).show, 'read', 'read is the default');
    await assert.rejects(handleToolCall('list_documents', { show: 'everything' }, context), ToolError);
    await assert.rejects(handleToolCall('list_clients', { kind: 'staff' }, context), ToolError);
    await assert.rejects(handleToolCall('list_clients', { page: 'zz' }, context), ToolError);
    await assert.rejects(handleToolCall('list_documents', { show: 'new', since: 'last week' }, context), ToolError);
    await assert.rejects(handleToolCall('client_documents', {}, context), ToolError);
  } finally {
    if (saved !== undefined) process.env.WEALFLOW_MCP_DEMO = saved;
    await crm.stop();
  }
});

test('Today\'s buttons each have a tool that answers them: read, could not be read, being read', () => {
  const tool = TOOLS.find((item) => item.name === 'list_documents');
  assert.ok(tool !== undefined);
  // "Open documents" sends these exact words; the tool names them, and each other ask's show.
  assert.ok(tool.description.includes(TODAY_ASKS.read.replace(/\.$/, '')), 'Open documents');
  assert.match(TODAY_ASKS.failed, /could not read/);
  assert.match(tool.description, /show=failed: could not be read/);
  assert.match(TODAY_ASKS.beingRead, /still reading/);
  assert.match(tool.description, /show=being_read: still being read/);
});

// ---------- demo mode ----------

test('demo mode: the lists answer the made-up Chen firm with no CRM call, and agree with Today and the client page', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error('fetch reached');
  }) as typeof fetch;
  try {
    const config = { apiUrl: 'http://127.0.0.1:9', apiKey: 'demo-test-key', demo: true } as unknown as WealFlowConfig;
    const context = contextFor(config);
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await handleToolCall(name, args, context)).content[0].text);
    const wei = await call('client_documents', { client: 'Wei' });
    assert.deepEqual(wei.documents.map((row: { document: string }) => row.document), ['T1 2025', 'NOA 2025', 'T1 2024']);
    const read = await call('list_documents', { show: 'read' });
    const reading = await call('list_documents', { show: 'being_read' });
    const failed = await call('list_documents', { show: 'failed' });
    const fresh = await call('list_documents', { show: 'new' });
    const clients = await call('list_clients');
    const TODAY_DEMO = await demoToday();
    assert.equal(read.total, TODAY_DEMO.documentsRead);
    assert.equal(read.total, (await demoOverview()).documentsReadyForCheck);
    assert.equal(reading.total, TODAY_DEMO.beingRead);
    assert.equal(failed.total, TODAY_DEMO.failed);
    assert.equal(read.documents.filter((row: { client: string | null }) => row.client === null).length, TODAY_DEMO.documentsUnmatched);
    // Today's preview is the newest read, as the list orders them
    assert.deepEqual(read.documents.slice(0, 3).map((row: { document: string; client: string | null }) => (row.client === null ? row.document : `${row.client} ${row.document}`)), TODAY_DEMO.latestRead);
    assert.ok(fresh.total > 0, 'the demo\'s yesterday always finds some');
    assert.deepEqual([clients.total, clients.people, clients.companies], [5, 4, 1]);
    assert.equal(calls, 0, 'fetch was never called');
    assert.ok(!/\d{9}/.test(JSON.stringify([wei, read, reading, failed, fresh, clients])), 'no long digit run');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('#1344: find_client takes an id, asks about an initial, and says what it left out (demo)', async () => {
  const config = { apiUrl: 'http://127.0.0.1:9', apiKey: 'demo-test-key', demo: true } as unknown as WealFlowConfig;
  const { createDemoCrmClient } = await import('../src/demo/crm.ts');
  const context: ServerContext = { ...contextFor(config), crm: createDemoCrmClient() };
  const call = async (args: Record<string, unknown>) => JSON.parse((await handleToolCall('find_client', args, context)).content[0].text);
  const byId = await call({ query: DEMO_IDS.wei.toUpperCase() });
  assert.deepEqual(byId.clients.map((client: { displayName: string }) => client.displayName), ['Wei Chen']);
  const unknown = await call({ query: fakeId('ffff0001') });
  assert.deepEqual([unknown.clients, unknown.message], [[], 'No client has that id.']);
  const initial = await call({ query: 'W Chen' });
  assert.equal(initial.sure, false);
  assert.equal(initial.message, 'Did you mean Wei Chen? Only an initial was given for part of the name. Ask the advisor which client they mean. Never pick one yourself.');
  const sure = await call({ query: 'Wei Chen' });
  assert.equal(sure.sure, undefined);
  // #1348 review: a word left out is never sure, and is said once with the one ask
  const place = await call({ query: "Wei Chen's, Burnaby" });
  assert.deepEqual([place.clients.length, place.sure, place.ignored], [1, false, ['Burnaby']]);
  assert.equal(place.message, 'Did you mean Wei Chen? "Burnaby" was left out of the name. Ask the advisor which client they mean. Never pick one yourself.');
  const jr = await call({ query: 'Wei Chen Jr' });
  assert.equal(jr.sure, false);
  assert.match(jr.message, /^Did you mean Wei Chen\? "Jr" was left out of the name, and Jr or Sr may mean a different person \(a son or a father\)\./);
});

test('#1344: find_client takes an id against the CRM too: a person, a company, or none, read by id only', async () => {
  const crm = await startFakeCrm();
  try {
    const context = contextFor(configFor(crm.url));
    const call = async (query: string) => JSON.parse((await handleToolCall('find_client', { query }, context)).content[0].text);
    const ids = async (query: string) => (await call(query)).clients.map((client: { id: string }) => client.id);
    assert.deepEqual(await ids(` ${P_AVERY.toUpperCase()} `), [P_AVERY]);
    assert.deepEqual(await ids(C_ACME), [C_ACME]);
    assert.equal((await call(fakeId('ffff0002'))).message, 'No client has that id.');
    const named = crm.urls.map((url) => new URL(url, 'http://localhost')).filter((url) => /^\/rest\/(people|companies)$/.test(url.pathname));
    assert.ok(named.length > 0 && named.every((url) => /^id\[eq\]:"/.test(url.searchParams.get('filter') ?? '')), 'by id only');
  } finally {
    await crm.stop();
  }
});

test('demo mode: a name saved on the Edit page shows in the clients list and on the firm documents', async () => {
  try {
    recordDemoDetail(DEMO_IDS.wei, 'firstName', 'Wayne', { by: DEMO_ADVISOR, at: '2026-12-08T10:00:00Z', was: 'Wei' });
    const clients = await listClients(DEMO_LIST_SOURCE, {});
    assert.ok(clients.clients.some((row) => row.id === DEMO_IDS.wei && row.name === 'Wayne Chen'), JSON.stringify(clients.clients));
    const read = await firmDocuments(DEMO_LIST_SOURCE, { show: 'read' });
    assert.ok(read.documents.some((row) => row.client === 'Wayne Chen'));
    assert.ok(!read.documents.some((row) => row.client === 'Wei Chen'));
  } finally {
    resetDemoEdits();
  }
});

test('demo mode by the flag alone is the demo source too', async () => {
  const { listSourceFor } = await import('../src/lists.ts');
  const config = { apiUrl: 'http://127.0.0.1:9', demo: false } as unknown as WealFlowConfig;
  assert.equal(listSourceFor(config, { WEALFLOW_MCP_DEMO: '1' }), DEMO_LIST_SOURCE);
  assert.notEqual(listSourceFor(config, {}), DEMO_LIST_SOURCE);
});
