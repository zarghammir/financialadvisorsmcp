import {
  defineView,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
  ViewType,
} from 'twenty-sdk/define';

import {
  NAME_LETTER_FIELD_UNIVERSAL_IDENTIFIER,
  NAME_LETTER_OPTIONS,
} from 'src/fields/name-letter.field';

const PEOPLE_BY_LAST_NAME_VIEW_UNIVERSAL_IDENTIFIER =
  'c6770000-0000-4000-8000-000000000100';

const personFields = STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.fields;

const VIEW_FIELD_UNIVERSAL_IDENTIFIERS = [
  'c6770000-0000-4000-8000-000000000101',
  'c6770000-0000-4000-8000-000000000102',
  'c6770000-0000-4000-8000-000000000103',
  'c6770000-0000-4000-8000-000000000104',
  'c6770000-0000-4000-8000-000000000105',
] as const;

const VIEW_GROUP_UNIVERSAL_IDENTIFIERS = [
  'c6770000-0000-4000-8000-000000000201',
  'c6770000-0000-4000-8000-000000000202',
  'c6770000-0000-4000-8000-000000000203',
  'c6770000-0000-4000-8000-000000000204',
  'c6770000-0000-4000-8000-000000000205',
  'c6770000-0000-4000-8000-000000000206',
  'c6770000-0000-4000-8000-000000000207',
  'c6770000-0000-4000-8000-000000000208',
  'c6770000-0000-4000-8000-000000000209',
  'c6770000-0000-4000-8000-00000000020a',
  'c6770000-0000-4000-8000-00000000020b',
  'c6770000-0000-4000-8000-00000000020c',
  'c6770000-0000-4000-8000-00000000020d',
  'c6770000-0000-4000-8000-00000000020e',
  'c6770000-0000-4000-8000-00000000020f',
  'c6770000-0000-4000-8000-000000000210',
  'c6770000-0000-4000-8000-000000000211',
  'c6770000-0000-4000-8000-000000000212',
  'c6770000-0000-4000-8000-000000000213',
  'c6770000-0000-4000-8000-000000000214',
  'c6770000-0000-4000-8000-000000000215',
  'c6770000-0000-4000-8000-000000000216',
  'c6770000-0000-4000-8000-000000000217',
  'c6770000-0000-4000-8000-000000000218',
  'c6770000-0000-4000-8000-000000000219',
  'c6770000-0000-4000-8000-00000000021a',
  'c6770000-0000-4000-8000-00000000021b',
] as const;

export default defineView({
  universalIdentifier: PEOPLE_BY_LAST_NAME_VIEW_UNIVERSAL_IDENTIFIER,
  name: 'By last name',
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: ViewType.KANBAN,
  icon: 'IconLayoutKanban',
  position: 1,
  mainGroupByFieldMetadataUniversalIdentifier:
    NAME_LETTER_FIELD_UNIVERSAL_IDENTIFIER,
  shouldHideEmptyGroups: true,
  fields: [
    {
      universalIdentifier: VIEW_FIELD_UNIVERSAL_IDENTIFIERS[0],
      fieldMetadataUniversalIdentifier: personFields.name.universalIdentifier,
      position: 0,
      isVisible: true,
      size: 200,
    },
    {
      universalIdentifier: VIEW_FIELD_UNIVERSAL_IDENTIFIERS[1],
      fieldMetadataUniversalIdentifier: personFields.emails.universalIdentifier,
      position: 1,
      isVisible: true,
      size: 180,
    },
    {
      universalIdentifier: VIEW_FIELD_UNIVERSAL_IDENTIFIERS[2],
      fieldMetadataUniversalIdentifier:
        personFields.company.universalIdentifier,
      position: 2,
      isVisible: true,
      size: 180,
    },
    {
      universalIdentifier: VIEW_FIELD_UNIVERSAL_IDENTIFIERS[3],
      fieldMetadataUniversalIdentifier:
        personFields.jobTitle.universalIdentifier,
      position: 3,
      isVisible: true,
      size: 150,
    },
    {
      universalIdentifier: VIEW_FIELD_UNIVERSAL_IDENTIFIERS[4],
      fieldMetadataUniversalIdentifier: NAME_LETTER_FIELD_UNIVERSAL_IDENTIFIER,
      position: 4,
      isVisible: false,
      size: 120,
    },
  ],
  groups: NAME_LETTER_OPTIONS.map((option, index) => ({
    universalIdentifier: VIEW_GROUP_UNIVERSAL_IDENTIFIERS[index],
    fieldValue: option.value,
    position: option.position,
    isVisible: true,
  })),
});
