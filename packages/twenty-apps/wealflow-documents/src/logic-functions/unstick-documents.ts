import { defineLogicFunction } from 'twenty-sdk/define';

import { unstickStaleDocuments } from 'src/pipeline/twenty-read-document';

// Every minute: cached Docling runs continue after their page parser or request deadline pauses them.
// a values run whose trigger was dropped (#746) runs here, and its send ends by its own deadline.
export default defineLogicFunction({
  universalIdentifier: 'b571f101-7f3a-4c2d-8e1f-571000005101',
  name: 'unstick-documents',
  description:
    'Fails a document whose reading or values run stopped (PROCESSING, claimed over 10 minutes ago) so it can be ' +
    'uploaded again, and one whose family has no schema yet. Resumes cached Docling inventories. Starts the values run a dropped ' +
    'trigger left unstarted.',
  timeoutSeconds: 300,
  handler: unstickStaleDocuments,
  cronTriggerSettings: { pattern: '* * * * *' },
});
