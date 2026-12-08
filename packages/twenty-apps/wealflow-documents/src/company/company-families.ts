// No imports: the Review screen bundles this file to pick the company box over the person box.
export const COMPANY_FAMILIES = ['T2', 'CORPORATE_FINANCIALS'] as const;

export type CompanyFamily = (typeof COMPANY_FAMILIES)[number];

export const isCompanyFamily = (family: string | null | undefined): family is CompanyFamily =>
  (COMPANY_FAMILIES as readonly string[]).includes(family ?? '');
