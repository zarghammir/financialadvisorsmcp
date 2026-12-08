import { WaitingForBudgetError } from '../sin-gate/spend.ts';

// Mistral OCR's price a page is config. Unset means no OCR call: an estimate of 0
// would reserve nothing against the monthly cap.

export const OCR_PRICE_VARIABLE = 'MISTRAL_OCR_USD_PER_PAGE';

// The SDK's NUMBER enum is passed in so these tests run without the SDK installed.
export const buildOcrApplicationVariables = <TNumberType extends string>(numberType: TNumberType) => ({
  [OCR_PRICE_VARIABLE]: {
    universalIdentifier: 'b520d003-7f3a-4c2d-8e1f-520000000303',
    label: 'Mistral OCR price a page (USD)',
    description: 'Reserved against the monthly AI cap before each page is read. Unset, no page is read.',
    type: numberType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
  },
});

export const readOcrUsdPerPage = (environment: Record<string, string | undefined>): number => {
  const text = (environment[OCR_PRICE_VARIABLE] ?? '').trim();
  const price = Number(text);
  if (text === '' || !Number.isFinite(price) || price <= 0) {
    throw new WaitingForBudgetError(`${OCR_PRICE_VARIABLE} is not set to a price`);
  }
  return price;
};
