import { defineLogicFunction } from 'twenty-sdk/define';

import { YEAR_MOVE_FIELD_NAMES } from 'src/fact-year/move-fact-years';
import { moveFactYearsOnUpdate } from 'src/fact-year/twenty-move-fact-years';

export default defineLogicFunction({
  universalIdentifier: 'b620a102-7f3a-4c2d-8e1f-620000000102',
  name: 'move-fact-years-on-update',
  description: 'Files a document’s values under its tax year again when that year is corrected.',
  timeoutSeconds: 60,
  handler: moveFactYearsOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.updated',
    updatedFields: [...YEAR_MOVE_FIELD_NAMES],
  },
});
