import { definePageLayout, PageLayoutTabLayoutMode, PageLayoutType, WidgetType } from 'twenty-sdk/define';

import { CHECK_QUEUE_FRONT_COMPONENT_ID, CHECK_QUEUE_PAGE_LAYOUT_ID, CHECK_QUEUE_PAGE_TAB_ID, CHECK_QUEUE_PAGE_WIDGET_ID } from '../check-queue/check-queue-ids.ts';

// Every document waiting to be checked, on one page the sidebar opens.
export default definePageLayout({
  universalIdentifier: CHECK_QUEUE_PAGE_LAYOUT_ID,
  name: 'Check answers',
  type: PageLayoutType.STANDALONE_PAGE,
  tabs: [
    {
      universalIdentifier: CHECK_QUEUE_PAGE_TAB_ID,
      title: 'Check answers',
      position: 0,
      icon: 'IconListCheck',
      layoutMode: PageLayoutTabLayoutMode.CANVAS,
      widgets: [
        {
          universalIdentifier: CHECK_QUEUE_PAGE_WIDGET_ID,
          title: 'Check answers',
          type: WidgetType.FRONT_COMPONENT,
          position: { layoutMode: PageLayoutTabLayoutMode.CANVAS },
          configuration: {
            configurationType: 'FRONT_COMPONENT',
            frontComponentUniversalIdentifier: CHECK_QUEUE_FRONT_COMPONENT_ID,
          },
        },
      ],
    },
  ],
});
