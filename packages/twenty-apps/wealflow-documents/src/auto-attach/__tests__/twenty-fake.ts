import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { type Client } from '../../company/twenty-company-dependencies.ts';
import { type SourceFact } from '../../person-from-documents/approved-person-values.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { sealFingerprint, type SinFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { type AttachEngineDependencies } from '../attach-engine.ts';
import { attachEngineDependenciesWith } from '../entries.ts';
import { SETTINGS_SWITCHED_ON } from './settings-switched-on.ts';

// Synthetic only: made-up names, dates and fingerprints. No SIN: a fingerprint stands for one (#671).
export const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
export const SOMEONE_ELSE: SinFingerprint = { ...FILER, hash: 'ba'.repeat(32) };
export const OLD_KEY: SinFingerprint = { keyId: 'hgfedcba', hash: 'ab'.repeat(32) };
export const OTHER_DOCUMENT_ID = id(77);
export const sealedOn = (recordId: string, fingerprint: SinFingerprint) => sealFingerprint(recordId, fingerprint, TEST_SEAL_KEY);

// partyIndex: a Schedule 50 row (#1152)
export type FakeFact = SourceFact & { extractedDocumentId: string; partyIndex?: number | null };

// A value as the reading left it: nobody has reviewed it.
export const unreviewed = (n: number, fieldName: string, value: string, change: Partial<FakeFact> = {}): FakeFact => ({
  id: id(300 + n),
  extractedDocumentId: DOCUMENT_ID,
  fieldName,
  extractedValue: value,
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewedById: null,
  reviewedAt: null,
  ...change,
});

export type FakeDocument = {
  id: string;
  documentFamily: string | null;
  status: string | null;
  personId: string | null;
  companyId: string | null;
  sinFingerprint: string | null;
  clientSetBy: string | null;
  attachOutcome?: string | null;
};

export const fakeDocument = (change: Partial<FakeDocument> = {}): FakeDocument => ({
  id: DOCUMENT_ID,
  documentFamily: 'T1',
  status: 'READY',
  personId: null,
  companyId: null,
  sinFingerprint: sealedOn(change.id ?? DOCUMENT_ID, FILER),
  clientSetBy: null,
  ...change,
});

export type FakePerson = {
  id: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string | null;
  primaryEmail: string | null;
  sinFingerprint: string | null;
};

type Condition = Record<string, Record<string, unknown>>;
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
// A filter as Twenty reads one: and, or, not, and a field's is, eq or in.
const matches = (row: Record<string, unknown>, filter: unknown): boolean =>
  Object.entries(record(filter)).every(([key, test]) => {
    if (key === 'and') return (test as unknown[]).every((part) => matches(row, part));
    if (key === 'or') return (test as unknown[]).some((part) => matches(row, part));
    if (key === 'not') return !matches(row, test);
    const check = record(test);
    const value = row[key] ?? null;
    if ('is' in check) return check.is === 'NULL' ? value === null : value !== null;
    if ('eq' in check) return value === check.eq;
    if ('in' in check) return value !== null && (check.in as unknown[]).includes(value);
    return true;
  });
// #1194: the document an outcome write lands on, by id, when it passes the write's filter
export const outcomeTarget = <TDocument extends object>(documents: ReadonlyMap<string, TDocument>, filter: unknown): TDocument | undefined => {
  const where = record(filter);
  const byId = where.id === undefined ? record(((where.and ?? []) as unknown[])[0]).id : where.id;
  const found = documents.get(String(record(byId).eq));
  return found !== undefined && matches(found as Record<string, unknown>, where) ? found : undefined;
};
const holds = (row: Record<string, unknown>, condition: Condition): boolean =>
  Object.entries(condition).every(([field, test]) =>
    'is' in test ? (test.is === 'NULL' ? row[field] === null : row[field] !== null) : 'eq' in test ? row[field] === test.eq : true,
  );

// Twenty as the application sees it, for the calls the step makes: a create with a taken id fails,
// and a link is filtered like the real one.
export const fakeTwenty = ({
  documents = [fakeDocument()],
  facts = [],
  people = [],
  companies = [],
  deletedIds = [],
  peopleCapped = false,
  factsCapped = false,
  linkedMeanwhile,
  linkThrows = false,
  sealKey = TEST_SEAL_KEY,
}: {
  documents?: FakeDocument[];
  facts?: FakeFact[];
  people?: FakePerson[];
  companies?: { id: string; name: string; businessNumber: string | null }[];
  deletedIds?: string[];
  peopleCapped?: boolean;
  factsCapped?: boolean;
  linkedMeanwhile?: string;
  linkThrows?: boolean;
  sealKey?: string | undefined;
} = {}) => {
  const state = {
    documents: new Map(documents.map((item) => [item.id, { ...item }])),
    people: people.map((person) => ({ ...person })),
    // set to hand the next people list out as it was, as a second run that read it before the first wrote
    staleOnce: undefined as FakePerson[] | undefined,
  };
  const writes: string[] = [];
  const outcomes: string[] = [];
  const edges = (nodes: unknown[]) => ({ edges: nodes.map((node) => ({ node })) });
  const personNode = (person: FakePerson) => ({
    id: person.id,
    name: { firstName: person.firstName, lastName: person.lastName },
    emails: { primaryEmail: person.primaryEmail },
    dateOfBirth: person.dateOfBirth,
  });

  const query = async (request: never): Promise<unknown> => {
    const [[key, body]] = Object.entries(record(request));
    const args = record(record(body).__args);
    const and = (record(args.filter).and ?? []) as Condition[];
    if (key === 'extractedDocuments') {
      const found = state.documents.get(String(record(record(args.filter).id).eq));
      return { extractedDocuments: edges(found === undefined ? [] : [found]) };
    }
    if (key === 'extractedFacts') {
      const documentId = record(and[0].extractedDocumentId).eq;
      const names = record(and[1].fieldName).in as string[];
      const nodes = facts.filter((fact) => fact.extractedDocumentId === documentId && names.includes(fact.fieldName));
      return { extractedFacts: { ...edges(nodes), pageInfo: { hasNextPage: factsCapped, endCursor: factsCapped ? 'next' : null } } };
    }
    if (key === 'people' && and.length > 0) {
      const ids = record(and[0].id).in as string[];
      const nodes = state.people.filter((person) => ids.includes(person.id) && person.sinFingerprint !== null);
      return { people: edges(nodes.map(({ id: personId, sinFingerprint }) => ({ id: personId, sinFingerprint }))) };
    }
    if (key === 'people') {
      if (peopleCapped)
        return { people: { ...edges(Array.from({ length: 200 }, (_, n) => personNode({ ...state.people[0], id: id(1000 + n) }))), pageInfo: { hasNextPage: true, endCursor: 'next' } } };
      const listed = state.staleOnce ?? state.people;
      state.staleOnce = undefined;
      return { people: { ...edges(listed.map(personNode)), pageInfo: { hasNextPage: false, endCursor: null } } };
    }
    if (key === 'companies') return { companies: { ...edges(companies.map((company) => ({ ...company, taxYearEnd: null }))), pageInfo: { hasNextPage: false, endCursor: null } } };
    throw new Error(`unexpected query ${key}`);
  };

  const mutation = async (request: never): Promise<unknown> => {
    const [[key, body]] = Object.entries(record(request));
    const args = record(record(body).__args);
    const data = record(args.data);
    if (key === 'createPerson') {
      writes.push('createPerson');
      // A GraphQL error that echoes its input.
      if (deletedIds.includes(String(data.id)) || state.people.some((person) => person.id === data.id)) throw new Error(`duplicate key ${JSON.stringify(data)}`);
      const name = record(data.name);
      state.people.push({
        id: String(data.id),
        firstName: String(name.firstName),
        lastName: String(name.lastName),
        dateOfBirth: typeof data.dateOfBirth === 'string' ? data.dateOfBirth : null,
        primaryEmail: typeof record(data.emails).primaryEmail === 'string' ? String(record(data.emails).primaryEmail) : null,
        sinFingerprint: typeof data.sinFingerprint === 'string' ? data.sinFingerprint : null,
      });
      return { createPerson: { id: data.id } };
    }
    if (key === 'updateExtractedDocuments' && 'attachOutcome' in data) {
      // #1016: the outcome code, kept apart from the link writes
      const found = outcomeTarget(state.documents, args.filter);
      if (found === undefined) return { updateExtractedDocuments: [] };
      outcomes.push(data.attachOutcome === null ? 'cleared' : String(data.attachOutcome));
      found.attachOutcome = data.attachOutcome === null ? null : String(data.attachOutcome);
      return { updateExtractedDocuments: [{ id: found.id }] };
    }
    if (key === 'updateExtractedDocuments') {
      writes.push(data.clientSetBy === null ? 'clearClientSetBy' : 'linkDocument');
      const [first, ...rest] = (record(args.filter).and ?? []) as Condition[];
      const found = state.documents.get(String(record(first.id).eq));
      if (found !== undefined && linkedMeanwhile !== undefined && data.clientSetBy !== null) found.personId = linkedMeanwhile;
      if (found === undefined || !rest.every((condition) => holds(found, condition))) return { updateExtractedDocuments: [] };
      Object.assign(found, data);
      if (linkThrows) throw new Error('socket hang up');
      return { updateExtractedDocuments: [{ id: found.id }] };
    }
    if (key === 'updatePeople') {
      writes.push('updatePerson');
      const [first] = (record(args.filter).and ?? []) as Condition[];
      const person = state.people.find((item) => item.id === record(first.id).eq);
      if (person === undefined) return { updatePeople: [] };
      const name = record(data.name);
      if (data.name !== undefined && person.firstName === '' && person.lastName === '') Object.assign(person, { firstName: name.firstName, lastName: name.lastName });
      else if (data.emails !== undefined && person.primaryEmail === null) person.primaryEmail = String(record(data.emails).primaryEmail);
      else if (data.dateOfBirth !== undefined && person.dateOfBirth === null) person.dateOfBirth = String(data.dateOfBirth);
      else return { updatePeople: [] };
      return { updatePeople: [{ id: person.id }] };
    }
    throw new Error(`unexpected mutation ${key}`);
  };

  const client: Client = { query, mutation };
  // const dependencies: AttachEngineDependencies = attachEngineDependenciesWith(client, sealKey);
  // #1253: the engine as it runs with its families switched on; the demo's real settings have them off
  const dependencies: AttachEngineDependencies = attachEngineDependenciesWith(client, sealKey, SETTINGS_SWITCHED_ON);
  return { state, writes, outcomes, client, dependencies };
};

export const clientOnSin = (n: number, change: Partial<FakePerson> = {}, fingerprint = FILER): FakePerson => ({
  id: id(n),
  firstName: 'Avery',
  lastName: 'Testcase',
  dateOfBirth: null,
  primaryEmail: null,
  sinFingerprint: sealedOn(id(n), fingerprint),
  ...change,
});
