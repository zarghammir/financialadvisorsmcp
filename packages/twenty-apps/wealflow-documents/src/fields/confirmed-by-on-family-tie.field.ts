import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';

export const CONFIRMED_BY_ON_FAMILY_TIE_FIELD_ID =
  'b623f007-7f3a-4c2d-8e1f-623000000507';

export const CONFIRMED_FAMILY_TIES_ON_WORKSPACE_MEMBER_FIELD_ID =
  'b623f008-7f3a-4c2d-8e1f-623000000508';

export default defineField({
  universalIdentifier: CONFIRMED_BY_ON_FAMILY_TIE_FIELD_ID,
  objectUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'confirmedBy',
  label: 'Confirmed by',
  description: 'Who confirmed the tie, as the server saw them.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier: CONFIRMED_FAMILY_TIES_ON_WORKSPACE_MEMBER_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'familyTieConfirmedById',
  },
});
