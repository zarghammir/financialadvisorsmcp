import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } from 'twenty-sdk/define';

import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { type ObjectPermission } from '../../company/role-may-confirm-company.ts';
import { type Client } from '../../company/twenty-company-dependencies.ts';
import { PERSON_OBJECT_UNIVERSAL_IDENTIFIER, type PersonConfirmObjects, roleMayConfirmPerson } from '../role-may-confirm-person.ts';
import { attachPersonDependenciesWith, PERSON_FIELDS, personDependenciesWith } from '../twenty-person-dependencies.ts';
import { BIRTH_DATE, EMAIL } from './person-fakes.ts';

const clientAnswering = (answer: (request: unknown) => unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer(request);
  };
  const client: Client = { query: respond, mutation: respond };
  return { requests, client };
};

const NO_PERSON = { personId: { is: 'NULL' } };
const allowed = async () => true;
const dependenciesOn = (client: Client) => personDependenciesWith(client, client, allowed, undefined);

describe('person reads and writes on Twenty (#531)', () => {
  it('reads each person’s name, email and date of birth, the fields the match needs', async () => {
    const node = { id: id(1), name: { firstName: 'Avery', lastName: 'Testcase' }, emails: { primaryEmail: EMAIL }, dateOfBirth: BIRTH_DATE };
    const { requests, client } = clientAnswering(() => ({ people: { edges: [{ node }], pageInfo: { hasNextPage: false } } }));
    assert.deepEqual(await dependenciesOn(client).loadPersonAsCaller(id(1)), {
      id: id(1),
      firstName: 'Avery',
      lastName: 'Testcase',
      dateOfBirth: BIRTH_DATE,
      primaryEmail: EMAIL,
    });
    assert.deepEqual((requests[0] as { people: { edges: unknown } }).people.edges, { node: PERSON_FIELDS });
  });

  it('creates with only the values it has', async () => {
    const { requests, client } = clientAnswering(() => ({ createPerson: { id: id(2) } }));
    const dependencies = dependenciesOn(client);
    assert.equal(await dependencies.createPerson({ firstName: 'Avery', lastName: 'Testcase', email: null, dateOfBirth: BIRTH_DATE }), id(2));
    assert.deepEqual(requests[0], {
      createPerson: { __args: { data: { name: { firstName: 'Avery', lastName: 'Testcase' }, dateOfBirth: BIRTH_DATE } }, id: true },
    });
  });

  it('links only a document that still has no person', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedDocuments: [] }));
    assert.equal(await dependenciesOn(client).linkDocument(DOCUMENT_ID, id(2)), false);
    assert.deepEqual(requests[0], {
      updateExtractedDocuments: { __args: { filter: { and: [{ id: { eq: DOCUMENT_ID } }, NO_PERSON] }, data: { personId: id(2), clientSetBy: 'ADVISOR' } }, id: true },
    });
  });

  it('fills each field in its own write, filtered on that field still being empty', async () => {
    const { requests, client } = clientAnswering(() => ({ updatePeople: [{ id: id(2) }] }));
    const patch = { name: { firstName: 'Avery', lastName: 'Testcase' }, email: EMAIL, dateOfBirth: BIRTH_DATE };
    assert.equal(await dependenciesOn(client).updatePerson(id(2), patch), true);
    const filters = requests.map((request) => (request as { updatePeople: { __args: { filter: { and: unknown[] } } } }).updatePeople.__args.filter.and[1]);
    assert.deepEqual(filters, [
      {
        and: [
          { or: [{ name: { firstName: { is: 'NULL' } } }, { name: { firstName: { eq: '' } } }] },
          { or: [{ name: { lastName: { is: 'NULL' } } }, { name: { lastName: { eq: '' } } }] },
        ],
      },
      { or: [{ emails: { primaryEmail: { is: 'NULL' } } }, { emails: { primaryEmail: { eq: '' } } }] },
      { dateOfBirth: { is: 'NULL' } },
    ]);
  });

  it('says a fill did not land when a value was typed in meanwhile', async () => {
    const { client } = clientAnswering(() => ({ updatePeople: [] }));
    assert.equal(await dependenciesOn(client).updatePerson(id(2), { dateOfBirth: BIRTH_DATE }), false);
  });

  // #671: fingerprints are read and written as the application, never as the caller.
  const callerRefuses: Client = {
    query: async () => {
      throw new Error('caller');
    },
    mutation: async () => {
      throw new Error('caller');
    },
  };
  const SEALED = `${'a'.repeat(8)}.${'b'.repeat(64)}.${'c'.repeat(64)}`;

  it('reads a document’s fingerprint as the application', async () => {
    const node = { id: DOCUMENT_ID, sinFingerprint: SEALED };
    const { requests, client } = clientAnswering(() => ({ extractedDocuments: { edges: [{ node }] } }));
    const dependencies = personDependenciesWith(callerRefuses, client, allowed, undefined);
    assert.equal(await dependencies.readDocumentFingerprint(DOCUMENT_ID), SEALED);
    assert.deepEqual(requests[0], {
      extractedDocuments: { __args: { filter: { id: { eq: DOCUMENT_ID } }, first: 1 }, edges: { node: { id: true, sinFingerprint: true } } },
    });
    const other = clientAnswering(() => ({ extractedDocuments: { edges: [{ node: { ...node, id: id(9) } }] } }));
    assert.equal(await personDependenciesWith(callerRefuses, other.client, allowed, undefined).readDocumentFingerprint(DOCUMENT_ID), null);
  });

  it('reads only the asked-for people’s fingerprints, in pages, as the application', async () => {
    const personIds = Array.from({ length: 450 }, (_, n) => id(1000 + n));
    const { requests, client } = clientAnswering(() => ({
      people: {
        edges: [
          { node: { id: id(1000), sinFingerprint: SEALED } },
          { node: { id: id(1001), sinFingerprint: '  ' } },
          { node: { id: id(5), sinFingerprint: SEALED } },
        ],
      },
    }));
    const found = await personDependenciesWith(callerRefuses, client, allowed, undefined).readPeopleFingerprints(personIds);
    assert.deepEqual([...found], [[id(1000), SEALED]]);
    const filters = requests.map((request) => (request as { people: { __args: { filter: { and: [{ id: { in: string[] } }, unknown] }; first: number } } }).people.__args);
    assert.deepEqual(filters.map(({ filter, first }) => [filter.and[0].id.in.length, first]), [[200, 200], [200, 200], [50, 50]]);
    assert.deepEqual(filters[0].filter.and[1], { sinFingerprint: { is: 'NOT_NULL' } });
  });

  it('writes a person’s fingerprint only while the person has none', async () => {
    const { requests, client } = clientAnswering(() => ({ updatePeople: [] }));
    assert.equal(await personDependenciesWith(callerRefuses, client, allowed, undefined).writePersonFingerprint(id(2), SEALED), false);
    assert.deepEqual(requests[0], {
      updatePeople: {
        __args: {
          filter: { and: [{ id: { eq: id(2) } }, { or: [{ sinFingerprint: { is: 'NULL' } }, { sinFingerprint: { eq: '' } }] }] },
          data: { sinFingerprint: SEALED },
        },
        id: true,
      },
    });
  });

  // #779: Twenty returns at most 200 rows a page, so a document's facts page past 200.
  it('pages a document’s person facts past 200 until there is no next page', async () => {
    const fact = (n: number) => ({ id: id(2000 + n), fieldName: 't1.first_name', status: 'APPROVED', subject: 'HOLDER' });
    const pageOf = (start: number, end: number, total: number) => ({
      extractedFacts: {
        edges: Array.from({ length: end - start }, (_, n) => ({ node: fact(start + n) })),
        pageInfo: { hasNextPage: end < total, endCursor: String(end) },
      },
    });
    const answering = (total: number) =>
      clientAnswering((request) => {
        const { first, after } = (request as { extractedFacts: { __args: { first: number; after?: string } } }).extractedFacts.__args;
        const start = after === undefined ? 0 : Number(after);
        return pageOf(start, Math.min(start + Math.min(first, 200), total), total);
      });
    const { requests, client } = answering(203);
    const listed = await dependenciesOn(client).listPersonFactsAsCaller(DOCUMENT_ID);
    assert.equal(listed?.facts.length, 203);
    assert.equal(listed?.complete, true);
    const asked = requests.map((request) => (request as { extractedFacts: { __args: { first: number; after?: string } } }).extractedFacts.__args);
    assert.deepEqual(asked.map(({ first, after }) => [first, after]), [[200, undefined], [200, '200']]);
    const endless = await dependenciesOn(answering(5000).client).listPersonFactsAsCaller(DOCUMENT_ID);
    assert.deepEqual([endless?.facts.length, endless?.complete], [1000, false]);
  });

  it('moves a fact only while it is still this document’s holder fact and the old the team’s (or nobody’s), and lists only those', async () => {
    const { requests, client } = clientAnswering(() => ({ updateExtractedFacts: [{ id: id(3) }], extractedFacts: { edges: [] } }));
    const attach = attachPersonDependenciesWith(client);
    assert.equal(await attach.setFactPerson(id(3), DOCUMENT_ID, null, id(2)), true);
    assert.equal(await attach.setFactPerson(id(3), DOCUMENT_ID, id(1), id(2)), true);
    await attach.listHolderFacts(DOCUMENT_ID, id(1), 200);
    const noCompany = { companyId: { is: 'NULL' } };
    const holderOfDocument = [{ extractedDocumentId: { eq: DOCUMENT_ID } }, { subject: { in: ['HOLDER'] } }];
    const write = (owner: unknown) => ({
      updateExtractedFacts: {
        __args: { filter: { and: [{ id: { eq: id(3) } }, ...holderOfDocument, owner, noCompany] }, data: { personId: id(2) } },
        id: true,
      },
    });
    assert.deepEqual(requests[0], write(NO_PERSON));
    assert.deepEqual(requests[1], write({ personId: { eq: id(1) } }));
    assert.deepEqual((requests[2] as { extractedFacts: { __args: { filter: unknown } } }).extractedFacts.__args.filter, {
      and: [...holderOfDocument, { personId: { eq: id(1) } }, noCompany],
    });
  });

  it('finds one holder fact’s owner outside the given people, counting an owner-less fact as one', async () => {
    const answers = [{ edges: [{ node: { id: id(3), personId: id(1) } }] }, { edges: [{ node: { id: id(3), personId: null } }] }, { edges: [] }];
    const { requests, client } = clientAnswering(() => ({ extractedFacts: answers.shift() }));
    const attach = attachPersonDependenciesWith(client);
    assert.equal(await attach.findHolderFactOwner(DOCUMENT_ID, [id(2)]), id(1));
    assert.equal(await attach.findHolderFactOwner(DOCUMENT_ID, [id(2), id(1)]), null);
    assert.equal(await attach.findHolderFactOwner(DOCUMENT_ID, [id(2), id(1)]), undefined);
    assert.deepEqual((requests[1] as { extractedFacts: { __args: unknown } }).extractedFacts.__args, {
      filter: {
        and: [
          { extractedDocumentId: { eq: DOCUMENT_ID } },
          { subject: { in: ['HOLDER'] } },
          { companyId: { is: 'NULL' } },
          { or: [NO_PERSON, { not: { personId: { in: [id(2), id(1)] } } }] },
        ],
      },
      first: 1,
    });
  });
});

const OBJECTS: PersonConfirmObjects = {
  document: { id: 'document-object', fieldsList: [{ id: 'document-person', name: 'person' }] },
  fact: { id: 'fact-object', fieldsList: [{ id: 'fact-person', name: 'person' }] },
  person: {
    id: 'person-object',
    fieldsList: [
      { id: 'person-name', name: 'name' },
      { id: 'person-emails', name: 'emails' },
      { id: 'person-date-of-birth', name: 'dateOfBirth' },
    ],
  },
};

const allowedOn = (objectMetadataId: string): ObjectPermission => ({
  objectMetadataId,
  canReadAllRecords: true,
  canCreateAllRecords: true,
  canUpdateAllRecords: true,
  uneditableFields: [],
});

const FULL = ['document-object', 'fact-object', 'person-object'].map(allowedOn);
const changed = (objectMetadataId: string, change: Partial<ObjectPermission>) =>
  FULL.map((permission) => (permission.objectMetadataId === objectMetadataId ? { ...permission, ...change } : permission));

describe('who may confirm a document’s person (#531)', () => {
  it('looks for the standard person object by the SDK’s id', () => {
    assert.equal(PERSON_OBJECT_UNIVERSAL_IDENTIFIER, STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS.person.universalIdentifier);
  });

  it('allows a role that updates documents, facts and people, and refuses one missing any of them', () => {
    for (const kind of ['create', 'link'] as const) assert.equal(roleMayConfirmPerson(OBJECTS, FULL, kind), true, kind);
    for (const missing of ['document-object', 'fact-object', 'person-object']) {
      assert.equal(roleMayConfirmPerson(OBJECTS, changed(missing, { canUpdateAllRecords: false }), 'link'), false, missing);
    }
    assert.equal(roleMayConfirmPerson({ ...OBJECTS, person: undefined }, FULL, 'link'), false);
  });

  it('needs every person read, create for a create, and an editable date of birth', () => {
    assert.equal(roleMayConfirmPerson(OBJECTS, changed('person-object', { canReadAllRecords: false }), 'link'), false);
    assert.equal(roleMayConfirmPerson(OBJECTS, changed('person-object', { canCreateAllRecords: false }), 'create'), false);
    assert.equal(roleMayConfirmPerson(OBJECTS, changed('person-object', { canCreateAllRecords: false }), 'link'), true);
    assert.equal(roleMayConfirmPerson(OBJECTS, changed('person-object', { uneditableFields: ['person-date-of-birth'] }), 'link'), false);
  });
});
