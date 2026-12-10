// #1357 review: client_values never says back pieces of a SIN. Ways this could fail:
// - a SIN typed in pieces glued to letters ("a" + five digits, "b" + four digits) said back in the echo of the question,
//   because the number rule skipped any run that touched a letter
// - the same pieces in full-width or Arabic-Indic digits said back, because the number rule only knew 0 to 9
// - round 2: invisible signs (zero-width space or joiner, word joiner, soft hyphen) or joining marks (an accent, VS16)
//   between the digits, circled digits NFKC leaves alone, or pieces of one or two digits, rebuilding the SIN
// - a SIN in other digits not masked or not noted (SIN_LEFT_OUT), or a line code in other digits not read
// - a form's or schedule's name (T2125, BC428, Schedule 141) losing its number in the echo
// - a year or a line code glued to letters said back though it was never read as one
// - "next income" said "not on file" instead of "did not understand"
// - #1363: a CJK telegraph symbol (an hour, a day, a month) or a square unit, which shows digits but is no number
//   sign, said back as typed
// - #1363: a prefix of a used code, an old three-digit number for a company, or a used year glued to letters said back
// Also pinned here: two notices in one year are both listed for "reassessment".

process.env.WEALFLOW_MCP_DEMO = '';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A_NUMBER,
  answerClientValues,
  DEMO_VALUE_SOURCE,
  plainDigits,
  REASSESSMENT_READ,
  SIN_LEFT_OUT,
  strayNumbersOut,
  unusedDigits,
  withoutInvisible,
  type ClientValuesAnswer,
  type ValueSource,
} from '../src/client-values.ts';
import type { RawRecord } from '../src/crm.ts';

const NOW = new Date('2026-12-09T12:00:00Z');
const NOT_UNDERSTOOD = 'I did not understand ';
const SAYS_NOT_ON_FILE = /is on file for this client|has been read yet/;
const SIN_MASK = '***-***-***';

const clientAnswer = (answer: ClientValuesAnswer) => {
  assert.equal(answer.found, 'client', JSON.stringify(answer));
  return answer.found === 'client' ? answer : assert.fail('no client');
};
const demo = async (client: string, line: string) => clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client, line }, 20000, NOW));

// ---- a made-up SIN, built at run time, and the same digits in other scripts and shapes ----

const GROUPS = [String(700 + 31), String(500 + 82), String(600 + 49)];
const SIN = GROUPS.join('');
const FULL_WIDTH = 0xff10;
const ARABIC_INDIC = 0x0660;
const EXTENDED_ARABIC = 0x06f0;
const DEVANAGARI = 0x0966;
const inScript = (digits: string, zero: number): string => digits.replace(/[0-9]/g, (digit) => String.fromCodePoint(zero + Number(digit)));
// Circled and bracketed signs for 1 to 9 (the made-up SIN has no 0), each family by the sign before its "1":
// dingbat negative circled, dingbat circled sans-serif, dingbat negative circled sans-serif, parenthesized, with a
// full stop. NFKC leaves the first three alone and makes the last two more than one character.
const CIRCLED = [0x2775, 0x277f, 0x2789, 0x2473, 0x2487];
const circled = (digits: string, before: number): string => digits.replace(/[1-9]/g, (digit) => String.fromCodePoint(before + Number(digit)));
// Folded back to 0 to 9 here, on its own, so the check never leans on the code it checks: invisible signs and joining
// marks out, every number sign to its digits.
const ZEROS = [0x30, FULL_WIDTH, ARABIC_INDIC, EXTENDED_ARABIC, DEVANAGARI];
const fold = (text: string): string => [...text.replace(/[\p{Cf}\p{M}]/gu, '')].map((sign) => {
  const point = sign.codePointAt(0) ?? 0;
  const zero = ZEROS.find((one) => point >= one && point < one + 10);
  if (zero !== undefined) return String(point - zero);
  const before = CIRCLED.find((one) => point > one && point <= one + 9);
  if (before !== undefined) return String(point - before);
  return /\p{N}/u.test(sign) ? sign.normalize('NFKC').replace(/[^0-9]/g, '') : sign;
}).join('');
// Every SIN group, and every stretch of 4 digits of the SIN, that the answer says anywhere, in any of those shapes.
const sinPiecesIn = (answer: unknown, sin = SIN): string[] => {
  const said = fold(JSON.stringify(answer));
  const stretches = [...Array(sin.length - 3).keys()].map((at) => sin.slice(at, at + 4));
  return [...(sin === SIN ? GROUPS : []), ...stretches].filter((piece) => said.includes(piece));
};

const [FIRST, SECOND, THIRD] = GROUPS;
const FIVE = SIN.slice(0, 5);
const FOUR = SIN.slice(5);
const GLUED = [
  `a${FIVE} b${FOUR}`,
  `${FIVE}a ${FOUR}b`,
  `x${SIN.slice(0, 4)} x${SIN.slice(4)}`,
  `${FIVE}th ${FOUR}th`,
  `x${FIRST} and x${SECOND} and x${THIRD}`,
  `net income a${FIVE} b${FOUR}`,
];
const OTHER_DIGITS = [FULL_WIDTH, ARABIC_INDIC, EXTENDED_ARABIC, DEVANAGARI].flatMap((zero) => [
  GROUPS.map((group) => inScript(group, zero)).join(' and '),
  `x${inScript(FIVE, zero)} x${inScript(FOUR, zero)}`,
]);
// round 2, the reviewer's shapes: an invisible sign or a joining mark between the digits
const INVISIBLE = ['\u200b', '\u200d', '\u2060', '\u00ad', '\u0301', '\ufe0f'];
const between = (digits: string, sign: string): string => [...digits].join(sign);
const HIDDEN_SIGNS = INVISIBLE.flatMap((sign) => [
  `a${between(FIVE, sign)} b${between(FOUR, sign)}`,
  `${between(FIVE, sign)} and ${between(FOUR, sign)}`,
  GROUPS.map((group) => `x${between(group, sign)}`).join(' and '),
  between(SIN, sign),
]);
// circled digits, whole and in pieces
const CIRCLED_DIGITS = CIRCLED.flatMap((before) => [circled(SIN, before), `${circled(FIVE, before)} and ${circled(FOUR, before)}`]);
// pieces of one or two digits
const SMALL_PIECES = [
  `a ${between(FIVE, ' ')} b ${between(FOUR, ' ')}`,
  (SIN.match(/.{1,2}/g) ?? []).join(' '),
  (SIN.match(/.{1,2}/g) ?? []).map((piece) => `x${piece}`).join(' '),
  (SIN.match(/.{1,2}/g) ?? []).join(' and '),
  between(SIN, ', '),
];

test('#1357 review: SIN pieces glued to letters, in other digits, split by invisible signs or in small pieces are never said back, for a person or a company', async () => {
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    for (const line of [...GLUED, ...OTHER_DIGITS, ...HIDDEN_SIGNS, ...CIRCLED_DIGITS, ...SMALL_PIECES]) {
      const answer = await demo(client, line);
      const shown = JSON.stringify(line);
      assert.deepEqual(sinPiecesIn(answer), [], `${client} ${shown}: ${JSON.stringify(answer.notes)} ${answer.asked.line}`);
      assert.ok(answer.asked.line?.includes(A_NUMBER) || answer.asked.line?.includes(SIN_MASK), `${client} ${shown}: ${answer.asked.line}`);
      assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note)), `${client} ${shown}: ${answer.notes.join(' | ')}`);
    }
  }
  // the pieces glued to letters say what was not understood, with each word as "[a number]"
  const glued = await demo('Wei Chen', GLUED[0]);
  assert.ok(glued.notes[0].startsWith(`${NOT_UNDERSTOOD}"${A_NUMBER} ${A_NUMBER}".`), glued.notes.join(' | '));
  // a SIN with an invisible sign or a joining mark between every digit is masked and noted
  for (const sign of INVISIBLE) {
    const answer = await demo('Wei Chen', `${between(SIN, sign)} net income`);
    assert.ok(answer.notes.includes(SIN_LEFT_OUT), `${JSON.stringify(sign)}: ${answer.notes.join(' | ')}`);
  }
});

test('#1357 review: the words said back run the SIN mask themselves', async () => {
  // a SIN whose first four digits look like a year, typed 4 then 5: only the mask hides the year-shaped part
  const yearShaped = `${2000 + 19}${70000 + 3158}`;
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    const answer = await demo(client, `${yearShaped.slice(0, 4)}-${yearShaped.slice(4)} net income`);
    assert.deepEqual(sinPiecesIn(answer, yearShaped), [], `${client}: ${answer.asked.line} ${answer.notes.join(' | ')}`);
    assert.ok(answer.asked.line?.startsWith(SIN_MASK), `${client}: ${answer.asked.line}`);
  }
});

test('#1357 review: the number rule works a word at a time, in any digits, with a cap on the digits the read did not use', () => {
  for (const zero of ZEROS) {
    assert.equal(strayNumbersOut(`x${inScript(FIVE, zero)} ${inScript(FOUR, zero)}`), `${A_NUMBER} ${A_NUMBER}`, String(zero));
  }
  // any word with a number sign, of any length, is said as "[a number]"; #1365: a slip box of 1 to 3 digits right after
  // "box" is said back ("box 14"), within the cap
  assert.equal(strayNumbersOut('box 14'), 'box 14');
  assert.equal(strayNumbersOut('box 1400'), `box ${A_NUMBER}`);
  assert.equal(strayNumbersOut('14 box'), `${A_NUMBER} box`);
  assert.equal(strayNumbersOut(`${String.fromCodePoint(0x2473 + 1)} ${String.fromCodePoint(0x2776)} 7 q1`), `${A_NUMBER} ${A_NUMBER} ${A_NUMBER} ${A_NUMBER}`);
  // round 3: only numbers the read used are said back, as typed, in their own digits, and never counted; a line code
  // or a year shape the read did not use is never said back
  const used = (digits: string): boolean => ['15000', '26000', '2024', '2025'].includes(digits);
  assert.equal(strayNumbersOut(`${inScript('15000', ARABIC_INDIC)} and net income`, used), `${inScript('15000', ARABIC_INDIC)} and net income`);
  assert.equal(strayNumbersOut('15000 26000 2024 2025', used), '15000 26000 2024 2025');
  assert.equal(strayNumbersOut(`15000 26000 x${FIVE}`, used), `15000 26000 ${A_NUMBER}`);
  assert.equal(strayNumbersOut('15000 net income 2025'), `${A_NUMBER} net income ${A_NUMBER}`);
  // words the read did not use holding 8 number signs or more together, kept or said as "[a number]", are none of them
  // said back: 7 stay. A form's name counts.
  assert.equal(strayNumbersOut('T2125 and T776 2024', used), 'T2125 and T776 2024');
  assert.equal(strayNumbersOut('T2125 and T776 2024 x1', used), `${A_NUMBER} and ${A_NUMBER} 2024 ${A_NUMBER}`);
  assert.equal(strayNumbersOut('T2125 and T7760 2024', used), `${A_NUMBER} and ${A_NUMBER} 2024`);
  // invisible signs and joining marks beside a number are taken out; a mark inside a word of letters stays
  assert.equal(withoutInvisible(INVISIBLE.map((sign) => `1${sign}2`).join(' ')), INVISIBLE.map(() => '12').join(' '));
  assert.equal(withoutInvisible('cafe\u0301'), 'cafe\u0301');
});

test('#1357 review round 3: lines and years the read used are said back as typed; the rest is capped at 7 number signs', async () => {
  // the read used every number here: the echo says them back, as the notes and rows do
  for (const [client, line] of [['Wei Chen', 'line 15000 for Wei 2024'], ['Wei Chen', '15000 26000'], ['Wei Chen', 'net income 2022 2023 2024'],
    ['Wei Chen', 'T2125 and T776 2024'], ['Wei Chen', '15000 and net income 2024'], ['Wei Chen', '150 and 26000'], ['Wei Chen', '150 and 260 and 236'], ['Chen Holdings', '15000 26000']] as const) {
    const answer = await demo(client, line);
    assert.equal(answer.asked.line, line, `${client} ${line}`);
    assert.ok(!JSON.stringify(answer.notes).includes(A_NUMBER), `${client} ${line}: ${answer.notes.join(' | ')}`);
  }
  // the note never says the numbers were read as lines while hiding them
  const both = await demo('Wei Chen', '15000 26000');
  assert.ok(both.notes.includes('"15000 26000" was read as line 15000 (Total income) and line 26000 (Taxable income).'), both.notes.join(' | '));
  // 8 number signs the read did not use, with one of them said as "[a number]" or all of them kept, are none of them
  // said back: two year shapes and a digit (only the second is a year asked), two form names and a digit, three
  // schedules. The digits are made up, built here.
  const yearShape = String(1900 + 87);
  const yearAsked = String(2000 + 34);
  for (const [client, line, said] of [
    ['Wei Chen', `${yearShape} and ${yearAsked} and 5`, `${A_NUMBER} and ${yearAsked} and ${A_NUMBER}`],
    ['Chen Holdings', `${yearShape} and ${yearAsked} and 5`, `${A_NUMBER} and ${yearAsked} and ${A_NUMBER}`],
    ['Wei Chen', 'T2200 T1206 x3', `${A_NUMBER} ${A_NUMBER} ${A_NUMBER}`],
    ['Chen Holdings', 'sch 141 sch 302 sch 50', `sch ${A_NUMBER} sch ${A_NUMBER} sch ${A_NUMBER}`],
    ['Wei Chen', 'sch 141 sch 302 sch 50', `sch ${A_NUMBER} sch ${A_NUMBER} sch ${A_NUMBER}`],
  ] as const) {
    const answer = await demo(client, line);
    assert.equal(answer.asked.line, said, `${client} ${line}`);
    assert.ok(!JSON.stringify(answer.notes).includes(yearShape), `${client} ${line}: ${answer.notes.join(' | ')}`);
  }
  // the two form names alone, 8 digits, are not said back either; one of them alone is
  assert.equal((await demo('Wei Chen', 'T2200 T1206')).asked.line, `${A_NUMBER} ${A_NUMBER}`);
  assert.equal((await demo('Wei Chen', 'T2200 x3')).asked.line, `T2200 ${A_NUMBER}`);
  // a real line code the read did not look up as a line (it went to a words search) is not said back either: beside a
  // year asked it would make 9 digits. A made-up ask.
  const searched = String(10000 + 100);
  const person = await demo('Wei Chen', `${searched} ab ${yearAsked} 5`);
  assert.equal(person.asked.line, `${A_NUMBER} ab ${yearAsked} ${A_NUMBER}`);
  assert.ok(!JSON.stringify(person.notes).includes(searched), person.notes.join(' | '));
  // for a company the same code is a T1 code its note names, so it is a number the read used, said back with the note
  const company = await demo('Chen Holdings', `${searched} ab ${yearAsked} 5`);
  assert.equal(company.asked.line, `${searched} ab ${yearAsked} ${A_NUMBER}`);
  assert.ok(company.notes[0].startsWith(`${searched} is a T1 line code`), company.notes.join(' | '));
  // the cap is decided once: the words in the notes and the line asked never differ in what they hide
  const capped = await demo('Wei Chen', `T2200 T1206 ${yearAsked}`);
  assert.equal(capped.asked.line, `${A_NUMBER} ${A_NUMBER} ${yearAsked}`);
  assert.ok(capped.notes[0].startsWith(`${NOT_UNDERSTOOD}"${A_NUMBER} ${A_NUMBER}"`), capped.notes.join(' | '));
});

test('#1357 review: only a sign NFKC makes exactly one plain digit, or a decimal digit, is read as a digit', () => {
  // folded: superscript two, circled one, full-width seven, Arabic-Indic three
  assert.equal(plainDigits(`${String.fromCodePoint(0xb2)}${String.fromCodePoint(0x2460)}${String.fromCodePoint(0xff17)}${String.fromCodePoint(0x663)}`), '2173');
  // not folded: circled twenty, parenthesized one, one with a full stop, dingbat circled ones, circled zero
  const kept = [0x2473, 0x2474, 0x2488, 0x2776, 0x2780, 0x278a, 0x24ff].map((point) => String.fromCodePoint(point)).join(' ');
  assert.equal(plainDigits(kept), kept);
});

test('#1357 review: a SIN in full-width or Arabic-Indic digits is masked and noted exactly like a plain one', async () => {
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    const plain = await demo(client, `${GROUPS.join('-')} net income`);
    for (const zero of [FULL_WIDTH, ARABIC_INDIC, DEVANAGARI]) {
      for (const sin of [inScript(SIN, zero), inScript(GROUPS.join('-'), zero)]) {
        const answer = await demo(client, `${sin} net income`);
        assert.ok(answer.notes.includes(SIN_LEFT_OUT), `${client} ${sin}: ${answer.notes.join(' | ')}`);
        assert.deepEqual(sinPiecesIn(answer), [], `${client} ${sin}`);
        assert.deepEqual(answer.rows, plain.rows, `${client} ${sin}`);
      }
    }
  }
  // a line code in Arabic-Indic or Devanagari digits is read as that line, the same as in 0 to 9
  const plainLine = await demo('Wei Chen', '23600');
  assert.ok(plainLine.rows.length > 0 && plainLine.rows.every((row) => row.line === '23600'), JSON.stringify(plainLine.rows));
  for (const zero of [ARABIC_INDIC, DEVANAGARI]) {
    const answer = await demo('Wei Chen', inScript('23600', zero));
    assert.deepEqual(answer.rows, plainLine.rows, answer.notes.join(' | '));
    assert.equal(answer.asked.line, '23600');
  }
  // and a year passed in those digits is that year
  const year = clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, { client: 'Wei Chen', line: 'net income', year: inScript('2025', ARABIC_INDIC) }, 20000, NOW));
  assert.deepEqual(year.asked.years, [2025]);
  // a superscript after a line code is no line code: never said back
  assert.equal((await demo('Wei Chen', `15000${String.fromCodePoint(0xb2)}`)).asked.line, A_NUMBER);
});

test('#1357 review: a form\'s or a schedule\'s name keeps its number; anything else with a number does not', async () => {
  // T1 page kinds (BC428) are form names too
  for (const [client, line] of [['Wei Chen', 'T2125'], ['Wei Chen', 'T5008 slip'], ['Wei Chen', 'RC62'], ['Wei Chen', 'T1135'], ['Wei Chen', 'BC428'], ['Wei Chen', 'T4'], ['Chen Holdings', 'Schedule 50'], ['Chen Holdings', 'schedule 141'], ['Chen Holdings', 'Sch. 141'], ['Wei Chen', 'net income 2025']] as const) {
    assert.equal((await demo(client, line)).asked.line, line, `${client} ${line}`);
  }
  // the words said back lose their invisible signs first, so a form's name split by one is still that name
  assert.equal((await demo('Wei Chen', `T21${INVISIBLE[0]}25`)).asked.line, 'T2125');
  // round 3: a year split by one is no year the read used (the read keeps the sign), so it is not said back
  assert.equal((await demo('Wei Chen', `net income 20${INVISIBLE[2]}25`)).asked.line, `net income ${A_NUMBER}`);
  // a number after "schedule" that is no schedule, or written with leading zeros, is not said back
  assert.equal((await demo('Chen Holdings', `schedule ${FIRST}`)).asked.line, `schedule ${A_NUMBER}`);
  assert.equal((await demo('Chen Holdings', 'sch 0050')).asked.line, `sch ${A_NUMBER}`);
  assert.equal((await demo('Chen Holdings', 'schedule 0141')).asked.line, `schedule ${A_NUMBER}`);
  // a schedule's number without "schedule" before it is not said back
  assert.equal((await demo('Chen Holdings', '141')).asked.line, A_NUMBER);
  // #1365: a slip box is said back
  assert.equal((await demo('Wei Chen', 'box 14')).asked.line, 'box 14');
  // a year or a real line code glued to letters was never read as one, so it is not said back; #1365: "FY" glued to
  // a year is that year, so it is said back
  assert.equal((await demo('Wei Chen', 'fy2025 net income')).asked.line, 'fy2025 net income');
  assert.equal((await demo('Wei Chen', 'xy2025 net income')).asked.line, `${A_NUMBER} net income`);
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    assert.equal((await demo(client, 'a15000')).asked.line, A_NUMBER, client);
    assert.equal((await demo(client, '15000x')).asked.line, A_NUMBER, client);
  }
});

test('#1357 review: a company\'s T1 codes are said back only as the T1 note names them, never otherwise', async () => {
  // an old three-digit T1 number (101 is line 10100) that is no T2 line: for a person it is read, for a company it is
  // "[a number]"
  assert.equal((await demo('Wei Chen', '101')).asked.line, '101');
  const company = await demo('Chen Holdings', '101');
  assert.equal(company.asked.line, A_NUMBER);
  assert.ok(!JSON.stringify(company.notes).includes('101'), company.notes.join(' | '));
  assert.ok(company.notes[0].startsWith(`${NOT_UNDERSTOOD}the number asked: no line has that code.`), company.notes.join(' | '));
  // a T1 code glued to letters, beside words
  const glued = await demo('Chen Holdings', 'x15000 net income');
  assert.ok(!JSON.stringify({ notes: glued.notes, asked: glued.asked }).includes('15000'), glued.notes.join(' | '));
  // a T1 code on its own is named as one, as before
  assert.ok((await demo('Chen Holdings', '15000')).notes[0].startsWith('15000 is a T1 line code'));
});

test('#1357 review: "next income" and "next year income" are not understood, never "not on file", and never a typo', async () => {
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    // #1365: "next year" gives its own note (see values-sweep3), so only "next" without "year" is here
    for (const line of ['next income', 'next net income', 'next']) {
      const answer = await demo(client, line);
      assert.deepEqual(answer.rows, [], `${client} ${line}`);
      // "next" alone, or with "year" (no value word left), is the whole of what was not understood
      const which = line === 'next' ? '' : ' (the word "next")';
      assert.ok(answer.notes[0].startsWith(`${NOT_UNDERSTOOD}"${line}"${which}.`), `${client} ${line}: ${answer.notes.join(' | ')}`);
      assert.ok(!answer.notes.some((note) => SAYS_NOT_ON_FILE.test(note) || note.includes('taking "')), `${client} ${line}: ${answer.notes.join(' | ')}`);
    }
  }
  // a value a notice holds for the year after is a value: found for a person, "not on file" for a company with none
  const person = await demo('Wei Chen', 'RRSP limit next year');
  assert.ok(person.rows.length > 0, person.notes.join(' | '));
  const company = await demo('Chen Holdings', 'RRSP limit next year');
  assert.ok(company.notes.some((note) => SAYS_NOT_ON_FILE.test(note)), company.notes.join(' | '));
  assert.ok(!company.notes.some((note) => note.startsWith(NOT_UNDERSTOOD)), company.notes.join(' | '));
});

// ---- two notices for one year ----

const idOf = (head: string, count: number): string => `${head}-0000-4000-8000-${String(count).padStart(12, '0')}`;
const PERSON = idOf('aaaaaaaa', 58);
const NOTICE = idOf('dddddddd', 58);
const SECOND_NOTICE = idOf('dddddddd', 59);
const OLDER_NOTICE = idOf('dddddddd', 60);
let made = 0;
const fact = (fieldName: string, value: string, document: string, year: number): RawRecord => ({
  id: idOf('eeeeeeee', ++made),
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
const sourceWith = (facts: RawRecord[], documents: RawRecord[]): ValueSource => {
  const record = { id: PERSON, name: { firstName: 'Test', lastName: 'Person' }, city: 'X' };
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

test('#1357 review: two notices for the same year are both listed for "reassessment"; an older year is not', async () => {
  const source = sourceWith(
    [fact('noa.net_income', '500.00', NOTICE, 2025), fact('noa.net_income', '450.00', SECOND_NOTICE, 2025), fact('noa.net_income', '400.00', OLDER_NOTICE, 2024)],
    [
      { id: NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' },
      { id: SECOND_NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' },
      { id: OLDER_NOTICE, documentFamily: 'NOA', year: 2024, status: 'READY' },
    ],
  );
  const answer = clientAnswer(await answerClientValues(source, { client: 'Test Person', line: 'reassessment' }, 20000, NOW));
  assert.deepEqual(answer.rows.map((row) => `${row.document} ${row.value}`).sort(), ['NOA 2025 $450', 'NOA 2025 $500']);
  assert.ok(answer.notes.some((note) => note.startsWith(REASSESSMENT_READ) && note.includes('check the notice\'s date with the advisor')), answer.notes.join(' | '));
});

test('#1357 review: a number of one or two digits is never said back, though this client has stored a field with it', async () => {
  const source = sourceWith(
    [fact('t4.box_14_employment_income', '700.00', NOTICE, 2025), fact('noa.net_income', '500.00', NOTICE, 2025)],
    [{ id: NOTICE, documentFamily: 'NOA', year: 2025, status: 'READY' }],
  );
  const answer = clientAnswer(await answerClientValues(source, { client: 'Test Person', line: 'box 14' }, 20000, NOW));
  assert.deepEqual(answer.rows.map((row) => row.value), ['$700']);
  // #1365: a slip box is said back
  assert.equal(answer.asked.line, 'box 14');
});

// ---- #1363: polish from the #1361 review ----

// A symbol that is no number sign but shows digits once NFKC reads it: the telegraph hours (0 to 24, U+3358 on), days
// (1 to 31, U+33E0 on) and months (1 to 12, U+32C0 on), and a square unit ("mm2", U+339F).
const HOUR = (digit: number): string => String.fromCodePoint(0x3358 + digit);
const DAY = (day: number): string => String.fromCodePoint(0x33e0 + day - 1);
const MONTH = (month: number): string => String.fromCodePoint(0x32c0 + month - 1);
const SQUARE_MM = String.fromCodePoint(0x339f);

test('#1363: a symbol whose NFKC form shows a digit is a number: never said back, and its digits count toward the cap', async () => {
  // each kind of symbol on its own is "[a number]"
  assert.equal(strayNumbersOut(`${HOUR(1)} ${DAY(1)} ${MONTH(1)} ${SQUARE_MM}`), [1, 2, 3, 4].map(() => A_NUMBER).join(' '));
  // glued to letters or to digits, the whole word is "[a number]"
  assert.equal(strayNumbersOut(`T${HOUR(2)} 1${DAY(3)}`), `${A_NUMBER} ${A_NUMBER}`);
  // its digits count: the last day of a month shows two
  assert.equal(unusedDigits(DAY(31)), 2);
  assert.equal(unusedDigits(`${HOUR(7)}${HOUR(3)}${HOUR(1)}`), 3);
  // a form's name (4 digits) beside one day symbol (2) stays under the cap; beside two of them (8) it does not
  assert.equal(strayNumbersOut(`T2125 ${DAY(31)}`), `T2125 ${A_NUMBER}`);
  assert.equal(strayNumbersOut(`T2125 ${DAY(31)}${DAY(31)}`), `${A_NUMBER} ${A_NUMBER}`);
  // the made-up SIN in telegraph hours, whole, in groups, or one symbol a word, glued to letters or not: no symbol
  // typed comes back anywhere in the answer, for a person or a company
  const hours = (digits: string): string => [...digits].map((digit) => HOUR(Number(digit))).join('');
  const days = (digits: string): string => [...digits].map((digit) => DAY(Number(digit))).join('');
  for (const client of ['Wei Chen', 'Chen Holdings']) {
    for (const typed of [hours(SIN), GROUPS.map(hours).join(' '), [...SIN].map((digit) => HOUR(Number(digit))).join(' '), `a${hours(FIVE)} b${hours(FOUR)}`, `net income ${days(SIN)}`, GROUPS.map(days).join('-')]) {
      const answer = await demo(client, typed);
      const said = JSON.stringify(answer);
      assert.ok(![...typed].some((sign) => /[㍘-㏿]/u.test(sign) && said.includes(sign)), `${client} ${JSON.stringify(typed)}: ${answer.asked.line} ${answer.notes.join(' | ')}`);
      assert.ok(answer.asked.line?.includes(A_NUMBER), `${client} ${JSON.stringify(typed)}: ${answer.asked.line}`);
    }
  }
});

// #1373: a number sign that NFKC makes into two digits (circled, bracketed or full-stop twenty: U+2473, U+2487, U+249B)
const TWENTIES = [0x2473, 0x2487, 0x249b].map((point) => String.fromCodePoint(point));
const CIRCLED_ONE = String.fromCodePoint(0x2460);

test('#1373: a number sign NFKC makes into two digits counts as two toward the cap, like a symbol', () => {
  for (const twenty of TWENTIES) {
    assert.equal(unusedDigits(twenty), 2, twenty.normalize('NFKC'));
    // a form's name (4 digits) beside one of them (2) stays under the cap; beside two of them (8) it does not
    assert.equal(strayNumbersOut(`T2125 ${twenty}`), `T2125 ${A_NUMBER}`);
    assert.equal(strayNumbersOut(`T2125 ${twenty}${twenty}`), `${A_NUMBER} ${A_NUMBER}`);
  }
  // a sign NFKC makes into one digit is still one
  assert.equal(unusedDigits(CIRCLED_ONE), 1);
});

test('#1363: a prefix of a used code is not used; the old three-digit rule is for people only; a used year glued to letters is hidden', async () => {
  // a prefix of a code the read used is no code the read used ("1500" and "15" are not 15000), and the same for a year
  const used = (digits: string): boolean => ['15000', '2025'].includes(digits);
  assert.equal(strayNumbersOut('1500 15 15000 202 2025', used), `${A_NUMBER} ${A_NUMBER} 15000 ${A_NUMBER} 2025`);
  // a company asking a T1 code: the code its note names comes back, a prefix of it does not
  const prefix = await demo('Chen Holdings', '15000 and 1500');
  assert.equal(prefix.asked.line, `15000 and ${A_NUMBER}`);
  assert.equal((await demo('Wei Chen', 'net income 2025 and 20')).asked.line, `net income 2025 and ${A_NUMBER}`);
  // the old three-digit number of a line (its first three digits) is said back for a person, whose read uses it,
  // never for a company, though its note names the five-digit code
  const oldOf = (code: string): string => code.slice(0, 3);
  const net = '23600';
  assert.equal((await demo('Wei Chen', `${net} ${oldOf(net)}`)).asked.line, `${net} ${oldOf(net)}`);
  for (const code of ['15000', '10100']) {
    const company = await demo('Chen Holdings', `${code} and ${oldOf(code)}`);
    assert.equal(company.asked.line, `${code} and ${A_NUMBER}`, code);
    assert.ok(company.notes[0].startsWith(`${code} is a T1 line code`), company.notes.join(' | '));
  }
  // a year glued to letters is hidden even when that same year is asked, by the year box or in the words
  // (#1365: "FY" before a year is a year word the read uses, so "fy2025" is said back; any other letters still hide it)
  const asked = { client: 'Wei Chen', line: 'xy2025 net income', year: '2025' };
  const passed = clientAnswer(await answerClientValues(DEMO_VALUE_SOURCE, asked, 20000, NOW));
  assert.deepEqual(passed.asked.years, [2025]);
  assert.equal(passed.asked.line, `${A_NUMBER} net income`);
  for (const line of ['net income 2025 xy2025', 'net income 2025 2025x']) {
    const answer = await demo('Wei Chen', line);
    assert.deepEqual(answer.asked.years, [2025], line);
    assert.equal(answer.asked.line, `net income 2025 ${A_NUMBER}`, line);
  }
});
