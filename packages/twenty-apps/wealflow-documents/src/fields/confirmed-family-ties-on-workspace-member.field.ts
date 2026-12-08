import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';
import { CONFIRMED_FAMILY_TIES_ON_WORKSPACE_MEMBER_FIELD_ID, CONFIRMED_BY_ON_FAMILY_TIE_FIELD_ID } from './confirmed-by-on-family-tie.field';

export default defineField({
  universalIdentifier: CONFIRMED_FAMILY_TIES_ON_WORKSPACE_MEMBER_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  type: FieldType.RELATION,
  name: 'confirmedFamilyTies',
  label: 'Confirmed family ties',
  description: 'Family ties this member confirmed.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: CONFIRMED_BY_ON_FAMILY_TIE_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
