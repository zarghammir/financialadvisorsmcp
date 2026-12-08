import { defineLogicFunction } from 'twenty-sdk/define';

import { CLIENT_OWNERS_ROUTE_ID, CLIENT_OWNERS_ROUTE_PATH } from 'src/clients/client-owners-ids';
import { clientOwnersRoute } from 'src/clients/twenty-client-owners';

export default defineLogicFunction({
  universalIdentifier: CLIENT_OWNERS_ROUTE_ID,
  name: 'client-owners',
  description:
    "Reads, for a person's page, the companies they own, and for a company's page, who owns it, from the latest T2's shareholder rows matched to one client by name. It only reads and returns ids and names.",
  timeoutSeconds: 30,
  handler: clientOwnersRoute,
  httpRouteTriggerSettings: {
    path: CLIENT_OWNERS_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
