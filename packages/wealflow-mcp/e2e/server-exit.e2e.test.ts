// #1363: a server under test that fails to load must fail its test file in seconds, not hang the run. Ways this could
// fail:
// - a test waits for an answer the dead server never gives, and its open fake CRM keeps the file alive after the
//   test command's timeout fails the test (the run then hangs until the CI job's own limit)
// - the guard ends a file whose server was stopped by its test, or ended cleanly
// - #1373: a server that stays up but stops answering hangs the run: each test times out, but the open fake CRM and
//   server keep the file alive (the guard must close them once the file's tests end, and fail the file naming them)
// - #1373: a test that passes but leaves its server open, or something not handed to the guard, gives a silent pass or
//   a file that never ends
// - #1373: the guard holds up a file that closed everything (it must end at once)
// - #1373: --test-force-exit comes back in the test command (it can drop a failing test and report a pass)
// - #1373: this file's own runs leave a process or a temp folder behind when the guard is broken, or kill this
//   runner's own process group when a run fails to start

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LEFT_OPEN, LINGER_MS, SERVER_EXITED, STILL_OPEN } from './server-exit.ts';

const GUARD = new URL('./server-exit.ts', import.meta.url).href;
// #1373: the test command's own flags, read from package.json, and the CI job's command has the same ones
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };
const flagsOf = (command: string): string[] => command.split(/\s+/).filter((word) => word.startsWith('--test'));
const TEST_FLAGS = flagsOf(PACKAGE.scripts.test);
// #1386: the CI job's e2e command, read from the repo's workflow file when its test runs, not when this file loads. A
// copy with no .github/workflows folder at all (the public tree) has no CI job to compare, so that one test is skipped
// there. A workflows folder without wealflow-gate.yml is an error, so the skip never hides a lost or renamed file here.
const REPO_ROOT = new URL('../../../', import.meta.url);
const ciCommandIn = (root: URL): { command: string } | { skip: string } => {
  if (!existsSync(new URL('.github/workflows/', root))) return { skip: 'no CI workflow folder in this copy' };
  const file = new URL('.github/workflows/wealflow-gate.yml', root);
  if (!existsSync(file)) throw new Error(`.github/workflows has no wealflow-gate.yml in ${fileURLToPath(root)}`);
  const command = readFileSync(file, 'utf8').split('\n').map((line) => line.trim())
    .find((line) => line.startsWith('node --test') && line.includes("'e2e/*.test.ts'")) ?? '';
  return { command };
};
const DEADLINE_MS = 20000;

// Runs one test file the way the test command does, in its own runner (not as a part of this one), and says how it
// ended: its exit code, its output, whether it ended by itself before the deadline, and how long it took. #1373: the
// runner is the leader of its own process group, so on the deadline, and once it has ended, the whole group is killed
// (the file's own process and any server it started), and its temp folder is always removed. A runner that fails to
// start has no pid: nothing is killed (kill(-0) would kill this runner's own group) and the run ends on its error.
type RunOptions = { deadlineMs?: number; execPath?: string; kill?: (pid: number, signal: NodeJS.Signals) => void };
const runFile = async (body: string, options: RunOptions = {}): Promise<{ code: number | null; output: string; ended: boolean; folder: string; ms: number }> => {
  const { deadlineMs = DEADLINE_MS, execPath = process.execPath, kill = process.kill } = options;
  const folder = mkdtempSync(join(tmpdir(), 'wf-mcp-server-exit-'));
  try {
    const file = join(folder, 'one.test.mjs');
    writeFileSync(file, `import { test } from 'node:test';\nimport { createServer } from 'node:http';\nimport { spawn } from 'node:child_process';\nimport { closeAtEnd, endFileIfServerFails } from ${JSON.stringify(GUARD)};\n${body}\n`);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const started = Date.now();
    const child = spawn(execPath, [...TEST_FLAGS, file], { env, cwd: folder, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    const killGroup = () => {
      if (child.pid === undefined) return;
      try { kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone already */ }
    };
    let ended = true;
    const timer = setTimeout(() => { ended = false; killGroup(); }, deadlineMs);
    const code = await new Promise<number | null>((resolve) => {
      child.once('exit', (exitCode) => resolve(exitCode));
      child.once('error', (error) => { output += String(error); resolve(null); });
    });
    clearTimeout(timer);
    const ms = Date.now() - started;
    // a server the file left running when it ended goes too
    killGroup();
    return { code, output, ended, folder, ms };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('#1363: a server that fails to load ends its test file at once, failed, though a fake CRM is still open', async () => {
  // a "server" that fails to load (a missing source file), a fake CRM left listening, and a test that waits for an
  // answer for ever
  const run = await runFile(`test('waits for the server', async () => {
  const crm = createServer();
  await new Promise((resolve) => crm.listen(0, '127.0.0.1', resolve));
  endFileIfServerFails(spawn(process.execPath, ['-e', 'import("./no-such-file.ts")'], { stdio: ['pipe', 'pipe', 'pipe'] }));
  await new Promise(() => {});
});`);
  assert.ok(run.ended, `the file did not end by itself within ${DEADLINE_MS} ms: ${run.output.slice(-400)}`);
  assert.notEqual(run.code, 0, run.output.slice(-400));
  assert.ok(run.output.includes(SERVER_EXITED), run.output.slice(-400));
});

test('#1363: a server stopped by its test, or ending cleanly, leaves the file alone', async () => {
  const run = await runFile(`test('stops its servers', async () => {
  const stopped = endFileIfServerFails(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] }));
  const exited = new Promise((resolve) => stopped.once('exit', resolve));
  stopped.kill();
  await exited;
  const clean = endFileIfServerFails(spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe'] }));
  await new Promise((resolve) => clean.once('exit', resolve));
});`);
  assert.ok(run.ended, run.output.slice(-400));
  assert.equal(run.code, 0, run.output.slice(-400));
  assert.ok(!run.output.includes(SERVER_EXITED), run.output.slice(-400));
});

test('#1373: the test command has no --test-force-exit, in package.json and in the CI job', (t) => {
  assert.ok(!TEST_FLAGS.includes('--test-force-exit'), `package.json's test command: ${PACKAGE.scripts.test}`);
  assert.deepEqual(flagsOf(PACKAGE.scripts.e2e), TEST_FLAGS, 'the e2e command has the same flags');
  const ci = ciCommandIn(REPO_ROOT);
  if ('skip' in ci) return t.skip(ci.skip);
  assert.notEqual(ci.command, '', 'the CI job runs the e2e files');
  assert.ok(!flagsOf(ci.command).includes('--test-force-exit'), `the CI job's command: ${ci.command}`);
});

test('#1386: the CI check is skipped only in a copy with no .github/workflows folder; a folder without the file fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-mcp-ci-file-'));
  try {
    const url = pathToFileURL(join(root, '/'));
    assert.deepEqual(ciCommandIn(url), { skip: 'no CI workflow folder in this copy' });
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    assert.throws(() => ciCommandIn(url), /has no wealflow-gate\.yml/);
    writeFileSync(join(root, '.github', 'workflows', 'wealflow-gate.yml'), "    steps:\n      - run: |\n          node --test --test-force-exit 'e2e/*.test.ts'\n");
    assert.deepEqual(ciCommandIn(url), { command: "node --test --test-force-exit 'e2e/*.test.ts'" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('#1373: every fake CRM and process an e2e file opens is handed to the guard', () => {
  const folder = new URL('./', import.meta.url);
  const checked: string[] = [];
  for (const name of readdirSync(folder).filter((file) => file.endsWith('.ts') && file !== 'server-exit.e2e.test.ts')) {
    const code = readFileSync(new URL(name, folder), 'utf8').split('\n').filter((line) => !line.startsWith('import ')).join('\n');
    const count = (pattern: RegExp) => (code.match(pattern) ?? []).length;
    const servers = count(/createServer\(/g);
    const processes = count(/\bspawn\(/g);
    if (servers + processes > 0) checked.push(name);
    assert.equal(count(/closeAtEnd\(server\)/g), servers, `${name}: a fake CRM not handed to closeAtEnd`);
    assert.equal(count(/(?:endFileIfServerFails|closeAtEnd)\(spawn\(/g), processes, `${name}: a process not handed to the guard`);
  }
  assert.ok(checked.length >= 12, `files checked: ${checked.join(', ')}`);
});

test('#1373: a file whose server stays up but stops answering ends at its test timeout, failed, naming what it left open', async () => {
  // a server that stays up and never answers, a fake CRM left listening, and a test that waits for an answer for ever;
  // its own timeout (2 s here, 60 s in the test command) fails it, and the guard must then close both
  const run = await runFile(`test('waits for an answer', { timeout: 2000 }, async () => {
  const crm = closeAtEnd(createServer());
  await new Promise((resolve) => crm.listen(0, '127.0.0.1', resolve));
  endFileIfServerFails(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] }));
  await new Promise(() => {});
});`);
  assert.ok(run.ended, `the file did not end by itself within ${DEADLINE_MS} ms: ${run.output.slice(-400)}`);
  assert.notEqual(run.code, 0, run.output.slice(-400));
  assert.match(run.output, /timed out after 2000ms/);
  assert.ok(run.output.includes(LEFT_OPEN), run.output.slice(-400));
  assert.match(run.output, /a process \(-e setInterval/);
  assert.match(run.output, /a fake CRM or HTTP server/);
  assert.ok(!run.output.includes(STILL_OPEN), `the guard closed everything itself: ${run.output.slice(-400)}`);
});

test('#1373: a test that passes but leaves its server and fake CRM open fails its file, naming them', async () => {
  const run = await runFile(`test('forgets to close', async () => {
  const crm = closeAtEnd(createServer());
  await new Promise((resolve) => crm.listen(0, '127.0.0.1', resolve));
  endFileIfServerFails(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] }));
});`);
  assert.ok(run.ended, run.output.slice(-400));
  assert.notEqual(run.code, 0, run.output.slice(-400));
  assert.ok(run.output.includes(LEFT_OPEN), run.output.slice(-400));
  assert.match(run.output, /a fake CRM or HTTP server/);
  assert.ok(!run.output.includes(STILL_OPEN), run.output.slice(-400));
});

test('#1373: a server not handed to the guard that keeps a file alive ends it, failed, naming what was open', async () => {
  const run = await runFile(`test('opens a server the guard does not know', async () => {
  const crm = createServer();
  await new Promise((resolve) => crm.listen(0, '127.0.0.1', resolve));
});`);
  assert.ok(run.ended, `the file did not end by itself within ${DEADLINE_MS} ms: ${run.output.slice(-400)}`);
  assert.notEqual(run.code, 0, run.output.slice(-400));
  assert.ok(run.output.includes(STILL_OPEN), run.output.slice(-400));
  assert.match(run.output, /TCPServerWrap/);
  assert.ok(run.ms >= LINGER_MS, `ended after ${run.ms} ms`);
});

test('#1373: a file that closes what it opened ends at once, passed, with no guard message', async () => {
  const run = await runFile(`test('closes its servers', async () => {
  const crm = closeAtEnd(createServer());
  await new Promise((resolve) => crm.listen(0, '127.0.0.1', resolve));
  const server = endFileIfServerFails(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] }));
  try {
    await new Promise((resolve) => server.once('spawn', resolve));
  } finally {
    server.kill();
    await new Promise((resolve) => crm.close(resolve));
  }
});`);
  assert.ok(run.ended, run.output.slice(-400));
  assert.equal(run.code, 0, run.output.slice(-400));
  assert.ok(!run.output.includes(LEFT_OPEN) && !run.output.includes(STILL_OPEN), run.output.slice(-400));
  assert.ok(run.ms < LINGER_MS, `the guard held the file: it ended after ${run.ms} ms`);
});

test('#1373: a run past its deadline is killed whole, the servers it started too, and its temp folder is removed', async () => {
  const keep = mkdtempSync(join(tmpdir(), 'wf-mcp-server-exit-pid-'));
  try {
    const pidFile = join(keep, 'server.pid');
    // a test that starts a "server" and waits for ever, past this run's own 3 s deadline
    const run = await runFile(`import { writeFileSync } from 'node:fs';
test('hangs', async () => {
  const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(${JSON.stringify(pidFile)}, String(server.pid));
  await new Promise(() => {});
});`, { deadlineMs: 3000 });
    assert.equal(run.ended, false, 'the run was stopped at its deadline');
    assert.equal(existsSync(run.folder), false, 'its temp folder is gone');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0);
    const until = Date.now() + 5000;
    while (isAlive(pid) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(isAlive(pid), false, 'the server the run started was killed with it');
  } finally {
    rmSync(keep, { recursive: true, force: true });
  }
});

test('#1373: a run whose runner fails to start ends on its error and kills nothing (never this runner\'s own group)', async () => {
  const missing = join(tmpdir(), `wf-mcp-no-such-node-${process.pid}`);
  assert.equal(existsSync(missing), false);
  const kills: number[] = [];
  const run = await runFile(`test('never runs', () => {});`, { deadlineMs: 3000, execPath: missing, kill: (pid) => { kills.push(pid); } });
  assert.equal(run.ended, true, 'the run ended on the spawn error, not at its deadline');
  assert.equal(run.code, null);
  assert.match(run.output, /ENOENT/);
  assert.deepEqual(kills, [], 'nothing was killed');
  assert.equal(existsSync(run.folder), false, 'its temp folder is gone');
});
