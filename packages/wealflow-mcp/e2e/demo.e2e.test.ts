// Demo mode (WEALFLOW_MCP_DEMO=1) must never touch the CRM: the default address is the advisor's own CRM.
// Ways this could fail:
// - a tool reads the CRM in demo mode (find_client, document_status, what_needs_me, the lists, doctor's reach check, a page tool)
// - a code path that skips the demo client still sends a request: the request helper itself must refuse
// - demo answers leak a long digit run

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCrmClient, DEMO_REFUSAL } from '../src/crm.ts';
import type { WealFlowConfig } from '../src/config.ts';
import { DEMO_PEOPLE } from '../src/demo/crm.ts';
import { demoOverview } from '../src/ui/demo/today.ts';
import { PAGE_MIME_TYPE, PAGE_TOKEN_KEY, UI_EXTENSION } from '../src/pages.ts';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

const recordingServer = async () => {
  const urls: string[] = [];
  const server = createServer((request, response) => {
    urls.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    response.end('{"data":{},"totalCount":0}');
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, port, urls, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

test('the CRM request helper refuses in demo mode and never calls fetch', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error('fetch reached');
  }) as typeof fetch;
  const saved = process.env.WEALFLOW_MCP_DEMO;
  try {
    const base = { apiUrl: 'http://127.0.0.1:9', apiKey: undefined } as unknown as WealFlowConfig;
    const byConfig = createCrmClient({ ...base, demo: true });
    await assert.rejects(byConfig.overview(), { message: DEMO_REFUSAL });
    await assert.rejects(byConfig.findClients('Chen'), { message: DEMO_REFUSAL });
    // The flag is read again at each request, so a config made before it was set is refused too.
    process.env.WEALFLOW_MCP_DEMO = '1';
    const byEnv = createCrmClient({ ...base, demo: false });
    await assert.rejects(byEnv.documentCounts(DEMO_PEOPLE[0].id), { message: DEMO_REFUSAL });
    assert.equal(calls, 0, 'fetch was never called');
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.WEALFLOW_MCP_DEMO;
    else process.env.WEALFLOW_MCP_DEMO = saved;
  }
});

test('in demo mode a call to every listed tool makes zero CRM requests', async () => {
  const crm = await recordingServer();
  const adapter = await recordingServer();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, {
    WEALFLOW_MCP_DEMO: '1',
    // Every page this branch has, so the page tools are called too.
    WEALFLOW_MCP_PAGE_TEST: '1',
    WEALFLOW_MCP_PAGES: '1',
    WEALFLOW_API_URL: crm.url,
    WEALFLOW_API_KEY: 'demo-test-key',
    WEALFLOW_CLAUDE_ADAPTER_PORT: String(adapter.port),
    WEALFLOW_STATE_DIR: join(tmpdir(), `wf-demo-${process.pid}-${Date.now()}`),
  });
  const child = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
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
  type WireTool = { name: string; inputSchema: { required?: string[] }; _meta?: { ui?: { visibility?: string[] } } };
  type CallResult = { content: Array<{ text: string }>; isError?: boolean; _meta?: Record<string, string> };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
    const tools = ((await request('tools/list')).result as { tools: WireTool[] }).tools;
    const argsFor = (tool: WireTool): Record<string, string> => {
      const values: Record<string, string> = { query: 'Chen', clientId: DEMO_PEOPLE[0].id, client: 'Wei', step: 'features', answer: 'none' };
      // document_status takes a client id or a name (#1323): here a name, through the one client finder
      if (tool.name === 'document_status') return { client: 'Mr. Wei Chen.' };
      return Object.fromEntries((tool.inputSchema.required ?? []).filter((name) => name !== 'pageToken').map((name) => [name, values[name] ?? 'x']));
    };
    const pageOnly = (tool: WireTool) => !(tool._meta?.ui?.visibility ?? ['model']).includes('model');
    const keys: string[] = [];
    const answers = new Map<string, CallResult>();
    for (const tool of tools.filter((item) => !pageOnly(item))) {
      const result = (await request('tools/call', { name: tool.name, arguments: argsFor(tool) })).result as CallResult;
      answers.set(tool.name, result);
      const key = result._meta?.[PAGE_TOKEN_KEY];
      if (typeof key === 'string') keys.push(key);
    }
    // A page-only tool needs its own page's key: each one is tried with every opened page's key.
    for (const tool of tools.filter(pageOnly)) {
      for (const pageToken of keys) await request('tools/call', { name: tool.name, arguments: { ...argsFor(tool), pageToken } });
    }
    assert.ok(tools.length >= 10, `${tools.length} tools listed`);
    assert.equal(crm.urls.length, 0, `no CRM request in demo mode, saw ${crm.urls.join(' ')}`);

    const found = JSON.parse((answers.get('find_client') as CallResult).content[0].text) as { clients: Array<{ displayName: string; factsWaiting: number }> };
    // #1323: companies are clients too
    assert.deepEqual(found.clients.map((client) => client.displayName), ['Wei Chen', 'Lin Chen', 'Amy Chen', 'Ben Chen', 'Chen Holdings Ltd']);
    const overview = JSON.parse((answers.get('what_needs_me') as CallResult).content[0].text) as Record<string, unknown>;
    assert.deepEqual(overview, await demoOverview());
    const status = JSON.parse((answers.get('document_status') as CallResult).content[0].text) as Record<string, unknown>;
    assert.equal(status.factsWaiting, 1);
    // #1326: the lists answer the demo firm too (each one's own checks are in lists.e2e.test.ts)
    const documents = JSON.parse((answers.get('client_documents') as CallResult).content[0].text) as { client: { name: string }; total: number };
    assert.deepEqual([documents.client.name, documents.total], ['Wei Chen', 3]);
    const read = JSON.parse((answers.get('list_documents') as CallResult).content[0].text) as { total: number };
    assert.equal(read.total, (await demoOverview()).documentsReadyForCheck);
    const clients = JSON.parse((answers.get('list_clients') as CallResult).content[0].text) as { total: number };
    assert.equal(clients.total, 5);
    const doctor = JSON.parse((answers.get('doctor') as CallResult).content[0].text) as Record<string, unknown>;
    // #1325: demo mode says so, and reports no CRM, key or reader it does not use
    assert.match(String(doctor.mode), /^demo mode/);
    assert.deepEqual([doctor.crm, doctor.apiKey, doctor.provider, doctor.crmReachable, doctor.providerReachable], ['not used in demo mode', 'not used in demo mode', 'not used in demo mode', undefined, undefined]);
    assert.ok(!/\d{9}/.test(JSON.stringify([...answers.values()])), 'no long digit run in a demo answer');
  } finally {
    child.kill();
    await crm.stop();
    await adapter.stop();
  }
});
