import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { roleMayDecide } from '../role-may-decide.ts';

// Synthetic only.
const FIELDS = [
  { id: 'f-status', name: 'status' },
  { id: 'f-edited', name: 'editedValue' },
  { id: 'f-reason', name: 'rejectReason' },
  { id: 'f-hold', name: 'holdReason' },
];
const factObject = (fieldsList = FIELDS) => ({ id: 'o-fact', fieldsList });
const allowed = { canUpdateAllRecords: true, uneditableFields: [] };

describe('role may decide', () => {
  it('allows a role that updates every fact and edits all three decision fields', () => {
    assert.equal(roleMayDecide(factObject(), allowed), true);
    assert.equal(roleMayDecide(factObject(), { ...allowed, uneditableFields: ['f-hold'] }), true);
  });

  it('refuses a read-only role, a missing permission, or a locked decision field', () => {
    assert.equal(roleMayDecide(factObject(), { ...allowed, canUpdateAllRecords: false }), false);
    assert.equal(roleMayDecide(factObject(), undefined), false);
    assert.equal(roleMayDecide(factObject(), { ...allowed, uneditableFields: ['f-reason'] }), false);
  });

  it('refuses when a decision field cannot be found, so a rename fails closed', () => {
    assert.equal(roleMayDecide(factObject(FIELDS.filter((field) => field.name !== 'rejectReason')), allowed), false);
    assert.equal(roleMayDecide({ id: 'o-fact', fieldsList: null }, allowed), false);
  });
});
