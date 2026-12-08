import { CoreApiClient } from 'twenty-client-sdk/core';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent } from 'twenty-sdk/define';

import { type Client } from '../company/twenty-company-dependencies.ts';
import { writeDocumentTitle, writeDocumentTitleForFact } from './document-title.ts';
import { documentTitleDependenciesWith } from './twenty-document-title.ts';

type FactRecord = { id: string; fieldName?: string | null; extractedDocumentId?: string | null };

const application = () => documentTitleDependenciesWith(new CoreApiClient({ runAs: 'application' }) as unknown as Client);

// One argument each: Twenty passes handlers a second, its execution context.
export const documentTitleOnDocumentUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<{ id: string }>>) =>
  writeDocumentTitle(payload.properties.after.id, application());

export const documentTitleOnFactUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<FactRecord>>) =>
  writeDocumentTitleForFact({ before: payload.properties.before, after: payload.properties.after }, application());
