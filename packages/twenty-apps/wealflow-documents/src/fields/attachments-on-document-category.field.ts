import { defineField, FieldType, RelationType, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';
import {
  ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID,
  CATEGORY_ON_ATTACHMENT_FIELD_ID,
  DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
} from '../categories/document-category-ids';

export default defineField({
  universalIdentifier: ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID,
  objectUniversalIdentifier: DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
  type: FieldType.RELATION,
  // not `attachments`: Twenty gives every custom object that field for files attached to the record itself
  name: 'categorisedFiles',
  label: 'Files in this category',
  icon: 'IconFile',
  relationTargetObjectMetadataUniversalIdentifier: STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.attachment.universalIdentifier,
  relationTargetFieldMetadataUniversalIdentifier: CATEGORY_ON_ATTACHMENT_FIELD_ID,
  universalSettings: {
    relationType: RelationType.ONE_TO_MANY,
  },
});
