import { defineLogicFunction } from 'twenty-sdk/define';

import { fileOntoClientOnUpdate } from 'src/client-files/entries';
import { FILE_ONTO_CLIENT_TRIGGER_FIELD_NAMES } from 'src/client-files/file-onto-client';

export default defineLogicFunction({
  universalIdentifier: 'b676f101-7f3a-4c2d-8e1f-676000005101',
  name: 'file-onto-client-on-update',
  description: 'When a document gets its client, its family or its title, files a copy of its original on that client’s Files tab, in its family’s category, named by its title once it has one.',
  timeoutSeconds: 60,
  handler: fileOntoClientOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...FILE_ONTO_CLIENT_TRIGGER_FIELD_NAMES],
  },
});
