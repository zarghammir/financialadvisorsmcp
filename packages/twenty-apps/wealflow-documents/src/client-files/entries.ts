import { CoreApiClient } from 'twenty-client-sdk/core';
import { MetadataApiClient } from 'twenty-client-sdk/metadata';
import { type DatabaseEventPayload, type ObjectRecordUpdateEvent } from 'twenty-sdk/define';

import { type Client } from '../company/twenty-company-dependencies.ts';
import { fileOntoClient } from './file-onto-client.ts';
import { fileOntoClientDependenciesWith } from './twenty-file-onto-client.ts';

// One argument: Twenty passes handlers a second, its execution context. Always the application, so
// the copy never depends on what the member who linked the document may write.
export const fileOntoClientOnUpdate = (payload: DatabaseEventPayload<ObjectRecordUpdateEvent<{ id: string }>>) =>
  fileOntoClient(
    payload.properties.after.id,
    fileOntoClientDependenciesWith(new CoreApiClient({ runAs: 'application' }) as unknown as Client, new MetadataApiClient({ runAs: 'application' })),
  );
