import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { id } from '../../company/__tests__/company-fakes.ts';
import { PARTY_CLASS_FIELD, PARTY_NAME_FIELD, PARTY_SHARE_FIELD } from '../../company/org-tree-model.ts';
import { FIRST_NAME, LAST_NAME } from '../../person-from-documents/__tests__/person-fakes.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { type AttachEngineDependencies, type AttachEvent, handleAutoAttachEvent } from '../attach-engine.ts';
import { handleAttachOnReview } from '../attach-on-review.ts';
import { ATTACH_SETTINGS, type AttachSetting, AUTO_ATTACH_FAMILIES } from '../attach-settings.ts';
import { attachEngineDependenciesWith, shareholderDependenciesWith } from '../entries.ts';
import { handleRecheckAttachRequest, listRecheckDocumentsWith, type RecheckDependencies } from '../recheck-attach.ts';
import { runShareholderPeople } from '../shareholder-people.ts';
import * as companyFake from './company-twenty-fake.ts';
import { SETTINGS_SWITCHED_ON } from './settings-switched-on.ts';
import { type FakeFact, fakeDocument, fakeTwenty, unreviewed } from './twenty-fake.ts';

// #1253: automatic filing is off for the demo. On every path that runs the step, with
// the settings the app ships, nothing is put on a person or a company and nothing is made. Each case
// runs again on the same fake with the families switched on, so a fake that could never attach can't
// pass for "off". Synthetic only: made-up names; business numbers from the shared company fakes.

const T1_ID = id(81);
const NOA_ID = id(82);
const T2_ID = id(83);
const STATEMENTS_ID = id(84);
const COMPANY_ID = id(85);
const ACTOR = id(86);

const on = (documentId: string, facts: FakeFact[]) =>
  facts.map((fact) => ({ ...fact, id: `${fact.id.slice(0, -4)}${documentId.slice(-2)}${fact.id.slice(-2)}`, extractedDocumentId: documentId }));
const t1Facts = on(T1_ID, [unreviewed(1, 't1.first_name', FIRST_NAME), unreviewed(2, 't1.last_name', LAST_NAME)]);
const noaFacts = on(NOA_ID, [unreviewed(6, 'noa.taxpayer_name', `${FIRST_NAME} ${LAST_NAME}`)]);
const shareholderRow = on(T2_ID, [
  unreviewed(20, PARTY_NAME_FIELD, `${FIRST_NAME} ${LAST_NAME}`, { partyIndex: 0 }),
  unreviewed(21, PARTY_SHARE_FIELD, '100', { partyIndex: 0 }),
  unreviewed(22, PARTY_CLASS_FIELD, 'Common', { partyIndex: 0 }),
]);

const turnsReady = (documentId: string): AttachEvent => ({
  documentId,
  status: 'READY',
  previousStatus: 'PROCESSING',
  personId: null,
  companyId: null,
  previousPersonId: null,
  previousCompanyId: null,
  clientSetBy: null,
  attachOutcome: null,
  updatedFields: ['status'],
});

// a person-side Twenty: a T1 and a notice, ready and on nobody; a T2 an advisor put on its company
const people = () =>
  fakeTwenty({
    documents: [
      fakeDocument({ id: T1_ID, sinFingerprint: null }),
      fakeDocument({ id: NOA_ID, documentFamily: 'NOA', sinFingerprint: null, attachOutcome: 'waiting:name_unsure' }),
      fakeDocument({ id: T2_ID, documentFamily: 'T2', sinFingerprint: null, companyId: COMPANY_ID, clientSetBy: 'ADVISOR' }),
    ],
    facts: [...t1Facts, ...noaFacts, ...shareholderRow],
  });

// a company-side Twenty: a T2 and a company's statements, ready and on no company
const companies = () => {
  const facts = [
    ...companyFake.t2().map((fact) => ({ ...fact, extractedDocumentId: T2_ID })),
    ...companyFake.statements({ documentId: STATEMENTS_ID, businessNumber: undefined, name: 'Birch Sample Inc.' }),
  ];
  return companyFake.fakeTwenty({
    documents: [companyFake.document({ id: T2_ID }), companyFake.document({ id: STATEMENTS_ID, documentFamily: 'CORPORATE_FINANCIALS' })],
    facts,
  });
};

type Linkable = { state: { documents: Map<string, { personId: string | null; companyId: string | null }> } };
const linksOf = (twenty: Linkable, ids: readonly string[]) => ids.map((documentId) => twenty.state.documents.get(documentId)?.personId ?? twenty.state.documents.get(documentId)?.companyId ?? null);

const engineOf = (client: Parameters<typeof attachEngineDependenciesWith>[0], settings?: readonly AttachSetting[]): AttachEngineDependencies =>
  settings === undefined ? attachEngineDependenciesWith(client, TEST_SEAL_KEY) : attachEngineDependenciesWith(client, TEST_SEAL_KEY, settings);

describe('automatic filing switched on for READY documents (#1253 reversed on 3 Dec)', () => {
  it('ships T1, NOA, T2, and CORPORATE_FINANCIALS enabled, and the screen waits for these families', () => {
    assert.deepEqual(
      ATTACH_SETTINGS.filter(({ enabled }) => enabled).map(({ family }) => family),
      ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS']
    );
    assert.deepEqual(AUTO_ATTACH_FAMILIES, ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS']);
  });

  it('READY: a T1 and a notice attach a person with the extracted name', async () => {
    const on = people();
    const engine = engineOf(on.client);
    assert.equal((await handleAutoAttachEvent(turnsReady(T1_ID), engine)).outcome, 'created');
    assert.equal(on.state.people.length, 1, 'T1 creates a person');
    assert.equal(on.state.people[0]?.firstName, FIRST_NAME);
    assert.equal(on.state.documents.get(T1_ID)?.personId, on.state.people[0]?.id);
  });

  it('READY: a T2 and statements attach a company with the extracted name', async () => {
    const on = companies();
    const engine = engineOf(on.client);
    assert.equal((await handleAutoAttachEvent(turnsReady(T2_ID), engine)).outcome, 'created');
    assert.equal(on.state.companies.length, 1, 'T2 creates a company');
    assert.equal(on.state.documents.get(T2_ID)?.companyId, on.state.companies[0]?.id);
  });

  it('an approval in Check attaches fact to a waiting person', async () => {
    const approved = { ...noaFacts[0], status: 'APPROVED' };
    const on = people();
    assert.equal((await handleAttachOnReview(approved, engineOf(on.client))).outcome, 'created');
    assert.equal(on.state.people.length, 1);
    assert.equal(on.state.documents.get(NOA_ID)?.personId, on.state.people[0]?.id);
  });

  it('the re-check lists all documents ready for attachment', async () => {
    const asked: unknown[] = [];
    const caller = {
      query: async (body: never) => {
        asked.push(body);
        return { extractedDocuments: { edges: [{ node: { id: T1_ID, documentFamily: 'T1', companyId: null } }], pageInfo: { hasNextPage: false, endCursor: null } } };
      },
      mutation: async () => {
        throw new Error('the listing never writes');
      },
    };
    // T1 is an enabled family, so it should be listed
    const result = await listRecheckDocumentsWith(caller)({ after: undefined }, 50);
    assert.equal(result.documents.length, 1);
    assert.equal(result.documents[0]?.id, T1_ID);

    // even a document handed straight to the engine is processed now
    const on = people();
    const dependencies: RecheckDependencies = {
      callerMayRecheck: async () => true,
      listDocumentsAsCaller: async () => ({ documents: [{ id: T1_ID, family: 'T1', onCompany: false }, { id: NOA_ID, family: 'NOA', onCompany: false }], next: null }),
      engineFor: () => ({ dependencies: engineOf(on.client), writes: [] }),
    };
    const answer = await handleRecheckAttachRequest({ body: { dryRun: false, documentIds: [T1_ID, NOA_ID] }, actorId: ACTOR, dependencies });
    assert.ok(answer.ok);
    // T1 creates a person; the NOA of that name waits for the advisor (a name alone never files)
    assert.deepEqual(answer.rows.map(({ outcome }) => outcome), ['created', 'waiting:name_only_match']);
    assert.equal(on.state.people.length, 1, 're-check makes one person');
  });

  it('a T2 an advisor puts on its company makes shareholder people from Schedule 50', async () => {
    const on = people();
    const byHand: AttachEvent = { ...turnsReady(T2_ID), previousStatus: 'READY', companyId: COMPANY_ID, updatedFields: ['companyId'] };
    const autoAttachResult = await handleAutoAttachEvent(byHand, engineOf(on.client));
    assert.equal(autoAttachResult.outcome, 'nothing');
    // T2 family is now enabled, so shareholder people are processed
    const read = await runShareholderPeople(T2_ID, shareholderDependenciesWith(on.client, TEST_SEAL_KEY));
    assert.equal(read.outcome, 'done', 'shareholder people are processed');
    assert.equal(on.state.people.length, 1, 'one shareholder person created');
  });
});
