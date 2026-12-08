import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NO_REVIEWED_VALUE, type PersonFact } from '../client-values.ts';
import { answerClientPortfolio, type ClientPortfolioAnswer, type ClientPortfolioDependencies, type PortfolioFact } from '../client-portfolio.ts';
import { reviewSeal } from '../../review/review-seal.ts';

// Every way the answer could be wrong, written before the code. Synthetic only.
const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const SEAL_KEY = 's'.repeat(32);
const LINE = '15000';
const TOTAL_INCOME = `t1.line_${LINE}_total_income`;
const id = (key: string) => `eeeeeeee-eeee-4eee-8eee-${`000000000000${key}`.slice(-12)}`;
const person = (key: string) => `aaaaaaaa-aaaa-4aaa-8aaa-${`000000000000${key}`.slice(-12)}`;
const document = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const seal = (fact: PersonFact) =>
  reviewSeal(
    { factId: fact.id, status: fact.status, editedValue: fact.editedValue, rejectReason: fact.rejectReason, reviewedById: fact.reviewedById, reviewedAt: fact.reviewedAt, reviewRound: fact.reviewRound ?? 0 },
    SEAL_KEY,
  );

// a reviewed value for a client, sealed as the review route would
const fact = (key: string, personKey: string, value: string, overrides: Partial<PortfolioFact> = {}): PortfolioFact => {
  const base: PortfolioFact = {
    id: id(key), personId: person(personKey), fieldName: TOTAL_INCOME, extractedValue: value, editedValue: null, status: 'APPROVED', rejectReason: null,
    reviewedById: MEMBER.workspaceMemberId, reviewedAt: 'stamped', reviewRound: 1, reviewSeal: null, valueYear: 2024, pageNumber: 3,
    boxX: 2, boxY: 4, boxWidth: 6, boxHeight: 2, documentId: document, documentName: 'Tax return', ...overrides,
  };
  return 'reviewSeal' in overrides ? base : { ...base, reviewSeal: seal(base) };
};

const NAMES = new Map([[person('1'), 'Ada Lovelace'], [person('2'), 'Grace Hopper'], [person('3'), 'Alan Turing']]);

const ask = async (
  input: unknown,
  facts: PortfolioFact[] | undefined,
  // null: none (an undefined argument would take the default)
  { context = MEMBER as unknown, complete = true, names = NAMES as Map<string, string> | null, sealKey = SEAL_KEY as string | null } = {},
) => {
  const reads: unknown[] = [];
  const dependencies: ClientPortfolioDependencies = {
    listFactsAsCaller: async (asked) => { reads.push(asked); return facts === undefined ? undefined : { facts, complete }; },
    namesAsCaller: async () => names ?? undefined,
    sealKey: sealKey ?? undefined,
  };
  const answer: ClientPortfolioAnswer = await answerClientPortfolio({ input, context, dependencies });
  return { answer, reads };
};

const ranked = (answer: ClientPortfolioAnswer) => {
  assert.equal(answer.ok, true);
  return answer.ok ? answer.ranked : [];
};

describe('the client portfolio answer', () => {
  it('refuses without a signed-in member, and reads nothing', async () => {
    const { answer, reads } = await ask({ field: 'total income' }, [fact('1', '1', '50,000')], { context: {} });
    assert.deepEqual([answer.ok, reads.length], [false, 0]);
    assert.equal(answer.ok ? '' : answer.code, 'no_member');
  });

  it('refuses when no value is named, rather than guessing one', async () => {
    const { answer, reads } = await ask({}, [fact('1', '1', '50,000')]);
    assert.deepEqual([answer.ok, reads.length], [false, 0]);
    assert.equal(answer.ok ? '' : answer.code, 'missing_field');
  });

  it('refuses when the read fails', async () => {
    const { answer } = await ask({ field: 'total income' }, undefined);
    assert.equal(answer.ok ? '' : answer.code, 'read_failed');
  });

  it('ranks highest first by default and lowest first when asked', async () => {
    const facts = [fact('1', '1', '50,000'), fact('2', '2', '90,000'), fact('3', '3', '70,000')];
    assert.deepEqual(ranked((await ask({ field: 'total income' }, facts)).answer).map((row) => row.client), ['Grace Hopper', 'Alan Turing', 'Ada Lovelace']);
    assert.deepEqual(ranked((await ask({ field: 'total income', order: 'lowest' }, facts)).answer).map((row) => row.client), ['Ada Lovelace', 'Alan Turing', 'Grace Hopper']);
  });

  it('counts a value only when an advisor reviewed it: a pending one, a forged seal and a missing key never count', async () => {
    const facts = [
      fact('1', '1', '50,000'),
      fact('2', '2', '900,000', { status: 'PENDING', reviewSeal: null }),
      fact('3', '3', '800,000', { reviewSeal: 'forged' }),
    ];
    const { answer } = await ask({ field: 'total income' }, facts);
    assert.deepEqual(ranked(answer).map((row) => row.client), ['Ada Lovelace']);
    assert.equal(answer.ok ? answer.pendingCount : -1, 2);
    const none = await ask({ field: 'total income' }, facts, { sealKey: null });
    assert.deepEqual(ranked(none.answer), []);
    assert.equal(none.answer.ok ? none.answer.say : '', NO_REVIEWED_VALUE);
  });

  it('leaves out a rejected value and a SIN, whatever its review', async () => {
    const facts = [
      fact('1', '1', '50,000', { status: 'REJECTED', rejectReason: 'wrong' }),
      fact('2', '2', '046454286', { fieldName: 't1.sin' }),
      fact('3', '3', '70,000'),
    ];
    assert.deepEqual(ranked((await ask({ field: 'total income' }, facts)).answer).map((row) => row.client), ['Alan Turing']);
  });

  it('skips a value that is no amount, and says how many', async () => {
    const facts = [fact('1', '1', 'see page 3'), fact('2', '2', '90,000')];
    const { answer } = await ask({ field: 'total income' }, facts);
    assert.deepEqual(ranked(answer).map((row) => row.client), ['Grace Hopper']);
    assert.equal(answer.ok ? answer.notNumeric : -1, 1);
  });

  it('reads an amount as printed: dollar sign, commas, cents, brackets for a loss', async () => {
    const facts = [fact('1', '1', '$1,250.50'), fact('2', '2', '(1,200)'), fact('3', '3', '-300')];
    const rows = ranked((await ask({ field: 'total income' }, facts)).answer);
    assert.deepEqual(rows.map((row) => row.amount), [1250.5, -300, -1200]);
  });

  it('gives each client one row: their latest year, or the year asked', async () => {
    const facts = [
      fact('1', '1', '10,000', { valueYear: 2023 }),
      fact('2', '1', '20,000', { valueYear: 2024 }),
      fact('3', '2', '40,000', { valueYear: 2023 }),
    ];
    const latest = ranked((await ask({ field: 'total income' }, facts)).answer);
    assert.deepEqual(latest.map((row) => [row.client, row.year, row.amount]), [['Grace Hopper', 2023, 40000], ['Ada Lovelace', 2024, 20000]]);
    const asked = ranked((await ask({ field: 'total income', year: 2023 }, facts)).answer);
    assert.deepEqual(asked.map((row) => [row.client, row.amount]), [['Grace Hopper', 40000], ['Ada Lovelace', 10000]]);
  });

  it('keeps to the limit, and never above 25', async () => {
    const facts = Array.from({ length: 30 }, (_, index) => fact(String(index + 1), String(index + 1), `${index + 1},000`));
    const names = new Map(facts.map((one) => [one.personId as string, `Client ${one.personId}`]));
    assert.equal(ranked((await ask({ field: 'total income', limit: 3 }, facts, { names })).answer).length, 3);
    assert.equal(ranked((await ask({ field: 'total income', limit: 500 }, facts, { names })).answer).length, 25);
  });

  it('says the list may be incomplete when the read stopped early', async () => {
    const { answer } = await ask({ field: 'total income' }, [fact('1', '1', '50,000')], { complete: false });
    assert.equal(answer.ok ? answer.allRead : true, false);
  });

  it('still ranks a client whose name could not be read, and never shows a SIN in a name', async () => {
    const { answer } = await ask({ field: 'total income' }, [fact('1', '1', '50,000'), fact('2', '2', '40,000')], { names: new Map([[person('2'), 'Grace 046 454 286']]) });
    assert.deepEqual(ranked(answer).map((row) => row.client), ['Client', 'Client']);
    const unreadable = await ask({ field: 'total income' }, [fact('1', '1', '50,000')], { names: null });
    assert.deepEqual(ranked(unreadable.answer).map((row) => row.client), ['Client']);
  });

  it('gives chips to open the client, the value and its document, and says so plainly when nothing backs the question', async () => {
    const [row] = ranked((await ask({ field: 'total income' }, [fact('1', '1', '50,000')])).answer);
    assert.match(row.clientChip, /^\[\[record:person:aaaaaaaa-aaaa-4aaa-8aaa-000000000001:Ada Lovelace\]\]$/);
    assert.match(row.factChip, /^\[\[record:extractedFact:/);
    assert.match(row.documentChip ?? '', /^\[\[record:extractedDocument:/);
    const empty = await ask({ field: 'total income' }, []);
    assert.equal(empty.answer.ok ? empty.answer.say : '', NO_REVIEWED_VALUE);
  });

  // #926: a line found blank on the form is not "not yet reviewed"
  it('a blank line is never ranked and never counted as waiting for review', async () => {
    const blank = (key: string, extractionState: string | null) => fact(key, '2', '', { status: 'PENDING', reviewSeal: null, extractionState });
    const { answer } = await ask({ field: 'total income' }, [fact('1', '1', '50,000'), blank('2', 'blank')]);
    assert.deepEqual(ranked(answer).map((row) => row.client), ['Ada Lovelace']);
    assert.equal(answer.ok ? answer.pendingCount : -1, 0);
    // control: without the blank state the same fact waits
    const unmarked = await ask({ field: 'total income' }, [fact('1', '1', '50,000'), blank('2', null)]);
    assert.equal(unmarked.answer.ok ? unmarked.answer.pendingCount : -1, 1);
  });
});

// #1026: a notice row whose label isn't the book's is named by where it was printed. The same name on
// two clients' notices is two unrelated rows, so it never ranks clients, approved or not.
describe('the portfolio never compares clients on an unknown notice row', () => {
  it('leaves rows named by their printed place out, and still ranks a named row', async () => {
    const unknown = 'noa.row_unknown_label_p1_3';
    const facts = [fact('1', '1', '99.00', { fieldName: unknown }), fact('2', '2', '40.00', { fieldName: unknown }), fact('3', '3', '70,000')];
    assert.deepEqual(ranked((await ask({ field: 'unknown label' }, facts)).answer), []);
    assert.deepEqual(ranked((await ask({ field: 'unknown_label_p1_3' }, facts)).answer), []);
    assert.deepEqual(ranked((await ask({ field: 'total income' }, facts)).answer).map((row) => row.value), ['70,000']);
  });
});
