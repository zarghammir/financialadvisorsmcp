// #678: the category object's and its fields' ids, kept out of the definition files so the tests
// can import them without twenty-sdk; app-bundles.test.ts checks each is that definition's.
export const DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER = 'b678a001-7f3a-4c2d-8e1f-678000000001';
export const DOCUMENT_CATEGORY_NAME_FIELD_ID = 'b678b002-7f3a-4c2d-8e1f-678000000102';
export const CATEGORY_ON_ATTACHMENT_FIELD_ID = 'b678b003-7f3a-4c2d-8e1f-678000000103';
export const ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID = 'b678b004-7f3a-4c2d-8e1f-678000000104';
// CR-1 P3-2 on #1076: the category the app filed a copy under from a sorter label, so a family read
// later can file it again; a category a person set never matches it.
export const CATEGORY_FROM_LABEL_ON_ATTACHMENT_FIELD_ID = 'b1076b03-afaa-4cad-8eaf-abbaaaaaaab3';
// The name the app last gave its copy on a client's Files tab, so a later title renames only a copy
// nobody renamed by hand.
export const NAME_FROM_APP_ON_ATTACHMENT_FIELD_ID = 'b1070b01-afaa-4cad-8eaf-abbaaaaaaab1';
