import { defineObject, FieldType } from 'twenty-sdk/define';

// A family tie joins two people: `relative` is the `person`'s spouse or partner, child, parent, or
// other (#623). A tie comes from a document as a SUGGESTED one and counts in a family only once an
// advisor confirms it. An undone tie keeps its row with a reason, so the history stays; the app
// role cannot destroy one. A read T1 suggests its spouse and dependants: README, "Family ties
// from a T1".

export const FAMILY_TIE_UNIVERSAL_IDENTIFIER = 'b623a001-7f3a-4c2d-8e1f-623000000001';
export const FAMILY_TIE_NAME_FIELD_ID = 'b623b001-7f3a-4c2d-8e1f-623000000101';
export const FAMILY_TIE_KIND_FIELD_ID = 'b623b002-7f3a-4c2d-8e1f-623000000102';
export const FAMILY_TIE_STATUS_FIELD_ID = 'b623b003-7f3a-4c2d-8e1f-623000000103';
export const FAMILY_TIE_CONFIRMED_AT_FIELD_ID = 'b623b004-7f3a-4c2d-8e1f-623000000104';
export const FAMILY_TIE_UNDONE_AT_FIELD_ID = 'b623b005-7f3a-4c2d-8e1f-623000000105';
export const FAMILY_TIE_UNDONE_REASON_FIELD_ID = 'b623b006-7f3a-4c2d-8e1f-623000000106';
export const FAMILY_TIE_BIRTH_DATE_FIELD_ID = 'b1059b01-7f3a-4c2d-8e1f-105900000101';
export const FAMILY_TIE_SOURCE_FACT_IDS_FIELD_ID = 'b1059b02-7f3a-4c2d-8e1f-105900000102';

export const FamilyTieKind = {
  SPOUSE_OR_PARTNER: 'SPOUSE_OR_PARTNER',
  CHILD: 'CHILD',
  PARENT: 'PARENT',
  OTHER: 'OTHER',
} as const;

export const FamilyTieStatus = {
  SUGGESTED: 'SUGGESTED',
  CONFIRMED: 'CONFIRMED',
  UNDONE: 'UNDONE',
} as const;

export default defineObject({
  universalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  nameSingular: 'familyTie',
  namePlural: 'familyTies',
  labelSingular: 'Family tie',
  labelPlural: 'Family ties',
  description: 'A link between two people: a spouse or partner, a child, a parent, or another relative.',
  icon: 'IconUsersGroup',
  labelIdentifierFieldMetadataUniversalIdentifier: FAMILY_TIE_NAME_FIELD_ID,
  fields: [
    {
      universalIdentifier: FAMILY_TIE_NAME_FIELD_ID,
      type: FieldType.TEXT,
      name: 'name',
      label: 'Name',
      description: 'Display name for this tie.',
      icon: 'IconAbc',
    },
    {
      universalIdentifier: FAMILY_TIE_KIND_FIELD_ID,
      type: FieldType.SELECT,
      name: 'kind',
      label: 'Kind',
      description: 'What the relative is to the person.',
      icon: 'IconCategory',
      defaultValue: `'${FamilyTieKind.OTHER}'`,
      options: [
        {
          id: 'b623c001-7f3a-4c2d-8e1f-623000000201',
          value: FamilyTieKind.SPOUSE_OR_PARTNER,
          label: 'Spouse or partner',
          position: 0,
          color: 'pink',
        },
        {
          id: 'b623c002-7f3a-4c2d-8e1f-623000000202',
          value: FamilyTieKind.CHILD,
          label: 'Child',
          position: 1,
          color: 'blue',
        },
        {
          id: 'b623c003-7f3a-4c2d-8e1f-623000000203',
          value: FamilyTieKind.PARENT,
          label: 'Parent',
          position: 2,
          color: 'purple',
        },
        {
          id: 'b623c004-7f3a-4c2d-8e1f-623000000204',
          value: FamilyTieKind.OTHER,
          label: 'Other',
          position: 3,
          color: 'gray',
        },
      ],
    },
    {
      universalIdentifier: FAMILY_TIE_STATUS_FIELD_ID,
      type: FieldType.SELECT,
      name: 'status',
      label: 'Status',
      description: 'A suggestion from a document, a tie an advisor confirmed, or one that was undone.',
      icon: 'IconProgress',
      defaultValue: `'${FamilyTieStatus.SUGGESTED}'`,
      options: [
        {
          id: 'b623c011-7f3a-4c2d-8e1f-623000000211',
          value: FamilyTieStatus.SUGGESTED,
          label: 'Suggested',
          position: 0,
          color: 'orange',
        },
        {
          id: 'b623c012-7f3a-4c2d-8e1f-623000000212',
          value: FamilyTieStatus.CONFIRMED,
          label: 'Confirmed',
          position: 1,
          color: 'green',
        },
        {
          id: 'b623c013-7f3a-4c2d-8e1f-623000000213',
          value: FamilyTieStatus.UNDONE,
          label: 'Undone',
          position: 2,
          color: 'gray',
        },
      ],
    },
    {
      universalIdentifier: FAMILY_TIE_CONFIRMED_AT_FIELD_ID,
      type: FieldType.DATE_TIME,
      name: 'confirmedAt',
      label: 'Confirmed at',
      description: 'When an advisor confirmed the tie. Empty until then.',
      icon: 'IconCheck',
      isNullable: true,
    },
    {
      universalIdentifier: FAMILY_TIE_UNDONE_AT_FIELD_ID,
      type: FieldType.DATE_TIME,
      name: 'undoneAt',
      label: 'Undone at',
      description: 'When the tie was undone. Empty while it stands.',
      icon: 'IconArrowBackUp',
      isNullable: true,
    },
    {
      universalIdentifier: FAMILY_TIE_UNDONE_REASON_FIELD_ID,
      type: FieldType.TEXT,
      name: 'undoneReason',
      label: 'Undone reason',
      description: 'Why the tie was undone.',
      icon: 'IconMessage',
      isNullable: true,
    },
    {
      universalIdentifier: FAMILY_TIE_BIRTH_DATE_FIELD_ID,
      type: FieldType.DATE,
      name: 'birthDate',
      label: 'Birth date',
      description: 'The relative’s date of birth, when the document that suggested the tie prints one.',
      icon: 'IconCake',
      isNullable: true,
    },
    {
      universalIdentifier: FAMILY_TIE_SOURCE_FACT_IDS_FIELD_ID,
      type: FieldType.ARRAY,
      name: 'sourceFactIds',
      label: 'Source values',
      description: 'The ids of the read values the suggested name came from, so Not right holds when the document is read again.',
      icon: 'IconListDetails',
      isNullable: true,
    },
  ],
});
