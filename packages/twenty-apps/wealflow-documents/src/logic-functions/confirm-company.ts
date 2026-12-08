import { defineLogicFunction } from 'twenty-sdk/define';

import { CONFIRM_COMPANY_ROUTE_PATH, confirmCompanyRoute } from 'src/company/company-routes';

export default defineLogicFunction({
  universalIdentifier: 'b621a102-7f3a-4c2d-8e1f-621000005102',
  name: 'confirm-company',
  description: 'Links a T2 or financial statements to the company an advisor picked, or makes it from the decided values.',
  timeoutSeconds: 30,
  handler: confirmCompanyRoute,
  httpRouteTriggerSettings: {
    path: CONFIRM_COMPANY_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
