import { defineLogicFunction } from 'twenty-sdk/define';

import { resumeWaitingDocuments } from 'src/pipeline/twenty-resume-budget-waits';

// Every five minutes, one document a tick: a resumed reading may take up to 280 s.
export default defineLogicFunction({
  universalIdentifier: 'b635f101-7f3a-4c2d-8e1f-635000005101',
  name: 'resume-budget-waits',
  description: 'Resumes the oldest document waiting for budget at the step that stopped, once the month has room.',
  timeoutSeconds: 300,
  handler: resumeWaitingDocuments,
  cronTriggerSettings: { pattern: '*/5 * * * *' },
});
