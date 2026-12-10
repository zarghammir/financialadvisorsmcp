// #1357 client_values follow-ups from the #1356 review. Ways this could fail:
// - plain digit groups read as line codes said back when no line has them ("123" said back as line 12300), or a
//   question of such numbers only answered "not on file" instead of "did not understand"
// - a client named Rental asking "Rental rental income" loses both words and lists every income row
// - "US income" drops "US" with no word about it
// - "T1" for a person carries the SIN note; "T1" for a company gives no rows; "notice" for a company or
//   "reassessment" says "not on file"
// - "revenu de location" not read as the rental income; "crédit TPS" not finding the GST/HST credit the T1 reader stores
// - a common English word one letter from a line's word ("neat", "taxi", "duel") taken as a typo of it

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A_NUMBER,
  answerClientValues,
  DEMO_VALUE_SOURCE,
  NO_COMPANY_NOTICE,
  REASSESSMENT_READ,
  SIN_NEVER_GIVEN,
  T1_FOR_COMPANY,
  type ClientValuesAnswer,
  type ValueSource,
} from '../src/client-values.ts';
import type { RawRecord } from '../src/crm.ts';
import KINDS_FILE from '../../twenty-apps/wealflow-documents/src/extract/codes/t1-page-kinds.json' with { type: 'json' };

const NOW = new Date('2026-12-09T12:00:00Z');
const NOT_UNDERSTOOD = 'I did not understand ';
const SAYS_NOT_ON_FILE = /is on file for this client|has been read yet/;

const clientAnswer = (answer: ClientValuesAnswer) => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};
const demo = async (client: string, line: string, year?: string) =>
  clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client, line, ...(year === undefined ? {} : { year }) }, 20000, NOW));
const brief = (answer: ReturnType<typeof clientAnswer>): string[] =>
  answer.rows.map((row) => `${row.document} ${row.line ?? '-'} ${row.name}: ${row.value}`);
// What the advisor's words can come back in: the notes, the line said back and the rows.
const saidBack = (answer: ReturnType<typeof clientAnswer>): string => JSON.stringify({ notes: answer.notes, asked: answer.asked, rows: answer.rows });

// ---- one made-up person, in memory ----

// Record ids built at run time, so no long digit run sits in this file.
const idOf = (head: string, count: number): string => `${head}-0000-4000-8000-${String(count).padStart(12, '0')}`;
const PERSON = idOf('aaaaaaaa', 57);
const NOTICE = idOf('dddddddd', 57);
const OLDER_NOTICE = idOf('dddddddd', 56);
let made = 0;
const fact = (fieldName: string, value: string, document = NOTICE, year = 2025): RawRecord => ({
  id: idOf('ffffffff', ++made),
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  extractionState: 'value',
  valueYear: year,
  valueYearBasis: 'DOCUMENT',
  subject: 'HOLDER',
  extractedDocumentId: document,
});
const sourceWith = (facts: RawRecord[], name = { firstName: 'Test', lastName: 'Person' }, documents: RawRecord[] = [{ id: NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' }]): ValueSource => {
  const record = { id: PERSON, name, city: 'X' };
  return {
    clients: {
      findPeople: async () => [record],
      findCompanies: async () => [],
      person: async (id: string) => (id === PERSON ? record : undefined),
      company: async () => undefined,
      documents: async () => documents,
      facts: async () => facts,
      waitingCount: async () => ({ lines: 0 }),
    } as unknown as ValueSource['clients'],
    facts: async () => ({ records: facts.map(({ extractedValue: _value, editedValue: _edited, holdReason: _reason, ...rest }) => rest), complete: true }),
    values: async (_kind, _id, ids) => facts.filter((item) => ids.includes(String(item.id))).map((item) => ({ id: item.id, extractedValue: item.extractedValue, editedValue: null, holdReason: null })),
  };
};
const memory = async (source: ValueSource, line: string, client = 'Test Person') => clientAnswer(await answerClientValues(source, { client, line }, 20000, NOW));

// ---- 1. bare digits read as line codes ----

// Digit groups built at run time: lines 12300 and 77700 are not in the CRA's T1 line book, nor 12345; 45600 is.
const NO_LINE = String(100 + 23);
const NO_LINE_TOO = String(7 * 111);
const NO_FIVE = String(12000 + 345);
const NO_FIVE_TOO = String(8 * 11111);
const IS_LINE = String(400 + 56);

test('#1357: a number no line has is never said back; only numbers is "did not understand", without the digits', async () => {
  for (const [client, line] of [['Wei Chen', `${NO_LINE} ${NO_LINE_TOO}`], ['Wei Chen', NO_FIVE], ['Wei Chen', `${NO_FIVE} and ${NO_LINE}`], ['Chen Holdings', NO_FIVE], ['Chen Holdings', `${NO_LINE} ${NO_LINE_TOO}`]] as const) {
    const answer = await demo(client, line);
    assert.deepEqual(answer.rows, [], line);
    assert.ok(answer.notes[0].startsWith(`${NOT_UNDERSTOOD}the number${line.includes(' ') ? 's' : ''} asked: no line has ${line.includes(' ') ? 'those codes' : 'that code'}.`), `${line}: ${answer.notes.join(' | ')}`);
    for (const digits of [NO_LINE, NO_LINE_TOO, NO_FIVE]) assert.ok(!saidBack(answer).includes(digits), `${client} ${line}: ${saidBack(answer)}`);
    assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note) || /T1 line code|was read as line/.test(note)), answer.notes.join(' | '));
  }
});

test('#1357: a real line among the numbers is named by its code and name; the other number is left out, unsaid', async () => {
  const answer = await demo('Wei Chen', `${NO_LINE} ${IS_LINE}`);
  assert.ok(answer.notes.includes(`"${A_NUMBER} ${IS_LINE}" was read as line 45600 (Part XII.2 tax credit); a three-digit number is the old number of its line; a number that is no line code was left out.`), answer.notes.join(' | '));
  assert.equal(answer.asked.line, `${A_NUMBER} ${IS_LINE}`);
  assert.ok(!saidBack(answer).includes(NO_LINE), saidBack(answer));
  // with words beside them, the numbers are not said back either
  const words = await demo('Wei Chen', `net income ${NO_LINE_TOO} ${NO_FIVE_TOO}`);
  assert.ok(words.notes[0].startsWith(`${NOT_UNDERSTOOD}"net income ${A_NUMBER} ${A_NUMBER}" (a number).`), words.notes.join(' | '));
  assert.ok(![NO_LINE_TOO, NO_FIVE_TOO].some((digits) => saidBack(words).includes(digits)), saidBack(words));
  // real lines, a T1 line asked for a company and a year still come back as typed
  // round 3: two five-digit lines the read used are said back as typed, as the note names them anyway
  const both = await demo('Wei Chen', '15000 26000');
  assert.ok(both.notes.includes('"15000 26000" was read as line 15000 (Total income) and line 26000 (Taxable income).'), both.notes.join(' | '));
  assert.equal(both.asked.line, '15000 26000');
  assert.equal((await demo('Wei Chen', '150 and 26000')).asked.line, '150 and 26000');
  assert.ok((await demo('Wei Chen', '150 and net income')).notes.some((note) => note.startsWith('"150 and net income" was read as line 15000')));
  assert.ok((await demo('Chen Holdings', '15000')).notes[0].startsWith('15000 is a T1 line code'));
  assert.equal((await demo('Wei Chen', 'net income 2025')).asked.line, 'net income 2025');
  // a code this client has stored is a line, though the line book does not have it
  const storedSource = sourceWith([fact(`t1.line_${NO_FIVE}_other`, '12.00'), fact('t1.line_15000_total_income', '100.00')]);
  const stored = await memory(storedSource, NO_FIVE);
  assert.deepEqual(stored.rows.map((row) => row.value), ['$12']);
  assert.equal(stored.asked.line, NO_FIVE);
  const storedTwo = await memory(storedSource, `${NO_FIVE} 15000`);
  assert.deepEqual(storedTwo.rows.map((row) => row.value), ['$12', '$100']);
  assert.ok(storedTwo.notes.includes(`"${NO_FIVE} 15000" was read as line ${NO_FIVE} (Line ${NO_FIVE}) and line 15000 (Total income).`), storedTwo.notes.join(' | '));
  assert.equal(storedTwo.asked.line, `${NO_FIVE} 15000`);
});

// ---- 2. a client name that repeats a line word ----

test('#1357: a client named Rental asking "Rental rental income" gets the rental income: one Rental is the name', async () => {
  const rental = sourceWith([fact('noa.net_income', '500.00'), fact('t1.line_15000_total_income', '900.00'), fact('t1.line_12600_net_rental_income', '80.00')], { firstName: 'Rental', lastName: 'Kim' });
  for (const line of ['Rental rental income', 'Rental Kim rental income', 'rental income for Rental', 'rental income']) {
    assert.deepEqual(brief(await memory(rental, line, 'Rental Kim')), ['NOA 2025 12600 Net rental income (loss): $80'], line);
  }
  // a name said twice that is no line's word is the name both times
  const lee = sourceWith([fact('noa.net_income', '500.00')], { firstName: 'Lee', lastName: 'Lee' });
  assert.deepEqual(brief(await memory(lee, 'Lee Lee net income', 'Lee Lee')), ['NOA 2025 23600 Net income: $500']);
});

// ---- 3. "US income" ----

test('#1357: "US" with a line is never dropped silently: a note names it, with no digit', async () => {
  for (const [line, word] of [['US income', 'US'], ['U.S. income', 'U.S.'], ['us income', 'us'], ['USA net income', 'USA'], ['american income', 'american']] as const) {
    const answer = await demo('Wei Chen', line, '2025');
    const note = answer.notes.find((one) => one.startsWith(`"${word}" was not used: no stored value says which country it came from`));
    assert.ok(note !== undefined, `${line}: ${answer.notes.join(' | ')}`);
    assert.ok(!/[0-9]/.test(note), note);
    assert.ok(answer.rows.length > 0, line);
  }
  // "us" the pronoun is not a country
  const pronoun = await demo('Wei Chen', 'get us the net income');
  assert.deepEqual(brief(pronoun), ['NOA 2025 23600 Net income: $81,640']);
  assert.ok(!pronoun.notes.some((note) => note.includes('was not used')), pronoun.notes.join(' | '));
  // nor is a word of the client's own name
  const named = await memory(sourceWith([fact('noa.net_income', '500.00')], { firstName: 'Usa', lastName: 'Kim' }), 'USA net income', 'Usa Kim');
  assert.deepEqual(brief(named), ['NOA 2025 23600 Net income: $500']);
  assert.ok(!named.notes.some((note) => note.includes('was not used')), named.notes.join(' | '));
});

// ---- 4. document-name asks ----

test('#1357: "T1" for a person has no SIN note; the SIN note stays for words that find the SIN field', async () => {
  for (const line of ['T1', 'T1 return', 'notice', 'reassessment']) {
    const answer = await demo('Wei Chen', line, '2025');
    assert.ok(answer.rows.length > 0, line);
    assert.ok(!answer.notes.includes(SIN_NEVER_GIVEN), `${line}: ${answer.notes.join(' | ')}`);
  }
  for (const line of ['social', 'insurance', 'T1 identification']) assert.ok((await demo('Wei Chen', line)).notes.includes(SIN_NEVER_GIVEN), line);
});

test('#1357: "T1" for a company lists its T2 and says T1 is for people; "notice" says notices are read for people only', async () => {
  for (const line of ['T1', 'T1 return', 'personal tax return']) {
    const answer = await demo('Chen Holdings', line, '2025');
    const rows = brief(answer);
    assert.ok(rows.length > 1 && rows.every((row) => row.startsWith('T2 2025 ')), `${line}: ${rows.join(' | ')}`);
    assert.ok(answer.notes.includes(T1_FOR_COMPANY), answer.notes.join(' | '));
    assert.ok(!answer.notes.includes(SIN_NEVER_GIVEN), answer.notes.join(' | '));
  }
  for (const line of ['notice', 'notice of assessment', 'NOA', 'reassessment']) {
    const answer = await demo('Chen Holdings', line, '2025');
    assert.deepEqual(answer.rows, [], line);
    assert.equal(answer.notes[0], NO_COMPANY_NOTICE, line);
    assert.equal(NO_COMPANY_NOTICE, 'WealFlow reads notices of assessment for people only, so none is on file for this company. Ask for its T2 instead.');
    assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note) || note.startsWith(NOT_UNDERSTOOD)), `${line}: ${answer.notes.join(' | ')}`);
  }
});

test('#1357: "reassessment" is read as the latest notice on file, and says so', async () => {
  const two = sourceWith(
    [fact('noa.net_income', '500.00'), fact('noa.net_income', '400.00', OLDER_NOTICE, 2024)],
    undefined,
    [{ id: NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' }, { id: OLDER_NOTICE, documentFamily: 'NOA', year: 2024, status: 'READY' }],
  );
  for (const line of ['reassessment', 'notice of reassessment', 'the reassessment please']) {
    const answer = await memory(two, line);
    assert.deepEqual(brief(answer), ['NOA 2025 23600 Net income: $500'], line);
    assert.ok(answer.notes.some((note) => note.startsWith(`${REASSESSMENT_READ} (NOA 2025): WealFlow does not mark which notice is a reassessment`)), answer.notes.join(' | '));
    assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note)), answer.notes.join(' | '));
  }
  // "notice" still lists every notice
  assert.deepEqual(brief(await memory(two, 'notice')), ['NOA 2025 23600 Net income: $500', 'NOA 2024 23600 Net income: $400']);
  // a year asked: that year's notice
  assert.deepEqual(brief(clientAnswer(await answerClientValues(two, { client: 'Test Person', line: 'reassessment', year: '2024' }, 20000, NOW))), ['NOA 2024 23600 Net income: $400']);
});

// ---- 5. French ----

// The field the T1 reader stores the GST/HST credit under: t1.<page kind>.<row key> (extract/t1-pages.ts), from its
// settings file, so this test follows the reader if the name changes. The demo family stores no GST/HST credit.
const KINDS = KINDS_FILE.kinds as ReadonlyArray<{ kind: string; rows: ReadonlyArray<{ key: string }> }>;
const benefits = KINDS.find((kind) => kind.kind === 'benefits');
const GST_FIELD = `t1.benefits.${benefits?.rows.find((row) => row.key === 'gst_hst_credit')?.key ?? 'missing'}`;

test('#1357: "revenu de location" is the rental income; "crédit TPS" finds the GST/HST credit the T1 reader stores', async () => {
  const rental = sourceWith([fact('t1.line_12600_net_rental_income', '80.00'), fact('t1.line_15000_total_income', '100.00')]);
  for (const line of ['revenu de location', 'revenus de location', 'revenu locatif', 'revenus locatifs', 'Revenu de location 2025']) {
    assert.deepEqual(brief(await memory(rental, line)), ['NOA 2025 12600 Net rental income (loss): $80'], line);
  }
  assert.equal(GST_FIELD, 't1.benefits.gst_hst_credit');
  const credit = sourceWith([fact(GST_FIELD, '519.00'), fact('t1.line_15000_total_income', '100.00')]);
  for (const line of ['crédit TPS', 'credit TPS', 'crédit de TPS', 'crédit TPS/TVH']) {
    assert.deepEqual((await memory(credit, line)).rows.map((row) => row.value), ['$519'], line);
  }
});

// ---- 6. common words are never typos ----

test('#1357: a common English word one letter from a line\'s word is never taken as a typo of it', async () => {
  for (const line of ['neat income', 'nest income', 'newt income', 'wager', 'taxi', 'balance duel', 'tax plaid', 'balance owning']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.rows, [], line);
    assert.ok(!answer.notes.some((note) => note.includes('taking "')), `${line}: ${answer.notes.join(' | ')}`);
    assert.ok(answer.notes[0].startsWith(NOT_UNDERSTOOD), `${line}: ${answer.notes.join(' | ')}`);
  }
  // real typos still are
  assert.ok((await demo('Wei Chen', 'nett income')).notes.some((note) => note.includes('taking "nett" as "net"')));
  assert.ok((await demo('Wei Chen', 'owng')).notes.some((note) => note.includes('taking "owng" as "owing"')));
});
