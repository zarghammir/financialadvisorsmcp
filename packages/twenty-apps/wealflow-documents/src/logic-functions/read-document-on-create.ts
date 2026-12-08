import { defineLogicFunction } from 'twenty-sdk/define';

import { readCreatedDocument } from 'src/pipeline/twenty-read-document';

export default defineLogicFunction({
  universalIdentifier: 'b520f101-7f3a-4c2d-8e1f-520000005101',
  name: 'read-document-on-create',
  description: 'Reads a new document’s pages through the SIN gate, stores them, then OCRs every page.',
  timeoutSeconds: 300,
  handler: readCreatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.created',
  },
});
