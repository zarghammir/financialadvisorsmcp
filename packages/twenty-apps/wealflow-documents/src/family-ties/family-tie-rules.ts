// No server imports here: a screen or a logic function may bundle this file. These are the rules of
// #623 for a family tie: what confirming and undoing change, and which ties make a family. They
// read and return plain values, so the caller does the writing.

export type FamilyTieStatus = 'SUGGESTED' | 'CONFIRMED' | 'UNDONE';

export type TieRecord = {
  id: string;
  status: FamilyTieStatus;
  kind: string;
  personId?: string | null;
  relativeId?: string | null;
  confirmedAt?: string | null;
};

export type ConfirmRefusal =
  | 'already_confirmed'
  | 'undone'
  | 'person_missing'
  | 'relative_missing'
  | 'same_person'
  | 'no_member';

export type UndoRefusal = 'already_undone' | 'reason_missing';

export type ConfirmResult =
  | { ok: true; update: { status: 'CONFIRMED'; confirmedAt: string; confirmedById: string } }
  | { ok: false; code: ConfirmRefusal };

export type UndoResult =
  | { ok: true; update: { status: 'UNDONE'; undoneAt: string; undoneReason: string } }
  | { ok: false; code: UndoRefusal };

// Twenty reads an emptied relation back as '' or null.
const idOf = (value: string | null | undefined): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

export const confirmTie = (tie: TieRecord, who: { memberId: string; now: string }): ConfirmResult => {
  if (tie.status === 'CONFIRMED') return { ok: false, code: 'already_confirmed' };
  // an undone tie keeps its row as history; a new suggestion is how it comes back
  if (tie.status === 'UNDONE') return { ok: false, code: 'undone' };
  const personId = idOf(tie.personId);
  const relativeId = idOf(tie.relativeId);
  if (personId === null) return { ok: false, code: 'person_missing' };
  if (relativeId === null) return { ok: false, code: 'relative_missing' };
  if (personId === relativeId) return { ok: false, code: 'same_person' };
  const memberId = idOf(who.memberId?.trim());
  if (memberId === null) return { ok: false, code: 'no_member' };
  return { ok: true, update: { status: 'CONFIRMED', confirmedAt: who.now, confirmedById: memberId } };
};

// Undo keeps confirmedAt and confirmedBy: they say the tie once stood.
export const undoTie = (tie: TieRecord, input: { reason?: string | null; now: string }): UndoResult => {
  if (tie.status === 'UNDONE') return { ok: false, code: 'already_undone' };
  const reason = input.reason?.trim() ?? '';
  if (reason === '') return { ok: false, code: 'reason_missing' };
  return { ok: true, update: { status: 'UNDONE', undoneAt: input.now, undoneReason: reason } };
};

export type Family = { memberIds: string[]; leadId: string };

// A family is the people joined by confirmed ties. The lead is the person of the earliest
// confirmed tie, the lowest tie id on a tie of times. That is a choice made here, not yet the
// the team’s; the Clients cards (#625) will want to change it if the lead should be picked by hand.
export const familiesFrom = (ties: readonly TieRecord[]): Family[] => {
  const usable = ties
    .filter((candidate) => candidate.status === 'CONFIRMED')
    .map((candidate) => ({
      id: candidate.id,
      personId: idOf(candidate.personId),
      relativeId: idOf(candidate.relativeId),
      confirmedAt: candidate.confirmedAt ?? '',
    }))
    .filter(
      (candidate): candidate is typeof candidate & { personId: string; relativeId: string } =>
        candidate.personId !== null && candidate.relativeId !== null && candidate.personId !== candidate.relativeId,
    )
    .sort((a, b) => (a.confirmedAt < b.confirmedAt ? -1 : a.confirmedAt > b.confirmedAt ? 1 : a.id < b.id ? -1 : 1));

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root) as string;
    parent.set(id, root);
    return root;
  };
  for (const candidate of usable) {
    for (const id of [candidate.personId, candidate.relativeId]) if (!parent.has(id)) parent.set(id, id);
    parent.set(find(candidate.personId), find(candidate.relativeId));
  }

  const byRoot = new Map<string, { members: Set<string>; leadId: string }>();
  for (const candidate of usable) {
    const root = find(candidate.personId);
    const group = byRoot.get(root) ?? { members: new Set<string>(), leadId: candidate.personId };
    group.members.add(candidate.personId);
    group.members.add(candidate.relativeId);
    byRoot.set(root, group);
  }
  return [...byRoot.values()]
    .map((group) => ({ memberIds: [...group.members].sort(), leadId: group.leadId }))
    .sort((a, b) => (a.memberIds[0] < b.memberIds[0] ? -1 : 1));
};
