import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkFactOwner, hasTwoOwners } from '../fact-owner.ts';
import { FACT_SUBJECTS } from '../fact-subject.ts';

// Synthetic only.
const PERSON = '11111111-1111-4111-8111-111111111111';
const COMPANY = '22222222-2222-4222-8222-222222222222';

describe('a fact belongs to a person or a company, never both (#619)', () => {
  it('accepts a fact linked to a person only, a company only, or nothing yet', () => {
    assert.equal(checkFactOwner({ personId: PERSON, companyId: null }), undefined);
    assert.equal(checkFactOwner({ personId: null, companyId: COMPANY }), undefined);
    assert.equal(checkFactOwner({ personId: null, companyId: null }), undefined);
    assert.equal(checkFactOwner({}), undefined);
  });

  it('refuses a fact linked to both a person and a company', () => {
    assert.equal(hasTwoOwners({ personId: PERSON, companyId: COMPANY }), true);
    assert.deepEqual(checkFactOwner({ personId: PERSON, companyId: COMPANY }), { code: 'two_owners' });
  });

  it('reads an empty or blank id as no link, the way Twenty reads back an emptied field', () => {
    assert.equal(hasTwoOwners({ personId: '', companyId: COMPANY }), false);
    assert.equal(hasTwoOwners({ personId: PERSON, companyId: '  ' }), false);
  });
});

describe('whose fact it is: subject and party number (#619)', () => {
  it('offers exactly holder, spouse, dependant, company and party', () => {
    assert.deepEqual(Object.values(FACT_SUBJECTS), ['HOLDER', 'SPOUSE', 'DEPENDANT', 'COMPANY', 'PARTY']);
  });

  it('accepts a party with a whole party number from 1, and every other subject without one', () => {
    assert.equal(checkFactOwner({ companyId: COMPANY, subject: 'PARTY', partyIndex: 1 }), undefined);
    assert.equal(checkFactOwner({ companyId: COMPANY, subject: 'PARTY', partyIndex: 12 }), undefined);
    for (const subject of ['HOLDER', 'SPOUSE', 'DEPENDANT', 'COMPANY']) {
      assert.equal(checkFactOwner({ personId: PERSON, subject, partyIndex: null }), undefined, subject);
    }
    assert.equal(checkFactOwner({ personId: PERSON, subject: null, partyIndex: null }), undefined);
  });

  it('refuses a party with no number, or a number that is not a whole number from 1', () => {
    for (const partyIndex of [null, undefined, 0, -1, 1.5, Number.NaN]) {
      assert.deepEqual(
        checkFactOwner({ companyId: COMPANY, subject: 'PARTY', partyIndex }),
        { code: 'party_index_missing' },
        String(partyIndex),
      );
    }
  });

  it('refuses a party number on a fact that is not about a party', () => {
    assert.deepEqual(checkFactOwner({ personId: PERSON, subject: 'HOLDER', partyIndex: 2 }), {
      code: 'party_index_not_party',
    });
    assert.deepEqual(checkFactOwner({ personId: PERSON, partyIndex: 2 }), { code: 'party_index_not_party' });
  });

  it('refuses a subject that is not one of the five', () => {
    assert.deepEqual(checkFactOwner({ personId: PERSON, subject: 'NEIGHBOUR' }), { code: 'unknown_subject' });
  });

  it('names two owners first, so the link is fixed before anything else', () => {
    assert.deepEqual(checkFactOwner({ personId: PERSON, companyId: COMPANY, subject: 'PARTY', partyIndex: null }), {
      code: 'two_owners',
    });
  });
});
