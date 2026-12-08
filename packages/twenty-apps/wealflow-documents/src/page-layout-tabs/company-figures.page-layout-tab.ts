import { definePageLayoutTab, PageLayoutTabLayoutMode, STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import { COMPANY_FIGURES_FRONT_COMPONENT_ID, COMPANY_FIGURES_TAB_ID, COMPANY_FIGURES_WIDGET_ID } from '../figures/figures-ids.ts';

// #1049: added to Twenty's own Company page, right after Home.
export default definePageLayoutTab({
  universalIdentifier: COMPANY_FIGURES_TAB_ID,
  pageLayoutUniversalIdentifier: STANDARD_PAGE_LAYOUT_UNIVERSAL_IDENTIFIERS.companyRecordPage.universalIdentifier,
  title: 'Figures',
  position: 15,
  icon: 'IconChartBar',
  layoutMode: PageLayoutTabLayoutMode.VERTICAL_LIST,
  widgets: [
    {
      universalIdentifier: COMPANY_FIGURES_WIDGET_ID,
      title: 'Figures',
      type: 'FRONT_COMPONENT',
      configuration: {
        configurationType: 'FRONT_COMPONENT',
        frontComponentUniversalIdentifier: COMPANY_FIGURES_FRONT_COMPONENT_ID,
      },
    },
  ],
});
