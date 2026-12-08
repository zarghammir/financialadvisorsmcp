import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';

import { clientValuesTool } from '../../client-values/twenty-client-values.ts';
import { companyMatchesRoute } from '../../company/company-routes.ts';
import { T2_COMPANY_FIELD_NAMES } from '../../company/t2-company-values.ts';
import { moveFactYearsOnUpdate } from '../../fact-year/twenty-move-fact-years.ts';
import { personMatchesRoute } from '../../person-from-documents/person-routes.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from '../review-seal.ts';
import { TEST_SEAL_KEY, withReviewSeal } from './sealed-fixture.ts';

// #757: each reader that checks the seal gets its key from the app's variable. A reader wired with no
// key would serve nothing as reviewed, and every other test passes the key in by hand.
// Synthetic only. Nothing here reaches a network address: fetch is replaced in every test.

const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
const PERSON_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOCUMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FACT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeea';
const VALUE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeeb';
const STAMP = '2026-11-12T11:00:00.000Z';

// The review route's decision, sealed with the key the app's variable holds in these tests.
const decided = (fields: { status: string; editedValue: string | null }) =>
  withReviewSeal({ id: FACT_ID, ...fields, rejectReason: null, reviewedById: MEMBER.workspaceMemberId, reviewedAt: STAMP, reviewRound: 1 });

type Sent = { root: string; body: string };

// Twenty's API as the client sees it: every request answered from `answer`, by the query's first field.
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

const page = (key: string, nodes: unknown[]) => ({
  [key]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } },
});

let savedKey: string | undefined;
beforeEach(() => {
  savedKey = process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
  process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = TEST_SEAL_KEY;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];
  else process.env[REVIEW_SEAL_KEY_VARIABLE_NAME] = savedKey;
});

const withoutKey = () => delete process.env[REVIEW_SEAL_KEY_VARIABLE_NAME];

describe('the seal key reaches every reader from the app’s variable (#757)', () => {
  it('the chat’s tool serves a sealed value with the key, and none without it', async (context) => {
    const node = {
      ...decided({ status: 'APPROVED', editedValue: null }),
      fieldName: 't1.line_15000_total_income',
      extractedValue: 'fifty-two thousand',
      valueYear: 2025,
      pageNumber: 2,
      boxX: 2,
      boxY: 4,
      boxWidth: 6,
      boxHeight: 2,
      extractedDocument: { id: DOCUMENT_ID, name: 'Tax return' },
      // #1256: the read carries whose fact it is; the chat's tool drops any other person's
      personId: PERSON_ID,
    };
    const sent = fakeTwenty(context, ({ root }) => (root === 'extractedFacts' ? page('extractedFacts', [node]) : {}));

    const served = await clientValuesTool({ personId: PERSON_ID }, MEMBER);
    assert.ok(served.ok, JSON.stringify(served));
    assert.deepEqual(
      served.values.map((value) => value.id),
      [FACT_ID],
    );
    assert.ok(sent.some(({ root }) => root === 'extractedFacts'));

    withoutKey();
    const unkeyed = await clientValuesTool({ personId: PERSON_ID }, MEMBER);
    assert.deepEqual(unkeyed.ok && { values: unkeyed.values, pendingCount: unkeyed.pendingCount }, { values: [], pendingCount: 1 });
  });

  it('the company step decides a sealed name with the key, and none without it', async (context) => {
    const name = {
      ...decided({ status: 'APPROVED', editedValue: null }),
      fieldName: T2_COMPANY_FIELD_NAMES.NAME,
      extractedValue: 'Maple Ridge Holdings Ltd.',
      holdReason: null,
      subject: 'COMPANY',
    };
    fakeTwenty(context, ({ root }) => {
      if (root === 'extractedDocuments')
        return page('extractedDocuments', [{ id: DOCUMENT_ID, documentFamily: 'T2', status: 'READY', companyId: null }]);
      if (root === 'extractedFacts') return page('extractedFacts', [name]);
      if (root === 'companies') return page('companies', []);
      return {};
    });
    const matches = () => companyMatchesRoute({ body: { documentId: DOCUMENT_ID } } as never, { workspaceMemberId: MEMBER.workspaceMemberId });

    const keyed = await matches();
    assert.equal(keyed.ok && keyed.name, 'Maple Ridge Holdings Ltd.', JSON.stringify(keyed));

    withoutKey();
    const unkeyed = await matches();
    assert.equal(unkeyed.ok && unkeyed.name, null, JSON.stringify(unkeyed));
  });

  it('the person step reads a sealed name with the key, and none without it (#531)', async (context) => {
    const name = { ...decided({ status: 'APPROVED', editedValue: null }), fieldName: 'noa.taxpayer_name', extractedValue: 'Avery Testcase', holdReason: null, subject: 'HOLDER' };
    fakeTwenty(context, ({ root }) => {
      if (root === 'extractedDocuments')
        return page('extractedDocuments', [{ id: DOCUMENT_ID, documentFamily: 'NOA', status: 'READY', personId: null }]);
      if (root === 'extractedFacts') return page('extractedFacts', [name]);
      if (root === 'people') return page('people', []);
      return {};
    });
    const matches = () => personMatchesRoute({ body: { documentId: DOCUMENT_ID } } as never, { workspaceMemberId: MEMBER.workspaceMemberId });

    const keyed = await matches();
    assert.deepEqual(keyed.ok && [keyed.firstName, keyed.lastName], ['Avery', 'Testcase'], JSON.stringify(keyed));

    withoutKey();
    assert.deepEqual(await matches(), { ok: false, code: 'no_name' });
  });

  it('the year move files a sealed tax year with the key, and no year without it', async (context) => {
    const before = { ...decided({ status: 'APPROVED', editedValue: null }), extractedValue: '2025' };
    const after = {
      ...decided({ status: 'EDITED', editedValue: '2024' }),
      fieldName: 'noa.tax_year',
      extractedValue: '2025',
      extractedDocumentId: DOCUMENT_ID,
      valueYear: 2025,
      valueYearBasis: 'DOCUMENT',
    };
    const value = {
      id: VALUE_ID,
      fieldName: 'noa.total_income',
      extractedValue: '52000.00',
      editedValue: null,
      status: 'PENDING',
      extractedDocumentId: DOCUMENT_ID,
      valueYear: 2025,
      valueYearBasis: 'DOCUMENT',
      reviewedAt: null,
      reviewedById: null,
      rejectReason: null,
      reviewRound: null,
      reviewSeal: null,
    };
    let stored: { id: string; valueYear: number | null }[] = [];
    fakeTwenty(context, ({ root, body }) => {
      if (root === 'updateExtractedFact') {
        const id = body.includes(VALUE_ID) ? VALUE_ID : FACT_ID;
        const valueYear = JSON.parse(/"valueYear":(null|\d+)/.exec(body)?.[1] ?? '"unread"') as number | null;
        stored = stored.map((fact) => (fact.id === id ? { ...fact, valueYear } : fact));
        return { updateExtractedFact: { id } };
      }
      if (root !== 'extractedFacts') return {};
      // the document's list filters on the document; the one-fact read on the fact
      return page('extractedFacts', body.includes(DOCUMENT_ID) ? stored : stored.filter((fact) => fact.id === FACT_ID));
    });
    const move = async () => {
      stored = [after, value];
      const result = await moveFactYearsOnUpdate({
        properties: { updatedFields: ['status', 'editedValue'], before: { ...after, ...before }, after },
      } as never);
      return { result, years: stored.map((fact) => fact.valueYear) };
    };

    // assert.deepEqual(await move(), { result: { verdict: 'moved', moved: 2 }, years: [2024, 2024] });
    // #1228: the tax year fact itself is never filed under a year: its stored 2025 is cleared; the value follows
    assert.deepEqual(await move(), { result: { verdict: 'moved', moved: 2 }, years: [null, 2024] });

    withoutKey();
    assert.deepEqual(await move(), { result: { verdict: 'moved', moved: 2 }, years: [null, null] });
  });
});
