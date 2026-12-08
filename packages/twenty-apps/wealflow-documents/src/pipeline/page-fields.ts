// The page FILES fields' ids, kept out of the object file so the front components that import it
// do not change with them; app-bundles.test.ts checks each is that field's.
export const PAGE_IMAGES_FIELD_ID = 'b520b001-7f3a-4c2d-8e1f-520000000101';
export const PAGE_WORDS_FIELD_ID = 'b520b004-7f3a-4c2d-8e1f-520000000104';

// Twenty's FILES_FIELD_MAX_NUMBER_OF_VALUES (twenty-shared), which the owner raised from 60 for #826.
// The app cannot import twenty-shared, so app-bundles.test.ts keeps the two equal.
export const MAX_PAGE_FILES = 1_000;
