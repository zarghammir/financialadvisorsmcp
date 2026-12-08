import { defineLogicFunction } from 'twenty-sdk/define';

import { moveFactYearsOnDestroy } from 'src/fact-year/twenty-move-fact-years';

export default defineLogicFunction({
  universalIdentifier: 'b642a102-7f3a-4c2d-8e1f-642000000102',
  name: 'move-fact-years-on-destroy',
  description: 'Files a document’s values under its tax year again when a tax-year value is destroyed.',
  timeoutSeconds: 60,
  handler: moveFactYearsOnDestroy,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.destroyed',
  },
});
