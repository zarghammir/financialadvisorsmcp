import { defineField, FieldType, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';
import { NAME_FROM_APP_ON_ATTACHMENT_FIELD_ID } from '../categories/document-category-ids';

// Written by the app alone. A copy is renamed by its document's title only while its name is still
// this one, so a person's rename is never undone.
export default defineField({
  universalIdentifier: NAME_FROM_APP_ON_ATTACHMENT_FIELD_ID,
  objectUniversalIdentifier: STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.attachment.universalIdentifier,
  type: FieldType.TEXT,
  name: 'nameFromApp',
  label: 'Name from the app',
  description: 'The name the app last gave this copy. A copy whose name differs was renamed by a person and keeps its name.',
  icon: 'IconFileText',
  isNullable: true,
  isUIEditable: false,
});
