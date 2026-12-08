// What the spend ledger shares with the app's manifest. No SDK or client import here: the
// object, the app config and spend.ts all read it, and its tests run without the SDK.

export const MONTHLY_CAP_VARIABLE = 'WEALFLOW_MONTHLY_AI_CAP_USD';
export const DEFAULT_MONTHLY_CAP_USD = 20;

export const AI_SPEND_ENTRY_STATUS = {
  RESERVED: 'RESERVED',
  SETTLED: 'SETTLED',
  RELEASED: 'RELEASED',
} as const;

// WORKSPACE scope: a USER-scoped value would let one person raise the cap for their own runs.
// Not secret, so the owner can read the number he set. The SDK's NUMBER enum is passed in.
export const buildSpendApplicationVariables = <TNumberType extends string>(numberType: TNumberType) => ({
  [MONTHLY_CAP_VARIABLE]: {
    universalIdentifier: 'b520d201-7f3a-4c2d-8e1f-520000003201',
    label: 'Monthly AI and OCR cap (USD)',
    description: 'Outside AI and OCR calls stop for the month once their charges reach this.',
    type: numberType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: DEFAULT_MONTHLY_CAP_USD,
  },
});

// #552 (product ruling a): an unsent reservation stops counting after this. Its run is dead by then:
// every paid function is killed at 300 s. A sent one never lapses.
export const UNSENT_LAPSE_MS = 10 * 60 * 1000;
// a run never sends on a reservation older than this, so nothing goes out on one that lapsed
export const SEND_BY_MS = 5 * 60 * 1000;
// one retry when only other runs' unsent reservations stand in the way, after a random wait
export const RETRY_WAIT_MIN_MS = 150;
export const RETRY_WAIT_MAX_MS = 600;
