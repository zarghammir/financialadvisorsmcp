import { defineIndex } from 'twenty-sdk/define';

import {
  AI_SPEND_ENTRY_MONTH_FIELD_ID,
  AI_SPEND_ENTRY_RELEASED_AT_FIELD_ID,
  AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
} from '../objects/ai-spend-entry.object';

// #552 part 2 sums one month's entries that were never released
export default defineIndex({
  universalIdentifier: 'b520c204-7f3a-4c2d-8e1f-520000002204',
  objectUniversalIdentifier: AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
  fields: [
    {
      universalIdentifier: 'b520c205-7f3a-4c2d-8e1f-520000002205',
      fieldUniversalIdentifier: AI_SPEND_ENTRY_MONTH_FIELD_ID,
    },
    {
      universalIdentifier: 'b520c206-7f3a-4c2d-8e1f-520000002206',
      fieldUniversalIdentifier: AI_SPEND_ENTRY_RELEASED_AT_FIELD_ID,
    },
  ],
});
