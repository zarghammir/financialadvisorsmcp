import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  READ_START_WINDOW_MS,
  readDroppedUploads,
  type ReadDroppedUploadsDependencies,
  UPLOAD_CANDIDATES,
  type UploadRead,
} from './read-dropped-uploads.ts';

// a literal, not the constant: the red-first control swaps in a sweep without it
const JOB_FAILED = 'Something went wrong while reading this document. Upload it again.';

const sweepWith = (
  listed: string[],
  reads: Record<string, UploadRead | Error>,
  options: { readerConfigured?: boolean; ended?: boolean; clock?: number[]; paused?: Record<string, boolean | Error> } = {},
) => {
  const calls: string[] = [];
  const lines: string[] = [];
  const clock = [...(options.clock ?? [])];
  const dependencies: ReadDroppedUploadsDependencies = {
    readerConfigured: () => options.readerConfigured ?? true,
    listDroppedUploads: async (first) => {
      calls.push(`list ${first}`);
      return listed;
    },
    readUpload: async (documentId) => {
      calls.push(`read ${documentId}`);
      const read = reads[documentId] ?? { outcome: 'read' };
      if (read instanceof Error) throw read;
      return read;
    },
    endUpload: async (documentId, fields) => {
      calls.push(`end ${documentId} ${fields.status} ${fields.failureReason}`);
      return options.ended ?? true;
    },
    listPausedReads: async (first) => {
      if (options.paused !== undefined) calls.push(`list paused ${first}`);
      return Object.keys(options.paused ?? {});
    },
    continuePausedRead: async (documentId) => {
      calls.push(`continue ${documentId}`);
      const taken = options.paused?.[documentId] ?? false;
      if (taken instanceof Error) throw taken;
      return taken;
    },
    now: () => clock.shift() ?? 0,
    logger: { info: (line) => lines.push(line) },
  };
  return { calls, lines, dependencies };
};

const sweptSummary = async (dependencies: ReadDroppedUploadsDependencies) => {
  const summary = await readDroppedUploads(dependencies);
  assert.ok('found' in summary);
  return summary;
};

describe('reading an upload whose reading job never ran', () => {
  it('reads one, the first listed, and stops there', async () => {
    const { calls, lines, dependencies } = sweepWith(['document-1', 'document-2'], {});

    const summary = await sweptSummary(dependencies);

    assert.deepEqual(summary, { continued: 0, found: 2, read: 1, rejected: 0, failed: 0, skipped: 0, errors: [] });
    assert.deepEqual(calls, [`list ${UPLOAD_CANDIDATES}`, 'read document-1']);
    assert.ok(!lines.join('').includes('document-'));
  });

  it('rejects one the check refuses and fails one whose check threw, so neither is tried again', async () => {
    const { calls, dependencies } = sweepWith(['document-1', 'document-2', 'document-3'], {
      'document-1': { outcome: 'rejected', message: 'This file is too large.' },
      'document-2': { outcome: 'gate_failed' },
    });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.rejected, summary.failed, summary.read], [1, 1, 1]);
    assert.deepEqual(calls.slice(1), [
      'read document-1',
      'end document-1 REJECTED This file is too large.',
      'read document-2',
      `end document-2 FAILED ${JOB_FAILED}`,
      'read document-3',
    ]);
  });

  it('goes on past one another run took first, and past one whose claim keeps throwing', async () => {
    const { calls, lines, dependencies } = sweepWith(['document-1', 'document-2', 'document-3'], {
      'document-1': new TypeError('document-1 broke'),
      'document-2': { outcome: 'not_claimed' },
    });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.read, summary.skipped, summary.errors], [1, 1, ['TypeError']]);
    assert.deepEqual(calls.slice(1), ['read document-1', 'read document-2', 'read document-3']);
    assert.ok(!lines.join('').includes('broke'));
  });

  it('counts a reading that threw once it claimed as the one read of the tick', async () => {
    const { calls, dependencies } = sweepWith(['document-1', 'document-2'], {
      'document-1': { outcome: 'read', errorClass: 'RangeError' },
    });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.read, summary.errors], [1, ['RangeError']]);
    assert.deepEqual(calls.slice(1), ['read document-1']);
  });

  it('counts an end another run beat as skipped', async () => {
    const { dependencies } = sweepWith(['document-1'], { 'document-1': { outcome: 'gate_failed' } }, { ended: false });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.failed, summary.skipped], [0, 1]);
  });

  it('starts no document past the first seconds of the tick', async () => {
    const late = READ_START_WINDOW_MS + 1;
    const { calls, dependencies } = sweepWith(
      ['document-1', 'document-2'],
      { 'document-1': { outcome: 'not_claimed' } },
      { clock: [0, 0, late] },
    );

    await readDroppedUploads(dependencies);

    assert.deepEqual(calls.slice(1), ['read document-1']);
  });

  it('lists nothing with no reader set up', async () => {
    const { calls, dependencies } = sweepWith(['document-1'], {}, { readerConfigured: false });

    assert.deepEqual(await readDroppedUploads(dependencies), { skipped: 'reader_not_configured' });
    assert.deepEqual(calls, []);
  });
});

describe('going on with a paused reading whose event was lost (#788)', () => {
  it('goes on with one, before any upload, and reads no upload that tick', async () => {
    const { calls, lines, dependencies } = sweepWith(['upload-1'], {}, { paused: { 'paused-1': true, 'paused-2': true } });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual(summary, { found: 0, continued: 1, read: 0, rejected: 0, failed: 0, skipped: 0, errors: [] });
    assert.deepEqual(calls, [`list paused ${UPLOAD_CANDIDATES}`, 'continue paused-1']);
    assert.ok(!lines.join('').includes('paused-'));
  });

  it('passes over one another run took, and reads an upload when none is left to go on with', async () => {
    const { calls, dependencies } = sweepWith(['upload-1'], {}, { paused: { 'paused-1': false } });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.continued, summary.read], [0, 1]);
    assert.deepEqual(calls, [`list paused ${UPLOAD_CANDIDATES}`, 'continue paused-1', `list ${UPLOAD_CANDIDATES}`, 'read upload-1']);
  });

  it('counts a run that threw as the tick’s one reading: it may have taken the document', async () => {
    const { calls, dependencies } = sweepWith(['upload-1'], {}, { paused: { 'paused-1': new TypeError('the run failed'), 'paused-2': true } });

    const summary = await sweptSummary(dependencies);

    assert.deepEqual([summary.continued, summary.read, summary.errors], [1, 0, ['TypeError']]);
    assert.deepEqual(calls, [`list paused ${UPLOAD_CANDIDATES}`, 'continue paused-1']);
  });

  it('starts none once the tick is past its start window', async () => {
    const { calls, dependencies } = sweepWith([], {}, { paused: { 'paused-1': true }, clock: [0, READ_START_WINDOW_MS + 1] });

    const summary = await sweptSummary(dependencies);

    assert.equal(summary.continued, 0);
    assert.ok(!calls.includes('continue paused-1'));
  });
});
