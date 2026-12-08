import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';

export const REVIEWED_BY_ON_EXTRACTED_FACT_FIELD_ID =
  'b530f001-7f3a-4c2d-8e1f-530000000501';

export const REVIEWED_FACTS_ON_WORKSPACE_MEMBER_FIELD_ID =
  'b530f002-7f3a-4c2d-8e1f-530000000502';

export default defineField({
  universalIdentifier: REVIEWED_BY_ON_EXTRACTED_FACT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'reviewedBy',
  label: 'Reviewed by',
  description: 'Who made the last decision, as the server saw them.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    REVIEWED_FACTS_ON_WORKSPACE_MEMBER_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'reviewedById',
  },
  isUIEditable: false,
});
