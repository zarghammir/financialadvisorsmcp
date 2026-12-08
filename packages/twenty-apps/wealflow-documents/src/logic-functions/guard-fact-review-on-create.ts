import { defineLogicFunction } from 'twenty-sdk/define';

import { guardFactReviewOnCreateBatch } from 'src/review/guard-fact-review';

export default defineLogicFunction({
  universalIdentifier: 'b566a101-7f3a-4c2d-8e1f-566000000101',
  name: 'guard-fact-review-on-create',
  description: 'Restamps or clears who and when on a fact created with a review stamp unless the server sealed it.',
  timeoutSeconds: 300,
  handler: guardFactReviewOnCreateBatch,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.created',
    batchMode: true,
  },
});
