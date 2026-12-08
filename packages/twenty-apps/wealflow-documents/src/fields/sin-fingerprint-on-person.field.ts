import {
  defineField,
  FieldType,
  STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS,
} from 'twenty-sdk/define';

export const SIN_FINGERPRINT_ON_PERSON_FIELD_ID =
  'b671b002-7f3a-4c2d-8e1f-b671facade02';

// #671: the person's SIN fingerprint, sealed to this person. Set by confirm-person from a
// document's, only while empty, so it is never overwritten. Matching only; never the number.
// #918: no role and no API key reads it. Only this app's own token does, so every read, filter
// and write of it must go through a client made with runAs 'application'.
export default defineField({
  universalIdentifier: SIN_FINGERPRINT_ON_PERSON_FIELD_ID,
  objectUniversalIdentifier:
    STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
  type: FieldType.TEXT,
  name: 'sinFingerprint',
  label: 'SIN fingerprint',
  description: 'A one-way keyed hash of the person’s SIN, for matching only. It can’t be turned back into the number.',
  icon: 'IconFingerprint',
  isNullable: true,
  isUIEditable: false,
  disabledFieldPermissionActions: ['canReadFieldValue'],
});
