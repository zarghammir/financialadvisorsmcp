import { isSinFact, REJECT_REASONS, type PaneFact } from './facts-pane-model.ts';
import { approveAllGroups, approveAllOnLines, copiesApprovedWith, readyOnLines } from './line-rows.ts';
import { approvesNothing } from './held-facts.ts';
import { MAX_FACTS_PER_REQUEST } from './review-limits.ts';

// The review route's request bodies. The screen sends only these, so a layout change can't change a call.
export type ReviewBody = Record<string, string | string[]>;

export const approveBody = (fact: PaneFact, facts: readonly PaneFact[]): ReviewBody => ({
  action: 'approve',
  factId: fact.id,
  copyIds: copiesApprovedWith(fact, facts).map((copy) => copy.id),
});

export const editBody = (fact: PaneFact, value: string): ReviewBody => ({ action: 'edit', factId: fact.id, value });

export const rejectBody = (fact: PaneFact, reason: string): ReviewBody => ({ action: 'reject', factId: fact.id, reason });

export const approveReadyBody = (documentId: string, facts: readonly PaneFact[]): ReviewBody => ({
  action: 'approveReady',
  documentId,
  factIds: readyOnLines(facts).ready.map((fact) => fact.id),
});

export const approveAllBody = (documentId: string, facts: readonly PaneFact[]): ReviewBody => ({
  action: 'approveAll',
  documentId,
  factIds: approveAllOnLines(facts, isSinFact).map((fact) => fact.id),
});

// Over the route's cap, Approve all goes in parts sent one after another. Each part names the
// whole set the advisor saw, which the route checks every time, and up to the cap of it to
// approve. A row and the copies its Approve takes stay in one part. At or under the cap it is
// the one body above, unchanged.
export const approveAllBodies = (documentId: string, facts: readonly PaneFact[]): ReviewBody[] => {
  const whole = approveAllBody(documentId, facts);
  const shownIds = whole.factIds as string[];
  if (shownIds.length <= MAX_FACTS_PER_REQUEST) return [whole];
  const parts: string[][] = [];
  for (const group of approveAllGroups(facts, isSinFact).map((members) => members.map((fact) => fact.id))) {
    const last = parts[parts.length - 1];
    if (last !== undefined && last.length + group.length <= MAX_FACTS_PER_REQUEST) last.push(...group);
    // a row with more copies than the cap is cut; the route takes a cut row's copies as their own rows
    else for (let at = 0; at < group.length; at += MAX_FACTS_PER_REQUEST) parts.push(group.slice(at, at + MAX_FACTS_PER_REQUEST));
  }
  return parts.map((partIds) => ({ ...whole, partIds }));
};

// "It isn't on the page" is the reject form's own reason, sent as it always was.
export const NOT_ON_PAGE_REASON: (typeof REJECT_REASONS)[number] = 'Not on this document';

// A value not on the page takes its same-amount copies with it, the ones Approve would take, or
// each copy is left behind as a held row of its own that Approve all would then approve.
// One sealed reject per value; a copy showing another amount is never among them.
export const notOnPageBodies = (fact: PaneFact, facts: readonly PaneFact[]): ReviewBody[] =>
  [fact, ...copiesApprovedWith(fact, facts)].map((one) => rejectBody(one, NOT_ON_PAGE_REASON));

// #1220: the two other ways to settle a row with no amount, each a reject with its own fixed reason.
export const LINE_REFERENCE_REASON = 'A line reference, not the amount';
export const BLANK_ON_PAGE_REASON = 'Blank on the page';
// One sealed reject per value, the row's same-amount copies with it, as "It isn't on the page" does.
export const resolveBodies = (fact: PaneFact, facts: readonly PaneFact[], reason: string): ReviewBody[] =>
  [fact, ...copiesApprovedWith(fact, facts)].map((one) => rejectBody(one, reason));

// On a line whose years mix an amount and none, the two resolves take only the years with none:
// an amount read is never saved as blank or as a line reference. With none empty, every open year.
export const resolveTargets = <TFact extends Pick<PaneFact, 'extractedValue' | 'extractionState'>>(open: readonly TFact[]): TFact[] =>
  open.some(approvesNothing) ? open.filter(approvesNothing) : [...open];
