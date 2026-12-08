import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';
import {
  REVIEWED_BY_ON_EXTRACTED_FACT_FIELD_ID,
  REVIEWED_FACTS_ON_WORKSPACE_MEMBER_FIELD_ID,
} from './reviewed-by-on-extracted-fact.field';

export default defineField({
  universalIdentifier: REVIEWED_FACTS_ON_WORKSPACE_MEMBER_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  type: FieldType.RELATION,
  name: 'reviewedExtractedFacts',
  label: 'Reviewed facts',
  description: 'Extracted facts this member decided last.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    REVIEWED_BY_ON_EXTRACTED_FACT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
  isUIEditable: false,
});
