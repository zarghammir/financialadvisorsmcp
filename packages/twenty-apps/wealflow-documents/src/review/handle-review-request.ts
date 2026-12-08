import { hasTwoOwners } from '../fact-owner/fact-owner.ts';
import {
  decideReview,
  MAX_FACTS_PER_REQUEST,
  parseReviewRequest,
  type ReviewableFact,
  type ReviewPatch,
  type ReviewRequestRefusal,
} from './review-decision.ts';
import { isSinFact } from './facts-pane-model.ts';
import { approvesNothing } from './held-facts.ts';
import { approveAllOnLines, approveAllSkipped, copiesApprovedWith, readyOnLines } from './line-rows.ts';

export type ReviewDependencies = {
  // The seal proves who decided, not that their role may change facts, so that is checked first.
  callerCanUpdateFacts: () => Promise<boolean>;
  // Reads run with the caller's token, so a fact they can't see is refused like a missing one.
  loadFactAsCaller: (factId: string) => Promise<ReviewableFact | undefined>;
  // Every fact of the document, decided ones too; complete is false past five pages of them.
  listDocumentFactsAsCaller: (
    documentId: string,
  ) => Promise<{ facts: ReviewableFact[]; complete: boolean } | undefined>;
  // Writes run with the app's token: its events carry no member, and the guard checks the seal.
  writeFact: (factId: string, patch: ReviewPatch) => Promise<void>;
};

export type ReviewedFact = Omit<ReviewPatch, 'reviewSeal'> & { id: string };

export type ReviewResponse =
  // | { ok: true; decided: ReviewedFact[]; heldCount: number }
  // #1220: Approve all also says how many rows it left because nothing was read for them.
  | { ok: true; decided: ReviewedFact[]; heldCount: number; skippedCount?: number }
  | {
      ok: false;
      code:
        | ReviewRequestRefusal['code']
        | 'no_member'
        | 'not_set_up'
        | 'not_allowed'
        | 'not_found'
        | 'too_many'
        | 'stale_pane'
        | 'two_owners'
        | 'no_value'
        | 'write_failed';
    };

// Named field by field so the seal can never ride along in a response.
const shown = (id: string, patch: ReviewPatch): ReviewedFact => ({
  id,
  status: patch.status,
  editedValue: patch.editedValue,
  rejectReason: patch.rejectReason,
  reviewedById: patch.reviewedById,
  reviewedAt: patch.reviewedAt,
  reviewRound: patch.reviewRound,
});

// A GraphQL error can quote the input, seal included, so only the error's kind is logged.
const written = async (write: () => Promise<void>): Promise<boolean> => {
  try {
    await write();
    return true;
  } catch (error) {
    console.warn(`review_write_failed ${error instanceof Error ? error.name : 'unknown'}`);
    return false;
  }
};

const asLineFact = (fact: ReviewableFact) => ({ ...fact, fieldName: fact.fieldName ?? '', pageNumber: fact.pageNumber ?? null });

const sameIds = (shown: readonly string[], current: readonly string[]): boolean => {
  const shownSet = new Set(shown.map((shownId) => shownId.toLowerCase()));
  const currentSet = new Set(current.map((currentId) => currentId.toLowerCase()));
  return shownSet.size === currentSet.size && [...currentSet].every((currentId) => shownSet.has(currentId));
};

export const handleReviewRequest = async ({
  body,
  actorId,
  sealKey,
  now,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  sealKey: string | undefined;
  now: Date;
  dependencies: ReviewDependencies;
}): Promise<ReviewResponse> => {
  if (actorId === null || actorId === '') return { ok: false, code: 'no_member' };
  if (sealKey === undefined) return { ok: false, code: 'not_set_up' };

  const parsed = parseReviewRequest(body);
  if (!parsed.ok) return { ok: false, code: parsed.refusal.code };
  const { request } = parsed;
  if (!(await dependencies.callerCanUpdateFacts())) return { ok: false, code: 'not_allowed' };

  if (request.kind === 'one') {
    const fact = await dependencies.loadFactAsCaller(request.factId);
    if (fact === undefined) return { ok: false, code: 'not_found' };
    if (hasTwoOwners(fact)) return { ok: false, code: 'two_owners' };
    // #1220: Approve stores the value as read; with none read the advisor must Fix or settle it.
    if (request.action.kind === 'approve' && approvesNothing(fact)) return { ok: false, code: 'no_value' };
    const patch = decideReview({ fact, action: request.action, actorId, now, sealKey });
    if (!(await written(() => dependencies.writeFact(fact.id, patch)))) return { ok: false, code: 'write_failed' };
    const decided = [shown(fact.id, patch)];
    // #891: the row's same-amount copies are the same value shown as evidence. Each id the pane
    // sent is checked here, so a copy with a different amount is never approved with its row.
    const sent = [...new Set(request.copyIds.map((copyId) => copyId.toLowerCase()))];
    const loaded = await Promise.all(sent.map((copyId) => dependencies.loadFactAsCaller(copyId)));
    const sameDocument = loaded.filter(
      (copy): copy is ReviewableFact => copy !== undefined && (copy.documentId ?? '') !== '' && copy.documentId === fact.documentId && !hasTwoOwners(copy),
    );
    // for (const copy of copiesApprovedWith(asLineFact(fact), sameDocument.map(asLineFact))) {
    for (const copy of copiesApprovedWith(asLineFact(fact), sameDocument.map(asLineFact)).filter((one) => !approvesNothing(one))) {
      const copyPatch = decideReview({ fact: copy, action: { kind: 'approve' }, actorId, now, sealKey });
      if (!(await written(() => dependencies.writeFact(copy.id, copyPatch)))) return { ok: false, code: 'write_failed' };
      decided.push(shown(copy.id, copyPatch));
    }
    return { ok: true, decided, heldCount: 0 };
  }

  const listed = await dependencies.listDocumentFactsAsCaller(request.documentId);
  if (listed === undefined) return { ok: false, code: 'not_found' };

  if (request.kind === 'approveAll' && request.partIds !== undefined) {
    if (!listed.complete) return { ok: false, code: 'too_many' };
    const shownIds = new Set(request.shownIds.map((shownId) => shownId.toLowerCase()));
    const partIds = [...new Set(request.partIds.map((partId) => partId.toLowerCase()))];
    if (!partIds.every((partId) => shownIds.has(partId))) return { ok: false, code: 'stale_pane' };
    // The whole set is proved on every part: with the set's own approvals put back to undecided,
    // the document must give exactly the set the pane showed, so nothing unseen has joined it.
    const before = listed.facts.map((fact) => (shownIds.has(fact.id.toLowerCase()) && fact.status === 'APPROVED' ? { ...fact, status: 'PENDING' } : fact));
    if (!sameIds(request.shownIds, approveAllOnLines(before.map(asLineFact), isSinFact).map((fact) => fact.id))) return { ok: false, code: 'stale_pane' };
    const takeable = new Map(approveAllOnLines(listed.facts.map(asLineFact), isSinFact).map((fact) => [fact.id.toLowerCase(), fact]));
    const byId = new Map(listed.facts.map((fact) => [fact.id.toLowerCase(), fact]));
    // An id an earlier part already approved is skipped, never approved twice.
    const open = partIds.filter((partId) => byId.get(partId)?.status !== 'APPROVED');
    if (!open.every((partId) => takeable.has(partId))) return { ok: false, code: 'stale_pane' };
    const part = open.map((partId) => takeable.get(partId) as ReviewableFact);
    const taken = part.filter((fact) => !hasTwoOwners(fact));
    const decided: ReviewedFact[] = [];
    for (const fact of taken) {
      const patch = decideReview({ fact, action: { kind: 'approve' }, actorId, now, sealKey });
      if (!(await written(() => dependencies.writeFact(fact.id, patch)))) return { ok: false, code: 'write_failed' };
      decided.push(shown(fact.id, patch));
    }
    // return { ok: true, decided, heldCount: part.length - taken.length };
    return { ok: true, decided, heldCount: part.length - taken.length, skippedCount: approveAllSkipped(listed.facts.map(asLineFact), isSinFact).length };
  }

  if (request.kind === 'approveAll') {
    // Worked out from every value of the document, as the pane's rows are. Each one is an approve
    // sealed for this member, exactly as one press of Approve on its row.
    const shownSet = approveAllOnLines(listed.facts.map(asLineFact), isSinFact);
    const taken = shownSet.filter((fact) => !hasTwoOwners(fact));
    if (!listed.complete || taken.length > MAX_FACTS_PER_REQUEST) return { ok: false, code: 'too_many' };
    if (!sameIds(request.shownIds, shownSet.map((fact) => fact.id))) return { ok: false, code: 'stale_pane' };
    const decided: ReviewedFact[] = [];
    for (const fact of taken) {
      const patch = decideReview({ fact, action: { kind: 'approve' }, actorId, now, sealKey });
      if (!(await written(() => dependencies.writeFact(fact.id, patch)))) return { ok: false, code: 'write_failed' };
      decided.push(shown(fact.id, patch));
    }
    // return { ok: true, decided, heldCount: shownSet.length - taken.length };
    return { ok: true, decided, heldCount: shownSet.length - taken.length, skippedCount: approveAllSkipped(listed.facts.map(asLineFact), isSinFact).length };
  }
  // #891: a value the pane shows held is never taken here. The hold is worked out as the pane
  // does it, from every value of the document, so a decided value on the line counts too.
  const split = readyOnLines(listed.facts.map(asLineFact));
  const ready = split.ready.filter((fact) => !hasTwoOwners(fact));
  const heldCount = split.held.length + split.ready.length - ready.length;
  if (!listed.complete || ready.length > MAX_FACTS_PER_REQUEST) return { ok: false, code: 'too_many' };
  // The set the pane counted as ready (before the two-owner skip) must be the set the server sees now.
  if (!sameIds(request.shownIds, split.ready.map((fact) => fact.id))) return { ok: false, code: 'stale_pane' };

  const decided: ReviewedFact[] = [];
  for (const fact of ready) {
    const patch = decideReview({ fact, action: { kind: 'approve' }, actorId, now, sealKey });
    if (!(await written(() => dependencies.writeFact(fact.id, patch)))) return { ok: false, code: 'write_failed' };
    decided.push(shown(fact.id, patch));
  }
  return { ok: true, decided, heldCount };
};
