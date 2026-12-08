import { defineLogicFunction } from 'twenty-sdk/define';

import { GUARD_TRIGGER_FIELD_NAMES } from 'src/review/guard-fact-write';
import { guardFactReview } from 'src/review/guard-fact-review';

export default defineLogicFunction({
  universalIdentifier: 'b530a102-7f3a-4c2d-8e1f-530000000102',
  name: 'guard-fact-review',
  description: 'Restamps or clears who and when on a fact unless the server sealed them.',
  timeoutSeconds: 30,
  handler: guardFactReview,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.updated',
    updatedFields: [...GUARD_TRIGGER_FIELD_NAMES],
  },
});
