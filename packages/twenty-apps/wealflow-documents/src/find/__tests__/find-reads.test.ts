import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { clientFileId } from '../../client-files/client-file-id.ts';
import { MAX_PAGES, PAGE_SIZE } from '../../clients/read-all.ts';
// import { type FindQuery, readCopies, readPending } from '../find-reads.ts';
import { type FindQuery, readCopies, readPending, withOpenRows } from '../find-reads.ts';
import { DOCUMENT, factPages, foldingReturn, paneOpenRows, QUIET, quietReturn } from '../../review/__tests__/open-rows-fixture.ts';

type Fact = { extractedDocumentId: string; extractionState: null };
type FactsArgs = { first: number; after?: string; filter: { and: [unknown, { extractedDocumentId: { in?: string[]; is?: string } }, unknown] } };

// A made-up workspace that answers the way the server does: by the filter, one page at a time.
const workspace = (facts: Fact[]) => {
  const asked: FactsArgs[] = [];
  const query: FindQuery = async (request) => {
    const args = (request as { extractedFacts: { __args: FactsArgs } }).extractedFacts.__args;
    asked.push(args);
    const wanted = args.filter.and[1].extractedDocumentId.in;
    const matching = wanted === undefined ? facts : facts.filter((fact) => wanted.includes(fact.extractedDocumentId));
    const start = args.after === undefined ? 0 : Number(args.after);
    const end = start + args.first;
    return { extractedFacts: { edges: matching.slice(start, end).map((node) => ({ node })), pageInfo: { hasNextPage: end < matching.length, endCursor: String(end) } } };
  };
  return { query, asked };
};

const factsFor = (documentIds: string[], each: number): Fact[] => documentIds.flatMap((id) => Array.from({ length: each }, () => ({ extractedDocumentId: id, extractionState: null })));
const listed = Array.from({ length: 450 }, (_, at) => `listed-${at}`);
const unlisted = Array.from({ length: 2500 }, (_, at) => `unlisted-${at}`);

describe('Find reads the waiting values of the listed documents only (#1086 B1)', () => {
  it('a workspace busy with other documents’ values still counts every listed document, complete', async () => {
    const { query, asked } = workspace([...factsFor(unlisted, 1), ...factsFor(listed, 2)]);
    const pending = await readPending(query, listed);
    assert.equal(pending.complete, true);
    assert.equal(pending.nodes.length, listed.length * 2);
    assert.deepEqual(new Set(pending.nodes.map((node) => node.extractedDocumentId)), new Set(listed));
    for (const args of asked) {
      const ids = args.filter.and[1].extractedDocumentId.in ?? [];
      assert.ok(ids.length > 0 && ids.length <= PAGE_SIZE);
      assert.ok(ids.every((id) => listed.includes(id)));
    }
  });

  it('says capped, never complete, when the listed documents alone hold more values than it reads', async () => {
    const crowded = listed.slice(0, 3);
    const { query } = workspace(factsFor(crowded, MAX_PAGES * PAGE_SIZE));
    const pending = await readPending(query, crowded);
    assert.equal(pending.complete, false);
  });

  it('no listed documents asks nothing and is complete', async () => {
    const { query, asked } = workspace(factsFor(unlisted, 1));
    assert.deepEqual(await readPending(query, []), { nodes: [], complete: true });
    assert.equal(asked.length, 0);
  });

  it('a failed read fails the counts read, for the page to show it on its own', async () => {
    await assert.rejects(readPending(async () => Promise.reject(new Error('made-up failure')), listed));
  });

  it('asks for undecided values that are not blank lines, and never for a SIN', () => {
    const source = readFileSync(new URL('../find-reads.ts', import.meta.url), 'utf8');
    assert.match(source, /filter: \{ and: \[\{ status: \{ eq: 'PENDING' \} \}, \{ extractedDocumentId: \{ in: batch \} \}, NOT_A_BLANK_LINE\] \}/);
    assert.doesNotMatch(source, /\bsin\b|sinFingerprint/i);
  });

  // #1230: the reason tells a blank that asks a check from a plain one, and the page passes it on
  it('asks for each value’s reason, and the page counts with it', () => {
    assert.match(readFileSync(new URL('../find-reads.ts', import.meta.url), 'utf8'), /edges: \{ node: \{ extractedDocumentId: true, extractionState: true, holdReason: true \} \}/);
    const page = readFileSync(new URL('../../components/find-view.front-component.tsx', import.meta.url), 'utf8');
    assert.match(page, /\{ documentId: node\.extractedDocumentId \?\? null, extractionState: node\.extractionState \?\? null, holdReason: node\.holdReason \?\? null \}/);
  });
});

describe('Find reads each listed document’s copy by the copy’s worked-out id', () => {
  it('asks in batches for exactly the listed documents’ copy ids', async () => {
    const asked: string[][] = [];
    const query: FindQuery = async (request) => {
      const wanted = (request as { attachments: { __args: { filter: { id: { in: string[] } } } } }).attachments.__args.filter.id.in;
      asked.push(wanted);
      return { attachments: { edges: wanted.slice(0, 1).map((id) => ({ node: { id, categoryId: 'category-a' } })) } };
    };
    const copies = await readCopies(query, listed);
    assert.deepEqual(asked.flat(), listed.map(clientFileId));
    assert.ok(asked.every((batch) => batch.length <= PAGE_SIZE));
    assert.equal(copies.length, asked.length);
  });
});

// #1259 review: what Find shows beside a waiting document is the rows Check answers shows open for it.
describe('Find counts a waiting document’s open rows (#1257)', () => {
  const facts = [...foldingReturn(), ...quietReturn()];
  const values: FindQuery = async (request) => {
    const { extractedFacts, extractedFactsGroupBy } = request as { extractedFacts?: { __args: Record<string, unknown>; edges: { node: object } }; extractedFactsGroupBy?: object };
    if (extractedFactsGroupBy) return { extractedFactsGroupBy: [{ groupByDimensionValues: [DOCUMENT], totalCount: 16 }] };
    return { extractedFacts: factPages(facts, 200, { ...extractedFacts?.__args, fields: extractedFacts?.edges.node }) };
  };
  const pending = { nodes: [{ extractedDocumentId: DOCUMENT }, { extractedDocumentId: DOCUMENT }, { extractedDocumentId: null }, { extractedDocumentId: '' }], complete: true };

  it('reads only the waiting documents and counts the pane’s rows for each', async () => {
    const asked: string[][] = [];
    const watching: FindQuery = async (request) => {
      const filter = JSON.stringify((request as { extractedFacts?: { __args: object } }).extractedFacts?.__args ?? {});
      asked.push([DOCUMENT, QUIET].filter((id) => filter.includes(id)));
      return values(request);
    };
    const read = await withOpenRows(watching, pending);
    assert.deepEqual(read, { ...pending, complete: true, openRows: { [DOCUMENT]: paneOpenRows(facts, DOCUMENT) } });
    assert.equal(read?.openRows[DOCUMENT], 7);
    assert.ok(asked.every((ids) => !ids.includes(QUIET)));
  });

  it('no waiting read stays none; a failed or cut rows read leaves the waiting counts, flagged not complete', async () => {
    assert.equal(await withOpenRows(values, null), null);
    const failing: FindQuery = async (request) => {
      if ('extractedFacts' in (request as object)) throw new Error('the server did not answer');
      return values(request);
    };
    assert.deepEqual(await withOpenRows(failing, pending), { ...pending, complete: false, openRows: {} });
    // a waiting read already capped stays capped
    assert.equal((await withOpenRows(values, { ...pending, complete: false }))?.complete, false);
  });
});
