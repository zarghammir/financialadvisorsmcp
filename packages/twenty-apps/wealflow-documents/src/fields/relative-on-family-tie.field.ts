import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';

export const RELATIVE_ON_FAMILY_TIE_FIELD_ID =
  'b623f003-7f3a-4c2d-8e1f-623000000503';

export const FAMILY_TIES_AS_RELATIVE_ON_PERSON_FIELD_ID =
  'b623f004-7f3a-4c2d-8e1f-623000000504';

export default defineField({
  universalIdentifier: RELATIVE_ON_FAMILY_TIE_FIELD_ID,
  objectUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'relative',
  label: 'Relative',
  description: 'The other person in the tie.',
  icon: 'IconUserHeart',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier: FAMILY_TIES_AS_RELATIVE_ON_PERSON_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'familyTieRelativeId',
  },
});
