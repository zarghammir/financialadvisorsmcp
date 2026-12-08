import {
  clearVerdict,
  GUARDED_FIELD_NAMES,
  guardFactWrite,
  type GuardedFact,
  type GuardVerdict,
  isDecided,
  restoreReaderState,
  sinVerdict,
} from './guard-fact-write.ts';

// Twenty reads an emptied text field back as '', not null.
const isSet = (value: string | null): boolean => value !== null && value !== '';

const blank: GuardedFact = {
  status: '',
  extractedValue: null,
  fieldName: null,
  subject: null,
  partyIndex: null,
  editedValue: null,
  rejectReason: null,
  reviewedById: null,
  reviewedAt: null,
  reviewRound: null,
  reviewSeal: null,
};

// A fact is made by the app, unreviewed and with no stamp. A create that arrives decided, or with who, when
// or a seal, is checked: a member's goes through the same write guard as an update, against an
// empty fact, and is restamped from the server. One with no member always loses the stamp and goes back to
// pending, even with a seal that checks out: Twenty takes a client's id on create, so a sealed fact that was
// deleted for good could otherwise be made again under its old id with its old seal.
export const guardFactCreate = ({
  factId,
  workspaceMemberId,
  after,
  now,
  sealKey,
}: {
  factId: string;
  workspaceMemberId: string | null | undefined;
  after: GuardedFact;
  now: Date;
  sealKey: string | undefined;
}): GuardVerdict => {
  const stamped = isSet(after.reviewedById) || isSet(after.reviewedAt) || isSet(after.reviewSeal);
  const member = typeof workspaceMemberId === 'string' && workspaceMemberId !== '';
  // #1229: the reader makes its facts with no member, undecided and unstamped; any other create gets no blank of its own.
  const ownState = (verdict: GuardVerdict): GuardVerdict => (member || stamped || isDecided(after) ? restoreReaderState(blank, after, verdict) : verdict);
  // A fact created with a SIN in its words is cleared even with no stamp (#704).
  const sin = sinVerdict(blank, after);
  // if (sin !== undefined) return sin;
  if (sin !== undefined) return ownState(sin);
  // const stamped = isSet(after.reviewedById) || isSet(after.reviewedAt) || isSet(after.reviewSeal);
  // if (!stamped && !isDecided(after)) return { kind: 'keep' };
  if (!stamped && !isDecided(after)) return ownState({ kind: 'keep' });
  // if (typeof workspaceMemberId !== 'string' || workspaceMemberId === '') return clearVerdict(blank, after);
  if (!member) return ownState(clearVerdict(blank, after));
  // The empty fact holds what the create holds: a new fact changes no earlier decision's reading.
  // Not its extraction state: the reader makes its facts undecided, so a decided blank here is no reader's (#1229).
  const { extractedValue, fieldName, subject, partyIndex } = after;
  return guardFactWrite({
    factId,
    workspaceMemberId,
    updatedFields: GUARDED_FIELD_NAMES,
    before: { ...blank, extractedValue, fieldName, subject, partyIndex },
    after,
    now,
    sealKey,
  });
};
