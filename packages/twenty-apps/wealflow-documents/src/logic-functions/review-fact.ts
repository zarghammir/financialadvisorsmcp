import { defineLogicFunction } from 'twenty-sdk/define';

import { REVIEW_FACT_ROUTE_PATH, reviewFactRoute } from 'src/review/review-fact-route';

export default defineLogicFunction({
  universalIdentifier: 'b530a101-7f3a-4c2d-8e1f-530000000101',
  name: 'review-fact',
  description: 'Approves, edits or rejects extracted facts, stamping who and when on the server.',
  timeoutSeconds: 30,
  handler: reviewFactRoute,
  httpRouteTriggerSettings: {
    path: REVIEW_FACT_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
