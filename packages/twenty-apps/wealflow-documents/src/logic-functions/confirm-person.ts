import { defineLogicFunction } from 'twenty-sdk/define';

import { CONFIRM_PERSON_ROUTE_PATH, confirmPersonRoute } from 'src/person-from-documents/person-routes';

export default defineLogicFunction({
  universalIdentifier: 'b531a102-7f3a-4c2d-8e3f-531000005102',
  name: 'confirm-person',
  description: 'Links a T1 or notice to the person an advisor picked, or makes one from the reviewed values.',
  timeoutSeconds: 30,
  handler: confirmPersonRoute,
  httpRouteTriggerSettings: {
    path: CONFIRM_PERSON_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
