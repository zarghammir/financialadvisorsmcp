import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { listDocumentFacts, FACT_PAGE_SIZE } from '../twenty-review-dependencies.ts';

// #779: Twenty returns at most 200 rows a page, so a long pending list must page, not stop at one.
type Request = { extractedFacts: { __args: { first: number; after?: string } } };

const pagedClient = (total: number) => {
  const requests: Request['extractedFacts']['__args'][] = [];
  const client = {
    query: async (request: Request) => {
      const { first, after } = request.extractedFacts.__args;
      requests.push({ first, ...(after !== undefined ? { after } : {}) });
      const start = after === undefined ? 0 : Number(after);
      // as the server: never more than 200, whatever `first` asks
      const end = Math.min(start + Math.min(first, 200), total);
      const edges = Array.from({ length: end - start }, (_, n) => ({ node: { id: `fact-${start + n}`, status: 'PENDING' } }));
      return { extractedFacts: { edges, pageInfo: { hasNextPage: end < total, endCursor: end === start ? null : String(end) } } };
    },
  };
  return { requests, client: client as never };
};

describe('the review route’s pending list (#779)', () => {
  it('pages past 200 until there is no next page', async () => {
    const { requests, client } = pagedClient(450);
    const { facts, complete } = await listDocumentFacts(client, 'document');
    assert.equal(facts.length, 450);
    assert.equal(new Set(facts.map((fact) => fact.id)).size, 450);
    assert.equal(complete, true);
    assert.deepEqual(requests, [{ first: FACT_PAGE_SIZE }, { first: FACT_PAGE_SIZE, after: '200' }, { first: FACT_PAGE_SIZE, after: '400' }]);
    assert.ok(FACT_PAGE_SIZE <= 200);
  });

  it('is complete on one short page, and not complete past its last page', async () => {
    assert.deepEqual((await listDocumentFacts(pagedClient(3).client, 'document')).facts.length, 3);
    const endless = await listDocumentFacts(pagedClient(5000).client, 'document');
    assert.equal(endless.complete, false);
    assert.equal(endless.facts.length, 1000);
  });

  // #891: a line's hold depends on its decided values too, so the list is not cut to undecided ones.
  it('asks for every value of the document, decided ones included', async () => {
    const filters: unknown[] = [];
    const client = {
      query: async (request: { extractedFacts: { __args: { filter: unknown } } }) => {
        filters.push(request.extractedFacts.__args.filter);
        return { extractedFacts: { edges: [{ node: { id: 'one', status: 'APPROVED' } }, { node: { id: 'two', status: 'PENDING' } }], pageInfo: { hasNextPage: false, endCursor: null } } };
      },
    };
    const { facts } = await listDocumentFacts(client as never, 'document');
    assert.deepEqual(filters, [{ extractedDocumentId: { eq: 'document' } }]);
    assert.deepEqual(facts.map((fact) => fact.status), ['APPROVED', 'PENDING']);
  });
});
