import { defineLogicFunction } from 'twenty-sdk/define';

import { ATTACH_TRIGGER_FIELD_NAMES } from 'src/company/attach-company-facts';
import { attachCompanyFactsOnUpdate } from 'src/company/company-routes';

export default defineLogicFunction({
  universalIdentifier: 'b621a103-7f3a-4c2d-8e1f-621000005103',
  name: 'attach-company-facts-on-update',
  description: 'Gives a document’s owner-less company facts its company once it has one, and again when it is READY.',
  timeoutSeconds: 30,
  handler: attachCompanyFactsOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...ATTACH_TRIGGER_FIELD_NAMES],
  },
});
