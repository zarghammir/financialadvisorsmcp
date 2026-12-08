import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';

export const COMPANY_ON_EXTRACTED_FACT_FIELD_ID =
  'b619f003-7f3a-4c2d-8e1f-619000000503';

export const EXTRACTED_FACTS_ON_COMPANY_FIELD_ID =
  'b619f004-7f3a-4c2d-8e1f-619000000504';

// A fact links to a person or a company, never both: src/fact-owner enforces it.
export default defineField({
  universalIdentifier: COMPANY_ON_EXTRACTED_FACT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'company',
  label: 'Company',
  description: 'The company this value belongs to. Empty when it belongs to a person.',
  icon: 'IconBuildingSkyscraper',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_FACTS_ON_COMPANY_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'companyId',
  },
});
