import { defineRole, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS, SystemPermissionFlag } from 'twenty-sdk/define';
import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object';
import { AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER } from '../objects/ai-spend-entry.object';
import { FAMILY_TIE_UNIVERSAL_IDENTIFIER } from '../objects/family-tie.object';
import { DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER } from '../categories/document-category-ids';

export const DEFAULT_ROLE_UNIVERSAL_IDENTIFIER =
  'b511a004-7f3a-4c2d-8e1f-511000000004';

export default defineRole({
  universalIdentifier: DEFAULT_ROLE_UNIVERSAL_IDENTIFIER,
  label: 'WealFlow documents default role',
  description: 'Default role for the WealFlow documents app',
  canReadAllObjectRecords: false,
  canUpdateAllObjectRecords: false,
  canSoftDeleteAllObjectRecords: false,
  canDestroyAllObjectRecords: false,
  canUpdateAllSettings: false,
  canBeAssignedToAgents: false,
  canBeAssignedToUsers: true,
  canBeAssignedToApiKeys: false,
  // storing page images and words calls createFileUpload, which needs this flag on every role of the token
  permissionFlagUniversalIdentifiers: [SystemPermissionFlag.UPLOAD_FILE],
  objectPermissions: [
    {
      objectUniversalIdentifier: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: true,
      canDestroyObjectRecords: false,
    },
    {
      objectUniversalIdentifier: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: true,
      canDestroyObjectRecords: false,
    },
    // #621: confirm-company reads every company for a number on file, makes or fills one, and
    // removes one it just made if the document was linked by hand meanwhile
    {
      objectUniversalIdentifier:
        STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.company.universalIdentifier,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: true,
      canDestroyObjectRecords: false,
    },
    // #531: confirm-person reads every person for a possible duplicate, makes or fills one, and
    // removes one it just made if the document was linked by hand meanwhile
    {
      objectUniversalIdentifier:
        STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: true,
      canDestroyObjectRecords: false,
    },
    // #623: the app suggests, confirms and undoes family ties; it never destroys one, so the history stays
    {
      objectUniversalIdentifier: FAMILY_TIE_UNIVERSAL_IDENTIFIER,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: true,
      canDestroyObjectRecords: false,
    },
    // #676: a document on a client gets a copy of its original on the client's Files tab; the app
    // never removes a file, so a person's delete stands
    {
      objectUniversalIdentifier:
        STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.attachment.universalIdentifier,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: false,
      canDestroyObjectRecords: false,
    },
    // #676: makes a missing fixed category with the Files tab's own id, as the tab does
    {
      objectUniversalIdentifier: DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: false,
      canDestroyObjectRecords: false,
    },
    // the app's own token writes the spend ledger; the object itself stops members writing (#561)
    {
      objectUniversalIdentifier: AI_SPEND_ENTRY_UNIVERSAL_IDENTIFIER,
      canReadObjectRecords: true,
      canUpdateObjectRecords: true,
      canSoftDeleteObjectRecords: false,
      canDestroyObjectRecords: false,
    },
  ],
});
