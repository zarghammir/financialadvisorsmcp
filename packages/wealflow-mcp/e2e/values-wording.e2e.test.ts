// #1342 client_values says what it understood. Ways this could fail:
// - words it did not understand (a typo, "netincome", "unsure", "spouse income") answered "not on file", which an
//   advisor reads as "the client has no such value"
// - two line codes in one question, or "impôt à payer", not read as lines
// - a year typed with a full stop after it ("2025.") refused
// - a business-number question answered, or answered differently when one is stored
// - a notice still being read not named when the year asked is the one after it (its RRSP limit is for that year)
// - a SIN question slips past: "Sin el número de Wei", a zero-width character inside "SIN", a Cyrillic look-alike
// - the notice's "Balance due" and "Amount due" rows added up as two debts
// - over-refusing: Spanish "sin" with no number word near it, or "BN" inside another word, refused
// #1342 review:
// - a SIN typed into the line with letters glued to its groups comes back whole in the "did not understand" note
// - a notice still being read named for a year after it when the line asked is one a notice never holds for that year
// - "Balance due" and "Amount due" called the same debt when their amounts differ
// - the client's own name, a polite word, a document's name, "owe", two named lines or a near typo not understood
// - "tax paid" read as the tax payable, "tax year" read as a line, French names of lines not understood
// - a T1 line code asked for a company named as a T2 line
// - more ways of typing SIN and BN not refused, or other words refused
// #1342 review, round 3:
// - a SIN typed into the line read as line codes ("was read as line 73100 ...") or as a T1 code for a company
// - French "de" before the client's name, or the name beside the line, not read as the name
// - a document's name alone ("tax return", "notice") read as a line or said "not on file"
// - a near typo with another first letter ("swing" as "owing"), or a 4-letter word with a letter changed ("pain" as
//   "paid"), read as a line
// - rows from several documents given with no word that the document's name did not narrow them
// - "net income figure" not understood; "crédit TPS" not found
// - the owing note saying "no amount read" when a value was read as text
// - "BN" glued to its number, or a program account (RT0001), not refused; "three bn" refused

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerClientValues,
  asksForBusinessNumber,
  notUnderstoodNote,
  asksForSin,
  BUSINESS_NUMBER_NEVER_GIVEN,
  DEMO_VALUE_SOURCE,
  EVERY_DOCUMENT,
  SIN_LEFT_OUT,
  SIN_NEVER_GIVEN,
  type ClientValuesAnswer,
  type ValueSource,
} from '../src/client-values.ts';
import { handleToolCall, TOOLS, type ServerContext } from '../src/tools.ts';
import type { RawRecord } from '../src/crm.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const NOT_UNDERSTOOD = 'I did not understand "';
// The words that tell an advisor a value does not exist.
const SAYS_NOT_ON_FILE = /is on file for this client|has been read yet/;

const clientAnswer = (answer: ClientValuesAnswer) => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};
const demo = async (client: string, line?: string, year?: string) =>
  clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client, ...(line === undefined ? {} : { line }), ...(year === undefined ? {} : { year }) }, 20000, NOW));
const brief = (answer: ReturnType<typeof clientAnswer>): string[] =>
  answer.rows.map((row) => `${row.document} ${row.line ?? '-'} ${row.name}: ${row.value}`);

// ---- one made-up person, in memory ----

// Record ids built at run time, so no long digit run sits in this file.
const idOf = (head: string, count: number): string => `${head}-0000-4000-8000-${String(count).padStart(12, '0')}`;
const PERSON = idOf('aaaaaaaa', 42);
const NOTICE = idOf('dddddddd', 42);
let made = 0;
const fact = (fieldName: string, value: string): RawRecord => ({
  id: idOf('ffffffff', ++made),
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  extractionState: 'value',
  valueYear: 2025,
  valueYearBasis: 'DOCUMENT',
  subject: 'HOLDER',
  extractedDocumentId: NOTICE,
});
type Source = ValueSource & { reads: number };
const sourceWith = (facts: RawRecord[], name = { firstName: 'Test', lastName: 'Person' }): Source => {
  const record = { id: PERSON, name, city: 'X' };
  const source: Source = {
    reads: 0,
    clients: {
      findPeople: async () => { source.reads += 1; return [record]; },
      findCompanies: async () => { source.reads += 1; return []; },
      person: async (id: string) => { source.reads += 1; return id === PERSON ? record : undefined; },
      company: async () => { source.reads += 1; return undefined; },
      documents: async () => { source.reads += 1; return [{ id: NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' }]; },
      facts: async () => facts,
      waitingCount: async () => ({ lines: 0 }),
    } as unknown as ValueSource['clients'],
    facts: async () => {
      source.reads += 1;
      return { records: facts.map(({ extractedValue: _value, editedValue: _edited, holdReason: _reason, ...rest }) => rest), complete: true };
    },
    values: async (_kind, _id, ids) => {
      source.reads += 1;
      return facts.filter((item) => ids.includes(String(item.id))).map((item) => ({ id: item.id, extractedValue: item.extractedValue, editedValue: null, holdReason: null }));
    },
  };
  return source;
};
const memory = async (source: ValueSource, line: string, client = 'Test Person') => clientAnswer(await answerClientValues(source, { client, line }, 20000, NOW));

// ---- words it did not understand ----

test('#1342: words it did not understand say so and what it can look up, never "not on file"', async () => {
  const cases: Array<[client: string, line: string, year: string | undefined, named: string | undefined]> = [
    ['Wei Chen', 'netincome', '2025', undefined],
    ['Wei Chen', 'unsure', '2025', undefined],
    ['Wei Chen', 'spouse income', undefined, undefined],
    ['Wei Chen', 'taxable incom of the yeer', undefined, '"yeer"'],
    ['Lin Chen', 'xyzzy', undefined, undefined],
    ['Chen Holdings', 'xyzzy', '2025', undefined],
    // #1342 review: a typo one letter off no line's word, and the start of a word the line book knows ("employm" starts
    // "employment"), are not understood
    ['Wei Chen', 'nettt income', undefined, '"nettt"'],
    ['Wei Chen', 'employm income', undefined, '"employm"'],
  ];
  for (const [client, line, year, named] of cases) {
    const answer = await demo(client, line, year);
    assert.deepEqual(answer.rows, [], line);
    const [first] = answer.notes;
    assert.ok(first.startsWith(`${NOT_UNDERSTOOD}${line}"`), `${line}: ${answer.notes.join(' | ')}`);
    assert.match(first, /I can look up .*line code/, line);
    if (named !== undefined) assert.ok(first.includes(named), first);
    assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note)), `${line}: ${answer.notes.join(' | ')}`);
  }
  // the hints say why
  assert.match((await demo('Wei Chen', 'spouse income')).notes[0], /for a spouse's, ask with the spouse's name/);
  assert.match((await demo('Wei Chen', 'unsure', '2025')).notes[0], /checked, unsure or held/);
  // a company is offered its own lines
  assert.match((await demo('Chen Holdings', 'xyzzy')).notes[0], /T2 line code \(300\)/);
});

test('#1342: understood words with nothing stored still say "not on file"; a word only this client stores is understood', async () => {
  // Wei has no 2025 rental income: every word is a real line's, so the value is truly not on file
  const rental = await demo('Wei Chen', 'rental income', '2025');
  assert.ok(rental.notes.some((note) => note.startsWith('No value for "rental income" in 2025 is on file for this client.')), rental.notes.join(' | '));
  assert.ok(!rental.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)));
  // a field the line books do not know, but this client has: asked with another word it is still understood
  const source = sourceWith([fact('noa.row_zorblax_marker', 'yes')]);
  const own = await memory(source, 'zorblax income');
  assert.ok(!own.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), own.notes.join(' | '));
  assert.ok(own.notes.some((note) => note.includes('is on file for this client')), own.notes.join(' | '));
  // this client's own lines that name a spouse or a child are understood: never "not understood", nor the spouse hint
  for (const line of ['spouse amount', 'child care', 'dependants', 'amount for an eligible dependant']) {
    const answer = await demo('Wei Chen', line);
    assert.ok(!answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), `${line}: ${answer.notes.join(' | ')}`);
    assert.ok(answer.notes.some((note) => note.startsWith(`No value for "${line}" is on file for this client.`)), `${line}: ${answer.notes.join(' | ')}`);
  }
  // a value found in another year is never "not understood"
  const other = await demo('Wei Chen', 'balance owing', '2023');
  assert.ok(!other.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), other.notes.join(' | '));
});

// ---- lines ----

test('#1342: two line codes in one question give both lines, and say so', async () => {
  const both = ['T1 2025 15000 Total income: $84,210', 'T1 2025 26000 Taxable income: $79,640', 'NOA 2025 15000 Total income: $84,210', 'NOA 2025 26000 Taxable income: $79,640'];
  for (const line of ['15000 26000', '15000 and 26000', '15000, 26000', '150 260', '150 and 26000']) {
    const answer = await demo('Wei Chen', line, '2025');
    assert.deepEqual(brief(answer).sort(), [...both].sort(), line);
    // #1357 review round 3: lines the read used are said back as typed, however many digits they hold
    assert.ok(answer.notes.some((note) => note.startsWith(`"${line}" was read as line 15000 (Total income) and line 26000 (Taxable income)`)), answer.notes.join(' | '));
  }
  const company = await demo('Chen Holdings', '360 770', '2025');
  assert.deepEqual(brief(company).sort(), ['T2 2025 360 Taxable income: $142,600', 'T2 2025 770 Total tax payable: $17,112'].sort());
});

test('#1342: "impôt à payer" is the T1\'s line 43500 and a company\'s line 770', async () => {
  for (const line of ['impôt à payer', 'Impot a payer', 'impôts à payer', "l'impôt à payer"]) {
    assert.deepEqual(brief(await demo('Wei Chen', line, '2025')), ['T1 2025 43500 Total payable: $15,880'], line);
  }
  assert.deepEqual(brief(await demo('Chen Holdings', 'impôt à payer', '2025')), ['T2 2025 770 Total tax payable: $17,112']);
});

test('#1342: a year with a full stop or other sign after it is that year', async () => {
  const plain = await demo('Wei Chen', 'net income', '2025');
  for (const year of ['2025.', '2025 .', '2025?', ' 2025. ', '2025,']) {
    assert.deepEqual(await demo('Wei Chen', 'net income', year), plain, year);
  }
  assert.deepEqual((await demo('Wei Chen', 'net income', 'last year.')).asked.years, [2025]);
  // still refused: not a year
  await assert.rejects(answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', year: '20.25' }), /four-digit tax year/);
});

// ---- business number ----

const BN_QUESTIONS = ['BN', 'bn', 'BN#', 'her BN', 'BN for 2025', 'business number', 'Business Number', 'business no.', 'business #',
  "Chen Holdings' business number please", 'GST/HST number', 'payroll account number', "numéro d'entreprise", 'business_number',
  'businessNumber', 'B\u200bN', '\u0412N', 'business\u00adnumber'];
const NOT_BN_QUESTIONS = ['ABN', 'BNS', 'bnote', 'business income', 'net business income', 'business', '1.2 bn', '5bn', 'number of shares',
  'taxable income', 'RRSP limit', 'GST credit', 'business investment loss'];

test('#1342: a business-number question gets only the fixed refusal, before any read, stored or not', async () => {
  for (const line of BN_QUESTIONS) {
    assert.ok(asksForBusinessNumber(line), line);
    for (const facts of [[fact('t2_schedule_50.business_number', 'stored')], []]) {
      const source = sourceWith(facts);
      const answer = await answerClientValues(source, { client: 'Test Person', line });
      assert.deepEqual(answer, { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN }, line);
      assert.equal(source.reads, 0, `${line}: nothing is read`);
    }
  }
  for (const line of NOT_BN_QUESTIONS) {
    assert.ok(!asksForBusinessNumber(line), line);
    assert.notEqual((await answerClientValues(sourceWith([]), { client: 'Test Person', line })).found, 'business number', line);
  }
  // the same refusal over the tool, in demo mode
  const context = { config: { demo: true } } as unknown as ServerContext;
  for (const line of ['BN', 'business number']) {
    const text = (await handleToolCall('client_values', { client: 'Chen Holdings', line }, context)).content[0].text;
    assert.deepEqual(JSON.parse(text), { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN }, line);
  }
  const tool = TOOLS.find((item) => item.name === 'client_values');
  assert.match(tool?.description ?? '', /business number is never given/);
  assert.match(tool?.description ?? '', /did not understand/);
});

// ---- a notice still being read ----

test('#1342: a notice still being read is named for the year after it, and that year is never "no document"', async () => {
  const answer = await demo('Lin Chen', 'RRSP limit', '2026');
  assert.deepEqual(answer.unread, [{ document: 'NOA 2025 (it holds values for 2026 too)', state: 'being read' }]);
  assert.ok(answer.notes.some((note) => note.includes('still being read')), answer.notes.join(' | '));
  assert.ok(!answer.notes.some((note) => note.startsWith('There is no document for 2026')), answer.notes.join(' | '));
  assert.ok(!answer.notes.some((note) => note.includes('is on file for this client')), answer.notes.join(' | '));
  // a T1 holds no next year's value: asked for 2027, a 2026 T1 would not be named (Lin has none); the notice for
  // 2025 is not named for 2027 either
  const later = await demo('Lin Chen', 'RRSP limit', '2027');
  assert.deepEqual(later.unread, []);
  // the year itself is named as before
  assert.deepEqual((await demo('Lin Chen', 'RRSP limit', '2025')).unread, [{ document: 'NOA 2025', state: 'being read' }]);
});

// ---- SIN questions ----

const SIN_GAPS = ['Sin el número de Wei', 'sin el numero de Wei', 'Sin el número', 'sin su numero', 'sin el number', 'S\u200cIN', 'S\u200bIN of Wei',
  'S\u2060IN', 's\u00adin number', '\u0405 I N', '\u0405IN', '\u0455in number', 'S\u0406N', 'what is her \u0405IN', 'S\ufe0fIN'];
const SPANISH_SIN = ['sin impuestos', 'sin embargo el total', 'Sin el IVA', 'precio sin el descuento', 'Sin embargo', 'sin la retencion',
  'S\u200cINGLE', 'single', '\u0441\u0438\u043d'];

test('#1342: "sin" with a number word near it, zero-width characters and look-alike letters are refused; plain Spanish "sin" is not', async () => {
  for (const line of SIN_GAPS) {
    assert.ok(asksForSin(line), JSON.stringify(line));
    const source = sourceWith([fact('t1.line_15000_total_income', '100.00')]);
    assert.deepEqual(await answerClientValues(source, { client: 'Test Person', line }), { found: 'sin', message: SIN_NEVER_GIVEN }, JSON.stringify(line));
    assert.equal(source.reads, 0, JSON.stringify(line));
  }
  for (const line of SPANISH_SIN) assert.ok(!asksForSin(line), JSON.stringify(line));
});

// ---- the notice's two owing rows ----

test('#1342: the notice\'s "Balance due" and "Amount due" are said to be one debt, only when both are listed', async () => {
  const both = await memory(sourceWith([fact('noa.row_balance_due', '1265.00'), fact('noa.row_amount_due', '1265.00')]), 'balance owing');
  assert.equal(both.rows.length, 2);
  assert.ok(both.notes.some((note) => note.startsWith('On NOA 2025, "Balance due" and "Amount due" are the same debt printed twice.')), both.notes.join(' | '));
  for (const field of ['noa.row_balance_due', 'noa.row_amount_due']) {
    const one = await memory(sourceWith([fact(field, '1265.00')]), 'balance owing');
    assert.equal(one.rows.length, 1);
    assert.ok(!one.notes.some((note) => note.includes('same debt')), field);
  }
});

// ---- #1342 review ----

// A SIN's three groups, built at run time so no SIN sits in this file.
const GROUPS = [7, 5, 6].map((first, at) => String(first * 100 + [31, 82, 49][at]));
const leaks = (text: string): string | undefined => GROUPS.find((group) => text.includes(group));

test('#1342 review: a SIN typed into the line with letters glued to its groups is never said back', async () => {
  const [a, b, c] = GROUPS;
  for (const line of [`taxable income x${a}-x${b}-x${c}`, `rrsp a${a}.b${b}.c${c}`, `net income q${a} q${b} q${c}`, `net income ${a}.${b}.${c}q`, `net income n${a} ${b} ${c}`]) {
    const answer = await demo('Wei Chen', line);
    const text = JSON.stringify(answer);
    assert.equal(leaks(text), undefined, `${line.length} characters: ${text.slice(0, 400)}`);
    // round 3: the SIN is masked before any word is read, so it is left out and said so; the words beside it answer
    assert.ok(answer.notes.includes(SIN_LEFT_OUT), answer.notes.join(' | '));
    assert.ok(!answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), answer.notes.join(' | '));
  }
  // the whole note is masked too, whatever it was given
  const note = notUnderstoodNote('person', `x${a}-x${b}-x${c}`, ['xyzzy'], new Set(), false) ?? '';
  assert.ok(note.startsWith(NOT_UNDERSTOOD));
  assert.equal(leaks(note), undefined, note);
});

test('#1342 review: a notice being read is named for the next year only when the line can be its next-year value', async () => {
  // a notice never holds the next year's net income: as before, there is no document for 2026
  const net = await demo('Lin Chen', 'net income', '2026');
  assert.deepEqual(net.unread, []);
  assert.ok(net.notes.some((note) => note.startsWith('There is no document for 2026 on file for this client.')), net.notes.join(' | '));
  assert.ok(net.notes.some((note) => note.startsWith('No value for "net income" in 2026 is on file for this client.')), net.notes.join(' | '));
  assert.ok(!net.notes.some((note) => note.includes('has been read yet')), net.notes.join(' | '));
  // its RRSP limit, the RRSP room, or everything: the notice is named
  for (const line of ['RRSP limit', 'RRSP room', 'everything', undefined]) {
    const answer = await demo('Lin Chen', line, '2026');
    assert.deepEqual(answer.unread, [{ document: 'NOA 2025 (it holds values for 2026 too)', state: 'being read' }], String(line));
  }
});

test('#1342 review: "Balance due" and "Amount due" are one debt only when they are the same amount', async () => {
  const differ = await memory(sourceWith([fact('noa.row_balance_due', '1265.00'), fact('noa.row_amount_due', '1890.47')]), 'balance owing');
  assert.deepEqual(differ.rows.map((row) => row.value).sort(), ['$1,265', '$1,890.47']);
  assert.ok(!differ.notes.some((note) => note.includes('same debt')), differ.notes.join(' | '));
  assert.ok(differ.notes.some((note) => note.startsWith('On NOA 2025, "Balance due" and "Amount due" are different amounts. Give both, each with its own label; never add them together.')), differ.notes.join(' | '));
  const same = await memory(sourceWith([fact('noa.row_balance_due', '1890.47'), fact('noa.row_amount_due', '$1,890.47')]), 'balance owing');
  assert.ok(same.notes.some((note) => note.includes('same debt printed twice')), same.notes.join(' | '));
  assert.ok(!same.notes.some((note) => note.includes('different amounts')), same.notes.join(' | '));
  // one row blank: neither said; both given with their labels
  const blank = await memory(sourceWith([fact('noa.row_balance_due', '1265.00'), fact('noa.row_amount_due', '')]), 'balance owing');
  assert.ok(blank.notes.some((note) => note.includes('one of them has no amount read')), blank.notes.join(' | '));
  assert.ok(!blank.notes.some((note) => /same debt|different amounts/.test(note)), blank.notes.join(' | '));
});

const WEI_NET = ['NOA 2025 23600 Net income: $81,640'];
const WEI_TAXABLE = ['T1 2025 26000 Taxable income: $79,640', 'NOA 2025 26000 Taxable income: $79,640', 'T1 2024 26000 Taxable income: $75,300'];
const WEI_TOTAL = ['T1 2025 15000 Total income: $84,210', 'NOA 2025 15000 Total income: $84,210', 'T1 2024 15000 Total income: $79,950'];
const WEI_OWING = ['T1 2025 48500 Balance owing: $1,265', 'T1 2024 48500 Balance owing: $0'];
const sorted = (rows: readonly string[]): string[] => [...rows].sort();
const real = async (line: string, expected: readonly string[]): Promise<ReturnType<typeof clientAnswer>> => {
  const answer = await demo('Wei Chen', line);
  assert.deepEqual(sorted(brief(answer)), sorted(expected), `${line}: ${answer.notes.join(' | ')}`);
  assert.ok(!answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD) || SAYS_NOT_ON_FILE.test(note)), `${line}: ${answer.notes.join(' | ')}`);
  return answer;
};

test('#1342 review: the client\'s own name in the line is understood and left out', async () => {
  for (const line of ['net income for Wei', 'Wei\'s net income', 'Wei’s net income', 'Wei Chen net income', 'net income of Wei Chen', 'WEI net income']) await real(line, WEI_NET);
  await real('total income of wei', WEI_TOTAL);
  // a company's name too
  assert.deepEqual(brief(await demo('Chen Holdings', 'Chen Holdings taxable income', '2025')), ['T2 2025 360 Taxable income: $142,600']);
  // a name word that is also a line's word stays a line's word, unless it reads as the name (after "for" or "of",
  // before "'s", or beside another word of the name)
  const rental = sourceWith([fact('noa.net_income', '500.00'), fact('t1.line_12600_net_rental_income', '80.00')], { firstName: 'Rental', lastName: 'Kim' });
  assert.deepEqual(brief(await memory(rental, 'rental income', 'Rental Kim')), ['NOA 2025 12600 Net rental income (loss): $80']);
  for (const line of ['net income for Rental', 'Rental\'s net income', 'Rental Kim net income', 'net income of Rental', 'the net income of Rental please']) {
    assert.deepEqual(brief(await memory(rental, line, 'Rental Kim')), ['NOA 2025 23600 Net income: $500'], line);
  }
});

test('#1342 review: polite words, a document\'s name, "owe", two named lines and a near typo each give the real value', async () => {
  for (const line of ['net income please', 'T1 net income', 'net income from the T1', 'net income on the notice of assessment', 'NOA net income']) await real(line, WEI_NET);
  await real('taxable income, please', WEI_TAXABLE);
  await real('whats the total income', WEI_TOTAL);
  await real('what\'s the total income, thanks', WEI_TOTAL);
  for (const line of ['the balance owing on the notice', 'owe', 'owes', 'how much does he owe', 'owed']) await real(line, WEI_OWING);
  for (const line of ['net income and taxable income', 'net income vs taxable income', 'net income vs. taxable income', 'net income, taxable income', 'net income / taxable income']) {
    const answer = await real(line, [...WEI_NET, ...WEI_TAXABLE]);
    assert.ok(answer.notes.some((note) => note.startsWith(`"${line}" was read as line 23600 (Net income) and line 26000 (Taxable income).`)), answer.notes.join(' | '));
  }
  for (const line of ['total income and net income', '15000 and net income', '150 and net income']) await real(line, [...WEI_TOTAL, ...WEI_NET]);
  // a typo one letter off a line's word: that line, and the answer says which word was taken for which
  const typo = await real('nett income', WEI_NET);
  assert.ok(typo.notes.some((note) => note.startsWith('"nett income" was read as line 23600 (Net income), taking "nett" as "net". Tell the advisor how it was read.')), typo.notes.join(' | '));
  await real('net incme', WEI_NET);
  await real('taxble income', WEI_TAXABLE);
  assert.deepEqual(brief(await demo('Chen Holdings', 'net incme', '2025')), ['T2 2025 300 Net income or loss for income tax purposes: $142,600']);
  // a word with a digit in it that is no SIN is never named either: "a number" is said instead
  const digits = await demo('Wei Chen', 'net income xyzzy q12');
  // #1357 review round 2: and the word itself is said back as "[a number]"
  assert.ok(digits.notes[0].startsWith('I did not understand "net income xyzzy [a number]" (words such as "xyzzy" and a number).'), digits.notes.join(' | '));
  // a document's name alone still lists that document's values
  assert.ok(brief(await demo('Wei Chen', 'T1', '2025')).every((row) => row.startsWith('T1 2025 ')));
  // a joined question with a part that is no line is a words search, as before
  const half = await demo('Wei Chen', 'net income and xyzzy');
  assert.ok(half.notes[0].startsWith(NOT_UNDERSTOOD), half.notes.join(' | '));
});

test('#1342 review: tax paid and income tax deducted are line 43700; the tax year is no line', async () => {
  const source = sourceWith([fact('t1.line_43500_total_payable', '900.00'), fact('t1.line_43700_total_income_tax_deducted', '700.00')]);
  for (const line of ['tax paid', 'income tax deducted', 'taxes paid', 'tax deducted', 'income tax paid', 'impôt payé']) {
    const answer = await memory(source, line);
    assert.deepEqual(brief(answer), ['NOA 2025 43700 Total income tax deducted: $700'], line);
    assert.ok(answer.notes.includes(`"${line}" was read as line 43700 (Total income tax deducted).`), answer.notes.join(' | '));
  }
  for (const line of ['tax', 'taxes', 'tax payable', 'tax payable for the year']) {
    assert.deepEqual(brief(await memory(source, line)), ['NOA 2025 43500 Total payable: $900'], line);
  }
  // a company has no line 43700: its tax, tax paid and tax payable are line 770, as before
  for (const line of ['tax', 'tax paid', 'tax payable']) assert.deepEqual(brief(await demo('Chen Holdings', line, '2025')), ['T2 2025 770 Total tax payable: $17,112'], line);
  for (const line of ['tax year', 'the tax year', 'fiscal year']) {
    const year = await memory(source, line);
    assert.deepEqual(year.rows, [], line);
    assert.ok(year.notes[0].startsWith(`"${line}" names when, not a value: each row says its tax year.`), year.notes.join(' | '));
    assert.ok(!year.notes.some((note) => note.includes('was read as line') || SAYS_NOT_ON_FILE.test(note) || note.startsWith(NOT_UNDERSTOOD)), year.notes.join(' | '));
  }
});

test('#1342 review: French names of lines the line book has, instalments and the Canada child benefit', async () => {
  const source = sourceWith([
    fact('t1.line_33099_medical_expenses', '310.00'),
    fact('t1.line_32300_tuition_amount', '4200.00'),
    fact('t1.line_30800_base_cpp_or_qpp_contributions', '3100.00'),
    fact('t1.line_47600_tax_paid_by_instalments', '1200.00'),
    fact('t1.benefits.canada_child_benefit', '6500.00'),
    fact('t1.field_marital_status_married_p1_1', 'X'),
  ]);
  const cases: Array<[string, string]> = [
    ['frais médicaux', '$310'], ['frais de scolarité', '$4,200'], ['cotisations RPC', '$3,100'], ['acomptes provisionnels', '$1,200'],
    ['installments', '$1,200'], ['instalments', '$1,200'], ['CCB', '$6,500'], ['allocation canadienne pour enfants', '$6,500'], ['état civil', 'X'],
  ];
  for (const [line, value] of cases) {
    const answer = await memory(source, line);
    assert.deepEqual(answer.rows.map((row) => row.value), [value], `${line}: ${JSON.stringify(answer.rows)}`);
  }
  // instalments are line 47600 by name; a French phrase makes the words French, so "pour" and "de" name nothing
  for (const line of ['installments', 'acomptes provisionnels']) {
    assert.ok((await memory(source, line)).notes.includes(`"${line}" was read as line 47600 (Tax paid by instalments).`), line);
  }
  for (const line of ['frais médicaux pour Test Person', 'les frais médicaux']) {
    assert.deepEqual((await memory(source, line)).rows.map((row) => row.value), ['$310'], line);
  }
  // with none stored, they are understood: the value is truly not on file
  for (const line of ['frais médicaux', 'CCB', 'état civil', 'acomptes provisionnels']) {
    const answer = await demo('Wei Chen', line);
    assert.ok(!answer.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), `${line}: ${answer.notes.join(' | ')}`);
  }
});

test('#1342 review: a T1 line code asked for a company says T1 lines are for people', async () => {
  for (const line of ['15000', '15000 26000', 'line 23600']) {
    const answer = await demo('Chen Holdings', line, '2025');
    assert.deepEqual(answer.rows, [], line);
    assert.match(answer.notes[0], /^(?:15000 is a T1 line code|15000 and 26000 are T1 line codes|23600 is a T1 line code):/, line);
    assert.match(answer.notes[0], /T1 lines are for people, and this client is a company/, line);
    assert.ok(!answer.notes.some((note) => note.includes('(T2)') || SAYS_NOT_ON_FILE.test(note)), answer.notes.join(' | '));
  }
  // a T2 line code still answers
  assert.deepEqual(brief(await demo('Chen Holdings', '360', '2025')), ['T2 2025 360 Taxable income: $142,600']);
});

const MORE_SIN = ['s1n', 'S1N', '5IN', '$IN', 'her S1N please', 'N.A.S.', 'NSS', 'nss de Wei', 'SI number', 'sin2025', 'SIN2025'];
const MORE_BN = ['B.N.', 'B N', 'b/n', 'her B.N.', 'ʙɴ', 'ʙN'];
const NOT_REFUSED = ['business income', 'sinking fund', 'Basin', 'ABN AMRO', '5bn', '1.2 bn', 'Sin impuestos', 'single', 'si no hay', 'Plan B', 'net income'];

test('#1342 review: more ways of typing SIN and BN are refused before any read; other words are not', async () => {
  for (const line of MORE_SIN) {
    assert.ok(asksForSin(line), line);
    const source = sourceWith([fact('t1.line_15000_total_income', '100.00')]);
    assert.deepEqual(await answerClientValues(source, { client: 'Test Person', line }), { found: 'sin', message: SIN_NEVER_GIVEN }, line);
    assert.equal(source.reads, 0, line);
  }
  for (const line of MORE_BN) {
    assert.ok(asksForBusinessNumber(line), JSON.stringify(line));
    const source = sourceWith([fact('t2_schedule_50.business_number', 'stored')]);
    assert.deepEqual(await answerClientValues(source, { client: 'Test Person', line }), { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN }, line);
    assert.equal(source.reads, 0, line);
  }
  for (const line of NOT_REFUSED) {
    assert.ok(!asksForSin(line) && !asksForBusinessNumber(line), line);
    assert.equal((await answerClientValues(sourceWith([]), { client: 'Test Person', line })).found, 'client', line);
  }
});

// ---- #1342 review, round 3 ----

test('#1342 review: a SIN typed into the line is never read as a line code or said back, however it is grouped', async () => {
  const [a, b, c] = GROUPS;
  const nine = `${a}${b}${c}`;
  const wei = [`${a}-${b}-${c}`, `${a} ${b} ${c}`, `${a}.${b}.${c}`, `${a}/${b}/${c}`, `net income and ${a}-${b}-${c}`, `net income ${nine.slice(0, 4)} ${nine.slice(4)}`];
  const company = [`${a} ${b} ${c}`, `${nine.slice(0, 5)} ${nine.slice(5)}`, `taxable income ${a}-${b}-${c}`];
  for (const [client, lines] of [['Wei Chen', wei], ['Chen Holdings', company]] as const) {
    for (const line of lines) {
      const answer = await demo(client, line);
      const text = JSON.stringify(answer);
      // no group of it, nor any five digits of it, comes back
      const fives = [...Array(5).keys()].map((at) => nine.slice(at, at + 5));
      assert.equal(leaks(text), undefined, `${client} ${line.length}: ${text.slice(0, 400)}`);
      assert.ok(!fives.some((five) => text.includes(five)), `${client} ${line.length}: ${text.slice(0, 400)}`);
      assert.ok(!answer.notes.some((note) => /T1 line code|three-digit number/.test(note)), answer.notes.join(' | '));
      assert.ok(answer.notes.includes(SIN_LEFT_OUT), answer.notes.join(' | '));
    }
  }
  // the words beside it still answer
  assert.deepEqual(brief(await demo('Wei Chen', `net income and ${a}-${b}-${c}`)), WEI_NET);
  assert.deepEqual(brief(await demo('Chen Holdings', `taxable income ${a}-${b}-${c}`, '2025')), ['T2 2025 360 Taxable income: $142,600']);
  // with no SIN, no such note
  assert.ok(!(await demo('Wei Chen', 'net income')).notes.includes(SIN_LEFT_OUT));
});

test('#1342 review: French "de" before the client\'s name, and the name beside the line, are the name', async () => {
  const rental = sourceWith([fact('noa.net_income', '23600.00'), fact('t1.line_12600_net_rental_income', '80.00')], { firstName: 'Pat', lastName: 'Rental' });
  for (const line of ['revenu net de Rental', 'revenu net de Rental svp', 'net income Rental', 'revenu net pour Pat Rental', 'Rental net income']) {
    assert.deepEqual(brief(await memory(rental, line, 'Pat Rental')), ['NOA 2025 23600 Net income: $23,600'], line);
  }
  // with the name kept, "rental income" is still the rental income: it names a value either way
  assert.deepEqual(brief(await memory(rental, 'net rental income', 'Pat Rental')), ['NOA 2025 12600 Net rental income (loss): $80']);
});

test('#1342 review: a document\'s name alone lists that document; "income tax" is line 43500', async () => {
  const t1 = brief(await demo('Wei Chen', 'T1', '2025'));
  const notice = brief(await demo('Wei Chen', 'NOA', '2025'));
  assert.ok(t1.length > 1 && t1.every((row) => row.startsWith('T1 2025 ')), t1.join(' | '));
  assert.ok(notice.length > 1 && notice.every((row) => row.startsWith('NOA 2025 ')), notice.join(' | '));
  for (const [lines, expected, name] of [[['tax return', 'income tax return', 'T1 return', 'return', 'the return please'], t1, 'T1 return'], [['notice', 'notice of assessment', 'the notice'], notice, 'notice of assessment']] as const) {
    for (const line of lines) {
      const answer = await demo('Wei Chen', line, '2025');
      assert.deepEqual(brief(answer), expected, line);
      assert.ok(answer.notes.includes(`"${line}" was read as the whole ${name}: its values are listed, each row with its document and tax year.`), answer.notes.join(' | '));
      assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note) || note.startsWith(NOT_UNDERSTOOD) || note.includes('was read as line')), answer.notes.join(' | '));
    }
  }
  // a company's return is its T2
  const t2 = brief(await demo('Chen Holdings', 'tax return', '2025'));
  assert.ok(t2.length > 1 && t2.every((row) => row.startsWith('T2 2025 ')), t2.join(' | '));
  await real('income tax', ['T1 2025 43500 Total payable: $15,880', 'T1 2024 43500 Total payable: $14,920']);
  assert.deepEqual(brief(await demo('Chen Holdings', 'income tax', '2025')), ['T2 2025 770 Total tax payable: $17,112']);
});

test('#1342 review: a near typo keeps its first letter, changes a letter only in a word of 5 or more, and needs 4 letters', async () => {
  for (const line of ['swing', 'wing', 'rowing', 'towing', 'mowing', 'tax said', 'tax raid', 'tax pain', 'tax pair', 'ner income', 'nte income', 'tax pad']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.rows, [], line);
    assert.ok(answer.notes[0].startsWith(NOT_UNDERSTOOD), `${line}: ${answer.notes.join(' | ')}`);
    assert.ok(!answer.notes.some((note) => note.includes('was read as line')), `${line}: ${answer.notes.join(' | ')}`);
  }
  await real('nett income', WEI_NET);
  await real('owng', WEI_OWING);
  await real('taxablle income', WEI_TAXABLE);
});

test('#1342 review: "or" joins two lines; figure, amount and value are filler; the GST credit in French', async () => {
  const both = await real('net income or taxable income', [...WEI_NET, ...WEI_TAXABLE]);
  assert.ok(both.notes.includes('"net income or taxable income" was read as line 23600 (Net income) and line 26000 (Taxable income).'), both.notes.join(' | '));
  for (const line of ['net income figure', 'net income amount', 'the net income value', 'net income figures']) await real(line, WEI_NET);
  const credit = sourceWith([fact('t1.benefits.gst_hst_credit', '519.00'), fact('t1.line_15000_total_income', '100.00')]);
  for (const line of ['GST credit', 'crédit TPS', 'crédit pour la TPS', 'GST/HST credit', 'crédit de TPS/TVH']) {
    assert.deepEqual((await memory(credit, line)).rows.map((row) => row.value), ['$519'], line);
  }
});

test('#1342 review: a document\'s name that did not narrow the rows says so, when they come from more than one', async () => {
  // #1365: one document named narrows the rows to it (values-sweep3); two named do not, and the note says so
  const total = await real('T1 and NOA total income', WEI_TOTAL);
  assert.ok(total.notes.includes(EVERY_DOCUMENT), total.notes.join(' | '));
  // rows from one document, or no document named: not said
  assert.ok(!(await real('T1 net income', WEI_NET)).notes.includes(EVERY_DOCUMENT));
  assert.ok(!(await real('total income', WEI_TOTAL)).notes.includes(EVERY_DOCUMENT));
});

test('#1342 review: an owing row read as text is "not a plain amount", not "no amount read"', async () => {
  const text = await memory(sourceWith([fact('noa.row_balance_due', '1265.00'), fact('noa.row_amount_due', 'see statement')]), 'balance owing');
  assert.ok(text.notes.some((note) => note.startsWith('On NOA 2025, "Balance due" and "Amount due" are both what is owed, but one of them is not a plain amount.')), text.notes.join(' | '));
  assert.ok(!text.notes.some((note) => /no amount read|same debt|different amounts/.test(note)), text.notes.join(' | '));
});

const BN_NUMBER = String(1000 + 234);
test('#1342 review: BN glued to its number and a program account are refused; a count of billions is not', async () => {
  for (const line of [`BN${BN_NUMBER}`, `bn${BN_NUMBER}`, `BN#${BN_NUMBER}`, 'RT0001', `${BN_NUMBER}RT0001`, 'rt 0001', 'RC0002', 'her RT0001 please']) {
    assert.ok(asksForBusinessNumber(line), line);
    const source = sourceWith([fact('t2_schedule_50.business_number', 'stored')]);
    assert.deepEqual(await answerClientValues(source, { client: 'Test Person', line }), { found: 'business number', message: BUSINESS_NUMBER_NEVER_GIVEN }, line);
    assert.equal(source.reads, 0, line);
  }
  for (const line of ['5bn', '1.2 bn', 'three bn', 'two B.N.', 'art 0001', 'rt 2025']) assert.ok(!asksForBusinessNumber(line), line);
});
