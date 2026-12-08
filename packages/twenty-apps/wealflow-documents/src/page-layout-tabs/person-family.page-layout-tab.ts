import { definePageLayoutTab, PageLayoutTabLayoutMode, STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import { PERSON_FAMILY_FRONT_COMPONENT_ID, PERSON_FAMILY_TAB_ID, PERSON_FAMILY_WIDGET_ID } from '../clients/clients-ids.ts';

// #626: added to Twenty's own Person page, so Home, Files and what a workspace placed by hand stay.
// Twenty's Files tab sits at 50 and its next tab at 60.
export default definePageLayoutTab({
  universalIdentifier: PERSON_FAMILY_TAB_ID,
  pageLayoutUniversalIdentifier: STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS.personRecordPage.universalIdentifier,
  title: 'Family and links',
  position: 55,
  icon: 'IconUsersGroup',
  layoutMode: PageLayoutTabLayoutMode.VERTICAL_LIST,
  widgets: [
    {
      universalIdentifier: PERSON_FAMILY_WIDGET_ID,
      title: 'Family and links',
      type: 'FRONT_COMPONENT',
      configuration: {
        configurationType: 'FRONT_COMPONENT',
        frontComponentUniversalIdentifier: PERSON_FAMILY_FRONT_COMPONENT_ID,
      },
    },
  ],
});
