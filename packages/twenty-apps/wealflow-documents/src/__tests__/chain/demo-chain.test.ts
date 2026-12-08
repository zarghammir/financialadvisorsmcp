import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { APPLICATION_TOKEN, MEMBER_TOKEN, TWENTY_API_URL } from './chain-edges.ts';

// #535: the demo path in one process, upload to approved person, through the real logic-function
// handlers. Fakes only at the edges: Twenty's API (chain-edges.ts, twenty-store.ts), the page reader's
// socket and Mistral. Synthetic data only. Twenty's clients read these at load, so they come first.
const READER_SECRET = 'r'.repeat(32);
const readerFolder = mkdtempSync('/tmp/wfc-');
chmodSync(readerFolder, 0o700);
Object.assign(process.env, {
  TWENTY_API_URL,
  TWENTY_APP_APPLICATION_ACCESS_TOKEN: APPLICATION_TOKEN,
  TWENTY_APP_ACCESS_TOKEN: MEMBER_TOKEN,
  MISTRAL_API_KEY: 'chain-provider-key-not-real',
  WEALFLOW_READER_SOCKET: join(readerFolder, 's'),
  WEALFLOW_READER_SECRET: READER_SECRET,
  WEALFLOW_REVIEW_SEAL_KEY: 's'.repeat(32),
  WEALFLOW_EXTRACT_MODEL: 'mistral-small-latest',
  // the chain's model answers a notice whole, rows and all: the AI's reading, as before #879
  WEALFLOW_NOA_ROWS: 'ai',
  WEALFLOW_MONTHLY_AI_CAP_USD: '5',
  MISTRAL_OCR_USD_PER_PAGE: '0.001',
  MISTRAL_EXTRACT_USD_PER_MTOK_IN: '0.1',
  MISTRAL_EXTRACT_USD_PER_MTOK_OUT: '0.3',
});

const { createEdges, loadDefinitions, shapesFrom } = await import('./chain-edges.ts');
const { STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS } = await import('twenty-sdk/define');
const { makePdf } = await import('../../intake/__tests__/fixtures.ts');
const { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_EXPECTED, SYNTHETIC_T1_PAGES } = await import('../../extract/__tests__/synthetic-t1.ts');
const { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } = await import('../../extract/__tests__/synthetic-noa.ts');
const { SAMPLE_SIN } = await import('../../sin-gate/listed-shapes.ts');
const { SIN_TOKEN } = await import('../../sin-gate/sin-rule.ts');
const { clientFileId } = await import('../../client-files/client-file-id.ts');
const { DOCUMENT_CATEGORIES } = await import('../../categories/document-category.ts');
const { encodePng } = await import('../../sin-gate/redact.ts');
const { holdsSin } = await import('../../sin-gate/holds-sin.ts');
const { readSealedFingerprint } = await import('../../sin-fingerprint/sin-fingerprint.ts');
// #1253: automatic filing ships off for the demo (auto-attach/__tests__/demo-off.test.ts
// proves it). This chain was written with it on and still proves the switched-on path end to end, so
// for this file only, in its own test process, the four families that were on before the demo are on.
const { ATTACH_SETTINGS } = await import('../../auto-attach/attach-settings.ts');
const { FAMILIES_ON_BEFORE_THE_DEMO } = await import('../../auto-attach/__tests__/settings-switched-on.ts');
const switchedOff = ATTACH_SETTINGS.filter((setting) => (FAMILIES_ON_BEFORE_THE_DEMO as readonly string[]).includes(setting.family) && !setting.enabled);
for (const setting of switchedOff) (setting as { enabled: boolean }).enabled = true;
after(() => {
  for (const setting of switchedOff) (setting as { enabled: boolean }).enabled = false;
});

const MEMBER_ID = '5350a000-0000-4000-8000-000000000001';
const functions = await loadDefinitions('logic-functions');
const shapes = await shapesFrom(STANDARD_OBJECT_UNIVERSAL_IDENTIFIERS as never);

type Row = Record<string, unknown>;
type PageWordsFile = (typeof SYNTHETIC_T1_PAGES)[number];
type Step = { name: string; status: 'pass' | 'fail'; milliseconds: number };
type Run = { function: string; event: string; outcome?: unknown; error?: string };

// A T-one whose reader missed the SIN: the mask's word holds the sample in the clear. One word, so
// the model's canned answer still points at the right word ids.
const LEAKY_T1_PAGES = SYNTHETIC_T1_PAGES.map((page) => ({
  ...page,
  words: page.words.map((word) => (word.text === SIN_TOKEN ? { ...word, text: SAMPLE_SIN } : word)),
}));
// #788: a long scan, the T-one's pages over and over under new page numbers
const longScan = (pageCount: number) =>
  Array.from({ length: pageCount }, (_, index) => ({
    ...SYNTHETIC_T1_PAGES[index % SYNTHETIC_T1_PAGES.length]!,
    pageNumber: index + 1,
  }));
const PAGES = {
  t1: SYNTHETIC_T1_PAGES,
  noa: SYNTHETIC_NOA_PAGES,
  leak: LEAKY_T1_PAGES,
  long50: longScan(50),
  long60: longScan(60),
};
type Form = keyof typeof PAGES;

// one synthetic file per form, told apart by a comment after the PDF's end
const fileFor = (form: Form) => Buffer.concat([Buffer.from(makePdf(PAGES[form].length)), Buffer.from(`\n%chain-${form}\n`)]);
const pagesFor = (file: Buffer) => PAGES[(/%chain-(\w+)/.exec(file.toString('latin1'))?.[1] ?? 't1') as Form];

// A stand-in for main's page reader on a Unix socket, speaking its wire as reader.test.ts's helper
// does. Each page is white with every word drawn grey; masked words carry the gate's token.
const WIDTH = 400;
const HEIGHT = 300;

const frame = (payload: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload]);
};

// What main's reader sends with its key file set (#671): one fingerprint on each masked SIN word.
// Both synthetic forms are the same client's, so they carry the same one.
const READER_FINGERPRINT = { keyId: 'chainlab', hash: 'chainabp'.repeat(8) };
// #987: with no fingerprint the automatic attach waits, and the document stays with the advisor
const readerSettings = { fingerprints: true };

const shownPage = (page: PageWordsFile) => {
  const words = page.words.map((word, index) => ({
    id: String(index + 1),
    text: word.text,
    line: word.line,
    box: [word.boxX, word.boxY, word.boxX + word.boxWidth, word.boxY + word.boxHeight],
    masked: word.text === SIN_TOKEN,
    ...(word.text === SIN_TOKEN && readerSettings.fingerprints ? { fingerprint: READER_FINGERPRINT } : {}),
  }));
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4).fill(255);
  for (const { box } of words) {
    const [x0, y0, x1, y1] = box as [number, number, number, number];
    for (let y = Math.floor(y0 * HEIGHT); y < Math.ceil(y1 * HEIGHT); y += 1)
      for (let x = Math.floor(x0 * WIDTH); x < Math.ceil(x1 * WIDTH); x += 1) pixels.set([128, 128, 128, 255], (y * WIDTH + x) * 4);
  }
  const png = encodePng(WIDTH, HEIGHT, pixels);
  return { meta: { pageNumber: page.pageNumber, source: 'text', widthPx: WIDTH, heightPx: HEIGHT, pngBytes: png.length, words }, png };
};

// #788: what a test watches at the reader, and how slow it makes it. The run's clock is Date.now, so a
// slow reader moves that clock on rather than making the test wait.
const readerWatch: { onRequest: (first: number, last: number) => void } = { onRequest: () => undefined };

const startChainReader = async (
  path: string,
  secret: string,
  pagesFor: (file: Buffer) => PageWordsFile[],
): Promise<{ stop: () => Promise<void> }> => {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    let buffer = Buffer.alloc(0);
    let proved = false;
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!proved) {
        if (buffer.length < 32) return;
        socket.write(createHmac('sha256', secret).update('wealflow-reader-v1').update(buffer.subarray(0, 32)).digest());
        buffer = buffer.subarray(32);
        proved = true;
      }
      if (buffer.length < 4) return;
      const headerLength = buffer.readUInt32BE(0);
      if (buffer.length < 8 + headerLength) return;
      const fileLength = buffer.readUInt32BE(4 + headerLength);
      if (buffer.length < 8 + headerLength + fileLength) return;
      const header = JSON.parse(buffer.subarray(4, 4 + headerLength).toString()) as { first: number; last: number };
      const pages = pagesFor(buffer.subarray(8 + headerLength, 8 + headerLength + fileLength));
      readerWatch.onRequest(header.first, header.last);
      const shown = pages.filter((page) => page.pageNumber >= header.first && page.pageNumber <= header.last).map(shownPage);
      const meta = { pageCount: pages.length, pages: shown.map((page) => page.meta) };
      socket.end(Buffer.concat([Buffer.from([0]), frame(Buffer.from(JSON.stringify(meta))), ...shown.map((page) => frame(page.png))]));
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    stop: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

// Mistral's answers: OCR finds no more text than the reader's words, unless a test says it echoes
// one; the model reads each form right.
let ocrMarkdown = '';
const answerOutside = (url: string, body: string): unknown => {
  if (url.endsWith('/v1/ocr'))
    return { model: 'mistral-ocr', pages: [{ index: 0, markdown: ocrMarkdown, dimensions: { width: 400, height: 300 }, blocks: [] }], usage_info: { pages_processed: 1 } };
  if (url.endsWith('/v1/chat/completions')) {
    const schema = (JSON.parse(body) as { response_format?: { json_schema?: { schema?: { properties?: Record<string, unknown> } } } }).response_format?.json_schema?.schema;
    const answer = schema?.properties?.fields === undefined ? (body.includes('Benefit') ? SYNTHETIC_T1_ANSWER : SYNTHETIC_NOA_ANSWER) : { fields: [] };
    return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } };
  }
  return undefined;
};

// Every console line, kept rather than printed: a leak in the SIN path must not reach the output either.
const logLines: string[] = [];

const startChain = () => {
  const edges = createEdges(shapes, MEMBER_ID, answerOutside);
  // the signed-in member exists, as in Twenty: a review points at a real workspace member
  edges.store.insert('workspaceMembers', { id: MEMBER_ID, name: { firstName: 'Chain', lastName: 'Member' } });
  const runs: Run[] = [];
  let next = 0;
  // Twenty's event triggers, one event at a time, in the order the writes happened
  const drain = async () => {
    while (next < edges.store.events.length) {
      const event = edges.store.events[next]!;
      next += 1;
      for (const { config } of functions) {
        const trigger = config.databaseEventTriggerSettings as { eventName: string; updatedFields?: string[] } | undefined;
        if (trigger?.eventName !== event.name) continue;
        if (trigger.updatedFields !== undefined && !trigger.updatedFields.some((field) => event.updatedFields?.includes(field))) continue;
        const payload = {
          name: event.name,
          workspaceId: 'chain-workspace',
          objectMetadata: {},
          recordId: event.recordId,
          workspaceMemberId: event.memberId,
          properties: { before: event.before, after: event.after, updatedFields: event.updatedFields ?? [], diff: {} },
        };
        try {
          runs.push({ function: String(config.name), event: event.name, outcome: await config.handler!(payload) });
        } catch (error) {
          runs.push({ function: String(config.name), event: event.name, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  };
  const handler = (name: string) => functions.find((definition) => definition.config.name === name)!.config.handler!;
  // a route as Twenty calls it: the caller's token in the client, the member in the context
  const route = async (name: string, body: Row) => {
    const event = { headers: {}, queryStringParameters: {}, pathParameters: {}, body, isBase64Encoded: false, requestContext: { http: { method: 'POST', path: '' } }, userWorkspaceId: 'chain-user-workspace' };
    const answer = (await handler(name)(event, { workspaceMemberId: MEMBER_ID })) as Row;
    await drain();
    return answer;
  };
  const askChat = async (personId: string) =>
    (await handler('client-values')({ personId }, { workspaceMemberId: MEMBER_ID, userWorkspaceId: 'chain-user-workspace' })) as {
      ok: boolean;
      values: { title: string; value: string; documentChip: string | null }[];
      pendingCount: number;
    };
  const rows = (plural: string) => edges.store.tables.get(plural) ?? [];
  const documentOf = (id: string) => rows('extractedDocuments').find((row) => row.id === id)!;
  const factsOf = (documentId: string) => rows('extractedFacts').filter((fact) => fact.extractedDocumentId === documentId);
  const upload = async (form: Form, name: string) => {
    const fileId = `${form}-file`;
    edges.files.set(fileId, fileFor(form));
    const { id } = edges.store.insert('extractedDocuments', { name, status: 'UPLOADED', attachment: [{ fileId, label: `synthetic-${form}.pdf`, extension: 'pdf' }] }, MEMBER_ID);
    await drain();
    return String(id);
  };
  // nothing thrown in a handler, and no request the fake Twenty did not know
  const assertClean = () => {
    assert.deepEqual(edges.failures, []);
    assert.deepEqual(runs.filter((run) => run.error !== undefined), []);
  };
  return { edges, runs, drain, route, askChat, rows, documentOf, factsOf, upload, assertClean };
};

let chain: ReturnType<typeof startChain>;

// #676: the document's original, byte for byte, on its person's Files tab under Tax
const assertCopyOnPerson = (documentId: string, label: string, form: Form) => {
  const copies = chain.rows('attachments').filter((row) => row.id === clientFileId(documentId));
  assert.equal(copies.length, 1);
  const [copy] = copies;
  assert.equal(copy!.targetPersonId, chain.documentOf(documentId).personId);
  assert.equal(copy!.categoryId, DOCUMENT_CATEGORIES.find(({ key }) => key === 'TAX')?.id);
  assert.equal(copy!.name, label);
  const [file] = copy!.file as { fileId: string; label: string }[];
  assert.equal(file!.label, label);
  assert.deepEqual(chain.edges.files.get(file!.fileId), new Uint8Array(fileFor(form)));
  assert.equal(chain.rows('documentCategories').filter((row) => row.name === 'Tax').length, 1);
};
// #987: the one run that did something; every other update the function sees answers 'nothing'
const autoAttachOutcome = () =>
  chain.runs.map((run) => (run.function === 'auto-attach-on-update' ? (run.outcome as Row) : undefined)).find((outcome) => outcome !== undefined && outcome.outcome !== 'nothing');
const steps: Step[] = [];
const step = async (name: string, work: () => Promise<void>) => {
  const startedAt = performance.now();
  try {
    await work();
    steps.push({ name, status: 'pass', milliseconds: Math.round(performance.now() - startedAt) });
  } catch (error) {
    steps.push({ name, status: 'fail', milliseconds: Math.round(performance.now() - startedAt) });
    throw error;
  }
};

let reader: Awaited<ReturnType<typeof startChainReader>>;
before(async () => {
  reader = await startChainReader(process.env.WEALFLOW_READER_SOCKET!, READER_SECRET, pagesFor);
  mock.method(globalThis, 'fetch', (input: unknown, init?: Row) => chain.edges.answerRequest(input, init));
  for (const level of ['log', 'info', 'warn', 'error'] as const) mock.method(console, level, (...parts: unknown[]) => logLines.push(parts.map(String).join(' ')));
});
after(async () => {
  mock.restoreAll();
  await reader.stop();
  rmSync(readerFolder, { recursive: true, force: true });
  // the issue's result: step names, statuses and times, nothing read from a document
  writeFileSync(process.env.WEALFLOW_CHAIN_RESULT ?? join(tmpdir(), 'wealflow-demo-chain.json'), JSON.stringify({ steps }, null, 2));
});

describe('the demo chain, upload to approved person (#535)', () => {
  let t1Id: string;
  let personId: string;
  before(() => {
    chain = startChain();
  });

  it('uploads a synthetic T-one, checks, reads and sorts it, and extracts pending facts', async () => {
    await step('T-one: upload, intake check, read through the gate, sort, extract', async () => {
      t1Id = await chain.upload('t1', 'Synthetic T1');
      const document = chain.documentOf(t1Id);
      assert.deepEqual(chain.runs.find((run) => run.function === 'check-document-on-create')?.outcome, { accepted: true, updated: false });
      assert.equal(document.documentFamily, 'T1');
      assert.equal(document.status, 'READY', String(document.failureReason));
      assert.equal((document.pageWords as unknown[]).length, 2);
      // two pages to OCR, one model call, nothing else outside
      assert.deepEqual(chain.edges.outbound.map(({ url }) => new URL(url).pathname), ['/v1/ocr', '/v1/ocr', '/v1/chat/completions']);
      const facts = chain.factsOf(t1Id);
      const byField = (left: { fieldName: unknown }, right: { fieldName: unknown }) => String(left.fieldName).localeCompare(String(right.fieldName));
      assert.deepEqual(
        facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })).sort(byField),
        [...SYNTHETIC_T1_EXPECTED].sort(byField),
      );
      assert.ok(facts.every((fact) => fact.status === 'PENDING' && fact.reviewSeal == null));
      chain.assertClean();
    });
  });

  it('edits one value and approves the rest, each with a seal', async () => {
    await step('T-one: review edit and approve', async () => {
      const refund = chain.factsOf(t1Id).find((fact) => fact.fieldName === 't1.line_48400_refund')!;
      const edited = await chain.route('review-fact', { action: 'edit', factId: String(refund.id), value: '1204.12' });
      assert.equal(edited.ok, true);
      const ready = chain.factsOf(t1Id).filter((fact) => fact.status === 'PENDING');
      const approved = await chain.route('review-fact', { action: 'approveReady', documentId: t1Id, factIds: ready.map((fact) => fact.id) });
      assert.equal(approved.ok, true);
      assert.equal((approved.decided as unknown[]).length, 11);
      for (const fact of chain.factsOf(t1Id)) {
        assert.equal(fact.status, fact.id === refund.id ? 'EDITED' : 'APPROVED');
        assert.equal(typeof fact.reviewSeal, 'string');
        assert.equal(fact.reviewedById, MEMBER_ID);
      }
      chain.assertClean();
    });
  });

  // #987: nobody holds the T-one's SIN, so the read itself made the client
  it('makes the person from the T-one by itself once it is read, and the facts follow', async () => {
    await step('T-one: automatic create, facts follow', async () => {
      const made = autoAttachOutcome();
      assert.equal(made?.outcome, 'created');
      personId = String(made.recordId);
      assert.equal(chain.documentOf(t1Id).clientSetBy, 'AUTO_CREATED');
      const people = chain.rows('people');
      assert.equal(people.length, 1);
      // #671: the reader's fingerprint, sealed to the document at the read and to the person here
      const onDocument = String(chain.documentOf(t1Id).sinFingerprint);
      const onPerson = String(people[0]!.sinFingerprint);
      assert.deepEqual(readSealedFingerprint(t1Id, onDocument, process.env.WEALFLOW_REVIEW_SEAL_KEY!), READER_FINGERPRINT);
      assert.deepEqual(readSealedFingerprint(personId, onPerson, process.env.WEALFLOW_REVIEW_SEAL_KEY!), READER_FINGERPRINT);
      assert.notEqual(onDocument, onPerson);
      for (const stored of [onDocument, onPerson]) assert.equal(/[0-9]{9}/.test(stored), false);
      assert.deepEqual(people[0]!.name, { firstName: 'Avery', lastName: 'Testcase' });
      assert.deepEqual(people[0]!.emails, { primaryEmail: 'avery@example.com' });
      assert.equal(people[0]!.dateOfBirth, '1980-05-17');
      assert.equal(chain.documentOf(t1Id).personId, personId);
      assert.ok(chain.factsOf(t1Id).every((fact) => fact.personId === personId));
      for (const line of logLines) assert.equal(line.includes(READER_FINGERPRINT.hash), false);
      // named by the document's title, not the stored file's name
      assertCopyOnPerson(t1Id, 'T1 2024.pdf', 't1');
      chain.assertClean();
    });
  });

  it('answers the chat with the approved values and the T-one they came from', async () => {
    await step('T-one: client values', async () => {
      const answer = await chain.askChat(personId);
      assert.equal(answer.ok, true);
      assert.equal(answer.pendingCount, 0);
      assert.equal(answer.values.length, 12);
      assert.equal(answer.values.find((value) => value.title === 'Refund (line 48400)')?.value, '1204.12');
      assert.equal(answer.values.find((value) => value.title === 'Employment income (line 10100)')?.value, '62000.00');
      // assert.ok(answer.values.every((value) => value.documentChip?.startsWith(`[[record:extractedDocument:${t1Id}:Synthetic T1 p.`)));
      // #1256: the chip names the document by its title (what it is and its year) when it has one
      const t1Title = chain.rows('extractedDocuments').find((row) => row.id === t1Id)?.title ?? 'Synthetic T1';
      assert.ok(answer.values.every((value) => value.documentChip?.startsWith(`[[record:extractedDocument:${t1Id}:${t1Title} p.`)));
      chain.assertClean();
    });
  });

  it('reads the notice, puts it on the same person by itself, and approves its held value by hand', async () => {
    await step('notice: read, automatic attach, hold, review, match, confirm, facts follow', async () => {
      const noticeId = await chain.upload('noa', 'Synthetic NOA');
      assert.equal(chain.documentOf(noticeId).documentFamily, 'NOA');
      // #987: the T-one's person holds the notice's SIN and its name, so the notice goes onto them
      assert.equal(chain.documentOf(noticeId).personId, personId);
      assert.equal(chain.documentOf(noticeId).clientSetBy, 'AUTO_ATTACHED');
      assert.equal(chain.rows('people').length, 1);
      const facts = chain.factsOf(noticeId);
      // #833: 19 read, and 4 empty notes for the codes every notice prints that this one doesn't
      assert.equal(facts.length, 23);
      const held = facts.filter((fact) => fact.holdReason != null);
      // the RRSP statement's 2 lettered rows whose label isn't confirmed, and the 4 notes; its confirmed
      // limit row, one year and one amount, is kept (ruling A, PM 11-20)
      assert.equal(held.length, 6);
      // the pane's Approve all leaves a held value out; each is approved on its own
      // for (const fact of held) assert.equal((await chain.route('review-fact', { action: 'approve', factId: String(fact.id) })).ok, true);
      // #1220: the 4 notes have no amount, so Approve is refused; the advisor says they aren't on the page
      const { NOT_ON_PAGE_REASON: notOnPage } = await import('../../review/review-calls.ts');
      const empty = held.filter((fact) => String(fact.extractedValue ?? '').trim() === '');
      assert.equal(empty.length, 4);
      for (const fact of held.filter((one) => !empty.includes(one))) assert.equal((await chain.route('review-fact', { action: 'approve', factId: String(fact.id) })).ok, true);
      for (const fact of empty) {
        assert.deepEqual(await chain.route('review-fact', { action: 'approve', factId: String(fact.id) }), { ok: false, code: 'no_value' });
        assert.equal((await chain.route('review-fact', { action: 'reject', factId: String(fact.id), reason: notOnPage })).ok, true);
      }
      const ready = chain.factsOf(noticeId).filter((fact) => fact.status === 'PENDING');
      assert.equal((await chain.route('review-fact', { action: 'approveReady', documentId: noticeId, factIds: ready.map((fact) => fact.id) })).ok, true);
      // assert.ok(chain.factsOf(noticeId).every((fact) => fact.status === 'APPROVED' && typeof fact.reviewSeal === 'string'));
      const emptyIds = new Set(empty.map((fact) => fact.id));
      assert.ok(chain.factsOf(noticeId).every((fact) => fact.status === (emptyIds.has(fact.id) ? 'REJECTED' : 'APPROVED') && typeof fact.reviewSeal === 'string'));

      // #671: a notice has a name but no birth date, and no SIN fact is ever read (the gate masks
      // it). Its fingerprint is the T-one's, so the T-one's person is offered as a strong match.
      const logsBefore = logLines.length;
      const matches = await chain.route('person-matches', { documentId: noticeId });
      assert.equal(matches.ok, true);
      assert.deepEqual(matches.matches, [{ personId, displayName: 'Avery Testcase', level: 'strong', matchedFacts: ['sin', 'fullName'] }]);
      // neither the answer nor the log holds the fingerprint or a 9-digit run outside a record id
      for (const out of [JSON.stringify(matches), ...logLines.slice(logsBefore)]) {
        assert.equal(out.includes(READER_FINGERPRINT.hash), false);
        assert.equal(/[0-9]{9}/.test(out.replace(UUID_SHAPE, ' ')), false);
      }

      const linked = await chain.route('confirm-person', { documentId: noticeId, link: personId });
      assert.equal(linked.ok, true);
      assert.equal(linked.created, false);
      assert.equal(chain.rows('people').length, 1);
      assert.ok(chain.factsOf(noticeId).every((fact) => fact.personId === personId));

      const answer = await chain.askChat(personId);
      assert.equal(answer.ok, true);
      // assert.equal(answer.values.filter((value) => value.documentChip?.includes(`:${noticeId}:Synthetic NOA p.`)).length, 19);
      // #1256: the chip names the notice by its title when it has one
      const noticeTitle = chain.rows('extractedDocuments').find((row) => row.id === noticeId)?.title ?? 'Synthetic NOA';
      assert.equal(answer.values.filter((value) => value.documentChip?.includes(`:${noticeId}:${noticeTitle} p.`)).length, 19);
      assertCopyOnPerson(noticeId, 'Notice of assessment 2024.pdf', 'noa');
      assert.equal(chain.rows('attachments').filter((row) => row.targetPersonId === personId).length, 2);
      chain.assertClean();
    });
  });
});

// The advisor's own create. The reader gives no fingerprint here, so the file goes by name (#1152);
// a client a word away keeps the automatic attach waiting.
describe('an unsealed value (#535)', () => {
  before(() => {
    chain = startChain();
    readerSettings.fingerprints = false;
  });
  after(() => {
    readerSettings.fingerprints = true;
  });

  it('never reaches the person or the chat', async () => {
    await step('negative: unsealed values stay off the person and out of the chat', async () => {
      chain.edges.store.insert('people', { name: { firstName: 'Avery Quinn', lastName: 'Testcase' } });
      const t1Id = await chain.upload('t1', 'Synthetic T1');
      assert.deepEqual(autoAttachOutcome(), { outcome: 'wait', code: 'similar_name' });
      assert.equal(chain.documentOf(t1Id).personId ?? null, null);
      const factOf = (fieldName: string) => chain.factsOf(t1Id).find((fact) => fact.fieldName === fieldName)!;
      // written around the review route with no member, as an API key could; a member's own write is
      // restamped and sealed to them by design
      const email = factOf('t1.email');
      chain.edges.store.answer(
        { query: 'mutation ($v1:UUID!,$v2:ExtractedFactUpdateInput!){updateExtractedFact(id:$v1,data:$v2){id}}', variables: { v1: email.id, v2: { status: 'APPROVED', reviewedById: MEMBER_ID, reviewedAt: new Date().toISOString() } } },
        undefined,
      );
      await chain.drain();
      assert.equal(email.status, 'PENDING');
      // and one the guard never saw: as if its run had failed
      const birthDate = factOf('t1.date_of_birth');
      Object.assign(birthDate, { status: 'APPROVED', reviewedById: MEMBER_ID, reviewedAt: new Date().toISOString() });

      for (const fact of chain.factsOf(t1Id).filter((fact) => fact.id !== email.id && fact.id !== birthDate.id)) {
        assert.equal((await chain.route('review-fact', { action: 'approve', factId: String(fact.id) })).ok, true);
      }
      const confirmed = await chain.route('confirm-person', { documentId: t1Id, create: true });
      assert.equal(confirmed.ok, true);
      const person = chain.rows('people').find((row) => row.id === confirmed.personId)!;
      assert.deepEqual(person.name, { firstName: 'Avery', lastName: 'Testcase' });
      assert.ok(!JSON.stringify(person).includes('avery@example.com'));
      assert.ok(!JSON.stringify(person).includes('1980-05-17'));

      const answer = await chain.askChat(String(confirmed.personId));
      assert.equal(answer.ok, true);
      assert.equal(answer.values.length, 10);
      assert.equal(answer.pendingCount, 2);
      assert.ok(!answer.values.some((value) => value.value === 'avery@example.com' || value.value === '1980-05-17'));
      chain.assertClean();
    });
  });
});

// Random ids and seals pass the SIN check about once in five hundred, so they are left out: only
// what a document or a person put there is checked.
// An id is cut only whole and on its own, so a SIN typed against one is still read. Dates are left
// out by their field's type, not their name, and the seal by name: a hex HMAC, never document text.
const UUID_SHAPE = /(?<![0-9a-f-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f-])/gi;
const showsSin = (text: string) => holdsSin(text.replace(UUID_SHAPE, ' '));
const DATE_TYPES = new Set(['DATE', 'DATE_TIME']);
const recordText = (plural: string, row: Row) => {
  const shape = shapes.find((candidate) => candidate.plural === plural)!;
  const isDate = (key: string) => DATE_TYPES.has(shape.types.get(key) ?? (['createdAt', 'updatedAt', 'deletedAt'].includes(key) ? 'DATE_TIME' : ''));
  return JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'reviewSeal' && !isDate(key))));
};

// Counts only, so a failed check never prints the number. A words file is checked word by word
// joined too: three pieces in three JSON objects are one SIN on the page.
const sinLeaks = (documentId: string, logsBefore: number) => {
  const storedText = (bytes: Uint8Array) => {
    const raw = Buffer.from(bytes).toString('latin1');
    try {
      return `${raw}\n${(JSON.parse(raw) as { words: { text: string }[] }).words.map((word) => word.text).join(' ')}`;
    } catch {
      return raw;
    }
  };
  const facts = chain.factsOf(documentId);
  return {
    facts: facts.filter((fact) => showsSin(recordText('extractedFacts', fact))).length,
    logs: logLines.slice(logsBefore).filter(showsSin).length,
    outsideCalls: chain.edges.outbound.filter(({ body }) => showsSin(body)).length,
    storedFiles: [...chain.edges.files.entries()].filter(([fileId, bytes]) => fileId.startsWith('upload-') && showsSin(storedText(bytes))).length,
    documents: chain.rows('extractedDocuments').filter((row) => showsSin(recordText('extractedDocuments', row))).length,
    people: chain.rows('people').filter((row) => showsSin(recordText('people', row))).length,
  };
};
const NO_LEAK = { facts: 0, logs: 0, outsideCalls: 0, storedFiles: 0, documents: 0, people: 0 };

describe('a SIN on a page (#535)', () => {
  beforeEach(() => {
    chain = startChain();
  });
  afterEach(() => {
    ocrMarkdown = '';
  });

  it('the reader missed: never reaches a fact, a log, a stored file, an outside call, the person or the chat', async () => {
    await step('negative: a SIN in the reader words stays out of everything', async () => {
      const logsBefore = logLines.length;
      const leakId = await chain.upload('leak', 'Synthetic T1 with a SIN');
      assert.ok(chain.edges.files.size > 1);
      assert.deepEqual(sinLeaks(leakId, logsBefore), NO_LEAK);
      // the gate masked the word, rather than the page losing it: the chain runs on to the chat
      const wordsFiles = [...chain.edges.files.values()].map((bytes) => Buffer.from(bytes).toString('latin1')).filter((text) => text.includes('"words"'));
      assert.equal(wordsFiles.filter((text) => text.includes(SIN_TOKEN)).length, 1);
      assert.equal(chain.documentOf(leakId).status, 'READY');
      assert.equal(chain.factsOf(leakId).length, 12);
      const ready = chain.factsOf(leakId).filter((fact) => fact.holdReason == null);
      assert.equal((await chain.route('review-fact', { action: 'approveReady', documentId: leakId, factIds: ready.map((fact) => fact.id) })).ok, true);
      // #1152: the reader left no fingerprint, so the read made the client by name, and stored none
      assert.equal(autoAttachOutcome()?.outcome, 'created');
      const personId = String(chain.documentOf(leakId).personId);
      assert.equal(chain.rows('people').find((row) => row.id === personId)?.sinFingerprint ?? null, null);
      const answer = await chain.askChat(personId);
      assert.equal(answer.values.length, 12);
      assert.equal(answer.values.filter((value) => showsSin(JSON.stringify(value))).length, 0, 'the chat holds the SIN');
      assert.deepEqual(sinLeaks(leakId, logsBefore), NO_LEAK);
      chain.assertClean();
    });
  });

  it('the OCR service echoes it: the page is withdrawn and nothing keeps it', async () => {
    await step('negative: a SIN in the OCR answer stays out of everything', async () => {
      ocrMarkdown = `Social insurance number ${SAMPLE_SIN.slice(0, 3)} ${SAMPLE_SIN.slice(3, 6)} ${SAMPLE_SIN.slice(6)}`;
      const logsBefore = logLines.length;
      const echoId = await chain.upload('t1', 'Synthetic T1, OCR echoes a SIN');
      assert.deepEqual(chain.runs.find((run) => run.function === 'read-document-on-create')?.outcome, {
        store: { stored: 2, refused: 0 },
        ocr: { read: 0, failed: 0, refused: 0, withdrawn: 2, unread: 0, waitingForBudget: false, paused: false },
      });
      assert.equal(chain.documentOf(echoId).status, 'FAILED');
      assert.equal(chain.factsOf(echoId).length, 0);
      assert.deepEqual(sinLeaks(echoId, logsBefore), NO_LEAK);
      chain.assertClean();
    });
  });
});

// #788: a scan too long and too slow for one run. Twenty stops a run at 300 s; the stand-in reader takes
// 12 s a page on the run's clock, so no run can finish, and the document is read over several.
describe('a long scan, read over several runs (#788)', () => {
  const READER_MS_A_PAGE = 12_000;
  const TWENTY_STOPS_A_RUN_MS = 300_000;
  const realNow = Date.now.bind(Date);
  let ahead = 0;
  let clock: { mock: { restore: () => void } };
  before(() => {
    ocrMarkdown = '';
    clock = mock.method(Date, 'now', () => realNow() + ahead);
  });
  after(() => {
    clock.mock.restore();
    readerWatch.onRequest = () => undefined;
  });

  for (const pageCount of [50, 60] as const) {
    it(`reads ${pageCount} pages to the end over several runs, each page sent once`, async () => {
      await step(`long scan: ${pageCount} pages over several runs`, async () => {
        chain = startChain();
        const pagesAsked: number[] = [];
        // what a person would see each time the reader is asked: pages read so far, and no end yet
        const seen: { wordsSaved: number; read: boolean; status: unknown }[] = [];
        readerWatch.onRequest = (first, last) => {
          for (let pageNumber = first; pageNumber <= last; pageNumber += 1) pagesAsked.push(pageNumber);
          ahead += READER_MS_A_PAGE * (last - first + 1);
          const document = chain.rows('extractedDocuments')[0];
          seen.push({
            wordsSaved: Array.isArray(document?.pageWords) ? document.pageWords.length : 0,
            read: document?.pagesReadAt != null,
            status: document?.status,
          });
        };
        const logsBefore = logLines.length;

        const documentId = await chain.upload(`long${pageCount}`, `Synthetic long scan, ${pageCount} pages`);

        const everyPage = Array.from({ length: pageCount }, (_, index) => index + 1);
        const document = chain.documentOf(documentId);
        const readingRuns = chain.runs.filter(
          (run) => (run.function === 'read-document-on-create' || run.function === 'continue-reading-on-pause') && run.outcome !== undefined && 'ocr' in (run.outcome as object),
        );
        assert.ok(readingRuns.length >= 3, `one run cannot finish it: ${readingRuns.length} runs`);
        // Each page to OCR once and stored once: nothing paid for twice. The reader is local and reads
        // ahead, so a run that pauses drops pages it fetched early, and the next run asks for them again.
        assert.deepEqual([...new Set(pagesAsked)], everyPage);
        assert.equal(chain.edges.outbound.filter(({ url }) => new URL(url).pathname === '/v1/ocr').length, pageCount);
        const numbersOf = (files: unknown) => (files as { label: string }[]).map((file) => Number(/\d+/.exec(file.label)?.[0]));
        assert.deepEqual(numbersOf(document.pageWords), everyPage);
        assert.deepEqual(numbersOf(document.pageImages), everyPage);
        assert.equal(document.pageCount, pageCount);
        assert.equal(typeof document.pagesReadAt, 'string');
        assert.equal(document.readingPausedAt ?? null, null);
        // progress as it goes: more pages saved at each look, and never shown as read before the end
        assert.ok(seen.every((look) => !look.read && look.status === 'PROCESSING'));
        assert.deepEqual(seen.map((look) => look.wordsSaved), [...seen.map((look) => look.wordsSaved)].sort((left, right) => left - right));
        assert.ok(new Set(seen.map((look) => look.wordsSaved)).size > readingRuns.length, 'saved range by range, not run by run');
        // every run but the last paused, on the clock the slow reader moved
        const paused = logLines.slice(logsBefore).flatMap((line) => (line.includes('"outcome":"paused"') ? [line] : []));
        assert.equal(paused.length, readingRuns.length - 1);
        assert.ok(READER_MS_A_PAGE * pageCount > TWENTY_STOPS_A_RUN_MS, 'the reader alone outlasts one run');
        // the fingerprint, sealed in the first run, holds through the later ones
        assert.deepEqual(readSealedFingerprint(documentId, document.sinFingerprint, process.env.WEALFLOW_REVIEW_SEAL_KEY!), READER_FINGERPRINT);
        // and the chain goes on as for a short one: sorted, values read, ready for review
        assert.equal(document.status, 'READY', String(document.failureReason));
        assert.equal(chain.factsOf(documentId).length, 12);
        chain.assertClean();
      });
    });
  }
});

const { approveAllBody, BLANK_ON_PAGE_REASON, LINE_REFERENCE_REASON, NOT_ON_PAGE_REASON } = await import('../../review/review-calls.ts');
const { bulkRowCounts, isSinFact } = await import('../../review/facts-pane-model.ts');
const { approveAllDoneWords, rowDecidedWords } = await import('../../review/check-answers-words.ts');
const { paneRows } = await import('../../review/line-rows.ts');
const { MISSING_LINE_HOLD } = await import('../../extract/noa-rows.ts');
const { BLANK_LINE_SENTENCE } = await import('../../extract/check-facts.ts');
const { judgeFact } = await import('../../figures/profile-figures.ts');
const { answerKey } = await import('../../answer-key/answer-key.ts');
const { isValueToCheck } = await import('../../clients/clients-model.ts');
const { PENDING_TO_CHECK } = await import('../../check-queue/check-queue-model.ts');
// #1220: a held row with no amount, through the real review route and the guard. The notice's four
// "every notice prints this line" notes are the reader's own held rows with no value.
describe('a held row with no amount (#1220)', () => {
  const SEAL_KEY = process.env.WEALFLOW_REVIEW_SEAL_KEY!;
  const EMPTY_NOTES = ['noa.line_35000_total_federal_non_refundable_tax_credits', 'noa.line_42000_net_federal_tax', 'noa.line_42800_provincial_or_territorial_tax', 'noa.line_61500_provincial_non_refundable_tax_credits'];
  const HELD_WITH_VALUE = ['noa.row_unused_rrsp_contributions', 'noa.row_available_contribution_room'];
  const EVIDENCE = ['extractedValue', 'pageNumber', 'boxX', 'boxY', 'boxWidth', 'boxHeight', 'holdReason', 'extractionState', 'fieldName'] as const;
  const STAMP = ['reviewedById', 'reviewedAt', 'reviewRound', 'reviewSeal'] as const;
  let noticeId: string;
  let personId: string;
  const factOf = (fieldName: string) => chain.factsOf(noticeId).find((fact) => fact.fieldName === fieldName)!;
  const evidence = (fact: Row) => Object.fromEntries(EVIDENCE.map((key) => [key, fact[key] ?? null]));
  const stamp = (fact: Row) => Object.fromEntries(STAMP.map((key) => [key, fact[key] ?? null]));
  // the stored rows as the screen reads them: a field Twenty leaves out reads as null
  const asPane = () => chain.factsOf(noticeId).map((fact) => ({ ...Object.fromEntries(['holdReason', 'editedValue', 'extractedValue', 'reviewedAt', 'rejectReason', 'extractionState', 'valueYear', 'valueYearBasis', 'reviewRound', 'boxX', 'boxY', 'boxWidth', 'boxHeight', 'pageNumber'].map((key) => [key, fact[key] ?? null])), id: String(fact.id), fieldName: String(fact.fieldName), status: String(fact.status), reviewerName: null, readAt: null })) as never[];
  // a held value as the reader stores one: the app's own create, no member
  const readerFact = (fieldName: string, data: Row) => {
    const { id } = chain.edges.store.insert('extractedFacts', { extractedDocumentId: noticeId, personId, fieldName, status: 'PENDING', pageNumber: 1, boxX: 0.1, boxY: 0.2, boxWidth: 0.3, boxHeight: 0.04, ...data });
    return String(id);
  };

  beforeEach(async () => {
    chain = startChain();
    await chain.upload('t1', 'Synthetic T1');
    noticeId = await chain.upload('noa', 'Synthetic NOA');
    personId = String(chain.documentOf(noticeId).personId);
    assert.deepEqual(chain.factsOf(noticeId).filter((fact) => fact.extractedValue === '').map((fact) => [fact.fieldName, fact.holdReason]), EMPTY_NOTES.map((name) => [name, MISSING_LINE_HOLD]));
  });

  it('NEGATIVE: the server refuses Approve on a held row with no amount, from the route and from a direct write', async () => {
    await step('#1220: an empty held Approve is refused on the server', async () => {
      const note = factOf(EMPTY_NOTES[0]!);
      const before = structuredClone(note);
      assert.deepEqual(await chain.route('review-fact', { action: 'approve', factId: String(note.id) }), { ok: false, code: 'no_value' });
      assert.deepEqual(factOf(EMPTY_NOTES[0]!), before);
      // a member's own write in Twenty, around the route: the guard sends it back to review, stamp and all
      chain.edges.store.answer({ query: 'mutation ($v1:UUID!,$v2:ExtractedFactUpdateInput!){updateExtractedFact(id:$v1,data:$v2){id}}', variables: { v1: note.id, v2: { status: 'APPROVED' } } }, MEMBER_ID);
      await chain.drain();
      const after = factOf(EMPTY_NOTES[0]!);
      assert.equal(after.status, 'PENDING');
      assert.deepEqual([after.reviewedAt ?? null, after.reviewSeal ?? null], [null, null]);
      assert.deepEqual(evidence(after), evidence(before));
      chain.assertClean();
    });
  });

  it('resolves a held row three ways: Fix, line reference, blank on the page; each keeps page, box, value and hold', async () => {
    await step('#1220: the three resolution paths', async () => {
      const [fixed, reference, blank] = EMPTY_NOTES.slice(1).map((name) => factOf(name));
      const before = [fixed, reference, blank].map((fact) => evidence(structuredClone(fact!)));
      assert.equal((await chain.route('review-fact', { action: 'edit', factId: String(fixed!.id), value: '9100.00' })).ok, true);
      assert.equal((await chain.route('review-fact', { action: 'reject', factId: String(reference!.id), reason: LINE_REFERENCE_REASON })).ok, true);
      assert.equal((await chain.route('review-fact', { action: 'reject', factId: String(blank!.id), reason: BLANK_ON_PAGE_REASON })).ok, true);
      const stored = EMPTY_NOTES.slice(1).map((name) => factOf(name));
      assert.deepEqual(stored.map((fact) => [fact.status, fact.editedValue ?? null, fact.rejectReason ?? null]), [
        ['EDITED', '9100.00', null],
        ['REJECTED', null, LINE_REFERENCE_REASON],
        ['REJECTED', null, BLANK_ON_PAGE_REASON],
      ]);
      assert.deepEqual(stored.map(evidence), before);
      for (const fact of stored) {
        assert.equal(fact.reviewedById, MEMBER_ID);
        assert.equal(fact.reviewRound, 1);
        assert.equal(typeof fact.reviewSeal, 'string');
      }
      // the screen says which way each went
      assert.deepEqual(stored.slice(1).map((fact) => rowDecidedWords([fact as never])), ['Line reference', 'Blank on the page']);
      assert.notEqual(rowDecidedWords([{ status: 'REJECTED', rejectReason: NOT_ON_PAGE_REASON }]), rowDecidedWords([stored[2] as never]));
      chain.assertClean();
    });
  });

  it('0 and 0.00 are values: a held 0 approves alone and in Approve all', async () => {
    await step('#1220: zero is not empty', async () => {
      const zero = readerFact('noa.row_zero_amount_test', { extractedValue: '0', holdReason: MISSING_LINE_HOLD });
      const cents = readerFact('noa.row_zero_cents_test', { extractedValue: '0.00', holdReason: MISSING_LINE_HOLD });
      await chain.drain();
      assert.equal((await chain.route('review-fact', { action: 'approve', factId: zero })).ok, true);
      const one = chain.factsOf(noticeId).find((fact) => fact.id === zero)!;
      assert.deepEqual([one.status, one.extractedValue, typeof one.reviewSeal], ['APPROVED', '0', 'string']);
      const all = await chain.route('review-fact', approveAllBody(noticeId, asPane()));
      assert.equal(all.ok, true);
      assert.ok((all.decided as Row[]).some((decided) => decided.id === cents));
      const other = chain.factsOf(noticeId).find((fact) => fact.id === cents)!;
      assert.deepEqual([other.status, other.extractedValue], ['APPROVED', '0.00']);
      chain.assertClean();
    });
  });

  it('Approve all approves held rows with an amount, skips the empty ones and says how many of each', async () => {
    await step('#1220: Approve all counts and exclusions', async () => {
      const before = EMPTY_NOTES.map((name) => structuredClone(factOf(name)));
      const body = approveAllBody(noticeId, asPane());
      // what main's screen sent: every undecided row, the empty ones too. Refused whole, nothing written.
      const old = { ...body, factIds: chain.factsOf(noticeId).filter((fact) => fact.status === 'PENDING').map((fact) => String(fact.id)) };
      assert.deepEqual(await chain.route('review-fact', old), { ok: false, code: 'stale_pane' });
      assert.ok(chain.factsOf(noticeId).every((fact) => fact.status === 'PENDING'));

      const answer = await chain.route('review-fact', body);
      assert.equal(answer.ok, true);
      assert.equal((answer.decided as unknown[]).length, 19);
      assert.equal(answer.skippedCount, 4);
      for (const name of HELD_WITH_VALUE) assert.equal(factOf(name).status, 'APPROVED', name);
      // skipped rows stay visible and unresolved: never dismissed, never turned into blanks
      // the server may move a value's year once the tax year is approved; the decision and evidence stay
      const kept = (fact: Row) => ({ status: fact.status, editedValue: fact.editedValue ?? null, rejectReason: fact.rejectReason ?? null, ...evidence(fact), ...stamp(fact) });
      assert.deepEqual(EMPTY_NOTES.map((name) => kept(factOf(name))), before.map(kept));
      const latest = asPane();
      assert.deepEqual(paneRows(latest).listed.filter((fact: Row) => fact.status === 'PENDING').map((fact: Row) => fact.fieldName), EMPTY_NOTES);
      const rows = bulkRowCounts((answer.decided as Row[]).map((decided) => String(decided.id)), latest);
      assert.deepEqual(rows, { approved: 19, waiting: 4, skipped: 4 });
      assert.equal(approveAllDoneWords(rows.approved, rows.waiting - rows.skipped, rows.skipped), 'Approved 19. Skipped 4 with no amount; check them one by one.');
      // and the next Approve all has nothing left to take
      assert.deepEqual(approveAllBody(noticeId, latest).factIds, []);
      void isSinFact;
      chain.assertClean();
    });
  });

  it('reports what repeated reviews on one row do to its stamp', async () => {
    await step('#1220: repeated reviews on one row', async () => {
      const name = EMPTY_NOTES[1]!;
      const id = String(factOf(name).id);
      const before = evidence(structuredClone(factOf(name)));
      const seen: Row[] = [];
      const decide = async (body: Row) => {
        assert.equal((await chain.route('review-fact', { factId: id, ...body })).ok, true);
        seen.push({ ...stamp(factOf(name)), status: factOf(name).status, editedValue: factOf(name).editedValue ?? null, rejectReason: factOf(name).rejectReason ?? null });
      };
      await decide({ action: 'edit', value: '9100.00' });
      await decide({ action: 'reject', reason: LINE_REFERENCE_REASON });
      await decide({ action: 'reject', reason: BLANK_ON_PAGE_REASON });
      await decide({ action: 'edit', value: '9200.00' });
      // each decision overwrites the one stamp: the round goes up, the seal is new, who and when are the latest
      assert.deepEqual(seen.map((one) => one.reviewRound), [1, 2, 3, 4]);
      assert.equal(new Set(seen.map((one) => one.reviewSeal)).size, 4);
      assert.ok(seen.every((one) => one.reviewedById === MEMBER_ID));
      assert.deepEqual(seen.map((one) => one.reviewedAt), [...seen.map((one) => String(one.reviewedAt))].sort());
      // a reject keeps an earlier Fix's typed value beside it; the reason goes once it is fixed again
      assert.deepEqual(seen.map((one) => [one.status, one.editedValue, one.rejectReason]), [
        ['EDITED', '9100.00', null],
        ['REJECTED', '9100.00', LINE_REFERENCE_REASON],
        ['REJECTED', '9100.00', BLANK_ON_PAGE_REASON],
        ['EDITED', '9200.00', null],
      ]);
      assert.deepEqual(evidence(factOf(name)), before);
      // a refused Approve never changes the decision already made
      const decided = structuredClone(factOf(name));
      await chain.route('review-fact', { action: 'reject', factId: id, reason: BLANK_ON_PAGE_REASON });
      const blank = structuredClone(factOf(name));
      assert.deepEqual(await chain.route('review-fact', { action: 'approve', factId: id }), { ok: false, code: 'no_value' });
      assert.deepEqual(factOf(name), blank);
      assert.notDeepEqual(blank, decided);
      chain.assertClean();
    });
  });

  it('an advisor blank stays told apart from a line the reader found blank, in every reader downstream', async () => {
    await step('#1220: advisor blank vs reader blank downstream', async () => {
      const readerBlank = readerFact('noa.line_31260_canada_employment_amount', { extractedValue: '', extractionState: 'blank', holdReason: BLANK_LINE_SENTENCE });
      await chain.drain();
      const advisorName = EMPTY_NOTES[3]!;
      assert.equal((await chain.route('review-fact', { action: 'reject', factId: String(factOf(advisorName).id), reason: BLANK_ON_PAGE_REASON })).ok, true);
      const advisor = factOf(advisorName);
      const reader = chain.factsOf(noticeId).find((fact) => fact.id === readerBlank)!;
      // stored: the advisor's is a sealed decision with its own reason, the reading untouched; the reader's is an undecided outcome
      assert.deepEqual([advisor.status, advisor.rejectReason, advisor.extractionState ?? null, typeof advisor.reviewSeal], ['REJECTED', BLANK_ON_PAGE_REASON, null, 'string']);
      assert.deepEqual([reader.status, reader.rejectReason ?? null, reader.extractionState, reader.reviewSeal ?? null], ['PENDING', null, 'blank', null]);
      // Check answers: the advisor's is a decided row that says so; the reader's is no row at all
      const { listed } = paneRows(asPane());
      assert.equal(rowDecidedWords([listed.find((fact: Row) => fact.id === advisor.id) as never]), 'Blank on the page');
      assert.equal(listed.some((fact: Row) => fact.id === readerBlank), false);
      // check queue and the clients list: neither is a value still to check, each for its own reason
      const toCheck = (fact: Row) => fact.status === 'PENDING' && isValueToCheck(fact);
      assert.deepEqual([toCheck(advisor), toCheck(reader)], [false, false]);
      assert.deepEqual(PENDING_TO_CHECK.and[0], { status: { eq: 'PENDING' } });
      // the client's page: neither is a figure, and neither shows as held
      assert.deepEqual([judgeFact({ ...advisor, holdReason: advisor.holdReason ?? null } as never, SEAL_KEY), judgeFact({ ...reader } as never, SEAL_KEY)], [undefined, undefined]);
      // the answer key (the replay): neither is an approved value
      assert.deepEqual(answerKey([advisor, reader].map((fact) => ({ fieldName: String(fact.fieldName), status: String(fact.status), extractedValue: (fact.extractedValue as string) ?? null, editedValue: (fact.editedValue as string) ?? null }))), []);
      // the chat: neither is a value, and neither waits for review
      const before = await chain.askChat(personId);
      assert.equal(before.ok, true);
      assert.equal(before.values.some((value) => value.title.includes('42800') || value.title.includes('61500') || value.title.includes('31260')), false);
      const pendingNow = before.pendingCount;
      // the other three notes still wait; deciding one more takes the count down by one, the reader's blank never counts
      assert.equal(pendingNow, chain.factsOf(noticeId).filter((fact) => fact.status === 'PENDING' && fact.extractionState !== 'blank').length + chain.factsOf(chain.rows('extractedDocuments')[0]!.id as string).filter((fact) => fact.status === 'PENDING').length);
      chain.assertClean();
    });
  });
});
