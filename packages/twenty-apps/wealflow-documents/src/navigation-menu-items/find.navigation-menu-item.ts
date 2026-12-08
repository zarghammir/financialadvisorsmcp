import { defineNavigationMenuItem, NavigationMenuItemType } from 'twenty-sdk/define';

import { FIND_PAGE_LAYOUT_ID } from '../find/find-ids.ts';

export default defineNavigationMenuItem({
  universalIdentifier: 'f1079c01-5e4c-4b2d-9e1f-a10790fabc21',
  name: 'Find',
  icon: 'IconSearch',
  position: 3,
  type: NavigationMenuItemType.PAGE_LAYOUT,
  pageLayoutUniversalIdentifier: FIND_PAGE_LAYOUT_ID,
});
