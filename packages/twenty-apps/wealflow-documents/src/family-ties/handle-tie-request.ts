// What an advisor's Confirm or Not right on a suggested tie does (README, "Family ties from a T1").
// The caller's own token reads and writes, so Twenty's role rules decide who may.
import { confirmTie, type FamilyTieStatus, undoTie } from './family-tie-rules.ts';
import { personNameOf } from './suggest-ties.ts';

export type TieNode = { id: string; status: FamilyTieStatus; kind: string; name: string | null; birthDate: string | null; personId: string | null; relativeId: string | null };

export type NewRelative = { firstName: string; lastName: string; dateOfBirth: string | null };

export type TieRequestDependencies = {
  // Undefined when the tie is gone or the caller may not read it.
  readTie: (tieId: string) => Promise<TieNode | undefined>;
  createPerson: (person: NewRelative) => Promise<string>;
  // Each write is filtered on the tie still being a suggestion; false when it changed by then.
  setRelative: (tieId: string, relativeId: string) => Promise<boolean>;
  writeTie: (tieId: string, update: Record<string, string>) => Promise<boolean>;
  now: () => string;
};

export const NOT_RIGHT_REASON = 'Marked not right by an advisor.';
export const TIE_ACTIONS = ['confirm', 'not_right'] as const;
export type TieAction = (typeof TIE_ACTIONS)[number];

export type TieResponse =
  | { ok: true; status: 'CONFIRMED' | 'UNDONE'; relativeId: string | null; createdPerson: boolean }
  | { ok: false; code: string };

const asBody = (body: unknown): { tieId?: unknown; action?: unknown } => (typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {});

export const handleTieRequest = async ({
  body,
  actorId,
  dependencies,
}: {
  body: unknown;
  actorId: string | null;
  dependencies: TieRequestDependencies;
}): Promise<TieResponse> => {
  const { tieId, action } = asBody(body);
  if (actorId === null || actorId.trim() === '') return { ok: false, code: 'no_member' };
  if (typeof tieId !== 'string' || tieId.trim() === '' || !TIE_ACTIONS.includes(action as TieAction)) return { ok: false, code: 'bad_request' };
  const tie = await dependencies.readTie(tieId);
  if (tie === undefined) return { ok: false, code: 'tie_missing' };
  if (tie.status !== 'SUGGESTED') return { ok: false, code: 'not_suggested' };

  if (action === 'not_right') {
    const undone = undoTie(tie, { reason: NOT_RIGHT_REASON, now: dependencies.now() });
    if (!undone.ok) return undone;
    return (await dependencies.writeTie(tie.id, undone.update)) ? { ok: true, status: 'UNDONE', relativeId: tie.relativeId, createdPerson: false } : { ok: false, code: 'tie_changed' };
  }

  // Checked before a person is made, so a refused confirm never leaves one behind.
  const name = tie.name?.trim() ?? '';
  const ready = confirmTie({ ...tie, relativeId: tie.relativeId ?? 'to-be-made' }, { memberId: actorId, now: dependencies.now() });
  if (!ready.ok) return ready;
  let relativeId = tie.relativeId;
  let createdPerson = false;
  if (relativeId === null) {
    if (name === '') return { ok: false, code: 'name_missing' };
    relativeId = await dependencies.createPerson({ ...personNameOf(name), dateOfBirth: tie.birthDate });
    createdPerson = true;
    if (!(await dependencies.setRelative(tie.id, relativeId))) return { ok: false, code: 'tie_changed' };
  }
  const confirmed = confirmTie({ ...tie, relativeId }, { memberId: actorId, now: dependencies.now() });
  if (!confirmed.ok) return confirmed;
  return (await dependencies.writeTie(tie.id, confirmed.update)) ? { ok: true, status: 'CONFIRMED', relativeId, createdPerson } : { ok: false, code: 'tie_changed' };
};
