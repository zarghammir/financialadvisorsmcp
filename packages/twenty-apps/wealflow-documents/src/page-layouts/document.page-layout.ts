import { definePageLayout, PageLayoutTabLayoutMode, PageLayoutType, WidgetType } from 'twenty-sdk/define';

import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object.ts';
import { DOCUMENT_PAGE_LAYOUT_ID, DOCUMENT_PAGE_REVIEW_TAB_ID, DOCUMENT_PAGE_REVIEW_WIDGET_ID, FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER } from '../review/document-page-ids.ts';

// A document opens as the page and its answers, side by side. Twenty shows an app's own
// record page over its default one, so the default's pinned Fields column is not drawn.
export default definePageLayout({
  universalIdentifier: DOCUMENT_PAGE_LAYOUT_ID,
  name: 'Document',
  type: PageLayoutType.RECORD_PAGE,
  objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
  tabs: [
    // hidden on request 11-22; un-comment to bring back
    // {
    //   universalIdentifier: 'bd0cface-ab3a-4c2d-ae1f-dcfacedea004',
    //   title: 'Fields',
    //   position: 0,
    //   icon: 'IconList',
    //   layoutMode: PageLayoutTabLayoutMode.VERTICAL_LIST,
    //   widgets: [
    //     {
    //       universalIdentifier: 'bd0cface-ab3a-4c2d-ae1f-dcfacedea005',
    //       title: 'Fields',
    //       type: WidgetType.FIELDS,
    //       configuration: { configurationType: 'FIELDS' },
    //     },
    //   ],
    // },
    {
      universalIdentifier: DOCUMENT_PAGE_REVIEW_TAB_ID,
      title: 'Check answers',
      position: 10,
      icon: 'IconListCheck',
      layoutMode: PageLayoutTabLayoutMode.CANVAS,
      widgets: [
        {
          universalIdentifier: DOCUMENT_PAGE_REVIEW_WIDGET_ID,
          title: 'Check answers',
          type: WidgetType.FRONT_COMPONENT,
          position: { layoutMode: PageLayoutTabLayoutMode.CANVAS },
          configuration: {
            configurationType: 'FRONT_COMPONENT',
            frontComponentUniversalIdentifier: FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER,
          },
        },
      ],
    },
  ],
});
