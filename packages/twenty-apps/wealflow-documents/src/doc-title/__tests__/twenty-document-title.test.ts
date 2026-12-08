import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type Client } from '../../company/twenty-company-dependencies.ts';
import { readDocumentYear, YEAR_FIELD_NAMES } from '../document-title.ts';
import { documentTitleDependenciesWith, MAX_YEAR_FACTS } from '../twenty-document-title.ts';

// Made-up records only.
const DOCUMENT_ID = '0d0c0000-0000-4000-8000-0000000000a1';

const clientAnswering = (answer: unknown) => {
  const requests: Record<string, unknown>[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer;
  };
  const client: Client = { query: respond, mutation: respond };
  return { requests, client };
};

describe('the title step’s calls to Twenty (#1075)', () => {
  it('reads the document’s status, kind, sorter label, title and year', async () => {
    const { client } = clientAnswering({
      extractedDocuments: {
        edges: [
          {
            node: {
              id: DOCUMENT_ID,
              status: 'READY',
              documentFamily: 'T1',
              classifierLabel: 'personal_tax.t1_return',
              familyReason: 'NOT_SUPPORTED',
              title: 'T1 2024',
              year: 2024,
            },
          },
        ],
      },
    });
    assert.deepEqual(await documentTitleDependenciesWith(client).loadDocument(DOCUMENT_ID), {
      id: DOCUMENT_ID,
      status: 'READY',
      documentFamily: 'T1',
      classifierLabel: 'personal_tax.t1_return',
      familyReason: 'NOT_SUPPORTED',
      title: 'T1 2024',
      year: 2024,
    });
  });

  it('asks only for the document’s year answers, with what their approval is read from', async () => {
    const node = {
      id: 'f1',
      fieldName: 't1.tax_year',
      status: 'EDITED',
      editedValue: '2024',
      extractedValue: '2023',
      reviewedAt: '2026-11-12T08:30:00.000Z',
      reviewedById: 'aeaeaeae-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      rejectReason: null,
      reviewRound: 1,
      reviewSeal: 'seal',
    };
    const { requests, client } = clientAnswering({ extractedFacts: { pageInfo: { hasNextPage: false, endCursor: 'c1' }, edges: [{ node }] } });
    assert.deepEqual(await documentTitleDependenciesWith(client).loadYearFacts(DOCUMENT_ID), { facts: [node], complete: true });
    const filter = (requests[0] as { extractedFacts: { __args: { filter: unknown } } }).extractedFacts.__args.filter;
    assert.deepEqual(filter, { extractedDocumentId: { eq: DOCUMENT_ID }, fieldName: { in: [...YEAR_FIELD_NAMES] } });
    assert.ok(YEAR_FIELD_NAMES.includes('t1.tax_year') && YEAR_FIELD_NAMES.includes('t2_schedule_50.tax_year_end'));
  });

  // CR-2 on #1076: a year is never decided from part of the answers.
  const pagedClient = (pages: { nodes: number; pageInfo?: Record<string, unknown> }[]) => {
    const requests: Record<string, unknown>[] = [];
    let served = 0;
    const respond = async (request: never) => {
      requests.push(request);
      const page = pages[Math.min(requests.length - 1, pages.length - 1)];
      const edges = Array.from({ length: page.nodes }, () => {
        served += 1;
        return { node: { id: `f${served}`, fieldName: 't1.tax_year', status: 'PENDING', extractedValue: '2024' } };
      });
      // 'next' stands for a new cursor on every page
      const pageInfo = page.pageInfo?.endCursor === 'next' ? { ...page.pageInfo, endCursor: `c${requests.length}` } : page.pageInfo;
      return { extractedFacts: { edges, ...(pageInfo === undefined ? {} : { pageInfo }) } };
    };
    return { requests, client: { query: respond, mutation: respond } as Client };
  };

  it('reads every page of year answers', async () => {
    const { requests, client } = pagedClient([
      { nodes: 100, pageInfo: { hasNextPage: true, endCursor: 'c1' } },
      { nodes: 3, pageInfo: { hasNextPage: false, endCursor: 'c2' } },
    ]);
    const read = await documentTitleDependenciesWith(client).loadYearFacts(DOCUMENT_ID);
    assert.equal(read.facts.length, 103);
    assert.equal(read.complete, true);
    assert.equal((requests[1] as { extractedFacts: { __args: { after?: string } } }).extractedFacts.__args.after, 'c1');
  });

  it('says the read is partial past the cap, with no cursor, or with no page word', async () => {
    const tooMany = pagedClient([{ nodes: 100, pageInfo: { hasNextPage: true, endCursor: 'next' } }]);
    const over = await documentTitleDependenciesWith(tooMany.client).loadYearFacts(DOCUMENT_ID);
    assert.equal(over.complete, false);
    assert.ok(over.facts.length > MAX_YEAR_FACTS && tooMany.requests.length <= MAX_YEAR_FACTS / 100 + 1);
    for (const pageInfo of [{ hasNextPage: true }, { hasNextPage: true, endCursor: '' }, undefined]) {
      const { client } = pagedClient([{ nodes: 2, pageInfo }]);
      assert.equal((await documentTitleDependenciesWith(client).loadYearFacts(DOCUMENT_ID)).complete, false, JSON.stringify(pageInfo));
    }
  });

  // CR-1 on #1076: a server that keeps promising more must not keep the read going.
  it('stops on an empty page or a repeated cursor, and then gives no year', async () => {
    const answers = [
      [{ nodes: 1, pageInfo: { hasNextPage: true, endCursor: 'c1' } }, { nodes: 0, pageInfo: { hasNextPage: true, endCursor: 'c2' } }],
      [{ nodes: 1, pageInfo: { hasNextPage: true, endCursor: 'same' } }],
    ];
    for (const pages of answers) {
      const { requests, client } = pagedClient(pages);
      const guarded: Client = {
        query: async (request: never) => {
          if (requests.length >= 10) throw new Error('the read did not stop');
          return client.query(request);
        },
        mutation: client.mutation,
      };
      const read = await documentTitleDependenciesWith(guarded).loadYearFacts(DOCUMENT_ID);
      assert.equal(read.complete, false, JSON.stringify(pages));
      assert.equal(requests.length, 2, JSON.stringify(pages));
      assert.equal(readDocumentYear(read, undefined), null);
    }
  });

  it('writes the title and year, and nothing else, onto the document', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocument: { id: DOCUMENT_ID } });
    await documentTitleDependenciesWith(client).writeTitle(DOCUMENT_ID, { title: 'T2', year: null });
    assert.deepEqual(requests, [{ updateExtractedDocument: { __args: { id: DOCUMENT_ID, data: { title: 'T2', year: null } }, id: true } }]);
  });
});
