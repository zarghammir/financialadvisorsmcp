import { ADVISOR, DOCUMENT_ID, type FakeCall, id, NOW } from '../../company/__tests__/company-fakes.ts';
import { TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { type SourceFact } from '../approved-person-values.ts';
import { type AttachPersonFact, type AttachPersonFactsDependencies } from '../attach-person-facts.ts';
import { type ExistingPerson } from '../find-possible-duplicates.ts';
import { type PersonDocument, type PersonPatch, type PersonRequestDependencies } from '../handle-person-request.ts';

// Synthetic only: made-up names, dates and addresses. No SIN: a fingerprint stands for one (#671).
export const FIRST_NAME = 'Avery';
export const LAST_NAME = 'Testcase';
export const BIRTH_DATE = '1980-04-02';
export const EMAIL = 'avery@example.test';

export type FakePersonFact = SourceFact & AttachPersonFact & { extractedDocumentId: string };

export const personFact = (n: number, fieldName: string, value: string, sealed = true): FakePersonFact => {
  const unsealed = {
    id: id(200 + n),
    extractedDocumentId: DOCUMENT_ID,
    fieldName,
    extractedValue: value,
    editedValue: null,
    status: 'APPROVED',
    holdReason: null,
    reviewedById: ADVISOR,
    reviewedAt: NOW.toISOString(),
    subject: 'HOLDER',
    partyIndex: null,
    personId: null,
    companyId: null,
  };
  return sealed ? withReviewSeal(unsealed) : unsealed;
};

// A T1's identity facts and an amount, all owner-less until a person is picked.
export const t1Facts = ({
  firstName = FIRST_NAME,
  lastName = LAST_NAME,
  dateOfBirth,
  email,
  sealed = true,
}: { firstName?: string; lastName?: string; dateOfBirth?: string; email?: string; sealed?: boolean } = {}): FakePersonFact[] => [
  personFact(1, 't1.first_name', firstName, sealed),
  personFact(2, 't1.last_name', lastName, sealed),
  ...(dateOfBirth !== undefined ? [personFact(3, 't1.date_of_birth', dateOfBirth, sealed)] : []),
  ...(email !== undefined ? [personFact(4, 't1.email', email, sealed)] : []),
  personFact(5, 't1.line_15000_total_income', '52000'),
];

export const noaFacts = (taxpayerName: string): FakePersonFact[] => [
  personFact(6, 'noa.taxpayer_name', taxpayerName),
  personFact(7, 'noa.total_income', '52000'),
];

export const personDocument = (overrides: Partial<PersonDocument> = {}): PersonDocument => ({
  id: DOCUMENT_ID,
  documentFamily: 'T1',
  status: 'READY',
  personId: null,
  ...overrides,
});

export const existingPerson = (n: number, overrides: Partial<ExistingPerson> = {}): ExistingPerson => ({
  id: id(n),
  firstName: FIRST_NAME,
  lastName: LAST_NAME,
  dateOfBirth: null,
  primaryEmail: null,
  ...overrides,
});

const isBlank = (value: string | null) => (value ?? '').trim() === '';

// Twenty as the routes see it: writes recorded, links and fills filtered like the real ones.
export const fakePersonWorkspace = ({
  document = personDocument(),
  facts = [],
  people = [],
  mayConfirm = true,
  peopleComplete = true,
  factsComplete = true,
  failCreate = false,
  linkThrowsAfterCommit = false,
  linkedMeanwhile,
  documentFingerprint = null,
  personFingerprints = {},
  failFingerprintRead = false,
  failPeopleFingerprintRead = false,
  failFingerprintWrite = false,
}: {
  document?: PersonDocument;
  facts?: FakePersonFact[];
  people?: ExistingPerson[];
  mayConfirm?: boolean | { create: boolean; link: boolean };
  peopleComplete?: boolean;
  factsComplete?: boolean;
  failCreate?: boolean;
  linkThrowsAfterCommit?: boolean;
  // Another advisor's person, linked between this route's read and its write.
  linkedMeanwhile?: string;
  // As stored: sealed text, or anything a hand edit put there.
  documentFingerprint?: string | null;
  personFingerprints?: Record<string, string>;
  failFingerprintRead?: boolean;
  failPeopleFingerprintRead?: boolean;
  failFingerprintWrite?: boolean;
} = {}) => {
  const state = {
    document: { ...document },
    documentFingerprint,
    facts: facts.map((item) => ({ ...item })),
    people: people.map((person) => ({ ...person })),
    personFingerprints: new Map(Object.entries(personFingerprints)),
  };
  const calls: FakeCall[] = [];
  const record = (kind: string, ...values: unknown[]) => calls.push({ kind, arguments: values });

  const dependencies: PersonRequestDependencies = {
    sealKey: TEST_SEAL_KEY,
    callerMayConfirm: async (kind) => (typeof mayConfirm === 'boolean' ? mayConfirm : mayConfirm[kind]),
    loadDocumentAsCaller: async (documentId) => (documentId === state.document.id ? { ...state.document } : undefined),
    listPersonFactsAsCaller: async (documentId) =>
      documentId === state.document.id
        ? { facts: state.facts.filter((item) => item.extractedDocumentId === documentId), complete: factsComplete }
        : undefined,
    listPeopleAsCaller: async () => ({ people: state.people.map((person) => ({ ...person })), complete: peopleComplete }),
    loadPersonAsCaller: async (personId) => state.people.find((person) => person.id === personId),
    createPerson: async (person) => {
      record('createPerson', person);
      // A GraphQL error that echoes its input.
      if (failCreate) throw new Error(`could not create ${JSON.stringify(person)}`);
      const personId = id(900 + state.people.length);
      state.people.push({
        id: personId,
        firstName: person.firstName,
        lastName: person.lastName,
        dateOfBirth: person.dateOfBirth,
        primaryEmail: person.email,
      });
      return personId;
    },
    removePerson: async (personId) => {
      record('removePerson', personId);
      state.people = state.people.filter((person) => person.id !== personId);
    },
    linkDocument: async (documentId, personId) => {
      record('linkDocument', documentId, personId);
      if (linkedMeanwhile !== undefined) state.document.personId = linkedMeanwhile;
      if (documentId !== state.document.id || !isBlank(state.document.personId)) return false;
      state.document.personId = personId;
      // The write landed; only the reply is lost.
      if (linkThrowsAfterCommit) throw new Error('socket hang up');
      return true;
    },
    updatePerson: async (personId, patch: PersonPatch) => {
      record('updatePerson', personId, patch);
      const person = state.people.find((item) => item.id === personId);
      if (person === undefined) return false;
      let landed = true;
      if (patch.name !== undefined) {
        if (isBlank(person.firstName) && isBlank(person.lastName)) Object.assign(person, patch.name);
        else landed = false;
      }
      if (patch.email !== undefined) {
        if (isBlank(person.primaryEmail)) person.primaryEmail = patch.email;
        else landed = false;
      }
      if (patch.dateOfBirth !== undefined) {
        if (isBlank(person.dateOfBirth)) person.dateOfBirth = patch.dateOfBirth;
        else landed = false;
      }
      return landed;
    },
    readDocumentFingerprint: async (documentId) => {
      // A GraphQL error that echoes what it read.
      if (failFingerprintRead) throw new Error(`could not read ${state.documentFingerprint}`);
      return documentId === state.document.id ? state.documentFingerprint : null;
    },
    readPeopleFingerprints: async (personIds) => {
      record('readPeopleFingerprints', [...personIds]);
      if (failPeopleFingerprintRead) throw new Error(`could not read ${[...state.personFingerprints.values()].join(' ')}`);
      return new Map(personIds.flatMap((personId) => {
        const stored = state.personFingerprints.get(personId);
        return stored === undefined ? [] : [[personId, stored] as const];
      }));
    },
    // Like the real write: only while the person still has none.
    writePersonFingerprint: async (personId, sealed) => {
      record('writePersonFingerprint', personId, sealed);
      if (failFingerprintWrite) throw new Error(`could not write ${sealed}`);
      if (!state.people.some((person) => person.id === personId) || state.personFingerprints.has(personId)) return false;
      state.personFingerprints.set(personId, sealed);
      return true;
    },
  };

  const attach: AttachPersonFactsDependencies = {
    readDocumentPersonId: async (documentId) => (documentId === state.document.id ? state.document.personId : undefined),
    listHolderFacts: async (documentId, ownerId, first) =>
      state.facts
        .filter(
          (item) =>
            item.extractedDocumentId === documentId && item.subject === 'HOLDER' && item.personId === ownerId && item.companyId === null,
        )
        .slice(0, first)
        .map((item) => ({ ...item })),
    findHolderFactOwner: async (documentId, exceptIds) =>
      state.facts.find(
        (item) =>
          item.extractedDocumentId === documentId &&
          item.subject === 'HOLDER' &&
          item.companyId === null &&
          (item.personId === null || !exceptIds.includes(item.personId)),
      )?.personId,
    // Like the real write: only while the fact is still a holder fact of this document, fromId's (or nobody's), on no company.
    setFactPerson: async (factId, documentId, fromId, personId) => {
      record('setFactPerson', factId, fromId, personId);
      const item = state.facts.find((candidate) => candidate.id === factId);
      if (
        item === undefined ||
        item.extractedDocumentId !== documentId ||
        item.subject !== 'HOLDER' ||
        item.personId !== fromId ||
        item.companyId !== null
      )
        return false;
      item.personId = personId;
      return true;
    },
  };

  return { state, calls, dependencies, attach };
};
