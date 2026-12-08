import { defineView, ViewType } from 'twenty-sdk/define';

import {
  DOCUMENT_FAMILY_FIELD_ID,
  DOCUMENT_STATUS_FIELD_ID,
  EXTRACTED_DOCUMENT_NAME_FIELD_ID,
  EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  FAILURE_REASON_FIELD_ID,
  PAGE_COUNT_FIELD_ID,
} from '../objects/extracted-document.object.ts';
import { PERSON_ON_EXTRACTED_DOCUMENT_FIELD_ID } from '../fields/person-on-extracted-document.field.ts';

// Every document the advisor uploaded, with where it is in the reading (#629, PR 1). No fixed
// filter, so a failed, rejected or waiting document is never hidden: the advisor filters with
// Twenty's own bar (status, person, family). No fixed sort either: a view sort has no position,
// so Twenty may apply it before the advisor's own (seen live on wfdev, see "Documents to sort").
export default defineView({
  universalIdentifier: 'b629e001-7f3a-4c2d-8e1f-629000000301',
  name: 'Documents',
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  type: ViewType.TABLE,
  icon: 'IconFiles',
  position: 2,
  fields: [
    { universalIdentifier: 'b629e011-7f3a-4c2d-8e1f-629000000311', fieldMetadataUniversalIdentifier: EXTRACTED_DOCUMENT_NAME_FIELD_ID, position: 0, isVisible: true, size: 220 },
    { universalIdentifier: 'b629e012-7f3a-4c2d-8e1f-629000000312', fieldMetadataUniversalIdentifier: DOCUMENT_STATUS_FIELD_ID, position: 1, isVisible: true, size: 160 },
    { universalIdentifier: 'b629e013-7f3a-4c2d-8e1f-629000000313', fieldMetadataUniversalIdentifier: DOCUMENT_FAMILY_FIELD_ID, position: 2, isVisible: true, size: 160 },
    { universalIdentifier: 'b629e014-7f3a-4c2d-8e1f-629000000314', fieldMetadataUniversalIdentifier: PERSON_ON_EXTRACTED_DOCUMENT_FIELD_ID, position: 3, isVisible: true, size: 180 },
    { universalIdentifier: 'b629e015-7f3a-4c2d-8e1f-629000000315', fieldMetadataUniversalIdentifier: PAGE_COUNT_FIELD_ID, position: 4, isVisible: true, size: 100 },
    // the plain sentence the advisor reads; it can be long, so the cell is wide
    { universalIdentifier: 'b629e016-7f3a-4c2d-8e1f-629000000316', fieldMetadataUniversalIdentifier: FAILURE_REASON_FIELD_ID, position: 5, isVisible: true, size: 500 },
  ],
  filters: [],
  sorts: [],
});
