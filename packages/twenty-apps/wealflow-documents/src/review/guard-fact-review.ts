import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  type DatabaseEventPayload,
  type ObjectRecordCreateEvent,
  type ObjectRecordUpdateEvent,
} from 'twenty-sdk/define';

import { eachEvent } from '../events/for-each-event.ts';
import { guardFactCreate } from './guard-fact-create.ts';
import { guardFactWrite, type GuardedFact, type GuardVerdict } from './guard-fact-write.ts';
import { readReviewSealKey } from './review-seal.ts';

type SavedFact = { id: string } & Partial<GuardedFact>;

const guarded = (fact: SavedFact): GuardedFact => ({
  status: fact.status ?? '',
  extractedValue: fact.extractedValue ?? null,
  fieldName: fact.fieldName ?? null,
  subject: fact.subject ?? null,
  partyIndex: typeof fact.partyIndex === 'number' ? fact.partyIndex : null,
  editedValue: fact.editedValue ?? null,
  rejectReason: fact.rejectReason ?? null,
  reviewedById: fact.reviewedById ?? null,
  reviewedAt: fact.reviewedAt ?? null,
  reviewRound: typeof fact.reviewRound === 'number' ? fact.reviewRound : null,
  reviewSeal: fact.reviewSeal ?? null,
  extractionState: fact.extractionState ?? null,
});

// A plain object so tests can mock.method the write.
export const FACT_GUARD_WRITE = {
  // A plain record: the client is generated before a first install adds these fields.
  update: async (factId: string, data: Record<string, unknown>): Promise<void> => {
    await new CoreApiClient({ runAs: 'application' }).mutation({
      updateExtractedFact: { __args: { id: factId, data }, id: true },
    });
  },
};

// The log names the verdict and the fact only: a holds_sin verdict never carries the words it cleared.
const applyVerdict = async (factId: string, verdict: GuardVerdict) => {
  if (verdict.kind !== 'keep') {
    await FACT_GUARD_WRITE.update(factId, { ...verdict.patch });
    console.warn(`review_${verdict.kind} fact ${factId}`);
  }
  return { verdict: verdict.kind };
};

// One argument: Twenty passes handlers a second, its execution context. The event's member is set by the server.
export const guardFactReview = async (
  payload: DatabaseEventPayload<ObjectRecordUpdateEvent<SavedFact>>,
) => {
  const { before, after, updatedFields } = payload.properties;
  return applyVerdict(
    after.id,
    guardFactWrite({
      factId: after.id,
      workspaceMemberId: payload.workspaceMemberId ?? null,
      updatedFields: updatedFields ?? [],
      before: guarded(before),
      after: guarded(after),
      now: new Date(),
      sealKey: readReviewSealKey(process.env),
    }),
  );
};

// A fact created with a stamp already on it gets the same check as an update (#566).
export const guardFactReviewOnCreate = async (payload: DatabaseEventPayload<ObjectRecordCreateEvent<SavedFact>>) => {
  const { after } = payload.properties;
  return applyVerdict(
    after.id,
    guardFactCreate({
      factId: after.id,
      workspaceMemberId: payload.workspaceMemberId ?? null,
      after: guarded(after),
      now: new Date(),
      sealKey: readReviewSealKey(process.env),
    }),
  );
};

// Each event keeps its own member: Twenty batches by actor, but the guard must never borrow one.
export const guardFactReviewOnCreateBatch = eachEvent('guard-fact-review-on-create', guardFactReviewOnCreate);
