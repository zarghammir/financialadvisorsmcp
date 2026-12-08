import { defineLogicFunction } from 'twenty-sdk/define';

import { DOCUMENT_TITLE_TRIGGER_FIELD_NAMES } from 'src/doc-title/document-title';
import { documentTitleOnDocumentUpdate } from 'src/doc-title/entries';

export default defineLogicFunction({
  universalIdentifier: 'b1075f01-afaa-4cad-8eaf-abbaaaaaaaf1',
  name: 'document-title-on-document-update',
  description: 'When a document is read, or its kind changes, gives it a short title and year, such as T1 2024.',
  timeoutSeconds: 30,
  handler: documentTitleOnDocumentUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...DOCUMENT_TITLE_TRIGGER_FIELD_NAMES],
  },
});
