// #1371 client notes from the chat: the rules a note keeps (text only, a length cap, never a SIN), the client page's
// Notes section and its Save note (page only, behind the page key), "what notes do we have" in the chat, the Client
// page opened with the Add note box filled in, and add_client_note in two calls where the chat app shows no pages.
// Demo mode saves into the demo list; with the CRM, notes are read through the CRM readers and adding isn't connected.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePageToolCall } from '../src/pages.ts';
import { issuePageKey, secretFor } from '../src/page-key.ts';
import { handleToolCall } from '../src/tools.ts';
import { crmClientSource, NOTE_MAX_LENGTH, NOTES_SENT, NOTES_UNREAD, openClient, readNotes, type ClientProfile } from '../src/pages-data/client.ts';
import { addNoteFromChat, checkNote, NOTE_CODE_EXPIRED, NOTE_CODE_USED, NOTE_NO_PAGE, NOTE_CODE_TTL_MS, NOTE_EMPTY, NOTE_ON_PAGE, NOTE_SIN, NOTE_WRONG_CONFIRM, NOTES_NOT_CONNECTED, noteDraft, noteTooLong } from '../src/pages-data/notes.ts';
import { demoNotesFor, recordDemoNote, resetDemoNotes } from '../src/demo/notes.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../src/ui/demo/client.ts';
import { CLIENT_PAGE, CLIENT_PAGE_URI, SAVE_NOTE_TOOL, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { answerData, contextFor, DEMO, fakeId, openerResult, runPage, sinForms, startFakeCrm, startStdio, STATE_DIR, withDemoEnv, type ToolCall } from './page-harness.ts';

const SECRET = secretFor(STATE_DIR);
const demo = () => contextFor('http://127.0.0.1:9', true);
const json = async (name: string, args: Record<string, unknown>, context = demo()): Promise<Record<string, unknown>> =>
  JSON.parse((await handleToolCall(name, args, context)).content[0].text) as Record<string, unknown>;
const keyed = (args: Record<string, unknown>) => ({ ...args, pageToken: issuePageKey(SECRET, CLIENT_PAGE_URI, Date.now()) });
const weiNotes = () => demoNotesFor(DEMO_IDS.wei).map((note) => (note.bodyV2 as { markdown: string }).markdown);

test('a note is text only, at most 1,000 characters and never holds a SIN', () => {
  assert.deepEqual(checkNote('  Called about RRSP\r\nwill send the slip\u0007  '), { ok: true, text: 'Called about RRSP\nwill send the slip' });
  assert.deepEqual(checkNote('   '), { ok: false, message: NOTE_EMPTY });
  assert.deepEqual(checkNote(42), { ok: false, message: NOTE_EMPTY });
  assert.deepEqual(checkNote('a'.repeat(NOTE_MAX_LENGTH)), { ok: true, text: 'a'.repeat(NOTE_MAX_LENGTH) });
  assert.deepEqual(checkNote('a'.repeat(NOTE_MAX_LENGTH + 1)), { ok: false, message: noteTooLong(NOTE_MAX_LENGTH + 1) });
  assert.equal(noteTooLong(1001), 'A note holds at most 1,000 characters; this one has 1,001. Nothing was saved.');
  for (const sin of sinForms()) assert.deepEqual(checkNote(`Called, her number is ${sin} for the form`), { ok: false, message: NOTE_SIN }, sin);
  // a phone number and an amount are not a SIN
  assert.equal(checkNote('Call back at 604-555-0142 about the $61,480 total').ok, true);
});

test('demo: Save note on the client page saves the note, dated, via chat, newest first; a model call without the key is refused', async () => {
  resetDemoNotes();
  try {
    const refused = await handlePageToolCall([CLIENT_PAGE], SAVE_NOTE_TOOL, { clientId: DEMO_IDS.wei, kind: 'person', text: 'Called about RRSP' }, demo());
    assert.equal(refused.isError, true);
    assert.deepEqual(weiNotes(), ['Asked how much RRSP room is left for next year.'], 'nothing saved without the page key');
    const sin = await handlePageToolCall([CLIENT_PAGE], SAVE_NOTE_TOOL, keyed({ clientId: DEMO_IDS.wei, kind: 'person', text: `SIN ${sinForms()[1]}` }), demo());
    assert.deepEqual(sin.structuredContent, { saved: false, message: NOTE_SIN });
    const saved = await handlePageToolCall([CLIENT_PAGE], SAVE_NOTE_TOOL, keyed({ clientId: DEMO_IDS.wei, kind: 'person', text: 'Called about RRSP' }), demo());
    const data = saved.structuredContent as { saved: boolean; message: string; notes: { items: Array<{ text: string; viaChat: boolean; date: string }>; total: number } };
    assert.equal(data.saved, true);
    assert.equal(data.message, 'Note saved. Demo: only this list changed, nothing in WealFlow.');
    assert.equal(data.notes.total, 2);
    assert.deepEqual(data.notes.items.map((note) => [note.text, note.viaChat]), [['Called about RRSP', true], ['Asked how much RRSP room is left for next year.', false]]);
    assert.match(data.notes.items[0].date, /^[A-Z][a-z]+ \d{1,2}, \d{4}$/);
    const page = await openClient(DEMO_CLIENT_SOURCE, 'Wei Chen');
    assert.equal(page.view === 'client' && page.client.notes?.items[0].text, 'Called about RRSP', 'the client page shows it');
    const unknown = await handlePageToolCall([CLIENT_PAGE], SAVE_NOTE_TOOL, keyed({ clientId: fakeId('0bad0001'), kind: 'person', text: 'x' }), demo());
    assert.equal((unknown.structuredContent as { saved: boolean }).saved, false);
  } finally {
    resetDemoNotes();
  }
});

test('"what notes do we have on Wei" lists them newest first in the chat', async () => {
  resetDemoNotes();
  try {
    await withDemoEnv(true, async () => {
      const before = await json('client_notes', { client: 'Wei Chen' });
      assert.equal(before.message, 'Wei Chen has 1 note, newest first. November 18, 2026: Asked how much RRSP room is left for next year.');
      await DEMO_CLIENT_SOURCE.addNote?.('person', DEMO_IDS.wei, 'Sent the RRSP slip');
      const after = await json('client_notes', { client: 'Wei Chen' });
      assert.equal(after.total, 2);
      assert.deepEqual((after.notes as Array<{ text: string }>).map((note) => note.text), ['Sent the RRSP slip', 'Asked how much RRSP room is left for next year.']);
      assert.match(String(after.message), /^Wei Chen has 2 notes, newest first\. [A-Z][a-z]+ \d{1,2}, \d{4} \(via chat\): Sent the RRSP slip \| November 18/);
      assert.equal((await json('client_notes', { client: 'Amy Chen' })).message, 'Amy Chen has no notes yet.');
    });
  } finally {
    resetDemoNotes();
  }
});

test('the client opener asked to add a note fills the Add note box and saves nothing; a SIN note is not filled in', async () => {
  resetDemoNotes();
  try {
    await withDemoEnv(true, async () => {
      const opened = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Chen', note: ' called about RRSP ' }, demo());
      assert.equal((opened.structuredContent as { draft?: string }).draft, 'called about RRSP');
      assert.ok(opened.content[0].text.endsWith(NOTE_ON_PAGE));
      assert.equal(weiNotes().length, 1, 'opening saves nothing');
      const sin = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Chen', note: `SIN ${sinForms()[2]}` }, demo());
      assert.equal((sin.structuredContent as { draft?: string }).draft, undefined);
      assert.ok(sin.content[0].text.endsWith(NOTE_SIN));
      const plain = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Wei Chen' }, demo());
      assert.equal((plain.structuredContent as { draft?: string }).draft, undefined);
    });
  } finally {
    resetDemoNotes();
  }
});

test('add_client_note: the first call names the client and note and saves nothing; only the confirm code for that note saves', async () => {
  resetDemoNotes();
  try {
    const config = demo().config;
    const ask = { client: 'Wei Chen', note: 'Called about RRSP' };
    const first = await addNoteFromChat(config, ask, SECRET, DEMO);
    assert.equal(first.saved, false);
    assert.equal(first.confirmNeeded, true);
    assert.match(first.message, /^This would add a note to Wei Chen: "Called about RRSP"\. Ask the advisor to confirm and wait for their answer\./);
    assert.match(first.message, /Nothing was saved yet\.$/);
    assert.equal(weiNotes().length, 1, 'the first call saved nothing');
    const code = String(first.confirm);
    assert.deepEqual(await addNoteFromChat(config, { ...ask, note: 'Called about TFSA', confirm: code }, SECRET, DEMO), { saved: false, message: NOTE_WRONG_CONFIRM }, 'bound to the note text');
    assert.deepEqual(await addNoteFromChat(config, { ...ask, client: 'Lin Chen', confirm: code }, SECRET, DEMO), { saved: false, message: NOTE_WRONG_CONFIRM }, 'bound to the client');
    assert.deepEqual(await addNoteFromChat(config, { ...ask, confirm: fakeId('0bad0002') }, SECRET, DEMO), { saved: false, message: NOTE_WRONG_CONFIRM });
    assert.deepEqual(await addNoteFromChat(config, { ...ask, confirm: code }, Buffer.alloc(32, 7), DEMO), { saved: false, message: NOTE_WRONG_CONFIRM }, 'another install');
    const late = Date.now() + NOTE_CODE_TTL_MS + 1000;
    assert.deepEqual(await addNoteFromChat(config, { ...ask, confirm: code }, SECRET, DEMO, late), { saved: false, message: NOTE_CODE_EXPIRED });
    assert.equal(weiNotes().length, 1);
    assert.deepEqual(await addNoteFromChat(config, { ...ask, note: `x ${sinForms()[0]}` }, SECRET, DEMO), { saved: false, message: NOTE_SIN });
    const second = await addNoteFromChat(config, { ...ask, confirm: code }, SECRET, DEMO);
    assert.equal(second.saved, true);
    assert.equal(second.message, 'Saved the note on Wei Chen, dated today, via chat. Demo: only this list changed, nothing in WealFlow.');
    assert.deepEqual(weiNotes(), ['Asked how much RRSP room is left for next year.', 'Called about RRSP']);
    // #1376 review: a code saves once
    assert.deepEqual(await addNoteFromChat(config, { ...ask, confirm: code }, SECRET, DEMO), { saved: false, message: NOTE_CODE_USED });
    assert.equal(weiNotes().length, 2, 'not saved twice');
  } finally {
    resetDemoNotes();
  }
});

test('where the chat app shows pages, add_client_note is not listed and a call is refused; without pages it is; client_notes is in both', async () => {
  const shows = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  const plain = startStdio({ WEALFLOW_MCP_DEMO: '1' });
  try {
    await shows.initialize();
    const names = ((await shows.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    assert.ok(names.includes(SHOW_CLIENT_TOOL) && names.includes('client_notes'));
    assert.ok(!names.includes('add_client_note'), 'not offered to the model where pages show');
    const refused = await shows.request('tools/call', { name: 'add_client_note', arguments: { client: 'Wei Chen', note: 'Called about RRSP' } });
    assert.deepEqual(refused.error, { code: -32601, message: 'Unknown tool "add_client_note"' });
    await plain.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const plainNames = ((await plain.request('tools/list')).result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    assert.ok(plainNames.includes('add_client_note') && plainNames.includes('client_notes'));
    assert.ok(!plainNames.includes(SAVE_NOTE_TOOL), 'the page-only save is never the model\'s');
  } finally {
    shows.stop();
    plain.stop();
  }
});

// ---------- with the CRM ----------

const WEI = fakeId('71000001');
const crmData = () => ({
  people: [{ id: WEI, name: { firstName: 'Wei', lastName: 'Chen' }, city: 'Burnaby' }],
  companies: [],
  extractedDocuments: [],
  noteTargets: [
    { id: fakeId('71000011'), noteId: fakeId('71000021'), targetPersonId: WEI },
    { id: fakeId('71000012'), noteId: fakeId('71000022'), targetPersonId: WEI },
    { id: fakeId('71000013'), noteId: fakeId('71000023'), targetPersonId: fakeId('71000002') },
  ],
  notes: [
    { id: fakeId('71000021'), title: 'Meeting', bodyV2: { markdown: `Older: sent ${sinForms()[1]} by mistake` }, createdAt: '2026-10-02T16:00:00.000Z' },
    { id: fakeId('71000022'), title: 'Note via chat', bodyV2: { markdown: 'Newer note' }, createdAt: '2026-12-01T16:00:00.000Z' },
    { id: fakeId('71000023'), title: 'Someone else', bodyV2: { markdown: 'Not Wei' }, createdAt: '2026-12-02T16:00:00.000Z' },
  ],
});

test('with the CRM: notes are read newest first through the CRM readers, masked; adding is not connected and sends nothing', async () => {
  const crm = await startFakeCrm(crmData());
  try {
    await withDemoEnv(false, async () => {
      const context = contextFor(crm.url);
      const listed = await json('client_notes', { client: 'Wei Chen' }, context);
      assert.deepEqual((listed.notes as Array<{ text: string; viaChat: boolean }>).map((note) => [note.text, note.viaChat]), [['Newer note', true], ['Older: sent ***-***-*** by mistake', false]]);
      assert.ok(crm.urls.some((url) => url.startsWith('/rest/noteTargets?') && url.includes('order_by=createdAt%5BDescNullsLast%5D')), 'the newest links first');
      assert.ok(crm.urls.some((url) => url.startsWith('/rest/notes?')));
      const asked = crm.urls.length;
      assert.deepEqual(await json('add_client_note', { client: 'Wei Chen', note: 'Called about RRSP' }, context), { saved: false, message: NOTES_NOT_CONNECTED });
      const page = await handlePageToolCall([CLIENT_PAGE], SAVE_NOTE_TOOL, keyed({ clientId: WEI, kind: 'person', text: 'Called about RRSP' }), context);
      assert.deepEqual(page.structuredContent, { saved: false, message: NOTES_NOT_CONNECTED });
      // the Client opener asked to fill in a note says the same and fills in nothing
      assert.deepEqual(noteDraft(crmClientSource(context.config), 'Called about RRSP'), { said: NOTES_NOT_CONNECTED });
      assert.equal(crm.urls.slice(asked).filter((url) => url.startsWith('/rest/notes')).length, 0, 'adding read no notes');
      assert.ok(crm.methods.every((method) => method === 'GET'), 'only reads');
    });
  } finally {
    await crm.stop();
  }
});

test('with the CRM: a notes read that fails says the notes could not be read, and the client page still opens', async () => {
  const crm = await startFakeCrm({ ...crmData(), noteTargets: undefined });
  try {
    const source = crmClientSource(contextFor(crm.url).config);
    assert.deepEqual(await readNotes(source, 'person', WEI), { items: [], total: 0, canAdd: false, error: NOTES_UNREAD });
    const listed = await withDemoEnv(false, () => json('client_notes', { client: 'Wei Chen' }, contextFor(crm.url)));
    assert.equal(listed.message, `Wei Chen: ${NOTES_UNREAD}`);
    // the client page opens with everything else, and the one line in the Notes section
    const down = { ...DEMO_CLIENT_SOURCE, notes: async () => { throw new Error('CRM request to /rest/noteTargets failed with status 500'); } };
    const page = await openClient(down, 'Wei Chen');
    assert.equal(page.view, 'client');
    assert.ok(page.view === 'client' && page.client.documents.length > 0 && page.client.sections.length > 0);
    assert.deepEqual(page.view === 'client' && page.client.notes, { items: [], total: 0, canAdd: true, error: NOTES_UNREAD });
  } finally {
    await crm.stop();
  }
});

// ---------- the page ----------

const note = (n: number, viaChat = false) => ({ id: fakeId(`7200000${n}`), text: `Note ${n}`, date: `December ${n}, 2026`, viaChat });
const profile = (notes: Partial<NonNullable<ClientProfile['notes']>>): ClientProfile => ({
  id: WEI, kind: 'person', name: 'Wei Chen', details: ['Person'], waiting: 0, documents: [], sections: [],
  notes: { items: [], total: 0, canAdd: true, ...notes },
});
const saveAnswer = (call: ToolCall) => (call.name === SAVE_NOTE_TOOL
  ? answerData({ saved: true, message: 'Note saved. Demo: only this list changed, nothing in WealFlow.', notes: { items: [note(9, true), note(5)], total: 2, canAdd: true } })
  : answerData({}));
const notesText = (run: ReturnType<typeof runPage>) => run.page.all().filter((node) => node.className === 'note').map((node) => node.textContent);

test('page: notes show three at a time, newest first; Add note opens the box with focus; only Save note saves, and the list redraws', async () => {
  const items = [note(5, true), note(4), note(3), note(2), note(1)];
  const run = runPage(CLIENT_PAGE, saveAnswer, openerResult({ view: 'client', client: profile({ items, total: 5 }) }));
  await run.settle();
  assert.deepEqual(notesText(run), ['Note 5December 5, 2026 · via chat', 'Note 4December 4, 2026', 'Note 3December 3, 2026']);
  run.button('Show older notes').click();
  await run.settle();
  assert.equal(notesText(run).length, 5);
  run.button('Add note').click();
  await run.settle();
  assert.ok(run.control('note-text').focused, 'focus in the box');
  assert.equal(run.calls.length, 0, 'nothing saved before Save note');
  run.control('note-text').type('Called about RRSP');
  run.button('Save note').click();
  await run.settle();
  assert.deepEqual(run.calls.map((call) => [call.name, call.arguments.text, call.arguments.clientId, call.arguments.kind]), [[SAVE_NOTE_TOOL, 'Called about RRSP', WEI, 'person']]);
  assert.deepEqual(notesText(run), ['Note 9December 9, 2026 · via chat', 'Note 5December 5, 2026']);
  assert.ok(run.button('Add note').focused, 'focus back on Add note');
  assert.ok(run.page.textContent.includes('Note saved.'));
});

test('page: opened with a note from the chat, the box is filled in with focus; a refused save keeps the text; Cancel saves nothing', async () => {
  const refuse = (call: ToolCall) => answerData({ saved: false, message: call.name === SAVE_NOTE_TOOL ? NOTE_SIN : '' });
  const run = runPage(CLIENT_PAGE, refuse, openerResult({ view: 'client', client: profile({}), draft: 'called about RRSP' }));
  await run.settle();
  const box = run.control('note-text');
  assert.equal(box.value, 'called about RRSP');
  assert.ok(box.focused, 'focus in the box once it is on the page');
  assert.ok(box.scrolled, 'and scrolled into view');
  assert.equal(run.calls.length, 0);
  run.button('Save note').click();
  await run.settle();
  assert.equal(run.control('note-text').value, 'called about RRSP', 'the text stays to fix');
  assert.ok(run.page.textContent.includes(NOTE_SIN));
  run.button('Cancel').click();
  await run.settle();
  assert.equal(run.calls.length, 1);
  assert.ok(run.page.textContent.includes('No notes yet.'));
});

test('page: with the CRM there is no Add note, a line says adding isn\'t connected, and a failed read says so in place', async () => {
  const run = runPage(CLIENT_PAGE, () => answerData({}), openerResult({ view: 'client', client: profile({ canAdd: false, error: NOTES_UNREAD }) }));
  await run.settle();
  assert.ok(!run.buttons().some((button) => button.textContent === 'Add note'));
  assert.ok(run.page.textContent.includes('Adding notes from the chat isn’t connected yet.'));
  assert.ok(run.page.textContent.includes(NOTES_UNREAD));
  assert.ok(!run.page.textContent.includes('No notes yet.'));
});

// ---------- #1376 review ----------

test('a SIN across the 1,000-character cut is hidden whole: no digit of it shows, in any form or place', async () => {
  for (const sin of sinForms()) {
    for (let before = 1; before < sin.length; before += 1) {
      // the cut falls after `before` characters of the number
      const body = `${'x '.repeat(NOTE_MAX_LENGTH)}`.slice(0, NOTE_MAX_LENGTH - before - 1) + ` ${sin} tail`;
      const source = { ...DEMO_CLIENT_SOURCE, addNote: undefined, notes: async () => ({ records: [{ id: fakeId('73000001'), title: 'Long', bodyV2: { markdown: body }, createdAt: '2026-12-01T16:00:00.000Z' }], total: 1 }) };
      const list = await readNotes(source, 'person', DEMO_IDS.wei);
      assert.equal(list.items.length, 1);
      assert.doesNotMatch(list.items[0].text, /\p{Nd}/u, `${JSON.stringify(sin)} cut after ${before}`);
    }
  }
});

test('in a chat with no pages, the opener given a note points to add_client_note', async () => {
  await withDemoEnv(true, async () => {
    const opened = await CLIENT_PAGE.opener.handler({ client: 'Wei Chen', note: 'called about RRSP' }, demo());
    assert.ok(opened.textWithoutPage?.endsWith(NOTE_NO_PAGE));
    assert.ok(!opened.textWithoutPage?.includes(NOTE_ON_PAGE));
    assert.ok(opened.text.endsWith(NOTE_ON_PAGE), 'with pages, the box');
  });
});

test('a name that matches several clients: notes, adding and the opener with a note all ask which one, and save nothing', async () => {
  resetDemoNotes();
  try {
    await withDemoEnv(true, async () => {
      const listed = await json('client_notes', { client: 'Chen' });
      assert.match(String(listed.message), /Wei Chen/);
      assert.match(String(listed.message), /Lin Chen/);
      assert.deepEqual(listed.notes, []);
      const added = await addNoteFromChat(demo().config, { client: 'Chen', note: 'Called' }, SECRET, DEMO);
      assert.equal(added.saved, false);
      assert.equal(added.confirm, undefined, 'no code for an unclear client');
      assert.equal(added.message, listed.message);
      const opened = await handlePageToolCall([CLIENT_PAGE], SHOW_CLIENT_TOOL, { client: 'Chen', note: 'Called' }, demo());
      assert.equal((opened.structuredContent as { view: string }).view, 'pick');
      assert.ok(opened.content[0].text.endsWith('No note was filled in: once the client is picked, ask again.'));
      assert.equal(weiNotes().length, 1);
    });
  } finally {
    resetDemoNotes();
  }
});

const CUT = 'The newest 20 of 25; the rest are in WealFlow.';
test('more notes than are sent: the chat and the page say the newest 20 of how many, the rest are in WealFlow', async () => {
  resetDemoNotes();
  try {
    for (let n = 1; n <= 24; n += 1) recordDemoNote(DEMO_IDS.wei, `Call ${n}`, new Date(Date.UTC(2026, 11, 1, 12, n)));
    await withDemoEnv(true, async () => {
      const listed = await json('client_notes', { client: 'Wei Chen' });
      assert.equal((listed.notes as unknown[]).length, NOTES_SENT);
      assert.equal(listed.total, 25);
      assert.match(String(listed.message), new RegExp(`^Wei Chen has 25 notes, newest first\\. ${CUT} December 1, 2026 \\(via chat\\): Call 24 \\|`));
    });
    const page = await openClient(DEMO_CLIENT_SOURCE, 'Wei Chen');
    const run = runPage(CLIENT_PAGE, () => answerData({}), openerResult({ view: 'client', client: page.view === 'client' ? page.client : undefined }));
    await run.settle();
    assert.ok(run.page.textContent.includes('Notes · 25'));
    assert.ok(run.page.textContent.includes(CUT));
  } finally {
    resetDemoNotes();
  }
});
