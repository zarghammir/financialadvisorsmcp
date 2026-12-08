import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';

export const EXTRACTED_DOCUMENT_ON_EXTRACTED_FACT_FIELD_ID =
  'b511f005-7f3a-4c2d-8e1f-511000000505';

export const EXTRACTED_FACTS_ON_EXTRACTED_DOCUMENT_FIELD_ID =
  'b511f006-7f3a-4c2d-8e1f-511000000506';

export default defineField({
  universalIdentifier: EXTRACTED_DOCUMENT_ON_EXTRACTED_FACT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'extractedDocument',
  label: 'Extracted document',
  icon: 'IconFile',
  relationTargetObjectMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_FACTS_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'extractedDocumentId',
  },
});
