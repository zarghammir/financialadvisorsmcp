import { defineLogicFunction } from 'twenty-sdk/define';

import { extractUpdatedDocument } from 'src/extract/twenty-extract-document';

// The family is watched too: a document classified after its pages were read starts here then.
export default defineLogicFunction({
  universalIdentifier: 'b523f101-7f3a-4c2d-8e1f-523000005101',
  name: 'extract-document-on-read',
  description: 'Reads a document’s values from its masked words once every page is read, as Pending facts.',
  timeoutSeconds: 300,
  handler: extractUpdatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: ['pagesReadAt', 'documentFamily'],
  },
});
