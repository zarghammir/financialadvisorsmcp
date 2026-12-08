import { type PersonFact } from './client-values.ts';

// No file field: Twenty signs a link into every one it returns, the raw upload's included.
export const PERSON_FACT_SELECTION = {
  id: true,
  fieldName: true,
  extractedValue: true,
  editedValue: true,
  status: true,
  rejectReason: true,
  reviewedById: true,
  reviewedAt: true,
  reviewRound: true,
  reviewSeal: true,
  valueYear: true,
  pageNumber: true,
  boxX: true,
  boxY: true,
  boxWidth: true,
  boxHeight: true,
  extractionState: true,
  // #1049: a value whose year is not yet approved is told apart by how its year will be worked out
  valueYearBasis: true,
  // extractedDocument: { id: true, name: true },
  // #1256: whose value it is (checked again before answering) and why it was held; the document's
  // family (filed or assessed), title and tax year. Still no file field.
  personId: true,
  companyId: true,
  holdReason: true,
  extractedDocument: { id: true, name: true, title: true, year: true, documentFamily: true },
} as const;

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export const toPersonFact = (node: Record<string, unknown> | undefined): PersonFact | undefined => {
  if (typeof node?.id !== 'string' || typeof node.status !== 'string') return undefined;
  // const document = (node.extractedDocument ?? null) as { id?: unknown; name?: unknown } | null;
  const document = (node.extractedDocument ?? null) as { id?: unknown; name?: unknown; title?: unknown; year?: unknown; documentFamily?: unknown } | null;
  return {
    id: node.id,
    fieldName: typeof node.fieldName === 'string' ? node.fieldName : '',
    extractedValue: textOrNull(node.extractedValue),
    editedValue: textOrNull(node.editedValue),
    status: node.status,
    rejectReason: textOrNull(node.rejectReason),
    reviewedById: textOrNull(node.reviewedById),
    reviewedAt: textOrNull(node.reviewedAt),
    reviewRound: numberOrNull(node.reviewRound),
    reviewSeal: textOrNull(node.reviewSeal),
    valueYear: numberOrNull(node.valueYear),
    pageNumber: numberOrNull(node.pageNumber),
    boxX: numberOrNull(node.boxX),
    boxY: numberOrNull(node.boxY),
    boxWidth: numberOrNull(node.boxWidth),
    boxHeight: numberOrNull(node.boxHeight),
    documentId: textOrNull(document?.id),
    documentName: textOrNull(document?.name),
    extractionState: textOrNull(node.extractionState),
    valueYearBasis: textOrNull(node.valueYearBasis),
    // #1256
    personId: textOrNull(node.personId),
    companyId: textOrNull(node.companyId),
    holdReason: textOrNull(node.holdReason),
    documentFamily: textOrNull(document?.documentFamily),
    documentTitle: textOrNull(document?.title),
    documentYear: numberOrNull(document?.year),
  };
};
