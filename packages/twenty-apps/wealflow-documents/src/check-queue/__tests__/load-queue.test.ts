import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PENDING_TO_CHECK, queueSummaryWords, type QueueDocument } from '../check-queue-model.ts';
import { countToCheck, DOCUMENTS_PER_COUNT, documentIdOf, loadQueue, loadReviewPlace, type QueueQuery } from '../load-queue.ts';
import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { OFF_LIST_BLANK_HOLD } from '../../extract/t1-rows.ts';
import { originOf, originParams, QUEUE_PARAM, queueBar, queueParam, readsQueueAgain, reviewOrigin, TO_CHECK_QUEUE, type QueuePlace } from '../../review/review-origin.ts';
import { DOCUMENT, factPages, foldingReturn, paneOpenRows, QUIET, quietReturn, type StoredFact } from '../../review/__tests__/open-rows-fixture.ts';
import { linesWords } from '../../upload/upload-widget-model.ts';

// Made-up data only: ids, names and dates are invented for these tests.
// type Fact = { status: string; extractionState: string | null; extractedDocumentId: string | null };
type Fact = { status: string; extractionState: string | null; extractedDocumentId: string | null; holdReason?: string | null };
// type Filter = { and?: Filter[]; or?: Filter[] } & Record<string, unknown>;
type Filter = { and?: Filter[]; or?: Filter[]; not?: Filter } & Record<string, unknown>;
type Request = Record<string, { __args: Record<string, unknown> } | undefined>;

const documentId = (index: number) => `0a0b0c0d-0e0f-4a1b-8c2d-${index.toString(16).padStart(12, '0')}`;

// The server's filter rules for the shapes these reads use; a NULL never equals or passes neq or gt.
const matches = (record: Record<string, unknown>, filter: Filter): boolean => {
  if (filter.and) return filter.and.every((part) => matches(record, part));
  if (filter.or) return filter.or.some((part) => matches(record, part));
  if (filter.not) return !matches(record, filter.not);
  const [[field, condition]] = Object.entries(filter) as [string, Record<string, unknown>][];
  const [[operator, operand]] = Object.entries(condition);
  const value = record[field];
  if (operator === 'is') return operand === 'NULL' ? value === null || value === undefined : value !== null && value !== undefined;
  if (value === null || value === undefined) return false;
  if (operator === 'eq') return value === operand;
  if (operator === 'neq') return value !== operand;
  if (operator === 'gt') return String(value) > String(operand);
  if (operator === 'in') return (operand as unknown[]).includes(value);
  throw new Error(`no fake for ${operator}`);
};

const fakeServer = (facts: readonly Fact[], documents: readonly QueueDocument[], { ignoreAfter = false } = {}) => {
  const requests: string[] = [];
  const sent: QueueDocument[] = [];
  // #1257: the values themselves, for the rows each document shows; each its own line, so none fold
  const values = facts.map((fact, index): StoredFact => ({
    id: documentId(0xfac7000 + index),
    fieldName: `t1.line_${10000 + index}_made_up`,
    // a blank line has nothing read
    extractedValue: fact.extractionState === 'blank' ? null : '1.00',
    editedValue: null,
    pageNumber: 1,
    valueYear: 2025,
    valueYearBasis: 'DOCUMENT',
    holdReason: null,
    // #1259 review: all stored at once, so the review's order falls to the id
    createdAt: '2026-11-24T12:00:00.000Z',
    ...fact,
  }));
  const query: QueueQuery = async (request) => {
    // const { extractedFactsGroupBy: counting, extractedDocuments: reading } = request as Request;
    const { extractedFactsGroupBy: counting, extractedDocuments: reading, extractedFacts: listing } = request as Request & { extractedFacts?: { __args: Record<string, unknown>; edges: { node: object } } };
    // a loader that never stops fails here, not by hanging the run
    if (requests.length >= 50) throw new Error('the queue kept asking');
    if (listing) {
      requests.push('values');
      return { extractedFacts: factPages(values, 200, { ...listing.__args, fields: listing.edges.node }) };
    }
    if (counting) {
      requests.push('count');
      const { groupBy, orderBy, limit } = counting.__args;
      assert.deepEqual(groupBy, [{ extractedDocument: { id: true } }]);
      assert.deepEqual(orderBy, [{ extractedDocument: { id: 'AscNullsLast' } }]);
      const filter = (ignoreAfter ? PENDING_TO_CHECK : counting.__args.filter) as Filter;
      const totals = new Map<string | null, number>();
      for (const fact of facts.filter((fact) => matches(fact, filter))) totals.set(fact.extractedDocumentId, (totals.get(fact.extractedDocumentId) ?? 0) + 1);
      const ids = [...totals.keys()].sort((left, right) => (left === null ? 1 : right === null ? -1 : left.localeCompare(right)));
      return { extractedFactsGroupBy: ids.slice(0, limit as number).map((id) => ({ groupByDimensionValues: [id], totalCount: totals.get(id) })) };
    }
    if (reading) {
      requests.push('documents');
      const { filter, first } = reading.__args as { filter: Filter; first: number };
      const found = documents.filter((document) => matches(document, filter)).slice(0, first);
      sent.push(...found);
      return { extractedDocuments: { edges: found.map((node) => ({ node })) } };
    }
    throw new Error('the queue asked for something else');
  };
  return { query, requests, sent };
};

// 120 read documents, 25 lines each to check (3,000 in all), created in an order unlike their ids.
const DOCUMENTS = 120;
const LINES_EACH = 25;
const createdAt = (index: number) => new Date(Date.UTC(2026, 0, 1) + ((index * 37) % DOCUMENTS) * 60_000).toISOString();
const queueDocument = (index: number, status = 'READY'): QueueDocument => ({
  id: documentId(index),
  name: `made-up-return-${index}.pdf`,
  status,
  createdAt: createdAt(index),
  person: { name: { firstName: 'Sample', lastName: `Person ${index}` } },
});

const bigQueue = () => {
  const documents = Array.from({ length: DOCUMENTS }, (_, index) => queueDocument(index));
  const facts: Fact[] = documents.flatMap(({ id }) => [
    ...Array.from({ length: LINES_EACH }, (_, line) => ({ status: 'PENDING', extractionState: line % 2 === 0 ? null : 'read', extractedDocumentId: id })),
    { status: 'PENDING', extractionState: 'blank', extractedDocumentId: id },
    { status: 'APPROVED', extractionState: 'read', extractedDocumentId: id },
  ]);
  // one still being read and one with only blank lines: neither is listed
  documents.push(queueDocument(DOCUMENTS, 'PROCESSING'), queueDocument(DOCUMENTS + 1));
  facts.push(
    { status: 'PENDING', extractionState: 'read', extractedDocumentId: documentId(DOCUMENTS) },
    { status: 'PENDING', extractionState: 'blank', extractedDocumentId: documentId(DOCUMENTS + 1) },
    { status: 'PENDING', extractionState: 'read', extractedDocumentId: null },
  );
  return { documents, facts };
};

describe('the Check answers queue, with 120 documents and 3,000 lines to check', () => {
  it('lists every document, oldest first, with every line counted and no warning', async () => {
    const { documents, facts } = bigQueue();
    const { query } = fakeServer(facts, documents);
    const queue = await loadQueue(query);
    const expected = documents.slice(0, DOCUMENTS).sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? ''));
    assert.equal(queue.complete, true);
    assert.deepEqual(queue.rows.map((row) => row.id), expected.map((document) => document.id));
    assert.ok(queue.rows.every((row) => row.toCheck === LINES_EACH));
    assert.equal(queueSummaryWords(queue.rows), '120 documents · 3000 lines to check');
  });

  it('asks the server one count and one read per 100 documents, never one per row', async () => {
    const { documents, facts } = bigQueue();
    const { query, requests, sent } = fakeServer(facts, documents);
    await loadQueue(query);
    // assert.deepEqual(requests.sort(), ['count', 'documents', 'documents']);
    // #1257: and the values of the documents listed, 200 a page, for the rows each shows
    // assert.deepEqual(requests.sort(), ['count', 'documents', 'documents', ...Array<string>(16).fill('values')]);
    // #1259 review: one count of stored values per 100 documents too (the pane's 1,000 cap)
    assert.deepEqual(requests.sort(), ['count', 'count', 'count', 'documents', 'documents', ...Array<string>(16).fill('values')]);
    // the server leaves out the one still being read, so it is never sent
    assert.equal(sent.length, DOCUMENTS);
    assert.ok(sent.every((document) => document.status === 'READY'));
  });
});

// 500 read documents waiting, 2 lines each. Every third has no client yet, so the page puts it
// first; many are created in the same minute, so ties fall to the id.
const MANY = 500;
const PAGE_ID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';
const manyDocument = (index: number): QueueDocument => ({
  ...queueDocument(index, index === MANY ? 'PROCESSING' : 'READY'),
  createdAt: new Date(Date.UTC(2026, 0, 1) + ((index * 37) % 97) * 60_000).toISOString(),
  person: index % 3 === 0 ? null : { name: { firstName: 'Sample', lastName: `Person ${index}` } },
});
const manyQueue = () => {
  const documents = Array.from({ length: MANY + 2 }, (_, index) => manyDocument(index));
  const facts: Fact[] = documents.flatMap(({ id }, index) =>
    index === MANY + 1 ? [{ status: 'APPROVED', extractionState: 'read', extractedDocumentId: id }] : [
      { status: 'PENDING', extractionState: 'read', extractedDocumentId: id },
      { status: 'PENDING', extractionState: null, extractedDocumentId: id },
    ]);
  return { documents, facts };
};
const pageOrder = async (facts: readonly Fact[], documents: readonly QueueDocument[]) =>
  (await loadQueue(fakeServer(facts, documents).query)).rows.map((row) => row.id);

// What a reload sends: the address the screen put there, and nothing remembered from before.
const reload = async (facts: readonly Fact[], documents: readonly QueueDocument[], search: URLSearchParams, id: string) => {
  assert.equal(readsQueueAgain(search), true);
  return loadReviewPlace(fakeServer(facts, documents).query, id);
};

const walk = async (facts: readonly Fact[], documents: readonly QueueDocument[], firstId: string, step: (place: QueuePlace) => string | undefined) => {
  // the address Check answers sends
  let search = new URLSearchParams({ ...originParams(originOf('check-answers', `/page/${PAGE_ID}`)), [QUEUE_PARAM]: TO_CHECK_QUEUE });
  let id: string | undefined = firstId;
  const opened: string[] = [];
  const places: QueuePlace[] = [];
  while (id !== undefined) {
    assert.ok(search.toString().length < 200, 'the address stays short');
    const place = await reload(facts, documents, search, id);
    assert.ok(place);
    opened.push(id);
    places.push(place);
    id = step(place);
    // the address Previous and Next send
    search = new URLSearchParams({ ...originParams(reviewOrigin(search)), [QUEUE_PARAM]: queueParam(search) });
  }
  return { opened, places };
};

describe('the check screen’s queue from Check answers, with 500 documents waiting', () => {
  it('Next walks the page’s own list, documents with no client first, and Previous walks it back', async () => {
    const { documents, facts } = manyQueue();
    const { rows } = await loadQueue(fakeServer(facts, documents).query);
    const order = rows.map((row) => row.id);
    assert.equal(order.length, MANY);
    // a mixed queue: the page's first rows have no client, and the rest do
    const firstLinked = rows.findIndex((row) => row.group !== 'needsClient');
    assert.ok(firstLinked > 100);
    assert.ok(rows.slice(firstLinked).every((row) => row.group === 'toCheck'));
    const forward = await walk(facts, documents, order[0], (place) => place.nextId);
    assert.deepEqual(forward.opened, order);
    assert.deepEqual(forward.places.map((place) => place.position), order.map((_, index) => index + 1));
    assert.ok(forward.places.every((place) => place.total === MANY && place.complete));
    assert.equal(forward.places[0].previousId, undefined);
    assert.equal(forward.places[MANY - 1].nextId, undefined);
    const back = await walk(facts, documents, order[MANY - 1], (place) => place.previousId);
    assert.deepEqual(back.opened, [...order].reverse());
    assert.equal(back.places[MANY - 1].previousId, undefined);
  });

  it('a reload on any document in the middle knows its place and both neighbours', async () => {
    const { documents, facts } = manyQueue();
    const order = await pageOrder(facts, documents);
    const search = new URLSearchParams({ [QUEUE_PARAM]: TO_CHECK_QUEUE });
    for (const index of [1, 137, 250, MANY - 2]) {
      assert.deepEqual(await reload(facts, documents, search, order[index]), { position: index + 1, total: MANY, previousId: order[index - 1], nextId: order[index + 1], complete: true });
    }
  });

  it('a document just finished keeps its place, with or without a client, so Next goes on to the one after it', async () => {
    const { documents, facts } = manyQueue();
    const order = await pageOrder(facts, documents);
    for (const index of [20, 400]) {
      const finished = order[index];
      const left = facts.filter((fact) => fact.extractedDocumentId !== finished);
      const place = await loadReviewPlace(fakeServer(left, documents).query, finished);
      assert.deepEqual(place, { position: index + 1, total: MANY, previousId: order[index - 1], nextId: order[index + 1], complete: true });
    }
  });

  it('a document that gets its client while open keeps the place it opened with; the next open places it again', async () => {
    const { documents, facts } = manyQueue();
    const order = await pageOrder(facts, documents);
    const opened = order[5];
    const search = new URLSearchParams({ [QUEUE_PARAM]: TO_CHECK_QUEUE });
    const read = { documentId: opened, place: await reload(facts, documents, search, opened) };
    // its client is set while it is open: the bar still shows the place read when it opened
    const linked = documents.map((document) => (document.id === opened ? { ...document, person: { name: { firstName: 'Sample', lastName: 'Linked' } } } : document));
    assert.deepEqual(queueBar(search, opened, read), { kind: 'place', place: { position: 6, total: MANY, previousId: order[4], nextId: order[6], complete: true } });
    // Next opens the one that was after it, and from there on the queue is read afresh
    const next = await reload(facts, linked, search, order[6]);
    assert.equal(next?.position, 6);
    assert.equal(next?.previousId, order[4]);
    const again = await reload(facts, linked, search, opened);
    const fresh = await pageOrder(facts, linked);
    assert.equal(again?.position, fresh.indexOf(opened) + 1);
    assert.ok((again?.position ?? 0) > 100, 'now with the documents to check');
  });

  it('says when the count was cut short, as the page does', async () => {
    const documents = Array.from({ length: DOCUMENTS_PER_COUNT }, (_, index) => manyDocument(index + 1));
    const facts = documents.map(({ id }) => ({ status: 'PENDING', extractionState: null, extractedDocumentId: id }));
    const place = await loadReviewPlace(fakeServer(facts, documents, { ignoreAfter: true }).query, documents[3].id);
    assert.equal(place?.complete, false);
    assert.equal((await loadQueue(fakeServer(facts, documents, { ignoreAfter: true }).query)).complete, false);
  });

  it('shows no queue for a document the server does not have', async () => {
    const { documents, facts } = manyQueue();
    assert.equal(await loadReviewPlace(fakeServer(facts, documents).query, documentId(9999)), null);
  });
});

describe('counting per document on the server', () => {
  it('reads on past a full answer, starting after the last document counted', async () => {
    const count = DOCUMENTS_PER_COUNT * 2 + 3;
    const facts = Array.from({ length: count }, (_, index) => ({ status: 'PENDING', extractionState: null, extractedDocumentId: documentId(index) }));
    const { query, requests } = fakeServer(facts, []);
    const { counts, complete } = await countToCheck(query);
    assert.equal(complete, true);
    assert.equal(Object.keys(counts).length, count);
    assert.equal(requests.length, 3);
  });

  it('stops and says so when the server answers the same documents again', async () => {
    const facts = Array.from({ length: DOCUMENTS_PER_COUNT }, (_, index) => ({ status: 'PENDING', extractionState: null, extractedDocumentId: documentId(index) }));
    const { query, requests } = fakeServer(facts, [], { ignoreAfter: true });
    const { counts, complete } = await countToCheck(query);
    assert.equal(complete, false);
    assert.equal(Object.keys(counts).length, DOCUMENTS_PER_COUNT);
    assert.equal(requests.length, 2);
    // and the page is told, so it shows its warning
    assert.equal((await loadQueue(fakeServer(facts, [], { ignoreAfter: true }).query)).complete, false);
  });

  it('takes the document id from each count, and nothing from a count with none', () => {
    assert.equal(documentIdOf({ groupByDimensionValues: [documentId(1)], totalCount: 2 }), documentId(1));
    assert.equal(documentIdOf({ groupByDimensionValues: [null], totalCount: 2 }), null);
    assert.equal(documentIdOf({ groupByDimensionValues: 'not a list' }), null);
    assert.equal(documentIdOf({}), null);
  });
});

// #1230: the queue counts a blank whose reason asks a check, as Check answers shows it; never a plain or proven one
describe('the queue counts the blanks Check answers asks about', () => {
  it('a document whose only open value is an off-list blank is in the queue; plain and proven blanks are not', async () => {
    const blank = (index: number, holdReason: string | null) => ({ status: 'PENDING', extractionState: 'blank', extractedDocumentId: documentId(index), holdReason });
    const facts = [blank(1, OFF_LIST_BLANK_HOLD), blank(2, BLANK_LINE_SENTENCE), blank(2, null), blank(3, BLANK_LINE_SENTENCE)];
    const { query } = fakeServer(facts, []);
    assert.deepEqual(await countToCheck(query), { counts: { [documentId(1)]: 1 }, complete: true });
  });
});

// #1257: the number beside each document is the rows Check answers shows open for it, folded by the
// pane's own rule, and the page's total is their sum. Made-up values only.
describe('the queue counts the rows Check answers shows (#1257)', () => {
  const folding = () => {
    const facts = [...foldingReturn(), ...quietReturn()];
    const documents = [{ ...queueDocument(1), id: DOCUMENT }, { ...queueDocument(2), id: QUIET }];
    // a second return like the first, so the total adds two documents up
    const twin = documentId(3);
    facts.push(...foldingReturn().map((fact) => ({ ...fact, extractedDocumentId: twin })));
    documents.push(queueDocument(3));
    return { facts, documents, twin };
  };
  const server = (facts: StoredFact[], documents: QueueDocument[]) => {
    const count = fakeServer(facts, documents);
    const query: QueueQuery = async (request) => {
      const { extractedFacts } = request as { extractedFacts?: { __args: Record<string, unknown>; edges: { node: object } } };
      return extractedFacts ? { extractedFacts: factPages(facts, 200, { ...extractedFacts.__args, fields: extractedFacts.edges.node }) } : count.query(request);
    };
    return query;
  };

  // #1259 review: 7 table rows (the RRSP line's two years are one row), not 8 values
  it('a return whose values fold shows the pane’s 7 open rows, not its 12 values; the total is the sum', async () => {
    const { facts, documents, twin } = folding();
    const { rows, complete } = await loadQueue(server(facts, documents));
    assert.equal(complete, true);
    assert.deepEqual(
      rows.map((row) => [row.id, row.toCheck]),
      [[DOCUMENT, paneOpenRows(facts, DOCUMENT)], [twin, paneOpenRows(facts, twin)]],
    );
    // assert.deepEqual(rows.map((row) => row.toCheck), [8, 8]);
    // assert.equal(rows[0].statusWords, 'To check · 8 lines');
    assert.deepEqual(rows.map((row) => row.toCheck), [7, 7]);
    assert.equal(rows[0].statusWords, 'To check · 7 lines');
    assert.equal(queueSummaryWords(rows), `2 documents · ${linesWords(paneOpenRows(facts, DOCUMENT) + paneOpenRows(facts, twin))} to check`);
  });

  it('a document with no open row leaves the queue as before; one still being read is not counted', async () => {
    const { facts, documents, twin } = folding();
    const reading = documents.map((document) => (document.id === twin ? { ...document, status: 'PROCESSING' } : document));
    const { rows } = await loadQueue(server(facts, reading));
    assert.deepEqual(rows.map((row) => row.id), [DOCUMENT]);
    // every row decided: the document is gone
    const decided = facts.map((fact) => (fact.extractedDocumentId === DOCUMENT ? { ...fact, status: 'APPROVED' } : fact));
    assert.deepEqual((await loadQueue(server(decided, documents))).rows.map((row) => row.id), [twin]);
  });

  // the server's list of plain blank reasons can't match one written with other spacing; the pane
  // still sees only a blank there, so the document has no row open and leaves the queue
  it('a document whose waiting value the pane shows as no row leaves the queue', async () => {
    const { facts, documents } = folding();
    const spaced = `${BLANK_LINE_SENTENCE}  ${BLANK_LINE_SENTENCE}`;
    const onlyBlank = documentId(4);
    facts.push({ ...quietReturn()[1], extractedDocumentId: onlyBlank, holdReason: spaced });
    documents.push(queueDocument(4));
    const { rows } = await loadQueue(server(facts, documents));
    assert.equal(rows.some((row) => row.id === onlyBlank), false);
    assert.equal((await countToCheck(fakeServer(facts, documents).query)).counts[onlyBlank], 1);
  });

  it('the check screen places a document among the same rows', async () => {
    const { facts, documents, twin } = folding();
    const query = server(facts, documents);
    const order = (await loadQueue(query)).rows.map((row) => row.id);
    assert.deepEqual(await loadReviewPlace(query, twin), { position: order.indexOf(twin) + 1, total: order.length, previousId: order[order.indexOf(twin) - 1], nextId: order[order.indexOf(twin) + 1], complete: true });
  });

  // #1259 review: the documents listed never hang on the rows' read
  it('when the values can’t be read, every document is still listed with its waiting count, flagged not complete', async () => {
    const { facts, documents, twin } = folding();
    const count = fakeServer(facts, documents);
    const failing: QueueQuery = async (request) => {
      if ('extractedFacts' in (request as object)) throw new Error('the server did not answer');
      return count.query(request);
    };
    assert.deepEqual(await loadQueue(failing).then(({ rows, complete }) => [rows.map((row) => [row.id, row.toCheck]), complete]), [[[DOCUMENT, 12], [twin, 12]], false]);
    // a values read whose pages never end: the same
    const endless: QueueQuery = async (request) =>
      'extractedFacts' in (request as object) ? { extractedFacts: { edges: [], pageInfo: { hasNextPage: true, endCursor: 'same' } } } : count.query(request);
    const { rows, complete } = await loadQueue(endless);
    assert.equal(complete, false);
    assert.deepEqual(rows.map((row) => row.toCheck), [12, 12]);
  });

  // the check screen places a document from the server's counts, never reading values; a document
  // whose only waiting value is a blank the server can't tell is plain stays in its order (#1259 P3-b)
  it('the check screen never reads values, so it keeps the server’s documents', async () => {
    const { facts, documents, twin } = folding();
    const onlyBlank = documentId(4);
    facts.push({ ...quietReturn()[1], extractedDocumentId: onlyBlank, holdReason: `${BLANK_LINE_SENTENCE}  ${BLANK_LINE_SENTENCE}` });
    documents.push(queueDocument(4));
    const { query, requests } = fakeServer(facts, documents);
    const place = await loadReviewPlace(query, twin);
    assert.equal(requests.includes('values'), false);
    assert.equal(place?.total, 3);
    assert.equal((await loadQueue(server(facts, documents))).rows.length, 2);
  });
});
