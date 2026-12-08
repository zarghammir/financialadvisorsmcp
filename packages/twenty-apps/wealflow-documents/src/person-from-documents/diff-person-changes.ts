// #532: what approved facts would change on a person who already exists. Pure: the caller reads the
// person and the facts, shows each change with its old value, new value and source, and writes
// only the changes an advisor approves. Only sealed, approved values count, as in a new person (#531).
import {
  approvedValue,
  normalizeDateOfBirth,
  normalizeFullName,
  normalizeStoredDate,
  splitFullName,
  type SourceFact,
} from './approved-person-values.ts';
import type { FactToPersonMapping, IdentityRole } from './fact-to-person-mapping.ts';

export type CurrentPerson = {
  firstName?: string | null;
  lastName?: string | null;
  dateOfBirth?: string | null;
  email?: string | null;
};

export type PersonField = 'firstName' | 'lastName' | 'dateOfBirth' | 'email';

export type PersonChange = {
  field: PersonField;
  oldValue: string | null;
  newValue: string;
  factIds: string[];
};

export type PersonDiffRefusal =
  | { code: 'conflicting_values'; fields: PersonField[] }
  | { code: 'date_of_birth_unreadable' };

export type PersonDiff = { ok: true; changes: PersonChange[] } | { ok: false; refusal: PersonDiffRefusal };

const FIELD_ORDER: PersonField[] = ['firstName', 'lastName', 'dateOfBirth', 'email'];

// The same idea of "equal" as the new-person flow: case, accents and punctuation do not make a change.
const key = (field: PersonField, value: string): string => {
  if (field === 'dateOfBirth') return normalizeStoredDate(value) ?? value.trim();
  if (field === 'email') return value.trim().toLowerCase();
  return normalizeFullName(value);
};

const present = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? null : trimmed;
};

type Proposal = { value: string; factIds: string[] };

export const diffPersonChanges = (
  current: CurrentPerson,
  facts: readonly SourceFact[],
  mapping: FactToPersonMapping,
  sealKey: string | undefined,
): PersonDiff => {
  const proposals = new Map<PersonField, Proposal>();
  const conflicts = new Set<PersonField>();

  const propose = (field: PersonField, value: string, factId: string) => {
    const seen = proposals.get(field);
    if (seen === undefined) proposals.set(field, { value, factIds: [factId] });
    else if (key(field, seen.value) !== key(field, value)) conflicts.add(field);
    else if (!seen.factIds.includes(factId)) seen.factIds.push(factId);
  };

  for (const fact of facts) {
    const target = mapping.targetFor(fact.fieldName);
    if (target.kind !== 'identity') continue;
    const value = approvedValue(fact, sealKey);
    if (value === undefined) continue;
    const role: IdentityRole = target.role;
    if (role === 'dateOfBirth') {
      const day = normalizeDateOfBirth(value);
      if (day === undefined) return { ok: false, refusal: { code: 'date_of_birth_unreadable' } };
      propose('dateOfBirth', day, fact.id);
    } else if (role === 'email') {
      propose('email', value.toLowerCase(), fact.id);
    } else if (role === 'fullName') {
      const { firstName, lastName } = splitFullName(value);
      if (firstName !== '') propose('firstName', firstName, fact.id);
      if (lastName !== '') propose('lastName', lastName, fact.id);
    } else {
      propose(role, value, fact.id);
    }
  }

  if (conflicts.size > 0) {
    return { ok: false, refusal: { code: 'conflicting_values', fields: FIELD_ORDER.filter((f) => conflicts.has(f)) } };
  }

  const changes: PersonChange[] = [];
  for (const field of FIELD_ORDER) {
    const proposal = proposals.get(field);
    if (proposal === undefined) continue;
    const old = present(current[field]);
    if (old !== null && key(field, old) === key(field, proposal.value)) continue;
    changes.push({ field, oldValue: old, newValue: proposal.value, factIds: proposal.factIds });
  }
  return { ok: true, changes };
};
