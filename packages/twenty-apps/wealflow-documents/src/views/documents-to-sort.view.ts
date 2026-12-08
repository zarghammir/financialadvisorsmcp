import { defineView, ViewFilterOperand, ViewSortDirection, ViewType } from 'twenty-sdk/define';

import {
  CLASSIFIED_AT_FIELD_ID,
  DOCUMENT_FAMILY_FIELD_ID,
  EXTRACTED_DOCUMENT_NAME_FIELD_ID,
  EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  FAMILY_NOTE_FIELD_ID,
  FAMILY_REASON_FIELD_ID,
} from '../objects/extracted-document.object.ts';

// The documents the rules held for a person (#521 PR B). Picking the family in the row starts
// reading the values. A select sorts by its options' order, so UNSURE comes first. One sort only:
// a view sort has no position, so Twenty may apply a second one first (seen live on wfdev).
export default defineView({
  universalIdentifier: 'b521e001-7f3a-4c2d-8e1f-521000000301',
  name: 'Documents to sort',
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: ViewType.TABLE,
  icon: 'IconHandStop',
  position: 1,
  fields: [
    { universalIdentifier: 'b521e011-7f3a-4c2d-8e1f-521000000311', fieldMetadataUniversalIdentifier: EXTRACTED_DOCUMENT_NAME_FIELD_ID, position: 0, isVisible: true, size: 180 },
    { universalIdentifier: 'b521e013-7f3a-4c2d-8e1f-521000000313', fieldMetadataUniversalIdentifier: DOCUMENT_FAMILY_FIELD_ID, position: 1, isVisible: true, size: 160 },
    // the cell never wraps: the MIXED sentence with a two-digit page is 674px in 13px Inter (measured on wfdev)
    { universalIdentifier: 'b521e012-7f3a-4c2d-8e1f-521000000312', fieldMetadataUniversalIdentifier: FAMILY_NOTE_FIELD_ID, position: 2, isVisible: true, size: 700 },
    { universalIdentifier: 'b521e014-7f3a-4c2d-8e1f-521000000314', fieldMetadataUniversalIdentifier: CLASSIFIED_AT_FIELD_ID, position: 3, isVisible: true, size: 160 },
  ],
  filters: [
    {
      universalIdentifier: 'b521e021-7f3a-4c2d-8e1f-521000000321',
      fieldMetadataUniversalIdentifier: DOCUMENT_FAMILY_FIELD_ID,
      operand: ViewFilterOperand.IS,
      value: ['UNKNOWN'],
    },
    {
      universalIdentifier: 'b521e022-7f3a-4c2d-8e1f-521000000322',
      fieldMetadataUniversalIdentifier: FAMILY_REASON_FIELD_ID,
      operand: ViewFilterOperand.IS_NOT_EMPTY,
      value: '',
    },
  ],
  sorts: [
    { universalIdentifier: 'b521e031-7f3a-4c2d-8e1f-521000000331', fieldMetadataUniversalIdentifier: FAMILY_REASON_FIELD_ID, direction: ViewSortDirection.ASC },
  ],
});
