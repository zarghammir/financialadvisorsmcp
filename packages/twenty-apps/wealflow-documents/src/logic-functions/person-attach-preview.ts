import { defineLogicFunction } from 'twenty-sdk/define';

import { PERSON_ATTACH_PREVIEW_ROUTE_PATH, personAttachPreviewRoute } from 'src/person-from-documents/person-routes';

export default defineLogicFunction({
  universalIdentifier: 'b531a103-7f3a-4c2d-8e6f-531000005103',
  name: 'person-attach-preview',
  description: 'Shows what attaching a T1 or notice to a person would fill, keep or refuse. Reads only; writes nothing.',
  timeoutSeconds: 30,
  handler: personAttachPreviewRoute,
  httpRouteTriggerSettings: {
    path: PERSON_ATTACH_PREVIEW_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
