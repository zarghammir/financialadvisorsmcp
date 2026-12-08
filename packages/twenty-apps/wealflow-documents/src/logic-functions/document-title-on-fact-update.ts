import { defineLogicFunction } from 'twenty-sdk/define';

import { DOCUMENT_TITLE_FACT_TRIGGER_FIELD_NAMES } from 'src/doc-title/document-title';
import { documentTitleOnFactUpdate } from 'src/doc-title/entries';

export default defineLogicFunction({
  universalIdentifier: 'b1075f02-afaa-4cad-8eaf-abbaaaaaaaf2',
  name: 'document-title-on-fact-update',
  description: 'When a document’s year answer is edited, approved or rejected, gives the document its title and year again.',
  timeoutSeconds: 30,
  handler: documentTitleOnFactUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.updated',
    updatedFields: [...DOCUMENT_TITLE_FACT_TRIGGER_FIELD_NAMES],
  },
});
