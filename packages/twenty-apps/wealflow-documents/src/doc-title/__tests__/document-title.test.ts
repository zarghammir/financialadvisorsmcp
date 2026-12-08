import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import {
  documentTitleFor,
  readDocumentYear,
  writeDocumentTitle,
  writeDocumentTitleForFact,
  type DocumentTitleDependencies,
  type TitledDocument,
  type YearFact,
  type YearFacts,
} from '../document-title.ts';

// Made-up records only.
const DOCUMENT_ID = '0d0c0000-0000-4000-8000-0000000000a1';
const REVIEWER = 'aeaeaeae-aaaa-4aaa-8aaa-aaaaaaaaaaae';
const STAMP = '2026-11-12T08:30:00.000Z';

let factCount = 0;
const nextFactId = () => {
  factCount += 1;
  return `fac7fac7-0000-4000-8000-0000000000${factCount.toString(16).padStart(2, '0')}`;
};

// An answer the reader gave and nobody reviewed.
const fact = (fieldName: string, extractedValue: string, overrides: Partial<YearFact> = {}): YearFact => ({
  id: nextFactId(),
  fieldName,
  status: 'PENDING',
  editedValue: null,
  extractedValue,
  reviewedAt: null,
  reviewedById: null,
  rejectReason: null,
  reviewRound: null,
  reviewSeal: null,
  ...overrides,
});

// An answer an advisor approved (or edited) through the review route, with its seal.
const approved = (fieldName: string, extractedValue: string, overrides: Partial<YearFact> = {}): YearFact => {
  const answer = fact(fieldName, extractedValue, { status: 'APPROVED', reviewedAt: STAMP, reviewedById: REVIEWER, ...overrides });
  return withReviewSeal({ ...answer, id: answer.id as string, status: answer.status as string }, TEST_SEAL_KEY);
};

const all = (...facts: YearFact[]): YearFacts => ({ facts, complete: true });

const yearOf = (...facts: YearFact[]) => readDocumentYear(all(...facts), TEST_SEAL_KEY);

const readDocument = (overrides: Partial<TitledDocument> = {}): TitledDocument => ({
  id: DOCUMENT_ID,
  status: 'READY',
  documentFamily: 'T1',
  classifierLabel: null,
  familyReason: null,
  title: null,
  year: null,
  ...overrides,
});

const fake = (document: TitledDocument | undefined, facts: YearFact[], { complete = true } = {}) => {
  const writes: { title: string | null; year: number | null }[] = [];
  const calls: string[] = [];
  const dependencies: DocumentTitleDependencies = {
    loadDocument: async () => {
      calls.push('loadDocument');
      return document === undefined ? undefined : { ...document };
    },
    loadYearFacts: async () => {
      calls.push('loadYearFacts');
      return { facts: facts.map((entry) => ({ ...entry })), complete };
    },
    writeTitle: async (_documentId, title) => {
      calls.push('writeTitle');
      writes.push(title);
      if (document !== undefined) Object.assign(document, title);
    },
    readSealKey: () => TEST_SEAL_KEY,
  };
  return { dependencies, writes, calls };
};

const quietly = async <TResult>(run: () => Promise<TResult>): Promise<{ result: TResult; lines: string[] }> => {
  const lines: string[] = [];
  const log = mock.method(console, 'log', (line: string) => lines.push(line));
  try {
    return { result: await run(), lines };
  } finally {
    log.mock.restore();
  }
};

describe('a read document’s title and year (#1075)', () => {
  it('names a T1, a notice and a T2 by kind and year, as the mockup shows', () => {
    assert.deepEqual(documentTitleFor({ documentFamily: 'T1', classifierLabel: null, familyReason: null }, all(approved('t1.tax_year', '2024')), TEST_SEAL_KEY), {
      title: 'T1 2024',
      year: 2024,
    });
    assert.deepEqual(documentTitleFor({ documentFamily: 'NOA', classifierLabel: null, familyReason: null }, all(approved('noa.tax_year', '2023')), TEST_SEAL_KEY), {
      title: 'Notice of assessment 2023',
      year: 2023,
    });
    // a T2 has no tax year answer: its year is the year its tax year ends
    const yearEnd = approved('t2_schedule_50.tax_year_end', '2024-12-31');
    assert.deepEqual(documentTitleFor({ documentFamily: 'T2', classifierLabel: null, familyReason: null }, all(yearEnd), TEST_SEAL_KEY), {
      title: 'T2 2024',
      year: 2024,
    });
  });

  it('gives the kind alone when no year reads, and nothing when the kind is unknown', () => {
    const none = { classifierLabel: null, familyReason: null };
    assert.deepEqual(documentTitleFor({ documentFamily: 'T2', ...none }, all(), TEST_SEAL_KEY), { title: 'T2', year: null });
    assert.deepEqual(documentTitleFor({ documentFamily: 'UNKNOWN', ...none }, all(approved('t1.tax_year', '2024')), TEST_SEAL_KEY), {
      title: null,
      year: 2024,
    });
    const sure = { documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.statement', familyReason: 'NOT_SUPPORTED' };
    assert.deepEqual(documentTitleFor(sure, all(), TEST_SEAL_KEY), { title: 'Mortgage statement', year: null });
  });

  // CR-2 on #1076: a guessed label never becomes a title. Control: the same label, sure, titles it (above).
  it('gives no title from a label the sorter was not sure of', () => {
    for (const familyReason of ['UNSURE', 'MIXED', 'CHECKLIST', null]) {
      const guess = { documentFamily: 'UNKNOWN', classifierLabel: 'mortgage.statement', familyReason };
      assert.deepEqual(documentTitleFor(guess, all(), TEST_SEAL_KEY), { title: null, year: null }, String(familyReason));
    }
  });

  // CR-2 on #1076: main's documentYear, approved and sealed answers only.
  it('takes the year only from an approved, sealed answer', () => {
    assert.equal(yearOf(approved('t1.tax_year', '2024')), 2024);
    // control: the same answer pending gives no year
    assert.equal(yearOf(fact('t1.tax_year', '2024')), null);
    const pending = { documentFamily: 'T1', classifierLabel: null, familyReason: null };
    assert.deepEqual(documentTitleFor(pending, all(fact('t1.tax_year', '2024')), TEST_SEAL_KEY), { title: 'T1', year: null });
    // an approval with no seal, a broken seal or no key is not an approval
    const sealedAnswer = approved('t1.tax_year', '2024', {});
    assert.equal(yearOf({ ...sealedAnswer, reviewSeal: null }), null);
    assert.equal(yearOf({ ...sealedAnswer, editedValue: '2023' }), null);
    assert.equal(readDocumentYear(all(sealedAnswer), undefined), null);
  });

  it('reads an approved edit, and leaves a rejected answer out', () => {
    assert.equal(yearOf(approved('t1.tax_year', '2023', { status: 'EDITED', editedValue: '2024' })), 2024);
    const rejected = fact('t1.tax_year', '2023', { status: 'REJECTED' });
    assert.equal(yearOf(rejected, approved('t4.tax_year', '2024')), 2024);
    // control: approved, the two years disagree
    assert.equal(yearOf(approved('t1.tax_year', '2023'), approved('t4.tax_year', '2024')), null);
  });

  it('gives no year for two different approved years, and the one year when they agree', () => {
    const returnYear = approved('t1.tax_year', '2024');
    const slipYear = approved('t4.tax_year', '2024');
    assert.equal(yearOf(returnYear, slipYear), 2024);
    assert.equal(yearOf(approved('t1.tax_year', '2024'), approved('t4.tax_year', '2023')), null);
  });

  it('takes a tax year before a date, and a date only when no tax year reads', () => {
    const yearEnd = approved('t2_schedule_50.tax_year_end', '2024-06-30');
    assert.equal(yearOf(approved('noa.tax_year', '2023'), yearEnd), 2023);
    assert.equal(yearOf(approved('noa.tax_year', 'n/a'), yearEnd), 2024);
  });

  it('reads no year from any other answer, nor from text that is no year', () => {
    assert.equal(yearOf(approved('t1.line_15000_total_income', '2024')), null);
    assert.equal(yearOf(approved('t1.tax_year', '24')), null);
    assert.equal(yearOf(approved('t1.tax_year', '1850')), null);
    assert.equal(yearOf(approved('t2_schedule_50.tax_year_end', '31-12-2024')), null);
  });

  // CR-2 on #1076: never a year decided from part of the answers.
  it('gives no year when not every year answer was read', () => {
    const answer = approved('t1.tax_year', '2024');
    assert.equal(readDocumentYear({ facts: [answer], complete: false }, TEST_SEAL_KEY), null);
    // control: the same answers, all read
    assert.equal(readDocumentYear({ facts: [answer], complete: true }, TEST_SEAL_KEY), 2024);
  });
});

describe('writing the title onto the document (#1075)', () => {
  it('writes the title and year once reading ends, and logs codes only', async () => {
    const twenty = fake(readDocument(), [approved('t1.tax_year', '2024')]);
    const { result, lines } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'written', title: { title: 'T1 2024', year: 2024 } });
    assert.deepEqual(twenty.writes, [{ title: 'T1 2024', year: 2024 }]);
    assert.deepEqual(lines, ['document_title written words:yes year:yes']);
    for (const line of lines) assert.doesNotMatch(line, /T1|2024/);
  });

  it('writes a failed read its kind too, so the row still says what it is', async () => {
    const twenty = fake(readDocument({ status: 'FAILED', documentFamily: 'NOA' }), []);
    await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(twenty.writes, [{ title: 'Notice of assessment', year: null }]);
  });

  it('writes nothing while the document is still being read', async () => {
    for (const status of ['UPLOADED', 'PROCESSING', 'WAITING_FOR_BUDGET', 'REJECTED', null]) {
      const twenty = fake(readDocument({ status }), [fact('t1.tax_year', '2024')]);
      const { result } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
      assert.deepEqual(result, { outcome: 'still_reading' }, String(status));
      assert.deepEqual(twenty.writes, []);
    }
  });

  it('writes nothing when the title already stands', async () => {
    const twenty = fake(readDocument({ title: 'T1 2024', year: 2024 }), [approved('t1.tax_year', '2024')]);
    const { result } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.equal(result.outcome, 'unchanged');
    assert.deepEqual(twenty.writes, []);
  });

  it('clears a year that no longer reads', async () => {
    const twenty = fake(readDocument({ title: 'T1 2024', year: 2024 }), [fact('t1.tax_year', '2024', { status: 'REJECTED' })]);
    await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(twenty.writes, [{ title: 'T1', year: null }]);
  });

  it('writes the kind alone over a partial read of the year answers', async () => {
    const twenty = fake(readDocument({ title: 'T1 2024', year: 2024 }), [approved('t1.tax_year', '2024')], { complete: false });
    await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(twenty.writes, [{ title: 'T1', year: null }]);
  });

  it('writes again when the year was edited while it wrote', async () => {
    const facts = [approved('t1.tax_year', '2023')];
    const twenty = fake(readDocument(), facts);
    const write = twenty.dependencies.writeTitle;
    twenty.dependencies.writeTitle = async (documentId, title) => {
      await write(documentId, title);
      // an advisor's edit lands between this run's read and its write
      if (twenty.writes.length === 1) facts[0] = approved('t1.tax_year', '2023', { id: facts[0].id, status: 'EDITED', editedValue: '2024' });
    };
    const { result } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'written', title: { title: 'T1 2024', year: 2024 } });
    assert.deepEqual(twenty.writes, [
      { title: 'T1 2023', year: 2023 },
      { title: 'T1 2024', year: 2024 },
    ]);
  });

  it('reports a failed step by its class alone', async () => {
    const twenty = fake(readDocument(), []);
    twenty.dependencies.loadYearFacts = async () => {
      throw new TypeError('a message that could hold a value');
    };
    const { result, lines } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'failed', error: 'TypeError' });
    assert.deepEqual(lines, ['document_title failed TypeError']);
  });

  it('says so for a document that is gone', async () => {
    const twenty = fake(undefined, []);
    const { result } = await quietly(() => writeDocumentTitle(DOCUMENT_ID, twenty.dependencies));
    assert.deepEqual(result, { outcome: 'not_found' });
  });
});

describe('an answer’s edit (#1075)', () => {
  it('titles the document again when its year answer changes', async () => {
    const edited = approved('t1.tax_year', '2023', { status: 'EDITED', editedValue: '2024' });
    const twenty = fake(readDocument({ title: 'T1 2023', year: 2023 }), [edited]);
    const { result } = await quietly(() =>
      writeDocumentTitleForFact({ after: { fieldName: 't1.tax_year', extractedDocumentId: DOCUMENT_ID } }, twenty.dependencies),
    );
    assert.equal(result.outcome, 'written');
    assert.deepEqual(twenty.writes, [{ title: 'T1 2024', year: 2024 }]);
  });

  it('reads nothing for any other answer', async () => {
    const twenty = fake(readDocument(), []);
    const { result } = await quietly(() =>
      writeDocumentTitleForFact({ after: { fieldName: 't1.line_15000_total_income', extractedDocumentId: DOCUMENT_ID } }, twenty.dependencies),
    );
    assert.deepEqual(result, { outcome: 'not_a_year' });
    assert.deepEqual(twenty.calls, []);
  });

  it('counts an answer renamed away from a year field', async () => {
    const twenty = fake(readDocument({ title: 'T1 2024', year: 2024 }), []);
    await quietly(() =>
      writeDocumentTitleForFact(
        { before: { fieldName: 't1.tax_year', extractedDocumentId: DOCUMENT_ID }, after: { fieldName: 't1.other', extractedDocumentId: DOCUMENT_ID } },
        twenty.dependencies,
      ),
    );
    assert.deepEqual(twenty.writes, [{ title: 'T1', year: null }]);
  });
});
