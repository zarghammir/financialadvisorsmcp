import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { answerClientValues, NO_REVIEWED_VALUE, type PersonFact } from '../../client-values/client-values.ts';
import { answerClientPortfolio } from '../../client-values/client-portfolio.ts';
import { isValueToCheck } from '../../clients/clients-model.ts';
import { reviewSeal } from '../review-seal.ts';
import { approvesNothing } from '../held-facts.ts';
// import { fieldValueShown } from '../facts-pane-model.ts';
import { fieldValueShown, searchValueShown } from '../facts-pane-model.ts';
import { isSettledBlank, lineRows } from '../line-rows.ts';

// #1203 (scope addition): the five outcomes of a line as they are stored (extract-document.test.ts
// pins that), taken through Check answers, its counts and the AI chat tools. Made-up values only.
const PERSON_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOCUMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const SEAL_KEY = 's'.repeat(32);
const BLANK = 'This tax line is blank on the uploaded form.';
const STORED = {
  no: { fieldName: 't1.line_26600_foreign_property', extractionState: 'unchecked', extractedValue: 'No', holdReason: null },
  zero: { fieldName: 't1.line_10100_employment_income', extractionState: null, extractedValue: '0.00', holdReason: null },
  blank: { fieldName: 't1.line_17700_deemed_resident', extractionState: 'blank', extractedValue: '', holdReason: BLANK },
  unreadable: { fieldName: 't1.line_26000_taxable_income', extractionState: 'unreadable', extractedValue: '', holdReason: 'Something like “Yes” or “No” is printed as this line’s answer, but it couldn’t be read for sure. Check it on the page.' },
  notProcessed: { fieldName: 't1.page_not_read', extractionState: null, extractedValue: '', holdReason: 'Page 2 couldn’t be read, so none of its values are here. Check that page in the original file.' },
} as const;
type Outcome = keyof typeof STORED;
const OUTCOMES = Object.keys(STORED) as Outcome[];
const idOf = (at: number) => `eeeeeeee-eeee-4eee-8eee-${String(at).padStart(12, 'e')}`;

const paneFact = (outcome: Outcome, at: number, status = 'PENDING') => ({
  id: idOf(at),
  ...STORED[outcome],
  editedValue: null,
  status,
  reviewRound: null,
  pageNumber: outcome === 'notProcessed' ? 2 : 1,
  boxX: 0,
  boxY: 0,
  boxWidth: 1,
  boxHeight: 1,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  valueYear: 2025,
});

describe('Check answers keeps the five outcomes apart (#1203)', () => {
  it('each shows its own words', () => {
    const shown = OUTCOMES.map((outcome, at) => [outcome, fieldValueShown(paneFact(outcome, at))]);
    assert.deepEqual(shown, [['no', 'No'], ['zero', '0.00'], ['blank', 'Blank'], ['unreadable', 'Unreadable'], ['notProcessed', '']]);
    assert.equal(new Set(shown.map(([, words]) => words)).size, OUTCOMES.length);
  });

  it('an advisor’s edit shows as typed, never as the read’s outcome', () => {
    const edited = { ...paneFact('unreadable', 0), status: 'EDITED', editedValue: 'Yes' };
    assert.equal(fieldValueShown(edited), 'Yes');
    assert.equal(fieldValueShown({ ...paneFact('no', 1), status: 'EDITED', editedValue: 'Yes' }), 'Yes');
  });

  // #1250 review P3: the client's field search shows the same words, and an edit as typed
  it('the client’s field search shows each as Check answers does, and an edit as typed', () => {
    const shown = OUTCOMES.map((outcome, at) => searchValueShown(paneFact(outcome, at)));
    assert.deepEqual(shown, ['No', '0.00', 'Blank', 'Unreadable', '—']);
    assert.deepEqual(
      (['blank', 'unreadable', 'no'] as const).map((outcome, at) => searchValueShown({ ...paneFact(outcome, at), status: 'EDITED', editedValue: 'Yes' })),
      ['Yes', 'Yes', 'Yes'],
    );
  });

  it('only the plain blank is settled; a No and a zero can be approved, the unreadable box and the page note can’t', () => {
    const facts = OUTCOMES.map((outcome, at) => paneFact(outcome, at));
    assert.deepEqual(facts.map((fact) => isSettledBlank(fact)), [false, false, true, false, false]);
    assert.deepEqual(facts.map((fact) => approvesNothing(fact)), [false, false, false, true, true]);
    const rows = lineRows(facts).map((row) => row.fact.fieldName);
    assert.equal(rows.includes(STORED.blank.fieldName), false);
    assert.equal(rows.length, OUTCOMES.length - 1);
  });

  it('the counts: the plain blank is the one row never to check', () => {
    assert.deepEqual(
      OUTCOMES.map((outcome) => isValueToCheck(STORED[outcome])),
      [true, true, false, true, true],
    );
  });
});

const sealed = (outcome: Outcome, at: number, status: string): PersonFact => {
  const unsealed: PersonFact = {
    id: idOf(at),
    fieldName: STORED[outcome].fieldName,
    extractedValue: STORED[outcome].extractedValue,
    extractionState: STORED[outcome].extractionState,
    editedValue: null,
    status,
    rejectReason: null,
    reviewedById: status === 'PENDING' ? null : MEMBER.workspaceMemberId,
    reviewedAt: status === 'PENDING' ? null : 'stamped',
    reviewRound: status === 'PENDING' ? null : 1,
    reviewSeal: null,
    valueYear: 2025,
    pageNumber: 1,
    boxX: 0,
    boxY: 0,
    boxWidth: 1,
    boxHeight: 1,
    documentId: DOCUMENT_ID,
    documentName: 'Tax return',
    // #1256: the read carries whose fact it is; the chat tool drops any other person's
    personId: PERSON_ID,
  };
  if (status === 'PENDING') return unsealed;
  const { id, editedValue, rejectReason, reviewedById, reviewedAt } = unsealed;
  return { ...unsealed, reviewSeal: reviewSeal({ factId: id, status, editedValue, rejectReason, reviewedById, reviewedAt, reviewRound: 1 }, SEAL_KEY) };
};
const dependenciesOf = (facts: PersonFact[]) => ({ listPersonFactsAsCaller: async () => ({ facts, complete: true }), sealKey: SEAL_KEY });
const ask = async (facts: PersonFact[], field?: string) => answerClientValues({ input: { personId: PERSON_ID, ...(field === undefined ? {} : { field }) }, context: MEMBER, dependencies: dependenciesOf(facts) });

describe('the AI chat tools keep apart what they can (#1203)', () => {
  it('waiting for review: a No, a zero, an unreadable box and a page not read wait; a plain blank never does', async () => {
    const answers = await Promise.all(OUTCOMES.map((outcome, at) => ask([sealed(outcome, at, 'PENDING')])));
    assert.deepEqual(
      answers.map((answer) => answer.ok && answer.pendingCount),
      [1, 1, 0, 1, 1],
    );
  });

  it('approved: a No is "No", never "false" or empty, and a zero is "0.00", never dropped', async () => {
    const no = await ask([sealed('no', 0, 'APPROVED')]);
    const zero = await ask([sealed('zero', 1, 'APPROVED')]);
    assert.deepEqual(no.ok && no.values.map((value) => value.value), ['No']);
    assert.deepEqual(zero.ok && zero.values.map((value) => value.value), ['0.00']);
    // the portfolio ranks the zero as an amount, and counts the No as a value that is no amount
    const portfolio = async (facts: PersonFact[], field: string) =>
      answerClientPortfolio({
        input: { field },
        context: MEMBER,
        dependencies: {
          listFactsAsCaller: async () => ({ facts: facts.map((fact) => ({ ...fact, personId: PERSON_ID })), complete: true }),
          namesAsCaller: async () => new Map([[PERSON_ID, 'Client A']]),
          sealKey: SEAL_KEY,
        },
      });
    const ranked = await portfolio([sealed('zero', 1, 'APPROVED')], '10100');
    assert.deepEqual(ranked.ok && ranked.ranked.map((one) => one.amount), [0]);
    const answered = await portfolio([sealed('no', 0, 'APPROVED')], '26600');
    assert.deepEqual(answered.ok && [answered.ranked.length, answered.notNumeric], [0, 1]);
  });

  // Open question for the owner and the advisor: after review, the AI is given no value for an
  // approved blank and none for a page never read, so the two read alike there (see PR #1250).
  it('today: an approved blank and a page never read both give the AI no value', async () => {
    const blank = await ask([sealed('blank', 2, 'APPROVED')], '17700');
    const notProcessed = await ask([], '17700');
    assert.deepEqual([blank.ok && blank.say, notProcessed.ok && notProcessed.say], [NO_REVIEWED_VALUE, NO_REVIEWED_VALUE]);
  });
});
