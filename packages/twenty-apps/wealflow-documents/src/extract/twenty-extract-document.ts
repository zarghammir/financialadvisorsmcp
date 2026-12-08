import { doclingPage, type DoclingLayout } from './docling-page.ts';
import type { FieldInventory, FormPageResult, PreparedFormPage } from './all-form-fields.ts';
import { DOCLING_SOCKET_VARIABLE, DoclingPendingError } from '../sin-gate/docling-protocol.ts';
import { factStorageKey } from './extract-document.ts';
import { allFormFields } from './all-form-fields.ts';
import { nativeFormFields } from './native-form-fields.ts';
import { randomBytes, createHash } from 'node:crypto';
import { formInventoryCacheKey, sharedFormInventoryCacheKey, readSharedFormInventory } from './form-inventory-cache.ts';

import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent } from 'twenty-sdk/define';

import { readIntakeLimits } from '../intake/intake-limits.ts';
import { localDocling, readStoredFile } from '../sin-gate/gate.ts';
import { callModel } from './call-model.ts';
import { type ClaimedDocument, type ExtractDocumentDependencies, extractDocument, type FinishFields } from './extract-document.ts';
import {
  hasNoSchemaFamily,
  NO_SCHEMA_FAMILIES,
  NO_SCHEMA_OUTCOME,
  NO_SCHEMA_SENTENCE,
  noSchemaFilter,
} from './no-schema-family.ts';
import { EXTRACTABLE_FAMILIES } from './schema-pack.ts';

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

// letters only: a run of digits could read as a SIN, and the gate refuses that request id
const randomLetters = (count: number): string =>
  Array.from(randomBytes(count), (byte) => String.fromCharCode(97 + (byte % 26))).join('');

export const newRunId = (): string => `extract-${randomLetters(16)}`;

type Client = {
  query: (request: never) => Promise<unknown>;
  mutation: (request: never) => Promise<unknown>;
};

const updatedRows = (answer: unknown): number => {
  const rows = asRecord(answer).updateExtractedDocuments;
  return Array.isArray(rows) ? rows.length : 0;
};

// Twenty reads an emptied text back as '' or null
export const UNCLAIMED = { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] };

// One UPDATE … WHERE … RETURNING: of two deliveries of one event, only one gets the row back
// (the reading job's claim, CR-1 N1 on #520). Pages read, a family with a schema, no run yet.
// claimedAt is stamped too, so the sweep can fail a run Twenty stopped at 300 s (#643).
export const claimForExtraction = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  runId: string,
  now: () => number = Date.now,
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
              { documentFamily: { in: [...EXTRACTABLE_FAMILIES] } },
              UNCLAIMED,
            ],
          },
          data: { extractionRunId: runId, claimedAt: new Date(now()).toISOString() },
        },
        id: true,
      },
    } as never),
  ) === 1;

// #635: a values run the cap stopped goes back to PROCESSING and is claimed in the same update, only
// while it still waits, unclaimed, with its pages read and a family to read. The run then reads the
// stored words again: nothing is read off the pages, so no page is paid for twice.
export const claimWaitingExtraction = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  runId: string,
  now: () => number = Date.now,
): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: documentId } },
              { status: { eq: 'WAITING_FOR_BUDGET' } },
              { pagesReadAt: { is: 'NOT_NULL' } },
              { documentFamily: { in: [...EXTRACTABLE_FAMILIES] } },
              UNCLAIMED,
            ],
          },
          data: { status: 'PROCESSING', extractionRunId: runId, claimedAt: new Date(now()).toISOString() },
        },
        id: true,
      },
    } as never),
  ) === 1;

// A waiting document whose family a person put back to unknown: PROCESSING again, unclaimed, like any
// held one, so the next pick starts its values run through the usual trigger.
export const releaseWaitingForPick = async (client: Pick<Client, 'mutation'>, documentId: string): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: documentId } },
              { status: { eq: 'WAITING_FOR_BUDGET' } },
              { pagesReadAt: { is: 'NOT_NULL' } },
              { or: [{ documentFamily: { is: 'NULL' } }, { documentFamily: { eq: 'UNKNOWN' } }] },
            ],
          },
          data: { status: 'PROCESSING' },
        },
        id: true,
      },
    } as never),
  ) === 1;

// A waiting document picked as a family with no schema (#643 item 1) is failed as the extract trigger
// fails one, read or not: nothing would read its values, so its pages are not paid for. Only while it
// still waits, so the unstick sweep, which takes PROCESSING ones, never meets it.
export const failWaitingNoSchema = async (client: Pick<Client, 'mutation'>, documentId: string): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: documentId } },
              { status: { eq: 'WAITING_FOR_BUDGET' } },
              { documentFamily: { in: [...NO_SCHEMA_FAMILIES] } },
            ],
          },
          data: { status: 'FAILED', failureReason: NO_SCHEMA_SENTENCE },
        },
        id: true,
      },
    } as never),
  ) === 1;

const thisRun = (documentId: string, runId: string) => ({
  and: [{ id: { eq: documentId } }, { status: { eq: 'PROCESSING' } }, { extractionRunId: { eq: runId } }],
});

export const finishRun = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  runId: string,
  fields: FinishFields,
): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: { __args: { filter: thisRun(documentId, runId), data: fields }, id: true },
    } as never),
  ) === 1;

// #818: only while this run holds the document, as its finish is
export const storeReadingSummary = async (client: Pick<Client, 'mutation'>, documentId: string, runId: string, summary: string): Promise<void> => {
  await client.mutation({
    updateExtractedDocuments: { __args: { filter: thisRun(documentId, runId), data: { readingSummary: summary } }, id: true },
  } as never);
};

const asId = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

const pageTexts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);

export const readClaimed = async (
  client: Pick<Client, 'query'>,
  documentId: string,
  runId: string,
): Promise<ClaimedDocument | undefined> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: { filter: thisRun(documentId, runId), first: 1 },
      edges: {
        node: { documentFamily: true, personId: true, companyId: true, pageWords: { label: true, url: true }, ocrFailedPages: true, refusedPages: true, refusedPageReasons: true },
      },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  if (!Array.isArray(edges) || edges.length !== 1) return undefined;
  const node = asRecord(asRecord(edges[0]).node);
  const files = Array.isArray(node.pageWords) ? node.pageWords.map(asRecord) : [];
  return {
    documentFamily: typeof node.documentFamily === 'string' ? node.documentFamily : null,
    personId: asId(node.personId),
    companyId: asId(node.companyId),
    pageWords: files.flatMap((file) =>
      typeof file.label === 'string' && typeof file.url === 'string' ? [{ label: file.label, url: file.url }] : [],
    ),
    ocrFailedPages: pageTexts(node.ocrFailedPages),
    refusedPages: pageTexts(node.refusedPages),
    refusedPageReasons: pageTexts(node.refusedPageReasons),
  };
};

export const countDocumentFacts = async (client: Pick<Client, 'query'>, documentId: string): Promise<number> => {
  const answer = await client.query({
    extractedFacts: {
      __args: { filter: { extractedDocumentId: { eq: documentId } }, first: 1 },
      edges: { node: { id: true } },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedFacts).edges;
  // an answer without edges is not "no facts": the run stops rather than write twice
  if (!Array.isArray(edges)) throw new Error('the facts count had no answer');
  return edges.length;
};

// A words file is a few hundred kilobytes; read whole or not at all.
const MAX_WORDS_FILE_BYTES = 8 * 1024 * 1024;
// Twenty stops the run at 300 s: no model send outlives this, so the run still writes FAILED or READY (#638)
export const EXTRACT_SEND_DEADLINE_MS = 240_000;

// #924: the all-fields step is off for a T1. On a 24-page return it made about ninety model sends
// and ran past the deadline; without it a T1 is read by the line rules and one send for its single
// fields. To turn it back on, add 'T1' here. Nothing else was removed.
export const ALL_FIELDS_STEP_FAMILIES: readonly string[] = ['TAX_FORM'];

export const skippedFieldInventory = (): FieldInventory => ({
  skipped: true, facts: [], pages: 0, nativeFields: 0, rejected: 0, sends: 0, inputTokens: 0, outputTokens: 0, durationMs: 0,
});

// Requests are cast through `never`: the generated client may predate pagesReadAt and extractionRunId.
const applicationClient = (): Client => new CoreApiClient({ runAs: 'application' }) as unknown as Client;

export const createTwentyExtractDependencies = (
  startedAt = Date.now(),
  client: Client = applicationClient(),
): ExtractDocumentDependencies => {
  const maxBytes = Math.min(MAX_WORDS_FILE_BYTES, readIntakeLimits(process.env).maxFileBytes);
  return {
    claimDocument: (documentId, runId) => claimForExtraction(client, documentId, runId),
    readClaimedDocument: (documentId, runId) => readClaimed(client, documentId, runId),
    releaseClaim: async (documentId, runId) => {
      await client.mutation({
        updateExtractedDocuments: {
          __args: { filter: thisRun(documentId, runId), data: { extractionRunId: null } },
          id: true,
        },
      } as never);
    },
    readWordsFile: async (file) => {
      const read = await readStoredFile(file.url, maxBytes);
      if (read.sizeInBytes !== read.head.length) throw new Error('the words file was not read whole');
      return read.head;
    },
    extractAllFields: async (documentId, pages, model, requestId, coveredTaxLines) => {
      const result = await client.query({ extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node: { documentFamily: true, attachment: { url: true }, pageImages: { url: true, label: true } } } } } as never);
      const nodes = asRecord(asRecord(result).extractedDocuments).edges;
      const family = Array.isArray(nodes) ? asRecord(asRecord(nodes[0]).node).documentFamily : null;
      const prefix = family === 'TAX_FORM' ? 'tax_form' : 't1';
      if (!ALL_FIELDS_STEP_FAMILIES.includes(prefix === 't1' ? 'T1' : 'TAX_FORM')) return skippedFieldInventory();
      const attachment = Array.isArray(nodes) ? asRecord(asRecord(nodes[0]).node).attachment : undefined;
      const url = Array.isArray(attachment) ? asRecord(attachment[0]).url : undefined;
      let native: Awaited<ReturnType<typeof nativeFormFields>> = [];
      let documentDigest:string|undefined;
      if (typeof url === 'string') {
        const original = await readStoredFile(url, readIntakeLimits(process.env).maxFileBytes);
        if(original.sizeInBytes!==original.head.length)throw Error('document_content_incomplete');
        documentDigest=createHash('sha256').update(original.head).digest('hex');
        native = await nativeFormFields(original.head, prefix);
      }
      const images = Array.isArray(nodes) ? asRecord(asRecord(nodes[0]).node).pageImages : undefined;
      const imageCache = new Map<number, Uint8Array>();
      const keys = new Map<number, string>();
      const prompts = new Map<number, string>();
      const sharedPrompts = new Map<number,string>();
      const image = async (page: number) => {
        if (imageCache.has(page)) return imageCache.get(page);
        const file = Array.isArray(images) ? images.map(asRecord).find((candidate) => typeof candidate.label === 'string' && Number(candidate.label.match(/page-(\d+)/)?.[1]) === page) : undefined;
        if (typeof file?.url !== 'string') return undefined;
        const bytes = (await readStoredFile(file.url, MAX_WORDS_FILE_BYTES)).head;
        imageCache.set(page,bytes);return bytes;
      };
      const useDocling = Boolean(process.env[DOCLING_SOCKET_VARIABLE]?.trim());
      return allFormFields({
        readPageImage:image,
        coveredTaxLines:new Set(coveredTaxLines ?? []),
        ...(useDocling ? {
          preparePages: async (source: readonly import('./document-words.ts').PageWords[]) => {
            const prepared = new Map<number,PreparedFormPage>();
            for(const page of source) {
              const bytes = await image(page.pageNumber);if (!bytes) throw new Error('docling_source_image_missing');
              const result = await localDocling({op:'layout'},bytes);
              if (typeof result.key !== 'string') throw new Error('docling_cache_key_missing');
              keys.set(page.pageNumber,result.key);
              if (result.state === 'ready') {
                const parsed = doclingPage(result.layout as DoclingLayout, page.pageNumber, prefix, page);
                prepared.set(page.pageNumber, parsed);
                prompts.set(page.pageNumber, formInventoryCacheKey({ documentId, model, prefix, prepared: parsed, coveredTaxLines: coveredTaxLines ?? [] }));
                if(documentDigest)sharedPrompts.set(page.pageNumber,sharedFormInventoryCacheKey({documentDigest,model,prefix,prepared:parsed,coveredTaxLines:coveredTaxLines ?? []}));
              }
              else if (result.state !== 'pending') throw new Error('docling_page_failed');
            }
            if (prepared.size !== source.length) throw new DoclingPendingError(prepared.size,source.length);
            return prepared;
          },
          loadPageResult: async (page: number) => {
            const result = await localDocling({op:'get_inventory',key:keys.get(page),prompt:prompts.get(page)});
            if (result.state === 'cache_miss') {
              const sharedPrompt=sharedPrompts.get(page);if(!sharedPrompt)return undefined;
              let shared:Record<string,unknown>;
              try {shared=await localDocling({op:'get_inventory',key:keys.get(page),prompt:sharedPrompt});}
              catch(error){console.info(JSON.stringify({event:'shared_inventory_cache_unavailable',errorClass:error instanceof Error?error.name:typeof error}));return undefined;}
              const reused=shared.state==='cache_hit'?readSharedFormInventory(shared.result):undefined;
              if(!reused)return undefined;
              const saved=await localDocling({op:'put_inventory',key:keys.get(page),prompt:prompts.get(page)},Buffer.from(JSON.stringify(reused)));
              if(saved.state!=='stored')throw Error('inventory_reuse_checkpoint_failed');
              console.info(JSON.stringify({event:'form_inventory_reused',pageNumber:page}));
              return {...reused,reusedSource:true};
            }
            const cached=asRecord(result.result);
            if (result.state!=='cache_hit'||!Array.isArray(cached.facts)||!Array.isArray(cached.unresolved)) throw new Error('docling_inventory_cache_invalid');
            return cached as FormPageResult;
          },
          storePageResult: async (page: number, result: FormPageResult) => {
            const clean={...result,reusedSource:undefined};
            const saved=await localDocling({op:'put_inventory',key:keys.get(page),prompt:prompts.get(page)},Buffer.from(JSON.stringify(clean)));
            if (saved.state!=='stored') throw new Error('docling_inventory_cache_write_failed');
            const sharedPrompt=sharedPrompts.get(page);
            if(sharedPrompt&&readSharedFormInventory(clean))try {
              const shared=await localDocling({op:'put_inventory',key:keys.get(page),prompt:sharedPrompt},Buffer.from(JSON.stringify(clean)));
              if(shared.state!=='stored')throw Error('shared_inventory_cache_write_failed');
            } catch(error) {console.info(JSON.stringify({event:'shared_inventory_cache_unavailable',errorClass:error instanceof Error?error.name:typeof error}));}
          },
        } : {}),
        deadlineAt:startedAt+EXTRACT_SEND_DEADLINE_MS,
        prefix,pages,native,model,requestId,environment:process.env,
        callModel:(request)=>callModel(request,{deadlineAt:startedAt+EXTRACT_SEND_DEADLINE_MS}),newTag:()=>randomLetters(12),
      });
    },
    existingFactKeys: async (documentId) => {
      const names = new Set<string>();
      let after: string | undefined;
      for (;;) {
        const result = await client.query({ extractedFacts: { __args: { filter: { extractedDocumentId: { eq: documentId } }, first: 200, orderBy: [{ id: 'AscNullsLast' }], ...(after ? { after } : {}) }, pageInfo: { hasNextPage: true, endCursor: true }, edges: { node: { fieldName: true, extractedValue: true, pageNumber: true, valueYear: true, valueYearBasis: true, partyIndex: true, boxX: true, boxY: true, fieldLabel: true, sourceMethod: true } } } } as never);
        const connection = asRecord(asRecord(result).extractedFacts);
        if (!Array.isArray(connection.edges)) throw new Error('existing_field_read_failed');
        for (const edge of connection.edges) { const fact = asRecord(asRecord(edge).node); if (typeof fact.fieldName === 'string') names.add(factStorageKey({ fieldName: fact.fieldName, extractedValue: typeof fact.extractedValue === 'string' ? fact.extractedValue : '', pageNumber: typeof fact.pageNumber === 'number' ? fact.pageNumber : null, valueYear: typeof fact.valueYear === 'number' ? fact.valueYear : null, valueYearBasis: typeof fact.valueYearBasis === 'string' ? fact.valueYearBasis : null, partyIndex: typeof fact.partyIndex === 'number' ? fact.partyIndex : null, boxX: typeof fact.boxX === 'number' ? fact.boxX : null, boxY: typeof fact.boxY === 'number' ? fact.boxY : null, fieldLabel: typeof fact.fieldLabel === 'string' ? fact.fieldLabel : null, sourceMethod: typeof fact.sourceMethod === 'string' ? fact.sourceMethod : null })); }
        const info = asRecord(connection.pageInfo);
        if (info.hasNextPage !== true) return names;
        if (typeof info.endCursor !== 'string' || info.endCursor === after) throw new Error('existing_field_cursor_failed');
        after = info.endCursor;
      }
    },
    countFacts: (documentId) => countDocumentFacts(client, documentId),
    createFacts: async (rows) => {
      for (let start = 0; start < rows.length; start += 25) {
        await client.mutation({ createExtractedFacts: { __args: { data: rows.slice(start, start + 25) }, id: true } } as never);
      }
    },
    finishDocument: (documentId, runId, fields) => finishRun(client, documentId, runId, fields),
    storeReadingSummary: (documentId, runId, summary) => storeReadingSummary(client, documentId, runId, summary),
    callModel: (request) => callModel(request, { deadlineAt: startedAt + EXTRACT_SEND_DEADLINE_MS }),
  };
};

// The values run, resumed (#635): the same run, claimed from WAITING_FOR_BUDGET instead of PROCESSING.
export const resumeWaitingExtraction = (
  documentId: string,
  startedAt = Date.now(),
  client: Client = applicationClient(),
) =>
  extractDocument(documentId, newRunId(), {
    ...createTwentyExtractDependencies(startedAt, client),
    claimDocument: (id, runId) => claimWaitingExtraction(client, id, runId),
  });

type ReadDocumentRecord = {
  id: string;
  status?: string | null;
  pagesReadAt?: string | null;
  documentFamily?: string | null;
  failureReason?: string | null;
};

// Cheap checks on the event first: most updates of a document are not this one.
export const readyToExtract = (after: ReadDocumentRecord): boolean =>
  after.status === 'PROCESSING' &&
  typeof after.pagesReadAt === 'string' &&
  after.pagesReadAt !== '' &&
  EXTRACTABLE_FAMILIES.includes(after.documentFamily ?? '');

// One UPDATE … WHERE … RETURNING (#643 item 1): only while the document still has a family with no
// schema, its pages read and no values run, so a pick of a family with a schema since is left alone.
export const failNoSchemaFamily = async (client: Pick<Client, 'mutation'>, documentId: string): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: { and: [{ id: { eq: documentId } }, ...noSchemaFilter()] },
          data: { status: 'FAILED', failureReason: NO_SCHEMA_SENTENCE },
        },
        id: true,
      },
    } as never),
  ) === 1;

// #742: a pick corrected to a family with a schema, on a document failed for having none. The cheap
// check on the event; the write below checks the failure was that one.
export const correctsNoSchemaPick = (after: ReadDocumentRecord): boolean =>
  after.status === 'FAILED' &&
  typeof after.pagesReadAt === 'string' &&
  after.pagesReadAt !== '' &&
  EXTRACTABLE_FAMILIES.includes(after.documentFamily ?? '');

// #742: the one FAILED a pick can undo. One UPDATE … WHERE … RETURNING moves the document back to
// PROCESSING and claims it for this run in the same write, as claimForExtraction does: of two
// deliveries or two quick picks only one gets the row, and a run Twenty stops is failed by the
// sweep's values pass like any other. A document failed for any other reason, or held by a values
// run, does not match. The failure is told by its sentence: no other field records why.
export const reopenNoSchemaFailure = async (
  client: Pick<Client, 'mutation'>,
  documentId: string,
  runId: string,
  now: () => number = Date.now,
): Promise<boolean> =>
  updatedRows(
    await client.mutation({
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: documentId } },
              { status: { eq: 'FAILED' } },
              { failureReason: { eq: NO_SCHEMA_SENTENCE } },
              { pagesReadAt: { is: 'NOT_NULL' } },
              { documentFamily: { in: [...EXTRACTABLE_FAMILIES] } },
              UNCLAIMED,
            ],
          },
          data: {
            status: 'PROCESSING',
            failureReason: null,
            extractionRunId: runId,
            claimedAt: new Date(now()).toISOString(),
          },
        },
        id: true,
      },
    } as never),
  ) === 1;

export const NO_SCHEMA_REPICK_OUTCOME = 'no_schema_repick';

type UpdatedPayload = DatabaseEventPayload<ObjectRecordUpdateEvent<ReadDocumentRecord>>;

// The client, logger, run's dependencies and run id are a test seam: Twenty calls
// extractUpdatedDocument below, with one payload.
export const handleUpdatedDocument = async (
  payload: UpdatedPayload,
  makeClient: () => Pick<Client, 'mutation'>,
  logger: { info: (line: string) => void },
  makeDependencies: () => ExtractDocumentDependencies,
  runId: () => string = newRunId,
) => {
  const after = payload.properties.after;
  if (hasNoSchemaFamily(after)) {
    const finished = await failNoSchemaFamily(makeClient(), after.id);
    // a code only: no id and no family name goes to the log
    logger.info(JSON.stringify({ event: 'extract_document', outcome: NO_SCHEMA_OUTCOME, finished }));
    return NO_SCHEMA_OUTCOME;
  }
  if (correctsNoSchemaPick(after)) {
    const run = runId();
    const restarted = await reopenNoSchemaFailure(makeClient(), after.id, run);
    logger.info(JSON.stringify({ event: 'extract_document', outcome: NO_SCHEMA_REPICK_OUTCOME, restarted }));
    if (!restarted) return NO_SCHEMA_REPICK_OUTCOME;
    // the reopen was this run's claim; the rest of the run, the gate and the cap are a first pick's
    return extractDocument(after.id, run, {
      ...makeDependencies(),
      claimDocument: async (documentId, claimRunId) => documentId === after.id && claimRunId === run,
    });
  }
  if (!readyToExtract(after)) return 'not_ready';
  return extractDocument(after.id, runId(), makeDependencies());
};

// One argument: Twenty passes handlers a second, its execution context.
export const extractUpdatedDocument = (payload: UpdatedPayload) =>
  handleUpdatedDocument(
    payload,
    () => new CoreApiClient({ runAs: 'application' }) as unknown as Client,
    console,
    () => createTwentyExtractDependencies(),
  );
