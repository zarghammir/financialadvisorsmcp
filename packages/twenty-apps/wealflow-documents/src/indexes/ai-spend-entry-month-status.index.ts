import { defineIndex } from 'twenty-sdk/define';

import {
  AI_SPEND_ENTRY_MONTH_FIELD_ID,
  AI_SPEND_ENTRY_STATUS_FIELD_ID,
  AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
} from '../objects/ai-spend-entry.object';

// every reserve sums one month's reserved and settled entries
export default defineIndex({
  universalIdentifier: 'b520c201-7f3a-4c2d-8e1f-520000002201',
  objectUniversalIdentifier: AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
  fields: [
    {
      universalIdentifier: 'b520c202-7f3a-4c2d-8e1f-520000002202',
      fieldUniversalIdentifier: AI_SPEND_ENTRY_MONTH_FIELD_ID,
    },
    {
      universalIdentifier: 'b520c203-7f3a-4c2d-8e1f-520000002203',
      fieldUniversalIdentifier: AI_SPEND_ENTRY_STATUS_FIELD_ID,
    },
  ],
});
