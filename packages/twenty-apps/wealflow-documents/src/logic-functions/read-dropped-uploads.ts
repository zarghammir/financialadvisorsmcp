import { defineLogicFunction } from 'twenty-sdk/define';

import { readDroppedUploadsNow } from 'src/pipeline/twenty-read-document';

// Every five minutes, one reading a tick (#749): a reading's OCR stops by 280 s from its own start,
// and none starts past the tick's first 5 s.
export default defineLogicFunction({
  universalIdentifier: 'b749f101-7f3a-4c2d-8e1f-749000005101',
  name: 'read-dropped-uploads',
  description:
    'Reads a document whose reading job never ran: still UPLOADED and never claimed 10 minutes after ' +
    'it was created, and created within the last day. Rejects it or fails it with a plain message when ' +
    'it cannot be read.',
  timeoutSeconds: 300,
  handler: readDroppedUploadsNow,
  cronTriggerSettings: { pattern: '*/5 * * * *' },
});
