import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkFactOwner } from '../../fact-owner/fact-owner.ts';
import { ATTACH_PAGE_SIZE, runAttachCompanyFacts } from '../attach-company-facts.ts';
import { handleConfirmCompanyRequest } from '../handle-company-request.ts';
import { ADVISOR, BUSINESS_NUMBER, captureLogs, DOCUMENT_ID, fakeWorkspace, id, NOW, t2Facts } from './company-fakes.ts';

const NAME = 'Maple Ridge Holdings Ltd.';
const MAPLE = { id: id(1), name: 'Maple Ridge Holdings Inc.', businessNumber: BUSINESS_NUMBER, taxYearEnd: null };

// The event Twenty sends when the Company field changes; `status` is the document's at that moment.
const attach = (
  workspace: ReturnType<typeof fakeWorkspace>,
  companyId: string | null,
  { updatedFields = ['companyId'], status = 'READY' }: { updatedFields?: string[]; status?: string } = {},
) => runAttachCompanyFacts({ documentId: DOCUMENT_ID, companyId, status, updatedFields }, workspace.attach);

const noOrphans = (workspace: ReturnType<typeof fakeWorkspace>, companyId: string) => {
  for (const fact of workspace.state.facts) {
    assert.equal(fact.companyId, companyId, fact.fieldName);
    assert.equal(fact.personId, null, fact.fieldName);
    assert.equal(checkFactOwner(fact), undefined, fact.fieldName);
  }
};

describe('attach-company-facts-on-update (#621)', () => {
  it('leaves no owner-less fact after a confirm that creates the company', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }) });
    const response = await handleConfirmCompanyRequest({
      body: { documentId: DOCUMENT_ID, create: true },
      actorId: ADVISOR,
      now: NOW,
      dependencies: workspace.dependencies,
    });
    assert.ok(response.ok);
    assert.deepEqual(await attach(workspace, response.companyId), { outcome: 'attached', count: 4 });
    noOrphans(workspace, response.companyId);
  });

  it('leaves no owner-less fact after a confirm that links', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }), companies: [MAPLE] });
    await handleConfirmCompanyRequest({
      body: { documentId: DOCUMENT_ID, link: MAPLE.id },
      actorId: ADVISOR,
      now: NOW,
      dependencies: workspace.dependencies,
    });
    await attach(workspace, MAPLE.id);
    noOrphans(workspace, MAPLE.id);
  });

  it('attaches the facts when the Company field is set by hand (R150)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({}) });
    workspace.state.document.companyId = MAPLE.id;
    assert.deepEqual(await attach(workspace, MAPLE.id), { outcome: 'attached', count: 2 });
    noOrphans(workspace, MAPLE.id);
  });

  it('never moves a fact that already has an owner (R151)', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    workspace.state.facts[0].companyId = id(2);
    workspace.state.facts[1].personId = id(3);
    workspace.state.document.companyId = MAPLE.id;
    await attach(workspace, MAPLE.id);
    assert.equal(workspace.state.facts[0].companyId, id(2));
    assert.equal(workspace.state.facts[1].companyId, null);
  });

  it('does nothing when the company was cleared, or changed again since the event', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    assert.deepEqual(await attach(workspace, null), { outcome: 'skip', count: 0 });
    workspace.state.document.companyId = id(2);
    assert.deepEqual(await attach(workspace, MAPLE.id), { outcome: 'skip', count: 0 });
    assert.ok(workspace.state.facts.every((fact) => fact.companyId === null));
  });

  it('writes nothing and fails the run when a fact would break the owner rules', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    workspace.state.facts[2].partyIndex = null;
    workspace.state.document.companyId = MAPLE.id;
    const { result, printed } = await captureLogs(() => attach(workspace, MAPLE.id));
    assert.deepEqual(result, { outcome: 'jobFailed', count: 0, code: 'party_index_missing' });
    assert.ok(workspace.state.facts.every((fact) => fact.companyId === null));
    assert.ok(!printed.includes('Maple'));
  });

  it('skips a person’s fact on the same document', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    workspace.state.facts[0].subject = 'HOLDER';
    workspace.state.document.companyId = MAPLE.id;
    assert.deepEqual(await attach(workspace, MAPLE.id), { outcome: 'attached', count: 2 });
    assert.equal(workspace.state.facts[0].companyId, null);
  });

  it('pages through a long document', async () => {
    const many = Array.from({ length: ATTACH_PAGE_SIZE * 2 + 3 }, (_, index) => ({
      ...t2Facts({})[0],
      id: id(5000 + index),
    }));
    const workspace = fakeWorkspace({ facts: many });
    workspace.state.document.companyId = MAPLE.id;
    assert.deepEqual(await attach(workspace, MAPLE.id), { outcome: 'attached', count: many.length });
    noOrphans(workspace, MAPLE.id);
  });

  it('attaches facts written after the company was set by hand mid-read, once the T2 is READY (R158)', async () => {
    const workspace = fakeWorkspace();
    workspace.state.document.status = 'PROCESSING';
    workspace.state.document.companyId = MAPLE.id;
    assert.deepEqual(await attach(workspace, MAPLE.id, { status: 'PROCESSING' }), { outcome: 'attached', count: 0 });

    // The read was claimed before the company was set, so it writes its facts with no owner.
    workspace.state.facts.push(...t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }));
    workspace.state.document.status = 'READY';
    assert.deepEqual(await attach(workspace, MAPLE.id, { updatedFields: ['status', 'schemaPackVersion'] }), {
      outcome: 'attached',
      count: 4,
    });
    noOrphans(workspace, MAPLE.id);
  });

  it('ignores other updates: a status that isn’t READY, or a field that isn’t the company', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME }) });
    workspace.state.document.companyId = MAPLE.id;
    assert.deepEqual(await attach(workspace, MAPLE.id, { updatedFields: ['status'], status: 'PROCESSING' }), {
      outcome: 'skip',
      count: 0,
    });
    assert.deepEqual(await attach(workspace, MAPLE.id, { updatedFields: ['name'] }), { outcome: 'skip', count: 0 });
    assert.ok(workspace.state.facts.every((fact) => fact.companyId === null));
  });

  it('logs counts and codes only', async () => {
    const workspace = fakeWorkspace({ facts: t2Facts({ name: NAME, businessNumber: BUSINESS_NUMBER }) });
    workspace.state.document.companyId = MAPLE.id;
    const { printed } = await captureLogs(() => attach(workspace, MAPLE.id));
    assert.ok(!printed.includes('Maple') && !printed.includes(BUSINESS_NUMBER));
  });
});
