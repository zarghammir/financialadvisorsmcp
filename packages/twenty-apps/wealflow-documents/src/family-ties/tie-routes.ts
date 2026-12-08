import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent, type RoutePayload } from 'twenty-sdk/define';

import { type Client } from '../company/twenty-company-dependencies.ts';
import { handleTieRequest } from './handle-tie-request.ts';
import { runSuggestTies } from './run-suggest-ties.ts';
import { suggestTiesDependenciesWith, tieRequestDependenciesWith } from './twenty-tie-dependencies.ts';

export const FAMILY_TIE_ROUTE_PATH = '/family-tie';

// In a route with a signed-in caller, the default token acts as that caller. The actor comes only
// from Twenty's execution context, never from the request body.
export const familyTieRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handleTieRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: tieRequestDependenciesWith(new CoreApiClient() as unknown as Client),
  });

// One argument: Twenty passes handlers a second, its execution context.
export const suggestTiesOnUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<{ id: string }>>) =>
  runSuggestTies(
    { documentId: payload.properties.after.id, updatedFields: payload.properties.updatedFields ?? [] },
    suggestTiesDependenciesWith(new CoreApiClient({ runAs: 'application' }) as unknown as Client),
  );
