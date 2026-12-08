import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ownersByCompany } from '../../clients/client-companies.ts';
import { id } from '../../company/__tests__/company-fakes.ts';
import { linkOf, PARTY_CLASS_FIELD, PARTY_NAME_FIELD, PARTY_SHARE_FIELD } from '../../company/org-tree-model.ts';
import { BIRTH_DATE, FIRST_NAME, LAST_NAME } from '../../person-from-documents/__tests__/person-fakes.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { readSealedFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { type AttachEvent, autoRecordId, handleAutoAttachEvent, runAttachAndOwners, runAutoAttach, UNLINKED_BY_HAND } from '../attach-engine.ts';
import { attachEngineDependenciesWith } from '../entries.ts';
import { FAMILIES_SWITCHED_ON, SETTINGS_SWITCHED_ON } from './settings-switched-on.ts';
import { personNameIdentity } from '../person-subject.ts';
import {
  dryRunClient,
  handleRecheckAttachRequest,
  listRecheckDocumentsWith,
  MAX_RECHECK_DOCUMENTS,
  NOT_TAKEN_OFF_BY_HAND,
  type RecheckDependencies,
  type RecheckDocument,
} from '../recheck-attach.ts';
import { readsAsPerson } from '../shareholder-people.ts';
import { clientOnSin, type FakeFact, fakeDocument, type FakePerson, fakeTwenty, FILER, unreviewed } from './twenty-fake.ts';

// Synthetic only: made-up names, dates and fingerprints. #1152: one profile per person, by name when
// the SIN can't tell.
const T1_ID = id(61);
const NOA_ID = id(62);
const T2_ID = id(63);
const COMPANY_ID = id(50);
const NAME_ID = autoRecordId('PERSON', personNameIdentity(`${FIRST_NAME} ${LAST_NAME}`), TEST_SEAL_KEY);

const on = (documentId: string, facts: FakeFact[]) =>
  facts.map((fact) => ({ ...fact, id: `${fact.id.slice(0, -4)}${documentId.slice(-2)}${fact.id.slice(-2)}`, extractedDocumentId: documentId }));
const t1 = ({ dateOfBirth }: { dateOfBirth?: string } = {}) =>
  on(T1_ID, [
    unreviewed(1, 't1.first_name', FIRST_NAME),
    unreviewed(2, 't1.last_name', LAST_NAME),
    ...(dateOfBirth !== undefined ? [unreviewed(3, 't1.date_of_birth', dateOfBirth)] : []),
  ]);
const noa = on(NOA_ID, [unreviewed(6, 'noa.taxpayer_name', `${LAST_NAME.toUpperCase()}, ${FIRST_NAME}`)]);
const row = (partyIndex: number, name: string, change: Partial<FakeFact> = {}) =>
  on(T2_ID, [
    unreviewed(20 + partyIndex * 3, PARTY_NAME_FIELD, name, { partyIndex, ...change }),
    unreviewed(21 + partyIndex * 3, PARTY_SHARE_FIELD, '50', { partyIndex }),
    unreviewed(22 + partyIndex * 3, PARTY_CLASS_FIELD, 'Common', { partyIndex }),
  ]);

const T1_DOCUMENT = fakeDocument({ id: T1_ID });
const T1_NO_SIN = fakeDocument({ id: T1_ID, sinFingerprint: null });
const NOA_NO_SIN = fakeDocument({ id: NOA_ID, documentFamily: 'NOA', sinFingerprint: null });
const T2_ON_COMPANY = fakeDocument({ id: T2_ID, documentFamily: 'T2', sinFingerprint: null, companyId: COMPANY_ID, clientSetBy: 'AUTO_ATTACHED' });
const byName = (n: number, change: Partial<FakePerson> = {}): FakePerson => clientOnSin(n, { sinFingerprint: null, ...change });

// The Corporate button's own rule: who owns which company, read from the T2's rows.
const corporateOwners = (twenty: ReturnType<typeof fakeTwenty>, facts: FakeFact[]) =>
  ownersByCompany(
    facts.filter((fact) => fact.extractedDocumentId === T2_ID).map((fact) => ({ ...fact, partyIndex: fact.partyIndex ?? null, pageNumber: null, companyId: COMPANY_ID })),
    { people: twenty.state.people.map(({ id: personId, firstName, lastName }) => ({ id: personId, firstName, lastName })), companies: [] },
  ).get(COMPANY_ID);

describe('one profile per person: T1 and notice (#1152)', () => {
  // owner 24 Nov, again 4 Dec: only a signed-ID match files onto an existing client
  it('makes a profile for a T1, and a notice of that name waits for the advisor', async () => {
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT, NOA_NO_SIN], facts: [...t1(), ...noa] });
    assert.equal((await runAutoAttach(T1_ID, twenty.dependencies)).outcome, 'created');
    assert.deepEqual(await runAutoAttach(NOA_ID, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
    assert.equal(twenty.state.people.length, 1);
    assert.equal(twenty.state.documents.get(NOA_ID)?.personId, null);
  });

  it('makes a profile for a notice, and a T1 of that name waits: its SIN is not on that profile', async () => {
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT, NOA_NO_SIN], facts: [...t1(), ...noa] });
    assert.equal((await runAutoAttach(NOA_ID, twenty.dependencies)).outcome, 'created');
    assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
    assert.equal(twenty.state.people.length, 1);
    assert.equal(twenty.state.documents.get(T1_ID)?.personId, null);
  });

  it('makes one profile when the T1 and the notice run at once, and the notice waits', async () => {
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT, NOA_NO_SIN], facts: [...t1(), ...noa] });
    assert.equal((await runAutoAttach(T1_ID, twenty.dependencies)).outcome, 'created');
    twenty.state.staleOnce = [];
    assert.deepEqual(await runAutoAttach(NOA_ID, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
    assert.equal(twenty.state.people.length, 1);
  });

  it('never attaches by name alone, even when the dates of birth agree', async () => {
    const twenty = fakeTwenty({ documents: [T1_NO_SIN], facts: t1({ dateOfBirth: BIRTH_DATE }), people: [byName(1, { dateOfBirth: BIRTH_DATE })] });
    assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
    assert.deepEqual(twenty.writes, []);
  });

  const WAITS: [string, Parameters<typeof fakeTwenty>[0], string][] = [
    ['two people of the same name', { people: [byName(1), byName(2)] }, 'several_by_name'],
    ['a date of birth that differs', { facts: t1({ dateOfBirth: BIRTH_DATE }), people: [byName(1, { dateOfBirth: '1975-01-01' })] }, 'birth_date_differs'],
    ['a name a word away', { people: [byName(1, { firstName: 'Avery Quinn' })] }, 'similar_name'],
    // CR-1: a dropped middle name would pick between them
    ['the same name with one a word away beside it', { people: [byName(1), byName(2, { firstName: 'Avery Quinn' })] }, 'several_by_name'],
    ['the same, with a SIN nobody holds', { documents: [T1_DOCUMENT], people: [byName(1), byName(2, { firstName: 'Avery Quinn' })] }, 'several_by_name'],
    ['the one of that name holding another SIN', { documents: [T1_DOCUMENT], people: [clientOnSin(1, {}, { ...FILER, hash: 'cd'.repeat(32) })] }, 'identity_differs'],
    ['a held name', { facts: on(T1_ID, [unreviewed(1, 't1.first_name', FIRST_NAME, { holdReason: 'low_confidence' }), unreviewed(2, 't1.last_name', LAST_NAME)]) }, 'name_unsure'],
  ];
  for (const [name, setup, code] of WAITS) {
    it(`waits for ${name}, and writes nothing`, async () => {
      const twenty = fakeTwenty({ documents: [T1_NO_SIN], facts: t1(), ...setup });
      assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'wait', code });
      assert.deepEqual(twenty.writes, []);
    });
  }

  it('keeps the SIN rule first: the SIN on its person attaches, whatever other names hold', async () => {
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT], facts: t1(), people: [clientOnSin(1), byName(2)] });
    assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'attached', recordId: id(1), filled: 0, fillIncomplete: false });
  });

  it('never seals a name into a fingerprint, and stores the SIN one when it makes the person', async () => {
    const byNameOnly = fakeTwenty({ documents: [T1_NO_SIN], facts: t1() });
    await runAutoAttach(T1_ID, byNameOnly.dependencies);
    assert.equal(byNameOnly.state.people[0].sinFingerprint, null);
    const withSin = fakeTwenty({ documents: [T1_DOCUMENT], facts: t1() });
    await runAutoAttach(T1_ID, withSin.dependencies);
    assert.deepEqual(readSealedFingerprint(NAME_ID, withSin.state.people[0].sinFingerprint, TEST_SEAL_KEY), FILER);
  });
});

// Rule of 24 Nov, again 4 Dec: automatic filing onto an existing client only on the signed-ID match.
describe('filing onto an existing client: the signed-ID match only', () => {
  for (const [name, document, facts] of [
    ['a T1 with no SIN fingerprint', T1_NO_SIN, t1()],
    ['a notice', NOA_NO_SIN, noa],
  ] as const) {
    it(`leaves ${name} waiting when only the name matches a client`, async () => {
      const twenty = fakeTwenty({ documents: [document], facts: [...facts], people: [byName(1)] });
      assert.deepEqual(await runAutoAttach(document.id, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
      assert.equal(twenty.state.documents.get(document.id)?.personId, null);
      assert.deepEqual(twenty.writes, []);
      assert.deepEqual(twenty.outcomes, ['waiting:name_only_match']);
    });

    it(`makes a new client for ${name} when nobody matches`, async () => {
      const twenty = fakeTwenty({ documents: [document], facts: [...facts], people: [byName(1, { firstName: 'Jordan', lastName: 'Other' })] });
      assert.equal((await runAutoAttach(document.id, twenty.dependencies)).outcome, 'created');
      assert.equal(twenty.state.people.length, 2);
      assert.equal(twenty.state.documents.get(document.id)?.personId, NAME_ID);
    });
  }

  it('files a T1 onto the client holding its SIN fingerprint', async () => {
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT], facts: t1(), people: [clientOnSin(1)] });
    assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'attached', recordId: id(1), filled: 0, fillIncomplete: false });
    assert.equal(twenty.state.documents.get(T1_ID)?.personId, id(1));
  });
});

describe('one profile per person: T2 shareholders (#1152)', () => {
  it('gives a T1 person who holds T2 shares the Corporate button, and makes nobody new', async () => {
    const facts = [...t1(), ...row(0, `${LAST_NAME.toUpperCase()} ${FIRST_NAME.toUpperCase()}`)];
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT, T2_ON_COMPANY], facts });
    await runAutoAttach(T1_ID, twenty.dependencies);
    const { shareholders } = await runAttachAndOwners(T2_ID, twenty.dependencies);
    assert.deepEqual(shareholders, { outcome: 'done', linked: 1, companies: 0, created: [], waits: [] });
    assert.deepEqual(corporateOwners(twenty, facts), [NAME_ID]);
    assert.equal(twenty.state.people.length, 1);
  });

  it('makes a person for a shareholder nobody has, and a later T1 of that name waits for the advisor', async () => {
    const facts = [...t1(), ...row(0, `${FIRST_NAME} ${LAST_NAME}`)];
    const twenty = fakeTwenty({ documents: [T1_DOCUMENT, T2_ON_COMPANY], facts });
    assert.deepEqual((await runAttachAndOwners(T2_ID, twenty.dependencies)).shareholders, { outcome: 'done', linked: 0, companies: 0, created: [NAME_ID], waits: [] });
    assert.deepEqual(corporateOwners(twenty, facts), [NAME_ID]);
    assert.deepEqual(await runAutoAttach(T1_ID, twenty.dependencies), { outcome: 'wait', code: 'name_only_match' });
    assert.equal(twenty.state.people.length, 1);
  });

  it('never makes a company from a shareholder line, and links one only by its exact single name', async () => {
    const facts = row(0, 'Maple Ridge Holdings Ltd.');
    const none = fakeTwenty({ documents: [T2_ON_COMPANY], facts });
    assert.deepEqual((await runAttachAndOwners(T2_ID, none.dependencies)).shareholders, { outcome: 'done', linked: 0, companies: 1, created: [], waits: [] });
    assert.deepEqual(none.writes, []);
    const holder = { name: 'Maple Ridge Holdings Ltd.', numbered: false, root: null };
    assert.deepEqual(linkOf(holder, { people: [], companies: [{ id: id(51), name: 'maple ridge holdings ltd', businessNumber: null }] })?.target, { objectNameSingular: 'company', id: id(51) });
    assert.equal(linkOf(holder, { people: [], companies: [{ id: id(51), name: 'Ridge Maple Holdings Ltd.', businessNumber: null }] }), null);
  });

  it('makes a person only from a row that clearly reads as one', () => {
    for (const name of ['Avery Testcase', 'TESTCASE, AVERY', 'Jean-Paul Testcase', 'Wei Li', 'Mei Ho', 'Lan Ma', 'Avery Lee', 'Avery Q Testcase', 'Avery Tran', 'Arthur Dent']) assert.equal(readsAsPerson(name), true, name);
    const notPeople = [
      'Testcase Family Trust',
      'Testcase Partnership',
      'Testcase Holdings',
      'Maple Ridge Lt',
      'Maple Ridge Lid',
      'Maple Ridge Corpo',
      'Maple Ridge Holdin',
      'Maple RidgeLtd',
      'Testcase & Sons',
      'Testcase 2024',
      'Testcase',
      'The Testcase Estate',
      'Avery and Jordan Testcase',
      'Avery Testcase PC',
      'Avery Testcase P.C.',
      'Testcase Dentistry',
      'Testcase Medicine',
      'Testcase Farms',
    ];
    for (const name of notPeople) assert.equal(readsAsPerson(name), false, name);
  });

  it('leaves a trust row for the advisor, and makes nobody', async () => {
    const twenty = fakeTwenty({ documents: [T2_ON_COMPANY], facts: row(0, 'Testcase Family Trust') });
    assert.deepEqual((await runAttachAndOwners(T2_ID, twenty.dependencies)).shareholders, { outcome: 'done', linked: 0, companies: 0, created: [], waits: ['not_clearly_person'] });
    assert.deepEqual(twenty.writes, []);
  });

  const SHAREHOLDER_WAITS: [string, FakeFact[], FakePerson[], string][] = [
    ['a held name', row(0, `${FIRST_NAME} ${LAST_NAME}`, { holdReason: 'low_confidence' }), [], 'name_unsure'],
    ['two holders of one name on the return', [...row(0, `${FIRST_NAME} ${LAST_NAME}`), ...row(1, `${FIRST_NAME} ${LAST_NAME}`)], [], 'two_on_return'],
    ['two people of that name', row(0, `${FIRST_NAME} ${LAST_NAME}`), [byName(1), byName(2)], 'several_by_name'],
    ['a person a word away', row(0, `${FIRST_NAME} ${LAST_NAME}`), [byName(1, { firstName: 'Avery Quinn' })], 'similar_name'],
  ];
  for (const [name, facts, people, code] of SHAREHOLDER_WAITS) {
    it(`leaves a shareholder for the advisor for ${name}, and makes nobody`, async () => {
      const twenty = fakeTwenty({ documents: [T2_ON_COMPANY], facts, people });
      const { shareholders } = await runAttachAndOwners(T2_ID, twenty.dependencies);
      assert.equal(shareholders?.outcome, 'done');
      assert.ok(shareholders?.outcome === 'done' && shareholders.waits.includes(code as never) && shareholders.created.length === 0);
      assert.deepEqual(twenty.writes, []);
    });
  }

  it('reads no owners of a T2 that is not on a company', async () => {
    const twenty = fakeTwenty({ documents: [{ ...T2_ON_COMPANY, companyId: null, clientSetBy: null }], facts: row(0, `${FIRST_NAME} ${LAST_NAME}`) });
    const shareholders = (await runAttachAndOwners(T2_ID, { ...twenty.dependencies, entries: [] })).shareholders;
    assert.deepEqual(shareholders, { outcome: 'skip', code: 'no_company' });
  });
});

describe('the re-check of READY documents (#1152)', () => {
  const ACTOR = id(90);
  const setup = (documents: RecheckDocument[], twenty: ReturnType<typeof fakeTwenty>, allowed = true) => {
    const asked: Parameters<RecheckDependencies['listDocumentsAsCaller']>[0][] = [];
    const dependencies: RecheckDependencies = {
      callerMayRecheck: async () => allowed,
      // a page from the cursor, which here is the index the page starts at
      listDocumentsAsCaller: async (request, first) => {
        asked.push(request);
        if ('documentIds' in request) return { documents: documents.filter((document) => request.documentIds.includes(document.id)), next: null };
        const start = Number(request.after ?? 0);
        return { documents: documents.slice(start, start + first), next: start + first < documents.length ? String(start + first) : null };
      },
      engineFor: (dryRun) => {
        if (!dryRun) return { dependencies: twenty.dependencies, writes: [] };
        const { client, writes } = dryRunClient(twenty.client);
        // return { dependencies: attachEngineDependenciesWith(client, TEST_SEAL_KEY), writes };
        return { dependencies: attachEngineDependenciesWith(client, TEST_SEAL_KEY, SETTINGS_SWITCHED_ON), writes };
      },
    };
    return { dependencies, asked };
  };
  const LISTED: RecheckDocument[] = [
    { id: T1_ID, family: 'T1', onCompany: false },
    { id: NOA_ID, family: 'NOA', onCompany: false },
    { id: T2_ID, family: 'T2', onCompany: true },
  ];
  const all = () => fakeTwenty({ documents: [T1_DOCUMENT, NOA_NO_SIN, T2_ON_COMPANY], facts: [...t1(), ...noa, ...row(0, `${FIRST_NAME} ${LAST_NAME}`)] });

  it('dry-runs by default: says what it would do and changes nothing', async () => {
    const twenty = all();
    const { dependencies } = setup(LISTED, twenty);
    const answer = await handleRecheckAttachRequest({ body: {}, actorId: ACTOR, dependencies });
    assert.equal(answer.ok, true);
    assert.ok(answer.ok);
    assert.deepEqual(
      answer.rows.map(({ documentId, outcome, recordId, wouldWrite }) => [documentId, outcome, recordId, wouldWrite]),
      [
        [T1_ID, 'created', NAME_ID, ['createPerson', 'updateExtractedDocuments', 'updateExtractedDocuments']],
        // each is judged on the list as it stands, so a dry run says "created" twice for one new person
        [NOA_ID, 'created', NAME_ID, ['createPerson', 'updateExtractedDocuments', 'updateExtractedDocuments']],
        [T2_ID, 'skipped:already_linked', undefined, ['createPerson']],
      ],
    );
    assert.deepEqual(twenty.writes, []);
    assert.deepEqual(twenty.outcomes, []);
    assert.deepEqual(twenty.state.people, []);
    assert.equal(twenty.state.documents.get(T1_ID)?.personId, null);
  });

  it('runs for real only on documents named one by one; the notice of the same name waits', async () => {
    const twenty = all();
    const { dependencies, asked } = setup(LISTED, twenty);
    assert.deepEqual(await handleRecheckAttachRequest({ body: { dryRun: false }, actorId: ACTOR, dependencies }), { ok: false, code: 'list_needed' });
    const answer = await handleRecheckAttachRequest({ body: JSON.stringify({ dryRun: false, documentIds: [T1_ID, NOA_ID, T2_ID] }), actorId: ACTOR, dependencies });
    assert.ok(answer.ok);
    assert.deepEqual(answer.rows.map(({ outcome }) => outcome), ['created', 'waiting:name_only_match', 'skipped:already_linked']);
    assert.deepEqual(answer.rows[2].shareholders, { outcome: 'done', linked: 1, companies: 0, created: [], waits: [] });
    assert.equal(twenty.state.people.length, 1);
    assert.deepEqual(asked, [{ documentIds: [T1_ID, NOA_ID, T2_ID] }]);
    // a T2 already on its company keeps the code its attach left
    assert.deepEqual(twenty.outcomes, ['created', 'waiting:name_only_match']);
  });

  const REFUSALS: [string, unknown, string | null, boolean, string][] = [
    ['no signed-in member', {}, null, true, 'no_member'],
    ['a caller who may not make people and companies', {}, ACTOR, false, 'not_allowed'],
    ['a dry run that is not true or false', { dryRun: 'no' }, ACTOR, true, 'bad_request'],
    ['an id that is not one', { documentIds: ['not-an-id'] }, ACTOR, true, 'bad_request'],
    ['an empty list', { documentIds: [] }, ACTOR, true, 'bad_request'],
    ['one id twice', { documentIds: [T1_ID, T1_ID] }, ACTOR, true, 'bad_request'],
    ['too many', { documentIds: Array.from({ length: MAX_RECHECK_DOCUMENTS + 1 }, (_, n) => id(500 + n)) }, ACTOR, true, 'bad_request'],
    ['a cursor beside named ids', { documentIds: [T1_ID], after: 'abc' }, ACTOR, true, 'bad_request'],
    ['a cursor that is not one', { after: 'not a cursor!' }, ACTOR, true, 'bad_request'],
  ];
  for (const [name, body, actorId, allowed, code] of REFUSALS) {
    it(`refuses ${name}, and reads nothing`, async () => {
      const twenty = all();
      const { dependencies, asked } = setup(LISTED, twenty, allowed);
      assert.deepEqual(await handleRecheckAttachRequest({ body, actorId, dependencies }), { ok: false, code });
      assert.deepEqual(asked, []);
      assert.deepEqual(twenty.writes, []);
    });
  }

  it('says when there are more than one call takes, and the cursor reaches the rest past the waiting ones', async () => {
    const twenty = fakeTwenty({ documents: [] });
    const many = Array.from({ length: MAX_RECHECK_DOCUMENTS + 1 }, (_, n): RecheckDocument => ({ id: id(700 + n), family: 'T1', onCompany: false }));
    const { dependencies } = setup(many, twenty);
    const first = await handleRecheckAttachRequest({ body: {}, actorId: ACTOR, dependencies });
    assert.ok(first.ok);
    assert.equal(first.rows.length, MAX_RECHECK_DOCUMENTS);
    assert.equal(first.more, true);
    const second = await handleRecheckAttachRequest({ body: { after: first.next }, actorId: ACTOR, dependencies });
    assert.ok(second.ok);
    assert.deepEqual(second.rows.map(({ documentId }) => documentId), [id(700 + MAX_RECHECK_DOCUMENTS)]);
    assert.equal(second.more, false);
    assert.equal(second.next, undefined);
  });

  // what the listing asks Twenty: a fake caller that keeps the request and answers one page
  const listedWith = async (request: Parameters<RecheckDependencies['listDocumentsAsCaller']>[0]) => {
    const requests: unknown[] = [];
    const caller = {
      query: async (body: never) => {
        requests.push(body);
        return { extractedDocuments: { edges: [{ node: { id: T1_ID, documentFamily: 'T1', companyId: null } }], pageInfo: { hasNextPage: true, endCursor: 'cursorTwo' } } };
      },
      mutation: async () => {
        throw new Error('the listing never writes');
      },
    };
    // const answer = await listRecheckDocumentsWith(caller)(request, MAX_RECHECK_DOCUMENTS);
    const answer = await listRecheckDocumentsWith(caller, FAMILIES_SWITCHED_ON)(request, MAX_RECHECK_DOCUMENTS);
    const args = (requests[0] as { extractedDocuments: { __args: { filter: { and: unknown[] }; after?: string } } }).extractedDocuments.__args;
    return { answer, args };
  };

  it('leaves out, unless named, a document taken off its client by hand', async () => {
    const { answer, args } = await listedWith({ after: 'cursorOne' });
    assert.equal(args.after, 'cursorOne');
    for (const condition of NOT_TAKEN_OFF_BY_HAND) assert.ok(args.filter.and.some((one) => JSON.stringify(one) === JSON.stringify(condition)));
    assert.ok(JSON.stringify(NOT_TAKEN_OFF_BY_HAND).includes(UNLINKED_BY_HAND));
    assert.deepEqual(answer, { documents: [{ id: T1_ID, family: 'T1', onCompany: false }], next: 'cursorTwo' });
    const named = await listedWith({ documentIds: [T1_ID] });
    assert.ok(!named.args.filter.and.some((one) => JSON.stringify(one).includes('attachOutcome')));
    assert.equal(named.args.after, undefined);
    assert.equal(named.answer.next, null);
  });

  // the listing's own filter, judged the way SQL does: a NULL in eq / in is unknown, and unknown is out
  type Row = Record<string, string | null>;
  const judged = (filter: unknown, row: Row): boolean | null => {
    const [[key, value]] = Object.entries(filter as Record<string, unknown>);
    if (key === 'and') return (value as unknown[]).reduce<boolean | null>((all, one) => { const each = judged(one, row); return all === false || each === false ? false : all === null || each === null ? null : true; }, true);
    if (key === 'or') return (value as unknown[]).reduce<boolean | null>((any, one) => { const each = judged(one, row); return any === true || each === true ? true : any === null || each === null ? null : false; }, false);
    if (key === 'not') { const inner = judged(value, row); return inner === null ? null : !inner; }
    const test = value as { is?: string; eq?: string; in?: string[] };
    const field = row[key] ?? null;
    if (test.is !== undefined) return test.is === 'NULL' ? field === null : field !== null;
    if (field === null) return null;
    return test.eq !== undefined ? field === test.eq : (test.in ?? []).includes(field);
  };

  it('lists a T2 the step put on its company, so its owners are read again, and leaves out what a hand took off', async () => {
    const { args } = await listedWith({ after: undefined });
    const ready = { status: 'READY', personId: null, companyConfirmedAt: null };
    const rows: Array<[string, Row, boolean]> = [
      ['a T2 the step attached, on its company', { ...ready, documentFamily: 'T2', attachOutcome: 'attached', companyId: COMPANY_ID }, true],
      ['a T2 the step made a company for', { ...ready, documentFamily: 'T2', attachOutcome: 'created', companyId: COMPANY_ID }, true],
      ['a T2 the advisor linked', { ...ready, documentFamily: 'T2', attachOutcome: null, companyId: COMPANY_ID, companyConfirmedAt: '2026-11-01' }, true],
      ['a T1 still waiting', { ...ready, documentFamily: 'T1', attachOutcome: 'waiting:several_by_name', companyId: null }, true],
      ['a T1 never tried', { ...ready, documentFamily: 'T1', attachOutcome: null, companyId: null }, true],
      ['a T1 the step attached, its person taken off', { ...ready, documentFamily: 'T1', attachOutcome: 'attached_by_name', companyId: null }, false],
      ['a T1 marked taken off by hand', { ...ready, documentFamily: 'T1', attachOutcome: UNLINKED_BY_HAND, companyId: null }, false],
      ['a T2 the step attached, its company taken off', { ...ready, documentFamily: 'T2', attachOutcome: 'attached', companyId: null }, false],
      ['a T2 the advisor confirmed, then cleared', { ...ready, documentFamily: 'T2', attachOutcome: null, companyId: null, companyConfirmedAt: '2026-11-01' }, false],
      ['a T1 on a person', { ...ready, documentFamily: 'T1', attachOutcome: 'attached', companyId: null, personId: id(1) }, false],
    ];
    for (const [what, row, listed] of rows) assert.equal(judged(args.filter, row) === true, listed, what);
  });

  it('marks a document an advisor takes off its client, and a re-check of it by name still runs', async () => {
    const twenty = fakeTwenty({ documents: [fakeDocument({ id: T1_ID, clientSetBy: null })], facts: t1() });
    const answer = await handleAutoAttachEvent(
      { documentId: T1_ID, status: 'READY', previousStatus: 'READY', personId: null, previousPersonId: id(1), companyId: null, updatedFields: ['personId'] },
      twenty.dependencies,
    );
    assert.deepEqual(answer, { outcome: 'nothing' });
    assert.deepEqual(twenty.outcomes, [UNLINKED_BY_HAND]);
    const moved = await handleAutoAttachEvent(
      { documentId: T1_ID, status: 'READY', previousStatus: 'READY', personId: id(2), previousPersonId: id(1), companyId: null, updatedFields: ['personId'] },
      twenty.dependencies,
    );
    assert.deepEqual(moved, { outcome: 'nothing' });
    assert.deepEqual(twenty.outcomes, [UNLINKED_BY_HAND], 'a move to another client is no unlink');
    const { dependencies } = setup([{ id: T1_ID, family: 'T1', onCompany: false }], twenty);
    const named = await handleRecheckAttachRequest({ body: { dryRun: false, documentIds: [T1_ID] }, actorId: ACTOR, dependencies });
    assert.ok(named.ok);
    assert.equal(named.rows[0].outcome, 'created');
  });
});

describe('a T2 an advisor puts on a company by hand (#1165)', () => {
  const T2_BY_HAND = fakeDocument({ id: T2_ID, documentFamily: 'T2', sinFingerprint: null, companyId: COMPANY_ID, clientSetBy: 'ADVISOR' });
  const putOn = (change: Partial<AttachEvent> = {}): AttachEvent => ({
    documentId: T2_ID,
    status: 'READY',
    previousStatus: 'READY',
    personId: null,
    companyId: COMPANY_ID,
    previousCompanyId: null,
    clientSetBy: 'ADVISOR',
    attachOutcome: UNLINKED_BY_HAND,
    updatedFields: ['companyId', 'clientSetBy'],
    ...change,
  });

  it('reads its owners by the same rule, and clears the taken-off mark', async () => {
    const twenty = fakeTwenty({ documents: [T2_BY_HAND], facts: row(0, `${FIRST_NAME} ${LAST_NAME}`) });
    const answer = await handleAutoAttachEvent(putOn(), twenty.dependencies);
    assert.deepEqual(answer, { outcome: 'nothing', shareholders: { outcome: 'done', linked: 0, companies: 0, created: [NAME_ID], waits: [] } });
    assert.deepEqual(twenty.outcomes, ['cleared']);
    assert.equal(twenty.state.people.length, 1);
  });

  it('reads its owners after a company typed in by hand, where the step had set the client', async () => {
    const facts = row(0, `${LAST_NAME.toUpperCase()} ${FIRST_NAME.toUpperCase()}`);
    const twenty = fakeTwenty({ documents: [{ ...T2_BY_HAND, clientSetBy: 'AUTO_ATTACHED' }], facts, people: [byName(1)] });
    const answer = await handleAutoAttachEvent(putOn({ clientSetBy: 'AUTO_ATTACHED', previousCompanyId: id(51), attachOutcome: 'attached', updatedFields: ['companyId'] }), twenty.dependencies);
    assert.deepEqual(answer, { outcome: 'cleared', shareholders: { outcome: 'done', linked: 1, companies: 0, created: [], waits: [] } });
    assert.deepEqual(twenty.outcomes, [], 'a code other than the taken-off mark stays');
    assert.equal(twenty.state.people.length, 1);
  });

  it('keeps the same waits: two people of the holder name make nobody', async () => {
    const twenty = fakeTwenty({ documents: [T2_BY_HAND], facts: row(0, `${FIRST_NAME} ${LAST_NAME}`), people: [byName(1), byName(2)] });
    const answer = await handleAutoAttachEvent(putOn(), twenty.dependencies);
    assert.deepEqual(answer, { outcome: 'nothing', shareholders: { outcome: 'done', linked: 0, companies: 0, created: [], waits: ['several_by_name'] } });
    assert.equal(twenty.state.people.length, 2);
  });

  it('leaves alone the step its own pick, a T2 still reading, an unlink, and the same company again', async () => {
    const facts = row(0, `${FIRST_NAME} ${LAST_NAME}`);
    const own = fakeTwenty({ documents: [T2_ON_COMPANY], facts });
    assert.deepEqual(await handleAutoAttachEvent(putOn({ clientSetBy: 'AUTO_ATTACHED', attachOutcome: 'attached' }), own.dependencies), { outcome: 'nothing' });
    const reading = fakeTwenty({ documents: [{ ...T2_BY_HAND, status: 'PROCESSING' }], facts });
    assert.deepEqual(await handleAutoAttachEvent(putOn({ status: 'PROCESSING', previousStatus: 'PROCESSING' }), reading.dependencies), { outcome: 'nothing' });
    const unlinked = fakeTwenty({ documents: [{ ...T2_BY_HAND, companyId: null }], facts });
    const answer = await handleAutoAttachEvent(putOn({ companyId: null, previousCompanyId: COMPANY_ID, attachOutcome: null, updatedFields: ['companyId'] }), unlinked.dependencies);
    assert.deepEqual(answer, { outcome: 'cleared' });
    assert.deepEqual(unlinked.outcomes, [UNLINKED_BY_HAND]);
    const same = fakeTwenty({ documents: [T2_BY_HAND], facts });
    assert.deepEqual(await handleAutoAttachEvent(putOn({ previousCompanyId: COMPANY_ID, attachOutcome: null }), same.dependencies), { outcome: 'nothing' });
    for (const twenty of [own, reading, unlinked, same]) assert.equal(twenty.state.people.length, 0);
  });

  // #1168: a company picked while the T2 was still reading
  const counted = (twenty: ReturnType<typeof fakeTwenty>) => {
    const step = twenty.dependencies.shareholderPeople;
    if (step === undefined) throw new Error('the fake has a shareholder step');
    const calls: string[] = [];
    return { dependencies: { ...twenty.dependencies, shareholderPeople: (documentId: string) => (calls.push(documentId), step(documentId)) }, calls };
  };
  const turnsReady = (change: Partial<AttachEvent> = {}) =>
    putOn({ previousStatus: 'PROCESSING', previousCompanyId: COMPANY_ID, attachOutcome: null, updatedFields: ['status'], ...change });

  it('reads its owners on the READY turn, as a pick after READY does, for a confirm or a typed-in company', async () => {
    const facts = row(0, `${FIRST_NAME} ${LAST_NAME}`);
    const afterReady = await handleAutoAttachEvent(putOn({ attachOutcome: null }), fakeTwenty({ documents: [T2_BY_HAND], facts }).dependencies);
    for (const clientSetBy of ['ADVISOR', null]) {
      const twenty = fakeTwenty({ documents: [{ ...T2_BY_HAND, clientSetBy }], facts });
      assert.deepEqual(await handleAutoAttachEvent(turnsReady({ clientSetBy }), twenty.dependencies), afterReady, String(clientSetBy));
      assert.deepEqual(twenty.state.people.map(({ id: personId }) => personId), [NAME_ID]);
    }
  });

  it('reads them once when the pick and the READY turn come in one write, and never for the step its own pick or a taken-off mark', async () => {
    const facts = row(0, `${FIRST_NAME} ${LAST_NAME}`);
    const together = counted(fakeTwenty({ documents: [T2_BY_HAND], facts }));
    await handleAutoAttachEvent(turnsReady({ previousCompanyId: null, updatedFields: ['status', 'companyId', 'clientSetBy'] }), together.dependencies);
    assert.deepEqual(together.calls, [T2_ID]);
    const own = counted(fakeTwenty({ documents: [T2_ON_COMPANY], facts }));
    assert.deepEqual(await handleAutoAttachEvent(turnsReady({ clientSetBy: 'AUTO_ATTACHED' }), own.dependencies), { outcome: 'nothing' });
    const marked = counted(fakeTwenty({ documents: [T2_BY_HAND], facts }));
    assert.deepEqual(await handleAutoAttachEvent(turnsReady({ attachOutcome: UNLINKED_BY_HAND }), marked.dependencies), { outcome: 'nothing' });
    for (const { calls } of [own, marked]) assert.deepEqual(calls, []);
  });
});
