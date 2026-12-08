import { definePageLayout, PageLayoutTabLayoutMode, PageLayoutType, WidgetType } from 'twenty-sdk/define';

import { FIND_PAGE_LAYOUT_ID, FIND_VIEW_FRONT_COMPONENT_ID } from '../find/find-ids.ts';

// #1079: the Find page is one screen, so its one tab is a canvas the screen fills, as on Clients.
export default definePageLayout({
  universalIdentifier: FIND_PAGE_LAYOUT_ID,
  name: 'Find',
  type: PageLayoutType.STANDALONE_PAGE,
  tabs: [
    {
      universalIdentifier: 'f1079b02-5e4c-4b2d-9e1f-a10790fabc12',
      title: 'Find',
      position: 0,
      icon: 'IconSearch',
      layoutMode: PageLayoutTabLayoutMode.CANVAS,
      widgets: [
        {
          universalIdentifier: 'f1079b03-5e4c-4b2d-9e1f-a10790fabc13',
          title: 'Find',
          type: WidgetType.FRONT_COMPONENT,
          position: { layoutMode: PageLayoutTabLayoutMode.CANVAS },
          configuration: {
            configurationType: 'FRONT_COMPONENT',
            frontComponentUniversalIdentifier: FIND_VIEW_FRONT_COMPONENT_ID,
          },
        },
      ],
    },
  ],
});
