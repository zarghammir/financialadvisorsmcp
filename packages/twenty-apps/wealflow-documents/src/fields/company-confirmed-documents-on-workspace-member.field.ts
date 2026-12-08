import {
  defineField,
  FieldType,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import {
  COMPANY_CONFIRMED_BY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  COMPANY_CONFIRMED_DOCUMENTS_ON_WORKSPACE_MEMBER_FIELD_ID,
} from './company-confirmed-by-on-extracted-document.field';

export default defineField({
  universalIdentifier: COMPANY_CONFIRMED_DOCUMENTS_ON_WORKSPACE_MEMBER_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  type: FieldType.RELATION,
  name: 'companyConfirmedDocuments',
  label: 'Companies confirmed',
  description: 'Documents whose company this member picked or made.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier:
    COMPANY_CONFIRMED_BY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
  isUIEditable: false,
});
