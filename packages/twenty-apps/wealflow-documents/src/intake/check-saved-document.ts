import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  type DatabaseEventPayload,
  type ObjectRecordCreateEvent,
  type ObjectRecordUpdateEvent,
} from 'twenty-sdk/define';

import { mayProcess, type CreationFacts } from './may-process.ts';
import { statusUpdateForVerdict, type DocumentStatusFields } from './status-update-for-verdict.ts';
import { createTwentyIntakeDependencies } from './twenty-intake-dependencies.ts';

type SavedDocument = { id: string } & Partial<DocumentStatusFields>;

// Shows people the verdict. It decides nothing on its own: a job still has to pass mayProcess.
// Always the application (#729): a trigger's default token is the person's, allowed only what both
// their role and the app's allow, so a member with fewer rights got a different check or no status.
const checkSavedDocument = async (
  payload: DatabaseEventPayload<
    ObjectRecordCreateEvent<SavedDocument> | ObjectRecordUpdateEvent<SavedDocument>
  >,
  creation?: CreationFacts,
) => {
  const saved = payload.properties.after;
  const client = new CoreApiClient({ runAs: 'application' });
  const verdict = await mayProcess(saved.id, createTwentyIntakeDependencies(client), creation);
  const update = statusUpdateForVerdict(
    { status: saved.status ?? null, failureReason: saved.failureReason ?? null },
    verdict,
  );
  if (update !== undefined) {
    await client.mutation({
      updateExtractedDocument: {
        __args: { id: saved.id, data: update },
        id: true,
      },
    });
  }
  return { accepted: verdict.accepted, updated: update !== undefined };
};

// One argument each: Twenty passes handlers a second, its execution context.
export const checkUpdatedDocument = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<SavedDocument>>) =>
  checkSavedDocument(payload);

// The create event's actor is set by the server; the record's createdBy is whatever was sent.
export const checkCreatedDocument = (payload: DatabaseEventPayload<ObjectRecordCreateEvent<SavedDocument>>) =>
  checkSavedDocument(payload, {
    senderMemberId: payload.workspaceMemberId ?? null,
    checkedAt: new Date().toISOString(),
  });
