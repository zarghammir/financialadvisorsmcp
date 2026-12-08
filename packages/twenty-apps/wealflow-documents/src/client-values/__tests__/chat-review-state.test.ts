import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { answerClientValues, type ClientValuesAnswer, type FieldOutcome, type NotFound, type PersonFact } from '../client-values.ts';
import { reviewSeal } from '../../review/review-seal.ts';

// wf-chat-words-1125: three wrong things the chat said on the 11-25 walk (made-up client "Alex Sample"):
// (1) "all values are reviewed, none pending" while values waited; (2) the company's T2 "may not be in the
// workspace" while it was there, unreviewed; (3) two T1 2024 files cited as one "T1 2024 p.N".
// Made-up clients, documents and amounts only; amounts are short so no run of digits reads as a SIN.

const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const SEAL_KEY = 's'.repeat(32);
const ALEX = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const SAMPLE_CO = 'ffffffff-ffff-4fff-8fff-ffffffffff01';
const T1_OLD = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccc01';
const T1_V2 = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccc02';
const NOA = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccc03';
const T2 = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccc04';
const DOCUMENTS: Record<string, { name: string; title: string; family: string }> = {
  [T1_OLD]: { name: 'alex-sample-T1-2024.pdf', title: 'T1 2024', family: 'T1' },
  [T1_V2]: { name: 'alex-sample-T1-2024-v2.pdf', title: 'T1 2024', family: 'T1' },
  [NOA]: { name: 'alex-sample-NOA-2024.pdf', title: 'Notice of assessment 2024', family: 'NOA' },
  [T2]: { name: 'sample-holdings-T2-2024.pdf', title: 'T2 2024', family: 'T2' },
};

let next = 0;
type Shape = Partial<PersonFact> & { fieldName: string; documentId: string };
const fact = (shape: Shape, reviewed: boolean): PersonFact => {
  const document = DOCUMENTS[shape.documentId];
  const id = `eeeeeeee-eeee-4eee-8eee-${String((next += 1)).padStart(12, 'e')}`;
  const base: PersonFact = {
    id,
    extractedValue: '1,000.00',
    editedValue: null,
    status: reviewed ? 'APPROVED' : 'PENDING',
    rejectReason: null,
    reviewedById: reviewed ? MEMBER.workspaceMemberId : null,
    reviewedAt: reviewed ? 'stamped' : null,
    reviewRound: reviewed ? 1 : null,
    reviewSeal: null,
    valueYear: 2024,
    valueYearBasis: 'DOCUMENT',
    pageNumber: 1,
    boxX: 1,
    boxY: 1,
    boxWidth: 1,
    boxHeight: 1,
    documentName: document.name,
    documentTitle: document.title,
    documentFamily: document.family,
    documentYear: 2024,
    extractionState: null,
    holdReason: null,
    personId: document.family === 'T2' ? null : ALEX,
    companyId: document.family === 'T2' ? SAMPLE_CO : null,
    ...shape,
  };
  if (!reviewed) return base;
  return { ...base, reviewSeal: reviewSeal({ factId: id, status: 'APPROVED', editedValue: null, rejectReason: null, reviewedById: MEMBER.workspaceMemberId, reviewedAt: 'stamped', reviewRound: 1 }, SEAL_KEY) };
};

const ask = async (input: Record<string, unknown>, facts: PersonFact[], complete = true) => {
  const answer: ClientValuesAnswer = await answerClientValues({
    input,
    context: MEMBER,
    dependencies: {
      listPersonFactsAsCaller: async (personId) => ({ facts: facts.filter((one) => one.personId === personId), complete }),
      listCompanyFactsAsCaller: async (companyId) => ({ facts: facts.filter((one) => one.companyId === companyId), complete }),
      clientNameAsCaller: async () => 'Alex Sample',
      companyNameAsCaller: async () => 'Sample Holdings Ltd.',
      sealKey: SEAL_KEY,
    },
  });
  assert.ok(answer.ok);
  return answer;
};
const isNotFound = (one: FieldOutcome | NotFound): one is NotFound => one.outcome === 'notFound';
// The skill's text without its commented-out lines, so an old rule left in a comment never passes for a live one.
const SKILL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'client-values.skill.ts'), 'utf8')
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

// Alex as the walk left him: one T1 (the old file only), the NOA; some lines approved, others waiting.
const alexOneT1 = () => [
  fact({ fieldName: 't1.line_20800_registered_retirement_savings_plan_deduction', documentId: T1_OLD, extractedValue: '1,500.00', pageNumber: 4 }, true),
  fact({ fieldName: 't1.line_15000_total_income', documentId: T1_OLD, extractedValue: '50,000.00', pageNumber: 3 }, true),
  fact({ fieldName: 't1.line_12000_taxable_dividends', documentId: T1_OLD, extractedValue: '3,300.00', pageNumber: 2 }, false),
  fact({ fieldName: 't1.line_10100_employment_income', documentId: T1_OLD, extractedValue: '46,700.00', pageNumber: 2 }, false),
  // a line the reader found blank waits for no review (#926)
  fact({ fieldName: 't1.line_12700_taxable_capital_gains', documentId: T1_OLD, extractedValue: null, extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.', pageNumber: 2 }, false),
  fact({ fieldName: 'noa.rrsp_deduction_limit', documentId: NOA, extractedValue: '9,400.00', pageNumber: 2, valueYear: 2025, valueYearBasis: 'NEXT_YEAR' }, true),
  fact({ fieldName: 'noa.total_income', documentId: NOA, extractedValue: '52,000.00', pageNumber: 1 }, false),
];

describe('wf-chat-words-1125 (1): never "all values reviewed" while values wait', () => {
  it('a question whose matches are all approved still carries the whole file\'s waiting count', async () => {
    const answer = await ask({ personId: ALEX, field: '20800', year: 2024 }, alexOneT1());
    assert.deepEqual(answer.values.map((value) => value.value), ['1,500.00']);
    // the walk's Q4: what matched is all reviewed, which the chat read as "the client's values are"
    assert.equal(answer.pendingCount, 0);
    // dividends, employment income and the NOA's total income wait; the blank line does not
    assert.equal(answer.pendingOnFileCount, 3);
    assert.match(answer.pendingSay, /3 values on file for this client are still waiting for advisor review/);
    assert.match(answer.pendingSay, /Never say all values are reviewed/);
  });

  it('a year with nothing on file (the walk\'s Q5) says the waiting values too', async () => {
    const answer = await ask({ personId: ALEX, field: 'total income', year: 2025 }, alexOneT1());
    assert.equal(answer.pendingCount, 0);
    assert.equal(answer.pendingOnFileCount, 3);
    const notFound = (answer.outcomes ?? []).find(isNotFound);
    assert.equal(notFound?.waitingOnFile, 3);
    assert.match(notFound?.say ?? '', /3 values on this client's documents are still waiting for review/);
  });

  it('says none is waiting only when every value is decided and the whole file was read', async () => {
    const decided = alexOneT1().filter((one) => one.status === 'APPROVED' || one.extractionState === 'blank');
    const all = await ask({ personId: ALEX, field: '20800' }, decided);
    assert.equal(all.pendingOnFileCount, 0);
    assert.match(all.pendingSay, /^No value on file for this client is waiting for review/);
    const partial = await ask({ personId: ALEX, field: '20800' }, decided, false);
    assert.match(partial.pendingSay, /Not every value could be read\. Never say all values are reviewed/);
    const partialWaiting = await ask({ personId: ALEX }, alexOneT1(), false);
    assert.match(partialWaiting.pendingSay, /^At least 3 values on file/);
  });

  it('the skill tells the model the two counts apart and never to claim all reviewed', () => {
    assert.match(SKILL, /pendingCount counts only the values that match the question; pendingOnFileCount counts every value on file/);
    assert.match(SKILL, /Never say that all values are reviewed, or that none are pending, unless pendingOnFileCount is 0, allRead is true and no document has pagesNotRead/);
  });
});

describe('review of #1263: pages not read, the client boundary, a cut list, the documents rule', () => {
  const allDecided = () => alexOneT1().filter((one) => one.status === 'APPROVED' || one.extractionState === 'blank');
  const unreadNote = (status = 'PENDING') =>
    fact({ fieldName: 't1.page_not_read', documentId: T1_OLD, extractedValue: '', pageNumber: 5, holdReason: 'Page 5 could not be read.', status }, false);

  it('P2-2: every value decided but a page not read: never "none waiting", the page is named, and the counts agree', async () => {
    const answer = await ask({ personId: ALEX }, [...allDecided(), unreadNote()]);
    // the note counts, as Check counts it, and as pendingCount does: the matched count is never above the file's
    assert.equal(answer.pendingCount, 1);
    assert.equal(answer.pendingOnFileCount, 1);
    assert.doesNotMatch(answer.pendingSay, /^No value on file for this client is waiting/);
    assert.match(answer.pendingSay, /Not read: page 5 \(the note may name more pages\) of T1 2024, so the values on that page are unknown\. Never say all values are reviewed/);
    const asked = await ask({ personId: ALEX, field: '20800' }, [...allDecided(), unreadNote()]);
    assert.ok(asked.pendingCount <= asked.pendingOnFileCount);
  });

  it('P2-2: even with the note itself decided, the page not read keeps "none waiting" from being said', async () => {
    const answer = await ask({ personId: ALEX }, [...allDecided(), unreadNote('REJECTED')]);
    assert.equal(answer.pendingOnFileCount, 0);
    assert.match(answer.pendingSay, /^No value read so far is waiting for review\. Not read: page 5/);
    assert.match(answer.pendingSay, /Never say all values are reviewed/);
    assert.match(SKILL, /unless pendingOnFileCount is 0, allRead is true and no document has pagesNotRead/);
  });

  it('P3-1: another client\'s rows in the read never reach documents, the counts or the twins', async () => {
    const ALEXA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
    const OTHER_T1 = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccc09';
    DOCUMENTS[OTHER_T1] = { name: 'alexa-other-T1.pdf', title: 'T1 2024', family: 'T1' };
    const alexas = [
      fact({ fieldName: 't1.line_15000_total_income', documentId: OTHER_T1, personId: ALEXA, pageNumber: 3 }, false),
      fact({ fieldName: 't1.page_not_read', documentId: OTHER_T1, personId: ALEXA, extractedValue: '', pageNumber: 7 }, false),
    ];
    // the read hands back every row it was given: only answerClientValues' own filter keeps Alexa out
    const answer: ClientValuesAnswer = await answerClientValues({
      input: { personId: ALEX, field: 'total income', year: 2024 },
      context: MEMBER,
      dependencies: { listPersonFactsAsCaller: async () => ({ facts: [...alexOneT1(), ...alexas], complete: true }), sealKey: SEAL_KEY },
    });
    assert.ok(answer.ok);
    assert.equal(answer.pendingOnFileCount, 3);
    assert.deepEqual(answer.documents.map((one) => one.document).sort(), ['Notice of assessment 2024', 'T1 2024']);
    assert.ok(answer.documents.every((one) => !one.sameKindAndYear));
    assert.ok(!JSON.stringify(answer).includes(OTHER_T1));
    assert.ok(!JSON.stringify(answer).includes('alexa-other'));
    assert.doesNotMatch(answer.pendingSay, /page 7/);
  });

  it('P3-2: a list cut at 30 documents says so, and the skill then never says a form is not on file', async () => {
    const many = Array.from({ length: 31 }, (_, index) => {
      const id = `bbbbbbbb-bbbb-4bbb-8bbb-dddddddd${String(index).padStart(4, 'd')}`;
      DOCUMENTS[id] = { name: `old-${index}.pdf`, title: `T1 ${1990 + index}`, family: 'T1' };
      return fact({ fieldName: 't1.line_15000_total_income', documentId: id, documentYear: 1990 + index, valueYear: 1990 + index }, true);
    });
    const cut = await ask({ personId: ALEX }, many);
    assert.equal(cut.documents.length, 30);
    assert.equal(cut.documentsAll, false);
    const whole = await ask({ personId: ALEX }, many.slice(0, 30));
    assert.equal(whole.documentsAll, true);
    assert.match(SKILL, /When documentsAll is false, the list was cut: a document not listed may still be on file/);
  });

  it('P2-1: the documents rule applies only when nothing asked is in values, so a checked value is still given', () => {
    assert.match(SKILL, /When nothing asked is in values and a listed document of that kind has waiting values, say it is on file/);
    assert.doesNotMatch(SKILL, /and a document of that kind is listed, say it is on file and how many of its values wait for review, and that no checked value can be given from it/);
  });
});

describe('wf-chat-words-1125 (2): a T2 on file but not reviewed is said to be there and waiting', () => {
  const t2 = () => [
    fact({ fieldName: 't2_schedule_50.t2_line_360', documentId: T2, extractedValue: '48,000.00', pageNumber: 1 }, false),
    fact({ fieldName: 't2_schedule_50.schedule_125_line_8000', documentId: T2, extractedValue: '180,000.00', pageNumber: 3 }, false),
    fact({ fieldName: 't2_schedule_50.schedule_100_line_1001', documentId: T2, extractedValue: '24,500.00', pageNumber: 2 }, false),
  ];

  it('nothing matched the words, yet the T2 is listed with its waiting values and the notFound says so', async () => {
    // the walk's Q13: "taxable income" does not find the T2's line 360 by its stored name
    const answer = await ask({ companyId: SAMPLE_CO, field: 'taxable income', year: 2024 }, t2());
    assert.deepEqual(answer.values, []);
    assert.deepEqual(
      answer.documents.map((one) => [one.document, one.file, one.sourceWords, one.taxYear, one.checked, one.waiting]),
      [['T2 2024', null, 'filed T2', 2024, 0, 3]],
    );
    assert.match(answer.documents[0].say, /^T2 2024 \(filed T2, tax year 2024\) is on file for this client: 0 values checked by an advisor, 3 values waiting for review\.$/);
    assert.equal(answer.documents[0].documentChip, `[[record:extractedDocument:${T2}:T2 2024]]`);
    const notFound = (answer.outcomes ?? []).find(isNotFound);
    assert.equal(notFound?.waitingOnFile, 3);
    assert.match(notFound?.say ?? '', /Never say a document may be missing or not in the workspace/);
  });

  it('a line found by its code is pending, and the T2 is still listed as on file', async () => {
    const answer = await ask({ companyId: SAMPLE_CO, field: 'line 360' }, t2());
    assert.deepEqual((answer.outcomes ?? []).map((one) => one.outcome), ['pending']);
    assert.equal(answer.documents.length, 1);
    assert.equal(answer.pendingOnFileCount, 3);
  });

  it('pages not read are listed on their document', async () => {
    const unread = fact({ fieldName: 't2.page_not_read', documentId: T2, extractedValue: '', pageNumber: 4, holdReason: 'Page 4 could not be read.' }, false);
    const answer = await ask({ companyId: SAMPLE_CO }, [...t2(), unread]);
    assert.deepEqual(answer.documents[0].pagesNotRead, [4]);
    // a page not read is said as that page, never counted as a value waiting
    assert.equal(answer.documents[0].waiting, 3);
    assert.match(answer.documents[0].say, /Not read: page 4 \(the note may name more pages\)\./);
  });

  it('the skill tells the model a listed document is on file and never "may not be in the workspace"', () => {
    assert.match(SKILL, /a listed document of that kind has waiting values, say it is on file, how many of its values wait for review/);
    assert.match(SKILL, /Never say a listed document may be missing or may not be in the workspace/);
  });
});

describe('wf-chat-words-1125 (3): two files of one kind and year are named by file and page', () => {
  const twoT1s = () => [
    fact({ fieldName: 't1.line_15000_total_income', documentId: T1_OLD, extractedValue: '50,000.00', pageNumber: 3 }, true),
    fact({ fieldName: 't1.line_15000_total_income', documentId: T1_V2, extractedValue: '50,000.00', pageNumber: 3 }, true),
    fact({ fieldName: 't1.line_12000_taxable_dividends', documentId: T1_V2, extractedValue: '3,300.00', pageNumber: 2 }, false),
    fact({ fieldName: 'noa.total_income', documentId: NOA, extractedValue: '52,000.00', pageNumber: 1 }, true),
  ];

  it('each T1 2024 value names its own file, in its chip too; the NOA, alone of its kind, does not', async () => {
    const answer = await ask({ personId: ALEX, field: 'total income', year: 2024 }, twoT1s());
    const t1s = answer.values.filter((value) => value.source === 'filed_t1');
    assert.deepEqual(t1s.map((value) => value.file).sort(), ['alex-sample-T1-2024-v2.pdf', 'alex-sample-T1-2024.pdf']);
    assert.ok(t1s.every((value) => value.sameKindAndYear === true));
    assert.deepEqual(
      t1s.map((value) => value.documentChip).sort(),
      [
        `[[record:extractedDocument:${T1_OLD}:T1 2024, file alex-sample-T1-2024.pdf p.3]]`,
        `[[record:extractedDocument:${T1_V2}:T1 2024, file alex-sample-T1-2024-v2.pdf p.3]]`,
      ],
    );
    const [noa] = answer.values.filter((value) => value.source === 'assessed_noa');
    assert.equal(noa.sameKindAndYear, undefined);
    assert.equal(noa.documentChip, `[[record:extractedDocument:${NOA}:Notice of assessment 2024 p.1]]`);
  });

  it('an outcome on one of the two files names it too, and the documents list marks both', async () => {
    const answer = await ask({ personId: ALEX, field: 'dividends', year: 2024 }, twoT1s());
    const [pending] = (answer.outcomes ?? []).filter((one): one is FieldOutcome => !isNotFound(one));
    assert.equal(pending.outcome, 'pending');
    assert.equal(pending.file, 'alex-sample-T1-2024-v2.pdf');
    assert.equal(pending.documentChip, `[[record:extractedDocument:${T1_V2}:T1 2024, file alex-sample-T1-2024-v2.pdf p.2]]`);
    const marked = answer.documents.filter((one) => one.sameKindAndYear).map((one) => one.file).sort();
    assert.deepEqual(marked, ['alex-sample-T1-2024-v2.pdf', 'alex-sample-T1-2024.pdf']);
    assert.ok(answer.documents.filter((one) => one.sameKindAndYear).every((one) => /Another document of the same kind and year is on file/.test(one.say)));
  });

  it('with one T1 the chip stays as before: no file, no flag', async () => {
    const answer = await ask({ personId: ALEX, field: 'total income', year: 2024 }, twoT1s().filter((one) => one.documentId !== T1_V2));
    const [t1] = answer.values.filter((value) => value.source === 'filed_t1');
    assert.equal(t1.documentChip, `[[record:extractedDocument:${T1_OLD}:T1 2024 p.3]]`);
    assert.equal(t1.sameKindAndYear, undefined);
    // review of #1263 (P3-6): the file's name only where two documents share a kind and year, as main
    assert.equal(t1.file, undefined);
    assert.ok(answer.documents.every((one) => one.file === null));
    assert.ok(!JSON.stringify(answer).includes('alex-sample-T1-2024.pdf'));
  });

  it('two documents with one title but different years are not twins (review of #1263, P3-5)', async () => {
    const untitled = (year: number, name: string) =>
      fact({ fieldName: 't1.line_15000_total_income', documentId: year === 2024 ? T1_OLD : T1_V2, documentTitle: null, documentName: name, documentYear: year, valueYear: year }, true);
    const answer = await ask({ personId: ALEX, field: 'total income' }, [untitled(2024, 'Tax return'), untitled(2023, 'Tax return')]);
    assert.deepEqual(answer.documents.map((one) => one.sameKindAndYear), [false, false]);
    assert.ok(answer.values.every((value) => value.sameKindAndYear === undefined));
  });

  it('the skill tells the model to name the file and page for every value when two files share a kind and year', () => {
    assert.match(SKILL, /sameKindAndYear true, more than one document of that kind and year is on file/);
    assert.match(SKILL, /for every value give its file \(the file field, also in its documentChip\) and its page/);
  });
});
