import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { type SourceFact } from '../approved-person-values.ts';
import { diffPersonChanges, type CurrentPerson } from '../diff-person-changes.ts';
import { INTERIM_T1_MAPPING } from '../fact-to-person-mapping.ts';

let n = 0;
const fact = (fieldName: string, value: string, overrides: Partial<SourceFact> = {}): SourceFact => {
  const unsealed: SourceFact = {
    id: `fact-${n++}`,
    fieldName,
    extractedValue: value,
    editedValue: null,
    status: 'APPROVED',
    holdReason: null,
    reviewedById: 'reviewer',
    reviewedAt: '2026-11-13T10:00:00.000Z',
    ...overrides,
  };
  return 'reviewSeal' in overrides ? unsealed : withReviewSeal(unsealed);
};

const AVERY: CurrentPerson = {
  firstName: 'Avery',
  lastName: 'Testcase',
  dateOfBirth: '1980-04-02',
  email: 'avery@example.test',
};

const diff = (current: CurrentPerson, facts: SourceFact[]) =>
  diffPersonChanges(current, facts, INTERIM_T1_MAPPING, TEST_SEAL_KEY);

describe('diff of a person against approved facts (#532)', () => {
  it('shows each change with the old value, the new value and the facts it came from', () => {
    const email = fact('t1.email', 'avery.new@example.test');
    const result = diff(AVERY, [email]);
    assert.deepEqual(result, {
      ok: true,
      changes: [{ field: 'email', oldValue: 'avery@example.test', newValue: 'avery.new@example.test', factIds: [email.id] }],
    });
  });

  it('shows no change for a value that is already on the person, however it is written', () => {
    const result = diff(AVERY, [
      fact('t1.first_name', 'AVERY'),
      fact('t1.last_name', ' testcase '),
      fact('t1.date_of_birth', '1980 04 02'),
      fact('t1.email', 'AVERY@EXAMPLE.TEST'),
    ]);
    assert.deepEqual(result, { ok: true, changes: [] });
  });

  it('fills a field the person has empty, with an empty old value', () => {
    const dob = fact('t1.date_of_birth', '1980-04-02');
    const result = diff({ ...AVERY, dateOfBirth: null, email: '' }, [dob]);
    assert.deepEqual(result, {
      ok: true,
      changes: [{ field: 'dateOfBirth', oldValue: null, newValue: '1980-04-02', factIds: [dob.id] }],
    });
  });

  it('reads a stored date that comes back as a timestamp as its day', () => {
    const result = diff({ ...AVERY, dateOfBirth: '1980-04-02T00:00:00.000Z' }, [fact('t1.date_of_birth', '1980-04-02')]);
    assert.deepEqual(result, { ok: true, changes: [] });
  });

  it('uses an advisor’s edit as the new value', () => {
    const edited = fact('t1.last_name', 'Wrong', { status: 'EDITED', editedValue: 'Testcase-Smith' });
    const result = diff(AVERY, [edited]);
    assert.deepEqual(result, {
      ok: true,
      changes: [{ field: 'lastName', oldValue: 'Testcase', newValue: 'Testcase-Smith', factIds: [edited.id] }],
    });
  });

  it('counts only sealed, approved values: never pending, rejected, held, unsealed or empty ones', () => {
    const result = diff(AVERY, [
      fact('t1.email', 'a@example.test', { status: 'PENDING' }),
      fact('t1.first_name', 'Rejected', { status: 'REJECTED' }),
      fact('t1.last_name', 'Held', { holdReason: 'two readings disagree', reviewedById: null, reviewedAt: null }),
      fact('t1.date_of_birth', '1999-01-01', { reviewSeal: 'forged' }),
      fact('t1.email', '   '),
    ]);
    assert.deepEqual(result, { ok: true, changes: [] });
  });

  it('splits a full name into first and last when the notice gives only one name field', () => {
    const name = fact('noa.taxpayer_name', 'Jordan Casey');
    const result = diff(AVERY, [name]);
    assert.deepEqual(result, {
      ok: true,
      changes: [
        { field: 'firstName', oldValue: 'Avery', newValue: 'Jordan', factIds: [name.id] },
        { field: 'lastName', oldValue: 'Testcase', newValue: 'Casey', factIds: [name.id] },
      ],
    });
  });

  it('refuses two approved facts that give one field two different values', () => {
    const result = diff(AVERY, [fact('t1.email', 'a@example.test'), fact('t1.email', 'b@example.test')]);
    assert.deepEqual(result, { ok: false, refusal: { code: 'conflicting_values', fields: ['email'] } });
  });

  it('refuses a date of birth that cannot be read, and names the field', () => {
    assert.deepEqual(diff(AVERY, [fact('t1.date_of_birth', '2 April')]), {
      ok: false,
      refusal: { code: 'date_of_birth_unreadable' },
    });
  });

  it('lists changes in a fixed order: first name, last name, date of birth, email', () => {
    const result = diff(AVERY, [
      fact('t1.email', 'x@example.test'),
      fact('t1.date_of_birth', '1981-01-01'),
      fact('t1.last_name', 'Other'),
      fact('t1.first_name', 'Sam'),
    ]);
    assert.ok(result.ok);
    assert.deepEqual(
      result.changes.map((change) => change.field),
      ['firstName', 'lastName', 'dateOfBirth', 'email'],
    );
  });

  it('ignores facts with no person field, such as a money value', () => {
    assert.deepEqual(diff(AVERY, [fact('t1.line_15000_total_income', '52000')]), { ok: true, changes: [] });
  });
});
