import { isSealedDecision } from '../review/review-seal.ts';
import type { FactToPersonMapping, IdentityRole } from './fact-to-person-mapping.ts';

export type SourceFact = {
  id: string;
  fieldName: string;
  extractedValue: string | null;
  editedValue: string | null;
  status: string;
  holdReason: string | null;
  // #530 stamps who reviewed a fact one by one, and when.
  reviewedById?: string | null;
  reviewedAt?: string | null;
  // The rest of what the review route seals (#750).
  rejectReason?: string | null;
  reviewRound?: number | null;
  reviewSeal?: string | null;
};

export type ApprovedPerson = {
  firstName: string;
  lastName: string;
  dateOfBirth?: string;
  email?: string;
  personFields: Record<string, string>;
  usedFactIds: string[];
};

export type ApprovedPersonRefusal =
  | { code: 'conflicting_values'; factNames: string[] }
  | { code: 'date_of_birth_unreadable' }
  | { code: 'no_name' };

// An EDITED fact carries the advisor's correction, so it counts as approved with that value.
// A fact counts only with the review route's stamp and seal, never on its status alone. The guard
// clears an unsealed stamp, but runs once and can fail, so the reader checks the seal itself (#750).
// That also keeps a held fact out until a person reviewed it one by one.
export const approvedValue = (fact: SourceFact, sealKey: string | undefined): string | undefined => {
  if (!isSealedDecision(fact.id, fact, sealKey)) return undefined;
  const value =
    fact.status === 'APPROVED'
      ? fact.extractedValue
      : fact.status === 'EDITED'
        ? fact.editedValue
        : null;
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
};

export const normalizeDateOfBirth = (value: string): string | undefined => {
  const match = /^([0-9]{4})[-/ ]?([0-9]{2})[-/ ]?([0-9]{2})$/.exec(value);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const isRealDate =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return isRealDate ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
};

// A stored date can come back as a timestamp; the day as written is what counts.
export const normalizeStoredDate = (value: string): string | undefined =>
  normalizeDateOfBirth(value.trim().split('T')[0]);

// Accents, case, punctuation and word order are ignored: "DOE, Jane" equals "jane doe".
export const normalizeFullName = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .sort()
    .join(' ');

const comparable = (role: IdentityRole, value: string): string => {
  switch (role) {
    case 'dateOfBirth':
      return normalizeDateOfBirth(value) ?? value;
    case 'email':
      return value.toLowerCase();
    default:
      return normalizeFullName(value);
  }
};

export const splitFullName = (fullName: string): { firstName: string; lastName: string } => {
  const [beforeComma, afterComma] = fullName.split(',', 2).map((part) => part.trim());
  if (afterComma !== undefined && afterComma !== '') {
    return { firstName: afterComma, lastName: beforeComma };
  }
  const words = fullName.split(/\s+/);
  return { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1] };
};

export const nameWordsWithin = (part: string, fullName: string): boolean => {
  const fullNameWords = new Set(normalizeFullName(fullName).split(' '));
  return normalizeFullName(part)
    .split(' ')
    .every((word) => fullNameWords.has(word));
};

// Only sealed decisions count; no SIN is among them, as no fact holds one (#671).
export const collectApprovedPerson = (
  facts: SourceFact[],
  mapping: FactToPersonMapping,
  sealKey: string | undefined,
): { ok: true; person: ApprovedPerson } | { ok: false; refusal: ApprovedPersonRefusal } => {
  const identity = new Map<IdentityRole, { value: string; key: string; factName: string }>();
  const personFields = new Map<string, { value: string; factName: string }>();
  const conflicts = new Set<string>();
  const usedFactIds: string[] = [];

  for (const fact of facts) {
    const value = approvedValue(fact, sealKey);
    const target = mapping.targetFor(fact.fieldName);
    if (value === undefined || target.kind === 'noPersonField') continue;
    usedFactIds.push(fact.id);
    if (target.kind === 'identity') {
      const key = comparable(target.role, value);
      const seen = identity.get(target.role);
      if (seen !== undefined && seen.key !== key) conflicts.add(seen.factName).add(fact.fieldName);
      if (seen === undefined) identity.set(target.role, { value, key, factName: fact.fieldName });
      continue;
    }
    const seen = personFields.get(target.fieldName);
    if (seen !== undefined && seen.value !== value)
      conflicts.add(seen.factName).add(fact.fieldName);
    if (seen === undefined) personFields.set(target.fieldName, { value, factName: fact.fieldName });
  }

  const fullName = identity.get('fullName');
  for (const role of ['firstName', 'lastName'] as const) {
    const part = identity.get(role);
    if (
      fullName !== undefined &&
      part !== undefined &&
      !nameWordsWithin(part.value, fullName.value)
    )
      conflicts.add(fullName.factName).add(part.factName);
  }

  if (conflicts.size > 0) {
    return { ok: false, refusal: { code: 'conflicting_values', factNames: [...conflicts].sort() } };
  }

  const dateOfBirthValue = identity.get('dateOfBirth')?.value;
  const dateOfBirth =
    dateOfBirthValue === undefined ? undefined : normalizeDateOfBirth(dateOfBirthValue);
  if (dateOfBirthValue !== undefined && dateOfBirth === undefined) {
    return { ok: false, refusal: { code: 'date_of_birth_unreadable' } };
  }

  const split = fullName === undefined ? undefined : splitFullName(fullName.value);
  const firstName = identity.get('firstName')?.value ?? split?.firstName ?? '';
  const lastName = identity.get('lastName')?.value ?? split?.lastName ?? '';
  if (firstName === '' && lastName === '') {
    return { ok: false, refusal: { code: 'no_name' } };
  }

  return {
    ok: true,
    person: {
      firstName,
      lastName,
      dateOfBirth,
      email: identity.get('email')?.value.toLowerCase(),
      personFields: Object.fromEntries(
        [...personFields].map(([fieldName, { value }]) => [fieldName, value]),
      ),
      usedFactIds,
    },
  };
};
