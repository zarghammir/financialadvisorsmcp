import { defineLogicFunction } from 'twenty-sdk/define';

import { recordUpdatedPick } from 'src/classify/twenty-person-pick';

// The pick itself starts extract-document-on-read, which watches the same field.
export default defineLogicFunction({
  universalIdentifier: 'b521f102-7f3a-4c2d-8e1f-521000005102',
  name: 'record-family-pick',
  description: 'Marks a document’s family as a person’s pick when they set it after the sort.',
  timeoutSeconds: 30,
  handler: recordUpdatedPick,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: ['documentFamily'],
  },
});
