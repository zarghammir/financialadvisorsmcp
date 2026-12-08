import { defineObject, FieldType } from 'twenty-sdk/define';
import { DOCUMENT_CATEGORY_NAME_FIELD_ID, DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER } from '../categories/document-category-ids';

// #678: a category a person's files sit under on the Files tab. Records, not select options, so a
// later app apply never resets the categories a workspace added. The ones in
// categories/category-settings.json are records too, created by their fixed id when first needed.

export default defineObject({
  universalIdentifier: DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
  nameSingular: 'documentCategory',
  namePlural: 'documentCategories',
  labelSingular: 'Document category',
  labelPlural: 'Document categories',
  description: 'A category a person’s files sit under on the Files tab.',
  icon: 'IconFolder',
  labelIdentifierFieldMetadataUniversalIdentifier: DOCUMENT_CATEGORY_NAME_FIELD_ID,
  fields: [
    {
      universalIdentifier: DOCUMENT_CATEGORY_NAME_FIELD_ID,
      type: FieldType.TEXT,
      name: 'name',
      label: 'Name',
      description: 'The category’s name, as the Files tab shows it.',
      icon: 'IconAbc',
    },
  ],
});
