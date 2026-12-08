import { defineLogicFunction } from 'twenty-sdk/define';

import { COMPANY_MATCHES_ROUTE_PATH, companyMatchesRoute } from 'src/company/company-routes';

export default defineLogicFunction({
  universalIdentifier: 'b621a101-7f3a-4c2d-8e1f-621000005101',
  name: 'company-matches',
  description: 'Lists the companies a T2 or financial statements may belong to, best first. Reads only; picks nothing.',
  timeoutSeconds: 30,
  handler: companyMatchesRoute,
  httpRouteTriggerSettings: {
    path: COMPANY_MATCHES_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
