import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { attachPersonFactsOnUpdate } from '../person-routes.ts';

// Synthetic only. Nothing here reaches a network address: fetch is replaced.
describe('the person re-link as Twenty calls it (#767)', () => {
  it('takes the previous person from the event, so a hand change moves that person’s facts', async (context) => {
    const sent: string[] = [];
    context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: { body?: unknown }) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      sent.push(body);
      const data = body.includes('extractedDocuments')
        ? { extractedDocuments: { edges: [{ node: { id: DOCUMENT_ID, personId: id(2) } }] } }
        : { extractedFacts: { edges: [] } };
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const result = await attachPersonFactsOnUpdate({
      properties: { updatedFields: ['personId'], before: { id: DOCUMENT_ID, personId: id(1) }, after: { id: DOCUMENT_ID, personId: id(2) } },
    } as never);

    assert.deepEqual(result, { outcome: 'attached', count: 0 });
    assert.ok(sent.some((body) => body.includes('extractedFacts') && body.includes(id(1))), 'no list of the previous person’s facts');
  });
});
