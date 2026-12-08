import { type AttachAndOwnersOutcome, type AttachEngineDependencies, runAttachAndOwners } from './attach-engine.ts';

// An advisor's approve or edit on a fact the step reads runs the step again, so a held name approved
// in Check puts the file on its client. Only for a READY document on no record whose last run
// waited: a link made or taken off by hand is never touched. README, "Automatic attach".

// the fields a decision writes; the seal changes on every decision, even a second approve
export const ATTACH_REVIEW_TRIGGER_FIELD_NAMES = ['status', 'editedValue', 'reviewSeal'] as const;

export type ReviewedFact = { fieldName?: string | null; extractedDocumentId?: string | null; status?: string | null };
export type AttachOnReviewOutcome =
  | AttachAndOwnersOutcome
  | { outcome: 'nothing'; code: 'not_a_decision' | 'not_an_attach_fact' | 'not_waiting' | 'read_failed' };

const DECISIONS = new Set(['APPROVED', 'EDITED']);
const WAITING = 'waiting:';
const ROUTE = 'auto_attach_on_review';
const isBlank = (value: string | null | undefined): boolean => (value ?? '').trim() === '';

const nothing = (code: Extract<AttachOnReviewOutcome, { outcome: 'nothing' }>['code']): AttachOnReviewOutcome => {
  console.log(`${ROUTE} nothing ${code}`);
  return { outcome: 'nothing', code };
};

export const handleAttachOnReview = async (fact: ReviewedFact, dependencies: AttachEngineDependencies): Promise<AttachOnReviewOutcome> => {
  if (!DECISIONS.has(fact.status ?? '')) return nothing('not_a_decision');
  const documentId = fact.extractedDocumentId ?? '';
  const read = dependencies.entries.some((entry) => entry.enabled && entry.factRoles[fact.fieldName ?? ''] !== undefined);
  if (!read || isBlank(documentId)) return nothing('not_an_attach_fact');
  let document;
  try {
    document = await dependencies.loadDocument(documentId, ['attachOutcome']);
  } catch (error) {
    console.warn(`${ROUTE}_call_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return nothing('read_failed');
  }
  const waiting = document?.values.attachOutcome?.startsWith(WAITING) === true;
  if (document === undefined || !waiting || document.status !== 'READY' || !isBlank(document.personId) || !isBlank(document.companyId)) return nothing('not_waiting');
  return runAttachAndOwners(documentId, dependencies);
};
