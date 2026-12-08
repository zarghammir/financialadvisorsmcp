import { CoreApiClient } from 'twenty-client-sdk/core';

import { countPdfPages } from './count-pdf-pages.ts';
import { readIntakeLimits, type IntakeLimits } from './intake-limits.ts';
import { type CreatorFields, type DocumentForIntake, type MayProcessDependencies } from './may-process.ts';
import { type CreatedDocument } from './upload-cap.ts';
import { NO_VIRUS_SCANNER } from './virus-scan.ts';
import { readStoredFile } from '../sin-gate/gate.ts';

const loadDocument = async (
  client: CoreApiClient,
  documentId: string,
): Promise<DocumentForIntake | undefined> => {
  const { extractedDocuments } = await client.query({
    extractedDocuments: {
      __args: { filter: { id: { eq: documentId } }, first: 1 },
      edges: {
        node: {
          id: true,
          name: true,
          createdAt: true,
          createdBy: { workspaceMemberId: true },
          attachment: { fileId: true, url: true },
        },
      },
    },
  });
  const node = extractedDocuments?.edges?.[0]?.node;
  if (!node?.id || !node.createdAt) {
    return undefined;
  }
  return {
    id: node.id,
    name: node.name ?? '',
    createdAt: node.createdAt,
    creatorMemberId: node.createdBy?.workspaceMemberId ?? null,
    // A file without a url stays in the list, so the read fails and the file is refused.
    files: (node.attachment ?? []).map((file: { fileId: string; url?: string | null }) => ({ fileId: file.fileId, url: file.url ?? '' })),
  };
};

const PAGE_SIZE = 200;

// Deleted documents count too: deleting uploads must not make room under the cap.
// Oldest first and only up to the document itself, so a full page still decides a cap under 200.
// Uploads without a member (API keys, the app's token, workflows) share one cap: a source is client-set.
const listUploaderDocuments = async (
  client: CoreApiClient,
  limits: IntakeLimits,
  creatorMemberId: string | null,
  sinceIso: string,
  untilIso: string,
): Promise<CreatedDocument[]> => {
  const documents: CreatedDocument[] = [];
  for (const deletedAt of ['NULL', 'NOT_NULL'] as const) {
    const { extractedDocuments } = await client.query({
      extractedDocuments: {
        __args: {
          filter: {
            and: [
              { createdBy: { workspaceMemberId: creatorMemberId === null ? { is: 'NULL' } : { eq: creatorMemberId } } },
              { createdAt: { gte: sinceIso } },
              { createdAt: { lte: untilIso } },
              { deletedAt: { is: deletedAt } },
            ],
          },
          orderBy: [{ createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }],
          first: PAGE_SIZE,
        },
        edges: { node: { id: true, createdAt: true } },
      },
    });
    const edges = extractedDocuments?.edges ?? [];
    if (edges.length >= PAGE_SIZE && limits.maxFilesPerWindow >= PAGE_SIZE) {
      throw new Error('too many documents in the window to count');
    }
    for (const edge of edges) {
      if (edge.node?.id && edge.node.createdAt) {
        documents.push({ id: edge.node.id, createdAt: edge.node.createdAt });
      }
    }
  }
  return documents;
};

// The source is left as sent; the name, which may name someone else, can't be empty.
// The SDK hides these audit subfields. Its optional context shape also works before client generation.
const correctCreation = async (client: CoreApiClient, documentId: string, corrected: CreatorFields) => {
  const createdBy = { workspaceMemberId: corrected.creatorMemberId, name: 'Uploader corrected' } as { context?: null };
  await client.mutation({
    updateExtractedDocument: {
      __args: { id: documentId, data: { createdAt: corrected.createdAt, createdBy } },
      id: true,
    },
  });
  console.warn(`uploader_corrected document ${documentId}`);
};

// No default client: each caller passes the app's, so none falls back to the person who started it (#729).
export const createTwentyIntakeDependencies = (client: CoreApiClient): MayProcessDependencies => {
  const limits = readIntakeLimits(process.env);
  return {
    limits,
    loadDocument: (documentId) => loadDocument(client, documentId),
    listUploaderDocuments: (creatorMemberId, sinceIso, untilIso) =>
      listUploaderDocuments(client, limits, creatorMemberId, sinceIso, untilIso),
    correctCreation: (documentId, corrected) => correctCreation(client, documentId, corrected),
    readFileHead: (url, maxBytes) => readStoredFile(url, maxBytes),
    countPdfPages,
    scanFile: NO_VIRUS_SCANNER,
  };
};
