// #1365 chat sweep 3: client values asks that came back wrong or unclear. Ways this could fail:
// - a document named with the line ("the NOA's taxable income", "T1 taxable income") gives every document's rows, so a
//   T1 value still to check reads as checked beside the notice's
// - words it did not understand ("what did he make", "sch 1 sch 2 sch 3") say "not on file"; "is ... checked" or an
//   amount inside the question stops the line from being read
// - "tax paid" for a person says nothing is on file while the total payable is; for a company it reads as tax paid
// - a file name is said to be "not read yet"; "box 14" is said back as "box [a number]"
// - "nil", "blank lines", "N/A" and "empty lines" list every value or say "not on file" instead of the blank lines
// - "next year", "FY2025" and two years are an error; "vs last year" drops a year
// - (NV30) "line 150" before a SIN written with dots: the mask hides the 150 too (kept on purpose) and the reply
//   does not say why every value is listed
// No real client data: the made-up demo family (Chen) and made-up records in memory. No SIN in this file: test
// values are built at run time.

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AMOUNT_LEFT_OUT,
  answerClientValues,
  BUSINESS_NUMBER_NEVER_GIVEN,
  COMPANY_TAX_PAID,
  compareLastNote,
  compareOneNote,
  DEMO_VALUE_SOURCE,
  FILE_NAME_NOTE,
  NEXT_YEAR_LIMIT,
  nextYearNote,
  namedYearsLeftOutNote,
  noYearAskedNote,
  onlyNamedInNote,
  onlyNamedNote,
  SIN_HID_LINE,
  SIN_LEFT_OUT,
  SIN_NEVER_GIVEN,
  STATE_IN_QUESTION,
  type ClientValuesAnswer,
  type ValueSource,
} from '../src/client-values.ts';
import type { RawRecord } from '../src/crm.ts';
import { maskSin, SIN_MASK_TEXT } from '../src/mask.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const NOT_UNDERSTOOD = 'I did not understand ';
const SAYS_NOT_ON_FILE = /is on file for this client|has been read yet/;

const clientAnswer = (answer: ClientValuesAnswer) => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};
type Answer = ReturnType<typeof clientAnswer>;
const ask = async (source: ValueSource, client: string, line?: string, year?: string): Promise<Answer> =>
  clientAnswer(await answerClientValues(source, { client, ...(line === undefined ? {} : { line }), ...(year === undefined ? {} : { year }) }, 20000, NOW));
const demo = (client: string, line?: string, year?: string): Promise<Answer> => ask(DEMO_VALUE_SOURCE, client, line, year);
const brief = (answer: Answer): string[] => answer.rows.map((row) => `${row.document} ${row.line ?? '-'} ${row.name}: ${row.value} ${row.status}`);
const said = (answer: Answer): string => answer.notes.join(' | ');
const saysNotOnFile = (answer: Answer): boolean => answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note));

// ---- one made-up person, in memory ----

const idOf = (head: string, count: number): string => `${head}-0000-4000-8000-${String(count).padStart(12, '0')}`;
const PERSON = idOf('aaaaaaaa', 65);
const T1_2025 = idOf('dddddddd', 65);
const T1_2024 = idOf('dddddddd', 64);
const DOCUMENTS: RawRecord[] = [
  { id: T1_2025, documentFamily: 'T1', year: 2025, status: 'READY' },
  { id: T1_2024, documentFamily: 'T1', year: 2024, status: 'READY' },
];
const BLANK_SENTENCE = 'This tax line is blank on the uploaded form.';
let made = 0;
const fact = (fieldName: string, value: string, document = T1_2025, more: Partial<RawRecord> = {}): RawRecord => ({
  id: idOf('ffffffff', ++made),
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  extractionState: 'value',
  valueYear: document === T1_2024 ? 2024 : 2025,
  valueYearBasis: 'DOCUMENT',
  subject: 'HOLDER',
  extractedDocumentId: document,
  ...more,
});
const blankFact = (fieldName: string, document = T1_2025): RawRecord =>
  fact(fieldName, '', document, { status: 'PENDING', extractionState: 'blank', holdReason: BLANK_SENTENCE });
const sourceWith = (facts: RawRecord[]): ValueSource => {
  const record = { id: PERSON, name: { firstName: 'Test', lastName: 'Person' }, city: 'X' };
  return {
    clients: {
      findPeople: async () => [record],
      findCompanies: async () => [],
      person: async (id: string) => (id === PERSON ? record : undefined),
      company: async () => undefined,
      documents: async () => DOCUMENTS,
      facts: async () => facts,
      waitingCount: async () => ({ lines: 0 }),
    } as unknown as ValueSource['clients'],
    facts: async () => ({ records: facts.map(({ extractedValue: _value, editedValue: _edited, holdReason: _reason, ...rest }) => rest), complete: true }),
    values: async (_kind, _id, ids) => facts.filter((item) => ids.includes(String(item.id)))
      .map((item) => ({ id: item.id, extractedValue: item.extractedValue, editedValue: null, holdReason: item.holdReason })),
  };
};

// ---- 1. a named document narrows the answer ----

test('#1365: a document named with the line gives only that document\'s rows', async () => {
  const noa = await demo('Wei Chen', 'what does the NOA say for wei\'s taxable income');
  assert.deepEqual(brief(noa), ['NOA 2025 26000 Taxable income: $79,640 checked'], said(noa));
  assert.ok(noa.notes.includes(onlyNamedNote('NOA')), said(noa));
  // the T1's value still to check is never given beside the notice's checked one
  const t1 = await demo('Wei Chen', 'T1 taxable income wei 2025');
  assert.deepEqual(brief(t1), ['T1 2025 26000 Taxable income: $79,640 unsure'], said(t1));
  assert.ok(t1.notes.includes(onlyNamedNote('T1')), said(t1));
  // no document named: every document's rows, as before
  assert.equal((await demo('Wei Chen', 'taxable income')).rows.length, 3);
});

test('#1365: a named document without the line says so, then gives the others; one still being read is never "has none"', async () => {
  const net = await demo('Wei Chen', 'T1 net income');
  assert.deepEqual(brief(net), ['NOA 2025 23600 Net income: $81,640 checked'], said(net));
  assert.ok(net.notes.includes('The T1 return has no value for this line; the rows below are from the other documents, each with its own document.'), said(net));
  const lin = await demo('Lin Chen', 'NOA total income');
  assert.deepEqual(brief(lin), ['T1 2025 15000 Total income: $61,480 unsure'], said(lin));
  assert.ok(lin.notes.some((note) => note.startsWith('The notice of assessment is still being read')), said(lin));
  assert.ok(!lin.notes.some((note) => note.includes('has no value for this line')), said(lin));
});

// ---- 2. words not understood never say "not on file" ----

test('#1365: words it did not understand say so, never "not on file"', async () => {
  for (const line of ['what did he make', 'sch 1 sch 2 sch 3']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.rows, [], line);
    assert.ok(answer.notes[0].startsWith(NOT_UNDERSTOOD), `${line}: ${said(answer)}`);
    assert.ok(answer.notes[0].includes('or everything'), `${line}: ${said(answer)}`);
    assert.ok(!saysNotOnFile(answer), `${line}: ${said(answer)}`);
  }
  // a line understood with no value is still "not on file"
  assert.ok(saysNotOnFile(await demo('Wei Chen', 'rental income', '2025')));
});

test('#1365: "is ... checked" inside the question does not stop the line from being read', async () => {
  const checked = await demo('Lin Chen', 'is lin\'s total income checked');
  assert.deepEqual(brief(checked), ['T1 2025 15000 Total income: $61,480 unsure'], said(checked));
  assert.ok(checked.notes.includes(STATE_IN_QUESTION), said(checked));
  assert.ok(!checked.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), said(checked));
});

test('#1365: an amount inside the question does not stop the line from being read', async () => {
  const amount = `$${String(61)},${String(480)}?`;
  const withAmount = await demo('Lin Chen', `total income ${amount}`);
  assert.deepEqual(brief(withAmount), ['T1 2025 15000 Total income: $61,480 unsure'], said(withAmount));
  assert.ok(withAmount.notes.includes(AMOUNT_LEFT_OUT), said(withAmount));
  assert.ok(withAmount.notes.some((note) => note.includes('was read as line 15000')), said(withAmount));
  assert.ok(!withAmount.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), said(withAmount));
});

// ---- 3. tax paid ----

test('#1365: "tax paid" for a person is line 43700; with no value there, the total payable (43500) is shown and said', async () => {
  const wei = await demo('Wei Chen', 'tax paid');
  assert.deepEqual(brief(wei), ['T1 2025 43500 Total payable: $15,880 checked', 'T1 2024 43500 Total payable: $14,920 checked'], said(wei));
  assert.ok(wei.notes.includes('No total income tax deducted (line 43700) is on file. Total payable (line 43500) is listed instead, as the nearest line on file; it is not the same line: say which line each amount is.'), said(wei));
  assert.ok(!saysNotOnFile(wei), said(wei));
  // line 43700 on file: only it
  const source = sourceWith([fact('t1.line_43700_total_income_tax_deducted', '9100.00'), fact('t1.line_43500_total_payable', '15880.00')]);
  const paid = await ask(source, 'Test Person', 'tax paid');
  assert.deepEqual(paid.rows.map((row) => `${row.line} ${row.value}`), ['43700 $9,100'], said(paid));
  assert.ok(!paid.notes.some((note) => note.includes('listed instead')), said(paid));
});

test('#1365: "tax paid" for a company says a T2 shows the tax payable (770), not the tax paid', async () => {
  const paid = await demo('Chen Holdings', 'tax paid');
  assert.deepEqual(brief(paid), ['T2 2025 770 Total tax payable: $17,112 checked'], said(paid));
  assert.ok(paid.notes.includes(COMPANY_TAX_PAID), said(paid));
  assert.ok(!(await demo('Chen Holdings', 'tax payable')).notes.includes(COMPANY_TAX_PAID));
});

// ---- 4. file name and slip boxes ----

test('#1365: a file name is not a value: the Client page lists it; never "read yet"', async () => {
  const answer = await demo('Lin Chen', 'file name of lin\'s T1');
  assert.deepEqual(answer.rows, []);
  assert.ok(answer.notes.includes(FILE_NAME_NOTE), said(answer));
  assert.ok(!saysNotOnFile(answer), said(answer));
});

test('#1365: "box 14" is said back and the answer says slip boxes are not read in the chat yet', async () => {
  const answer = await demo('Wei Chen', 'box 14');
  assert.equal(answer.asked.line, 'box 14');
  assert.ok(answer.notes[0].startsWith('"box 14" is a box on a tax slip: slip boxes are not read in the chat yet.'), said(answer));
  assert.ok(!saysNotOnFile(answer), said(answer));
});

// ---- 5. blank, Nil and N/A lines ----

test('#1365: "nil", "blank lines", "N/A" and "empty lines" list the lines marked blank for that client and year', async () => {
  const source = sourceWith([
    fact('t1.line_15000_total_income', '84210.00'),
    blankFact('t1.line_21900_moving_expenses'),
    blankFact('t1.line_22100_carrying_charges', T1_2024),
  ]);
  for (const line of ['nil', 'blank lines', 'N/A', 'empty lines', 'Nil lines', 'n/a']) {
    const answer = await ask(source, 'Test Person', line, '2025');
    assert.deepEqual(answer.rows.map((row) => `${row.line} ${row.value} ${row.status}`), ['21900 blank unsure'], `${line}: ${said(answer)}`);
    assert.ok(answer.notes.some((note) => note.includes('was read as the lines marked blank on the form')), `${line}: ${said(answer)}`);
    assert.ok(!saysNotOnFile(answer), `${line}: ${said(answer)}`);
  }
  assert.equal((await ask(source, 'Test Person', 'blank lines')).rows.length, 2);
  // none marked: said, never every value and never "not on file"
  const none = await demo('Wei Chen', 'N/A');
  assert.deepEqual(none.rows, []);
  assert.ok(none.notes.includes('No line is marked blank for this client.'), said(none));
  assert.ok(!saysNotOnFile(none), said(none));
});

// ---- 6. year words ----

test('#1365: "FY" glued to a year is that year, in the year and in the words', async () => {
  for (const [line, year] of [['total income', 'FY2025'], ['total income FY2025', undefined], ['total income fy 2025', undefined]]) {
    const answer = await demo('Wei Chen', line, year);
    assert.deepEqual(answer.asked.years, [2025], `${line} ${year}: ${said(answer)}`);
    assert.equal(answer.rows.length, 2, `${line} ${year}: ${said(answer)}`);
    assert.ok(!answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), `${line} ${year}: ${said(answer)}`);
  }
});

test('#1365: two years passed as the year ("2024 and 2025", "this year and last year") give both', async () => {
  const both = await demo('Wei Chen', 'total income', '2024 and 2025');
  assert.deepEqual(both.asked.years, [2024, 2025], said(both));
  assert.equal(both.rows.length, 3, said(both));
  assert.deepEqual((await demo('Wei Chen', 'total income', 'this year and last year')).asked.years, [2026, 2025]);
});

test('#1365: words that compare with a year ("compared with 2024", "vs 2024") give both years', async () => {
  const compared = await demo('Wei Chen', 'total income compared with 2024');
  assert.deepEqual(compared.asked.years, [2025, 2024], said(compared));
  assert.equal(compared.rows.length, 3, said(compared));
  // a year passed and another compared in the words: both
  assert.deepEqual((await demo('Wei Chen', 'total income vs 2024', '2025')).asked.years, [2025, 2024]);
  // two lines joined by "vs" are still two lines
  assert.ok((await demo('Wei Chen', 'net income vs taxable income')).notes.some((note) => note.includes('line 23600 (Net income) and line 26000')));
});

test('#1365 review: "vs last year" is the latest year on file and the year before it, never the calendar\'s', async () => {
  // Wei's latest documents are for 2025: 2025 and 2024, not 2026 and 2025
  for (const line of ['total income vs last year', 'total income compared with last year', 'total income versus the previous year']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.asked.years, [2025, 2024], `${line}: ${said(answer)}`);
    assert.equal(answer.rows.length, 3, `${line}: ${said(answer)}`);
    assert.ok(answer.notes.includes('"total income" was read as line 15000 (Total income).'), `${line}: ${said(answer)}`);
    assert.ok(answer.notes.includes(compareLastNote(2025, true)), `${line}: ${said(answer)}`);
    assert.ok(!answer.notes.some((note) => note.includes('counted from today')), `${line}: ${said(answer)}`);
  }
  // with a year asked, that year and the one before it
  assert.deepEqual((await demo('Wei Chen', 'total income vs last year', '2024')).asked.years, [2024, 2023]);
  // "this year and last year" keeps its calendar meaning
  assert.deepEqual((await demo('Wei Chen', 'total income this year and last year')).asked.years, [2026, 2025]);
});

test('#1365 (from #1366): "the 9 digit number" is refused as a SIN ask', async () => {
  for (const line of ['the 9 digit number on her T1', 'her nine-digit number', '9-digit number', 'nine digits on the T1']) {
    assert.deepEqual(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', line }), { found: 'sin', message: SIN_NEVER_GIVEN }, line);
  }
  // a line with no such words is not a SIN ask
  assert.equal((await demo('Wei Chen', 'total income')).found, 'client');
});

test('#1365 (from #1366): "payroll account" is refused as a business number ask', async () => {
  for (const line of ['payroll account', 'payroll account number', 'the payroll accounts']) {
    assert.deepEqual(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Chen Holdings', line }), { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN }, line);
  }
  assert.equal((await demo('Chen Holdings', 'tax payable')).found, 'client');
});

test('#1365 (from #1366): one client found with a word left out is asked about by name, never "several"', async () => {
  const answer = await answerClientValues(DEMO_VALUE_SOURCE, { client: 'wei chen burnaby', line: 'net income' });
  assert.equal(answer.found, 'pick', JSON.stringify(answer));
  if (answer.found !== 'pick') return;
  assert.equal(answer.message, 'Did you mean Wei Chen? "burnaby" was left out of the name, so nothing was opened. Ask the advisor. Never pick one yourself.');
  assert.deepEqual(answer.matches.map((match) => match.name), ['Wei Chen']);
  // several still say how many
  const several = await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Chen', line: 'net income' });
  assert.equal(several.found, 'several');
});

test('#1365: "next year" says values come from filed documents; the RRSP limit is still found', async () => {
  for (const [line, year] of [['net income next year', undefined], ['net income', 'next year']]) {
    const answer = await demo('Wei Chen', line, year);
    assert.deepEqual(answer.rows, [], `${line} ${year}`);
    assert.equal(answer.notes[0], nextYearNote(NOW), `${line} ${year}: ${said(answer)}`);
    assert.ok(!saysNotOnFile(answer) && !answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), `${line} ${year}: ${said(answer)}`);
  }
  const limit = await demo('Wei Chen', 'RRSP limit', 'next year');
  assert.equal(limit.rows.length, 1, said(limit));
  assert.ok(limit.notes.includes(NEXT_YEAR_LIMIT), said(limit));
  assert.equal((await demo('Wei Chen', 'RRSP limit next year')).rows.length, 1);
  // anything else is still refused
  await assert.rejects(demo('Wei Chen', 'net income', 'next decade'), /four-digit tax year/);
});

// ---- safety: the new rules never say back a SIN ----

const GROUPS = [String(700 + 31), String(500 + 82), String(600 + 49)];
const SIN = GROUPS.join('');
test('#1365: amounts, slip boxes, FY and compared years never say back a SIN or its pieces', async () => {
  for (const line of [`total income $${SIN}`, `box ${SIN}`, `box ${GROUPS.join(' ')}`, `FY${SIN}`, `total income vs ${GROUPS.join('-')}`, `nil ${GROUPS.join(' ')}`, `file name ${SIN}`]) {
    const answer = await demo('Wei Chen', line);
    const back = JSON.stringify({ notes: answer.notes, asked: answer.asked, rows: answer.rows });
    for (const piece of [SIN, ...GROUPS]) assert.ok(!back.includes(piece), `${line}: ${back}`);
    assert.ok(!/[0-9]{9}/.test(back.replace(/\D+/g, (gap) => (gap.length <= 1 ? '' : ' '))), `${line}: ${back}`);
  }
  assert.ok((await demo('Wei Chen', `total income $${SIN}`)).notes.includes(SIN_LEFT_OUT));
});

test('#1365 (NV30): a line number before a dotted SIN stays over-hidden; the reply says why and how to ask again', async () => {
  // kept over-hidden on purpose: the mask cannot know the line book, so the 150 goes with the SIN and nothing shows
  const dotted = GROUPS.join('.');
  assert.equal(maskSin(`line 150 ${dotted}`), `line ${SIN_MASK_TEXT}`);
  const answer = await demo('Wei Chen', `line 150 ${dotted}`);
  assert.equal(answer.asked.line, `line ${SIN_MASK_TEXT}`);
  assert.ok(answer.notes.includes(SIN_LEFT_OUT) && answer.notes.includes(SIN_HID_LINE), said(answer));
  const back = JSON.stringify(answer);
  for (const piece of [SIN, ...GROUPS]) assert.ok(!back.includes(piece), back);
  // a line that was read, or no SIN at all: no such sentence
  for (const line of [`net income ${dotted}`, 'line 150', 'what did he make']) {
    assert.ok(!(await demo('Wei Chen', line)).notes.includes(SIN_HID_LINE), line);
  }
});

// ---- #1365 review ----

test('#1365 review: a compare word between two lines joins them; it compares years only with a year after it', async () => {
  for (const line of ['net income vs taxable income 2025', 'net income 2025 vs taxable income', 'net income against taxable income 2025', 'net income compared with taxable income 2025', 'net income compared to taxable income 2025']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.asked.years, [2025], line);
    assert.deepEqual(answer.rows.map((row) => row.line).sort(), ['23600', '26000', '26000'], `${line}: ${brief(answer).join(' / ')}`);
    assert.ok(!saysNotOnFile(answer), `${line}: ${said(answer)}`);
  }
  // a year right after the compare word still compares years
  assert.deepEqual((await demo('Wei Chen', 'total income 2025 vs 2024')).asked.years, [2025, 2024]);
});

test('#1365 review: one year compared is given with the latest year on file', async () => {
  const older = await demo('Wei Chen', 'total income vs 2023');
  assert.deepEqual(older.asked.years, [2025, 2023]);
  assert.ok(older.notes.includes(compareOneNote(2023, 2025, true)), said(older));
  // the latest year itself is given with the year before it
  const latest = await demo('Wei Chen', 'total income compared with 2025');
  assert.deepEqual(latest.asked.years, [2025, 2024]);
  assert.ok(latest.notes.includes(compareOneNote(2025, 2024, false)), said(latest));
});

test('#1365 review: a named document is decided per year: a year it lacks gives that year\'s other rows, with a note', async () => {
  const answer = await demo('Wei Chen', 'NOA taxable income', '2024 and 2025');
  assert.deepEqual(brief(answer), ['NOA 2025 26000 Taxable income: $79,640 checked', 'T1 2024 26000 Taxable income: $75,300 checked'], said(answer));
  assert.ok(answer.notes.includes('The notice of assessment has no value for this line in 2024; the rows below are from the other documents, each with its own document.'), said(answer));
  // never "only the notice's rows" while a T1 row remains
  assert.ok(!answer.notes.includes(onlyNamedNote('NOA')), said(answer));
  assert.ok(answer.notes.includes(onlyNamedInNote('NOA', [2025])), said(answer));
});

test('#1365 re-review: with no year asked, a named document gives only its rows and names the years it lacks', async () => {
  const answer = await demo('Wei Chen', 'NOA taxable income');
  assert.deepEqual(brief(answer), ['NOA 2025 26000 Taxable income: $79,640 checked'], said(answer));
  assert.ok(answer.notes.includes(onlyNamedNote('NOA')) && answer.notes.includes(namedYearsLeftOutNote('NOA', [2024])), said(answer));
});

test('#1373: with no year asked and a year left out of a named document, the no-year note says the document\'s years', async () => {
  const answer = await demo('Wei Chen', 'NOA taxable income');
  assert.ok(answer.notes.includes(namedYearsLeftOutNote('NOA', [2024])), said(answer));
  assert.ok(answer.notes.includes(noYearAskedNote([2025], 'NOA')), said(answer));
  assert.ok(!answer.notes.some((note) => note.includes('every year on file is given')), said(answer));
  // with no document named, every year on file is still given and said so
  const plain = await demo('Wei Chen', 'taxable income');
  assert.ok(plain.notes.includes(noYearAskedNote([2025, 2024])), said(plain));
  assert.ok(plain.notes.includes('No tax year was asked, so every year on file is given (2025, 2024); each row says its tax year. Say which year each value is for.'), said(plain));
});

test('#1365 re-review: a compare word before a year goes; one joining two lines stays and joins them', async () => {
  for (const line of ['net income vs taxable income vs 2024', 'net income vs 2024 vs taxable income']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.asked.years, [2025, 2024], line);
    assert.ok(answer.rows.some((row) => row.line === '26000' && row.document === 'T1 2024'), `${line}: ${brief(answer).join(' / ')}`);
    assert.ok(answer.rows.some((row) => row.line === '23600'), `${line}: ${brief(answer).join(' / ')}`);
    assert.ok(!saysNotOnFile(answer), `${line}: ${said(answer)}`);
  }
});

test('#1365 review: "tax paid" falls back per year: a year with no 43700 shows its 43500, a year with 43700 keeps it', async () => {
  const source = sourceWith([fact('t1.line_43700_total_income_tax_deducted', '9100.00'), fact('t1.line_43500_total_payable', '15880.00'), fact('t1.line_43500_total_payable', '14200.00', T1_2024)]);
  const answer = await ask(source, 'Test Person', 'tax paid', '2024 and 2025');
  assert.deepEqual(answer.rows.map((row) => `${row.document} ${row.line}`), ['T1 2025 43700', 'T1 2024 43500'], said(answer));
  assert.ok(answer.notes.some((note) => note.startsWith('No total income tax deducted (line 43700) is on file in 2024.')), said(answer));
});
