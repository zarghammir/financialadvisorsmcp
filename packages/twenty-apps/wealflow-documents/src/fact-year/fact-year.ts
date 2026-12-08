// The year each value is filed under, ported from the main app's rules (README: "The year of each value").
import { normalizeDateOfBirth } from '../person-from-documents/approved-person-values.ts';
import { shownValue } from '../review/facts-pane-model.ts';
import { isSealedDecision } from '../review/review-seal.ts';
import { asValueYear, isValueYear, TAX_YEAR_FIELDS, VALUE_YEAR_BASES, YEAR_DATE_FIELDS, type ValueYearBasis } from './value-year.ts';

export { IDENTITY_FIELDS, isYearlessField, TAX_YEAR_FIELDS, VALUE_YEAR_BASES, YEAR_DATE_FIELDS, type ValueYearBasis } from './value-year.ts';

// #1228: moved to value-year.ts, so the facts pane can tell a yearless field too.
// export const YEAR_DATE_FIELDS: readonly string[] = [
//   'bank_statement.period_end',
//   'investment_statement.period_end',
//   'mortgage.statement_date',
//   'living_benefits.statement_date',
//   'insurance_summary.document_date',
//   'life_policy.statement_date',
//   't2_schedule_50.tax_year_end',
//   'financial_statements.year_end',
// ];
// Printed on a document for the year after it (main's pipeline/next_year.py and 0092).
export const NEXT_YEAR_FIELDS: readonly string[] = ['noa.rrsp_deduction_limit'];

// Where a value is printed. 'prior': a column named in words ("prior year", "exercice précédent").
// 'printed': a column under a printed year. 'unplaced': an amount over two columns or between them.
export type FactColumn = { kind: 'own' } | { kind: 'prior' } | { kind: 'printed'; year: number } | { kind: 'unplaced' };

export type YearSourceFact = {
  // A decision is checked against its seal, which covers the fact's id. A fact with none is never approved.
  id?: string;
  fieldName: string | null;
  status?: string | null;
  extractedValue: string | null;
  editedValue: string | null;
  // #530's stamp: the review route sets it on every decision; its guard restamps a member's own write and clears the stamp from a write with no member.
  reviewedAt?: string | null;
  // The rest of what the review route seals (#750).
  reviewedById?: string | null;
  rejectReason?: string | null;
  reviewRound?: number | null;
  reviewSeal?: string | null;
};

export type ExtractedFactYearInput = YearSourceFact & { column?: FactColumn };

export type FactYear = { valueYear: number | null; valueYearBasis: ValueYearBasis | null };

// 'keep': every tax year on the document was rejected, so its values keep the years they have (main 0088).
export type DocumentYear =
  | { kind: 'year'; year: number }
  | { kind: 'none'; reason: 'missing' | 'unapproved' | 'unreadable' | 'conflict' }
  | { kind: 'keep' };

const TAX_YEAR_TEXT = /^[0-9]{4}$/;

export const isDocumentYearField = (fieldName: string | null | undefined): boolean =>
  TAX_YEAR_FIELDS.includes(fieldName ?? '') || YEAR_DATE_FIELDS.includes(fieldName ?? '');

// A date is read year first only, as main's T2 rule 9: a day or month first is never guessed.
export const yearOfYearFact = (fieldName: string, text: string | null): number | null => {
  const value = (text ?? '').trim();
  if (TAX_YEAR_FIELDS.includes(fieldName)) return TAX_YEAR_TEXT.test(value) ? asValueYear(Number(value)) : null;
  if (!YEAR_DATE_FIELDS.includes(fieldName)) return null;
  const date = normalizeDateOfBirth(value);
  return date === undefined ? null : asValueYear(Number(date.slice(0, 4)));
};

// Only an approved year counts, as on main (0053, search doc_year). #530 records an advisor's edit as
// EDITED with its stamp, and an approval with it too; a decision without the stamp was never approved.
// The stamp counts only with the review route's seal: the guard that clears a forged stamp runs once
// and can fail, so the year checks the seal itself (#750). No key: no year is approved.
export const isApprovedYearFact = (fact: YearSourceFact, sealKey: string | undefined): boolean =>
  typeof fact.id === 'string' && typeof fact.status === 'string' && isSealedDecision(fact.id, { ...fact, status: fact.status }, sealKey);

const readYears = (facts: readonly YearSourceFact[], fieldNames: readonly string[]): Set<number> =>
  new Set(
    facts
      .filter((fact) => fieldNames.includes(fact.fieldName ?? ''))
      .map((fact) =>
        yearOfYearFact(
          fact.fieldName ?? '',
          shownValue({ status: fact.status ?? 'PENDING', editedValue: fact.editedValue, extractedValue: fact.extractedValue }),
        ),
      )
      .filter(isValueYear),
  );

// A tax year first; a date only when no approved tax year reads as one (main: tax_year, then period_year).
export const documentYear = (facts: readonly YearSourceFact[], sealKey: string | undefined): DocumentYear => {
  const yearFacts = facts.filter((fact) => isDocumentYearField(fact.fieldName));
  if (yearFacts.length === 0) return { kind: 'none', reason: 'missing' };
  const open = yearFacts.filter((fact) => fact.status !== 'REJECTED');
  if (open.length === 0) return { kind: 'keep' };
  const approved = open.filter((fact) => isApprovedYearFact(fact, sealKey));
  if (approved.length === 0) return { kind: 'none', reason: 'unapproved' };
  const taxYears = readYears(approved, TAX_YEAR_FIELDS);
  const years = taxYears.size > 0 ? taxYears : readYears(approved, YEAR_DATE_FIELDS);
  if (years.size === 0) return { kind: 'none', reason: 'unreadable' };
  if (years.size > 1) return { kind: 'none', reason: 'conflict' };
  return { kind: 'year', year: [...years][0] };
};

// The year a value follows from its document's year. undefined: it never moves (its own year, or no basis).
export const movedValueYear = (basis: unknown, year: number | null): number | null | undefined => {
  const offset =
    basis === VALUE_YEAR_BASES.DOCUMENT ? 0 : basis === VALUE_YEAR_BASES.NEXT_YEAR ? 1 : basis === VALUE_YEAR_BASES.PRIOR_YEAR ? -1 : undefined;
  if (offset === undefined) return undefined;
  return year === null ? null : asValueYear(year + offset);
};

const NO_YEAR: FactYear = { valueYear: null, valueYearBasis: null };

const following = (basis: ValueYearBasis, year: number | null): FactYear => ({
  valueYear: movedValueYear(basis, year) ?? null,
  valueYearBasis: basis,
});

export const valueYearFor = (fact: Pick<ExtractedFactYearInput, 'fieldName' | 'column'>, year: number | null): FactYear => {
  const column = fact.column ?? { kind: 'own' };
  const isNextYearField = NEXT_YEAR_FIELDS.includes(fact.fieldName ?? '');
  switch (column.kind) {
    case 'unplaced':
      return NO_YEAR;
    case 'printed':
      if (!isValueYear(column.year)) return NO_YEAR;
      // A listed field printed under its document's own year is still next year's (main, CR-1 N3 on #583).
      if (isNextYearField && column.year === year) return following(VALUE_YEAR_BASES.NEXT_YEAR, year);
      return { valueYear: column.year, valueYearBasis: VALUE_YEAR_BASES.OWN };
    case 'prior':
      return following(VALUE_YEAR_BASES.PRIOR_YEAR, year);
    default:
      return following(isNextYearField ? VALUE_YEAR_BASES.NEXT_YEAR : VALUE_YEAR_BASES.DOCUMENT, year);
  }
};

// The one call for the extractors (#521–#524): every fact of one document, its year and basis, in order.
export const fileFactYears = (
  facts: readonly ExtractedFactYearInput[],
  sealKey: string | undefined,
): { documentYear: DocumentYear; facts: FactYear[] } => {
  const year = documentYear(facts, sealKey);
  const yearValue = year.kind === 'year' ? year.year : null;
  return { documentYear: year, facts: facts.map((fact) => valueYearFor(fact, yearValue)) };
};
