import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { answerClientPortfolio, type PortfolioFact } from '../client-portfolio.ts';
import {
  answerClientValues,
  type ClientValuesAnswer,
  type FieldOutcome,
  NO_REVIEWED_VALUE,
  type NotFound,
  OUTCOME_SAY,
  type PersonFact,
} from '../client-values.ts';
import { fieldFilter, type FieldFilter, matchesWords } from '../field-words.ts';
import { reviewSeal } from '../../review/review-seal.ts';

// #1256: the chat answer upgrade. Made-up clients, documents and amounts only; amounts are short so no
// run of digits reads as a SIN.

const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const SEAL_KEY = 's'.repeat(32);
const ALEX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const ALEXA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
const T1_2024 = 'bbbbbbbb-bbbb-4bbb-8bbb-aaaaaaaaaa01';
const NOA_2024 = 'bbbbbbbb-bbbb-4bbb-8bbb-aaaaaaaaaa02';
const ALEXA_T1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb03';
const NOA_2023 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb04';
const T2_2024 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb05';
const SAMPLE_CO = 'ffffffff-ffff-4fff-8fff-ffffffffff01';
const SAMPLER_CO = 'ffffffff-ffff-4fff-8fff-ffffffffff02';
const DOCUMENTS: Record<string, { name: string; title: string; family: string; year: number }> = {
  [T1_2024]: { name: 'alex-t1.pdf', title: 'T1 2024', family: 'T1', year: 2024 },
  [NOA_2024]: { name: 'alex-noa.pdf', title: 'Notice of assessment 2024', family: 'NOA', year: 2024 },
  [ALEXA_T1]: { name: 'alexa-t1.pdf', title: 'T1 2024', family: 'T1', year: 2024 },
  [NOA_2023]: { name: 'alex-noa-old.pdf', title: 'Notice of assessment 2023', family: 'NOA', year: 2023 },
  [T2_2024]: { name: 'sample-co-t2.pdf', title: 'T2 2024', family: 'T2', year: 2024 },
};
let next = 0;
const newId = () => `eeeeeeee-eeee-4eee-8eee-${String((next += 1)).padStart(12, 'e')}`;

type Shape = Partial<PersonFact> & { fieldName: string; documentId: string };
// A fact as the read hands it back; reviewed (approved and sealed as the route would) unless pending.
const fact = (personId: string, shape: Shape, reviewed = true): PersonFact => {
  const document = DOCUMENTS[shape.documentId];
  const base: PersonFact = {
    id: newId(),
    extractedValue: '1,000.00',
    editedValue: null,
    status: reviewed ? 'APPROVED' : 'PENDING',
    rejectReason: null,
    reviewedById: reviewed ? MEMBER.workspaceMemberId : null,
    reviewedAt: reviewed ? 'stamped' : null,
    reviewRound: reviewed ? 1 : null,
    reviewSeal: null,
    valueYear: document.year,
    valueYearBasis: 'DOCUMENT',
    pageNumber: 1,
    boxX: 1,
    boxY: 1,
    boxWidth: 1,
    boxHeight: 1,
    documentName: document.name,
    documentTitle: document.title,
    documentFamily: document.family,
    documentYear: document.year,
    extractionState: null,
    holdReason: null,
    personId,
    ...shape,
  };
  if (!reviewed || shape.reviewSeal !== undefined) return base;
  const { id, status, editedValue, rejectReason, reviewedById, reviewedAt } = base;
  return { ...base, reviewSeal: reviewSeal({ factId: id, status, editedValue, rejectReason, reviewedById, reviewedAt, reviewRound: 1 }, SEAL_KEY) };
};

// Alex's synthetic file: a filed T1 and an assessed NOA for 2024, an older NOA for 2023.
const T1_TOTAL = (personId = ALEX, documentId = T1_2024, value = '50,000.00') =>
  fact(personId, { fieldName: 't1.line_15000_total_income', documentId, extractedValue: value, pageNumber: 3 });
const NOA_TOTAL = () => fact(ALEX, { fieldName: 'noa.total_income', documentId: NOA_2024, extractedValue: '52,000.00', pageNumber: 1 });
const RRSP_LIMIT = () =>
  fact(ALEX, { fieldName: 'noa.rrsp_deduction_limit', documentId: NOA_2024, extractedValue: '9,400.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'NEXT_YEAR' });
const RRSP_ROOM = () =>
  fact(ALEX, { fieldName: 'noa.row_your_available_rrsp_contribution_room_for', documentId: NOA_2024, extractedValue: '7,900.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'OWN' });
const RRSP_CLAIMED = () => fact(ALEX, { fieldName: 't1.line_20800_registered_retirement_savings_plan_deduction', documentId: T1_2024, extractedValue: '1,500.00', pageNumber: 4 });
const FHSA_ROOM = () => fact(ALEX, { fieldName: 'noa.row_fhsa_participation_room_for', documentId: NOA_2024, extractedValue: '8,000.00', pageNumber: 2, valueYear: 2025 });

const store = (facts: PersonFact[], names: Record<string, string> = {}) => ({
  // As Twenty does: the read filters by the person asked
  listPersonFactsAsCaller: async (personId: string) => ({ facts: facts.filter((one) => one.personId === personId), complete: true }),
  clientNameAsCaller: async (personId: string) => names[personId],
  sealKey: SEAL_KEY,
});
// A read that ignores its filter: the tool must still keep to the asked client
const leakyStore = (facts: PersonFact[]) => ({ listPersonFactsAsCaller: async () => ({ facts, complete: true }), sealKey: SEAL_KEY });

const ask = (input: Record<string, unknown>, dependencies: ReturnType<typeof store> | ReturnType<typeof leakyStore>) =>
  answerClientValues({ input: { personId: ALEX, ...input }, context: MEMBER, dependencies });
const ok = (answer: ClientValuesAnswer) => (answer.ok ? answer : assert.fail(`refused: ${answer.code}`));
const outcomesOf = (answer: ClientValuesAnswer) => ok(answer).outcomes ?? [];
const isFieldOutcome = (one: FieldOutcome | NotFound): one is FieldOutcome => one.outcome !== 'notFound';

describe('#1256 bar 1: every value says its source, document, page and tax year', () => {
  it('a filed T1 and an assessed NOA value carry their own source, document, page and form year', async () => {
    const answer = ok(await ask({ field: 'total income' }, store([T1_TOTAL(), NOA_TOTAL()])));
    assert.deepEqual(
      answer.values.map((value) => [value.value, value.source, value.sourceWords, value.document, value.page, value.year, value.documentTaxYear]),
      [
        ['52,000.00', 'assessed_noa', 'assessed NOA', 'Notice of assessment 2024', 1, 2024, 2024],
        ['50,000.00', 'filed_t1', 'filed T1', 'T1 2024', 3, 2024, 2024],
      ],
    );
    // the chips tell them apart too: the fact's names its source, the document's names the form
    const [noa, t1] = answer.values;
    assert.match(noa.factChip, /, assessed NOA\]\]$/);
    assert.match(t1.factChip, /, filed T1\]\]$/);
    assert.equal(noa.documentChip, `[[record:extractedDocument:${NOA_2024}:Notice of assessment 2024 p.1]]`);
    assert.equal(t1.documentChip, `[[record:extractedDocument:${T1_2024}:T1 2024 p.3]]`);
  });

  it('a value on a form with no family or prefix is "other", never passed off as filed or assessed', async () => {
    const slip = fact(ALEX, { fieldName: 't4.box_14_employment_income', documentId: T1_2024, documentFamily: 'TAX_FORM' });
    const [value] = ok(await ask({}, store([slip]))).values;
    assert.equal(value.source, 'other');
  });

  it('the portfolio never merges a filed and an assessed amount: they are two rankings', async () => {
    const facts: PortfolioFact[] = [T1_TOTAL(), NOA_TOTAL()].map((one) => ({ ...one, personId: ALEX }));
    const answer = await answerClientPortfolio({
      input: { field: 'total income', year: 2024 },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts, complete: true }), namesAsCaller: async () => new Map([[ALEX, 'Alex Sample']]), sealKey: SEAL_KEY },
    });
    assert.ok(answer.ok);
    assert.deepEqual(
      answer.ranked.map((row) => [row.ranking, row.rank, row.value, row.source]),
      [
        ['Total income, assessed NOA', 1, '52,000.00', 'assessed_noa'],
        ['Total income (line 15000), filed T1', 1, '50,000.00', 'filed_t1'],
      ],
    );
    assert.equal(answer.rankings.length, 2);
    assert.equal(answer.clientsCompared, 1);
  });
});

describe('#1256 bar 2: each outcome of a field asked is its own', () => {
  const LINE = 't1.line_26600_foreign_property';
  const on = (shape: Omit<Partial<PersonFact>, 'documentId'>, reviewed = true) => fact(ALEX, { fieldName: LINE, documentId: T1_2024, ...shape }, reviewed);

  it('value, zero and No are checked values; blank, unreadable and pending are outcomes with no value', async () => {
    const cases: [string, PersonFact, string][] = [
      ['value', on({ extractedValue: '1,200.00' }), 'value'],
      ['zero', on({ extractedValue: '0.00' }), 'zero'],
      ['printed No', on({ extractedValue: 'No', extractionState: 'unchecked' }), 'no'],
      ['blank as read', on({ extractedValue: null, extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' }, false), 'blank'],
      ['blank, checked', on({ extractedValue: null, extractionState: 'blank' }), 'blank'],
      ['unreadable', on({ extractedValue: '', extractionState: 'unreadable', holdReason: 'Could not be read for sure.' }, false), 'unreadable'],
      ['pending', on({ extractedValue: '3,333.00' }, false), 'pending'],
    ];
    for (const [label, one, expected] of cases) {
      const answer = ok(await ask({ field: '26600' }, store([one])));
      const told = [...answer.values.map((value) => value.outcome), ...outcomesOf(answer).map((outcome) => outcome.outcome)];
      assert.deepEqual(told, [expected], label);
    }
  });

  it('a reading not checked yet is never given as a value: no amount, only "not checked yet"', async () => {
    const pending = on({ extractedValue: '3,333.00' }, false);
    const answer = ok(await ask({ field: '26600' }, store([pending])));
    assert.deepEqual(answer.values, []);
    assert.equal(answer.pendingCount, 1);
    const [outcome] = outcomesOf(answer);
    assert.ok(isFieldOutcome(outcome));
    assert.deepEqual([outcome.outcome, outcome.checked, outcome.say], ['pending', false, OUTCOME_SAY.pending]);
    assert.equal(JSON.stringify(answer).includes('3,333'), false);
    // an EDITED value with no seal is no value either
    const forged = { ...on({ extractedValue: 'x', status: 'EDITED', editedValue: '4,444.00' }), reviewSeal: null };
    const forgedAnswer = ok(await ask({ field: '26600' }, store([forged])));
    assert.equal(JSON.stringify(forgedAnswer).includes('4,444'), false);
  });

  it('a blank that also asks a check (another reason beside "blank") is pending, not a verified blank', async () => {
    const odd = on({ extractedValue: null, extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form. Check the attached schedule.' }, false);
    assert.deepEqual(outcomesOf(await ask({ field: '26600' }, store([odd]))).map((one) => one.outcome), ['pending']);
  });

  it('not found in any document: said, with no value, and a page not read is named as a place it may be', async () => {
    const pageNotRead = fact(ALEX, { fieldName: 't1.page_not_read', documentId: T1_2024, extractedValue: '', pageNumber: 5, holdReason: 'Page 5 couldn’t be read.' }, false);
    const answer = ok(await ask({ field: 'foreign property' }, store([T1_TOTAL(), pageNotRead])));
    assert.deepEqual(answer.values, []);
    assert.equal(answer.say, NO_REVIEWED_VALUE);
    const [notFound, unread] = outcomesOf(answer);
    assert.deepEqual(notFound, { outcome: 'notFound', asked: 'foreign property', year: null, otherYears: [], say: OUTCOME_SAY.notFound });
    assert.ok(isFieldOutcome(unread));
    assert.deepEqual([unread.outcome, unread.page, unread.document], ['notProcessed', 5, 'T1 2024']);
    // a rejected reading is no value and no outcome: what is left is "not found"
    const rejected = on({ status: 'REJECTED' });
    assert.deepEqual(outcomesOf(await ask({ field: '26600' }, store([rejected]))).map((one) => one.outcome), ['notFound']);
  });

  it('the skill tells the model each outcome in its own words and never to invent a value', () => {
    const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8');
    const live = skill.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const outcome of ['"value"', '"zero"', '"no"', '"blank"', '"unreadable"', '"pending"', '"notProcessed"', '"notFound"']) assert.ok(live.includes(outcome), outcome);
    assert.match(live, /Never invent, estimate or work out a value/);
    assert.match(live, /not checked yet/);
  });
});

describe('#1256 bar 3: RRSP room, limit and the deduction claimed', () => {
  const facts = () => [RRSP_LIMIT(), RRSP_ROOM(), RRSP_CLAIMED(), FHSA_ROOM(), T1_TOTAL()];

  for (const asked of ['RRSP room', 'rrsp room left', 'RRSP deduction limit', 'contribution room', 'RRSP contribution room', 'How much RRSP room is left', 'deduction limit']) {
    it(`"${asked}" finds the notice's limit and its available room, never the FHSA's room or line 20800`, async () => {
      const answer = ok(await ask({ field: asked, year: 2025 }, store(facts())));
      assert.deepEqual(answer.values.map((value) => value.title).sort(), ['Rrsp deduction limit', 'Your available rrsp contribution room for']);
      assert.ok(answer.values.every((value) => value.source === 'assessed_noa'));
    });
  }

  it('"RRSP" alone finds the deduction claimed on the T1 (line 20800) beside the notice figures', async () => {
    const answer = ok(await ask({ field: 'RRSP' }, store(facts())));
    assert.ok(answer.values.some((value) => value.source === 'filed_t1' && value.title.includes('20800')));
  });

  it('the next-year rule: the 2024 notice states the limit for 2025, stored under 2025', async () => {
    const answer = ok(await ask({ field: 'RRSP deduction limit' }, store([RRSP_LIMIT()])));
    const [limit] = answer.values;
    assert.deepEqual([limit.year, limit.documentTaxYear, limit.yearNote], [2025, 2024, 'Printed on the 2024 assessed NOA for 2025.']);
    // worked back from how the year was set when the document has no year of its own
    const noDocumentYear = ok(await ask({ field: 'RRSP deduction limit' }, store([{ ...RRSP_LIMIT(), documentYear: null }])));
    assert.equal(noDocumentYear.values[0].documentTaxYear, 2024);
  });

  it('the portfolio read is never narrower than the match: every field the words match passes the filter', () => {
    const names = [
      'noa.rrsp_deduction_limit',
      'noa.row_rrsp_deduction_limit_for',
      'noa.row_your_available_rrsp_contribution_room_for',
      'noa.row_available_contribution_room',
      'noa.row_unused_rrsp_contributions',
      't1.line_20800_registered_retirement_savings_plan_deduction',
      't1.line_15000_total_income',
      'noa.total_income',
      'noa.row_fhsa_participation_room_for',
    ];
    // Postgres ILIKE, as Twenty runs it: % any run, _ any one character, \ escapes
    const like = (pattern: string, text: string) =>
      new RegExp(`^${pattern.replace(/\\([\\%_])|([%_])|([^\\%_])/g, (_, escaped, wild, plain) => (escaped ? escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : wild === '%' ? '.*' : wild === '_' ? '.' : plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))}$`, 'is').test(text);
    const passes = (filter: FieldFilter, name: string): boolean =>
      'or' in filter ? filter.or.some((one) => passes(one, name)) : 'and' in filter ? filter.and.every((one) => passes(one, name)) : like(filter.fieldName.ilike, name);
    for (const asked of ['RRSP room', 'RRSP deduction limit', 'contribution room', 'rrsp', 'total income', '15000', 'room left']) {
      for (const name of names) {
        if (matchesWords(name, '', asked)) assert.ok(passes(fieldFilter(asked), name), `${asked} → ${name}`);
      }
    }
    // a line number finds the notice's own total income too
    assert.ok(passes(fieldFilter('15000'), 'noa.total_income'));
  });
});

describe('#1256 bar 4: this year and last year', () => {
  it('asking a year gives that year; asking one with nothing says which years hold it', async () => {
    const older = fact(ALEX, { fieldName: 'noa.total_income', documentId: NOA_2023, extractedValue: '48,000.00' });
    const facts = [NOA_TOTAL(), older];
    assert.deepEqual(ok(await ask({ field: 'total income', year: 2023 }, store(facts))).values.map((value) => value.value), ['48,000.00']);
    assert.deepEqual(ok(await ask({ field: 'total income', year: 2024 }, store(facts))).values.map((value) => value.value), ['52,000.00']);
    const missing = ok(await ask({ field: 'total income', year: 2025 }, store(facts)));
    assert.deepEqual(missing.values, []);
    const [notFound] = outcomesOf(missing);
    assert.deepEqual(notFound, {
      outcome: 'notFound',
      asked: 'total income',
      year: 2025,
      otherYears: [2024, 2023],
      // say: 'No document on file for this client shows this for 2025. It is on file only for 2024, 2023. Do not give a value for 2025.',
      // #1256 follow-up (review P2-1): said of the words matched, never of the documents
      say: 'Nothing on file for this client matched these words for 2025. The same words match values for 2024, 2023. Do not give a value for 2025.',
    });
  });

  it('RRSP room asked for 2024 when only the 2025 room (on the 2024 notice) is on file says so', async () => {
    const [notFound] = outcomesOf(await ask({ field: 'RRSP room', year: 2024 }, store([RRSP_LIMIT(), RRSP_ROOM()])));
    assert.deepEqual(notFound.outcome === 'notFound' && notFound.otherYears, [2025]);
  });
});

describe('#1256 bar 5: a T1 and a NOA for the same year are cited apart', () => {
  it('asked by line, both come back, each with its own document chip and source', async () => {
    const answer = ok(await ask({ field: '15000', year: 2024 }, store([T1_TOTAL(), NOA_TOTAL()])));
    assert.equal(answer.values.length, 2);
    assert.deepEqual(new Set(answer.values.map((value) => value.documentChip)).size, 2);
    assert.deepEqual(answer.values.map((value) => value.source).sort(), ['assessed_noa', 'filed_t1']);
    const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8');
    assert.match(skill, /never add them, average them or pick one/);
  });
});

describe('#1256 bar 6: only the asked client, even beside one with a similar name', () => {
  // Alex Sample and Alexa Sample both have line 15000 for 2024, with different amounts
  const both = () => [T1_TOTAL(ALEX, T1_2024, '50,000.00'), T1_TOTAL(ALEXA, ALEXA_T1, '61,000.00')];
  const NAMES = { [ALEX]: 'Alex Sample', [ALEXA]: 'Alexa Sample' };

  it('each client gets only their own value, named and linked as themselves', async () => {
    const facts = both();
    const alex = ok(await answerClientValues({ input: { personId: ALEX, field: '15000' }, context: MEMBER, dependencies: store(facts, NAMES) }));
    const alexa = ok(await answerClientValues({ input: { personId: ALEXA, field: '15000' }, context: MEMBER, dependencies: store(facts, NAMES) }));
    assert.deepEqual(alex.values.map((value) => value.value), ['50,000.00']);
    assert.deepEqual(alexa.values.map((value) => value.value), ['61,000.00']);
    assert.deepEqual(alex.client, { name: 'Alex Sample', clientChip: `[[record:person:${ALEX}:Alex Sample]]` });
    assert.deepEqual(alexa.client, { name: 'Alexa Sample', clientChip: `[[record:person:${ALEXA}:Alexa Sample]]` });
    assert.equal(JSON.stringify(alex).includes('61,000'), false);
    assert.equal(JSON.stringify(alexa).includes('50,000'), false);
  });

  it('a read that hands back the other client’s facts still gives none of them', async () => {
    const pendingOther = fact(ALEXA, { fieldName: 'noa.total_income', documentId: ALEXA_T1, extractedValue: '62,000.00' }, false);
    const answer = ok(await ask({ field: '15000' }, leakyStore([...both(), pendingOther])));
    assert.deepEqual(answer.values.map((value) => value.value), ['50,000.00']);
    assert.equal(answer.pendingCount, 0);
    for (const text of ['61,000', '62,000', ALEXA, ALEXA_T1]) assert.equal(JSON.stringify(answer).includes(text), false, text);
    // a fact that says no person at all is dropped too
    const nobody = { ...T1_TOTAL(), personId: null };
    assert.deepEqual(ok(await ask({}, leakyStore([nobody]))).values, []);
  });

  it('the portfolio keeps each client’s value on their own row', async () => {
    const facts: PortfolioFact[] = both().map((one) => ({ ...one, personId: one.personId as string }));
    const answer = await answerClientPortfolio({
      input: { field: '15000' },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts, complete: true }), namesAsCaller: async () => new Map(Object.entries(NAMES)), sealKey: SEAL_KEY },
    });
    assert.ok(answer.ok);
    assert.deepEqual(
      answer.ranked.map((row) => [row.client, row.value, row.clientChip.includes(row.client === 'Alex Sample' ? ALEX : ALEXA)]),
      [['Alexa Sample', '61,000.00', true], ['Alex Sample', '50,000.00', true]],
    );
  });
});

describe('#1256 stretch: a company’s T2 values', () => {
  const t2 = (companyId: string, value: string) =>
    fact(ALEX, { fieldName: 't2.net_income', documentId: T2_2024, extractedValue: value, personId: null, companyId, pageNumber: 2 });
  const facts = () => [t2(SAMPLE_CO, '80,000.00'), t2(SAMPLER_CO, '90,000.00'), T1_TOTAL()];
  const companyStore = (all: PersonFact[], leaky = false) => ({
    ...store(all, { [ALEX]: 'Alex Sample' }),
    listCompanyFactsAsCaller: async (companyId: string) => ({ facts: leaky ? all : all.filter((one) => one.companyId === companyId), complete: true }),
    companyNameAsCaller: async (companyId: string) => (companyId === SAMPLE_CO ? 'Sample Co' : 'Sampler Co'),
  });
  const askCompany = (input: Record<string, unknown>, dependencies: ReturnType<typeof companyStore> | ReturnType<typeof store>) =>
    answerClientValues({ input, context: MEMBER, dependencies });

  it('asked by companyId, gives the company’s filed T2 values under its own chip', async () => {
    const answer = ok(await askCompany({ companyId: SAMPLE_CO, field: 'net income' }, companyStore(facts())));
    assert.deepEqual(answer.values.map((value) => [value.value, value.source, value.document]), [['80,000.00', 'filed_t2', 'T2 2024']]);
    assert.deepEqual(answer.client, { name: 'Sample Co', clientChip: `[[record:company:${SAMPLE_CO}:Sample Co]]` });
  });

  it('never gives another company’s value or a person’s, even from a read that hands them back', async () => {
    const answer = ok(await askCompany({ companyId: SAMPLE_CO }, companyStore(facts(), true)));
    assert.deepEqual(answer.values.map((value) => value.value), ['80,000.00']);
    for (const text of ['90,000', '50,000']) assert.equal(JSON.stringify(answer).includes(text), false, text);
  });

  it('a person asked is answered as the person; with no company read, a company can’t be asked', async () => {
    const person = ok(await askCompany({ personId: ALEX, companyId: SAMPLE_CO }, companyStore(facts())));
    assert.deepEqual(person.values.map((value) => value.source), ['filed_t1']);
    const refused = await askCompany({ companyId: SAMPLE_CO }, store(facts()));
    assert.equal(refused.ok ? undefined : refused.code, 'missing_person');
  });
});
