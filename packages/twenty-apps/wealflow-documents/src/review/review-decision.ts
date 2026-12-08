import { holdsSin } from '../sin-gate/holds-sin.ts';
import { MAX_FACTS_PER_REQUEST, MAX_SHOWN_IDS } from './review-limits.ts';
import { reviewSeal } from './review-seal.ts';

export const MAX_REVIEW_TEXT_LENGTH = 500;
// export const MAX_FACTS_PER_REQUEST = 200;
export { MAX_FACTS_PER_REQUEST } from './review-limits.ts';
// A pane showing more than this is refused as too_many by the route; the ids are only bounded here.
// const MAX_SHOWN_IDS = 1000;
export const MAX_COPY_IDS = 20;

export type ReviewAction =
  | { kind: 'approve' }
  | { kind: 'reject'; reason: string }
  | { kind: 'edit'; value: string };

export type ReviewRequest =
  // copyIds: the same-amount copies the pane folded under the row (#891); the route checks each.
  | { kind: 'one'; factId: string; action: ReviewAction; copyIds: string[] }
  // shownIds: the ready values the pane was showing, so a value written since is never approved unseen.
  | { kind: 'approveReady'; documentId: string; shownIds: string[] }
  // owner 11-23: every undecided row the pane listed, held ones too; the route checks the set again
  | { kind: 'approveAll'; documentId: string; shownIds: string[]; partIds?: string[] };

export type ReviewRequestRefusal = {
  code:
    | 'not_json'
    | 'unknown_action'
    | 'missing_fact'
    | 'missing_document'
    | 'missing_facts'
    | 'reason_required'
    | 'value_required'
    | 'too_long'
    | 'holds_sin';
};

export type ReviewableFact = {
  id: string;
  extractedValue: string | null;
  editedValue: string | null;
  status: string;
  holdReason: string | null;
  reviewRound: number | null;
  personId?: string | null;
  companyId?: string | null;
  // #891: what the route needs to group a line's copies the way the pane does
  documentId?: string | null;
  fieldName?: string | null;
  pageNumber?: number | null;
  valueYear?: number | null;
  valueYearBasis?: string | null;
  // #926: 'blank' marks a line found blank on the form, which is never a value to decide
  extractionState?: string | null;
};

// Everything the server writes on a decision. reviewedById and reviewedAt never come from the request.
export type ReviewPatch = {
  status: 'APPROVED' | 'REJECTED' | 'EDITED';
  editedValue: string | null;
  rejectReason: string | null;
  reviewedById: string;
  reviewedAt: string;
  reviewRound: number;
  reviewSeal: string;
};

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// Only action, factId, factIds, partIds, copyIds, documentId, reason and value are read. Any other key, such as a
// reviewedBy or reviewedAt the widget (or anyone) sends, is ignored.
export const parseReviewRequest = (
  body: unknown,
): { ok: true; request: ReviewRequest } | { ok: false; refusal: ReviewRequestRefusal } => {
  let parsed: unknown = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return { ok: false, refusal: { code: 'not_json' } };
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, refusal: { code: 'not_json' } };
  }
  const input = parsed as Record<string, unknown>;
  const action = input.action;

  if (action === 'approveReady' || action === 'approveAll') {
    const documentId = text(input.documentId);
    if (!UUID.test(documentId)) return { ok: false, refusal: { code: 'missing_document' } };
    const shownIds = input.factIds;
    if (
      !Array.isArray(shownIds) ||
      shownIds.length > MAX_SHOWN_IDS ||
      !shownIds.every((shownId) => typeof shownId === 'string' && UUID.test(shownId))
    ) {
      return { ok: false, refusal: { code: 'missing_facts' } };
    }
    // A set over the cap comes in parts: shownIds is the whole set each time, partIds this part.
    const partIds = action === 'approveAll' ? input.partIds : undefined;
    if (partIds === undefined) return { ok: true, request: { kind: action, documentId, shownIds: shownIds as string[] } };
    if (
      !Array.isArray(partIds) ||
      partIds.length === 0 ||
      partIds.length > MAX_FACTS_PER_REQUEST ||
      !partIds.every((partId) => typeof partId === 'string' && UUID.test(partId))
    ) {
      return { ok: false, refusal: { code: 'missing_facts' } };
    }
    return { ok: true, request: { kind: action, documentId, shownIds: shownIds as string[], partIds: partIds as string[] } };
  }

  if (action !== 'approve' && action !== 'reject' && action !== 'edit') {
    return { ok: false, refusal: { code: 'unknown_action' } };
  }
  const factId = text(input.factId);
  if (!UUID.test(factId)) return { ok: false, refusal: { code: 'missing_fact' } };

  if (action === 'approve') {
    const copyIds = input.copyIds ?? [];
    if (!Array.isArray(copyIds) || copyIds.length > MAX_COPY_IDS || !copyIds.every((copyId) => typeof copyId === 'string' && UUID.test(copyId))) {
      return { ok: false, refusal: { code: 'missing_facts' } };
    }
    return { ok: true, request: { kind: 'one', factId, action: { kind: 'approve' }, copyIds: copyIds as string[] } };
  }

  const words = text(action === 'reject' ? input.reason : input.value);
  if (words === '') {
    return { ok: false, refusal: { code: action === 'reject' ? 'reason_required' : 'value_required' } };
  }
  if (words.length > MAX_REVIEW_TEXT_LENGTH) return { ok: false, refusal: { code: 'too_long' } };
  // The words are stored on the fact, where people and Twenty's AI chat read them.
  if (holdsSin(words)) return { ok: false, refusal: { code: 'holds_sin' } };
  return {
    ok: true,
    request: {
      kind: 'one',
      factId,
      action: action === 'reject' ? { kind: 'reject', reason: words } : { kind: 'edit', value: words },
      copyIds: [],
    },
  };
};

// Approve sets the status only: the advisor's earlier edit stays on record, and nothing is copied
// to the Person (that's #531). Edit = approved with the advisor's value; the read value is kept.
// An edit that matches what was read is an approval.
export const decideReview = ({
  fact,
  action,
  actorId,
  now,
  sealKey,
}: {
  fact: ReviewableFact;
  action: ReviewAction;
  actorId: string;
  now: Date;
  sealKey: string;
}): ReviewPatch => {
  const unchangedEdit =
    action.kind === 'edit' && action.value === (fact.extractedValue ?? '').trim();

  const outcome: Pick<ReviewPatch, 'status' | 'editedValue' | 'rejectReason'> =
    action.kind === 'reject'
      ? { status: 'REJECTED', editedValue: fact.editedValue, rejectReason: action.reason }
      : action.kind === 'edit' && !unchangedEdit
        ? { status: 'EDITED', editedValue: action.value, rejectReason: null }
        : { status: 'APPROVED', editedValue: fact.editedValue, rejectReason: null };

  const decided: Omit<ReviewPatch, 'reviewSeal'> = {
    ...outcome,
    reviewedById: actorId,
    reviewedAt: now.toISOString(),
    reviewRound: nextReviewRound(fact.reviewRound),
  };

  return { ...decided, reviewSeal: reviewSeal({ factId: fact.id, ...decided }, sealKey) };
};

// The round only goes up, and the seal covers it, so an old seal written back is refused.
export const nextReviewRound = (...rounds: (number | null | undefined)[]): number =>
  Math.max(0, ...rounds.map((round) => (Number.isSafeInteger(round) ? (round as number) : 0))) + 1;

export { isHeld, splitReadyFacts } from './held-facts.ts';
