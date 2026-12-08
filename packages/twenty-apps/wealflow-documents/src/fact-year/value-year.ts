// No imports: the facts pane bundles this file into the browser.

// A year is a whole number from 1900 to 2200 (main's 0053). Twenty stores every NUMBER as a
// float, so 2024.5 can be saved; it is no year.
export const isValueYear = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1900 && value <= 2200;

export const asValueYear = (value: unknown): number | null => (isValueYear(value) ? value : null);

export const NO_YEAR_WORDS = 'No year';

// A return's or slip's year comes from these fields, matched by whole name (main 0053, 0062, 0088).
export const TAX_YEAR_FIELDS: readonly string[] = ['t4.tax_year', 'tax_form.tax_year', 't1.tax_year', 'noa.tax_year'];

// A document's year comes from TAX_YEAR_FIELDS or these, matched by whole name, never a suffix (main 0053, 0062, 0088).
export const YEAR_DATE_FIELDS: readonly string[] = [
  'bank_statement.period_end',
  'investment_statement.period_end',
  'mortgage.statement_date',
  'living_benefits.statement_date',
  'insurance_summary.document_date',
  'life_policy.statement_date',
  't2_schedule_50.tax_year_end',
  'financial_statements.year_end',
];

// A printed form label read as one fixed field name (extract/form-fields.ts formFieldName).
export const FORM_FIELD_CANONICAL_NAMES: Readonly<Record<string, string>> = {
  first_name: 'first_name',
  last_name: 'last_name',
  date_of_birth: 'date_of_birth',
  tax_year: 'tax_year',
  email_address: 'email',
};

// Who a document is about: the same in every year.
// export const IDENTITY_FIELDS: readonly string[] = [
//   't1.taxpayer_name',
//   't1.first_name',
//   't1.last_name',
//   't1.date_of_birth',
//   't1.email',
//   'noa.taxpayer_name',
//   't2_schedule_50.legal_name',
//   't2_schedule_50.business_number',
//   'financial_statements.legal_name',
//   'financial_statements.business_number',
// ];
// #1228 review: every family with a tax year (t4, tax_form, t1, noa) gets the form's identity names, so a
// TAX_FORM read through formFieldName is covered too. A Schedule 50 shareholder's name and business number
// are who they are; their share and class stay a year-end figure.
const IDENTITY_NAMES = ['taxpayer_name', ...Object.values(FORM_FIELD_CANONICAL_NAMES).filter((name) => name !== 'tax_year')];
export const IDENTITY_FIELDS: readonly string[] = [
  ...TAX_YEAR_FIELDS.flatMap((field) => IDENTITY_NAMES.map((name) => `${field.split('.')[0]}.${name}`)),
  't2_schedule_50.legal_name',
  't2_schedule_50.business_number',
  't2_schedule_50.parties.raw_name',
  't2_schedule_50.parties.business_number',
  'financial_statements.legal_name',
  'financial_statements.business_number',
];

// A label the form map doesn't fix ("Date of birth (YYYY/MM/DD)") is named field_<label>_p<page>_<n>.
const PRINTED_IDENTITY_LABEL = /^[a-z0-9_]+\.field_(first_name|last_name|date_of_birth|email_address|email)(_|$)/;

// #1228: an identity value, and the year a document is read from, are filed under no year. Reads before
// #1228 stored them with basis DOCUMENT, so the name decides, never the stored basis.
// export const isYearlessField = (fieldName: string | null | undefined): boolean =>
//   IDENTITY_FIELDS.includes(fieldName ?? '') || TAX_YEAR_FIELDS.includes(fieldName ?? '') || YEAR_DATE_FIELDS.includes(fieldName ?? '');
export const isYearlessField = (fieldName: string | null | undefined): boolean => {
  const name = fieldName ?? '';
  return IDENTITY_FIELDS.includes(name) || TAX_YEAR_FIELDS.includes(name) || YEAR_DATE_FIELDS.includes(name) || PRINTED_IDENTITY_LABEL.test(name);
};

export const yearWords = (valueYear: unknown): string => (isValueYear(valueYear) ? String(valueYear) : NO_YEAR_WORDS);

// How a value's year was worked out, so a corrected tax year moves only the values that follow it.
export const VALUE_YEAR_BASES = {
  DOCUMENT: 'DOCUMENT',
  NEXT_YEAR: 'NEXT_YEAR',
  PRIOR_YEAR: 'PRIOR_YEAR',
  OWN: 'OWN',
} as const;

export type ValueYearBasis = (typeof VALUE_YEAR_BASES)[keyof typeof VALUE_YEAR_BASES];
