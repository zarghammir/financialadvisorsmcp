import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';

export const COMPANY_CONFIRMED_BY_ON_EXTRACTED_DOCUMENT_FIELD_ID =
  'b621f001-7f3a-4c2d-8e1f-621000000501';

export const COMPANY_CONFIRMED_DOCUMENTS_ON_WORKSPACE_MEMBER_FIELD_ID =
  'b621f002-7f3a-4c2d-8e1f-621000000502';

export default defineField({
  universalIdentifier: COMPANY_CONFIRMED_BY_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'companyConfirmedBy',
  label: 'Company confirmed by',
  description: 'Who picked or made this document’s company, as the server saw them.',
  icon: 'IconUserCheck',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.workspaceMember.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    COMPANY_CONFIRMED_DOCUMENTS_ON_WORKSPACE_MEMBER_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'companyConfirmedById',
  },
  isUIEditable: false,
});
