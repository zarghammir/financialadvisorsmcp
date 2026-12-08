import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';

export const PERSON_ON_FAMILY_TIE_FIELD_ID =
  'b623f001-7f3a-4c2d-8e1f-623000000501';

export const FAMILY_TIES_ON_PERSON_FIELD_ID =
  'b623f002-7f3a-4c2d-8e1f-623000000502';

export default defineField({
  universalIdentifier: PERSON_ON_FAMILY_TIE_FIELD_ID,
  objectUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'person',
  label: 'Person',
  description: 'The person this tie is for. The relative is this person\u2019s spouse, child, parent or other relative.',
  icon: 'IconUser',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier: FAMILY_TIES_ON_PERSON_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'familyTiePersonId',
  },
});
