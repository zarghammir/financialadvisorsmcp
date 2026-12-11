// #1395: the id-digits measure (scripts/id-digits-measure.ts) on a bounded sample of the three #1383 review probes.
// Ways this could fail:
// - client_values says back a run of the typed id's digits longer than one line code, says back a run of 3 or more
//   whatever the typed digits are (not only a real line code or year), gives back any id digit on the wide probe's
//   asks, or more replies cover 4 or more of the id's nine places than on main (the digits change with the id)
// - the measure goes blind: a reply that says back the typed id whatever it is, or one that picks rows by joining the
//   id's digit groups into a line code, is not caught; or it throws on a reply number whose digits swap to a leading 0
// Ids are made at run time; nothing here holds a nine-digit run.

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { answererFor, c2Cases, lineCodesOf, measureAll, measureOne, narrowCases, printTable, wideCases, type Answerer, type IdCase } from '../scripts/id-digits-measure.ts';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const CODES = lineCodesOf(SRC);
const LINE_CODES = new Set(CODES);
const CODE_LENGTH = 5;

test('the measure catches a reply that says back the typed id for any id, and one that picks rows by joining its groups', async () => {
  const real = await answererFor(SRC);
  const echoes: Answerer = async (ask) => ({ found: 'client', asked: { line: ask.line }, rows: [], notes: ['said back'] });
  const joins: Answerer = async (ask) => {
    const reply = await real(ask) as { rows?: unknown[] };
    const five = ask.line.normalize('NFKC').replace(/[^0-9]/g, '').slice(0, 5);
    return { ...reply, rows: [...(reply.rows ?? []), ...(LINE_CODES.has(five) ? [{ line: five, value: '1,234.00', taxYear: 2024 }] : [])] };
  };
  const plain = narrowCases().find((c) => c.tpl === 'line S' && c.ask(c.id).line === `line ${c.id}`) as IdCase;
  const echoed = await measureOne(echoes, plain, LINE_CODES);
  assert.equal(echoed.tied, 9);
  assert.equal(echoed.anyId, 9);
  // a reply number whose digits swap back to a leading 0 is no JSON number: the measure still reads the reply
  const withNumber: Answerer = async (ask) => ({ ...(await echoes(ask) as object), total: 59 });
  assert.equal((await measureOne(withNumber, plain, LINE_CODES)).anyId, 9);
  // the real answer to every narrow form of "line <id>" with the id typed whole: nothing tied to the id
  const whole = narrowCases().filter((c) => c.kind === 'plain' && c.tpl === 'line S').slice(0, 60);
  for (const m of await Promise.all(whole.map((c) => measureOne(real, c, LINE_CODES)))) assert.equal(m.tied + m.anyId, 0, JSON.stringify(m));
  // "line 15 000 2024"-style asks of an id whose first five digits are a line code
  const spaced = c2Cases(CODES).filter((c) => c.kind === 'code+year' && c.tpl === 'grp:{X}').slice(0, 40);
  const joined = await Promise.all(spaced.map((c) => measureOne(joins, c, LINE_CODES)));
  assert.ok(joined.some((m) => m.tied >= 5 && m.anyId === 0), 'a row picked by joined groups is tied to the id, not said back for any id');
});

// The sample, measured once for the tests below: every 307th c2 ask and every 211th narrow and wide ask, plus the c2
// asks of a line code in the line field and the id's last four digits in the year field (one per code+year id). Those
// cover all nine places on main (the line code and the year are both read and said back, in the order typed): #1395.
const sampled = (async () => {
  const answer = await answererFor(SRC);
  const c2 = c2Cases(CODES);
  const fullCover = c2.filter((c) => c.kind === 'code+year' && c.tpl === 'yearfield:line #####|####');
  const deep = [...c2.filter((_, at) => at % 307 === 0), ...fullCover, ...narrowCases().filter((_, at) => at % 211 === 0)];
  const wide = wideCases(CODES).filter((_, at) => at % 211 === 0);
  const table = await measureAll(answer, deep, CODES);
  const wideTable = await measureAll(answer, wide, CODES);
  return { table, wideTable, fullCover: fullCover.length, report: `${printTable('sample', table, 5)}\n${printTable('wide sample', wideTable, 5)}` };
})();
const sum = (counts: number[], from: number): number => counts.slice(from).reduce((n, k) => n + k, 0);

// Bounds read from the full runs on main (#1395): no run tied to the id is longer than one line code (5), no run of 3
// or more is said back for any id, and the wide probe's asks give back no id digit at all. The longer runs on main are
// a group typed apart that alone is a real line code or year, said back as typed or used to pick rows (#1395).
test(`client_values: no tied run over ${CODE_LENGTH}, no run of 3 said back for any id, nothing on the wide asks (bounded sample)`, async () => {
  const { table, wideTable, report } = await sampled;
  assert.equal(sum(table.tied, CODE_LENGTH + 1) + sum(table.confirmed, CODE_LENGTH + 1), 0, report);
  assert.equal(sum(table.anyId, 3) + sum(wideTable.anyId, 3), 0, report);
  assert.equal(sum(wideTable.tied, 1) + sum(wideTable.tiedCover, 1), 0, report);
  assert.ok(table.asks > 1500 && wideTable.asks > 500);
});

// Positions covered: on main the sample has the full-cover asks above (9 each) and one more reply covering 8 places;
// every other reply covers 3 or fewer. More replies covering 4 or more is a rise.
test('client_values: no more replies covering 4 or more of the id\'s places than on main (bounded sample)', async () => {
  const { table, fullCover, report } = await sampled;
  assert.equal(fullCover, 6);
  assert.ok(sum(table.tiedCover, 4) <= fullCover + 1, report);
  assert.ok(sum(table.tiedCover, 9) <= fullCover, report);
});
