import { defineLogicFunction } from 'twenty-sdk/define';

import { moveFactYearsOnRestore } from 'src/fact-year/twenty-move-fact-years';

export default defineLogicFunction({
  universalIdentifier: 'b642a103-7f3a-4c2d-8e1f-642000000103',
  name: 'move-fact-years-on-restore',
  description: 'Files a document’s values under its tax year again when a tax-year value is restored from the trash.',
  timeoutSeconds: 60,
  handler: moveFactYearsOnRestore,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.restored',
  },
});
