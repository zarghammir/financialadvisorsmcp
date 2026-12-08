import { defineLogicFunction } from 'twenty-sdk/define';

import { moveFactYearsOnDelete } from 'src/fact-year/twenty-move-fact-years';

export default defineLogicFunction({
  universalIdentifier: 'b642a101-7f3a-4c2d-8e1f-642000000101',
  name: 'move-fact-years-on-delete',
  description: 'Files a document’s values under its tax year again when a tax-year value is deleted.',
  timeoutSeconds: 60,
  handler: moveFactYearsOnDelete,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.deleted',
  },
});
