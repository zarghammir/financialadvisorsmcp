import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  defineLogicFunction,
  type ObjectRecordCreateEvent,
} from 'twenty-sdk/define';
import { type DatabaseEventBatchPayload } from 'twenty-sdk/logic-function';

import {
  deadlineIn,
  LIVE_HANDLER_BUDGET_MS,
  syncPersonNameLetters,
  type PersonNameLetterRecord,
} from 'src/write-name-letters';

const handler = async (
  batch: DatabaseEventBatchPayload<
    ObjectRecordCreateEvent<PersonNameLetterRecord>
  >,
): Promise<void> => {
  // The budget starts when the run does, before any client or event work.
  const deadline = deadlineIn(LIVE_HANDLER_BUDGET_MS);
  const client = new CoreApiClient();

  await syncPersonNameLetters(
    client,
    batch.events.map((event) => ({
      ...event.properties.after,
      id: event.recordId,
    })),
    deadline,
  );
};

export default defineLogicFunction({
  universalIdentifier: 'c6770000-0000-4000-8000-000000000301',
  name: 'set-name-letter-on-create',
  description: 'Sets the name letter when a person is created.',
  timeoutSeconds: 30,
  databaseEventTriggerSettings: {
    eventName: 'person.created',
    batchMode: true,
  },
  handler,
});
