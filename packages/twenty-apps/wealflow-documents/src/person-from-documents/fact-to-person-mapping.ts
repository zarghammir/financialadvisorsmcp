// Where an approved fact goes on a new person. The schema pack (#512) owns the real table;
// until it lands, INTERIM_T1_MAPPING holds the identity facts this flow needs, and the pack
// replaces it by providing the same FactToPersonMapping shape.

// No SIN: the gate masks it before any fact is read; a person's SIN match is its fingerprint (#671).
export type IdentityRole = 'fullName' | 'firstName' | 'lastName' | 'dateOfBirth' | 'email';

export type PersonTarget =
  | { kind: 'identity'; role: IdentityRole }
  | { kind: 'personField'; fieldName: string }
  | { kind: 'noPersonField' };

export type FactToPersonMapping = {
  version: string;
  targetFor: (factName: string) => PersonTarget;
};

const INTERIM_T1_TARGETS: Record<string, PersonTarget> = {
  't1.taxpayer_name': { kind: 'identity', role: 'fullName' },
  't1.first_name': { kind: 'identity', role: 'firstName' },
  't1.last_name': { kind: 'identity', role: 'lastName' },
  't1.date_of_birth': { kind: 'identity', role: 'dateOfBirth' },
  't1.email': { kind: 'identity', role: 'email' },
  // #531: a notice of assessment names its person in one field.
  'noa.taxpayer_name': { kind: 'identity', role: 'fullName' },
};

// The facts a person can be built from, for a reader that lists only those.
export const PERSON_SOURCE_FIELD_NAMES = Object.freeze(Object.keys(INTERIM_T1_TARGETS));

const NO_PERSON_FIELD: PersonTarget = { kind: 'noPersonField' };

export const INTERIM_T1_MAPPING: FactToPersonMapping = {
  version: 'interim-t1-noa-1',
  targetFor: (factName) => INTERIM_T1_TARGETS[factName] ?? NO_PERSON_FIELD,
};
