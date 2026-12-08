import { definePageLayout, PageLayoutTabLayoutMode, PageLayoutType, WidgetType } from 'twenty-sdk/define';

import { CLIENTS_PAGE_LAYOUT_ID, CLIENTS_VIEW_FRONT_COMPONENT_ID } from '../clients/clients-ids.ts';

// #625: the Clients page is one screen, so its one tab is a canvas the screen fills.
export default definePageLayout({
  universalIdentifier: CLIENTS_PAGE_LAYOUT_ID,
  name: 'Clients',
  type: PageLayoutType.STANDALONE_PAGE,
  tabs: [
    {
      universalIdentifier: 'b625b002-7f3a-4c2d-8e1f-625000000102',
      title: 'Clients',
      position: 0,
      icon: 'IconUsersGroup',
      layoutMode: PageLayoutTabLayoutMode.CANVAS,
      widgets: [
        {
          universalIdentifier: 'bfabdacb-cfea-4cbd-aebf-abcdefabcdef',
          title: 'Clients',
          type: WidgetType.FRONT_COMPONENT,
          position: { layoutMode: PageLayoutTabLayoutMode.CANVAS },
          configuration: {
            configurationType: 'FRONT_COMPONENT',
            frontComponentUniversalIdentifier: CLIENTS_VIEW_FRONT_COMPONENT_ID,
          },
        },
      ],
    },
  ],
});
