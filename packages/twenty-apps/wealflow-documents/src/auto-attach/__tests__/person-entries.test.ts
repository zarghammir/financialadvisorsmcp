import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_ID, id } from '../../company/__tests__/company-fakes.ts';
import { BIRTH_DATE, EMAIL, FIRST_NAME, LAST_NAME } from '../../person-from-documents/__tests__/person-fakes.ts';
import { OTHER_SEAL_KEY, TEST_SEAL_KEY } from '../../review/__tests__/sealed-fixture.ts';
import { FILER_PAGE_NOT_SEEN, SEVERAL_FILERS } from '../../sin-fingerprint/filer-fingerprint.ts';
import { readSealedFingerprint, sealFingerprint } from '../../sin-fingerprint/sin-fingerprint.ts';
import { autoRecordId, runAutoAttach } from '../attach-engine.ts';
import { ATTACH_SETTINGS, AUTO_ATTACH_FAMILIES } from '../attach-settings.ts';
import { nameMatchByWords, personNameIdentity } from '../person-subject.ts';
import {
  clientOnSin,
  fakeDocument,
  fakeTwenty,
  FILER,
  OLD_KEY,
  OTHER_DOCUMENT_ID,
  sealedOn,
  SOMEONE_ELSE,
  unreviewed,
} from './twenty-fake.ts';

// Synthetic only: made-up names, dates and fingerprints. Each family's settings line through the
// real person adapter and Twenty's calls, as the application.
const t1 = ({ dateOfBirth, email }: { dateOfBirth?: string; email?: string } = {}) => [
  unreviewed(1, 't1.first_name', FIRST_NAME),
  unreviewed(2, 't1.last_name', LAST_NAME),
  ...(dateOfBirth !== undefined ? [unreviewed(3, 't1.date_of_birth', dateOfBirth)] : []),
  ...(email !== undefined ? [unreviewed(4, 't1.email', email)] : []),
  unreviewed(5, 't1.line_15000_total_income', '52000'),
];
// #1152: a new person's id comes from the name, so a T1 and its notice at once make one person
const NEW_ID = autoRecordId('PERSON', personNameIdentity(`${FIRST_NAME} ${LAST_NAME}`), TEST_SEAL_KEY);
const run = (twenty: ReturnType<typeof fakeTwenty>, documentId = DOCUMENT_ID) => runAutoAttach(documentId, twenty.dependencies);

describe('the settings lines (#987)', () => {
  it('ships T1 and NOA on, slips off (product ruling 3), and the two company families on (#994)', () => {
    assert.deepEqual(AUTO_ATTACH_FAMILIES, ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS']);
    assert.deepEqual(
      ATTACH_SETTINGS.map(({ family, subject, enabled }) => [family, subject, enabled]),
      [['T1', 'PERSON', true], ['NOA', 'PERSON', true], ['TAX_FORM', 'PERSON', false], ['T2', 'COMPANY', true], ['CORPORATE_FINANCIALS', 'COMPANY', true]],
    );
  });
});

describe('the T1 entry (#987)', () => {
  it('makes a new client with the SIN fingerprint stored from the start, and only sure values', async () => {
    const twenty = fakeTwenty({ facts: [...t1({ email: EMAIL }), unreviewed(3, 't1.date_of_birth', BIRTH_DATE, { holdReason: 'low_confidence' })] });
    assert.deepEqual(await run(twenty), { outcome: 'created', recordId: NEW_ID, filled: 0, fillIncomplete: false });
    const [made] = twenty.state.people;
    assert.deepEqual({ ...made, sinFingerprint: null }, { id: NEW_ID, firstName: FIRST_NAME, lastName: LAST_NAME, dateOfBirth: null, primaryEmail: EMAIL, sinFingerprint: null });
    assert.deepEqual(readSealedFingerprint(NEW_ID, made.sinFingerprint, TEST_SEAL_KEY), FILER);
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.personId, NEW_ID);
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_CREATED');
    assert.deepEqual(twenty.writes, ['createPerson', 'linkDocument']);
    assert.deepEqual(twenty.outcomes, ['created'], 'the outcome code lands on the document (#1016)');
  });

  it('attaches to the one client with the same SIN and fills only their empty fields', async () => {
    const twenty = fakeTwenty({ facts: t1({ dateOfBirth: BIRTH_DATE, email: EMAIL }), people: [clientOnSin(1, { primaryEmail: 'kept@example.test' })] });
    assert.deepEqual(await run(twenty), { outcome: 'attached', recordId: id(1), filled: 1, fillIncomplete: false });
    assert.equal(twenty.state.people[0].primaryEmail, 'kept@example.test');
    assert.equal(twenty.state.people[0].dateOfBirth, BIRTH_DATE);
    assert.equal(twenty.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_ATTACHED');
  });

  it('gives a client with that SIN and no name yet the name read', async () => {
    const twenty = fakeTwenty({ facts: t1(), people: [clientOnSin(1, { firstName: '', lastName: '' })] });
    assert.equal((await run(twenty)).outcome, 'attached');
    assert.equal(`${twenty.state.people[0].firstName} ${twenty.state.people[0].lastName}`, `${FIRST_NAME} ${LAST_NAME}`);
  });

  it('puts the same file twice, and two runs at once, on one client', async () => {
    const documents = [fakeDocument(), fakeDocument({ id: OTHER_DOCUMENT_ID })];
    const facts = [...t1(), ...t1().map((fact) => ({ ...fact, id: `${fact.id.slice(0, -3)}9${fact.id.slice(-2)}`, extractedDocumentId: OTHER_DOCUMENT_ID }))];
    const twice = fakeTwenty({ documents, facts });
    assert.equal((await run(twice)).outcome, 'created');
    assert.equal((await run(twice, OTHER_DOCUMENT_ID)).outcome, 'attached');
    const atOnce = fakeTwenty({ documents, facts });
    assert.equal((await run(atOnce)).outcome, 'created');
    atOnce.state.staleOnce = [];
    assert.equal((await run(atOnce, OTHER_DOCUMENT_ID)).outcome, 'attached');
    for (const twenty of [twice, atOnce]) {
      assert.equal(twenty.state.people.length, 1);
      assert.equal(twenty.state.documents.get(OTHER_DOCUMENT_ID)?.personId, NEW_ID);
    }
  });

  // #1152: a file whose SIN can't be told goes by its name instead; nobody of that name: a new person
  const BY_NAME: [string, Parameters<typeof fakeTwenty>[0]][] = [
    ['no filer fingerprint', { documents: [fakeDocument({ sinFingerprint: null })] }],
    ['an identification page not seen', { documents: [fakeDocument({ sinFingerprint: FILER_PAGE_NOT_SEEN })] }],
    ['a first page choice left by a reading that never ended', { documents: [fakeDocument({ sinFingerprint: `first:${sealedOn(DOCUMENT_ID, FILER)}` })] }],
    ['a fingerprint sealed to another document', { documents: [fakeDocument({ sinFingerprint: sealedOn(OTHER_DOCUMENT_ID, FILER) })] }],
    ['a fingerprint sealed under another key', { documents: [fakeDocument({ sinFingerprint: sealFingerprint(DOCUMENT_ID, FILER, OTHER_SEAL_KEY) })] }],
  ];
  for (const [name, setup] of BY_NAME) {
    it(`makes a new person by name, with no fingerprint, for ${name}`, async () => {
      const twenty = fakeTwenty({ facts: t1(), ...setup });
      assert.deepEqual(await run(twenty), { outcome: 'created', recordId: NEW_ID, filled: 0, fillIncomplete: false });
      assert.equal(twenty.state.people[0].sinFingerprint, null);
    });
  }

  it('waits on a client of that name whose fingerprint seal fails: a name alone never files', async () => {
    const twenty = fakeTwenty({ facts: t1(), people: [clientOnSin(1, { sinFingerprint: sealedOn(id(2), FILER) })] });
    assert.deepEqual(await run(twenty), { outcome: 'wait', code: 'name_only_match' });
    assert.deepEqual(twenty.writes, []);
  });

  const WAITS: [string, Parameters<typeof fakeTwenty>[0], string][] = [
    // #1048: the reading's own word for why it chose no filer; the name read may be either one's
    ['several filers', { documents: [fakeDocument({ sinFingerprint: SEVERAL_FILERS })] }, 'several_filers'],
    ['the SIN on a client with a clearly different name', { people: [clientOnSin(1, { firstName: 'Jordan', lastName: 'Other' })] }, 'name_differs'],
    ['two clients with the SIN', { people: [clientOnSin(1), clientOnSin(2)] }, 'several_same_identity'],
    // #1152: the one of that name holds another SIN
    ['a client with the same name and a different SIN', { people: [clientOnSin(1, {}, SOMEONE_ELSE)] }, 'identity_differs'],
    ['a client whose SIN was read under another reader key', { people: [clientOnSin(1, { firstName: 'Jordan', lastName: 'Other' }, OLD_KEY)] }, 'identity_space_differs'],
    ['a first name not inside the full name read beside it', { facts: [...t1(), unreviewed(6, 't1.taxpayer_name', 'Jordan Other')] }, 'name_unsure'],
    ['a client list too long to read whole', { people: [clientOnSin(1)], peopleCapped: true }, 'list_incomplete'],
    ['facts too many to read whole', { factsCapped: true }, 'facts_unread'],
  ];
  for (const [name, setup, code] of WAITS) {
    it(`waits for ${name}`, async () => {
      const twenty = fakeTwenty({ facts: t1(), ...setup });
      assert.deepEqual(await run(twenty), { outcome: 'wait', code });
      assert.deepEqual(twenty.writes, []);
    });
  }

  it('never touches a T1 already on a company', async () => {
    const twenty = fakeTwenty({ documents: [fakeDocument({ companyId: id(9) })], facts: t1() });
    assert.deepEqual(await run(twenty), { outcome: 'skip', code: 'already_linked' });
  });

  it('leaves out a date it cannot read and an email that is not one, and keeps the name', async () => {
    const twenty = fakeTwenty({ facts: [...t1(), unreviewed(3, 't1.date_of_birth', '1980-13-45'), unreviewed(4, 't1.email', 'not an email')] });
    assert.equal((await run(twenty)).outcome, 'created');
    assert.equal(twenty.state.people[0].dateOfBirth, null);
    assert.equal(twenty.state.people[0].primaryEmail, null);
  });
});

describe('the NOA entry (#987)', () => {
  it('reads a notice’s one name field, "LAST, First"', async () => {
    const twenty = fakeTwenty({ documents: [fakeDocument({ documentFamily: 'NOA' })], facts: [unreviewed(6, 'noa.taxpayer_name', `${LAST_NAME.toUpperCase()}, ${FIRST_NAME}`)] });
    assert.equal((await run(twenty)).outcome, 'created');
    assert.equal(twenty.state.people[0].firstName, FIRST_NAME);
    assert.equal(twenty.state.people[0].lastName, LAST_NAME.toUpperCase());
  });

  it('attaches a notice to the client its T1 made', async () => {
    const twenty = fakeTwenty({ documents: [fakeDocument({ documentFamily: 'NOA' })], facts: [unreviewed(6, 'noa.taxpayer_name', `${LAST_NAME}, ${FIRST_NAME}`)], people: [clientOnSin(1)] });
    assert.equal((await run(twenty)).outcome, 'attached');
  });
});

describe('the slip entry (#987)', () => {
  it('waits for the advisor: the line exists, switched off', async () => {
    const twenty = fakeTwenty({ documents: [fakeDocument({ documentFamily: 'TAX_FORM' })], facts: t1() });
    assert.deepEqual(await run(twenty), { outcome: 'skip', code: 'not_auto_family' });
    assert.deepEqual(twenty.writes, []);
  });
});

describe('the person name compare (#987)', () => {
  it('is same by words, similar by a word left out, empty for a blank stored name, and never similar to a blank', () => {
    assert.equal(nameMatchByWords('Avery Testcase', 'testcase, AVERY'), 'same');
    assert.equal(nameMatchByWords('Avery Q Testcase', 'Avery Testcase'), 'similar');
    assert.equal(nameMatchByWords('Avery Testcase', 'Jordan Other'), 'differs');
    assert.equal(nameMatchByWords('Avery Testcase', ' '), 'empty');
    assert.equal(nameMatchByWords('', 'Avery Testcase'), 'differs');
  });
});
