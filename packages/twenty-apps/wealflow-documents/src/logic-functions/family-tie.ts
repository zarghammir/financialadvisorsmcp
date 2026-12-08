import { defineLogicFunction } from 'twenty-sdk/define';

import { FAMILY_TIE_ROUTE_PATH, familyTieRoute } from 'src/family-ties/tie-routes';

export default defineLogicFunction({
  universalIdentifier: 'b1059a01-7f3a-4c2d-8e1f-105900000001',
  name: 'family-tie',
  description: 'Confirms a suggested family tie, making the relative from its name when no person has it, or marks it not right.',
  timeoutSeconds: 30,
  handler: familyTieRoute,
  httpRouteTriggerSettings: {
    path: FAMILY_TIE_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
