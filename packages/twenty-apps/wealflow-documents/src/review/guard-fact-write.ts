import { holdsSin } from '../sin-gate/holds-sin.ts';
import { approvesNothing } from './held-facts.ts';
import { nextReviewRound } from './review-decision.ts';
import { hasValidReviewSeal, reviewSeal } from './review-seal.ts';

export type GuardedFact = {
  status: string;
  extractedValue: string | null;
  fieldName: string | null;
  subject: string | null;
  partyIndex: number | null;
  editedValue: string | null;
  rejectReason: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  reviewRound: number | null;
  reviewSeal: string | null;
  // #1220: read only to tell a reader-verified blank ('blank') from a value nobody read.
  extractionState?: string | null;
};

// #1229: a blank state written by anyone but the reader, put back with the verdict.
type StateRestore = { extractionState?: string | null };

export type GuardVerdict =
  | { kind: 'keep' }
  | { kind: 'restore'; patch: { extractionState: string | null } }
  | {
      kind: 'restamp';
      patch: Pick<GuardedFact, 'reviewedById' | 'reviewedAt' | 'reviewSeal'> & { reviewRound: number } & StateRestore;
    }
  | {
      kind: 'clear';
      patch: { reviewedById: null; reviewedAt: null; reviewSeal: null; reviewRound: number | null; status?: 'PENDING' } & StateRestore;
    }
  | {
      kind: 'holds_sin';
      patch: StateRestore & {
        extractedValue?: null;
        editedValue: null;
        rejectReason: null;
        status: 'PENDING';
        reviewedById: null;
        reviewedAt: null;
        reviewSeal: null;
        reviewRound: number | null;
      };
    };

// reviewedBy is a relation, so an update may name it by field or by join column.
export const GUARDED_FIELD_NAMES = [
  'status',
  'editedValue',
  'rejectReason',
  'reviewedBy',
  'reviewedById',
  'reviewedAt',
  'reviewRound',
  'reviewSeal',
] as const;

// What a decision was made on: the reading, which line it is and whose. The server moves valueYear with a
// corrected tax year, and the owner guard keeps the person or company, so neither is here.
// export const DECIDED_CONTENT_FIELD_NAMES = ['extractedValue', 'fieldName', 'subject', 'partyIndex'] as const;
// #1229: the reader's extraction state too. The reader sets it only when it makes a fact, so a change is never its own.
export const DECIDED_CONTENT_FIELD_NAMES = ['extractedValue', 'fieldName', 'subject', 'partyIndex', 'extractionState'] as const;

// The app writes extractedValue only after its own SIN check; any other writer (an API key) is checked here (#708).
export const GUARD_TRIGGER_FIELD_NAMES = [...GUARDED_FIELD_NAMES, ...DECIDED_CONTENT_FIELD_NAMES] as const;

const asRound = (round: number | null): number | null => (Number.isSafeInteger(round) ? round : null);

// The highest round seen. A clear writes it back, so no write can lower the round and replay an old seal.
const highestRound = (before: GuardedFact, after: GuardedFact): number | null => {
  const rounds = [asRound(before.reviewRound), asRound(after.reviewRound)].filter((round): round is number => round !== null);
  return rounds.length === 0 ? null : Math.max(...rounds);
};

// Twenty reads an emptied text field back as '', not null.
const isSet = (value: string | null): boolean => value !== null && value !== '';

// const blankAsNull = (value: string | number | null): string | number | null => (value === '' ? null : value);
// A fact made before #1229, or the create guard's empty fact, has no extraction state at all.
const blankAsNull = (value: string | number | null | undefined): string | number | null => (value === '' || value === undefined ? null : value);

const contentChanged = (before: GuardedFact, after: GuardedFact): boolean =>
  DECIDED_CONTENT_FIELD_NAMES.some((field) => blankAsNull(before[field]) !== blankAsNull(after[field]));

const hasStamp = (fact: GuardedFact): boolean =>
  isSet(fact.reviewedById) || isSet(fact.reviewedAt) || isSet(fact.reviewSeal);

const showsSin = (words: string | null): boolean => typeof words === 'string' && holdsSin(words);

// The words are stored on the fact, where people and Twenty's AI chat read them. A SIN put there by any
// write (API, import, a member's own edit) takes both words and the decision with it, back to review (#704).
// A SIN in extractedValue takes the reading too; a clean reading stays (#708).
export const sinVerdict = (before: GuardedFact, after: GuardedFact): GuardVerdict | undefined =>
  showsSin(after.editedValue) || showsSin(after.rejectReason) || showsSin(after.extractedValue)
    ? {
        kind: 'holds_sin',
        patch: {
          ...(showsSin(after.extractedValue) ? { extractedValue: null } : {}),
          editedValue: null,
          rejectReason: null,
          status: 'PENDING',
          reviewedById: null,
          reviewedAt: null,
          reviewSeal: null,
          reviewRound: highestRound(before, after),
        },
      }
    : undefined;

const DECISIONS: readonly string[] = ['APPROVED', 'EDITED', 'REJECTED'];
export const isDecided = (fact: GuardedFact): boolean => DECISIONS.includes(fact.status);

// A decision whose stamp is cleared goes back to review: readers that trust the status alone would
// otherwise count a forged or unstamped APPROVED. A held fact keeps its hold reason, so it is held again.
export const clearVerdict = (before: GuardedFact, after: GuardedFact): GuardVerdict => ({
  kind: 'clear',
  patch: {
    reviewedById: null,
    reviewedAt: null,
    reviewSeal: null,
    reviewRound: highestRound(before, after),
    ...(isDecided(after) ? { status: 'PENDING' as const } : {}),
  },
});

// #1229: the reader marks a line blank only when it makes the fact, and never updates one, so a write that
// marks a fact blank later gets its stored state back, and a blank moved to another line or reading loses it.
// Never the other way: the guard can't tell its own write from another, and putting back a change away from
// blank would write blank again, and be put back, forever. So a member's blank → present → blank loses the blank.
export const restoreReaderState = (before: GuardedFact, after: GuardedFact, verdict: GuardVerdict): GuardVerdict => {
  const markedBlank = after.extractionState === 'blank' && before.extractionState !== 'blank';
  const movedBlank =
    after.extractionState === 'blank' &&
    before.extractionState === 'blank' &&
    DECIDED_CONTENT_FIELD_NAMES.some((field) => field !== 'extractionState' && blankAsNull(before[field]) !== blankAsNull(after[field]));
  if (!markedBlank && !movedBlank) return verdict;
  const extractionState = markedBlank ? (before.extractionState ?? null) : null;
  return verdict.kind === 'keep' ? { kind: 'restore', patch: { extractionState } } : ({ ...verdict, patch: { ...verdict.patch, extractionState } } as GuardVerdict);
};

// Who and when always come from the server. A member's write is restamped to that member and the
// server clock. A write with no member (the app's own, or an API key's) keeps its stamp only if the
// server's seal checks out and its round went up; anything else loses the stamp, and a decision that
// loses it, or never had one, goes back to pending. No key: fail closed.
// export const guardFactWrite = ({
const reviewVerdict = ({
  factId,
  workspaceMemberId,
  updatedFields,
  before,
  after,
  now,
  sealKey,
}: {
  factId: string;
  workspaceMemberId: string | null | undefined;
  updatedFields: readonly string[];
  before: GuardedFact;
  after: GuardedFact;
  now: Date;
  sealKey: string | undefined;
}): GuardVerdict => {
  const sin = sinVerdict(before, after);
  if (sin !== undefined) return sin;

  // A decision covers what it was made on: changed by any writer, member or not, it goes back to review.
  // With no decision or stamp left (the SIN clear's own write), there is nothing more to clear.
  const decisionLeft = isDecided(after) || hasStamp(after);
  if ((isDecided(before) || isDecided(after)) && decisionLeft && contentChanged(before, after)) {
    return clearVerdict(before, after);
  }

  const touched = updatedFields.some((field) =>
    (GUARDED_FIELD_NAMES as readonly string[]).includes(field),
  );
  if (!touched) return { kind: 'keep' };

  // #1220: a new Approve on a value nobody read, from any writer (a member on the record page too),
  // goes back to review: it would store a blank nobody confirmed. An APPROVED already stored stays.
  // if (after.status === 'APPROVED' && before.status !== 'APPROVED' && approvesNothing(after)) return clearVerdict(before, after);
  // #1229: a verified blank is the one stored before this write; the write that approves can't vouch for itself.
  if (after.status === 'APPROVED' && before.status !== 'APPROVED' && approvesNothing({ extractedValue: after.extractedValue, extractionState: before.extractionState })) {
    return clearVerdict(before, after);
  }

  const clear = clearVerdict(before, after);
  const roundLowered = after.reviewRound !== highestRound(before, after);

  if (sealKey === undefined) return hasStamp(after) || roundLowered || isDecided(after) ? clear : { kind: 'keep' };

  if (typeof workspaceMemberId === 'string' && workspaceMemberId !== '') {
    const stamp = {
      reviewedById: workspaceMemberId,
      reviewedAt: now.toISOString(),
      reviewRound: nextReviewRound(before.reviewRound, after.reviewRound),
    };
    return {
      kind: 'restamp',
      patch: {
        ...stamp,
        reviewSeal: reviewSeal(
          {
            factId,
            status: after.status,
            editedValue: after.editedValue,
            rejectReason: after.rejectReason,
            ...stamp,
          },
          sealKey,
        ),
      },
    };
  }

  // A decision with no stamp at all, from a write with no member, was never made by the review route.
  if (!hasStamp(after)) return roundLowered || isDecided(after) ? clear : { kind: 'keep' };

  const roundWentUp =
    Number.isSafeInteger(after.reviewRound) &&
    (after.reviewRound as number) > (Number.isSafeInteger(before.reviewRound) ? (before.reviewRound as number) : 0);
  const sealed = hasValidReviewSeal(factId, after, sealKey);

  return sealed && roundWentUp ? { kind: 'keep' } : clear;
};

export const guardFactWrite = (write: Parameters<typeof reviewVerdict>[0]): GuardVerdict =>
  restoreReaderState(write.before, write.after, reviewVerdict(write));
