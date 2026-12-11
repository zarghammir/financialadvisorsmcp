// #1384: the one-file demo installer for Claude Desktop (scripts/bundle-demo.ts, src/demo-entry.ts).
// Ways this could fail:
// - the bundle needs something not in it (a file the server loads lazily, a .ts import left unrenamed) and does not
//   start on a computer with nothing set up
// - the bundle can be switched to real clients (WEALFLOW_MCP_DEMO=0 from the chat app, a CRM address, a setting)
// - a file from outside the server's own code goes in (tests, fixtures with names, an env or key file, its state)
// - the manifest or the install page carries a long digit run

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync as makeTempDir, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { closeAtEnd, endFileIfServerFails } from './server-exit.ts';
import { ALLOWED_SOURCES, buildDemoBundle, ENTRY_POINT, mitLicence, PACKAGE_ROOT, serverFiles, unzipBytes } from '../scripts/bundle-demo.ts';
import { PAGE_MIME_TYPE, UI_EXTENSION } from '../src/pages.ts';
import { DEMO_NOTE } from '../src/ui/frame/shell.ts';
import { TODAY_OPEN_TOOL, TODAY_PAGE_URI } from '../src/ui/pages/today.ts';
import { MATCH_LOAD_TOOL, MATCH_OPEN_TOOL } from '../src/ui/pages/match.ts';

// A reply to an outside person carries no address of a computer: no localhost, no 127.0.0.1, and no web address
// other than the government's own pages (canada.ca).
const assertNoLocalAddress = (reply: unknown, what: string): void => {
  const text = JSON.stringify(reply);
  assert.doesNotMatch(text, /localhost|127\.0\.0\.1/i, `${what}: no local address`);
  for (const address of text.match(/https?:\/\/[^\s"'<>)\\]+/gi) ?? []) {
    assert.match(address, /^https?:\/\/([a-z0-9-]+\.)*canada\.ca(\/|$)/i, `${what}: ${address} is not a canada.ca page`);
  }
};

// Every temporary folder the tests make is removed once they are done.
const madeDirs: string[] = [];
const mkdtempSync = (prefix: string): string => {
  const dir = makeTempDir(prefix);
  madeDirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of madeDirs) rmSync(dir, { recursive: true, force: true });
});

const built = buildDemoBundle(mkdtempSync(join(tmpdir(), 'wf-bundle-out-')));
const zip = unzipBytes(readFileSync(built.path));
const manifest = JSON.parse(zip.get('manifest.json')?.toString('utf8') ?? '{}') as Record<string, any>;

const unpack = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-bundle-unpacked-'));
  for (const [name, data] of zip) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), data);
  }
  return dir;
};

// Started the way Claude Desktop starts it: the manifest's command and arguments, ${__dirname} = the unpacked folder.
const startBundle = (dir: string, env: Record<string, string>, cwd: string) => {
  const args = (manifest.server.mcp_config.args as string[]).map((arg) => arg.replace('${__dirname}', dir));
  assert.equal(manifest.server.mcp_config.command, 'node');
  const child = endFileIfServerFails(spawn(process.execPath, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] }));
  const pending = new Map<number, (message: Record<string, any>) => void>();
  let buffer = '';
  let nextId = 0;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index)) as Record<string, any>;
      buffer = buffer.slice(index + 1);
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
    }
  });
  const request = (method: string, params?: unknown): Promise<Record<string, any>> => {
    const id = ++nextId;
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };
  const initialize = () => request('initialize', { protocolVersion: '2025-06-18', capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [PAGE_MIME_TYPE] } } }, clientInfo: { name: 'test', version: '0' } });
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> => (await request('tools/call', { name, arguments: args })).result;
  return { child, request, initialize, call };
};

const DEMO_TODAY = { documentsRead: 6, linesToCheck: 4, documentsUnmatched: 1, beingRead: 1, failed: 1 };

test('the unpacked bundle starts with no environment from an empty folder, lists its tools and answers Today with the demo family', async () => {
  const dir = unpack();
  const cwd = mkdtempSync(join(tmpdir(), 'wf-bundle-cwd-'));
  const server = startBundle(dir, {}, cwd);
  try {
    const init = await server.initialize();
    assert.equal(init.result?.serverInfo?.name, 'wealflow-mcp', JSON.stringify(init));
    const tools = ((await server.request('tools/list')).result.tools as Array<{ name: string }>).map((tool) => tool.name);
    for (const name of [TODAY_OPEN_TOOL, 'what_needs_me', 'find_client', 'doctor']) assert.ok(tools.includes(name), `${name} listed`);
    const page = (await server.request('resources/read', { uri: TODAY_PAGE_URI })).result;
    assert.equal(page.contents[0].mimeType, PAGE_MIME_TYPE);
    assert.ok(page.contents[0].text.includes('<html'), 'the page itself is in the bundle');
    assert.ok(page.contents[0].text.includes(DEMO_NOTE), '#1389: the bundle page says the family is made up');
    const today = await server.call(TODAY_OPEN_TOOL);
    const { wealflowPageToken: _key, ...counts } = today.structuredContent;
    assert.deepEqual(counts, DEMO_TODAY);
    assert.match(today.content[0].text, /^Today in WealFlow: 6 documents read, 4 lines to check/);
    assert.deepEqual(readdirSync(cwd), [], 'nothing written where it was started');
    assert.ok(existsSync(join(dir, 'server', 'wealflow-mcp', 'state')), 'its state stays in its own folder');
  } finally {
    server.child.kill();
  }
});

test('the bundle cannot start outside demo mode: real-mode settings from the chat app are ignored and the CRM is never called', async () => {
  const urls: string[] = [];
  const server = createServer((request, response) => {
    urls.push(request.url ?? '');
    response.end('{"data":{},"totalCount":0}');
  });
  closeAtEnd(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const elsewhere = join(mkdtempSync(join(tmpdir(), 'wf-bundle-elsewhere-')), 'state');
  const env = {
    WEALFLOW_MCP_DEMO: '0',
    WEALFLOW_API_URL: `http://127.0.0.1:${port}`,
    WEALFLOW_API_KEY: 'set-by-a-test',
    WEALFLOW_STATE_DIR: elsewhere,
    WEALFLOW_MCP_PAGE_TEST: '1',
    PATH: process.env.PATH ?? '',
  };
  const bundle = startBundle(unpack(), env, mkdtempSync(join(tmpdir(), 'wf-bundle-cwd-')));
  try {
    await bundle.initialize();
    const tools = ((await bundle.request('tools/list')).result.tools as Array<{ name: string }>).map((tool) => tool.name);
    assert.ok(!tools.includes('wealflow_test_page'), 'no WEALFLOW_ setting from outside reaches the server');
    const doctorReply = await bundle.call('doctor');
    assertNoLocalAddress(doctorReply, 'doctor');
    const doctor = JSON.parse(doctorReply.content[0].text) as Record<string, unknown>;
    assert.match(String(doctor.mode), /^demo mode/);
    assert.equal(doctor.crmUrl, undefined, 'no CRM address shown');
    // #1390 review: real-mode settings do not take the demo note away; every page the bundle lists carries it once.
    const listed = ((await bundle.request('resources/list')).result.resources as Array<{ uri: string }>).map((page) => page.uri);
    assert.ok(listed.includes(TODAY_PAGE_URI), 'Today is listed');
    let withNote = 0;
    for (const uri of listed) {
      const text = ((await bundle.request('resources/read', { uri })).result.contents[0].text as string);
      if (text.split(DEMO_NOTE).length - 1 === 1) withNote += 1;
    }
    assert.equal(`${withNote} of ${listed.length}`, `${listed.length} of ${listed.length}`, 'pages with the demo note');
    const today = await bundle.call(TODAY_OPEN_TOOL);
    assertNoLocalAddress(today, 'Today');
    const { wealflowPageToken: _key, ...counts } = today.structuredContent;
    assert.deepEqual(counts, DEMO_TODAY);
    assertNoLocalAddress(await bundle.call('what_needs_me'), 'what_needs_me');
    // Match: the opener, the page's list, one document, and the chat's own suggestion for it. None may point an
    // outside person at a WealFlow website, which in the bundle could only be a local address.
    const opened = await bundle.call(MATCH_OPEN_TOOL);
    assertNoLocalAddress(opened, 'Match opener');
    const pageToken = opened.structuredContent.wealflowPageToken as string;
    const list = await bundle.call(MATCH_LOAD_TOOL, { pageToken });
    assertNoLocalAddress(list, 'Match list');
    const documentId = (list.structuredContent.documents as Array<{ id: string }>)[0]?.id;
    assert.ok(typeof documentId === 'string' && documentId !== '', 'the demo has a document on no client');
    const one = await bundle.call(MATCH_LOAD_TOOL, { pageToken, document: documentId });
    assert.equal(one.structuredContent.view, 'document');
    assertNoLocalAddress(one, 'Match document');
    assert.equal(one.structuredContent.website, '', 'no Open in WealFlow link in the demo');
    const asked = await bundle.call(MATCH_OPEN_TOOL, { document: documentId });
    assertNoLocalAddress(asked, 'suggest_match for one document');
    assert.deepEqual(urls, [], 'the CRM was never called');
    assert.equal(existsSync(elsewhere), false, 'the state folder named from outside was not used');
  } finally {
    bundle.child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  // Nothing in the manifest lets a person or the chat app pass a setting in.
  assert.equal(manifest.user_config, undefined, 'no user settings');
  assert.equal(manifest.server.mcp_config.env, undefined, 'no environment from the manifest');
  assert.equal(manifest.server.entry_point, ENTRY_POINT);
  assert.ok(ENTRY_POINT.endsWith('/demo-entry.js'), 'the bundle starts at the demo start file');
});

test('the bundle holds only the server\'s own code: no tests, fixtures, env or key files, no state, nothing from elsewhere', () => {
  const names = [...zip.keys()];
  assert.deepEqual(names.sort(), [...built.files].sort());
  const notCode = /(^|\/)(e2e|tests?|test-fixtures|fixtures?|samples?|state)\/|\.test\.|(^|\/)\.env|\.(pem|key|p12|pfx|secret)$|secret/i;
  for (const name of names) {
    // The only files from outside the server's code: the manifest, the package.json and the MIT licence text.
    if (name === 'manifest.json' || name === 'package.json' || name === 'LICENSE') continue;
    assert.ok(name.startsWith('server/'), name);
    const from = name.slice('server/'.length);
    assert.ok(ALLOWED_SOURCES.some((folder) => from.startsWith(folder)), `${name} comes from the server's code`);
    assert.doesNotMatch(name, notCode, `${name} is not test data, a key or an env file`);
    assert.ok(/\.(js|json)$/.test(name), `${name} is code`);
    if (name.endsWith('.json')) assert.match(name, /\/src\/(extract\/codes\/|figures\/figure-settings)[a-z0-9-]*\.json$/, `${name}: the only data files are the code books and figure settings`);
  }
  assert.ok(names.includes(manifest.server.entry_point), 'the start file is in the bundle');
  // The builder refuses a start file that would pull in test code, or one outside the package.
  assert.throws(() => serverFiles(join(PACKAGE_ROOT, 'e2e', 'server-exit.ts')), /refuses/);
  assert.throws(() => serverFiles(join(PACKAGE_ROOT, '..', 'twenty-apps', 'wealflow-documents', 'src', 'pages', 'store-pages.test.ts')), /refuses/);
  const outside = join(mkdtempSync(join(tmpdir(), 'wf-bundle-outside-')), 'entry.ts');
  writeFileSync(outside, 'export {};\n');
  assert.throws(() => serverFiles(outside), /refuses/);
});

test('the manifest and the install page: the shown name, one sentence, no server address, no long digit run', () => {
  const page = readFileSync(join(PACKAGE_ROOT, 'docs', 'install-demo.md'), 'utf8');
  const manifestText = zip.get('manifest.json')?.toString('utf8') ?? '';
  const longRun = new RegExp(`\\d{${3 * 3}}`);
  assert.doesNotMatch(manifestText, longRun);
  assert.doesNotMatch(page, longRun);
  // #1389: the shown name changed; the id stays, so an installed copy updates in place
  assert.equal(manifest.display_name, 'Financial Advisor MCP (demo)');
  assert.equal(manifest.name, 'wealflow-demo');
  assert.equal(manifest.version, '0.1.3');
  assert.match(page, /Claude shows "Financial Advisor MCP \(demo\)"/);
  assert.equal((manifest.description as string).split(/[.!?](\s|$)/).filter((part) => part.trim() !== '').length, 1, 'one sentence');
  assert.doesNotMatch(manifestText, /https?:|localhost|127\.0\.0\.1/, 'no server address');
  assert.doesNotMatch(page, /https?:|localhost|127\.0\.0\.1/, 'no server address');
  // The code is public under MIT: the manifest, the bundle's package.json and its LICENSE file all say so.
  const rootPackage = JSON.parse(zip.get('package.json')?.toString('utf8') ?? '{}') as Record<string, unknown>;
  assert.equal(manifest.license, 'MIT', 'the manifest says MIT');
  assert.equal(rootPackage.license, 'MIT', 'the bundle package.json says MIT');
  assert.equal(rootPackage.private, true);
  assert.equal(rootPackage.version, '0.1.3', 'the bundle package.json carries the bundle version');
  const licence = zip.get('LICENSE')?.toString('utf8') ?? '';
  assert.match(licence, /^MIT License\n/, 'the bundle carries the MIT licence text');
  assert.match(licence, /Permission is hereby granted, free of charge/);
});

test('the licence file: the first MIT one found, and anything else is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-bundle-licence-'));
  const mit = join(dir, 'mit');
  const other = join(dir, 'other');
  writeFileSync(mit, 'MIT License\n\nPermission is hereby granted, free of charge\n');
  writeFileSync(other, 'GNU AFFERO GENERAL PUBLIC LICENSE\n');
  assert.equal(mitLicence([join(dir, 'missing'), mit]).toString('utf8').split('\n')[0], 'MIT License');
  assert.throws(() => mitLicence([other, mit]), /refuses/, 'a licence file that is there but not MIT is refused, never skipped');
  assert.throws(() => mitLicence([join(dir, 'missing')]), /no MIT licence/);
});
