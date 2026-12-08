import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { placesFolder, sharedReaderPlaces, STALE_PLACE_MS } from './reader-places.ts';

// #988: the places at the reader, shared by every process. Each `sharedReaderPlaces` here stands
// for one process: they share nothing but the folder.
const PLACES = 2;
const SHORT_WAIT_MS = 60;
const POLL_MS = 10;
const OTHER_PROCESS = 4_000_001;
const MARK = /^\d+ [0-9a-f]{16}$/;

describe('the places at the reader, shared by every process', () => {
  let root = '';
  let folder = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wfp-'));
    folder = join(root, 'places');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const taken = async (places: ReturnType<typeof sharedReaderPlaces>, waitMs = 0): Promise<() => void> => {
    const release = await places.take(waitMs);
    assert.ok(release !== undefined, 'no place came free');
    return release;
  };

  it('gives two processes together no more than the places there are', async () => {
    const server = sharedReaderPlaces(folder, PLACES, { pollMs: POLL_MS });
    const worker = sharedReaderPlaces(folder, PLACES, { pollMs: POLL_MS });
    const first = await taken(server);
    await taken(worker);

    assert.equal(await server.take(SHORT_WAIT_MS), undefined);
    assert.equal(await worker.take(SHORT_WAIT_MS), undefined);

    const waiting = worker.take(1_000);
    first();
    assert.ok((await waiting) !== undefined, 'the place given back was not taken');
    assert.equal(await server.take(0), undefined);
  });

  it('keeps nothing of a document in a place: a process id and a random mark', async () => {
    const places = sharedReaderPlaces(folder, PLACES);
    await taken(places);
    await taken(places);

    const files = readdirSync(folder);
    assert.deepEqual(files.sort(), ['place-0', 'place-1']);
    for (const file of files) assert.match(readFileSync(join(folder, file), 'utf8'), MARK);
  });

  // a folder removed on the last release could vanish between another process's mkdir and its take
  it('removes its place, and keeps the folder once no place is held', async () => {
    const places = sharedReaderPlaces(folder, PLACES);
    const first = await taken(places);
    const second = await taken(places);

    first();
    assert.deepEqual(readdirSync(folder), ['place-1']);
    second();
    assert.deepEqual(readdirSync(folder), []);
  });

  it('makes the folder again when something removed it, and still keeps the count', async () => {
    const codes: string[] = [];
    const places = sharedReaderPlaces(folder, 1, { onUnavailable: (code) => codes.push(code) });
    (await taken(places))();
    rmSync(folder, { recursive: true });

    await taken(places);

    assert.equal(await places.take(0), undefined);
    assert.deepEqual(codes, []);
  });

  it('takes the place of a process that ended without giving it back', async () => {
    const ended = sharedReaderPlaces(folder, 1, { processId: OTHER_PROCESS });
    await taken(ended);
    const alive = (processId: number): boolean => processId !== OTHER_PROCESS;

    assert.equal(await sharedReaderPlaces(folder, 1, { isAlive: () => true }).take(0), undefined);
    await taken(sharedReaderPlaces(folder, 1, { isAlive: alive }));
    assert.deepEqual(readdirSync(folder), ['place-0']);
  });

  it('takes a place held longer than any read lasts, and not one a moment younger', async () => {
    await taken(sharedReaderPlaces(folder, 1));
    const at = Date.now();

    assert.equal(await sharedReaderPlaces(folder, 1, { now: () => at + STALE_PLACE_MS - 1_000 }).take(0), undefined);
    await taken(sharedReaderPlaces(folder, 1, { now: () => at + STALE_PLACE_MS + 1_000 }));
  });

  it('leaves a place alone when its old holder gives it back after another took it over', async () => {
    const release = await taken(sharedReaderPlaces(folder, 1, { processId: OTHER_PROCESS }));
    await taken(sharedReaderPlaces(folder, 1, { isAlive: (processId) => processId !== OTHER_PROCESS }));

    release();

    assert.deepEqual(readdirSync(folder), ['place-0']);
    assert.equal(await sharedReaderPlaces(folder, 1).take(0), undefined);
  });

  it('lets the read go on, and says so once, when the folder can’t be used', async () => {
    writeFileSync(folder, 'not a folder');
    const codes: string[] = [];
    const places = sharedReaderPlaces(folder, 1, { onUnavailable: (code) => codes.push(code) });

    await taken(places);
    await taken(places);

    assert.equal(codes.length, 1);
    assert.equal(readFileSync(folder, 'utf8'), 'not a folder');
  });

  it('writes nothing through a link put where the folder should be', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, folder);
    const codes: string[] = [];

    await taken(sharedReaderPlaces(folder, 1, { onUnavailable: (code) => codes.push(code) }));

    assert.deepEqual(codes, ['NOT_OWN_FOLDER']);
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  it('names one folder a reader socket, and another for another reader', () => {
    assert.equal(placesFolder('/made-up/reader-a'), placesFolder('/made-up/reader-a'));
    assert.notEqual(placesFolder('/made-up/reader-a'), placesFolder('/made-up/reader-b'));
    assert.ok(!placesFolder('/made-up/reader-a').includes('reader-a'));
  });

  it('holds across two real processes, and frees a killed one’s places', async () => {
    const script = [
      `import { sharedReaderPlaces } from ${JSON.stringify(join(import.meta.dirname, 'reader-places.ts'))};`,
      `const places = sharedReaderPlaces(${JSON.stringify(folder)}, ${PLACES});`,
      `for (let held = 0; held < ${PLACES}; held += 1) await places.take(0);`,
      `console.log('held');`,
      `setInterval(() => {}, 1_000);`,
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', () => resolve());
        child.once('exit', () => reject(new Error('the other process ended early')));
      });
      const mine = sharedReaderPlaces(folder, PLACES, { pollMs: POLL_MS });

      assert.equal(await mine.take(SHORT_WAIT_MS), undefined);

      const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await ended;
      await taken(mine, 1_000);
      await taken(mine, 1_000);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
