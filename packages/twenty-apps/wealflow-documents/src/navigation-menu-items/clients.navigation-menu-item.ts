import { defineNavigationMenuItem, NavigationMenuItemType } from 'twenty-sdk/define';

import { CLIENTS_PAGE_LAYOUT_ID } from '../clients/clients-ids.ts';

export default defineNavigationMenuItem({
  universalIdentifier: 'b625c001-7f3a-4c2d-8e1f-625000000201',
  name: 'Clients',
  icon: 'IconUsersGroup',
  position: 1,
  type: NavigationMenuItemType.PAGE_LAYOUT,
  pageLayoutUniversalIdentifier: CLIENTS_PAGE_LAYOUT_ID,
});
