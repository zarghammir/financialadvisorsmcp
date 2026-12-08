export const DECISION_FIELD_NAMES = ['status', 'editedValue', 'rejectReason'] as const;

type FactObjectFields = { id: string; fieldsList?: { id: string; name: string }[] | null };
type FactPermission = { canUpdateAllRecords: boolean; uneditableFields: string[] };

// A decision field that can't be found (renamed, say) refuses, so the check fails closed.
export const roleMayDecide = (factObject: FactObjectFields, permission: FactPermission | undefined): boolean => {
  if (permission?.canUpdateAllRecords !== true) return false;
  const fields = factObject.fieldsList ?? [];
  return DECISION_FIELD_NAMES.every((name) => {
    const field = fields.find((candidate) => candidate.name === name);
    return field !== undefined && !permission.uneditableFields.includes(field.id);
  });
};
