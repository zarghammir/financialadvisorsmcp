import { definePageLayoutTab, PageLayoutTabLayoutMode, STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import { COMPANY_OWNERS_FRONT_COMPONENT_ID, COMPANY_OWNERS_TAB_ID, COMPANY_OWNERS_WIDGET_ID } from '../company/org-tree-ids.ts';

// #1052: added to Twenty's own Company page, between its Home (10) and Timeline (20) tabs.
export default definePageLayoutTab({
  universalIdentifier: COMPANY_OWNERS_TAB_ID,
  pageLayoutUniversalIdentifier: STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS.companyRecordPage.universalIdentifier,
  title: 'Shareholders',
  position: 15,
  icon: 'IconUsersGroup',
  layoutMode: PageLayoutTabLayoutMode.VERTICAL_LIST,
  widgets: [
    {
      universalIdentifier: COMPANY_OWNERS_WIDGET_ID,
      title: 'Shareholders',
      type: 'FRONT_COMPONENT',
      configuration: {
        configurationType: 'FRONT_COMPONENT',
        frontComponentUniversalIdentifier: COMPANY_OWNERS_FRONT_COMPONENT_ID,
      },
    },
  ],
});
