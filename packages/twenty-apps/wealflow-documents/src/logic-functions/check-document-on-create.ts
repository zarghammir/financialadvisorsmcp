import { defineLogicFunction } from 'twenty-sdk/define';

import { checkCreatedDocument } from 'src/intake/check-saved-document';

export default defineLogicFunction({
  universalIdentifier: 'b514a101-7f3a-4c2d-8e1f-514000000101',
  name: 'check-document-on-create',
  description: 'Checks a new extracted document’s file and marks a bad one rejected.',
  timeoutSeconds: 30,
  handler: checkCreatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.created',
  },
});
