import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import {
  COMPANY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  EXTRACTED_DOCUMENTS_ON_COMPANY_FIELD_ID,
} from './company-on-extracted-document.field';

export default defineField({
  universalIdentifier: EXTRACTED_DOCUMENTS_ON_COMPANY_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
  type: FieldType.RELATION,
  name: 'extractedDocuments',
  label: 'Extracted documents',
  icon: 'IconFile',
  relationTargetObjectMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    COMPANY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
