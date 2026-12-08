import { hasTwoOwners } from './fact-owner.ts';

export type SavedFactOwner = {
  id: string;
  personId?: string | null;
  companyId?: string | null;
  holdReason?: string | null;
};

export type FactOwnerPatch =
  | { personId: string | null; companyId: string | null; holdReason?: string }
  // the fact now has one owner: the guard's own hold reason goes (#633)
  | { holdReason: null };

export type FactOwnerEvent =
  | { event: 'created'; after: SavedFactOwner }
  | { event: 'updated'; updatedFields: readonly string[]; before: SavedFactOwner; after: SavedFactOwner };

export type FactOwnerVerdict = 'keep' | 'revert' | 'unlink' | 'skip' | 'clear';

export type FactOwnerGuardDependencies = {
  // The fact as it is now, read just before any write. Undefined when it is gone.
  read: (factId: string) => Promise<SavedFactOwner | undefined>;
  write: (factId: string, patch: FactOwnerPatch) => Promise<void>;
};

// A relation can be named by its field or its join column.
export const FACT_OWNER_FIELD_NAMES = ['person', 'personId', 'company', 'companyId'] as const;

export const OWNER_HOLD_REASON = 'Linked to both a person and a company. Link it to one, then decide it.';

const linkOrNull = (id: string | null | undefined): string | null =>
  typeof id === 'string' && id.trim() !== '' ? id : null;

// What the guard reads back before it writes.
export const FACT_OWNER_READ_FIELDS = { id: true, personId: true, companyId: true, holdReason: true } as const;

export const toSavedFactOwner = (node: Record<string, unknown> | undefined): SavedFactOwner | undefined => {
  if (typeof node?.id !== 'string') return undefined;
  const textOrNull = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    id: node.id,
    personId: textOrNull(node.personId),
    companyId: textOrNull(node.companyId),
    holdReason: textOrNull(node.holdReason),
  };
};

const hasOneOwner = (fact: SavedFactOwner) => (linkOrNull(fact.personId) === null) !== (linkOrNull(fact.companyId) === null);

const sameLinks = (a: SavedFactOwner, b: SavedFactOwner) =>
  linkOrNull(a.personId) === linkOrNull(b.personId) && linkOrNull(a.companyId) === linkOrNull(b.companyId);

// Twenty apps get no hook before a write, so this runs on the saved record and undoes it:
// an edit gets its old links back; a new fact (or one already broken) loses both and is held.
// It runs from a queue, after later edits may have landed, so it re-reads the fact and acts only
// while the fact still has the very links this event saw. A later edit has its own guard run.
export const runFactOwnerGuard = async (
  input: FactOwnerEvent,
  { read, write }: FactOwnerGuardDependencies,
): Promise<{ verdict: FactOwnerVerdict }> => {
  const { after } = input;
  if (
    input.event === 'updated' &&
    !input.updatedFields.some((field) => (FACT_OWNER_FIELD_NAMES as readonly string[]).includes(field))
  ) {
    return { verdict: 'keep' };
  }
  if (!hasTwoOwners(after)) {
    // Fixed by hand: one owner, and the hold is still this guard's own sentence. Nothing else clears it,
    // so "Approve all" would keep skipping the fact (#633). A reason someone wrote is never touched.
    if (input.event !== 'updated' || !hasOneOwner(after) || after.holdReason !== OWNER_HOLD_REASON) {
      return { verdict: 'keep' };
    }
    const now = await read(after.id);
    if (now === undefined || !hasOneOwner(now) || !sameLinks(now, after) || now.holdReason !== OWNER_HOLD_REASON) {
      console.warn(`fact_owner_skip fact ${after.id}`);
      return { verdict: 'skip' };
    }
    await write(after.id, { holdReason: null });
    console.warn(`fact_owner_clear fact ${after.id}`);
    return { verdict: 'clear' };
  }

  const current = await read(after.id);
  if (current === undefined || !hasTwoOwners(current) || !sameLinks(current, after)) {
    console.warn(`fact_owner_skip fact ${after.id}`);
    return { verdict: 'skip' };
  }

  const revertible = input.event === 'updated' && !hasTwoOwners(input.before);
  const verdict: FactOwnerVerdict = revertible ? 'revert' : 'unlink';
  const patch: FactOwnerPatch =
    input.event === 'updated' && revertible
      ? { personId: linkOrNull(input.before.personId), companyId: linkOrNull(input.before.companyId) }
      : {
          personId: null,
          companyId: null,
          ...((current.holdReason ?? '').trim() === '' ? { holdReason: OWNER_HOLD_REASON } : {}),
        };

  await write(after.id, patch);
  console.warn(`fact_owner_${verdict} fact ${after.id}`);
  return { verdict };
};
