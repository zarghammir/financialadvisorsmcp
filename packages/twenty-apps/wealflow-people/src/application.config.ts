import { defineApplication } from 'twenty-sdk/define';

export const APPLICATION_UNIVERSAL_IDENTIFIER =
  'c677a001-4f3a-4c2d-8e1f-677000000001';

export default defineApplication({
  universalIdentifier: APPLICATION_UNIVERSAL_IDENTIFIER,
  displayName: 'WealFlow People',
  description: 'Groups people on a board by the first letter of the last name.',
});
