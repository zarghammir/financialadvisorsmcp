import { defineField, FieldType, RelationType } from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';
import {
  EXTRACTED_DOCUMENT_ON_EXTRACTED_FACT_FIELD_ID,
  EXTRACTED_FACTS_ON_EXTRACTED_DOCUMENT_FIELD_ID,
} from './extracted-document-on-extracted-fact.field';

export default defineField({
  universalIdentifier: EXTRACTED_FACTS_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'extractedFacts',
  label: 'Extracted facts',
  icon: 'IconListCheck',
  relationTargetObjectMetadataUniversalIdentifier:
    EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENT_ON_EXTRACTED_FACT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
