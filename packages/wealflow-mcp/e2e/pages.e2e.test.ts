// In-chat pages (#1304 page test, #1305 page frame). Ways this could fail:
// - a page-only tool reaches the model: it must carry visibility ["app"] and drop out of the model's list
// - a chat app that does not show pages gets page-only tools or pages: they must not be listed, served or callable
// - a page is served with the wrong mime type, so the chat app shows nothing
// - a page loads something from the internet: it must carry a closed CSP and hold no outside address
// - a value with HTML in it runs as HTML: the frame must set every value as text
// - a SIN-shaped value reaches a page: text and data of every page tool pass the mask, and the page masks again
// - the test page needs a CRM: it must work with no CRM URL and no key
// - normal start (no flag) changes: no page tools and no resources
// - the server instructions grow past 2,000 characters
// - a SIN-shaped number (not a string) slips past the mask into page data
// - the model calls a page-only tool directly: without the page's own key from its opening tool, it is refused
// - a page script builds a script, link, image or frame: the frame refuses those tags
// - a record id with a 9-digit run gets masked, so its Open button fails: a whole-string UUID passes as is

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn, type ChildProcess } from 'node:child_process';
import { endFileIfServerFails } from './server-exit.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAGE_MIME_TYPE,
  PAGE_TOKEN_KEY,
  PAGE_TOKEN_TTL_MS,
  UI_EXTENSION,
  clientShowsPages,
  enabledPages,
  handlePageToolCall,
  isAppOnly,
  listedTools,
  modelVisibleTools,
  pageToolDefinitions,
  readResource,
  toPageToolResult,
} from '../src/pages.ts';
import { maskDeep } from '../src/mask.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import { HELLO_BUTTON_TOOL, HELLO_PAGE_URI } from '../src/ui/pages/hello.ts';
import { pageHtml } from '../src/ui/frame/shell.ts';
import { RENDER_JS } from '../src/ui/frame/render.ts';
import { MESSENGER_JS } from '../src/ui/frame/messenger.ts';
import type { PageDefinition } from '../src/ui/registry.ts';
import type { ServerContext } from '../src/tools.ts';
import { TOOLS } from '../src/tools.ts';

type Message = { id?: number | string | null; result?: unknown; error?: { code: number; message: string } };
type WireTool = { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHOWS_PAGES = { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } };
const ALL_PAGES = enabledPages({ WEALFLOW_MCP_PAGE_TEST: '1' });
const ALL_TOOLS = pageToolDefinitions(ALL_PAGES);
const SIN_SHAPED = /\d{3}\D{0,3}\d{3}\D{0,3}\d{3}/;
// Built from parts so no long digit run sits in the source.
const SIN_NUMBER = 123 * 1_000_000 + 456 * 1_000 + 789;
const HTML_VALUE = '<img src=x onerror="alert(1)"><b>bold</b>';

// A small stand-in for the browser DOM. Setting innerHTML or outerHTML fails the test.
class FakeNode {
  tagName: string;
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, () => void> = {};
  className = '';
  disabled = false;
  private ownText = '';
  constructor(tagName: string, text = '') {
    this.tagName = tagName;
    this.ownText = text;
  }
  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.ownText = String(value);
    this.children = [];
  }
  set innerHTML(_value: string) {
    throw new Error('innerHTML was used');
  }
  set outerHTML(_value: string) {
    throw new Error('outerHTML was used');
  }
  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeNode): void {
    this.children = this.children.filter((item) => item !== child);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, handler: () => void): void {
    this.listeners[type] = handler;
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

// Runs page scripts against the fake DOM and a fake chat app that answers ui/initialize and tools/call.
const runPage = (scripts: string[], toolAnswer: unknown) => {
  const page = new FakeNode('main');
  const sent: Array<Record<string, unknown>> = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        if (message.method === 'ui/initialize') onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities: {}, hostContext: { theme: 'dark' } } } });
        // After the handshake the chat app sends the opening tool's result, with the page key in _meta.
        if (message.method === 'ui/notifications/initialized') onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'opened' }], _meta: { 'wealflow/pageToken': 'key-from-opener' } } } });
        if (message.method === 'tools/call') onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result: toolAnswer } });
      }, 0);
    },
  };
  const root = new FakeNode('html') as FakeNode & { style: { setProperty: () => void } };
  root.style = { setProperty: () => {} };
  const window: Record<string, unknown> = { parent, addEventListener: (_type: string, handler: (event: unknown) => void) => { onMessage = handler; } };
  const document = {
    getElementById: (id: string) => (id === 'page' ? page : null),
    createElement: (tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => new FakeNode('#text', text),
    documentElement: root,
    body: new FakeNode('body'),
  };
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, isFinite });
  for (const script of scripts) vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { page, sent, settle, window, root };
};

const scriptsOf = (html: string): string[] => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

const fakeContext = {} as ServerContext;

const startServer = (flag: boolean) => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // No CRM settings at all: the page test must not need them.
    if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  }
  // Closed local ports, so no test here can reach a real CRM or model adapter (the defaults point at real ones).
  env.WEALFLOW_API_URL = 'http://127.0.0.1:9';
  env.WEALFLOW_CLAUDE_ADAPTER_PORT = '9';
  env.WEALFLOW_STATE_DIR = join(tmpdir(), `wf-mcp-pages-${process.pid}-${Date.now()}`);
  if (flag) env.WEALFLOW_MCP_PAGE_TEST = '1';
  const child: ChildProcess = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  const pending = new Map<number, (message: Message) => void>();
  let buffer = '';
  let nextId = 0;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as Message;
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<Message> => {
    const id = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  const initialize = async (capabilities: Record<string, unknown>) => {
    const message = await request('initialize', { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'test', version: '0' } });
    assert.equal(message.error, undefined);
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return message.result as Record<string, unknown>;
  };
  const tools = async () => ((await request('tools/list')).result as { tools: WireTool[] }).tools;
  return { request, initialize, tools, stop: () => child.kill() };
};

test('no page-only tool is in the model list; every page has one opener for the model', () => {
  const appOnly = ALL_TOOLS.filter((tool) => isAppOnly(tool));
  assert.ok(appOnly.some((tool) => tool.name === HELLO_BUTTON_TOOL));
  for (const tool of appOnly) assert.deepEqual(tool._meta.ui.visibility, ['app']);
  const forModel = modelVisibleTools(ALL_TOOLS);
  assert.deepEqual(forModel.map((tool) => tool.name), ALL_PAGES.map((page) => page.opener.name));
  for (const page of ALL_PAGES) {
    for (const tool of page.pageTools) assert.ok(!forModel.some((item) => item.name === tool.name), `${tool.name} hidden from the model`);
    const opener = ALL_TOOLS.find((tool) => tool.name === page.opener.name);
    assert.equal(opener?._meta.ui.resourceUri, page.uri);
    assert.equal(opener?._meta['ui/resourceUri'], page.uri);
  }
  assert.ok(!listedTools(ALL_TOOLS, false).some((tool) => isAppOnly(tool)));
});

test('page names and addresses are unique (with the other tools too) and under ui://wealflow/', () => {
  const names = [...TOOLS.map((tool) => tool.name), ...PAGES.flatMap((page) => [page.opener.name, ...page.pageTools.map((tool) => tool.name)])];
  assert.equal(new Set(names).size, names.length);
  const uris = PAGES.map((page) => page.uri);
  assert.equal(new Set(uris).size, uris.length);
  for (const uri of uris) assert.ok(uri.startsWith('ui://wealflow/'));
});

test('a chat app shows pages only when it says so at initialize', () => {
  assert.equal(clientShowsPages({ capabilities: SHOWS_PAGES }), true);
  assert.equal(clientShowsPages({ capabilities: {} }), false);
  assert.equal(clientShowsPages({ capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: ['text/html'] } } } }), false);
  assert.equal(clientShowsPages(undefined), false);
});

test('each page is served as an MCP App page with the right mime type and no outside origins', () => {
  for (const page of ALL_PAGES) {
    const resource = readResource(ALL_PAGES, page.uri);
    assert.ok(resource);
    assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.equal(resource.contents[0].uri, page.uri);
    assert.deepEqual(resource.contents[0]._meta.ui.csp, {});
  }
  assert.equal(readResource(ALL_PAGES, 'ui://wealflow/missing'), undefined);
});

test('every page is sealed: closed CSP, no outside address, no HTML from data', () => {
  for (const page of ALL_PAGES) {
    const html = page.html();
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
    assert.ok(csp, `${page.uri} has a CSP meta tag`);
    for (const rule of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
      assert.ok(csp[1].includes(rule), `${page.uri} CSP has ${rule}`);
    }
    assert.ok(!/https?:|wss?:|\/\/[a-z0-9]/i.test(html), `${page.uri} has no outside address`);
    assert.ok(!/\s(src|href|action)\s*=/i.test(html), `${page.uri} has no src, href or action attribute`);
    assert.ok(!/@import|url\(/i.test(html), `${page.uri} has no CSS import or url()`);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(html), `${page.uri} sets data as text only`);
    assert.ok(!/\d{9}/.test(html), `${page.uri} has no long digit runs`);
  }
});

test('the frame refuses a page script that closes its own tag', () => {
  assert.throws(() => pageHtml({ section: 'X', script: 'var a = "</script><script>alert(1)";' }));
  assert.ok(pageHtml({ section: '<b>X</b>', script: '' }).includes('WealFlow · &lt;b&gt;X&lt;/b&gt;'));
});

test('a value with HTML in it renders as text, and the page masks SIN-shaped text', async () => {
  const { window } = runPage([RENDER_JS], {});
  const r = window.wfRender as Record<string, (...args: unknown[]) => FakeNode & string>;
  const node = r.el('p', { text: HTML_VALUE }, [HTML_VALUE, 'SIN 123 456 789']);
  assert.equal(node.textContent, HTML_VALUE + HTML_VALUE + 'SIN ***-***-***');
  assert.deepEqual(node.all().map((item) => item.tagName), ['p', '#text', '#text']);
  assert.throws(() => r.el('a', { attrs: { href: 'x' } }));
  assert.throws(() => r.el('img', { attrs: { onerror: 'alert(1)' } }));
  assert.throws(() => r.el('div', { attrs: { style: 'x' } }));
  for (const tag of ['script', 'style', 'iframe', 'object', 'embed', 'a', 'img', 'form', 'base', 'link', 'meta', 'SCRIPT', 'Img', 'svg', 'x y']) {
    assert.throws(() => r.el(tag), `el('${tag}') is refused`);
  }
  assert.equal(r.el('section').tagName, 'section');
  assert.equal(r.text('ID 123-456-789'), 'ID ***-***-***');
  assert.equal(r.text(undefined), '');
  assert.equal(r.text(Number.NaN), '');
});

test('the test page renders on the frame and shows the tool answer as text', async () => {
  const hello = ALL_PAGES.find((page) => page.uri === HELLO_PAGE_URI) as PageDefinition;
  const answer = { content: [{ type: 'text', text: 'fallback' }], structuredContent: { message: HTML_VALUE } };
  const { page, sent, settle, root } = runPage(scriptsOf(hello.html()), answer);
  await settle();
  assert.equal(root.attrs['data-theme'], 'dark');
  assert.ok(page.textContent.includes('Connected to Fake chat.'));
  const button = page.all().find((node) => node.tagName === 'button') as FakeNode;
  assert.equal(button.disabled, false);
  button.listeners.click();
  await settle();
  assert.ok(page.textContent.includes(HTML_VALUE), 'HTML in data shows as text');
  assert.ok(!page.all().some((node) => node.tagName === 'img' || node.tagName === 'b'), 'no element made from data');
  assert.deepEqual(sent.map((message) => message.method), ['ui/initialize', 'ui/notifications/initialized', 'tools/call']);
  assert.deepEqual((sent[0].params as Record<string, unknown>).protocolVersion, '2026-01-26');
  assert.deepEqual((sent[2].params as Record<string, unknown>).name, HELLO_BUTTON_TOOL);
  assert.equal(JSON.stringify((sent[2].params as Record<string, unknown>).arguments), JSON.stringify({ pageToken: 'key-from-opener' }), 'the page sends its key back');
  // small enough to read whole (the expired-key renewal took it past 150 lines)
  assert.ok(MESSENGER_JS.split('\n').length < 170);
});

test('a page script builds its page only through the frame helper', () => {
  for (const page of ALL_PAGES) {
    const own = scriptsOf(page.html()).at(-1) ?? '';
    assert.ok(own.length > 0, `${page.uri} has its own script`);
    assert.ok(!/createElement|setAttribute|innerHTML|outerHTML|insertAdjacentHTML|\.(href|src)\s*=|location/.test(own), `${page.uri} script uses only wfRender`);
  }
});

test('no SIN-shaped value reaches a page: text and data of page tools are masked', async () => {
  const leaky: PageDefinition = {
    uri: 'ui://wealflow/leak-test',
    name: 'Leak test',
    description: 'Test only.',
    enabled: () => true,
    html: () => pageHtml({ section: 'Leak test', script: '' }),
    opener: {
      name: 'leak_open',
      description: 'Test only.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => ({ text: 'Client 123 456 789', data: { sin: '123-456-789', rows: [{ note: 'id 123.456.789' }], '123/456/789': 'key', asNumber: SIN_NUMBER, inList: [SIN_NUMBER], small: 42 } }),
    },
    pageTools: [{
      name: 'leak_save',
      description: 'Test only.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => ({ text: 'saved 123–456–789', data: { value: '123  456  789' } }),
    }],
  };
  const opened = await handlePageToolCall([leaky], 'leak_open', {}, fakeContext);
  const pageToken = (opened._meta as Record<string, string>)[PAGE_TOKEN_KEY];
  const saved = await handlePageToolCall([leaky], 'leak_save', { pageToken }, fakeContext);
  for (const result of [opened, saved]) {
    assert.equal(result.isError, undefined);
    assert.ok(!SIN_SHAPED.test(JSON.stringify(result)), 'result is masked');
    assert.ok(JSON.stringify(result).includes('***-***-***'));
  }
  const data = opened.structuredContent as Record<string, unknown>;
  assert.equal(data.asNumber, '***-***-***');
  assert.deepEqual(data.inList, ['***-***-***']);
  assert.equal(data.small, 42);
  assert.deepEqual(toPageToolResult({ text: 'plain' }), { content: [{ type: 'text', text: 'plain' }] });
});

const pageWith = (slug: string, seen: Array<Record<string, unknown>>): PageDefinition => ({
  uri: `ui://wealflow/${slug}`,
  name: slug,
  description: 'Test only.',
  enabled: () => true,
  html: () => pageHtml({ section: slug, script: '' }),
  opener: { name: `${slug}_open`, description: 'Test only.', inputSchema: { type: 'object', properties: {} }, handler: () => ({ text: 'opened' }) },
  pageTools: [{
    name: `${slug}_save`,
    description: 'Test only.',
    inputSchema: { type: 'object', properties: {} },
    handler: (args) => {
      seen.push(args);
      return { text: 'saved' };
    },
  }],
});

test('a page-only tool runs only with a key from its own open page', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const pages = [pageWith('alpha', seen), pageWith('beta', seen)];
  const start = 1_000_000;
  const keyOf = async (slug: string, now = start) => ((await handlePageToolCall(pages, `${slug}_open`, {}, fakeContext, now))._meta as Record<string, string>)[PAGE_TOKEN_KEY];
  const alphaKey = await keyOf('alpha');
  const betaKey = await keyOf('beta');
  assert.match(alphaKey, /^[a-p]+(?:z[a-p]+){3}$/, 'letters only, so the SIN mask can never touch a key');
  assert.notEqual(alphaKey, betaKey);
  const refusedWithout = await handlePageToolCall(pages, 'alpha_save', {}, fakeContext, start);
  assert.equal(refusedWithout.isError, true, 'no key: refused');
  const refusedMadeUp = await handlePageToolCall(pages, 'alpha_save', { pageToken: 'made-up' }, fakeContext, start);
  assert.equal(refusedMadeUp.isError, true, 'made-up key: refused');
  const refusedOther = await handlePageToolCall(pages, 'alpha_save', { pageToken: betaKey }, fakeContext, start);
  assert.equal(refusedOther.isError, true, 'key from another page: refused');
  const refusedLate = await handlePageToolCall(pages, 'alpha_save', { pageToken: alphaKey }, fakeContext, start + PAGE_TOKEN_TTL_MS + 1);
  assert.equal(refusedLate.isError, true, 'expired key: refused');
  assert.equal(seen.length, 0, 'no refused call reached the tool');
  const freshKey = await keyOf('alpha', start);
  const ok = await handlePageToolCall(pages, 'alpha_save', { pageToken: freshKey, amount: '5' }, fakeContext, start + 1000);
  assert.equal(ok.isError, undefined);
  assert.equal(ok.content[0].text, 'saved');
  assert.deepEqual(seen, [{ amount: '5' }], 'the key is not passed on to the tool');
  const again = await handlePageToolCall(pages, 'alpha_save', { pageToken: freshKey }, fakeContext, start + 2000);
  assert.equal(again.isError, undefined, 'the same open page may press more than once');
});

test('with the flag, no CRM settings and a chat app that shows pages, the page and its tools work over stdio', async () => {
  const server = startServer(true);
  try {
    const init = await server.initialize(SHOWS_PAGES);
    assert.deepEqual(init.capabilities, { tools: {}, resources: {} });
    const instructions = init.instructions as string;
    assert.ok(instructions.length <= 2000, `instructions are ${instructions.length} characters`);
    assert.ok(instructions.includes('WealFlow page'));
    const tools = await server.tools();
    assert.equal(tools.find((tool) => tool.name === 'wealflow_test_page')?._meta?.ui?.resourceUri, HELLO_PAGE_URI);
    assert.deepEqual(tools.find((tool) => tool.name === HELLO_BUTTON_TOOL)?._meta?.ui?.visibility, ['app']);
    const list = (await server.request('resources/list')).result as { resources: Array<{ uri: string; mimeType: string }> };
    assert.deepEqual(list.resources.map((item) => [item.uri, item.mimeType]), [[HELLO_PAGE_URI, PAGE_MIME_TYPE]]);
    const read = (await server.request('resources/read', { uri: HELLO_PAGE_URI })).result as { contents: Array<{ mimeType: string; text: string }> };
    assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
    assert.ok(read.contents[0].text.startsWith('<!DOCTYPE html>'));
    assert.equal((await server.request('resources/read', { uri: 'ui://wealflow/missing' })).error?.code, -32002);
    const opened = (await server.request('tools/call', { name: 'wealflow_test_page', arguments: {} })).result as { content: Array<{ type: string; text: string }>; _meta: Record<string, string> };
    assert.equal(opened.content[0].type, 'text');
    assert.ok(opened.content[0].text.includes('test page'));
    assert.ok(!opened.content[0].text.includes(opened._meta[PAGE_TOKEN_KEY]), 'the key is not in the text the model reads');
    const asModel = (await server.request('tools/call', { name: HELLO_BUTTON_TOOL, arguments: {} })).result as { isError?: boolean };
    assert.equal(asModel.isError, true, 'a call without the page key is refused');
    const pressed = (await server.request('tools/call', { name: HELLO_BUTTON_TOOL, arguments: { pageToken: opened._meta[PAGE_TOKEN_KEY] } })).result as { content: Array<{ text: string }>; structuredContent: { message: string } };
    assert.equal(pressed.content[0].text, 'Page-only tool reached');
    assert.equal(pressed.structuredContent.message, 'Page-only tool reached');
  } finally {
    server.stop();
  }
});

test('a chat app that does not show pages gets no pages and no page-only tools, only text', async () => {
  const server = startServer(true);
  try {
    const init = await server.initialize({});
    assert.deepEqual(init.capabilities, { tools: {} });
    assert.ok(!(init.instructions as string).includes('WealFlow page'));
    const names = (await server.tools()).map((tool) => tool.name);
    assert.ok(names.includes('wealflow_test_page'));
    assert.ok(!names.includes(HELLO_BUTTON_TOOL));
    assert.equal((await server.request('tools/call', { name: HELLO_BUTTON_TOOL, arguments: {} })).error?.code, -32601);
    assert.equal((await server.request('resources/list')).error?.code, -32601);
    assert.equal((await server.request('resources/read', { uri: HELLO_PAGE_URI })).error?.code, -32601);
    const opened = (await server.request('tools/call', { name: 'wealflow_test_page', arguments: {} })).result as { content: Array<{ text: string }> };
    assert.ok(opened.content[0].text.length > 0);
  } finally {
    server.stop();
  }
});

test('without the flag nothing changes: no page tools and no resources', async () => {
  const server = startServer(false);
  try {
    const init = await server.initialize(SHOWS_PAGES);
    assert.deepEqual(init.capabilities, { tools: {} });
    assert.ok((init.instructions as string).length <= 2000);
    const tools = await server.tools();
    assert.ok(!tools.some((tool) => tool.name.startsWith('wealflow_test_page')));
    assert.ok(tools.every((tool) => tool._meta === undefined));
    assert.equal((await server.request('resources/list')).error?.code, -32601);
  } finally {
    server.stop();
  }
});

test('a record id (whole-string UUID) survives the mask; a bare 9-digit string or number does not', () => {
  const digitsTail = `0f0e0d0c-1a2b-4c3d-8e9f-${'1'.repeat(3)}${'2'.repeat(3)}${'3'.repeat(3)}${'4'.repeat(3)}`;
  const ids = [digitsTail, `0f0e0d0c-1a2b-4c3d-a123-${String(SIN_NUMBER).slice(3)}abcdef`];
  const out = maskDeep({ ids, [ids[1]]: 'by id', bare: String(SIN_NUMBER), spaced: '123 456 789', asNumber: SIN_NUMBER, inText: `doc ${ids[1]}` }) as Record<string, unknown>;
  assert.deepEqual(out.ids, ids, 'a UUID, including one whose digits form a 9-digit run, is unchanged');
  assert.equal(out[ids[1]], 'by id', 'a UUID key is unchanged');
  assert.equal(out.bare, '***-***-***', 'a bare 9-digit string is masked');
  assert.equal(out.spaced, '***-***-***');
  assert.equal(out.asNumber, '***-***-***', 'a 9-digit number is masked');
  assert.notEqual(out.inText, `doc ${ids[1]}`, 'only a string that is wholly a UUID is exempt');
});
