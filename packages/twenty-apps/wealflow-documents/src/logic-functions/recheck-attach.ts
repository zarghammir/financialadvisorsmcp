import { defineLogicFunction } from 'twenty-sdk/define';

import { recheckAttachRoute } from 'src/auto-attach/entries';
import { RECHECK_ATTACH_ROUTE_PATH } from 'src/auto-attach/recheck-attach';

export default defineLogicFunction({
  universalIdentifier: 'b1152f01-7f3a-4c2d-8e1f-115200005101',
  name: 'recheck-attach',
  description: 'Runs the automatic attach again on READY documents: a dry run lists what it would do; a real run takes named documents only.',
  timeoutSeconds: 120,
  handler: recheckAttachRoute,
  httpRouteTriggerSettings: {
    path: RECHECK_ATTACH_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
