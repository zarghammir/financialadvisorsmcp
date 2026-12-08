import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { type Client } from '../../company/twenty-company-dependencies.ts';
import { clearClientSetByWith, linkDocumentWith, listAttachFactsWith, loadAttachDocumentWith, recordAttachOutcomeWith } from '../twenty-attach.ts';

const clientAnswering = (answer: (request: unknown) => unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer(request);
  };
  const client: Client = { query: respond, mutation: respond };
  return { requests, client };
};

describe('automatic attach reads and writes on Twenty (#987)', () => {
  it('links only a document with no person and no company, and says who set it, in one write', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    assert.equal(await linkDocumentWith(client)(DOCUMENT_ID, 'companyId', id(2), 'AUTO_CREATED'), true);
    assert.deepEqual(requests[0], {
      updateExtractedDocuments: {
        __args: {
          filter: { and: [{ id: { eq: DOCUMENT_ID } }, { personId: { is: 'NULL' } }, { companyId: { is: 'NULL' } }] },
          data: { companyId: id(2), clientSetBy: 'AUTO_CREATED' },
        },
        id: true,
      },
    });
  });

  it('counts a link that changed no row as lost to the advisor', async () => {
    const { client } = clientAnswering(() => ({ updateExtractedDocuments: [] }));
    assert.equal(await linkDocumentWith(client)(DOCUMENT_ID, 'personId', id(2), 'AUTO_ATTACHED'), false);
  });

  it('writes the outcome code alone onto the one document, and says when no row took it (#1016)', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    assert.equal(await recordAttachOutcomeWith(client)(DOCUMENT_ID, 'waiting:no_fingerprint'), true);
    assert.deepEqual(requests, [
      { updateExtractedDocuments: { __args: { filter: { id: { eq: DOCUMENT_ID } }, data: { attachOutcome: 'waiting:no_fingerprint' } }, id: true } },
    ]);
    const { client: none } = clientAnswering(() => ({ updateExtractedDocuments: [] }));
    assert.equal(await recordAttachOutcomeWith(none)(DOCUMENT_ID, 'created'), false);
    const { requests: emptied, client: emptying } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    assert.equal(await recordAttachOutcomeWith(emptying)(DOCUMENT_ID, null), true);
    assert.deepEqual(emptied, [{ updateExtractedDocuments: { __args: { filter: { id: { eq: DOCUMENT_ID } }, data: { attachOutcome: null } }, id: true } }]);
  });

  it('writes a run’s code that linked nothing only where the step made no link (#1194)', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [] }));
    assert.equal(await recordAttachOutcomeWith(client)(DOCUMENT_ID, 'skipped:advisor_first', { unlessStepLinked: true }), false);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: {
              and: [
                { id: { eq: DOCUMENT_ID } },
                {
                  or: [
                    { clientSetBy: { is: 'NULL' } },
                    { not: { clientSetBy: { in: ['AUTO_ATTACHED', 'AUTO_CREATED'] } } },
                    { and: [{ personId: { is: 'NULL' } }, { companyId: { is: 'NULL' } }] },
                  ],
                },
              ],
            },
            data: { attachOutcome: 'skipped:advisor_first' },
          },
          id: true,
        },
      },
    ]);
  });

  it('clears who set it only while the document keeps that link and that value', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    assert.equal(await clearClientSetByWith(client)(DOCUMENT_ID, { personId: id(2), companyId: null }, 'AUTO_ATTACHED'), true);
    assert.deepEqual(requests[0], {
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [{ id: { eq: DOCUMENT_ID } }, { personId: { eq: id(2) } }, { companyId: { is: 'NULL' } }, { clientSetBy: { eq: 'AUTO_ATTACHED' } }],
          },
          data: { clientSetBy: null },
        },
        id: true,
      },
    });
  });

  it('loads the document with the entries’ identity fields', async () => {
    const node = { id: DOCUMENT_ID, documentFamily: 'T1', status: 'READY', personId: null, companyId: '', sinFingerprint: 'sealed' };
    const { requests, client } = clientAnswering(() => ({ extractedDocuments: { edges: [{ node }] } }));
    assert.deepEqual(await loadAttachDocumentWith(client)(DOCUMENT_ID, ['sinFingerprint']), {
      id: DOCUMENT_ID,
      documentFamily: 'T1',
      status: 'READY',
      personId: null,
      companyId: null,
      values: { sinFingerprint: 'sealed' },
    });
    assert.deepEqual(Object.keys((requests[0] as { extractedDocuments: { edges: { node: object } } }).extractedDocuments.edges.node), [
      'id',
      'documentFamily',
      'status',
      'personId',
      'companyId',
      'sinFingerprint',
    ]);
  });

  it('reads only the entry’s facts, and calls a list that says "more" with no cursor incomplete', async () => {
    const { requests, client } = clientAnswering(() => ({ extractedFacts: { edges: [], pageInfo: { hasNextPage: true, endCursor: null } } }));
    assert.deepEqual(await listAttachFactsWith(client)(DOCUMENT_ID, ['t1.first_name']), { facts: [], complete: false });
    const filter = (requests[0] as { extractedFacts: { __args: { filter: unknown } } }).extractedFacts.__args.filter;
    assert.deepEqual(filter, { and: [{ extractedDocumentId: { eq: DOCUMENT_ID } }, { fieldName: { in: ['t1.first_name'] } }] });
  });
});
