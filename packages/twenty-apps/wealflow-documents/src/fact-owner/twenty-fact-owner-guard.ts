import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  type DatabaseEventPayload,
  type ObjectRecordCreateEvent,
  type ObjectRecordUpdateEvent,
} from 'twenty-sdk/define';

import { eachEvent } from '../events/for-each-event.ts';
import {
  FACT_OWNER_READ_FIELDS,
  runFactOwnerGuard,
  toSavedFactOwner,
  type FactOwnerGuardDependencies,
  type FactOwnerPatch,
  type SavedFactOwner,
} from './guard-fact-owner.ts';

const writeAsApplication = async (factId: string, patch: FactOwnerPatch) => {
  // A plain record: the client is generated before a first install adds companyId.
  const data: Record<string, unknown> = { ...patch };
  await new CoreApiClient({ runAs: 'application' }).mutation({
    updateExtractedFact: { __args: { id: factId, data }, id: true },
  });
};

const readAsApplication = async (factId: string) => {
  const { extractedFacts } = await new CoreApiClient({ runAs: 'application' }).query({
    extractedFacts: { __args: { filter: { id: { eq: factId } }, first: 1 }, edges: { node: FACT_OWNER_READ_FIELDS } },
  });
  return toSavedFactOwner(extractedFacts?.edges?.[0]?.node);
};

const asApplication: FactOwnerGuardDependencies = { read: readAsApplication, write: writeAsApplication };

type FactOwnerCreated = ObjectRecordCreateEvent<SavedFactOwner>;

export const guardFactOwnerOnCreateWith =
  (dependencies: FactOwnerGuardDependencies) => (payload: DatabaseEventPayload<FactOwnerCreated>) =>
    runFactOwnerGuard({ event: 'created', after: payload.properties.after }, dependencies);

// One argument each: Twenty passes handlers a second, its execution context.
export const guardFactOwnerOnCreate = guardFactOwnerOnCreateWith(asApplication);

export const guardFactOwnerOnCreateBatchWith = (dependencies: FactOwnerGuardDependencies) =>
  eachEvent('guard-fact-owner-on-create', guardFactOwnerOnCreateWith(dependencies));

export const guardFactOwnerOnCreateBatch = guardFactOwnerOnCreateBatchWith(asApplication);

export const guardFactOwnerOnUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<SavedFactOwner>>) =>
  runFactOwnerGuard(
    {
      event: 'updated',
      updatedFields: payload.properties.updatedFields ?? [],
      before: payload.properties.before,
      after: payload.properties.after,
    },
    asApplication,
  );
