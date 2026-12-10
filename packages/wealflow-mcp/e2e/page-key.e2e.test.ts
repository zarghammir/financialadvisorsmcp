// The page key across server processes (Claude Desktop, 12-08). Desktop starts two server processes for one
// entry: the model's tool call (which hands out the key) goes to one, the page's own tool calls may go to the
// other. Ways this could fail:
// - a key handed out by one process is refused by the other: the key must be checked by signature, not memory
// - two processes starting together each make their own secret: the secret file is made once, no clobber
// - a key from another install (another state folder) passes: it must fail the signature check
// - an expired key, a key for another page, a changed key or no key passes
// - the refusal leaves no trace: one line on stderr says which check failed, without the key
// - the secret file is readable by others: mode 600; a loose, linked or foreign file is refused, the folder is tightened to 700

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PAGE_MIME_TYPE, PAGE_TOKEN_DATA_KEY, PAGE_TOKEN_KEY, PAGE_TOKEN_TTL_MS, UI_EXTENSION, handlePageToolCall } from '../src/pages.ts';
import { PAGE_KEY_SECRET_FILE, checkPageKey, issuePageKey, loadInstallSecret, readSecret, secretFor } from '../src/page-key.ts';
import { TODAY_LOAD_TOOL, TODAY_OPEN_TOOL, TODAY_PAGE_URI } from '../src/ui/pages/today.ts';
import type { PageDefinition } from '../src/ui/registry.ts';
import type { ServerContext } from '../src/tools.ts';
import { pageHtml } from '../src/ui/frame/shell.ts';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHOWS_PAGES = { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } };

type CallResult = { content: Array<{ text: string }>; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, string> };

const freshStateDir = (): string => mkdtempSync(join(tmpdir(), 'wf-page-key-'));

// One demo-mode server process (the made-up Chen family; the CRM address is a closed port).
const startServer = (stateDir: string, clientName: string) => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith('WEALFLOW_')) env[key] = value;
  Object.assign(env, { WEALFLOW_MCP_DEMO: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9', WEALFLOW_CLAUDE_ADAPTER_PORT: '9', WEALFLOW_STATE_DIR: stateDir });
  const child: ChildProcess = endFileIfServerFails(spawn(process.execPath, ['src/server.ts'], { env, cwd: PACKAGE_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }));
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  let buffer = '';
  let stderr = '';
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
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  const request = (method: string, params?: unknown): Promise<Record<string, unknown>> => {
    const id = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => (await request('tools/call', { name, arguments: args })).result as CallResult;
  const ready = request('initialize', { protocolVersion: '2025-06-18', capabilities: SHOWS_PAGES, clientInfo: { name: clientName, version: '0' } });
  return { call, ready, stderr: () => stderr, stop: () => child.kill() };
};

test('a key handed out by one server process opens the page tool in a second process of the same install', async () => {
  const stateDir = freshStateDir();
  const chat = startServer(stateDir, 'local-agent-mode-wealflow-demo');
  const page = startServer(stateDir, 'claude-ai');
  const stranger = startServer(freshStateDir(), 'another-install');
  try {
    await Promise.all([chat.ready, page.ready, stranger.ready]);
    // Both open at the same moment, so both make or read the secret together.
    const [fromChat, fromPage] = await Promise.all([chat.call(TODAY_OPEN_TOOL), page.call(TODAY_OPEN_TOOL)]);
    const key = fromChat._meta?.[PAGE_TOKEN_KEY] as string;
    assert.equal(typeof key, 'string');
    assert.equal(fromChat.structuredContent?.[PAGE_TOKEN_DATA_KEY], key, 'the key is in structuredContent too');
    assert.ok(!fromChat.content[0].text.includes(key), 'the key is not in the text');
    const loaded = await page.call(TODAY_LOAD_TOOL, { pageToken: key });
    assert.equal(loaded.isError, undefined, 'the other process accepts the key');
    assert.ok(loaded.content[0].text.length > 0);
    const back = await chat.call(TODAY_LOAD_TOOL, { pageToken: fromPage._meta?.[PAGE_TOKEN_KEY] });
    assert.equal(back.isError, undefined, 'and the other way round: one shared secret');
    const refused = await stranger.call(TODAY_LOAD_TOOL, { pageToken: key });
    assert.equal(refused.isError, true, 'a key from another state folder is refused');
    const asModel = await page.call(TODAY_LOAD_TOOL, {});
    assert.equal(asModel.isError, true, 'no key: refused');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(stranger.stderr(), new RegExp(`refused "${TODAY_LOAD_TOOL}": bad signature`));
    assert.match(page.stderr(), new RegExp(`refused "${TODAY_LOAD_TOOL}": no key`));
    for (const server of [chat, page, stranger]) assert.ok(!server.stderr().includes(key), 'no key in the log');
    const secretMode = statSync(join(stateDir, PAGE_KEY_SECRET_FILE)).mode & 0o777;
    assert.equal(secretMode, 0o600, 'the secret is readable by its owner only');
    assert.deepEqual(readdirSync(stateDir).filter((name) => name.endsWith('.tmp')), [], 'no temp file left');
  } finally {
    chat.stop();
    page.stop();
    stranger.stop();
  }
});

test('six processes making the secret at the same moment all end with one secret', async () => {
  const stateDir = freshStateDir();
  // Each process waits for the same start moment, then makes or reads the secret.
  const script = `import { loadInstallSecret } from './src/page-key.ts';
import { createHash } from 'node:crypto';
while (Date.now() < Number(process.argv[2])) {}
process.stdout.write(createHash('sha256').update(loadInstallSecret(process.argv[1])).digest('hex'));`;
  const startAt = String(Date.now() + 1500);
  const runs = Array.from({ length: 6 }, () => new Promise<string>((resolve, reject) => {
    const child = closeAtEnd(spawn(process.execPath, ['--input-type=module', '-e', script, stateDir, startAt], { cwd: PACKAGE_ROOT, stdio: ['ignore', 'pipe', 'inherit'] }));
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { out += chunk; });
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
  }));
  const fingerprints = await Promise.all(runs);
  assert.equal(new Set(fingerprints).size, 1, 'every process read the same secret');
  assert.equal(createHash('sha256').update(loadInstallSecret(stateDir)).digest('hex'), fingerprints[0]);
  assert.deepEqual(readdirSync(stateDir).sort(), [PAGE_KEY_SECRET_FILE]);
});

test('each refusal names its check: no key, bad signature, expired, wrong page', () => {
  const secret = loadInstallSecret(freshStateDir());
  const other = loadInstallSecret(freshStateDir());
  const now = 5_000_000;
  const key = issuePageKey(secret, TODAY_PAGE_URI, now);
  assert.equal(checkPageKey(secret, key, TODAY_PAGE_URI, now + 1000), 'ok');
  assert.equal(checkPageKey(secret, undefined, TODAY_PAGE_URI, now), 'no key');
  assert.equal(checkPageKey(secret, '', TODAY_PAGE_URI, now), 'no key');
  assert.equal(checkPageKey(secret, 42, TODAY_PAGE_URI, now), 'no key');
  assert.equal(checkPageKey(other, key, TODAY_PAGE_URI, now), 'bad signature', 'another install');
  assert.equal(checkPageKey(secret, 'made-up', TODAY_PAGE_URI, now), 'bad signature');
  assert.equal(checkPageKey(secret, `${key}a`, TODAY_PAGE_URI, now), 'bad signature');
  // Move the expiry later by changing one letter of it: the signature no longer matches.
  const parts = key.split('z');
  const expiry = parts[1];
  parts[1] = `${expiry.slice(0, -2)}${expiry.at(-2) === 'p' ? 'a' : 'p'}${expiry.at(-1)}`;
  assert.equal(checkPageKey(secret, parts.join('z'), TODAY_PAGE_URI, now), 'bad signature', 'a changed expiry');
  // Point the key at another page without re-signing.
  const otherPage = issuePageKey(secret, 'ui://wealflow/family', now).split('z')[0];
  assert.equal(checkPageKey(secret, [otherPage, ...key.split('z').slice(1)].join('z'), TODAY_PAGE_URI, now), 'bad signature', 'a swapped page');
  assert.equal(checkPageKey(secret, key, TODAY_PAGE_URI, now + PAGE_TOKEN_TTL_MS), 'expired');
  assert.equal(checkPageKey(secret, key, TODAY_PAGE_URI, now + PAGE_TOKEN_TTL_MS - 1), 'ok', 'good until the last moment');
  assert.equal(checkPageKey(secret, key, 'ui://wealflow/family', now), 'wrong page');
});

const pageNamed = (slug: string): PageDefinition => ({
  uri: `ui://wealflow/${slug}`,
  name: slug,
  description: 'Test only.',
  enabled: () => true,
  html: () => pageHtml({ section: slug, script: '' }),
  opener: { name: `${slug}_open`, description: 'Test only.', inputSchema: { type: 'object', properties: {} }, handler: () => ({ text: 'opened' }) },
  pageTools: [{ name: `${slug}_save`, description: 'Test only.', inputSchema: { type: 'object', properties: {} }, handler: () => ({ text: 'saved' }) }],
});

test('a refused page tool writes one stderr line saying which check failed, never the key', async () => {
  const pages = [pageNamed('alpha'), pageNamed('beta')];
  const context = { stateDir: freshStateDir() } as ServerContext;
  const now = 9_000_000;
  const keyOf = async (slug: string) => ((await handlePageToolCall(pages, `${slug}_open`, {}, context, now))._meta as Record<string, string>)[PAGE_TOKEN_KEY];
  const alpha = await keyOf('alpha');
  const beta = await keyOf('beta');
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    const results = [
      await handlePageToolCall(pages, 'alpha_save', {}, context, now),
      await handlePageToolCall(pages, 'alpha_save', { pageToken: 'made-up' }, context, now),
      await handlePageToolCall(pages, 'alpha_save', { pageToken: alpha }, context, now + PAGE_TOKEN_TTL_MS + 1),
      await handlePageToolCall(pages, 'alpha_save', { pageToken: beta }, context, now),
    ];
    assert.ok(results.every((result) => result.isError === true));
    const ok = await handlePageToolCall(pages, 'alpha_save', { pageToken: alpha }, context, now + 1);
    assert.equal(ok.isError, undefined);
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(lines, [
    'wealflow-mcp pages: refused "alpha_save": no key\n',
    'wealflow-mcp pages: refused "alpha_save": bad signature\n',
    'wealflow-mcp pages: refused "alpha_save": expired\n',
    'wealflow-mcp pages: refused "alpha_save": wrong page\n',
  ]);
});

// Runs secretFor and returns what it wrote to stderr.
const secretWithLog = (stateDir: string): { secret: Buffer; lines: string[] } => {
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    return { secret: secretFor(stateDir), lines };
  } finally {
    process.stderr.write = write;
  }
};

test('a secret file others can read, or a link, is refused: keys stay in this process and one line says why', () => {
  const planted = randomBytes(32).toString('hex');
  const loose = freshStateDir();
  writeFileSync(join(loose, PAGE_KEY_SECRET_FILE), `${planted}\n`);
  chmodSync(join(loose, PAGE_KEY_SECRET_FILE), 0o644);
  assert.throws(() => loadInstallSecret(loose), /can be read by other users/);
  const fromLoose = secretWithLog(loose);
  assert.notEqual(fromLoose.secret.toString('hex'), planted, 'the loose file is not used');
  assert.equal(fromLoose.lines.length, 1);
  assert.match(fromLoose.lines[0], /^wealflow-mcp pages: page keys work in this process only \(.*can be read by other users.*\)\n$/);
  assert.ok(!fromLoose.lines[0].includes(planted) && !fromLoose.lines[0].includes(fromLoose.secret.toString('hex')), 'no secret in the line');

  const elsewhere = freshStateDir();
  writeFileSync(join(elsewhere, 'real.secret'), `${planted}\n`, { mode: 0o600 });
  const linked = freshStateDir();
  symlinkSync(join(elsewhere, 'real.secret'), join(linked, PAGE_KEY_SECRET_FILE));
  assert.throws(() => loadInstallSecret(linked), /is a link, not a plain file/);
  const fromLink = secretWithLog(linked);
  assert.notEqual(fromLink.secret.toString('hex'), planted, 'the linked file is not used');
  assert.match(fromLink.lines[0] ?? '', /is a link, not a plain file/);
  assert.ok(!fromLink.lines[0].includes(planted));
});

test('an existing state folder open to others is closed to 700 before the secret is made', () => {
  const open = freshStateDir();
  chmodSync(open, 0o755);
  const secret = loadInstallSecret(open);
  assert.equal(secret.length, 32);
  assert.equal(statSync(open).mode & 0o777, 0o700);
  assert.equal(statSync(join(open, PAGE_KEY_SECRET_FILE)).mode & 0o777, 0o600);
  assert.equal(loadInstallSecret(open).toString('hex'), secret.toString('hex'), 'read back the same secret');
});

// Runs fn with one process property swapped, then puts it back.
const withProcess = <T>(name: 'platform' | 'getuid', value: unknown, fn: () => T): T => {
  const before = Object.getOwnPropertyDescriptor(process, name);
  Object.defineProperty(process, name, { value, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (before !== undefined) Object.defineProperty(process, name, before);
    else delete (process as unknown as Record<string, unknown>)[name];
  }
};

const plantSecret = (mode: number): { dir: string; hex: string } => {
  const dir = freshStateDir();
  const hex = randomBytes(32).toString('hex');
  writeFileSync(join(dir, PAGE_KEY_SECRET_FILE), `${hex}\n`);
  chmodSync(join(dir, PAGE_KEY_SECRET_FILE), mode);
  return { dir, hex };
};

test('on Windows, where group and other rights always show as set, a 644 secret file is still used', () => {
  const { dir, hex } = plantSecret(0o644);
  const secret = withProcess('platform', 'win32', () => loadInstallSecret(dir));
  assert.equal(secret.toString('hex'), hex);
  assert.throws(() => loadInstallSecret(dir), /can be read by other users/, 'elsewhere the same file is refused');
});

test('a secret file owned by another user is refused', () => {
  const { dir } = plantSecret(0o600);
  const myId = process.getuid?.() ?? 0;
  assert.throws(() => withProcess('getuid', () => myId + 1, () => loadInstallSecret(dir)), /belongs to another user/);
  assert.equal(loadInstallSecret(dir).length, 32, 'as its real owner the file is used');
});

test('a folder in the secret file\'s place is refused as not a plain file', () => {
  const dir = freshStateDir();
  mkdirSync(join(dir, PAGE_KEY_SECRET_FILE));
  assert.throws(() => loadInstallSecret(dir), /is not a plain file/);
  assert.match(secretWithLog(dir).lines[0] ?? '', /page keys work in this process only.*is not a plain file/);
});

test('a named pipe in the secret file\'s place is refused at once, never hangs the server', { skip: process.platform === 'win32' }, () => {
  const dir = freshStateDir();
  execFileSync('mkfifo', [join(dir, PAGE_KEY_SECRET_FILE)]);
  // In a child process with a time limit, so a hanging open fails this test instead of freezing the run.
  const script = `import { readSecret } from './src/page-key.ts';
try { readSecret(process.argv[1]); process.stdout.write('read'); } catch (error) { process.stdout.write(error.message); }`;
  const started = Date.now();
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, join(dir, PAGE_KEY_SECRET_FILE)], { cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: 5000 });
  assert.equal(run.signal, null, 'the open did not hang');
  assert.match(run.stdout, /is not a plain file/);
  assert.ok(Date.now() - started < 5000);
});

test('a failed write or a failed link leaves no temp file behind', () => {
  const failedWrite = freshStateDir();
  assert.throws(() => loadInstallSecret(failedWrite, { write: () => { throw new Error('disk full'); }, link: () => {} }), /disk full/);
  assert.deepEqual(readdirSync(failedWrite), [], 'no temp file and no secret after a failed write');
  const noLinks = freshStateDir();
  const linkError = Object.assign(new Error('hard links not supported'), { code: 'EPERM' });
  assert.throws(() => loadInstallSecret(noLinks, { write: (fd, text) => writeFileSync(fd, text), link: () => { throw linkError; } }), /hard links not supported/);
  assert.deepEqual(readdirSync(noLinks), [], 'no temp file after a failed link');
});
