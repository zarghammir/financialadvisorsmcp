import {
  defineField,
  FieldType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';

export const DATE_OF_BIRTH_ON_PERSON_FIELD_ID =
  'b531d001-7f3a-4c2d-8e2f-531000000301';

// #531: what the duplicate check matches on with the name. Set from a reviewed T1 by
// confirm-person, only while empty. Visible like any field: only the SIN is hidden (owner).
export default defineField({
  universalIdentifier: DATE_OF_BIRTH_ON_PERSON_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: FieldType.DATE,
  name: 'dateOfBirth',
  label: 'Date of birth',
  description: 'The person’s date of birth, from a reviewed tax return.',
  icon: 'IconCake',
  isNullable: true,
});
