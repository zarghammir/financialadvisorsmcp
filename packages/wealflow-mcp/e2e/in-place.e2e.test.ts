// #1406: a page button that only opens another page opens it in place, in the same frame, through the page's own tool
// call: no sentence goes to the chat. Each page runs on the stand-in DOM and chat app of page-harness.ts, and the chat
// app passes every tools/call to the real server in demo mode (the made-up Chen family), so the keys are the server's own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPIRED_TEXT, PAGE_TOKEN_ARG } from '../src/pages.ts';
import { DEMO_NOTE, pageHtml, type PageShell } from '../src/ui/frame/shell.ts';
import { BACK_WORDS } from '../src/ui/frame/in-place.ts';
import { DEMO_IDS } from '../src/ui/demo/client.ts';
import { CHECK_LOAD_TOOL, CHECK_OPEN_TOOL, CHECK_OTHER_CLIENT, CHECK_SAVE_TOOL } from '../src/ui/pages/check.ts';
import { CLIENT_PAGE, SHOW_CLIENT_TOOL } from '../src/ui/pages/client.ts';
import { EDIT_LOAD_TOOL, EDIT_OPEN_TOOL, EDIT_OTHER_CLIENT, EDIT_SAVE_TOOL } from '../src/ui/pages/edit.ts';
import { FAMILY_DATA_TOOL, FAMILY_OPEN_TOOL, FAMILY_PAGE } from '../src/ui/pages/family.ts';
import { MATCH_FILE_TOOL, MATCH_LOAD_TOOL, MATCH_OPEN_TOOL, MATCH_PAGE } from '../src/ui/pages/match.ts';
import { NEW_CLIENT_LOAD_TOOL, NEW_CLIENT_OPEN_TOOL, NEW_CLIENT_PAGE, NEW_CLIENT_SAVE_TOOL } from '../src/ui/pages/new-client.ts';
import { TODAY_LOAD_TOOL, TODAY_OPEN_TOOL, TODAY_PAGE } from '../src/ui/pages/today.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import type { PageDefinition } from '../src/ui/registry.ts';
import { keyOf, runPage, sinForms, startStdio, withDemoEnv, type ToolCall } from './page-harness.ts';

type Result = { content?: Array<{ text: string }>; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown>; isError?: boolean };
type Asked = { call: ToolCall; result: Result };

const until = async (what: string, ready: () => boolean, shown: () => string = () => ''): Promise<void> => {
  for (let waited = 0; waited < 8000 && !ready(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(ready(), `waited for ${what}; shown: ${shown()}`);
};

// The page as the model opened it, every tools/call of the page answered by the demo server. swap: a test's own answer
// for one tool, in place of the server's, now or later. sendInput: false for a chat app that never says what it opened the page with.
const openPage = async (definition: PageDefinition, opener: string, args: Record<string, unknown>, swap: (call: ToolCall) => Result | undefined = () => undefined, sendInput = true) => {
  const server = startStdio({ WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  await server.initialize();
  const opened = await server.call(opener, args);
  const asked: Asked[] = [];
  // a swap that answers later with nothing hands the call to the server then: a slow chat app
  const answer = (call: ToolCall) => Promise.resolve(swap(call)).then((own) => own ?? server.call(call.name, call.arguments)).then((result) => {
    asked.push({ call, result: result as Result });
    return result;
  });
  const run = runPage(definition, answer, opened, { message: {} }, {}, sendInput ? args : undefined);
  const text = () => run.page.textContent;
  await until('the page to load', () => text().length > 0 && !/Loading|Connecting/.test(text()));
  const press = async (label: string, then: string) => {
    run.button(label).click();
    await until(`"${then}" after ${label}`, () => text().includes(then) && !/Loading|Connecting/.test(text()));
  };
  return { ...run, server, asked, text, press, ownKey: keyOf(opened) };
};

// What every open in place must be: the page's own tool call opened it, with these words; each call the page then made
// carried the key that answer gave, never the key of the page under it; nothing went to the chat; Back is there.
// after: the tool the opened page calls next with its key; null for the client page, which shows its opener's answer.
const assertOpened = (run: Awaited<ReturnType<typeof openPage>>, opener: string, args: Record<string, unknown>, under: string, after: string | null): string => {
  const at = run.asked.findIndex((item) => item.call.name === opener);
  assert.ok(at >= 0, `${opener} was called by the page`);
  assert.deepEqual(JSON.parse(JSON.stringify(run.asked[at].call.arguments)), args, 'the opener gets the words the button stands for, and no key');
  const viewKey = keyOf(run.asked[at].result);
  assert.ok(viewKey !== 'undefined' && viewKey !== run.ownKey, 'the page opened in place has a key of its own');
  const next = run.asked.slice(at + 1).filter((item) => item.call.name === after);
  if (after !== null) assert.ok(next.length > 0, `the page opened in place called ${after}`);
  for (const item of next) {
    assert.equal(item.call.arguments[PAGE_TOKEN_ARG], viewKey, `${after} carried the key of the page opened in place`);
    assert.ok(!item.result.isError, `${after} was answered: ${JSON.stringify(item.result.content)}`);
  }
  assert.equal(run.messages('ui/message').length, 0, 'no sentence went to the chat');
  assert.ok(run.buttons().some((node) => node.textContent === `${BACK_WORDS}${under}`), `${BACK_WORDS}${under}`);
  return viewKey;
};

const goBack = async (run: Awaited<ReturnType<typeof openPage>>, under: string, shows: string) => {
  run.button(`${BACK_WORDS}${under}`).click();
  await until(`${under} back`, () => run.text().includes(shows), run.text);
  assert.ok(!run.buttons().some((node) => node.textContent === `${BACK_WORDS}${under}`), 'Back is gone with the page it closed');
};

test('Today: Open Check values opens Check values in place; Back shows Today again', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {});
  try {
    await run.press('Open Check values', '4 lines to check');
    assertOpened(run, CHECK_OPEN_TOOL, {}, 'Today', CHECK_LOAD_TOOL);
    assert.ok(run.page.all().some((node) => node.tagName === 'h1' && node.textContent === 'Check values'));
    await goBack(run, 'Today', 'Lines to check');
    assert.ok(run.buttons().some((node) => node.textContent === 'Open Check values'));
  } finally { run.server.stop(); }
});

test('Today: Match it opens Match in place, and from there Open client page opens the client over it; Back goes one page at a time', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {});
  try {
    await run.press('Match it', 'Documents with no client');
    assertOpened(run, MATCH_OPEN_TOOL, {}, 'Today', MATCH_LOAD_TOOL);
    await run.press('Match', 'File on Wei Chen');
    await run.press('File on Wei Chen', 'Filed on Wei Chen');
    await run.press('Open client page', 'Documents');
    assertOpened(run, SHOW_CLIENT_TOOL, { client: DEMO_IDS.wei }, 'Match', null);
    assert.ok(run.page.all().some((node) => node.tagName === 'h1' && node.textContent === 'Wei Chen'));
    await goBack(run, 'Match', 'Every read document is on a client.');
    await goBack(run, 'Today', 'Lines to check');
  } finally { run.server.stop(); }
});

test('Match: Open client page opens the client in place', async () => {
  const run = await openPage(MATCH_PAGE, MATCH_OPEN_TOOL, {});
  try {
    await run.press('Match', 'File on Wei Chen');
    await run.press('File on Wei Chen', 'Filed on Wei Chen');
    await run.press('Open client page', 'Documents');
    assertOpened(run, SHOW_CLIENT_TOOL, { client: DEMO_IDS.wei }, 'Match', null);
    await goBack(run, 'Match', 'Every read document is on a client.');
  } finally { run.server.stop(); }
});

test('Client: Family opens the family tree in place', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    await run.press('Family', 'Amy Chen');
    assertOpened(run, FAMILY_OPEN_TOOL, { clientId: DEMO_IDS.wei }, 'Client', FAMILY_DATA_TOOL);
    await goBack(run, 'Client', 'Edit details');
  } finally { run.server.stop(); }
});

test('Client: Edit details opens Edit in place, and its key opens only that client: another client\'s id is refused and shows nothing of theirs', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    await run.press('Edit details', 'Edit Wei Chen');
    const viewKey = assertOpened(run, EDIT_OPEN_TOOL, { client: DEMO_IDS.wei }, 'Client', EDIT_LOAD_TOOL);
    const other = await run.server.call(EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.lin, [PAGE_TOKEN_ARG]: viewKey });
    assert.equal(other.isError, true);
    assert.equal(other.content[0].text, EDIT_OTHER_CLIENT);
    assert.ok(!/Lin|1981|604-555/.test(JSON.stringify(other)), 'nothing of the other client');
    // the key of the page under it opens no Edit at all, not even for the same client
    const under = await run.server.call(EDIT_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.wei, [PAGE_TOKEN_ARG]: run.ownKey });
    assert.equal(under.isError, true);
    assert.ok(!/Wei|1979|604-555/.test(JSON.stringify(under)));
    assert.equal(run.asked.filter((item) => item.call.name.endsWith('_save')).length, 0, 'nothing saved without Save changes');
    await goBack(run, 'Client', 'Edit details');
  } finally { run.server.stop(); }
});

test('Client: Check opens Check values in place for that client only; the key refuses another client\'s lines', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    const check = run.buttons().find((node) => node.textContent.startsWith('Check '));
    assert.ok(check, 'Wei Chen has lines to check');
    await run.press(check.textContent, 'Check values');
    const viewKey = assertOpened(run, CHECK_OPEN_TOOL, { client: DEMO_IDS.wei }, 'Client', CHECK_LOAD_TOOL);
    assert.ok(run.text().includes('Wei Chen'));
    const other = await run.server.call(CHECK_LOAD_TOOL, { clientKind: 'person', clientId: DEMO_IDS.lin, [PAGE_TOKEN_ARG]: viewKey });
    assert.equal(other.isError, true);
    assert.equal(other.content[0].text, CHECK_OTHER_CLIENT);
    assert.ok(!/Lin|61,480|58,060/.test(JSON.stringify(other)), 'none of the other client\'s lines');
    await goBack(run, 'Client', 'Edit details');
  } finally { run.server.stop(); }
});

test('Family: a member opens their client page in place', async () => {
  const run = await openPage(FAMILY_PAGE, FAMILY_OPEN_TOOL, { client: 'Wei Chen' });
  try {
    const lin = run.buttons().find((node) => node.textContent.startsWith('LCLin Chen'));
    assert.ok(lin, run.buttons().map((node) => node.textContent).join(' | '));
    lin.click();
    await until('Lin\'s page', () => run.page.all().some((node) => node.tagName === 'h1' && node.textContent === 'Lin Chen'));
    assertOpened(run, SHOW_CLIENT_TOOL, { client: 'Lin Chen' }, 'Family', null);
    await goBack(run, 'Family', 'Amy Chen');
  } finally { run.server.stop(); }
});

test('Family: New client, for someone not in WealFlow, opens New client in place with the name filled in; nothing is made', async () => {
  const run = await openPage(FAMILY_PAGE, FAMILY_OPEN_TOOL, { client: 'Wei Chen' });
  try {
    run.button('+ Link a person').click();
    await until('the Link form', () => run.page.all().some((node) => node.attrs.id === 'link-name'));
    run.control('link-name').type('Zorblat Van Quisp');
    await run.press('Find', 'New client');
    await run.press('New client', 'Create client');
    assertOpened(run, NEW_CLIENT_OPEN_TOOL, { clientKind: 'person', lastName: 'Quisp', firstName: 'Zorblat Van' }, 'Family', NEW_CLIENT_LOAD_TOOL);
    assert.equal(run.asked.filter((item) => item.call.name === NEW_CLIENT_SAVE_TOOL).length, 0, 'nothing is made until Create client');
    await goBack(run, 'Family', 'Link a person');
  } finally { run.server.stop(); }
});

test('New client: Open client page, after Create client, opens the new client in place', async () => {
  const run = await openPage(NEW_CLIENT_PAGE, NEW_CLIENT_OPEN_TOOL, { firstName: 'Mei', lastName: 'Lam', city: 'Burnaby' });
  try {
    await run.press('Create client', 'Created Mei Lam');
    const made = run.asked.find((item) => item.call.name === NEW_CLIENT_SAVE_TOOL)?.result.structuredContent?.client as { id: string };
    await run.press('Open client page', 'No documents yet');
    assertOpened(run, SHOW_CLIENT_TOOL, { client: made.id }, 'New client', null);
    assert.ok(run.page.all().some((node) => node.tagName === 'h1' && node.textContent === 'Mei Lam'));
    await goBack(run, 'New client', '1 client matches that name');
  } finally { run.server.stop(); }
});

test('a page opened in place masks every SIN-shaped run, as its own page does', async () => {
  for (const sin of sinForms()) {
    const client = { id: DEMO_IDS.lin, kind: 'person', name: `Lin ${sin}`, details: ['Person', sin], waiting: 0, documents: [{ label: sin, note: sin }], sections: [] };
    const swap = (call: ToolCall): Result | undefined => (call.name === SHOW_CLIENT_TOOL
      ? { content: [{ type: 'text', text: 'x' } as never], structuredContent: { view: 'client', client }, _meta: { 'wealflow/pageToken': 'inplacezkey' } }
      : undefined);
    const run = await openPage(FAMILY_PAGE, FAMILY_OPEN_TOOL, { client: 'Wei Chen' }, swap);
    try {
      const lin = run.buttons().find((node) => node.textContent.startsWith('LCLin Chen'));
      assert.ok(lin);
      lin.click();
      await until('the page in place', () => run.text().includes(`${BACK_WORDS}Family`) && run.text().includes('Lin '));
      const digits = sin.replace(/\D/g, '');
      assert.ok(!run.text().includes(sin) && !run.text().replace(/\D/g, ' ').split(/\s+/).some((part) => part.length >= 3 && digits.includes(part)), `${sin}: ${run.text()}`);
    } finally { run.server.stop(); }
  }
});

test('every page that opens others in place still says once, outside the page region, that the demo family is made up', async () => {
  const pages = await withDemoEnv(true, async () => PAGES.map((page) => page.html()));
  const opening = pages.filter((html) => html.includes('window.wfInPlace = Object.freeze'));
  assert.equal(opening.length, 5, 'Today, Client, Family, New client and Match');
  for (const html of opening) {
    assert.equal(html.split(DEMO_NOTE).length - 1, 1, 'the note once');
    assert.ok(html.indexOf(DEMO_NOTE) < html.indexOf('<main id="page"'), 'the note sits above the page region an open in place replaces');
  }
});

// ---------- #1407 review: Back loads the page under it again, so it shows what is saved now ----------

const rowText = (run: Awaited<ReturnType<typeof openPage>>, words: string): string =>
  run.page.all().find((node) => node.tagName === 'li' && node.textContent.includes(words))?.textContent ?? '';
const stylesOn = (run: Awaited<ReturnType<typeof openPage>>): string[] => run.styles.filter((style) => style.media !== 'not all').map((style) => style.page);
// the page under it came back from its own opener, with a key of its own: not the key of the page it closes
const assertReloaded = (run: Awaited<ReturnType<typeof openPage>>, opener: string, closedKey: string, load: string | null) => {
  const again = run.asked.filter((item) => item.call.name === opener).at(-1);
  assert.ok(again, `${opener} was called again`);
  const freshKey = keyOf(again.result);
  assert.ok(freshKey !== 'undefined' && freshKey !== closedKey, 'a fresh key of its own');
  assert.equal(again.call.arguments[PAGE_TOKEN_ARG], undefined, 'the opener is called with no key');
  if (load !== null) assert.equal(run.asked.filter((item) => item.call.name === load).at(-1)?.call.arguments[PAGE_TOKEN_ARG], freshKey);
};

test('Back after approving a line in Check: Today says 3 lines, from the server, with its own fresh key; focus, bar, title and styles follow', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {});
  try {
    assert.deepEqual(stylesOn(run), [TODAY_OPEN_TOOL], 'only Today\'s own styles are on at the start');
    assert.ok(rowText(run, 'Lines to check').startsWith('4'));
    await run.press('Open Check values', '4 lines to check');
    const checkKey = assertOpened(run, CHECK_OPEN_TOOL, {}, 'Today', CHECK_LOAD_TOOL);
    assert.ok(run.button(`${BACK_WORDS}Today`).focused, 'focus goes to Back on open');
    assert.equal(run.bar.textContent, 'WealFlow · Check values');
    assert.equal(run.document.title, 'WealFlow · Check values');
    assert.deepEqual(stylesOn(run), [CHECK_OPEN_TOOL], 'only Check values\' styles are on');
    run.buttons().find((node) => node.textContent === 'Approve')?.click();
    await until('the approval', () => run.asked.some((item) => item.call.name === CHECK_SAVE_TOOL && !item.result.isError), run.text);
    await goBack(run, 'Today', 'Lines to check');
    await until('Today from the server', () => rowText(run, 'Lines to check').startsWith('3'), run.text);
    assertReloaded(run, TODAY_OPEN_TOOL, checkKey, TODAY_LOAD_TOOL);
    assert.equal(run.bar.textContent, 'WealFlow · Today');
    assert.equal(run.document.title, 'WealFlow · Today');
    assert.deepEqual(stylesOn(run), [TODAY_OPEN_TOOL]);
    await until('focus back on the button that left it', () => run.button('Open Check values').focused, run.text);
  } finally { run.server.stop(); }
});

test('Back after approving a client\'s only line: Client no longer offers Check 1 line', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    await run.press('Check 1 line', 'Check values');
    const checkKey = assertOpened(run, CHECK_OPEN_TOOL, { client: DEMO_IDS.wei }, 'Client', CHECK_LOAD_TOOL);
    run.buttons().find((node) => node.textContent === 'Approve')?.click();
    await until('the approval', () => run.asked.some((item) => item.call.name === CHECK_SAVE_TOOL && !item.result.isError), run.text);
    await goBack(run, 'Client', 'Edit details');
    assert.ok(!run.buttons().some((node) => node.textContent.startsWith('Check ')), run.buttons().map((node) => node.textContent).join(' | '));
    assertReloaded(run, SHOW_CLIENT_TOOL, checkKey, null);
  } finally { run.server.stop(); }
});

test('Back after Edit saved a new city: Client shows the new city, not the old one', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    assert.ok(run.text().includes('Burnaby'));
    await run.press('Edit details', 'Edit Wei Chen');
    const editKey = assertOpened(run, EDIT_OPEN_TOOL, { client: DEMO_IDS.wei }, 'Client', EDIT_LOAD_TOOL);
    run.control('f-city').type('Kelowna');
    run.button('Save changes').click();
    await until('the save', () => run.asked.some((item) => item.call.name === EDIT_SAVE_TOOL && item.result.structuredContent?.saved === true), run.text);
    await goBack(run, 'Client', 'Edit details');
    assert.ok(run.text().includes('Kelowna') && !run.text().includes('Burnaby'), run.text());
    assertReloaded(run, SHOW_CLIENT_TOOL, editKey, null);
  } finally { run.server.stop(); }
});

test('Back after Match filed the document: Today has no document left with no client match', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {});
  try {
    assert.ok(rowText(run, 'no client match').startsWith('1'));
    await run.press('Match it', 'Documents with no client');
    const matchKey = assertOpened(run, MATCH_OPEN_TOOL, {}, 'Today', MATCH_LOAD_TOOL);
    await run.press('Match', 'File on Wei Chen');
    await run.press('File on Wei Chen', 'Filed on Wei Chen');
    assert.ok(run.asked.some((item) => item.call.name === MATCH_FILE_TOOL && !item.result.isError));
    await goBack(run, 'Today', 'Lines to check');
    await until('Today from the server', () => rowText(run, 'no client match').startsWith('0'), run.text);
    assertReloaded(run, TODAY_OPEN_TOOL, matchKey, TODAY_LOAD_TOOL);
  } finally { run.server.stop(); }
});

test('while Back loads, the page says so; if it cannot load, it says why with Retry and never shows the numbers from before', async () => {
  let todayCalls = 0;
  let release: () => void = () => {};
  const swap = (call: ToolCall): Result | Promise<Result> | undefined => {
    if (call.name !== TODAY_OPEN_TOOL) return undefined;
    todayCalls += 1;
    if (todayCalls === 1) return new Promise<Result>((resolve) => { release = () => resolve({ isError: true, content: [{ type: 'text', text: 'WealFlow did not answer' } as never] }); });
    return undefined;
  };
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {}, swap as never);
  try {
    await run.press('Open Check values', '4 lines to check');
    run.button(`${BACK_WORDS}Today`).click();
    await until('the loading line', () => run.text().includes('Loading Today...'), run.text);
    assert.ok(!run.text().includes('Lines to check') && !run.text().includes('4 lines to check'), 'nothing from before while it loads');
    assert.ok(run.page.all().find((node) => node.tagName === 'p' && node.textContent === 'Loading Today...')?.focused, 'focus stays on the page while it loads');
    release();
    await until('the error', () => run.text().includes('Could not load Today again'), run.text);
    assert.ok(!run.text().includes('Lines to check'), 'no numbers from before');
    assert.ok(run.button('Retry').focused);
    run.button('Retry').click();
    await until('Today again', () => rowText(run, 'Lines to check').startsWith('4'), run.text);
  } finally { run.server.stop(); }
});

test('a page opened in place renews an expired key through its own opener, with its own words, never the page under it', async () => {
  let expiredOnce = false;
  const swap = (call: ToolCall): Result | undefined => {
    if (call.name !== EDIT_LOAD_TOOL || expiredOnce) return undefined;
    expiredOnce = true;
    return { isError: true, content: [{ type: 'text', text: EXPIRED_TEXT } as never], structuredContent: { pageKeyExpired: true }, _meta: { 'wealflow/pageKey': 'expired' } };
  };
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' }, swap);
  try {
    await run.press('Edit details', 'Edit Wei Chen');
    const opens = run.asked.filter((item) => item.call.name === EDIT_OPEN_TOOL);
    assert.equal(opens.length, 2, 'opened, then renewed through Edit\'s own opener');
    assert.deepEqual(JSON.parse(JSON.stringify(opens[1].call.arguments)), { client: DEMO_IDS.wei });
    assert.equal(run.asked.filter((item) => item.call.name === SHOW_CLIENT_TOOL).length, 0, 'not through the Client page under it');
    assert.equal(run.asked.filter((item) => item.call.name === EDIT_LOAD_TOOL).at(-1)?.call.arguments[PAGE_TOKEN_ARG], keyOf(opens[1].result));
  } finally { run.server.stop(); }
});

test('a chat app that never answers the open: the button falls back to the sentence after a few seconds, not thirty', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {}, (call) => (call.name === CHECK_OPEN_TOOL ? new Promise(() => {}) as never : undefined));
  try {
    run.button('Open Check values').click();
    await until('the sentence', () => run.messages('ui/message').length === 1, run.text);
    assert.ok(!run.buttons().some((node) => node.textContent.startsWith(BACK_WORDS)));
  } finally { run.server.stop(); }
});

// A made-up page that opens a made-up page, to look at the frame itself.
const STUB_VIEW: PageShell = { section: 'Stub view', opener: 'stub_view', css: '.stub-view { color: red; }', script: `(function () {
  var r = window.wfRender;
  var box = document.getElementById('page');
  r.replace(box, [r.el('h1', { text: 'Stub view' })]);
  window.wealflow.on('ui/notifications/tool-result', function () { box.appendChild(r.el('p', { text: 'heard a result' })); });
})();` };
const STUB_ROOT: PageShell = { section: 'Stub', opener: 'stub_root', opens: () => [STUB_VIEW], script: `(function () {
  var r = window.wfRender;
  var go = r.el('button', { text: 'Go', attrs: { type: 'button' } });
  r.guard(go, function () { return window.wfInPlace.open('stub_view', {}, go); });
  r.replace(document.getElementById('page'), [go]);
})();` };

test('the page shown in place does not take the results the chat app sends for the page under it', async () => {
  const stubKey = ['stub', 'zkey'].join('');
  const run = runPage({ html: () => pageHtml(STUB_ROOT) } as unknown as PageDefinition, () => ({ content: [], _meta: { 'wealflow/pageToken': stubKey } }), { content: [], _meta: { 'wealflow/pageToken': 'rootzkey' } }, {});
  await until('the stub', () => run.buttons().some((node) => node.textContent === 'Go'));
  run.button('Go').click();
  await until('the view', () => run.page.textContent.includes('Stub view'));
  run.notify('ui/notifications/tool-result', { content: [], _meta: { 'wealflow/pageToken': 'rootzother' } });
  await run.settle();
  assert.ok(!run.page.textContent.includes('heard a result'));
});

test('a page carried in another page may not close its own tag either', () => {
  assert.doesNotThrow(() => pageHtml(STUB_ROOT));
  for (const bad of [{ ...STUB_VIEW, script: 'var a = "</script>";' }, { ...STUB_VIEW, css: '</style>' }]) {
    assert.throws(() => pageHtml({ ...STUB_ROOT, opens: () => [bad] }), /may not close its own tag/);
  }
});

// ---------- #1407 review, round 2: after Back, focus and height settle as soon as the page has drawn ----------

const soon = async (what: string, ready: () => boolean, within: number, shown: () => string = () => ''): Promise<void> => {
  for (let waited = 0; waited < within && !ready(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(ready(), `${what} within ${within} ms; shown: ${shown()}`);
};

test('Back where the pressed button is gone after a save: focus goes to the heading at once and the held height is let go', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' });
  try {
    await run.press('Check 1 line', 'Check values');
    run.buttons().find((node) => node.textContent === 'Approve')?.click();
    await until('the approval', () => run.asked.some((item) => item.call.name === CHECK_SAVE_TOOL && !item.result.isError), run.text);
    run.button(`${BACK_WORDS}Client`).click();
    assert.equal(run.page.style.minHeight, '640px', 'the page keeps its height while the page under it loads');
    await until('Client drawn', () => run.text().includes('Edit details') && !/Loading|Connecting/.test(run.text()), run.text);
    assert.ok(!run.buttons().some((node) => node.textContent === 'Check 1 line'), 'the pressed button is gone');
    await soon('focus on the heading', () => (run.document.activeElement as { tagName: string; textContent: string }).tagName === 'h1', 1000, run.text);
    assert.equal((run.document.activeElement as { textContent: string }).textContent, 'Wei Chen');
    assert.equal(run.page.style.minHeight, '', 'the height is let go once the page has drawn');
  } finally { run.server.stop(); }
});

test('Back never takes focus the advisor moved while the page under it loaded', async () => {
  let release: () => void = () => {};
  let matchOpens = 0;
  const swap = (call: ToolCall): Result | Promise<Result> | undefined => {
    if (call.name !== MATCH_OPEN_TOOL) return undefined;
    matchOpens += 1;
    return matchOpens === 2 ? new Promise<Result>((resolve) => { release = () => resolve(undefined as never); }) : undefined;
  };
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {}, swap as never);
  try {
    await run.press('Match it', 'Documents with no client');
    await run.press('Match', 'File on Wei Chen');
    await run.press('File on Wei Chen', 'Filed on Wei Chen');
    await run.press('Open client page', 'Documents');
    run.button(`${BACK_WORDS}Match`).click();
    await until('the loading line, and Match asked again', () => run.text().includes('Loading Match...') && matchOpens === 2, run.text);
    // the advisor tabs to Back to Today while Match loads
    const toToday = run.button(`${BACK_WORDS}Today`);
    toToday.focus();
    release();
    await until('Match drawn', () => run.text().includes('Every read document is on a client.'), run.text);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(run.document.activeElement, toToday, 'focus stays where the advisor put it');
    assert.equal(run.page.style.minHeight, '');
  } finally { run.server.stop(); }
});

test('a chat app that answers the open after a couple of seconds still opens the page in place, with no sentence', async () => {
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {}, (call) => (call.name === CHECK_OPEN_TOOL
    ? new Promise((resolve) => setTimeout(() => resolve(undefined), 2500)) as never
    : undefined));
  try {
    run.button('Open Check values').click();
    await until('Check values in place', () => run.text().includes('4 lines to check'), run.text);
    assert.equal(run.messages('ui/message').length, 0, 'no sentence went to the chat');
    assert.ok(run.buttons().some((node) => node.textContent === `${BACK_WORDS}Today`));
  } finally { run.server.stop(); }
});

test('a chat app that never said what the first page was opened for: Back to it says so with Retry, never a page for no words', async () => {
  const run = await openPage(CLIENT_PAGE, SHOW_CLIENT_TOOL, { client: 'Wei Chen' }, () => undefined, false);
  try {
    await run.press('Edit details', 'Edit Wei Chen');
    const opens = () => run.asked.filter((item) => item.call.name === SHOW_CLIENT_TOOL).length;
    run.button(`${BACK_WORDS}Client`).click();
    await until('the refusal', () => run.text().includes('Could not load Client again'), run.text);
    assert.ok(run.text().includes('Nothing was changed.') && !/No client matches/.test(run.text()), run.text());
    assert.equal(opens(), 0, 'the opener was not called with words it never had');
    assert.ok(run.button('Retry').focused);
    run.notify('ui/notifications/tool-input', { arguments: { client: 'Wei Chen' } });
    run.button('Retry').click();
    await until('Client again', () => run.text().includes('Edit details') && run.text().includes('Wei Chen'), run.text);
    assert.equal(opens(), 1);
  } finally { run.server.stop(); }
});

// ---------- #1408: a page under Back that draws after the one second wait ----------

test('Back to a first page that draws late: the height is let go at the wait, focus rests on its region, and nothing moves it after the draw', async () => {
  let loads = 0;
  let answered = false;
  const swap = (call: ToolCall): Result | Promise<Result> | undefined => {
    if (call.name !== TODAY_LOAD_TOOL) return undefined;
    loads += 1;
    // the first page's own list answers late on the reload, after the one second wait
    return loads === 2 ? new Promise<Result>((resolve) => setTimeout(() => { answered = true; resolve(undefined as never); }, 2500)) : undefined;
  };
  const run = await openPage(TODAY_PAGE, TODAY_OPEN_TOOL, {}, swap as never);
  try {
    await run.press('Open Check values', '4 lines to check');
    run.button(`${BACK_WORDS}Today`).click();
    await until('Today asked for its list again', () => loads === 2, run.text);
    assert.equal(run.page.style.minHeight, '640px', 'held while the opener answers');
    await soon('the height let go at the wait', () => run.page.style.minHeight === '', 1500, run.text);
    assert.ok(!answered && /Loading/.test(run.text()), 'the page has not drawn yet');
    const region = run.document.activeElement as { tagName: string; parentNode: unknown; attrs: Record<string, string> };
    assert.equal(region.tagName, 'div', 'focus is on the region, not the body');
    assert.equal(region.parentNode, run.page);
    assert.equal(region.attrs.tabindex, '-1');
    await until('Today drawn', () => rowText(run, 'Lines to check') !== '', run.text);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(run.document.activeElement, region, 'the late draw does not move focus');
    assert.equal(run.page.style.minHeight, '');
  } finally { run.server.stop(); }
});
