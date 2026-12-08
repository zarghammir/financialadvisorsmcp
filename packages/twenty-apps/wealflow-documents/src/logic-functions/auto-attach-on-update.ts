import { defineLogicFunction } from 'twenty-sdk/define';

import { AUTO_ATTACH_TRIGGER_FIELD_NAMES } from 'src/auto-attach/attach-engine';
import { autoAttachOnUpdate } from 'src/auto-attach/entries';

export default defineLogicFunction({
  universalIdentifier: 'b987f101-7f3a-4c2d-8e1f-987000005101',
  name: 'auto-attach-on-update',
  description: 'When a document turns READY with no client or company, puts it on the one record with its identity, or makes one, when sure.',
  timeoutSeconds: 60,
  handler: autoAttachOnUpdate,
  databaseEventTriggerSettings: {
    eventName: 'extractedDocument.updated',
    updatedFields: [...AUTO_ATTACH_TRIGGER_FIELD_NAMES],
  },
});
