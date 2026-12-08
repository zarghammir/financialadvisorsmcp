import { defineLogicFunction } from 'twenty-sdk/define';

import { moveFactYearsOnCreateBatch } from 'src/fact-year/twenty-move-fact-years';

export default defineLogicFunction({
  universalIdentifier: 'b620a101-7f3a-4c2d-8e1f-620000000101',
  name: 'move-fact-years-on-create',
  description: 'Files a document’s values under a tax year added to it.',
  timeoutSeconds: 300,
  handler: moveFactYearsOnCreateBatch,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.created',
    batchMode: true,
  },
});
