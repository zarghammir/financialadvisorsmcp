import { CoreApiClient } from 'twenty-client-sdk/core';
import { MetadataApiClient } from 'twenty-client-sdk/metadata';

import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object.ts';
import { readAllPages } from '../paging/read-pages.ts';
import { type ReviewDependencies } from './handle-review-request.ts';
import { type ReviewableFact } from './review-decision.ts';
import { FACT_FIELDS, toReviewableFact, type FactNode } from './review-fact-read.ts';
import { roleMayDecide } from './role-may-decide.ts';

// Twenty returns at most 200 rows a page (QUERY_MAX_RECORDS) whatever `first` asks, so lists page (#779).
export const FACT_PAGE_SIZE = 200;
const MAX_FACT_PAGES = 5;
const OBJECTS_PAGE_SIZE = 100;

// A read the caller isn't allowed is answered like a missing record. Only the kind of error is logged.
const asCaller = async <TResult>(read: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`review_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

// The metadata API can't filter on a universal identifier, so page until the fact object turns up.
const findFactObject = async (metadata: MetadataApiClient) => {
  let after: string | undefined;
  for (;;) {
    const result = await metadata.query({
      objects: {
        __args: { paging: { first: OBJECTS_PAGE_SIZE, ...(after !== undefined ? { after } : {}) }, filter: {} },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: { id: true, universalIdentifier: true, fieldsList: { id: true, name: true } } },
      },
    });
    const found = result.objects.edges.find(
      (edge) => edge.node.universalIdentifier === EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
    );
    if (found !== undefined) return found.node;
    const { hasNextPage, endCursor } = result.objects.pageInfo;
    if (hasNextPage !== true || endCursor === undefined || endCursor === null) return undefined;
    after = endCursor;
  }
};

// The caller's role must update every fact and edit the decision fields. Row-level rules fail closed.
const callerCanUpdateFacts = async (): Promise<boolean> => {
  try {
    const metadata = new MetadataApiClient();
    const factObject = await findFactObject(metadata);
    if (factObject === undefined) return false;
    const { currentUser } = await metadata.query({
      currentUser: {
        currentUserWorkspace: {
          objectRecordsPermissions: { objectMetadataId: true, canUpdateAllRecords: true, uneditableFields: true },
        },
      },
    });
    const permission = (currentUser.currentUserWorkspace?.objectRecordsPermissions ?? []).find(
      (item) => item.objectMetadataId === factObject.id,
    );
    return roleMayDecide(factObject, permission);
  } catch (error) {
    console.warn(`review_permission_unknown ${error instanceof Error ? error.name : 'unknown'}`);
    return false;
  }
};

// Every fact of the document, decided ones too, page by page: a line's hold depends on all of
// them (#891). complete is false past MAX_FACT_PAGES.
export const listDocumentFacts = async (
  caller: Pick<CoreApiClient, 'query'>,
  documentId: string,
): Promise<{ facts: ReviewableFact[]; complete: boolean }> => {
  const read = await readAllPages(async (after) => {
    const { extractedFacts } = await caller.query({
      extractedFacts: {
        __args: {
          filter: { extractedDocumentId: { eq: documentId } },
          orderBy: [{ id: 'AscNullsLast' }],
          first: FACT_PAGE_SIZE,
          ...(after !== undefined ? { after } : {}),
        },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: FACT_FIELDS },
      },
    });
    const edges: { node?: FactNode }[] = extractedFacts?.edges ?? [];
    return {
      nodes: edges.map((edge) => toReviewableFact(edge.node)).filter((fact): fact is ReviewableFact => fact !== undefined),
      hasNextPage: extractedFacts?.pageInfo?.hasNextPage,
      endCursor: extractedFacts?.pageInfo?.endCursor,
    };
  }, MAX_FACT_PAGES);
  // The reader never returns undefined here: a throw reaches the caller as before.
  const { nodes, complete } = read ?? { nodes: [], complete: false };
  // A page that says "more" with no cursor is incomplete too (#783), so Approve all refuses it.
  if (!complete) console.warn(`review_pending_capped at=${MAX_FACT_PAGES * FACT_PAGE_SIZE}`);
  return { facts: nodes, complete };
};

export const createTwentyReviewDependencies = (): ReviewDependencies => {
  // In a route with a signed-in caller, the default token acts as that caller.
  const caller = new CoreApiClient();
  const application = new CoreApiClient({ runAs: 'application' });

  return {
    callerCanUpdateFacts,

    loadFactAsCaller: (factId) =>
      asCaller(async () => {
        const { extractedFacts } = await caller.query({
          extractedFacts: {
            __args: { filter: { id: { eq: factId } }, first: 1 },
            edges: { node: FACT_FIELDS },
          },
        });
        return toReviewableFact(extractedFacts?.edges?.[0]?.node);
      }),

    listDocumentFactsAsCaller: (documentId) =>
      asCaller(async () => {
        const { extractedDocuments } = await caller.query({
          extractedDocuments: {
            __args: { filter: { id: { eq: documentId } }, first: 1 },
            edges: { node: { id: true } },
          },
        });
        if (extractedDocuments?.edges?.[0]?.node?.id !== documentId) return undefined;
        return listDocumentFacts(caller, documentId);
      }),

    writeFact: async (factId, patch) => {
      await application.mutation({
        updateExtractedFact: { __args: { id: factId, data: patch }, id: true },
      });
    },
  };
};
