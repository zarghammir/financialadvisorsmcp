import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  answerClientValues,
  MAX_VALUES,
  NO_REVIEWED_VALUE,
  pendingSayOf,
  type ClientValuesAnswer,
  type ClientValuesDependencies,
  type PersonFact,
} from '../client-values.ts';
import { PERSON_FACT_SELECTION, toPersonFact } from '../person-fact-read.ts';
import { decideReview } from '../../review/review-decision.ts';
import { reviewSeal } from '../../review/review-seal.ts';

// Synthetic only, with few digits so no run of them reads as a SIN. The SIN is the app's
// existing synthetic one (check-facts.test.ts).
const PERSON_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOCUMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
// Only whether a stamp is set counts, not its time.
const STAMPED = 'stamped';
const YEAR = 2025;
const EARLIER = YEAR - 1;
const PAGE = 2;
const BOX = { x: 2, y: 4, width: 6, height: 2 };
const LINE = '15000';
const TOTAL_INCOME = `t1.line_${LINE}_total_income`;
const TOTAL_TITLE = `Total income (line ${LINE})`;
const AMOUNT = 'fifty-two thousand';
const SYNTHETIC_SIN = '046-454-286';
const ID_TAIL = 'eeeeeeeeeeee';
const factId = (key: string) => `eeeeeeee-eeee-4eee-8eee-${(ID_TAIL + key).slice(-ID_TAIL.length)}`;

const SEAL_KEY = 's'.repeat(32);
const OTHER_KEY = 'o'.repeat(32);

// The seal the review route writes over a fact's decision and stamp.
const sealOf = (fact: PersonFact, key = SEAL_KEY) =>
  reviewSeal(
    {
      factId: fact.id,
      status: fact.status,
      editedValue: fact.editedValue,
      rejectReason: fact.rejectReason,
      reviewedById: fact.reviewedById,
      reviewedAt: fact.reviewedAt,
      reviewRound: fact.reviewRound ?? 0,
    },
    key,
  );

// Sealed after the overrides, as the route would, unless a test sets the seal itself.
const fact = (key: string, overrides: Partial<PersonFact> = {}): PersonFact => {
  const unsealed = unsealedFact(key, overrides);
  return 'reviewSeal' in overrides ? unsealed : { ...unsealed, reviewSeal: sealOf(unsealed) };
};

const unsealedFact = (key: string, overrides: Partial<PersonFact>): PersonFact => ({
  id: factId(key),
  fieldName: TOTAL_INCOME,
  extractedValue: AMOUNT,
  editedValue: null,
  status: 'APPROVED',
  rejectReason: null,
  reviewedById: MEMBER.workspaceMemberId,
  reviewedAt: STAMPED,
  reviewRound: 1,
  reviewSeal: null,
  valueYear: YEAR,
  pageNumber: PAGE,
  boxX: BOX.x,
  boxY: BOX.y,
  boxWidth: BOX.width,
  boxHeight: BOX.height,
  documentId: DOCUMENT_ID,
  documentName: 'Tax return',
  // #1256: the read carries whose fact it is; the tool drops any other person's
  personId: PERSON_ID,
  ...overrides,
});

// null: the app has no seal key (an undefined argument would take the default).
const store = (facts: PersonFact[] | undefined, complete = true, sealKey: string | null = SEAL_KEY) => {
  const reads: string[] = [];
  const dependencies: ClientValuesDependencies = {
    listPersonFactsAsCaller: async (personId) => {
      reads.push(personId);
      return facts === undefined ? undefined : { facts, complete };
    },
    sealKey: sealKey ?? undefined,
  };
  return { dependencies, reads };
};

const ask = (
  input: unknown,
  facts: PersonFact[] | undefined,
  context: unknown = MEMBER,
  complete = true,
  sealKey: string | null = SEAL_KEY,
) => {
  const backing = store(facts, complete, sealKey);
  return answerClientValues({ input, context, dependencies: backing.dependencies }).then((answer) => ({ answer, reads: backing.reads }));
};

const values = (answer: ClientValuesAnswer) => (answer.ok ? answer.values : assert.fail(`refused: ${answer.code}`));

// Twenty's chat chip body (twenty-shared CHAT_REFERENCE_BODY_PATTERN), so a chip here renders there.
const CHIP = /^\[\[record:(extractedFact|extractedDocument):([\da-f-]+):((?:[^[\]\n\r]|\[[^[\]\n\r]*\])*)\]\]$/;

describe('client values for the AI chat: who may ask', () => {
  it('refuses without a signed-in member, so it never reads with the app’s own access', async () => {
    for (const context of [undefined, null, {}, { workspaceMemberId: MEMBER.workspaceMemberId, userWorkspaceId: null }, { workspaceMemberId: null, userWorkspaceId: MEMBER.userWorkspaceId }, { workspaceMemberId: '', userWorkspaceId: '' }]) {
      // Called directly: ask() would put the member back for an undefined context.
      const { dependencies, reads } = store([fact('a')]);
      const answer = await answerClientValues({ input: { personId: PERSON_ID }, context, dependencies });
      assert.equal(answer.ok, false);
      assert.equal(answer.ok ? undefined : answer.code, 'no_member');
      assert.deepEqual(reads, []);
    }
  });

  it('asks for a person id, and says nothing backs an unknown one instead of failing', async () => {
    const forged = await ask({ personId: 'Robert; drop table' }, [fact('a')]);
    assert.deepEqual(forged.answer.ok ? undefined : forged.answer.code, 'missing_person');
    assert.deepEqual(forged.reads, []);
    assert.equal((await ask({}, [fact('a')])).answer.ok, false);

    const unknown = await ask({ personId: PERSON_ID }, []);
    // assert.deepEqual(unknown.answer, { ok: true, values: [], pendingCount: 0, allRead: true, say: NO_REVIEWED_VALUE });
    // wf-chat-words-1125: the whole file's review state comes with every answer
    assert.deepEqual(unknown.answer, {
      ok: true, values: [], pendingCount: 0, allRead: true, say: NO_REVIEWED_VALUE,
      pendingOnFileCount: 0, pendingSay: pendingSayOf(0, 0, true), documents: [], documentsAll: true,
    });
  });

  it('answers a read it was refused with a code and plain words, never the error', async () => {
    const { answer } = await ask({ personId: PERSON_ID }, undefined);
    assert.equal(answer.ok, false);
    if (!answer.ok) {
      assert.equal(answer.code, 'read_failed');
      assert.doesNotMatch(answer.say, /error|graphql|token/i);
    }
  });
});

describe('client values for the AI chat: only reviewed values', () => {
  it('returns approved and edited values with a review stamp, and counts the rest as not yet reviewed', async () => {
    const facts = [
      fact('a'),
      fact('b', { fieldName: 'noa.row_taxable_income', status: 'EDITED', editedValue: 'forty-eight thousand' }),
      fact('c', { fieldName: 'noa.row_total_payable', status: 'PENDING', reviewedAt: null }),
      fact('d', { fieldName: 'noa.row_employment_income', status: 'EDITED', editedValue: 'changed', reviewedAt: null }),
      fact('f', { fieldName: 'noa.row_dividends', status: 'APPROVED', reviewedAt: '' }),
      fact('ab', { fieldName: 'noa.row_interest', status: 'REJECTED' }),
    ];
    const { answer } = await ask({ personId: PERSON_ID }, facts);
    assert.deepEqual(
      values(answer).map((value) => [value.title, value.value]),
      [
        ['Taxable income', 'forty-eight thousand'],
        [TOTAL_TITLE, AMOUNT],
      ],
    );
    assert.equal(answer.ok && answer.pendingCount, 3);
    assert.equal(answer.ok && answer.say, undefined);
  });

  // #750: the review guard runs once, so a status or stamp written around the review route can stay.
  it('serves no approved or edited value whose seal does not check, and counts it as not yet reviewed', async () => {
    const sealed = fact('a');
    const forged = [
      fact('b', { reviewSeal: null }),
      fact('c', { status: 'EDITED', editedValue: 'forged', reviewSeal: sealed.reviewSeal }),
      { ...fact('d'), editedValue: 'changed after the seal' },
      { ...fact('e'), reviewedById: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
      { ...fact('ab'), reviewRound: 2 },
      { ...fact('ac'), reviewSeal: sealOf(unsealedFact('ac', {}), OTHER_KEY) },
      { ...fact('ad'), reviewRound: null },
    ];
    const { answer } = await ask({ personId: PERSON_ID }, [sealed, ...forged]);
    assert.deepEqual(
      values(answer).map((value) => value.id),
      [sealed.id],
    );
    assert.equal(answer.ok && answer.pendingCount, forged.length);
  });

  it('serves what the review route decided: its seal and this check agree, however Twenty spells the time', async () => {
    const now = new Date('2026-11-12T11:00:00.000Z');
    const decided = (key: string, action: Parameters<typeof decideReview>[0]['action']) => {
      const pending = fact(key, { status: 'PENDING', reviewedById: null, reviewedAt: null, reviewRound: null, reviewSeal: null });
      const patch = decideReview({ fact: { ...pending, holdReason: null }, action, actorId: MEMBER.workspaceMemberId, now, sealKey: SEAL_KEY });
      return { ...pending, ...patch, reviewedAt: '2026-11-12T11:00:00+00:00' };
    };
    const approved = decided('a', { kind: 'approve' });
    const edited = decided('b', { kind: 'edit', value: 'fifty-three thousand' });
    const { answer } = await ask({ personId: PERSON_ID }, [approved, edited]);
    assert.deepEqual(
      values(answer).map((value) => value.id),
      [approved.id, edited.id],
    );
    assert.equal(answer.ok && answer.pendingCount, 0);
  });

  it('serves nothing as reviewed when the app has no seal key', async () => {
    const { answer } = await ask({ personId: PERSON_ID }, [fact('a')], MEMBER, true, null);
    // assert.deepEqual(answer, { ok: true, values: [], pendingCount: 1, allRead: true, say: NO_REVIEWED_VALUE });
    // wf-chat-words-1125
    assert.deepEqual({ ...answer, documents: undefined }, {
      ok: true, values: [], pendingCount: 1, allRead: true, say: NO_REVIEWED_VALUE,
      pendingOnFileCount: 1, pendingSay: pendingSayOf(1, 1, true), documents: undefined, documentsAll: true,
    });
    assert.deepEqual(answer.ok && answer.documents.map((one) => [one.checked, one.waiting]), [[0, 1]]);
  });

  it('says no reviewed value backs it when every value is still pending', async () => {
    const { answer } = await ask({ personId: PERSON_ID }, [fact('a', { status: 'PENDING', reviewedAt: null })]);
    // assert.deepEqual(answer, { ok: true, values: [], pendingCount: 1, allRead: true, say: NO_REVIEWED_VALUE });
    // wf-chat-words-1125
    assert.deepEqual({ ...answer, documents: undefined }, {
      ok: true, values: [], pendingCount: 1, allRead: true, say: NO_REVIEWED_VALUE,
      pendingOnFileCount: 1, pendingSay: pendingSayOf(1, 1, true), documents: undefined, documentsAll: true,
    });
    assert.deepEqual(answer.ok && answer.documents.map((one) => [one.checked, one.waiting]), [[0, 1]]);
  });

  it('narrows by line, words or year, newest year first, and says when it could not read them all', async () => {
    const facts = [
      fact('a', { valueYear: EARLIER }),
      fact('b'),
      fact('c', { fieldName: 'noa.row_rrsp_deduction_limit' }),
    ];
    const byLine = await ask({ personId: PERSON_ID, field: LINE }, facts);
    assert.deepEqual(values(byLine.answer).map((value) => value.year), [YEAR, EARLIER]);
    const byWords = await ask({ personId: PERSON_ID, field: 'RRSP' }, facts);
    assert.deepEqual(values(byWords.answer).map((value) => value.title), ['Rrsp deduction limit']);
    // #818 item 3: a line is answered by its answer alone, never by a value another page prints
    const beside = [fact('b'), fact('d', { fieldName: `${TOTAL_INCOME}.on_t2125` })];
    assert.deepEqual(values((await ask({ personId: PERSON_ID, field: LINE }, beside)).answer).map((value) => value.id), [factId('b')]);
    // and one not yet reviewed adds nothing to wait for
    const pending = await ask({ personId: PERSON_ID, field: LINE }, [
      fact('d', { fieldName: `${TOTAL_INCOME}.on_t2125`, status: 'PENDING', reviewedAt: null }),
    ]);
    assert.equal(pending.answer.ok && pending.answer.pendingCount, 0);
    // asked by its form, it answers
    assert.deepEqual(values((await ask({ personId: PERSON_ID, field: 'T2125' }, beside)).answer).map((value) => value.id), [factId('d')]);
    const byYear = await ask({ personId: PERSON_ID, year: EARLIER }, facts);
    assert.deepEqual(values(byYear.answer).map((value) => value.id), [factId('a')]);

    const many = [...Array.from({ length: MAX_VALUES }, (_, index) => fact(`${index}`)), fact('f')];
    const capped = await ask({ personId: PERSON_ID }, many);
    assert.equal(values(capped.answer).length, MAX_VALUES);
    assert.equal(capped.answer.ok && capped.answer.allRead, false);
    const partial = await ask({ personId: PERSON_ID }, [fact('a')], MEMBER, false);
    assert.equal(partial.answer.ok && partial.answer.allRead, false);
  });
});

describe('client values for the AI chat: where each value came from', () => {
  it('gives the page, the box and two chips the chat copies as they are', async () => {
    const [value] = values((await ask({ personId: PERSON_ID }, [fact('a')])).answer);
    // assert.deepEqual(value, {
    //   id: factId('a'),
    //   title: TOTAL_TITLE,
    //   value: AMOUNT,
    //   year: YEAR,
    //   page: PAGE,
    //   box: BOX,
    //   factChip: `[[record:extractedFact:${factId('a')}:${TOTAL_TITLE} ${YEAR}]]`,
    //   documentChip: `[[record:extractedDocument:${DOCUMENT_ID}:Tax return p.${PAGE}]]`,
    // });
    // #1256: the fact's chip names its source; the value says filed or assessed and its form's year
    assert.deepEqual(value, {
      id: factId('a'),
      title: TOTAL_TITLE,
      value: AMOUNT,
      year: YEAR,
      page: PAGE,
      box: BOX,
      factChip: `[[record:extractedFact:${factId('a')}:${TOTAL_TITLE} ${YEAR}, filed T1]]`,
      documentChip: `[[record:extractedDocument:${DOCUMENT_ID}:Tax return p.${PAGE}]]`,
      outcome: 'value',
      source: 'filed_t1',
      sourceWords: 'filed T1',
      document: 'Tax return',
      documentTaxYear: null,
      // wf-chat-words-1125: no file field, as on main, while the document is the only one of its kind and year
    });
  });

  it('keeps a chip whole whatever the document is called', async () => {
    const odd = fact('a', { documentName: 'Tax ]] [[record:x:y:z]]\nnext', pageNumber: null, valueYear: null });
    const [value] = values((await ask({ personId: PERSON_ID }, [odd])).answer);
    assert.match(value.factChip, CHIP);
    assert.match(value.documentChip ?? '', CHIP);
    assert.equal(value.documentChip, `[[record:extractedDocument:${DOCUMENT_ID}:Tax record:x:y:z next]]`);
  });

  it('gives no document chip when the value has no document', async () => {
    const [value] = values((await ask({ personId: PERSON_ID }, [fact('a', { documentId: null, documentName: null })])).answer);
    assert.equal(value.documentChip, null);
  });
});

describe('client values for the AI chat: never a SIN, never a file link', () => {
  it('leaves out a SIN fact and any value that shows a SIN', async () => {
    const facts = [
      fact('a', { fieldName: 'noa.sin', extractedValue: 'masked' }),
      fact('b', { fieldName: 'noa.row_employment_income', status: 'EDITED', editedValue: SYNTHETIC_SIN }),
      fact('c'),
    ];
    const { answer } = await ask({ personId: PERSON_ID }, facts);
    assert.deepEqual(values(answer).map((value) => value.id), [factId('c')]);
    assert.equal(JSON.stringify(answer).includes(SYNTHETIC_SIN), false);
  });

  // A document's name is the uploaded file's name, which nothing screens on the way in (CR-1 B1).
  it('names the document "Document" when its name shows a SIN, and still links it', async () => {
    const { answer } = await ask({ personId: PERSON_ID }, [fact('a', { documentName: `Return ${SYNTHETIC_SIN}.pdf` })]);
    const [value] = values(answer);
    assert.equal(value.documentChip, `[[record:extractedDocument:${DOCUMENT_ID}:Document p.${PAGE}]]`);
    assert.equal(JSON.stringify(answer).includes(SYNTHETIC_SIN), false);
  });

  // A NOA row with no line code is named after its printed label, which comes from the page.
  it('titles a value "Value" when its field name shows a SIN, and still gives the value', async () => {
    const { answer } = await ask({ personId: PERSON_ID }, [fact('a', { fieldName: `noa.row_${SYNTHETIC_SIN}` })]);
    const [value] = values(answer);
    assert.equal(value.title, 'Value');
    assert.equal(value.value, AMOUNT);
    // assert.equal(value.factChip, `[[record:extractedFact:${factId('a')}:Value ${YEAR}]]`);
    assert.equal(value.factChip, `[[record:extractedFact:${factId('a')}:Value ${YEAR}, assessed NOA]]`);
    assert.equal(JSON.stringify(answer).includes(SYNTHETIC_SIN), false);
  });

  // #1256: the outcomes, the document's title, the client's name and the words asked are screened as the values are
  it('never shows a SIN in an outcome, a document title, the client’s name or the words asked', async () => {
    const pending = (key: string, overrides: Partial<PersonFact>) =>
      fact(key, { status: 'PENDING', reviewedById: null, reviewedAt: null, reviewRound: null, reviewSeal: null, ...overrides });
    const facts = [
      pending('a', { fieldName: 'noa.sin', extractedValue: SYNTHETIC_SIN }),
      pending('b', { fieldName: `t1.line_${LINE}_${SYNTHETIC_SIN}`, extractedValue: SYNTHETIC_SIN }),
      pending('c', { extractedValue: SYNTHETIC_SIN, documentTitle: `T1 ${SYNTHETIC_SIN}` }),
      fact('d', { documentTitle: `T1 ${SYNTHETIC_SIN}` }),
    ];
    const dependencies = { ...store(facts).dependencies, clientNameAsCaller: async () => `Alex ${SYNTHETIC_SIN}` };
    const answer = await answerClientValues({ input: { personId: PERSON_ID, field: LINE }, context: MEMBER, dependencies });
    assert.equal(JSON.stringify(answer).includes(SYNTHETIC_SIN), false);
    assert.ok(answer.ok);
    // the SIN fact is no outcome at all; the others are, under plain words
    assert.deepEqual(answer.outcomes?.map((one) => one.outcome), ['pending', 'pending']);
    assert.equal(answer.client, undefined);
    assert.deepEqual(answer.values.map((value) => value.document), ['Document']);
    // asked with a SIN in the words, the answer never repeats it
    const asked = await answerClientValues({ input: { personId: PERSON_ID, field: SYNTHETIC_SIN }, context: MEMBER, dependencies });
    assert.equal(JSON.stringify(asked).includes(SYNTHETIC_SIN), false);
    // and the SIN fact is never found by its own name
    const bySin = await ask({ personId: PERSON_ID, field: 'sin' }, [fact('e', { fieldName: 'noa.sin', extractedValue: SYNTHETIC_SIN })]);
    assert.deepEqual(bySin.answer.ok && [bySin.answer.values, bySin.answer.outcomes?.map((one) => one.outcome)], [[], ['notFound']]);
  });

  it('reads no file field, so no signed link can reach the chat', () => {
    const selected = JSON.stringify(PERSON_FACT_SELECTION);
    for (const fileField of ['attachment', 'pageImages', 'pageWords', 'url']) assert.doesNotMatch(selected, new RegExp(fileField));
    // assert.deepEqual(PERSON_FACT_SELECTION.extractedDocument, { id: true, name: true });
    // #1256: the document's title, year and family, still no file field
    assert.deepEqual(PERSON_FACT_SELECTION.extractedDocument, { id: true, name: true, title: true, year: true, documentFamily: true });
  });

  // #757: a seal field left out of the read, or a round read as null, would un-review every real approval.
  it('reads every seal field, so a sealed value read back from Twenty is served', async () => {
    for (const field of ['status', 'editedValue', 'rejectReason', 'reviewedById', 'reviewedAt', 'reviewRound', 'reviewSeal']) {
      assert.equal(PERSON_FACT_SELECTION[field as keyof typeof PERSON_FACT_SELECTION], true, field);
    }
    const sealed = fact('a', { reviewedAt: '2026-11-12T11:00:00.000Z' });
    // The node holds only what the read asks for, as Twenty hands it back: an empty text as "", the time respelled.
    const stored: Record<string, unknown> = {
      ...sealed,
      editedValue: '',
      rejectReason: '',
      reviewedAt: '2026-11-12T11:00:00+00:00',
      extractedDocument: { id: DOCUMENT_ID, name: 'Tax return' },
    };
    const node = Object.fromEntries(Object.keys(PERSON_FACT_SELECTION).map((key) => [key, stored[key]]));
    const read = toPersonFact(node);
    assert.ok(read !== undefined);
    const { answer } = await ask({ personId: PERSON_ID }, [read]);
    assert.deepEqual(
      values(answer).map((value) => value.id),
      [sealed.id],
    );
    // control: the same node with its seal emptied is counted as not yet reviewed
    const { answer: unsealed } = await ask({ personId: PERSON_ID }, [toPersonFact({ ...node, reviewSeal: '' }) as PersonFact]);
    assert.equal(unsealed.ok && unsealed.pendingCount, 1);
  });

  it('maps a read row, and drops one without an id or status', () => {
    const row = {
      ...Object.fromEntries(Object.keys(PERSON_FACT_SELECTION).map((key) => [key, null])),
      id: factId('a'),
      fieldName: TOTAL_INCOME,
      status: 'APPROVED',
      reviewedAt: STAMPED,
      valueYear: YEAR,
      pageNumber: PAGE,
      extractedDocument: { id: DOCUMENT_ID, name: 'Tax return' },
    };
    assert.equal(toPersonFact(row)?.documentName, 'Tax return');
    assert.equal(toPersonFact(row)?.boxX, null);
    assert.equal(toPersonFact({ ...row, id: undefined }), undefined);
    assert.equal(toPersonFact({ ...row, status: true }), undefined);
  });

  // #926: what a client's values show for a line found blank on the form
  it('a blank line is never a value and never "waiting for review"; approved by hand it is still no value', async () => {
    const blank = (key: string, overrides: Partial<PersonFact> = {}) =>
      fact(key, { extractedValue: null, status: 'PENDING', reviewedById: null, reviewedAt: null, reviewRound: null, reviewSeal: null, valueYear: null, extractionState: 'blank', ...overrides });
    const pending = await ask({ personId: PERSON_ID, field: LINE }, [blank('a')]);
    // assert.deepEqual(pending.answer, { ok: true, values: [], pendingCount: 0, allRead: true, say: NO_REVIEWED_VALUE });
    // #1256: and the chat is told it is blank as read
    assert.deepEqual(
      pending.answer.ok && [pending.answer.values, pending.answer.pendingCount, pending.answer.say, pending.answer.outcomes?.map((one) => [one.outcome, 'checked' in one && one.checked])],
      [[], 0, NO_REVIEWED_VALUE, [['blank', false]]],
    );
    // control: the same undecided fact with no blank state waits for review
    const unmarked = await ask({ personId: PERSON_ID, field: LINE }, [blank('a', { extractionState: null })]);
    assert.equal(unmarked.answer.ok && unmarked.answer.pendingCount, 1);
    // a blank line somebody approved, sealed like any decision: no amount is shown for it
    const approved = await ask({ personId: PERSON_ID, field: LINE }, [fact('b', { extractedValue: null, extractionState: 'blank' })]);
    // assert.deepEqual(approved.answer, { ok: true, values: [], pendingCount: 0, allRead: true, say: NO_REVIEWED_VALUE });
    // #1256: and the chat is told it is blank, checked
    assert.deepEqual(
      approved.answer.ok && [approved.answer.values, approved.answer.pendingCount, approved.answer.say, approved.answer.outcomes?.map((one) => [one.outcome, 'checked' in one && one.checked])],
      [[], 0, NO_REVIEWED_VALUE, [['blank', true]]],
    );
    assert.equal(PERSON_FACT_SELECTION.extractionState, true);
  });

  // #930: the read passes the state through, so a blank line is known as one
  it('reads a fact’s extraction state, and none when it is not text', () => {
    const node = { id: factId('s'), status: 'PENDING', fieldName: TOTAL_INCOME };
    assert.equal(toPersonFact({ ...node, extractionState: 'blank' })?.extractionState, 'blank');
    assert.equal(toPersonFact({ ...node, extractionState: 'present' })?.extractionState, 'present');
    for (const extractionState of [undefined, null, '', 7]) assert.equal(toPersonFact({ ...node, extractionState })?.extractionState, null, String(extractionState));
  });
});
