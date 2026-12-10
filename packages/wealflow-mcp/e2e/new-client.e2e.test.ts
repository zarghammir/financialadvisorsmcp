// The New client page (#1295). Ways this could fail:
// - a client made in the demo doesn't reach find_client, the lists or the client page, so "show me <new client>" finds
//   nobody
// - a client of the same or a close name is already in WealFlow and a second one is made without the advisor seeing it
//   first; or anything is merged or deleted
// - a SIN typed into any field (in any spacing, grouping or width) is saved
// - with the CRM, a save pretends to work or calls the CRM: until #1293 it must make nothing and say so
// - a page-only tool answers the model (no page key)
// - the model is told a value typed on the page
// - anything reaches stderr in a normal open, load and save
// - the page shows Create anyway when no warning stands, or Create client while one does

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enabledPages, handlePageToolCall, isAppOnly, modelVisibleTools, pageToolDefinitions, PAGE_MIME_TYPE } from '../src/pages.ts';
import { resetDemoCreated } from '../src/demo/created.ts';
import { resetDemoEdits } from '../src/demo/edits.ts';
import { handleToolCall } from '../src/tools.ts';
import { NEW_CLIENT_LOAD_TOOL, NEW_CLIENT_OPEN_TOOL, NEW_CLIENT_PAGE, NEW_CLIENT_PAGE_URI, NEW_CLIENT_SAVE_TOOL } from '../src/ui/pages/new-client.ts';
import { CLIENT_PAGE, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import {
  loadNewClientForm,
  NEW_CLIENT_CHECK_FIELDS,
  NEW_CLIENT_NOT_CONNECTED,
  NEW_CLIENT_SAVING_OFF_NOTE,
  NEW_CLIENT_SIMILAR,
  NEW_CLIENT_SIN_REFUSED,
  NEW_CLIENT_SIN_PHONE_REFUSED,
  NEW_FIELDS,
  parseNewClient,
  saveNewClient,
  type NewClientAnswer,
  type NewClientForm,
} from '../src/pages-data/new-client.ts';
import { SIN_FIELD_REASON, SIN_PHONE_REASON } from '../src/pages-data/edit.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { openClient, type ClientPageData } from '../src/pages-data/client.ts';
import {
  answerData,
  contextFor,
  DEMO,
  fakeId,
  keyOf,
  NO_DEMO,
  openerResult,
  ownScript,
  runPage,
  sinForms,
  startFakeCrm,
  startStdio,
  withDemoEnv,
  type Answer,
  type FakeData,
} from './page-harness.ts';

const P_AVERY = fakeId('aaaa0001');
const C_ACME = fakeId('cccc0001');
const FAKE: FakeData = {
  people: [{ id: P_AVERY, name: { firstName: 'Avery', lastName: 'Example' }, city: 'Victoria', dateOfBirth: '1980-01-02' }],
  companies: [{ id: C_ACME, name: 'Example Holdings Ltd', address: { addressCity: 'Victoria', addressState: 'BC' }, taxYearEnd: '2025-06-30' }],
  extractedDocuments: [],
};

const fresh = (): void => {
  resetDemoCreated();
  resetDemoEdits();
};
const demoConfig = contextFor('http://127.0.0.1:9', true).config;
const request = (fields: Record<string, string>, seen: string[] = []) => ({ fields, seen });
const MEI = { firstName: 'Mei', lastName: 'Lam', dateOfBirth: '1990-02-03', email: 'mei.lam@example.com', phone: '604-555-0110', city: 'Richmond' };
const findClient = async (query: string): Promise<string[]> => {
  const answer = await handleToolCall('find_client', { query }, contextFor('http://127.0.0.1:9', true));
  return (JSON.parse(answer.content[0].text) as { clients: Array<{ displayName: string }> }).clients.map((client) => client.displayName);
};
const listClients = async (): Promise<string[]> => {
  const answer = await handleToolCall('list_clients', {}, contextFor('http://127.0.0.1:9', true));
  const parsed = JSON.parse(answer.content[0].text) as { clients: Array<{ name: string }> };
  return parsed.clients.map((client) => client.name);
};

// ---------- tools ----------

test('the New client page is on with WEALFLOW_MCP_PAGES=1 or demo mode; the model sees only its opener; load and save are page only', () => {
  assert.ok(!enabledPages({}).includes(NEW_CLIENT_PAGE));
  assert.ok(enabledPages({ WEALFLOW_MCP_PAGES: '1' }).includes(NEW_CLIENT_PAGE));
  assert.ok(enabledPages(DEMO).includes(NEW_CLIENT_PAGE));
  assert.ok(PAGES.includes(NEW_CLIENT_PAGE));
  const tools = pageToolDefinitions([NEW_CLIENT_PAGE]);
  assert.deepEqual(modelVisibleTools(tools).map((tool) => tool.name), [NEW_CLIENT_OPEN_TOOL]);
  for (const name of [NEW_CLIENT_LOAD_TOOL, NEW_CLIENT_SAVE_TOOL]) assert.ok(isAppOnly(tools.find((tool) => tool.name === name) ?? (null as never)), `${name} is page only`);
  assert.equal(tools.find((tool) => tool.name === NEW_CLIENT_OPEN_TOOL)?._meta.ui.resourceUri, NEW_CLIENT_PAGE_URI);
  assert.deepEqual(NEW_FIELDS.person.map((field) => field.key), ['firstName', 'lastName', 'dateOfBirth', 'email', 'phone', 'city']);
  assert.deepEqual(NEW_FIELDS.company.map((field) => field.key), ['companyName', 'taxYearEnd', 'city', 'province']);
});

test('demo: a new person and a new company show at once in find_client, list_clients and the client page; the made-up family is untouched', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      assert.deepEqual(await findClient('Mei Lam'), []);
      const before = await listClients();
      const made = await saveNewClient(demoConfig, 'person', request(MEI), DEMO);
      assert.equal(made.created, true);
      assert.equal(made.client?.name, 'Mei Lam');
      assert.equal(made.message, 'Created Mei Lam via chat. Demo: only the demo changed, nothing in WealFlow.');
      assert.deepEqual(await findClient('Mei Lam'), ['Mei Lam']);
      assert.deepEqual(await listClients(), [...before.slice(0, 4), 'Mei Lam', ...before.slice(4)], 'people first, then companies');
      const page = await openClient(DEMO_CLIENT_SOURCE, 'Mei Lam');
      assert.equal(page.view, 'client');
      assert.deepEqual(page.view === 'client' ? [page.client.name, page.client.details, page.client.documents.length] : [], ['Mei Lam', ['Person', 'Born February 3, 1990', 'Richmond'], 0]);
      // by id from the save, as the page's Open client page asks
      const context = contextFor('http://127.0.0.1:9', true);
      const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: made.client?.id }, context);
      assert.match(String(shown.content[0].text), /^Mei Lam \(person\): 0 documents/);
      const company = await saveNewClient(demoConfig, 'company', request({ companyName: 'Lam Design Inc', taxYearEnd: '2025-03-31', city: 'Surrey', province: 'BC' }), DEMO);
      assert.equal(company.created, true);
      assert.deepEqual(await findClient('Lam Design'), ['Lam Design Inc']);
      const companyPage = await openClient(DEMO_CLIENT_SOURCE, 'Lam Design');
      assert.deepEqual(companyPage.view === 'client' ? companyPage.client.details : [], ['Company', 'Tax year ends March 31', 'Surrey, BC']);
      assert.ok((await listClients()).includes('Lam Design Inc'));
      // only what was typed is kept: an optional field left empty is not set
      const bare = await saveNewClient(demoConfig, 'person', request({ firstName: 'Ola', lastName: 'Nwosu' }), DEMO);
      const barePage = await openClient(DEMO_CLIENT_SOURCE, bare.client?.id ?? '');
      assert.deepEqual(barePage.view === 'client' ? barePage.client.details : [], ['Person']);
      // the made-up family is as it was
      assert.deepEqual(await findClient('Wei Chen'), ['Wei Chen']);
    });
  } finally {
    fresh();
  }
});

test('demo: a similar name warns first, by name and place only; Create anyway makes a second client; nothing is merged', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const wei = { firstName: 'Wei', lastName: 'Chen', city: 'Vancouver' };
      const warned = await saveNewClient(demoConfig, 'person', request(wei), DEMO);
      assert.deepEqual(warned, { created: false, message: NEW_CLIENT_SIMILAR, problems: [], similar: [{ id: DEMO_IDS.wei, kind: 'person', name: 'Wei Chen', note: 'Person · Burnaby' }], note: '1 client matches that name.' });
      assert.deepEqual(await findClient('Wei Chen'), ['Wei Chen'], 'nothing made');
      // a seen list that misses one still warns
      assert.equal((await saveNewClient(demoConfig, 'person', request(wei, [DEMO_IDS.lin]), DEMO)).created, false);
      const made = await saveNewClient(demoConfig, 'person', request(wei, [DEMO_IDS.wei]), DEMO);
      assert.equal(made.created, true);
      assert.notEqual(made.client?.id, DEMO_IDS.wei);
      assert.deepEqual(await findClient('Wei Chen'), ['Wei Chen', 'Wei Chen'], 'two clients, never one merged');
      const original = await openClient(DEMO_CLIENT_SOURCE, DEMO_IDS.wei);
      assert.ok(original.view === 'client' && original.client.documents.length > 0, 'the first Wei Chen keeps his documents');
      // and a third press sees both now
      const third = await saveNewClient(demoConfig, 'person', request(wei, [DEMO_IDS.wei]), DEMO);
      assert.equal(third.created, false);
      assert.deepEqual(third.similar.map((match) => match.id).sort(), [DEMO_IDS.wei, made.client?.id].sort());
      assert.equal(third.note, '2 clients match that name.');
      // part of a name, and a close name ("Did you mean")
      const partial = await saveNewClient(demoConfig, 'company', request({ companyName: 'Chen Holdings' }), DEMO);
      assert.deepEqual(partial.similar.map((match) => match.name), ['Chen Holdings Ltd']);
      const close = await saveNewClient(demoConfig, 'person', request({ firstName: 'Wie', lastName: 'Chan' }), DEMO);
      assert.equal(close.created, false);
      assert.ok(close.similar.some((match) => match.name === 'Wei Chen'));
      assert.match(close.note, /^No client has that name, but \d+ with close names are in WealFlow\.$|^No client has that name, but one with a close name is in WealFlow\.$/);
      // a name nobody is close to makes the client at once
      assert.equal((await saveNewClient(demoConfig, 'person', request({ firstName: 'Zofia', lastName: 'Kowalczyk' }), DEMO)).created, true);
    });
  } finally {
    fresh();
  }
});

test('a SIN in any form is refused in every field, person and company, demo and real; nothing is made; the reason sits on the field', async () => {
  fresh();
  try {
    const realConfig = contextFor('http://127.0.0.1:9').config;
    for (const kind of ['person', 'company'] as const) {
      const good: Record<string, string> = kind === 'person' ? { firstName: 'Ada', lastName: 'Okafor' } : { companyName: 'Okafor Ltd' };
      for (const value of sinForms()) {
        for (const field of NEW_FIELDS[kind]) {
          for (const [config, env] of [[demoConfig, DEMO], [realConfig, NO_DEMO]] as const) {
            const answer = await saveNewClient(config, kind, request({ ...good, [field.key]: value }), env);
            // #1366: a phone that looks like a SIN also hears the phone hint
            const phone = field.key === 'phone';
            assert.deepEqual(answer, { created: false, message: phone ? NEW_CLIENT_SIN_PHONE_REFUSED : NEW_CLIENT_SIN_REFUSED, problems: [{ field: field.key, reason: phone ? SIN_PHONE_REASON : SIN_FIELD_REASON }], similar: [], note: '' }, `${kind} ${field.key} ${JSON.stringify(value)}`);
          }
        }
      }
    }
    assert.deepEqual(await withDemoEnv(true, () => findClient('Okafor')), [], 'nothing made');
  } finally {
    fresh();
  }
});

test('each field checks its format in place, with Edit\'s checks; a save with a bad field makes nothing and names each field, never the value', async () => {
  fresh();
  try {
    const answer = await saveNewClient(demoConfig, 'person', request({ firstName: '', lastName: 'Lam', dateOfBirth: '2999-01-01', email: 'not an email', phone: '12', city: 'Richmond' }), DEMO);
    assert.deepEqual(answer, {
      created: false,
      message: NEW_CLIENT_CHECK_FIELDS,
      problems: [
        { field: 'firstName', reason: "First name can't be empty." },
        { field: 'dateOfBirth', reason: "A date of birth can't be in the future." },
        { field: 'email', reason: 'Use an email like name@example.com.' },
        { field: 'phone', reason: 'Use 7 to 15 digits; spaces, dashes, brackets, a leading + and an extension (ext 12) are fine.' },
      ],
      similar: [],
      note: '',
    });
    const company = await saveNewClient(demoConfig, 'company', request({ companyName: '', taxYearEnd: '2025-02-30', province: 'Ontario' }), DEMO);
    assert.deepEqual(company.problems.map((problem) => problem.field), ['companyName', 'taxYearEnd', 'province']);
    assert.ok(!JSON.stringify([answer, company]).includes('not an email'));
    assert.deepEqual(await withDemoEnv(true, () => findClient('Lam')), []);
    // the page's request: only fields of that kind, text only, ids only in seen
    assert.throws(() => parseNewClient(JSON.stringify({ fields: { companyName: 'X' } }), 'person'), /Each field is a person field/);
    assert.throws(() => parseNewClient(JSON.stringify({ fields: { firstName: 7 } }), 'person'), /text of at most/);
    assert.throws(() => parseNewClient(JSON.stringify({ fields: {}, seen: ['not-an-id'] }), 'person'), /"seen" lists/);
    assert.throws(() => parseNewClient('nope', 'person'), /invalid argument "client"/);
    assert.deepEqual(parseNewClient(JSON.stringify({ fields: { firstName: ' Ada ' }, seen: [DEMO_IDS.wei.toUpperCase()] }), 'person'), { fields: { firstName: 'Ada' }, seen: [DEMO_IDS.wei] });
  } finally {
    fresh();
  }
});

test('with the CRM: the opener and the page only read; creating is not connected (no CRM call at all), and says so', async () => {
  const crm = await startFakeCrm(FAKE);
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const opened = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_OPEN_TOOL, { firstName: 'Avery', lastName: 'Example', city: 'Nanaimo' }, context);
      assert.equal(opened.content[0].text, "New client page open (person). Filled in for the advisor to check: first name, last name, city. Already in WealFlow with a similar name: Avery Example (Person · Victoria). The page shows them with Open; nothing is merged. Creating a client from the chat isn't connected yet, so the page can't make one; the advisor creates it in WealFlow.");
      const loaded = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_LOAD_TOOL, { clientKind: 'person', name: 'Avery Example', pageToken: keyOf(opened) }, context);
      const form = loaded.structuredContent as unknown as NewClientForm;
      assert.equal(form.saving, 'not-connected');
      assert.deepEqual(form.similar.map((match) => match.id), [P_AVERY]);
      const before = crm.urls.length;
      const saved = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Avery', lastName: 'Example' }, seen: [P_AVERY] }), pageToken: keyOf(opened) }, context);
      const answer = saved.structuredContent as unknown as NewClientAnswer;
      assert.deepEqual([answer.created, answer.message], [false, NEW_CLIENT_NOT_CONNECTED]);
      assert.equal(saved.content[0].text, `Not created: ${NEW_CLIENT_NOT_CONNECTED}`);
      assert.equal(crm.urls.length, before, 'no CRM request at all for a save');
      assert.ok(crm.methods.every((method) => method === 'GET'));
      const companyForm = await loadNewClientForm(context.config, 'company', 'Example Holdings', NO_DEMO);
      assert.deepEqual(companyForm.similar.map((match) => [match.name, match.note]), [['Example Holdings Ltd', 'Company · Victoria, BC']]);
    });
  } finally {
    await crm.stop();
  }
});

test('demo mode never calls the CRM, for open, load, save and find_client', async () => {
  const crm = await startFakeCrm(FAKE);
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor(crm.url, true);
      const opened = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_OPEN_TOOL, { firstName: 'Mei', lastName: 'Lam' }, context);
      await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_LOAD_TOOL, { clientKind: 'person', name: 'Mei Lam', pageToken: keyOf(opened) }, context);
      const saved = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: MEI }), pageToken: keyOf(opened) }, context);
      assert.equal(saved.content[0].text, 'Created a new person client.');
      await handleToolCall('find_client', { query: 'Mei' }, context);
      assert.equal(crm.urls.length, 0);
    });
  } finally {
    fresh();
    await crm.stop();
  }
});

test('the page-only tools refuse a call without the page key or with a made-up one', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const opened = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_OPEN_TOOL, { companyName: 'Lam Design Inc' }, context);
      assert.equal((opened.structuredContent as Record<string, unknown>).clientKind, 'company', 'a company name alone means a company');
      const client = JSON.stringify({ fields: { firstName: 'Mei', lastName: 'Lam' } });
      for (const [name, args] of [[NEW_CLIENT_LOAD_TOOL, { clientKind: 'person' }], [NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client }]] as const) {
        assert.equal((await handlePageToolCall([NEW_CLIENT_PAGE], name, { ...args }, context)).isError, true, `${name} without a key`);
        assert.equal((await handlePageToolCall([NEW_CLIENT_PAGE], name, { ...args, pageToken: 'made-up' }, context)).isError, true, `${name} with a made-up key`);
      }
      assert.deepEqual(await findClient('Mei Lam'), [], 'nothing made');
      await assert.rejects(handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'robot', client, pageToken: keyOf(opened) }, context), /Invalid argument "clientKind"/);
    });
  } finally {
    fresh();
  }
});

test('the model is told field names, similar clients by name and what happened, never a value typed or a SIN-shaped proposal', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const context = contextFor('http://127.0.0.1:9', true);
      const sin = sinForms()[2];
      const opened = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_OPEN_TOOL, { firstName: 'Wei', lastName: 'Chen', email: 'typed@example.org', phone: sin, companyName: 'Typed Co' }, context);
      assert.equal(opened.content[0].text, 'New client page open (person). Filled in for the advisor to check: first name, last name, email. Left out: Company name (not a person field), Phone (it looked like a SIN; if it is a phone number, it needs 10 digits). Already in WealFlow with a similar name: Wei Chen (Person · Burnaby). The page shows them with Open; nothing is merged. Nothing is made until the advisor presses Create client on the page (demo: only the demo changes).');
      assert.deepEqual((opened.structuredContent as { proposed: unknown }).proposed, { details: { firstName: 'Wei', lastName: 'Chen', email: 'typed@example.org' } }, 'the page never gets the SIN-shaped one');
      const key = keyOf(opened);
      const warned = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Wei', lastName: 'Chen', email: 'typed@example.org' } }), pageToken: key }, context);
      assert.equal(warned.content[0].text, 'Not created yet: 1 client with a similar name is in WealFlow; the advisor decides on the page.');
      const made = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Wei', lastName: 'Chen', email: 'typed@example.org', city: 'Typedtown' }, seen: [DEMO_IDS.wei] }), pageToken: key }, context);
      assert.equal(made.content[0].text, 'Created a new person client.');
      const refused = await handlePageToolCall([NEW_CLIENT_PAGE], NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', client: JSON.stringify({ fields: { firstName: 'Mei', lastName: 'Lam', email: 'bad email typed' } }), pageToken: key }, context);
      assert.equal(refused.content[0].text, NEW_CLIENT_CHECK_FIELDS, "#1366: \"Not created\" is said once");
      for (const result of [opened, warned, made, refused]) {
        const told = JSON.stringify(result.content);
        for (const value of ['typed@example.org', 'Typedtown', 'bad email typed', 'Typed Co', sin, '1979', 'wei.chen']) assert.ok(!told.includes(value), `the model is not told ${value}`);
      }
    });
  } finally {
    fresh();
  }
});

test('over stdio in demo mode: open, load and create on the New client page, then find_client and the client page find the new client; nothing goes to stderr', async () => {
  const crm = await startFakeCrm(FAKE);
  const server = startStdio({ WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: crm.url });
  try {
    await server.initialize();
    const tools = ((await server.request('tools/list')).result as { tools: Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }> }).tools;
    assert.ok(tools.some((tool) => tool.name === NEW_CLIENT_OPEN_TOOL));
    assert.deepEqual(tools.find((tool) => tool.name === NEW_CLIENT_SAVE_TOOL)?._meta?.ui?.visibility, ['app']);
    const read = (await server.request('resources/read', { uri: NEW_CLIENT_PAGE_URI })).result as { contents: Array<{ mimeType: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    const opened = await server.call(NEW_CLIENT_OPEN_TOOL, { firstName: 'Mei', lastName: 'Lam' });
    const pageToken = opened._meta['wealflow/pageToken'];
    const form = (await server.call(NEW_CLIENT_LOAD_TOOL, { clientKind: 'person', name: 'Mei Lam', pageToken })).structuredContent as unknown as NewClientForm;
    assert.deepEqual(form.similar, []);
    const saved = await server.call(NEW_CLIENT_SAVE_TOOL, { clientKind: 'person', pageToken, client: JSON.stringify({ fields: { firstName: 'Mei', lastName: 'Lam', city: 'Richmond' } }) });
    assert.equal(saved.content[0].text, 'Created a new person client.');
    const found = await server.call('find_client', { query: 'Mei Lam' });
    assert.match(found.content[0].text, /"displayName":"Mei Lam"/);
    const shown = await server.call(SHOW_CLIENT_TOOL, { client: 'Mei Lam' });
    assert.match(shown.content[0].text, /^Mei Lam \(person\)/);
    assert.equal(crm.urls.length, 0, 'demo mode never called the CRM');
    const ours = server.ownStderr();
    assert.equal(ours, 'wealflow-mcp pages: chat app "test", shows pages: yes\n');
  } finally {
    server.stop();
    await crm.stop();
  }
});

// ---------- the page itself, on a stand-in DOM and chat app ----------

const opener = (extra: Record<string, unknown> = {}) => openerResult({ clientKind: 'person', proposed: { details: {} }, ...extra });
const FORM: NewClientForm = {
  fields: { person: NEW_FIELDS.person.map((field) => ({ key: field.key, label: field.label, kind: field.kind, required: field.required, max: field.max })), company: NEW_FIELDS.company.map((field) => ({ key: field.key, label: field.label, kind: field.kind, required: field.required, max: field.max, ...(field.choices === undefined ? {} : { choices: [...field.choices] }) })) },
  saving: 'demo',
  similar: [],
  note: '',
};
const WEI_MATCH = { id: DEMO_IDS.wei, kind: 'person' as const, name: 'Wei Chen', note: 'Person · Burnaby' };
const formWith = (change: Partial<NewClientForm> = {}): NewClientForm => ({ ...JSON.parse(JSON.stringify(FORM)) as NewClientForm, ...change });
const NEW_ID = fakeId('eeee0001');
const madeAnswer = (name: string) => answerData({ created: true, message: `Created ${name} via chat. Demo: only the demo changed, nothing in WealFlow.`, problems: [], similar: [], note: '', client: { id: NEW_ID, kind: 'person', name } });
const pageAnswers = (save: Answer, form: (call: { arguments: Record<string, unknown> }) => NewClientForm = () => formWith()): Answer => (call) => (call.name === NEW_CLIENT_LOAD_TOOL ? answerData(form(call)) : save(call));
const sent = (calls: Array<{ name: string; arguments: Record<string, unknown> }>) => JSON.parse(String(calls.filter((call) => call.name === NEW_CLIENT_SAVE_TOOL).at(-1)?.arguments.client));

test('the page shows each field in its own labelled box, the type picker, one primary action; nothing from data as HTML', async () => {
  const { page, calls, settle, buttons, control, fieldOf } = runPage(NEW_CLIENT_PAGE, pageAnswers(() => madeAnswer('x')), opener());
  await settle();
  assert.ok(page.textContent.includes('New client'));
  assert.ok(page.textContent.includes('Nothing is made until you press Create client.'));
  assert.equal(control('f-kind').tagName, 'select');
  assert.equal(control('f-kind').value, 'person');
  for (const field of NEW_FIELDS.person) assert.ok(fieldOf(`f-${field.key}`)?.children.some((child) => child.tagName === 'label' && child.attrs.for === `f-${field.key}`), `${field.key} is labelled`);
  assert.equal(control('f-dateOfBirth').attrs.type, 'date');
  assert.equal(control('f-email').attrs.type, 'email');
  assert.equal(control('f-phone').attrs.type, 'tel');
  assert.ok(control('f-firstName').focused, 'the first empty required box takes focus');
  assert.deepEqual(buttons().map((node) => [node.textContent, node.className]), [['Create client', 'pri']]);
  assert.deepEqual(calls.map((call) => [call.name, call.arguments.clientKind, call.arguments.name, call.arguments.pageToken]), [[NEW_CLIENT_LOAD_TOOL, 'person', '', 'key-from-opener']]);
  // a company has its own fields; what was typed for a person stays for when the advisor goes back
  control('f-firstName').type('Mei');
  control('f-kind').type('company');
  assert.ok(control('f-kind').focused);
  assert.ok(!page.all().some((node) => node.attrs.id === 'f-firstName'));
  assert.equal(control('f-province').tagName, 'select');
  control('f-kind').type('person');
  assert.equal(control('f-firstName').value, 'Mei');
  assert.ok(!page.all().some((node) => ['img', 'a', 'script', 'iframe', 'form'].includes(node.tagName)));
  assert.ok(!/NaN|undefined|null/.test(page.textContent));
});

test('a proposal opens filled in; Create client sends every field of the kind; the made page offers Open client page, by the chat', async () => {
  const opened = opener({ proposed: { details: { firstName: 'Mei', lastName: 'Lam', city: '<img src=x>' } } });
  const { page, calls, settle, control, button, messages } = runPage(NEW_CLIENT_PAGE, pageAnswers(() => madeAnswer('Mei Lam')), opened, { message: {} });
  await settle();
  assert.equal(calls[0].arguments.name, 'Mei Lam', 'the finder is asked about the proposed name');
  assert.equal(control('f-lastName').value, 'Lam');
  assert.equal(control('f-city').value, '<img src=x>');
  control('f-email').type('mei@example.com');
  button('Create client').click();
  await settle();
  assert.deepEqual(sent(calls), { fields: { firstName: 'Mei', lastName: 'Lam', dateOfBirth: '', email: 'mei@example.com', phone: '', city: '<img src=x>' }, seen: [] });
  assert.ok(page.textContent.includes('Created Mei Lam'));
  assert.ok(page.textContent.includes('Created Mei Lam via chat. Demo: only the demo changed, nothing in WealFlow.'));
  assert.ok(button('Open client page').focused);
  button('Open client page').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(messages('ui/message'))), [{ role: 'user', content: [{ type: 'text', text: `Show me the WealFlow client page for Mei Lam (client id ${NEW_ID}).` }] }]);
  assert.ok(page.textContent.includes('Sent to the chat:'));
  button('Make another client').click();
  await settle();
  assert.equal(control('f-firstName').value, '');
});

test('a similar name: the page shows the clients with Open, the button turns to Create anyway, and the second press sends what was seen', async () => {
  let save = 0;
  const answer = pageAnswers(() => {
    save += 1;
    return save === 1
      ? answerData({ created: false, message: NEW_CLIENT_SIMILAR, problems: [], similar: [WEI_MATCH], note: '1 client matches that name.' })
      : madeAnswer('Wei Chen');
  });
  const { page, calls, settle, button, buttons, control } = runPage(NEW_CLIENT_PAGE, answer, opener());
  await settle();
  control('f-firstName').type('Wei');
  control('f-lastName').type('Chen');
  button('Create client').click();
  await settle();
  assert.ok(page.textContent.includes('1 client matches that name. Open one to check it, or press Create anyway. Nothing is merged.'));
  assert.ok(page.textContent.includes('Wei ChenPerson · Burnaby'));
  assert.deepEqual(buttons().map((node) => node.textContent), ['Create anyway', 'Open']);
  // the line under the title names the same press as the button
  assert.ok(page.textContent.includes('Nothing is made until you press Create anyway.'));
  assert.ok(!page.textContent.includes('Nothing is made until you press Create client.'));
  assert.equal(buttons().find((node) => node.textContent === 'Open')?.attrs['aria-label'], 'Open Wei Chen, Person · Burnaby');
  assert.ok(button('Open').focused, 'focus moves to the first client shown');
  assert.equal(buttons().filter((node) => node.className === 'pri').length, 1);
  // a changed name is a new name: the button says Create client again, and nothing seen is sent for it
  control('f-lastName').type('Cheng');
  assert.ok(buttons().some((node) => node.textContent === 'Create client'));
  assert.ok(page.textContent.includes('Nothing is made until you press Create client.'));
  control('f-lastName').type('Chen');
  assert.ok(page.textContent.includes('Nothing is made until you press Create anyway.'));
  button('Create anyway').click();
  await settle();
  assert.deepEqual(sent(calls).seen, [DEMO_IDS.wei]);
  assert.ok(page.textContent.includes('Created Wei Chen'));
});

test('Open asks the chat for the client page; without message support, or when the chat app says no, it shows what to type', async () => {
  const withWarning = () => formWith({ similar: [WEI_MATCH], note: '1 client matches that name.' });
  for (const [capabilities, hostAnswer] of [[{}, {}], [{ message: {} }, { isError: true }]] as const) {
    const run = runPage(NEW_CLIENT_PAGE, pageAnswers(() => madeAnswer('x'), withWarning), opener({ proposed: { details: { firstName: 'Wei', lastName: 'Chen' } } }), capabilities, hostAnswer);
    await run.settle();
    assert.deepEqual(run.buttons().map((node) => node.textContent), ['Create anyway', 'Open'], 'a warning on opening stands for the proposed name');
    run.button('Open').click();
    await run.settle();
    assert.ok(run.page.textContent.includes(`To open it, type this in the chat: “Show me the WealFlow client page for Wei Chen (client id ${DEMO_IDS.wei}).”`));
  }
});

test('a refused create shows each reason beside its field, announced, and moves focus to the first one', async () => {
  const answer = pageAnswers(() => answerData({ created: false, message: NEW_CLIENT_SIN_REFUSED, problems: [{ field: 'phone', reason: SIN_FIELD_REASON }, { field: 'email', reason: 'Use an email like name@example.com.' }], similar: [], note: '' }));
  const { page, settle, button, control, fieldOf } = runPage(NEW_CLIENT_PAGE, answer, opener());
  await settle();
  control('f-firstName').type('Ada');
  control('f-firstName').key('Enter');
  await settle();
  assert.ok(page.textContent.includes(NEW_CLIENT_SIN_REFUSED));
  assert.ok(page.all().some((node) => node.attrs.role === 'status' && node.textContent === NEW_CLIENT_SIN_REFUSED), 'announced');
  assert.ok(fieldOf('f-phone')?.textContent.includes(SIN_FIELD_REASON));
  assert.equal(control('f-phone').attrs['aria-describedby'], 'n-phone');
  assert.ok(control('f-email').focused, 'the first field with a problem, in the page order');
  assert.ok(button('Create client'));
});

test('with the CRM, the page says once at the top that creating is not connected, shows the fields read only and the similar clients, with no Create button', async () => {
  const form = formWith({ saving: 'not-connected', similar: [WEI_MATCH], note: '1 client matches that name.' });
  const { page, settle, buttons } = runPage(NEW_CLIENT_PAGE, pageAnswers(() => madeAnswer('x'), () => form), opener({ proposed: { details: { firstName: 'Wei', lastName: 'Chen' } } }));
  await settle();
  assert.equal(page.textContent.split(NEW_CLIENT_SAVING_OFF_NOTE).length, 2, 'said once');
  assert.ok(page.textContent.includes('First nameWei'));
  assert.ok(page.textContent.includes('Phone (optional)Not set'));
  assert.ok(page.textContent.includes('Open one to check it. Nothing is merged.'));
  assert.deepEqual(buttons().map((node) => node.textContent), ['Open']);
  assert.ok(!page.all().some((node) => node.tagName === 'input' || node.tagName === 'select'));
});

test('loading, error and a message from the opener each show a clear line; Retry loads again', async () => {
  let answer: unknown = { isError: true, content: [{ type: 'text', text: 'Error: WealFlow could not be reached.' }] };
  const { page, settle, button } = runPage(NEW_CLIENT_PAGE, (call) => (call.name === NEW_CLIENT_LOAD_TOOL ? answer : madeAnswer('x')), opener());
  assert.ok(page.textContent.includes('Connecting to the chat app...'));
  await settle();
  assert.ok(page.textContent.includes('Error: WealFlow could not be reached.'));
  answer = answerData(formWith());
  button('Retry').click();
  await settle();
  assert.ok(page.textContent.includes('Nothing is made until you press Create client.'));
  const none = runPage(NEW_CLIENT_PAGE, () => madeAnswer('x'), openerResult({ message: 'Something went wrong.' }));
  await none.settle();
  assert.ok(none.page.textContent.includes('Something went wrong.'));
  assert.equal(none.calls.length, 0);
});

test('the New client page is sealed, builds the page only through the frame helper, and has no merge or delete', () => {
  const html = NEW_CLIENT_PAGE.html();
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(!/https?:|\/\/[a-z0-9]/i.test(html));
  assert.ok(!/\d{9}/.test(html));
  const own = ownScript(NEW_CLIENT_PAGE);
  for (const banned of ['createElement', 'setAttribute', 'innerHTML', '.href =', '.src =', 'location', '<script', '<a ', '<img', '<iframe', 'ui/open-link', 'delete', 'merge_', '_merge']) {
    assert.ok(!own.includes(banned), `page script has no ${banned}`);
  }
  // the only tools it calls are its own two
  assert.deepEqual([...new Set([...own.matchAll(/callTool\('([a-z_]+)'/g)].map((match) => match[1]))].sort(), [NEW_CLIENT_LOAD_TOOL, NEW_CLIENT_SAVE_TOOL].sort());
});

test('the client page in the demo has the new client\'s documents as none, and the client page data is the same shape', async () => {
  fresh();
  try {
    await withDemoEnv(true, async () => {
      const made = await saveNewClient(demoConfig, 'company', request({ companyName: 'Okafor Ventures Ltd', city: 'Delta', province: 'BC' }), DEMO);
      const data: ClientPageData = await openClient(DEMO_CLIENT_SOURCE, made.client?.id ?? '');
      assert.equal(data.view, 'client');
      assert.deepEqual(data.view === 'client' ? [data.client.kind, data.client.documents, data.client.waiting] : [], ['company', [], 0]);
    });
  } finally {
    fresh();
  }
});
