import {
  defineField,
  FieldType,
  RelationType,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import { FAMILY_TIES_ON_EXTRACTED_DOCUMENT_FIELD_ID, SOURCE_DOCUMENT_ON_FAMILY_TIE_FIELD_ID } from './source-document-on-family-tie.field';

export default defineField({
  universalIdentifier: FAMILY_TIES_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  objectUniversalIdentifier:
    EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'familyTies',
  label: 'Family ties',
  description: 'Ties suggested from this document.',
  icon: 'IconUsersGroup',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: SOURCE_DOCUMENT_ON_FAMILY_TIE_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
