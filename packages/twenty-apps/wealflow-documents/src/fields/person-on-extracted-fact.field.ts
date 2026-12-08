import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';

export const PERSON_ON_EXTRACTED_FACT_FIELD_ID =
  'b511f003-7f3a-4c2d-8e1f-511000000503';

export const EXTRACTED_FACTS_ON_PERSON_FIELD_ID =
  'b511f004-7f3a-4c2d-8e1f-511000000504';

export default defineField({
  universalIdentifier: PERSON_ON_EXTRACTED_FACT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'person',
  label: 'Person',
  icon: 'IconUser',
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_FACTS_ON_PERSON_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'personId',
  },
});
