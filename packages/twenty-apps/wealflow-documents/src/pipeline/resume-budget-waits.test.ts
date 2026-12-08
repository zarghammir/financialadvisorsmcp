import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CHAT_PATH } from '../extract/call-model.ts';
import { NO_SCHEMA_FAMILIES } from '../extract/no-schema-family.ts';
import { OCR_PATH } from '../ocr/read-page-text.ts';
import { MISTRAL_FLOORS_USD } from '../sin-gate/destinations.ts';

import {
  LEAST_RESERVE_USD,
  RESUME_CANDIDATES,
  resumeBudgetWaits,
  type ResumeBudgetWaitsDependencies,
  type WaitingDocument,
} from './resume-budget-waits.ts';

// Synthetic only: made-up ids, no network.
// room: what is left under the cap this month, in dollars
const harness = ({
  room = 1,
  waiting = [],
  taken = () => true,
  failOn,
}: {
  room?: number;
  waiting?: WaitingDocument[];
  taken?: (documentId: string) => boolean;
  failOn?: string;
}) => {
  const calls: string[] = [];
  const lines: string[] = [];
  const run = (step: string) => async (documentId: string) => {
    calls.push(`${step} ${documentId}`);
    if (documentId === failOn) throw new TypeError('a synthetic failure');
    return taken(documentId);
  };
  const dependencies: ResumeBudgetWaitsDependencies = {
    monthHasRoom: async (needUsd) => {
      calls.push(needUsd === LEAST_RESERVE_USD.reading ? 'room for a page' : 'room');
      return needUsd <= room;
    },
    listWaiting: async (first) => {
      calls.push(`list ${first}`);
      return waiting.slice(0, first);
    },
    resumeReading: run('reading'),
    resumeValues: run('values'),
    releaseForPick: run('pick'),
    failNoSchema: run('no-schema'),
    logger: { info: (line) => lines.push(line) },
  };
  return { calls, lines, dependencies };
};

const reading = (id: string): WaitingDocument => ({ id, pagesRead: false, family: 'UNKNOWN' });
const values = (id: string, family = 'T1'): WaitingDocument => ({ id, pagesRead: true, family });

describe('resuming documents that wait for budget (#635)', () => {
  it('lists nothing and runs nothing while the month has no room', async () => {
    const { calls, dependencies } = harness({ room: 0, waiting: [reading('doc-a')] });

    assert.equal((await resumeBudgetWaits(dependencies)).outcome, 'no_room');

    assert.deepEqual(calls, ['room']);
  });

  it('resumes the oldest at the step that stopped, one paid run a tick', async () => {
    const stoppedReading = harness({ waiting: [reading('doc-old'), values('doc-new')] });
    const stoppedValues = harness({ waiting: [values('doc-old', 'NOA'), reading('doc-new')] });

    const first = await resumeBudgetWaits(stoppedReading.dependencies);
    const second = await resumeBudgetWaits(stoppedValues.dependencies);

    assert.deepEqual(stoppedReading.calls, ['room', `list ${RESUME_CANDIDATES}`, 'room for a page', 'reading doc-old']);
    assert.equal(first.resumed, 'reading');
    assert.deepEqual(stoppedValues.calls, ['room', `list ${RESUME_CANDIDATES}`, 'values doc-old']);
    assert.equal(second.resumed, 'values');
  });

  // the re-picked kind (#635 comment, CR-2 N3 on #668): the family read now decides, never the one it stopped with
  it('reads a family picked while it waited; one put back to unknown returns to the pick for free', async () => {
    const { calls, dependencies } = harness({
      waiting: [values('doc-held', 'UNKNOWN'), values('doc-picked', 'T2')],
    });

    const summary = await resumeBudgetWaits(dependencies);

    assert.deepEqual(calls, ['room', `list ${RESUME_CANDIDATES}`, 'pick doc-held', 'values doc-picked']);
    assert.equal(summary.releasedForPick, 1);
    assert.equal(summary.resumed, 'values');
  });

  // #741: a family with no schema is failed as the extract trigger fails it, read or not; nothing is paid for it
  it('fails a waiting document picked as a family with no schema, never reading it', async () => {
    const noSchema = NO_SCHEMA_FAMILIES[0];
    const { calls, dependencies } = harness({
      waiting: [
        { id: 'doc-unread', pagesRead: false, family: noSchema },
        values('doc-read', noSchema),
        reading('doc-next'),
      ],
    });

    const summary = await resumeBudgetWaits(dependencies);

    assert.deepEqual(calls, [
      'room',
      `list ${RESUME_CANDIDATES}`,
      'no-schema doc-unread',
      'no-schema doc-read',
      'room for a page', 'reading doc-next',
    ]);
    assert.equal(summary.failedNoSchema, 2);
    assert.equal(summary.resumed, 'reading');
  });

  // CR-1 N1 on #743: with less left than a page, a reading would claim, run the reader and fail every tick
  it('leaves a reading waiting with less left than a page, and resumes a values run that fits', async () => {
    const left = (LEAST_RESERVE_USD.values + LEAST_RESERVE_USD.reading) / 2;
    const { calls, dependencies } = harness({ room: left, waiting: [reading('doc-old'), values('doc-new')] });
    const nothing = harness({ room: LEAST_RESERVE_USD.values / 2, waiting: [values('doc-old')] });

    const summary = await resumeBudgetWaits(dependencies);

    assert.deepEqual(calls, [
      'room',
      `list ${RESUME_CANDIDATES}`,
      'room for a page',
      'values doc-new',
    ]);
    assert.equal(summary.waitingForRoom, 1);
    assert.equal(summary.resumed, 'values');
    assert.equal((await resumeBudgetWaits(nothing.dependencies)).outcome, 'no_room');
    assert.deepEqual(nothing.calls, ['room']);
  });

  it('asks for the least either step reserves first, and a page for a reading, as the transport counts them', () => {
    assert.equal(LEAST_RESERVE_USD.reading, 0.004);
    assert.equal(LEAST_RESERVE_USD.values, 0.001);
  });

  // CR-1 N4 on #743: a floor missing under a renamed path would make the room check NaN, never room
  it('reads a finite floor for every path the room check uses', () => {
    for (const path of [OCR_PATH, CHAT_PATH]) assert.ok(Number.isFinite(MISTRAL_FLOORS_USD[path]), path);
    for (const need of Object.values(LEAST_RESERVE_USD)) assert.ok(Number.isFinite(need) && need > 0);
  });

  it('passes over a document another run took, to the next oldest', async () => {
    const { calls, dependencies } = harness({
      waiting: [reading('doc-taken'), reading('doc-next')],
      taken: (documentId) => documentId !== 'doc-taken',
    });

    assert.equal((await resumeBudgetWaits(dependencies)).outcome, 'resumed');

    assert.deepEqual(calls, [
      'room',
      `list ${RESUME_CANDIDATES}`,
      'room for a page',
      'reading doc-taken',
      'room for a page',
      'reading doc-next',
    ]);
  });

  it('ends the tick on a failure, and logs its class, never an id', async () => {
    const { calls, lines, dependencies } = harness({
      waiting: [reading('doc-broken'), reading('doc-next')],
      failOn: 'doc-broken',
    });

    const summary = await resumeBudgetWaits(dependencies);

    assert.equal(summary.outcome, 'error');
    assert.deepEqual(summary.errors, ['TypeError']);
    assert.deepEqual(calls, ['room', `list ${RESUME_CANDIDATES}`, 'room for a page', 'reading doc-broken']);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /doc-/);
  });
});
