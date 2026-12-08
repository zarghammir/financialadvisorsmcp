import { defineLogicFunction } from 'twenty-sdk/define';

import { checkUpdatedDocument } from 'src/intake/check-saved-document';

// Status and reason are watched too, so an edited verdict is put back.
export default defineLogicFunction({
  universalIdentifier: 'b514a102-7f3a-4c2d-8e1f-514000000102',
  name: 'check-document-on-update',
  description: 'Checks an extracted document again when its file, name or verdict changes.',
  timeoutSeconds: 30,
  handler: checkUpdatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: ['attachment', 'name', 'status', 'failureReason'],
  },
});
