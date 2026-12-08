import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';

export const PERSON_ON_EXTRACTED_DOCUMENT_FIELD_ID =
  'b511f001-7f3a-4c2d-8e1f-511000000501';

export const EXTRACTED_DOCUMENTS_ON_PERSON_FIELD_ID =
  'b511f002-7f3a-4c2d-8e1f-511000000502';

export default defineField({
  universalIdentifier: PERSON_ON_EXTRACTED_DOCUMENT_FIELD_ID,
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  name: 'person',
  label: 'Person',
  icon: 'IconUser',
  relationTargetObjectMetadataUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier:
    EXTRACTED_DOCUMENTS_ON_PERSON_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'personId',
  },
});
