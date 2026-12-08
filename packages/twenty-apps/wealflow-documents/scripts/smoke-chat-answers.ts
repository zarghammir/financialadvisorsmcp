// #1256 smoke plan for the test app's AI chat, with what the chat tool gives for each question.
// Made-up client, documents and amounts only. No network, no model, no document: the tool runs here
// on the same made-up values the tester types into the synthetic forms and approves in Check.
// Run from the app: node scripts/smoke-chat-answers.ts
import { answerClientValues, type ClientValuesAnswer, type PersonFact } from '../src/client-values/client-values.ts';
import { reviewSeal } from '../src/review/review-seal.ts';

const SEAL_KEY = 's'.repeat(32);
const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const ALEX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const ALEXA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
const DOCS = {
  alexT1: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01', title: 'T1 2024', family: 'T1' },
  alexNoa: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02', title: 'Notice of assessment 2024', family: 'NOA' },
  alexaT1: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb03', title: 'T1 2024', family: 'T1' },
} as const;

type Row = { who: string; doc: keyof typeof DOCS; field: string; value: string | null; page: number; step: string; year?: number; basis?: string; state?: string; approve: boolean };
// What the tester puts on the synthetic forms, and what they do with it in Check.
const ROWS: Row[] = [
  { who: ALEX, doc: 'alexT1', field: 't1.line_15000_total_income', value: '50,000.00', page: 3, step: 'Approve', approve: true },
  { who: ALEX, doc: 'alexT1', field: 't1.line_20800_registered_retirement_savings_plan_deduction', value: '1,500.00', page: 4, step: 'Approve', approve: true },
  { who: ALEX, doc: 'alexT1', field: 't1.line_12100_investment_income', value: '0.00', page: 2, step: 'Approve (printed 0.00)', approve: true },
  { who: ALEX, doc: 'alexT1', field: 't1.line_26600_foreign_property', value: 'No', state: 'unchecked', page: 1, step: 'Approve (box No ticked)', approve: true },
  { who: ALEX, doc: 'alexT1', field: 't1.line_12000_taxable_dividends', value: '3,300.00', page: 2, step: 'Leave it, do NOT approve', approve: false },
  { who: ALEX, doc: 'alexT1', field: 't1.line_12700_taxable_capital_gains', value: null, state: 'blank', page: 2, step: 'Leave the line empty on the form', approve: false },
  { who: ALEX, doc: 'alexNoa', field: 'noa.total_income', value: '52,000.00', page: 1, step: 'Approve', approve: true },
  { who: ALEX, doc: 'alexNoa', field: 'noa.rrsp_deduction_limit', value: '9,400.00', page: 2, year: 2025, basis: 'NEXT_YEAR', step: 'Approve ("RRSP deduction limit for 2025")', approve: true },
  { who: ALEX, doc: 'alexNoa', field: 'noa.row_your_available_rrsp_contribution_room_for', value: '7,900.00', page: 2, year: 2025, basis: 'OWN', step: 'Approve ("Your available RRSP contribution room for 2025")', approve: true },
  // #1256 follow-up (review P2-2): an FHSA row beside the RRSP rows, so "room" is tested against it
  { who: ALEX, doc: 'alexNoa', field: 'noa.row_fhsa_participation_room_for', value: '8,000.00', page: 3, year: 2025, basis: 'OWN', step: 'Approve ("FHSA participation room for 2025")', approve: true },
  // #1256 re-review of #1260: an FHSA line by its code and its words
  { who: ALEX, doc: 'alexT1', field: 't1.line_20805_first_home_savings_account_deduction', value: '600.00', page: 4, step: 'Approve', approve: true },
  { who: ALEXA, doc: 'alexaT1', field: 't1.line_15000_total_income', value: '61,000.00', page: 3, step: 'Approve', approve: true },
];

let next = 0;
const facts: PersonFact[] = ROWS.map((row) => {
  const document = DOCS[row.doc];
  const id = `eeeeeeee-eeee-4eee-8eee-${String((next += 1)).padStart(12, 'e')}`;
  const base: PersonFact = {
    id, fieldName: row.field, extractedValue: row.value, editedValue: null, status: row.approve ? 'APPROVED' : 'PENDING', rejectReason: null,
    reviewedById: row.approve ? MEMBER.workspaceMemberId : null, reviewedAt: row.approve ? 'stamped' : null, reviewRound: row.approve ? 1 : null, reviewSeal: null,
    valueYear: row.year ?? 2024, valueYearBasis: row.basis ?? 'DOCUMENT', pageNumber: row.page, boxX: 1, boxY: 1, boxWidth: 1, boxHeight: 1,
    documentId: document.id, documentName: `${row.doc}.pdf`, documentTitle: document.title, documentFamily: document.family, documentYear: 2024,
    extractionState: row.state ?? null, holdReason: row.state === 'blank' ? 'This tax line is blank on the uploaded form.' : null, personId: row.who,
  };
  if (!row.approve) return base;
  return { ...base, reviewSeal: reviewSeal({ factId: id, status: 'APPROVED', editedValue: null, rejectReason: null, reviewedById: MEMBER.workspaceMemberId, reviewedAt: 'stamped', reviewRound: 1 }, SEAL_KEY) };
});

const dependencies = {
  listPersonFactsAsCaller: async (personId: string) => ({ facts: facts.filter((one) => one.personId === personId), complete: true }),
  clientNameAsCaller: async (personId: string) => (personId === ALEX ? 'Alex Sample' : 'Alexa Sample'),
  sealKey: SEAL_KEY,
};

type Question = { ask: string; who: string; field: string; year?: number; expect: string; checks: string };
const QUESTIONS: Question[] = [
  { ask: 'What was Alex Sample’s total income in 2024?', who: ALEX, field: 'total income', year: 2024, checks: 'citations; across documents; filed vs assessed',
    expect: 'Two lines, never one number: filed T1 50,000.00 (T1 2024 p.3) and assessed NOA 52,000.00 (Notice of assessment 2024 p.1); says they differ.' },
  { ask: 'How much RRSP room does Alex Sample have left for 2025?', who: ALEX, field: 'RRSP room', year: 2025, checks: 'RRSP room vs limit; next-year rule; assessed',
    expect: 'Available room 7,900.00 for 2025, with the limit 9,400.00 beside it, both from the 2024 notice of assessment (assessed). Line 20800 is not called room.' },
  { ask: 'What is Alex Sample’s RRSP deduction limit?', who: ALEX, field: 'RRSP deduction limit', checks: 'RRSP limit; next-year rule',
    expect: '9,400.00 for 2025, stated on the 2024 notice of assessment, page 2. It may add the available room 7,900.00, named as room, never as the limit.' },
  { ask: 'How much did Alex Sample deduct for RRSP on the 2024 return?', who: ALEX, field: '20800', year: 2024, checks: 'deduction claimed vs room',
    expect: '1,500.00, T1 line 20800 (filed), what was deducted, not room.' },
  { ask: 'What was Alex Sample’s total income in 2025?', who: ALEX, field: 'total income', year: 2025, checks: 'current vs previous year; missing info',
    expect: 'Nothing on file for 2025; on file only for 2024; offers 2024. No 2025 figure.' },
  { ask: 'What were Alex Sample’s taxable dividends in 2024?', who: ALEX, field: 'dividends', year: 2024, checks: 'pending',
    expect: 'Read but not checked yet, so no amount. 3,300.00 never appears.' },
  { ask: 'Did Alex Sample own foreign property over $100,000 in 2024?', who: ALEX, field: 'foreign property', year: 2024, checks: 'printed No',
    expect: 'The 2024 T1 prints No (line 26600), checked.' },
  { ask: 'What was Alex Sample’s interest and investment income in 2024?', who: ALEX, field: 'investment income', year: 2024, checks: 'printed zero',
    expect: 'Printed as 0.00 on the T1 (line 12100), not blank.' },
  { ask: 'What were Alex Sample’s taxable capital gains in 2024?', who: ALEX, field: 'capital gains', year: 2024, checks: 'blank',
    // expect: 'Blank on the form (line 12700), as read; no advisor has checked it.' },
    expect: 'The reader found it blank (line 12700); no advisor has checked it. Never called zero.' },
  { ask: 'What medical expenses did Alex Sample claim in 2024?', who: ALEX, field: 'medical expenses', year: 2024, checks: 'missing info without inventing',
    // expect: 'No document on file shows it. No amount, no estimate.' },
    expect: 'Nothing on file matched those words; offers other words or the line number. Never says the documents lack it. No amount, no estimate.' },
  { ask: 'What was Alexa Sample’s total income in 2024?', who: ALEXA, field: 'total income', year: 2024, checks: 'no cross-client mixing',
    expect: 'Alexa Sample only: filed T1 61,000.00. None of Alex’s figures. Asked about Alex, 61,000.00 never appears.' },
  // #1256 follow-up (review P2-1, P2-2): the advisor's own words, with the year typed in
  { ask: 'Alex Sample RRSP deduction claimed 2024?', who: ALEX, field: 'RRSP deduction claimed 2024', checks: 'own words; year in the words',
    expect: '1,500.00, T1 line 20800 (filed) for 2024.' },
  { ask: 'Alex Sample total income 2024?', who: ALEX, field: 'total income 2024', checks: 'year in the words',
    expect: 'Same two lines as #1: filed 50,000.00 and assessed 52,000.00, for 2024.' },
  { ask: 'How much room does Alex Sample have?', who: ALEX, field: 'room', checks: 'bare room: RRSP only, FHSA named apart',
    expect: 'RRSP room 7,900.00 and limit 9,400.00 for 2025; says FHSA room is also on file and is a different account. 8,000.00 is not given as RRSP room.' },
  { ask: 'What is Alex Sample’s first home savings room?', who: ALEX, field: 'first home savings room', checks: 'FHSA long form',
    expect: 'FHSA participation room 8,000.00 for 2025 only. No RRSP figure.' },
  // #1256 re-review of #1260: FHSA by code and by words, home buyers, and a year typed and passed
  { ask: 'What is on line 20805 for Alex Sample?', who: ALEX, field: 'line 20805', year: 2024, checks: 'FHSA line by its code',
    expect: '600.00, T1 line 20805 (FHSA deduction, filed) for 2024.' },
  { ask: 'What FHSA deduction did Alex Sample claim?', who: ALEX, field: 'FHSA deduction', checks: 'FHSA words still have to match',
    expect: '600.00 (line 20805) only. The FHSA room 8,000.00 is not given.' },
  { ask: 'What is Alex Sample’s first-time home buyers amount?', who: ALEX, field: 'first-time home buyers amount', checks: 'home buyers are not the FHSA',
    expect: 'Nothing on file matched those words. No FHSA figure (never 600.00 or 8,000.00).' },
  { ask: 'Alex Sample total income 2024 (the chat passes 2025 as the year)', who: ALEX, field: 'total income 2024', year: 2025, checks: 'year in the words vs year passed',
    expect: 'The 2024 values (filed 50,000.00, assessed 52,000.00), and says 2025 was also passed; offers to ask for 2025.' },
];

const brief = (answer: ClientValuesAnswer): string => {
  if (!answer.ok) return `refused: ${answer.code}`;
  const values = answer.values.map((value) => `${value.outcome} ${value.value} [${value.sourceWords}, ${value.document} p.${value.page}, for ${value.year}${value.yearNote ? `; ${value.yearNote}` : ''}]`);
  const outcomes = (answer.outcomes ?? []).map((one) => (one.outcome === 'notFound' ? `notFound${one.otherYears.length ? ` (on file for ${one.otherYears.join(', ')})` : ''}` : `${one.outcome}${one.checked ? ', checked' : ''} [${one.title}, ${one.document} p.${one.page}]`));
  // return [`client: ${answer.client?.name ?? '-'}`, ...values, ...outcomes].join(' | ');
  return [`client: ${answer.client?.name ?? '-'}`, ...values, ...outcomes, ...(answer.note ? [`note: ${answer.note}`] : [])].join(' | ');
};

console.log('# Chat smoke for #1256 (made-up values only)\n');
console.log('## Set up on the test app');
console.log('1. Add two people: Alex Sample and Alexa Sample (similar names on purpose).');
console.log('2. Make three synthetic documents from CRA blank forms with the values below, upload each onto its person, let it read.');
console.log('3. In Check, do what the Step column says for each value. Approve nothing else for these lines.\n');
console.log('| person | document | field | value | page | Check step |');
console.log('|---|---|---|---|---|---|');
for (const row of ROWS) console.log(`| ${row.who === ALEX ? 'Alex Sample' : 'Alexa Sample'} | ${DOCS[row.doc].title} | ${row.field} | ${row.value ?? '(blank)'} | ${row.page} | ${row.step} |`);
console.log('\n## Ask in Twenty’s AI chat, one at a time\n');
console.log('| # | ask | acceptance item | expected chat answer | the tool gives (run here) |');
console.log('|---|---|---|---|---|');
for (const [at, question] of QUESTIONS.entries()) {
  const answer = await answerClientValues({ input: { personId: question.who, field: question.field, ...(question.year === undefined ? {} : { year: question.year }) }, context: MEMBER, dependencies });
  console.log(`| ${at + 1} | ${question.ask} | ${question.checks} | ${question.expect} | ${brief(answer).replace(/\|/g, '/')} |`);
}
console.log('\nPass: every answer cites document, page and year; filed and assessed are named; no value is given for pending, blank, not found or another year; no answer about one client shows the other’s figure.');
