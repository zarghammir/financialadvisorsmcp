import { defineLogicFunction } from 'twenty-sdk/define';

import { SUGGEST_TRIGGER_FIELD_NAMES } from 'src/family-ties/run-suggest-ties';
import { suggestTiesOnUpdate } from 'src/family-ties/tie-routes';

export default defineLogicFunction({
  universalIdentifier: 'b1059a02-7f3a-4c2d-8e1f-105900000002',
  name: 'suggest-family-ties-on-update',
  description: 'Suggests family ties from a read T1’s spouse and dependant names once it has its person.',
  timeoutSeconds: 30,
  handler: suggestTiesOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...SUGGEST_TRIGGER_FIELD_NAMES],
  },
});
