import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { answerClientPortfolio } from '../client-portfolio.ts';
import { answerClientValues, type ClientValuesAnswer, type PersonFact } from '../client-values.ts';
import { askedWords, fieldFilter, type FieldFilter, matchesWords, splitYear } from '../field-words.ts';
import { clientValuesTool } from '../twenty-client-values.ts';
import { reviewSeal } from '../../review/review-seal.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from '../../review/review-seal.ts';

// #1256 follow-up (review of #1258): the advisor's own words, RRSP vs FHSA, id case, checkboxes,
// and the company read's filter. Made-up clients and short amounts only.

const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const SEAL_KEY = 's'.repeat(32);
const ALEX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const SAMPLE_CO = 'ffffffff-ffff-4fff-8fff-ffffffffff01';
const T1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
const NOA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';
const FAMILY: Record<string, string> = { [T1]: 'T1', [NOA]: 'NOA' };
let next = 0;

const fact = (shape: Partial<PersonFact> & { fieldName: string; documentId: string }, reviewed = true): PersonFact => {
  const id = `eeeeeeee-eeee-4eee-8eee-${String((next += 1)).padStart(12, 'e')}`;
  const base: PersonFact = {
    id, extractedValue: '1,000.00', editedValue: null, status: reviewed ? 'APPROVED' : 'PENDING', rejectReason: null,
    reviewedById: reviewed ? MEMBER.workspaceMemberId : null, reviewedAt: reviewed ? 'stamped' : null, reviewRound: reviewed ? 1 : null, reviewSeal: null,
    valueYear: 2024, valueYearBasis: 'DOCUMENT', pageNumber: 1, boxX: 1, boxY: 1, boxWidth: 1, boxHeight: 1,
    documentName: 'made-up.pdf', documentTitle: `${FAMILY[shape.documentId]} 2024`, documentFamily: FAMILY[shape.documentId], documentYear: 2024,
    extractionState: null, holdReason: null, personId: ALEX, ...shape,
  };
  if (!reviewed) return base;
  const { status, editedValue, rejectReason, reviewedById, reviewedAt } = base;
  return { ...base, reviewSeal: reviewSeal({ factId: id, status, editedValue, rejectReason, reviewedById, reviewedAt, reviewRound: 1 }, SEAL_KEY) };
};

const CLAIMED = () => fact({ fieldName: 't1.line_20800_registered_retirement_savings_plan_deduction', documentId: T1, extractedValue: '1,500.00', pageNumber: 4 });
const TOTAL = () => fact({ fieldName: 't1.line_15000_total_income', documentId: T1, extractedValue: '50,000.00', pageNumber: 3 });
const LIMIT = () => fact({ fieldName: 'noa.rrsp_deduction_limit', documentId: NOA, extractedValue: '9,400.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'NEXT_YEAR' });
const ROOM = () => fact({ fieldName: 'noa.row_your_available_rrsp_contribution_room_for', documentId: NOA, extractedValue: '7,900.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'OWN' });
const FHSA = () => fact({ fieldName: 'noa.row_fhsa_participation_room_for', documentId: NOA, extractedValue: '8,000.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'OWN' });

const ask = async (input: Record<string, unknown>, facts: PersonFact[]) => {
  const answer = await answerClientValues({
    input: { personId: ALEX, ...input },
    context: MEMBER,
    dependencies: { listPersonFactsAsCaller: async () => ({ facts, complete: true }), sealKey: SEAL_KEY },
  });
  return answer.ok ? answer : assert.fail(`refused: ${answer.code}`);
};
const valuesOf = (answer: Extract<ClientValuesAnswer, { ok: true }>) => answer.values.map((value) => value.value);
const outcomeKinds = (answer: Extract<ClientValuesAnswer, { ok: true }>) => (answer.outcomes ?? []).map((one) => one.outcome);

describe('#1256 follow-up P2-1: the advisor’s own words still find the value', () => {
  for (const asked of ['RRSP deduction claimed', 'RRSP deducted', 'RRSP claimed', 'RRSP deduction reported', 'RRSP paid']) {
    it(`"${asked}" finds the approved line 20800`, async () => {
      const answer = await ask({ field: asked }, [CLAIMED(), TOTAL()]);
      assert.ok(answer.values.some((value) => value.title.includes('20800') && value.value === '1,500.00'), JSON.stringify(valuesOf(answer)));
      assert.equal(outcomeKinds(answer).includes('notFound'), false);
    });
  }

  it('"total income 2024" takes the year out of the words and finds line 15000 for 2024', async () => {
    const answer = await ask({ field: 'total income 2024' }, [TOTAL()]);
    assert.deepEqual(valuesOf(answer), ['50,000.00']);
    // the year typed in the words is the year asked: another year's value is not given as 2025's
    const other = await ask({ field: 'total income 2025' }, [TOTAL()]);
    assert.deepEqual(valuesOf(other), []);
    assert.deepEqual(other.outcomes?.map((one) => one.outcome === 'notFound' && [one.year, one.otherYears]), [[2025, [2024]]]);
    // // a year passed as year wins over one typed in the words
    // assert.deepEqual(valuesOf(await ask({ field: 'total income 2025', year: 2024 }, [TOTAL()])), ['50,000.00']);
    // #1256 re-review of #1260: the year in the words wins, and the answer says a different one was passed
    const both = await ask({ field: 'total income 2025', year: 2024 }, [TOTAL()]);
    assert.deepEqual(valuesOf(both), []);
    assert.match(both.note ?? '', /ask again for 2024/);
  });

  it('the portfolio takes the year out of the words too', async () => {
    const older = fact({ fieldName: 't1.line_15000_total_income', documentId: T1, extractedValue: '40,000.00', valueYear: 2023 });
    const answer = await answerClientPortfolio({
      input: { field: 'total income 2023' },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts: [TOTAL(), older].map((one) => ({ ...one, personId: ALEX })), complete: true }), namesAsCaller: async () => new Map([[ALEX, 'Alex Sample']]), sealKey: SEAL_KEY },
    });
    assert.deepEqual(answer.ok && answer.ranked.map((row) => [row.value, row.year]), [['40,000.00', 2023]]);
  });

  it('splits a year off the words, and never a line code', () => {
    assert.deepEqual(splitYear('total income 2024'), { field: 'total income', year: 2024 });
    assert.deepEqual(splitYear('RRSP deduction limit for 2025'), { field: 'RRSP deduction limit for', year: 2025 });
    assert.deepEqual(splitYear('15000'), { field: '15000', year: undefined });
    assert.deepEqual(splitYear('line 20800'), { field: 'line 20800', year: undefined });
    assert.deepEqual(askedWords('RRSP deduction claimed in 2024'), ['rrsp', 'deduction']);
  });

  it('"not found" says nothing matched the words, never that no document holds it', async () => {
    const answer = await ask({ field: 'medical expenses' }, [TOTAL()]);
    const [notFound] = answer.outcomes ?? [];
    assert.equal(notFound.outcome, 'notFound');
    assert.match(notFound.say, /matched these words/);
    assert.doesNotMatch(notFound.say, /No document on file/);
    const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8');
    const live = skill.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.match(live, /nothing on file matched the words asked/);
  });
});

describe('#1256 follow-up P2-2: RRSP and FHSA never cross', () => {
  const all = () => [LIMIT(), ROOM(), FHSA(), CLAIMED()];
  const titles = (answer: Extract<ClientValuesAnswer, { ok: true }>) => answer.values.map((value) => value.title).sort();

  for (const asked of ['room', 'room left', 'contribution room', 'RRSP room']) {
    it(`"${asked}" gives the RRSP limit and room only, and says the FHSA room is there when no account was named`, async () => {
      const answer = await ask({ field: asked }, all());
      assert.deepEqual(titles(answer), ['Rrsp deduction limit', 'Your available rrsp contribution room for']);
      assert.equal(JSON.stringify(answer.values).includes('8,000'), false);
      // the FHSA room is named only when no account was named
      if (/rrsp/i.test(asked)) assert.equal(answer.note, undefined);
      else assert.match(answer.note ?? '', /FHSA/);
    });
  }

  it('no FHSA row on file: no note', async () => {
    const answer = await ask({ field: 'room' }, [LIMIT(), ROOM()]);
    assert.equal(answer.note, undefined);
  });

  for (const asked of ['participation room', 'first home savings room', 'FHSA room', 'first home savings account participation room', 'FHSA limit']) {
    it(`"${asked}" gives the FHSA room only, never the RRSP rows`, async () => {
      const answer = await ask({ field: asked }, all());
      assert.deepEqual(titles(answer), ['Fhsa participation room for']);
      assert.equal(answer.note, undefined);
    });
  }

  it('the word match itself keeps them apart, and the portfolio read still finds the FHSA row', () => {
    assert.equal(matchesWords('noa.row_fhsa_participation_room_for', '', 'room'), false);
    assert.equal(matchesWords('noa.rrsp_deduction_limit', '', 'first home savings room'), false);
    assert.equal(matchesWords('noa.row_your_available_rrsp_contribution_room_for', '', 'participation room'), false);
    assert.equal(matchesWords('noa.row_fhsa_participation_room_for', '', 'first home savings room'), true);
    const like = (pattern: string, text: string) =>
      new RegExp(`^${pattern.replace(/\\([\\%_])|([%_])|([^\\%_])/g, (_, escaped, wild, plain) => (escaped ? escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : wild === '%' ? '.*' : wild === '_' ? '.' : plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))}$`, 'is').test(text);
    const passes = (filter: FieldFilter, name: string): boolean =>
      'or' in filter ? filter.or.some((one) => passes(one, name)) : 'and' in filter ? filter.and.every((one) => passes(one, name)) : like(filter.fieldName.ilike, name);
    for (const asked of ['first home savings room', 'participation room', 'FHSA room', 'RRSP deduction claimed', 'total income 2024']) {
      for (const name of ['noa.row_fhsa_participation_room_for', 'noa.rrsp_deduction_limit', 't1.line_20800_registered_retirement_savings_plan_deduction', 't1.line_15000_total_income']) {
        const { field } = splitYear(asked);
        if (matchesWords(name, '', field)) assert.ok(passes(fieldFilter(field), name), `${asked} → ${name}`);
      }
    }
  });
});

describe('#1256 follow-up P3: ids in any case, checkboxes, and only the field asked', () => {
  it('an upper-case person id still finds the person’s values', async () => {
    const answer = await ask({ personId: ALEX.toUpperCase(), field: '15000' }, [TOTAL()]);
    assert.deepEqual(valuesOf(answer), ['50,000.00']);
  });

  it('a value stored with an upper-case id is still the person’s own', async () => {
    const answer = await ask({ personId: ALEX, field: '15000' }, [{ ...TOTAL(), personId: ALEX.toUpperCase() }]);
    assert.deepEqual(valuesOf(answer), ['50,000.00']);
  });

  it('an upper-case company id still finds the company’s values', async () => {
    const t2 = fact({ fieldName: 't2.net_income', documentId: T1, documentFamily: 'T2', personId: null, companyId: SAMPLE_CO, extractedValue: '80,000.00' });
    const answer = await answerClientValues({
      input: { companyId: SAMPLE_CO.toUpperCase() },
      context: MEMBER,
      dependencies: { listPersonFactsAsCaller: async () => ({ facts: [], complete: true }), listCompanyFactsAsCaller: async () => ({ facts: [t2], complete: true }), sealKey: SEAL_KEY },
    });
    assert.deepEqual(answer.ok && answer.values.map((value) => value.value), ['80,000.00']);
  });

  it('an approved checkbox is No or Yes, never false or true', async () => {
    const box = (value: string, state: string) => fact({ fieldName: 't1.line_26600_foreign_property', documentId: T1, extractedValue: value, extractionState: state });
    const no = await ask({ field: '26600' }, [box('false', 'unchecked')]);
    const yes = await ask({ field: '26600' }, [box('true', 'checked')]);
    assert.deepEqual(no.values.map((value) => [value.value, value.outcome]), [['No', 'no']]);
    assert.deepEqual(yes.values.map((value) => [value.value, value.outcome]), [['Yes', 'value']]);
    for (const answer of [no, yes]) assert.doesNotMatch(JSON.stringify(answer.values), /"(true|false)"/);
  });

  it('outcomes list only the field and year asked, never every unchecked reading', async () => {
    const pendingOther = fact({ fieldName: 't1.line_12000_taxable_dividends', documentId: T1, extractedValue: '3,300.00' }, false);
    const pendingOtherYear = fact({ fieldName: 't1.line_15000_total_income', documentId: T1, valueYear: 2023 }, false);
    const answer = await ask({ field: '15000', year: 2024 }, [TOTAL(), pendingOther, pendingOtherYear]);
    assert.deepEqual(valuesOf(answer), ['50,000.00']);
    assert.deepEqual(answer.outcomes ?? [], []);
  });

  it('the skill words a blank nobody checked as found by the reader, never as fact', () => {
    const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8');
    const live = skill.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.match(live, /the reader found it blank; no advisor has checked it/);
    // the old wording told an unchecked blank as the form's own fact
    assert.doesNotMatch(live, /"blank": the form leaves it empty \(if checked is false/);
  });
});

// Twenty's API as the client sees it: every request answered from `answer`, by the query's first field.
type Sent = { root: string; body: string };
const fakeTwenty = (context: TestContext, answer: (sent: Sent) => unknown) => {
  const sent: Sent[] = [];
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: { body?: unknown }) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    const query = String((JSON.parse(body === '' ? '{}' : body) as { query?: unknown }).query ?? '');
    const request = { root: /^\s*(?:query|mutation)[^{]*\{\s*(\w+)/.exec(query)?.[1] ?? '', body };
    sent.push(request);
    return new Response(JSON.stringify({ data: answer(request) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return sent;
};

describe('#1256 follow-up P3-3: the company read asks Twenty for that company only', () => {
  it('filters the facts by companyId eq, and reads the company’s name by its id', async (context) => {
    const saved = process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
    process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = SEAL_KEY;
    try {
      const empty = (root: string) => ({ [root]: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } });
      const sent = fakeTwenty(context, ({ root }) => empty(root));
      const answer = await clientValuesTool({ companyId: SAMPLE_CO }, MEMBER);
      assert.equal(answer.ok, true);
      const facts = sent.filter(({ root }) => root === 'extractedFacts');
      assert.equal(facts.length, 1);
      const body = facts[0].body;
      assert.ok(body.includes(`"companyId":{"eq":"${SAMPLE_CO}"}`), body);
      assert.equal(body.includes('"personId":{"eq"'), false);
      const names = sent.filter(({ root }) => root === 'companies');
      assert.equal(names.length, 1);
      assert.ok(names[0].body.includes(SAMPLE_CO));
      assert.equal(sent.some(({ root }) => root === 'people'), false);
    } finally {
      if (saved === undefined) delete process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
      else process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = saved;
    }
  });
});

// #1256 re-review of #1260: FHSA lines by their code, home buyers vs FHSA, the FHSA's own words,
// a year typed and a year passed, and the FHSA note read from the client's own facts only.
const line = (code: string, slug: string, value: string) => fact({ fieldName: `t1.line_${code}_${slug}`, documentId: T1, extractedValue: value });
const FHSA_DEDUCTION = () => line('20805', 'first_home_savings_account_deduction', '205.00');
const FHSA_INCOME = () => line('12905', 'taxable_first_home_savings_account_income', '129.00');
const FHSA_PAID_IN = () => line('68935', 'total_contributions_made_to_your_first_home_savings_accounts_in', '689.00');
const HOME_BUYERS = () => line('31270', 'home_buyers_amount', '312.00');
const FIRST_TIME_BUYERS = () => line('58357', 'first_time_homebuyers_amount', '583.00');
const POOL = () => [FHSA_DEDUCTION(), FHSA_INCOME(), FHSA_PAID_IN(), HOME_BUYERS(), FIRST_TIME_BUYERS(), FHSA(), CLAIMED(), TOTAL(), LIMIT(), ROOM()];

describe('#1256 re-review P2-A: an FHSA line asked by its code is found', () => {
  for (const [asked, value] of [['20805', '205.00'], ['line 20805', '205.00'], ['12905', '129.00'], ['line 68935', '689.00']]) {
    it(`"${asked}" gives that line`, async () => {
      assert.deepEqual(valuesOf(await ask({ field: asked }, POOL())), [value]);
    });
  }

  it('the portfolio asked by an FHSA code ranks that line', async () => {
    const answer = await answerClientPortfolio({
      input: { field: '20805' },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts: POOL().map((one) => ({ ...one, personId: ALEX })), complete: true }), namesAsCaller: async () => new Map([[ALEX, 'Alex Sample']]), sealKey: SEAL_KEY },
    });
    assert.deepEqual(answer.ok && answer.ranked.map((row) => row.value), ['205.00']);
  });
});

describe('#1256 re-review P2-B: home buyers are not the FHSA, and FHSA words still have to match', () => {
  for (const asked of ['first-time home buyers amount', 'first time homebuyers']) {
    it(`"${asked}" gives the first-time homebuyers line, never an FHSA figure`, async () => {
      assert.deepEqual(valuesOf(await ask({ field: asked }, POOL())), ['583.00']);
    });
  }

  it('"home buyers amount" gives the home buyers lines, never an FHSA figure', async () => {
    const values = valuesOf(await ask({ field: 'home buyers amount' }, POOL()));
    assert.ok(values.includes('312.00'));
    for (const fhsa of ['205.00', '129.00', '689.00', '8,000.00']) assert.equal(values.includes(fhsa), false, fhsa);
  });

  for (const [asked, values] of [
    ['FHSA deduction', ['205.00']],
    ['first home savings account deduction', ['205.00']],
    ['FHSA income', ['129.00']],
    ['FHSA contributions', ['689.00']],
  ] as const) {
    it(`"${asked}" gives only that FHSA line`, async () => {
      assert.deepEqual(valuesOf(await ask({ field: asked }, POOL())), values);
    });
  }

  it('"FHSA" alone gives every FHSA figure and nothing else', async () => {
    assert.deepEqual(valuesOf(await ask({ field: 'FHSA' }, POOL())).sort(), ['129.00', '205.00', '689.00', '8,000.00']);
  });

  it('"FHSA room" is still the participation room only', async () => {
    assert.deepEqual(valuesOf(await ask({ field: 'FHSA room' }, POOL())), ['8,000.00']);
  });

  it('the word match agrees', () => {
    assert.equal(matchesWords('t1.line_20805_first_home_savings_account_deduction', '', 'first time home buyers'), false);
    assert.equal(matchesWords('t1.line_12905_taxable_first_home_savings_account_income', '', 'FHSA deduction'), false);
    assert.equal(matchesWords('t1.line_20805_first_home_savings_account_deduction', '', 'FHSA deduction'), true);
    // a line code names its line, FHSA or not, even with words beside it
    assert.equal(matchesWords('t1.line_20805_first_home_savings_account_deduction', '', 'line 20805'), true);
    assert.equal(matchesWords('t1.line_20805_first_home_savings_account_deduction', '', 'deduction 20805'), true);
    assert.equal(matchesWords('t1.line_20800_registered_retirement_savings_plan_deduction', '', 'deduction 20805'), false);
  });
});

describe('#1256 re-review P3-C: a year in the words and a year passed', () => {
  const OLDER = () => fact({ fieldName: 't1.line_15000_total_income', documentId: T1, extractedValue: '40,000.00', valueYear: 2023 });
  const OLDEST = () => fact({ fieldName: 't1.line_15000_total_income', documentId: T1, extractedValue: '30,000.00', valueYear: 2022 });
  const yearsOf = (answer: Extract<ClientValuesAnswer, { ok: true }>) => answer.values.map((value) => [value.value, value.year]);

  it('the year in the words wins over a different year passed, and the answer says so', async () => {
    const answer = await ask({ field: 'total income 2023', year: 2024 }, [TOTAL(), OLDER()]);
    assert.deepEqual(yearsOf(answer), [['40,000.00', 2023]]);
    assert.match(answer.note ?? '', /2023/);
    assert.match(answer.note ?? '', /2024/);
  });

  it('the same year in both: no note', async () => {
    const answer = await ask({ field: 'total income 2024', year: 2024 }, [TOTAL(), OLDER()]);
    assert.deepEqual(yearsOf(answer), [['50,000.00', 2024]]);
    assert.equal(answer.note, undefined);
  });

  it('two years in the words give both years, each with its year, and nothing from a third', async () => {
    const answer = await ask({ field: 'total income 2024 vs 2023' }, [TOTAL(), OLDER(), OLDEST()]);
    assert.deepEqual(yearsOf(answer), [['50,000.00', 2024], ['40,000.00', 2023]]);
    assert.match(answer.note ?? '', /2024, 2023/);
  });

  it('a number that is an amount, not a tax year, is never taken for a year', async () => {
    for (const asked of ['income over 2000', 'income above 2024', 'income more than 2050', 'income of $2000', 'income 2000.00', 'income 2,000', 'income 1999', 'income 20245', 'income 2024x']) {
      assert.equal(splitYear(asked).year, undefined, asked);
    }
    assert.deepEqual(splitYear('total income 2000'), { field: 'total income', year: 2000 });
    assert.deepEqual(splitYear('(2024) total income'), { field: '() total income', year: 2024 });
    const answer = await ask({ field: 'total income over 2000' }, [TOTAL(), OLDER()]);
    assert.deepEqual(yearsOf(answer), [['50,000.00', 2024], ['40,000.00', 2023]]);
  });

  it('the portfolio prefers the year in the words too', async () => {
    const answer = await answerClientPortfolio({
      input: { field: 'total income 2023', year: 2024 },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts: [TOTAL(), OLDER()].map((one) => ({ ...one, personId: ALEX })), complete: true }), namesAsCaller: async () => new Map([[ALEX, 'Alex Sample']]), sealKey: SEAL_KEY },
    });
    assert.deepEqual(answer.ok && answer.ranked.map((row) => [row.value, row.year]), [['40,000.00', 2023]]);
    assert.match((answer.ok && answer.note) || '', /2023/);
  });

  it('the skill tells the chat to pass the words as they are and say which year each value is for', () => {
    const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8');
    const live = skill.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.match(live, /A year written in the field words is the year asked/);
    assert.match(live, /first-time home buyers\\' amount and the home buyers\\' plan are not the FHSA/);
  });
});

describe('#1256 re-review P3-E: the FHSA note reads only the asked client’s own facts', () => {
  it('another client’s FHSA room in a leaky read raises no note', async () => {
    const someoneElse = { ...FHSA(), personId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02' };
    const answer = await ask({ field: 'room' }, [LIMIT(), ROOM(), someoneElse]);
    assert.equal(answer.note, undefined);
    assert.equal(JSON.stringify(answer).includes('8,000'), false);
  });
});
