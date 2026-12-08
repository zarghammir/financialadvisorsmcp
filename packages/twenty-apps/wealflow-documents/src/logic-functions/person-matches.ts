import { defineLogicFunction } from 'twenty-sdk/define';

import { PERSON_MATCHES_ROUTE_PATH, personMatchesRoute } from 'src/person-from-documents/person-routes';

export default defineLogicFunction({
  universalIdentifier: 'b531a101-7f3a-4c2d-8e2f-531000005101',
  name: 'person-matches',
  description: 'Lists the people a reviewed T1 or notice may already be: same SIN, or same name and date of birth.',
  timeoutSeconds: 30,
  handler: personMatchesRoute,
  httpRouteTriggerSettings: {
    path: PERSON_MATCHES_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
