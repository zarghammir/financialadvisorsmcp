import { definePageLayout, PageLayoutTabLayoutMode, PageLayoutType, WidgetType } from 'twenty-sdk/define';

import { UPLOAD_PAGE_LAYOUT_ID, UPLOAD_PAGE_TAB_ID, UPLOAD_PAGE_WIDGET_ID, UPLOAD_WIDGET_FRONT_COMPONENT_ID } from '../upload/upload-ids.ts';

// The Upload screen on a page of its own, so the sidebar opens it without a dashboard around it.
export default definePageLayout({
  universalIdentifier: UPLOAD_PAGE_LAYOUT_ID,
  name: 'Upload',
  type: PageLayoutType.STANDALONE_PAGE,
  tabs: [
    {
      universalIdentifier: UPLOAD_PAGE_TAB_ID,
      title: 'Upload',
      position: 0,
      icon: 'IconUpload',
      layoutMode: PageLayoutTabLayoutMode.CANVAS,
      widgets: [
        {
          universalIdentifier: UPLOAD_PAGE_WIDGET_ID,
          title: 'Upload',
          type: WidgetType.FRONT_COMPONENT,
          position: { layoutMode: PageLayoutTabLayoutMode.CANVAS },
          configuration: {
            configurationType: 'FRONT_COMPONENT',
            frontComponentUniversalIdentifier: UPLOAD_WIDGET_FRONT_COMPONENT_ID,
          },
        },
      ],
    },
  ],
});
