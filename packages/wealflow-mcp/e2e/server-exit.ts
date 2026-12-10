import { after } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import type { Server } from 'node:http';

// #1363: a server under test that exits with an error by itself (a source file that fails to load, or a crash) never
// answers, so its test would wait for ever. The whole test file ends here at once, failed, and the run fails in seconds
// instead of one timeout per test that waits on it.
// A server stopped by its test (kill(), a signal) or ending cleanly (code 0) is left alone. Only the exit is watched:
// reading the server's output here could take lines a test reads later.
export const SERVER_EXITED = 'The server under test exited with an error before its test ended (did a source file fail to load? run `node src/server.ts` to see).';
export const endFileIfServerFails = <T extends ChildProcess>(child: T): T => {
  closeAtEnd(child);
  child.once('exit', (code, signal) => {
    if (signal !== null || code === 0 || code === null) return;
    process.stderr.write(`${SERVER_EXITED} Exit code ${code}.\n`);
    process.exit(1);
  });
  return child;
};

// #1373: a server that stays up but stops answering never exits, so the guard above never sees it. The test command's
// timeout (--test-timeout) fails each test waiting on it, but a test that timed out never reaches its own `finally`, so
// the fake CRM and the server it opened stayed open and kept the file alive until the CI job's time limit. So every
// fake CRM and every process a test file starts is handed to closeAtEnd, and once the file's tests have ended:
// - whatever is still open is closed here, and the file fails, naming it (LEFT_OPEN): a test that timed out, or one
//   that forgot to close what it opened, is a clear failure, never a silent pass
// - if anything else still keeps the file alive LINGER_MS later (a server or timer not handed here), the file ends,
//   failed, naming what was open (STILL_OPEN), instead of running for ever
// A file that closed everything ends at once: the LINGER_MS timer does not keep it alive.
// The test command has no --test-force-exit: with it, node can report a pass and drop a failing test (#1373 review).
export const LEFT_OPEN = 'A test file left these open when its tests ended (closed now by e2e/server-exit.ts):';
export const STILL_OPEN = 'A test file was still running after its tests ended (ended now by e2e/server-exit.ts); open:';
export const LINGER_MS = 5000;
const opened = new Set<ChildProcess | Server>();
export const closeAtEnd = <T extends ChildProcess | Server>(thing: T): T => {
  opened.add(thing);
  return thing;
};
const isProcess = (thing: ChildProcess | Server): thing is ChildProcess => 'spawnargs' in thing;
after(() => {
  const left: string[] = [];
  for (const thing of opened) {
    if (isProcess(thing)) {
      if (thing.exitCode !== null || thing.signalCode !== null || thing.killed) continue;
      left.push(`a process (${thing.spawnargs.slice(1).join(' ').slice(0, 80)})`);
      thing.kill('SIGKILL');
    } else {
      if (thing.listening) {
        left.push('a fake CRM or HTTP server');
        thing.close();
      }
      thing.closeAllConnections();
    }
  }
  setTimeout(() => {
    process.stderr.write(`${STILL_OPEN} ${process.getActiveResourcesInfo().join(', ')}.\n`);
    process.exit(1);
  }, LINGER_MS).unref();
  if (left.length > 0) throw new Error(`${LEFT_OPEN} ${left.join(', ')}.`);
});
