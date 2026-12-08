import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_ID } from '../../company/__tests__/company-fakes.ts';
import { FIRST_NAME, LAST_NAME } from '../../person-from-documents/__tests__/person-fakes.ts';
import { OTHER_SEAL_KEY, TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { decideReview, type ReviewAction } from '../../review/review-decision.ts';
import { runAutoAttach } from '../attach-engine.ts';
import { handleAttachOnReview } from '../attach-on-review.ts';
import { clientOnSin, fakeDocument, type FakeDocument, type FakeFact, fakeTwenty, unreviewed } from './twenty-fake.ts';

// Synthetic only: made-up names. The demo path: a T1 whose last name the reader held waits; the
// advisor approves it in Check, and the step runs again and puts the file on its client.
const WIDE = 'The reader pointed at more words than this value. Check it on the page.';
const MEMBER = '5350a000-0000-4000-8000-000000000001';
const heldT1 = (): FakeFact[] => [
  unreviewed(1, 't1.first_name', FIRST_NAME),
  unreviewed(2, 't1.last_name', LAST_NAME, { holdReason: WIDE }),
  unreviewed(5, 't1.line_15000_total_income', '52000', { holdReason: WIDE }),
];

// What the review route writes on a press of Approve or Edit (review-decision.ts), sealed.
const decide = (fact: FakeFact, action: ReviewAction = { kind: 'approve' }, sealKey = TEST_SEAL_KEY): FakeFact => ({
  ...fact,
  ...decideReview({ fact: { ...fact, reviewRound: null }, action, actorId: MEMBER, now: new Date('2026-11-23T10:00:00Z'), sealKey }),
});

const setUp = (facts = heldT1(), document: Partial<FakeDocument> = {}, people = [clientOnSin(1)]) => {
  const twenty = fakeTwenty({ facts, people, documents: [fakeDocument(document)] });
  const approve = (at: number, action?: ReviewAction, sealKey?: string) => {
    facts[at] = decide(facts[at], action, sealKey);
    return handleAttachOnReview(facts[at], twenty.dependencies);
  };
  return { twenty, facts, approve };
};

describe('approving a held name puts the file on its client (#1193)', () => {
  it('waits while the last name is held, and attaches once it is approved', async () => {
    const { twenty, approve } = setUp();
    assert.deepEqual(await runAutoAttach(DOCUMENT_ID, twenty.dependencies), { outcome: 'wait', code: 'name_unsure' });
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.attachOutcome, 'waiting:name_unsure');
    assert.equal((await approve(1)).outcome, 'attached');
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.personId, clientOnSin(1).id);
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_ATTACHED');
  });

  it('makes the new client when nobody has the name, as a first run would', async () => {
    const { twenty, approve } = setUp(heldT1(), {}, []);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    assert.equal((await approve(1)).outcome, 'created');
    assert.equal(`${twenty.state.people[0].firstName} ${twenty.state.people[0].lastName}`, `${FIRST_NAME} ${LAST_NAME}`);
  });

  it('takes an edit as the advisor typed it', async () => {
    const { twenty, approve } = setUp(heldT1(), {}, []);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    assert.equal((await approve(1, { kind: 'edit', value: `${LAST_NAME}son` })).outcome, 'created');
    assert.equal(twenty.state.people[0].lastName, `${LAST_NAME}son`);
  });

  it('keeps waiting after Approve all reaches only the first of two held names, then attaches on the second', async () => {
    const facts = [unreviewed(1, 't1.first_name', FIRST_NAME, { holdReason: WIDE }), ...heldT1().slice(1)];
    const { twenty, approve } = setUp(facts);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    assert.deepEqual(await approve(0), { outcome: 'wait', code: 'name_unsure' });
    assert.equal((await approve(1)).outcome, 'attached');
  });

  // controls: the hold still counts without the advisor's sealed word
  it('keeps a held name unsure when the approval has no seal, a seal of another key, or is a rejection', async () => {
    const unsealed = setUp();
    unsealed.facts[1] = { ...unsealed.facts[1], status: 'APPROVED' };
    await runAutoAttach(DOCUMENT_ID, unsealed.twenty.dependencies);
    assert.deepEqual(await handleAttachOnReview(unsealed.facts[1], unsealed.twenty.dependencies), { outcome: 'wait', code: 'name_unsure' });

    const forged = setUp();
    await runAutoAttach(DOCUMENT_ID, forged.twenty.dependencies);
    assert.deepEqual(await forged.approve(1, undefined, OTHER_SEAL_KEY), { outcome: 'wait', code: 'name_unsure' });

    const rejected = setUp();
    rejected.facts[1] = decide(rejected.facts[1], { kind: 'reject', reason: 'Not this person.' });
    await runAutoAttach(DOCUMENT_ID, rejected.twenty.dependencies);
    assert.deepEqual(await handleAttachOnReview({ ...rejected.facts[1] }, rejected.twenty.dependencies), { outcome: 'nothing', code: 'not_a_decision' });
    assert.deepEqual(await runAutoAttach(DOCUMENT_ID, rejected.twenty.dependencies), { outcome: 'wait', code: 'name_unsure' });
  });

  it('a sealed approval of a name that was never held changes nothing', async () => {
    const facts = [unreviewed(1, 't1.first_name', FIRST_NAME), unreviewed(2, 't1.last_name', LAST_NAME)];
    facts[1] = decide(facts[1]);
    const { twenty } = setUp(facts);
    assert.equal((await runAutoAttach(DOCUMENT_ID, twenty.dependencies)).outcome, 'attached');
  });
});

// CR-1 on #1194: Approve all starts one run per read field approved; the runs that lose never write
// over the winner's code, and a run that read the document before the link never writes its wait.
describe('runs at once after Approve all keep the winner’s code (#1194)', () => {
  const bothHeld = () => [unreviewed(1, 't1.first_name', FIRST_NAME, { holdReason: WIDE }), unreviewed(2, 't1.last_name', LAST_NAME, { holdReason: WIDE })];
  const atOnce = async (people: ReturnType<typeof clientOnSin>[], runs: number) => {
    const { twenty, facts } = setUp(bothHeld(), {}, people);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    facts[0] = decide(facts[0]);
    facts[1] = decide(facts[1]);
    const outcomes = await Promise.all(Array.from({ length: runs }, (_, at) => handleAttachOnReview(facts[at % 2], twenty.dependencies)));
    return { twenty, outcomes: outcomes.map((one) => one.outcome) };
  };

  for (const runs of [2, 3]) {
    it(`${runs} runs, nobody on file: one client, and the document says created`, async () => {
      const { twenty, outcomes } = await atOnce([], runs);
      assert.equal(outcomes.filter((one) => one === 'created').length, 1, outcomes.join(' '));
      assert.equal(twenty.state.people.length, 1);
      assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.attachOutcome, 'created');
      assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_CREATED');
    });

    it(`${runs} runs, the client on file: the document says attached`, async () => {
      const { twenty, outcomes } = await atOnce([clientOnSin(1)], runs);
      assert.ok(outcomes.includes('attached'), outcomes.join(' '));
      assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.attachOutcome, 'attached');
    });
  }

  it('a run that read the document before the link and waits leaves the winner’s code', async () => {
    const { twenty, facts } = setUp(bothHeld(), {}, []);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    const before = { ...twenty.state.documents.get(DOCUMENT_ID)! };
    facts[0] = decide(facts[0]);
    facts[1] = decide(facts[1]);
    assert.equal((await handleAttachOnReview(facts[1], twenty.dependencies)).outcome, 'created');
    const heldAgain = [facts[0], { ...facts[1], status: 'PENDING', reviewSeal: null }];
    const stale = {
      ...fakeTwenty({ facts: heldAgain }).dependencies,
      loadDocument: async () => ({ ...before, values: {} }),
      recordOutcome: twenty.dependencies.recordOutcome,
    };
    assert.deepEqual(await runAutoAttach(DOCUMENT_ID, stale), { outcome: 'wait', code: 'name_unsure' });
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.attachOutcome, 'created');
  });

  // control: an advisor's own link is not the step's, so the run that lost to it still says so
  it('a run that loses to the advisor’s link still says advisor_first', async () => {
    const { twenty, facts } = setUp(bothHeld(), {}, [clientOnSin(1)]);
    await runAutoAttach(DOCUMENT_ID, twenty.dependencies);
    facts[1] = decide(facts[1]);
    facts[0] = decide(facts[0]);
    const document = twenty.state.documents.get(DOCUMENT_ID)!;
    const stale = { ...twenty.dependencies, loadDocument: async () => ({ ...document, personId: null, values: { sinFingerprint: document.sinFingerprint } }) };
    Object.assign(document, { personId: clientOnSin(1).id, clientSetBy: 'ADVISOR' });
    assert.equal((await runAutoAttach(DOCUMENT_ID, stale)).outcome, 'advisor_first');
    assert.equal(document.attachOutcome, 'skipped:advisor_first');
  });
});

describe('when an approval runs the step again (#1193)', () => {
  const nothingFor = async (document: Partial<FakeDocument>, at = 1) => {
    const { twenty, approve } = setUp(heldT1(), document);
    const outcome = await approve(at);
    return { outcome, writes: twenty.writes, outcomes: twenty.outcomes };
  };

  it('runs only on a waiting, READY document on no record', async () => {
    for (const [name, document, code] of [
      ['taken off a client by hand', { attachOutcome: 'skipped:unlinked_by_hand' }, 'not_waiting'],
      ['on a client', { attachOutcome: 'waiting:name_unsure', personId: clientOnSin(1).id }, 'not_waiting'],
      ['on a company', { attachOutcome: 'waiting:name_unsure', companyId: clientOnSin(2).id }, 'not_waiting'],
      ['still reading', { attachOutcome: 'waiting:name_unsure', status: 'READING' }, 'not_waiting'],
      ['never run', { attachOutcome: null }, 'not_waiting'],
      ['attached before', { attachOutcome: 'attached' }, 'not_waiting'],
    ] as const) {
      const { outcome, writes, outcomes } = await nothingFor(document);
      assert.deepEqual(outcome, { outcome: 'nothing', code }, name);
      assert.deepEqual([writes, outcomes], [[], []], `${name}: nothing written`);
    }
  });

  it('runs only for a decision on a value the step reads', async () => {
    const { outcome } = await nothingFor({ attachOutcome: 'waiting:name_unsure' }, 2);
    assert.deepEqual(outcome, { outcome: 'nothing', code: 'not_an_attach_fact' }, 'an income line');
    const { twenty } = setUp(heldT1(), { attachOutcome: 'waiting:name_unsure' });
    assert.deepEqual(await handleAttachOnReview({ ...heldT1()[1] }, twenty.dependencies), { outcome: 'nothing', code: 'not_a_decision' });
    assert.deepEqual(await handleAttachOnReview({ ...decide(heldT1()[1]), extractedDocumentId: '' }, twenty.dependencies), {
      outcome: 'nothing',
      code: 'not_an_attach_fact',
    });
  });

  it('an NOA name approved runs it too', async () => {
    const facts = [unreviewed(1, 'noa.taxpayer_name', `${FIRST_NAME} ${LAST_NAME}`, { holdReason: WIDE })];
    const { twenty, approve } = setUp(facts, { documentFamily: 'NOA' });
    assert.deepEqual(await runAutoAttach(DOCUMENT_ID, twenty.dependencies), { outcome: 'wait', code: 'name_unsure' });
    assert.equal((await approve(0)).outcome, 'attached');
  });
});
