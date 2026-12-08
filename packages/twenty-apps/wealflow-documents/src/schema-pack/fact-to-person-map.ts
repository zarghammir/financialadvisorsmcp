// #512 part 2: where each approved fact goes on a person, for the v0.1 schema pack.
//
// The v0.1 catalog holds no identity facts (no name, date of birth or email), by design: the pack
// stores synthetic, non-personal examples only. A person is still built from the identity facts
// the reader emits, so this map keeps those ids beside the pack's, with the same targets as the
// interim map. Every other fact has no person field: a money value stays on its fact, filed by tax
// year (#620), and does not become a Person column. A new person field for a pack fact is added
// here with its target, and personFieldsMissing then reports it until the field exists.
import {
  INTERIM_T1_MAPPING,
  PERSON_SOURCE_FIELD_NAMES,
  type FactToPersonMapping,
  type PersonTarget,
} from '../person-from-documents/fact-to-person-mapping.ts';

export const PACK_V01_MAPPING_VERSION = 'pack-v0.1+identity-1';

const NO_PERSON_FIELD: PersonTarget = { kind: 'noPersonField' };

const IDENTITY_TARGETS = new Map<string, PersonTarget>(
  PERSON_SOURCE_FIELD_NAMES.map((name) => [name, INTERIM_T1_MAPPING.targetFor(name)]),
);

export const PACK_V01_MAPPING: FactToPersonMapping = {
  version: PACK_V01_MAPPING_VERSION,
  targetFor: (factName) => IDENTITY_TARGETS.get(factName) ?? NO_PERSON_FIELD,
};

export type MissingPersonField = { fieldName: string; factNames: string[] };

// The startup check. `existingFieldNames` are the field names on the Person object now. Only a
// `personField` target needs one: an identity fact fills the name, date of birth or email the
// person flow already has, and `noPersonField` needs nothing.
export const personFieldsMissing = (
  mapping: FactToPersonMapping,
  factNames: readonly string[],
  existingFieldNames: readonly string[],
): MissingPersonField[] => {
  const existing = new Set(existingFieldNames);
  const missing = new Map<string, string[]>();
  for (const factName of new Set(factNames)) {
    const target = mapping.targetFor(factName);
    if (target.kind !== 'personField' || existing.has(target.fieldName)) continue;
    missing.set(target.fieldName, [...(missing.get(target.fieldName) ?? []), factName]);
  }
  return [...missing].map(([fieldName, names]) => ({ fieldName, factNames: names }));
};
