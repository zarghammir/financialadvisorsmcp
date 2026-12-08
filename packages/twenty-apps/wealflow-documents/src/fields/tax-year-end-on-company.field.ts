import {
  defineField,
  FieldType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';

export const TAX_YEAR_END_ON_COMPANY_FIELD_ID =
  'b621d001-7f3a-4c2d-8e1f-621000000301';

// Set from the latest decided T2 only, and only ever moved forward (R152).
export default defineField({
  universalIdentifier: TAX_YEAR_END_ON_COMPANY_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
  type: FieldType.DATE,
  name: 'taxYearEnd',
  label: 'Tax year end',
  description: 'The last day of the company’s tax year, from its latest T2.',
  icon: 'IconCalendarEvent',
  isNullable: true,
});
