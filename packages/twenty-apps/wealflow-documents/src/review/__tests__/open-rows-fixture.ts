import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { choiceHold, OFF_LIST_BLANK_HOLD } from '../../extract/t1-rows.ts';
import { tableRows, tableYear } from '../check-answers-words.ts';
import { readTaxYear, rowYearTag } from '../facts-pane-model.ts';
import { paneRows } from '../line-rows.ts';
import { rowFactOf } from '../open-rows.ts';

// #1257: the number beside a document on Check answers, Upload and Find is the rows Check answers
// shows still to decide for it, from the pane's own folding. Made-up values only; the SIN row's
// value is a mask, never digits.
export const DOCUMENT = '0a0b0c0d-0e0f-4a1b-8c2d-00000000f01d';
export const QUIET = '0a0b0c0d-0e0f-4a1b-8c2d-00000000b1a2';
export const TOTAL = 't1.line_15000_total_income';
const FOREIGN = 't1.line_26600_foreign_property';
const RESIDENT = 't1.line_17700_deemed_resident';
const DIVIDENDS = 't1.line_12000_taxable_amount_of_dividends';
const EMPLOYMENT = 't1.line_10100_employment_income';
export const RRSP = 't1.line_20800_rrsp_deduction';
export const OTHER = 't1.line_13000_other_income';

export type StoredFact = {
  id: string;
  extractedDocumentId: string | null;
  fieldName: string;
  status: string;
  extractedValue: string | null;
  editedValue: string | null;
  pageNumber: number | null;
  valueYear: number | null;
  valueYearBasis: string | null;
  holdReason: string | null;
  extractionState: string | null;
  createdAt: string;
};

let next = 0;
export const stored = (fieldName: string, overrides: Partial<StoredFact> = {}): StoredFact => ({
  id: `0a0b0c0d-0e0f-4a1b-8c2d-${(next++).toString(16).padStart(12, '0')}`,
  extractedDocumentId: DOCUMENT,
  fieldName,
  status: 'PENDING',
  extractedValue: '1250.00',
  editedValue: null,
  pageNumber: 3,
  valueYear: 2025,
  valueYearBasis: 'DOCUMENT',
  holdReason: null,
  extractionState: null,
  // stored one after another, so by default the stored order is the id order
  createdAt: new Date(Date.UTC(2026, 10, 24, 12) + next * 1000).toISOString(),
  ...overrides,
});

// One return whose values fold: 12 stored PENDING values to check, 8 rows open in Check answers.
export const foldingReturn = (): StoredFact[] => [
  // a line read on three pages: one row
  stored(TOTAL, { extractedValue: '52,000.00' }),
  stored(`${TOTAL}.on_summary`, { extractedValue: '52000', pageNumber: 1 }),
  stored(`${TOTAL}.on_worksheet`, { extractedValue: '52000.00', pageNumber: 7 }),
  // the SIN: a row of its own, waiting for its own Approve
  stored('t1.sin', { extractedValue: '*** *** ***', pageNumber: 1, valueYear: null, valueYearBasis: null }),
  // #1250: a held "No", printed on the return and on the summary: one row
  stored(FOREIGN, { extractionState: 'unchecked', extractedValue: 'No', holdReason: choiceHold('No') }),
  stored(`${FOREIGN}.on_summary`, { extractionState: 'unchecked', extractedValue: 'No', holdReason: choiceHold('No'), pageNumber: 1 }),
  // #1250: the return's own line plainly blank beside a summary copy's "No": the blank is settled, the copy is the row
  stored(RESIDENT, { extractionState: 'blank', extractedValue: '', holdReason: BLANK_LINE_SENTENCE }),
  stored(`${RESIDENT}.on_summary`, { extractionState: 'unchecked', extractedValue: 'No', holdReason: choiceHold('No'), pageNumber: 1 }),
  // #1250: the return keeps its own blank row when the blank asks a check; the summary's amount folds under it
  stored(DIVIDENDS, { extractionState: 'blank', extractedValue: '', holdReason: OFF_LIST_BLANK_HOLD }),
  stored(`${DIVIDENDS}.on_summary`, { extractedValue: '310.00', pageNumber: 1 }),
  // a decided line: its undecided copy is shown as a row of its own
  stored(EMPLOYMENT, { status: 'APPROVED', extractedValue: '40,000.00' }),
  stored(`${EMPLOYMENT}.on_summary`, { extractedValue: '40000', pageNumber: 1 }),
  // one line read for two years: a row for each year in the list
  stored(RRSP, { valueYear: 2024, extractedValue: '500.00' }),
  stored(RRSP, { valueYear: 2025, extractedValue: '600.00' }),
  // a plain blank line and a decided line: no open row
  stored(OTHER, { extractionState: 'blank', extractedValue: '', holdReason: BLANK_LINE_SENTENCE }),
  stored(OTHER, { status: 'REJECTED', extractedValue: '', valueYear: 2024 }),
];

// A read document with nothing left to decide.
export const quietReturn = (): StoredFact[] => [
  stored(TOTAL, { extractedDocumentId: QUIET, status: 'APPROVED' }),
  stored(OTHER, { extractedDocumentId: QUIET, extractionState: 'blank', extractedValue: '', holdReason: BLANK_LINE_SENTENCE }),
];

// What Check answers does with a document's values: every one of them, as the pane reads them.
// #1259 review: the pane reads in its order (page, stored time, id), then draws tableRows over listed
// with its yearOf; a row is still to decide while any of its values is.
// export const paneOpenRows = (facts: readonly StoredFact[], documentId: string): number =>
//   paneRows(facts.filter((fact) => fact.extractedDocumentId === documentId).map(rowFactOf)).listed.filter((fact) => fact.status === 'PENDING').length;
export const paneOpenRows = (facts: readonly StoredFact[], documentId: string): number => {
  const read = paneOrder(facts.filter((fact) => fact.extractedDocumentId === documentId)).slice(0, 1000).map(rowFactOf);
  const readYear = readTaxYear(read);
  const yearOf = (fact: (typeof read)[number]) => tableYear(rowYearTag(fact, true, readYear));
  return tableRows(paneRows(read).listed, yearOf).filter((row) => row.facts.some((fact) => fact.status === 'PENDING')).length;
};

// pageNumber, then createdAt, then id; a missing page or time sorts last
const nullsLast = (left: number | string | null, right: number | string | null): number =>
  left === right ? 0 : left === null ? 1 : right === null ? -1 : left < right ? -1 : 1;
export const paneOrder = (facts: readonly StoredFact[]): StoredFact[] =>
  [...facts].sort((left, right) => nullsLast(left.pageNumber, right.pageNumber) || nullsLast(left.createdAt, right.createdAt) || nullsLast(left.id, right.id));

type Filter = { and?: readonly Filter[]; or?: readonly Filter[]; not?: Filter } & Record<string, unknown>;

// The server's filter rules for the shapes these reads use; a NULL never equals or passes neq.
export const matches = (record: Record<string, unknown>, filter: Filter): boolean => {
  if (filter.and) return filter.and.every((part) => matches(record, part));
  if (filter.or) return filter.or.some((part) => matches(record, part));
  if (filter.not) return !matches(record, filter.not);
  const [[field, condition]] = Object.entries(filter) as [string, Record<string, unknown>][];
  const [[operator, operand]] = Object.entries(condition);
  const value = record[field];
  if (operator === 'is') return operand === 'NULL' ? value === null || value === undefined : value !== null && value !== undefined;
  if (value === null || value === undefined) return false;
  if (operator === 'eq') return value === operand;
  if (operator === 'neq') return value !== operand;
  if (operator === 'gt') return String(value) > String(operand);
  if (operator === 'in') return (operand as unknown[]).includes(value);
  throw new Error(`no fake for ${operator}`);
};

// extractedFacts read page by page, in the asked order, as Twenty answers it.
export const factPages = (facts: readonly StoredFact[], pageSize: number, args: Record<string, unknown>) => {
  const { filter, first, after } = args as { filter: Filter; first: number; after?: string };
  // const sorted = facts.filter((fact) => matches(fact, filter)).sort((left, right) => left.id.localeCompare(right.id));
  // #1259 review: in the asked order, by id when none is asked
  const kept = facts.filter((fact) => matches(fact, filter));
  const orderBy = (args as { orderBy?: readonly Record<string, string>[] }).orderBy ?? [{ id: 'AscNullsLast' }];
  const sorted = kept.sort((left, right) => {
    for (const [field] of orderBy.flatMap((part) => Object.entries(part))) {
      const order = nullsLast(left[field as keyof StoredFact] as string | number | null, right[field as keyof StoredFact] as string | number | null);
      if (order !== 0) return order;
    }
    return 0;
  });
  const start = after === undefined ? 0 : sorted.findIndex((fact) => fact.id === after) + 1;
  const page = sorted.slice(start, start + Math.min(first, pageSize));
  const fields = Object.keys((args as { fields?: object }).fields ?? {});
  return {
    edges: page.map((fact) => ({ node: fields.length === 0 ? fact : Object.fromEntries(fields.map((key) => [key, fact[key as keyof StoredFact]])) })),
    pageInfo: { hasNextPage: start + page.length < sorted.length, endCursor: page[page.length - 1]?.id ?? null },
  };
};

