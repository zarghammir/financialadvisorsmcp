// No server imports here: the facts pane bundles this file into the browser.
type HeldCheck = { status: string; holdReason: string | null };

export const isHeld = (fact: Pick<HeldCheck, 'holdReason'>): boolean =>
  (fact.holdReason ?? '').trim() !== '';

// Approve all takes only undecided facts with no hold. A held fact is decided on its own.
export const splitReadyFacts = <TFact extends HeldCheck>(
  facts: TFact[],
): { ready: TFact[]; held: TFact[] } => {
  const pending = facts.filter((fact) => fact.status === 'PENDING');
  return {
    ready: pending.filter((fact) => !isHeld(fact)),
    held: pending.filter(isHeld),
  };
};

// #1220: Approve stores the value as read, so with none read it would be a blank nobody confirmed.
// 0 is a value. A blank the reader found and verified (extractionState 'blank') is not this rule's.
export const approvesNothing = (fact: { extractedValue: string | null; extractionState?: string | null }): boolean =>
  (fact.extractedValue ?? '').trim() === '' && fact.extractionState !== 'blank';
