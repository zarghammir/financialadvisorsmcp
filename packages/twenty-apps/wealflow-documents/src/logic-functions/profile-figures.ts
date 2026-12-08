import { defineLogicFunction } from 'twenty-sdk/define';

import { PROFILE_FIGURES_ROUTE_ID, PROFILE_FIGURES_ROUTE_PATH } from 'src/figures/figures-ids';
import { profileFiguresRoute } from 'src/figures/twenty-profile-figures';

export default defineLogicFunction({
  universalIdentifier: PROFILE_FIGURES_ROUTE_ID,
  name: 'profile-figures',
  description:
    "Reads the key figures on a person's or a company's page from values already read: each with its year, its document and whether an advisor approved it. Held values are only counted.",
  timeoutSeconds: 30,
  handler: profileFiguresRoute,
  httpRouteTriggerSettings: {
    path: PROFILE_FIGURES_ROUTE_PATH,
    httpMethod: 'POST',
    isAuthRequired: true,
  },
});
