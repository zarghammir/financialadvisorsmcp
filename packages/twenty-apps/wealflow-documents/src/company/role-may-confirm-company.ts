export type ObjectFields = { id: string; fieldsList?: { id: string; name: string }[] | null };

export type ConfirmObjects = { document?: ObjectFields; fact?: ObjectFields; company?: ObjectFields };

export type ObjectPermission = {
  objectMetadataId: string;
  canReadAllRecords?: boolean;
  canCreateAllRecords?: boolean;
  canUpdateAllRecords?: boolean;
  uneditableFields: string[];
};

export type ConfirmKind = 'create' | 'link';

// twenty-sdk/define's map is empty inside a deployed logic function (found live), so the id is written here.
// A test pins it to the SDK's value.
export const COMPANY_OBJECT_UNIVERSAL_IDENTIFIER = '20202020-b374-4779-a561-80086cb2e17f';

// The fields a confirm changes, on each object. The writes run as the app, so the caller's role is checked here.
export const CONFIRM_FIELD_NAMES = {
  document: ['company'],
  fact: ['company'],
  company: ['name', 'businessNumber', 'taxYearEnd'],
} as const;

// Shared with the person step (#531).
export const mayUpdate = (
  object: ObjectFields | undefined,
  permissions: readonly ObjectPermission[],
  fieldNames: readonly string[],
): boolean => {
  if (object === undefined) return false;
  const permission = permissions.find((item) => item.objectMetadataId === object.id);
  if (permission?.canUpdateAllRecords !== true) return false;
  const fields = object.fieldsList ?? [];
  return fieldNames.every((name) => {
    const field = fields.find((candidate) => candidate.name === name);
    return field !== undefined && !permission.uneditableFields.includes(field.id);
  });
};

// Fails closed: an object, field or flag that can't be found refuses, like roleMayDecide.
// Create is checked on its own: with IS_CREATE_RECORDS_PERMISSION_ENABLED on, a role may update but not create.
export const roleMayConfirmCompany = (
  objects: ConfirmObjects,
  permissions: readonly ObjectPermission[],
  kind: ConfirmKind,
): boolean => {
  const company = permissions.find((item) => item.objectMetadataId === objects.company?.id);
  return (
    mayUpdate(objects.document, permissions, CONFIRM_FIELD_NAMES.document) &&
    mayUpdate(objects.fact, permissions, CONFIRM_FIELD_NAMES.fact) &&
    mayUpdate(objects.company, permissions, CONFIRM_FIELD_NAMES.company) &&
    company?.canReadAllRecords === true &&
    (kind === 'link' || company.canCreateAllRecords === true)
  );
};
