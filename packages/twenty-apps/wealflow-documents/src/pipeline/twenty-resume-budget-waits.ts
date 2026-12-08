import { CoreApiClient } from 'twenty-client-sdk/core';

import {
  failWaitingNoSchema,
  releaseWaitingForPick,
  resumeWaitingExtraction,
} from '../extract/twenty-extract-document.ts';
import { monthHasRoom } from '../sin-gate/spend.ts';
import { WAITING_FOR_BUDGET } from './read-document.ts';
import { type ResumeBudgetWaitsDependencies, resumeBudgetWaits, type WaitingDocument } from './resume-budget-waits.ts';
import { resumeWaitingRead } from './twenty-read-document.ts';

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

type QueryClient = { query: (request: never) => Promise<unknown> };

// Oldest upload first, by the server's createdAt; the id breaks a tie.
export const listWaitingDocuments = async (client: QueryClient, first: number): Promise<WaitingDocument[]> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: {
        filter: { status: { eq: WAITING_FOR_BUDGET } },
        orderBy: [{ createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }],
        first,
      },
      edges: { node: { id: true, pagesReadAt: true, documentFamily: true } },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  if (!Array.isArray(edges)) throw new Error('the waiting document list did not come back');
  return edges.flatMap((edge) => {
    const node = asRecord(asRecord(edge).node);
    if (typeof node.id !== 'string') return [];
    const pagesRead = typeof node.pagesReadAt === 'string' && node.pagesReadAt !== '';
    return [{ id: node.id, pagesRead, family: typeof node.documentFamily === 'string' ? node.documentFamily : null }];
  });
};

const ocrTaken = (outcome: Awaited<ReturnType<typeof resumeWaitingRead>>): boolean =>
  !('skipped' in outcome);

// Always the application: a cron run has no person, and the ledger and page files need the app's role.
export const createTwentyResumeBudgetWaitsDependencies = (
  client: CoreApiClient = new CoreApiClient({ runAs: 'application' }),
  startedAt = Date.now(),
): ResumeBudgetWaitsDependencies => ({
  monthHasRoom: (needUsd) => monthHasRoom(needUsd),
  listWaiting: (first) => listWaitingDocuments(client, first),
  resumeReading: async (documentId) => ocrTaken(await resumeWaitingRead(documentId)),
  resumeValues: async (documentId) =>
    (await resumeWaitingExtraction(documentId, startedAt, client as never)) !== 'not_claimed',
  releaseForPick: (documentId) => releaseWaitingForPick(client as never, documentId),
  failNoSchema: (documentId) => failWaitingNoSchema(client as never, documentId),
});

export const resumeWaitingDocuments = () => resumeBudgetWaits(createTwentyResumeBudgetWaitsDependencies());
