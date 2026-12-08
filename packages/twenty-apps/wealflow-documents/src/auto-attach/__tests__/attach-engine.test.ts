import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ADVISOR, captureLogs, DOCUMENT_ID, id, NOW } from '../../company/__tests__/company-fakes.ts';
import { UUID } from '../../review/review-decision.ts';
import { OTHER_SEAL_KEY, TEST_SEAL_KEY, withReviewSeal } from '../../review/__tests__/sealed-fixture.ts';
import {
  type AttachDocument,
  type AttachEngineDependencies,
  type AttachEntry,
  attachOutcomeCode,
  autoRecordId,
  collectSure,
  handleAutoAttachEvent,
  runAutoAttach,
  SKIP_CODES,
  WAIT_CODES,
} from '../attach-engine.ts';
import { nameMatchByWords } from '../person-subject.ts';
import { type FakeFact, unreviewed } from './twenty-fake.ts';

// The engine with a made-up kind of record whose identity is read from the facts, as a company's is:
// no person code, so the decision table is tested once for every family.
type Thing = { id: string; name: string; key: string | null; space?: string; note: string | null };

const KEY = 'k-111';
const OTHER_KEY = 'k-222';
const NAME = 'Avery Testcase';
const NOTE = 'made-up note';
const OTHER_DOCUMENT_ID = id(77);

const facts = (change: { name?: string; key?: string; note?: string } = {}, documentId = DOCUMENT_ID): FakeFact[] => [
  unreviewed(1, 'x.name', change.name ?? NAME, { extractedDocumentId: documentId }),
  unreviewed(2, 'x.key', change.key ?? KEY, { extractedDocumentId: documentId }),
  ...(change.note !== undefined ? [unreviewed(3, 'x.note', change.note, { extractedDocumentId: documentId })] : []),
];

const READY_DOCUMENT: AttachDocument = { id: DOCUMENT_ID, documentFamily: 'X', status: 'READY', personId: null, companyId: null, values: {} };

const fakeEngine = ({
  documents = [READY_DOCUMENT],
  documentFacts = facts(),
  things = [],
  thingsComplete = true,
  factsComplete = true,
  deletedIds = [],
  linkedMeanwhile,
  linkThrows = false,
  enabled = true,
}: {
  documents?: AttachDocument[];
  documentFacts?: FakeFact[];
  things?: Thing[];
  thingsComplete?: boolean;
  factsComplete?: boolean;
  deletedIds?: string[];
  linkedMeanwhile?: string;
  linkThrows?: boolean;
  enabled?: boolean;
} = {}) => {
  const state = {
    documents: new Map(documents.map((item) => [item.id, { ...item, clientSetBy: null as string | null }])),
    things: things.map((thing) => ({ ...thing })),
    staleOnce: undefined as Thing[] | undefined,
  };
  const writes: string[] = [];
  const entry: AttachEntry<Thing> = {
    family: 'X',
    subject: 'COMPANY',
    enabled,
    factRoles: { 'x.name': 'name', 'x.key': 'key', 'x.note': 'note' },
    nameField: ['name'],
    identityField: null,
    compareAs: (_role, value) => value.trim().toLowerCase(),
    readName: (sure) => {
      const name = sure.values.get('name');
      return name === undefined ? { ok: false, code: 'no_name' } : { ok: true, name };
    },
    identityOf: (sure) => {
      const key = sure.values.get('key');
      return key === undefined ? { ok: false, reason: 'no_identity' } : { ok: true, key };
    },
    listCandidates: async () => {
      const listed = state.staleOnce ?? state.things;
      state.staleOnce = undefined;
      return { records: listed.map((thing) => ({ ...thing })), complete: thingsComplete };
    },
    recordId: (thing) => thing.id,
    candidateKey: (thing) => (thing.key === null ? null : { key: thing.key, ...(thing.space !== undefined ? { space: thing.space } : {}) }),
    candidateName: (thing) => thing.name,
    nameMatch: nameMatchByWords,
    create: async (sure, fixedId, identity) => {
      writes.push('create');
      if (deletedIds.includes(fixedId) || state.things.some((thing) => thing.id === fixedId)) throw new Error(`duplicate key ${sure.values.get('name')}`);
      state.things.push({ id: fixedId, name: sure.values.get('name') ?? '', key: identity.key, note: sure.values.get('note') ?? null });
      return fixedId;
    },
    link: async (documentId, recordId, setBy) => {
      writes.push('link');
      const found = state.documents.get(documentId);
      if (found !== undefined && linkedMeanwhile !== undefined) found.companyId = linkedMeanwhile;
      if (found === undefined || found.personId !== null || found.companyId !== null) return false;
      found.companyId = recordId;
      found.clientSetBy = setBy;
      if (linkThrows) throw new Error('socket hang up');
      return true;
    },
    fill: async (thing, sure) => {
      const note = sure.values.get('note');
      if (note === undefined || thing.note !== null) return { filled: 0, complete: true };
      writes.push('fill');
      const stored = state.things.find((item) => item.id === thing.id);
      if (stored !== undefined) stored.note = note;
      return { filled: 1, complete: true };
    },
  };
  const cleared: unknown[][] = [];
  const outcomes: unknown[][] = [];
  const dependencies: AttachEngineDependencies = {
    secret: TEST_SEAL_KEY as string | undefined,
    entries: [entry as AttachEntry],
    loadDocument: async (documentId) => {
      const found = state.documents.get(documentId);
      return found === undefined ? undefined : { ...found };
    },
    listFacts: async (documentId, fieldNames) => ({
      facts: documentFacts.filter((fact) => fact.extractedDocumentId === documentId && fieldNames.includes(fact.fieldName)),
      complete: factsComplete,
    }),
    clearClientSetBy: async (...values) => {
      cleared.push(values);
      return true;
    },
    recordOutcome: async (...values) => {
      outcomes.push(values);
      return true;
    },
  };
  return { state, writes, cleared, outcomes, dependencies };
};

type Engine = ReturnType<typeof fakeEngine>;
const run = (engine: Engine, documentId = DOCUMENT_ID) => runAutoAttach(documentId, engine.dependencies);
const thing = (n: number, change: Partial<Thing> = {}): Thing => ({ id: id(n), name: NAME, key: KEY, note: null, ...change });
const fixedId = (key = KEY) => autoRecordId('COMPANY', { key }, TEST_SEAL_KEY);

describe('the engine: the three outcomes, for any family (#987)', () => {
  it('attaches to the one record with the same identity and a same, similar or empty name, filling only empty fields', async () => {
    for (const name of [NAME, 'TESTCASE avery', 'Avery Q Testcase', '']) {
      const engine = fakeEngine({ documentFacts: facts({ note: NOTE }), things: [thing(1, { name })] });
      assert.deepEqual(await run(engine), { outcome: 'attached', recordId: id(1), filled: 1, fillIncomplete: false }, name);
      assert.equal(engine.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_ATTACHED');
      assert.equal(engine.state.things[0].note, NOTE);
    }
  });

  it('never overwrites a value the record holds', async () => {
    const engine = fakeEngine({ documentFacts: facts({ note: NOTE }), things: [thing(1, { note: 'kept' })] });
    assert.equal((await run(engine)).outcome, 'attached');
    assert.equal(engine.state.things[0].note, 'kept');
    assert.deepEqual(engine.writes, ['link']);
  });

  it('makes a new record with the fixed id when nobody has the identity or a similar name', async () => {
    const engine = fakeEngine({ things: [thing(1, { name: 'Jordan Other', key: OTHER_KEY })] });
    assert.deepEqual(await run(engine), { outcome: 'created', recordId: fixedId(), filled: 0, fillIncomplete: false });
    assert.equal(engine.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_CREATED');
    assert.deepEqual(engine.writes, ['create', 'link']);
  });
});

const WAITS: [string, Parameters<typeof fakeEngine>[0], string][] = [
  ['a held name', { documentFacts: [unreviewed(1, 'x.name', NAME, { holdReason: 'low_confidence' }), ...facts().slice(1)] }, 'name_unsure'],
  ['a name read two ways', { documentFacts: [...facts(), unreviewed(9, 'x.name', 'Jordan Other')] }, 'name_unsure'],
  ['a clean copy of the name beside a held one', { documentFacts: [...facts(), unreviewed(9, 'x.name', NAME, { holdReason: 'low_confidence' })] }, 'name_unsure'],
  ['a held name beside an identity that matches one record', { documentFacts: [unreviewed(1, 'x.name', NAME, { holdReason: 'low_confidence' }), ...facts().slice(1)], things: [thing(1)] }, 'name_unsure'],
  ['a rejected name', { documentFacts: [unreviewed(1, 'x.name', NAME, { status: 'REJECTED' }), ...facts().slice(1)] }, 'name_unsure'],
  [
    'an edited name whose seal fails',
    { documentFacts: [unreviewed(1, 'x.name', NAME, { status: 'EDITED', editedValue: 'Forged', reviewedById: ADVISOR, reviewedAt: NOW.toISOString(), reviewSeal: 'x' }), ...facts().slice(1)] },
    'name_unsure',
  ],
  ['an unknown status', { documentFacts: [unreviewed(1, 'x.name', NAME, { status: 'FORGED' }), ...facts().slice(1)] }, 'name_unsure'],
  ['no name', { documentFacts: [unreviewed(1, 'x.name', '  '), ...facts().slice(1)] }, 'no_name'],
  ['no identity', { documentFacts: facts().slice(0, 1) }, 'no_identity'],
  ['an identity read two ways', { documentFacts: [...facts(), unreviewed(9, 'x.key', OTHER_KEY)] }, 'no_identity'],
  ['one record with the identity and a clearly different name (ruling 1)', { things: [thing(1, { name: 'Jordan Other' })] }, 'name_differs'],
  ['two records with the identity', { things: [thing(1), thing(2)] }, 'several_same_identity'],
  ['a record with a similar name and no identity', { things: [thing(1, { key: null, name: 'Avery Q Testcase' })] }, 'similar_name'],
  ['a record with the same name and another identity', { things: [thing(1, { key: OTHER_KEY })] }, 'similar_name'],
  ['a record whose identity was made another way', { things: [thing(1, { name: 'Jordan Other', space: 'old' })] }, 'identity_space_differs'],
  ['a list too long to read whole', { thingsComplete: false }, 'list_incomplete'],
  ['facts too many to read whole', { factsComplete: false }, 'facts_unread'],
];

describe('the engine: everything else waits and writes nothing (#987)', () => {
  for (const [name, setup, code] of WAITS) {
    it(`waits for ${name}`, async () => {
      const engine = fakeEngine(setup);
      assert.deepEqual(await run(engine), { outcome: 'wait', code });
      assert.deepEqual(engine.writes, [], 'no create, no link, no fill');
      assert.equal(engine.state.documents.get(DOCUMENT_ID)?.companyId, null);
    });
  }

  for (const [name, change] of [
    ['a document that has a person', { personId: id(1) }],
    ['a document on a company', { companyId: id(1) }],
    ['a document still being read', { status: 'PROCESSING' }],
    ['a family with no settings line', { documentFamily: 'T2' }],
  ] as const) {
    it(`never touches ${name}`, async () => {
      const engine = fakeEngine({ documents: [{ ...READY_DOCUMENT, ...change }] });
      assert.equal((await run(engine)).outcome, 'skip');
      assert.deepEqual(engine.writes, []);
    });
  }

  it('never touches a family whose settings line is switched off', async () => {
    const engine = fakeEngine({ enabled: false });
    assert.deepEqual(await run(engine), { outcome: 'skip', code: 'not_auto_family' });
  });

  it('does nothing without the seal key', async () => {
    const engine = fakeEngine();
    engine.dependencies.secret = undefined;
    assert.deepEqual(await run(engine), { outcome: 'skip', code: 'no_seal_key' });
    assert.deepEqual(engine.writes, []);
  });

  it('logs codes and counts only, also when a call fails with its input in the error', async () => {
    const { printed } = await captureLogs(() => run(fakeEngine({ documentFacts: facts({ note: NOTE }) })));
    const { printed: failed } = await captureLogs(() => run(fakeEngine({ deletedIds: [fixedId()] })));
    for (const secret of [NAME, KEY, NOTE]) {
      assert.ok(!printed.includes(secret), secret);
      assert.ok(!failed.includes(secret), secret);
    }
    assert.match(printed, /auto_attach X created/);
  });
});

describe('the engine: twice, at once, and after the advisor (#987)', () => {
  const two = () => ({
    documents: [DOCUMENT_ID, OTHER_DOCUMENT_ID].map((documentId) => ({ id: documentId, documentFamily: 'X', status: 'READY', personId: null, companyId: null, values: {} })),
    documentFacts: [...facts(), ...facts({}, OTHER_DOCUMENT_ID)],
  });

  it('puts the same file uploaded twice on the one record the first made', async () => {
    const engine = fakeEngine(two());
    assert.equal((await run(engine)).outcome, 'created');
    assert.equal((await run(engine, OTHER_DOCUMENT_ID)).outcome, 'attached');
    assert.equal(engine.state.things.length, 1);
  });

  it('makes one record when two runs both decide to make one: the second attaches to it', async () => {
    const engine = fakeEngine(two());
    assert.equal((await run(engine)).outcome, 'created');
    engine.state.staleOnce = [];
    assert.equal((await run(engine, OTHER_DOCUMENT_ID)).outcome, 'attached');
    assert.equal(engine.state.things.length, 1);
    assert.deepEqual(engine.writes, ['create', 'link', 'create', 'link']);
    assert.equal(engine.state.documents.get(OTHER_DOCUMENT_ID)?.clientSetBy, 'AUTO_ATTACHED');
  });

  it('waits, and never brings back a record the advisor deleted', async () => {
    const engine = fakeEngine({ deletedIds: [fixedId()] });
    assert.deepEqual(await run(engine), { outcome: 'wait', code: 'create_refused' });
    assert.deepEqual(engine.writes, ['create']);
    assert.equal(engine.state.things.length, 0);
  });

  it('stops when the advisor linked first, and keeps a record it made (ruling 2)', async () => {
    const attaching = fakeEngine({ documentFacts: facts({ note: NOTE }), things: [thing(1)], linkedMeanwhile: id(5) });
    assert.deepEqual(await run(attaching), { outcome: 'advisor_first' });
    assert.deepEqual(attaching.writes, ['link'], 'no fill for a record it did not attach');
    const creating = fakeEngine({ linkedMeanwhile: id(5) });
    assert.deepEqual(await run(creating), { outcome: 'advisor_first', recordId: fixedId() });
    assert.equal(creating.state.things.length, 1);
    assert.equal(creating.state.documents.get(DOCUMENT_ID)?.companyId, id(5));
  });

  it('writes nothing more when the link’s reply is lost', async () => {
    const engine = fakeEngine({ documentFacts: facts({ note: NOTE }), things: [thing(1)], linkThrows: true });
    assert.deepEqual(await run(engine), { outcome: 'wait', code: 'link_unknown' });
    assert.deepEqual(engine.writes, ['link']);
  });
});

describe('the engine: the outcome code on the document (#1016)', () => {
  it('writes one code on every run, whatever the outcome', async () => {
    const cases: [string, Engine, string][] = [
      ['attached', fakeEngine({ things: [thing(1)] }), 'attached'],
      ['created', fakeEngine(), 'created'],
      ['a wait', fakeEngine({ things: [thing(1, { name: 'Jordan Other' })] }), 'waiting:name_differs'],
      ['a family switched off', fakeEngine({ enabled: false }), 'skipped:not_auto_family'],
      ['a document that has a person', fakeEngine({ documents: [{ ...READY_DOCUMENT, personId: id(1) }] }), 'skipped:already_linked'],
      ['the advisor first', fakeEngine({ things: [thing(1)], linkedMeanwhile: id(5) }), 'skipped:advisor_first'],
    ];
    const noKey = fakeEngine();
    noKey.dependencies.secret = undefined;
    cases.push(['no seal key', noKey, 'skipped:no_seal_key']);
    for (const [name, engine, code] of cases) {
      await run(engine);
      // #1194: only a run that linked writes over a link the step made
      const linked = ['attached', 'created'].includes(code);
      assert.deepEqual(engine.outcomes, [[DOCUMENT_ID, code, linked ? undefined : { unlessStepLinked: true }]], name);
    }
  });

  it('keeps the code to a code: no name, identity or value, and the reason only after the colon', () => {
    assert.equal(attachOutcomeCode({ outcome: 'attached', recordId: id(1), filled: 2, fillIncomplete: false }), 'attached');
    assert.equal(attachOutcomeCode({ outcome: 'created', recordId: id(1), filled: 0, fillIncomplete: false }), 'created');
    assert.equal(attachOutcomeCode({ outcome: 'wait', code: 'no_fingerprint' }), 'waiting:no_fingerprint');
    assert.equal(attachOutcomeCode({ outcome: 'skip', code: 'not_ready' }), 'skipped:not_ready');
    assert.equal(attachOutcomeCode({ outcome: 'advisor_first', recordId: id(1) }), 'skipped:advisor_first');
  });

  it('returns the same outcome and logs one code when the outcome cannot be kept', async () => {
    for (const lost of [async () => false, async () => { throw new Error(`refused ${NAME} ${KEY}`); }]) {
      const engine = fakeEngine({ documentFacts: facts({ note: NOTE }), things: [thing(1)] });
      engine.dependencies.recordOutcome = lost;
      const { printed } = await captureLogs(async () => assert.equal((await run(engine)).outcome, 'attached'));
      assert.match(printed, /auto_attach outcome_not_kept earlier_code_may_stand/);
      for (const secret of [NAME, KEY, NOTE]) assert.ok(!printed.includes(secret), secret);
      assert.equal(engine.state.documents.get(DOCUMENT_ID)?.clientSetBy, 'AUTO_ATTACHED', 'the link stands');
    }
  });

  it('empties the field when the code is not kept, so an earlier run’s code does not stand as this one’s (#1020)', async () => {
    const engine = fakeEngine({ things: [thing(1)] });
    const tried: (string | null)[] = [];
    engine.dependencies.recordOutcome = async (_documentId, code) => {
      tried.push(code);
      return code === null;
    };
    const { printed } = await captureLogs(async () => assert.equal((await run(engine)).outcome, 'attached'));
    assert.deepEqual(tried, ['attached', null]);
    assert.match(printed, /auto_attach outcome_not_kept cleared/);
  });

  it('stores and logs a reason off the list as "other", never the reason itself (#1020)', async () => {
    const madeUp = [`${NAME} 4321`, 'avery_testcase', 'waiting:x', 'k-111'];
    for (const reason of madeUp) {
      const engine = fakeEngine();
      const [entry] = engine.dependencies.entries;
      engine.dependencies.entries = [{ ...entry, identityOf: () => ({ ok: false, reason: reason as never }) }];
      const { printed } = await captureLogs(async () => assert.equal((await run(engine)).outcome, 'wait'));
      assert.deepEqual(engine.outcomes, [[DOCUMENT_ID, 'waiting:other', { unlessStepLinked: true }]], reason);
      assert.match(printed, /auto_attach X wait other/);
      assert.ok(!printed.includes(reason), reason);
      assert.ok(!printed.includes('4321'), reason);
    }
    assert.equal(attachOutcomeCode({ outcome: 'skip', code: 'Avery' as never }), 'skipped:other');
    assert.equal(attachOutcomeCode({ outcome: 'wait', code: 'no_fingerprint' }), 'waiting:no_fingerprint', 'a word on the list is kept');
  });

  it('keeps every word on the list in the stored shape', () => {
    for (const code of WAIT_CODES) assert.match(attachOutcomeCode({ outcome: 'wait', code }), /^waiting:[a-z_]+$/);
    for (const code of SKIP_CODES) assert.match(attachOutcomeCode({ outcome: 'skip', code }), /^skipped:[a-z_]+$/);
  });
});

describe('the engine: the update event (#987)', () => {
  const event = (change: Partial<Parameters<typeof handleAutoAttachEvent>[0]> = {}) => ({
    documentId: DOCUMENT_ID,
    status: 'READY',
    previousStatus: 'PROCESSING',
    personId: null,
    companyId: null,
    clientSetBy: null,
    updatedFields: ['status'],
    ...change,
  });

  it('runs once, when the document turns READY', async () => {
    assert.equal((await handleAutoAttachEvent(event(), fakeEngine().dependencies)).outcome, 'created');
  });

  it('does not run for another change, a READY that was READY, or a document with a person or a company', async () => {
    for (const change of [{ updatedFields: ['name'] }, { status: 'PROCESSING' }, { previousStatus: 'READY' }, { personId: id(1) }, { companyId: id(1) }]) {
      const engine = fakeEngine();
      assert.deepEqual(await handleAutoAttachEvent(event(change), engine.dependencies), { outcome: 'nothing' }, JSON.stringify(change));
      assert.deepEqual(engine.writes, []);
    }
  });

  it('clears "set by" when the link is changed by hand, but not on its own write or the advisor’s confirm', async () => {
    const engine = fakeEngine();
    const byHand = event({ updatedFields: ['personId'], previousStatus: 'READY', personId: id(2), clientSetBy: 'AUTO_ATTACHED' });
    assert.deepEqual(await handleAutoAttachEvent(byHand, engine.dependencies), { outcome: 'cleared' });
    assert.deepEqual(engine.cleared, [[DOCUMENT_ID, { personId: id(2), companyId: null }, 'AUTO_ATTACHED']]);
    const companyByHand = event({ updatedFields: ['companyId'], previousStatus: 'READY', companyId: id(3), clientSetBy: 'AUTO_CREATED' });
    assert.deepEqual(await handleAutoAttachEvent(companyByHand, engine.dependencies), { outcome: 'cleared' });
    const ownWrite = event({ updatedFields: ['personId', 'clientSetBy'], previousStatus: 'READY', personId: id(2), clientSetBy: 'AUTO_CREATED' });
    assert.deepEqual(await handleAutoAttachEvent(ownWrite, engine.dependencies), { outcome: 'nothing' });
    assert.equal(engine.cleared.length, 2);
  });
});

describe('the engine: sure values and the fixed id (#987)', () => {
  const entry = { factRoles: { 'x.name': 'name', 'x.key': 'key' }, compareAs: (_role: string, value: string) => value.trim().toLowerCase() };

  it('uses an unreviewed value, an approved one, and an edit with its seal', () => {
    const edited = withReviewSeal({ ...unreviewed(2, 'x.key', 'misread'), status: 'EDITED', editedValue: KEY, reviewedById: ADVISOR, reviewedAt: NOW.toISOString() });
    const sure = collectSure([unreviewed(1, 'x.name', NAME, { status: 'APPROVED' }), edited], entry, TEST_SEAL_KEY);
    assert.deepEqual([...sure.values], [['name', NAME], ['key', KEY]]);
    assert.deepEqual([...sure.unsure], []);
  });

  it('counts two copies read the same way after the entry’s compare as one', () => {
    const sure = collectSure([unreviewed(1, 'x.name', NAME), unreviewed(2, 'x.name', ` ${NAME.toUpperCase()} `)], entry, TEST_SEAL_KEY);
    assert.equal(sure.values.get('name'), NAME);
  });

  it('makes one fixed id per subject, identity and key, in the shape Twenty takes', () => {
    const made = autoRecordId('PERSON', { key: KEY, space: 'a' }, TEST_SEAL_KEY);
    assert.match(made, UUID);
    assert.equal(made, autoRecordId('PERSON', { key: KEY, space: 'a' }, TEST_SEAL_KEY));
    for (const other of [
      autoRecordId('COMPANY', { key: KEY, space: 'a' }, TEST_SEAL_KEY),
      autoRecordId('PERSON', { key: OTHER_KEY, space: 'a' }, TEST_SEAL_KEY),
      autoRecordId('PERSON', { key: KEY, space: 'b' }, TEST_SEAL_KEY),
      autoRecordId('PERSON', { key: KEY, space: 'a' }, OTHER_SEAL_KEY),
    ])
      assert.notEqual(made, other);
  });
});
