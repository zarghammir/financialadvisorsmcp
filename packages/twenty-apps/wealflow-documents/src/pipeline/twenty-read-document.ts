import { randomBytes } from 'node:crypto';

import { CoreApiClient } from 'twenty-client-sdk/core';
import { MetadataApiClient } from 'twenty-client-sdk/metadata';
import {
  type DatabaseEventPayload,
  type ObjectRecordCreateEvent,
  type ObjectRecordUpdateEvent,
  type RoutePayload,
} from 'twenty-sdk/define';

import { type ClassifyDocumentDependencies, classifyDocument, heldFields } from '../classify/classify-document.ts';
import { FAMILY_NOT_PICKED } from '../classify/family-not-picked.ts';
import { claimForClassifying, createTwentyClassifyDependencies } from '../classify/twenty-classify-document.ts';
import { type ExtractDocumentDependencies, extractDocument } from '../extract/extract-document.ts';
import { readExtractModel } from '../extract/extract-config.ts';
import { NO_SCHEMA_FAMILIES, NO_SCHEMA_OUTCOME, NO_SCHEMA_SENTENCE, noSchemaFilter } from '../extract/no-schema-family.ts';
import { EXTRACTABLE_FAMILIES } from '../extract/schema-pack.ts';
import { createTwentyExtractDependencies, newRunId, UNCLAIMED } from '../extract/twenty-extract-document.ts';
import { type StoredFileVerdict } from '../intake/check-stored-file.ts';
import { readIntakeLimits } from '../intake/intake-limits.ts';
import { type CreationFacts, mayProcess } from '../intake/may-process.ts';
import { createTwentyIntakeDependencies } from '../intake/twenty-intake-dependencies.ts';
import { readPageTextCached, OCR_TEXT_CACHE_PROMPT } from '../ocr/page-text-cache.ts';
import { REDACTION_LEAK_SUSPECTED, readPageText } from '../ocr/read-page-text.ts';
import { type Claim, errorClass } from '../pages/store-pages.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import { type GateLogger, localDocling, readPages, readStoredFile } from '../sin-gate/gate.ts';
import { DOCLING_SOCKET_VARIABLE, isReaderConfigured, readOcrConcurrency, readReaderBatchSize } from '../sin-gate/reader-variables.ts';
import { PAGE_IMAGES_FIELD_ID, PAGE_WORDS_FIELD_ID } from './page-fields.ts';
import { readDroppedUploads, type ReadDroppedUploadsDependencies, type UploadRead } from './read-dropped-uploads.ts';
import {
  type ContinueReadingDependencies,
  continueReading,
  ocrSendLimitMs,
  READER_NOT_CONFIGURED,
  readDocument,
  pageShowsSin,
  type ReadDocumentDependencies,
  type ResumeReadingDependencies,
  resumeReading,
  type StoredPages,
  WAITING_FOR_BUDGET,
} from './read-document.ts';
import { type RefreshDependencies, type RefreshState, refreshFilerFingerprint } from './refresh-filer-fingerprint.ts';
import { unstickDocuments, type UnstickDocumentsDependencies } from './unstick-documents.ts';

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

// letters only: a request id with a run of digits could read as a SIN, and the gate refuses it
const newRequestId = (): string =>
  `read-${Array.from(randomBytes(16), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;

const fileUrlOf = async (client: CoreApiClient, documentId: string): Promise<string> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: { filter: { id: { eq: documentId } }, first: 1 },
      edges: { node: { attachment: { url: true } } },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  const files = Array.isArray(edges) ? asRecord(asRecord(edges[0]).node).attachment : undefined;
  const url = Array.isArray(files) && files.length === 1 ? asRecord(files[0]).url : undefined;
  if (typeof url !== 'string' || url === '') throw new Error('the document has no one file to read');
  return url;
};

const uploadInto = async (
  metadata: MetadataApiClient,
  fieldId: string,
  bytes: Uint8Array,
  fileName: string,
): Promise<{ fileId: string }> => {
  const uploaded = await metadata.uploadFile({
    fileBuffer: bytes,
    filename: fileName,
    fieldMetadataUniversalIdentifier: fieldId,
  });
  return { fileId: uploaded.id };
};

type MutationClient = { mutation: (request: never) => Promise<unknown> };
type QueryClient = { query: (request: never) => Promise<unknown> };

// Twenty stops a run at 300 s, so an older claim has no run behind it; 10 minutes adds room for
// clock skew and matches the spend ledger's age for a killed run's reservation (#552).
export const STALE_CLAIM_MS = 10 * 60_000;

// #746: a trigger job Twenty delays, rather than drops, runs within a minute or two; past this its job
// is lost. The same 10 minutes as a stale claim, so a read document waits at most about 15 for its run.
export const DROPPED_TRIGGER_GRACE_MS = STALE_CLAIM_MS;

// #756: a sweep that starts paid work takes only a document created within this. An older one, such
// as an upload left while no reader was set, waits for a person to read it again.
export const PAID_SWEEP_MAX_AGE_MS = 24 * 60 * 60_000;

const createdRecently = (now: () => number) => ({
  createdAt: { gte: new Date(now() - PAID_SWEEP_MAX_AGE_MS).toISOString() },
});

const updatedOne = async (client: MutationClient, filter: unknown[], data: Record<string, string | number | null>): Promise<boolean> => {
  const answer = await client.mutation({
    updateExtractedDocuments: { __args: { filter: { and: filter }, data }, id: true },
  } as never);
  const claimed = asRecord(answer).updateExtractedDocuments;
  return Array.isArray(claimed) && claimed.length === 1;
};

// update-many filtered on id and status: one UPDATE … WHERE … RETURNING, so only the run whose
// update moved it gets a row back (CR-1 N1). A run killed mid-read leaves the document PROCESSING
// (#571). The trigger fires only on create, so the unstick sweep takes it once its stamp is stale; a
// create event delivered again takes it here by the same update, so of two one wins. An empty stamp
// (claimed before #571) is never taken: its age is unknown.
export const claimDocument = async (
  client: MutationClient,
  documentId: string,
  now: () => number = Date.now,
): Promise<Claim> => {
  const claimedAt = new Date(now()).toISOString();
  const byId = { id: { eq: documentId } };
  if (await updatedOne(client, [byId, { status: { eq: 'UPLOADED' } }], { status: 'PROCESSING', claimedAt })) {
    return 'claimed';
  }
  return (await takeStaleClaim(client, documentId, now)) ? 'reclaimed' : 'not_claimed';
};

// A document a stopped run left behind: PROCESSING, pages never read, claimed over STALE_CLAIM_MS ago.
// Never a paused one (#788): no run holds it, and the run that goes on stamps claimedAt again.
export const staleClaimFilter = (now: () => number) => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NULL' } },
  { readingPausedAt: { is: 'NULL' } },
  { claimedAt: { lt: new Date(now() - STALE_CLAIM_MS).toISOString() } },
];

// A document a stopped values run left behind (#643): pages read, a values claim, its stamp over
// STALE_CLAIM_MS old. The values claim stamps claimedAt; one made before #643 keeps its reading's older stamp.
export const staleExtractionFilter = (now: () => number) => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NOT_NULL' } },
  { extractionRunId: { is: 'NOT_NULL' } },
  { extractionRunId: { neq: '' } },
  { claimedAt: { lt: new Date(now() - STALE_CLAIM_MS).toISOString() } },
];

// The take-over alone, never the UPLOADED claim: true only for the one run whose update moved the stamp.
export const takeStaleClaim = (client: MutationClient, documentId: string, now: () => number): Promise<boolean> =>
  updatedOne(client, [{ id: { eq: documentId } }, ...staleClaimFilter(now)], { claimedAt: new Date(now()).toISOString() });

// Requests are cast through `never`: the generated client may predate pageImages and refusedPages.
// Always the application (#725): on a create trigger the default token is the uploader's, allowed only
// what both the uploader's role and the app's allow, so a member with fewer rights was read differently.
export const createTwentyReadDocumentDependencies = (
  client: CoreApiClient = new CoreApiClient({ runAs: 'application' }),
): ReadDocumentDependencies => {
  const metadata = new MetadataApiClient({ runAs: 'application' });
  const limits = readIntakeLimits(process.env);
  return {
    checkDocument: (documentId, creation) => mayProcess(documentId, createTwentyIntakeDependencies(client), creation),
    claimDocument: (documentId) => claimDocument(client, documentId),
    readDocument: async (documentId) => {
      const file = await readStoredFile(await fileUrlOf(client, documentId), limits.maxFileBytes);
      if (file.sizeInBytes !== file.head.length) throw new Error('the stored file was not read whole');
      return { bytes: file.head };
    },
    updateDocument: async (documentId, fields) => {
      await client.mutation({
        updateExtractedDocument: { __args: { id: documentId, data: fields }, id: true },
      } as never);
    },
    uploadPage: (png, fileName) => uploadInto(metadata, PAGE_IMAGES_FIELD_ID, png, fileName),
    uploadPageWords: (json, fileName) => uploadInto(metadata, PAGE_WORDS_FIELD_ID, json, fileName),
    readerConfigured: () => isReaderConfigured(process.env),
    pagesPerRange: readReaderBatchSize(process.env),
    // the helper parses three ranges at once: one page takes about 7 s, so a 24-page file read one
    // page at a time takes about three minutes
    readAhead: 3,
    // Each page used to wait for the one before it. Three at once, across ranges; the answers are still
    // used in page order. WEALFLOW_OCR_CONCURRENCY (1 to 8) changes it.
    ocrConcurrency: readOcrConcurrency(process.env),
    ocrSendLimitMs: ocrSendLimitMs(process.env),
    readPages: (request) => readPages(request, { limits }),
    readPageText: (page, requestId, options) => readPageTextCached(page,requestId,options,{
      read:readPageText,
      safe:(page,text)=>!pageShowsSin(page,text)&&!text.flags.includes(REDACTION_LEAK_SUSPECTED),
      log:event=>console.info(JSON.stringify(event)),
      ...(process.env[DOCLING_SOCKET_VARIABLE]?.trim() ? {cache:{
        get:async(key:string)=>{const value=await localDocling({op:'get_inventory',key,prompt:OCR_TEXT_CACHE_PROMPT});if(value.state==='cache_miss')return undefined;if(value.state!=='cache_hit')throw Error('local_ocr_cache_unavailable');return value.result;},
        put:async(key:string,value:import('../ocr/read-page-text.ts').PageText)=>{const saved=await localDocling({op:'put_inventory',key,prompt:OCR_TEXT_CACHE_PROMPT},Buffer.from(JSON.stringify(value)));if(saved.state!=='stored')throw Error('local_ocr_cache_write_failed');},
      }} : {}),
    }),
    readSealKey: () => readReviewSealKey(process.env),
  };
};

// The create event's actor and time are the server's: the same facts check-document judges with.
export const readCreatedDocument = (payload: DatabaseEventPayload<ObjectRecordCreateEvent<{ id: string }>>) =>
  readDocument(
    payload.properties.after.id,
    newRequestId(),
    { senderMemberId: payload.workspaceMemberId ?? null, checkedAt: new Date().toISOString() },
    createTwentyReadDocumentDependencies(),
  );

// #635: a document the cap stopped mid-read goes back to PROCESSING in one update, only while it still
// waits and its pages are unread, so of two runs one reads. claimedAt is stamped, so the sweep fails
// a resumed run Twenty stops at 300 s, as it fails a first one. A family with no schema is never read.
export const claimWaitingRead = (client: MutationClient, documentId: string, now: () => number = Date.now) =>
  updatedOne(
    client,
    [
      { id: { eq: documentId } },
      { status: { eq: WAITING_FOR_BUDGET } },
      { pagesReadAt: { is: 'NULL' } },
      { or: [{ documentFamily: { is: 'NULL' } }, { not: { documentFamily: { in: [...NO_SCHEMA_FAMILIES] } } }] },
    ],
    { status: 'PROCESSING', claimedAt: new Date(now()).toISOString(), waitingForReaderAt: null },
  );

// #788: a run that paused left readingPausedAt set and no run on the document. One update empties it
// and stamps claimedAt, only while it is set and the pages are unread, so of the trigger and the sweep,
// or two deliveries of one event, one reads. A run Twenty stops after this is the unstick sweep's.
const pausedRead = [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NULL' } },
  { readingPausedAt: { is: 'NOT_NULL' } },
];

// NOT IN never matches an empty family in SQL, so the empty one is named
const HAS_NO_SCHEMA = { documentFamily: { in: [...NO_SCHEMA_FAMILIES] } };
const MAY_HAVE_A_SCHEMA = { or: [{ documentFamily: { is: 'NULL' } }, { not: HAS_NO_SCHEMA }] };

// Never a family with no schema (#643 item 1): nothing would read its values, so no more pages are paid for.
export const claimPausedRead = (client: MutationClient, documentId: string, now: () => number = Date.now) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...pausedRead, MAY_HAVE_A_SCHEMA], {
    claimedAt: new Date(now()).toISOString(),
    readingPausedAt: null,
    // #976: the run that paused may have been waiting for the reader; this one says so itself
    waitingForReaderAt: null,
  });

// A person picked a family with no schema while the reading was paused: failed as the extract trigger
// fails a read one, in one update, only while it is still paused.
export const failPausedNoSchema = (client: MutationClient, documentId: string) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...pausedRead, HAS_NO_SCHEMA], {
    status: 'FAILED',
    failureReason: NO_SCHEMA_SENTENCE,
  });

// The claim a run goes on by: false, with nothing read, once the document is failed here or taken elsewhere.
export const takePausedRead = async (
  client: MutationClient,
  documentId: string,
  now: () => number = Date.now,
  logger: GateLogger = console,
): Promise<boolean> => {
  if (await failPausedNoSchema(client, documentId)) {
    // the code only: no id and no family name
    logger.info(JSON.stringify({ event: 'continue_reading', outcome: NO_SCHEMA_OUTCOME }));
    return false;
  }
  return claimPausedRead(client, documentId, now);
};

const storedFiles = (value: unknown): { fileId: string; label: string }[] =>
  (Array.isArray(value) ? value : []).flatMap((file) => {
    const { fileId, label } = asRecord(file);
    return typeof fileId === 'string' && typeof label === 'string' ? [{ fileId, label }] : [];
  });

const texts = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter((item): item is string => typeof item === 'string');

export const readStoredPages = async (client: QueryClient, documentId: string): Promise<StoredPages | undefined> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: { filter: { id: { eq: documentId } }, first: 1 },
      edges: {
        node: {
          pageCount: true,
          pageImages: { fileId: true, label: true },
          refusedPages: true,
          refusedPageReasons: true,
          pageWords: { fileId: true, label: true },
          ocrFailedPages: true,
          sinFingerprint: true,
          readingRuns: true,
          firstPageLateAt: true,
        },
      },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  if (!Array.isArray(edges) || edges.length !== 1) return undefined;
  const node = asRecord(asRecord(edges[0]).node);
  return {
    pageCount: typeof node.pageCount === 'number' ? node.pageCount : null,
    pageImages: storedFiles(node.pageImages),
    refusedPages: texts(node.refusedPages),
    refusedPageReasons: texts(node.refusedPageReasons),
    pageWords: storedFiles(node.pageWords),
    ocrFailedPages: texts(node.ocrFailedPages),
    sinFingerprint: typeof node.sinFingerprint === 'string' ? node.sinFingerprint : null,
    readingRuns: typeof node.readingRuns === 'number' ? node.readingRuns : null,
    firstPageLateAt: typeof node.firstPageLateAt === 'string' ? node.firstPageLateAt : null,
  };
};

export const createTwentyResumeReadingDependencies = (
  client: CoreApiClient = new CoreApiClient({ runAs: 'application' }),
): ResumeReadingDependencies => ({
  ...createTwentyReadDocumentDependencies(client),
  claimWaitingRead: (documentId) => claimWaitingRead(client, documentId),
  readStoredPages: (documentId) => readStoredPages(client, documentId),
});

export const resumeWaitingRead = (documentId: string) =>
  resumeReading(documentId, newRequestId(), createTwentyResumeReadingDependencies());

export const createTwentyContinueReadingDependencies = (
  client: CoreApiClient = new CoreApiClient({ runAs: 'application' }),
): ContinueReadingDependencies => ({
  ...createTwentyReadDocumentDependencies(client),
  claimPausedRead: (documentId) => takePausedRead(client, documentId),
  readStoredPages: (documentId) => readStoredPages(client, documentId),
});

export const continuePausedRead = (documentId: string) =>
  continueReading(documentId, newRequestId(), createTwentyContinueReadingDependencies());

export const REFRESH_FILER_FINGERPRINT_ROUTE_PATH = '/refresh-filer-fingerprint';

const oneDocument = async (client: QueryClient, documentId: string, node: Record<string, true>): Promise<Record<string, unknown> | undefined> => {
  const answer = await client.query({ extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node } } } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  const found = Array.isArray(edges) && edges.length === 1 ? asRecord(asRecord(edges[0]).node) : undefined;
  return found?.id === documentId ? found : undefined;
};

// #918: no caller can read the fingerprint, so the caller's read only says they see the document.
// The application reads the fingerprint after that, and it never leaves the route.
export const readRefreshState = async (caller: QueryClient, application: QueryClient, documentId: string): Promise<RefreshState | undefined> => {
  const seen = await oneDocument(caller, documentId, { id: true, pagesReadAt: true, refusedPages: true, personId: true });
  if (seen === undefined) return undefined;
  const held = await oneDocument(application, documentId, { id: true, sinFingerprint: true });
  if (held === undefined) return undefined;
  return {
    pagesReadAt: typeof seen.pagesReadAt === 'string' ? seen.pagesReadAt : null,
    sinFingerprint: typeof held.sinFingerprint === 'string' ? held.sinFingerprint : null,
    refusedPages: texts(seen.refusedPages),
    personId: typeof seen.personId === 'string' ? seen.personId : null,
  };
};

const NO_FINGERPRINT = { or: [{ sinFingerprint: { is: 'NULL' } }, { sinFingerprint: { eq: '' } }] };

export const storeRefreshedFingerprint = (client: MutationClient, documentId: string, sealed: string): Promise<boolean> =>
  // #825: never once the document is linked, even if it was linked after its state was read
  updatedOne(client, [{ id: { eq: documentId } }, { pagesReadAt: { is: 'NOT_NULL' } }, NO_FINGERPRINT, { personId: { is: 'NULL' } }], { sinFingerprint: sealed });

// The caller's own token says whether they can see the document; the fingerprint, the read and the
// one write are the application's, as in a reading (#725).
export const createTwentyRefreshDependencies = (
  caller: QueryClient = new CoreApiClient() as unknown as QueryClient,
  client: CoreApiClient = new CoreApiClient({ runAs: 'application' }),
): RefreshDependencies => {
  const reading = createTwentyReadDocumentDependencies(client);
  return {
    readStateAsCaller: (documentId) => readRefreshState(caller, client as unknown as QueryClient, documentId),
    readDocument: reading.readDocument,
    readPages: reading.readPages,
    storeFingerprint: (documentId, sealed) => storeRefreshedFingerprint(client, documentId, sealed),
    readerConfigured: reading.readerConfigured,
    readSealKey: () => readReviewSealKey(process.env),
    newRequestId,
  };
};

export const refreshFilerFingerprintRoute = (event: RoutePayload) =>
  refreshFilerFingerprint(event.body, createTwentyRefreshDependencies());

type PausedRecord = { id: string; readingPausedAt?: string | null };

// The pause's own update event. The claim empties the field, which is an update too: that one stops here.
export const handlePausedDocument = async (
  payload: DatabaseEventPayload<ObjectRecordUpdateEvent<PausedRecord>>,
  goOn: (documentId: string) => Promise<unknown>,
) => {
  const { after } = payload.properties;
  if (typeof after.readingPausedAt !== 'string' || after.readingPausedAt === '') return { skipped: 'not_paused' };
  return goOn(after.id);
};

export const continueUpdatedDocument = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<PausedRecord>>) =>
  handlePausedDocument(payload, continuePausedRead);

const listIds = async (client: QueryClient, filter: unknown[], first: number, orderBy?: unknown): Promise<string[]> => {
  const answer = await client.query({
    extractedDocuments: {
      __args: { filter: { and: filter }, ...(orderBy === undefined ? {} : { orderBy }), first },
      edges: { node: { id: true } },
    },
  } as never);
  const edges = asRecord(asRecord(answer).extractedDocuments).edges;
  if (!Array.isArray(edges)) throw new Error('the stale document list did not come back');
  return edges.map((edge) => asRecord(asRecord(edge).node).id).filter((id): id is string => typeof id === 'string');
};

export const listStaleDocuments = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, staleClaimFilter(now), first);

export const listStaleExtractions = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, staleExtractionFilter(now), first);

// One UPDATE … WHERE … RETURNING: of two sweeps, only one moves it, and a run that finished first is left alone.
export const failStaleExtraction = (client: MutationClient, documentId: string, failureReason: string, now: () => number) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...staleExtractionFilter(now)], { status: 'FAILED', failureReason });

export const listNoSchemaDocuments = (client: QueryClient, first: number): Promise<string[]> =>
  listIds(client, noSchemaFilter(), first);

// The same filter again in the update, so a family with a schema picked since is left alone.
export const failNoSchemaDocument = (client: MutationClient, documentId: string, failureReason: string) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...noSchemaFilter()], { status: 'FAILED', failureReason });

// Read, a family with a schema and no values run, its pages read over the grace ago: what the values
// trigger would have claimed (#746). The claim checks all of it again but the age.
export const droppedValuesFilter = (now: () => number) => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NOT_NULL' } },
  { documentFamily: { in: [...EXTRACTABLE_FAMILIES] } },
  UNCLAIMED,
  { or: [
    { and: [{ pagesReadAt: { lt: new Date(now() - DROPPED_TRIGGER_GRACE_MS).toISOString() } }, createdRecently(now)] },
    { readingSummary: { ilike: '%"doclingPending":true%' } },
  ] },
];

export const listDroppedValues = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, droppedValuesFilter(now), first, [{ pagesReadAt: 'AscNullsLast' }, { id: 'AscNullsLast' }]);

// Read, never sorted, no family picked and no run on it, its pages read over the grace ago: what the
// sort trigger would have claimed (#749). The claim adds no run to the trigger's own filter.
export const droppedSortFilter = (now: () => number) => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NOT_NULL' } },
  { pagesReadAt: { lt: new Date(now() - DROPPED_TRIGGER_GRACE_MS).toISOString() } },
  { classifiedAt: { is: 'NULL' } },
  FAMILY_NOT_PICKED,
  UNCLAIMED,
  createdRecently(now),
];

export const listDroppedSorts = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, droppedSortFilter(now), first, [{ pagesReadAt: 'AscNullsLast' }, { id: 'AscNullsLast' }]);

// #943: a sort stopped between its claim and its write. Sorted-at is set, so the dropped-sort pass
// never takes it, and nothing was written: no family, no reason, no note. A person's reset to
// UNKNOWN is left alone (its source is PERSON). The sort's own function may run 900 s (#826), so
// only past 20 minutes is no sort behind the mark: a slow, live sort is never called stopped.
export const STOPPED_SORT_AGE_MS = 20 * 60_000;
const EMPTY_NOTE = { or: [{ familyNote: { is: 'NULL' } }, { familyNote: { eq: '' } }] };

export const stoppedSortFilter = (now: () => number) => [
  { status: { eq: 'PROCESSING' } },
  { pagesReadAt: { is: 'NOT_NULL' } },
  { classifiedAt: { lt: new Date(now() - STOPPED_SORT_AGE_MS).toISOString() } },
  FAMILY_NOT_PICKED,
  { familyReason: { is: 'NULL' } },
  { familySource: { is: 'NULL' } },
  EMPTY_NOTE,
  UNCLAIMED,
];

export const listStoppedSorts = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, stoppedSortFilter(now), first, [{ classifiedAt: 'AscNullsLast' }, { id: 'AscNullsLast' }]);

// The sort's own held fields for an error, in one update that checks the filter again: of two
// sweeps one writes, and a pick or a note written since is left alone. No age limit on the upload:
// nothing is read or paid for, the document only gets the sentence that asks a person to pick.
export const holdStoppedSort = (client: MutationClient, documentId: string, now: () => number) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...stoppedSortFilter(now)], heldFields('FAILED'));

// UPLOADED, never claimed and never read, created over the grace ago: a reading job dropped, or one
// that threw before its claim (#749). claimedAt stays NULL until a reading claims it, so a document
// read once is never matched again, whatever a hand edit does to its status.
export const droppedUploadFilter = (now: () => number) => [
  { status: { eq: 'UPLOADED' } },
  { claimedAt: { is: 'NULL' } },
  { pagesReadAt: { is: 'NULL' } },
  { createdAt: { lt: new Date(now() - DROPPED_TRIGGER_GRACE_MS).toISOString() } },
  createdRecently(now),
];

export const listDroppedUploads = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, droppedUploadFilter(now), first, [{ createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }]);

// #788: a paused reading whose update event was dropped. A delayed job runs within a minute or two,
// and the claim lets only one run read, so the wait is short. No age limit on the upload: the
// reading was started in time, and a paused document has no other way on.
export const PAUSED_READ_GRACE_MS = 2 * 60_000;

export const pausedReadFilter = (now: () => number) => [
  ...pausedRead,
  { readingPausedAt: { lt: new Date(now() - PAUSED_READ_GRACE_MS).toISOString() } },
];

// #788: a pause nothing picked up, neither its event nor the read-dropped-uploads sweep, which takes
// one two minutes old. Far past that sweep's five minutes, so only a reading nothing will go on with.
export const LOST_PAUSE_MS = 30 * 60_000;

export const lostPauseFilter = (now: () => number) => [
  ...pausedRead,
  { readingPausedAt: { lt: new Date(now() - LOST_PAUSE_MS).toISOString() } },
];

export const listLostPauses = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, lostPauseFilter(now), first);

// One update, only while it is still paused that long: a run that took it first is left alone.
export const failLostPause = (client: MutationClient, documentId: string, failureReason: string, now: () => number) =>
  updatedOne(client, [{ id: { eq: documentId } }, ...lostPauseFilter(now)], { status: 'FAILED', failureReason });

export const listPausedReads = (client: QueryClient, first: number, now: () => number): Promise<string[]> =>
  listIds(client, pausedReadFilter(now), first, [{ readingPausedAt: 'AscNullsLast' }, { id: 'AscNullsLast' }]);

// The trigger's claim, UPLOADED to PROCESSING in one update, with the sweep's filter: of the sweep and a
// late trigger, or two sweeps, one reads. Never the stale take-over: that is the unstick sweep's.
export const claimDroppedUpload = async (
  client: MutationClient,
  documentId: string,
  now: () => number,
): Promise<Claim> =>
  (await updatedOne(client, [{ id: { eq: documentId } }, ...droppedUploadFilter(now)], {
    status: 'PROCESSING',
    claimedAt: new Date(now()).toISOString(),
  }))
    ? 'claimed'
    : 'not_claimed';

export const endDroppedUpload = (
  client: MutationClient,
  documentId: string,
  fields: { status: 'REJECTED' | 'FAILED'; failureReason: string },
  now: () => number,
) => updatedOne(client, [{ id: { eq: documentId } }, ...droppedUploadFilter(now)], fields);

// Always the application: a run a person starts by hand would otherwise act with that person's access.
// The values run is the trigger's own (#746), as the application, timed from the sweep's start so it
// ends inside 300 s.
export const createTwentyUnstickDependencies = (
  client: MutationClient & QueryClient = new CoreApiClient({ runAs: 'application' }),
  now: () => number = Date.now,
  valuesDependencies?: () => ExtractDocumentDependencies,
  environment: Record<string, string | undefined> = process.env,
  sortDependencies: () => ClassifyDocumentDependencies = createTwentyClassifyDependencies,
): UnstickDocumentsDependencies => {
  const startedAt = now();
  const runDependencies = valuesDependencies ?? (() => createTwentyExtractDependencies(startedAt));
  return {
    listStale: (first) => listStaleDocuments(client, first, now),
    takeStaleClaim: (documentId) => takeStaleClaim(client, documentId, now),
    updateDocument: async (documentId, fields) => {
      await client.mutation({
        updateExtractedDocument: { __args: { id: documentId, data: fields }, id: true },
      } as never);
    },
    listLostPauses: (first) => listLostPauses(client, first, now),
    failLostPause: (documentId, failureReason) => failLostPause(client, documentId, failureReason, now),
    listStaleExtractions: (first) => listStaleExtractions(client, first, now),
    failStaleExtraction: (documentId, failureReason) => failStaleExtraction(client, documentId, failureReason, now),
    listNoSchemaDocuments: (first) => listNoSchemaDocuments(client, first),
    failNoSchemaDocument: (documentId, failureReason) => failNoSchemaDocument(client, documentId, failureReason),
    listDroppedValues: (first) => listDroppedValues(client, first, now),
    startValues: (documentId) => extractDocument(documentId, newRunId(), runDependencies()),
    valuesModelSet: () => readExtractModel(environment) !== undefined,
    listStoppedSorts: (first) => listStoppedSorts(client, first, now),
    holdStoppedSort: (documentId) => holdStoppedSort(client, documentId, now),
    listDroppedSorts: (first) => listDroppedSorts(client, first, now),
    startSort: (documentId) =>
      classifyDocument(documentId, {
        ...sortDependencies(),
        claimDocument: (id, classifiedAt) => claimForClassifying(client, id, classifiedAt, [UNCLAIMED]),
      }),
  };
};

export const unstickStaleDocuments = () => unstickDocuments(createTwentyUnstickDependencies());

// The sweep's gate has no create event: it judges the stored record, as a later check does (#514).
const NO_CREATE_EVENT: CreationFacts = { senderMemberId: null, checkedAt: '' };

// The trigger's reading run from the sweep's claim and the stored record's gate (#749). A throw once it
// claimed is that run's: the reading already failed the document, so it counts as read.
export const readDroppedUpload = async (
  documentId: string,
  dependencies: ReadDocumentDependencies,
  gate: (documentId: string) => Promise<StoredFileVerdict>,
  claim: (documentId: string) => Promise<Claim>,
): Promise<UploadRead> => {
  const seen: { verdict?: StoredFileVerdict; claimed: boolean } = { claimed: false };
  try {
    const result = await readDocument(documentId, newRequestId(), NO_CREATE_EVENT, {
      ...dependencies,
      checkDocument: async (id) => {
        seen.verdict = await gate(id);
        return seen.verdict;
      },
      claimDocument: async (id) => {
        const taken = await claim(id);
        seen.claimed = taken === 'claimed';
        return taken;
      },
    });
    if ('skipped' in result && result.skipped === READER_NOT_CONFIGURED) return { outcome: 'not_claimed' };
    if (seen.claimed) return { outcome: 'read' };
    const { verdict } = seen;
    if (verdict === undefined) return { outcome: 'gate_failed' };
    return verdict.accepted ? { outcome: 'not_claimed' } : { outcome: 'rejected', message: verdict.message };
  } catch (error) {
    if (!seen.claimed) throw error;
    return { outcome: 'read', errorClass: errorClass(error) };
  }
};

// Always the application, as the trigger is (#725): a cron run has no person.
export const createTwentyReadDroppedUploadsDependencies = (
  client: MutationClient & QueryClient = new CoreApiClient({ runAs: 'application' }),
  now: () => number = Date.now,
  overrides: {
    read?: () => ReadDocumentDependencies;
    continueRead?: (documentId: string) => Promise<unknown>;
    gate?: (documentId: string) => Promise<StoredFileVerdict>;
  } = {},
): ReadDroppedUploadsDependencies => {
  const read = overrides.read ?? (() => createTwentyReadDocumentDependencies(client as CoreApiClient));
  const gate =
    overrides.gate ?? ((id: string) => mayProcess(id, createTwentyIntakeDependencies(client as CoreApiClient)));
  return {
    readerConfigured: () => read().readerConfigured(),
    listDroppedUploads: (first) => listDroppedUploads(client, first, now),
    readUpload: (documentId) =>
      readDroppedUpload(documentId, read(), gate, (id) => claimDroppedUpload(client, id, now)),
    endUpload: (documentId, fields) => endDroppedUpload(client, documentId, fields, now),
    listPausedReads: (first) => listPausedReads(client, first, now),
    continuePausedRead: async (documentId) => {
      const outcome = await (overrides.continueRead ?? continuePausedRead)(documentId);
      return !(typeof outcome === 'object' && outcome !== null && 'skipped' in outcome);
    },
    now,
  };
};

export const readDroppedUploadsNow = () => readDroppedUploads(createTwentyReadDroppedUploadsDependencies());
