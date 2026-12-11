// Shared by the New client (#1295) and Match (#1297) tests: a fake Twenty REST server that only reads, a stand-in DOM
// and chat app for a page script, and the server spoken to over stdio. The same shapes as the ones in
// edit.e2e.test.ts and check-values.e2e.test.ts, kept in one file here.

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGE_MIME_TYPE, PAGE_TOKEN_KEY, UI_EXTENSION } from '../src/pages.ts';
import { createCrmClient } from '../src/crm.ts';
import { createDemoCrmClient } from '../src/demo/crm.ts';
import type { WealFlowConfig } from '../src/config.ts';
import type { ServerContext } from '../src/tools.ts';
import type { PageDefinition } from '../src/ui/registry.ts';

export const STATE_DIR = mkdtempSync(join(tmpdir(), 'wf-pages-state-'));
const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

export type Row = Record<string, unknown>;
export const fakeId = (tag: string): string => `${tag}-beef-4bad-8ace-facefeedbead`;

// A SIN in the forms a person or a reader may write one, built here so no file holds a long digit run.
export const sinForms = (): string[] => {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const nine = digits.join('');
  const groups = (sizes: number[], gap: string): string => {
    let at = 0;
    return sizes.map((size) => { const part = nine.slice(at, at + size); at += size; return part; }).join(gap);
  };
  const shifted = (zero: number): string => digits.map((digit) => String.fromCodePoint(zero + Number(digit))).join('');
  return [
    nine,
    groups([3, 3, 3], ' '),
    groups([3, 3, 3], '-'),
    groups([2, 3, 4], '.'),
    groups([4, 5], ' '),
    digits.join(' '),
    groups([3, 3, 3], '\u00a0'),
    digits.join('\u200b'),
    shifted(0xff10),
    shifted(0x0660),
    `${nine}@example.com`,
    `Wei ${groups([3, 3, 3], '-')}`,
    `${groups([3, 3, 3], '.')} Cedar`,
  ];
};

// ---------- a fake Twenty REST server, reads only ----------

// #1371: notes and the note targets that link them to a person or a company, when a test gives them
export type FakeData = { people: Row[]; companies: Row[]; extractedDocuments: Row[]; noteTargets?: Row[]; notes?: Row[] };
const FIELDS: Record<string, string[]> = {
  people: ['id', 'name', 'emails', 'phones', 'city', 'dateOfBirth'],
  companies: ['id', 'name', 'address', 'taxYearEnd'],
  extractedDocuments: ['id', 'documentFamily', 'year', 'status', 'pagesReadAt', 'person', 'company'],
  noteTargets: ['id', 'noteId'],
  notes: ['id', 'title', 'bodyV2', 'createdAt'],
};
const FILTERABLE: Record<string, string[]> = {
  people: ['id', 'name.firstName', 'name.lastName'],
  companies: ['id', 'name'],
  extractedDocuments: ['id', 'personId', 'companyId', 'status', 'documentFamily'],
  noteTargets: ['targetPersonId', 'targetCompanyId'],
  notes: ['id'],
};

class BadRequest extends Error {}

const splitTop = (content: string): string[] => {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inBrackets = false;
  let quote: string | null = null;
  for (const character of content) {
    if (quote !== null) {
      if (character === quote) quote = null;
      current += character;
      continue;
    }
    if (character === '"') quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === '[' || character === ']') inBrackets = !inBrackets;
    else if (character === ',' && depth === 0 && !inBrackets) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
};
const unquote = (value: string): string => (/^(["']).*\1$/.test(value) ? value.slice(1, -1) : value);
const matches = (record: Row, filter: string, collection: string): boolean => {
  const group = /^(and|or)\((.*)\)$/.exec(filter);
  if (group !== null) {
    const parts = splitTop(group[2]);
    return group[1] === 'and' ? parts.every((part) => matches(record, part, collection)) : parts.some((part) => matches(record, part, collection));
  }
  const base = /^([^[]+)\[([a-zA-Z]+)\]:(.+)$/.exec(filter);
  if (base === null) throw new BadRequest(`bad filter ${filter}`);
  const [, field, comparator, raw] = base;
  if (!FILTERABLE[collection].includes(field)) throw new BadRequest(`unknown filter field ${field}`);
  const value = unquote(raw);
  const actual = field.split('.').reduce<unknown>((inside, part) => (typeof inside === 'object' && inside !== null ? (inside as Row)[part] : undefined), record);
  if (comparator === 'is') {
    if (value !== 'NULL') throw new BadRequest('the fake knows only [is]:NULL');
    return actual === undefined || actual === null;
  }
  if (actual === undefined || actual === null) return false;
  if (comparator === 'eq') return String(actual) === value;
  if (comparator === 'in') return splitTop(raw.slice(1, -1)).map(unquote).includes(String(actual));
  if (comparator === 'ilike' || comparator === 'like') {
    const pattern = new RegExp(`^${value.replace(/[.*+?^${}()|\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, comparator === 'ilike' ? 'is' : 's');
    return pattern.test(String(actual));
  }
  throw new BadRequest(`the fake does not know ${comparator}`);
};

export const startFakeCrm = async (data: FakeData) => {
  const urls: string[] = [];
  const methods: string[] = [];
  const server = createServer((request, response) => {
    urls.push(request.url ?? '');
    methods.push(request.method ?? '');
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://localhost');
    const collection = url.pathname.replace('/rest/', '');
    try {
      const records = (data as Record<string, Row[] | undefined>)[collection];
      if (records === undefined || request.method !== 'GET') throw new BadRequest('reads only');
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
      if (fields.length === 0 || fields.some((name) => !FIELDS[collection].includes(name))) throw new BadRequest(`bad fields ${fields.join(',')}`);
      const filter = url.searchParams.get('filter');
      const limit = Number(url.searchParams.get('limit') ?? '60');
      const filtered = filter === null ? records : records.filter((record) => matches(record, filter, collection));
      // order_by "field[AscNullsLast]" or "field[DescNullsLast]", one field
      const order = /^([a-zA-Z]+)\[(Asc|Desc)/.exec(url.searchParams.get('order_by') ?? '');
      const rows = order === null ? filtered : [...filtered].sort((left, right) => {
        const [a, b] = [left[order[1]], right[order[1]]].map((value) => (value === null || value === undefined ? '' : String(value).padStart(12, '0')));
        return (a < b ? -1 : a > b ? 1 : 0) * (order[2] === 'Desc' ? -1 : 1);
      });
      const page = rows.slice(0, limit).map((record) => {
        const picked: Row = { id: record.id };
        for (const field of fields) {
          if (field === 'person') picked.personId = record.personId ?? null;
          else if (field === 'company') picked.companyId = record.companyId ?? null;
          else picked[field] = record[field];
        }
        return picked;
      });
      response.end(JSON.stringify({ data: { [collection]: page }, totalCount: rows.length, pageInfo: { hasNextPage: false, endCursor: null } }));
    } catch (error) {
      if (!(error instanceof BadRequest)) throw error;
      response.statusCode = 400;
      response.end(JSON.stringify({ messages: [error.message] }));
    }
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, urls, methods, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

export const contextFor = (apiUrl: string, demo = false): ServerContext => {
  const config = { apiUrl, stateDir: STATE_DIR, ...(demo ? { demo: true } : {}) } as unknown as WealFlowConfig;
  return { config, stateDir: STATE_DIR, crm: demo ? createDemoCrmClient() : createCrmClient(config), checkProvider: async () => ({}) as never, isStateDirWritable: () => true };
};

export const DEMO = { WEALFLOW_MCP_DEMO: '1' };
export const NO_DEMO = {};
// The handlers read process.env; these runs make sure the demo flag is off (or on) for their length.
export const withDemoEnv = async <T>(on: boolean, work: () => Promise<T>): Promise<T> => {
  const saved = process.env.WEALFLOW_MCP_DEMO;
  if (on) process.env.WEALFLOW_MCP_DEMO = '1';
  else delete process.env.WEALFLOW_MCP_DEMO;
  try {
    return await work();
  } finally {
    if (saved === undefined) delete process.env.WEALFLOW_MCP_DEMO;
    else process.env.WEALFLOW_MCP_DEMO = saved;
  }
};

export const keyOf = (result: { _meta?: Record<string, unknown> }): string => String(result._meta?.[PAGE_TOKEN_KEY]);

// ---------- the server over stdio ----------

export type StdioResult = { content: Array<{ text: string }>; structuredContent: Record<string, unknown>; _meta: Record<string, string>; isError?: boolean };

export const startStdio = (extraEnv: Record<string, string>) => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_STATE_DIR: join(tmpdir(), `wf-pages-${process.pid}-${Date.now()}`) }, extraEnv);
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  let buffer = '';
  let nextId = 0;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as Record<string, unknown>;
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<Record<string, unknown>> => {
    const id = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<StdioResult> => (await request('tools/call', { name, arguments: args })).result as StdioResult;
  const initialize = () => request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
  // the one line every start writes, and nothing else. (Node's own warning about a module type in the documents app's package,
  // which every start prints on main too, is set aside.)
  const ownStderr = (): string => stderr.replace(/^\(node:\d+\) \[[A-Z_]+\] Warning:[\s\S]*?to show where the warning was created\)\n/gm, '');
  return { request, call, initialize, ownStderr, stop: () => child.kill() };
};

// ---------- a page script on a stand-in DOM and chat app ----------

export class FakeNode {
  tagName: string;
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, (event?: unknown) => void> = {};
  className = '';
  disabled = false;
  value = '';
  focused = false;
  // #1376 review: like a browser, focus counts only on a node that is on the page
  parentNode: FakeNode | null = null;
  root = false;
  scrolled = false;
  // #1407 review: tells the stand-in document which node has focus now
  onFocus?: (node: FakeNode) => void;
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
    for (const child of this.children) child.parentNode = null;
    this.children = [];
  }
  get isConnected(): boolean {
    return this.root || (this.parentNode?.isConnected ?? false);
  }
  set innerHTML(_value: string) {
    throw new Error('innerHTML was used');
  }
  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode): void {
    this.children = this.children.filter((item) => item !== child);
    child.parentNode = null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name === 'value') this.value = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, handler: (event?: unknown) => void): void {
    this.listeners[type] = handler;
  }
  click(): void {
    if (!this.disabled) this.listeners.click?.();
  }
  key(key: string): void {
    this.listeners.keydown?.({ key, preventDefault: () => {} });
  }
  type(value: string): void {
    this.value = value;
    this.listeners.input?.();
    this.listeners.change?.();
  }
  // like a browser, only a control or a node with a tabindex takes focus (#1408)
  get focusable(): boolean {
    if (this.attrs.tabindex !== undefined) return true;
    return ['button', 'input', 'select', 'textarea'].includes(this.tagName.toLowerCase()) || (this.tagName.toLowerCase() === 'a' && this.attrs.href !== undefined);
  }
  focus(): void {
    if (!this.isConnected || !this.focusable || this.disabled) return;
    this.focused = true;
    this.onFocus?.(this);
  }
  scrollIntoView(): void {
    if (this.isConnected) this.scrolled = true;
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
}

export type ToolCall = { name: string; arguments: Record<string, unknown> };
export type Answer = (call: ToolCall) => unknown;
export const answerData = (data: unknown) => ({ content: [{ type: 'text', text: 'answer' }], structuredContent: data });
export const openerResult = (data: Record<string, unknown>) => ({ content: [], _meta: { [PAGE_TOKEN_KEY]: 'key-from-opener' }, structuredContent: data });

// hostCapabilities: what the stand-in chat app says it can do ({ message: {} }, { openLinks: {} }); hostAnswer: what
// it answers a ui/message or ui/open-link with; toolInput: the words the model opened the page with, sent as tool-input
// before the result when given (#1406).
export const runPage = (definition: PageDefinition, answer: Answer, opened: Record<string, unknown>, hostCapabilities: Record<string, unknown> = {}, hostAnswer: unknown = {}, toolInput?: Record<string, unknown>) => {
  // like a browser: one node has focus; once it leaves the page, the body has it (#1407 review)
  let active: FakeNode | null = null;
  const own = (node: FakeNode): FakeNode => Object.assign(node, { onFocus: (focused: FakeNode) => { active = focused; } });
  // the page region's height, and the height Back holds it at while the page under it loads
  const page = own(new FakeNode('main')) as FakeNode & { style: { minHeight: string }; offsetHeight: number };
  page.style = { minHeight: '' };
  page.offsetHeight = 640;
  page.root = true;
  const calls: ToolCall[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let onMessage: (event: unknown) => void = () => {};
  const parent = {
    postMessage: (message: Record<string, unknown>) => {
      sent.push(message);
      setTimeout(() => {
        const reply = (result: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', id: message.id, result } });
        if (message.method === 'ui/initialize') reply({ protocolVersion: '2026-01-26', hostInfo: { name: 'Fake chat' }, hostCapabilities, hostContext: {} });
        if (message.method === 'ui/notifications/initialized' && toolInput !== undefined) onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: toolInput } } });
        if (message.method === 'ui/notifications/initialized') onMessage({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: opened } });
        if (message.method === 'ui/message' || message.method === 'ui/open-link') reply(hostAnswer);
        if (message.method === 'tools/call') {
          const call = message.params as ToolCall;
          calls.push(call);
          reply(answer(call));
        }
      }, 0);
    },
  };
  const root = new FakeNode('html') as FakeNode & { style: { setProperty: () => void } };
  root.style = { setProperty: () => {} };
  const window: Record<string, unknown> = { parent, addEventListener: (_type: string, handler: (event: unknown) => void) => { onMessage = handler; } };
  // #1406: the frame around #page a page opened in place changes: the bar's page name, the title, each page's styles
  const html = definition.html();
  const bar = own(new FakeNode('span', /<span id="wf-section">([^<]*)<\/span>/.exec(html)?.[1] ?? ''));
  bar.root = true;
  const body = new FakeNode('body');
  body.root = true;
  const styles = [...html.matchAll(/<style data-page="([^"]*)"( media="not all")?>/g)].map((match) => ({ page: match[1], media: match[2] ? 'not all' : '', getAttribute: (name: string) => (name === 'data-page' ? match[1] : null) }));
  const document = {
    title: /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '',
    getElementById: (id: string) => (id === 'page' ? page : id === 'wf-section' ? bar : null),
    querySelectorAll: (selector: string) => (selector === 'style[data-page]' ? styles : []),
    createElement: (tag: string) => own(new FakeNode(tag)),
    createTextNode: (text: string) => new FakeNode('#text', text),
    documentElement: root,
    body,
    get activeElement(): FakeNode { return active?.isConnected ? active : body; },
  };
  const context = vm.createContext({ window, document, setTimeout, clearTimeout, Map, Promise, Object, Array, String, Math, Error, RegExp, Date, JSON, isFinite, isNaN });
  for (const script of [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])) vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const buttons = () => page.all().filter((node) => node.tagName === 'button');
  const button = (label: string) => {
    const found = buttons().find((node) => node.textContent === label);
    assert.ok(found, `button ${label}; there are ${buttons().map((node) => node.textContent).join(', ')}`);
    return found;
  };
  const control = (id: string) => {
    const found = page.all().find((node) => node.attrs.id === id);
    assert.ok(found, `control ${id}`);
    return found;
  };
  const fieldOf = (id: string) => page.all().find((node) => node.className.split(' ').includes('field') && node.children.some((child) => child.attrs.id === id));
  const messages = (method: string) => sent.filter((message) => message.method === method).map((message) => message.params as Record<string, unknown>);
  // a notification from the chat app, as it would send one
  const notify = (method: string, params: unknown) => onMessage({ source: parent, data: { jsonrpc: '2.0', method, params } });
  return { page, calls, sent, settle, buttons, button, control, fieldOf, messages, bar, styles, document, notify };
};

// The page's own script: the last script in the page, after the frame's.
export const ownScript = (definition: PageDefinition): string => [...definition.html().matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? '';
