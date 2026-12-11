// The Edit page (#1309). Ways this could fail:
// - a demo rename doesn't reach find_client or the client page, so "show me <new name>" finds nobody
// - a field, or a stored value, can't be changed, or saves something else than was typed
// - a SIN typed into any field (in any spacing, grouping or width) is saved, or a SIN-shaped value on file is shown
// - a change made by someone else since the page opened is silently overwritten (#1270)
// - with the CRM, a save pretends to work or calls the CRM: until #1293 it must change nothing and say so
// - a page-only tool answers the model (no page key)
// - the model is told a value typed on the page, or a value on file
// - anything reaches stderr in a normal open, load and save
// - a bad email, phone, date or name is saved, or its reason doesn't show beside its field
// - the page navigates away, or builds anything from data as HTML
// - #1345: a message doesn't say what to type: a nine-digit phone, a choice that isn't one, a written date, a company
//   opened as a person, a name ending in a full stop said with two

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
import { createDemoCrmClient } from '../src/demo/crm.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import type { WealFlowConfig } from '../src/config.ts';
import { handleToolCall, type ServerContext } from '../src/tools.ts';
import { EDIT_LOAD_TOOL, EDIT_OPEN_TOOL, EDIT_OTHER_CLIENT, EDIT_PAGE, EDIT_PAGE_URI, EDIT_SAVE_TOOL } from '../src/ui/pages/edit.ts';
import { CLIENT_PAGE, OPEN_CLIENT_TOOL, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { CHECK_OPEN_TOOL, CHECK_PAGE } from '../src/ui/pages/check.ts';
import { oneFullStop } from '../src/full-stop.ts';
import { NO_LONGER_HERE, notFoundAs } from '../src/pages-data/wrong-kind.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import {
  DATE_FORMAT_REASON,
  detailProblem,
  EDIT_CHECK_FIELDS,
  EDIT_FIELDS,
  EDIT_NOT_CONNECTED,
  EDIT_SAVING_OFF_NOTE,
  loadEditForm,
  numberProblem,
  parseEditChanges,
  proposalFrom,
  saveClientEdits,
  SIN_FIELD_REASON,
  SIN_PHONE_REASON,
  writtenDate,
  type EditForm,
} from '../src/pages-data/edit.ts';
import { loadCheckList, looksLikeSin, notANumber, plainDigits, SIN_EDIT_REFUSED, storeDemoFix } from '../src/pages-data/check.ts';
import { maskSin } from '../src/mask.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { demoDecisionFor, resetDemoDecisions } from '../src/ui/demo/check.ts';
import { amountCents, openClient, type ClientPageData, type ClientSource } from '../src/pages-data/client.ts';

const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-edit-state-'));
const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
// A made-up phone number, built so no long digit run sits in the file.
const FAKE_PHONE = ['604', '555', '0199'].join('');
const HTML_VALUE = '<img src=x onerror="alert(1)">';

// A SIN in the forms a person or a reader may write one: plain, boxes, odd groupings, wide digits, dashes, minus.
// #1329 review: the forms that got through before, built here so no file holds a long digit run. Dots, commas,
// brackets, plus signs, pipes, colons, hashes, wide gaps, zero-width spaces, no-break spaces, and digits from other
// scripts (Arabic-Indic, Devanagari, full-width, mathematical bold), alone or inside an email, a name or an address.
const REVIEW_SIN_FORMS = (): string[] => {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const nine = digits.join('');
  const groups = (sizes: number[], gap: string): string => {
    let at = 0;
    return sizes.map((size) => { const part = nine.slice(at, at + size); at += size; return part; }).join(gap);
  };
  const shifted = (zero: number): string => digits.map((digit) => String.fromCodePoint(zero + Number(digit))).join('');
  return [
    groups([2, 3, 4], '.'),
    `(${nine.slice(0, 2)}) ${nine.slice(2, 5)}-${nine.slice(5)}`,
    `${digits.join('.')} Cedar Lane`,
    groups([3, 3, 3], '.'),
    groups([3, 3, 3], ','),
    groups([2, 3, 4], ','),
    `(${nine.slice(0, 3)}) ${nine.slice(3, 6)}-${nine.slice(6)}`,
    groups([3, 3, 3], ':'),
    groups([3, 3, 3], '    '),
    groups([3, 3, 3], '. '),
    groups([3, 3, 3], '\u00a0'),
    `${nine.slice(0, 3)} - ${nine.slice(3, 6)} / ${nine.slice(6)}`,
    digits.join('|'),
    digits.join('+'),
    digits.join(','),
    digits.join('\u200b'),
    digits.map((digit) => `${digit}#`).join(''),
    shifted(0x0660),
    shifted(0x0966),
    shifted(0xff10),
    shifted(0x1d7ce),
    `${nine}@example.com`,
    `${groups([3, 3, 3], '.')}@example.com`,
    `${groups([2, 3, 4], ',')}@example.com`,
    `${digits.join('.')}@ex.com`,
    `Wei${nine}`,
    `Unit ${groups([3, 3, 3], '-')} Cedar`,
    `${digits.join('+')} Cedar`,
  ];
};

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
  'Wei 046-454-286',
  ...REVIEW_SIN_FORMS(),
];

// ---------- a fake Twenty REST server, reads only (as the one in check-values.e2e.test.ts) ----------
const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;
const P_AVERY = fakeId('aaaa0001');
const C_ACME = fakeId('cccc0001');
const D_T1 = fakeId('dddd0001');
type Row = Record<string, unknown>;
const PEOPLE: Row[] = [{
  id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' }, emails: { primaryEmail: 'avery@example.com' },
  phones: { primaryPhoneNumber: FAKE_PHONE, primaryPhoneCallingCode: '+1' }, city: 'Victoria', dateOfBirth: '1980-01-02',
}];
const COMPANIES: Row[] = [{ id: C_ACME, name: 'Example Holdings Ltd', address: { addressStreet1: '1 Main Street', addressCity: 'Victoria', addressState: 'BC' }, taxYearEnd: '2025-06-30' }];
const DOCUMENTS: Row[] = [{ id: D_T1, status: 'READY', personId: P_AVERY, companyId: null, documentFamily: 'T1', year: 2025, pagesReadAt: '2026-12-01T10:00:00Z' }];
const FACTS: Row[] = [
  { id: fakeId('ffff0001'), personId: P_AVERY, companyId: null, extractedDocumentId: D_T1, fieldName: 't1.line_15000_total_income', extractedValue: '84210.00', editedValue: null, status: 'APPROVED', valueYear: 2025, valueYearBasis: 'DOCUMENT', holdReason: null, extractionState: null, subject: 'HOLDER' },
];
const FIELDS: Record<string, string[]> = {
  people: ['id', 'name', 'emails', 'phones', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'documentFamily', 'year', 'status', 'pagesReadAt'],
  extractedFacts: ['id', 'fieldName', 'extractedValue', 'editedValue', 'status', 'holdReason', 'extractionState', 'valueYear', 'valueYearBasis', 'subject', 'extractedDocument'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'personId', 'companyId'],
  extractedFacts: ['personId', 'companyId', 'fieldName'],
};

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
const matches = (record: Row, filter: string, collection: string): boolean => {
  const group = /^(and|or)\((.*)\)$/.exec(filter);
  if (group !== null) {
    const parts = splitTop(group[2]);
    return group[1] === 'and' ? parts.every((part) => matches(record, part, collection)) : parts.some((part) => matches(record, part, collection));
  }
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(filter);
  if (base === null) throw new BadRequest(`bad filter ${filter}`);
  const [, field, comparator, raw] = base;
  if (!FILTERABLE[collection].includes(field)) throw new BadRequest(`unknown filter field ${field}`);
  const value = unquote(raw);
  const actual = field.split('.').reduce<unknown>((inside, part) => (typeof inside === 'object' && inside !== null ? (inside as Row)[part] : undefined), record);
  if (actual === undefined || actual === null) return false;
  if (comparator === 'eq') return String(actual) === value;
  if (comparator === 'in') return splitTop(raw.slice(1, -1)).map(unquote).includes(String(actual));
  if (comparator === 'ilike' || comparator === 'like') {
    const pattern = new RegExp(`^${value.replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, comparator === 'ilike' ? 'is' : 's');
    return pattern.test(String(actual));
  }
  throw new BadRequest(`the fake does not know ${comparator}`);
};

const startFakeCrm = async () => {
  const urls: string[] = [];
  const methods: string[] = [];
  const collections: Record<string, Row[]> = { people: PEOPLE, companies: COMPANIES, extractedDocuments: DOCUMENTS, extractedFacts: FACTS };
  const server = createServer((request, response) => {
    urls.push(request.url ?? '');
    methods.push(request.method ?? '');
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://localhost');
    const collection = url.pathname.replace('/rest/', '');
    try {
      const records = collections[collection];
      if (records === undefined || request.method !== 'GET') throw new BadRequest('reads only');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      if (fields.length === 0 || fields.some((name) => !FIELDS[collection].includes(name))) throw new BadRequest(`bad fields ${fields.join(',')}`);
      const filter = url.searchParams.get('filter');
      const rows = filter === null ? records : records.filter((record) => matches(record, filter, collection));
      const page = rows.map((record) => {
        const picked: Row = { id: record.id };
        for (const field of fields) {
          if (field === 'extractedDocument') picked.extractedDocumentId = record.extractedDocumentId;
          else picked[field] = record[field];
        }
        return picked;
      });
      response.end(JSON.stringify({ data: { [collection]: page }, totalCount: rows.length, pageInfo: { hasNextPage: false, endCursor: null } }));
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
  return { config, stateDir: STATE_DIR, crm: demo ? createDemoCrmClient() : createCrmClient(config), checkProvider: async () => ({}) as never, isStateDirWritable: () => true };
};

const DEMO = { WEALFLOW_MCP_DEMO: '1' };
const NO_DEMO = {};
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
const fresh = (): void => {
  resetDemoEdits();
  resetDemoDecisions();
};

const keyOf = (result: { _meta?: Record<string, unknown> }): string => String(result._meta?.[PAGE_TOKEN_KEY]);
const WEI = { kind: 'person' as const, id: DEMO_IDS.wei };
const HOLDINGS = { kind: 'company' as const, id: DEMO_IDS.holdings };
const demoConfig = contextFor('http://127.0.0.1:9', true).config;
const formOf = async (scope: { kind: 'person' | 'company'; id: string } = WEI): Promise<EditForm> => {
  const form = await loadEditForm(demoConfig, scope, {}, DEMO);
  assert.ok(form);
  return form;
};
const detail = (form: EditForm, key: string): string => form.details.find((item) => item.key === key)?.value ?? 'missing';
const change = (form: EditForm, key: string, value: string) => ({ key: key as never, was: detail(form, key), value });
const findClient = async (query: string): Promise<string[]> => {
  const answer = await handleToolCall('find_client', { query }, contextFor('http://127.0.0.1:9', true));
  return (JSON.parse(answer.content[0].text) as { clients: Array<{ displayName: string }> }).clients.map((client) => client.displayName);
};

// ---------- tools ----------

test('the Edit page is on with WEALFLOW_MCP_PAGES=1 or demo mode; the model sees only its opener; load and save are page only', () => {
  assert.ok(!enabledPages({}).includes(EDIT_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(EDIT_PAGE));
  assert.ok(enabledPages(DEMO).includes(EDIT_PAGE));
  assert.ok(PAGES.includes(EDIT_PAGE));
  const tools = pageToolDefinitions([EDIT_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [EDIT_OPEN_TOOL]);
  for (const name of [EDIT_LOAD_TOOL, EDIT_SAVE_TOOL]) assert.ok(isAppOnly(tools.find((tool) => tool.name === name) ?? (null as never)), `${name} is page only`);
  assert.equal(tools.find((tool) => tool.name === EDIT_OPEN_TOOL)?._meta.ui.resourceUri, EDIT_PAGE_URI);
  // the client page's Edit details button asks in the chat; the opener is the tool that answers it
  assert.ok(CLIENT_PAGE.html().includes("'Edit details', 'Edit the details of '"));
  assert.match(EDIT_PAGE.opener.description, /^Open the Edit page for one client \(rename them/);
});

test('demo: a rename shows in find_client and on the client page in the same server process; the old name no longer finds them', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      assert.deepEqual(await findClient('Wei'), ['Wei Chen']);
      const form = await formOf();
      const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'lastName', 'Wong')], values: [] }, DEMO);
      assert.equal(answer.saved, true);
      assert.equal(answer.count, 1);
      assert.deepEqual(await findClient('Wei Wong'), ['Wei Wong']);
      assert.deepEqual(await findClient('Wong'), ['Wei Wong']);
      // find_client searches companies too since #1323
      assert.deepEqual(await findClient('Chen'), ['Lin Chen', 'Amy Chen', 'Ben Chen', 'Chen Holdings Ltd'], 'the old name no longer finds Wei');
      const context = contextFor('http://127.0.0.1:9', true);
      const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Wong' }, context);
      const data = shown.structuredContent as unknown as ClientPageData;
      assert.equal(data.view, 'client');
      assert.equal(data.view === 'client' ? data.client.name : '', 'Wei Wong');
      assert.match(String(shown.content[0].text), /^Wei Wong \(person\)/);
      // and the Edit page itself opens by the new name, with the stamp
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Wong' }, context);
      assert.match(String(opened.content[0].text), /^Edit page open for Wei Wong \(person\)\./);
      const reread = await formOf();
      const stamp = reread.details.find((item) => item.key === 'lastName')?.stamp;
      assert.equal(stamp?.by, 'Demo advisor');
      assert.equal(stamp?.was, 'Chen');
      assert.ok(!Number.isNaN(Date.parse(stamp?.at ?? '')));
    });
  } finally {
    fresh();
  }
});

test('demo: each person field and each company field saves, stamped via chat, and the client page shows what it shows', async () => {
  fresh();
  try {
    const person: Record<string, string> = {
      firstName: 'Wen', lastName: "O'Neil-Chen", dateOfBirth: '1979-04-15', maritalStatus: 'Separated',
      email: 'wen@example.org', phone: '+1 (604) 555-0100', address: '12 Birch Road', city: 'Richmond',
    };
    assert.deepEqual(Object.keys(person).sort(), EDIT_FIELDS.person.map((field) => field.key).sort(), 'every person field is tried');
    let form = await formOf();
    for (const [key, value] of Object.entries(person)) {
      const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, key, value)], values: [] }, DEMO);
      assert.equal(answer.saved, true, key);
      form = await formOf();
      assert.equal(detail(form, key), value, key);
      assert.ok(form.details.find((item) => item.key === key)?.stamp, `${key} is stamped`);
    }
    const page = await openClient(DEMO_CLIENT_SOURCE, DEMO_IDS.wei);
    assert.equal(page.view === 'client' ? page.client.name : '', "Wen O'Neil-Chen");
    assert.deepEqual(page.view === 'client' ? page.client.details : [], ['Person', 'Born April 15, 1979', 'Richmond']);
    const company: Record<string, string> = { companyName: 'Chen Family Holdings Ltd', taxYearEnd: '2025-09-30', address: '1 Pier Way', city: 'Surrey', province: 'AB' };
    assert.deepEqual(Object.keys(company).sort(), EDIT_FIELDS.company.map((field) => field.key).sort(), 'every company field is tried');
    let companyForm = await formOf(HOLDINGS);
    const answer = await saveClientEdits(demoConfig, HOLDINGS, { details: Object.entries(company).map(([key, value]) => change(companyForm, key, value)), values: [] }, DEMO);
    assert.deepEqual(answer, { saved: true, message: 'Saved 5 changes via chat. Demo: only the demo changed, nothing in WealFlow.', count: 5, problems: [], changed: [] });
    companyForm = await formOf(HOLDINGS);
    for (const [key, value] of Object.entries(company)) assert.equal(detail(companyForm, key), value, key);
    const holdings = await openClient(DEMO_CLIENT_SOURCE, 'Family Holdings');
    assert.equal(holdings.view === 'client' ? holdings.client.name : '', 'Chen Family Holdings Ltd');
    assert.deepEqual(await findClient('Family Holdings'), ['Chen Family Holdings Ltd'], 'find_client finds the company by its new name (#1323)');
    assert.deepEqual(holdings.view === 'client' ? holdings.client.details : [], ['Company', 'Tax year ends September 30', 'Surrey, AB']);
    // an optional field may be cleared; a required one may not
    const cleared = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'email', '')], values: [] }, DEMO);
    assert.equal(cleared.saved, true);
    assert.equal(detail(await formOf(), 'email'), '');
    const emptyName = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'firstName', '')], values: [] }, DEMO);
    assert.deepEqual(emptyName.problems, [{ field: 'firstName', reason: "First name can't be empty." }]);
  } finally {
    fresh();
  }
});

test('demo: a value edit goes through Check values\' own fix, shows on the client page, and is stamped with what it was', async () => {
  fresh();
  try {
    const form = await loadEditForm(demoConfig, WEI, { line: '15000', form: 'T1', year: '2024' }, DEMO);
    assert.ok(form);
    assert.equal(form.match.length, 1);
    const target = form.values.find((value) => value.factId === form.match[0]);
    assert.deepEqual(target && [target.code, target.name, target.form, target.shown, target.was, target.amount, target.checked], ['15000', 'Total income', 'T1 2024', '$79,950', '79950.00', true, true]);
    // by name too
    assert.deepEqual((await loadEditForm(demoConfig, WEI, { line: 'total income', year: '2024' }, DEMO))?.match, form.match);
    // a line on both the T1 and the notice is said, never guessed
    const both = await loadEditForm(demoConfig, WEI, { line: '15000', year: '2025' }, DEMO);
    assert.equal(both?.match.length, 2);
    assert.deepEqual(both?.notes, ['2 values match the line asked for. Fix the one you mean.']);
    const answer = await saveClientEdits(demoConfig, WEI, { details: [], values: [{ factId: form.match[0], was: '79950.00', value: '$79,590' }] }, DEMO);
    assert.equal(answer.saved, true);
    assert.deepEqual(demoDecisionFor(form.match[0]), { status: 'EDITED', editedValue: '79590.00' }, 'stored as Check values stores a fix');
    const after = await formOf();
    const saved = after.values.find((value) => value.factId === form.match[0]);
    assert.equal(saved?.shown, '$79,590');
    assert.equal(saved?.stamp?.was, '$79,950');
    const page = await openClient(DEMO_CLIENT_SOURCE, DEMO_IDS.wei);
    const t1 = page.view === 'client' ? page.client.sections.find((section) => section.title === 'T1 return') : undefined;
    const total = t1?.rows.find((row) => row.code === '15000');
    assert.deepEqual(total?.cells.map((cell) => cell.text), ['$84,210', '$79,590']);
    // an amount stays an amount, in Check values' own words (#1357)
    const words = await saveClientEdits(demoConfig, WEI, { details: [], values: [{ factId: form.match[0], was: '79590.00', value: 'about eighty' }] }, DEMO);
    assert.deepEqual(words.problems, [{ field: `value:${form.match[0]}`, reason: notANumber('Total income').replace(' Nothing was changed.', '') }]);
    // a SIN or business number line is never listed; a company lists its T2 lines
    assert.ok(after.values.every((value) => !/sin|business/i.test(value.name)));
    assert.deepEqual((await formOf(HOLDINGS)).values.map((value) => [value.code, value.form]), [['300', 'T2 2025'], ['360', 'T2 2025'], ['770', 'T2 2025']]);
  } finally {
    fresh();
  }
});

test('#1357: a value fix takes Check values\' number rule, decided by the line, never by the value before', async () => {
  fresh();
  try {
    const form = await loadEditForm(demoConfig, WEI, { line: '15000', form: 'T1', year: '2024' }, DEMO);
    assert.ok(form && form.match.length === 1);
    const factId = form.match[0];
    // the value on file was read with a misplaced comma, so it reads as words, not an amount
    const misread = ['79', '95', '0'].join(',');
    storeDemoFix(factId, misread);
    assert.equal(amountCents(misread), null);
    const after = await formOf();
    const target = after.values.find((value) => value.factId === factId);
    assert.ok(target);
    assert.deepEqual([target.shown, target.amount], [misread, true], 'a money line by its field');
    // words are still refused on that line, in Check values' words; a number is saved
    const words = await saveClientEdits(demoConfig, WEI, { details: [], values: [{ factId, was: misread, value: 'about eighty' }] }, DEMO);
    assert.deepEqual([words.saved, words.message, words.problems], [false, EDIT_CHECK_FIELDS, [{ field: `value:${factId}`, reason: notANumber('Total income').replace(' Nothing was changed.', '') }]]);
    assert.deepEqual(demoDecisionFor(factId), { status: 'EDITED', editedValue: misread }, 'nothing saved');
    // the same rule as Check values: what amountCents reads is taken, nothing else
    for (const typed of ['61000', '$61,000', '61,000.50', '-1,200', 'sixty one thousand', '61,00,0', 'Nil']) {
      assert.equal(numberProblem(target, typed) === null, amountCents(typed) !== null, typed);
    }
    const saved = await saveClientEdits(demoConfig, WEI, { details: [], values: [{ factId, was: misread, value: '$79,590' }] }, DEMO);
    assert.equal(saved.saved, true, saved.message);
    assert.deepEqual(demoDecisionFor(factId), { status: 'EDITED', editedValue: '79590.00' });
  } finally {
    fresh();
  }
});

test('#1357: day-first written dates, a small day and an ordinal day, are read; a date before 1900 is left out at the opener', () => {
  for (const [typed, date] of [
    ['4 March 1979', '1979-03-04'],
    ['14th March 1979', '1979-03-14'],
    ['1st May 1980', '1980-05-01'],
    ['2nd June, 1979', '1979-06-02'],
    ['9 Sept 1980', '1980-09-09'],
  ]) assert.equal(writtenDate(typed), date, typed);
  for (const typed of ['14 March 1899', '1899-12-31', 'December 31 1899']) {
    const proposal = proposalFrom({ dateOfBirth: typed }, 'person');
    assert.deepEqual([proposal.details, proposal.left], [{}, ["Date of birth (a date before 1900 can't be saved)"]], typed);
  }
  assert.deepEqual(proposalFrom({ taxYearEnd: '31 December 1899' }, 'company').left, ["Tax year end (a date before 1900 can't be saved)"]);
  // 1900 itself is filled in, and the save takes it
  assert.deepEqual(proposalFrom({ dateOfBirth: '1 January 1900' }, 'person').details, { dateOfBirth: '1900-01-01' });
  const birth = EDIT_FIELDS.person.find((field) => field.key === 'dateOfBirth');
  assert.ok(birth);
  assert.equal(detailProblem(birth, '1900-01-01'), null);
  assert.notEqual(detailProblem(birth, '1899-12-31'), null);
});

test('#1357: a client opened as the wrong kind: its name goes through the SIN mask here, and no name is said plainly', async () => {
  const sinName = ['046', '454', '286'].join(' ');
  const records: Record<string, Record<string, unknown>> = {
    named: { id: 'named', name: `Holdings ${sinName} Ltd` },
    blank: { id: 'blank', name: '' },
    person: { id: 'person', name: { firstName: ' ', lastName: '' } },
  };
  const source = {
    person: async (id: string) => (id === 'person' ? records.person : undefined),
    company: async (id: string) => (id === 'person' ? undefined : records[id]),
  } as unknown as ClientSource;
  const masked = await notFoundAs(source, 'person', 'named', 'edit');
  assert.ok(!masked.includes(sinName.split(' ')[1]), masked);
  assert.equal(masked, maskSin(`Holdings ${sinName} Ltd is a company, not a person. To open it as a company, ask Claude to edit Holdings ${sinName} Ltd.`));
  assert.equal(await notFoundAs(source, 'person', 'blank', 'edit'), 'This client has no name on file. It is a company, not a person. To open it, ask Claude to edit it as a company.');
  assert.equal(await notFoundAs(source, 'company', 'person', 'show'), 'This client has no name on file. It is a person, not a company. To open it, ask Claude to show it as a person.');
  for (const text of [masked, await notFoundAs(source, 'person', 'blank', 'edit')]) assert.doesNotMatch(text, /Unnamed/);
});

test('a SIN in any form is refused in every field and in a value fix; nothing changes; the reason sits on the field', async () => {
  fresh();
  try {
    for (const scope of [WEI, HOLDINGS]) {
      const form = await formOf(scope);
      const fact = form.values[0].factId;
      for (const value of SIN_FORMS) {
        // #1345: in the phone field, nine digits (an extension at the end not counted) also say what a phone needs
        const own = plainDigits(value.replace(/\s*(?:ext\.?|x)\s*\d{1,6}\s*$/i, '')).replace(/\D/g, '');
        const reasonFor = (kind: string): string => (kind === 'phone' && own.length === 9 ? SIN_PHONE_REASON : SIN_FIELD_REASON);
        for (const field of EDIT_FIELDS[scope.kind]) {
          const answer = await saveClientEdits(demoConfig, scope, { details: [change(form, field.key, value)], values: [] }, DEMO);
          assert.deepEqual(answer, { saved: false, message: SIN_EDIT_REFUSED, count: 1, problems: [{ field: field.key, reason: reasonFor(field.kind) }], changed: [] }, `${field.key} ${JSON.stringify(value)}`);
        }
        // the field check refuses it on its own too, so a later caller of it can't let one through
        for (const field of EDIT_FIELDS[scope.kind]) assert.equal(detailProblem(field, value), reasonFor(field.kind), `${field.key} ${JSON.stringify(value)}`);
        const fix = await saveClientEdits(demoConfig, scope, { details: [], values: [{ factId: fact, was: form.values[0].was, value }] }, DEMO);
        assert.equal(fix.message, SIN_EDIT_REFUSED, JSON.stringify(value));
      }
      // one SIN among good changes refuses the whole save
      const mixed = await saveClientEdits(demoConfig, scope, { details: [change(form, 'city', 'Delta'), change(form, 'address', SIN_FORMS[0])], values: [] }, DEMO);
      assert.equal(mixed.saved, false);
      assert.deepEqual(await formOf(scope), form, 'nothing changed');
    }
    assert.equal(demoDecisionFor((await formOf()).values[0].factId), undefined);
    // and in real mode too, before anything else
    const real = await saveClientEdits(contextFor('http://127.0.0.1:9').config, WEI, { details: [{ key: 'city', was: '', value: SIN_FORMS[1] }], values: [] }, NO_DEMO);
    assert.equal(real.message, SIN_EDIT_REFUSED);
  } finally {
    fresh();
  }
});

test('#1329 review: a phone of exactly nine digits is refused however spaced; a real phone, a postal code, a unit and a date still save', async () => {
  fresh();
  try {
    const nine = ['12', '345', '6789'];
    const phone = EDIT_FIELDS.person.find((field) => field.key === 'phone');
    assert.ok(phone);
    for (const form of [nine.join(''), nine.join(' '), nine.join('.'), `(${nine[0]}) ${nine[1]}-${nine[2]}`, `+${nine.join('')}`]) {
      assert.equal(detailProblem(phone, form), SIN_PHONE_REASON, form);
      assert.equal(looksLikeSin(form), true, form);
    }
    const ordinary: Array<[string, string]> = [
      ['phone', FAKE_PHONE],
      ['phone', '+1 604 555 0199'],
      ['phone', '(604) 555-0199'],
      ['address', 'Unit 12, 345 Main St'],
      ['address', '48 Cedar Lane, V5H 2A1'],
      ['dateOfBirth', '1979-04-15'],
      ['city', 'Port Moody'],
    ];
    for (const [key, value] of ordinary) {
      assert.equal(looksLikeSin(value), false, `${key} ${value}`);
      const form = await formOf();
      const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, key, value)], values: [] }, DEMO);
      assert.equal(answer.saved, true, `${key} ${value}: ${answer.message}`);
      assert.equal((await formOf()).details.find((detail) => detail.key === key)?.value, value);
    }
    // amounts in a value fix are still amounts
    for (const value of ['81,460', '$81,460.00', '1,234,567.89', '-1,265', '79,590']) assert.equal(looksLikeSin(value), false, value);
  } finally {
    fresh();
  }
});

// #1329 re-review: the reviewer's 26 Edmonton, Calgary and Vancouver addresses. A value is SIN-shaped exactly when the
// chat's SIN mask (mask.ts, #1322/#1328) would hide part of it, so the Edit page and Check values never hide or refuse
// what the chat shows, and never show what it hides.
const REVIEW_ADDRESSES = ['1203-10234 89 Ave NW', '#1203 10234 89 Ave NW', 'Suite 300, 10123 99 St NW', '301-10234 89 Ave NW', '1203 - 10234 89 Ave NW',
  'Unit 1203, 10234 89 Ave NW', '2105-10221 104 St NW', '1501-10035 Saskatchewan Dr NW', '#2302 10136 104 St NW', '1405 9909 104 St NW',
  '12 Street NE', '3615 49 St NW', '1001-1288 W Georgia St', '2502-1111 Alberni St', '1203-11 Bay St', 'PO Box 12345 Stn Main',
  'RR 2 Site 5 Box 12', '12345 Range Road 221', '1203 12345 107 Ave NW', '5-10234 89 Ave NW', '120-10234 89 Ave NW', '1203-1023 89 Ave NW',
  '4507-10180 103 St NW', '10234 89 Ave NW, Unit 1203', '1203 - 1234 56 Ave', 'Unit 301, 1234 56 Ave', '1501-10035 Dr NW'];
// The one the mask hides too: a street word right after a 4-5 number is none of the address shapes (mask.ts, #1330),
// so it is refused here the same way. "1501-10035 Saskatchewan Dr NW" saves since #1330.
const MASK_HIDES = new Set(['1501-10035 Dr NW']);

test('#1329 re-review: the SIN check agrees with the mask; high-rise addresses save and show; a phone keeps its extension', async () => {
  fresh();
  try {
    for (const value of REVIEW_ADDRESSES) {
      assert.equal(looksLikeSin(value), maskSin(value) !== value, `the check and the mask agree on ${value}`);
      assert.equal(looksLikeSin(value), MASK_HIDES.has(value), value);
    }
    const address = EDIT_FIELDS.person.find((field) => field.key === 'address');
    assert.ok(address);
    for (const value of REVIEW_ADDRESSES.filter((one) => !MASK_HIDES.has(one))) {
      assert.equal(detailProblem(address, value), null, value);
      const answer = await saveClientEdits(demoConfig, WEI, { details: [change(await formOf(), 'address', value)], values: [] }, DEMO);
      assert.equal(answer.saved, true, `${value}: ${answer.message}`);
      const shown = (await formOf()).details.find((detail) => detail.key === 'address');
      assert.equal(shown?.value, value);
      assert.equal(shown?.hidden, false, `${value} shows`);
    }
    for (const value of MASK_HIDES) assert.equal(detailProblem(address, value), SIN_FIELD_REASON, value);
    // a phone extension is kept in the value and not counted as the phone's digits
    const phone = EDIT_FIELDS.person.find((field) => field.key === 'phone');
    assert.ok(phone);
    for (const value of ['604-555-0199 ext 12', '604-555-0199 x12', '604-555-0199 ext. 1234', '+1 (604) 555-0199 ext 123', '+1 604 555 0199 x 9', '1-800-555-0199', '555-0199', '+44 20 7946 0958']) {
      assert.equal(detailProblem(phone, value), null, value);
    }
    const answer = await saveClientEdits(demoConfig, WEI, { details: [change(await formOf(), 'phone', '604-555-0199 ext 12')], values: [] }, DEMO);
    assert.equal(answer.saved, true, answer.message);
    assert.equal((await formOf()).details.find((detail) => detail.key === 'phone')?.value, '604-555-0199 ext 12');
    // the mask on main hides these two, so they are refused as SIN-shaped, as main hides them
    for (const value of ['604 555 0199 #12', '+33 1 23 45 67 89']) {
      assert.notEqual(maskSin(value), value, value);
      assert.equal(detailProblem(phone, value), SIN_FIELD_REASON, value);
    }
  } finally {
    fresh();
  }
});

test('demo: a rename shows in Check values, the same process', async () => {
  fresh();
  try {
    const before = await loadCheckList(demoConfig, undefined, undefined, DEMO);
    assert.ok(before.rows.some((row) => row.client === 'Lin Chen'));
    const lin = { kind: 'person' as const, id: DEMO_IDS.lin };
    const form = await formOf(lin);
    const answer = await saveClientEdits(demoConfig, lin, { details: [change(form, 'lastName', 'Chen-Wong')], values: [] }, DEMO);
    assert.equal(answer.saved, true);
    const after = await loadCheckList(demoConfig, undefined, undefined, DEMO);
    assert.ok(after.rows.some((row) => row.client === 'Lin Chen-Wong'), 'Check values shows the new name');
    assert.ok(!after.rows.some((row) => row.client === 'Lin Chen'), 'and not the old one');
    assert.equal(after.rows.length, before.rows.length);
  } finally {
    fresh();
  }
});

test('the opener leaves a SIN-shaped proposal out, says so without the value, and the page never gets it', async () => {
  fresh();
  await withDemoEnv(true, async () => {
    const context = contextFor('http://127.0.0.1:9', true);
    const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', city: SIN_FORMS[0], lastName: 'Wong', value: SIN_FORMS[3], line: '15000', year: '2024' }, context);
    const text = String(opened.content[0].text);
    assert.equal(text, 'Edit page open for Wei Chen (person). Filled in for the advisor to check: last name. Left out: City (it looked like a SIN), the new value (it looked like a SIN). Nothing is saved until the advisor presses Save changes on the page (demo: only the demo changes).');
    assert.deepEqual((opened.structuredContent as { proposed: unknown }).proposed, { details: { lastName: 'Wong' } });
    assert.ok(!JSON.stringify([opened.content, (opened.structuredContent as { proposed: unknown }).proposed]).includes('454'));
  });
});

test('two advisors: a field changed since the page opened is not overwritten; the save says which, and saves on a second try', async () => {
  fresh();
  try {
    const mine = await formOf();
    // someone else changes the city and the value first
    const other = await saveClientEdits(demoConfig, WEI, { details: [change(mine, 'city', 'Coquitlam')], values: [{ factId: mine.values[0].factId, was: mine.values[0].was, value: '85,000' }] }, DEMO);
    assert.equal(other.saved, true);
    const late = await saveClientEdits(demoConfig, WEI, { details: [change(mine, 'city', 'Delta'), change(mine, 'email', 'wei@example.net')], values: [{ factId: mine.values[0].factId, was: mine.values[0].was, value: '84,999' }] }, DEMO);
    assert.deepEqual(late, {
      saved: false,
      message: 'Not saved: 2 fields were changed by someone else since you opened this page. Check the new values and save again.',
      count: 3,
      problems: [],
      changed: ['city', `value:${mine.values[0].factId}`],
    });
    const now = await formOf();
    assert.equal(detail(now, 'city'), 'Coquitlam', 'the other advisor\'s change stands');
    assert.equal(detail(now, 'email'), 'wei.chen@example.com', 'nothing of the refused save went in');
    assert.equal(now.values[0].shown, '$85,000');
    // read again, the advisor decides again: now it saves
    const again = await saveClientEdits(demoConfig, WEI, { details: [change(now, 'city', 'Delta')], values: [] }, DEMO);
    assert.equal(again.saved, true);
    assert.equal(detail(await formOf(), 'city'), 'Delta');
  } finally {
    fresh();
  }
});

test('each field checks its format in place: email, phone, date, name, choice, length, one line; nothing is looked up', () => {
  const field = (key: string) => [...EDIT_FIELDS.person, ...EDIT_FIELDS.company].find((item) => item.key === key) ?? (null as never);
  const now = new Date('2026-12-08T12:00:00Z');
  const cases: Array<[string, string, string | null]> = [
    ['email', 'wei@example.com', null],
    ['email', 'wei@example', 'Use an email like name@example.com.'],
    ['email', 'wei example.com', 'Use an email like name@example.com.'],
    ['phone', '604-555-0142', null],
    ['phone', '+1 (604) 555-0142', null],
    ['phone', '555-01', 'Use 7 to 15 digits; spaces, dashes, brackets, a leading + and an extension (ext 12) are fine.'],
    ['phone', 'call me', 'Use 7 to 15 digits; spaces, dashes, brackets, a leading + and an extension (ext 12) are fine.'],
    ['dateOfBirth', '1979-02-29', 'Use a real date, written YYYY-MM-DD.'],
    ['dateOfBirth', '14/03/1979', DATE_FORMAT_REASON],
    ['dateOfBirth', '2027-01-01', "A date of birth can't be in the future."],
    ['dateOfBirth', '1980-02-29', null],
    ['taxYearEnd', '2027-01-31', null],
    ['firstName', 'Zoë-Anne', null],
    ['firstName', 'Wei2', 'Use letters, spaces, apostrophes, hyphens and periods only.'],
    ['firstName', HTML_VALUE, 'Use letters, spaces, apostrophes, hyphens and periods only.'],
    ['lastName', '', "Last name can't be empty."],
    ['companyName', '', "Company name can't be empty."],
    ['maritalStatus', 'Living common-law', null],
    ['maritalStatus', 'complicated', 'Pick one: Married, Living common-law, Widowed, Divorced, Separated or Single.'],
    ['province', 'Ontario', 'Pick one: AB, BC, MB, NB, NL, NS, NT, NU, ON, PE, QC, SK or YT.'],
    ['address', 'x'.repeat(201), 'Use 200 characters or fewer.'],
    ['address', 'x'.repeat(200), null],
    ['city', 'Burnaby\nVancouver', 'Use one line, with no special characters.'],
    ['address', '', null],
  ];
  for (const [key, value, reason] of cases) assert.equal(detailProblem(field(key), value, now), reason, `${key} ${JSON.stringify(value).slice(0, 30)}`);
});

// ---------- #1345: messages that say what to type ----------

test('#1345: a nine-digit phone is refused as SIN-shaped and told it needs 10 digits; only a phone gets that line', async () => {
  fresh();
  try {
    const nine = ['604', '555', '019'];
    const phone = EDIT_FIELDS.person.find((field) => field.key === 'phone');
    const city = EDIT_FIELDS.person.find((field) => field.key === 'city');
    assert.ok(phone && city);
    assert.equal(SIN_PHONE_REASON, "This looks like a SIN, so it can't be saved from the chat. If this is a phone number, it needs 10 digits.");
    for (const value of [nine.join(''), nine.join('-'), `(${nine[0]}) ${nine[1]}-${nine[2]}`, `${nine.join(' ')} ext 12`]) {
      assert.equal(detailProblem(phone, value), SIN_PHONE_REASON, value);
    }
    // the same digits in another field: no phone words
    assert.equal(detailProblem(city, nine.join('')), SIN_FIELD_REASON);
    // a SIN-shaped phone of another length is not told it needs 10 digits
    assert.equal(detailProblem(phone, '+33 1 23 45 67 89'), SIN_FIELD_REASON);
    // the save names the phone with the same words
    const form = await formOf();
    const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'phone', nine.join('-')), change(form, 'city', nine.join(''))], values: [] }, DEMO);
    assert.deepEqual(answer.problems, [{ field: 'phone', reason: SIN_PHONE_REASON }, { field: 'city', reason: SIN_FIELD_REASON }]);
    // the opener says it too, without the digits
    await withDemoEnv(true, async () => {
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', phone: nine.join(' ') }, contextFor('http://127.0.0.1:9', true));
      const text = String(opened.content[0].text);
      assert.match(text, /Left out: Phone \(it looked like a SIN; if it is a phone number, it needs 10 digits\)\./);
      assert.ok(!text.includes(nine[2]));
    });
    // ten digits save
    assert.equal(detailProblem(phone, [...nine, '9'].join('')), null);
  } finally {
    fresh();
  }
});

test('#1345: a choice that is not one of the field\'s choices is not filled in; the opener and the save name the choices', async () => {
  fresh();
  try {
    const MARITAL = 'Married, Living common-law, Widowed, Divorced, Separated or Single';
    const common = proposalFrom({ maritalStatus: 'engaged' }, 'person');
    assert.deepEqual(common.details, {}, '"engaged" is left empty');
    assert.deepEqual(common.left, [`Marital status (not one of its choices; use ${MARITAL})`]);
    // the same choice in other letters is the choice
    assert.deepEqual(proposalFrom({ maritalStatus: 'married' }, 'person').details, { maritalStatus: 'Married' });
    assert.deepEqual(proposalFrom({ maritalStatus: 'living common law' }, 'person').details, { maritalStatus: 'Living common-law' });
    assert.deepEqual(proposalFrom({ province: 'bc' }, 'company').details, { province: 'BC' });
    assert.deepEqual(proposalFrom({ province: 'Atlantis' }, 'company').left, ['Province (not one of its choices; use AB, BC, MB, NB, NL, NS, NT, NU, ON, PE, QC, SK or YT)']);
    await withDemoEnv(true, async () => {
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', maritalStatus: 'engaged' }, contextFor('http://127.0.0.1:9', true));
      assert.equal(String(opened.content[0].text), `Edit page open for Wei Chen (person). Left out: Marital status (not one of its choices; use ${MARITAL}). Nothing is saved until the advisor presses Save changes on the page (demo: only the demo changes).`);
      assert.deepEqual((opened.structuredContent as { proposed: unknown }).proposed, { details: {} });
    });
    // a save with it saves nothing and says which choices there are
    const form = await formOf();
    const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'maritalStatus', 'engaged')], values: [] }, DEMO);
    assert.deepEqual(answer.problems, [{ field: 'maritalStatus', reason: `Pick one: ${MARITAL}.` }]);
    assert.equal(detail(await formOf(), 'maritalStatus'), detail(form, 'maritalStatus'));
  } finally {
    fresh();
  }
});

test('#1345: a written date becomes YYYY-MM-DD; a date that can\'t be read for sure, or doesn\'t exist, says "Type the date as YYYY-MM-DD"', async () => {
  fresh();
  try {
    const read: Array<[string, string | null]> = [
      ['March 14 1979', '1979-03-14'],
      ['14 March 1979', '1979-03-14'],
      ['1979/03/14', '1979-03-14'],
      ['Mar. 14th, 1979', '1979-03-14'],
      ['march 14, 1979', '1979-03-14'],
      ['14-Mar-1979', '1979-03-14'],
      ['Sept 3 1980', '1980-09-03'],
      ['1979-3-4', '1979-03-04'],
      ['1979.03.14', '1979-03-14'],
      ['1979-03-14', '1979-03-14'],
      ['February 29 1980', '1980-02-29'],
      // never guessed: March 4 or April 3
      ['03/04/1979', null],
      ['14/03/1979', null],
      ['03-04-1979', null],
      // not a real date
      ['February 30 1979', null],
      ['1979/02/29', null],
      ['1979/14/03', null],
      ['31 April 1979', null],
      // not a date
      ['March 1979', null],
      ['Marchy 14 1979', null],
      ['spring of 1979', null],
    ];
    for (const [typed, date] of read) assert.equal(writtenDate(typed), date, typed);
    const birth = EDIT_FIELDS.person.find((field) => field.key === 'dateOfBirth');
    assert.ok(birth);
    // the date check comes before the length check: never "10 characters or fewer"
    for (const typed of ['March 14 1979', 'spring of 1979', '03/04/1979']) assert.equal(detailProblem(birth, typed), DATE_FORMAT_REASON, typed);
    assert.equal(DATE_FORMAT_REASON, 'Type the date as YYYY-MM-DD.');
    // the opener fills a written date in as YYYY-MM-DD, and leaves out one it can't read for sure
    assert.deepEqual(proposalFrom({ dateOfBirth: 'March 14 1979' }, 'person').details, { dateOfBirth: '1979-03-14' });
    assert.deepEqual(proposalFrom({ taxYearEnd: '31 December 2025' }, 'company').details, { taxYearEnd: '2025-12-31' });
    for (const typed of ['03/04/1979', 'February 30 1979']) {
      const proposal = proposalFrom({ dateOfBirth: typed }, 'person');
      assert.deepEqual([proposal.details, proposal.left], [{}, ['Date of birth (type the date as YYYY-MM-DD)']], typed);
    }
    // a save of a written date saves it as YYYY-MM-DD; one it can't read saves nothing and says how to write it
    const form = await formOf();
    assert.notEqual(detail(form, 'dateOfBirth'), '1979-06-02');
    const saved = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'dateOfBirth', 'June 2nd, 1979')], values: [] }, DEMO);
    assert.equal(saved.saved, true, saved.message);
    assert.equal(detail(await formOf(), 'dateOfBirth'), '1979-06-02');
    const ambiguous = await saveClientEdits(demoConfig, WEI, { details: [change(await formOf(), 'dateOfBirth', '03/04/1979')], values: [] }, DEMO);
    assert.deepEqual(ambiguous.problems, [{ field: 'dateOfBirth', reason: DATE_FORMAT_REASON }]);
    const missing = await saveClientEdits(demoConfig, WEI, { details: [change(await formOf(), 'dateOfBirth', 'February 30 1979')], values: [] }, DEMO);
    assert.deepEqual(missing.problems, [{ field: 'dateOfBirth', reason: DATE_FORMAT_REASON }]);
    assert.equal(detail(await formOf(), 'dateOfBirth'), '1979-06-02', 'nothing else saved');
  } finally {
    fresh();
  }
});

// The Edit load's own handler, past the page key: its words for a client asked as the wrong kind, or gone.
const editLoad = async (args: Record<string, unknown>, context: ServerContext) => {
  const tool = EDIT_PAGE.pageTools.find((candidate) => candidate.name === EDIT_LOAD_TOOL);
  assert.ok(tool !== undefined);
  return tool.handler(args, context);
};

test('#1345: a company opened as a person (or a person as a company) says what it is and how to open it', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Chen' }, context);
      const clientKey = keyOf(shown);
      await assert.rejects(handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: DEMO_IDS.holdings, kind: 'person', pageToken: clientKey }, context),
        { message: 'Chen Holdings Ltd is a company, not a person. To open it as a company, ask Claude to show Chen Holdings Ltd.' });
      await assert.rejects(handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: DEMO_IDS.wei, kind: 'company', pageToken: clientKey }, context),
        { message: 'Wei Chen is a person, not a company. To open it as a person, ask Claude to show Wei Chen.' });
      await assert.rejects(handlePageToolCall([CLIENT_PAGE], OPEN_CLIENT_TOOL, { clientId: '0000beef-0000-4000-8000-00000000beef', kind: 'person', pageToken: clientKey }, context), { message: NO_LONGER_HERE });
      // #1372: through the page tool a key for Wei loads only Wei; the load's own words, when it is reached, are these
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen' }, context);
      const other = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.holdings, pageToken: keyOf(opened) }, context);
      assert.deepEqual([other.isError, other.content[0].text], [true, EDIT_OTHER_CLIENT]);
      await assert.rejects(editLoad({ clientKind: 'person', clientId: DEMO_IDS.holdings }, context),
        { message: 'Chen Holdings Ltd is a company, not a person. To open it as a company, ask Claude to edit Chen Holdings Ltd.' });
      await assert.rejects(editLoad({ clientKind: 'person', clientId: '0000beef-0000-4000-8000-00000000beef' }, context), { message: NO_LONGER_HERE });
    });
  } finally {
    fresh();
  }
});

test('#1345: after a rename to a name ending in a full stop, no message says "Inc.."', async () => {
  fresh();
  try {
    // only a pair of full stops right after a letter is joined; an ellipsis stays
    assert.equal(oneFullStop('Chen Holdings Inc.. Ask again.'), 'Chen Holdings Inc. Ask again.');
    assert.equal(oneFullStop('Loading...'), 'Loading...');
    const holdings = await formOf(HOLDINGS);
    const renamed = await saveClientEdits(demoConfig, HOLDINGS, { details: [change(holdings, 'companyName', 'Chen Holdings Inc.')], values: [] }, DEMO);
    assert.equal(renamed.saved, true, renamed.message);
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const words: string[] = [];
      for (const [page, name, args] of [
        [CHECK_PAGE, CHECK_OPEN_TOOL, { client: 'Chen' }],
        [EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Chen' }],
        [EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Chen Holdings' }],
      ] as const) {
        const answer = await handlePageToolCall([page], name, args, context);
        words.push(String(answer.content[0].text), String((answer.structuredContent as { message?: string }).message ?? ''));
      }
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Chen Holdings' }, context);
      const loaded = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'company', clientId: DEMO_IDS.holdings, pageToken: keyOf(opened) }, context);
      words.push(String(loaded.content[0].text));
      const wrongKind = await editLoad({ clientKind: 'person', clientId: DEMO_IDS.holdings }, context).catch((error: Error) => error.message);
      words.push(String(wrongKind));
      assert.match(words[0], /Chen Holdings Inc\. Ask again with the full name\.$/, words[0]);
      assert.equal(words[1], words[0], 'the page shows the same words');
      assert.match(words[2], /Chen Holdings Inc\. Ask again with the full name\.$/);
      assert.equal(words.at(-2), 'Edit page for Chen Holdings Inc.');
      assert.equal(words.at(-1), 'Chen Holdings Inc. is a company, not a person. To open it as a company, ask Claude to edit Chen Holdings Inc.');
      for (const text of words) assert.ok(!/[A-Za-z]\.\.(?!\.)/.test(text), text);
    });
  } finally {
    fresh();
  }
});

test('a save with a bad field saves nothing and names each field with its reason, never the value typed', async () => {
  fresh();
  try {
    const form = await formOf();
    const answer = await saveClientEdits(demoConfig, WEI, { details: [change(form, 'city', 'Delta'), change(form, 'email', 'not-an-email'), change(form, 'phone', '12')], values: [] }, DEMO);
    assert.deepEqual(answer, {
      saved: false,
      message: EDIT_CHECK_FIELDS,
      count: 3,
      problems: [
        { field: 'email', reason: 'Use an email like name@example.com.' },
        { field: 'phone', reason: 'Use 7 to 15 digits; spaces, dashes, brackets, a leading + and an extension (ext 12) are fine.' },
      ],
      changed: [],
    });
    assert.equal(detail(await formOf(), 'city'), 'Burnaby', 'the good change waits too');
    // malformed lists are refused whole
    const bad = ['nope', '[]', '{}', JSON.stringify({ details: [{ key: 'sin', was: '', value: '1' }] }), JSON.stringify({ details: [{ key: 'city', was: '', value: 'a' }, { key: 'city', was: '', value: 'b' }] }),
      JSON.stringify({ details: [{ key: 'companyName', was: '', value: 'x' }] }), JSON.stringify({ values: [{ factId: 'x', was: '', value: '1' }] }), JSON.stringify({ details: [{ key: 'city', was: '', value: 'x'.repeat(1001) }] }),
      JSON.stringify({ values: Array.from({ length: 21 }, (_, index) => ({ factId: fakeId(`eeee${String(index).padStart(4, '0')}`), was: '', value: '1' })) })];
    for (const raw of bad) assert.throws(() => parseEditChanges(raw, 'person'), Error, raw.slice(0, 40));
  } finally {
    fresh();
  }
});

test('with the CRM: the page reads only, saving is not connected (no CRM call at all), and fields the CRM lacks are not offered', async () => {
  const crm = await startFakeCrm();
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Avery', lastName: 'Sample', maritalStatus: 'Single' }, context);
      assert.equal(opened.content[0].text, "Edit page open for Avery Example (person). Filled in for the advisor to check: last name. Left out: Marital status (WealFlow has no such field yet). Saving from the chat isn't connected yet, so the page shows the details read only; the advisor changes them in WealFlow.");
      const loaded = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: P_AVERY, pageToken: keyOf(opened) }, context);
      const form = loaded.structuredContent as unknown as EditForm;
      assert.equal(form.saving, 'not-connected');
      assert.deepEqual(form.details.map((item) => [item.key, item.value]), [['firstName', 'Avery'], ['lastName', 'Example'], ['dateOfBirth', '1980-01-02'], ['email', 'avery@example.com'], ['phone', `+1 ${FAKE_PHONE}`], ['city', 'Victoria']]);
      assert.deepEqual(form.values.map((value) => [value.code, value.form, value.shown]), [['15000', 'T1 2025', '$84,210']]);
      const before = crm.urls.length;
      const saved = await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: P_AVERY, changes: JSON.stringify({ details: [{ key: 'lastName', was: 'Example', value: 'Sample' }] }), pageToken: keyOf(opened) }, context);
      assert.deepEqual(saved.structuredContent, { saved: false, message: EDIT_NOT_CONNECTED, count: 1, problems: [], changed: [] });
      assert.equal(saved.content[0].text, 'Not saved: 1 change.');
      assert.equal(crm.urls.length, before, 'no CRM request at all for a save');
      assert.ok(crm.methods.every((method) => method === 'GET'));
      const company = await loadEditForm(context.config, { kind: 'company', id: C_ACME }, {}, NO_DEMO);
      assert.deepEqual(company?.details.map((item) => item.key), ['companyName', 'taxYearEnd', 'address', 'city', 'province']);
    });
  } finally {
    await crm.stop();
  }
});

test('demo mode never calls the CRM, for open, load, save and find_client', async () => {
  const crm = await startFakeCrm();
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor(crm.url, true);
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Lin', city: 'Delta' }, context);
      const loaded = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.lin, pageToken: keyOf(opened) }, context);
      const form = loaded.structuredContent as unknown as EditForm;
      await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.lin, changes: JSON.stringify({ details: [change(form, 'city', 'Delta')] }), pageToken: keyOf(opened) }, context);
      await handleToolCall('find_client', { query: 'Lin' }, context);
      assert.equal(crm.urls.length, 0);
    });
  } finally {
    fresh();
    await crm.stop();
  }
});

test('the page-only tools refuse a call without the page key or with a made-up one', async () => {
  fresh();
  await withDemoEnv(true, async () => {
    const context = contextFor('http://127.0.0.1:9', true);
    const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen' }, context);
    assert.deepEqual(opened.structuredContent, { clientKind: 'person', clientId: DEMO_IDS.wei, ask: {}, proposed: { details: {} }, [PAGE_TOKEN_DATA_KEY]: keyOf(opened) });
    const changes = JSON.stringify({ details: [{ key: 'lastName', was: 'Chen', value: 'Wong' }] });
    for (const [name, args] of [[EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei }], [EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, changes }]] as const) {
      assert.equal((await handlePageToolCall([EDIT_PAGE], name, { ...args }, context)).isError, true, `${name} without a key`);
      assert.equal((await handlePageToolCall([EDIT_PAGE], name, { ...args, pageToken: 'made-up' }, context)).isError, true, `${name} with a made-up key`);
    }
    assert.equal(detail(await formOf(), 'lastName'), 'Chen', 'nothing saved');
    const bad = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: 'not-an-id', pageToken: keyOf(opened) }, context);
    assert.deepEqual([bad.isError, bad.content[0].text], [true, EDIT_OTHER_CLIENT], '#1372: words that name no client are another client');
    await assert.rejects(editLoad({ clientKind: 'person', clientId: 'not-an-id' }, context), /Invalid arguments/);
    const none = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Nobody' }, context);
    assert.match(String(none.content[0].text), /^No client matches that name/);
    const several = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Chen' }, context);
    assert.match(String(several.content[0].text), /clients match that name: .*Ask again with the full name\.$/);
  });
});

test('the model is told field names and counts, never a value typed on the page or a value on file', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', address: '7 Elm Court', line: '15000', form: 'T1', year: '2024', value: '79590' }, context);
      assert.equal(opened.content[0].text, 'Edit page open for Wei Chen (person). Filled in for the advisor to check: street address, line 15000 total income (T1 2024). Nothing is saved until the advisor presses Save changes on the page (demo: only the demo changes).');
      const form = (await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, line: '15000', form: 'T1', year: '2024', pageToken: keyOf(opened) }, context)).structuredContent as unknown as EditForm;
      const typed = ['Typed Street 99', 'typed@example.org', 'Typedname'];
      const changes = { details: [change(form, 'address', typed[0]), change(form, 'email', typed[1]), change(form, 'firstName', typed[2])], values: [{ factId: form.match[0], was: '79950.00', value: '79,123' }] };
      const saved = await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, changes: JSON.stringify(changes), pageToken: keyOf(opened) }, context);
      assert.equal(saved.content[0].text, 'Saved 4 changes.');
      const refused = await handlePageToolCall([EDIT_PAGE], EDIT_SAVE_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, changes: JSON.stringify({ details: [{ key: 'email', was: typed[1], value: 'bad email typed' }] }), pageToken: keyOf(opened) }, context);
      assert.equal(refused.content[0].text, 'Not saved: 1 change.');
      for (const result of [opened, saved, refused]) {
        const told = JSON.stringify(result.content);
        for (const value of [...typed, '79,123', '79123', 'bad email typed', 'Cedar', 'Burnaby', '79,950', '79950', 'wei.chen']) assert.ok(!told.includes(value), `the model is not told ${value}`);
      }
      // the save's data (for the page) holds no value typed either
      assert.ok(!typed.some((value) => JSON.stringify(saved.structuredContent).includes(value)));
    });
  } finally {
    fresh();
  }
});

test('over stdio in demo mode: rename on the Edit page, then find_client and the client page find the new name; nothing goes to stderr', async () => {
  const crm = await startFakeCrm();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url, WEALFLOW_STATE_DIR: join(tmpdir(), `wf-edit-${process.pid}-${Date.now()}`) });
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
  type Result = { content: Array<{ text: string }>; structuredContent: Record<string, unknown>; _meta: Record<string, string>; isError?: boolean };
  const call = async (name: string, args: Record<string, unknown>): Promise<Result> => (await request('tools/call', { name, arguments: args })).result as Result;
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
    const tools = ((await request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.ok(tools.some((tool) => tool.name === EDIT_OPEN_TOOL));
    assert.deepEqual(tools.find((tool) => tool.name === EDIT_SAVE_TOOL)?._meta?.ui?.visibility, ['app']);
    const read = (await request('resources/read', { uri: EDIT_PAGE_URI })).result as { contents: Array<{ mimeType: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const opened = await call(EDIT_OPEN_TOOL, { client: 'Wei Chen', lastName: 'Lam' });
    const pageToken = opened._meta[PAGE_TOKEN_KEY];
    const { clientKind, clientId } = opened.structuredContent as { clientKind: string; clientId: string };
    const form = (await call(EDIT_LOAD_TOOL, { clientKind, clientId, pageToken })).structuredContent as unknown as EditForm;
    const saved = await call(EDIT_SAVE_TOOL, { clientKind, clientId, pageToken, changes: JSON.stringify({ details: [change(form, 'lastName', 'Lam')] }) });
    assert.equal(saved.content[0].text, 'Saved 1 change.');
    const found = await call('find_client', { query: 'Wei Lam' });
    assert.match(found.content[0].text, /"displayName":"Wei Lam"/);
    const shown = await call(SHOW_CLIENT_TOOL, { client: 'Wei Lam' });
    assert.match(shown.content[0].text, /^Wei Lam \(person\)/);
    assert.equal(crm.urls.length, 0, 'demo mode never called the CRM');
    // the one line every start writes, and nothing else: no value, no refusal. (Node's own warning about a module
    // type in the documents app's package, which every start prints on main too, is set aside.)
    const ours = stderr.replace(/^\(node:\d+\) \[[A-Z_]+\] Warning:[\s\S]*?to show where the warning was created\)\n/gm, '');
    assert.equal(ours, 'wealflow-mcp pages: chat app "test", shows pages: yes\n');
    assert.ok(!/Lam|Chen|\$|\d{4}/.test(ours));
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
  type(value: string): void {
    this.value = value;
    this.listeners.input?.();
    this.listeners.change?.();
  }
  focus(): void {
    this.focused = true;
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

type ToolCall = { name: string; arguments: Record<string, unknown> };
type Answer = (call: ToolCall) => unknown;
const opener = (extra: Record<string, unknown> = {}) => ({ content: [], _meta: { [PAGE_TOKEN_KEY]: 'key-from-opener' }, structuredContent: { clientKind: 'person', clientId: DEMO_IDS.wei, ask: {}, proposed: { details: {} }, ...extra } });

const runEdit = (answer: Answer, opened: Record<string, unknown> = opener()) => {
  const page = new FakeNode('main');
  const calls: ToolCall[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        const reply = (result: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result } });
        if (message.method === 'ui/initialize') reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: {}, hostContext: {} });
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
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, Date, JSON, isFinite, isNaN });
  for (const script of [...EDIT_PAGE.html().matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])) vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const buttons = () => page.all().filter((node) => node.tagName === 'button');
  const button = (label: string) => {
    const found = buttons().find((node) => node.textContent === label);
    assert.ok(found, `button ${label}`);
    return found;
  };
  const control = (id: string) => {
    const found = page.all().find((node) => node.attrs.id === id);
    assert.ok(found, `control ${id}`);
    return found;
  };
  const fieldOf = (id: string) => page.all().find((node) => node.className === 'field' && node.children.some((child) => child.attrs.id === id));
  return { page, calls, sent, settle, buttons, button, control, fieldOf };
};

const answerData = (data: unknown) => ({ content: [{ type: 'text', text: 'form' }], structuredContent: data });
const F1 = fakeId('99990001');
const F2 = fakeId('99990002');
const FIXTURE: EditForm = {
  client: { id: DEMO_IDS.wei, kind: 'person', name: 'Wei Chen' },
  details: [
    { key: 'firstName', label: 'First name', kind: 'name', value: 'Wei', required: true, max: 100, hidden: false },
    { key: 'lastName', label: 'Last name', kind: 'name', value: 'Chen', required: true, max: 100, hidden: false },
    { key: 'dateOfBirth', label: 'Date of birth', kind: 'date', value: '1979-03-14', required: false, max: 10, hidden: false },
    { key: 'maritalStatus', label: 'Marital status', kind: 'choice', value: 'Married', required: false, max: 30, choices: ['Married', 'Single'], hidden: false },
    { key: 'email', label: 'Email', kind: 'email', value: 'wei.chen@example.com', required: false, max: 254, hidden: false },
    { key: 'phone', label: 'Phone', kind: 'phone', value: '', required: false, max: 30, hidden: true },
    { key: 'address', label: 'Street address', kind: 'text', value: '48 Cedar Lane', required: false, max: 200, hidden: false, stamp: { by: 'Demo advisor', at: new Date().toISOString(), was: HTML_VALUE } },
    { key: 'city', label: 'City', kind: 'text', value: 'Burnaby', required: false, max: 100, hidden: false },
  ],
  values: [
    { factId: F1, code: '15000', name: 'Total income', form: 'T1 2024', year: '2024', shown: '$79,950', was: '79950.00', amount: true, hidden: false, checked: true },
    { factId: F2, code: '26000', name: 'Taxable income', form: 'T1 2025', year: '2025', shown: '$79,640', was: '79640.00', amount: true, hidden: false, checked: false },
  ],
  match: [],
  notes: [],
  saving: 'demo',
};
const fixture = (change: (form: EditForm) => void = () => {}): EditForm => {
  const form = JSON.parse(JSON.stringify(FIXTURE)) as EditForm;
  change(form);
  return form;
};
const savedAnswer = (count: number) => answerData({ saved: true, message: `Saved ${count} changes via chat. Demo: only the demo changed, nothing in WealFlow.`, count, problems: [], changed: [] });
const pageAnswers = (save: Answer, form: () => EditForm = () => fixture()): Answer => (call) => (call.name === EDIT_LOAD_TOOL ? answerData(form()) : save(call));
const sentChanges = (calls: ToolCall[]) => JSON.parse(String(calls.filter((call) => call.name === EDIT_SAVE_TOOL).at(-1)?.arguments.changes));

test('the page shows each detail in its own labelled box, a SIN-shaped one hidden, a stamp as text; one primary action; nothing from data as HTML', async () => {
  const { page, calls, settle, buttons, control, fieldOf } = runEdit(pageAnswers(() => savedAnswer(0)));
  await settle();
  assert.ok(page.textContent.includes('Edit Wei Chen'));
  assert.match(page.textContent, /Person · last changed via chat \d{2}:\d{2} today/);
  assert.equal(control('f-firstName').value, 'Wei');
  assert.equal(control('f-dateOfBirth').attrs.type, 'date');
  assert.equal(control('f-email').attrs.type, 'email');
  assert.equal(control('f-maritalStatus').tagName, 'select');
  assert.equal(control('f-maritalStatus').value, 'Married');
  assert.ok(page.textContent.includes('Hidden: looks like a SIN. Change it in WealFlow.'));
  assert.ok(!page.all().some((node) => node.attrs.id === 'f-phone'), 'no box for a hidden value');
  assert.ok(fieldOf('f-address')?.textContent.includes(`Saved via chat · Demo advisor · `), 'the stamp');
  assert.ok(fieldOf('f-address')?.textContent.includes(`was ${HTML_VALUE}`), 'HTML in data shows as text');
  assert.ok(!page.all().some((node) => ['img', 'a', 'script', 'iframe', 'form'].includes(node.tagName)));
  assert.deepEqual(buttons().filter((node) => node.className === 'pri').map((node) => node.textContent), ['Save changes']);
  // values: only a stamped, matched or open one shows; the rest behind one button
  assert.deepEqual(buttons().map((node) => node.textContent), ['Save changes', 'Fix a value']);
  assert.deepEqual(calls.map((call) => [call.name, call.arguments.clientId, call.arguments.pageToken]), [[EDIT_LOAD_TOOL, DEMO_IDS.wei, 'key-from-opener']]);
  assert.ok(!/NaN|undefined|null/.test(page.textContent));
});

test('a proposal opens filled in, says what it was, and takes focus; Save changes sends only what changed, with what it read', async () => {
  const opened = opener({ proposed: { details: { lastName: 'Wong', city: 'Burnaby' }, value: '79590' }, ask: { line: '15000', year: '2024' } });
  const { page, calls, settle, control, fieldOf, button } = runEdit(pageAnswers(() => savedAnswer(2), () => fixture((form) => { form.match = [F1]; })), opened);
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].arguments)), { clientKind: 'person', clientId: DEMO_IDS.wei, line: '15000', year: '2024', pageToken: 'key-from-opener' });
  assert.equal(control('f-lastName').value, 'Wong');
  assert.ok(fieldOf('f-lastName')?.textContent.includes('Was Chen. Not saved yet.'));
  assert.equal(control(`v-${F1}`).value, '79590');
  assert.ok(page.textContent.includes('Was $79,950. Not saved yet.'));
  assert.ok(control(`v-${F1}`).focused, 'the filled-in value takes focus');
  button('Save changes').click();
  await settle();
  assert.deepEqual(sentChanges(calls), { details: [{ key: 'lastName', was: 'Chen', value: 'Wong' }], values: [{ factId: F1, was: '79950.00', value: '79590' }] });
  assert.ok(page.textContent.includes('Saved 2 changes via chat.'));
  assert.equal(calls.filter((call) => call.name === EDIT_LOAD_TOOL).length, 2, 'read again after a save');
  assert.ok(button('Save changes').focused);
});

test('Enter saves from any box; Escape puts a detail back and closes a value fix; Fix and Cancel work by keyboard', async () => {
  const { page, calls, settle, control, button } = runEdit(pageAnswers(() => savedAnswer(1)));
  await settle();
  control('f-city').type('Delta');
  control('f-city').key('Escape');
  await settle();
  assert.equal(control('f-city').value, 'Burnaby');
  assert.ok(control('f-city').focused);
  button('Fix a value').click();
  await settle();
  assert.ok(page.all().filter((node) => node.textContent === 'Fix').length === 2);
  const fix = page.all().find((node) => node.tagName === 'button' && node.attrs['aria-label'] === 'Fix 26000 Taxable income, T1 2025');
  assert.ok(fix);
  fix.click();
  await settle();
  assert.equal(control(`v-${F2}`).value, '79,640');
  assert.ok(control(`v-${F2}`).focused);
  control(`v-${F2}`).key('Escape');
  await settle();
  assert.ok(!page.all().some((node) => node.attrs.id === `v-${F2}`));
  assert.ok(page.all().find((node) => node.attrs['aria-label'] === 'Fix 26000 Taxable income, T1 2025')?.focused, 'focus back on its Fix');
  control('f-email').type('wei@example.net');
  control('f-email').key('Enter');
  await settle();
  assert.deepEqual(sentChanges(calls), { details: [{ key: 'email', was: 'wei.chen@example.com', value: 'wei@example.net' }], values: [] });
  // nothing changed: said, nothing sent
  const before = calls.length;
  button('Save changes').click();
  await settle();
  assert.equal(calls.length, before);
  assert.ok(page.textContent.includes('Nothing changed yet. Change a field, then save.'));
});

test('#1357: a money line read blank or as words opens its Fix empty or as read, with the number keyboard', async () => {
  const blankAndWords = () => fixture((form) => {
    Object.assign(form.values[1], { shown: 'Blank', was: '' });
    Object.assign(form.values[0], { shown: '79,95,0', was: '79,95,0' });
  });
  const { page, settle, control } = runEdit(pageAnswers(() => savedAnswer(0), blankAndWords));
  await settle();
  const fixOf = (label: string) => page.all().find((node) => node.tagName === 'button' && node.attrs['aria-label'] === label);
  page.all().find((node) => node.tagName === 'button' && node.textContent === 'Fix a value')?.click();
  await settle();
  fixOf('Fix 26000 Taxable income, T1 2025')?.click();
  await settle();
  assert.equal(control(`v-${F2}`).value, '', 'never the word Blank');
  assert.equal(control(`v-${F2}`).attrs.inputmode, 'decimal');
  fixOf('Fix 15000 Total income, T1 2024')?.click();
  await settle();
  assert.equal(control(`v-${F1}`).value, '79,95,0');
  assert.equal(control(`v-${F1}`).attrs.inputmode, 'decimal', 'a money line by its field, whatever was read');
});

test('a refused save shows each reason beside its field, announced, and moves focus to the first one', async () => {
  const refuse = () => answerData({ saved: false, message: EDIT_CHECK_FIELDS, count: 2, problems: [{ field: 'email', reason: 'Use an email like name@example.com.' }, { field: 'city', reason: SIN_FIELD_REASON }], changed: [] });
  const { page, settle, control, fieldOf, button } = runEdit(pageAnswers(refuse));
  await settle();
  control('f-city').type(SIN_FORMS[0]);
  control('f-email').type('nope');
  button('Save changes').click();
  await settle();
  assert.ok(page.textContent.includes(EDIT_CHECK_FIELDS));
  assert.ok(fieldOf('f-email')?.textContent.includes('Use an email like name@example.com.'));
  assert.ok(fieldOf('f-city')?.textContent.includes(SIN_FIELD_REASON));
  assert.equal(control('f-email').attrs['aria-describedby'], 'n-email');
  assert.ok(control('f-email').focused, 'the first field with a problem, in page order');
  assert.equal(control('f-email').value, 'nope', 'what was typed stays to fix');
});

test('changed by someone else: the page reads again, shows what it reads now, keeps what was typed, and saves on the next press', async () => {
  let form = fixture();
  let saves = 0;
  const save = () => {
    saves += 1;
    if (saves === 1) {
      form = fixture((next) => { next.details[7].value = 'Coquitlam'; });
      return answerData({ saved: false, message: 'Not saved: 1 field was changed by someone else since you opened this page. Check the new value and save again.', count: 1, problems: [], changed: ['city'] });
    }
    return savedAnswer(1);
  };
  const { page, calls, settle, control, fieldOf, button } = runEdit(pageAnswers(save, () => form));
  await settle();
  control('f-city').type('Delta');
  button('Save changes').click();
  await settle();
  assert.ok(page.textContent.includes('Not saved: 1 field was changed by someone else'));
  assert.ok(fieldOf('f-city')?.textContent.includes('Someone changed this since you opened the page. It now reads Coquitlam. Your change is still in the box: save again to replace it.'));
  assert.equal(control('f-city').value, 'Delta');
  assert.ok(control('f-city').focused);
  button('Save changes').click();
  await settle();
  assert.deepEqual(sentChanges(calls), { details: [{ key: 'city', was: 'Coquitlam', value: 'Delta' }], values: [] }, 'the second save is made knowing the new value');
});

// #1329 review: advisor B changed city and email; advisor A changed only city. A's refused save must not bring back
// A's old email as a change of A's, or A's second save would undo B's email.
test('changed by someone else: a field this advisor never touched takes the new stored value, and the next save leaves it alone', async () => {
  let form = fixture();
  let saves = 0;
  const save = () => {
    saves += 1;
    if (saves === 1) {
      form = fixture((next) => { next.details[7].value = 'Coquitlam'; next.details[4].value = 'b.new@example.com'; });
      return answerData({ saved: false, message: 'Not saved: 1 field was changed by someone else since you opened this page. Check the new value and save again.', count: 1, problems: [], changed: ['city'] });
    }
    return savedAnswer(1);
  };
  const { calls, settle, control, fieldOf, button } = runEdit(pageAnswers(save, () => form));
  await settle();
  control('f-city').type('Delta');
  button('Save changes').click();
  await settle();
  assert.equal(control('f-email').value, 'b.new@example.com', 'the untouched email shows what is stored now');
  assert.ok(!(fieldOf('f-email')?.textContent ?? '').includes('Not saved yet'), 'the email is not shown as a pending change');
  assert.equal(control('f-city').value, 'Delta', 'what this advisor typed is kept');
  button('Save changes').click();
  await settle();
  assert.deepEqual(sentChanges(calls), { details: [{ key: 'city', was: 'Coquitlam', value: 'Delta' }], values: [] }, 'only the city is sent; the other advisor\'s email stands');
});

// The same, from a proposal: a field the model proposed and the advisor kept is the advisor's change; an untouched one is not.
test('changed by someone else after a proposal: the proposed field stays proposed, every other field takes the new stored value', async () => {
  let form = fixture();
  let saves = 0;
  const save = () => {
    saves += 1;
    if (saves === 1) {
      form = fixture((next) => { next.details[1].value = 'Chen-Liu'; next.details[4].value = 'b.new@example.com'; });
      return answerData({ saved: false, message: 'Not saved: 1 field was changed by someone else since you opened this page. Check the new value and save again.', count: 1, problems: [], changed: ['lastName'] });
    }
    return savedAnswer(1);
  };
  const { calls, settle, control, button } = runEdit(pageAnswers(save, () => form), opener({ proposed: { details: { lastName: 'Chen-Wong' } } }));
  await settle();
  button('Save changes').click();
  await settle();
  assert.equal(control('f-lastName').value, 'Chen-Wong');
  assert.equal(control('f-email').value, 'b.new@example.com');
  button('Save changes').click();
  await settle();
  assert.deepEqual(sentChanges(calls), { details: [{ key: 'lastName', was: 'Chen-Liu', value: 'Chen-Wong' }], values: [] });
});

test('with the CRM, the page says once at the top that saving is not connected, and shows the details read only, with no button', async () => {
  const { page, settle, buttons, calls } = runEdit(pageAnswers(() => savedAnswer(0), () => fixture((form) => { form.saving = 'not-connected'; form.values[0].stamp = undefined; delete form.details[6].stamp; })));
  await settle();
  assert.ok(page.all().find((node) => node.className === 'head')?.textContent.includes(EDIT_SAVING_OFF_NOTE));
  assert.equal(page.textContent.split(EDIT_SAVING_OFF_NOTE).length, 2, 'said once');
  assert.deepEqual(buttons().map((node) => node.textContent), [], 'no Save changes, no Fix');
  assert.ok(page.textContent.includes('$79,950') && page.textContent.includes('$79,640'), 'every value, read only');
  assert.ok(!page.all().some((node) => node.tagName === 'input' || node.tagName === 'select'), 'no box to type in');
  assert.ok(page.textContent.includes('Burnaby'));
  assert.ok(!calls.some((call) => call.name === EDIT_SAVE_TOOL));
});

test('loading, error and a message from the opener each show a clear line; Retry loads again; nothing navigates away', async () => {
  let answer: unknown = { isError: true, content: [{ type: 'text', text: 'Error: That client is no longer in WealFlow.' }] };
  const { page, settle, button, sent } = runEdit((call) => (call.name === EDIT_LOAD_TOOL ? answer : savedAnswer(0)));
  assert.ok(page.textContent.includes('Connecting to the chat app...'));
  await settle();
  assert.ok(page.textContent.includes('Error: That client is no longer in WealFlow.'));
  answer = answerData(fixture());
  button('Retry').click();
  await settle();
  assert.ok(page.textContent.includes('Edit Wei Chen'));
  assert.ok(!sent.some((message) => ['ui/message', 'ui/open-link'].includes(String(message.method))));
  const none = runEdit(() => savedAnswer(0), { content: [], _meta: { [PAGE_TOKEN_KEY]: 'k' }, structuredContent: { message: 'No client matches that name.' } });
  await none.settle();
  assert.ok(none.page.textContent.includes('No client matches that name.'));
  assert.equal(none.calls.length, 0);
});

test('the Edit page is sealed and builds the page only through the frame helper', () => {
  const html = EDIT_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? '';
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', '<script', '<a ', '<img', '<iframe', 'ui/message', 'ui/open-link', 'delete_', 'merge']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
});
