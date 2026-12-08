import { type IntakeLimits } from './intake-limits.ts';

export type CreatedDocument = { id: string; createdAt: string };

const compareCreation = (left: CreatedDocument, right: CreatedDocument): number =>
  Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
  left.id.localeCompare(right.id);

// The document is over the cap when, counting the same uploader's documents created in the
// window that ends at its own creation, it comes after the allowed number.
export const isOverUploadCap = (
  document: CreatedDocument,
  sameUploaderDocuments: CreatedDocument[],
  limits: IntakeLimits,
): boolean => {
  const windowStart = Date.parse(document.createdAt) - limits.filesWindowSeconds * 1000;
  const position = sameUploaderDocuments.filter(
    (other) =>
      other.id !== document.id &&
      Date.parse(other.createdAt) > windowStart &&
      compareCreation(other, document) < 0,
  ).length + 1;
  return position > limits.maxFilesPerWindow;
};
