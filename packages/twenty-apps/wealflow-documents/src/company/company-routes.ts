import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent, type RoutePayload } from 'twenty-sdk/define';

import { readReviewSealKey } from '../review/review-seal.ts';
import { runAttachCompanyFacts } from './attach-company-facts.ts';
import { handleCompanyMatchesRequest, handleConfirmCompanyRequest } from './handle-company-request.ts';
import { attachDependenciesWith, type Client, companyDependenciesWith } from './twenty-company-dependencies.ts';
import { callerMayConfirm } from './twenty-confirm-permission.ts';

export const COMPANY_MATCHES_ROUTE_PATH = '/company-matches';
export const CONFIRM_COMPANY_ROUTE_PATH = '/confirm-company';

const asApplication = () => new CoreApiClient({ runAs: 'application' }) as unknown as Client;

// In a route with a signed-in caller, the default token acts as that caller.
const createTwentyCompanyDependencies = () =>
  companyDependenciesWith(
    new CoreApiClient() as unknown as Client,
    asApplication(),
    callerMayConfirm,
    readReviewSealKey(process.env),
  );

// The actor comes only from Twenty's execution context, never from the request body.
export const companyMatchesRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handleCompanyMatchesRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    dependencies: createTwentyCompanyDependencies(),
  });

export const confirmCompanyRoute = (event: RoutePayload, context?: { workspaceMemberId?: string | null }) =>
  handleConfirmCompanyRequest({
    body: event.body,
    actorId: context?.workspaceMemberId ?? null,
    now: new Date(),
    dependencies: createTwentyCompanyDependencies(),
  });

// One argument: Twenty passes handlers a second, its execution context.
export const attachCompanyFactsOnUpdate = (
  payload: DatabaseEventPayload<ObjectRecordUpdateEvent<{ id: string; companyId?: string | null; status?: string | null }>>,
) =>
  runAttachCompanyFacts(
    {
      documentId: payload.properties.after.id,
      companyId: payload.properties.after.companyId,
      status: payload.properties.after.status,
      updatedFields: payload.properties.updatedFields ?? [],
    },
    attachDependenciesWith(asApplication()),
  );
