import { defineLogicFunction } from 'twenty-sdk/define';

import { classifyUpdatedDocument } from 'src/classify/twenty-classify-document';

// Sets the family the extractor waits for; extract-document-on-read starts on that write.
export default defineLogicFunction({
  universalIdentifier: 'b521f101-7f3a-4c2d-8e1f-521000005101',
  name: 'classify-document-on-read',
  description: 'Sorts a document by its masked words once every page is read, or holds it for a person to pick.',
  // #826: it reads every words file in turn, up to 120 pages; Twenty's most
  timeoutSeconds: 900,
  handler: classifyUpdatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: ['pagesReadAt'],
  },
});
