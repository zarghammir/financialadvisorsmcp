import { MetadataApiClient } from 'twenty-client-sdk/metadata';

import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-document.object.ts';
import { EXTRACTED_FACT_UNIVERSAL_IDENTIFIER } from '../objects/extracted-fact.object.ts';
import {
  PERSON_OBJECT_UNIVERSAL_IDENTIFIER,
  roleMayConfirmPerson,
} from '../person-from-documents/role-may-confirm-person.ts';
import {
  COMPANY_OBJECT_UNIVERSAL_IDENTIFIER,
  type ConfirmKind,
  type ObjectFields,
  type ObjectPermission,
  roleMayConfirmCompany,
} from './role-may-confirm-company.ts';

const OBJECTS_PAGE_SIZE = 100;

// The metadata API can't filter on a universal identifier, so page until every wanted object turns up.
const findObjects = async <TKey extends string>(
  metadata: MetadataApiClient,
  wanted: Record<TKey, string>,
): Promise<Partial<Record<TKey, ObjectFields>>> => {
  const found: Partial<Record<TKey, ObjectFields>> = {};
  const keys = Object.keys(wanted) as TKey[];
  let after: string | undefined;
  for (;;) {
    const result = await metadata.query({
      objects: {
        __args: { paging: { first: OBJECTS_PAGE_SIZE, ...(after !== undefined ? { after } : {}) }, filter: {} },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: { id: true, universalIdentifier: true, fieldsList: { id: true, name: true } } },
      },
    });
    for (const { node } of result.objects.edges) {
      for (const key of keys) {
        if (node.universalIdentifier === wanted[key]) found[key] = node;
      }
    }
    const { hasNextPage, endCursor } = result.objects.pageInfo;
    if (keys.every((key) => found[key] !== undefined)) return found;
    if (hasNextPage !== true || endCursor === undefined || endCursor === null) return found;
    after = endCursor;
  }
};

const readPermissions = async (metadata: MetadataApiClient): Promise<ObjectPermission[]> => {
  const { currentUser } = await metadata.query({
    currentUser: {
      currentUserWorkspace: {
        objectRecordsPermissions: {
          objectMetadataId: true,
          canReadAllRecords: true,
          canCreateAllRecords: true,
          canUpdateAllRecords: true,
          uneditableFields: true,
        },
      },
    },
  });
  return currentUser.currentUserWorkspace?.objectRecordsPermissions ?? [];
};

const DOCUMENT_AND_FACT = { document: EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER, fact: EXTRACTED_FACT_UNIVERSAL_IDENTIFIER };

// The caller's role must update documents, facts and companies and the fields a confirm writes, read every
// company, and create one for a create. Fails closed.
export const callerMayConfirm = async (kind: ConfirmKind): Promise<boolean> => {
  try {
    const metadata = new MetadataApiClient();
    const objects = await findObjects(metadata, { ...DOCUMENT_AND_FACT, company: COMPANY_OBJECT_UNIVERSAL_IDENTIFIER });
    return roleMayConfirmCompany(objects, await readPermissions(metadata), kind);
  } catch (error) {
    console.warn(`confirm_company_permission_unknown ${error instanceof Error ? error.name : 'unknown'}`);
    return false;
  }
};

// The same for people (#531): documents, facts and people, every person read, and create for a create.
export const callerMayConfirmPerson = async (kind: ConfirmKind): Promise<boolean> => {
  try {
    const metadata = new MetadataApiClient();
    const objects = await findObjects(metadata, { ...DOCUMENT_AND_FACT, person: PERSON_OBJECT_UNIVERSAL_IDENTIFIER });
    return roleMayConfirmPerson(objects, await readPermissions(metadata), kind);
  } catch (error) {
    console.warn(`confirm_person_permission_unknown ${error instanceof Error ? error.name : 'unknown'}`);
    return false;
  }
};
