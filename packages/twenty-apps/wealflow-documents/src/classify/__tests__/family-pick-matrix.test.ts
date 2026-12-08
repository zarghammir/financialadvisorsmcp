import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readyToExtract } from '../../extract/twenty-extract-document.ts';
import { familyNote } from '../family-note.ts';
import { pickFromEvent, recordPersonPick } from '../twenty-person-pick.ts';

// Every family change a person can make, from every state a document rests in (#521 PR B, ruling 147).
// Fakes only: the real pickFromEvent and recordPersonPick against a store that applies a write the
// way Twenty's update-many does and replays the update event each write sends back.

const READ_AT = '2026-11-11T00:00:00.000Z';
const STATES = {
  // before the sort: pages not read yet, nothing classified
  PRE_NULL: { status: 'PROCESSING', pagesReadAt: null, classifiedAt: null, documentFamily: null, familySource: null, familyReason: null, familyMixedFromPage: null, familyNote: null },
  PRE_UNKNOWN: { status: 'PROCESSING', pagesReadAt: null, classifiedAt: null, documentFamily: 'UNKNOWN', familySource: null, familyReason: null, familyMixedFromPage: null, familyNote: null },
  // held by the rules, in "Documents to sort"
  HELD_UNSURE: { status: 'PROCESSING', pagesReadAt: READ_AT, classifiedAt: READ_AT, documentFamily: 'UNKNOWN', familySource: null, familyReason: 'UNSURE', familyMixedFromPage: null, familyNote: familyNote('UNSURE', null) },
  HELD_MIXED_3: { status: 'PROCESSING', pagesReadAt: READ_AT, classifiedAt: READ_AT, documentFamily: 'UNKNOWN', familySource: null, familyReason: 'MIXED', familyMixedFromPage: 3, familyNote: familyNote('MIXED', 3) },
  // sorted, then the read stopped at the budget gate (keyless, as on wfdev)
  RULES_T1: { status: 'WAITING_FOR_BUDGET', pagesReadAt: READ_AT, classifiedAt: READ_AT, documentFamily: 'T1', familySource: 'RULES', familyReason: null, familyMixedFromPage: null, familyNote: null },
  // held as unsure, then picked T1 by a person; the read stopped at the budget gate
  PERSON_T1: { status: 'WAITING_FOR_BUDGET', pagesReadAt: READ_AT, classifiedAt: READ_AT, documentFamily: 'T1', familySource: 'PERSON', familyReason: 'UNSURE', familyMixedFromPage: null, familyNote: null },
} as const;
type State = keyof typeof STATES;
type Target = null | 'UNKNOWN' | 'T1' | 'NOA' | 'T2' | 'CRA_ACCOUNT_STATEMENT' | 'CORPORATE_FINANCIALS';
const TARGETS: Target[] = [null, 'UNKNOWN', 'T1', 'NOA', 'T2', 'CRA_ACCOUNT_STATEMENT', 'CORPORATE_FINANCIALS'];
const OTHERS = ['NOA', 'T2', 'CRA_ACCOUNT_STATEMENT', 'CORPORATE_FINANCIALS'] as const;

// note: '-' none, U = UNSURE's sentence, M3 = MIXED's naming page 3. same: the person chose what was already set, so no event.
type End = { family: string | null; source: string | null; note: '-' | 'U' | 'M3'; inView: boolean; ready: boolean; same?: true };
const end = (family: string | null, source: string | null, note: End['note'], inView: boolean, ready: boolean, same?: true): End => ({
  family, source, note, inView, ready, ...(same ? { same } : {}),
});
const readyFor = (family: string) => ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS'].includes(family);
const picked = (family: string, ready: boolean): End => end(family, 'PERSON', '-', false, ready);

// The expected end state of each (state, target): family, Set by, sentence, in the view, reading starts.
const EXPECTED: Record<State, Record<string, End>> = {
  PRE_NULL: {
    null: end(null, null, '-', false, false, true),
    UNKNOWN: end('UNKNOWN', null, '-', false, false), // null to UNKNOWN is no pick: both mean not picked
    T1: picked('T1', false), // pages not read yet: the read starts when they are
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, false)])),
  },
  PRE_UNKNOWN: {
    null: end('UNKNOWN', 'PERSON', '-', false, false), // cleared: stored UNKNOWN again; no reason, so no sentence
    UNKNOWN: end('UNKNOWN', null, '-', false, false, true),
    T1: picked('T1', false),
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, false)])),
  },
  HELD_UNSURE: {
    null: end('UNKNOWN', 'PERSON', 'U', true, false), // B3: back in the view with its sentence
    UNKNOWN: end('UNKNOWN', null, 'U', true, false, true),
    T1: picked('T1', true),
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, readyFor(family))])),
  },
  HELD_MIXED_3: {
    null: end('UNKNOWN', 'PERSON', 'M3', true, false),
    UNKNOWN: end('UNKNOWN', null, 'M3', true, false, true),
    T1: picked('T1', true),
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, readyFor(family))])),
  },
  RULES_T1: {
    null: end('UNKNOWN', 'PERSON', '-', false, false), // N5: no reason, so no sentence and not in the view
    UNKNOWN: end('UNKNOWN', 'PERSON', '-', false, false),
    T1: end('T1', 'RULES', '-', false, false, true),
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, false)])), // waiting for budget: #635
  },
  PERSON_T1: {
    null: end('UNKNOWN', 'PERSON', 'U', true, false), // back in the view with its sentence
    UNKNOWN: end('UNKNOWN', 'PERSON', 'U', true, false),
    T1: end('T1', 'PERSON', '-', false, false, true),
    ...Object.fromEntries(OTHERS.map((family) => [family, picked(family, false)])),
  },
};

type Row = Record<string, unknown>;
type Event = { before: Row; after: Row };
type Filter = Record<string, unknown>;

const run = async (state: State, target: Target) => {
  const row: Row = { id: 'document-1', ...STATES[state] };
  const events: Event[] = [];
  const followUps: Event[] = [];
  const matches = (clause: Filter): boolean => {
    if (Array.isArray(clause.or)) return (clause.or as Filter[]).some(matches);
    if (Array.isArray(clause.and)) return (clause.and as Filter[]).every(matches);
    const [field, test] = (Object.entries(clause)[0] ?? []) as [string, { eq?: unknown; in?: unknown[]; is?: string }];
    const value = row[field] ?? null;
    if (test?.is === 'NULL') return value === null;
    return test?.eq !== undefined ? value === test.eq : (test?.in ?? []).includes(value);
  };
  const client = {
    mutation: async (request: never) => {
      const args = (request as { updateExtractedDocuments: { __args: { filter: Filter; data: Row } } }).updateExtractedDocuments.__args;
      if (!matches(args.filter)) return { updateExtractedDocuments: [] };
      const before = { ...row };
      Object.assign(row, args.data);
      const event = { before, after: { ...row } };
      events.push(event);
      followUps.push(event);
      return { updateExtractedDocuments: [{ id: row.id }] };
    },
  };
  const handle = async (event: Event) => {
    const pick = pickFromEvent(event);
    if (pick !== undefined) await recordPersonPick(client, pick);
  };
  // the person's own change, if it changes anything (Twenty sends no event for the same value)
  if ((row.documentFamily ?? null) === target) return { row, ready: false, personEvent: undefined, followUps };
  const personEvent = { before: { ...row }, after: { ...row, documentFamily: target } };
  row.documentFamily = target;
  await handle(personEvent);
  // replay every write's own event through the pick, as the trigger would; a loop would never drain
  for (let index = 0; index < followUps.length; index += 1) {
    assert.ok(index < 5, 'the pick keeps writing');
    await handle(followUps[index] as Event);
  }
  return { row, ready: readyToExtract(personEvent.after as never), personEvent, followUps };
};

const SENTENCES = { '-': null, U: familyNote('UNSURE', null), M3: familyNote('MIXED', 3) };
const inView = (row: Row) => row.documentFamily === 'UNKNOWN' && typeof row.familyReason === 'string' && row.familyReason !== '';

describe('every family change a person can make (ruling 147)', () => {
  it('has an expected end state for each of the 6 states and 7 targets', () => {
    for (const state of Object.keys(STATES) as State[]) {
      assert.deepEqual(Object.keys(EXPECTED[state]).sort(), TARGETS.map(String).sort(), state);
    }
  });

  for (const state of Object.keys(STATES) as State[]) {
    for (const target of TARGETS) {
      const expected = EXPECTED[state][String(target)] as End;
      it(`${state} set to ${String(target)}`, async () => {
        const { row, ready, personEvent, followUps } = await run(state, target);
        const seen = {
          family: (row.documentFamily ?? null) as string | null,
          source: (row.familySource ?? null) as string | null,
          note: row.familyNote ?? null,
          inView: inView(row),
          ready,
        };
        assert.deepEqual(seen, {
          family: expected.family,
          source: expected.source,
          note: SENTENCES[expected.note],
          inView: expected.inView,
          ready: expected.ready,
        });
        assert.equal(personEvent === undefined, expected.same === true, 'an event only when the family changes');
        // a write never leaves the family null
        if (followUps.length > 0) assert.notEqual(row.documentFamily ?? null, null);
        // every follow-up the pick's own write sends is no pick and starts no read
        for (const event of followUps) {
          assert.equal(pickFromEvent(event), undefined, 'a follow-up taken as a pick');
          if (event.before.documentFamily !== event.after.documentFamily) assert.equal(readyToExtract(event.after as never), false);
        }
      });
    }
  }
});
