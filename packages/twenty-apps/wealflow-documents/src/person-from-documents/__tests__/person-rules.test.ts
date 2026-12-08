import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { collectApprovedPerson, type SourceFact } from '../approved-person-values.ts';
import { INTERIM_T1_MAPPING } from '../fact-to-person-mapping.ts';
import { findPossibleDuplicates, type ExistingPerson } from '../find-possible-duplicates.ts';
import { type SinFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';

// Synthetic only: a made-up SIN.
const SIN = '046 454 286';

let nextFactNumber = 0;
// Sealed after the overrides, as the review route would, unless a test sets the seal itself.
const fact = (fieldName: string, value: string, overrides: Partial<SourceFact> = {}): SourceFact => {
  const unsealed = unsealedFact(fieldName, value, overrides);
  return 'reviewSeal' in overrides ? unsealed : withReviewSeal(unsealed);
};

const unsealedFact = (fieldName: string, value: string, overrides: Partial<SourceFact>): SourceFact => ({
  id: `fact-${nextFactNumber++}`,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'APPROVED',
  holdReason: null,
  // The review route's stamp: a decided fact counts only with who and when.
  reviewedById: 'reviewer',
  reviewedAt: new Date().toISOString(),
  ...overrides,
});

const collect = (facts: SourceFact[]) => collectApprovedPerson(facts, INTERIM_T1_MAPPING, TEST_SEAL_KEY);

describe('approved person values', () => {
  it('takes approved values and the advisor’s edits, never pending, rejected, held or empty ones', () => {
    const result = collect([
      fact('t1.taxpayer_name', 'Jane Doe'),
      fact('t1.date_of_birth', '1980-01-02', { status: 'EDITED', editedValue: '1980 01 03' }),
      fact('t1.email', 'jane@example.com', { status: 'PENDING' }),
      fact('t1.sin', SIN, { status: 'REJECTED' }),
      fact('t1.first_name', 'Janet', { holdReason: 'two readings disagree', reviewedById: null, reviewedAt: null }),
      fact('t1.last_name', '   '),
      fact('t2.total_assets', '61000.00'),
    ]);
    assert.ok(result.ok);
    assert.deepEqual(
      { ...result.person, usedFactIds: result.person.usedFactIds.length },
      {
        firstName: 'Jane',
        lastName: 'Doe',
        dateOfBirth: '1980-01-03',
        email: undefined,
        personFields: {},
        usedFactIds: 2,
      },
    );
  });

  it('takes no approved or edited value whose review seal does not check (#750)', () => {
    const sealed = fact('t1.taxpayer_name', 'Jane Doe');
    for (const [label, candidate] of [
      ['no seal', fact('t1.taxpayer_name', 'Jane Doe', { reviewSeal: null })],
      ['edited after the seal', { ...fact('t1.taxpayer_name', 'Jane Doe', { status: 'EDITED', editedValue: 'Jane Doe' }), editedValue: 'Janet Roe' }],
      ['another round', { ...sealed, reviewRound: 2 }],
    ] as const) {
      assert.deepEqual(collect([candidate]), { ok: false, refusal: { code: 'no_name' } }, label);
    }
    assert.deepEqual(collectApprovedPerson([sealed], INTERIM_T1_MAPPING, undefined), { ok: false, refusal: { code: 'no_name' } });
    // control: the sealed fact counts
    assert.ok(collect([sealed]).ok);
  });

  it('counts a held fact only when it is approved and a person reviewed it one by one', () => {
    const name = fact('t1.taxpayer_name', 'Jane Doe');
    const held = { holdReason: 'two readings disagree', reviewedById: null, reviewedAt: null };
    const reviewed = { reviewedById: 'member-1', reviewedAt: '2026-11-09T12:00:00Z' };
    const dateOfBirth = (overrides: Partial<SourceFact>) =>
      collect([name, fact('t1.date_of_birth', '1980-01-02', overrides)]);
    const counted = dateOfBirth({ ...held, ...reviewed });
    assert.ok(counted.ok);
    assert.equal(counted.person.dateOfBirth, '1980-01-02');
    for (const skipped of [
      dateOfBirth(held),
      dateOfBirth({ ...held, reviewedById: 'member-1' }),
      dateOfBirth({ ...held, ...reviewed, status: 'PENDING' }),
    ]) {
      assert.ok(skipped.ok);
      assert.equal(skipped.person.dateOfBirth, undefined);
    }
  });

  // An API write can set APPROVED with no stamp, or with a forged one the guard then clears.
  it('counts an approved or edited fact only with its review stamp, never on its status alone', () => {
    const name = fact('t1.taxpayer_name', 'Jane Doe');
    const missing = [{ reviewedById: null, reviewedAt: null }, { reviewedById: null }, { reviewedAt: null }, { reviewedAt: '' }];
    for (const status of ['APPROVED', 'EDITED']) {
      for (const unstamped of missing) {
        const result = collect([name, fact('t1.email', 'jane@example.com', { status, editedValue: 'jane@example.com', ...unstamped })]);
        assert.ok(result.ok);
        assert.equal(result.person.email, undefined, `${status} ${JSON.stringify(unstamped)}`);
      }
    }
  });

  it('refuses two documents that disagree, but not one value written two ways', () => {
    const disagree = collect([fact('t1.date_of_birth', '1980-01-02'), fact('t1.date_of_birth', '1980-01-04')]);
    assert.deepEqual(disagree, {
      ok: false,
      refusal: { code: 'conflicting_values', factNames: ['t1.date_of_birth'] },
    });
    const sameValue = collect([
      fact('t1.date_of_birth', '1980-01-02'),
      fact('t1.date_of_birth', '1980 01 02'),
      fact('t1.taxpayer_name', 'DOE, Jane'),
      fact('t1.taxpayer_name', 'Jane Doe'),
    ]);
    assert.ok(sameValue.ok);
    assert.equal(sameValue.person.dateOfBirth, '1980-01-02');
    assert.deepEqual([sameValue.person.firstName, sameValue.person.lastName], ['Jane', 'DOE']);
  });

  it('refuses an unreadable date of birth, and a person with no name', () => {
    const name = fact('t1.taxpayer_name', 'Jane Q Doe');
    assert.deepEqual(collect([name, fact('t1.date_of_birth', '1980-02-30')]), {
      ok: false,
      refusal: { code: 'date_of_birth_unreadable' },
    });
    assert.deepEqual(collect([fact('t1.date_of_birth', '1980-01-02')]), { ok: false, refusal: { code: 'no_name' } });
    const named = collect([name]);
    assert.ok(named.ok);
    assert.deepEqual([named.person.firstName, named.person.lastName], ['Jane Q', 'Doe']);
  });

  // #671: a person's SIN is matched by the reader's fingerprint, so a SIN fact is never a person value.
  it('ignores a SIN fact, should one ever come, and never holds its digits', () => {
    const name = fact('t1.taxpayer_name', 'Jane Doe');
    const result = collect([name, fact('t1.sin', SIN), fact('t1.sin', '046454287')]);
    assert.ok(result.ok);
    assert.equal(result.person.usedFactIds.length, 1);
    const kept = JSON.stringify(result);
    assert.ok(!/[0-9]{9}/.test(kept.replace(/[\s-]/g, '')));
  });

  it('flags a first or last name that the full name does not hold', () => {
    const fullName = fact('t1.taxpayer_name', 'Jane Marie Doe');
    assert.deepEqual(
      collect([fact('t1.taxpayer_name', 'Jane Doe'), fact('t1.first_name', 'Janet')]),
      {
        ok: false,
        refusal: { code: 'conflicting_values', factNames: ['t1.first_name', 't1.taxpayer_name'] },
      },
    );
    assert.deepEqual(collect([fullName, fact('t1.last_name', 'Smith')]), {
      ok: false,
      refusal: { code: 'conflicting_values', factNames: ['t1.last_name', 't1.taxpayer_name'] },
    });
    const agreeing = collect([fullName, fact('t1.first_name', 'Jane')]);
    assert.ok(agreeing.ok);
    assert.deepEqual([agreeing.person.firstName, agreeing.person.lastName], ['Jane', 'Doe']);
  });
});

describe('possible duplicates (the team’s four-fact rule)', () => {
  const FINGERPRINT: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
  const person = (id: string, overrides: Partial<ExistingPerson> = {}): ExistingPerson => ({
    id,
    firstName: 'Someone',
    lastName: 'Else',
    dateOfBirth: null,
    primaryEmail: null,
    ...overrides,
  });
  const candidate = {
    firstName: 'Jane',
    lastName: 'Doe',
    sinFingerprint: FINGERPRINT,
    dateOfBirth: '1980-01-02',
    email: 'jane@example.com',
  };

  it('an equal SIN is strong, even under another name', () => {
    assert.deepEqual(findPossibleDuplicates(candidate, [person('a', { sinFingerprint: { ...FINGERPRINT } })]), [
      { personId: 'a', displayName: 'Someone Else', level: 'strong', matchedFacts: ['sin'] },
    ]);
  });

  it('another SIN, another key or a missing fingerprint is never a SIN match', () => {
    const people = [
      person('other-sin', { sinFingerprint: { ...FINGERPRINT, hash: 'ba'.repeat(32) } }),
      person('other-key', { sinFingerprint: { ...FINGERPRINT, keyId: 'hgfedcba' } }),
      person('none'),
    ];
    assert.deepEqual(findPossibleDuplicates(candidate, people), []);
    assert.deepEqual(findPossibleDuplicates({ ...candidate, sinFingerprint: undefined }, [person('a', { sinFingerprint: FINGERPRINT })]), []);
  });

  it('full name and date of birth are likely, ignoring accents, case and word order', () => {
    const [match] = findPossibleDuplicates(candidate, [
      person('b', { firstName: 'DOE', lastName: 'Jáne', dateOfBirth: '1980-01-02' }),
    ]);
    assert.deepEqual([match.level, match.matchedFacts], ['likely', ['fullName', 'dateOfBirth']]);
  });

  it('compares dates of birth as days, so a stored timestamp still finds a likely match', () => {
    const stored = { firstName: 'Jane', lastName: 'Doe', dateOfBirth: '1980-01-02T00:00:00.000Z' };
    const [match] = findPossibleDuplicates(candidate, [person('t', stored)]);
    assert.deepEqual([match?.level, match?.matchedFacts], ['likely', ['fullName', 'dateOfBirth']]);
    const fromTimestamp = { ...candidate, dateOfBirth: '1980-01-02T00:00:00Z' };
    assert.equal(findPossibleDuplicates(fromTimestamp, [person('t', stored)]).length, 1);
  });

  it('email, name or date of birth alone is never a match', () => {
    const people = [
      person('c', { primaryEmail: 'JANE@example.com' }),
      person('d', { firstName: 'Jane', lastName: 'Doe' }),
      person('e', { dateOfBirth: '1980-01-02' }),
    ];
    assert.deepEqual(findPossibleDuplicates(candidate, people), []);
  });

  it('an equal email ranks a match higher, and strong stays first', () => {
    const likely = { firstName: 'Jane', lastName: 'Doe', dateOfBirth: '1980-01-02' };
    const ranked = findPossibleDuplicates(candidate, [
      person('likely', likely),
      person('likely-email', { ...likely, primaryEmail: 'jane@example.com' }),
      person('strong', { sinFingerprint: FINGERPRINT }),
    ]);
    assert.deepEqual(
      ranked.map((match) => [match.personId, match.level]),
      [
        ['strong', 'strong'],
        ['likely-email', 'likely'],
        ['likely', 'likely'],
      ],
    );
  });

  // #926: attach reads only the identity fields; a line, blank or not, never reaches the person
  it('a blank line, undecided or approved, gives the person nothing', () => {
    const named = [fact('t1.first_name', 'Jane'), fact('t1.last_name', 'Doe')];
    const without = collect(named);
    const blankLines = [
      fact('t1.line_15000_total_income', '', { status: 'PENDING', holdReason: 'This tax line is blank on the uploaded form.', reviewedById: null, reviewedAt: null }),
      fact('t1.line_23600_net_income', ''),
      fact('t1.email', ''),
    ];
    const withBlank = collect([...named, ...blankLines]);
    assert.ok(without.ok && withBlank.ok);
    assert.deepEqual(withBlank.person, without.person);
    assert.deepEqual(withBlank.person.personFields, {});
  });
});
