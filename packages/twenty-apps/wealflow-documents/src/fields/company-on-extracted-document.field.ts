import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';

export const COMPANY_ON_EXTRACTED_DOCUMENT_FIELD_ID =
  'b619f001-7f3a-4c2d-8e1f-619000000501';

export const EXTRACTED_DOCUMENTS_ON_COMPANY_FIELD_ID =
  'b619f002-7f3a-4c2d-8e1f-619000000502';

export default defineField({
  universalIdentifier: COMPANY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'company',
  label: 'Company',
  description: 'The company this document belongs to, such as the filer of a T2.',
  icon: 'IconBuildingSkyscraper',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENTS_ON_COMPANY_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'companyId',
  },
});
