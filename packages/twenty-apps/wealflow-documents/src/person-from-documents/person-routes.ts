import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent, type RoutePayload } from 'twenty-sdk/define';

import { type Client } from '../company/twenty-company-dependencies.ts';
import { callerMayConfirmPerson } from '../company/twenty-confirm-permission.ts';
import { readReviewSealKey } from '../review/review-seal.ts';
import { runAttachPersonFacts } from './attach-person-facts.ts';
import { handleAttachPreviewRequest, handleConfirmPersonRequest, handlePersonMatchesRequest } from './handle-person-request.ts';
import { attachPersonDependenciesWith, personDependenciesWith } from './twenty-person-dependencies.ts';

// The contract the person screen (#676) calls; README, "Confirming a document's person".
export const PERSON_MATCHES_ROUTE_PATH = '/person-matches';
export const CONFIRM_PERSON_ROUTE_PATH = '/confirm-person';
// #676: what a confirm would do, read-only; the same body as confirm-person.
export const PERSON_ATTACH_PREVIEW_ROUTE_PATH = '/person-attach-preview';

const asApplication = () => new CoreApiClient({ runAs: 'application' }) as unknown as Client;

// In a route with a signed-in caller, the default token acts as that caller.
const createTwentyPersonDependencies = () =>
  personDependenciesWith(
    new CoreApiClient() as unknown as Client,
    asApplication(),
    callerMayConfirmPerson,
    readReviewSealKey(process.env),
  );

// The actor comes only from Twenty's execution context, never from the request body.
export const personMatchesRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handlePersonMatchesRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: createTwentyPersonDependencies(),
  });

export const personAttachPreviewRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handleAttachPreviewRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: createTwentyPersonDependencies(),
  });

export const confirmPersonRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handleConfirmPersonRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: createTwentyPersonDependencies(),
  });

// One argument: Twenty passes handlers a second, its execution context.
export const attachPersonFactsOnUpdate = (
  payload: DatabaseEventPayload<ObjectRecordUpdateEvent<{ id: string; personId?: string | null; status?: string | null }>>,
) =>
  runAttachPersonFacts(
    {
      documentId: payload.properties.after.id,
      personId: payload.properties.after.personId,
      previousPersonId: payload.properties.before?.personId,
      status: payload.properties.after.status,
      updatedFields: payload.properties.updatedFields ?? [],
    },
    attachPersonDependenciesWith(asApplication()),
  );
