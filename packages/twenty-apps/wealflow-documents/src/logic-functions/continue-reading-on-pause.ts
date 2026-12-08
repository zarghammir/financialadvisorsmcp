import { defineLogicFunction } from 'twenty-sdk/define';

import { continueUpdatedDocument } from 'src/pipeline/twenty-read-document';

// #788: Twenty stops a run at 300 s, so a long document is read over several runs. Each run that
// stops with pages left writes readingPausedAt, and that update starts the next one here.
export default defineLogicFunction({
  universalIdentifier: 'b788faaa-afaa-4cad-8eaf-affaaaaaaaf1',
  name: 'continue-reading-on-pause',
  description:
    'Goes on reading a long document from the page where the last run paused. No page is read or sent twice.',
  timeoutSeconds: 300,
  handler: continueUpdatedDocument,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: ['readingPausedAt'],
  },
});
