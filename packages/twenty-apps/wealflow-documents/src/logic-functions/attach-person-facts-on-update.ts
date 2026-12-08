import { defineLogicFunction } from 'twenty-sdk/define';

import { ATTACH_PERSON_TRIGGER_FIELD_NAMES } from 'src/person-from-documents/attach-person-facts';
import { attachPersonFactsOnUpdate } from 'src/person-from-documents/person-routes';

export default defineLogicFunction({
  universalIdentifier: 'b531a103-7f3a-4c2d-8e2f-531000005103',
  name: 'attach-person-facts-on-update',
  description: 'Gives a document’s owner-less holder facts its person once it has one, and again when it is READY.',
  timeoutSeconds: 30,
  handler: attachPersonFactsOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...ATTACH_PERSON_TRIGGER_FIELD_NAMES],
  },
});
