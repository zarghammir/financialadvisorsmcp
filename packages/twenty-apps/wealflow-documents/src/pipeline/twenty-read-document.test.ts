import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CoreApiClient } from 'twenty-client-sdk/core';

import { type ClassifyDocumentDependencies } from '../classify/classify-document.ts';
import { FAMILY_NOTES } from '../classify/family-note.ts';
import { writeClassification } from '../classify/twenty-classify-document.ts';
import { EXTRACT_MODEL_VARIABLE } from '../extract/extract-config.ts';
import { type ExtractDocumentDependencies } from '../extract/extract-document.ts';
import {
  claimForExtraction,
  claimWaitingExtraction,
  failWaitingNoSchema,
  handleUpdatedDocument,
  releaseWaitingForPick,
  reopenNoSchemaFailure,
} from '../extract/twenty-extract-document.ts';
import { NO_SCHEMA_FAMILIES, NO_SCHEMA_SENTENCE } from '../extract/no-schema-family.ts';
import { checkCreatedDocument, checkUpdatedDocument } from '../intake/check-saved-document.ts';
import { createTwentyIntakeDependencies } from '../intake/twenty-intake-dependencies.ts';
import { PAGE_STORE_SENTENCES } from '../pages/store-pages.ts';
import { continueReading, type ContinueReadingDependencies, type ReadDocumentDependencies } from './read-document.ts';
import { readDroppedUploads } from './read-dropped-uploads.ts';
import { refreshFilerFingerprint } from './refresh-filer-fingerprint.ts';
import { listWaitingDocuments } from './twenty-resume-budget-waits.ts';
import {
  claimDocument,
  claimPausedRead,
  failPausedNoSchema,
  failLostPause,
  claimWaitingRead,
  createTwentyContinueReadingDependencies,
  createTwentyReadDocumentDependencies,
  createTwentyReadDroppedUploadsDependencies,
  createTwentyRefreshDependencies,
  createTwentyUnstickDependencies,
  DROPPED_TRIGGER_GRACE_MS,
  handlePausedDocument,
  holdStoppedSort,
  listDroppedSorts,
  listStoppedSorts,
  listDroppedUploads,
  listDroppedValues,
  listNoSchemaDocuments,
  listLostPauses,
  listPausedReads,
  LOST_PAUSE_MS,
  listStaleDocuments,
  listStaleExtractions,
  PAID_SWEEP_MAX_AGE_MS,
  PAUSED_READ_GRACE_MS,
  readRefreshState,
  readStoredPages,
  STALE_CLAIM_MS,
  STOPPED_SORT_AGE_MS,
  stoppedSortFilter,
  storeRefreshedFingerprint,
  takePausedRead,
} from './twenty-read-document.ts';
import { unstickDocuments, UNSTICK_BATCH_SIZE } from './unstick-documents.ts';

const NOW = Date.parse('2026-11-12T12:00:00.000Z');
const at = (time: number): string => new Date(time).toISOString();
// #756: either side of the day a paid sweep looks back
const OVER_A_DAY = at(NOW - PAID_SWEEP_MAX_AGE_MS - 60_000);
const INSIDE_A_DAY = at(NOW - PAID_SWEEP_MAX_AGE_MS + 60_000);

const clientAnswering = (answer: unknown) => {
  const requests: unknown[] = [];
  return {
    requests,
    client: {
      mutation: async (request: never) => {
        requests.push(request);
        return answer;
      },
    },
  };
};

type DocumentRow = {
  id: string;
  status: string;
  claimedAt: string | null;
  pagesReadAt: string | null;
  extractionRunId: string | null;
  documentFamily: string;
  failureReason?: string | null;
  createdAt?: string | null;
  classifiedAt?: string | null;
  familyNote?: string | null;
  familyReason?: string | null;
  familySource?: string | null;
  readingPausedAt?: string | null;
  sinFingerprint?: string | null;
  readingSummary?: string | null;
  personId?: string | null;
};
type Filter = Record<string, unknown>;

// Twenty's update-many over one table, applied whole within one call as its UPDATE … WHERE …
// RETURNING is: every filter part the claims send. A comparison with NULL is unknown, as in SQL:
// it is no match, and neither is its `not` (#798), so a claim must name an empty family itself.
type Truth = boolean | null;
const allOf = (parts: Truth[]): Truth => (parts.includes(false) ? false : parts.includes(null) ? null : true);
const anyOf = (parts: Truth[]): Truth => (parts.includes(true) ? true : parts.includes(null) ? null : false);
const truthOf = (row: DocumentRow, filter: Filter): Truth =>
  allOf(
    Object.entries(filter).map(([key, condition]): Truth => {
      if (key === 'and') return allOf((condition as Filter[]).map((part) => truthOf(row, part)));
      if (key === 'or') return anyOf((condition as Filter[]).map((part) => truthOf(row, part)));
      if (key === 'not') {
        const inner = truthOf(row, condition as Filter);
        return inner === null ? null : !inner;
      }
      // readingPausedAt (#788) is set by few rows here: unset reads as empty, as the field does in Twenty
      const value =
        ['readingPausedAt', 'sinFingerprint', 'readingSummary', 'personId', 'familyNote', 'familyReason', 'familySource'].includes(key) ? (row[key as keyof DocumentRow] ?? null) : row[key as keyof DocumentRow];
      return allOf(
        Object.entries(condition as Filter).map(([operator, operand]): Truth => {
          if (operator === 'is') return operand === 'NULL' ? value === null : value !== null;
          if (value === null) return null;
          if (operator === 'eq') return value === operand;
          if (operator === 'neq') return value !== operand;
          if (operator === 'in') return (operand as unknown[]).includes(value);
          if (operator === 'ilike') return typeof value === 'string' && value.toLowerCase().includes(String(operand).replace(/^%|%$/g,'').toLowerCase());
          if (operator === 'lt') return String(value) < String(operand);
          if (operator === 'gte') return value !== undefined && String(value) >= String(operand);
          throw new Error(`the fake has no ${operator} filter`);
        }),
      );
    }),
  );
const matches = (row: DocumentRow, filter: Filter): boolean => truthOf(row, filter) === true;

type Arguments = {
  filter: Filter;
  data: Partial<DocumentRow>;
  id: string;
  first: number;
  orderBy?: Record<string, 'AscNullsLast' | 'DescNullsLast'>[];
};

// Twenty's orderBy, field by field, nulls last either way: ISO dates and ids sort as text
const inOrder = (orderBy: Arguments['orderBy'] = []) => (left: DocumentRow, right: DocumentRow): number => {
  for (const [key, direction] of orderBy.flatMap((part) => Object.entries(part))) {
    const [a, b] = [left, right].map((side) => side[key as keyof DocumentRow] ?? null);
    if (a === b) continue;
    if (a === null || b === null) return a === null ? 1 : -1;
    const ascending = String(a) < String(b) ? -1 : 1;
    return direction === 'DescNullsLast' ? -ascending : ascending;
  }
  return 0;
};

// Also lists, and writes one document by id, as the sweep does; `sent` names every request.
const tableOf = (rows: DocumentRow[]) => {
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const sent: string[] = [];
  const argumentsOf = (request: never, kind: string): Arguments => {
    const [name] = Object.keys(request);
    sent.push(`${kind} ${name}`);
    return (request as Record<string, { __args: Arguments }>)[name].__args;
  };
  return {
    rows,
    sent,
    client: {
      query: async (request: never) => {
        await turn();
        const { filter, first, orderBy } = argumentsOf(request, 'query');
        const found = rows.filter((row) => matches(row, filter)).sort(inOrder(orderBy)).slice(0, first);
        return { extractedDocuments: { edges: found.map((row) => ({ node: { id: row.id } })) } };
      },
      mutation: async (request: never) => {
        // each run waits a turn first, so two runs both send before either is answered
        await turn();
        const { filter, data, id } = argumentsOf(request, 'mutation');
        if ('updateExtractedDocument' in (request as object)) {
          for (const row of rows.filter((row) => row.id === id)) Object.assign(row, data);
          return { updateExtractedDocument: { id } };
        }
        const updated = rows.filter((row) => matches(row, filter));
        for (const row of updated) Object.assign(row, data);
        return { updateExtractedDocuments: updated.map((row) => ({ id: row.id })) };
      },
    },
  };
};

const row = (fields: Partial<DocumentRow>): DocumentRow => ({
  id: 'document-1',
  status: 'PROCESSING',
  claimedAt: null,
  pagesReadAt: null,
  extractionRunId: null,
  documentFamily: 'T1',
  createdAt: at(NOW - 3_600_000),
  ...fields,
});

describe('claiming a document', () => {
  it('moves only an UPLOADED document with this id to PROCESSING, and stamps when', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });

    assert.equal(await claimDocument(client, 'document-1', () => NOW), 'claimed');

    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: { and: [{ id: { eq: 'document-1' } }, { status: { eq: 'UPLOADED' } }] },
            data: { status: 'PROCESSING', claimedAt: at(NOW) },
          },
          id: true,
        },
      },
    ]);
  });

  it('then asks for a stale claim: PROCESSING, pages never read, stamped over 10 minutes ago', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [] });

    assert.equal(await claimDocument(client, 'document-1', () => NOW), 'not_claimed');

    assert.deepEqual(requests[1], {
      updateExtractedDocuments: {
        __args: {
          filter: {
            and: [
              { id: { eq: 'document-1' } },
              { status: { eq: 'PROCESSING' } },
              { pagesReadAt: { is: 'NULL' } },
              { readingPausedAt: { is: 'NULL' } },
              { claimedAt: { lt: at(NOW - STALE_CLAIM_MS) } },
            ],
          },
          data: { claimedAt: at(NOW) },
        },
        id: true,
      },
    });
  });

  it('waits longer than Twenty lets a run live (300 s), with room to spare', () => {
    assert.equal(STALE_CLAIM_MS, 600_000);
  });

  for (const [name, answer] of [
    ['no row: another run already moved it', { updateExtractedDocuments: [] }],
    ['two rows', { updateExtractedDocuments: [{ id: 'document-1' }, { id: 'document-2' }] }],
    ['an answer that is not a list', { updateExtractedDocuments: { id: 'document-1' } }],
    ['no answer', null],
  ] as const) {
    it(`does not claim on ${name}`, async () => {
      assert.equal(await claimDocument(clientAnswering(answer).client, 'document-1', () => NOW), 'not_claimed');
    });
  }
});

// #571: a run Twenty stopped at 300 s leaves its document PROCESSING; a later run may take it.
describe('taking a stale claim', () => {
  const STALE = at(NOW - STALE_CLAIM_MS - 1_000);

  it('lets exactly one of two racing later runs take a stale claim', async () => {
    const table = tableOf([row({ claimedAt: STALE })]);

    const claims = await Promise.all([
      claimDocument(table.client, 'document-1', () => NOW),
      claimDocument(table.client, 'document-1', () => NOW + 1),
    ]);

    assert.deepEqual([...claims].sort(), ['not_claimed', 'reclaimed']);
    assert.equal(table.rows[0].status, 'PROCESSING');
    // the winner's stamp: the loser's filter found it fresh
    assert.equal(table.rows[0].claimedAt, claims[0] === 'reclaimed' ? at(NOW) : at(NOW + 1));
  });

  // the control: the same race with no age in the filter lets both runs win, so the test above
  // sees a filter that would let a document be read twice
  it('control: without the age check both racing runs would take it', async () => {
    const table = tableOf([row({ claimedAt: STALE })]);
    type Request = { updateExtractedDocuments: { __args: { filter: { and: Filter[] } } } };
    const ageless = {
      mutation: (request: never) => {
        const { __args } = (request as Request).updateExtractedDocuments;
        const and = __args.filter.and.filter((part) => !('claimedAt' in part));
        return table.client.mutation({ updateExtractedDocuments: { __args: { ...__args, filter: { and } }, id: true } } as never);
      },
    };

    const claims = await Promise.all([
      claimDocument(ageless, 'document-1', () => NOW),
      claimDocument(ageless, 'document-1', () => NOW + 1),
    ]);

    assert.deepEqual(claims, ['reclaimed', 'reclaimed']);
  });

  it('never takes a fresh claim, even one a second short of the limit', async () => {
    for (const claimedAt of [at(NOW), at(NOW - 300_000), at(NOW - STALE_CLAIM_MS + 1_000), at(NOW - STALE_CLAIM_MS)]) {
      const table = tableOf([row({ claimedAt })]);

      assert.equal(await claimDocument(table.client, 'document-1', () => NOW), 'not_claimed', claimedAt);
      assert.deepEqual(table.rows[0], row({ claimedAt }));
    }
  });

  it('never takes a document whose pages were read, one with no stamp, or one in another state', async () => {
    for (const fields of [
      { claimedAt: STALE, pagesReadAt: at(NOW - STALE_CLAIM_MS) },
      // claimed before #571: its age can't be told
      { claimedAt: null },
      { claimedAt: STALE, status: 'READY' },
      { claimedAt: STALE, status: 'FAILED' },
      { claimedAt: STALE, status: 'WAITING_FOR_BUDGET' },
    ]) {
      const table = tableOf([row(fields)]);

      assert.equal(await claimDocument(table.client, 'document-1', () => NOW), 'not_claimed', JSON.stringify(fields));
      assert.deepEqual(table.rows[0], row(fields));
    }
  });

  it('takes no other document', async () => {
    const table = tableOf([row({ id: 'document-2', claimedAt: STALE })]);

    assert.equal(await claimDocument(table.client, 'document-1', () => NOW), 'not_claimed');
    assert.equal(table.rows[0].claimedAt, STALE);
  });

  it('claims an UPLOADED document first, and of two runs one gets it', async () => {
    const table = tableOf([row({ status: 'UPLOADED' })]);

    const claims = await Promise.all([
      claimDocument(table.client, 'document-1', () => NOW),
      claimDocument(table.client, 'document-1', () => NOW),
    ]);

    assert.deepEqual([...claims].sort(), ['claimed', 'not_claimed']);
    assert.deepEqual(table.rows[0], row({ claimedAt: at(NOW) }));
  });
});

// #571 part 2: nobody uploads a stuck document again, so a sweep every five minutes fails it.
describe('the sweep for stuck documents', () => {
  const NO_SORT = { stoppedSortFound: 0, stoppedSortHeld: 0, stoppedSortSkipped: 0, sortFound: 0, sortStarted: 0, sortSkipped: 0 };
  const STALE = at(NOW - STALE_CLAIM_MS - 1_000);
  const STUCK = { status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped };
  const NO_DROPPED = { droppedFound: 0, droppedStarted: 0, droppedSkipped: 0, ...NO_SORT };
  const NO_VALUES = {
    pausedFound: 0,
    pausedFailed: 0,
    pausedSkipped: 0,
    valuesFound: 0,
    valuesFailed: 0,
    valuesSkipped: 0,
    noSchemaFound: 0,
    noSchemaFailed: 0,
    noSchemaSkipped: 0,
    ...NO_DROPPED,
  };
  const linesOf = () => {
    const lines: string[] = [];
    return { lines, logger: { info: (line: string) => lines.push(line) } };
  };
  const sweep = (table: ReturnType<typeof tableOf>, now = NOW, logger = linesOf().logger) =>
    unstickDocuments({ ...createTwentyUnstickDependencies(table.client, () => now), logger });

  it('fails a stuck document and leaves every other one as it was', async () => {
    const others = [
      row({ id: 'fresh', claimedAt: at(NOW - 300_000) }),
      row({ id: 'just-short', claimedAt: at(NOW - STALE_CLAIM_MS) }),
      row({ id: 'pages-read', claimedAt: STALE, pagesReadAt: at(NOW - STALE_CLAIM_MS) }),
      // claimed before #571: its age can't be told
      row({ id: 'no-stamp', claimedAt: null }),
      row({ id: 'uploaded', status: 'UPLOADED', claimedAt: null }),
      row({ id: 'uploaded-stamped', status: 'UPLOADED', claimedAt: STALE }),
      row({ id: 'ready', status: 'READY', claimedAt: STALE }),
      row({ id: 'waiting', status: 'WAITING_FOR_BUDGET', claimedAt: STALE }),
    ];
    const table = tableOf([row({ id: 'stuck', claimedAt: STALE }), ...others.map((other) => ({ ...other }))]);

    assert.deepEqual(await sweep(table), { found: 1, failed: 1, skipped: 0, ...NO_VALUES, errors: [] });

    assert.deepEqual(table.rows[0], row({ id: 'stuck', claimedAt: at(NOW), ...STUCK }));
    assert.deepEqual(table.rows.slice(1), others);
  });

  it('lists only stale claims, a batch at a time', async () => {
    const requests: unknown[] = [];
    const client = {
      query: async (request: never) => {
        requests.push(request);
        return { extractedDocuments: { edges: [] } };
      },
    };

    assert.deepEqual(await listStaleDocuments(client, UNSTICK_BATCH_SIZE, () => NOW), []);

    assert.deepEqual(requests, [
      {
        extractedDocuments: {
          __args: {
            filter: {
              and: [
                { status: { eq: 'PROCESSING' } },
                { pagesReadAt: { is: 'NULL' } },
                { readingPausedAt: { is: 'NULL' } },
                { claimedAt: { lt: at(NOW - STALE_CLAIM_MS) } },
              ],
            },
            first: 25,
          },
          edges: { node: { id: true } },
        },
      },
    ]);
  });

  it('sends a list, a take-over and the failed status, and nothing else: no reading, no spend entry', async () => {
    const table = tableOf([row({ id: 'stuck', claimedAt: STALE }), row({ id: 'fresh', claimedAt: at(NOW) })]);
    const { lines, logger } = linesOf();

    await sweep(table, NOW, logger);

    assert.deepEqual(table.sent, [
      'query extractedDocuments',
      'mutation updateExtractedDocuments',
      'mutation updateExtractedDocument',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
    ]);
    // counts only: a document id stays out of the logs
    assert.deepEqual(lines, [
      '{"event":"unstick_documents","found":1,"failed":1,"skipped":0,"pausedFound":0,"pausedFailed":0,"pausedSkipped":0,"valuesFound":0,"valuesFailed":0,' +
        '"valuesSkipped":0,"noSchemaFound":0,"noSchemaFailed":0,"noSchemaSkipped":0,' +
        '"stoppedSortFound":0,"stoppedSortHeld":0,"stoppedSortSkipped":0,' +
        '"droppedFound":0,"droppedStarted":0,"droppedSkipped":0,"sortFound":0,"sortStarted":0,"sortSkipped":0,' +
        '"errors":[]}',
    ]);
  });

  it('sends its lists and no write when nothing is stuck', async () => {
    const table = tableOf([row({ claimedAt: at(NOW) }), row({ id: 'uploaded', status: 'UPLOADED' })]);

    assert.deepEqual(await sweep(table), { found: 0, failed: 0, skipped: 0, ...NO_VALUES, errors: [] });
    assert.deepEqual(table.sent, [
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
    ]);
  });

  it('lets exactly one of two sweeps and a read run act on one stuck document', async () => {
    const table = tableOf([row({ claimedAt: STALE })]);

    const [first, second, readRun] = await Promise.all([
      sweep(table, NOW),
      sweep(table, NOW + 1),
      claimDocument(table.client, 'document-1', () => NOW + 2),
    ]);

    assert.equal(first.failed + second.failed + (readRun === 'reclaimed' ? 1 : 0), 1);
    assert.equal(first.failed + first.skipped + second.failed + second.skipped, 2);
    assert.equal(table.sent.filter((request) => request === 'mutation updateExtractedDocument').length, readRun === 'reclaimed' ? 0 : 1);
  });

  it('fails it on a later sweep when the failed status could not be written', async () => {
    const table = tableOf([row({ claimedAt: STALE })]);
    const broken = {
      ...table.client,
      mutation: async (request: never) => {
        if ('updateExtractedDocument' in (request as object)) throw new TypeError('the write was lost');
        return table.client.mutation(request);
      },
    };

    const lost = await unstickDocuments({ ...createTwentyUnstickDependencies(broken, () => NOW), logger: linesOf().logger });

    assert.deepEqual(lost, { found: 1, failed: 0, skipped: 0, ...NO_VALUES, errors: ['TypeError'] });
    // taken but not failed: it waits out a fresh claim, so no sweep within 10 minutes takes it
    assert.deepEqual(table.rows[0], row({ claimedAt: at(NOW) }));
    assert.equal((await sweep(table, NOW + STALE_CLAIM_MS)).found, 0);
    assert.equal((await sweep(table, NOW + STALE_CLAIM_MS + 1)).failed, 1);
    assert.deepEqual(table.rows[0], row({ claimedAt: at(NOW + STALE_CLAIM_MS + 1), ...STUCK }));
  });

  it('stops the run when the list does not come back, so nothing is guessed', async () => {
    const client = { query: async () => ({ extractedDocuments: null }), mutation: async () => null };

    await assert.rejects(
      unstickDocuments({ ...createTwentyUnstickDependencies(client, () => NOW), logger: linesOf().logger }),
      /did not come back/,
    );
  });
});

// #643: a values run Twenty stopped at 300 s leaves its claim set; the sweep fails it by its own stamp.
describe('the sweep for stopped values runs', () => {
  // literals and the dependencies, not new exports: the red-first control swaps in the files before #643
  const VALUES_STOPPED = { status: 'FAILED', failureReason: 'Reading this document’s values stopped before it finished. Upload it again.' };
  const STALE = at(NOW - STALE_CLAIM_MS - 1_000);
  const READ = at(NOW - STALE_CLAIM_MS - 60_000);
  const valuesRun = (fields: Partial<DocumentRow>) => row({ pagesReadAt: READ, extractionRunId: 'extract-stopped', claimedAt: STALE, ...fields });
  const quiet = { info: () => undefined };
  const sweep = (table: ReturnType<typeof tableOf>, now = NOW) =>
    unstickDocuments({ ...createTwentyUnstickDependencies(table.client, () => now), logger: quiet });

  it('fails a stopped values run and leaves every other one as it was', async () => {
    const others = [
      valuesRun({ id: 'fresh', claimedAt: at(NOW - 300_000) }),
      valuesRun({ id: 'just-short', claimedAt: at(NOW - STALE_CLAIM_MS) }),
      // pages read but no values run yet, as when no model is set: nothing to fail
      valuesRun({ id: 'unclaimed', extractionRunId: null }),
      valuesRun({ id: 'emptied', extractionRunId: '' }),
      valuesRun({ id: 'no-stamp', claimedAt: null }),
      valuesRun({ id: 'ready', status: 'READY' }),
      valuesRun({ id: 'failed', status: 'FAILED' }),
      valuesRun({ id: 'waiting', status: 'WAITING_FOR_BUDGET', extractionRunId: null }),
    ];
    const table = tableOf([valuesRun({ id: 'stuck' }), ...others.map((other) => ({ ...other }))]);

    assert.deepEqual(await sweep(table), {
      found: 0,
      failed: 0,
      skipped: 0,
      pausedFound: 0,
      pausedFailed: 0,
      pausedSkipped: 0,
      valuesFound: 1,
      valuesFailed: 1,
      valuesSkipped: 0,
      noSchemaFound: 0,
      noSchemaFailed: 0,
      noSchemaSkipped: 0,
      stoppedSortFound: 0,
      stoppedSortHeld: 0,
      stoppedSortSkipped: 0,
      droppedFound: 0,
      droppedStarted: 0,
      droppedSkipped: 0,
      sortFound: 0,
      sortStarted: 0,
      sortSkipped: 0,
      errors: [],
    });

    assert.deepEqual(table.rows[0], valuesRun({ id: 'stuck', ...VALUES_STOPPED }));
    assert.deepEqual(table.rows.slice(1), others);
  });

  it('lists only stale values claims, in what the reads leave of the batch', async () => {
    const requests: unknown[] = [];
    const client = {
      query: async (request: never) => {
        requests.push(request);
        return { extractedDocuments: { edges: [] } };
      },
      mutation: async () => null,
    };

    assert.deepEqual(await createTwentyUnstickDependencies(client, () => NOW).listStaleExtractions(UNSTICK_BATCH_SIZE), []);

    assert.deepEqual(requests, [
      {
        extractedDocuments: {
          __args: {
            filter: {
              and: [
                { status: { eq: 'PROCESSING' } },
                { pagesReadAt: { is: 'NOT_NULL' } },
                { extractionRunId: { is: 'NOT_NULL' } },
                { extractionRunId: { neq: '' } },
                { claimedAt: { lt: at(NOW - STALE_CLAIM_MS) } },
              ],
            },
            first: 25,
          },
          edges: { node: { id: true } },
        },
      },
    ]);
  });

  it('sends six lists and one update, and nothing else: no reading, no model call, no spend entry', async () => {
    const table = tableOf([valuesRun({ id: 'stuck' }), valuesRun({ id: 'fresh', claimedAt: at(NOW) })]);

    await sweep(table);

    assert.deepEqual(table.sent, [
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'mutation updateExtractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
      'query extractedDocuments',
    ]);
  });

  it('lets exactly one of two sweeps fail it', async () => {
    const table = tableOf([valuesRun({})]);

    const [first, second] = await Promise.all([sweep(table, NOW), sweep(table, NOW + 1)]);

    assert.equal(first.valuesFailed + second.valuesFailed, 1);
    assert.equal(first.valuesSkipped + second.valuesSkipped, 1);
    assert.deepEqual(table.rows[0], valuesRun(VALUES_STOPPED));
  });

  it('leaves alone a values run that finished between the list and the update', async () => {
    const table = tableOf([valuesRun({})]);
    let lists = 0;
    const client = {
      ...table.client,
      query: async (request: never) => {
        const answer = await table.client.query(request);
        lists += 1;
        // the values list is the third: the run writes READY right after it
        if (lists === 3) table.rows[0].status = 'READY';
        return answer;
      },
    };

    const summary = await unstickDocuments({ ...createTwentyUnstickDependencies(client, () => NOW), logger: quiet });

    assert.equal(summary.valuesSkipped, 1);
    assert.deepEqual(table.rows[0], valuesRun({ status: 'READY' }));
  });

  it('judges a values run by its own claim, not by its reading’s older stamp', async () => {
    // read and claimed long ago, then claimed for its values now
    const table = tableOf([row({ pagesReadAt: READ, claimedAt: at(NOW - 3 * STALE_CLAIM_MS) })]);

    assert.equal(await claimForExtraction(table.client, 'document-1', 'extract-runone', () => NOW), true);

    assert.equal((await sweep(table, NOW + STALE_CLAIM_MS)).valuesFound, 0);
    assert.equal(table.rows[0].status, 'PROCESSING');
    assert.equal((await sweep(table, NOW + STALE_CLAIM_MS + 1)).valuesFailed, 1);
    assert.deepEqual(table.rows[0], row({ pagesReadAt: READ, extractionRunId: 'extract-runone', claimedAt: at(NOW), ...VALUES_STOPPED }));
  });
});

// Twenty sets TWENTY_APP_ACCESS_TOKEN to the person who started a run, and to the app only on a cron
// run; TWENTY_APP_APPLICATION_ACCESS_TOKEN is the app's on every run.
describe('who the sweep acts as', () => {
  const TOKEN_NAMES = ['TWENTY_APP_APPLICATION_ACCESS_TOKEN', 'TWENTY_APP_ACCESS_TOKEN', 'TWENTY_API_KEY'];

  // a run a person started by hand: both tokens are set, and they differ
  const tokensSentOnAManualStart = async (run: () => Promise<unknown>): Promise<(string | null)[]> => {
    const before = TOKEN_NAMES.map((name) => process.env[name]);
    const realFetch = globalThis.fetch;
    const sent: (string | null)[] = [];
    process.env.TWENTY_APP_APPLICATION_ACCESS_TOKEN = 'synthetic-app-token';
    process.env.TWENTY_APP_ACCESS_TOKEN = 'synthetic-member-token';
    delete process.env.TWENTY_API_KEY;
    globalThis.fetch = async (_url, init) => {
      sent.push(new Headers(init?.headers).get('Authorization'));
      return new Response(JSON.stringify({ data: { extractedDocuments: { edges: [] } } }), { status: 200 });
    };
    try {
      assert.deepEqual(await run(), []);
      return sent;
    } finally {
      globalThis.fetch = realFetch;
      TOKEN_NAMES.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      });
    }
  };

  it('acts as the app, never as the person who started it', async () => {
    const sent = await tokensSentOnAManualStart(() => createTwentyUnstickDependencies().listStale(UNSTICK_BATCH_SIZE));
    assert.deepEqual(sent, ['Bearer synthetic-app-token']);
  });

  it('control: a client built without the application setting acts as the person', async () => {
    const sent = await tokensSentOnAManualStart(() => listStaleDocuments(new CoreApiClient(), 1, () => NOW));
    assert.deepEqual(sent, ['Bearer synthetic-member-token']);
  });
});

// A member's upload, shared by the reading run and the saved-document checks (#725, #729).
const ENVIRONMENT_NAMES = [
  'TWENTY_APP_APPLICATION_ACCESS_TOKEN',
  'TWENTY_APP_ACCESS_TOKEN',
  'TWENTY_API_KEY',
  'TWENTY_API_URL',
];
const DOCUMENT_ID = 'synthetic-document';
const FILE_BYTES = new Uint8Array([0, 1, 2, 3]);

const answers: Record<string, unknown> = {
  extractedDocuments: {
    edges: [
      {
        node: {
          id: DOCUMENT_ID,
          name: 'synthetic.pdf',
          createdAt: at(NOW),
          createdBy: { workspaceMemberId: 'synthetic-other-member' },
          attachment: [{ fileId: 'synthetic-file', url: '/file/synthetic.pdf' }],
        },
      },
    ],
  },
  updateExtractedDocument: { id: DOCUMENT_ID },
  updateExtractedDocuments: [{ id: DOCUMENT_ID }],
  createFileUpload: { fileId: 'synthetic-file', uploadUrl: 'http://upload.test/synthetic', contentType: 'image/png' },
  completeFileUpload: { id: 'synthetic-file', path: 'synthetic', size: 1, createdAt: at(NOW), url: 'synthetic' },
};

// A member's upload: both tokens are set and differ. Each entry names one request and the token it carried.
const requestsOnAMemberUpload = async (run: () => Promise<unknown>): Promise<string[]> => {
  const before = ENVIRONMENT_NAMES.map((name) => process.env[name]);
  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  process.env.TWENTY_APP_APPLICATION_ACCESS_TOKEN = 'synthetic-app-token';
  process.env.TWENTY_APP_ACCESS_TOKEN = 'synthetic-member-token';
  process.env.TWENTY_API_URL = 'http://twenty.test';
  delete process.env.TWENTY_API_KEY;
  globalThis.fetch = async (url, init) => {
    const token = new Headers(init?.headers).get('Authorization') ?? 'no token';
    if (init?.method === 'PUT') {
      sent.push(`file upload: ${token}`);
      return new Response(null, { status: 200 });
    }
    if (String(url).startsWith('http://twenty.test/file/')) {
      sent.push(`file read: ${token}`);
      return new Response(FILE_BYTES, { status: 206, headers: { 'content-range': `bytes 0-3/${FILE_BYTES.length}` } });
    }
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    const operation = /^\s*(?:query|mutation)\b[^{]*\{\s*(\w+)/.exec(query)?.[1] ?? 'unknown';
    sent.push(`${operation}: ${token}`);
    return new Response(JSON.stringify({ data: { [operation]: answers[operation] } }), { status: 200 });
  };
  try {
    await run();
    return sent;
  } finally {
    globalThis.fetch = realFetch;
    ENVIRONMENT_NAMES.forEach((name, index) => {
      if (before[index] === undefined) delete process.env[name];
      else process.env[name] = before[index];
    });
  }
};

const APP = 'Bearer synthetic-app-token';

describe('who the reading run acts as', () => {
  it('makes every Twenty call of the run as the app, never as the uploader', async () => {
    const sent = await requestsOnAMemberUpload(async () => {
      const dependencies = createTwentyReadDocumentDependencies();
      await dependencies.checkDocument(DOCUMENT_ID, { senderMemberId: 'synthetic-member', checkedAt: at(NOW) });
      assert.equal(await dependencies.claimDocument(DOCUMENT_ID), 'claimed');
      assert.deepEqual(await dependencies.readDocument(DOCUMENT_ID), { bytes: FILE_BYTES });
      await dependencies.updateDocument(DOCUMENT_ID, { pageCount: 1 });
      assert.deepEqual(await dependencies.uploadPage(new Uint8Array([1]), 'page-1.png'), { fileId: 'synthetic-file' });
      assert.deepEqual(await dependencies.uploadPageWords(new Uint8Array([1]), 'page-1.json'), { fileId: 'synthetic-file' });
    });
    assert.deepEqual(sent, [
      // the intake check: loads the document, puts the server's uploader back, reads the file, counts uploads
      `extractedDocuments: ${APP}`,
      `updateExtractedDocument: ${APP}`,
      'file read: no token',
      `extractedDocuments: ${APP}`,
      `extractedDocuments: ${APP}`,
      `updateExtractedDocuments: ${APP}`,
      `extractedDocuments: ${APP}`,
      'file read: no token',
      `updateExtractedDocument: ${APP}`,
      `createFileUpload: ${APP}`,
      'file upload: no token',
      `completeFileUpload: ${APP}`,
      `createFileUpload: ${APP}`,
      'file upload: no token',
      `completeFileUpload: ${APP}`,
    ]);
  });

  it('control: a client built without the application setting acts as the uploader', async () => {
    const sent = await requestsOnAMemberUpload(() => claimDocument(new CoreApiClient(), DOCUMENT_ID, () => NOW));
    assert.deepEqual(sent, ['updateExtractedDocuments: Bearer synthetic-member-token']);
  });
});

describe('who the saved-document checks act as (#729)', () => {
  const MEMBER = 'Bearer synthetic-member-token';
  const savedDocument = (status: string | null) =>
    ({
      workspaceMemberId: 'synthetic-member',
      properties: { after: { id: DOCUMENT_ID, status, failureReason: null } },
    }) as never;

  it('makes every Twenty call of the create check as the app, never as the uploader', async () => {
    const sent = await requestsOnAMemberUpload(async () => {
      assert.deepEqual(await checkCreatedDocument(savedDocument(null)), { accepted: false, updated: true });
    });
    assert.deepEqual(sent, [
      // loads the document, puts the server's uploader back, reads the file, counts uploads, shows the verdict
      `extractedDocuments: ${APP}`,
      `updateExtractedDocument: ${APP}`,
      'file read: no token',
      `extractedDocuments: ${APP}`,
      `extractedDocuments: ${APP}`,
      `updateExtractedDocument: ${APP}`,
    ]);
  });

  it('makes every Twenty call of the update check as the app, never as the editor', async () => {
    const sent = await requestsOnAMemberUpload(async () => {
      assert.deepEqual(await checkUpdatedDocument(savedDocument('UPLOADED')), { accepted: false, updated: true });
    });
    // no uploader put back: an update has no create event to go on
    assert.deepEqual(sent, [
      `extractedDocuments: ${APP}`,
      'file read: no token',
      `extractedDocuments: ${APP}`,
      `extractedDocuments: ${APP}`,
      `updateExtractedDocument: ${APP}`,
    ]);
  });

  it('control: intake given a client without the application setting acts as the person', async () => {
    const sent = await requestsOnAMemberUpload(() =>
      createTwentyIntakeDependencies(new CoreApiClient()).loadDocument(DOCUMENT_ID),
    );
    assert.deepEqual(sent, [`extractedDocuments: ${MEMBER}`]);
  });
});

// #643 item 1: a person picks a family with no schema on a read document. The extract trigger fails
// it; this sweep catches one whose trigger write was missed, so it never stays "reading".
describe('the sweep for a family with no schema', () => {
  // a literal, not the constant: the red-first control swaps in a sweep without this pass
  const NO_SCHEMA = { status: 'FAILED', failureReason: 'We can’t read this kind of document yet. It’s saved. Check its values by hand.' };
  const READ = at(NOW - 60_000);
  const picked = (fields: Partial<DocumentRow>) =>
    row({ pagesReadAt: READ, claimedAt: at(NOW - 120_000), documentFamily: 'CRA_ACCOUNT_STATEMENT', ...fields });
  const quiet = { info: () => undefined };
  const sweep = (table: ReturnType<typeof tableOf>, now = NOW) =>
    unstickDocuments({ ...createTwentyUnstickDependencies(table.client, () => now), logger: quiet });

  it('fails a read document of either family with no schema, at any age, and leaves every other one as it was', async () => {
    const others = [
      picked({ id: 'held', documentFamily: 'UNKNOWN' }),
      // pages read but no values run yet, as when no model is set: it waits for one
      picked({ id: 'with-schema', documentFamily: 'T1' }),
      picked({ id: 'notice', documentFamily: 'NOA' }),
      picked({ id: 'not-read', pagesReadAt: null }),
      picked({ id: 'ready', status: 'READY' }),
      picked({ id: 'failed', status: 'FAILED' }),
      picked({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      picked({ id: 'values-run', extractionRunId: 'extract-running' }),
    ];
    const table = tableOf([
      picked({ id: 'statement' }),
      picked({ id: 'claimed-before', claimedAt: at(NOW), extractionRunId: '' }),
      ...others.map((other) => ({ ...other })),
    ]);

    const summary = await sweep(table);

    assert.deepEqual(
      { found: summary.noSchemaFound, failed: summary.noSchemaFailed, skipped: summary.noSchemaSkipped },
      { found: 2, failed: 2, skipped: 0 },
    );
    assert.deepEqual(table.rows[0], picked({ id: 'statement', ...NO_SCHEMA }));
    assert.deepEqual(table.rows[1], picked({ id: 'claimed-before', claimedAt: at(NOW), extractionRunId: '', ...NO_SCHEMA }));
    assert.deepEqual(table.rows.slice(2), others);
  });

  it('leaves alone a document a person moved to a family with a schema between the list and the update', async () => {
    const table = tableOf([picked({})]);
    let lists = 0;
    const client = {
      ...table.client,
      query: async (request: never) => {
        const answer = await table.client.query(request);
        lists += 1;
        // the no-schema list is the fourth: the person picks T1 right after it
        if (lists === 4) table.rows[0].documentFamily = 'T1';
        return answer;
      },
    };

    const summary = await unstickDocuments({ ...createTwentyUnstickDependencies(client, () => NOW), logger: quiet });

    assert.equal(summary.noSchemaSkipped, 1);
    assert.deepEqual(table.rows[0], picked({ documentFamily: 'T1' }));
  });

  it('lets exactly one of two sweeps fail it', async () => {
    const table = tableOf([picked({})]);

    const [first, second] = await Promise.all([sweep(table, NOW), sweep(table, NOW + 1)]);

    assert.equal(first.noSchemaFailed + second.noSchemaFailed, 1);
    assert.equal(first.noSchemaSkipped + second.noSchemaSkipped, 1);
    assert.deepEqual(table.rows[0], picked(NO_SCHEMA));
  });
});

// #635: each resume takes a waiting document in one update, so of two runs one acts, and only at
// the step that stopped.
describe('taking a document that waits for budget', () => {
  const WAITING = 'WAITING_FOR_BUDGET';
  const READ = at(NOW - 60_000);

  it('resumes a read only while it waits with its pages unread, stamped, and one of two runs wins', async () => {
    const others = [
      row({ id: 'values-stop', status: WAITING, pagesReadAt: READ }),
      row({ id: 'no-schema', status: WAITING, documentFamily: NO_SCHEMA_FAMILIES[0] }),
      row({ id: 'processing' }),
      row({ id: 'failed', status: 'FAILED' }),
    ];
    const table = tableOf([row({ status: WAITING }), ...others.map((other) => ({ ...other }))]);

    const claims = await Promise.all([
      claimWaitingRead(table.client, 'document-1', () => NOW),
      claimWaitingRead(table.client, 'document-1', () => NOW),
    ]);

    assert.deepEqual(claims.sort(), [false, true]);
    assert.deepEqual(table.rows[0], { ...row({ status: 'PROCESSING', claimedAt: at(NOW) }), waitingForReaderAt: null });
    for (const other of others) assert.equal(await claimWaitingRead(table.client, other.id, () => NOW), false);
    assert.deepEqual(table.rows.slice(1), others);
  });

  // CR-1 NOTE one on #796: the same empty-family arm, on this claim
  it('resumes a waiting read whose family is empty, and still never one with no schema', async () => {
    const table = tableOf([
      row({ status: WAITING, documentFamily: null as unknown as string }),
      row({ id: 'no-schema', status: WAITING, documentFamily: NO_SCHEMA_FAMILIES[0] }),
    ]);

    assert.equal(await claimWaitingRead(table.client, 'document-1', () => NOW), true);
    assert.equal(await claimWaitingRead(table.client, 'no-schema', () => NOW), false);

    assert.equal(table.rows[0].status, 'PROCESSING');
    assert.equal(table.rows[1].status, WAITING);
  });

  it('resumes a values run claimed in the same update, only with a family it can read', async () => {
    const others = [
      row({ id: 'read-stop', status: WAITING }),
      row({ id: 'unknown', status: WAITING, pagesReadAt: READ, documentFamily: 'UNKNOWN' }),
      row({ id: 'held-run', status: WAITING, pagesReadAt: READ, extractionRunId: 'extract-other' }),
      row({ id: 'no-schema', status: WAITING, pagesReadAt: READ, documentFamily: NO_SCHEMA_FAMILIES[0] }),
      row({ id: 'processing', pagesReadAt: READ }),
    ];
    const table = tableOf([row({ status: WAITING, pagesReadAt: READ, documentFamily: 'NOA' }), ...others]);
    const before = others.map((other) => ({ ...other }));

    const claims = await Promise.all([
      claimWaitingExtraction(table.client, 'document-1', 'extract-one', () => NOW),
      claimWaitingExtraction(table.client, 'document-1', 'extract-two', () => NOW),
    ]);

    assert.deepEqual(claims.sort(), [false, true]);
    assert.equal(table.rows[0].status, 'PROCESSING');
    assert.equal(table.rows[0].claimedAt, at(NOW));
    assert.match(table.rows[0].extractionRunId ?? '', /^extract-(one|two)$/);
    for (const other of before) {
      assert.equal(await claimWaitingExtraction(table.client, other.id, 'extract-three', () => NOW), false);
    }
    assert.deepEqual(table.rows.slice(1), before);
  });

  it('gives a waiting document whose family has nothing to read back to the pick, and no other', async () => {
    const others = [
      row({ id: 'read-stop', status: WAITING, documentFamily: 'UNKNOWN' }),
      row({ id: 't1', status: WAITING, pagesReadAt: READ }),
      row({ id: 'no-schema', status: WAITING, pagesReadAt: READ, documentFamily: NO_SCHEMA_FAMILIES[0] }),
      row({ id: 'processing', pagesReadAt: READ, documentFamily: 'UNKNOWN' }),
    ];
    const table = tableOf([row({ status: WAITING, pagesReadAt: READ, documentFamily: 'UNKNOWN' }), ...others]);
    const before = others.map((other) => ({ ...other }));

    assert.equal(await releaseWaitingForPick(table.client, 'document-1'), true);

    assert.deepEqual(table.rows[0], row({ pagesReadAt: READ, documentFamily: 'UNKNOWN' }));
    for (const other of before) assert.equal(await releaseWaitingForPick(table.client, other.id), false);
    assert.deepEqual(table.rows.slice(1), before);
  });

  it('fails a waiting document of a family with no schema, read or not, and leaves the sweep nothing', async () => {
    const noSchema = NO_SCHEMA_FAMILIES[0];
    const others = [
      row({ id: 't1', status: WAITING, pagesReadAt: READ }),
      row({ id: 'unknown', status: WAITING, documentFamily: 'UNKNOWN' }),
      row({ id: 'processing', pagesReadAt: READ, documentFamily: noSchema }),
    ];
    const table = tableOf([
      row({ status: WAITING, documentFamily: noSchema }),
      row({ id: 'document-2', status: WAITING, pagesReadAt: READ, documentFamily: noSchema }),
      ...others,
    ]);
    const before = others.map((other) => ({ ...other }));

    assert.equal(await failWaitingNoSchema(table.client, 'document-1'), true);
    assert.equal(await failWaitingNoSchema(table.client, 'document-2'), true);

    for (const failed of table.rows.slice(0, 2)) {
      assert.equal(failed.status, 'FAILED');
      assert.equal(failed.failureReason, NO_SCHEMA_SENTENCE);
    }
    for (const other of before) assert.equal(await failWaitingNoSchema(table.client, other.id), false);
    assert.deepEqual(table.rows.slice(2), before);
  });

  it('lists the waiting documents oldest first, with what tells the two steps apart', async () => {
    const requests: unknown[] = [];
    const client = {
      query: async (request: never) => {
        requests.push(request);
        return {
          extractedDocuments: {
            edges: [
              { node: { id: 'doc-a', pagesReadAt: null, documentFamily: 'UNKNOWN' } },
              { node: { id: 'doc-b', pagesReadAt: READ, documentFamily: 'T1' } },
              { node: { id: 'doc-c', pagesReadAt: '', documentFamily: null } },
            ],
          },
        };
      },
    };

    assert.deepEqual(await listWaitingDocuments(client, 10), [
      { id: 'doc-a', pagesRead: false, family: 'UNKNOWN' },
      { id: 'doc-b', pagesRead: true, family: 'T1' },
      { id: 'doc-c', pagesRead: false, family: null },
    ]);
    assert.deepEqual(requests, [
      {
        extractedDocuments: {
          __args: {
            filter: { status: { eq: WAITING } },
            orderBy: [{ createdAt: 'AscNullsLast' }, { id: 'AscNullsLast' }],
            first: 10,
          },
          edges: { node: { id: true, pagesReadAt: true, documentFamily: true } },
        },
      },
    ]);
  });
});

// #742 on Twenty's table: a pick corrected to a family with a schema restarts a no-schema failure
// once, and nothing else. The reopen claims the document for its run in the same write.
describe('correcting a pick on a no-schema failure', () => {
  // literals, not the constants: the red-first control swaps in the trigger before #742
  const NO_SCHEMA = { status: 'FAILED', failureReason: 'We can’t read this kind of document yet. It’s saved. Check its values by hand.' };
  const VALUES_STOPPED = { status: 'FAILED', failureReason: 'Reading this document’s values stopped before it finished. Upload it again.' };
  const READ = at(NOW - 60_000);
  const failedNoSchema = (fields: Partial<DocumentRow>) =>
    row({ pagesReadAt: READ, claimedAt: at(NOW - 120_000), documentFamily: 'T1', ...NO_SCHEMA, ...fields });
  const quiet = { info: () => undefined };

  it('reopens and claims only a read no-schema failure picked a family with a schema, with no run on it', async () => {
    const others = [
      // failed for another reason: a re-pick must not restart it
      failedNoSchema({ id: 'values-stopped', ...VALUES_STOPPED }),
      failedNoSchema({ id: 'other-reason', failureReason: 'This file could not be read. Upload it again.' }),
      failedNoSchema({ id: 'no-reason', failureReason: null }),
      // held by a values run: left to that run
      failedNoSchema({ id: 'held', extractionRunId: 'extract-running' }),
      failedNoSchema({ id: 'still-cra', documentFamily: 'CRA_ACCOUNT_STATEMENT' }),
      failedNoSchema({ id: 'unknown', documentFamily: 'UNKNOWN' }),
      failedNoSchema({ id: 'not-read', pagesReadAt: null }),
      failedNoSchema({ id: 'processing', status: 'PROCESSING', failureReason: null }),
      failedNoSchema({ id: 'ready', status: 'READY', failureReason: null }),
    ];
    const table = tableOf([failedNoSchema({ id: 'statement' }), failedNoSchema({ id: 'notice', documentFamily: 'NOA', extractionRunId: '' }), ...others.map((other) => ({ ...other }))]);

    for (const { id } of table.rows.slice()) {
      assert.equal(await reopenNoSchemaFailure(table.client, id, `extract-for${id.replace(/[^a-z]/g, '')}`, () => NOW), ['statement', 'notice'].includes(id), id);
    }

    const reopened = { status: 'PROCESSING', failureReason: null, claimedAt: at(NOW) };
    assert.deepEqual(table.rows[0], failedNoSchema({ id: 'statement', ...reopened, extractionRunId: 'extract-forstatement' }));
    assert.deepEqual(table.rows[1], failedNoSchema({ id: 'notice', documentFamily: 'NOA', ...reopened, extractionRunId: 'extract-fornotice' }));
    assert.deepEqual(table.rows.slice(2), others);
  });

  // a run of the real claim and the faked rest: it reads the document and lets go of it
  const runOn = (table: ReturnType<typeof tableOf>) => {
    const reads: string[] = [];
    const dependencies = {
      claimDocument: (documentId: string, runId: string) => claimForExtraction(table.client, documentId, runId, () => NOW),
      readClaimedDocument: async (_documentId: string, runId: string) => {
        reads.push(runId);
        return undefined;
      },
      releaseClaim: async () => undefined,
      callModel: async () => {
        throw new Error('no model call in this test');
      },
      logger: quiet,
    } as unknown as ExtractDocumentDependencies;
    return { reads, dependencies };
  };
  const pickEvent = (after: Partial<DocumentRow>) =>
    ({ properties: { after: { id: 'document-1', ...after }, before: {}, updatedFields: ['documentFamily'] } }) as never;

  it('starts one run for two quick re-picks', async () => {
    const table = tableOf([failedNoSchema({ documentFamily: 'NOA' })]);
    const run = runOn(table);
    let ids = 0;
    const newId = () => (ids++ === 0 ? 'extract-pickone' : 'extract-picktwo');

    // T1, then NOA at once: both events still show the document FAILED
    const outcomes = await Promise.all(
      ['T1', 'NOA'].map((documentFamily) =>
        handleUpdatedDocument(pickEvent(failedNoSchema({ documentFamily })), () => table.client, quiet, () => run.dependencies, newId),
      ),
    );

    assert.deepEqual([...outcomes].sort(), ['no_schema_repick', 'released']);
    assert.equal(run.reads.length, 1);
    assert.equal(table.rows[0].extractionRunId, run.reads[0]);
    assert.equal(table.rows[0].status, 'PROCESSING');
  });

  it('starts nothing for a re-pick while a values run holds the document', async () => {
    const holding = row({ pagesReadAt: READ, claimedAt: at(NOW), extractionRunId: 'extract-running', documentFamily: 'T1' });
    const table = tableOf([{ ...holding }]);
    const run = runOn(table);

    // the event as it is, and one that still shows the failure from before the run
    for (const after of [{ ...holding, documentFamily: 'NOA' }, failedNoSchema({ documentFamily: 'NOA' })]) {
      const outcome = await handleUpdatedDocument(pickEvent(after), () => table.client, quiet, () => run.dependencies, () => 'extract-repick');
      assert.ok(['not_claimed', 'no_schema_repick'].includes(String(outcome)), String(outcome));
    }

    assert.deepEqual(run.reads, []);
    assert.deepEqual(table.rows[0], holding);
  });

  it('leaves a re-pick of a document failed for another reason failed', async () => {
    const table = tableOf([failedNoSchema(VALUES_STOPPED)]);
    const run = runOn(table);

    const outcome = await handleUpdatedDocument(pickEvent(failedNoSchema({ ...VALUES_STOPPED, documentFamily: 'NOA' })), () => table.client, quiet, () => run.dependencies);

    assert.equal(outcome, 'no_schema_repick');
    assert.deepEqual(run.reads, []);
    assert.deepEqual(table.rows[0], failedNoSchema(VALUES_STOPPED));
  });

  it('lets the sweep fail a restarted run Twenty stopped, as any values run', async () => {
    const table = tableOf([failedNoSchema({})]);
    assert.equal(await reopenNoSchemaFailure(table.client, 'document-1', 'extract-repick', () => NOW), true);
    const sweep = (now: number) => unstickDocuments({ ...createTwentyUnstickDependencies(table.client, () => now), logger: quiet });

    assert.equal((await sweep(NOW + STALE_CLAIM_MS)).valuesFound, 0);
    assert.equal((await sweep(NOW + STALE_CLAIM_MS + 1)).valuesFailed, 1);
    assert.deepEqual(table.rows[0], failedNoSchema({ extractionRunId: 'extract-repick', claimedAt: at(NOW), ...VALUES_STOPPED }));
  });
});

// #746 on Twenty's table: a values trigger Twenty dropped over its per-minute job limit leaves a read
// document unclaimed; the sweep starts that run through the trigger's own claim, once.
describe('the sweep for a dropped values trigger', () => {
  const MODEL = { [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest' };
  const READ = at(NOW - DROPPED_TRIGGER_GRACE_MS - 60_000);
  const dropped = (fields: Partial<DocumentRow>) =>
    row({ pagesReadAt: READ, claimedAt: at(NOW - DROPPED_TRIGGER_GRACE_MS - 120_000), ...fields });
  const quiet = { info: () => undefined };
  // a run of the real claim and the faked rest: it reads the document and lets go of it
  const runOn = (table: ReturnType<typeof tableOf>) => {
    const reads: string[] = [];
    const dependencies = {
      claimDocument: (documentId: string, runId: string) =>
        claimForExtraction(table.client, documentId, runId, () => NOW),
      readClaimedDocument: async (_documentId: string, runId: string) => {
        reads.push(runId);
        return undefined;
      },
      releaseClaim: async () => undefined,
      callModel: async () => {
        throw new Error('no model call in this test');
      },
      logger: quiet,
    } as unknown as ExtractDocumentDependencies;
    return { reads, dependencies };
  };
  const sweep = (table: ReturnType<typeof tableOf>, run: ReturnType<typeof runOn>, environment = MODEL) =>
    unstickDocuments({
      ...createTwentyUnstickDependencies(table.client, () => NOW, () => run.dependencies, environment),
      logger: quiet,
    });

  it('resumes a fresh cached Docling pause without the stale-job grace', async()=>{
    const pending={pagesReadAt:at(NOW-10_000),readingSummary:'{"doclingPending":true}'};
    const table=tableOf([dropped({...pending,id:'docling-pause'}),dropped({...pending,id:'held',extractionRunId:'extract-held'}),dropped({...pending,id:'ready',status:'READY'})]);
    const run=runOn(table);const summary=await sweep(table,run);
    assert.equal(summary.droppedStarted,1);
    assert.equal(table.rows.find(item=>item.id==='docling-pause')?.extractionRunId,run.reads[0]);
    assert.equal(table.rows.find(item=>item.id==='held')?.extractionRunId,'extract-held');
    assert.equal(table.rows.find(item=>item.id==='ready')?.status,'READY');
  });

  it('starts the values run of a read document whose trigger was dropped, exactly once', async () => {
    const table = tableOf([dropped({})]);
    const run = runOn(table);

    const first = await sweep(table, run);
    const second = await sweep(table, run);

    assert.deepEqual([first.droppedFound, first.droppedStarted, second.droppedFound], [1, 1, 0]);
    assert.equal(run.reads.length, 1);
    assert.match(run.reads[0], /^extract-[a-z]+$/);
    assert.deepEqual(table.rows[0], dropped({ extractionRunId: run.reads[0], claimedAt: at(NOW) }));
  });

  it('starts the oldest read first, one a tick', async () => {
    const table = tableOf([dropped({ id: 'newer' }), dropped({ id: 'older', pagesReadAt: at(NOW - 3_600_000) })]);
    const run = runOn(table);

    const summary = await sweep(table, run);

    assert.deepEqual([summary.droppedFound, summary.droppedStarted], [2, 1]);
    assert.equal(table.rows.find((row) => row.id === 'older')?.extractionRunId, run.reads[0]);
    assert.equal(table.rows.find((row) => row.id === 'newer')?.extractionRunId, null);
  });

  it('starts no run for a document created over a day ago, and still starts one inside the day', async () => {
    const table = tableOf([
      dropped({ id: 'old', createdAt: OVER_A_DAY }),
      dropped({ id: 'recent', createdAt: INSIDE_A_DAY }),
    ]);
    const run = runOn(table);

    const first = await sweep(table, run);
    const second = await sweep(table, run);

    assert.deepEqual([first.droppedFound, first.droppedStarted, second.droppedFound], [1, 1, 0]);
    assert.equal(run.reads.length, 1);
    assert.equal(table.rows[1].extractionRunId, run.reads[0]);
    assert.deepEqual(table.rows[0], dropped({ id: 'old', createdAt: OVER_A_DAY }));
  });

  it('lets two sweeps at once start one run', async () => {
    const table = tableOf([dropped({})]);
    const run = runOn(table);

    const [first, second] = await Promise.all([sweep(table, run), sweep(table, run)]);

    assert.equal(first.droppedStarted + second.droppedStarted, 1);
    assert.equal(first.droppedSkipped + second.droppedSkipped, 1);
    assert.equal(run.reads.length, 1);
    assert.equal(table.rows[0].extractionRunId, run.reads[0]);
  });

  it('writes nothing to a document that waits on purpose or that a run holds', async () => {
    const fresh = at(NOW - 60_000);
    const others = [
      // read inside the grace: its trigger may still come
      dropped({ id: 'within-grace', pagesReadAt: fresh }),
      dropped({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      dropped({ id: 'unknown', documentFamily: 'UNKNOWN' }),
      dropped({ id: 'unpicked', documentFamily: null as never }),
      dropped({ id: 'held', extractionRunId: 'extract-running', claimedAt: fresh }),
      dropped({ id: 'reading', pagesReadAt: null, claimedAt: fresh }),
      dropped({ id: 'ready', status: 'READY' }),
      dropped({ id: 'failed', status: 'FAILED' }),
    ];
    const table = tableOf(others.map((other) => ({ ...other })));
    const run = runOn(table);

    const summary = await sweep(table, run);

    assert.equal(summary.droppedFound, 0);
    assert.deepEqual(run.reads, []);
    assert.ok(!table.sent.some((request) => request.startsWith('mutation')), table.sent.join());
    assert.deepEqual(table.rows, others);
  });

  it('never claims a document of a family with no schema: the pass for those fails it', async () => {
    const table = tableOf([dropped({ documentFamily: 'CRA_ACCOUNT_STATEMENT' })]);
    const run = runOn(table);

    const summary = await sweep(table, run);

    assert.deepEqual([summary.noSchemaFailed, summary.droppedFound], [1, 0]);
    assert.deepEqual(run.reads, []);
    assert.equal(table.rows[0].extractionRunId, null);
  });

  it('lists and writes nothing while no model is set', async () => {
    const table = tableOf([dropped({})]);
    const run = runOn(table);

    const summary = await sweep(table, run, {} as typeof MODEL);

    assert.equal(summary.droppedFound, 0);
    assert.deepEqual(run.reads, []);
    assert.deepEqual(table.sent.filter((request) => !request.startsWith('query')), []);
    assert.deepEqual(table.rows[0], dropped({}));
  });
});

// #749 on Twenty's table: a reading job dropped, or thrown before its claim, leaves the document
// UPLOADED; the upload sweep runs the trigger's reading from the trigger's own kind of claim, once.
describe('the sweep for an upload whose reading job never ran', () => {
  const OLD = at(NOW - DROPPED_TRIGGER_GRACE_MS - 60_000);
  const upload = (fields: Partial<DocumentRow>) => row({ status: 'UPLOADED', createdAt: OLD, ...fields });
  const quiet = { info: () => undefined };
  const ACCEPTED = { accepted: true, kind: 'pdf' } as const;
  // the trigger's reading with the reader away: it claims, reads the file, then fails the document
  const readerOn = (table: ReturnType<typeof tableOf>, configured = true) => {
    const reads: string[] = [];
    const dependencies = {
      readerConfigured: () => configured,
      readDocument: async (documentId: string) => {
        reads.push(documentId);
        return { bytes: new Uint8Array([1]) };
      },
      readPages: async () => {
        throw new Error('the reader is away in this test');
      },
      updateDocument: async (documentId: string, fields: Partial<DocumentRow>) => {
        await table.client.mutation({
          updateExtractedDocument: { __args: { id: documentId, data: fields }, id: true },
        } as never);
      },
      now: () => NOW,
      logger: quiet,
    } as unknown as ReadDocumentDependencies;
    return { reads, dependencies };
  };
  type Gate = Parameters<typeof createTwentyReadDroppedUploadsDependencies>[2];
  const sweep = (
    table: ReturnType<typeof tableOf>,
    reader: ReturnType<typeof readerOn>,
    gate: NonNullable<Gate>['gate'] = async () => ACCEPTED,
    client: Parameters<typeof createTwentyReadDroppedUploadsDependencies>[0] = table.client,
  ) =>
    readDroppedUploads({
      ...createTwentyReadDroppedUploadsDependencies(client, () => NOW, { read: () => reader.dependencies, gate }),
      logger: quiet,
    });

  it('reads an upload whose reading job never ran, exactly once', async () => {
    const table = tableOf([upload({})]);
    const reader = readerOn(table);

    const first = await sweep(table, reader);
    const second = await sweep(table, reader);

    assert.deepEqual(first, { found: 1, continued: 0, read: 1, rejected: 0, failed: 0, skipped: 0, errors: [] });
    assert.equal('found' in second && second.found, 0);
    assert.deepEqual(reader.reads, ['document-1']);
    assert.deepEqual(table.rows[0], upload({
      status: 'FAILED',
      claimedAt: at(NOW),
      failureReason: PAGE_STORE_SENTENCES.reader_unavailable,
    }));
  });

  it('reads the oldest upload first, one a tick', async () => {
    const table = tableOf([upload({ id: 'newer' }), upload({ id: 'older', createdAt: at(NOW - 3_600_000) })]);
    const reader = readerOn(table);

    await sweep(table, reader);

    assert.deepEqual(reader.reads, ['older']);
  });

  it('reads no upload created over a day ago, and still reads one inside the day', async () => {
    const table = tableOf([
      upload({ id: 'old', createdAt: OVER_A_DAY }),
      upload({ id: 'recent', createdAt: INSIDE_A_DAY }),
    ]);
    const reader = readerOn(table);

    const first = await sweep(table, reader);
    const second = await sweep(table, reader);

    assert.deepEqual('found' in first && 'found' in second && [first.found, first.read, second.found], [1, 1, 0]);
    assert.deepEqual(reader.reads, ['recent']);
    assert.deepEqual(table.rows[0], upload({ id: 'old', createdAt: OVER_A_DAY }));
  });

  it('counts a reading that threw after its claim as the one read of the tick, and starts no other', async () => {
    const table = tableOf([upload({ id: 'broken', createdAt: at(NOW - 3_600_000) }), upload({ id: 'next' })]);
    const reader = readerOn(table);
    reader.dependencies.readDocument = async () => {
      throw new TypeError('the file load failed');
    };

    const summary = await sweep(table, reader);

    assert.deepEqual(summary, { found: 2, continued: 0, read: 1, rejected: 0, failed: 0, skipped: 0, errors: ['TypeError'] });
    assert.deepEqual(table.rows, [
      upload({
        id: 'broken',
        createdAt: at(NOW - 3_600_000),
        status: 'FAILED',
        claimedAt: at(NOW),
        failureReason: PAGE_STORE_SENTENCES.job_failed,
      }),
      upload({ id: 'next' }),
    ]);
  });

  it('writes no end to one a late trigger took during its check', async () => {
    const table = tableOf([upload({})]);
    const reader = readerOn(table);
    const gate = async (documentId: string) => {
      await claimDocument(table.client, documentId, () => NOW);
      return { accepted: false, reason: 'file_too_large', message: 'This file is too large.' } as const;
    };

    const summary = await sweep(table, reader, gate as never);

    assert.deepEqual('found' in summary && [summary.rejected, summary.skipped], [0, 1]);
    assert.deepEqual(reader.reads, []);
    assert.deepEqual(table.rows[0], upload({ status: 'PROCESSING', claimedAt: at(NOW) }));
  });

  it('lets two sweeps at once read it once', async () => {
    const table = tableOf([upload({})]);
    const reader = readerOn(table);

    const [first, second] = await Promise.all([sweep(table, reader), sweep(table, reader)]);

    assert.deepEqual(reader.reads, ['document-1']);
    assert.equal(('read' in first ? first.read : 0) + ('read' in second ? second.read : 0), 1);
  });

  it('leaves it to a late trigger that claims it between the list and the claim', async () => {
    const table = tableOf([upload({})]);
    const reader = readerOn(table);
    let trigger: string | undefined;
    const client = {
      ...table.client,
      query: async (request: never) => {
        const answer = await table.client.query(request);
        // after the uploads list, not the paused list before it (#788)
        if (JSON.stringify(request).includes('UPLOADED')) trigger = await claimDocument(table.client, 'document-1', () => NOW);
        return answer;
      },
    };

    const summary = await sweep(table, reader, async () => ACCEPTED, client);

    assert.equal(trigger, 'claimed');
    assert.deepEqual('found' in summary && [summary.read, summary.skipped], [0, 1]);
    assert.deepEqual(reader.reads, []);
  });

  it('rejects one its check refuses, fails one whose check threw, and reads neither', async () => {
    const table = tableOf([upload({ id: 'refused' }), upload({ id: 'broken', createdAt: at(NOW - 3_600_000) })]);
    const reader = readerOn(table);
    const gate = async (documentId: string) => {
      if (documentId === 'broken') throw new TypeError('the load failed');
      return { accepted: false, reason: 'file_too_large', message: 'This file is too large.' } as const;
    };

    const summary = await sweep(table, reader, gate as never);

    assert.deepEqual('rejected' in summary && [summary.rejected, summary.failed, summary.read], [1, 1, 0]);
    assert.deepEqual(reader.reads, []);
    assert.deepEqual(table.rows, [
      upload({ id: 'refused', status: 'REJECTED', failureReason: 'This file is too large.' }),
      upload({
        id: 'broken',
        createdAt: at(NOW - 3_600_000),
        status: 'FAILED',
        failureReason: PAGE_STORE_SENTENCES.job_failed,
      }),
    ]);
  });

  it('writes nothing to an upload inside the grace, one read before, or any other status', async () => {
    const others = [
      // created a minute ago: its reading job may still come
      upload({ id: 'within-grace', createdAt: at(NOW - 60_000) }),
      // put back to UPLOADED by hand after a reading claimed it
      upload({ id: 'claimed-before', claimedAt: at(NOW - 3_600_000) }),
      upload({ id: 'read-before', pagesReadAt: at(NOW - 3_600_000) }),
      upload({ id: 'reading', status: 'PROCESSING', claimedAt: at(NOW) }),
      upload({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      upload({ id: 'rejected', status: 'REJECTED' }),
      upload({ id: 'failed', status: 'FAILED' }),
      upload({ id: 'ready', status: 'READY' }),
    ];
    const table = tableOf(others.map((other) => ({ ...other })));
    const reader = readerOn(table);

    const summary = await sweep(table, reader);

    assert.equal('found' in summary && summary.found, 0);
    assert.deepEqual(reader.reads, []);
    assert.ok(!table.sent.some((request) => request.startsWith('mutation')), table.sent.join());
    assert.deepEqual(table.rows, others);
  });

  it('lists and writes nothing with no reader set up', async () => {
    const table = tableOf([upload({})]);
    const reader = readerOn(table, false);

    assert.deepEqual(await sweep(table, reader), { skipped: 'reader_not_configured' });
    assert.deepEqual(table.sent, []);
  });
});

// #749 on Twenty's table: a sort trigger dropped, or thrown at its claim, leaves a read document UNKNOWN
// with no sentence; the unstick sweep sorts it through the sort's own claim, once.
describe('the sweep for a dropped sort trigger', () => {
  const READ = at(NOW - DROPPED_TRIGGER_GRACE_MS - 60_000);
  const unsorted = (fields: Partial<DocumentRow>) =>
    row({ pagesReadAt: READ, claimedAt: at(NOW - DROPPED_TRIGGER_GRACE_MS - 120_000), documentFamily: 'UNKNOWN',
      classifiedAt: null, ...fields });
  const quiet = { info: () => undefined };
  // the sort with no words to read: it holds the document with the unreadable-words sentence
  const sorterOn = (table: ReturnType<typeof tableOf>) => {
    const reads: string[] = [];
    const dependencies = (): ClassifyDocumentDependencies => ({
      claimDocument: async () => {
        throw new Error('the sweep claims with its own client');
      },
      readPageWords: async (documentId) => {
        reads.push(documentId);
        return undefined;
      },
      readWordsFile: async () => new Uint8Array(),
      writeResult: (documentId, fields) => writeClassification(table.client, documentId, fields),
      now: () => new Date(NOW),
      logger: quiet,
    });
    return { reads, dependencies };
  };
  const sweep = (table: ReturnType<typeof tableOf>, sorter: ReturnType<typeof sorterOn>) =>
    unstickDocuments({
      ...createTwentyUnstickDependencies(table.client, () => NOW, undefined, {}, sorter.dependencies),
      logger: quiet,
    });

  it('sorts a read document whose sort trigger was dropped, exactly once, and gives it its sentence', async () => {
    const table = tableOf([unsorted({})]);
    const sorter = sorterOn(table);

    const first = await sweep(table, sorter);
    const second = await sweep(table, sorter);

    assert.deepEqual([first.sortFound, first.sortStarted, second.sortFound], [1, 1, 0]);
    assert.deepEqual(sorter.reads, ['document-1']);
    assert.equal(table.rows[0].classifiedAt, at(NOW));
    assert.equal(table.rows[0].familyNote, FAMILY_NOTES.WORDS_UNREADABLE);
    assert.equal(table.rows[0].status, 'PROCESSING');
  });

  it('sorts no document created over a day ago, and still sorts one inside the day', async () => {
    const table = tableOf([
      unsorted({ id: 'old', createdAt: OVER_A_DAY }),
      unsorted({ id: 'recent', createdAt: INSIDE_A_DAY }),
    ]);
    const sorter = sorterOn(table);

    const first = await sweep(table, sorter);
    const second = await sweep(table, sorter);

    assert.deepEqual([first.sortFound, first.sortStarted, second.sortFound], [1, 1, 0]);
    assert.deepEqual(sorter.reads, ['recent']);
    assert.deepEqual(table.rows[0], unsorted({ id: 'old', createdAt: OVER_A_DAY }));
  });

  it('lets two sweeps at once sort it once', async () => {
    const table = tableOf([unsorted({})]);
    const sorter = sorterOn(table);

    const [first, second] = await Promise.all([sweep(table, sorter), sweep(table, sorter)]);

    assert.equal(first.sortStarted + second.sortStarted, 1);
    assert.deepEqual(sorter.reads, ['document-1']);
  });

  it('writes nothing to a document sorted, picked, held by a run, unread, waiting or inside the grace', async () => {
    const fresh = at(NOW - 60_000);
    const others = [
      unsorted({ id: 'within-grace', pagesReadAt: fresh }),
      // sorted and held with its sentence; one sorted with nothing written is #943's, below
      unsorted({ id: 'sorted', classifiedAt: at(NOW - 3_600_000), familyReason: 'UNSURE', familyNote: FAMILY_NOTES.UNSURE }),
      unsorted({ id: 'picked', documentFamily: 'T1' }),
      unsorted({ id: 'held', extractionRunId: 'extract-running', claimedAt: fresh }),
      unsorted({ id: 'reading', pagesReadAt: null, claimedAt: fresh }),
      unsorted({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      unsorted({ id: 'failed', status: 'FAILED' }),
    ];
    const table = tableOf(others.map((other) => ({ ...other })));
    const sorter = sorterOn(table);

    const summary = await sweep(table, sorter);

    assert.equal(summary.sortFound, 0);
    assert.deepEqual(sorter.reads, []);
    assert.ok(!table.sent.some((request) => request.startsWith('mutation')), table.sent.join());
    assert.deepEqual(table.rows, others);
  });
});

// #943 on Twenty's table: a sort stopped between its claim and its write leaves sorted-at set and
// nothing written, so no pass took it. The sweep writes the sort's own error sentence, once.
describe('the sweep for a sort stopped part-way', () => {
  const SORTED = at(NOW - STOPPED_SORT_AGE_MS - 60_000);
  const stopped = (fields: Partial<DocumentRow>) =>
    row({ pagesReadAt: at(NOW - STOPPED_SORT_AGE_MS - 120_000), claimedAt: at(NOW - STOPPED_SORT_AGE_MS - 180_000), documentFamily: 'UNKNOWN', classifiedAt: SORTED, ...fields });
  const HELD = { familyReason: 'FAILED', familyNote: FAMILY_NOTES.FAILED, familySource: null, familyConfidence: null, familyMixedFromPage: null, classifierLabel: null };
  // no sort may start here: every row is sorted already, or too old for the dropped-sort pass
  const sweep = (table: ReturnType<typeof tableOf>, now = NOW) =>
    unstickDocuments({
      ...createTwentyUnstickDependencies(table.client, () => now, undefined, {}, () => {
        throw new Error('no sort is started for a stopped one');
      }),
      logger: { info: () => undefined },
    });

  it('gives it the sort’s own error sentence by one update, exactly once, and leaves it waiting for a pick', async () => {
    const table = tableOf([stopped({})]);

    const first = await sweep(table);
    const second = await sweep(table);

    assert.deepEqual([first.stoppedSortFound, first.stoppedSortHeld, second.stoppedSortFound, first.errors], [1, 1, 0, []]);
    const { classifierVersion, ...written } = table.rows[0] as DocumentRow & { classifierVersion?: string };
    assert.deepEqual(written, { ...stopped({}), ...HELD });
    assert.equal(typeof classifierVersion, 'string');
    assert.equal(table.rows[0].status, 'PROCESSING');
    // the two lists before it, its own list and its one update: nothing read, no run started
    assert.deepEqual(table.sent.filter((request) => request.startsWith('mutation')), ['mutation updateExtractedDocuments']);
  });

  it('holds one whatever the upload’s age: nothing is read or paid for', async () => {
    const table = tableOf([stopped({ createdAt: OVER_A_DAY })]);

    assert.equal((await sweep(table)).stoppedSortHeld, 1);
    assert.equal(table.rows[0].familyNote, FAMILY_NOTES.FAILED);
  });

  it('lets two sweeps at once hold it once', async () => {
    const table = tableOf([stopped({})]);

    const [first, second] = await Promise.all([sweep(table), sweep(table, NOW + 1)]);

    assert.equal(first.stoppedSortHeld + second.stoppedSortHeld, 1);
    assert.equal(first.stoppedSortSkipped + second.stoppedSortSkipped, 1);
  });

  it('sorted 14 minutes ago: left alone, and held once it is past 20', async () => {
    const table = tableOf([stopped({ classifiedAt: at(NOW - 14 * 60_000) })]);

    const early = await sweep(table);
    assert.deepEqual([early.stoppedSortFound, table.rows[0].familyNote ?? null], [0, null]);

    const late = await sweep(table, NOW + 7 * 60_000);
    assert.deepEqual([late.stoppedSortHeld, table.rows[0].familyNote], [1, FAMILY_NOTES.FAILED]);
  });

  it('writes nothing to one a sort may still be on, one with a note or a reason, a person’s reset, a pick, a run’s, or one not read', async () => {
    const others = [
      stopped({ id: 'sorting', classifiedAt: at(NOW - 299_000) }),
      stopped({ id: 'at-the-age', classifiedAt: at(NOW - STOPPED_SORT_AGE_MS) }),
      // CR-2 on #945: the sort may run 900 s, so one sorted 14 minutes ago may still be live
      stopped({ id: 'fourteen-minutes', classifiedAt: at(NOW - 14 * 60_000) }),
      stopped({ id: 'noted', familyNote: FAMILY_NOTES.UNSURE, familyReason: 'UNSURE' }),
      stopped({ id: 'reason-only', familyReason: 'UNSURE' }),
      stopped({ id: 'note-only', familyNote: FAMILY_NOTES.UNSURE }),
      stopped({ id: 'person-reset', familySource: 'PERSON' }),
      stopped({ id: 'picked', documentFamily: 'T1' }),
      stopped({ id: 'run', extractionRunId: 'extract-running', claimedAt: at(NOW - 60_000) }),
      stopped({ id: 'unread', pagesReadAt: null, claimedAt: at(NOW - 60_000) }),
      stopped({ id: 'never-sorted', classifiedAt: null, createdAt: OVER_A_DAY }),
      stopped({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      stopped({ id: 'failed', status: 'FAILED' }),
      stopped({ id: 'ready', status: 'READY' }),
    ];
    const table = tableOf(others.map((other) => ({ ...other })));

    const summary = await sweep(table);

    assert.deepEqual([summary.stoppedSortFound, summary.errors], [0, []]);
    assert.ok(!table.sent.some((request) => request.startsWith('mutation')), table.sent.join());
    assert.deepEqual(table.rows, others);
  });

  it('leaves one picked between the list and the update, and counts it skipped', async () => {
    const table = tableOf([stopped({})]);
    const [id] = await listStoppedSorts(table.client, 5, () => NOW);
    table.rows[0].documentFamily = 'T1';

    assert.equal(await holdStoppedSort(table.client, id, () => NOW), false);
    assert.equal(table.rows[0].familyNote, undefined);
  });

  it('asks for exactly this: processing, read, sorted over twenty minutes ago, nothing written, no person, no run', () => {
    assert.deepEqual(stoppedSortFilter(() => NOW), [
      { status: { eq: 'PROCESSING' } },
      { pagesReadAt: { is: 'NOT_NULL' } },
      { classifiedAt: { lt: at(NOW - 1_200_000) } },
      { or: [{ documentFamily: { in: ['UNKNOWN'] } }, { documentFamily: { is: 'NULL' } }] },
      { familyReason: { is: 'NULL' } },
      { familySource: { is: 'NULL' } },
      { or: [{ familyNote: { is: 'NULL' } }, { familyNote: { eq: '' } }] },
      { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] },
    ]);
  });
});

// #749 (d): every pass that starts or ends a document takes its own set. Over every mix of the fields
// the passes filter on, no document is listed by two of them.
describe('the sweep passes take sets that never meet', () => {
  it('looks back one day for paid work, the one bound every paid pass shares', () => {
    assert.equal(PAID_SWEEP_MAX_AGE_MS, 24 * 60 * 60_000);
  });


  it('lists each document in one pass at most', async () => {
    const times = [null, at(NOW - 3_600_000), at(NOW - 60_000)];
    const rows: DocumentRow[] = [];
    for (const status of ['UPLOADED', 'PROCESSING', 'WAITING_FOR_BUDGET', 'READY', 'FAILED', 'REJECTED'])
      for (const pagesReadAt of times)
        for (const claimedAt of times)
          for (const extractionRunId of [null, '', 'extract-running'])
            for (const documentFamily of [null, 'UNKNOWN', 'T1', NO_SCHEMA_FAMILIES[0]])
              for (const classifiedAt of [null, at(NOW - 3_600_000)])
                for (const createdAt of [at(NOW - 3_600_000), at(NOW - 60_000), OVER_A_DAY])
                  for (const readingPausedAt of [null, at(NOW - 3_600_000)]) {
                    const fields = { status, pagesReadAt, claimedAt, extractionRunId, classifiedAt, createdAt, readingPausedAt };
                    rows.push({ id: `row-${rows.length}`, documentFamily: documentFamily as string, ...fields });
                  }
    const { client } = tableOf(rows);
    const now = () => NOW;
    const every = rows.length;
    const passes: Record<string, string[]> = {
      staleReads: await listStaleDocuments(client, every, now),
      pausedReads: await listPausedReads(client, every, now),
      staleValues: await listStaleExtractions(client, every, now),
      noSchema: await listNoSchemaDocuments(client, every),
      droppedValues: await listDroppedValues(client, every, now),
      droppedSorts: await listDroppedSorts(client, every, now),
      droppedUploads: await listDroppedUploads(client, every, now),
      budget: (await listWaitingDocuments(client, every)).map((document) => document.id),
    };

    // #756: no pass that starts paid work lists a document created over a day ago
    const old = new Set(rows.filter((row) => row.createdAt === OVER_A_DAY).map((row) => row.id));
    for (const pass of ['droppedValues', 'droppedSorts', 'droppedUploads'])
      assert.deepEqual(passes[pass].filter((id) => old.has(id)), [], pass);

    const seen = new Map<string, string>();
    for (const [pass, ids] of Object.entries(passes)) {
      assert.ok(ids.length > 0, `${pass} lists something here`);
      for (const id of ids) {
        assert.equal(seen.get(id), undefined, `${id} is in ${seen.get(id)} and ${pass}`);
        seen.set(id, pass);
      }
    }
  });
});

// #788 on Twenty's table: a run that stops with pages left writes readingPausedAt, and holds nothing.
describe('a paused reading (#788)', () => {
  const quiet = { info: () => undefined };
  const PAUSED = at(NOW - 5_000);
  const paused = (fields: Partial<DocumentRow>) => row({ claimedAt: at(NOW - 200_000), readingPausedAt: PAUSED, ...fields });
  const stuckSweep = (table: ReturnType<typeof tableOf>, now: number) =>
    unstickDocuments({ ...createTwentyUnstickDependencies(table.client, () => now), logger: quiet });

  it('is taken by exactly one of two runs, which empties the pause and stamps the claim', async () => {
    const table = tableOf([paused({})]);

    const taken = await Promise.all([
      claimPausedRead(table.client, 'document-1', () => NOW),
      claimPausedRead(table.client, 'document-1', () => NOW),
    ]);

    assert.deepEqual(taken.sort(), [false, true]);
    assert.deepEqual(table.rows, [{ ...paused({ claimedAt: at(NOW), readingPausedAt: null }), waitingForReaderAt: null }]);
  });

  it('is never taken when not paused, already read, in another state, or another document', async () => {
    const others = [
      paused({ id: 'not-paused', readingPausedAt: null }),
      paused({ id: 'read', pagesReadAt: at(NOW - 1_000) }),
      paused({ id: 'failed', status: 'FAILED' }),
      paused({ id: 'waiting', status: 'WAITING_FOR_BUDGET' }),
      paused({ id: 'uploaded', status: 'UPLOADED' }),
      paused({ id: 'ready', status: 'READY' }),
    ];
    const table = tableOf(others.map((other) => ({ ...other })));

    for (const other of others) assert.equal(await claimPausedRead(table.client, other.id, () => NOW), false, other.id);
    assert.equal(await claimPausedRead(table.client, 'someone-else', () => NOW), false);

    assert.deepEqual(table.rows, others);
  });

  it('is never failed as stuck, however old its claim; a run stopped after taking it is', async () => {
    const longAgo = NOW - 10 * STALE_CLAIM_MS;
    const table = tableOf([paused({ claimedAt: at(longAgo), readingPausedAt: at(NOW - LOST_PAUSE_MS) })]);

    const first = await stuckSweep(table, NOW);
    assert.deepEqual([first.found, first.pausedFound], [0, 0]);
    // a create event delivered again takes no paused document either
    assert.equal(await claimDocument(table.client, 'document-1', () => NOW), 'not_claimed');
    assert.equal(table.rows[0].status, 'PROCESSING');

    assert.equal(await claimPausedRead(table.client, 'document-1', () => NOW), true);
    assert.equal((await stuckSweep(table, NOW + STALE_CLAIM_MS)).found, 0, 'the run still has its time');
    const later = await stuckSweep(table, NOW + STALE_CLAIM_MS + 1);
    assert.deepEqual([later.found, later.failed], [1, 1]);
    assert.equal(table.rows[0].failureReason, PAGE_STORE_SENTENCES.run_stopped);
  });

  it('is failed by the stuck sweep once nothing went on with it for 30 minutes, by one update', async () => {
    assert.equal(LOST_PAUSE_MS, 30 * 60_000);
    assert.ok(LOST_PAUSE_MS > 5 * PAUSED_READ_GRACE_MS, 'well past the sweep that goes on with it');
    const lost = at(NOW - LOST_PAUSE_MS - 1);
    const others = [
      paused({ id: 'in-time', readingPausedAt: at(NOW - LOST_PAUSE_MS) }),
      paused({ id: 'read', readingPausedAt: lost, pagesReadAt: at(NOW - 1_000) }),
      paused({ id: 'waiting', readingPausedAt: lost, status: 'WAITING_FOR_BUDGET' }),
      paused({ id: 'failed', readingPausedAt: lost, status: 'FAILED' }),
    ];
    const table = tableOf([paused({ readingPausedAt: lost }), ...others.map((other) => ({ ...other }))]);

    const summary = await stuckSweep(table, NOW);

    assert.deepEqual([summary.found, summary.pausedFound, summary.pausedFailed, summary.pausedSkipped], [0, 1, 1, 0]);
    assert.deepEqual(table.rows, [
      paused({ readingPausedAt: lost, status: 'FAILED', failureReason: PAGE_STORE_SENTENCES.run_stopped }),
      ...others,
    ]);
    // failed for good: no run takes it, and no sweep lists it again
    assert.equal(await claimPausedRead(table.client, 'document-1', () => NOW), false);
    assert.deepEqual(await listPausedReads(table.client, 5, () => NOW), ['in-time']);
    assert.equal((await stuckSweep(table, NOW)).pausedFound, 0);
  });

  // #643 item 1: a person can pick a family while a long reading is paused between two runs
  describe('picked as a family with no schema while paused', () => {
    const NO_SCHEMA = { status: 'FAILED', failureReason: NO_SCHEMA_SENTENCE };
    const linesOf = () => {
      const lines: string[] = [];
      return { lines, logger: { info: (line: string) => void lines.push(line) } };
    };

    for (const family of NO_SCHEMA_FAMILIES) {
      it(`is failed with the plain sentence instead of read on: ${family}`, async () => {
        const table = tableOf([paused({ documentFamily: family })]);
        const { lines, logger } = linesOf();

        assert.equal(await takePausedRead(table.client, 'document-1', () => NOW, logger), false);

        assert.deepEqual(table.rows, [paused({ documentFamily: family, ...NO_SCHEMA })]);
        assert.deepEqual(table.sent, ['mutation updateExtractedDocuments'], 'one update, and no claim after it');
        // the code only: no id and no family name
        assert.deepEqual(lines, ['{"event":"continue_reading","outcome":"no_schema_family"}']);
      });

      it(`is never taken by the claim itself, whoever calls it: ${family}`, async () => {
        const table = tableOf([paused({ documentFamily: family })]);

        assert.equal(await claimPausedRead(table.client, 'document-1', () => NOW), false);

        assert.deepEqual(table.rows, [paused({ documentFamily: family })]);
      });
    }

    it('asks the reader and OCR for nothing, and writes nothing more', async () => {
      const table = tableOf([paused({ documentFamily: NO_SCHEMA_FAMILIES[0] })]);
      const asked: string[] = [];
      const never = (name: string) => async () => {
        asked.push(name);
        throw new Error(name);
      };
      const dependencies = {
        readerConfigured: () => true,
        claimPausedRead: (documentId: string) => takePausedRead(table.client, documentId, () => NOW, quiet),
        readStoredPages: never('readStoredPages'),
        readDocument: never('readDocument'),
        readPages: never('readPages'),
        readPageText: never('readPageText'),
        uploadPage: never('uploadPage'),
        uploadPageWords: never('uploadPageWords'),
        updateDocument: never('updateDocument'),
        logger: quiet,
      } as unknown as ContinueReadingDependencies;

      assert.deepEqual(await continueReading('document-1', 'request-1', dependencies), { skipped: 'not_claimed' });

      assert.deepEqual(asked, []);
      assert.deepEqual(table.rows, [paused({ documentFamily: NO_SCHEMA_FAMILIES[0], ...NO_SCHEMA })]);
    });

    it('is what the run that goes on is wired to: the app’s own claim fails it', async (context) => {
      const info = context.mock.method(console, 'info', () => undefined);
      const table = tableOf([paused({ documentFamily: NO_SCHEMA_FAMILIES[0] })]);

      const taken = await createTwentyContinueReadingDependencies(table.client as never).claimPausedRead('document-1');

      assert.equal(taken, false);
      assert.deepEqual(table.rows, [paused({ documentFamily: NO_SCHEMA_FAMILIES[0], ...NO_SCHEMA })]);
      assert.deepEqual(info.mock.calls.map((call) => call.arguments[0]), ['{"event":"continue_reading","outcome":"no_schema_family"}']);
    });

    it('goes on as before with a family that has a schema, one not sorted yet, and none', async () => {
      for (const documentFamily of ['T1', 'NOA', 'UNKNOWN', null as unknown as string]) {
        const table = tableOf([paused({ documentFamily })]);
        const { lines, logger } = linesOf();

        assert.equal(await takePausedRead(table.client, 'document-1', () => NOW, logger), true, String(documentFamily));

        assert.deepEqual(table.rows, [{ ...paused({ documentFamily, claimedAt: at(NOW), readingPausedAt: null }), waitingForReaderAt: null }]);
        assert.deepEqual(lines, []);
      }
    });

    it('fails only a document still paused, unread and PROCESSING', async () => {
      const family = NO_SCHEMA_FAMILIES[0];
      const others = [
        paused({ id: 'not-paused', documentFamily: family, readingPausedAt: null }),
        paused({ id: 'read', documentFamily: family, pagesReadAt: at(NOW - 1_000) }),
        paused({ id: 'waiting', documentFamily: family, status: 'WAITING_FOR_BUDGET' }),
        paused({ id: 'uploaded', documentFamily: family, status: 'UPLOADED' }),
        paused({ id: 'has-schema', documentFamily: 'T1' }),
      ];
      const table = tableOf(others.map((other) => ({ ...other })));

      for (const other of others) assert.equal(await failPausedNoSchema(table.client, other.id), false, other.id);
      assert.equal(await failPausedNoSchema(table.client, 'someone-else'), false);

      assert.deepEqual(table.rows, others);
    });

    // CR-1 NOTE two on #796: with one such row in the table, a fail that named no id looked the same
    it('fails the one document it was asked about, and no other paused one of that family', async () => {
      const family = NO_SCHEMA_FAMILIES[0];
      const table = tableOf([paused({ documentFamily: family }), paused({ id: 'document-2', documentFamily: family })]);

      assert.equal(await takePausedRead(table.client, 'document-1', () => NOW, quiet), false);

      assert.deepEqual(table.rows, [
        paused({ documentFamily: family, ...NO_SCHEMA }),
        paused({ id: 'document-2', documentFamily: family }),
      ]);
      assert.equal(await failPausedNoSchema(table.client, 'someone-else'), false);
      assert.deepEqual(table.rows[1], paused({ id: 'document-2', documentFamily: family }));
    });

    // CR-1 NOTE one on #796: SQL's "not in" never matches an empty family, so the claim names it
    it('takes a paused document whose family is empty, which "not in" alone would never match', async () => {
      const empty = paused({ documentFamily: null as unknown as string });
      const notIn = { not: { documentFamily: { in: [...NO_SCHEMA_FAMILIES] } } };
      assert.equal(matches(empty, notIn), false, 'control: the table reads "not in" on an empty value as SQL does');
      assert.equal(matches(paused({ documentFamily: 'T1' }), notIn), true);
      const table = tableOf([empty, paused({ id: 'no-schema', documentFamily: NO_SCHEMA_FAMILIES[0] })]);

      assert.equal(await claimPausedRead(table.client, 'document-1', () => NOW), true);
      assert.equal(await claimPausedRead(table.client, 'no-schema', () => NOW), false);

      assert.deepEqual(table.rows[0], { ...empty, claimedAt: at(NOW), readingPausedAt: null });
    });

    it('is still listed for the sweep when its event was lost, so the sweep ends it too', async () => {
      const table = tableOf([paused({ documentFamily: NO_SCHEMA_FAMILIES[0], readingPausedAt: at(NOW - PAUSED_READ_GRACE_MS - 1) })]);

      assert.deepEqual(await listPausedReads(table.client, 5, () => NOW), ['document-1']);
      assert.equal(await takePausedRead(table.client, 'document-1', () => NOW, quiet), false);
      assert.deepEqual(await listPausedReads(table.client, 5, () => NOW), []);
    });

    it('lets one of a run and a pick’s failure act, never both', async () => {
      const table = tableOf([paused({ documentFamily: 'T1' })]);
      // the run takes it first; the pick lands after: the reading is this run's, and the pick waits for its end
      assert.equal(await takePausedRead(table.client, 'document-1', () => NOW, quiet), true);
      table.rows[0].documentFamily = NO_SCHEMA_FAMILIES[0];

      assert.equal(await failPausedNoSchema(table.client, 'document-1'), false);
      assert.equal(table.rows[0].status, 'PROCESSING');
    });
  });

  it('reads back how many runs went on, so the run limit counts across runs', async () => {
    const asked: unknown[] = [];
    const client = (readingRuns: unknown) => ({
      query: async (request: unknown) => {
        asked.push(request);
        return { extractedDocuments: { edges: [{ node: { pageCount: 6, readingRuns } }] } };
      },
    });

    assert.equal((await readStoredPages(client(7) as never, 'document-1'))?.readingRuns, 7);
    assert.equal((await readStoredPages(client(null) as never, 'document-1'))?.readingRuns, null);
    assert.equal((await readStoredPages(client('7') as never, 'document-1'))?.readingRuns, null);
    assert.match(JSON.stringify(asked[0]), /"readingRuns":true/);
  });

  it('is left to the run that took it between the stuck sweep’s list and its update', async () => {
    const table = tableOf([paused({ readingPausedAt: at(NOW - LOST_PAUSE_MS - 1) })]);
    assert.deepEqual(await listLostPauses(table.client, 5, () => NOW), ['document-1']);

    assert.equal(await claimPausedRead(table.client, 'document-1', () => NOW), true);

    assert.equal(await failLostPause(table.client, 'document-1', PAGE_STORE_SENTENCES.run_stopped, () => NOW), false);
    assert.equal(table.rows[0].status, 'PROCESSING');
  });

  it('is listed for the sweep only once its event is overdue, the longest paused first, whatever its age', async () => {
    const table = tableOf([
      paused({ id: 'just-paused', readingPausedAt: at(NOW - PAUSED_READ_GRACE_MS) }),
      paused({ id: 'overdue', readingPausedAt: at(NOW - PAUSED_READ_GRACE_MS - 1) }),
      // started in time, so it is finished: a paused document has no other way on
      paused({ id: 'old-upload', readingPausedAt: at(NOW - 3_600_000), createdAt: OVER_A_DAY }),
      paused({ id: 'read', readingPausedAt: at(NOW - 3_600_000), pagesReadAt: at(NOW - 1_000) }),
      paused({ id: 'failed', readingPausedAt: at(NOW - 3_600_000), status: 'FAILED' }),
      row({ id: 'running', claimedAt: at(NOW - 3_600_000) }),
    ]);

    assert.deepEqual(await listPausedReads(table.client, 10, () => NOW), ['old-upload', 'overdue']);
    assert.deepEqual(await listPausedReads(table.client, 1, () => NOW), ['old-upload']);
  });

  it('goes on at the pause’s own event, and not at the event of the claim that empties it', async () => {
    const started: string[] = [];
    const goOn = async (documentId: string) => {
      started.push(documentId);
      return { ocr: 'stand-in' };
    };
    const event = (readingPausedAt: string | null) =>
      ({ properties: { after: { id: 'document-1', readingPausedAt }, updatedFields: ['readingPausedAt'] } }) as never;

    assert.deepEqual(await handlePausedDocument(event(PAUSED), goOn), { ocr: 'stand-in' });
    assert.deepEqual(await handlePausedDocument(event(null), goOn), { skipped: 'not_paused' });
    assert.deepEqual(await handlePausedDocument(event(''), goOn), { skipped: 'not_paused' });

    assert.deepEqual(started, ['document-1']);
  });

  it('is gone on with by the upload sweep, and of two sweeps at once by one', async () => {
    const table = tableOf([paused({ id: 'paused', readingPausedAt: at(NOW - PAUSED_READ_GRACE_MS - 1) })]);
    const continued: string[] = [];
    const sweep = () =>
      readDroppedUploads({
        ...createTwentyReadDroppedUploadsDependencies(table.client, () => NOW, {
          read: () => ({ readerConfigured: () => true }) as never,
          // the real claim, then a stand-in for the reading
          continueRead: async (documentId) => {
            if (!(await claimPausedRead(table.client, documentId, () => NOW))) return { skipped: 'not_claimed' };
            continued.push(documentId);
            return { ocr: 'stand-in' };
          },
        }),
        logger: quiet,
      });

    const [one, other] = await Promise.all([sweep(), sweep()]);

    assert.deepEqual(continued, ['paused']);
    assert.deepEqual(['continued' in one && one.continued, 'continued' in other && other.continued].sort(), [0, 1]);
    assert.equal(table.rows[0].readingPausedAt, null);
  });
});

describe('filling an empty filer fingerprint (#816)', () => {
  const READ = at(NOW - 60_000);
  const read = (fields: Partial<DocumentRow>) => row({ status: 'NEEDS_REVIEW', pagesReadAt: READ, ...fields });

  it('fills an empty one, an empty text too, and changes nothing else on the document', async () => {
    for (const sinFingerprint of [null, '', undefined]) {
      const before = read({ sinFingerprint });
      const table = tableOf([{ ...before }, read({ id: 'document-2', sinFingerprint: null })]);

      assert.equal(await storeRefreshedFingerprint(table.client, 'document-1', 'sealed-new'), true);

      assert.deepEqual(table.rows[0], { ...before, sinFingerprint: 'sealed-new' });
      assert.equal(table.rows[1].sinFingerprint, null);
      assert.deepEqual(table.sent, ['mutation updateExtractedDocuments']);
    }
  });

  it('never replaces a fingerprint or a mark a reading put there, and never touches a document still being read', async () => {
    const kept: Partial<DocumentRow>[] = [
      { sinFingerprint: 'sealed-old' },
      { sinFingerprint: 'several' },
      { sinFingerprint: null, pagesReadAt: null },
    ];
    for (const fields of kept) {
      const before = read(fields);
      const table = tableOf([{ ...before }]);
      assert.equal(await storeRefreshedFingerprint(table.client, 'document-1', 'sealed-new'), false);
      assert.deepEqual(table.rows[0], before);
    }
  });

  // #825: a NEGATIVE: linked after the refresh read its state, the write still refuses
  it('never fills one on a document linked to a person', async () => {
    const before = read({ sinFingerprint: null, personId: 'person-1' });
    const table = tableOf([{ ...before }]);
    assert.equal(await storeRefreshedFingerprint(table.client, 'document-1', 'sealed-new'), false);
    assert.deepEqual(table.rows[0], before);
  });

  it('lets one of two runs at once fill it', async () => {
    const table = tableOf([read({ sinFingerprint: null })]);
    const filled = await Promise.all(['sealed-a', 'sealed-b'].map((sealed) => storeRefreshedFingerprint(table.client, 'document-1', sealed)));
    assert.deepEqual([...filled].sort(), [false, true]);
  });

  // the caller's own token says whether they may see the document; the application's would see all
  it('asks the caller, not the application, for the document’s state', async () => {
    const asked: string[] = [];
    const client = (who: string) =>
      ({
        query: async () => {
          asked.push(who);
          return { extractedDocuments: { edges: [] } };
        },
        mutation: async () => {
          asked.push(`${who} mutation`);
          return {};
        },
      }) as never;
    const dependencies = createTwentyRefreshDependencies(client('caller'), client('application'));

    assert.equal(await dependencies.readStateAsCaller('document-1'), undefined);
    // a document the caller cannot see is never looked up as the application
    assert.deepEqual(asked, ['caller']);
  });

  // #918: Twenty refuses any request from a signed-in person that names the fingerprint field
  const answering = (who: 'caller' | 'application', edges: unknown) => {
    const requests: unknown[] = [];
    const client = {
      query: async (request: never) => {
        requests.push(request);
        if (who === 'caller' && JSON.stringify(request).includes('sinFingerprint')) throw new Error('FORBIDDEN');
        return { extractedDocuments: { edges } };
      },
    };
    return { requests, client };
  };
  const about = (documentId: string, node: Record<string, true>) => ({ extractedDocuments: { __args: { filter: { id: { eq: documentId } }, first: 1 }, edges: { node } } });

  it('reads the state as the caller sees it, and the fingerprint as the application (#918)', async () => {
    const caller = answering('caller', [{ node: { id: 'document-1', pagesReadAt: READ, refusedPages: ['2'], personId: null } }]);
    const application = answering('application', [{ node: { id: 'document-1', sinFingerprint: null } }]);
    assert.deepEqual(await readRefreshState(caller.client, application.client, 'document-1'), { pagesReadAt: READ, sinFingerprint: null, refusedPages: ['2'], personId: null });
    assert.deepEqual(caller.requests, [about('document-1', { id: true, pagesReadAt: true, refusedPages: true, personId: true })]);
    assert.deepEqual(application.requests, [about('document-1', { id: true, sinFingerprint: true })]);

    const held = answering('application', [{ node: { id: 'document-1', sinFingerprint: 'sealed-old' } }]);
    const unread = answering('caller', [{ node: { id: 'document-1', pagesReadAt: null } }]);
    assert.deepEqual(await readRefreshState(unread.client, held.client, 'document-1'), { pagesReadAt: null, sinFingerprint: 'sealed-old', refusedPages: [], personId: null });
    // #825: the person the document is linked to, so the refresh can refuse it
    const linked = answering('caller', [{ node: { id: 'document-1', pagesReadAt: READ, personId: 'person-1' } }]);
    assert.equal((await readRefreshState(linked.client, application.client, 'document-1'))?.personId, 'person-1');
  });

  it('NEGATIVE: a document the caller cannot see, or an answer about another, is nothing and the application is not asked (#918)', async () => {
    for (const edges of [[], undefined, [{ node: { id: 'document-2', pagesReadAt: READ } }]]) {
      const application = answering('application', [{ node: { id: 'document-1', sinFingerprint: 'sealed-old' } }]);
      assert.equal(await readRefreshState(answering('caller', edges).client, application.client, 'document-1'), undefined);
      assert.deepEqual(application.requests, []);
    }
    // seen by the caller but gone for the application: nothing, never a guess that it is empty
    const seen = answering('caller', [{ node: { id: 'document-1', pagesReadAt: READ } }]);
    for (const edges of [[], [{ node: { id: 'document-2', sinFingerprint: null } }]])
      assert.equal(await readRefreshState(seen.client, answering('application', edges).client, 'document-1'), undefined);
  });

  it('NEGATIVE: a caller who cannot read the fingerprint still gets "already set" for a document that has one, with no value in the answer (#918)', async () => {
    const DOCUMENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const caller = answering('caller', [{ node: { id: DOCUMENT, pagesReadAt: READ, refusedPages: [], personId: null } }]);
    const application = answering('application', [{ node: { id: DOCUMENT, sinFingerprint: 'sealed-old' } }]);
    const dependencies = createTwentyRefreshDependencies(caller.client, application.client as never);
    const outcome = await refreshFilerFingerprint({ documentId: DOCUMENT }, { ...dependencies, logger: { info: () => undefined } });
    assert.deepEqual(outcome, { ok: false, code: 'already_set', pagesRead: 0 });
    assert.equal(JSON.stringify(outcome).includes('sealed-old'), false);
  });
});
