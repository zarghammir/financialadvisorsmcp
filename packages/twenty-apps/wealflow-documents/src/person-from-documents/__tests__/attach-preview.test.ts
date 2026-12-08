import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ADVISOR, captureLogs, DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { sealFingerprint, type SinFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { type FillRow, handleAttachPreviewRequest, handleConfirmPersonRequest, handlePersonMatchesRequest } from '../handle-person-request.ts';
import { BIRTH_DATE, EMAIL, existingPerson, fakePersonWorkspace, FIRST_NAME, LAST_NAME, personDocument, personFact, t1Facts } from './person-fakes.ts';

// Synthetic only: made-up names, dates and addresses. A fingerprint stands for a SIN.
type Workspace = ReturnType<typeof fakePersonWorkspace>;

const preview = (workspace: Workspace, body: unknown, actorId: string | null = ADVISOR) =>
  handleAttachPreviewRequest({ body, actorId, dependencies: workspace.dependencies });
const confirm = (workspace: Workspace, body: unknown, actorId: string | null = ADVISOR) =>
  handleConfirmPersonRequest({ body, actorId, dependencies: workspace.dependencies });

const WRITES = ['createPerson', 'removePerson', 'linkDocument', 'updatePerson', 'writePersonFingerprint'];
const writes = (workspace: Workspace) => workspace.calls.map((call) => call.kind).filter((kind) => WRITES.includes(kind));
const outcomes = (rows: FillRow[]) => Object.fromEntries(rows.map((row) => [row.field, row.outcome]));

const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
const SOMEONE_ELSE: SinFingerprint = { ...FILER, hash: 'ba'.repeat(32) };
const sealedOn = (recordId: string, fingerprint: SinFingerprint) => sealFingerprint(recordId, fingerprint, TEST_SEAL_KEY);
const NAME = `${FIRST_NAME} ${LAST_NAME}`;

describe('person-attach-preview route (#676)', () => {
  it('shows, for a chosen client, what is the same, what is filled in and what stays, and writes nothing', async () => {
    const chosen = existingPerson(1, { primaryEmail: 'someone@example.test' });
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [chosen] });
    const response = await preview(workspace, { documentId: DOCUMENT_ID, link: chosen.id });
    assert.deepEqual(response, {
      ok: true,
      kind: 'link',
      displayName: NAME,
      keepsSin: false,
      rows: [
        { field: 'name', now: NAME, onDocument: NAME, outcome: 'same' },
        { field: 'dateOfBirth', now: null, onDocument: BIRTH_DATE, outcome: 'filled' },
        { field: 'email', now: 'someone@example.test', onDocument: EMAIL, outcome: 'kept' },
      ],
    });
    assert.deepEqual(writes(workspace), []);
    assert.equal(workspace.state.document.personId, null);
    assert.deepEqual(workspace.state.people[0], chosen);
  });

  it('shows what a new client starts with, and what stays empty', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE }) });
    const response = await preview(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.deepEqual(response, {
      ok: true,
      kind: 'create',
      displayName: NAME,
      keepsSin: false,
      rows: [
        { field: 'name', now: null, onDocument: NAME, outcome: 'filled' },
        { field: 'dateOfBirth', now: null, onDocument: BIRTH_DATE, outcome: 'filled' },
        { field: 'email', now: null, onDocument: null, outcome: 'unchanged' },
      ],
    });
    assert.deepEqual(writes(workspace), []);
    assert.deepEqual(workspace.state.people, []);
  });

  it('a date stored with a time, and an email stored in capitals, are the same and raise no note', async () => {
    const stored = existingPerson(1, { dateOfBirth: `${BIRTH_DATE}T00:00:00.000Z`, primaryEmail: EMAIL.toUpperCase() });
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [stored] });
    const response = await preview(workspace, { documentId: DOCUMENT_ID, link: stored.id });
    assert.ok(response.ok);
    assert.deepEqual(outcomes(response.rows), { name: 'same', dateOfBirth: 'same', email: 'same' });
    const confirmed = await confirm(workspace, { documentId: DOCUMENT_ID, link: stored.id });
    assert.ok(confirmed.ok);
    assert.deepEqual(confirmed.notes, []);
  });

  it('a name written another way is the same name; a name that differs stays the client’s', async () => {
    const same = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1, { firstName: FIRST_NAME.toUpperCase(), lastName: LAST_NAME.toLowerCase() })] });
    const sameRows = await preview(same, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(sameRows.ok);
    assert.equal(outcomes(sameRows.rows).name, 'same');
    const other = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1, { firstName: 'Jordan' })] });
    const otherRows = await preview(other, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(otherRows.ok);
    assert.deepEqual(otherRows.rows[0], { field: 'name', now: `Jordan ${LAST_NAME}`, onDocument: NAME, outcome: 'kept' });
    assert.equal(otherRows.displayName, `Jordan ${LAST_NAME}`);
  });

  it('EVERY MIX: the table says exactly what confirm-person then does to the client', async () => {
    let mixes = 0;
    for (const nameNow of ['', NAME, 'Jordan Other'])
      for (const dateNow of [null, BIRTH_DATE, '1979-01-01'])
        for (const emailNow of [null, EMAIL, 'someone@example.test'])
          for (const dateOnDocument of [undefined, BIRTH_DATE])
            for (const emailOnDocument of [undefined, EMAIL]) {
              const [firstName = '', lastName = ''] = nameNow.split(' ');
              const chosen = existingPerson(1, { firstName, lastName, dateOfBirth: dateNow, primaryEmail: emailNow });
              const stored = () => fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: dateOnDocument, email: emailOnDocument }), people: [chosen] });
              const label = JSON.stringify([nameNow, dateNow, emailNow, dateOnDocument ?? null, emailOnDocument ?? null]);
              const shown = await preview(stored(), { documentId: DOCUMENT_ID, link: chosen.id });
              assert.ok(shown.ok, label);
              const after = stored();
              const done = await confirm(after, { documentId: DOCUMENT_ID, link: chosen.id });
              assert.ok(done.ok, label);
              const person = after.state.people[0];
              const nowAfter: Record<string, string | null> = {
                name: `${person.firstName} ${person.lastName}`.trim() || null,
                dateOfBirth: person.dateOfBirth,
                email: person.primaryEmail,
              };
              for (const row of shown.rows) {
                // filled: the document's value is on the client afterwards; anything else: the client's is untouched
                assert.equal(nowAfter[row.field], row.outcome === 'filled' ? row.onDocument : row.now, `${label} ${row.field} ${row.outcome}`);
                if (row.outcome === 'filled') assert.equal(row.now, null, label);
                if (row.outcome === 'unchanged') assert.equal(row.onDocument, null, label);
                if (row.outcome === 'kept' || row.outcome === 'same') assert.ok(row.now !== null && row.onDocument !== null, label);
              }
              // a difference the table shows as kept is the difference confirm notes
              assert.equal(done.notes.includes('email_differs'), outcomes(shown.rows).email === 'kept', label);
              assert.equal(done.notes.includes('date_of_birth_differs'), outcomes(shown.rows).dateOfBirth === 'kept', label);
              mixes += 1;
            }
    assert.equal(mixes, 108);
  });

  it('REFUSALS: answers what confirm-person would answer, for every check made before a write, and writes nothing', async () => {
    const link = { documentId: DOCUMENT_ID, link: id(1) };
    const create = { documentId: DOCUMENT_ID, create: true };
    const people = [existingPerson(1)];
    const cases: [string, () => Workspace, unknown, string | null, string][] = [
      ['no member', () => fakePersonWorkspace({ facts: t1Facts(), people }), link, null, 'no_member'],
      ['a body that is neither', () => fakePersonWorkspace({ facts: t1Facts(), people }), { documentId: DOCUMENT_ID, create: true, link: id(1) }, ADVISOR, 'bad_request'],
      ['a role that may not', () => fakePersonWorkspace({ facts: t1Facts(), people, mayConfirm: false }), link, ADVISOR, 'not_allowed'],
      ['a role that may link but not create', () => fakePersonWorkspace({ facts: t1Facts(), people, mayConfirm: { create: false, link: true } }), create, ADVISOR, 'not_allowed'],
      ['a missing document', () => fakePersonWorkspace({ facts: t1Facts(), people }), { documentId: id(77), link: id(1) }, ADVISOR, 'not_found'],
      ['another kind of document', () => fakePersonWorkspace({ document: personDocument({ documentFamily: 'T2' }), facts: t1Facts(), people }), link, ADVISOR, 'not_person_document'],
      ['too many values', () => fakePersonWorkspace({ facts: t1Facts(), people, factsComplete: false }), link, ADVISOR, 'too_many'],
      ['no approved name', () => fakePersonWorkspace({ facts: t1Facts({ sealed: false }), people }), create, ADVISOR, 'no_name'],
      ['two names', () => fakePersonWorkspace({ facts: [...t1Facts(), personFact(8, 't1.taxpayer_name', 'Jordan Other')], people }), link, ADVISOR, 'values_conflict'],
      ['a date that cannot be read', () => fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: 'sometime' }), people }), link, ADVISOR, 'date_of_birth_unreadable'],
      ['still being read', () => fakePersonWorkspace({ document: personDocument({ status: 'PROCESSING' }), facts: t1Facts(), people }), link, ADVISOR, 'still_reading'],
      ['already on someone else', () => fakePersonWorkspace({ document: personDocument({ personId: id(2) }), facts: t1Facts(), people }), link, ADVISOR, 'already_linked'],
      ['already on someone, create', () => fakePersonWorkspace({ document: personDocument({ personId: id(1) }), facts: t1Facts(), people }), create, ADVISOR, 'already_linked'],
      ['an unknown client', () => fakePersonWorkspace({ facts: t1Facts(), people }), { documentId: DOCUMENT_ID, link: id(55) }, ADVISOR, 'person_not_found'],
      ['a fingerprint that cannot be read', () => fakePersonWorkspace({ facts: t1Facts(), people, failFingerprintRead: true }), link, ADVISOR, 'sin_check_failed'],
      [
        'the client’s fingerprint cannot be read',
        () => fakePersonWorkspace({ facts: t1Facts(), people, documentFingerprint: sealedOn(DOCUMENT_ID, FILER), failPeopleFingerprintRead: true }),
        link,
        ADVISOR,
        'sin_check_failed',
      ],
      [
        'the client holds a different fingerprint',
        () => fakePersonWorkspace({ facts: t1Facts(), people, documentFingerprint: sealedOn(DOCUMENT_ID, FILER), personFingerprints: { [id(1)]: sealedOn(id(1), SOMEONE_ELSE) } }),
        link,
        ADVISOR,
        'sin_conflict',
      ],
    ];
    for (const [label, stored, body, actorId, code] of cases) {
      const shownOn = stored();
      assert.deepEqual(await preview(shownOn, body, actorId), { ok: false, code }, label);
      assert.deepEqual(writes(shownOn), [], label);
      // the write route refuses the same way
      assert.deepEqual(await confirm(stored(), body, actorId), { ok: false, code }, `${label} (confirm)`);
    }
    assert.equal(cases.length, 17);
  });

  it('says only that the fingerprint will be kept: never a fingerprint, and never when the client already holds one', async () => {
    const fresh = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1)], documentFingerprint: sealedOn(DOCUMENT_ID, FILER) });
    const { result, printed } = await captureLogs(() => preview(fresh, { documentId: DOCUMENT_ID, link: id(1) }));
    assert.ok(result.ok);
    assert.equal(result.keepsSin, true);
    const sent = JSON.stringify(result);
    for (const secret of [FILER.hash, FILER.keyId, sealedOn(DOCUMENT_ID, FILER)]) assert.ok(!sent.includes(secret) && !printed.includes(secret));
    assert.deepEqual(writes(fresh), []);
    assert.equal(fresh.state.personFingerprints.size, 0);

    const holds = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1)], documentFingerprint: sealedOn(DOCUMENT_ID, FILER), personFingerprints: { [id(1)]: sealedOn(id(1), FILER) } });
    const same = await preview(holds, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(same.ok);
    assert.equal(same.keepsSin, false);
    const created = await preview(fakePersonWorkspace({ facts: t1Facts(), documentFingerprint: sealedOn(DOCUMENT_ID, FILER) }), { documentId: DOCUMENT_ID, create: true });
    assert.ok(created.ok);
    assert.equal(created.keepsSin, true);
  });

  it('logs counts only: never a name, a date of birth or an email', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [existingPerson(1, { primaryEmail: 'someone@example.test' })] });
    const { printed } = await captureLogs(() => preview(workspace, { documentId: DOCUMENT_ID, link: id(1) }));
    for (const value of [FIRST_NAME, LAST_NAME, BIRTH_DATE, EMAIL, 'someone@example.test']) assert.ok(!printed.includes(value), value);
    assert.match(printed, /person_attach_preview kind=link filled=1 kept=1/);
  });

  it('a document already filed under the chosen client is previewed, as confirm-person fills it', async () => {
    const workspace = fakePersonWorkspace({ document: personDocument({ personId: id(1) }), facts: t1Facts({ dateOfBirth: BIRTH_DATE }), people: [existingPerson(1)] });
    const response = await preview(workspace, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(response.ok);
    assert.equal(outcomes(response.rows).dateOfBirth, 'filled');
  });

  // CR-1 note F: the saved line must be what the attach found, not the table shown before it.
  it('confirm-person answers what it found at that moment, even when the client changed after the preview', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [existingPerson(1)] });
    const before = await preview(workspace, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(before.ok);
    assert.deepEqual(outcomes(before.rows), { name: 'same', dateOfBirth: 'filled', email: 'filled' });
    // someone types another email on the client between the table and the button
    workspace.state.people[0] = { ...existingPerson(1), primaryEmail: 'typed@example.test' };
    const answer = await confirm(workspace, { documentId: DOCUMENT_ID, link: id(1) });
    assert.ok(answer.ok);
    assert.deepEqual(Object.fromEntries(answer.fill.map((found) => [found.field, found.outcome])), { name: 'same', dateOfBirth: 'filled', email: 'kept' });
    assert.equal(workspace.state.people[0]?.primaryEmail, 'typed@example.test');
    // the answer carries outcomes only: no name, date of birth or email
    assert.ok(!JSON.stringify(answer).includes(EMAIL) && !JSON.stringify(answer).includes(BIRTH_DATE) && !JSON.stringify(answer).includes(LAST_NAME));
    // a new client has no fill to report
    const created = await confirm(fakePersonWorkspace({ facts: t1Facts() }), { documentId: DOCUMENT_ID, create: true });
    assert.ok(created.ok && created.fill.length === 0);
  });
});

// CR-1 finding B: the box may say "no client has this SIN" only when a SIN was compared.
describe('person-matches says whether a SIN was compared (#676)', () => {
  const matches = (workspace: Workspace) => handlePersonMatchesRequest({ body: { documentId: DOCUMENT_ID }, actorId: ADVISOR, dependencies: workspace.dependencies });
  const compared = async (options: Parameters<typeof fakePersonWorkspace>[0]) => {
    const { result, printed } = await captureLogs(() => matches(fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1)], ...options })));
    assert.ok(result.ok);
    // yes or no only: the answer and the log never carry a fingerprint
    assert.ok(!JSON.stringify(result).includes(FILER.hash) && !printed.includes(FILER.hash));
    return result.sinCompared;
  };

  it('yes when the document’s fingerprint was compared with the clients’', async () => {
    assert.equal(await compared({ documentFingerprint: sealedOn(DOCUMENT_ID, FILER) }), true);
    assert.equal(await compared({ documentFingerprint: sealedOn(DOCUMENT_ID, FILER), personFingerprints: { [id(1)]: sealedOn(id(1), SOMEONE_ELSE) } }), true);
  });

  it('NEGATIVE: no when the document has none, its seal fails, or either read fails', async () => {
    assert.equal(await compared({}), false);
    assert.equal(await compared({ documentFingerprint: sealedOn(id(9), FILER) }), false);
    assert.equal(await compared({ documentFingerprint: sealedOn(DOCUMENT_ID, FILER), failFingerprintRead: true }), false);
    assert.equal(await compared({ documentFingerprint: sealedOn(DOCUMENT_ID, FILER), failPeopleFingerprintRead: true }), false);
  });
});
