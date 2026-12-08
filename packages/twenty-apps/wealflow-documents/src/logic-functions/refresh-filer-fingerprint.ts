import { defineLogicFunction } from 'twenty-sdk/define';

import { REFRESH_FILER_FINGERPRINT_ROUTE_PATH, refreshFilerFingerprintRoute } from 'src/pipeline/twenty-read-document';

export default defineLogicFunction({
  universalIdentifier: 'b816f101-7f3a-4c2d-8e1f-816000005101',
  name: 'refresh-filer-fingerprint',
  description:
    'Works out the SIN fingerprint again for one read document that has none, through the local reader only. ' +
    'Nothing is sent out or paid, and no other field of the document changes.',
  timeoutSeconds: 300,
  handler: refreshFilerFingerprintRoute,
  httpRouteTriggerSettings: {
    path: REFRESH_FILER_FINGERPRINT_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
