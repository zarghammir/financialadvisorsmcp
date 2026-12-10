// #1330 one SIN check for every page, and the wider street-address exemption. Ways this could fail:
// - a page or tool decides "is this a SIN" its own way, so the chat shows what a page refuses, or the other way round
// - the shared check misses something the old client_values pattern caught (a plain 3-3-3 next to a Unicode digit)
// - a real address with a street word other than Ave or St, a named street, or no quadrant is hidden as a SIN
// - a word that only starts like a street word ("Status", "Steve", "Still", "Wayne", "Drive-in") counts as a street
// - "SIN #" before the numbers is read as a unit sign when a quadrant follows
// - a SIN written with a comma after every digit comes back
// - a standard SIN (3-3-3 with spaces or dashes, or nine digits in a row) written where an address's numbers go shows
// - Check values shortens a hold reason before masking it, so part of a SIN is left behind
// - Check values says the chat can approve lines when every line left is one the chat never shows

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskDeep, maskSin, sinShaped } from '../src/mask.ts';
import * as clientValues from '../src/client-values.ts';
import { checkSummary, loadCheckList, looksLikeSin, type CheckList } from '../src/pages-data/check.ts';
import type { ClientSource } from '../src/pages-data/client.ts';
import { resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import type { WealFlowConfig } from '../src/config.ts';

// Made up, and built at run time so no nine-digit run sits in this file.
const GROUPS = ['046', '454', '286'];
const SIN_DIGITS = GROUPS.join('');
const digitsOf = (text: string): string => text.normalize('NFKC').replace(/[^0-9]/g, '');
const leaks = (text: string): boolean => digitsOf(text).includes(SIN_DIGITS);
const FOUR_FIVE = `${SIN_DIGITS.slice(0, 4)}-${SIN_DIGITS.slice(4)}`;
// #1339: client_values no longer exports its old pattern; this copy only picks the samples that sinShaped must catch.
const OLD_CLIENT_VALUES_PATTERN = /(?<!\d)\d{3}[\s.,_\/\-\u2010-\u2015\u2212]{0,3}\d{3}[\s.,_\/\-\u2010-\u2015\u2212]{0,3}\d{3}(?!\d)/;
const THREE_PARTS = `${SIN_DIGITS.slice(0, 3)} ${SIN_DIGITS.slice(3, 7)} ${SIN_DIGITS.slice(7)}`;

test('one check: sinShaped is the mask, and every caller agrees with it', () => {
  const samples = [
    GROUPS.join(' '), GROUPS.join('-'), SIN_DIGITS, FOUR_FIVE, THREE_PARTS, `${THREE_PARTS} Ave NW`, `SIN ${FOUR_FIVE}`,
    '1203-10234 89 Ave NW', '1501-10035 Jasper Ave NW', '604-555-0199', '$81,640', 'line 15000', '2025-04-30',
  ];
  for (const value of samples) {
    assert.equal(sinShaped(value), maskSin(value) !== value, value);
    assert.equal(looksLikeSin(value), sinShaped(value), `Check values and Edit agree on ${value}`);
  }
  // an address field gets the three-groups-of-three check only
  assert.equal(sinShaped(FOUR_FIVE, { addressField: true }), false);
  assert.equal(sinShaped(GROUPS.join(' '), { addressField: true }), true);
  // a number leaves maskDeep as the mask text exactly when the shared check says so
  assert.equal(maskDeep(Number(['146', ...GROUPS.slice(1)].join(''))), '***-***-***');
  assert.equal(maskDeep(15000), 15000);
});

test('the shared check covers everything the old client_values pattern caught, a non-ASCII digit glued on included (Arabic-Indic, full-width, math-bold)', () => {
  let seed = 11;
  const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const SEPARATORS = ['', ' ', '-', '.', ',', '_', '/', '–', '−', '\t', '\n', ' ', ' - ', ', ', '  ', ' '];
  const AROUND = ['', 'a', '$', '#', ' ', '٣', '३', '５', ' Ave NW', ' St', 'Unit ', 'SIN '];
  const group = (): string => String(next(10)) + String(next(10)) + String(next(10));
  let caught = 0;
  for (let index = 0; index < 20000; index += 1) {
    const text = AROUND[next(AROUND.length)] + group() + SEPARATORS[next(SEPARATORS.length)] + group()
      + SEPARATORS[next(SEPARATORS.length)] + group() + AROUND[next(AROUND.length)];
    if (!OLD_CLIENT_VALUES_PATTERN.test(text)) continue;
    caught += 1;
    assert.ok(sinShaped(text, { addressField: true }) && sinShaped(text), JSON.stringify(text.replace(/[0-9]/g, 'd')));
  }
  assert.ok(caught > 15000, `${caught} samples`);
  // the one the old pattern caught and the mask missed: a plain 3-3-3 with an Arabic-Indic digit glued on before it
  const glued = `٣${GROUPS.join(' ')}`;
  assert.ok(OLD_CLIENT_VALUES_PATTERN.test(glued));
  assert.ok(sinShaped(glued, { addressField: true }));
  assert.ok(!leaks(maskSin(glued).slice(1)));
  // #1335 review: a full-width or math-bold digit glued on turns into a plain digit under NFKC; the old pattern caught
  // these too (it reads only ASCII digits), so the shared check must, in the chat and in an address field
  const fullWidth = String.fromCodePoint(0xff17);
  const mathBold = String.fromCodePoint(0x1d7d5);
  for (const text of [
    GROUPS.join(' ') + fullWidth, fullWidth + GROUPS.join(' '), GROUPS.join('-') + fullWidth, SIN_DIGITS + fullWidth,
    GROUPS.join(' ') + mathBold, mathBold + GROUPS.join('-'),
  ]) {
    const shown = JSON.stringify(text.replace(/[0-9]/g, 'd'));
    assert.ok(OLD_CLIENT_VALUES_PATTERN.test(text), shown);
    assert.ok(sinShaped(text) && sinShaped(text, { addressField: true }), shown);
    assert.ok(!leaks(maskSin(text)) && !leaks(maskSin(text, true)), shown);
  }
});

test('#1339: client_values keeps no SIN pattern of its own; sinShaped in mask.ts is the one check', () => {
  assert.ok(!('SIN_SHAPED_VALUE' in clientValues), 'client_values still exports SIN_SHAPED_VALUE');
  assert.ok(sinShaped(GROUPS.join(' ')) && sinShaped(GROUPS.join(',')));
});

test('a comma after every digit, with or without a space, is still a SIN', () => {
  const digits = SIN_DIGITS.split('');
  for (const text of [digits.join(','), digits.join(', '), `SIN: ${digits.join(',')}.`, `${digits.join(',')},`]) {
    assert.ok(sinShaped(text), text.replace(/[0-9]/g, 'd'));
    assert.ok(!leaks(maskSin(text)), text.replace(/[0-9]/g, 'd'));
    assert.ok(looksLikeSin(text));
  }
});

// The reviewer's list (#1329 final review): real high-rise and named-street addresses keep their numbers.
const ADDRESSES = [
  '1203-13688 100 Ave', '#1203 13688 100 Ave', '1203-13688 100 Ave, Surrey', '1501-10035 Jasper Ave NW',
  'Unit 1501, 10035 Jasper Ave NW', '1501-10035 Saskatchewan Dr NW', 'Suite 1501, 10035 Saskatchewan Dr NW',
  '#1501 10035 Saskatchewan Dr NW', '2105-10221 104 St', '1203-11211 Macleod Trail SW', '1203-15 Avenue SW',
  '1501-10035 rue Saint-Denis', '1203-10234 ch. de la Côte-des-Neiges', '2105-10221 King George Blvd, Surrey',
  '1203-10234 89 Ave NW', '#2302 10136 104 St NW', 'Unit 301, 1234 56 Ave SW', '#203 4567 89 Ave',
];
const STREET_WORDS = ['Dr', 'Drive', 'Rd', 'Road', 'Blvd', 'Boulevard', 'Way', 'Cres', 'Crescent', 'Crt', 'Court', 'Pl', 'Place', 'Lane', 'Trail',
  'Trl', 'Gate', 'Close', 'Hwy', 'Pkwy', 'Terrace', 'Cir', 'Circle', 'Grove', 'Heights', 'Landing', 'Gardens', 'Common', 'Point', 'Bay', 'Mews',
  'Link', 'Green', 'Row', 'Sq', 'Ave', 'Avenue', 'St', 'Street'];

test('addresses: every street word, named streets, French streets and Ave or St with no quadrant keep their numbers', () => {
  for (const address of ADDRESSES) {
    assert.equal(maskSin(address), address, address);
    assert.equal(looksLikeSin(address), false, address);
  }
  for (const word of STREET_WORDS) {
    for (const address of [
      `1203-10234 89 ${word} NW`, `#1203 10234 89 ${word}`, `1203-10234 89 ${word}.`, `1203-13688 100 ${word}, Edmonton`,
      `1501-10035 Saskatchewan ${word} NW`, `Unit 1501, 10035 Saskatchewan ${word}`, `1501-10035 Saskatchewan ${word}`,
    ]) assert.equal(maskSin(address), address, address);
  }
});

// The condition for the wider exemption: the standard SIN forms stay hidden in every address shape, for every street
// word. Only a SIN written in an address's own shape (4-5, a unit and a house number) is the accepted trade.
test('the standard SIN forms stay hidden in every address shape, for every street word', () => {
  const forms = [GROUPS.join(' '), GROUPS.join('-'), SIN_DIGITS];
  const shown: string[] = [];
  for (const word of STREET_WORDS) {
    const shapes = [
      `Unit X ${word}`, `#X ${word}`, `Suite X ${word}.`, `1501-X ${word}`, `Unit 12, X ${word}`,
      `X ${word} NW`, `Unit X ${word} SE`, `X 100 ${word} NW`, `#X ${word} NE`,
      `X Jasper ${word}`, `X Jasper ${word} NW`, `X Saskatchewan ${word},`, `1501-X Jasper ${word}`,
      `X ${word}`, `X ${word}, Surrey`, `X 100 ${word}`, `X ${word}.`, `(X ${word})`,
    ];
    for (const shape of shapes) {
      for (const form of forms) {
        const text = shape.replace('X', form);
        if (leaks(maskSin(text)) || !sinShaped(text)) shown.push(text.replace(/[0-9]/g, 'd'));
      }
    }
  }
  assert.deepEqual(shown, []);
});

test('a street word is a whole word, the address has to end, and a nine-digit address with nothing around it stays hidden', () => {
  for (const after of [' Status: ok', ' Steve', ' Still', ' Stamped', ' Average', ' Wayne', ' Drive-in', ' Bayview', ' Rows', ' Linked']) {
    assert.ok(!leaks(maskSin(`#${THREE_PARTS}${after}`)), after);
    assert.ok(!leaks(maskSin(`${THREE_PARTS}${after}`)), after);
  }
  // the end of the address: a comma, a full stop, a bracket, a new line or the end; any other word after it is not
  for (const after of [' Way back', ' Close to the box', ' Court order', ' Point is', ' Green light', ' Dr. Patel said']) {
    assert.ok(!leaks(maskSin(`${THREE_PARTS}${after}`)), after);
  }
  // nine digits in a numbered shape, with no quadrant and no unit sign: still hidden (only longer addresses go free)
  for (const word of STREET_WORDS) assert.ok(!leaks(maskSin(`${THREE_PARTS} ${word}`)), word);
  // a named street needs capitalised words: lower-case words in between are a sentence, not a street
  assert.ok(!leaks(maskSin(`${FOUR_FIVE} my old Ave`)));
  // the French words come before the name, and a comma before them does not count
  assert.ok(!leaks(maskSin(`${FOUR_FIVE}, rue Principale`)));
  assert.ok(!leaks(maskSin(`${FOUR_FIVE} Avenue NW`)), 'avenue then a quadrant is not a French street');
  // a unit number is 1 to 5 digits: six digits before a house number are not a unit (":" keeps the 3-3-3 check out)
  assert.ok(!leaks(maskSin(`${SIN_DIGITS.slice(0, 6)}:${SIN_DIGITS.slice(6)} 12 Ave NW`)));
  // more than nine digits go free only when the address ends after the street word
  for (const after of [' 100 Way back', ' 100 Close to it', ' 100 Ave is mine']) assert.ok(!leaks(maskSin(`${FOUR_FIVE}${after}`)), after);
});

test('"SIN #", "SIN:", "NAS" or "S.I.N." before the numbers is a label, checked before the quadrant or any street word', () => {
  for (const label of ['SIN #', 'SIN # ', 'SIN: ', 'SIN no. ', 'sin#', 'NAS ', 'S.I.N. ', 'Her SIN ']) {
    for (const after of [' St NW', ' Ave SW', ' Dr NW', ' Ave', ' Jasper Ave NW', ' 100 Ave,']) {
      for (const sin of [THREE_PARTS, FOUR_FIVE]) {
        const text = `${label}${sin}${after}`;
        assert.ok(!leaks(maskSin(text)), text.replace(/[0-9]/g, 'd'));
        assert.ok(looksLikeSin(text));
      }
    }
  }
  // a unit sign that is not a SIN label still works
  assert.equal(maskSin('Unit 1203, 4567 89 St NW'), 'Unit 1203, 4567 89 St NW');
  assert.equal(maskSin('Basin #1203 4567 89 St NW'), 'Basin #1203 4567 89 St NW', '"Basin #" is not "SIN #"');
});

const config: WealFlowConfig = { apiUrl: 'http://127.0.0.1:9', stateDir: mkdtempSync(join(tmpdir(), 'wf-sin-one-')), demo: true } as WealFlowConfig;
const DEMO = { WEALFLOW_MCP_DEMO: '1' };

test('Check values masks a hold reason before shortening it, so the cut never leaves part of a SIN', async () => {
  resetDemoDecisions();
  // the SIN sits across the 300-character cut, so shortening first would leave its first digits and lose the rest
  const reason = `${'Read from a blurred page. '.repeat(12).slice(0, 292)}${GROUPS.join(' ')} after that.`;
  const source: ClientSource = {
    ...DEMO_CLIENT_SOURCE,
    facts: async (kind, owner, search) => (await DEMO_CLIENT_SOURCE.facts(kind, owner, search)).map((fact) =>
      fact.fieldName === 't1.line_26000_taxable_income' && owner === DEMO_IDS.wei && fact.status === 'PENDING' ? { ...fact, holdReason: reason } : fact),
  };
  const list = await loadCheckList(config, undefined, undefined, DEMO, undefined, source);
  const row = list.rows.find((one) => one.code === '26000' && one.client === 'Wei Chen');
  assert.ok(row?.reason !== undefined);
  assert.ok(row.reason.length <= 300);
  assert.ok(!/[0-9]{3}/.test(row.reason.slice(280)), `no SIN digits left near the cut: ${row.reason.slice(280)}`);
  assert.ok(row.reason.includes('***'), 'the mask text, cut, is what is left');
});

test('Check values says so when every line left is one the chat never shows', () => {
  const list: CheckList = { rows: [], total: 2, notes: ['2 lines with a SIN or business number are checked in WealFlow only, never in the chat.'], saving: 'demo' };
  const summary = checkSummary(list);
  assert.equal(summary, 'Check values: 2 lines to check, none of them in the chat. 2 lines with a SIN or business number are checked in WealFlow only, never in the chat.');
  assert.ok(!summary.includes('approves or fixes each line there'));
  assert.ok(checkSummary({ ...list, client: 'Wei Chen' }).startsWith('Check values for Wei Chen: 2 lines to check, none of them in the chat.'));
  // with lines on the page, as before
  assert.ok(checkSummary({ ...list, rows: [{} as CheckList['rows'][number]], total: 3 }).includes('(1 of them on the page)'));
});
