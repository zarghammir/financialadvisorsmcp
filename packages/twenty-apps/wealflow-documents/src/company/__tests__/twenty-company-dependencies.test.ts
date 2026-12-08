import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  attachDependenciesWith,
  type Client,
  companyDependenciesWith,
  listCompanies,
  MAX_COMPANIES,
} from '../twenty-company-dependencies.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { decidedT2Company, T2_COMPANY_FIELD_NAMES } from '../t2-company-values.ts';
import { ADVISOR, DOCUMENT_ID, id, NOW } from './company-fakes.ts';

const clientAnswering = (answer: (request: unknown) => unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer(request);
  };
  const client: Client = { query: respond, mutation: respond };
  return { requests, client };
};

const NO_COMPANY = { companyId: { is: 'NULL' } };
const allowed = async () => true;

describe('company reads and writes on Twenty (#621)', () => {
  it('lists every company page by page', async () => {
    let page = 0;
    const { client } = clientAnswering(() => {
      page += 1;
      return {
        companies: {
          edges: [{ node: { id: id(page), name: `Company ${page}`, businessNumber: null, taxYearEnd: null } }],
          pageInfo: { hasNextPage: page < 3, endCursor: `cursor-${page}` },
        },
      };
    });
    const { companies, complete } = await listCompanies(client);
    assert.equal(companies.length, 3);
    assert.equal(complete, true);
  });

  it('stops at the cap and says the list is incomplete (R160)', async () => {
    let page = 0;
    const { client } = clientAnswering(() => {
      page += 1;
      return {
        companies: {
          edges: Array.from({ length: 200 }, (_, index) => ({ node: { id: id(page * 1000 + index), name: null } })),
          pageInfo: { hasNextPage: true, endCursor: `cursor-${page}` },
        },
      };
    });
    const { companies, complete } = await listCompanies(client);
    assert.equal(MAX_COMPANIES, 5000);
    assert.equal(companies.length, MAX_COMPANIES);
    assert.equal(complete, false);
  });

  it('claims only a document with no company and no confirm yet, and stamps who and when', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    const dependencies = companyDependenciesWith(client, client, allowed, undefined);
    assert.equal(await dependencies.claimDocument(DOCUMENT_ID, id(4), '2026-11-11T18:00:00.000Z'), true);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: { and: [{ id: { eq: DOCUMENT_ID } }, NO_COMPANY, { companyConfirmedAt: { is: 'NULL' } }] },
            data: { companyConfirmedAt: '2026-11-11T18:00:00.000Z', companyConfirmedById: id(4) },
          },
          id: true,
        },
      },
    ]);
  });

  it('loses the claim when another caller got the row', async () => {
    const { client } = clientAnswering(() => ({ updateExtractedDocuments: [] }));
    assert.equal(await companyDependenciesWith(client, client, allowed, undefined).claimDocument(DOCUMENT_ID, id(4), 'now'), false);
  });

  it('links only a document that still has no company, and says the advisor set it', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [{ id: DOCUMENT_ID }] }));
    assert.equal(await companyDependenciesWith(client, client, allowed, undefined).linkDocument(DOCUMENT_ID, id(1)), true);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: { filter: { and: [{ id: { eq: DOCUMENT_ID } }, NO_COMPANY] }, data: { companyId: id(1), clientSetBy: 'ADVISOR' } },
          id: true,
        },
      },
    ]);
  });

  it('fills each company field only while it is still empty, or older for the year end (R165)', async () => {
    const { requests, client } = clientAnswering(() => ({ updateCompanies: [{ id: id(1) }] }));
    const dependencies = companyDependenciesWith(client, client, allowed, undefined);
    assert.equal(await dependencies.updateCompany(id(1), { businessNumber: '123456789RC0001', taxYearEnd: '2025-12-31' }), true);
    assert.deepEqual(requests, [
      {
        updateCompanies: {
          __args: {
            filter: {
              and: [{ id: { eq: id(1) } }, { or: [{ businessNumber: { is: 'NULL' } }, { businessNumber: { eq: '' } }] }],
            },
            data: { businessNumber: '123456789RC0001' },
          },
          id: true,
        },
      },
      {
        updateCompanies: {
          __args: {
            filter: {
              and: [{ id: { eq: id(1) } }, { or: [{ taxYearEnd: { is: 'NULL' } }, { taxYearEnd: { lt: '2025-12-31' } }] }],
            },
            data: { taxYearEnd: '2025-12-31' },
          },
          id: true,
        },
      },
    ]);
  });

  it('says the fill did not land when a field was set meanwhile', async () => {
    const { client } = clientAnswering(() => ({ updateCompanies: [] }));
    assert.equal(await companyDependenciesWith(client, client, allowed, undefined).updateCompany(id(1), { taxYearEnd: '2025-12-31' }), false);
  });

  it('reads each T2 fact with its review seal, so a decided value is checked (#750)', async () => {
    const node = withReviewSeal({
      id: id(1),
      fieldName: T2_COMPANY_FIELD_NAMES.NAME,
      extractedValue: 'Maple Ridge Holdings Ltd.',
      editedValue: null,
      status: 'APPROVED',
      holdReason: null,
      reviewedById: ADVISOR,
      reviewedAt: NOW.toISOString(),
      subject: 'COMPANY',
    });
    const { requests, client } = clientAnswering(() => ({ extractedFacts: { edges: [{ node }] } }));
    const dependencies = companyDependenciesWith(client, client, allowed, TEST_SEAL_KEY);
    const read = await dependencies.listCompanyFactsAsCaller(DOCUMENT_ID);
    const selection = (requests[0] as { extractedFacts: { edges: { node: Record<string, boolean> } } }).extractedFacts.edges.node;
    for (const field of ['status', 'editedValue', 'rejectReason', 'reviewedById', 'reviewedAt', 'reviewRound', 'reviewSeal']) {
      assert.equal(selection[field], true, field);
    }
    assert.equal(decidedT2Company(read?.facts ?? [], dependencies.sealKey).name, 'Maple Ridge Holdings Ltd.');
    // control: the same read with no key decides nothing
    assert.equal(decidedT2Company(read?.facts ?? [], companyDependenciesWith(client, client, allowed, undefined).sealKey).name, undefined);
  });

  it('answers a read the caller isn’t allowed like a missing document', async () => {
    const { client } = clientAnswering(() => {
      throw new Error('Forbidden');
    });
    assert.equal(await companyDependenciesWith(client, client, allowed, undefined).loadDocumentAsCaller(DOCUMENT_ID), undefined);
  });

  it('gives a company only to company and party facts with no owner', async () => {
    const { requests, client } = clientAnswering((request) =>
      'updateExtractedFacts' in (request as object) ? { updateExtractedFacts: [{ id: id(7) }] } : { extractedFacts: { edges: [] } },
    );
    const dependencies = attachDependenciesWith(client);
    await dependencies.listOwnerlessFacts(DOCUMENT_ID, 200);
    assert.equal(await dependencies.setFactCompany(id(7), id(1)), true);
    const ownerless = [{ personId: { is: 'NULL' } }, NO_COMPANY];
    assert.deepEqual(requests, [
      {
        extractedFacts: {
          __args: {
            filter: {
              and: [{ extractedDocumentId: { eq: DOCUMENT_ID } }, { subject: { in: ['COMPANY', 'PARTY'] } }, ...ownerless],
            },
            orderBy: [{ id: 'AscNullsLast' }],
            first: 200,
          },
          edges: { node: { id: true, subject: true, partyIndex: true, personId: true, companyId: true } },
        },
      },
      {
        updateExtractedFacts: {
          __args: { filter: { and: [{ id: { eq: id(7) } }, ...ownerless] }, data: { companyId: id(1) } },
          id: true,
        },
      },
    ]);
  });
});
