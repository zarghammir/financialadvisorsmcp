import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createTwentyStore, QUERY_MAX_RECORDS, type Shape } from './twenty-store.ts';

// #535: the chain's fake Twenty must throw on what it does not know, never ignore it: an ignored
// filter would pass a missing check silently, the bug class the chain test is for.
const shape = (singular: string, plural: string, types: Record<string, string>, extra: Partial<Shape> = {}): Shape => ({
  singular,
  plural,
  fields: new Set(Object.keys(types)),
  types: new Map(Object.entries(types)),
  options: new Map(),
  relations: new Map(),
  fileFields: new Set<string>(),
  ...extra,
});
const PEOPLE = shape(
  'person',
  'people',
  { name: 'FULL_NAME', emails: 'EMAILS', city: 'TEXT', status: 'SELECT', age: 'NUMBER', companyId: 'RELATION_ID' },
  { options: new Map([['status', new Set(['ACTIVE', 'LEFT'])]]), relations: new Map([['company', 'companies']]) },
);
const COMPANIES = shape('company', 'companies', { name: 'TEXT' });
const store = () => {
  const twenty = createTwentyStore([PEOPLE, COMPANIES], (fileId) => `file/${fileId}`);
  twenty.insert('people', { name: { firstName: 'Avery', lastName: 'Testcase' }, city: 'Victoria' });
  twenty.insert('people', { name: { firstName: 'Blair', lastName: 'Testcase' }, city: null });
  return twenty;
};
const list = (filter: unknown, children = 'edges{node{id}}') =>
  store().answer({ query: `query ($v1:PersonFilterInput){people(filter:$v1){${children}}}`, variables: { v1: filter } }, undefined) as {
    people: { edges: unknown[]; totalCount?: number };
  };

describe('the chain store (#535)', () => {
  it('filters as Twenty does, nulls included', () => {
    assert.equal(list({ city: { eq: 'Victoria' } }).people.edges.length, 1);
    assert.equal(list({ city: { neq: 'Victoria' } }).people.edges.length, 0);
    assert.equal(list({ city: { is: 'NULL' } }).people.edges.length, 1);
    assert.equal(list({ not: { city: { eq: 'Victoria' } } }).people.edges.length, 0);
    assert.equal(list({ name: { firstName: { in: ['Avery', 'Blair'] } } }).people.edges.length, 2);
    assert.equal(list({ or: [{ city: { eq: 'Victoria' } }, { city: { is: 'NULL' } }] }, 'totalCount').people.totalCount, 2);
    // ilike as Postgres reads it: case ignored, % and _ wild, everything else literal
    assert.equal(list({ city: { ilike: '%vic%' } }).people.edges.length, 1);
    assert.equal(list({ city: { ilike: 'vic' } }).people.edges.length, 0);
    assert.equal(list({ city: { ilike: 'V_ctoria' } }).people.edges.length, 1);
    assert.equal(list({ city: { ilike: 'V.ctoria' } }).people.edges.length, 0);
    assert.equal(list({ city: { ilike: 'Victoria\\%' } }).people.edges.length, 0);
  });

  it('throws on an operator, field, sub-field, argument, child or operation it does not know', () => {
    assert.throws(() => list({ city: { like: '%V%' } }), /has no sub-field like/);
    assert.throws(() => list({ town: { eq: 'Victoria' } }), /person has no field town/);
    assert.throws(() => list({ name: { middleName: { eq: 'A' } } }), /name has no sub-field middleName/);
    assert.throws(() => list({ city: 'Victoria' }), /city needs operators/);
    assert.throws(() => list({ city: { is: 'EMPTY' } }), /unknown is EMPTY/);
    assert.throws(() => list({ city: { eq: 'Victoria', like: '%V%' } }), /unknown filter operator like/);
    assert.throws(() => list({}, 'edges{node{town}}'), /person has no field town/);
    assert.throws(() => list({}, 'sumTown'), /person has no field town/);
    assert.throws(() => list({}, 'nodes{id}'), /a list has no nodes/);
    assert.throws(() => store().answer({ query: 'query ($v1:Int){people(last:$v1){totalCount}}', variables: { v1: 1 } }, undefined), /people takes no last/);
    assert.throws(() => store().answer({ query: 'mutation ($v1:ID!){mergePeople(id:$v1){id}}', variables: { v1: 'x' } }, undefined), /no operation mergePeople/);
  });

  // CR-one's list: each a call Twenty's GraphQL layer or its foreign keys refuse.
  const write = (data: unknown) =>
    store().answer({ query: 'mutation ($v1:PersonCreateInput){createPerson(data:$v1){id}}', variables: { v1: data } }, undefined);
  const mutate = (query: string, variables: Record<string, unknown>) => store().answer({ query, variables }, undefined);

  it('takes a SELECT value only from the field’s options, in a filter and in a write', () => {
    assert.throws(() => list({ status: { eq: 'GONE' } }), /person.status has no option GONE/);
    assert.throws(() => list({ status: { in: ['ACTIVE', 'GONE'] } }), /person.status has no option GONE/);
    assert.throws(() => write({ status: 'GONE' }), /person.status has no option GONE/);
    assert.equal(list({ status: { in: ['ACTIVE', 'LEFT'] } }).people.edges.length, 0);
    assert.ok(write({ status: 'LEFT' }));
  });

  it('gives each composite its own sub-fields, and no bare operator', () => {
    assert.throws(() => list({ emails: { firstName: { eq: 'A' } } }), /emails has no sub-field firstName/);
    assert.throws(() => list({ name: { eq: 'Avery' } }), /name is composite: eq needs a sub-field/);
    assert.throws(() => list({ city: { firstName: { eq: 'A' } } }), /city has no sub-field firstName/);
    assert.throws(() => write({ emails: { primaryEmal: 'a@example.test' } }), /emails has no sub-field primaryEmal/);
    assert.ok(write({ emails: { primaryEmail: 'a@example.test' } }));
  });

  it('needs a filter to update or delete many, and data to update', () => {
    assert.throws(() => mutate('mutation ($v1:PersonUpdateInput){updatePeople(data:$v1){id}}', { v1: { city: 'X' } }), /updatePeople needs a filter/);
    assert.throws(() => mutate('mutation ($v1:PersonFilterInput){deletePeople(filter:$v1){id}}', {}), /deletePeople needs a filter/);
    assert.throws(() => mutate('mutation ($v1:PersonFilterInput){updatePeople(filter:$v1){id}}', { v1: { city: { eq: 'X' } } }), /updatePeople needs data/);
  });

  it('takes only a number in a NUMBER field and only text in a TEXT field', () => {
    assert.throws(() => write({ age: '42' }), /person.age needs a number/);
    assert.throws(() => list({ age: { gt: '40' } }), /person.age needs a number/);
    assert.throws(() => write({ city: 42 }), /person.city needs text/);
    assert.ok(write({ age: 42, city: null }));
  });

  it('writes a relation id only when it points at a record, and filters on any id', () => {
    assert.throws(() => write({ companyId: '00000000-0000-4000-8000-000000000000' }), /person.companyId points at no companies/);
    const twenty = store();
    const company = twenty.insert('companies', { name: 'Testcase Ltd' });
    assert.ok(twenty.answer({ query: 'mutation ($v1:PersonCreateInput){createPerson(data:$v1){id}}', variables: { v1: { companyId: company.id } } }, undefined));
    assert.equal(list({ companyId: { eq: '00000000-0000-4000-8000-000000000000' } }).people.edges.length, 0);
  });

  it('cuts first to Twenty’s 200, as the server does', () => {
    const twenty = createTwentyStore([PEOPLE, COMPANIES], (fileId) => `file/${fileId}`);
    for (let n = 0; n < QUERY_MAX_RECORDS + 5; n += 1) twenty.insert('people', { city: `C${n}` });
    const page = (first: number) =>
      (twenty.answer({ query: 'query ($v1:Int){people(first:$v1){edges{node{id}},pageInfo{hasNextPage}}}', variables: { v1: first } }, undefined) as {
        people: { edges: unknown[]; pageInfo: { hasNextPage: boolean } };
      }).people;
    assert.equal(page(500).edges.length, QUERY_MAX_RECORDS);
    assert.equal(page(500).pageInfo.hasNextPage, true);
    assert.equal(page(10).edges.length, 10);
  });
});

describe('relations with explicit join columns', () => {
  const customStore = () => {
    const twenty = createTwentyStore([
    shape('person', 'people', { name: 'TEXT' }),
    shape('familyTie', 'familyTies', { familyTieConfirmedById: 'RELATION_ID' }, {
      relations: new Map([['confirmedBy', 'people']]),
      relationJoinColumns: new Map([['confirmedBy', 'familyTieConfirmedById']]),
    } as Partial<Shape>),
    ], (fileId) => `file/${fileId}`);
    twenty.tables.get('people')!.push({ id: 'person-one', name: 'Synthetic confirmer' });
    twenty.tables.get('familyTies')!.push({ id: 'tie-one', familyTieConfirmedById: 'person-one' });
    return twenty;
  };

  it('reads the target from its configured join column', () => {
    const result = customStore().answer({ query: 'query{familyTies{edges{node{confirmedBy{id,name}}}}}' }, undefined) as { familyTies: { edges: { node: { confirmedBy: { id: string } } }[] } };
    assert.equal(result.familyTies.edges[0].node.confirmedBy.id, 'person-one');
  });

  it('accepts an existing target and rejects a missing target on write', () => {
    const write = (id: string) => customStore().answer({ query: 'mutation($data:FamilyTieCreateInput!){createFamilyTie(data:$data){id}}', variables: { data: { familyTieConfirmedById: id } } }, undefined);
    assert.ok(write('person-one'));
    assert.throws(() => write('person-missing'), /points at no people/);
  });
});
