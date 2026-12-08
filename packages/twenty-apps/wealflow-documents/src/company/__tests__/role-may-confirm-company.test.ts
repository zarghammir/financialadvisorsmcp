import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import {
  COMPANY_OBJECT_UNIVERSAL_IDENTIFIER,
  type ConfirmObjects,
  type ObjectPermission,
  roleMayConfirmCompany,
} from '../role-may-confirm-company.ts';

const OBJECTS: ConfirmObjects = {
  document: { id: 'document-object', fieldsList: [{ id: 'document-company', name: 'company' }] },
  fact: { id: 'fact-object', fieldsList: [{ id: 'fact-company', name: 'company' }] },
  company: {
    id: 'company-object',
    fieldsList: [
      { id: 'company-name', name: 'name' },
      { id: 'company-business-number', name: 'businessNumber' },
      { id: 'company-tax-year-end', name: 'taxYearEnd' },
    ],
  },
};

const allowed = (objectMetadataId: string, uneditableFields: string[] = []) => ({
  objectMetadataId,
  canReadAllRecords: true,
  canCreateAllRecords: true,
  canUpdateAllRecords: true,
  uneditableFields,
});

const KINDS = ['create', 'link'] as const;

const withCompany = (change: Partial<ObjectPermission>) =>
  FULL.map((permission) => (permission.objectMetadataId === 'company-object' ? { ...permission, ...change } : permission));

const FULL = [allowed('document-object'), allowed('fact-object'), allowed('company-object')];

describe('who may confirm a T2’s company (#621, R156 gate)', () => {
  it('looks for the standard company object by the SDK’s id', () => {
    assert.equal(COMPANY_OBJECT_UNIVERSAL_IDENTIFIER, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier);
  });

  it('allows a role that updates documents, facts and companies', () => {
    for (const kind of KINDS) assert.equal(roleMayConfirmCompany(OBJECTS, FULL, kind), true, kind);
  });

  it('refuses a member without the right role, one object at a time', () => {
    for (const missing of ['document-object', 'fact-object', 'company-object']) {
      const permissions = FULL.map((permission) =>
        permission.objectMetadataId === missing ? { ...permission, canUpdateAllRecords: false } : permission,
      );
      for (const kind of KINDS) assert.equal(roleMayConfirmCompany(OBJECTS, permissions, kind), false, missing);
      assert.equal(
        roleMayConfirmCompany(OBJECTS, FULL.filter((permission) => permission.objectMetadataId !== missing), 'link'),
        false,
        `${missing} absent`,
      );
    }
  });

  it('refuses when a field it writes is locked for the role', () => {
    for (const [objectId, fieldId] of [
      ['document-object', 'document-company'],
      ['fact-object', 'fact-company'],
      ['company-object', 'company-business-number'],
      ['company-object', 'company-tax-year-end'],
    ]) {
      const permissions = FULL.map((permission) =>
        permission.objectMetadataId === objectId ? allowed(objectId, [fieldId]) : permission,
      );
      for (const kind of KINDS) assert.equal(roleMayConfirmCompany(OBJECTS, permissions, kind), false, fieldId);
    }
  });

  it('lets a role that may update but not create companies link, never create (R162)', () => {
    const permissions = withCompany({ canCreateAllRecords: false });
    assert.equal(roleMayConfirmCompany(OBJECTS, permissions, 'create'), false);
    assert.equal(roleMayConfirmCompany(OBJECTS, permissions, 'link'), true);
  });

  it('refuses both when the role may not read every company (R162)', () => {
    for (const kind of KINDS) assert.equal(roleMayConfirmCompany(OBJECTS, withCompany({ canReadAllRecords: false }), kind), false, kind);
  });

  it('fails closed when a read or create flag is missing (R162)', () => {
    for (const kind of KINDS) {
      assert.equal(roleMayConfirmCompany(OBJECTS, withCompany({ canReadAllRecords: undefined }), kind), false, kind);
    }
    assert.equal(roleMayConfirmCompany(OBJECTS, withCompany({ canCreateAllRecords: undefined }), 'create'), false);
  });

  it('fails closed when an object or a field can’t be found', () => {
    assert.equal(roleMayConfirmCompany({ ...OBJECTS, company: undefined }, FULL, 'link'), false);
    assert.equal(
      roleMayConfirmCompany({ ...OBJECTS, company: { id: 'company-object', fieldsList: [{ id: 'company-name', name: 'name' }] } }, FULL, 'link'),
      false,
    );
  });
});
