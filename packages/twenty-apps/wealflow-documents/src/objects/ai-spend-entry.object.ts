import { defineObject, FieldType } from 'twenty-sdk/define';

import { AI_SPEND_ENTRY_STATUS } from '../sin-gate/spend-config.ts';

// One outside AI or OCR call's charge against the monthly cap (#561, CR-1 B3). Twenty runs each
// logic function in a fresh process, so the month's spend has to live in records. Only this app
// writes them: members can read the ledger (it holds no client data) but cannot create, edit or
// delete an entry, so no one can reset or burn the budget.

export const AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER = 'b520a201-7f3a-4c2d-8e1f-520000000201';
export const AI_SPEND_ENTRY_MONTH_FIELD_ID = 'b520b201-7f3a-4c2d-8e1f-520000001201';
export const AI_SPEND_ENTRY_STATUS_FIELD_ID = 'b520b204-7f3a-4c2d-8e1f-520000001204';
export const AI_SPEND_ENTRY_RELEASED_AT_FIELD_ID = 'b520b207-7f3a-4c2d-8e1f-520000001207';

export default defineObject({
  universalIdentifier: AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
  nameSingular: 'aiSpendEntry',
  namePlural: 'aiSpendEntries',
  labelSingular: 'AI spend entry',
  labelPlural: 'AI spend entries',
  description: 'One outside AI or OCR call counted against the monthly cap. Written by the app only.',
  icon: 'IconCoin',
  isSearchable: false,
  isUICreatable: false,
  isUIEditable: false,
  disabledObjectPermissionActions: [
    'canCreateObjectRecords',
    'canUpdateObjectRecords',
    'canSoftDeleteObjectRecords',
    'canDestroyObjectRecords',
  ],
  labelIdentifierFieldMetadataUniversalIdentifier: AI_SPEND_ENTRY_MONTH_FIELD_ID,
  fields: [
    {
      universalIdentifier: AI_SPEND_ENTRY_MONTH_FIELD_ID,
      type: FieldType.TEXT,
      name: 'month',
      label: 'Month',
      description: 'YYYY-MM, from the server clock in UTC.',
      icon: 'IconCalendar',
    },
    {
      universalIdentifier: 'b520b202-7f3a-4c2d-8e1f-520000001202',
      type: FieldType.TEXT,
      name: 'destination',
      label: 'Destination',
      description: 'Where the call went, as destinations.ts names it.',
      icon: 'IconWorld',
    },
    {
      universalIdentifier: 'b520b203-7f3a-4c2d-8e1f-520000001203',
      type: FieldType.NUMBER,
      name: 'chargeUsd',
      label: 'Charge (USD)',
      description: 'The reserved charge, then the settled one.',
      icon: 'IconCurrencyDollar',
    },
    {
      universalIdentifier: AI_SPEND_ENTRY_STATUS_FIELD_ID,
      type: FieldType.SELECT,
      name: 'status',
      label: 'Status',
      description: 'Reserved and settled entries count against the month; released ones do not.',
      icon: 'IconProgress',
      defaultValue: `'${AI_SPEND_ENTRY_STATUS.RESERVED}'`,
      options: [
        {
          id: 'b520e201-7f3a-4c2d-8e1f-520000004201',
          value: AI_SPEND_ENTRY_STATUS.RESERVED,
          label: 'Reserved',
          position: 0,
          color: 'orange',
        },
        {
          id: 'b520e202-7f3a-4c2d-8e1f-520000004202',
          value: AI_SPEND_ENTRY_STATUS.SETTLED,
          label: 'Settled',
          position: 1,
          color: 'green',
        },
        {
          id: 'b520e203-7f3a-4c2d-8e1f-520000004203',
          value: AI_SPEND_ENTRY_STATUS.RELEASED,
          label: 'Released',
          position: 2,
          color: 'gray',
        },
      ],
    },
    {
      universalIdentifier: 'b520b205-7f3a-4c2d-8e1f-520000001205',
      type: FieldType.DATE_TIME,
      name: 'reservedAt',
      label: 'Reserved at',
      description: 'When the app reserved the charge, by the server clock.',
      icon: 'IconClock',
    },
    // #552: dates, never a SELECT, because an app apply resets SELECT options. Empty until the app
    // writes them; members cannot write entries at all (above).
    {
      universalIdentifier: 'b520b206-7f3a-4c2d-8e1f-520000001206',
      type: FieldType.DATE_TIME,
      name: 'sentAt',
      label: 'Sent at',
      description: 'When the call was about to go out, by the server clock. Empty: it was never sent.',
      icon: 'IconSend',
      isNullable: true,
      isUIEditable: false,
    },
    {
      universalIdentifier: AI_SPEND_ENTRY_RELEASED_AT_FIELD_ID,
      type: FieldType.DATE_TIME,
      name: 'releasedAt',
      label: 'Released at',
      description: 'When the charge was given back, by the server clock. Empty: it still counts.',
      icon: 'IconArrowBackUp',
      isNullable: true,
      isUIEditable: false,
    },
  ],
});
