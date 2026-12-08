import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';
import { approvedValue, normalizeStoredDate, type SourceFact } from '../person-from-documents/approved-person-values.ts';
import { normalizeBusinessNumber } from './business-number.ts';
import { type CompanyFamily, isCompanyFamily } from './company-families.ts';

type CompanyFieldNames = { NAME: string; BUSINESS_NUMBER: string; TAX_YEAR_END: string };

// Only Schedule 50 prints these, so a T2 read without it has no name or number (R150).
export const T2_COMPANY_FIELD_NAMES = {
  NAME: 't2_schedule_50.legal_name',
  BUSINESS_NUMBER: 't2_schedule_50.business_number',
  TAX_YEAR_END: 't2_schedule_50.tax_year_end',
} as const;

// #986: a statement's cover or heading names the company; a business number is printed on few.
export const STATEMENT_COMPANY_FIELD_NAMES = {
  NAME: 'financial_statements.legal_name',
  BUSINESS_NUMBER: 'financial_statements.business_number',
  TAX_YEAR_END: 'financial_statements.year_end',
} as const;

// The families whose documents belong to a company, and where each prints who the company is.
export const COMPANY_FIELD_NAMES_BY_FAMILY: Readonly<Record<CompanyFamily, CompanyFieldNames>> = Object.freeze({
  T2: T2_COMPANY_FIELD_NAMES,
  CORPORATE_FINANCIALS: STATEMENT_COMPANY_FIELD_NAMES,
});
export const COMPANY_IDENTITY_FIELD_NAMES: readonly string[] = Object.values(COMPANY_FIELD_NAMES_BY_FAMILY).flatMap(Object.values);

export type CompanySourceFact = SourceFact & { subject: string | null; partyIndex?: number | null };

type CompanyValueKey = 'name' | 'business_number' | 'tax_year_end';

export type DecidedCompany = {
  name?: string;
  businessNumber?: string;
  taxYearEnd?: string;
  unreadable: CompanyValueKey[];
  conflicting: CompanyValueKey[];
};

const readersFor = (fields: CompanyFieldNames): { key: CompanyValueKey; fieldName: string; read: (value: string) => string | undefined }[] => [
  { key: 'name', fieldName: fields.NAME, read: (value) => value },
  {
    key: 'business_number',
    fieldName: fields.BUSINESS_NUMBER,
    read: (value) => {
      const normalized = normalizeBusinessNumber(value);
      return normalized.ok && normalized.value !== null ? normalized.value : undefined;
    },
  },
  { key: 'tax_year_end', fieldName: fields.TAX_YEAR_END, read: normalizeStoredDate },
];

// Decided means approved, edited, or held and then reviewed one by one: #531's rule, shared.
// sealKey: the review seal key; without it no value counts as decided (#750). A family that is no
// company's decides nothing.
export const decidedCompany = (family: string | null, facts: readonly CompanySourceFact[], sealKey: string | undefined): DecidedCompany => {
  const decided: DecidedCompany = { unreadable: [], conflicting: [] };
  if (!isCompanyFamily(family)) return decided;
  for (const { key, fieldName, read } of readersFor(COMPANY_FIELD_NAMES_BY_FAMILY[family])) {
    const values = facts
      .filter((fact) => fact.fieldName === fieldName && fact.subject === FACT_SUBJECTS.COMPANY)
      .map((fact) => approvedValue(fact, sealKey))
      .filter((value): value is string => value !== undefined)
      .map(read);
    if (values.length === 0) continue;
    if (values.includes(undefined)) {
      decided.unreadable.push(key);
      continue;
    }
    const distinct = [...new Set(values)];
    if (distinct.length > 1) {
      decided.conflicting.push(key);
      continue;
    }
    const [value] = distinct as string[];
    if (key === 'name') decided.name = value;
    if (key === 'business_number') decided.businessNumber = value;
    if (key === 'tax_year_end') decided.taxYearEnd = value;
  }
  return decided;
};

export const decidedT2Company = (facts: readonly CompanySourceFact[], sealKey: string | undefined): DecidedCompany =>
  decidedCompany('T2', facts, sealKey);
