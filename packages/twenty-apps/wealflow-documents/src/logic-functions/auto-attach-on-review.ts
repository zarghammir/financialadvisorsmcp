import { defineLogicFunction } from 'twenty-sdk/define';

import { ATTACH_REVIEW_TRIGGER_FIELD_NAMES } from 'src/auto-attach/attach-on-review';
import { autoAttachOnReview } from 'src/auto-attach/entries';

export default defineLogicFunction({
  universalIdentifier: 'b0e292a8-fef2-4341-8f91-e1b56b8e5823',
  name: 'auto-attach-on-review',
  description: 'When an advisor approves or edits a value the automatic attach reads, runs it again for a READY document that is waiting on no record.',
  timeoutSeconds: 60,
  handler: autoAttachOnReview,
  databaseEventTriggerSettings: {
    eventName: 'extractedFact.updated',
    updatedFields: [...ATTACH_REVIEW_TRIGGER_FIELD_NAMES],
  },
});
