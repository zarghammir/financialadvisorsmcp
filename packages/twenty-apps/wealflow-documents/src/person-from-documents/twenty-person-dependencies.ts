import { CLIENT_SET_BY } from '../auto-attach/attach-settings.ts';
import {
  asRecord,
  type Client,
  nodesOf,
  SOURCE_FACT_FIELDS,
  textOrNull,
  toSourceFact,
  updatedRows,
} from '../company/twenty-company-dependencies.ts';
import { type ConfirmKind } from '../company/role-may-confirm-company.ts';
import { FACT_SUBJECTS } from '../fact-owner/fact-subject.ts';
import { readAllPages } from '../paging/read-pages.ts';
import { type SourceFact } from './approved-person-values.ts';
import { type AttachPersonFact, type AttachPersonFactsDependencies } from './attach-person-facts.ts';
import { PERSON_SOURCE_FIELD_NAMES } from './fact-to-person-mapping.ts';
import { type ExistingPerson } from './find-possible-duplicates.ts';
import { type PersonList, type PersonRequestDependencies } from './handle-person-request.ts';

// Twenty returns at most 200 rows a page (QUERY_MAX_RECORDS) whatever `first` asks, so lists page (#779).
export const FACTS_PAGE_SIZE = 200;
const MAX_FACTS_PAGES = 5;
const PEOPLE_PAGE_SIZE = 200;
export const MAX_PEOPLE = 5000;

// A read the caller isn't allowed is answered like a missing record. Only the kind of error is logged.
const asCaller = async <TResult>(read: () => Promise<TResult>): Promise<TResult | undefined> => {
  try {
    return await read();
  } catch (error) {
    console.warn(`person_read_refused ${error instanceof Error ? error.name : 'unknown'}`);
    return undefined;
  }
};

export const PERSON_FIELDS = {
  id: true,
  name: { firstName: true, lastName: true },
  emails: { primaryEmail: true },
  dateOfBirth: true,
} as const;

// The SIN fingerprint is read apart, as the application (#671).
const toPerson = (node: Record<string, unknown>): ExistingPerson | undefined => {
  if (typeof node.id !== 'string') return undefined;
  const name = asRecord(node.name);
  return {
    id: node.id,
    firstName: textOrNull(name.firstName) ?? '',
    lastName: textOrNull(name.lastName) ?? '',
    dateOfBirth: textOrNull(node.dateOfBirth),
    primaryEmail: textOrNull(asRecord(node.emails).primaryEmail),
  };
};

// Every person the client can see, page by page; complete is false past MAX_PEOPLE.
export const listPeople = async (client: Client): Promise<PersonList> => {
  const people: ExistingPerson[] = [];
  let after: string | undefined;
  while (people.length < MAX_PEOPLE) {
    const answer = await client.query({
      people: {
        __args: { first: PEOPLE_PAGE_SIZE, orderBy: [{ id: 'AscNullsLast' }], ...(after !== undefined ? { after } : {}) },
        pageInfo: { hasNextPage: true, endCursor: true },
        edges: { node: PERSON_FIELDS },
      },
    } as never);
    people.push(...nodesOf(answer, 'people').map(toPerson).filter((person): person is ExistingPerson => person !== undefined));
    const pageInfo = asRecord(asRecord(asRecord(answer).people).pageInfo);
    if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== 'string') return { people, complete: true };
    after = pageInfo.endCursor;
  }
  console.warn(`person_list_capped at=${MAX_PEOPLE}`);
  return { people, complete: false };
};

const NO_PERSON = { personId: { is: 'NULL' } };
// Each fill re-checks on write that the field is still empty, so a value typed in meanwhile is never overwritten.
const STILL_NO_NAME = {
  and: [
    { or: [{ name: { firstName: { is: 'NULL' } } }, { name: { firstName: { eq: '' } } }] },
    { or: [{ name: { lastName: { is: 'NULL' } } }, { name: { lastName: { eq: '' } } }] },
  ],
};
const STILL_NO_EMAIL = { or: [{ emails: { primaryEmail: { is: 'NULL' } } }, { emails: { primaryEmail: { eq: '' } } }] };
const STILL_NO_DATE_OF_BIRTH = { dateOfBirth: { is: 'NULL' } };
const STILL_NO_FINGERPRINT = { or: [{ sinFingerprint: { is: 'NULL' } }, { sinFingerprint: { eq: '' } }] };
const HAS_FINGERPRINT = { sinFingerprint: { is: 'NOT_NULL' } };

// The clients are passed in so the filters can be tested; person-routes.ts makes the real ones.
export const personDependenciesWith = (
  caller: Client,
  application: Client,
  mayConfirm: (kind: ConfirmKind) => Promise<boolean>,
  sealKey: string | undefined,
): PersonRequestDependencies => {
  return {
    callerMayConfirm: mayConfirm,
    sealKey,

    loadDocumentAsCaller: async (documentId) => {
      const answer = await asCaller(() =>
        caller.query({
          extractedDocuments: {
            __args: { filter: { id: { eq: documentId } }, first: 1 },
            edges: { node: { id: true, documentFamily: true, status: true, personId: true } },
          },
        } as never),
      );
      const [node] = nodesOf(answer, 'extractedDocuments');
      if (node?.id !== documentId) return undefined;
      return {
        id: documentId,
        documentFamily: textOrNull(node.documentFamily),
        status: textOrNull(node.status),
        personId: textOrNull(node.personId),
      };
    },

    // Page by page; complete is false past MAX_FACTS_PAGES. A page the caller can't read is a missing document.
    listPersonFactsAsCaller: async (documentId) => {
      const read = await readAllPages(async (after) => {
        const answer = await asCaller(() =>
          caller.query({
            extractedFacts: {
              __args: {
                filter: { and: [{ extractedDocumentId: { eq: documentId } }, { fieldName: { in: [...PERSON_SOURCE_FIELD_NAMES] } }] },
                orderBy: [{ id: 'AscNullsLast' }],
                first: FACTS_PAGE_SIZE,
                ...(after !== undefined ? { after } : {}),
              },
              pageInfo: { hasNextPage: true, endCursor: true },
              edges: { node: SOURCE_FACT_FIELDS },
            },
          } as never),
        );
        if (answer === undefined) return undefined;
        const pageInfo = asRecord(asRecord(asRecord(answer).extractedFacts).pageInfo);
        return { nodes: nodesOf(answer, 'extractedFacts'), hasNextPage: pageInfo.hasNextPage, endCursor: pageInfo.endCursor };
      }, MAX_FACTS_PAGES);
      if (read === undefined) return undefined;
      // A page that says "more" with no cursor is incomplete too (#783), so the route refuses it.
      if (!read.complete) console.warn(`person_facts_capped at=${MAX_FACTS_PAGES * FACTS_PAGE_SIZE}`);
      return {
        facts: read.nodes.map(toSourceFact).filter((fact): fact is SourceFact & { subject: string | null } => fact !== undefined),
        complete: read.complete,
      };
    },

    listPeopleAsCaller: async () => (await asCaller(() => listPeople(caller))) ?? { people: [], complete: false },

    loadPersonAsCaller: async (personId) => {
      const answer = await asCaller(() =>
        caller.query({ people: { __args: { filter: { id: { eq: personId } }, first: 1 }, edges: { node: PERSON_FIELDS } } } as never),
      );
      const [person] = nodesOf(answer, 'people').map(toPerson);
      return person?.id === personId ? person : undefined;
    },

    createPerson: async ({ firstName, lastName, email, dateOfBirth }) => {
      const data = {
        name: { firstName, lastName },
        ...(email !== null ? { emails: { primaryEmail: email } } : {}),
        ...(dateOfBirth !== null ? { dateOfBirth } : {}),
      };
      const answer = await application.mutation({ createPerson: { __args: { data }, id: true } } as never);
      const personId = asRecord(asRecord(answer).createPerson).id;
      if (typeof personId !== 'string') throw new Error('person_not_created');
      return personId;
    },

    removePerson: async (personId) => {
      await application.mutation({ deletePerson: { __args: { id: personId }, id: true } } as never);
    },

    linkDocument: async (documentId, personId) =>
      updatedRows(
        await application.mutation({
          updateExtractedDocuments: {
            __args: { filter: { and: [{ id: { eq: documentId } }, NO_PERSON] }, data: { personId, clientSetBy: CLIENT_SET_BY.ADVISOR } },
            id: true,
          },
        } as never),
        'updateExtractedDocuments',
      ) === 1,

    updatePerson: async (personId, patch) => {
      const writes = [
        ...(patch.name !== undefined ? [{ when: STILL_NO_NAME, data: { name: patch.name } }] : []),
        ...(patch.email !== undefined ? [{ when: STILL_NO_EMAIL, data: { emails: { primaryEmail: patch.email } } }] : []),
        ...(patch.dateOfBirth !== undefined ? [{ when: STILL_NO_DATE_OF_BIRTH, data: { dateOfBirth: patch.dateOfBirth } }] : []),
      ];
      let landed = 0;
      for (const { when, data } of writes) {
        const answer = await application.mutation({
          updatePeople: { __args: { filter: { and: [{ id: { eq: personId } }, when] }, data }, id: true },
        } as never);
        landed += updatedRows(answer, 'updatePeople');
      }
      return landed === writes.length;
    },

    readDocumentFingerprint: async (documentId) => {
      const [node] = nodesOf(
        await application.query({
          extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node: { id: true, sinFingerprint: true } } },
        } as never),
        'extractedDocuments',
      );
      return node?.id === documentId ? textOrNull(node.sinFingerprint) : null;
    },

    // Only the ids asked for, which the caller could list, in pages of the list's own size.
    readPeopleFingerprints: async (personIds) => {
      const fingerprints = new Map<string, string>();
      for (let start = 0; start < personIds.length; start += PEOPLE_PAGE_SIZE) {
        const ids = personIds.slice(start, start + PEOPLE_PAGE_SIZE);
        const answer = await application.query({
          people: {
            __args: { filter: { and: [{ id: { in: ids } }, HAS_FINGERPRINT] }, first: ids.length },
            edges: { node: { id: true, sinFingerprint: true } },
          },
        } as never);
        for (const node of nodesOf(answer, 'people')) {
          const stored = textOrNull(node.sinFingerprint);
          if (typeof node.id === 'string' && ids.includes(node.id) && stored !== null) fingerprints.set(node.id, stored);
        }
      }
      return fingerprints;
    },

    writePersonFingerprint: async (personId, sealed) =>
      updatedRows(
        await application.mutation({
          updatePeople: { __args: { filter: { and: [{ id: { eq: personId } }, STILL_NO_FINGERPRINT] }, data: { sinFingerprint: sealed } }, id: true },
        } as never),
        'updatePeople',
      ) === 1,
  };
};

const toAttachFact = (node: Record<string, unknown>): AttachPersonFact | undefined =>
  typeof node.id === 'string'
    ? {
        id: node.id,
        subject: textOrNull(node.subject),
        partyIndex: typeof node.partyIndex === 'number' ? node.partyIndex : null,
        personId: textOrNull(node.personId),
        companyId: textOrNull(node.companyId),
      }
    : undefined;

// A holder fact of this document, checked again on every write so one moved meanwhile stays (#769).
const HOLDER_OF = (documentId: string) => [{ extractedDocumentId: { eq: documentId } }, { subject: { in: [FACT_SUBJECTS.HOLDER] } }];
// The fact is still `ownerId`'s (or nobody's) and on no company, checked again on every write.
const OWNED_BY = (ownerId: string | null) => [ownerId === null ? NO_PERSON : { personId: { eq: ownerId } }, { companyId: { is: 'NULL' } }];

export const attachPersonDependenciesWith = (application: Client): AttachPersonFactsDependencies => {
  return {
    readDocumentPersonId: async (documentId) => {
      const [node] = nodesOf(
        await application.query({
          extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node: { id: true, personId: true } } },
        } as never),
        'extractedDocuments',
      );
      return node?.id === documentId ? textOrNull(node.personId) : undefined;
    },

    listHolderFacts: async (documentId, ownerId, first) =>
      nodesOf(
        await application.query({
          extractedFacts: {
            __args: {
              filter: { and: [...HOLDER_OF(documentId), ...OWNED_BY(ownerId)] },
              orderBy: [{ id: 'AscNullsLast' }],
              first,
            },
            edges: { node: { id: true, subject: true, partyIndex: true, personId: true, companyId: true } },
          },
        } as never),
        'extractedFacts',
      )
        .map(toAttachFact)
        .filter((fact): fact is AttachPersonFact => fact !== undefined),

    findHolderFactOwner: async (documentId, exceptIds) => {
      const [node] = nodesOf(
        await application.query({
          extractedFacts: {
            __args: {
              filter: {
                and: [
                  ...HOLDER_OF(documentId),
                  { companyId: { is: 'NULL' } },
                  { or: [NO_PERSON, { not: { personId: { in: exceptIds } } }] },
                ],
              },
              first: 1,
            },
            edges: { node: { id: true, personId: true } },
          },
        } as never),
        'extractedFacts',
      );
      return node === undefined ? undefined : textOrNull(node.personId);
    },

    setFactPerson: async (factId, documentId, fromId, personId) =>
      updatedRows(
        await application.mutation({
          updateExtractedFacts: {
            __args: { filter: { and: [{ id: { eq: factId } }, ...HOLDER_OF(documentId), ...OWNED_BY(fromId)] }, data: { personId } },
            id: true,
          },
        } as never),
        'updateExtractedFacts',
      ) === 1,
  };
};
