import { defineNavigationMenuItem, NavigationMenuItemType } from 'twenty-sdk/define';

import { UPLOAD_MENU_ITEM_ID, UPLOAD_PAGE_LAYOUT_ID } from '../upload/upload-ids.ts';

export default defineNavigationMenuItem({
  universalIdentifier: UPLOAD_MENU_ITEM_ID,
  name: 'Upload',
  icon: 'IconUpload',
  position: 0,
  type: NavigationMenuItemType.PAGE_LAYOUT,
  pageLayoutUniversalIdentifier: UPLOAD_PAGE_LAYOUT_ID,
});
