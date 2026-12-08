import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent } from 'twenty-sdk/define';

import { type StoredFile } from '../extract/extract-document.ts';
import { readIntakeLimits } from '../intake/intake-limits.ts';
import { readStoredFile } from '../sin-gate/gate.ts';
import { type ClassifyDocumentDependencies, classifyDocument, type ClassifyFields } from './classify-document.ts';
import { FAMILY_NOT_PICKED } from './family-not-picked.ts';

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

type Client = {
  query: (request: never) => Promise<unknown>;
  mutation: (request: never) => Promise<unknown>;
};

const updatedRows = (answer: unknown): number => {
  const rows = asRecord(answer).updateExtractedDocuments;
  return Array.isArray(rows) ? rows.length : 0;
};

// Twenty reads a select never set as null; UNKNOWN is its default
export { FAMILY_NOT_PICKED };

// One UPDATE … WHERE … RETURNING: of two deliveries of one event, only one gets the row back.
// Pages read, never sorted, no family picked yet. The sweep adds its own parts (#749).
export const claimForClassifying = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  classifiedAt: string,
  alsoRequired: unknown[] = [],
): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: documentId } },
              { status: { eq: 'PROCESSING' } },
              { pagesReadAt: { is: 'NOT_NULL' } },
              { classifiedAt: { is: 'NULL' } },
              FAMILY_NOT_PICKED,
              ...alsoRequired,
            ],
          },
          data: { classifiedAt },
        },
        id: true,
      },
    } as never),
  ) === 1;

// Any family set after the claim is a person's (ruling 74): the write then matches no row.
export const writeClassification = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  fields: ClassifyFields,
): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: { filter: { and: [{ id: { eq: documentId } }, FAMILY_NOT_PICKED] }, data: fields },
        id: true,
      },
    } as never),
  ) === 1;

export const readPageWords = async (client: Pick<Client, 'query'>, documentId: string): Promise<StoredFile[] | undefined> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: { filter: { id: { eq: documentId } }, first: 1 },
      edges: { node: { pageWords: { label: true, url: true } } },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  if (!Array.isArray(edges) || edges.length !== 1) return undefined;
  const files = asRecord(asRecord(edges[0]).node).pageWords;
  if (!Array.isArray(files)) return undefined;
  return files
    .map(asRecord)
    .flatMap((file) => (typeof file.label === 'string' && typeof file.url === 'string' ? [{ label: file.label, url: file.url }] : []));
};

export const readRefusedPages = async (client: Pick<Client, 'query'>, documentId: string): Promise<number[]> => {
  const answer = await client.query({
    extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node: { refusedPages: true } } },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  const pages = Array.isArray(edges) && edges.length === 1 ? asRecord(asRecord(edges[0]).node).refusedPages : [];
  return (Array.isArray(pages) ? pages : []).filter((page): page is string => typeof page === 'string').map(Number);
};

// the extractor's limit: a words file is a few hundred kilobytes, read whole or not at all
export const MAX_WORDS_FILE_BYTES = 8 * 1024 * 1024;

// A words file cut short is no words file: the sort holds the document as WORDS_UNREADABLE.
export const wordsFileWhole = (read: { sizeInBytes?: number; head: Uint8Array }): Uint8Array => {
  if (read.sizeInBytes !== read.head.length) throw new Error('the words file was not read whole');
  return read.head;
};

// Requests are cast through `never`: the generated client may predate the new fields.
export const createTwentyClassifyDependencies = (): ClassifyDocumentDependencies => {
  const client = new CoreApiClient({ runAs: 'application' }) as unknown as Client;
  const maxBytes = Math.min(MAX_WORDS_FILE_BYTES, readIntakeLimits(process.env).maxFileBytes);
  return {
    claimDocument: (documentId, classifiedAt) => claimForClassifying(client, documentId, classifiedAt),
    readPageWords: (documentId) => readPageWords(client, documentId),
    readRefusedPages: (documentId) => readRefusedPages(client, documentId),
    readWordsFile: async (file) => wordsFileWhole(await readStoredFile(file.url, maxBytes)),
    writeResult: (documentId, fields) => writeClassification(client, documentId, fields),
    now: () => new Date(),
  };
};

type ReadDocumentRecord = {
  id: string;
  status?: string | null;
  pagesReadAt?: string | null;
  classifiedAt?: string | null;
  documentFamily?: string | null;
};

// Cheap checks on the event first: most updates of a document are not this one.
export const classifyUpdatedDocument = async (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<ReadDocumentRecord>>) => {
  const after = payload.properties.after;
  const ready =
    after.status === 'PROCESSING' &&
    typeof after.pagesReadAt === 'string' &&
    after.pagesReadAt !== '' &&
    (after.classifiedAt ?? null) === null &&
    (after.documentFamily ?? 'UNKNOWN') === 'UNKNOWN';
  if (!ready) return 'not_ready';
  return classifyDocument(after.id, createTwentyClassifyDependencies());
};
