// #1341 a SIN written with an unusual space, an encoded space, a letter between its groups, or glued onto other digits.
// Ways this could fail:
// - a no-break, narrow, thin or ideographic space, a Hangul or Braille blank, a tab or four spaces between the groups
//   is not read as a gap, so the SIN is saved and shown
// - "&nbsp;", "&#160;", "%20", "%2D", "%C2%A0" or " " written out between the groups brings its own letters and
//   digits, so the groups never join
// - one letter between the groups ("ddd x ddd x ddd" shape) passes the Edit page as an address
// - a SIN glued onto a year shows in full, or client_values reads it as money and the mask leaves its last digits
// - a SIN starting with 0, spaced wide, is read as an amount and shows 8 of its 9 digits
// - any of these slips past Edit save, Check values Fix, or one reader (list_clients, find_client, show_client, the
//   client page, the Edit page, client_values, maskDeep, the page frame)
// - the wider rules hide a phone number, a postal code, an amount, a date or an address

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskDeep, maskSin, sinShaped } from '../src/mask.ts';
import { RENDER_JS } from '../src/ui/frame/render.ts';
import { answerClientValues, type ClientValuesAnswer, type ValueSource } from '../src/client-values.ts';
import { looksLikeSin, plainDigits, saveCheckDecisions, SIN_EDIT_REFUSED } from '../src/pages-data/check.ts';
import { detailProblem, EDIT_FIELDS, loadEditForm, saveClientEdits, SIN_FIELD_REASON, SIN_PHONE_REASON } from '../src/pages-data/edit.ts';
import { amountCents } from '../src/pages-data/client.ts';
import { handlePageToolCall, PAGE_TOKEN_KEY } from '../src/pages.ts';
import { handleToolCall, type ServerContext } from '../src/tools.ts';
import { createDemoCrmClient } from '../src/demo/crm.ts';
import { recordDemoDetail, resetDemoEdits, type DetailKey } from '../src/demo/edits.ts';
import { resetDemoDecisions } from '../src/ui/demo/check.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { CLIENT_PAGE, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { EDIT_LOAD_TOOL, EDIT_OPEN_TOOL, EDIT_PAGE } from '../src/ui/pages/edit.ts';
import type { EditForm } from '../src/pages-data/edit.ts';
import type { WealFlowConfig } from '../src/config.ts';
import type { RawRecord } from '../src/crm.ts';

// Made up, starting with 0 like the sweep's wide-spaced one, and built at run time so no nine-digit run sits in this file.
const GROUPS = ['046', '454', '286'];
const SIN_DIGITS = GROUPS.join('');
const YEAR_GLUED = `2025${SIN_DIGITS}`;
const digitsOf = (text: string): string => Array.from(text).map((one) => one.normalize('NFKC')).join('').replace(/[^0-9]/g, '');
// Any part of the SIN a reader could put back together: its 9 digits, 8 of them (a leading 0 dropped by an amount), or
// the last 6 or first 6 next to each other.
const leaks = (text: string): boolean => {
  const digits = digitsOf(text);
  return [SIN_DIGITS, SIN_DIGITS.slice(1), SIN_DIGITS.slice(3), SIN_DIGITS.slice(0, 6)].some((part) => digits.includes(part));
};
const joined = (separator: string): string => GROUPS.join(separator);
// #1352: a time stamp the way toISOString prints it (hours, minutes, seconds and milliseconds add up to 9 digits), and
// one with an offset, which gets no pass and stays masked (#1353 review).
const ISO_MS = '2025-12-09T14:30:15.123Z';
const ISO_OFFSET = '2025-12-09T14:30:15.123+05:30';
// Only 3-3-3 shapes and runs of 11 digits or more are checked in an address field (by design, so house numbers stay).
const threeGroups = (name: string): boolean => !name.startsWith('4-5') && !name.startsWith('one run');

// Every spelling: the ones in #1341, and every other separator we could think of.
const SPELLINGS: Array<[string, string]> = [
  // one letter between the groups
  ['a letter between the groups', joined(' x ')],
  ['a letter glued between the groups', joined('x')],
  ['a capital letter between the groups', joined(' X ')],
  ['a letter and dashes', joined('-x-')],
  ['a non-Latin letter between the groups', joined(' х ')],
  // Unicode spaces
  ['a no-break space', joined(' ')],
  ['a narrow no-break space', joined(' ')],
  ['a thin space', joined(' ')],
  ['a figure space', joined(' ')],
  ['an em space', joined(' ')],
  ['an ideographic space', joined('　')],
  ['a Hangul filler', joined('ㅤ')],
  ['a Braille blank', joined('⠀')],
  ['a line separator', joined(' ')],
  // the same spaces and dashes in a 4-5 grouping, where a letter or a lone sign would not join the parts (in the chat
  // and on save; an address field takes three groups of 3 only, as "1203-10234" is a unit and a house number)
  ['4-5 split by a Hangul filler', `${SIN_DIGITS.slice(0, 4)}\u3164${SIN_DIGITS.slice(4)}`],
  ['4-5 split by two two-em dashes', `${SIN_DIGITS.slice(0, 4)} \u2e3a\u2e3a ${SIN_DIGITS.slice(4)}`],
  // wide gaps
  ['four spaces, a SIN starting with 0', joined('    ')],
  ['eight spaces', joined('        ')],
  ['two tabs', joined('\t\t')],
  ['a tab and spaces', joined(' \t  ')],
  ['new lines', joined('\n\n')],
  ['no-break spaces and spaces', joined('     ')],
  // dashes
  ['a double hyphen', joined(' -- ')],
  ['two em dashes', joined('——')],
  ['a two-em dash', joined('⸺')],
  ['a wave dash', joined('〜')],
  ['a small hyphen-minus', joined('﹣')],
  ['a non-breaking hyphen', joined('‑')],
  ['a minus sign and spaces', joined(' − ')],
  // other marks
  ['a middle dot', joined('·')],
  ['a bullet', joined(' • ')],
  ['a multiplication sign', joined(' × ')],
  ['colons', joined(':')],
  ['stars', joined('*')],
  // HTML entities written out
  ['&nbsp;', joined('&nbsp;')],
  ['&nbsp without a semicolon', joined('&nbsp')],
  ['&NBSP; in capitals', joined('&NBSP;')],
  ['&amp;nbsp;', joined('&amp;nbsp;')],
  ['&#160;', joined('&#160;')],
  ['&#xA0;', joined('&#xA0;')],
  ['&#32;', joined('&#32;')],
  ['&#x2D;', joined('&#x2D;')],
  ['&ndash;', joined('&ndash;')],
  ['&thinsp;', joined('&thinsp;')],
  // %-encoding
  ['%20', joined('%20')],
  ['%2D', joined('%2D')],
  ['%2d', joined('%2d')],
  ['%09', joined('%09')],
  ['%C2%A0', joined('%C2%A0')],
  ['%A0 on its own', joined('%A0')],
  ['%2520', joined('%2520')],
  ['%E2%80%93', joined('%E2%80%93')],
  // escapes written out
  ['\\u00a0', joined('\\u00a0')],
  ['\\x20', joined('\\x20')],
  ['\\u{2009}', joined('\\u{2009}')],
  ['\\n', joined('\\n')],
  // mixed
  ['%20 then a letter', `${GROUPS[0]}%20${GROUPS[1]} x ${GROUPS[2]}`],
  ['&nbsp; then a tab', `${GROUPS[0]}&nbsp;${GROUPS[1]}\t${GROUPS[2]}`],
  ['a no-break space then a dash', `${GROUPS[0]} ${GROUPS[1]}-${GROUPS[2]}`],
  ['a thin space then %2D', `${GROUPS[0]} ${GROUPS[1]}%2D${GROUPS[2]}`],
  ['an ideographic space then a letter', `${GROUPS[0]}　${GROUPS[1]}y${GROUPS[2]}`],
  // glued onto other digits
  ['glued onto a year', YEAR_GLUED],
  ['a year glued after', `${SIN_DIGITS}2025`],
  ['two digits glued before', `98${SIN_DIGITS}`],
  ['glued onto a year, in a sentence', `Her SIN ${YEAR_GLUED} is on file`],
  ['glued onto a year, then cents', `${YEAR_GLUED}.00`],
  ['glued onto a year, with a dollar sign', `$${YEAR_GLUED}`],
  // #1350 review: "%", "&#", "\x" or "\u" right before digits must not take the SIN's own digits as a character code
  ['"%" between the groups', joined('%')],
  ['4-5 split by "%"', `${SIN_DIGITS.slice(0, 4)}%${SIN_DIGITS.slice(4)}`],
  ['one run after "Rate 5%"', `Rate 5%${SIN_DIGITS}`],
  ['one run after "5%25"', `5%25${SIN_DIGITS}`],
  ['one run after "&#"', `R&#${SIN_DIGITS}`],
  ['one run after "&#x"', `R&#x${SIN_DIGITS}`],
  ['one run after a backslash and x', `\\x${SIN_DIGITS}`],
  ['one run after a backslash and u', `C:\\u${SIN_DIGITS}`],
  ['"&#" between the groups', joined('&#')],
  ['a backslash and x between the groups', joined('\\x')],
  ['one run in a file name after "_%"', `T1_2024_%${SIN_DIGITS}.pdf`],
  ['one run in a Windows path after a backslash and x', `C:\\clients\\x${SIN_DIGITS}\\t1.pdf`],
  // #1350 review: digits glued onto the first or last group of a spaced SIN
  ['a year glued before spaced groups', `2025${joined(' ')}`],
  ['two digits glued before groups with two spaces', `20${joined('  ')}`],
  ['two digits glued after dashed groups', `${joined('-')}25`],
  ['a year glued after dotted groups', `${joined('.')}2025`],
  // #1350 re-review: a short number within 3 signs of those glued groups must not stop the rule
  ['with a short number: "T1 " and a year glued before spaced groups', `T1 2025${joined(' ')}`],
  ['with a short number: "T1 " and a year glued before dashed groups', `T1 2025${joined('-')}`],
  ['with a short number: "p. 2 " and a year glued before spaced groups', `p. 2 2025${joined(' ')}`],
  ['with a short number: "Line 1 " and a year glued before spaced groups', `Line 1 2025${joined(' ')}`],
  ['with a short number: a year, a space, then a year glued before spaced groups', `2024 2025${joined(' ')}`],
  ['with a short number: a year glued after spaced groups, then " 1"', `${joined(' ')}2025 1`],
  ['with a short number: a year glued after spaced groups, then another year', `${joined(' ')}2025 2024`],
  // #1352: a full ISO time stamp keeps its digits, but a SIN glued to it or placed right beside it does not
  ['next to a time stamp: one run glued after the Z', `${ISO_MS}${SIN_DIGITS}`],
  ['next to a time stamp: spaced groups after the Z', `${ISO_MS} ${joined(' ')}`],
  ['next to a time stamp: dashed groups right after the offset', `${ISO_OFFSET}-${joined('-')}`],
  ['next to a time stamp: spaced groups before the date', `${joined(' ')} ${ISO_MS}`],
  ['next to a time stamp: one run as the fraction', `2025-12-09T10:20:30.${SIN_DIGITS}Z`],
];

// Kept exactly as written: none of these is a SIN.
const NORMAL: string[] = [
  ['604', '555', '0199'].join(''), '604-555-0199', '604 555 0199', '(604) 555-0199', '604-555-0199 ext 12', '604-555-0199 x 12',
  '604 555 0199 x12', '+1 604 555 0199', `1${['604', '555', '0199'].join('')}`, '1-800-555-0199', '+44 20 7946 0958',
  'V5H 2A1', 'T5K 2J1', 'H3Z 2Y7', '$123,456.78', '$81,640', '-$12,345,678.90', '84210.00', '1,234,567.89',
  '2025-12-09', '12/31/2025', 'Dec 9, 2025', '2025 2024 2023', '12.5%', '50% off', '100%', 'AT&T', 'R&D 2025', 'Q&A',
  'Smith &amp; Co', 'Line 15000 &mdash; $84,210', 'see %20 below', '1203-10234 89 Ave NW', '#1203 10234 89 Ave NW',
  '1501-10035 Jasper Ave NW', 'Unit 1501, 10035 Saskatchewan Dr NW', '#203 4567 89 Dr NW', '1203 4567 3 St SE',
  '1203-4567 89 Ave NW', 'Unit 12, 345 Main St', '48 Cedar Lane, V5H 2A1', 'Slips T4 2025 T5 2024', '12 x 34 x 56',
  'Page 3 of 12', 'R&constructor;', '604 555 0199, 604 555 0123', '604 555 0199\n604-555-0123', '604 555 0199 604 555 0123', '604-555-0199 604-555-0123 2025',
  // #1350 review: international numbers written the E.164 way, and 12 or 14 digit time stamps
  ['+44', '7911', '123456'].join(''), ['+86', '138', '0013', '8000'].join(''), `+86 ${['138', '0013', '8000'].join('')}`,
  ['+91', '98765', '43210'].join(''), ['+852', '9123', '4567'].join(''), ['+98', '912', '345', '6789'].join(''),
  ['+63', '917', '123', '4567'].join(''), ['2025', '1209', '1430'].join(''), `stamp ${['2025', '1209', '143015'].join('')}`, 'id 0f0e0d0c-1a2b-4c3d-8e9f-123a456b789c', 'id 0f0e0d0c-1a2b-4c3d-8e9f-0a1b2c3d4e5f', `id abcd1234-5678-4c3d-9e9f-${'0123'.repeat(3)}`,
  // #1352: toISOString stamps (and Z stamps that never held 9 digits): milliseconds, none, micros, a leap day, in text
  ISO_MS, '2025-12-09T23:59:59.999Z', '2000-02-29T00:00:00.000Z', '2025-12-09T14:30:15.123456Z', '2025-12-09T14:30:15Z', '2025-12-09T14:30:15.1Z',
  '2024-02-29T14:30:15.123Z', `Saved via chat at ${ISO_MS}.`, `"at":"${ISO_MS}","was":"Chen"`, `scan_${ISO_MS}.pdf`, `${ISO_MS} to 2025-12-10T09:05:00.000Z`,
];

test('#1341: every spelling is a SIN to the one check, in any field, and the mask hides all of it', () => {
  for (const [name, text] of SPELLINGS) {
    assert.ok(sinShaped(text), `${name}: sinShaped`);
    if (threeGroups(name)) assert.ok(sinShaped(text, { addressField: true }), `${name}: sinShaped in an address field`);
    assert.ok(looksLikeSin(text), `${name}: Check values and Edit`);
    for (const masked of threeGroups(name) ? [maskSin(text), maskSin(text, true)] : [maskSin(text)]) {
      assert.ok(!leaks(masked), `${name}: ${JSON.stringify(masked.replace(/[0-9]/g, 'd'))}`);
    }
    // on its own, nothing of it is left but the mask text and what sits around it
    if (!name.includes('sentence') && !name.includes('cents') && !name.includes('dollar') && !name.startsWith('one run') && !name.startsWith('with a short number')
      && !name.startsWith('next to a time stamp')) {
      assert.equal(maskSin(text), '***-***-***', name);
    }
    assert.ok(!leaks(maskSin(`Notes: ${text} (from the T1)`)), `${name}, in a sentence`);
    assert.ok(!leaks(JSON.stringify(maskDeep({ note: [text], [text]: 1 }))), `${name}, in data and in a key`);
  }
});

test('#1341: a SIN glued onto a year leaves as the mask text whole, never part of it; a number keeps the nine-digit check', () => {
  assert.equal(maskSin(YEAR_GLUED), '***-***-***');
  assert.equal(maskSin(`${YEAR_GLUED}.00`), '***-***-***.00');
  // #1350 review: a number keeps the nine-digit check only, so a time stamp in milliseconds stays a number
  assert.equal(maskDeep(Number(`5${SIN_DIGITS.slice(1)}`)), '***-***-***');
  assert.equal(maskDeep(Number(YEAR_GLUED)), Number(YEAR_GLUED));
  assert.equal(maskDeep(BigInt(YEAR_GLUED)), BigInt(YEAR_GLUED));
  const epochMs = Number(['1765', '2880', '00000'].join(''));
  assert.deepEqual(maskDeep({ at: epochMs }), { at: epochMs });
  // 11 digits and more, whatever they are; 10 is a phone number and stays
  for (const extra of ['1', '12', '123', '1234', '12345', '123456']) {
    const text = `${extra.slice(0, -1)}${SIN_DIGITS}${extra.slice(-1)}`;
    assert.equal(maskSin(text), text.length >= 11 ? '***-***-***' : text, text.replace(/[0-9]/g, 'd'));
  }
});

test('#1341: phone numbers, postal codes, amounts, dates, addresses and text with & or % are left alone and saved', () => {
  for (const text of NORMAL) {
    assert.equal(maskSin(text), text, text);
    assert.equal(sinShaped(text), false, text);
    assert.equal(sinShaped(text, { addressField: true }), false, text);
    assert.equal(looksLikeSin(text), false, text);
  }
  // shown as written; typed as a value fix it would be stored as one 12-digit amount, so that is refused (amountCents)
  assert.equal(maskSin('2025, 2024, 2023'), '2025, 2024, 2023');
  assert.deepEqual(maskDeep({ amount: 123456.78, year: 2025, phone: Number(['604', '555', '0199'].join('')) }),
    { amount: 123456.78, year: 2025, phone: Number(['604', '555', '0199'].join('')) });
  // a phone number is still text, never dollars; spaced thousands are still an amount
  assert.equal(amountCents('604 555 0199'), null);
  assert.equal(amountCents('84 210.00'), 8421000);
});

test('#1352: a time stamp from toISOString reads back unchanged at any time of day, as text, a key and in the page frame; with an offset it stays masked', () => {
  const context0 = vm.createContext({ window: {}, document: {}, Object, Array, String, RegExp, Math, isFinite });
  vm.runInContext(RENDER_JS, context0);
  const frameText = (context0.window as { wfRender: { text: (value: unknown) => string } }).wfRender.text;
  // about every 7 minutes and 13.457 seconds through 2024 (a leap year) and on into 2025, so every hour, minute and
  // second and many milliseconds come up
  let changed = 0;
  let offsetShown = 0;
  for (let ms = Date.UTC(2024, 0, 1); ms < Date.UTC(2025, 1, 1); ms += 433457) {
    const at = new Date(ms).toISOString();
    if (JSON.stringify(maskDeep({ at, [at]: [at] })) !== JSON.stringify({ at, [at]: [at] })) changed += 1;
    if (sinShaped(at) || looksLikeSin(at) || frameText(at) !== at) changed += 1;
    // the same moment with an offset is not the app's shape: its time part stays masked
    for (const offset of [`${at.slice(0, -1)}-07:00`, `${at.slice(0, -1)}+05:30`]) {
      if (maskSin(offset) === offset || !looksLikeSin(offset) || frameText(offset) === offset) offsetShown += 1;
    }
  }
  assert.equal(changed, 0);
  assert.equal(offsetShown, 0);
});

// #1352: a made-up SIN whose first six digits read as a time of day, so only the stamp's shape decides
const TIME = ['13', '57', '24', '680'];
const TIME_DIGITS = TIME.join('');
const AS_TIME = `${TIME[0]}:${TIME[1]}:${TIME[2]}.${TIME[3]}`;
const showsTime = (text: string): boolean => {
  const digits = digitsOf(text);
  return [TIME_DIGITS, TIME_DIGITS.slice(3), TIME_DIGITS.slice(0, 6)].some((part) => digits.includes(part));
};
const NOT_A_STAMP: Array<[string, string]> = [
  ['a time alone', AS_TIME],
  ['a time and Z, no date', `${AS_TIME}Z`],
  ['a date and T, no Z or offset', `2025-12-09T${AS_TIME}`],
  ['a space for the T', `2025-12-09 ${AS_TIME}Z`],
  ['a small t and z', `2025-12-09t${AS_TIME}z`],
  ['a small z', `2025-12-09T${AS_TIME}z`],
  ['hour 24', `2025-12-09T24:${TIME[1]}:${TIME[2]}.${TIME[3]}Z`],
  ['an offset east', `2025-12-09T${AS_TIME}+05:30`],
  ['an offset west', `2025-12-09T${AS_TIME}-08:00`],
  ['minutes, seconds and a fraction of 5 digits', `2025-12-09T10:${TIME[0]}:${TIME[1]}.${TIME[2]}${TIME[3]}Z`],
  ['a day the month does not have', `2025-02-30T${AS_TIME}Z`],
  ['29 February outside a leap year', `2023-02-29T${AS_TIME}Z`],
  ['29 February 1900, not a leap year', `1900-02-29T${AS_TIME}Z`],
  ['month 13', `2025-13-09T${AS_TIME}Z`],
  ['a year before 1900', `1825-12-09T${AS_TIME}Z`],
  ['a letter glued before the date', `x2025-12-09T${AS_TIME}Z`],
  ['a digit glued before the date', `12025-12-09T${AS_TIME}Z`],
  ['a digit glued after the Z', `2025-12-09T${AS_TIME}Z7`],
  ['a digit glued after the offset', `2025-12-09T${AS_TIME}+05:307`],
  ['an offset of 15 hours', `2025-12-09T${AS_TIME}+15:00`],
  ['seconds and a fraction of 7 digits', `2025-12-09T10:20:${TIME[0]}.${TIME.slice(1).join('')}Z`],
  ['a fraction of 9 digits', `2025-12-09T10:20:30.${TIME_DIGITS}Z`],
];

test('#1352: a SIN written like a time is hidden whenever it is not the full ISO stamp shape, and refused on save', () => {
  for (const [name, text] of NOT_A_STAMP) {
    assert.ok(sinShaped(text), `${name}: sinShaped`);
    assert.ok(looksLikeSin(text), `${name}: Check values and Edit`);
    assert.ok(!showsTime(maskSin(text)), `${name}: ${JSON.stringify(maskSin(text).replace(/[0-9]/g, 'd'))}`);
    assert.ok(!showsTime(JSON.stringify(maskDeep({ at: text, [text]: 1 }))), `${name}, in data and in a key`);
  }
  // the known gap, kept narrow: such a SIN needs a real date, T, a time of day, 3 fraction digits and Z
  assert.equal(maskSin(`2025-12-09T${AS_TIME}Z`), `2025-12-09T${AS_TIME}Z`);
});

test('#1352: digits beside a stamp that make 9 with its own are hidden, the stamp\'s digits they take in too', () => {
  // an offset stamp gets no pass: the offset's last two digits and 7 more are hidden, and so is its time
  const tail = TIME_DIGITS.slice(2);
  const text = `${ISO_OFFSET} ${tail}`;
  assert.ok(maskSin(text).startsWith('2025-12-09T***-***-***'));
  assert.ok(!digitsOf(maskSin(text)).includes(tail), JSON.stringify(maskSin(text).replace(/[0-9]/g, 'd')));
  assert.ok(sinShaped(text));
  // a digit before the date that joins it takes away the stamp's pass, so the 8 digits of the time never show beside it
  // (#1353 review: a SIN's first digit before the date, the other 8 as the time)
  const glued = `${TIME_DIGITS[0]}.2025-12-09T${TIME[0]}:${TIME[1]}:${TIME[2]}.${TIME[3].slice(0, 2)}0Z`;
  assert.ok(!showsTime(maskSin(glued)), JSON.stringify(maskSin(glued).replace(/[0-9]/g, 'd')));
  assert.equal(maskSin(`1 ${ISO_MS}`), '***-***-***T***-***-***Z');
  // #1357: the same from the right: two 3-digit numbers right after the Z make a 3-3-3 with the fraction, so that
  // stamp gets no pass either and its time is hidden too, never left beside the hidden numbers
  for (const after of [' 456 789', ' 456-789', ' 456 789 more']) {
    const text = `2025-12-09T${AS_TIME}Z${after}`;
    assert.ok(!showsTime(maskSin(text)), JSON.stringify(maskSin(text).replace(/[0-9]/g, 'd')));
    assert.ok(!digitsOf(maskSin(text)).includes('456'), after);
  }
  assert.equal(maskSin(`${ISO_MS} 456 789`), '2025-12-09T***-***-***');
});

const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-sin-spellings-'));
const context = (): ServerContext => {
  const config = { apiUrl: 'http://127.0.0.1:9', stateDir: STATE_DIR, demo: true } as unknown as WealFlowConfig;
  return { config, stateDir: STATE_DIR, crm: createDemoCrmClient(), checkProvider: async () => ({}) as never, isStateDirWritable: () => true };
};
const DEMO = { WEALFLOW_MCP_DEMO: '1' };
const WEI = { kind: 'person' as const, id: DEMO_IDS.wei };
const HOLDINGS = { kind: 'company' as const, id: DEMO_IDS.holdings };
const fresh = (): void => {
  resetDemoEdits();
  resetDemoDecisions();
};
const withDemo = async <T>(work: () => Promise<T>): Promise<T> => {
  const saved = process.env.WEALFLOW_MCP_DEMO;
  process.env.WEALFLOW_MCP_DEMO = '1';
  try {
    return await work();
  } finally {
    if (saved === undefined) delete process.env.WEALFLOW_MCP_DEMO;
    else process.env.WEALFLOW_MCP_DEMO = saved;
  }
};

test('#1341: Edit save refuses every spelling in every field and in a value fix; Check values Fix refuses it too', async () => {
  fresh();
  try {
    const config = context().config;
    for (const scope of [WEI, HOLDINGS]) {
      const form = await loadEditForm(config, scope, {}, DEMO);
      assert.ok(form);
      const fact = form.values[0];
      for (const [name, text] of SPELLINGS) {
        for (const field of EDIT_FIELDS[scope.kind]) {
          // #1345: in the phone field, nine digits (an extension at the end not counted) also say what a phone needs
          const own = plainDigits(text.replace(/\s*(?:ext\.?|x)\s*\d{1,6}\s*$/i, '')).replace(/\D/g, '');
          const reason = field.kind === 'phone' && own.length === 9 ? SIN_PHONE_REASON : SIN_FIELD_REASON;
          assert.equal(detailProblem(field, text), reason, `${scope.kind} ${field.key}: ${name}`);
        }
        for (const key of ['address', 'city'] as const) {
          const was = form.details.find((item) => item.key === key)?.value ?? '';
          const answer = await saveClientEdits(config, scope, { details: [{ key, was, value: text }], values: [] }, DEMO);
          assert.equal(answer.saved, false, `${key}: ${name}`);
          assert.deepEqual(answer.problems, [{ field: key, reason: SIN_FIELD_REASON }], `${key}: ${name}`);
        }
        const fix = await saveClientEdits(config, scope, { details: [], values: [{ factId: fact.factId, was: fact.was, value: text }] }, DEMO);
        assert.equal(fix.message, SIN_EDIT_REFUSED, `value fix: ${name}`);
        const check = await saveCheckDecisions(config, [{ factId: fact.factId, action: 'edit', value: text }], DEMO);
        assert.deepEqual(check, { saved: false, message: SIN_EDIT_REFUSED, decided: [] }, `Check values Fix: ${name}`);
      }
      assert.deepEqual(await loadEditForm(config, scope, {}, DEMO), form, 'nothing changed');
    }
  } finally {
    fresh();
  }
});

const STAMP = { by: 'Test', at: '2025-12-09T00:00:00.000Z', was: '' };
const textOf = (result: { content: Array<{ text?: string }>; structuredContent?: unknown }): string =>
  JSON.stringify([result.content.map((part) => part.text ?? ''), result.structuredContent ?? null]);

test('#1341: a spelling already on file is hidden by every reader: list_clients, find_client, show_client, the Edit page, the frame', async () => {
  const context0 = vm.createContext({ window: {}, document: {}, Object, Array, String, RegExp, Math, isFinite });
  vm.runInContext(RENDER_JS, context0);
  const frameText = (context0.window as { wfRender: { text: (value: unknown) => string } }).wfRender.text;
  for (const [name, text] of SPELLINGS) {
    fresh();
    try {
      // as if it got in some other way (the CRM, an import): the readers must hide it whatever the save check did
      for (const key of ['city', 'address'] as DetailKey[]) recordDemoDetail(DEMO_IDS.wei, key, text, STAMP);
      for (const key of ['city', 'address'] as DetailKey[]) recordDemoDetail(DEMO_IDS.holdings, key, text, STAMP);
      await withDemo(async () => {
        const ctx = context();
        const listed = await handleToolCall('list_clients', {}, ctx);
        assert.ok(!leaks(textOf(listed)), `list_clients: ${name}`);
        for (const query of ['Wei', 'Holdings']) {
          const found = await handleToolCall('find_client', { query }, ctx);
          assert.ok(!leaks(textOf(found)), `find_client ${query}: ${name}`);
        }
        for (const client of ['Wei Chen', 'Chen Holdings Ltd']) {
          const shown = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client }, ctx);
          assert.ok(!leaks(textOf(shown)), `show_client and the client page ${client}: ${name}`);
          const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client }, ctx);
          assert.ok(!leaks(textOf(opened)), `the Edit page opener ${client}: ${name}`);
        }
        for (const scope of [WEI, HOLDINGS]) {
          const form = await loadEditForm(ctx.config, scope, {}, DEMO);
          for (const key of ['city', 'address']) {
            const detail = form?.details.find((item) => item.key === key);
            assert.equal(detail?.hidden, true, `the Edit page ${scope.kind} ${key}: ${name}`);
          }
        }
      });
      assert.ok(!leaks(frameText(text)), `the page frame: ${name}`);
    } finally {
      fresh();
    }
  }
});

const PERSON = 'aaaaaaaa-0000-4000-8000-aaaaaaaaaa01';
const DOC = 'dddddddd-0000-4000-8000-dddddddddd01';
let made = 0;
const fact = (fieldName: string, value: string): RawRecord => ({
  id: `ffffffff-0000-4000-8000-${String(++made).padStart(12, '0')}`, fieldName, extractedValue: value, editedValue: null, status: 'APPROVED',
  holdReason: null, extractionState: 'value', valueYear: 2025, valueYearBasis: 'DOCUMENT', subject: 'HOLDER', extractedDocumentId: DOC,
});
const sourceWith = (facts: RawRecord[]): ValueSource => {
  const record = { id: PERSON, name: { firstName: 'Test', lastName: 'Person' }, city: 'X' };
  return {
    clients: {
      findPeople: async () => [record], findCompanies: async () => [], person: async (id: string) => (id === PERSON ? record : undefined),
      company: async () => undefined, documents: async () => [{ id: DOC, documentFamily: 'T1', year: 2025, status: 'READY' }],
      facts: async () => facts, waitingCount: async () => ({ lines: 0 }),
    } as unknown as ValueSource['clients'],
    facts: async () => ({ records: facts.map(({ extractedValue: _value, editedValue: _edited, holdReason: _reason, ...rest }) => rest), complete: true }),
    values: async (_kind, _id, ids) => facts.filter((item) => ids.includes(String(item.id)))
      .map((item) => ({ id: item.id, extractedValue: item.extractedValue, editedValue: null, holdReason: item.holdReason })),
  };
};

test('#1341: client_values holds every spelling as "looks like a SIN", in a notes field and in an address field; never as money', async () => {
  // a few at a time, so every row fits in one answer
  for (let first = 0; first < SPELLINGS.length; first += 10) {
    const some = SPELLINGS.slice(first, first + 10);
    const notes = some.map(([, text], index) => fact(`t1.identification.note_${index}`, text));
    const addresses = some.map(([name, text], index) => fact(`t1.home_address_${index}`, threeGroups(name) ? text : 'Unit 1'));
    const phone = fact('t1.identification.phone', '604 555 0199');
    const income = fact('t1.line_15000_total_income', '84210.00');
    const answer = maskDeep(await answerClientValues(sourceWith([...notes, ...addresses, phone, income]), { client: 'Test Person' })) as ClientValuesAnswer;
    assert.equal(answer.found, 'client');
    if (answer.found !== 'client') return;
    assert.ok(!leaks(JSON.stringify(answer)), 'no part of the SIN anywhere in the answer');
    const rows: ReadonlyArray<{ name: string; value: string; status: string }> = answer.rows;
    for (const [index, [name]] of some.entries()) {
      for (const label of threeGroups(name) ? [`Identification note ${index}`, `Home address ${index}`] : [`Identification note ${index}`]) {
        const row = rows.find((item) => item.name === label);
        assert.deepEqual([row?.value, row?.status], ['Hidden: looks like a SIN', 'held'], `${label}: ${name}`);
      }
    }
    const shown = Object.fromEntries(answer.rows.map((row) => [row.name, row.value]));
    assert.equal(shown['Identification phone'], '604 555 0199');
    assert.equal(shown['Total income'], '$84,210');
  }
});

test('#1352: the demo Edit save stamp reads back whole through the Edit page, time and milliseconds included', async () => {
  fresh();
  try {
    await withDemo(async () => {
      const ctx = context();
      const opened = await handlePageToolCall([EDIT_PAGE], EDIT_OPEN_TOOL, { client: 'Wei Chen' }, ctx);
      const pageToken = String(opened._meta?.[PAGE_TOKEN_KEY]);
      const form = await loadEditForm(ctx.config, WEI, {}, DEMO);
      assert.ok(form);
      const was = form.details.find((item) => item.key === 'city')?.value ?? '';
      const fact = form.values[0];
      const now = new Date(Date.UTC(2025, 11, 9, 14, 30, 15, 123));
      const answer = await saveClientEdits(ctx.config, WEI, { details: [{ key: 'city', was, value: 'Kelowna' }], values: [{ factId: fact.factId, was: fact.was, value: '$61,000' }] }, DEMO, undefined, now);
      assert.deepEqual([answer.saved, answer.count], [true, 2]);
      const loaded = await handlePageToolCall([EDIT_PAGE], EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, pageToken }, ctx);
      const shown = loaded.structuredContent as unknown as EditForm;
      assert.equal(shown.details.find((item) => item.key === 'city')?.stamp?.at, ISO_MS);
      assert.equal(shown.values.find((item) => item.factId === fact.factId)?.stamp?.at, ISO_MS);
    });
  } finally {
    fresh();
  }
});
