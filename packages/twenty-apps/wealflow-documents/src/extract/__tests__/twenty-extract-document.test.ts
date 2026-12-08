import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type ExtractDocumentDependencies } from '../extract-document.ts';
import {
  claimForExtraction,
  countDocumentFacts,
  finishRun,
  handleUpdatedDocument,
  readClaimed,
  readyToExtract,
  storeReadingSummary,
} from '../twenty-extract-document.ts';
import { NO_SCHEMA_FAMILIES } from '../no-schema-family.ts';
import { EXTRACTABLE_FAMILIES } from '../schema-pack.ts';

const clientAnswering = (answer: unknown) => {
  const requests: unknown[] = [];
  const respond = async (request: never) => {
    requests.push(request);
    return answer;
  };
  return { requests, client: { mutation: respond, query: respond } };
};

// For the tests that must start nothing: any client or run they reach for throws, so a broken check
// fails here and never reaches the real client (CR-2 N3 on #741).
const noClient = () => {
  throw new Error('this event must not reach for a client');
};
const noRun = (): ExtractDocumentDependencies => {
  throw new Error('this event must not start a values run');
};
const quiet = { info: () => undefined };

describe('claiming a document for reading its values', () => {
  it('takes only a PROCESSING document with its pages read, a family with a schema and no run yet, and stamps when (#643)', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    const now = Date.parse('2026-11-12T12:00:00.000Z');

    assert.equal(await claimForExtraction(client, 'document-1', 'extract-runone', () => now), true);

    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: {
              and: [
                { id: { eq: 'document-1' } },
                { status: { eq: 'PROCESSING' } },
                { pagesReadAt: { is: 'NOT_NULL' } },
                { documentFamily: { in: ['T1', 'NOA', 'T2', 'TAX_FORM', 'CORPORATE_FINANCIALS'] } },
                { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] },
              ],
            },
            data: { extractionRunId: 'extract-runone', claimedAt: '2026-11-12T12:00:00.000Z' },
          },
          id: true,
        },
      },
    ]);
  });

  for (const [name, answer] of [
    ['no row: another run took it', { updateExtractedDocuments: [] }],
    ['two rows', { updateExtractedDocuments: [{ id: 'document-1' }, { id: 'document-2' }] }],
    ['an answer that is not a list', { updateExtractedDocuments: { id: 'document-1' } }],
    ['no answer', null],
  ] as const) {
    it(`does not claim on ${name}`, async () => {
      assert.equal(await claimForExtraction(clientAnswering(answer).client, 'document-1', 'extract-runone'), false);
    });
  }

  it('keeps the reading summary only while the document is this run’s, and writes that one field (#818)', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [{ id: 'document-1' }] });
    await storeReadingSummary(client, 'document-1', 'extract-runone', '{"facts":3}');
    assert.equal(requests.length, 1);
    const { __args } = (requests[0] as { updateExtractedDocuments: { __args: { filter: unknown; data: unknown } } }).updateExtractedDocuments;
    assert.deepEqual(__args.data, { readingSummary: '{"facts":3}' });
    // the same filter the finish uses
    const finishing = clientAnswering({ updateExtractedDocuments: [] });
    await finishRun(finishing.client, 'document-1', 'extract-runone', { status: 'FAILED', failureReason: 'x' });
    assert.deepEqual(__args.filter, (finishing.requests[0] as { updateExtractedDocuments: { __args: { filter: unknown } } }).updateExtractedDocuments.__args.filter);
  });

  it('finishes only while the document is PROCESSING and this run’s', async () => {
    const { requests, client } = clientAnswering({ updateExtractedDocuments: [] });
    assert.equal(await finishRun(client, 'document-1', 'extract-runone', { status: 'FAILED', failureReason: 'x' }), false);
    assert.deepEqual(requests, [
      {
        updateExtractedDocuments: {
          __args: {
            filter: {
              and: [{ id: { eq: 'document-1' } }, { status: { eq: 'PROCESSING' } }, { extractionRunId: { eq: 'extract-runone' } }],
            },
            data: { status: 'FAILED', failureReason: 'x' },
          },
          id: true,
        },
      },
    ]);
  });
});

describe('reading the claimed document and its facts', () => {
  it('reads the family, the owner links and the words files of this run’s document only', async () => {
    const { requests, client } = clientAnswering({
      extractedDocuments: {
        edges: [
          {
            node: {
              documentFamily: 'T1',
              personId: 'person-1',
              companyId: '',
              pageWords: [{ label: 'page-0001-words.json', url: '/file/one' }, { label: 7, url: '/file/two' }],
              ocrFailedPages: ['3', 4],
              refusedPages: null,
            },
          },
        ],
      },
    });
    assert.deepEqual(await readClaimed(client, 'document-1', 'extract-runone'), {
      documentFamily: 'T1',
      personId: 'person-1',
      companyId: null,
      pageWords: [{ label: 'page-0001-words.json', url: '/file/one' }],
      // #936: the pages the reading left out, as the document stores them
      ocrFailedPages: ['3'],
      refusedPages: [],
      // #977: why each refused page was refused; none stored here
      refusedPageReasons: [],
    });
    const filter = (requests[0] as { extractedDocuments: { __args: { filter: unknown } } }).extractedDocuments.__args.filter;
    assert.deepEqual(filter, {
      and: [{ id: { eq: 'document-1' } }, { status: { eq: 'PROCESSING' } }, { extractionRunId: { eq: 'extract-runone' } }],
    });
    // CR-2 on #941: the two lists are asked for, or a real server sends none and the note is lost
    const asked = (requests[0] as { extractedDocuments: { edges: { node: Record<string, unknown> } } }).extractedDocuments.edges.node;
    assert.deepEqual([asked.ocrFailedPages, asked.refusedPages], [true, true]);
    assert.equal(await readClaimed(clientAnswering({ extractedDocuments: { edges: [] } }).client, 'document-1', 'run'), undefined);
  });

  it('counts the document’s facts, and stops rather than read "none" from no answer', async () => {
    assert.equal(await countDocumentFacts(clientAnswering({ extractedFacts: { edges: [{ node: { id: 'f' } }] } }).client, 'd'), 1);
    assert.equal(await countDocumentFacts(clientAnswering({ extractedFacts: { edges: [] } }).client, 'd'), 0);
    await assert.rejects(countDocumentFacts(clientAnswering(null).client, 'd'));
  });
});

describe('the update event', () => {
  const event = (after: Record<string, unknown>) =>
    ({ properties: { after: { id: 'document-1', ...after }, before: {}, updatedFields: ['pagesReadAt'] } }) as never;

  it('starts nothing for a document that is not read, not PROCESSING or of a family with no schema', async () => {
    for (const after of [
      { status: 'PROCESSING', pagesReadAt: null, documentFamily: 'T1' },
      { status: 'READY', pagesReadAt: '2026-11-11T12:00:05.000Z', documentFamily: 'T1' },
      { status: 'PROCESSING', pagesReadAt: '2026-11-11T12:00:05.000Z', documentFamily: 'UNKNOWN' },
    ]) {
      assert.equal(await handleUpdatedDocument(event(after), noClient, quiet, noRun), 'not_ready');
    }
  });
});

// #521 PR B: a held document waits PROCESSING with its pages read, so the family a person picks
// is all the existing trigger needs; nothing about the sort stands in its way.
describe('a person’s pick on a held document', () => {
  const held = {
    id: 'document-1',
    status: 'PROCESSING',
    pagesReadAt: '2026-11-11T09:30:00.000Z',
    classifiedAt: '2026-11-11T12:00:06.000Z',
    familyReason: 'UNSURE',
    familySource: 'PERSON',
    familyNote: null,
  };

  for (const family of ['T1', 'NOA', 'T2', 'TAX_FORM', 'CORPORATE_FINANCIALS']) {
    it(`starts reading values once a person picks ${family}`, () => {
      assert.equal(readyToExtract({ ...held, documentFamily: family }), true);
    });
  }

  it('starts nothing for a pick with no reader yet, or no pick', () => {
    for (const family of ['CRA_ACCOUNT_STATEMENT', 'UNKNOWN', null]) {
      assert.equal(readyToExtract({ ...held, documentFamily: family }), false, String(family));
    }
  });

  it('takes the same gate as the trigger: a held, unpicked document is not ready', async () => {
    assert.equal(
      await handleUpdatedDocument(
        { properties: { after: { ...held, documentFamily: 'UNKNOWN' }, before: held, updatedFields: ['documentFamily'] } } as never,
        noClient,
        quiet,
        noRun,
      ),
      'not_ready',
    );
  });
});

// #643 item 1: a person picks a family with no schema on a read document. It is failed with a
// sentence that says it is kept, so it never waits "reading" for good. The code goes to the log only.
describe('a pick of a family with no schema', () => {
  // a literal, not the constant: the red-first control swaps in the trigger before #643 item 1
  const SENTENCE = 'We can’t read this kind of document yet. It’s saved. Check its values by hand.';
  const read = {
    id: 'document-1',
    status: 'PROCESSING',
    pagesReadAt: '2026-11-11T09:30:00.000Z',
  };
  const handle = async (after: Record<string, unknown>, answer: unknown = { updateExtractedDocuments: [{ id: 'document-1' }] }) => {
    const { requests, client } = clientAnswering(answer);
    let made = 0;
    const lines: string[] = [];
    const outcome = await handleUpdatedDocument(
      { properties: { after, before: read, updatedFields: ['documentFamily'] } } as never,
      () => {
        made += 1;
        return client;
      },
      { info: (line) => lines.push(line) },
      noRun,
    );
    return { outcome, requests, made, lines };
  };

  it('names exactly the families a person can pick that have no schema', () => {
    assert.deepEqual([...NO_SCHEMA_FAMILIES], ['CRA_ACCOUNT_STATEMENT']);
    assert.ok(NO_SCHEMA_FAMILIES.every((family) => !EXTRACTABLE_FAMILIES.includes(family)));
  });

  for (const family of ['CRA_ACCOUNT_STATEMENT']) {
    it(`fails a read ${family} by one guarded update, with the kept-but-unread sentence`, async () => {
      const { outcome, requests, lines } = await handle({ ...read, documentFamily: family });

      assert.equal(outcome, 'no_schema_family');
      assert.deepEqual(requests, [
        {
          updateExtractedDocuments: {
            __args: {
              filter: {
                and: [
                  { id: { eq: 'document-1' } },
                  { status: { eq: 'PROCESSING' } },
                  { pagesReadAt: { is: 'NOT_NULL' } },
                  { documentFamily: { in: ['CRA_ACCOUNT_STATEMENT'] } },
                  { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] },
                ],
              },
              data: { status: 'FAILED', failureReason: SENTENCE },
            },
            id: true,
          },
        },
      ]);
      // the code only: no id and no family name in the log
      assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ event: 'extract_document', outcome: 'no_schema_family', finished: true }]);
      assert.ok(!lines.join('').includes('document-1') && !lines.join('').includes(family));
    });
  }

  it('logs that it did not finish when a pick since moved the document out of the filter', async () => {
    const { outcome, lines } = await handle({ ...read, documentFamily: 'CRA_ACCOUNT_STATEMENT' }, { updateExtractedDocuments: [] });
    assert.equal(outcome, 'no_schema_family');
    assert.equal(JSON.parse(lines[0]).finished, false);
  });

  it('writes nothing for a document not read, not PROCESSING, held, unpicked or of a family with a schema not ready', async () => {
    for (const after of [
      { ...read, pagesReadAt: null, documentFamily: 'CRA_ACCOUNT_STATEMENT' },
      { ...read, pagesReadAt: '', documentFamily: 'CRA_ACCOUNT_STATEMENT' },
      { ...read, status: 'READY', documentFamily: 'CRA_ACCOUNT_STATEMENT' },
      { ...read, status: 'FAILED', documentFamily: 'CRA_ACCOUNT_STATEMENT' },
      { ...read, documentFamily: 'UNKNOWN' },
      { ...read, documentFamily: null },
      { ...read, pagesReadAt: null, documentFamily: 'T1' },
    ]) {
      const { outcome, made, lines } = await handle(after);
      assert.equal(outcome, 'not_ready', JSON.stringify(after));
      assert.equal(made, 0);
      assert.deepEqual(lines, []);
    }
  });
});

// #742: a person corrects a no-schema pick to a family with a schema. The document failed with the
// no-schema sentence starts its values run again, once: the reopen is the run's claim.
describe('correcting a pick on a document failed for having no schema', () => {
  // literals, not the constants: the red-first control swaps in the trigger before #742
  const SENTENCE = 'We can’t read this kind of document yet. It’s saved. Check its values by hand.';
  const failed = {
    id: 'document-1',
    status: 'FAILED',
    failureReason: SENTENCE,
    pagesReadAt: '2026-11-11T09:30:00.000Z',
  };
  // the run's own steps, faked: it reads the claimed document, finds its family changed and lets go
  const fakeRun = () => {
    const steps: string[] = [];
    const dependencies = {
      claimDocument: async () => {
        throw new Error('the reopen is the claim: the run must not claim again');
      },
      readClaimedDocument: async (documentId: string, runId: string) => {
        steps.push(`read ${documentId} ${runId}`);
        return undefined;
      },
      releaseClaim: async (documentId: string, runId: string) => {
        steps.push(`release ${documentId} ${runId}`);
      },
      callModel: async () => {
        throw new Error('no model call in this test');
      },
      logger: { info: (line: string) => steps.push(`log ${JSON.parse(line).outcome}`) },
    } as unknown as ExtractDocumentDependencies;
    return { steps, dependencies };
  };
  const handle = async (
    after: Record<string, unknown>,
    answer: unknown = { updateExtractedDocuments: [{ id: 'document-1' }] },
  ) => {
    const { requests, client } = clientAnswering(answer);
    const run = fakeRun();
    let runs = 0;
    const lines: string[] = [];
    const startedAt = Date.now();
    const outcome = await handleUpdatedDocument(
      { properties: { after, before: { ...failed, documentFamily: 'CRA_ACCOUNT_STATEMENT' }, updatedFields: ['documentFamily'] } } as never,
      () => client,
      { info: (line) => lines.push(line) },
      () => {
        runs += 1;
        return run.dependencies;
      },
      () => 'extract-repick',
    );
    return { outcome, requests, runs, steps: run.steps, lines, startedAt, endedAt: Date.now() };
  };

  for (const family of ['T1', 'NOA', 'T2', 'TAX_FORM', 'CORPORATE_FINANCIALS']) {
    it(`starts the values run again, once, when a person picks ${family}`, async () => {
      const { outcome, requests, runs, steps, lines, startedAt, endedAt } = await handle({ ...failed, documentFamily: family });

      assert.equal(requests.length, 1);
      const { filter, data } = (requests[0] as { updateExtractedDocuments: { __args: { filter: unknown; data: Record<string, unknown> } } })
        .updateExtractedDocuments.__args;
      assert.deepEqual(filter, {
        and: [
          { id: { eq: 'document-1' } },
          { status: { eq: 'FAILED' } },
          { failureReason: { eq: SENTENCE } },
          { pagesReadAt: { is: 'NOT_NULL' } },
          { documentFamily: { in: ['T1', 'NOA', 'T2', 'TAX_FORM', 'CORPORATE_FINANCIALS'] } },
          { or: [{ extractionRunId: { is: 'NULL' } }, { extractionRunId: { eq: '' } }] },
        ],
      });
      const { claimedAt, ...rest } = data;
      assert.deepEqual(rest, { status: 'PROCESSING', failureReason: null, extractionRunId: 'extract-repick' });
      const stamped = Date.parse(String(claimedAt));
      assert.ok(stamped >= startedAt && stamped <= endedAt, String(claimedAt));

      // the run is a first pick's, on the run id the reopen claimed for
      assert.equal(runs, 1);
      assert.deepEqual(steps, ['read document-1 extract-repick', 'release document-1 extract-repick', 'log released']);
      assert.equal(outcome, 'released');
      // the code only: no id and no family name in the log
      assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ event: 'extract_document', outcome: 'no_schema_repick', restarted: true }]);
      assert.ok(!lines.join('').includes('document-1') && !lines.join('').includes(family));
    });
  }

  it('starts no run when the reopen matches nothing: another delivery won, another failure, or a run holds it', async () => {
    const { outcome, requests, runs, lines } = await handle({ ...failed, documentFamily: 'T1' }, { updateExtractedDocuments: [] });

    assert.equal(outcome, 'no_schema_repick');
    assert.equal(requests.length, 1);
    assert.equal(runs, 0);
    assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ event: 'extract_document', outcome: 'no_schema_repick', restarted: false }]);
  });

  it('writes nothing for a FAILED document not read, or picked a family with no schema, Unknown or none', async () => {
    for (const after of [
      { ...failed, pagesReadAt: null, documentFamily: 'T1' },
      { ...failed, pagesReadAt: '', documentFamily: 'T1' },
      { ...failed, documentFamily: 'CRA_ACCOUNT_STATEMENT' },
      { ...failed, documentFamily: 'UNKNOWN' },
      { ...failed, documentFamily: null },
      { ...failed, status: 'REJECTED', documentFamily: 'T1' },
    ]) {
      assert.equal(await handleUpdatedDocument({ properties: { after, before: failed, updatedFields: ['documentFamily'] } } as never, noClient, quiet, noRun), 'not_ready', JSON.stringify(after));
    }
  });
});
