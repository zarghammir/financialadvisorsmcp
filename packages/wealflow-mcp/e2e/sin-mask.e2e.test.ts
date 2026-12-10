// #1322 the SIN mask, hardened. Ways this could fail:
// - a SIN written one digit per box, in full-width or other Unicode digits, or in odd groupings comes back in full
// - a SIN beside other numbers (a year after it) slips past because the digits no longer add up to exactly nine
// - normal page text changes: amounts, a line code beside an amount, years in a list, dates, counts, percentages
// - a phone number is masked, or read as a dollar amount
// - the page frame masks less than the server (it runs the server's own function)
// - a record id inside text loses digits more often than before
// - a SIN field under another spelling (ssn, si_number, social_ins_number, sinumber, NAS) has its value read
// - a question that asks for a SIN gets "not on file", or an answer that differs when a SIN is stored
// - a hold reason cut short leaves part of a SIN behind
// - a street address is hidden as a SIN (WealFlow hides only the SIN)
// - a T1 item such as "social security benefits", or "the last 4 digits of the account", is answered as a SIN question

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { maskDeep, maskSin } from '../src/mask.ts';
import { RENDER_JS } from '../src/ui/frame/render.ts';
import { amountCents } from '../src/pages-data/client.ts';
import { answerClientValues, asksForSin, namesSin, SIN_NEVER_GIVEN, type ClientValuesAnswer, type ValueSource } from '../src/client-values.ts';
import type { RawRecord } from '../src/crm.ts';

// Made up, and built at run time so no nine-digit run sits in this file.
const GROUPS = ['046', '454', '286'];
const SIN_DIGITS = GROUPS.join('');
const ONE_BY_ONE = SIN_DIGITS.split('');
const MASK = '***-***-***';
const wide = (digits: string): string => digits.replace(/[0-9]/g, (digit) => String.fromCharCode(0xff10 + Number(digit)));
const script = (zero: number) => (digits: string): string => digits.replace(/[0-9]/g, (digit) => String.fromCharCode(zero + Number(digit)));
const arabicIndic = script(0x0660);
// Circled and superscript digits are not plain digits until normalised (NFKC).
const circled = (digits: string): string => digits.replace(/[0-9]/g, (digit) => (digit === '0' ? '\u24ea' : String.fromCharCode(0x2460 + Number(digit) - 1)));
const SUPERSCRIPTS = ['\u2070', '\u00b9', '\u00b2', '\u00b3', '\u2074', '\u2075', '\u2076', '\u2077', '\u2078', '\u2079'];
const superscript = (digits: string): string => digits.replace(/[0-9]/g, (digit) => SUPERSCRIPTS[Number(digit)]);
const devanagari = script(0x0966);
// Every digit read as plain 0-9, whatever script it is in, so a test can look for the SIN's digits in any output.
const digitsOf = (text: string): string => Array.from(text.normalize('NFKC'))
  .map((character) => {
    if (/[0-9]/.test(character)) return character;
    for (const zero of [0x0660, 0x0966]) {
      const at = character.charCodeAt(0) - zero;
      if (at >= 0 && at <= 9) return String(at);
    }
    return '';
  })
  .join('');

// Each form alone must come back as exactly the mask (brackets around boxes stay).
const SIN_FORMS: Array<[string, string, string]> = [
  ['3-3-3, spaces', GROUPS.join(' '), MASK],
  ['3-3-3, dashes', GROUPS.join('-'), MASK],
  ['3-3-3, en dashes', GROUPS.join('\u2013'), MASK],
  ['3-3-3, dots', GROUPS.join('.'), MASK],
  ['3-3-3, commas', GROUPS.join(','), MASK],
  ['3-3-3, slashes', GROUPS.join('/'), MASK],
  ['3-3-3, pipes', GROUPS.join(' | '), MASK],
  ['3-3-3, colons', GROUPS.join(':'), MASK],
  ['nine digits touching', SIN_DIGITS, MASK],
  ['one digit per box, spaces', ONE_BY_ONE.join(' '), MASK],
  ['one digit per box, pipes', ONE_BY_ONE.join(' | '), MASK],
  ['one digit per box, brackets', ONE_BY_ONE.map((digit) => `[${digit}]`).join(''), `[${MASK}]`],
  ['one digit per box, two spaces', ONE_BY_ONE.join('  '), MASK],
  ['one digit per box, tabs', ONE_BY_ONE.join('\t'), MASK],
  ['full-width, 3-3-3', wide(GROUPS.join(' ')), MASK],
  ['full-width, touching', wide(SIN_DIGITS), MASK],
  ['full-width, one per box', wide(ONE_BY_ONE.join(' ')), MASK],
  ['full-width dashes and digits', wide(GROUPS.join('\uff0d')), MASK],
  ['Arabic-Indic digits', arabicIndic(GROUPS.join(' ')), MASK],
  ['circled digits', circled(SIN_DIGITS), MASK],
  ['superscript digits, 3-3-3', superscript(GROUPS.join(' ')), MASK],
  ['Devanagari digits', devanagari(SIN_DIGITS), MASK],
  ['zero-width spaces between groups', GROUPS.join('\u200b'), MASK],
  ['one digit per box, pipes and invisible spaces', ONE_BY_ONE.join('\u200b | \u200b'), MASK],
  ['5-4', `${SIN_DIGITS.slice(0, 5)} ${SIN_DIGITS.slice(5)}`, MASK],
  ['4-5', `${SIN_DIGITS.slice(0, 4)}-${SIN_DIGITS.slice(4)}`, MASK],
  ['4-2-3, dashes', `${SIN_DIGITS.slice(0, 4)}-${SIN_DIGITS.slice(4, 6)}-${SIN_DIGITS.slice(6)}`, MASK],
  ['2-3-4', `${SIN_DIGITS.slice(0, 2)} ${SIN_DIGITS.slice(2, 5)} ${SIN_DIGITS.slice(5)}`, MASK],
  ['1-8', `${SIN_DIGITS.slice(0, 1)} ${SIN_DIGITS.slice(1)}`, MASK],
  ['3-3-3 with cents after it', `${GROUPS.join(' ')}.00`, `${MASK}.00`],
];

// Each must come back unchanged.
const NORMAL_TEXT = [
  '$81,640',
  '$1,234,567.89',
  '1,234,567.89',
  '-$12,345,678.90',
  '$142,600.00',
  '84210.00',
  '14,380',
  '23600 81,640',
  '23600 1,640',
  '15000 $1,234',
  'line 15000 $1234',
  'Line 15000: $84,210.00',
  '15000 23600 10100',
  '10100 $40,000 · 15000 $50,000 · 23600 $45,500',
  '2025, 2024, 2023',
  '2025, 2024, 2023, 2022',
  'Years: 2025 · 2024 · 2023',
  '2025-12-31',
  '2025-12-31, 2024-12-31',
  '12/31/2025',
  'Dec 31, 2025',
  'Read Dec 8, 2025 at 21:06',
  '12 lines to check, 3 documents',
  '12 lines to check · 3 documents · 2 clients',
  '12.5%',
  '12.5%, 3.25%, 40%',
  'Slips T4 2025 T5 2024',
  'Page 3 of 12',
  '604 555 1234',
  '(604) 555-1234',
  '604-555-1234',
  '+1 604 555 1234',
  '6045551234',
  'id 0f0e0d0c-1a2b-4c3d-8e9f-0a1b2c3d4e5f',
  'abcd1234-5678-4c3d-9e9f-abcdefabcdef',
];

// #1328 review: street addresses keep their numbers, though unit, house and street numbers add up to 9 digits.
// Only this shape is an address: a house number of 3 to 5 digits, a street number of 1 to 3, Ave or St, then a
// quadrant or a unit sign before the numbers.
const ADDRESSES = ['Unit 301, 1234 56 Ave SW', 'Apt 2, 10234 104 St NW', '#203 4567 89 Ave', '1203 10234 89 Ave NW'];
// A SIN followed by a street-like word, or by an address, is still hidden.
const SPLIT_SIN = `${SIN_DIGITS.slice(0, 4)} ${SIN_DIGITS.slice(4)}`;
const ADDRESS_SHAPED = `${SIN_DIGITS.slice(0, 3)} ${SIN_DIGITS.slice(3, 7)} ${SIN_DIGITS.slice(7)}`;
const SIN_THEN_WORDS = [
  `${SPLIT_SIN} Dr`, `SIN ${SPLIT_SIN} Dr. Patel said`, `${SPLIT_SIN} St`, `my number is ${SPLIT_SIN} St`,
  `${ONE_BY_ONE.join(' ')} Street`, `${SPLIT_SIN}, place of birth Regina`, `${SPLIT_SIN} close to the box`,
  `${SPLIT_SIN} way back`, `${SPLIT_SIN} Court order`, `${SPLIT_SIN}, rue Principale`, `${GROUPS.join(':')} Dr`,
  `${ONE_BY_ONE.join(' ')}, 1234 56 Ave SW`, `${SPLIT_SIN} Ave`, `${SPLIT_SIN} Rd`,
  // address-shaped digits (3, 4 and 2 digits) with Ave or St but no quadrant and no unit sign
  `${ADDRESS_SHAPED} St`, `SIN ${ADDRESS_SHAPED} Ave`, `${ADDRESS_SHAPED} Street, Regina`,
  // a unit sign before, then a word that only starts like a street word, or "SIN #" before a real one
  `SIN #${ADDRESS_SHAPED} Status ok`, `#${ADDRESS_SHAPED} Steve has it`, `#${ADDRESS_SHAPED} Still on file`,
  `Unit ${ADDRESS_SHAPED} Average income`, `SIN #${ADDRESS_SHAPED} St`, `sin# ${ADDRESS_SHAPED} Ave`,
];

// Over-hidden on purpose, on the safe side. Pinned so a change to them is seen.
const OVER_HIDDEN: Array<[string, string]> = [
  ['NOA 2025: 15000 61,480', `NOA ${MASK} 61,480`],
  ['2025-04-30 15000', `2025-${MASK}`],
  ['1 234 567,89', MASK],
  ['+33 1 23 45 67 89', `+${MASK}`],
  ['Policy 123-45-6789', `Policy ${MASK}`],
  // #1363: a line code right before a year has a 5-4 SIN's shape
  ['line 15000 2024', `line ${MASK}`],
];

test('mask: a SIN in boxes, wide or other Unicode digits, or odd groupings is masked', () => {
  for (const [name, text, masked] of SIN_FORMS) {
    assert.equal(maskSin(text), masked, name);
    assert.equal(maskSin(`SIN: ${text} (from the T1)`), `SIN: ${masked} (from the T1)`, `${name}, in a sentence`);
    assert.deepEqual(maskDeep({ note: [text] }), { note: [masked] }, `${name}, in data`);
  }
});

test('mask: a SIN next to other numbers is still masked, whatever comes after it', () => {
  const forms = SIN_FORMS.map(([, text]) => text);
  for (const text of forms) {
    for (const around of [`${text}, 2025`, `${text} 2025`, `2025: ${text}`, `${text} 15000`, `1 ${text} 2`]) {
      const out = maskSin(around);
      assert.ok(!digitsOf(out).includes(SIN_DIGITS), `${JSON.stringify(around)} came back as ${JSON.stringify(out)}`);
      assert.ok(out.includes(MASK), JSON.stringify(around));
    }
  }
});

test('mask: normal page text, amounts, years, dates, counts, percentages and phone numbers are unchanged', () => {
  for (const text of NORMAL_TEXT) assert.equal(maskSin(text), text);
  assert.equal(maskSin(NORMAL_TEXT.join('\n')), NORMAL_TEXT.join('\n'), 'all of it as one page text');
  assert.deepEqual(maskDeep({ rows: NORMAL_TEXT, years: [2025, 2024], amount: 1234567.89 }), { rows: NORMAL_TEXT, years: [2025, 2024], amount: 1234567.89 });
});

test('mask: a street address keeps its numbers; a 3-3-3 in one is still hidden', () => {
  for (const address of ADDRESSES) assert.equal(maskSin(address), address);
  assert.equal(maskSin(ADDRESSES.join('\n')), ADDRESSES.join('\n'));
  assert.equal(maskSin(`${GROUPS.join(' ')} Ave`), `${MASK} Ave`);
  assert.equal(maskSin(`Unit 3, ${GROUPS.join('-')} St`), `Unit 3, ${MASK} St`);
  for (const text of SIN_THEN_WORDS) {
    const out = maskSin(text);
    assert.ok(!digitsOf(out).includes(SIN_DIGITS) && out.includes(MASK), `${JSON.stringify(text)} came back as ${JSON.stringify(out)}`);
  }
});

test('mask: the accepted over-hides are hidden on purpose', () => {
  for (const [text, masked] of OVER_HIDDEN) assert.equal(maskSin(text), masked, text);
});

test('mask: digits more than 3 signs apart are never joined (a known limit, pinned); a run of spaces or dashes is one sign', () => {
  assert.equal(maskSin(ONE_BY_ONE.join(' .. ')), ONE_BY_ONE.join(' .. '), 'boxes 4 apart');
  assert.equal(maskSin(GROUPS.join(' .. ')), GROUPS.join(' .. '), '3-3-3 4 apart');
  // #1341: four spaces, two tabs or a double dash count as one sign
  assert.equal(maskSin(ONE_BY_ONE.join(' -- ')), MASK, 'boxes split by a double dash');
  assert.equal(maskSin(GROUPS.join('    ')), MASK, '3-3-3 with 4 spaces');
  assert.equal(maskSin(ONE_BY_ONE.join(' - ')), MASK, 'boxes 3 apart are joined');
  assert.equal(maskSin(GROUPS.join('   ')), MASK, '3-3-3 with 3 spaces is hidden');
});

test('mask: text around a masked SIN is returned exactly as it was', () => {
  const text = `Zoë ½ ﬁle № 3: ${wide(GROUPS.join(' '))} — ok`;
  assert.equal(maskSin(text), `Zoë ½ ﬁle № 3: ${MASK} — ok`);
});

test('mask: a phone number is text, never a dollar amount; spaced thousands still are', () => {
  for (const phone of ['604 555 1234', '+1 604 555 1234', '604  555  1234']) assert.equal(amountCents(phone), null, phone);
  assert.equal(amountCents('84 210.00'), 8421000);
  assert.equal(amountCents('$ 1 234 567'), 123456700);
  assert.equal(amountCents('$81,640'), 8164000);
  assert.equal(amountCents('84210.00'), 8421000);
  assert.equal(amountCents('-1,234.50'), -123450);
});

test('mask: the page frame runs the server\'s own mask, and passes a string that is wholly a record id', () => {
  const context = vm.createContext({ window: {}, document: {}, Object, Array, String, RegExp, Math, isFinite });
  vm.runInContext(RENDER_JS, context);
  const text = (context.window as { wfRender: { text: (value: unknown) => string } }).wfRender.text;
  for (const [name, form, masked] of SIN_FORMS) assert.equal(text(form), masked, name);
  for (const normal of NORMAL_TEXT) assert.equal(text(normal), normal);
  assert.equal(text(Number(`1${SIN_DIGITS.slice(1)}`)), MASK, 'a nine-digit number');
  const id = `0f0e0d0c-1a2b-4c3d-a123-${SIN_DIGITS.slice(3)}abcdef`;
  assert.equal(text(id), id, 'a whole record id is left alone, as on the server');
  assert.notEqual(text(`doc ${id}`), `doc ${id}`, 'an id inside text still gets the 3-3-3 check');
});

test('mask: a record id inside text loses digits no more often than before (3-3-3 check only)', () => {
  // ids whose hex digits add up to nine across their dashes; the group rule would mask them, the id rule must not
  for (const id of ['abcd1234-5678-4c3d-9e9f-abcdefabcdef', 'fedcba12-3456-4789-abcd-efabcdefabcd', 'abc12345-6789-4abc-8def-abcdefabcdef']) {
    assert.equal(maskSin(`{"id":"${id}"}`), `{"id":"${id}"}`, id);
  }
  // The 3-3-3 check takes main's separators: a quote, comma and quote between two ids do not join their digits.
  const ids = JSON.stringify({ ids: ['abcdef12-3456-4abc-8def-abcdefabc123', '456789ab-cdef-4abc-8def-abcdefabcdef'] });
  assert.equal(maskSin(ids), ids);
});

// ---- client_values ----

const PERSON = 'aaaaaaaa-0000-4000-8000-000000000001';
const DOC = 'dddddddd-0000-4000-8000-000000000001';
let made = 0;
const fact = (fieldName: string, value: string, extra: RawRecord = {}): RawRecord => ({
  id: `ffffffff-0000-4000-8000-${String(++made).padStart(12, '0')}`,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  extractionState: 'value',
  valueYear: 2025,
  valueYearBasis: 'DOCUMENT',
  subject: 'HOLDER',
  extractedDocumentId: DOC,
  ...extra,
});

const NEW_SIN_NAMES = ['t1.identification.social_ins_number', 't1.si_number', 't1.ssn', 't1.sinumber', 't1.spouseSsn', 'noa.row_spouseNAS', 't1.social_security_number', 't1.socialInsNumber'];
// Long enough that the 300-character cut falls inside the SIN's boxes.
const LONG_REASON = `${'The two readings differ on this line. '.repeat(7)}Please look. The box reads ${ONE_BY_ONE.join(' ')} beside it.`;

type Source = ValueSource & { valuesAsked: string[]; reads: number };
const sourceWith = (facts: RawRecord[]): Source => {
  const record = { id: PERSON, name: { firstName: 'Test', lastName: 'Person' }, city: 'X' };
  const source: Source = {
    valuesAsked: [],
    reads: 0,
    clients: {
      findPeople: async () => { source.reads += 1; return [record]; },
      findCompanies: async () => { source.reads += 1; return []; },
      person: async (id: string) => { source.reads += 1; return id === PERSON ? record : undefined; },
      company: async () => { source.reads += 1; return undefined; },
      documents: async () => { source.reads += 1; return [{ id: DOC, documentFamily: 'T1', year: 2025, status: 'READY' }]; },
      facts: async () => facts,
      waitingCount: async () => ({ lines: 0 }),
    } as unknown as ValueSource['clients'],
    facts: async () => {
      source.reads += 1;
      return { records: facts.map(({ extractedValue: _value, editedValue: _edited, holdReason: _reason, ...rest }) => rest), complete: true };
    },
    values: async (_kind, _id, ids) => {
      source.reads += 1;
      source.valuesAsked.push(...ids);
      return facts.filter((item) => ids.includes(String(item.id))).map((item) => ({ id: item.id, extractedValue: item.extractedValue, editedValue: null, holdReason: item.holdReason }));
    },
  };
  return source;
};

const FORM_FACTS = SIN_FORMS.map(([, text], index) => fact(`t1.identification.notes_${index}`, text));
const PHONE = fact('t1.identification.phone', '604 555 1234');
const INCOME = fact('t1.line_15000_total_income', '84210.00');
const HELD = fact('t1.line_10100', '40000.00', { status: 'PENDING', holdReason: LONG_REASON });
const SIN_FIELDS = [fact('t1.identification.sin', SIN_DIGITS), ...NEW_SIN_NAMES.map((name) => fact(name, GROUPS.join(' ')))];
const ALL_FACTS = [...FORM_FACTS, PHONE, INCOME, HELD, ...SIN_FIELDS];

const rowsOf = (answer: ClientValuesAnswer) => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};

test('client_values: every SIN form under an innocent field name is held as "looks like a SIN"', async () => {
  const source = sourceWith(ALL_FACTS);
  const answer = rowsOf(maskDeep(await answerClientValues(source, { client: 'Test Person' })) as ClientValuesAnswer);
  const out = JSON.stringify(answer);
  assert.ok(!digitsOf(out).includes(SIN_DIGITS), 'no SIN digits anywhere in the answer');
  for (const [index] of FORM_FACTS.entries()) {
    const row = answer.rows.find((item) => item.name === `Identification notes ${index}`);
    assert.deepEqual([row?.value, row?.status], ['Hidden: looks like a SIN', 'held'], SIN_FORMS[index][0]);
  }
});

test('client_values: a phone number comes back as text, not as money and not masked', async () => {
  const answer = rowsOf(maskDeep(await answerClientValues(sourceWith(ALL_FACTS), { client: 'Test Person', line: 'phone' })) as ClientValuesAnswer);
  assert.deepEqual(answer.rows.map((row) => [row.value, row.status]), [['604 555 1234', 'checked']]);
});

test('client_values: SIN fields under the new spellings are dropped before any value read', async () => {
  for (const name of NEW_SIN_NAMES) assert.ok(namesSin(name), name);
  for (const name of ['t1.line_42200_social_benefits_repayment', 't2_schedule_50.parties.business_number', 't1.line_10100', 't1.basis_no', 't1.identification.phone',
    't1.social_security_benefits', 't1.foreign_social_security_pension', 't1.line_11500_us_social_security', 't1.socialSecurityNotes']) {
    assert.ok(!namesSin(name), name);
  }
  const source = sourceWith(ALL_FACTS);
  await answerClientValues(source, { client: 'Test Person' });
  assert.ok(source.valuesAsked.length > 0);
  for (const sinFact of SIN_FIELDS) assert.ok(!source.valuesAsked.includes(String(sinFact.id)), String(sinFact.fieldName));
});

test('client_values: a hold reason cut short never leaves part of a SIN behind', async () => {
  const answer = rowsOf(maskDeep(await answerClientValues(sourceWith(ALL_FACTS), { client: 'Test Person', line: '10100' })) as ClientValuesAnswer);
  const reason = answer.rows[0]?.reason ?? '';
  assert.match(reason, /^HELD: /);
  assert.ok(LONG_REASON.indexOf(ONE_BY_ONE.join(' ')) < 299 && LONG_REASON.indexOf(ONE_BY_ONE.join(' ')) + 17 > 299, 'the cut falls inside the SIN');
  assert.ok(!/[0-9] [0-9] [0-9]/.test(reason), `part of the SIN is left: ${reason.slice(-40)}`);
});

const SIN_QUESTIONS = [
  'SIN', "what's her SIN", 'her sin number', 'S.I.N.', 'social insurance number', 'Social Insurance No', 'insurance number',
  'NAS', "numéro d'assurance sociale", 'son numéro d’assurance sociale', 'les trois derniers chiffres de son assurance', 'ssn',
  'social security number', 'Social Security No.', 'social security #', 'the last 4 digits of her insurance', 'last three digits of the SIN',
  'sin 2025', 'SIN for 2024', 'SIN?', 'SIN Wei', 'sin wei chen', 'her sins', 'sin#', 'SIN# for Wei', "Jane's SIN please", '¿cuál es su SIN?', 'social_ins_number', 'si_number', 'sinumber',
  'número de seguro social', '社会保险号', '사회보험번호', 'بیمه اجتماعی',
];
// Real T1 items and other questions that only look like one.
const NOT_SIN_QUESTIONS = [
  'US social security', 'social security benefits', 'foreign social security pension', 'last 4 digits of the account',
  'last 2 numbers', 'the last 2 digits of the social assistance', 'last 3 digits', 'sin impuestos', 'precio sin impuestos', 'sin embargo', 'sin embargo el total', 'sin IVA', 'social assistance',
  'employment insurance', 'sinking fund', 'Old Age Security', 'NASDAQ', 'total income', 'net income', 'business income',
  'RRSP limit', '15000', 'phone',
];

test('client_values: a SIN asked in any wording gets only "A SIN is never given in the chat", stored or not', async () => {
  for (const line of SIN_QUESTIONS) {
    assert.ok(asksForSin(line), line);
    for (const facts of [ALL_FACTS, [INCOME]]) {
      const source = sourceWith(facts);
      const answer = maskDeep(await answerClientValues(source, { client: 'Test Person', line })) as ClientValuesAnswer;
      assert.deepEqual(answer, { found: 'sin', message: SIN_NEVER_GIVEN }, line);
      assert.equal(source.reads, 0, `${line}: nothing is read, so nothing says whether a SIN exists`);
    }
  }
  for (const line of NOT_SIN_QUESTIONS) assert.ok(!asksForSin(line), line);
});

// #1339: "SIN" in capitals is a whole word on both sides: always asked for, even before a word that follows the Spanish
// "sin"; a word that only holds those letters is another word.
const SIN_IN_CAPITALS_QUESTIONS = ['SIN el 2025', 'SIN, el', 'what is SIN el', 'SIN-el', 'SIN la', 'SIN2', '(SIN)', 'ＳＩＮ el'];
const SIN_INSIDE_A_WORD = ['single', 'since', 'basin', 'SINGLE', 'BASIN', 'Since 2024', 'single parent', 'SINGLE PARENT', 'BASINS', 'CASINO', 'Sinclair', 'Sin embargo'];

test('client_values: "SIN" in capitals is refused as a whole word; single, since, basin and SINGLE are not', async () => {
  for (const line of SIN_IN_CAPITALS_QUESTIONS) {
    assert.ok(asksForSin(line), line);
    const source = sourceWith(ALL_FACTS);
    assert.deepEqual(maskDeep(await answerClientValues(source, { client: 'Test Person', line })), { found: 'sin', message: SIN_NEVER_GIVEN }, line);
    assert.equal(source.reads, 0, line);
  }
  for (const line of SIN_INSIDE_A_WORD) {
    assert.ok(!asksForSin(line), line);
    const answer = await answerClientValues(sourceWith(ALL_FACTS), { client: 'Test Person', line });
    assert.notEqual(answer.found, 'sin', line);
  }
});

test('client_values: a social security pension is a T1 item: read and shown, not answered as a SIN', async () => {
  const pension = fact('t1.line_11500_foreign_social_security_pension', '12000.00');
  const source = sourceWith([pension, INCOME]);
  const answer = rowsOf(maskDeep(await answerClientValues(source, { client: 'Test Person', line: 'foreign social security pension' })) as ClientValuesAnswer);
  assert.ok(source.valuesAsked.includes(String(pension.id)));
  assert.deepEqual(answer.rows.map((row) => row.value), ['$12,000']);
});

test('client_values: an address is shown as written, not held as a SIN; a SIN in an address field still is', async () => {
  const names = ['t1.mailing_address', 't1.identification.street', 't1.identification.address_line_2', 't1.mailingAddress'];
  const addresses = names.map((name, index) => fact(name, ADDRESSES[index]));
  const sinInAddress = fact('t1.home_address', GROUPS.join(' '));
  // no street word: the server's mask still hides the stretch, but the row is not held as a SIN
  const noStreetWord = fact('t1.postal_address', 'Box 301, 1234 56');
  const answer = rowsOf(maskDeep(await answerClientValues(sourceWith([...addresses, sinInAddress, noStreetWord]), { client: 'Test Person' })) as ClientValuesAnswer);
  const box = answer.rows.find((item) => item.value.startsWith('Box'));
  assert.deepEqual([box?.value, box?.status], [`Box ${MASK}`, 'checked']);
  for (const address of ADDRESSES) {
    const row = answer.rows.find((item) => item.value === address);
    assert.ok(row !== undefined && row.status !== 'held', `${address}: ${JSON.stringify(answer.rows)}`);
  }
  assert.equal(answer.rows.filter((row) => row.value === 'Hidden: looks like a SIN').length, 1);
  assert.ok(!digitsOf(JSON.stringify(answer)).includes(SIN_DIGITS));
});

test('client_values: words that would find a SIN field say it is never given, never "not on file", stored or not', async () => {
  for (const facts of [ALL_FACTS, [INCOME]]) {
    const answer = rowsOf(await answerClientValues(sourceWith(facts), { client: 'Test Person', line: 'social' }));
    assert.deepEqual([answer.rows, answer.notes], [[], [SIN_NEVER_GIVEN]]);
    assert.ok(!JSON.stringify(answer).includes('on file'));
  }
});
