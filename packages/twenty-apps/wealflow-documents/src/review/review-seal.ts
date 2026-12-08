import { createHmac, timingSafeEqual } from 'node:crypto';

export const REVIEW_SEAL_KEY_VARIABLE_NAME = 'WEALFLOW_REVIEW_SEAL_KEY';
const MIN_KEY_LENGTH = 32;

// The values a seal covers. A write that changes any of them after the server sealed it breaks the seal.
export type SealedReview = {
  factId: string;
  status: string;
  editedValue: string | null;
  rejectReason: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  reviewRound: number;
};

// An event says which member wrote, never which app or key. The app's own stamp and an API key's
// stamp both arrive with no member, so the server seals its stamps with a key only it holds.
export const readReviewSealKey = (
  environment: Record<string, string | undefined>,
): string | undefined => {
  const key = environment[REVIEW_SEAL_KEY_VARIABLE_NAME]?.trim() ?? '';
  return key.length >= MIN_KEY_LENGTH ? key : undefined;
};

// Twenty may hand a date back in another ISO spelling, so the seal covers the instant, not the text.
const instant = (value: string | null): string => {
  if (value === null) return '';
  const time = Date.parse(value);
  return Number.isNaN(time) ? `invalid:${value}` : new Date(time).toISOString();
};

export const reviewSeal = (review: SealedReview, key: string): string =>
  createHmac('sha256', key)
    .update(
      JSON.stringify([
        'wealflow-review-v1',
        review.factId,
        review.status,
        review.editedValue ?? '',
        review.rejectReason ?? '',
        review.reviewedById ?? '',
        instant(review.reviewedAt),
        review.reviewRound,
      ]),
    )
    .digest('hex');

export const verifyReviewSeal = (
  review: SealedReview,
  seal: string | null | undefined,
  key: string,
): boolean => {
  if (typeof seal !== 'string' || !/^[0-9a-f]{64}$/.test(seal)) return false;
  const expected = Buffer.from(reviewSeal(review, key), 'hex');
  return timingSafeEqual(expected, Buffer.from(seal, 'hex'));
};

// The seal fields as a reader gets them back; a missing one fails the check.
export type SealedFields = {
  status: string;
  editedValue: string | null;
  rejectReason?: string | null;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  reviewRound?: number | null;
  reviewSeal?: string | null;
};

// The one seal check: the update guard and every reader that serves a value as reviewed (#750).
export const hasValidReviewSeal = (factId: string, fact: SealedFields, key: string | undefined): boolean =>
  key !== undefined &&
  Number.isSafeInteger(fact.reviewRound) &&
  verifyReviewSeal(
    {
      factId,
      status: fact.status,
      editedValue: fact.editedValue,
      rejectReason: fact.rejectReason ?? null,
      reviewedById: fact.reviewedById ?? null,
      reviewedAt: fact.reviewedAt ?? null,
      reviewRound: fact.reviewRound as number,
    },
    fact.reviewSeal,
    key,
  );

const stamped = (value: string | null | undefined): boolean => typeof value === 'string' && value !== '';

// Approved or edited, stamped and sealed by the review route. A status or stamp written around the
// route, or left by a guard run that failed, is not a review. No key: nothing counts.
export const isSealedDecision = (factId: string, fact: SealedFields, key: string | undefined): boolean =>
  (fact.status === 'APPROVED' || fact.status === 'EDITED') &&
  stamped(fact.reviewedById) &&
  stamped(fact.reviewedAt) &&
  hasValidReviewSeal(factId, fact, key);
