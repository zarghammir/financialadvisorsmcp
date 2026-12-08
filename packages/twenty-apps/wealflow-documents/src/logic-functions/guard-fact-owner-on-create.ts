import { defineLogicFunction } from 'twenty-sdk/define';

import { guardFactOwnerOnCreateBatch } from 'src/fact-owner/twenty-fact-owner-guard';

export default defineLogicFunction({
  universalIdentifier: 'b619a101-7f3a-4c2d-8e1f-619000000101',
  name: 'guard-fact-owner-on-create',
  description: 'Unlinks and holds a new fact linked to both a person and a company.',
  timeoutSeconds: 300,
  handler: guardFactOwnerOnCreateBatch,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.created',
    batchMode: true,
  },
});
