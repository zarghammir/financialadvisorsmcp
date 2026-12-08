import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';
import { FAMILY_TIES_ON_PERSON_FIELD_ID, PERSON_ON_FAMILY_TIE_FIELD_ID } from './person-on-family-tie.field';

export default defineField({
  universalIdentifier: FAMILY_TIES_ON_PERSON_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: FieldType.RELATION,
  name: 'familyTies',
  label: 'Family ties',
  description: 'Ties where this person is the person.',
  icon: 'IconUsersGroup',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: PERSON_ON_FAMILY_TIE_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
