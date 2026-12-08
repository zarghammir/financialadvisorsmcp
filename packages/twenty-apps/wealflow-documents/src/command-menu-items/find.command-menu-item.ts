import { CommandMenuItemAvailabilityType, defineCommandMenuItem } from 'twenty-sdk/define';

import { FIND_COMMAND_MENU_ITEM_ID, FIND_VIEW_FRONT_COMPONENT_ID } from '../find/find-ids.ts';

// #1139: Find from anywhere. The floating Find button opens this item's screen in the side panel,
// and the command menu lists it too.
export default defineCommandMenuItem({
  universalIdentifier: FIND_COMMAND_MENU_ITEM_ID,
  label: 'Find',
  isPinned: true,
  availabilityType: CommandMenuItemAvailabilityType.GLOBAL,
  frontComponentUniversalIdentifier: FIND_VIEW_FRONT_COMPONENT_ID,
});
