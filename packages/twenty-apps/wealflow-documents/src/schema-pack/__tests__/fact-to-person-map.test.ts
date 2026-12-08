import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  INTERIM_T1_MAPPING,
  PERSON_SOURCE_FIELD_NAMES,
  type FactToPersonMapping,
} from '../../person-from-documents/fact-to-person-mapping.ts';
import { PACK_V01_MAPPING, personFieldsMissing } from '../fact-to-person-map.ts';

// #512 part 2: each fact name maps to one person field, or is marked "no person field", and a
// startup check names any mapped person field the Person object lacks.

const CATALOG = fileURLToPath(new URL('../../../schema-pack/v0.1/FIELD_CATALOG.csv', import.meta.url));

// Column 1 is the id, and no id holds a comma or a quote.
const catalogIds = (): string[] =>
  readFileSync(CATALOG, 'utf8')
    .split(/\r?\n/)
    .slice(1)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(',')[1]);

describe('the pack v0.1 map from fact name to person field (#512)', () => {
  it('names the pack version it was made for', () => {
    assert.match(PACK_V01_MAPPING.version, /pack-v0\.1/);
  });

  it('sends every fact the interim map sends to a person to the same place, so no person stops being built', () => {
    assert.ok(PERSON_SOURCE_FIELD_NAMES.length > 0);
    for (const name of PERSON_SOURCE_FIELD_NAMES) {
      assert.deepEqual(PACK_V01_MAPPING.targetFor(name), INTERIM_T1_MAPPING.targetFor(name), name);
    }
  });

  it('gives every catalog fact a target, and marks each one that has no person field', () => {
    const ids = catalogIds();
    assert.equal(ids.length, 181);
    for (const id of ids) {
      const target = PACK_V01_MAPPING.targetFor(id);
      assert.ok(['identity', 'personField', 'noPersonField'].includes(target.kind), id);
    }
  });

  it('keeps no person field for a money value, so values stay on the fact by year', () => {
    assert.deepEqual(PACK_V01_MAPPING.targetFor('t2.gifi.1000'), { kind: 'noPersonField' });
  });

  it('sends an unknown fact name to no person field', () => {
    assert.deepEqual(PACK_V01_MAPPING.targetFor('t1.invented'), { kind: 'noPersonField' });
    assert.deepEqual(PACK_V01_MAPPING.targetFor(''), { kind: 'noPersonField' });
  });
});

describe('the startup check for missing person fields (#512)', () => {
  const mapping: FactToPersonMapping = {
    version: 'test',
    targetFor: (name) =>
      ({
        a: { kind: 'personField', fieldName: 'maritalStatus' },
        b: { kind: 'personField', fieldName: 'province' },
        c: { kind: 'identity', role: 'fullName' },
        d: { kind: 'noPersonField' },
      } as const)[name as 'a'] ?? { kind: 'noPersonField' },
  };

  it('lists a mapped person field the Person object lacks, once, with the facts that need it', () => {
    assert.deepEqual(personFieldsMissing(mapping, ['a', 'b', 'c', 'd', 'a'], ['province']), [
      { fieldName: 'maritalStatus', factNames: ['a'] },
    ]);
  });

  it('reports zero missing when every mapped field exists', () => {
    assert.deepEqual(personFieldsMissing(mapping, ['a', 'b', 'c', 'd'], ['maritalStatus', 'province']), []);
  });

  it('does not ask for a field for an identity fact or a fact with no person field', () => {
    assert.deepEqual(personFieldsMissing(mapping, ['c', 'd'], []), []);
  });

  it('reports zero missing for the pack map over the whole catalog', () => {
    assert.deepEqual(personFieldsMissing(PACK_V01_MAPPING, catalogIds(), []), []);
  });
});
