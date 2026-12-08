import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import { handleCompanyMatchesRequest, handleConfirmCompanyRequest } from '../handle-company-request.ts';
import { MATCH_LABELS } from '../match-company.ts';
import {
  ADVISOR,
  BUSINESS_NUMBER,
  captureLogs,
  DOCUMENT_ID,
  fakeWorkspace,
  id,
  NOW,
  OTHER_BUSINESS_NUMBER,
  statementFacts,
  t2Document,
  t2Facts,
} from './company-fakes.ts';

const NAME = 'Maple Ridge Holdings Ltd.';
const MAPLE = { id: id(1), name: 'Maple Ridge Holdings Inc.', businessNumber: BUSINESS_NUMBER, taxYearEnd: '2024-12-31' };

const matches = (workspace: ReturnType<typeof fakeWorkspace>, body: unknown = { documentId: DOCUMENT_ID }, actorId: string | null = ADVISOR) =>
  handleCompanyMatchesRequest({ body, actorId, dependencies: workspace.dependencies });

const confirm = (workspace: ReturnType<typeof fakeWorkspace>, body: unknown, actorId: string | null = ADVISOR) =>
  handleConfirmCompanyRequest({ body, actorId, now: NOW, dependencies: workspace.dependencies });

const writes = (workspace: ReturnType<typeof fakeWorkspace>) =>
  workspace.calls.filter((call) => call.kind !== 'releaseClaim').map((call) => call.kind);

describe('company-matches route (#621)', () => {
  it('lists matches for a T2 and writes nothing', async () => {
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: NAME, businessNumber: `${BUSINESS_NUMBER}RC0001`, taxYearEnd: '2025-12-31' }),
      companies: [MAPLE],
    });
    const response = await matches(workspace);
    assert.deepEqual(response, {
      ok: true,
      linkedCompanyId: null,
      name: NAME,
      hasBusinessNumber: true,
      taxYearEnd: '2025-12-31',
      matches: [
        {
          companyId: MAPLE.id,
          companyName: MAPLE.name,
          label: MATCH_LABELS.SAME_BUSINESS_NUMBER,
          nameDiffers: false,
          businessNumberDiffers: false,
        },
      ],
      moreCount: 0,
      complete: true,
      conflicting: [],
      unreadable: [],
    });
    assert.deepEqual(workspace.calls, []);
  });

  it('never sends the business number or its root back (R149)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }), companies: [MAPLE] });
    const { result, printed } = await captureLogs(() => matches(workspace));
    assert.ok(!JSON.stringify(result).includes(BUSINESS_NUMBER));
    assert.ok(!printed.includes(BUSINESS_NUMBER));
  });

  it('marks the list incomplete when it couldn’t read every company (R160)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), companies: [MAPLE], companiesComplete: false });
    const response = await matches(workspace);
    assert.ok(response.ok);
    assert.equal(response.complete, false);
  });

  it('refuses a caller who is not a member, a bad body, a missing document and a non-T2', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    assert.deepEqual(await matches(workspace, { documentId: DOCUMENT_ID }, null), { ok: false, code: 'no_member' });
    assert.deepEqual(await matches(workspace, { documentId: 'not-an-id' }), { ok: false, code: 'bad_request' });
    assert.deepEqual(await matches(workspace, { documentId: id(77) }), { ok: false, code: 'not_found' });
    const notT2 = fakeWorkspace({ document: t2Document({ documentFamily: 'T1' }) });
    assert.deepEqual(await matches(notT2), { ok: false, code: 'not_company_document' });
  });
});

describe('confirm-company route: create (#621)', () => {
  it('creates the company from the decided values, links the document, and stamps who confirmed', async () => {
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: NAME, businessNumber: `${BUSINESS_NUMBER} RC 0001`, taxYearEnd: '2025-12-31' }),
    });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.equal(response.ok, true);
    assert.ok(response.ok && response.created);
    const [created] = workspace.state.companies;
    assert.deepEqual(created, {
      id: response.ok ? response.companyId : '',
      name: NAME,
      businessNumber: `${BUSINESS_NUMBER}RC0001`,
      taxYearEnd: '2025-12-31',
    });
    assert.equal(workspace.state.document.companyId, created.id);
    assert.equal(workspace.state.confirmedById, ADVISOR);
    assert.equal(workspace.state.confirmedAt, NOW.toISOString());
  });

  it('creates nothing until someone asks: the matches route alone never creates', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    await matches(workspace);
    assert.deepEqual(workspace.state.companies, []);
  });

  it('refuses to create from an approved name whose review seal does not check (#750)', async () => {
    const facts = t2Facts({ name: NAME }).map((fact) =>
      fact.fieldName === 't2_schedule_50.legal_name' ? { ...fact, reviewSeal: null } : fact,
    );
    const workspace = fakeWorkspace({ facts });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'no_name' });
    assert.deepEqual(writes(workspace), []);
  });

  it('refuses to create from a held name nobody reviewed', async () => {
    const facts = t2Facts({ name: NAME }).map((fact) =>
      fact.fieldName === 't2_schedule_50.legal_name' ? { ...fact, holdReason: 'Check the name.', reviewedById: null, reviewedAt: null } : fact,
    );
    const workspace = fakeWorkspace({ facts });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'no_name' });
    assert.deepEqual(writes(workspace), []);
  });

  it('refuses to create when that business number is on file, under any program (R149)', async () => {
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: 'Bluewater Trading Inc.', businessNumber: `${BUSINESS_NUMBER}RC0001` }),
      companies: [{ ...MAPLE, businessNumber: `${BUSINESS_NUMBER}RT0002` }],
    });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, create: true }));
    assert.deepEqual(result, { ok: false, code: 'business_number_on_file' });
    assert.deepEqual(writes(workspace), []);
    assert.ok(!printed.includes(BUSINESS_NUMBER));
  });

  it('refuses to create when it can’t see every company to check the number (R160)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }), companiesComplete: false });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'too_many_companies' });
  });

  it('makes one company from two confirms at once', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    const responses = await Promise.all([
      confirm(workspace, { documentId: DOCUMENT_ID, create: true }),
      confirm(workspace, { documentId: DOCUMENT_ID, create: true }),
    ]);
    assert.equal(workspace.state.companies.length, 1);
    assert.deepEqual(
      responses.map((response) => (response.ok ? 'ok' : response.code)).sort(),
      ['already_confirmed', 'ok'],
    );
  });

  it('lets go of the claim when the company can’t be made, and logs no name', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), failCreate: true });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, create: true }));
    assert.deepEqual(result, { ok: false, code: 'write_failed' });
    assert.equal(workspace.state.confirmedAt, null);
    assert.ok(!printed.includes('Maple'));
  });

  it('logs no name, number or root on a create that works (R156, K12)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: `${BUSINESS_NUMBER}RC0001`, taxYearEnd: '2025-12-31' }) });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, create: true }));
    assert.ok(result.ok && result.created);
    assert.ok(printed.includes('confirm_company created'), 'the create was logged');
    for (const secret of [BUSINESS_NUMBER, `${BUSINESS_NUMBER}RC0001`, 'Maple', NAME]) assert.ok(!printed.includes(secret), secret);
  });

  it('keeps the company when the link landed but its reply was lost, and a retry says already linked (R163)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), linkThrowsAfterCommit: true });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.deepEqual(response, { ok: false, code: 'link_unknown' });
    assert.equal(workspace.state.companies.length, 1);
    assert.equal(workspace.state.document.companyId, workspace.state.companies[0].id);
    assert.ok(!workspace.calls.some((call) => call.kind === 'removeCompany'));
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'already_linked' });
    assert.equal(workspace.state.companies.length, 1);
  });

  it('removes a company it made when the document was linked by hand meanwhile', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), companies: [MAPLE] });
    const linkDocument = workspace.dependencies.linkDocument;
    workspace.dependencies.linkDocument = async (documentId, companyId) => {
      workspace.state.document.companyId = MAPLE.id;
      return linkDocument(documentId, companyId);
    };
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'already_linked' });
    assert.deepEqual(workspace.state.companies, [MAPLE]);
  });
});

describe('confirm-company route: link (#621)', () => {
  it('links to the picked company and fills only its empty fields', async () => {
    const empty = { id: id(2), name: 'Maple Ridge Holdings Inc.', businessNumber: null, taxYearEnd: null };
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER, taxYearEnd: '2025-12-31' }),
      companies: [empty],
    });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: empty.id }), {
      ok: true,
      companyId: empty.id,
      created: false,
      notes: [],
    });
    assert.deepEqual(workspace.state.companies[0], {
      ...empty,
      businessNumber: BUSINESS_NUMBER,
      taxYearEnd: '2025-12-31',
    });
  });

  it('never changes a company’s name', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: 'Bluewater Trading Inc.' }), companies: [MAPLE] });
    await confirm(workspace, { documentId: DOCUMENT_ID, link: MAPLE.id });
    assert.equal(workspace.state.companies[0].name, MAPLE.name);
  });

  it('links a T2 whose business number differs, with a note, and keeps the company’s number (R153)', async () => {
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: NAME, businessNumber: OTHER_BUSINESS_NUMBER }),
      companies: [MAPLE],
    });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: MAPLE.id }));
    assert.deepEqual(result, { ok: true, companyId: MAPLE.id, created: false, notes: ['business_number_differs'] });
    assert.equal(workspace.state.document.companyId, MAPLE.id);
    assert.equal(workspace.state.companies[0].businessNumber, BUSINESS_NUMBER);
    assert.ok(!printed.includes(BUSINESS_NUMBER) && !printed.includes(OTHER_BUSINESS_NUMBER));
  });

  it('leaves an empty number empty when another company holds that root', async () => {
    const empty = { id: id(2), name: 'Maple Ridge Holdings Ltd.', businessNumber: null, taxYearEnd: null };
    const workspace = fakeWorkspace({
      facts: t2Facts({ name: NAME, businessNumber: `${BUSINESS_NUMBER}RC0001` }),
      companies: [MAPLE, empty],
    });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: empty.id });
    assert.deepEqual(response, { ok: true, companyId: empty.id, created: false, notes: ['business_number_on_other_company'] });
    assert.equal(workspace.state.companies[1].businessNumber, null);
  });

  it('moves the year end forward only (R152)', async () => {
    const later = fakeWorkspace({ facts: t2Facts({ name: NAME, taxYearEnd: '2025-12-31' }), companies: [MAPLE] });
    await confirm(later, { documentId: DOCUMENT_ID, link: MAPLE.id });
    assert.equal(later.state.companies[0].taxYearEnd, '2025-12-31');

    const earlier = fakeWorkspace({ facts: t2Facts({ name: NAME, taxYearEnd: '2023-12-31' }), companies: [MAPLE] });
    await confirm(earlier, { documentId: DOCUMENT_ID, link: MAPLE.id });
    assert.equal(earlier.state.companies[0].taxYearEnd, MAPLE.taxYearEnd);
    assert.ok(!earlier.calls.some((call) => call.kind === 'updateCompany'));
  });

  it('never overwrites a number typed into the company after it was read (R165)', async () => {
    const empty = { id: id(2), name: 'Maple Ridge Holdings Inc.', businessNumber: null, taxYearEnd: null };
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }), companies: [empty] });
    const loadCompany = workspace.dependencies.loadCompanyAsCaller;
    workspace.dependencies.loadCompanyAsCaller = async (companyId) => {
      const loaded = await loadCompany(companyId);
      const company = loaded === undefined ? undefined : { ...loaded };
      // Someone types a number in after the read.
      if (loaded !== undefined) loaded.businessNumber = OTHER_BUSINESS_NUMBER;
      return company;
    };
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: empty.id });
    assert.deepEqual(response, { ok: true, companyId: empty.id, created: false, notes: ['company_not_updated'] });
    assert.equal(workspace.state.companies[0].businessNumber, OTHER_BUSINESS_NUMBER);
  });

  it('keeps the link when the company fields can’t be filled, and says so', async () => {
    const empty = { id: id(2), name: 'Maple Ridge Holdings Inc.', businessNumber: null, taxYearEnd: null };
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, taxYearEnd: '2025-12-31' }), companies: [empty], failUpdate: true });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: empty.id }));
    assert.deepEqual(result, { ok: true, companyId: empty.id, created: false, notes: ['company_not_updated'] });
    assert.ok(!printed.includes('2025-12-31'));
  });

  it('refuses a company the caller can’t see, and lets go of nothing it never took', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: id(55) }), { ok: false, code: 'company_not_found' });
    assert.deepEqual(workspace.calls, []);
  });
});

describe('confirm-company route: refusals (#621)', () => {
  const body = { documentId: DOCUMENT_ID, create: true };

  it('refuses a member without the right role, before reading anything (R156 gate)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), mayConfirm: false });
    let read = false;
    workspace.dependencies.loadDocumentAsCaller = async () => {
      read = true;
      return undefined;
    };
    assert.deepEqual(await confirm(workspace, body), { ok: false, code: 'not_allowed' });
    assert.equal(read, false);
    assert.deepEqual(workspace.calls, []);
  });

  it('refuses a create, not a link, to a role that may update companies but not create them (R162)', async () => {
    const mayConfirm = { create: false, link: true };
    const creating = fakeWorkspace({ facts: t2Facts({ name: NAME }), mayConfirm });
    assert.deepEqual(await confirm(creating, body), { ok: false, code: 'not_allowed' });
    assert.deepEqual(creating.calls, []);
    const linking = fakeWorkspace({ facts: t2Facts({ name: NAME }), companies: [MAPLE], mayConfirm });
    const linked = await confirm(linking, { documentId: DOCUMENT_ID, link: MAPLE.id });
    assert.equal(linked.ok, true);
  });

  it('refuses no member, a bad body, and both create and link at once', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    assert.deepEqual(await confirm(workspace, body, null), { ok: false, code: 'no_member' });
    for (const bad of [
      undefined,
      {},
      { documentId: DOCUMENT_ID },
      { documentId: DOCUMENT_ID, create: 'yes' },
      { documentId: DOCUMENT_ID, link: 'not-an-id' },
      { documentId: DOCUMENT_ID, create: true, link: MAPLE.id },
    ]) {
      assert.deepEqual(await confirm(workspace, bad), { ok: false, code: 'bad_request' }, JSON.stringify(bad));
    }
    assert.deepEqual(workspace.calls, []);
  });

  it('refuses a non-T2, a T2 still being read, and one already linked', async () => {
    for (const [document, code] of [
      [t2Document({ documentFamily: 'T1' }), 'not_company_document'],
      [t2Document({ status: 'PROCESSING' }), 'still_reading'],
      [t2Document({ companyId: MAPLE.id }), 'already_linked'],
    ] as const) {
      const workspace = fakeWorkspace({ document, facts: t2Facts({ name: NAME }), companies: [MAPLE] });
      assert.deepEqual(await confirm(workspace, body), { ok: false, code });
      assert.deepEqual(workspace.calls, []);
    }
  });

  it('refuses when two decided names disagree', async () => {
    const facts = [...t2Facts({ name: NAME }), withReviewSeal({ ...t2Facts({ name: 'Bluewater Trading Inc.' })[0], id: id(999) })];
    const workspace = fakeWorkspace({ facts });
    assert.deepEqual(await confirm(workspace, body), { ok: false, code: 'values_conflict' });
  });
});

describe('a company’s financial statements use the same routes (#986 step 5)', () => {
  const statement = t2Document({ documentFamily: 'CORPORATE_FINANCIALS' });

  it('lists matches from the statements’ own name and number', async () => {
    const workspace = fakeWorkspace({
      document: statement,
      facts: statementFacts({ name: NAME, businessNumber: BUSINESS_NUMBER, yearEnd: '2024-12-31' }),
      companies: [MAPLE],
    });
    const response = await matches(workspace);
    assert.ok(response.ok);
    assert.equal(response.name, NAME);
    assert.equal(response.hasBusinessNumber, true);
    assert.equal(response.taxYearEnd, '2024-12-31');
    assert.deepEqual(
      response.matches.map((match) => [match.companyId, match.label]),
      [[MAPLE.id, MATCH_LABELS.SAME_BUSINESS_NUMBER]],
    );
    assert.deepEqual(workspace.calls, []);
  });

  it('creates the company from the statements once the name is approved, with no number when none is printed', async () => {
    const workspace = fakeWorkspace({ document: statement, facts: statementFacts({ name: NAME, yearEnd: '2024-12-31' }) });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.ok(response.ok && response.created);
    assert.deepEqual(workspace.state.companies[0], { id: response.companyId, name: NAME, businessNumber: null, taxYearEnd: '2024-12-31' });
    assert.equal(workspace.state.document.companyId, response.companyId);
  });

  it('links the statements to a picked company and fills only what it lacks', async () => {
    const empty = { id: id(2), name: 'Maple Ridge Holdings Ltd.', businessNumber: null, taxYearEnd: '2023-12-31' };
    const workspace = fakeWorkspace({
      document: statement,
      facts: statementFacts({ name: NAME, businessNumber: BUSINESS_NUMBER, yearEnd: '2024-12-31' }),
      companies: [empty],
    });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: empty.id });
    assert.deepEqual(response, { ok: true, companyId: empty.id, created: false, notes: [] });
    assert.deepEqual(workspace.state.companies[0], { ...empty, businessNumber: BUSINESS_NUMBER, taxYearEnd: '2024-12-31' });
  });

  it('reads only its own family’s fields: a T2 name on a statement is not its name', async () => {
    const workspace = fakeWorkspace({ document: statement, facts: t2Facts({ name: NAME }) });
    const response = await matches(workspace);
    assert.ok(response.ok);
    assert.equal(response.name, null);
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'no_name' });
  });

  it('refuses a statement with no name approved yet, as a T2', async () => {
    const workspace = fakeWorkspace({ document: statement, facts: statementFacts({ businessNumber: BUSINESS_NUMBER }) });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'no_name' });
    assert.deepEqual(writes(workspace), []);
  });
});

describe('nothing here creates or changes a person (#621 safety)', () => {
  it('has no person write in any company file', () => {
    const folder = new URL('../', import.meta.url);
    const sources = readdirSync(folder)
      .filter((file) => file.endsWith('.ts'))
      .map((file) => readFileSync(new URL(file, folder), 'utf8'));
    assert.ok(sources.length >= 6);
    for (const source of sources) {
      assert.doesNotMatch(source, /createPerson|createPeople|updatePerson|updatePeople/);
      assert.doesNotMatch(source, /data:\s*\{[^}]*personId/);
    }
  });

  it('leaves every fact without a person after a confirm', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.ok(workspace.state.facts.every((fact) => fact.personId === null));
  });
});
