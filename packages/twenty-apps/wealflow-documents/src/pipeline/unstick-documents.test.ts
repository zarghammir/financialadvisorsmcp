import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PAGE_STORE_SENTENCES } from '../pages/store-pages.ts';
import {
  DROPPED_CANDIDATES,
  unstickDocuments,
  UNSTICK_BATCH_SIZE,
  type UnstickDocumentsDependencies,
} from './unstick-documents.ts';

const STUCK = { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped };

const NO_SORT = { stoppedSortFound: 0, stoppedSortHeld: 0, stoppedSortSkipped: 0, sortFound: 0, sortStarted: 0, sortSkipped: 0 };
const NO_DROPPED = { droppedFound: 0, droppedStarted: 0, droppedSkipped: 0, ...NO_SORT };
const NO_SCHEMA = { noSchemaFound: 0, noSchemaFailed: 0, noSchemaSkipped: 0, ...NO_DROPPED };
const NO_VALUES = { pausedFound: 0, pausedFailed: 0, pausedSkipped: 0, valuesFound: 0, valuesFailed: 0, valuesSkipped: 0, ...NO_SCHEMA };
// a literal, not the constant: the red-first control swaps in a sweep without it
const VALUES_RUN_STOPPED = 'Reading this document’s values stopped before it finished. Upload it again.';

const dependenciesFor = (
  listed: string[],
  taken: (documentId: string) => boolean | Error,
  listedValues: string[] = [],
  failedValues: (documentId: string) => boolean | Error = () => true,
  listedNoSchema: string[] = [],
  failedNoSchema: (documentId: string) => boolean | Error = () => true,
  dropped: { listed?: string[]; outcome?: (documentId: string) => string | Error; modelSet?: boolean } = {},
  sorts: { listed?: string[]; outcome?: (documentId: string) => string | Error } = {},
  paused: { listed?: string[]; outcome?: (documentId: string) => boolean | Error } = {},
  stopped: { listed?: string[]; outcome?: (documentId: string) => boolean | Error } = {},
) => {
  const calls: string[] = [];
  const lines: string[] = [];
  const dependencies: UnstickDocumentsDependencies = {
    listStale: async (first) => {
      calls.push(`list ${first}`);
      return listed;
    },
    takeStaleClaim: async (documentId) => {
      calls.push(`take ${documentId}`);
      const answer = taken(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    updateDocument: async (documentId, fields) => {
      calls.push(`update ${documentId} ${JSON.stringify(fields)}`);
    },
    listLostPauses: async (first) => {
      calls.push(`list paused ${first}`);
      return paused.listed ?? [];
    },
    failLostPause: async (documentId, failureReason) => {
      calls.push(`fail paused ${documentId} ${failureReason}`);
      const answer = (paused.outcome ?? (() => true))(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    listStaleExtractions: async (first) => {
      calls.push(`list values ${first}`);
      return listedValues;
    },
    failStaleExtraction: async (documentId, failureReason) => {
      calls.push(`fail values ${documentId} ${failureReason}`);
      const answer = failedValues(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    listNoSchemaDocuments: async (first) => {
      calls.push(`list no-schema ${first}`);
      return listedNoSchema;
    },
    failNoSchemaDocument: async (documentId, failureReason) => {
      calls.push(`fail no-schema ${documentId} ${failureReason}`);
      const answer = failedNoSchema(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    listDroppedValues: async (first) => {
      calls.push(`list dropped ${first}`);
      return dropped.listed ?? [];
    },
    startValues: async (documentId) => {
      calls.push(`start ${documentId}`);
      const answer = (dropped.outcome ?? (() => 'released'))(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    valuesModelSet: () => dropped.modelSet ?? false,
    listStoppedSorts: async (first) => {
      calls.push(`list stopped ${first}`);
      return stopped.listed ?? [];
    },
    holdStoppedSort: async (documentId) => {
      calls.push(`hold stopped ${documentId}`);
      const answer = (stopped.outcome ?? (() => true))(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    listDroppedSorts: async (first) => {
      calls.push(`list sorts ${first}`);
      return sorts.listed ?? [];
    },
    startSort: async (documentId) => {
      calls.push(`sort ${documentId}`);
      const answer = (sorts.outcome ?? (() => 'classified'))(documentId);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    logger: { info: (line) => lines.push(line) },
  };
  return { calls, lines, dependencies };
};

describe('unsticking documents', () => {
  it('asks for one batch of 25 at most', async () => {
    const { calls, dependencies } = dependenciesFor([], () => true);

    await unstickDocuments(dependencies);

    assert.equal(UNSTICK_BATCH_SIZE, 25);
    assert.deepEqual(calls, ['list 25', 'list paused 25', 'list values 25', 'list no-schema 25', 'list stopped 25', 'list sorts 5']);
  });

  it('fails a document only after its stale claim is taken, with the upload-again sentence', async () => {
    const { calls, dependencies } = dependenciesFor(['document-1'], () => true);

    assert.deepEqual(await unstickDocuments(dependencies), { found: 1, failed: 1, skipped: 0, ...NO_VALUES, errors: [] });

    assert.deepEqual(calls, [
      'list 25',
      'take document-1',
      `update document-1 ${JSON.stringify(STUCK)}`,
      'list paused 24', 'list values 24',
      'list no-schema 24',
      'list stopped 24',
      'list sorts 5',
    ]);
  });

  it('writes nothing to a document another run took first', async () => {
    const { calls, dependencies } = dependenciesFor(['document-1'], () => false);

    assert.deepEqual(await unstickDocuments(dependencies), { found: 1, failed: 0, skipped: 1, ...NO_VALUES, errors: [] });

    assert.deepEqual(calls, ['list 25', 'take document-1', 'list paused 24', 'list values 24', 'list no-schema 24', 'list stopped 24', 'list sorts 5']);
  });

  it('goes on to the next document when one fails, and logs counts and error kinds, never an id', async () => {
    const { calls, lines, dependencies } = dependenciesFor(['document-1', 'document-2', 'document-3'], (documentId) =>
      documentId === 'document-1' ? new RangeError('document-1 broke') : documentId === 'document-2',
    );

    assert.deepEqual(await unstickDocuments(dependencies), { found: 3, failed: 1, skipped: 1, ...NO_VALUES, errors: ['RangeError'] });

    assert.deepEqual(calls, [
      'list 25',
      'take document-1',
      'take document-2',
      `update document-2 ${JSON.stringify(STUCK)}`,
      'take document-3',
      'list paused 22', 'list values 22',
      'list no-schema 22',
      'list stopped 22',
      'list sorts 5',
    ]);
    assert.deepEqual(lines, [
      '{"event":"unstick_documents","found":3,"failed":1,"skipped":1,"pausedFound":0,"pausedFailed":0,"pausedSkipped":0,"valuesFound":0,"valuesFailed":0,' +
        '"valuesSkipped":0,"noSchemaFound":0,"noSchemaFailed":0,"noSchemaSkipped":0,' +
        '"stoppedSortFound":0,"stoppedSortHeld":0,"stoppedSortSkipped":0,' +
        '"droppedFound":0,"droppedStarted":0,"droppedSkipped":0,"sortFound":0,"sortStarted":0,"sortSkipped":0,' +
        '"errors":["RangeError"]}',
    ]);
    assert.ok(!lines.join('').includes('document-'));
  });
});

// #788: a paused reading nothing went on with, neither its event nor the sweep that goes on with it.
describe('unsticking a paused reading nothing went on with', () => {
  const lostPauses = (listed: string[], outcome?: (documentId: string) => boolean | Error, stuck: string[] = []) =>
    dependenciesFor(stuck, () => true, [], undefined, [], undefined, {}, {}, { listed, outcome });

  it('fails it by one update with the stopped sentence, after the stuck reads, in what they leave of the batch', async () => {
    const { calls, dependencies } = lostPauses(['document-2'], undefined, ['document-1']);

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual(summary, { found: 1, failed: 1, skipped: 0, ...NO_VALUES, pausedFound: 1, pausedFailed: 1, errors: [] });
    assert.deepEqual(calls, [
      'list 25',
      'take document-1',
      `update document-1 ${JSON.stringify(STUCK)}`,
      'list paused 24',
      `fail paused document-2 ${PAGE_STORE_SENTENCES.run_stopped}`,
      'list values 23',
      'list no-schema 23',
      'list stopped 23',
      'list sorts 5',
    ]);
  });

  it('leaves one a run took first, and goes on past one that throws', async () => {
    const { calls, dependencies } = lostPauses(['document-1', 'document-2', 'document-3'], (documentId) =>
      documentId === 'document-1' ? new RangeError('broke') : documentId === 'document-3',
    );

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual([summary.pausedFound, summary.pausedFailed, summary.pausedSkipped, summary.errors], [3, 1, 1, ['RangeError']]);
    assert.equal(calls.filter((call) => call.startsWith('update ')).length, 0, 'one update each, the guarded one');
    assert.ok(calls.includes('list values 22'));
  });
});

// #643: a values run Twenty stopped at 300 s leaves its claim set; the same sweep fails it.
describe('unsticking a stopped values run', () => {
  it('fails it by one update with the values sentence, after the reads, never by the read take-over', async () => {
    const { calls, dependencies } = dependenciesFor(['document-1'], () => true, ['document-2']);

    assert.deepEqual(await unstickDocuments(dependencies), {
      found: 1,
      failed: 1,
      skipped: 0,
      pausedFound: 0,
      pausedFailed: 0,
      pausedSkipped: 0,
      valuesFound: 1,
      valuesFailed: 1,
      valuesSkipped: 0,
      ...NO_SCHEMA,
      errors: [],
    });

    assert.deepEqual(calls, [
      'list 25',
      'take document-1',
      `update document-1 ${JSON.stringify(STUCK)}`,
      'list paused 24', 'list values 24',
      `fail values document-2 ${VALUES_RUN_STOPPED}`,
      'list no-schema 23',
      'list stopped 23',
      'list sorts 5',
    ]);
  });

  it('counts one another sweep or the run itself moved first as skipped, and goes on past an error', async () => {
    const { calls, lines, dependencies } = dependenciesFor([], () => true, ['document-1', 'document-2', 'document-3'], (documentId) =>
      documentId === 'document-1' ? new TypeError('document-1 broke') : documentId === 'document-3',
    );

    assert.deepEqual(await unstickDocuments(dependencies), {
      found: 0,
      failed: 0,
      skipped: 0,
      pausedFound: 0,
      pausedFailed: 0,
      pausedSkipped: 0,
      valuesFound: 3,
      valuesFailed: 1,
      valuesSkipped: 1,
      ...NO_SCHEMA,
      errors: ['TypeError'],
    });
    assert.equal(calls.filter((call) => call.startsWith('fail values')).length, 3);
    // counts only: a document id stays out of the logs
    assert.ok(!lines.join('').includes('document-'));
  });

  it('shares the batch with the reads: a full batch of reads asks for no values runs', async () => {
    const reads = Array.from({ length: UNSTICK_BATCH_SIZE }, (_, index) => `read-${index}`);
    const { calls, dependencies } = dependenciesFor(reads, () => false, ['document-1']);

    const summary = await unstickDocuments(dependencies);

    assert.equal(summary.valuesFound, 0);
    assert.ok(!calls.some((call) => call.includes('values')));
  });
});

// #643 item 1: a document of a family with no schema, pages read, that the extract trigger did not fail.
describe('unsticking a document of a family with no schema', () => {
  // a literal, not the constant: the red-first control swaps in a sweep without this pass
  const NO_SCHEMA_SENTENCE = 'We can’t read this kind of document yet. It’s saved. Check its values by hand.';

  it('fails it by one update with the kept-but-unread sentence, after the reads and the values runs', async () => {
    const { calls, lines, dependencies } = dependenciesFor(['document-1'], () => true, ['document-2'], () => true, ['document-3']);

    assert.deepEqual(await unstickDocuments(dependencies), {
      found: 1,
      failed: 1,
      skipped: 0,
      pausedFound: 0,
      pausedFailed: 0,
      pausedSkipped: 0,
      valuesFound: 1,
      valuesFailed: 1,
      valuesSkipped: 0,
      noSchemaFound: 1,
      noSchemaFailed: 1,
      noSchemaSkipped: 0,
      ...NO_DROPPED,
      errors: [],
    });
    assert.deepEqual(calls.slice(-4), [
      'list no-schema 23',
      `fail no-schema document-3 ${NO_SCHEMA_SENTENCE}`,
      'list stopped 22',
      'list sorts 5',
    ]);
    assert.ok(!lines.join('').includes('document-'));
  });

  it('counts one a pick or another sweep moved first as skipped, and goes on past an error', async () => {
    const { dependencies } = dependenciesFor([], () => true, [], () => true, ['document-1', 'document-2', 'document-3'], (documentId) =>
      documentId === 'document-1' ? new TypeError('document-1 broke') : documentId === 'document-3',
    );

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual(
      { found: summary.noSchemaFound, failed: summary.noSchemaFailed, skipped: summary.noSchemaSkipped, errors: summary.errors },
      { found: 3, failed: 1, skipped: 1, errors: ['TypeError'] },
    );
  });

  it('shares the batch: reads and values runs that fill it leave no room for this pass', async () => {
    const reads = Array.from({ length: UNSTICK_BATCH_SIZE - 1 }, (_, index) => `read-${index}`);
    const { calls, dependencies } = dependenciesFor(reads, () => false, ['document-1'], () => true, ['document-2']);

    const summary = await unstickDocuments(dependencies);

    assert.equal(summary.noSchemaFound, 0);
    assert.ok(!calls.some((call) => call.includes('no-schema')));
  });
});

// #746: a values trigger Twenty dropped leaves a read document unclaimed; the sweep starts that run
describe('starting a values run whose trigger was dropped', () => {
  const sweepWith = (dropped: Parameters<typeof dependenciesFor>[6], listed: string[] = ['document-9']) =>
    dependenciesFor(listed, () => true, [], () => true, [], () => true, { modelSet: true, ...dropped });

  it('starts one run, the first listed, after every other pass, from at most a few candidates', async () => {
    const { calls, lines, dependencies } = sweepWith({ listed: ['document-1', 'document-2'] });

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual(
      { found: summary.droppedFound, started: summary.droppedStarted, skipped: summary.droppedSkipped },
      { found: 2, started: 1, skipped: 0 },
    );
    assert.deepEqual(calls.slice(-5), [
      'list no-schema 24',
      'list stopped 24',
      `list sorts ${DROPPED_CANDIDATES}`,
      `list dropped ${DROPPED_CANDIDATES}`,
      'start document-1',
    ]);
    assert.ok(!lines.join('').includes('document-'));
  });

  it('goes on to the next when another run took one first, and stops at an error', async () => {
    const taken = sweepWith({
      listed: ['document-1', 'document-2', 'document-3'],
      outcome: (documentId) => (documentId === 'document-1' ? 'not_claimed' : 'released'),
    });
    const broken = sweepWith({
      listed: ['document-1', 'document-2'],
      outcome: () => new TypeError('document-1 broke'),
    });

    const summary = await unstickDocuments(taken.dependencies);
    const failed = await unstickDocuments(broken.dependencies);

    assert.deepEqual([summary.droppedStarted, summary.droppedSkipped], [1, 1]);
    assert.deepEqual(taken.calls.slice(-2), ['start document-1', 'start document-2']);
    assert.deepEqual([failed.droppedStarted, failed.errors], [0, ['TypeError']]);
    assert.deepEqual(broken.calls.slice(-1), ['start document-1']);
  });

  it('lists nothing while no model is set, or when the other passes filled the batch', async () => {
    const noModel = sweepWith({ listed: ['document-1'], modelSet: false });
    const reads = Array.from({ length: UNSTICK_BATCH_SIZE }, (_, index) => `read-${index}`);
    const full = sweepWith({ listed: ['document-1'] }, reads);

    const summary = await unstickDocuments(noModel.dependencies);
    await unstickDocuments(full.dependencies);

    assert.deepEqual(summary, { found: 1, failed: 1, skipped: 0, ...NO_VALUES, errors: [] });
    for (const { calls } of [noModel, full]) {
      assert.ok(!calls.some((call) => call.includes('dropped') || call.startsWith('start')));
    }
  });
});

// #749: a sort trigger Twenty dropped leaves a read document UNKNOWN with no note; the sweep sorts it
describe('sorting a document whose sort trigger was dropped', () => {
  const sweepWith = (
    sorts: Parameters<typeof dependenciesFor>[7],
    dropped: Parameters<typeof dependenciesFor>[6] = {},
  ) =>
    dependenciesFor(['document-9'], () => true, [], () => true, [], () => true, dropped, sorts);

  it('sorts one, the first listed, after the no-schema pass and before the values pass', async () => {
    const { calls, lines, dependencies } = sweepWith(
      { listed: ['document-1', 'document-2'] },
      { listed: ['document-3'], modelSet: true },
    );

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual([summary.sortFound, summary.sortStarted, summary.sortSkipped], [2, 1, 0]);
    assert.deepEqual(calls.slice(-6), [
      'list no-schema 24',
      'list stopped 24',
      `list sorts ${DROPPED_CANDIDATES}`,
      'sort document-1',
      `list dropped ${DROPPED_CANDIDATES}`,
      'start document-3',
    ]);
    assert.ok(!lines.join('').includes('document-'));
  });

  it('goes on past one another run took first, and past one that keeps throwing', async () => {
    const { calls, dependencies } = sweepWith({
      listed: ['document-1', 'document-2', 'document-3'],
      outcome: (documentId) => {
        if (documentId === 'document-1') return new TypeError('document-1 broke');
        return documentId === 'document-2' ? 'not_claimed' : 'held';
      },
    });

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual([summary.sortStarted, summary.sortSkipped, summary.errors], [1, 1, ['TypeError']]);
    assert.deepEqual(calls.slice(-3), ['sort document-1', 'sort document-2', 'sort document-3']);
  });

  it('lists none when the other passes filled the batch', async () => {
    const reads = Array.from({ length: UNSTICK_BATCH_SIZE }, (_, index) => `read-${index}`);
    const { calls, dependencies } = dependenciesFor(reads, () => true, [], () => true, [], () => true, {}, {
      listed: ['document-1'],
    });

    await unstickDocuments(dependencies);

    assert.ok(!calls.some((call) => call.includes('sort')));
  });
});

// #943: a sort stopped between its claim and its write leaves sorted-at set and nothing written
describe('holding a document whose sort was stopped part-way', () => {
  const sweepWith = (stopped: Parameters<typeof dependenciesFor>[9], sorts: Parameters<typeof dependenciesFor>[7] = {}) =>
    dependenciesFor(['document-9'], () => true, [], () => true, [], () => true, {}, sorts, {}, stopped);

  it('holds each by one update, after the no-schema pass and before a sort is started, in what is left of the batch', async () => {
    const { calls, lines, dependencies } = sweepWith({ listed: ['document-1', 'document-2'] }, { listed: ['document-3'] });

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual([summary.stoppedSortFound, summary.stoppedSortHeld, summary.stoppedSortSkipped], [2, 2, 0]);
    assert.deepEqual(calls.slice(-6), [
      'list no-schema 24',
      'list stopped 24',
      'hold stopped document-1',
      'hold stopped document-2',
      `list sorts ${DROPPED_CANDIDATES}`,
      'sort document-3',
    ]);
    assert.ok(!lines.join('').includes('document-'));
  });

  it('counts one a pick or another sweep moved first as skipped, and goes on past an error', async () => {
    const { dependencies } = sweepWith({
      listed: ['document-1', 'document-2', 'document-3'],
      outcome: (documentId) => (documentId === 'document-1' ? new TypeError('document-1 broke') : documentId === 'document-3'),
    });

    const summary = await unstickDocuments(dependencies);

    assert.deepEqual(
      [summary.stoppedSortFound, summary.stoppedSortHeld, summary.stoppedSortSkipped, summary.errors],
      [3, 1, 1, ['TypeError']],
    );
  });

  it('lists none when the other passes filled the batch', async () => {
    const reads = Array.from({ length: UNSTICK_BATCH_SIZE }, (_, index) => `read-${index}`);
    const { calls, dependencies } = dependenciesFor(reads, () => true, [], () => true, [], () => true, {}, {}, {}, { listed: ['document-1'] });

    const summary = await unstickDocuments(dependencies);

    assert.equal(summary.stoppedSortFound, 0);
    assert.ok(!calls.some((call) => call.startsWith('list stopped') || call.startsWith('hold stopped')));
  });
});
