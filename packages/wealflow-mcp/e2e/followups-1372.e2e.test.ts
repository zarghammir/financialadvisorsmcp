// #1372 follow-ups, tests only, and #1402's wording. On the made-up demo family (Chen) and a fake CRM. Ways this could fail:
// - Match: the file call takes its document from `document` (the load's field) instead of `documentId`, so a page's
//   key files a different document when the page's own id rides along in `document`
// - client notes: N in "the newest 20 of N" is the notes read, not the CRM's own count of the client's notes
// - client notes: the 20 sent are not the newest 20, or not newest first
// - the waiting-count notes point to "Check answers" without saying it is WealFlow's, not the chat's Check values page
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall, type PageToolResult } from '../src/pages.ts';
import { handleToolCall } from '../src/tools.ts';
import { PART_COUNT_NOTE, SERVER_COUNT_NOTE } from '../src/crm.ts';
import { resetDemoCreated, demoFilingOf } from '../src/demo/created.ts';
import { DEMO_CLIENT_DOCUMENTS, DEMO_IDS, DEMO_NO_CLIENT_NOA } from '../src/ui/demo/client.ts';
import { crmClientSource, NOTES_READ, NOTES_SENT, readNotes, type ClientProfile } from '../src/pages-data/client.ts';
import { CLIENT_PAGE } from '../src/ui/pages/client.ts';
import { MATCH_FILE_TOOL, MATCH_OPEN_TOOL, MATCH_OTHER_DOCUMENT, MATCH_PAGE } from '../src/ui/pages/match.ts';
import { answerData, contextFor, fakeId, keyOf, openerResult, runPage, startFakeCrm, withDemoEnv } from './page-harness.ts';

// ---------- Match: the file call's subject is its documentId ----------

const demo = () => contextFor('http://127.0.0.1:9', true);
const match = (name: string, args: Record<string, unknown>) => handlePageToolCall([MATCH_PAGE], name, args, demo());
const filed = (result: PageToolResult): boolean | undefined => (result.structuredContent as { filed?: boolean }).filed;

// The refusal: an error with only the fixed words, and nothing of the other document or its client in it.
const assertRefused = (result: PageToolResult, leaks: readonly string[]): void => {
  assert.equal(result.isError, true, String(result.content[0]?.text));
  assert.deepEqual(result.content, [{ type: 'text', text: MATCH_OTHER_DOCUMENT }]);
  assert.deepEqual(result.structuredContent, { message: MATCH_OTHER_DOCUMENT });
  const all = JSON.stringify(result);
  for (const leak of leaks) assert.ok(!all.includes(leak), `the refusal names nothing of the other document (${leak.slice(0, 4)})`);
};

test('#1372 Match: a file call is for its documentId; the page\'s own id sent as `document` does not file another document', async () => {
  resetDemoCreated();
  try {
    await withDemoEnv(true, async () => {
      const noa = String(DEMO_NO_CLIENT_NOA.id);
      const found = DEMO_CLIENT_DOCUMENTS.find((document) => document.owner === DEMO_IDS.lin && document.status === 'READY');
      assert.ok(found !== undefined);
      const linT1 = String(found.id);

      // the page for the notice (on no client), with Lin's return as the file call's documentId
      const noaKey = keyOf(await match(MATCH_OPEN_TOOL, { document: noa }));
      assertRefused(await match(MATCH_FILE_TOOL, { document: noa, documentId: linT1, clientKind: 'person', clientId: DEMO_IDS.lin, pageToken: noaKey }), ['Lin', DEMO_IDS.lin, linT1]);

      // the page for Lin's return (already on her), with the notice as documentId and the client WealFlow suggests for
      // it: read from `document`, this key would file the notice on Wei
      const linKey = keyOf(await match(MATCH_OPEN_TOOL, { document: linT1 }));
      assertRefused(await match(MATCH_FILE_TOOL, { document: linT1, documentId: noa, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: linKey }), ['Wei', DEMO_IDS.wei, noa]);
      assert.equal(demoFilingOf(noa), undefined, 'the notice is filed on no one');
      assert.equal(demoFilingOf(linT1), undefined);

      // the notice's own page files the notice by its documentId, whatever `document` says
      const own = await match(MATCH_FILE_TOOL, { document: linT1, documentId: noa, clientKind: 'person', clientId: DEMO_IDS.wei, pageToken: noaKey });
      assert.equal(filed(own), true, String(own.content[0].text));
      assert.equal(demoFilingOf(noa)?.clientId, DEMO_IDS.wei);
    });
  } finally {
    resetDemoCreated();
  }
});

// ---------- client notes: "The newest 20 of N", N from the CRM's own count ----------

const WEI = fakeId('77000001');
const OTHER = fakeId('77000002');
// more notes than the server reads (NOTES_READ), so the count can only come from the CRM's totalCount
const N = NOTES_READ + 30;
const at = (n: number): string => new Date(Date.UTC(2026, 10, 2, 16, n)).toISOString();
const noteId = (n: number): string => fakeId(`75${String(n).padStart(6, '0')}`);
// a mixed order in the data, so newest first comes from the reads and the sort, not from the data
const mixed = Array.from({ length: N }, (_, index) => ((index * 7) % N) + 1);
const crmData = () => ({
  people: [{ id: WEI, name: { firstName: 'Wei', lastName: 'Chen' }, city: 'Burnaby' }, { id: OTHER, name: { firstName: 'Ana', lastName: 'Ruiz' }, city: 'Surrey' }],
  companies: [],
  extractedDocuments: [],
  noteTargets: [
    ...mixed.map((n) => ({ id: fakeId(`76${String(n).padStart(6, '0')}`), noteId: noteId(n), targetPersonId: WEI, createdAt: at(n) })),
    // the newest note of all is on someone else: not shown, not counted
    { id: fakeId('76999999'), noteId: noteId(N + 1), targetPersonId: OTHER, createdAt: at(N + 1) },
  ],
  notes: [
    ...mixed.map((n) => ({ id: noteId(n), title: 'Meeting', bodyV2: { markdown: `Call ${n}` }, createdAt: at(n) })),
    { id: noteId(N + 1), title: 'Meeting', bodyV2: { markdown: 'Not Wei' }, createdAt: at(N + 1) },
  ],
});
const NEWEST = Array.from({ length: NOTES_SENT }, (_, index) => `Call ${N - index}`);
const CUT = `The newest ${NOTES_SENT} of ${N}; the rest are in WealFlow.`;

test('#1372 client notes: with more notes than are read, the chat and the page say the newest 20 of the CRM\'s own count, newest first', async () => {
  const crm = await startFakeCrm(crmData());
  try {
    const context = contextFor(crm.url);
    // the chat
    const listed = await withDemoEnv(false, async () => JSON.parse((await handleToolCall('client_notes', { client: 'Wei Chen' }, context)).content[0].text) as Record<string, unknown>);
    const texts = (listed.notes as Array<{ text: string }>).map((note) => note.text);
    assert.deepEqual(texts, NEWEST, 'the 20 newest, newest first');
    assert.equal(listed.total, N);
    assert.ok(String(listed.message).startsWith(`Wei Chen has ${N} notes, newest first. ${CUT} `), String(listed.message).slice(0, 120));
    assert.ok(!JSON.stringify(listed).includes('Not Wei'));
    // the server read fewer notes than the count it says: the count is the CRM's
    const targetsRead = crm.urls.filter((url) => url.startsWith('/rest/noteTargets?'));
    assert.ok(targetsRead.length > 0 && targetsRead.every((url) => url.includes(`limit=${NOTES_READ}`) && url.includes('order_by=createdAt%5BDescNullsLast%5D')));

    // the page, from the same read
    const notes = await readNotes(crmClientSource(context.config), 'person', WEI);
    assert.deepEqual([notes.items.length, notes.total], [NOTES_SENT, N]);
    const profile: ClientProfile = { id: WEI, kind: 'person', name: 'Wei Chen', details: ['Person'], waiting: 0, documents: [], sections: [], notes };
    const run = runPage(CLIENT_PAGE, () => answerData({}), openerResult({ view: 'client', client: profile }));
    await run.settle();
    assert.ok(run.page.textContent.includes(`Notes · ${N}`));
    assert.ok(run.page.textContent.includes(CUT));
    const shown = run.page.all().filter((node) => node.className === 'note').map((node) => node.textContent);
    assert.deepEqual(shown.map((text) => text.replace(/November.*$/, '')), NEWEST.slice(0, shown.length), 'the page starts at the newest');
  } finally {
    await crm.stop();
  }
});

// ---------- #1402: the waiting-count notes say whose Check answers ----------

test('#1402 the waiting-count notes point to WealFlow\'s Check answers, as the other notes do', () => {
  for (const note of [SERVER_COUNT_NOTE, PART_COUNT_NOTE]) assert.ok(note.endsWith(' WealFlow\'s Check answers shows the lines.'), note);
});
