import { type ReviewableFact } from './review-decision.ts';

// What the review route reads for each fact. personId/companyId feed the two_owners refusal.
export const FACT_FIELDS = {
  id: true,
  extractedValue: true,
  editedValue: true,
  status: true,
  holdReason: true,
  reviewRound: true,
  personId: true,
  companyId: true,
  extractedDocumentId: true,
  fieldName: true,
  pageNumber: true,
  valueYear: true,
  valueYearBasis: true,
  extractionState: true,
} as const;

export type FactNode = Partial<Record<keyof typeof FACT_FIELDS, unknown>>;

export const toReviewableFact = (node: FactNode | undefined): ReviewableFact | undefined => {
  if (typeof node?.id !== 'string' || typeof node.status !== 'string') return undefined;
  const textOrNull = (value: unknown) => (typeof value === 'string' ? value : null);
  const numberOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    id: node.id,
    extractedValue: textOrNull(node.extractedValue),
    editedValue: textOrNull(node.editedValue),
    status: node.status,
    holdReason: textOrNull(node.holdReason),
    reviewRound: typeof node.reviewRound === 'number' ? node.reviewRound : null,
    personId: textOrNull(node.personId),
    companyId: textOrNull(node.companyId),
    documentId: textOrNull(node.extractedDocumentId),
    fieldName: textOrNull(node.fieldName),
    pageNumber: numberOrNull(node.pageNumber),
    valueYear: numberOrNull(node.valueYear),
    valueYearBasis: textOrNull(node.valueYearBasis),
    extractionState: textOrNull(node.extractionState),
  };
};
