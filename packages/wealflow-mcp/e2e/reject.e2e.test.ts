// Reject a value in the chat, always behind a confirm (#1369). Ways this could fail:
// - the page saves on the first press of Reject, or Cancel saves, or Confirm reject sends the wrong values
// - reject_value saves on its first call, or on a confirm it never gave
// - a rejected value is still listed: on the waiting list, or by the values read (client_values)
// - with the CRM, a Reject pretends to work instead of changing nothing and saying so
// - a hidden (SIN-shaped) line, or an id on no waiting line, is rejected
// - (#1369 review) where pages show, the model rejects without the advisor pressing Confirm reject; reject_value's
//   confirm code is the bare value id; Approve all takes a row being fixed or rejected; one line on two forms can never
//   be picked; focus jumps to the next row after Confirm reject; the question is read twice

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall } from '../src/pages.ts';
import { issuePageKey, secretFor } from '../src/page-key.ts';
import { handleToolCall } from '../src/tools.ts';
import { CHECK_MAX_ROWS, checkSummaryWithoutPage, loadCheckList, NOT_WAITING, parseDecisions, REJECT_CODE_EXPIRED, REJECT_CODE_TTL_MS, REJECT_HIDDEN, REJECT_NOT_CONNECTED, REJECT_ON_PAGE, REJECT_WRONG_CONFIRM, rejectFromChat, rejectOnPage, saveCheckDecisions, type CheckList } from '../src/pages-data/check.ts';
import type { ClientSource } from '../src/pages-data/client.ts';
import { demoDecisionFor, resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { CHECK_LOAD_TOOL, CHECK_OPEN_TOOL, CHECK_PAGE, CHECK_SAVE_TOOL } from '../src/ui/pages/check.ts';
import { answerData, contextFor, DEMO, fakeId, openerResult, runPage, startFakeCrm, startStdio, STATE_DIR, withDemoEnv, type ToolCall } from './page-harness.ts';

const SECRET = secretFor(STATE_DIR);

const demo = () => contextFor('http://127.0.0.1:9', true);
const json = async (name: string, args: Record<string, unknown>, context = demo()): Promise<Record<string, unknown>> =>
  JSON.parse((await handleToolCall(name, args, context)).content[0].text) as Record<string, unknown>;
const linTotal = async () => {
  const list = await loadCheckList(demo().config, { kind: 'person', id: DEMO_IDS.lin }, 'Lin Chen', DEMO);
  const row = list.rows.find((one) => one.code === '15000');
  assert.ok(row, 'Lin Chen line 15000 is waiting');
  return row;
};

// ---------- the save behind the page's Confirm reject ----------

test('demo: a confirmed reject stores REJECTED, the line leaves the waiting list and the values read stop listing it', async () => {
  resetDemoDecisions();
  try {
    const row = await linTotal();
    const factId = row.years[0].factId;
    assert.deepEqual(parseDecisions(JSON.stringify([{ factId, action: 'reject' }])), [{ factId, action: 'reject' }]);
    const before = await withDemoEnv(true, () => json('client_values', { client: 'Lin Chen', line: '15000' }));
    assert.deepEqual((before.rows as Array<{ value: string }>).map((one) => one.value), ['$61,480']);
    const saved = await saveCheckDecisions(demo().config, [{ factId, action: 'reject' }], DEMO);
    assert.deepEqual(saved, { saved: true, message: 'Rejected 1 value. Demo: only this list changed, nothing in WealFlow.', decided: [{ factId, how: 'rejected', value: '$61,480' }] });
    assert.deepEqual(demoDecisionFor(factId), { status: 'REJECTED', editedValue: null });
    const after = await loadCheckList(demo().config, { kind: 'person', id: DEMO_IDS.lin }, 'Lin Chen', DEMO);
    assert.ok(!after.rows.some((one) => one.code === '15000'), 'the line left the waiting list');
    const read = await withDemoEnv(true, () => json('client_values', { client: 'Lin Chen', line: '15000' }));
    assert.deepEqual(read.rows, [], 'the values read no longer list the rejected value');
    assert.deepEqual(await saveCheckDecisions(demo().config, [{ factId, action: 'reject' }], DEMO), { saved: false, message: NOT_WAITING, decided: [] }, 'not rejected twice');
  } finally {
    resetDemoDecisions();
  }
});

test('with the CRM, Reject changes nothing, calls nothing and says rejecting is not connected yet', async () => {
  const crm = await startFakeCrm({ people: [], companies: [], extractedDocuments: [] });
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      // the page's own key, as its opener hands it for every client (#1372)
      const pageToken = issuePageKey(secretFor(STATE_DIR), CHECK_PAGE.uri, Date.now(), { subject: 'all' });
      const decisions = JSON.stringify([{ factId: fakeId('abcd0001'), action: 'reject' }]);
      const saved = await handlePageToolCall([CHECK_PAGE], CHECK_SAVE_TOOL, { decisions, pageToken }, context);
      assert.deepEqual(saved.structuredContent, { saved: false, message: REJECT_NOT_CONNECTED, decided: [] });
      assert.equal(REJECT_NOT_CONNECTED, 'Rejecting from the chat isn\'t connected yet. Nothing was changed.');
      const chat = await json('reject_value', { client: 'Avery', line: '15000', confirm: fakeId('abcd0001') }, context);
      assert.deepEqual(chat, { rejected: false, message: REJECT_NOT_CONNECTED });
      assert.equal(crm.urls.length, 0, 'no CRM request for a reject');
      assert.ok(crm.methods.every((method) => method === 'GET'));
    });
  } finally {
    await crm.stop();
  }
});

test('the page-only save refuses a reject without the page key, a hidden line and an id on no waiting line', async () => {
  resetDemoDecisions();
  try {
    await withDemoEnv(true, async () => {
      const refused = await handlePageToolCall([CHECK_PAGE], CHECK_SAVE_TOOL, { decisions: JSON.stringify([{ factId: (await linTotal()).years[0].factId, action: 'reject' }]) }, demo());
      assert.equal(refused.isError, true, 'no page key: the model cannot reject through the page tool');
    });
    const hidden = await saveCheckDecisions(demo().config, [{ factId: HIDDEN_FACT, action: 'reject' }], DEMO, await withHiddenLine());
    assert.equal(hidden.saved, false);
    assert.equal(hidden.message, NOT_WAITING);
    const madeUp = await saveCheckDecisions(demo().config, [{ factId: fakeId('0bad0001'), action: 'reject' }], DEMO);
    assert.equal(madeUp.saved, false);
    assert.match(madeUp.message, /nothing was changed/i);
    assert.equal(demoDecisionFor(HIDDEN_FACT), undefined);
  } finally {
    resetDemoDecisions();
  }
});

// Wei Chen's T1 with one more open line, read as a SIN one digit per box (built here: no file holds the digits).
const HIDDEN_FACT = fakeId('7777100a');
const withHiddenLine = async (): Promise<ClientSource> => {
  const t1 = (await DEMO_CLIENT_SOURCE.documents('person', DEMO_IDS.wei)).find((document) => document.documentFamily === 'T1' && document.year === 2025);
  assert.ok(t1);
  const spaced = Array.from({ length: 9 }, (_, index) => String(index + 1)).join(' ');
  const line = { id: HIDDEN_FACT, extractedDocumentId: t1.id, fieldName: 't1.line_12900_rrsp_income', extractedValue: spaced, editedValue: null, status: 'PENDING', holdReason: null, valueYear: null, valueYearBasis: 'DOCUMENT', subject: 'HOLDER' };
  return {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, search) => {
      const facts = await DEMO_CLIENT_SOURCE.facts(kind, owner, search);
      return owner === DEMO_IDS.wei ? [...facts, line] : facts;
    },
  };
};

// ---------- reject_value: the chat's two calls ----------

test('reject_value: the first call names the value and saves nothing; only a second call with its confirm code saves', async () => {
  resetDemoDecisions();
  try {
    await withDemoEnv(true, async () => {
      const first = await json('reject_value', { client: 'Lin Chen', line: '15000' });
      assert.equal(first.rejected, false);
      assert.equal(first.confirmNeeded, true);
      assert.deepEqual(first.value, { client: 'Lin Chen', document: 'T1 2025', line: '15000', name: 'Total income', year: '2025', value: '$61,480' });
      assert.match(String(first.message), /^This would reject Lin Chen, T1 2025, line 15000 Total income, 2025: \$61,480\. A rejected value is not used anywhere\. Ask the advisor to confirm and wait for their answer\./);
      assert.match(String(first.message), /Nothing was changed yet\.$/);
      const code = String(first.confirm);
      const factId = (await linTotal()).years[0].factId;
      assert.equal(demoDecisionFor(factId), undefined, 'the first call changed nothing');
      assert.ok((await linTotal()).years[0].open, 'still waiting');
      // a confirm the first call never gave saves nothing
      const guessed = await json('reject_value', { client: 'Lin Chen', line: '15000', confirm: fakeId('0bad0002') });
      assert.deepEqual(guessed, { rejected: false, message: REJECT_WRONG_CONFIRM });
      const otherLine = await json('reject_value', { client: 'Lin Chen', line: '26000', confirm: code });
      assert.deepEqual(otherLine, { rejected: false, message: REJECT_WRONG_CONFIRM }, 'a code is for its own value only');
      assert.equal(demoDecisionFor(factId), undefined);
      const second = await json('reject_value', { client: 'Lin Chen', line: '15000', confirm: code });
      assert.equal(second.rejected, true);
      assert.equal(second.message, 'Rejected Lin Chen, T1 2025, line 15000 Total income, 2025: $61,480. It is no longer used anywhere. Demo: only this list changed, nothing in WealFlow.');
      assert.deepEqual(demoDecisionFor(factId), { status: 'REJECTED', editedValue: null });
      const read = await json('client_values', { client: 'Lin Chen', line: '15000' });
      assert.deepEqual(read.rows, [], 'the values read no longer list it');
      const again = await json('reject_value', { client: 'Lin Chen', line: '15000', confirm: code });
      assert.deepEqual(again, { rejected: false, message: 'Lin Chen has no line waiting to check by that code or name. Nothing was changed.' });
    });
  } finally {
    resetDemoDecisions();
  }
});

test('reject_value: a line not waiting, a year not waiting and a hidden line are refused; nothing changes', async () => {
  resetDemoDecisions();
  try {
    const config = demo().config;
    assert.deepEqual(await rejectFromChat(config, { client: 'Lin Chen', line: '99999' }, SECRET, DEMO), { rejected: false, message: 'Lin Chen has no line waiting to check by that code or name. Nothing was changed.' });
    assert.deepEqual(await rejectFromChat(config, { client: 'Lin Chen', line: 'line 15000', year: '2023' }, SECRET, DEMO), { rejected: false, message: 'Lin Chen has no value of that line waiting for that year; the years waiting are 2025. Nothing was changed.' });
    const source = await withHiddenLine();
    const hidden = await rejectFromChat(config, { client: 'Wei Chen', line: '12900' }, SECRET, DEMO, source);
    assert.deepEqual(hidden, { rejected: false, message: REJECT_HIDDEN });
    const hiddenConfirmed = await rejectFromChat(config, { client: 'Wei Chen', line: '12900', confirm: HIDDEN_FACT }, SECRET, DEMO, source);
    assert.deepEqual(hiddenConfirmed, { rejected: false, message: REJECT_HIDDEN });
    assert.equal(demoDecisionFor(HIDDEN_FACT), undefined);
    assert.ok(!JSON.stringify(hidden).match(/\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/), 'no SIN-shaped run in the answer');
  } finally {
    resetDemoDecisions();
  }
});

test('reject_value is a model tool; the no-pages list says a value can be rejected there, named first and confirmed', async () => {
  const { TOOLS } = await import('../src/tools.ts');
  const tool = TOOLS.find((one) => one.name === 'reject_value');
  assert.ok(tool);
  assert.match(tool.description, /Always two calls/);
  assert.deepEqual(tool.inputSchema.required, ['client', 'line']);
  const list = await loadCheckList(demo().config, undefined, undefined, DEMO);
  assert.match(checkSummaryWithoutPage(list), /One value can be rejected here with reject_value: it names the value first and rejects it only once the advisor confirms\./);
  assert.ok(!checkSummaryWithoutPage({ ...list, saving: 'not-connected' }).includes('reject_value'), 'not offered where it cannot save');
});

// ---------- the page: Reject asks first; only Confirm reject saves ----------

const fid = (tag: string): string => fakeId(`8888${tag}`);
const LIST: CheckList = {
  rows: [
    { id: fid('0001'), client: 'Wei Chen', document: 'T1 2025', code: '10100', name: 'Employment income', years: [{ factId: fid('0001'), year: '2024', value: '$1,000', open: true, empty: false, amount: true }, { factId: fid('0002'), year: '2025', value: '$2,000', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false, money: true },
    { id: fid('0003'), client: 'Lin Chen', document: 'T1 2025', code: '26000', name: 'Taxable income', years: [{ factId: fid('0003'), year: null, value: '$58,060', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false, money: true },
    { id: fid('0004'), client: 'Wei Chen', document: 'T1 2025', code: '12900', name: 'RRSP income', years: [{ factId: fid('0004'), year: null, value: 'Hidden: looks like a SIN', open: true, empty: false, amount: false }], held: false, hidden: true, empty: false, money: true },
  ],
  total: 3,
  notes: [],
  saving: 'demo',
};
const rejectSave = (call: ToolCall) => {
  const decisions = JSON.parse(String(call.arguments.decisions)) as Array<{ factId: string; action: string }>;
  return answerData({ saved: true, message: 'Rejected. Demo: only this list changed, nothing in WealFlow.', decided: decisions.map((item) => ({ factId: item.factId, how: item.action === 'reject' ? 'rejected' : 'approved', value: '$x' })) });
};
const openPage = (save: (call: ToolCall) => unknown = rejectSave) => {
  const run = runPage(CHECK_PAGE, (call) => (call.name === CHECK_LOAD_TOOL ? answerData(JSON.parse(JSON.stringify(LIST))) : save(call)), openerResult({}));
  const rowOf = (code: string) => run.page.all().find((node) => node.tagName === 'li' && node.all().some((child) => child.className === 'code' && child.textContent === code));
  const inRow = (code: string, label: string) => rowOf(code)?.all().find((node) => node.tagName === 'button' && node.textContent === label);
  const saves = () => run.calls.filter((call) => call.name === CHECK_SAVE_TOOL);
  return { ...run, rowOf, inRow, saves };
};

test('page: Reject asks first; Cancel saves nothing and puts focus back on Reject; only Confirm reject saves', async () => {
  const { page, settle, rowOf, inRow, saves } = openPage();
  await settle();
  assert.deepEqual(rowOf('26000')?.all().filter((node) => node.tagName === 'button').map((node) => node.textContent), ['Approve', 'Fix', 'Reject']);
  assert.ok(!rowOf('12900')?.all().some((node) => node.tagName === 'button'), 'a hidden line has no Reject');
  inRow('26000', 'Reject')?.click();
  await settle();
  assert.equal(saves().length, 0, 'pressing Reject saves nothing');
  assert.ok(rowOf('26000')?.textContent.includes('Reject this value? It will not be used anywhere.'));
  assert.ok(rowOf('26000')?.textContent.includes('$58,060'), 'the value stays in sight');
  assert.deepEqual(rowOf('26000')?.all().filter((node) => node.tagName === 'button').map((node) => node.textContent), ['Confirm reject', 'Cancel']);
  assert.ok(inRow('26000', 'Cancel')?.focused, 'focus on the safe choice');
  const group = rowOf('26000')?.all().find((node) => node.attrs.role === 'group');
  assert.equal(group?.attrs['aria-label'], 'Reject this value? It will not be used anywhere.');
  // said once: the group's name; the paragraph that shows the same words is hidden from screen readers
  const spoken = group?.all().filter((node) => node.tagName === 'p' && node.attrs['aria-hidden'] !== 'true' && node.textContent.includes('Reject this value?'));
  assert.deepEqual(spoken, [], 'the question is not read a second time');
  inRow('26000', 'Cancel')?.click();
  await settle();
  assert.equal(saves().length, 0, 'Cancel saves nothing');
  assert.ok(!rowOf('26000')?.textContent.includes('Reject this value?'));
  assert.ok(inRow('26000', 'Reject')?.focused, 'focus back on Reject');
  // Escape cancels as well
  inRow('26000', 'Reject')?.click();
  await settle();
  inRow('26000', 'Confirm reject')?.key('Escape');
  await settle();
  assert.equal(saves().length, 0, 'Escape saves nothing');
  assert.ok(inRow('26000', 'Reject'));
  inRow('26000', 'Reject')?.click();
  await settle();
  inRow('26000', 'Confirm reject')?.click();
  await settle();
  assert.equal(saves().length, 1);
  assert.deepEqual(JSON.parse(String(saves()[0].arguments.decisions)), [{ factId: fid('0003'), action: 'reject' }]);
  assert.equal(saves()[0].arguments.pageToken, 'key-from-opener');
  assert.match(rowOf('26000')?.textContent ?? '', /Rejected · \d{2}:\d{2}/);
  assert.equal(rowOf('26000')?.all().find((node) => node.className.startsWith('pill'))?.className, 'pill off', 'a rejected line is not marked as good');
  // focus stays on what just happened: the row's Rejected tag, not the next row's Approve
  const rejectedTag = rowOf('26000')?.all().find((node) => node.className.startsWith('pill'));
  assert.ok(rejectedTag?.focused, 'focus on the Rejected tag');
  assert.equal(rejectedTag?.attrs.tabindex, '-1');
  assert.ok(!page.all().some((node) => node.tagName === 'button' && node.focused), 'no button took the focus');
  assert.ok(!rowOf('26000')?.all().some((node) => node.tagName === 'button'), 'a decided row has no buttons');
  assert.ok(page.textContent.includes('2 lines to check'));
});

test('page: Reject on a two-year line asks about both values and sends both; a refused save keeps the question open', async () => {
  const { page, settle, rowOf, inRow, saves } = openPage();
  await settle();
  inRow('10100', 'Reject')?.click();
  await settle();
  assert.ok(rowOf('10100')?.textContent.includes('Reject these 2 values? They will not be used anywhere.'));
  inRow('10100', 'Confirm reject')?.click();
  await settle();
  assert.deepEqual(JSON.parse(String(saves()[0].arguments.decisions)), [{ factId: fid('0001'), action: 'reject' }, { factId: fid('0002'), action: 'reject' }]);
  // the server's refusal shows as is, and nothing is marked
  const refused = openPage(() => answerData({ saved: false, message: REJECT_NOT_CONNECTED, decided: [] }));
  await refused.settle();
  refused.inRow('26000', 'Reject')?.click();
  await refused.settle();
  refused.inRow('26000', 'Confirm reject')?.click();
  await refused.settle();
  assert.ok(refused.page.textContent.includes(REJECT_NOT_CONNECTED));
  assert.ok(!refused.rowOf('26000')?.textContent.includes('Rejected ·'));
  assert.ok(refused.inRow('26000', 'Confirm reject'), 'the question stays for another try or Cancel');
  assert.ok(page.textContent.includes('Check values'));
});

// ---------- #1369 review: where pages show, only the page's Confirm reject rejects ----------

test('where the chat app shows pages, reject_value is not listed and a call to it is refused; without pages it is', async () => {
  const shows = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  const plain = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  try {
    await shows.initialize();
    const listed = (await shows.request('tools/list')).result as { tools: Array<{ name: string }> };
    assert.ok(listed.tools.some((tool) => tool.name === CHECK_OPEN_TOOL));
    assert.ok(!listed.tools.some((tool) => tool.name === 'reject_value'), 'not offered to the model where pages show');
    const refused = await shows.request('tools/call', { name: 'reject_value', arguments: { client: 'Lin Chen', line: '15000' } });
    assert.deepEqual(refused.error, { code: -32601, message: 'Unknown tool "reject_value"' });
    await plain.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const plainList = (await plain.request('tools/list')).result as { tools: Array<{ name: string }> };
    assert.ok(plainList.tools.some((tool) => tool.name === 'reject_value'), 'still there for a chat app with no pages');
  } finally {
    shows.stop();
    plain.stop();
  }
});

test('the Check values opener asked to reject a line names no value and hands the page that row and value', async () => {
  resetDemoDecisions();
  try {
    await withDemoEnv(true, async () => {
      const factId = (await linTotal()).years[0].factId;
      const opened = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, { client: 'Lin Chen', line: '15000' }, demo());
      const data = opened.structuredContent as Record<string, unknown>;
      assert.deepEqual(data.reject, { row: (await linTotal()).id, facts: [factId] });
      assert.ok(opened.content[0].text.endsWith(REJECT_ON_PAGE));
      assert.ok(!opened.content[0].text.includes('61,480'), 'the model is not told the value');
      assert.equal(demoDecisionFor(factId), undefined, 'opening changes nothing');
      const unknown = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, { client: 'Lin Chen', line: '99999' }, demo());
      assert.equal((unknown.structuredContent as Record<string, unknown>).reject, undefined);
      assert.match(unknown.content[0].text, /Lin Chen has no line waiting to check by that code or name\. Nothing was changed\.$/);
    });
  } finally {
    resetDemoDecisions();
  }
});

test('#1373: the opener asked firm-wide finds a line past the rows shown and puts it first on the page', async () => {
  // Chen Holdings gets 60 more lines to check, so Lin Chen's lines fall past the first page of the firm's list
  const base = await DEMO_CLIENT_SOURCE.facts('company', DEMO_IDS.holdings, { exact: [], starts: [] });
  const extra = Array.from({ length: 60 }, (_, index) => ({ ...base[0], id: fakeId(`7777${String(index).padStart(4, '0')}`), fieldName: `t2_schedule_1.t2_line_${500 + index}`, status: 'PENDING', valueYear: null }));
  const source: ClientSource = {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, query) => (owner === DEMO_IDS.holdings ? [...base, ...extra] : DEMO_CLIENT_SOURCE.facts(kind, owner, query)),
  };
  resetDemoDecisions();
  try {
    const list = await loadCheckList(demo().config, undefined, undefined, DEMO, 20000, source);
    assert.equal(list.rows.length, CHECK_MAX_ROWS);
    assert.ok(!list.rows.some((row) => row.client === 'Lin Chen' && row.code === '15000'), 'the line is past the rows shown');
    const lin = await linTotal();
    const asked = rejectOnPage(list, { line: '15000' });
    assert.equal(asked.note, REJECT_ON_PAGE);
    assert.deepEqual(asked.reject, { row: lin.id, facts: [lin.years[0].factId] });
    // the page shows it first, in place of the last row shown, and says so
    assert.equal(asked.list?.rows[0].id, lin.id);
    assert.equal(asked.list?.rows.length, CHECK_MAX_ROWS);
    assert.deepEqual(asked.list?.rows.slice(1).map((row) => row.id), list.rows.slice(0, -1).map((row) => row.id));
    assert.equal(asked.list?.total, list.total);
    assert.ok(asked.list?.notes.includes(`Showing ${CHECK_MAX_ROWS} lines: the one asked about, then the first ${CHECK_MAX_ROWS - 1}. The others are in WealFlow's Check answers.`), asked.list?.notes.join(' | '));
    // a line on the rows shown leaves the list as it is
    const shown = rejectOnPage(list, { line: list.rows[0].code, form: list.rows[0].document });
    assert.ok(shown.reject, shown.note);
    assert.equal(shown.list, undefined);
    // no line by that code anywhere on the list still says so
    assert.match(rejectOnPage(list, { line: '99999' }).note, /^The list has no line waiting to check by that code or name\./);
  } finally {
    resetDemoDecisions();
  }
});

test('page opened to reject: the question shows first with focus on Cancel; Confirm reject sends only the value asked', async () => {
  const asked = { reject: { row: fid('0001'), facts: [fid('0002')] } };
  const run = runPage(CHECK_PAGE, (call) => (call.name === CHECK_LOAD_TOOL ? answerData(JSON.parse(JSON.stringify(LIST))) : rejectSave(call)), openerResult(asked));
  const rowOf = (code: string) => run.page.all().find((node) => node.tagName === 'li' && node.all().some((child) => child.className === 'code' && child.textContent === code));
  const inRow = (code: string, label: string) => rowOf(code)?.all().find((node) => node.tagName === 'button' && node.textContent === label);
  await run.settle();
  assert.ok(rowOf('10100')?.textContent.includes('Reject the 2025 value? It will not be used anywhere.'), 'asks about the one value');
  assert.ok(inRow('10100', 'Cancel')?.focused, 'focus on Cancel');
  assert.equal(run.calls.filter((call) => call.name === CHECK_SAVE_TOOL).length, 0, 'nothing saved before the advisor presses');
  inRow('10100', 'Confirm reject')?.click();
  await run.settle();
  const saves = run.calls.filter((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(saves[0].arguments.decisions)), [{ factId: fid('0002'), action: 'reject' }]);
});

test('#1373: page opened to reject a value no longer waiting: the question says so, then asks about the other open year', async () => {
  const list = JSON.parse(JSON.stringify(LIST)) as CheckList;
  list.rows[0].years[1].open = false;
  const asked = { reject: { row: fid('0001'), facts: [fid('0002')] } };
  const run = runPage(CHECK_PAGE, (call) => (call.name === CHECK_LOAD_TOOL ? answerData(list) : rejectSave(call)), openerResult(asked));
  const rowOf = (code: string) => run.page.all().find((node) => node.tagName === 'li' && node.all().some((child) => child.className === 'code' && child.textContent === code));
  await run.settle();
  const question = 'The 2025 value named in the chat is no longer waiting. Reject the 2024 value? It will not be used anywhere.';
  assert.ok(rowOf('10100')?.textContent.includes(question), rowOf('10100')?.textContent);
  assert.equal(rowOf('10100')?.all().find((node) => node.attrs.role === 'group')?.attrs['aria-label'], question);
  rowOf('10100')?.all().find((node) => node.tagName === 'button' && node.textContent === 'Confirm reject')?.click();
  await run.settle();
  const saves = run.calls.filter((call) => call.name === CHECK_SAVE_TOOL);
  assert.deepEqual(JSON.parse(String(saves[0].arguments.decisions)), [{ factId: fid('0001'), action: 'reject' }]);
});

test('Approve all leaves out a row whose Fix box or reject question is open, in its count and in what it sends', async () => {
  const { settle, inRow, saves, button } = openPage();
  await settle();
  assert.ok(button('Approve 2 lines'));
  inRow('26000', 'Reject')?.click();
  await settle();
  assert.ok(button('Approve 1 line'), 'the row being rejected is not counted');
  inRow('26000', 'Cancel')?.click();
  await settle();
  inRow('10100', 'Fix')?.click();
  await settle();
  button('Approve 1 line').click();
  await settle();
  assert.deepEqual(JSON.parse(String(saves()[0].arguments.decisions)), [{ factId: fid('0003'), action: 'approve' }], 'the row being fixed is not approved');
});

test('reject_value: the confirm code is signed, bound to its value and short-lived; the bare value id is refused', async () => {
  resetDemoDecisions();
  try {
    const config = demo().config;
    const ask = { client: 'Lin Chen', line: '15000' };
    const factId = (await linTotal()).years[0].factId;
    const first = await rejectFromChat(config, ask, SECRET, DEMO);
    const code = String(first.confirm);
    assert.notEqual(code, factId);
    assert.ok(!code.includes(factId), 'the code is not the value id');
    assert.deepEqual(await rejectFromChat(config, { ...ask, confirm: factId }, SECRET, DEMO), { rejected: false, message: REJECT_WRONG_CONFIRM });
    const otherValue = await rejectFromChat(config, { client: 'Lin Chen', line: '26000' }, SECRET, DEMO);
    assert.deepEqual(await rejectFromChat(config, { ...ask, confirm: String(otherValue.confirm) }, SECRET, DEMO), { rejected: false, message: REJECT_WRONG_CONFIRM });
    const late = Date.now() + REJECT_CODE_TTL_MS + 1000;
    assert.deepEqual(await rejectFromChat(config, { ...ask, confirm: code }, SECRET, DEMO, undefined, late), { rejected: false, message: REJECT_CODE_EXPIRED });
    assert.deepEqual(await rejectFromChat(config, { ...ask, confirm: code }, Buffer.alloc(32, 7), DEMO), { rejected: false, message: REJECT_WRONG_CONFIRM }, 'another install\'s code');
    assert.equal(demoDecisionFor(factId), undefined);
    assert.equal((await rejectFromChat(config, { ...ask, confirm: code }, SECRET, DEMO)).rejected, true);
  } finally {
    resetDemoDecisions();
  }
});

// Wei Chen's notice with its taxable income still waiting too: one line, one year, two forms.
const withNoticeWaiting = async (): Promise<ClientSource> => ({
  ...DEMO_CLIENT_SOURCE,
  facts: async (kind, owner, search) => (await DEMO_CLIENT_SOURCE.facts(kind, owner, search))
    .map((fact) => (fact.fieldName === 'noa.taxable_income' ? { ...fact, status: 'PENDING' } : fact)),
});

test('reject_value: one line waiting on two forms for one year names each form; the form picks one', async () => {
  resetDemoDecisions();
  try {
    const config = demo().config;
    const source = await withNoticeWaiting();
    const both = await rejectFromChat(config, { client: 'Wei Chen', line: '26000', year: '2025' }, SECRET, DEMO, source);
    assert.equal(both.rejected, false);
    assert.equal(both.message, '2 values of that line are waiting: Wei Chen, T1 2025, line 26000 Taxable income, 2025: $79,640; '
      + 'Wei Chen, NOA 2025, line 26000 Taxable income, 2025: $79,640. Ask the advisor which one to reject, then call reject_value again with its year and form. Nothing was changed.');
    const notice = await rejectFromChat(config, { client: 'Wei Chen', line: '26000', year: '2025', form: 'NOA' }, SECRET, DEMO, source);
    assert.equal(notice.confirmNeeded, true);
    assert.equal(notice.value?.document, 'NOA 2025');
    const done = await rejectFromChat(config, { client: 'Wei Chen', line: '26000', form: 'noa 2025', confirm: String(notice.confirm) }, SECRET, DEMO, source);
    assert.equal(done.rejected, true);
    const noForm = await rejectFromChat(config, { client: 'Wei Chen', line: '26000', form: 'T2' }, SECRET, DEMO, source);
    assert.equal(noForm.message, 'Wei Chen has no value of that line waiting on T2; the forms waiting are T1 2025. Nothing was changed.');
  } finally {
    resetDemoDecisions();
  }
});
