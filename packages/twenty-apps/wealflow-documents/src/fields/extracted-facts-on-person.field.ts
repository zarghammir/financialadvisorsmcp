import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';
import {
  EXTRACTED_FACTS_ON_PERSON_FIELD_ID,
  PERSON_ON_EXTRACTED_FACT_FIELD_ID,
} from './person-on-extracted-fact.field';

export default defineField({
  universalIdentifier: EXTRACTED_FACTS_ON_PERSON_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: FieldType.RELATION,
  name: 'extractedFacts',
  label: 'Extracted facts',
  icon: 'IconListCheck',
  relationTargetObjectMetadataUniversalIdentifier:
    EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    PERSON_ON_EXTRACTED_FACT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
