import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { NOT_A_BLANK_LINE } from '../../clients/clients-model.ts';
import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { isSinFact } from '../facts-pane-model.ts';
// import { openRowCount, paneRows } from '../line-rows.ts';
import { paneRows } from '../line-rows.ts';
// import { openRowsByDocument, readOpenRowCounts, ROW_FACTS, rowFactOf, type OpenRowsQuery } from '../open-rows.ts';
import { cachedOpenRowCounts, openRowCount, openRowsByDocument, PANE_MAX_PAGES, PANE_ORDER, PANE_PAGE_SIZE, readOpenRowCounts, ROW_FACTS, rowFactOf, withServerCounts, type OpenRowsCache, type OpenRowsQuery } from '../open-rows.ts';
import { DOCUMENT, factPages, foldingReturn, matches, OTHER, paneOpenRows, paneOrder, QUIET, quietReturn, RRSP, stored, type StoredFact, TOTAL } from './open-rows-fixture.ts';

const MOVING = 't1.line_21900_moving_expenses';

type Grouping = { __args: { filter: Record<string, unknown>; limit: number } };

const factServer = (facts: readonly StoredFact[], pageSize = 200) => {
  const asked: Record<string, unknown>[] = [];
  const grouped: Grouping['__args'][] = [];
  const query: OpenRowsQuery = async (request) => {
    // const { extractedFacts } = request as { extractedFacts?: { __args: Record<string, unknown>; edges: { node: object } } };
    const { extractedFacts, extractedFactsGroupBy } = request as { extractedFacts?: { __args: Record<string, unknown>; edges: { node: object } }; extractedFactsGroupBy?: Grouping };
    // #1259 review: how many values each document has stored, as the server groups them
    if (extractedFactsGroupBy) {
      grouped.push(extractedFactsGroupBy.__args);
      const totals = new Map<string, number>();
      for (const fact of facts) if (fact.extractedDocumentId !== null && matches(fact, extractedFactsGroupBy.__args.filter)) totals.set(fact.extractedDocumentId, (totals.get(fact.extractedDocumentId) ?? 0) + 1);
      return { extractedFactsGroupBy: [...totals].slice(0, extractedFactsGroupBy.__args.limit).map(([id, totalCount]) => ({ groupByDimensionValues: [id], totalCount })) };
    }
    if (!extractedFacts) throw new Error('asked for something else');
    if (asked.length >= 50) throw new Error('kept asking');
    asked.push(extractedFacts.__args);
    return { extractedFacts: factPages(facts, pageSize, { ...extractedFacts.__args, fields: extractedFacts.edges.node }) };
  };
  return { query, asked, grouped };
};

describe('the rows to check beside a document are the rows Check answers shows open (#1257)', () => {
  // #1259 review: 8 values open, 7 table rows: the RRSP line's two years are one row
  it('a return whose values fold: 12 values wait, the pane shows 7 rows, and 7 is counted', () => {
    const facts = foldingReturn();
    const raw = facts.filter((fact) => fact.status === 'PENDING' && matches(fact, NOT_A_BLANK_LINE)).length;
    assert.equal(raw, 12);
    // assert.equal(paneOpenRows(facts, DOCUMENT), 8);
    // assert.equal(openRowCount(facts.map(rowFactOf)), 8);
    assert.equal(paneOpenRows(facts, DOCUMENT), 7);
    assert.equal(openRowCount(paneOrder(facts).map(rowFactOf)), 7);
    // the SIN is one of them: it is listed, masked, and waits for its own Approve
    assert.ok(paneRows(facts.map(rowFactOf)).listed.some((fact) => isSinFact(fact.fieldName) && fact.status === 'PENDING'));
  });

  it('the server read leaves out only values the pane never shows, so the count is the same from it', async () => {
    const facts = [...foldingReturn(), ...quietReturn()];
    const read = facts.filter((fact) => matches(fact, ROW_FACTS));
    // only the plain blanks still to decide are left out
    assert.deepEqual(
      facts.filter((fact) => !read.includes(fact)).map((fact) => [fact.extractionState, fact.status, fact.holdReason]),
      [['blank', 'PENDING', BLANK_LINE_SENTENCE], ['blank', 'PENDING', BLANK_LINE_SENTENCE], ['blank', 'PENDING', BLANK_LINE_SENTENCE]],
    );
    const { query } = factServer(facts, 3);
    const { counts, complete } = await readOpenRowCounts(query, [DOCUMENT, QUIET]);
    assert.equal(complete, true);
    assert.deepEqual(counts, { [DOCUMENT]: paneOpenRows(facts, DOCUMENT), [QUIET]: 0 });
    // assert.deepEqual(counts, { [DOCUMENT]: 8, [QUIET]: 0 });
    assert.deepEqual(counts, { [DOCUMENT]: 7, [QUIET]: 0 });
  });

  it('a blank read with a value, or a value stored as an empty text, is read and counted as the pane does', async () => {
    const facts = [
      stored(TOTAL, { extractionState: 'blank', extractedValue: '75.00', holdReason: BLANK_LINE_SENTENCE }),
      stored(OTHER, { extractionState: 'blank', extractedValue: null, holdReason: null }),
      stored(RRSP, { extractionState: '', extractedValue: '', holdReason: '', valueYearBasis: '' }),
      // no status stored: the pane takes it as still to decide
      stored(`${RRSP}.on_summary`, { status: null as unknown as string, valueYear: 2024 }),
      // a line confirmed blank by the advisor: each undecided copy is a row of its own, so the
      // decided blank must be read although it says only that the line is blank
      stored(MOVING, { status: 'APPROVED', extractionState: 'blank', extractedValue: '', holdReason: BLANK_LINE_SENTENCE }),
      stored(`${MOVING}.on_summary`, { pageNumber: 1 }),
      stored(`${MOVING}.on_worksheet`, { pageNumber: 7 }),
    ];
    const { query } = factServer(facts);
    const { counts } = await readOpenRowCounts(query, [DOCUMENT]);
    assert.deepEqual(counts, { [DOCUMENT]: paneOpenRows(facts, DOCUMENT) });
    assert.deepEqual(counts, { [DOCUMENT]: 5 });
  });

  it('reads 100 documents at a time, page by page, and says when a page does not move on', async () => {
    const many = Array.from({ length: 150 }, (_, index) => `0a0b0c0d-0e0f-4a1b-8c2d-${(0xd0c000 + index).toString(16).padStart(12, '0')}`);
    const facts = many.map((id) => stored(TOTAL, { extractedDocumentId: id }));
    const { query, asked, grouped } = factServer(facts, 40);
    const { counts, complete } = await readOpenRowCounts(query, many);
    assert.equal(complete, true);
    assert.ok(many.every((id) => counts[id] === 1));
    // 100 documents in 3 pages, then 50 in 2
    assert.equal(asked.length, 5);
    // and one count of stored values for each 100
    assert.deepEqual(grouped.map((args) => args.limit), [100, 50]);
    const stuck: OpenRowsQuery = async () => ({ extractedFacts: { edges: [{ node: facts[0] }], pageInfo: { hasNextPage: true, endCursor: 'same' } } });
    assert.equal((await readOpenRowCounts(stuck, [many[0]])).complete, false);
    assert.deepEqual(await readOpenRowCounts(stuck, []), { counts: {}, complete: true });
  });

  it('counts each document on its own, every asked document named, 0 included', () => {
    const facts = [...foldingReturn(), ...quietReturn()].map(rowFactOf);
    // assert.deepEqual(openRowsByDocument([DOCUMENT, QUIET, 'none'], facts), { [DOCUMENT]: 8, [QUIET]: 0, none: 0 });
    assert.deepEqual(openRowsByDocument([DOCUMENT, QUIET, 'none'], facts), { [DOCUMENT]: 7, [QUIET]: 0, none: 0 });
  });

  // The pane reads its values in its own component (toPaneFact); the count reads them the same way.
  it('control: the count reads a value as the pane does', () => {
    const pane = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
    const count = readFileSync(new URL('../open-rows.ts', import.meta.url), 'utf8');
    for (const helper of [/const textOrNull = \(value: unknown\)[^=]*=> \(typeof value === 'string' && value !== '' \? value : null\);/, /const numberOrNull = \(value: unknown\)[^=]*=> \(typeof value === 'number' && Number\.isFinite\(value\) \? value : null\);/]) {
      assert.match(pane, helper);
      assert.match(count, helper);
    }
    // and in the same order, 200 a page, at most 5 pages (#1259 review)
    assert.ok(pane.includes(`orderBy: ${JSON.stringify(PANE_ORDER).replace(/"(\w+)":/g, '$1: ').replace(/"/g, "'").replace(/,/g, ', ').replace(/\{/g, '{ ').replace(/\}/g, ' }')},`));
    assert.match(pane, new RegExp(`const FACTS_PAGE_SIZE = ${PANE_PAGE_SIZE};`));
    assert.match(pane, new RegExp(`const MAX_FACT_PAGES = ${PANE_MAX_PAGES};`));
    for (const field of [
      "fieldName: textOrNull(node.fieldName) ?? ''",
      "status: textOrNull(node.status) ?? 'PENDING'",
      ...['extractionState', 'extractedValue', 'editedValue', 'holdReason', 'valueYearBasis'].map((name) => `${name}: textOrNull(node.${name})`),
      ...['pageNumber', 'valueYear'].map((name) => `${name}: numberOrNull(node.${name})`),
    ]) {
      assert.ok(pane.includes(field), field);
      assert.ok(count.includes(field), field);
    }
  });
});

// #1259 review: the count is the table the pane draws, read in the pane's order, within its 1,000
// values, and a failed read never takes a number away from a list. Made-up values only.
describe('the count follows the pane’s table, order and cap (#1259 review)', () => {
  it('a line read for two years is one table row, so one row to check', async () => {
    const facts = [stored(RRSP, { valueYear: 2024, extractedValue: '500.00' }), stored(RRSP, { valueYear: 2025, extractedValue: '600.00' })];
    assert.equal(paneRows(facts.map(rowFactOf)).listed.filter((fact) => fact.status === 'PENDING').length, 2);
    assert.equal(paneOpenRows(facts, DOCUMENT), 1);
    assert.deepEqual((await readOpenRowCounts(factServer(facts).query, [DOCUMENT])).counts, { [DOCUMENT]: 1 });
  });

  it('values are folded in the pane’s order (page, stored time, id), not by id', async () => {
    const line = 't2.schedule_100_line_1000_cash';
    // one line and year answered twice: A decided on page 5, B to decide on page 3, A's id first;
    // and a copy to decide on page 1
    const facts = [
      stored(line, { status: 'APPROVED', pageNumber: 5, extractedValue: '10.00' }),
      stored(line, { pageNumber: 3, extractedValue: '12.00' }),
      stored(`${line}.on_summary`, { pageNumber: 1, extractedValue: '12.00' }),
    ];
    // control: by id, A owns the line and the copy is left behind: 2
    assert.equal(openRowCount(facts.map(rowFactOf)), 2);
    assert.equal(paneOpenRows(facts, DOCUMENT), 1);
    assert.deepEqual((await readOpenRowCounts(factServer(facts).query, [DOCUMENT])).counts, { [DOCUMENT]: 1 });
    // a later stored value on the same page comes after
    const sameDay = [
      stored(line, { status: 'APPROVED', pageNumber: 3, extractedValue: '10.00', createdAt: '2026-11-24T13:00:00.000Z' }),
      stored(line, { pageNumber: 3, extractedValue: '12.00', createdAt: '2026-11-24T11:00:00.000Z' }),
      stored(`${line}.on_summary`, { pageNumber: 1, extractedValue: '12.00' }),
    ];
    assert.equal(openRowCount(sameDay.map(rowFactOf)), 2);
    assert.deepEqual((await readOpenRowCounts(factServer(sameDay).query, [DOCUMENT])).counts, { [DOCUMENT]: paneOpenRows(sameDay, DOCUMENT) });
    assert.equal(paneOpenRows(sameDay, DOCUMENT), 1);
  });

  it('a cursor that comes round again ends the read, counted as not complete', async () => {
    let asks = 0;
    const cursors = ['A', 'B', 'A', 'B', 'A'];
    const cycling: OpenRowsQuery = async (request) => {
      if ('extractedFactsGroupBy' in (request as object)) return { extractedFactsGroupBy: [] };
      if (asks >= 10) throw new Error('kept asking');
      const endCursor = cursors[asks++];
      return { extractedFacts: { edges: [{ node: stored(TOTAL) }], pageInfo: { hasNextPage: true, endCursor } } };
    };
    assert.deepEqual(await readOpenRowCounts(cycling, [DOCUMENT]), { counts: {}, complete: false });
    assert.equal(asks, 3);
  });

  it('a long document is counted on the 1,000 values the pane reads, in its order', async () => {
    const decided = Array.from({ length: 1000 }, (_, index) => stored(`t1.line_${30000 + index}_made_up`, { status: 'APPROVED', pageNumber: 2 + Math.floor(index / 100) }));
    const late = Array.from({ length: 100 }, (_, index) => stored(`t1.line_${40000 + index}_made_up`, { pageNumber: 40 }));
    const first = stored(TOTAL, { pageNumber: 1 });
    const facts = [...late, ...decided, first];
    assert.equal(paneOpenRows(facts, DOCUMENT), 1);
    const { query, asked } = factServer(facts);
    assert.deepEqual(await readOpenRowCounts(query, [DOCUMENT]), { counts: { [DOCUMENT]: 1 }, complete: true });
    // the pane's 5 pages of 200, all values, nothing past them
    assert.equal(asked.length, 5);
    assert.ok(asked.every((args) => args.first === 200 && JSON.stringify(args.filter) === JSON.stringify({ extractedDocumentId: { eq: DOCUMENT } })));
    // nothing open in the pane's 1,000 but values still waiting past them: the server's count stands
    const hidden = [...late, ...decided];
    assert.deepEqual(await readOpenRowCounts(factServer(hidden).query, [DOCUMENT]), { counts: {}, complete: false });
    assert.deepEqual(withServerCounts({ [DOCUMENT]: 100 }, {}), { [DOCUMENT]: 100 });
  });

  it('a read that fails gives no count and does not throw; each list keeps the server’s count', async () => {
    const failing: OpenRowsQuery = async () => {
      throw new Error('the server did not answer');
    };
    assert.deepEqual(await readOpenRowCounts(failing, [DOCUMENT, QUIET]), { counts: {}, complete: false });
    // a counted document shows its rows, an uncounted one its waiting count, and 0 stays 0
    assert.deepEqual(withServerCounts({ [DOCUMENT]: 12, [QUIET]: 0, other: 3 }, { [DOCUMENT]: 7, [QUIET]: 5 }), { [DOCUMENT]: 7, [QUIET]: 0, other: 3 });
  });

  it('Upload reads a document’s values again only when its waiting count moved', async () => {
    const facts = [...foldingReturn(), ...quietReturn()];
    const server = factServer(facts);
    const cache: OpenRowsCache = new Map();
    assert.deepEqual(await cachedOpenRowCounts(server.query, { [DOCUMENT]: 12, [QUIET]: 0 }, cache), { [DOCUMENT]: 7, [QUIET]: 0 });
    const firstAsks = server.asked.length;
    assert.ok(firstAsks > 0);
    // the next refresh: nothing moved, nothing read
    assert.deepEqual(await cachedOpenRowCounts(server.query, { [DOCUMENT]: 12, [QUIET]: 0 }, cache), { [DOCUMENT]: 7, [QUIET]: 0 });
    assert.equal(server.asked.length, firstAsks);
    // a value was decided: read again
    const decided = facts.map((fact) => (fact.fieldName === TOTAL && fact.extractedDocumentId === DOCUMENT ? { ...fact, status: 'APPROVED' } : fact));
    const later = factServer(decided);
    const counts = await cachedOpenRowCounts(later.query, { [DOCUMENT]: 11, [QUIET]: 0 }, cache);
    assert.ok(later.asked.length > 0);
    // deciding the total leaves its two copies behind as rows of their own
    assert.deepEqual(counts, { [DOCUMENT]: paneOpenRows(decided, DOCUMENT), [QUIET]: 0 });
    assert.equal(counts[DOCUMENT], 8);
    // a read that fails shows the waiting count and is not kept
    const failing: OpenRowsQuery = async () => {
      throw new Error('the server did not answer');
    };
    assert.deepEqual(await cachedOpenRowCounts(failing, { [DOCUMENT]: 10, [QUIET]: 0 }, cache), { [DOCUMENT]: 10, [QUIET]: 0 });
    assert.notEqual(cache.get(DOCUMENT)?.waiting, 10);
  });
});
