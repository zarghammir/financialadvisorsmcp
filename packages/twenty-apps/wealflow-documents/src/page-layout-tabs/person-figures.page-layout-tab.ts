import { definePageLayoutTab, PageLayoutTabLayoutMode, STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import { PERSON_FIGURES_FRONT_COMPONENT_ID, PERSON_FIGURES_TAB_ID, PERSON_FIGURES_WIDGET_ID } from '../figures/figures-ids.ts';

// #1049: right after Home (10), ahead of Files (50) and Family and links (55).
export default definePageLayoutTab({
  universalIdentifier: PERSON_FIGURES_TAB_ID,
  pageLayoutUniversalIdentifier: STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS.personRecordPage.universalIdentifier,
  title: 'Figures',
  position: 15,
  icon: 'IconChartBar',
  layoutMode: PageLayoutTabLayoutMode.VERTICAL_LIST,
  widgets: [
    {
      universalIdentifier: PERSON_FIGURES_WIDGET_ID,
      title: 'Figures',
      type: 'FRONT_COMPONENT',
      configuration: {
        configurationType: 'FRONT_COMPONENT',
        frontComponentUniversalIdentifier: PERSON_FIGURES_FRONT_COMPONENT_ID,
      },
    },
  ],
});
