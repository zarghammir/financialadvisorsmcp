import { CoreApiClient } from 'twenty-client-sdk/core';
import {
  defineLogicFunction,
  type ObjectRecordUpdateEvent,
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
    ObjectRecordUpdateEvent<PersonNameLetterRecord>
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

// A board drag writes nameLetter without changing the name. Put the card back.
export default defineLogicFunction({
  universalIdentifier: 'c6770000-0000-4000-8000-000000000303',
  name: 'set-name-letter-on-letter-change',
  description:
    'Puts the name letter back when a board drag moves a card to another letter.',
  timeoutSeconds: 30,
  databaseEventTriggerSettings: {
    eventName: 'person.updated',
    updatedFields: ['nameLetter'],
    batchMode: true,
  },
  handler,
});
