// No server imports here: the Find page bundles this file into the browser.
import { clientFileId } from '../client-files/client-file-id.ts';
import { NOT_A_BLANK_LINE } from '../clients/clients-model.ts';
import { PAGE_INFO, PAGE_SIZE, type Page, paging, type Read, readAll } from '../clients/read-all.ts';
import { readOpenRowCounts } from '../review/open-rows.ts';

export type FindQuery = (request: never) => Promise<unknown>;
// export type PendingNode = { extractedDocumentId?: string | null; extractionState?: string | null };
export type PendingNode = { extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };
export type CopyNode = { id: string; categoryId?: string | null };

export const batchesOf = (ids: string[]): string[][] => Array.from({ length: Math.ceil(ids.length / PAGE_SIZE) }, (_, at) => ids.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE));

// A copy's id is worked out from its document's, so only the listed documents' copies are read.
export const readCopies = async (query: FindQuery, documentIds: string[]): Promise<CopyNode[]> => {
  const pages = await Promise.all(
    batchesOf(documentIds.map(clientFileId)).map(async (batch) => {
      const result = await query({ attachments: { __args: { first: PAGE_SIZE, filter: { id: { in: batch } } }, edges: { node: { id: true, categoryId: true } } } } as never);
      return ((result as { attachments?: Page<CopyNode> }).attachments?.edges ?? []).map((edge) => edge.node);
    }),
  );
  return pages.flat();
};

// Only the listed documents' waiting values are read, so a busy workspace cannot crowd them out.
export const readPending = async (query: FindQuery, documentIds: string[]): Promise<Read<PendingNode>> => {
  const reads = await Promise.all(
    batchesOf(documentIds).map((batch) =>
      readAll<PendingNode>(async (after) => {
        const result = await query({
          extractedFacts: {
            __args: { ...paging(after), filter: { and: [{ status: { eq: 'PENDING' } }, { extractedDocumentId: { in: batch } }, NOT_A_BLANK_LINE] } },
            pageInfo: PAGE_INFO,
            // edges: { node: { extractedDocumentId: true, extractionState: true } },
            edges: { node: { extractedDocumentId: true, extractionState: true, holdReason: true } },
          },
        } as never);
        return (result as { extractedFacts?: Page<PendingNode> }).extractedFacts;
      }),
    ),
  );
  return { nodes: reads.flatMap((read) => read.nodes), complete: reads.every((read) => read.complete) };
};

// #1257: a document with a value waiting shows the rows Check answers shows open for it. A document
// whose rows could not be counted keeps its waiting count (find-model), and the counts say capped.
export const withOpenRows = async (query: FindQuery, read: Read<PendingNode> | null): Promise<(Read<PendingNode> & { openRows: Record<string, number> }) | null> => {
  if (read === null) return null;
  const waiting = [...new Set(read.nodes.map((node) => node.extractedDocumentId).filter((id): id is string => typeof id === 'string' && id !== ''))];
  const open = await readOpenRowCounts((request) => query(request as never), waiting);
  return { ...read, complete: read.complete && open.complete, openRows: open.counts };
};
