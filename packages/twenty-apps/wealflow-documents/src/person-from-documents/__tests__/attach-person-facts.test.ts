import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { checkFactOwner } from '../../fact-owner/fact-owner.ts';
import { runAttachPersonFacts } from '../attach-person-facts.ts';
import { handleConfirmPersonRequest } from '../handle-person-request.ts';
import { existingPerson, fakePersonWorkspace, personFact, t1Facts } from './person-fakes.ts';

type Workspace = ReturnType<typeof fakePersonWorkspace>;

// The event Twenty sends when the Person field changes; `status` is the document's at that moment.
const attach = (
  workspace: Workspace,
  personId: string | null,
  {
    updatedFields = ['personId'],
    status = 'READY',
    previousPersonId = null,
  }: { updatedFields?: string[]; status?: string; previousPersonId?: string | null } = {},
) => runAttachPersonFacts({ documentId: DOCUMENT_ID, personId, previousPersonId, status, updatedFields }, workspace.attach);

const allOn = (workspace: Workspace, personId: string) => {
  for (const fact of workspace.state.facts) {
    assert.equal(fact.personId, personId, fact.fieldName);
    assert.equal(checkFactOwner(fact), undefined, fact.fieldName);
  }
};

describe('attach-person-facts-on-update (#531)', () => {
  it('leaves no owner-less fact after a confirm that creates the person', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    const response = await handleConfirmPersonRequest({
      body: { documentId: DOCUMENT_ID, create: true },
      actorId: id(4),
      dependencies: workspace.dependencies,
    });
    assert.ok(response.ok);
    assert.deepEqual(await attach(workspace, response.personId), { outcome: 'attached', count: 3 });
    allOn(workspace, response.personId);
  });

  it('attaches the facts when the Person field is set by hand later', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1)] });
    workspace.state.document.personId = id(1);
    assert.deepEqual(await attach(workspace, id(1), { updatedFields: ['person'] }), { outcome: 'attached', count: 3 });
    allOn(workspace, id(1));
  });

  it('never moves a fact that already has an owner, nor one that is not the holder’s', async () => {
    const owned = { ...personFact(8, 't1.line_26000_taxable_income', '50000'), personId: id(5) };
    const company = { ...personFact(9, 't2.net_income', '1'), subject: 'COMPANY' };
    const workspace = fakePersonWorkspace({ facts: [...t1Facts(), owned, company] });
    workspace.state.document.personId = id(1);
    assert.deepEqual(await attach(workspace, id(1)), { outcome: 'attached', count: 3 });
    assert.equal(workspace.state.facts.find((fact) => fact.id === owned.id)?.personId, id(5));
    assert.equal(workspace.state.facts.find((fact) => fact.id === company.id)?.personId, null);
  });

  it('skips an event about something else, a person cleared, and a document that has none now', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    assert.deepEqual(await attach(workspace, id(1)), { outcome: 'skip', count: 0 });
    workspace.state.document.personId = id(2);
    assert.deepEqual(await attach(workspace, id(2), { updatedFields: ['name'] }), { outcome: 'skip', count: 0 });
    assert.deepEqual(await attach(workspace, null, { previousPersonId: id(2) }), { outcome: 'skip', count: 0 });
    assert.deepEqual(workspace.calls, []);
  });

  it('runs again when the document is READY, for facts that landed after the person was set', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    workspace.state.document.personId = id(1);
    assert.deepEqual(await attach(workspace, id(1), { updatedFields: ['status'], status: 'PROCESSING' }), { outcome: 'skip', count: 0 });
    assert.deepEqual(await attach(workspace, id(1), { updatedFields: ['status'] }), { outcome: 'attached', count: 3 });
  });
});

// A wrong pick fixed by hand: the Person field goes from P1 to P2 after the facts were attached to P1.
const P1 = id(1);
const P2 = id(2);
const P3 = id(3);
const onFirstPerson = () => {
  const workspace = fakePersonWorkspace({ facts: t1Facts().map((fact) => ({ ...fact, personId: P1 })) });
  workspace.state.document.personId = P1;
  return workspace;
};

describe('a document’s person changed after its facts got one (#767)', () => {
  it('moves the holder facts the first person owns to the second', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 3 });
    allOn(workspace, P2);
  });

  it('after a confirm, a pick fixed by hand takes the values with it', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    const response = await handleConfirmPersonRequest({
      body: { documentId: DOCUMENT_ID, create: true },
      actorId: id(4),
      dependencies: workspace.dependencies,
    });
    assert.ok(response.ok);
    await attach(workspace, response.personId);
    workspace.state.document.personId = P2;
    await attach(workspace, P2, { previousPersonId: response.personId });
    allOn(workspace, P2);
  });

  it('leaves a fact on anyone else, and a spouse’s fact, where they are', async () => {
    const workspace = onFirstPerson();
    const other = { ...personFact(8, 't1.line_26000_taxable_income', '50000'), personId: P3 };
    const spouse = { ...personFact(9, 't1.spouse_net_income', '1'), subject: 'SPOUSE', personId: P1 };
    workspace.state.facts.push(other, spouse);
    workspace.state.document.personId = P2;
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 3 });
    assert.deepEqual(
      workspace.state.facts.map((fact) => fact.personId),
      [P2, P2, P2, P3, P1],
    );
  });

  it('never moves a fact someone moved meanwhile: each write checks the first person still owns it', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    const write = workspace.attach.setFactPerson;
    workspace.attach.setFactPerson = async (factId, documentId, fromId, personId) => {
      const first = workspace.state.facts[0];
      if (first !== undefined) first.personId = P3;
      return write(factId, documentId, fromId, personId);
    };
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 2 });
    assert.deepEqual(
      workspace.state.facts.map((fact) => fact.personId),
      [P3, P2, P2],
    );
  });

  it('follows a person changed again while it writes, so the facts end where the document points', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    const write = workspace.attach.setFactPerson;
    workspace.attach.setFactPerson = async (factId, documentId, fromId, personId) => {
      workspace.state.document.personId = P3;
      return write(factId, documentId, fromId, personId);
    };
    await attach(workspace, P2, { previousPersonId: P1 });
    allOn(workspace, P3);
  });

  it('ends on the current person whichever of two changes runs first', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P3;
    assert.deepEqual(await attach(workspace, P3, { previousPersonId: P2 }), { outcome: 'attached', count: 0 });
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 3 });
    allOn(workspace, P3);
  });

  it('moves nothing when the person is cleared', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = null;
    assert.deepEqual(await attach(workspace, null, { previousPersonId: P1 }), { outcome: 'skip', count: 0 });
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'skip', count: 0 });
    assert.deepEqual(workspace.calls, []);
  });
});

describe('a person cleared, a document moved, and a person set after a clear (#769)', () => {
  it('stops when the person is cleared while it writes, so no value is left on nobody', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    const write = workspace.attach.setFactPerson;
    workspace.attach.setFactPerson = async (factId, documentId, fromId, personId) => {
      workspace.state.document.personId = null;
      return write(factId, documentId, fromId, personId);
    };
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 3 });
    allOn(workspace, P2);
    assert.ok(workspace.calls.every((call) => call.arguments[2] === P2));
  });

  it('moves the values when the person is cleared and then set, as two changes', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = null;
    assert.deepEqual(await attach(workspace, null, { previousPersonId: P1 }), { outcome: 'skip', count: 0 });
    workspace.state.document.personId = P2;
    assert.deepEqual(await attach(workspace, P2), { outcome: 'attached', count: 3 });
    allOn(workspace, P2);
  });

  it('moves nothing owned after a clear when the values have two owners, or some have none', async () => {
    const twoOwners = onFirstPerson();
    twoOwners.state.facts.push({ ...personFact(8, 't1.line_26000_taxable_income', '50000'), personId: P3 });
    const someOwnerless = onFirstPerson();
    someOwnerless.state.facts.push(personFact(8, 't1.line_26000_taxable_income', '50000'));
    for (const workspace of [twoOwners, someOwnerless]) workspace.state.document.personId = P2;
    assert.deepEqual(await attach(twoOwners, P2), { outcome: 'attached', count: 0 });
    assert.deepEqual(await attach(someOwnerless, P2), { outcome: 'attached', count: 1 });
    assert.deepEqual(
      twoOwners.state.facts.map((fact) => fact.personId),
      [P1, P1, P1, P3],
    );
    assert.deepEqual(
      someOwnerless.state.facts.map((fact) => fact.personId),
      [P1, P1, P1, P2],
    );
  });

  // Only a change of person may take values off their owner; a READY event fills owner-less ones.
  it('moves no owned value on a READY event, even when all sit on one other person', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    assert.deepEqual(await attach(workspace, P2, { updatedFields: ['status'] }), { outcome: 'attached', count: 0 });
    assert.deepEqual(
      workspace.state.facts.map((fact) => fact.personId),
      [P1, P1, P1],
    );
  });

  it('never moves a value that went to another document, or stopped being the holder’s, meanwhile', async () => {
    const workspace = onFirstPerson();
    workspace.state.document.personId = P2;
    const [first, second] = workspace.state.facts;
    const write = workspace.attach.setFactPerson;
    workspace.attach.setFactPerson = async (factId, documentId, fromId, personId) => {
      if (first !== undefined) first.extractedDocumentId = id(7);
      if (second !== undefined) second.subject = 'SPOUSE';
      return write(factId, documentId, fromId, personId);
    };
    assert.deepEqual(await attach(workspace, P2, { previousPersonId: P1 }), { outcome: 'attached', count: 1 });
    assert.deepEqual(
      workspace.state.facts.map((fact) => fact.personId),
      [P1, P1, P2],
    );
  });
});
