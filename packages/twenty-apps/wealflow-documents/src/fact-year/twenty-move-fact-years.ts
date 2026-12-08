import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  type DatabaseEventPayload,
  type ObjectRecordCreateEvent,
  type ObjectRecordDeleteEvent,
  type ObjectRecordDestroyEvent,
  type ObjectRecordRestoreEvent,
  type ObjectRecordUpdateEvent,
} from 'twenty-sdk/define';

import { eachEvent } from '../events/for-each-event.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import {
  runFactYearMove,
  toSavedYearFact,
  YEAR_FACT_READ_FIELDS,
  type SavedYearFact,
  type YearMoveDependencies,
} from './move-fact-years.ts';

const PAGE_SIZE = 500;
// About 30 s of one-by-one writes for one event; a bigger document moves nothing and is logged.
export const MAX_DOCUMENT_FACTS = 1500;

const application = () => new CoreApiClient({ runAs: 'application' });

const readFact = async (factId: string) => {
  const { extractedFacts } = await application().query({
    extractedFacts: { __args: { filter: { id: { eq: factId } }, first: 1 }, edges: { node: YEAR_FACT_READ_FIELDS } },
  });
  return toSavedYearFact(extractedFacts?.edges?.[0]?.node);
};

const readDocumentFacts = async (documentId: string) => {
  const facts: SavedYearFact[] = [];
  let after: string | undefined;
  for (;;) {
    const { extractedFacts } = await application().query({
      extractedFacts: {
        __args: {
          filter: { extractedDocumentId: { eq: documentId } },
          orderBy: [{ id: 'AscNullsLast' }],
          first: PAGE_SIZE,
          ...(after !== undefined ? { after } : {}),
        },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: YEAR_FACT_READ_FIELDS },
      },
    });
    const edges: { node?: Record<string, unknown> }[] = extractedFacts?.edges ?? [];
    for (const edge of edges) {
      const fact = toSavedYearFact(edge.node);
      if (fact !== undefined) facts.push(fact);
    }
    if (facts.length > MAX_DOCUMENT_FACTS) return { facts, complete: false };
    const endCursor = extractedFacts?.pageInfo?.endCursor;
    if (extractedFacts?.pageInfo?.hasNextPage !== true || typeof endCursor !== 'string') return { facts, complete: true };
    after = endCursor;
  }
};

const writeValueYear = async (factId: string, patch: { valueYear: number | null }) => {
  // A plain record: the client is generated before a first install adds valueYear.
  const data: Record<string, unknown> = { ...patch };
  await application().mutation({
    updateExtractedFact: { __args: { id: factId, data }, id: true },
  });
};

const asApplication: YearMoveDependencies = {
  readFact,
  readDocumentFacts,
  writeValueYear,
  readSealKey: () => readReviewSealKey(process.env),
};

// One argument each: Twenty passes handlers a second, its execution context.
export const moveFactYearsOnCreateWith =
  (dependencies: YearMoveDependencies) => (payload: DatabaseEventPayload<ObjectRecordCreateEvent<SavedYearFact>>) =>
    runFactYearMove({ event: 'created', after: payload.properties.after }, dependencies);

export const moveFactYearsOnCreate = moveFactYearsOnCreateWith(asApplication);

export const moveFactYearsOnCreateBatchWith = (dependencies: YearMoveDependencies) =>
  eachEvent('move-fact-years-on-create', moveFactYearsOnCreateWith(dependencies));

export const moveFactYearsOnCreateBatch = moveFactYearsOnCreateBatchWith(asApplication);

// Deleted and destroyed both carry the fact as it was.
export const moveFactYearsOnDelete = (payload: DatabaseEventPayload<ObjectRecordDeleteEvent<SavedYearFact>>) =>
  runFactYearMove({ event: 'deleted', before: payload.properties.before }, asApplication);

export const moveFactYearsOnDestroy = (payload: DatabaseEventPayload<ObjectRecordDestroyEvent<SavedYearFact>>) =>
  runFactYearMove({ event: 'deleted', before: payload.properties.before }, asApplication);

// A restore sends no update event. The fact is back as it is now, so it is read like a new fact.
export const moveFactYearsOnRestore = (payload: DatabaseEventPayload<ObjectRecordRestoreEvent<SavedYearFact>>) =>
  runFactYearMove({ event: 'created', after: payload.properties.after }, asApplication);

export const moveFactYearsOnUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<SavedYearFact>>) =>
  runFactYearMove(
    {
      event: 'updated',
      updatedFields: payload.properties.updatedFields ?? [],
      before: payload.properties.before,
      after: payload.properties.after,
    },
    asApplication,
  );
