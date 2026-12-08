import {
  defineField,
  FieldType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';

export const BUSINESS_NUMBER_ON_COMPANY_FIELD_ID =
  'b619d003-7f3a-4c2d-8e1f-619000000303';

// isUnique makes Twenty add a unique index; it needs no default value. Format: src/company/business-number.ts.
// isSearchable: the top-bar search finds a company by its business number (part of #627). An app
// field joins search only as its object's label or with this flag.
export default defineField({
  universalIdentifier: BUSINESS_NUMBER_ON_COMPANY_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
  type: FieldType.TEXT,
  name: 'businessNumber',
  label: 'Business number',
  description: 'CRA business number: 9 digits, or 9 digits with program and account (123456789RC0001).',
  icon: 'IconId',
  isNullable: true,
  isUnique: true,
  isSearchable: true,
});
