import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
} from 'twenty-sdk/define';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';

export const SOURCE_DOCUMENT_ON_FAMILY_TIE_FIELD_ID =
  'b623f005-7f3a-4c2d-8e1f-623000000505';

export const FAMILY_TIES_ON_EXTRACTED_DOCUMENT_FIELD_ID =
  'b623f006-7f3a-4c2d-8e1f-623000000506';

export default defineField({
  universalIdentifier: SOURCE_DOCUMENT_ON_FAMILY_TIE_FIELD_ID,
  objectUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'sourceDocument',
  label: 'Source document',
  description: 'The document this tie came from. Empty for a tie an advisor added by hand.',
  icon: 'IconFile',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: FAMILY_TIES_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'familyTieSourceDocumentId',
  },
});
