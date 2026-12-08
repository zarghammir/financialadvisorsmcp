import { defineNavigationMenuItem, NavigationMenuItemType } from 'twenty-sdk/define';

import { CHECK_QUEUE_MENU_ITEM_ID, CHECK_QUEUE_PAGE_LAYOUT_ID } from '../check-queue/check-queue-ids.ts';

export default defineNavigationMenuItem({
  universalIdentifier: CHECK_QUEUE_MENU_ITEM_ID,
  name: 'Check answers',
  icon: 'IconListCheck',
  position: 2,
  type: NavigationMenuItemType.PAGE_LAYOUT,
  pageLayoutUniversalIdentifier: CHECK_QUEUE_PAGE_LAYOUT_ID,
});
