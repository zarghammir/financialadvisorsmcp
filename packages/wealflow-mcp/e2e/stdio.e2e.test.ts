// Ways this test could fail:
// - bad JSON line: the server must answer -32700 and stay alive
// - unknown method: must answer -32601
// - tool throws: tools/call must answer with isError true, server stays alive
// - CRM down: find_client must return a tool error and the server stays alive
// - SIN in a result: every tool result must mask SIN-shaped runs
// - state file perms: onboarding.json must be mode 0600, state dir 0700
// - answer not allowed for step: onboarding_answer must refuse, step must not advance
// - multi-select with unknown id: choose_features/choose_documents must refuse unknown ids

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

type ToolCallResult = { content: Array<{ type: string; text: string }> } | { isError: boolean; content: Array<{ type: string; text: string }> };

type ToolCallOutcome = {
  payload: Record<string, unknown>;
  rawText: string;
  isError: boolean;
};

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

const EXPECTED_TOOL_NAMES = [
  'onboarding_start',
  'onboarding_status',
  'onboarding_answer',
  'doctor',
  'list_features',
  'guidelines',
  'find_client',
  'document_status',
  'what_needs_me',
  'upload_help',
];

class ServerHandle {
  child: ChildProcess;
  private buffer = '';
  private pending = new Map<number, (message: JsonRpcMessage) => void>();
  private queue: JsonRpcMessage[] = [];
  private resolvers: Array<(message: JsonRpcMessage) => void> = [];
  private nextId = 0;

  constructor(child: ChildProcess) {
    this.child = child;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let index: number;
      while ((index = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (line.trim() !== '') this.emitLine(line);
      }
    });
  }

  private emitLine(line: string): void {
    const message = JSON.parse(line) as JsonRpcMessage;
    if (typeof message.id === 'number') {
      const resolve = this.pending.get(message.id);
      if (resolve !== undefined) {
        this.pending.delete(message.id);
        resolve(message);
        return;
      }
    }
    if (this.resolvers.length > 0) {
      this.resolvers.shift()(message);
      return;
    }
    this.queue.push(message);
  }

  send(message: unknown): void {
    this.child.stdin?.write(JSON.stringify(message) + '\n');
  }

  sendRaw(line: string): void {
    this.child.stdin?.write(line + '\n');
  }

  request(method: string, params?: unknown): Promise<JsonRpcMessage> {
    const id = ++this.nextId;
    this.send({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
    });
  }

  waitForMessage(): Promise<JsonRpcMessage> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    return new Promise((resolve) => {
      this.resolvers.push(resolve);
    });
  }

  stop(): void {
    this.child.kill();
  }
}

const startServer = async (envOverrides: Record<string, string>) => {
  const stateDir = join(tmpdir(), `wf-mcp-e2e-${process.pid}-${Date.now()}`);
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  env.WEALFLOW_STATE_DIR = stateDir;
  for (const key of Object.keys(envOverrides)) {
    if (envOverrides[key] === undefined) delete env[key];
    else env[key] = envOverrides[key] as string;
  }
  const child = spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  return { handle: new ServerHandle(child), stateDir };
};

type FakePerson = { id: string; name: { firstName: string; lastName: string }; city: string };
type FakeDocument = { id: string; personId: string; status: string };
type FakeFact = { id: string; personId: string; status: string };

const FAKE_PEOPLE: FakePerson[] = [
  { id: 'person-1', name: { firstName: 'Avery', lastName: 'Example' }, city: 'Toronto' },
  { id: 'person-2', name: { firstName: '123-456-789', lastName: 'Masked' }, city: 'Ottawa' },
  { id: 'person-3', name: { firstName: 'Jordan', lastName: 'Smith' }, city: 'Vancouver' },
  { id: 'person-4', name: { firstName: '123.456.789', lastName: 'Dotted' }, city: 'Halifax' },
  { id: 'person-5', name: { firstName: '123\u2013456\u2013789', lastName: 'EnDash' }, city: 'Regina' },
  { id: 'person-6', name: { firstName: '123  456  789', lastName: 'TwoSpaces' }, city: 'Calgary' },
  { id: 'person-7', name: { firstName: '123/456/789', lastName: 'Slashed' }, city: 'Quebec' },
];

const FAKE_DOCUMENTS: FakeDocument[] = [
  { id: 'doc-1', personId: 'person-1', status: 'READY' },
  { id: 'doc-2', personId: 'person-1', status: 'PROCESSING' },
  { id: 'doc-3', personId: 'person-2', status: 'READY' },
];

const FAKE_FACTS: FakeFact[] = [
  { id: 'fact-1', personId: 'person-1', status: 'PENDING' },
  { id: 'fact-2', personId: 'person-1', status: 'APPROVED' },
  { id: 'fact-3', personId: 'person-2', status: 'PENDING' },
];

const startFakeCrm = async () => {
  const requests: Array<{ url: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405);
      response.end();
      return;
    }
    requests.push({ url: request.url ?? '', authorization: request.headers.authorization });
    const url = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('content-type', 'application/json');
    // Twenty's real shape: { data: { <plural>: [...] }, pageInfo }, two records a page to prove paging.
    const collections: Record<string, unknown[]> = {
      '/rest/people': FAKE_PEOPLE,
      '/rest/extractedDocuments': FAKE_DOCUMENTS,
      '/rest/extractedFacts': FAKE_FACTS,
    };
    // Twenty refuses a field name the object does not have; personId is the stored column, not a field.
    const allowedFields: Record<string, string[]> = {
      '/rest/people': ['id', 'name', 'city'],
      '/rest/extractedDocuments': ['id', 'person', 'status'],
      '/rest/extractedFacts': ['id', 'person', 'status'],
    };
    const asked = (url.searchParams.get('fields') ?? '').split(',').filter((name) => name !== '');
    if (allowedFields[url.pathname] !== undefined && (asked.length === 0 || asked.some((name) => !allowedFields[url.pathname].includes(name)))) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: 'unknown or missing fields' }));
      return;
    }
    const records = collections[url.pathname];
    if (records !== undefined) {
      const key = url.pathname.replace('/rest/', '');
      const start = Number(url.searchParams.get('starting_after') ?? 0);
      const page = records.slice(start, start + 2);
      const end = start + page.length;
      response.end(JSON.stringify({ data: { [key]: page }, pageInfo: { hasNextPage: end < records.length, endCursor: String(end) } }));
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    stop: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
  };
};

const connectServer = async (server: ServerHandle) => {
  const message = await server.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  assert.equal(message.error, undefined);
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
};

const callTool = async (server: ServerHandle, name: string, args?: Record<string, unknown>): Promise<ToolCallOutcome> => {
  const message = await server.request('tools/call', { name, arguments: args ?? {} });
  assert.equal(message.error, undefined);
  const result = message.result as ToolCallResult;
  const first = result.content[0] as { type: string; text: string };
  assert.equal(first.type, 'text');
  if ((result as { isError?: boolean }).isError === true) {
    return { payload: {}, rawText: first.text, isError: true };
  }
  return { payload: JSON.parse(first.text) as Record<string, unknown>, rawText: first.text, isError: false };
};

const callToolExpectingError = async (server: ServerHandle, name: string, args?: Record<string, unknown>): Promise<string> => {
  const outcome = await callTool(server, name, args);
  assert.equal(outcome.isError, true);
  return outcome.rawText;
};

test('initialize, tools/list, ping, unknown method and invalid JSON', async () => {
  const { handle } = await startServer({});
  const initMessage = await handle.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  assert.equal(initMessage.error, undefined);
  const initResult = initMessage.result as Record<string, unknown>;
  assert.equal(initResult.protocolVersion, '2025-06-18');
  assert.equal(typeof initResult.instructions, 'string');
  assert.ok((initResult.instructions as string).length < 1500);
  handle.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const pingMessage = await handle.request('ping');
  assert.equal(pingMessage.error, undefined);
  const toolsMessage = await handle.request('tools/list');
  const toolsResult = toolsMessage.result as { tools: Array<{ name: string }> };
  const names = toolsResult.tools.map((tool) => tool.name);
  assert.deepEqual([...names].sort(), [...EXPECTED_TOOL_NAMES].sort());
  const unknownMessage = await handle.request('bogus/method');
  assert.equal(unknownMessage.error?.code, -32601);
  handle.sendRaw('not json');
  const parseMessage = await handle.waitForMessage();
  assert.equal(parseMessage.error?.code, -32700);
  const pingAfter = await handle.request('ping');
  assert.equal(pingAfter.error, undefined);
  handle.stop();
});

test('full onboarding walk to done', async () => {
  const { handle, stateDir } = await startServer({});
  await connectServer(handle);
  const view = await callTool(handle, 'onboarding_start');
  assert.equal(view.payload.currentStep, 'welcome');
  const answers: Record<string, string> = {
    welcome: 'yes',
    connect_crm: 'yes',
    choose_provider: 'claude-local',
    choose_features: 'find_client,what_needs_me',
    choose_documents: 'T1,T2',
    guidelines: 'yes',
    first_check: 'yes',
  };
  const stepOrder = ['welcome', 'connect_crm', 'choose_provider', 'choose_features', 'choose_documents', 'guidelines', 'first_check', 'done'];
  for (let index = 0; index < stepOrder.length - 1; index += 1) {
    const step = stepOrder[index];
    const outcome = await callTool(handle, 'onboarding_answer', { step, answer: answers[step] });
    assert.equal(outcome.isError, false);
    assert.equal(outcome.payload.currentStep, stepOrder[index + 1]);
  }
  const status = await callTool(handle, 'onboarding_status');
  assert.equal(status.payload.currentStep, 'done');
  assert.equal(status.payload.done, true);
  const fileStats = statSync(join(stateDir, 'onboarding.json'));
  assert.equal(fileStats.mode & 0o777, 0o600);
  const dirStats = statSync(stateDir);
  assert.equal(dirStats.mode & 0o777, 0o700);
  handle.stop();
});

test('bad answers are refused and the step does not advance', async () => {
  const { handle } = await startServer({});
  await connectServer(handle);
  await callTool(handle, 'onboarding_start');
  const refused = await callToolExpectingError(handle, 'onboarding_answer', { step: 'welcome', answer: 'maybe' });
  assert.ok(refused.includes('not allowed'));
  const status = await callTool(handle, 'onboarding_status');
  assert.equal(status.payload.currentStep, 'welcome');
  await callTool(handle, 'onboarding_answer', { step: 'welcome', answer: 'yes' });
  await callTool(handle, 'onboarding_answer', { step: 'connect_crm', answer: 'yes' });
  await callTool(handle, 'onboarding_answer', { step: 'choose_provider', answer: 'claude-local' });
  const unknownId = await callToolExpectingError(handle, 'onboarding_answer', { step: 'choose_features', answer: 'Bogus' });
  assert.ok(unknownId.includes('Unknown id'));
  const unknownIdInList = await callToolExpectingError(handle, 'onboarding_answer', { step: 'choose_features', answer: 'T1,BOGUS' });
  assert.ok(unknownIdInList.includes('Unknown id'));
  const statusAfter = await callTool(handle, 'onboarding_status');
  assert.equal(statusAfter.payload.currentStep, 'choose_features');
  const wrongStep = await callToolExpectingError(handle, 'onboarding_answer', { step: 'welcome', answer: 'yes' });
  assert.ok(wrongStep.includes('not the current step'));
  const ok = await callTool(handle, 'onboarding_answer', { step: 'choose_features', answer: 'find_client' });
  assert.equal(ok.payload.currentStep, 'choose_documents');
  handle.stop();
});

test('find_client, document_status and what_needs_me read only allowed fields and mask SIN', async () => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  await connectServer(handle);
  const byName = await callTool(handle, 'find_client', { query: 'Example' });
  assert.equal(byName.isError, false);
  assert.ok(!byName.rawText.includes('123-456-789'));
  assert.equal((byName.payload.clients as unknown[]).length, 1);
  const client = (byName.payload.clients as Array<Record<string, unknown>>)[0];
  assert.equal(client.displayName, 'Avery Example');
  assert.equal(client.city, 'Toronto');
  assert.deepEqual(client.documentsByStatus, { READY: 1, PROCESSING: 1 });
  assert.equal(client.factsWaiting, 1);
  const masked = await callTool(handle, 'find_client', { query: 'Masked' });
  assert.ok(!masked.rawText.includes('123-456-789'));
  const maskedClients = masked.payload.clients as Array<Record<string, unknown>>;
  assert.equal(maskedClients.length, 1);
  assert.equal(maskedClients[0].displayName, '***-***-*** Masked');
  for (const last of ['Dotted', 'EnDash', 'TwoSpaces', 'Slashed']) {
    const other = await callTool(handle, 'find_client', { query: last });
    assert.ok(!/123\D{1,3}456\D{1,3}789/.test(other.rawText), `SIN-shaped name with ${last} separators must be masked`);
    assert.equal((other.payload.clients as Array<Record<string, unknown>>)[0].displayName, `***-***-*** ${last}`);
  }
  const counts = await callTool(handle, 'document_status', { clientId: 'person-1' });
  assert.equal(counts.isError, false);
  assert.equal(counts.payload.total, 2);
  assert.deepEqual(counts.payload.byStatus, { READY: 1, PROCESSING: 1 });
  assert.equal(counts.payload.factsWaiting, 1);
  const overview = await callTool(handle, 'what_needs_me');
  assert.equal(overview.isError, false);
  assert.equal(overview.payload.documentsReadyForCheck, 2);
  assert.equal(overview.payload.factsWaiting, 2);
  assert.equal(typeof overview.payload.news, 'string');
  await crm.stop();
  handle.stop();
});

test('CRM down gives a tool error and the server stays alive', async () => {
  const { handle } = await startServer({ WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  await connectServer(handle);
  const outcome = await callTool(handle, 'find_client', { query: 'Avery' });
  assert.equal(outcome.isError, true);
  const ping = await handle.request('ping');
  assert.equal(ping.error, undefined);
  handle.stop();
});

test('doctor reports set or missing and never echoes the key', async () => {
  const crm = await startFakeCrm();
  const { handle } = await startServer({ WEALFLOW_API_URL: crm.url, WEALFLOW_API_KEY: 'test-api-key-123' });
  await connectServer(handle);
  const outcome = await callTool(handle, 'doctor');
  assert.equal(outcome.isError, false);
  assert.ok(!outcome.rawText.includes('test-api-key-123'));
  assert.equal(outcome.payload.apiKey, 'set');
  assert.equal(outcome.payload.crmReachable, true);
  assert.equal(outcome.payload.stateDirWritable, true);
  handle.stop();
  const { handle: handle2 } = await startServer({ WEALFLOW_API_URL: 'http://127.0.0.1:9' });
  await connectServer(handle2);
  const outcome2 = await callTool(handle2, 'doctor');
  assert.equal(outcome2.payload.apiKey, 'missing');
  assert.ok(!outcome2.rawText.includes('test-api-key-123'));
  handle2.stop();
  await crm.stop();
});
