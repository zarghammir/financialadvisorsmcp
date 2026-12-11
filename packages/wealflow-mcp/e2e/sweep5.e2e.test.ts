// Chat sweep 5 (#1401, #1404). Ways this could fail:
// - a line code typed beside "last year", "two years ago", "l'an dernier" or "this year" is refused as a SIN, because
//   the year words were swapped into digits before the SIN check (#1401); "2 years ago" with the digit is "a number
//   beside the line" in Reject
// - while fixing that, a SIN typed beside the year words is read: never (the typed text is still checked, and with
//   nine or more digits typed the check stays after the swap, as before)
// - "change in <line> from <year> to <year>" typed whole into the line finds nothing and says the words back broken
// - Edit without pages says "Wei Chen's a stored value"; Edit says a typed year back; Family link offers the client as
//   their own relative; Reject's choice list does not name the lines; Match says nothing for a slip form not read
// No real client data: the made-up demo family (Chen). No SIN in this file: test digits are built at run time.

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerClientValues, DEMO_VALUE_SOURCE, readLineWords, SIN_LEFT_OUT, YEAR_CHANGE_NOTE, type ClientValuesAnswer } from '../src/client-values.ts';
import { handlePageToolCall } from '../src/pages.ts';
import { secretFor } from '../src/page-key.ts';
import { loadCheckList, REJECT_LINE_ALONE, REJECT_ON_PAGE, rejectFromChat, rejectOnPage } from '../src/pages-data/check.ts';
import { loadEditForm } from '../src/pages-data/edit.ts';
import { linkFamily } from '../src/pages-data/family-link.ts';
import { resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { EDIT_OPEN_TOOL, EDIT_PAGE } from '../src/ui/pages/edit.ts';
import { MATCH_OPEN_TOOL, MATCH_PAGE } from '../src/ui/pages/match.ts';
import { contextFor, DEMO, STATE_DIR, withDemoEnv } from './page-harness.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const SECRET = secretFor(STATE_DIR);
const demo = () => contextFor('http://127.0.0.1:9', true);
const NINE = Array.from({ length: 9 }, (_, at) => String(at + 1)).join('');
const values = async (client: string, line: string, year?: string): Promise<ClientValuesAnswer> =>
  answerClientValues(DEMO_VALUE_SOURCE, { client, line, ...(year === undefined ? {} : { year }) }, 20000, NOW);
const said = (answer: ClientValuesAnswer): string => ('notes' in answer ? answer.notes.join(' | ') : JSON.stringify(answer));
const reject = async (client: string, line: string, year?: string) => {
  resetDemoDecisions();
  return rejectFromChat(demo().config, { client, line, ...(year === undefined ? {} : { year }) }, SECRET, DEMO, undefined, NOW.getTime());
};
const open = async (page: typeof EDIT_PAGE, tool: string, args: Record<string, unknown>, showsPages = true): Promise<string> =>
  withDemoEnv(true, async () => String((await handlePageToolCall([page], tool, args, demo(), NOW.getTime(), showsPages)).content[0].text));

// ---------- #1401 ----------

const BESIDE = ['line 15000 last year', '15000 two years ago', "15000 l'an dernier", '15000 this year', 'line 15000 2 years ago'];

test('#1401: a line code beside year words is read as the line and the year, never as a SIN', async () => {
  const years: Record<string, number> = { 'line 15000 last year': 2025, '15000 two years ago': 2024, "15000 l'an dernier": 2025, '15000 this year': 2026, 'line 15000 2 years ago': 2024 };
  for (const line of BESIDE) {
    assert.deepEqual(readLineWords('person', line, NOW), { read: 'line', codes: ['15000'], fields: [], years: [years[line]], extra: false }, line);
    const answer = await values('Wei Chen', line);
    assert.ok(answer.found === 'client' && !said(answer).includes(SIN_LEFT_OUT) && !said(answer).includes('***'), `${line}: ${said(answer)}`);
    assert.deepEqual(answer.asked.years, [years[line]], line);
    assert.ok(answer.rows.every((row) => row.line === '15000'), `${line}: ${JSON.stringify(answer.rows.map((row) => row.line))}`);
  }
  // "2 years ago" with the digit is a year, as "two years ago" is: not a number beside the line
  assert.deepEqual(readLineWords('person', 'net income 2 years ago', NOW), { read: 'line', codes: ['23600'], fields: [], years: [2024], extra: false });
  // a line number typed with a space or a comma beside year words is still never joined
  for (const line of ['15 000 last year', 'line 15 000 two years ago', '15,000 this year']) assert.deepEqual(readLineWords('person', line, NOW), { read: 'spaced' }, line);
});

test('#1401: Reject and the Check values page read a code beside year words as that line and year', async () => {
  for (const line of ['26000 last year', "line 26000 l'an dernier", 'taxable income last year']) {
    const answer = await reject('Lin Chen', line);
    assert.ok(answer.message.includes('Taxable income') && answer.message.includes('2025') && !answer.message.includes(SIN_LEFT_OUT), `${line}: ${answer.message}`);
  }
  const twoAgo = await reject('Lin Chen', 'taxable income 2 years ago');
  assert.notEqual(twoAgo.message, REJECT_LINE_ALONE);
  assert.ok(twoAgo.message.includes('for that year'), twoAgo.message);
  const list = await loadCheckList(demo().config, { kind: 'person', id: DEMO_IDS.lin }, 'Lin Chen', DEMO);
  const asked = rejectOnPage(list, { line: '26000 last year' }, 'person', NOW);
  assert.equal(asked.note, REJECT_ON_PAGE);
  assert.equal(asked.reject?.row, list.rows.find((row) => row.code === '26000')?.id);
});

test('#1401: a SIN typed beside year words is still never read, in the values read and in Reject', async () => {
  const typed = [`${NINE.slice(0, 3)} ${NINE.slice(3, 6)} ${NINE.slice(6)} last year`, `line ${NINE} two years ago`, `${NINE.slice(0, 5)} ${NINE.slice(5)} this year`,
    // nine digits or more typed: checked after the swap, as before, so a code and a year typed apart around year words stay hidden
    `line ${NINE.slice(0, 5)} last year ${NINE.slice(5)}`];
  for (const line of typed) {
    assert.deepEqual(readLineWords('person', line, NOW), { read: 'sin' }, line.replace(/[0-9]/g, '#'));
    const answer = await values('Wei Chen', line);
    assert.ok(said(answer).includes(SIN_LEFT_OUT), said(answer));
    const runs = JSON.stringify(answer).match(/[0-9]+/g) ?? [];
    assert.ok(!runs.some((run) => run.length >= 3 && NINE.includes(run)), `${line.replace(/[0-9]/g, '#')}: a run of the typed digits came back`);
    assert.ok((await reject('Lin Chen', line)).message.startsWith(SIN_LEFT_OUT), line.replace(/[0-9]/g, '#'));
  }
});

// ---------- #1404 F1 ----------

test('#1404 F1: a change in one line between two years, typed whole into the line, gives the line in both years', async () => {
  for (const line of ['how much did total income change from 2024 to 2025', 'difference in total income between 2024 and 2025', 'change in total income from 2024 to 2025',
    'total income from 2024 to 2025', 'variation du revenu total entre 2024 et 2025']) {
    const answer = await values('Wei Chen', line);
    assert.ok(answer.found === 'client', line);
    assert.deepEqual([...answer.asked.years].sort(), [2024, 2025], line);
    assert.ok(answer.rows.length > 0 && answer.rows.every((row) => row.line === '15000'), `${line}: ${said(answer)}`);
    assert.deepEqual([...new Set(answer.rows.map((row) => row.taxYear))].sort(), [2024, 2025], line);
    assert.ok(!/ from to| between and|not on file|did not understand/.test(said(answer)), `${line}: ${said(answer)}`);
    assert.equal(said(answer).includes(YEAR_CHANGE_NOTE), line !== 'total income from 2024 to 2025', `${line}: ${said(answer)}`);
  }
});

// ---------- #1404 F2, F3 ----------

test('#1404 F2: Edit without pages names a stored value in plain words', async () => {
  const value = await open(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', line: '15000', value: '84,210' }, false);
  assert.ok(value.includes('The advisor changes a stored value of Wei Chen\'s in WealFlow') && !value.includes('\'s a stored value'), value);
  const both = await open(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', email: 'wei@example.test', line: '15000', value: '84,210' }, false);
  assert.ok(both.includes('The advisor changes Wei Chen\'s email and a stored value in WealFlow'), both);
  const details = await open(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', email: 'wei@example.test' }, false);
  assert.ok(details.includes('The advisor changes Wei Chen\'s email in WealFlow'), details);
});

test('#1404 F3: Edit says "That year" for a year not on file, never the digits typed', async () => {
  for (const year of ['2099', '2205', '2019']) {
    const text = await open(EDIT_PAGE, EDIT_OPEN_TOOL, { client: 'Wei Chen', line: '15000', year, value: '84,210' });
    assert.ok(text.includes('That year is not a tax year on file for Wei Chen. Tax years on file: 2025 and 2024.') && !text.includes(year), text);
    const form = await loadEditForm(demo().config, { kind: 'person', id: DEMO_IDS.wei }, { line: '15000', year }, DEMO);
    assert.ok(form?.notes.some((note) => note.startsWith('That year is not a tax year on file')) && !form.notes.join(' ').includes(year), JSON.stringify(form?.notes));
  }
});

// ---------- #1404 F4 ----------

test('#1404 F4: Family link never offers the client as their own relative', async () => {
  const answer = await linkFamily(demo().config, { client: 'Wei Chen', relative: 'Mei Chen', relation: 'mother' }, { env: DEMO, secret: SECRET, now: NOW.getTime() });
  assert.equal(answer.state, 'refused');
  assert.ok(!answer.message.includes('Did you mean Wei Chen') && answer.message.startsWith('No client matches that name.'), answer.message);
  assert.ok(!(answer.choices ?? []).some((choice) => choice.id === DEMO_IDS.wei), JSON.stringify(answer.choices));
  assert.ok(answer.message.includes('use New client first'), answer.message);
  // a part of the client's own name, an initial or a Jr is not a one-name guess of the client either
  for (const relative of ['Wei Chen Jr', 'W Chen', 'Wei Ch']) {
    const partial = await linkFamily(demo().config, { client: 'Wei Chen', relative, relation: 'son' }, { env: DEMO, secret: SECRET, now: NOW.getTime() });
    assert.equal(partial.state, 'refused', relative);
    assert.ok(partial.message.startsWith('No client matches that name.') && !partial.message.includes('Wei Chen'), `${relative}: ${partial.message}`);
    assert.deepEqual(partial.choices ?? [], [], relative);
  }
});

// ---------- #1404 F5 ----------

test('#1404 F5: Reject\'s choice list names each line when the values waiting are of different lines', async () => {
  const list = await loadCheckList(demo().config, undefined, undefined, DEMO);
  const two = rejectOnPage(list, { line: 'total income and taxable income' }, undefined, NOW).note;
  assert.ok(two.startsWith('3 values of those lines are waiting: line 15000 Total income: Lin Chen (T1 2025); line 26000 Taxable income: Lin Chen (T1 2025);'), two);
  assert.ok(two.includes('with its line, year and form'), two);
  // one line: as before, the line is not repeated
  const one = rejectOnPage(list, { line: 'taxable income' }, undefined, NOW).note;
  assert.ok(one.startsWith('2 values of that line are waiting: Lin Chen (T1 2025); Wei Chen (T1 2025).'), one);
});

// ---------- #1404 F6 ----------

test('#1404 F6: Match says when no slip of that year has been read, as it does for a T1, NOA or T2', async () => {
  for (const [document, note] of [['T4 2025', 'No tax slip 2025 has been read in WealFlow, on a client or not.'], ['T5 2024', 'No tax slip 2024 has been read in WealFlow, on a client or not.'],
    ['slip 2025', 'No tax slip 2025 has been read in WealFlow, on a client or not.'], ['T1 2023', 'No T1 2023 has been read in WealFlow, on a client or not.']] as const) {
    const text = await open(MATCH_PAGE, MATCH_OPEN_TOOL, { document });
    assert.ok(text.includes(note), `${document}: ${text}`);
  }
  // a year later than this one is "that year"
  const later = await open(MATCH_PAGE, MATCH_OPEN_TOOL, { document: 'T4 2099' });
  assert.ok(later.includes('No tax slip for that year has been read') && !later.includes('2099'), later);
});
