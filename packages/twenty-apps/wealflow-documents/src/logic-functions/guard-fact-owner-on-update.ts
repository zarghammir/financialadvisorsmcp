import { defineLogicFunction } from 'twenty-sdk/define';

import { FACT_OWNER_FIELD_NAMES } from 'src/fact-owner/guard-fact-owner';
import { guardFactOwnerOnUpdate } from 'src/fact-owner/twenty-fact-owner-guard';

export default defineLogicFunction({
  universalIdentifier: 'b619a102-7f3a-4c2d-8e1f-619000000102',
  name: 'guard-fact-owner-on-update',
  description: 'Puts back the old links when an edit leaves a fact with both a person and a company.',
  timeoutSeconds: 30,
  handler: guardFactOwnerOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.updated',
    updatedFields: [...FACT_OWNER_FIELD_NAMES],
  },
});
