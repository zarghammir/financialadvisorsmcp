import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ADVISOR, captureLogs, DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { readSealedFingerprint, sealFingerprint, type SinFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { CONFIRM_PERSON_NOTES, type FillOutcome, handleConfirmPersonRequest, handlePersonMatchesRequest } from '../handle-person-request.ts';
import {
  BIRTH_DATE,
  EMAIL,
  existingPerson,
  fakePersonWorkspace,
  FIRST_NAME,
  LAST_NAME,
  noaFacts,
  personDocument,
  personFact,
  t1Facts,
} from './person-fakes.ts';

type Workspace = ReturnType<typeof fakePersonWorkspace>;

const matches = (workspace: Workspace, body: unknown = { documentId: DOCUMENT_ID }, actorId: string | null = ADVISOR) =>
  handlePersonMatchesRequest({ body, actorId, dependencies: workspace.dependencies });

const confirm = (workspace: Workspace, body: unknown, actorId: string | null = ADVISOR) =>
  handleConfirmPersonRequest({ body, actorId, dependencies: workspace.dependencies });

const kinds = (workspace: Workspace) => workspace.calls.map((call) => call.kind);

// what a link's answer says it found for the client's name, date of birth and email (#676)
const fill = (name: FillOutcome, dateOfBirth: FillOutcome, email: FillOutcome) => [
  { field: 'name', outcome: name },
  { field: 'dateOfBirth', outcome: dateOfBirth },
  { field: 'email', outcome: email },
];
const NAME_ONLY = fill('same', 'unchanged', 'unchanged');

const SAME_BIRTH = existingPerson(1, { dateOfBirth: BIRTH_DATE });

describe('person-matches route (#531)', () => {
  it('lists a person with the same name and date of birth, and writes nothing', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [SAME_BIRTH] });
    assert.deepEqual(await matches(workspace), {
      ok: true,
      linkedPersonId: null,
      firstName: FIRST_NAME,
      lastName: LAST_NAME,
      hasDateOfBirth: true,
      hasEmail: true,
      // this document carries no fingerprint, so no SIN was compared
      sinCompared: false,
      matches: [
        { personId: SAME_BIRTH.id, displayName: `${FIRST_NAME} ${LAST_NAME}`, level: 'likely', matchedFacts: ['fullName', 'dateOfBirth'] },
      ],
      complete: true,
    });
    assert.deepEqual(workspace.calls, []);
  });

  it('lists nobody for the same name alone, or the same email alone (rule a)', async () => {
    const workspace = fakePersonWorkspace({
      facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }),
      people: [existingPerson(1), existingPerson(2, { firstName: 'Jordan', lastName: 'Other', primaryEmail: EMAIL })],
    });
    const response = await matches(workspace);
    assert.ok(response.ok);
    assert.deepEqual(response.matches, []);
  });

  it('never sends the date of birth or the email back, and never logs a name, date or email', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [SAME_BIRTH] });
    const { result, printed } = await captureLogs(() => matches(workspace));
    for (const secret of [BIRTH_DATE, EMAIL]) assert.ok(!JSON.stringify(result).includes(secret), secret);
    for (const secret of [BIRTH_DATE, EMAIL, FIRST_NAME, LAST_NAME]) assert.ok(!printed.includes(secret), secret);
  });

  it('counts only sealed decisions: an unsealed name leaves no name', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ sealed: false }), people: [SAME_BIRTH] });
    assert.deepEqual(await matches(workspace), { ok: false, code: 'no_name' });
  });

  it('reads a notice’s person from its one name field', async () => {
    const workspace = fakePersonWorkspace({ document: personDocument({ documentFamily: 'NOA' }), facts: noaFacts('TESTCASE, Avery') });
    const response = await matches(workspace);
    assert.ok(response.ok, JSON.stringify(response));
    assert.deepEqual([response.firstName, response.lastName], [FIRST_NAME, 'TESTCASE']);
  });

  it('refuses a non-member, a bad body, a missing document and every family but T1 and NOA', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    assert.deepEqual(await matches(workspace, { documentId: DOCUMENT_ID }, null), { ok: false, code: 'no_member' });
    assert.deepEqual(await matches(workspace, { documentId: 'not-an-id' }), { ok: false, code: 'bad_request' });
    assert.deepEqual(await matches(workspace, { documentId: id(77) }), { ok: false, code: 'not_found' });
    for (const documentFamily of ['T2', 'CRA_ACCOUNT_STATEMENT', 'UNKNOWN', null]) {
      const other = fakePersonWorkspace({ document: personDocument({ documentFamily }), facts: t1Facts() });
      assert.deepEqual(await matches(other), { ok: false, code: 'not_person_document' }, String(documentFamily));
    }
  });

  it('NEGATIVE: refuses a document whose fact list is incomplete, and writes nothing (#783)', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE }), people: [SAME_BIRTH], factsComplete: false });
    assert.deepEqual(await matches(workspace), { ok: false, code: 'too_many' });
    assert.deepEqual(workspace.calls, []);
  });

  it('names the facts that disagree, never their values', async () => {
    const workspace = fakePersonWorkspace({ facts: [...t1Facts(), personFact(8, 't1.taxpayer_name', 'Jordan Other')] });
    assert.deepEqual(await matches(workspace), { ok: false, code: 'values_conflict', factNames: ['t1.first_name', 't1.last_name', 't1.taxpayer_name'] });
  });
});

describe('confirm-person route (#531)', () => {
  it('creates the person from the reviewed values and links the document', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }) });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.ok(response.ok && response.created, JSON.stringify(response));
    assert.deepEqual(workspace.calls[0], {
      kind: 'createPerson',
      arguments: [{ firstName: FIRST_NAME, lastName: LAST_NAME, email: EMAIL, dateOfBirth: BIRTH_DATE }],
    });
    assert.deepEqual(kinds(workspace), ['createPerson', 'linkDocument']);
    assert.equal(workspace.state.document.personId, response.personId);
  });

  it('creates without a date of birth or email that was never approved', async () => {
    const workspace = fakePersonWorkspace({
      facts: [...t1Facts(), personFact(3, 't1.date_of_birth', BIRTH_DATE, false), personFact(4, 't1.email', EMAIL, false)],
    });
    await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.deepEqual(workspace.calls[0]?.arguments, [{ firstName: FIRST_NAME, lastName: LAST_NAME, email: null, dateOfBirth: null }]);
  });

  it('links a chosen person and fills only what it lacks, noting what differs', async () => {
    const chosen = existingPerson(1, { primaryEmail: 'someone@example.test' });
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [chosen] });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: chosen.id });
    assert.deepEqual(response, { ok: true, personId: chosen.id, created: false, notes: ['email_differs'], fill: fill('same', 'filled', 'kept') });
    assert.deepEqual(workspace.calls[workspace.calls.length - 1], { kind: 'updatePerson', arguments: [chosen.id, { dateOfBirth: BIRTH_DATE }] });
    assert.deepEqual(workspace.state.people[0], { ...chosen, dateOfBirth: BIRTH_DATE });
  });

  it('never overwrites a date of birth on file, and writes nothing when nothing is missing', async () => {
    const chosen = existingPerson(1, { dateOfBirth: '1979-01-01', primaryEmail: EMAIL });
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [chosen] });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: chosen.id });
    assert.deepEqual(response, { ok: true, personId: chosen.id, created: false, notes: ['date_of_birth_differs'], fill: fill('same', 'kept', 'same') });
    assert.deepEqual(kinds(workspace), ['linkDocument']);
  });

  it('fills a person with no name, and says so when a fill lost to a value typed in meanwhile', async () => {
    const chosen = existingPerson(1, { firstName: '', lastName: '' });
    const workspace = fakePersonWorkspace({ facts: t1Facts(), people: [chosen] });
    await confirm(workspace, { documentId: DOCUMENT_ID, link: chosen.id });
    assert.deepEqual(workspace.state.people[0], { ...chosen, firstName: FIRST_NAME, lastName: LAST_NAME });

    const typed = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE }), people: [existingPerson(2)] });
    typed.dependencies.updatePerson = async () => false;
    const response = await confirm(typed, { documentId: DOCUMENT_ID, link: id(2) });
    assert.deepEqual(response, { ok: true, personId: id(2), created: false, notes: ['person_not_updated'], fill: fill('same', 'filled', 'unchanged') });
  });

  it('fills the person a document was filed under, without linking again', async () => {
    const chosen = existingPerson(1);
    const workspace = fakePersonWorkspace({
      document: personDocument({ personId: chosen.id }),
      facts: t1Facts({ dateOfBirth: BIRTH_DATE }),
      people: [chosen],
    });
    assert.ok((await confirm(workspace, { documentId: DOCUMENT_ID, link: chosen.id })).ok);
    assert.deepEqual(kinds(workspace), ['updatePerson']);
  });

  it('refuses a document already on another person, and a create for a linked one, writing nothing', async () => {
    const workspace = fakePersonWorkspace({ document: personDocument({ personId: id(5) }), facts: t1Facts(), people: [existingPerson(1)] });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: id(1) }), { ok: false, code: 'already_linked' });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'already_linked' });
    assert.deepEqual(workspace.calls, []);
  });

  it('removes its new person when another advisor linked the document first', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), linkedMeanwhile: id(5) });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'already_linked' });
    assert.deepEqual(kinds(workspace), ['createPerson', 'linkDocument', 'removePerson']);
    assert.deepEqual(workspace.state.people, []);
    assert.equal(workspace.state.document.personId, id(5));
  });

  it('keeps its new person when the link’s reply is lost, since the link may have landed', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), linkThrowsAfterCommit: true });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'link_unknown' });
    assert.ok(!kinds(workspace).includes('removePerson'));
    assert.equal(workspace.state.people.length, 1);
  });

  it('refuses a link the document lost meanwhile, and writes nothing else', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE }), people: [existingPerson(1)], linkedMeanwhile: id(5) });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: id(1) }), { ok: false, code: 'already_linked' });
    assert.deepEqual(kinds(workspace), ['linkDocument']);
  });

  it('logs only the kind of a failed write, never what it echoed', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts({ dateOfBirth: BIRTH_DATE, email: EMAIL }), failCreate: true });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, create: true }));
    assert.deepEqual(result, { ok: false, code: 'write_failed' });
    for (const secret of [BIRTH_DATE, EMAIL, FIRST_NAME, LAST_NAME]) assert.ok(!printed.includes(secret), secret);
  });

  it('writes nothing for a caller whose role may not, nor while the document is read', async () => {
    const barred = fakePersonWorkspace({ facts: t1Facts(), people: [existingPerson(1)], mayConfirm: { create: false, link: true } });
    assert.deepEqual(await confirm(barred, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'not_allowed' });
    const reading = fakePersonWorkspace({ document: personDocument({ status: 'PROCESSING' }), facts: t1Facts() });
    assert.deepEqual(await confirm(reading, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'still_reading' });
    assert.deepEqual([...barred.calls, ...reading.calls], []);
  });

  it('refuses a non-member, an unknown person, a body that is neither create nor link, and an unreviewed name', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts() });
    for (const actorId of [null, '']) {
      assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, create: true }, actorId), { ok: false, code: 'no_member' });
    }
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: id(9) }), { ok: false, code: 'person_not_found' });
    for (const body of [
      { documentId: DOCUMENT_ID },
      { documentId: DOCUMENT_ID, create: true, link: id(1) },
      { documentId: DOCUMENT_ID, create: 'yes' },
      { documentId: DOCUMENT_ID, link: 'not-an-id' },
    ]) {
      assert.deepEqual(await confirm(workspace, body), { ok: false, code: 'bad_request' }, JSON.stringify(body));
    }
    const unsealed = fakePersonWorkspace({ facts: t1Facts({ sealed: false }) });
    assert.deepEqual(await confirm(unsealed, { documentId: DOCUMENT_ID, create: true }), { ok: false, code: 'no_name' });
    assert.deepEqual([...workspace.calls, ...unsealed.calls], []);
  });
});

// #671: synthetic fingerprints, letters only; a fingerprint stands for a SIN the reader saw.
const FILER: SinFingerprint = { keyId: 'abcdefgh', hash: 'ab'.repeat(32) };
const SOMEONE_ELSE: SinFingerprint = { ...FILER, hash: 'ba'.repeat(32) };
const sealedOn = (recordId: string, fingerprint: SinFingerprint) => sealFingerprint(recordId, fingerprint, TEST_SEAL_KEY);
const NOTICE = personDocument({ documentFamily: 'NOA' });
const T1_PERSON = existingPerson(1, { firstName: 'Avery', lastName: 'Testcase' });
// A record id is a UUID, whose last group can be all digits; the check is for anything else.
const UUID_SHAPE = /(?<![0-9a-f-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f-])/g;
const hasNineDigitRun = (text: string) => /[0-9]{9}/.test(text.replace(UUID_SHAPE, 'record-id'));

describe('a document finds its person by SIN fingerprint (#671)', () => {
  it('the 9-digit check skips only a whole record id, never a run beside or inside another shape', () => {
    const nine = '1'.repeat(9);
    const recordId = `00000000-0000-4000-8000-${'0'.repeat(12)}`;
    assert.equal(hasNineDigitRun(`id ${recordId} done`), false);
    assert.equal(hasNineDigitRun(JSON.stringify({ personId: recordId })), false);
    for (const text of [nine, `${recordId} ${nine}`, `${recordId}${nine}`, `${nine}${recordId}`, `${recordId}-${nine}`, `0000000-0000-4000-8000-${'0'.repeat(12)}`, `00000000-0000-4000-8000-${'0'.repeat(13)}`, `00000000 0000 4000 8000 ${'0'.repeat(12)}`]) {
      assert.equal(hasNineDigitRun(text), true, `case ${text.length}`);
    }
  });

  it('lists the person who holds the same fingerprint as strong, under any name', async () => {
    const workspace = fakePersonWorkspace({
      document: NOTICE,
      facts: noaFacts('OTHERNAME, Jordan'),
      people: [T1_PERSON, existingPerson(2)],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, FILER), [id(2)]: sealedOn(id(2), SOMEONE_ELSE) },
    });
    const { result, printed } = await captureLogs(() => matches(workspace));
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.matches, [
      { personId: T1_PERSON.id, displayName: `${FIRST_NAME} ${LAST_NAME}`, level: 'strong', matchedFacts: ['sin'] },
    ]);
    assert.match(printed, /sin=on/);
    // Neither the answer nor the log carries a fingerprint or a 9-digit run.
    for (const out of [JSON.stringify(result), printed]) {
      assert.ok(!out.includes(FILER.hash) && !out.includes(SOMEONE_ELSE.hash));
      assert.ok(!hasNineDigitRun(out));
    }
    assert.deepEqual(workspace.calls, [{ kind: 'readPeopleFingerprints', arguments: [[T1_PERSON.id, id(2)]] }]);
  });

  it('counts a fingerprint copied from another record as none, on the document or the person', async () => {
    const copiedOnPerson = fakePersonWorkspace({
      document: NOTICE,
      facts: noaFacts('OTHERNAME, Jordan'),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(id(2), FILER) },
    });
    const copiedOnDocument = fakePersonWorkspace({
      document: NOTICE,
      facts: noaFacts('OTHERNAME, Jordan'),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(id(77), FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, FILER) },
    });
    for (const workspace of [copiedOnPerson, copiedOnDocument]) {
      const response = await matches(workspace);
      assert.ok(response.ok);
      assert.deepEqual(response.matches, []);
    }
    // control: the same person, sealed right, is found
    const sealedRight = fakePersonWorkspace({
      document: NOTICE,
      facts: noaFacts('OTHERNAME, Jordan'),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, FILER) },
    });
    const found = await matches(sealedRight);
    assert.ok(found.ok);
    assert.equal(found.matches.length, 1);
  });

  it('still lists name matches when the fingerprint can’t be read, and logs only that it failed', async () => {
    const workspace = fakePersonWorkspace({
      facts: t1Facts({ dateOfBirth: BIRTH_DATE }),
      people: [SAME_BIRTH],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      failFingerprintRead: true,
    });
    const { result, printed } = await captureLogs(() => matches(workspace));
    assert.ok(result.ok);
    assert.deepEqual(result.matches.map((match) => match.level), ['likely']);
    assert.match(printed, /sin=failed/);
    assert.ok(!printed.includes(FILER.hash) && !hasNineDigitRun(printed));
  });

  it('refuses to link a person who holds a different fingerprint, and writes nothing', async () => {
    const workspace = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, SOMEONE_ELSE) },
    });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }));
    assert.deepEqual(result, { ok: false, code: 'sin_conflict' });
    assert.ok(!printed.includes(FILER.hash) && !printed.includes(SOMEONE_ELSE.hash) && !hasNineDigitRun(printed));
    assert.deepEqual(kinds(workspace), ['readPeopleFingerprints']);
    assert.equal(workspace.state.document.personId, null);
    assert.equal(workspace.state.personFingerprints.get(T1_PERSON.id), sealedOn(T1_PERSON.id, SOMEONE_ELSE));
    // control: the same fingerprint links
    const same = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, FILER) },
    });
    const linked = await confirm(same, { documentId: DOCUMENT_ID, link: T1_PERSON.id });
    assert.deepEqual(linked, { ok: true, personId: T1_PERSON.id, created: false, notes: [], fill: NAME_ONLY });
    assert.deepEqual(kinds(same), ['readPeopleFingerprints', 'linkDocument']);
  });

  it('refuses the different fingerprint even on the person the document was filed under', async () => {
    const workspace = fakePersonWorkspace({
      document: personDocument({ personId: T1_PERSON.id }),
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, SOMEONE_ELSE) },
    });
    assert.deepEqual(await confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }), { ok: false, code: 'sin_conflict' });
    assert.deepEqual(kinds(workspace), ['readPeopleFingerprints']);
  });

  it('gives a linked person with none the document’s fingerprint, sealed to that person', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), people: [T1_PERSON], documentFingerprint: sealedOn(DOCUMENT_ID, FILER) });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }));
    assert.deepEqual(result, { ok: true, personId: T1_PERSON.id, created: false, notes: [], fill: NAME_ONLY });
    const stored = workspace.state.personFingerprints.get(T1_PERSON.id);
    assert.deepEqual(readSealedFingerprint(T1_PERSON.id, stored, TEST_SEAL_KEY), FILER);
    assert.equal(readSealedFingerprint(DOCUMENT_ID, stored, TEST_SEAL_KEY), undefined);
    assert.ok(!hasNineDigitRun(stored ?? '') && !hasNineDigitRun(JSON.stringify(result)) && !hasNineDigitRun(printed));
    assert.ok(!printed.includes(FILER.hash));
  });

  it('never overwrites what a person holds, even a value whose seal fails; it notes it instead', async () => {
    const handTyped = 'typed by hand';
    const workspace = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: handTyped },
    });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id });
    assert.deepEqual(response, { ok: true, personId: T1_PERSON.id, created: false, notes: [CONFIRM_PERSON_NOTES.SIN_FINGERPRINT_NOT_STORED], fill: NAME_ONLY });
    assert.equal(workspace.state.personFingerprints.get(T1_PERSON.id), handTyped);
  });

  it('keeps the link when the fingerprint write fails, and logs only the error’s kind', async () => {
    const workspace = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      failFingerprintWrite: true,
    });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }));
    assert.deepEqual(result, { ok: true, personId: T1_PERSON.id, created: false, notes: [CONFIRM_PERSON_NOTES.SIN_FINGERPRINT_NOT_STORED], fill: NAME_ONLY });
    assert.equal(workspace.state.document.personId, T1_PERSON.id);
    assert.ok(!printed.includes(FILER.hash) && !hasNineDigitRun(printed));
  });

  it('still creates when someone else holds the same fingerprint, and gives the new person its own seal', async () => {
    const workspace = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: sealedOn(T1_PERSON.id, FILER) },
    });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, create: true });
    assert.ok(response.ok && response.created, JSON.stringify(response));
    assert.deepEqual(response.notes, []);
    assert.deepEqual(kinds(workspace), ['createPerson', 'linkDocument', 'writePersonFingerprint']);
    const stored = workspace.state.personFingerprints.get(response.personId);
    assert.deepEqual(readSealedFingerprint(response.personId, stored, TEST_SEAL_KEY), FILER);
    assert.ok(!hasNineDigitRun(stored ?? '') && !hasNineDigitRun(JSON.stringify(response)));
  });

  it('refuses to confirm when the document’s fingerprint can’t be read, writing nothing', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), people: [T1_PERSON], failFingerprintRead: true });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }));
    assert.deepEqual(result, { ok: false, code: 'sin_check_failed' });
    assert.deepEqual(workspace.calls, []);
    assert.ok(!printed.includes('could not read') && !hasNineDigitRun(printed));
  });

  it('refuses to confirm when the person’s fingerprint can’t be read: no link, no fill, no fingerprint written', async () => {
    const held = sealedOn(T1_PERSON.id, FILER);
    const workspace = fakePersonWorkspace({
      facts: t1Facts(),
      people: [T1_PERSON],
      documentFingerprint: sealedOn(DOCUMENT_ID, FILER),
      personFingerprints: { [T1_PERSON.id]: held },
      failPeopleFingerprintRead: true,
    });
    const { result, printed } = await captureLogs(() => confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id }));
    assert.deepEqual(result, { ok: false, code: 'sin_check_failed' });
    // the read was tried, and nothing after it
    assert.deepEqual(kinds(workspace), ['readPeopleFingerprints']);
    assert.equal(workspace.state.document.personId, null);
    assert.equal(workspace.state.personFingerprints.get(T1_PERSON.id), held);
    assert.ok(!printed.includes('could not read') && !printed.includes(held) && !hasNineDigitRun(printed));
  });

  it('works as before for a document with no fingerprint: no fingerprint read or write', async () => {
    const workspace = fakePersonWorkspace({ facts: t1Facts(), people: [T1_PERSON] });
    const response = await confirm(workspace, { documentId: DOCUMENT_ID, link: T1_PERSON.id });
    assert.deepEqual(response, { ok: true, personId: T1_PERSON.id, created: false, notes: [], fill: NAME_ONLY });
    assert.deepEqual(kinds(workspace), ['linkDocument']);
  });
});
