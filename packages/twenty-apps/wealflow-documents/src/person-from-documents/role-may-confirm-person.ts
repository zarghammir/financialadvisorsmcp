import {
  type ConfirmKind,
  mayUpdate,
  type ObjectFields,
  type ObjectPermission,
} from '../company/role-may-confirm-company.ts';

export type PersonConfirmObjects = { document?: ObjectFields; fact?: ObjectFields; person?: ObjectFields };

// Written here like the company's id: the SDK's map is empty inside a deployed logic function. A test pins it.
export const PERSON_OBJECT_UNIVERSAL_IDENTIFIER = '20202020-e674-48e5-a542-72570eee7213';

// The fields a confirm changes, on each object. The writes run as the app, so the caller's role is checked here.
export const PERSON_CONFIRM_FIELD_NAMES = {
  document: ['person'],
  fact: ['person'],
  person: ['name', 'emails', 'dateOfBirth'],
} as const;

// Fails closed, like roleMayConfirmCompany: what can't be found refuses, and a create needs create.
export const roleMayConfirmPerson = (
  objects: PersonConfirmObjects,
  permissions: readonly ObjectPermission[],
  kind: ConfirmKind,
): boolean => {
  const person = permissions.find((item) => item.objectMetadataId === objects.person?.id);
  return (
    mayUpdate(objects.document, permissions, PERSON_CONFIRM_FIELD_NAMES.document) &&
    mayUpdate(objects.fact, permissions, PERSON_CONFIRM_FIELD_NAMES.fact) &&
    mayUpdate(objects.person, permissions, PERSON_CONFIRM_FIELD_NAMES.person) &&
    person?.canReadAllRecords === true &&
    (kind === 'link' || person.canCreateAllRecords === true)
  );
};
