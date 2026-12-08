import { defineField, FieldType, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';
import { CATEGORY_FROM_LABEL_ON_ATTACHMENT_FIELD_ID } from '../categories/document-category-ids';

// Written by the app alone. A copy is filed again by its family only while its category is still
// this one, so a person's move is never undone.
export default defineField({
  universalIdentifier: CATEGORY_FROM_LABEL_ON_ATTACHMENT_FIELD_ID,
  objectUniversalIdentifier: STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.attachment.universalIdentifier,
  type: FieldType.TEXT,
  name: 'categoryFromLabel',
  label: 'Category from sorter label',
  description: 'The category the app filed this copy under from the sorter’s label. Empty when a family or a person set it.',
  icon: 'IconFolder',
  isNullable: true,
  isUIEditable: false,
});
