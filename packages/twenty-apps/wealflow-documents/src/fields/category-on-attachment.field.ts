import {
  defineField,
  FieldType,
  OnDeleteAction,
  RelationType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';
import {
  ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID,
  CATEGORY_ON_ATTACHMENT_FIELD_ID,
  DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
} from '../categories/document-category-ids';

// #678: the file's category. Empty is Uncategorised, and deleting a category moves its files there.
// Named `category`: the select `documentCategory` from #678's first version stays on workspaces it
// reached until a prune removes it.
export default defineField({
  universalIdentifier: CATEGORY_ON_ATTACHMENT_FIELD_ID,
  objectUniversalIdentifier: STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.attachment.universalIdentifier,
  type: FieldType.RELATION,
  name: 'category',
  label: 'Document category',
  description: 'The category this file sits under on the Files tab. Empty is Uncategorised.',
  icon: 'IconFolder',
  isNullable: true,
  relationTargetObjectMetadataUniversalIdentifier: DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
  relationTargetFieldMetadataUniversalIdentifier: ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID,
  universalSettings: {
    relationType: RelationType.MANY_TO_ONE,
    onDelete: OnDeleteAction.SET_NULL,
    joinColumnName: 'categoryId',
  },
});
