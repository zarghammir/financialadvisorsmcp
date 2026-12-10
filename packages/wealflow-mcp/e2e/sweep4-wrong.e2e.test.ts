// Chat sweep 4: answers that came back wrong or misleading. Ways this could fail:
// - two lines in one ask, one a line and one only words ("net income and RRSP limit"): one part is dropped, no note
// - a line code typed with a space or a comma inside ("line 15 000", "line 15,000") is answered "not on file" or
//   lists every value; or its groups are joined into a line code and a year, which can say a SIN typed in pieces back
// - Reject with no client named, two clients waiting: the choices run form and years together into a SIN's shape, so
//   the mask hides them and the advisor cannot pick
// - list_features, where pages show, calls a chat tool ready that is not offered there
// - "change wei's SIN" opens Edit saying the advisor picks the value there
// No real client data: the made-up demo family (Chen). No SIN in this file: test digits are built at run time.

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerClientValues, DEMO_VALUE_SOURCE, SIN_LEFT_OUT, SPACED_CODE_NOTE, type ClientValuesAnswer } from '../src/client-values.ts';
import { maskDeep, maskSin, SIN_MASK_TEXT } from '../src/mask.ts';
import { handlePageToolCall } from '../src/pages.ts';
import { rejectOnPage, type CheckList, type CheckRow } from '../src/pages-data/check.ts';
import { CHECK_OPEN_TOOL, CHECK_PAGE } from '../src/ui/pages/check.ts';
import { EDIT_OPEN_TOOL, EDIT_PAGE, EDIT_SIN_ASKED } from '../src/ui/pages/edit.ts';
import { contextFor, startStdio, withDemoEnv } from './page-harness.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const demo = () => contextFor('http://127.0.0.1:9', true);
const wei = async (line: string) => {
  const answer: ClientValuesAnswer = await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', line }, 20000, NOW);
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};
const said = (answer: { notes: string[] }): string => answer.notes.join(' | ');
// nine digits, built here; and the same run in the groups a person may type
const NINE = Array.from({ length: 9 }, (_, at) => String(at + 1)).join('');
const grouped = (sizes: number[], gap: string): string => {
  let at = 0;
  return sizes.map((size) => { const part = NINE.slice(at, at + size); at += size; return part; }).join(gap);
};

// ---------- two lines in one ask ----------

test('a line and a named value in one ask both come back; a part that finds nothing is named', async () => {
  const both = await wei('net income and RRSP limit');
  const names = both.rows.map((row) => row.name);
  assert.ok(names.includes('Net income'), said(both));
  assert.ok(names.includes('RRSP deduction limit'), said(both));
  const words = await wei('net income and colour');
  assert.deepEqual(words.rows.map((row) => row.name), ['Net income']);
  assert.ok(said(words).startsWith('I did not understand "colour".'), said(words));
  assert.ok(said(words).includes('For the rest, only the other part\'s rows are listed.'), said(words));
  const nothing = await wei('net income and spouse');
  assert.ok(said(nothing).includes('Nothing was found for "spouse", so only the other part\'s rows are listed.'), said(nothing));
  assert.ok(!/is on file/.test(said(words)), 'words not found are never "not on file"');
  const line = await wei('rrsp limit and refund');
  assert.deepEqual(line.rows.map((row) => row.name), ['RRSP deduction limit']);
  assert.ok(said(line).includes('No value for "refund" is on file'), said(line));
});

// ---------- a line code with a space or a comma ----------

test('a line code typed with a space or a comma is not read: the hint, never "not on file", no line, no year, no digit back', async () => {
  for (const asked of ['line 15 000', 'line 15,000', 'Line #15 000', 'net income and line 15 000', 'line 15 000 and 26 000', 'line 23 600 and 2 024']) {
    const answer = await wei(asked);
    assert.deepEqual(answer.rows, [], `${asked}: ${said(answer)}`);
    assert.deepEqual(answer.notes, [SPACED_CODE_NOTE], asked);
    assert.deepEqual(answer.asked.years, [], `${asked}: no year is read from its groups`);
    assert.ok(!/[0-9]/.test(answer.asked.line ?? ''), `${asked}: ${answer.asked.line}`);
    assert.ok(!/is on file|every stored value/.test(said(answer)), `${asked}: ${said(answer)}`);
  }
  assert.ok(SPACED_CODE_NOTE.includes('type the line number again with no space or comma'), SPACED_CODE_NOTE);
  // typed without the space, the line is read as before
  assert.ok((await wei('line 15000')).rows.every((row) => row.line === '15000'));
  for (const sin of [grouped([3, 3, 3], ' '), grouped([2, 3, 4], ' '), grouped([2, 3, 4], ','), grouped([3, 3, 3], ',')]) {
    const answer = await wei(`line ${sin}`);
    assert.ok(said(answer).includes(SIN_LEFT_OUT), `${sin.length}: ${said(answer)}`);
    const out = JSON.stringify(answer);
    for (const piece of [NINE.slice(0, 5), NINE.slice(1, 6), NINE.slice(4)]) assert.ok(!out.includes(piece), out);
    assert.ok(!answer.rows.some((row) => row.line !== null && NINE.includes(row.line)), 'no part of it is read as a line');
  }
});

// ---------- #1383 review: two-part asks with a year, and numbers no line has ----------

const weiIn = async (line: string, year: string) => {
  const answer: ClientValuesAnswer = await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', line, year }, 20000, NOW);
  return answer.found === 'client' ? answer : assert.fail(JSON.stringify(answer));
};

// ---------- #1383 review round 3: the spaced path's year, its separators, and old three-digit codes ----------

test('a spaced line number takes its year only from the year field, never from the words typed', async () => {
  for (const asked of ['line 15 000 for 2025', 'line 15 000 in 2024', 'line 26,000 2025']) {
    const typed = await wei(asked);
    assert.deepEqual(typed.notes, [SPACED_CODE_NOTE], asked);
    assert.deepEqual(typed.asked.years, [], `${asked}: a year in the words is not read`);
    const field = await weiIn(asked, '2024');
    assert.deepEqual(field.notes, [SPACED_CODE_NOTE], asked);
    assert.deepEqual(field.asked.years, [2024], `${asked}: only the year field`);
  }
});

test('a line number spaced with a no-break or thin space gets the same hint', async () => {
  for (const gap of [' ', ' ', ' ']) {
    const answer = await wei(`line 15${gap}000`);
    assert.deepEqual(answer.rows, [], JSON.stringify(gap));
    assert.deepEqual(answer.notes, [SPACED_CODE_NOTE], JSON.stringify(gap));
    assert.ok(!/[0-9]/.test(answer.asked.line ?? ''), `${JSON.stringify(gap)}: ${answer.asked.line}`);
  }
});

test('two three-digit groups after "line" get the hint too, so an id typed in threes and split by a word never comes back', async () => {
  // known limit: two old three-digit codes typed with a space ("line 150 236") are not read; reading them let these
  // split ids say eight of their nine digits back
  for (const asked of ['line 150 236', 'line 101 104', 'line 150,236']) {
    const answer = await wei(asked);
    assert.deepEqual(answer.rows, [], `${asked}: ${said(answer)}`);
    assert.deepEqual(answer.notes, [SPACED_CODE_NOTE], asked);
    assert.ok(!/[0-9]/.test(answer.asked.line ?? ''), `${asked}: ${answer.asked.line}`);
  }
  // with a word between, the old codes are read as on main
  const worded = await wei('line 150 and 236');
  assert.deepEqual([...new Set(worded.rows.map((row) => row.line))], ['15000', '23600'], said(worded));
  const [a, b, c] = [NINE.slice(0, 3), NINE.slice(3, 6), NINE.slice(6)];
  for (const asked of [`line ${a} ${b} and ${c}`, `net income and line ${a} ${b} and ${c}`, `line ${a} and line ${b} ${c}`, `${c} and line ${a} ${b}`, `line ${a} ${b} for ${c}`]) {
    const answer = await wei(asked);
    const shape = asked.replace(/[0-9]/g, 'd');
    assert.deepEqual(answer.rows, [], shape);
    assert.deepEqual(answer.notes, [SPACED_CODE_NOTE], shape);
    assert.ok(!/[0-9]/.test(JSON.stringify([answer.asked, answer.notes])), `${shape}: a digit came back`);
  }
  for (const gap of [' ', ',', '\u00a0', '\u2009', '\u202f']) {
    const answer = await wei(`line ${grouped([3, 3, 3], gap)}`);
    assert.equal(answer.notes[0], SIN_LEFT_OUT, said(answer));
    assert.equal(answer.asked.line, `line ${SIN_MASK_TEXT}`, JSON.stringify(gap));
    const back = JSON.stringify([answer.asked, answer.notes]);
    for (let at = 0; at + 3 <= NINE.length; at += 1) assert.ok(!back.includes(NINE.slice(at, at + 3)), `${JSON.stringify(gap)}: a run of the id came back`);
  }
});

test('a year asked: a part with a value only in another year is named for that year, never dropped', async () => {
  for (const asked of ['total income and RRSP limit', 'RRSP limit and total income']) {
    const answer = await weiIn(asked, '2024');
    assert.deepEqual(answer.rows.map((row) => row.name), ['Total income'], `${asked}: ${said(answer)}`);
    assert.ok(said(answer).includes('Nothing was found for "RRSP limit" in 2024, so only the other part\'s rows are listed.'), `${asked}: ${said(answer)}`);
  }
  const three = await weiIn('total income and RRSP limit and net income', '2024');
  assert.deepEqual(three.rows.map((row) => row.name), ['Total income']);
  assert.ok(said(three).includes('No value for "net income" in 2024 is on file'), said(three));
  assert.ok(said(three).includes('Nothing was found for "RRSP limit" in 2024'), said(three));
});

test('a part with a number no line has is not understood, never "not on file"', async () => {
  const spaced = (sizes: number[]): string => sizes.map((size) => '9'.repeat(size)).join(' ');
  for (const [asked, kept] of [[`net income and RRSP limit and line ${spaced([5])}`, ['Net income', 'RRSP deduction limit']],
    [`rrsp limit and ${spaced([1, 3, 3])}`, ['RRSP deduction limit']]] as const) {
    const answer = await wei(asked);
    assert.deepEqual(answer.rows.map((row) => row.name), kept, `${asked}: ${said(answer)}`);
    assert.ok(said(answer).includes('I did not understand the number asked'), `${asked}: ${said(answer)}`);
    assert.ok(!/is on file/.test(said(answer)), `${asked}: ${said(answer)}`);
  }
});

// ---------- the Reject choices, no client named ----------

test('Reject with no client named: the choices read client and form, and nothing SIN-shaped is built', async () => {
  await withDemoEnv(true, async () => {
    const opened = await handlePageToolCall([CHECK_PAGE], CHECK_OPEN_TOOL, { line: '26000' }, demo());
    const text = String(opened.content[0].text);
    assert.ok(text.includes('2 values of that line are waiting: Lin Chen (T1 2025); Wei Chen (T1 2025). Ask the advisor which one to reject, '
      + 'then open Check values again for that client with its year and form.'), text);
    assert.ok(!text.includes(SIN_MASK_TEXT), text);
  });
  // a value for another year than its form's says that year in words; still nothing for the mask to hide
  const row = (client: string, document: string, year: string | null): CheckRow => ({
    id: `${client}-${document}`, client, document, code: '26000', name: 'Taxable income',
    years: [{ factId: `${client}-f`, year, value: '$1', open: true, empty: false, amount: true }], held: false, hidden: false, empty: false,
  } as CheckRow);
  const list = (rows: CheckRow[]): CheckList => ({ rows, total: rows.length, notes: [], saving: 'demo' });
  const other = rejectOnPage(list([row('Lin Chen', 'NOA 2025', '2026'), row('Wei Chen', 'T1 2025', '2025')]), { line: '26000' }).note;
  assert.ok(other.includes('Lin Chen (NOA 2025, a value for tax year 2026); Wei Chen (T1 2025)'), other);
  assert.equal(maskSin(other), other);
  // a real SIN-shaped value in the same place is still hidden when the answer leaves
  const sinNote = rejectOnPage(list([row(`Wei ${grouped([3, 3, 3], '-')}`, 'T1 2025', '2025'), row('Lin Chen', 'T1 2025', '2025')]), { line: '26000' }).note;
  const leaving = String(maskDeep(sinNote));
  assert.ok(leaving.includes(SIN_MASK_TEXT), leaving);
  assert.ok(!leaving.includes(NINE.slice(0, 3)), leaving);
});

// ---------- list_features where pages show ----------

test('list_features where pages show says the page button rejects, notes and links; with no pages the tools are ready', async () => {
  const shows = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  const plain = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  type Listed = { features: Array<{ id: string; kind: string; description: string }> };
  const featuresOf = async (server: ReturnType<typeof startStdio>): Promise<Listed['features']> =>
    (JSON.parse(String((await server.call('list_features', {})).content[0].text)) as Listed).features;
  try {
    await shows.initialize();
    await plain.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const onPages = await featuresOf(shows);
    for (const [id, button] of [['reject_value', 'Confirm reject'], ['add_client_note', 'Save note']]) {
      const feature = onPages.find((one) => one.id === id);
      assert.equal(feature?.kind, 'page', id);
      assert.ok(feature?.description.startsWith('Not a chat tool in this chat:') && feature.description.includes(button), feature?.description);
    }
    assert.equal(onPages.find((one) => one.id === 'client_values')?.kind, 'tool', 'other chat tools stay');
    const noPages = await featuresOf(plain);
    for (const id of ['reject_value', 'add_client_note']) {
      const feature = noPages.find((one) => one.id === id);
      assert.equal(feature?.kind, 'tool', id);
      assert.ok(feature?.description.startsWith('In a chat app without pages'), feature?.description);
    }
  } finally {
    shows.stop();
    plain.stop();
  }
});

// ---------- a SIN asked for in Edit ----------

test('"change wei\'s SIN" in Edit says a SIN is never shown or changed from the chat, and offers no pick', async () => {
  await withDemoEnv(true, async () => {
    for (const args of [{ line: 'SIN', value: 'new one' }, { line: 'social insurance number' }, { line: 'the SIN', form: 'T1' }, { form: 'SIN' }]) {
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', ...args }, demo());
      const text = String(opened.content[0].text);
      assert.equal(text, EDIT_SIN_ASKED, JSON.stringify(args));
      assert.ok(!/picks/.test(text));
      assert.equal((opened.structuredContent as { clientId?: string }).clientId, undefined, 'no Edit form for the client');
    }
    const line = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen', line: 'single parent' }, demo());
    assert.notEqual(String(line.content[0].text), EDIT_SIN_ASKED, '"single" is no SIN');
  });
});
