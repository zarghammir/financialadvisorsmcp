import { ATTACH_SETTINGS, type AttachSetting } from '../attach-settings.ts';

// #1253: automatic filing is off for the demo, so every family's line says
// enabled: false. The engine's own tests still prove what it does when a family is switched back
// on: they run on this copy, with the four families that were on before the demo switched on again.
// TAX_FORM stays off, as it was.
export const FAMILIES_ON_BEFORE_THE_DEMO = ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS'] as const;

export const SETTINGS_SWITCHED_ON: readonly AttachSetting[] = ATTACH_SETTINGS.map((setting) =>
  (FAMILIES_ON_BEFORE_THE_DEMO as readonly string[]).includes(setting.family) ? { ...setting, enabled: true } : setting,
);

export const FAMILIES_SWITCHED_ON: readonly string[] = SETTINGS_SWITCHED_ON.filter(({ enabled }) => enabled).map(({ family }) => family);
