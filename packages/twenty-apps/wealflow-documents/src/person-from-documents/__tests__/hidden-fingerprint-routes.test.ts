import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ADVISOR, DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { type Client } from '../../company/twenty-company-dependencies.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { readSealedFingerprint, sealFingerprint, type SinFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { handleConfirmPersonRequest, handlePersonMatchesRequest } from '../handle-person-request.ts';
import { personDependenciesWith } from '../twenty-person-dependencies.ts';
import { type FakePersonFact, FIRST_NAME, LAST_NAME, noaFacts, t1Facts } from './person-fakes.ts';

// Made-up fingerprints, letters only; they stand for a SIN the reader saw.
const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
const SOMEONE_ELSE: SinFingerprint = { ...FILER, hash: 'ba'.repeat(32) };
const sealedOn = (recordId: string, fingerprint: SinFingerprint) => sealFingerprint(recordId, fingerprint, TEST_SEAL_KEY);
const HIDDEN = 'sinFingerprint';

type Row = Record<string, unknown>;
type Request = Record<string, { __args: { filter?: Row; data?: Row } } & Row>;

const idsIn = (filter: Row | undefined): string[] | undefined => {
  if (filter === undefined) return undefined;
  const clauses = Array.isArray(filter.and) ? (filter.and as Row[]) : [filter];
  const byId = clauses.map((clause) => clause.id as { eq?: string; in?: string[] } | undefined).find((clause) => clause !== undefined);
  return byId === undefined ? undefined : (byId.in ?? (byId.eq === undefined ? [] : [byId.eq]));
};

// Twenty with #918 on: a request from the signed-in caller that names the fingerprint is refused whole,
// as a select, a filter or a write. Only the application's own client gets it.
const twentyHidingFingerprints = ({
  family,
  facts,
  documentFingerprint,
  personFingerprints = {},
}: {
  family: string;
  facts: FakePersonFact[];
  documentFingerprint: string | null;
  personFingerprints?: Record<string, string>;
}) => {
  const document: Row = { id: DOCUMENT_ID, documentFamily: family, status: 'READY', personId: null, [HIDDEN]: documentFingerprint };
  const people: Row[] = [1, 2].map((n) => ({
    id: id(n),
    name: { firstName: FIRST_NAME, lastName: LAST_NAME },
    emails: { primaryEmail: null },
    dateOfBirth: null,
    [HIDDEN]: personFingerprints[id(n)] ?? null,
  }));
  const asked: { who: 'caller' | 'application'; request: string }[] = [];

  const shown = (row: Row, selection: Row) => Object.fromEntries(Object.keys(selection).map((key) => [key, row[key]]));
  const list = (rows: Row[], selection: { edges: { node: Row } }) => ({
    edges: rows.map((row) => ({ node: shown(row, selection.edges.node) })),
    pageInfo: { hasNextPage: false, endCursor: null },
  });

  const answer = (request: Request): Row => {
    if (request.extractedDocuments !== undefined) {
      const ids = idsIn(request.extractedDocuments.__args.filter);
      return { extractedDocuments: list(ids?.includes(DOCUMENT_ID) ? [document] : [], request.extractedDocuments as never) };
    }
    if (request.extractedFacts !== undefined) return { extractedFacts: list(facts, request.extractedFacts as never) };
    if (request.people !== undefined) {
      const { filter } = request.people.__args;
      const ids = idsIn(filter);
      const mustHold = JSON.stringify(filter ?? {}).includes('NOT_NULL');
      const rows = people.filter((person) => (ids === undefined || ids.includes(person.id as string)) && (!mustHold || person[HIDDEN] !== null));
      return { people: list(rows, request.people as never) };
    }
    if (request.updateExtractedDocuments !== undefined) {
      if (document.personId !== null) return { updateExtractedDocuments: [] };
      Object.assign(document, request.updateExtractedDocuments.__args.data);
      return { updateExtractedDocuments: [{ id: DOCUMENT_ID }] };
    }
    if (request.updatePeople !== undefined) {
      const { filter, data } = request.updatePeople.__args;
      const person = people.find((item) => idsIn(filter)?.includes(item.id as string));
      // The write's own "only while empty" filter decides; a write without it would overwrite.
      const onlyWhileEmpty = JSON.stringify(filter ?? {}).includes(HIDDEN);
      const blocked = onlyWhileEmpty && person !== undefined && ![null, ''].includes(person[HIDDEN] as string | null);
      if (person === undefined || blocked) return { updatePeople: [] };
      Object.assign(person, data);
      return { updatePeople: [{ id: person.id }] };
    }
    throw new Error('unexpected request');
  };

  const clientFor = (who: 'caller' | 'application'): Client => {
    const respond = async (request: never) => {
      const text = JSON.stringify(request);
      asked.push({ who, request: text });
      if (who === 'caller' && text.includes(HIDDEN)) throw new Error('FORBIDDEN');
      return answer(request as Request);
    };
    return { query: respond, mutation: respond };
  };

  const dependencies = personDependenciesWith(clientFor('caller'), clientFor('application'), async () => true, TEST_SEAL_KEY);
  const namedBy = (who: 'caller' | 'application') => asked.filter((item) => item.who === who && item.request.includes(HIDDEN)).length;
  return { dependencies, document, people, asked, namedBy };
};

type Workspace = ReturnType<typeof twentyHidingFingerprints>;
const matches = (workspace: Workspace) =>
  handlePersonMatchesRequest({ body: { documentId: DOCUMENT_ID }, actorId: ADVISOR, dependencies: workspace.dependencies });
const link = (workspace: Workspace, personId: string) =>
  handleConfirmPersonRequest({ body: { documentId: DOCUMENT_ID, link: personId }, actorId: ADVISOR, dependencies: workspace.dependencies });
const carriesNoFingerprint = (answer: unknown) => {
  const text = JSON.stringify(answer);
  assert.ok(!text.includes(FILER.hash) && !text.includes(SOMEONE_ELSE.hash) && !text.includes(HIDDEN));
};

describe('the person routes when no signed-in caller can read the fingerprint (#918)', () => {
  it('a second document still finds "Same person" by fingerprint, under another name', async () => {
    const workspace = twentyHidingFingerprints({
      family: 'NOA',
      facts: noaFacts('OTHERNAME, Jordan'),
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [id(1)]: sealedOn(id(1), FILER), [id(2)]: sealedOn(id(2), SOMEONE_ELSE) },
    });
    const response = await matches(workspace);
    assert.ok(response.ok, JSON.stringify(response));
    assert.deepEqual(response.matches, [{ personId: id(1), displayName: `${FIRST_NAME} ${LAST_NAME}`, level: 'strong', matchedFacts: ['sin'] }]);
    carriesNoFingerprint(response);
    // The caller was asked for the document, the facts and the people, and never for the fingerprint.
    assert.ok(workspace.asked.filter((item) => item.who === 'caller').length >= 3);
    assert.equal(workspace.namedBy('caller'), 0);
    assert.equal(workspace.namedBy('application'), 2);
  });

  it('linking stores the fingerprint on a person who has none, sealed to that person', async () => {
    const workspace = twentyHidingFingerprints({ family: 'T1', facts: t1Facts(), documentFingerprint: sealedOn(DOCUMENT_ID, FILER) });
    const response = await link(workspace, id(1));
    assert.ok(response.ok, JSON.stringify(response));
    assert.deepEqual(response.notes, []);
    carriesNoFingerprint(response);
    assert.equal(workspace.document.personId, id(1));
    assert.deepEqual(readSealedFingerprint(id(1), workspace.people[0].sinFingerprint, TEST_SEAL_KEY), FILER);
    assert.equal(workspace.people[1].sinFingerprint, null);
    assert.equal(workspace.namedBy('caller'), 0);
  });

  it('NEGATIVE: linking never replaces a fingerprint the person already holds', async () => {
    const held = sealedOn(id(1), FILER);
    const workspace = twentyHidingFingerprints({
      family: 'T1',
      facts: t1Facts(),
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [id(1)]: held },
    });
    const response = await link(workspace, id(1));
    assert.ok(response.ok, JSON.stringify(response));
    carriesNoFingerprint(response);
    assert.equal(workspace.people[0].sinFingerprint, held);
    assert.equal(workspace.namedBy('caller'), 0);
  });

  it('NEGATIVE: a person holding someone else’s fingerprint is not linked, and nothing is written', async () => {
    const held = sealedOn(id(1), SOMEONE_ELSE);
    const workspace = twentyHidingFingerprints({
      family: 'T1',
      facts: t1Facts(),
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [id(1)]: held },
    });
    const response = await link(workspace, id(1));
    assert.equal(response.ok, false);
    carriesNoFingerprint(response);
    assert.equal(workspace.document.personId, null);
    assert.equal(workspace.people[0].sinFingerprint, held);
    assert.equal(workspace.namedBy('caller'), 0);
  });

  // control: this fake Twenty does refuse a caller who names the field
  it('the stand-in Twenty refuses the caller’s own read of the fingerprint', async () => {
    const workspace = twentyHidingFingerprints({ family: 'T1', facts: t1Facts(), documentFingerprint: sealedOn(DOCUMENT_ID, FILER) });
    const swapped = personDependenciesWith(
      { query: async () => ({}), mutation: async () => ({}) },
      {
        query: async () => {
          throw new Error('FORBIDDEN');
        },
        mutation: async () => ({}),
      },
      async () => true,
      TEST_SEAL_KEY,
    );
    await assert.rejects(() => swapped.readDocumentFingerprint(DOCUMENT_ID), /FORBIDDEN/);
    assert.equal(workspace.namedBy('caller'), 0);
  });
});
