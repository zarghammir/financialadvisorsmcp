import { reviewSeal, type SealedFields } from '../review-seal.ts';

// Synthetic keys, 32 characters: the length readReviewSealKey asks for.
export const TEST_SEAL_KEY = 's'.repeat(32);
export const OTHER_SEAL_KEY = 'o'.repeat(32);

// What the review route writes with a decision: a round, and a seal over the decision and its stamp.
export const withReviewSeal = <T extends SealedFields & { id: string }>(fact: T, key = TEST_SEAL_KEY): T => {
  const decided = { ...fact, rejectReason: fact.rejectReason ?? null, reviewRound: fact.reviewRound ?? 1 };
  const seal = reviewSeal(
    {
      factId: decided.id,
      status: decided.status,
      editedValue: decided.editedValue,
      rejectReason: decided.rejectReason,
      reviewedById: decided.reviewedById ?? null,
      reviewedAt: decided.reviewedAt ?? null,
      reviewRound: decided.reviewRound,
    },
    key,
  );
  return { ...decided, reviewSeal: seal };
};
