import { createHash, randomBytes } from 'node:crypto';
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// #988 (the five-file case, 17 Nov): the server and the worker each kept their own line of six, so
// the reader had eight in work. The places are files in one folder every process of this user
// shares: a place is a file only one process can create, removed when the read ends. They hold a
// process id and a random mark, never anything of a document.

export type ReaderPlaces = {
  // the way to give the place back, or undefined when none came free in the wait given
  take: (waitMs: number) => Promise<(() => void) | undefined>;
};

export const PLACE_POLL_MS = 250;
// longer than any read holds one: the longest wait for the reader's own turn, then its answer
export const STALE_PLACE_MS = 420_000;

export type PlacesOptions = {
  pollMs?: number;
  staleMs?: number;
  processId?: number;
  isAlive?: (processId: number) => boolean;
  now?: () => number;
  // told once, by code only, when the folder can't be used and reads go on without the shared cap
  onUnavailable?: (code: string) => void;
};

const processIsAlive = (processId: number): boolean => {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    // no such process; any other answer (not ours to signal) means it is there
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? 'unknown';

export const placesFolder = (socketPath: string): string =>
  join(tmpdir(), `wealflow-reader-${createHash('sha256').update(socketPath).digest('hex').slice(0, 16)}`);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const sharedReaderPlaces = (folder: string, places: number, options: PlacesOptions = {}): ReaderPlaces => {
  const { pollMs = PLACE_POLL_MS, staleMs = STALE_PLACE_MS, processId = process.pid, isAlive = processIsAlive, now = Date.now } = options;
  let takeovers = 0;
  let told = false;
  const open = (): void => {
    // a folder that is someone else's, or a link to one, is never written in
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const found = lstatSync(folder);
    if (!found.isDirectory() || (typeof process.getuid === 'function' && found.uid !== process.getuid())) {
      throw Object.assign(new Error('not this user’s folder'), { code: 'NOT_OWN_FOLDER' });
    }
  };
  // A place whose holder is gone (its process ended, or it is older than any read lasts) is moved
  // aside in one rename, so of two that see it stale one takes it. A live one caught by a late
  // rename is put back by a link, which never replaces a file.
  const clearStale = (place: string): void => {
    let mark: string;
    let age: number;
    try {
      mark = readFileSync(place, 'utf8');
      age = now() - statSync(place).mtimeMs;
    } catch {
      return;
    }
    const holder = Number(mark.split(' ')[0]);
    const stale = age > staleMs || (Number.isInteger(holder) && holder > 0 && !isAlive(holder));
    // a mark still being written is empty for a moment, and names no holder: left until it is old
    if (!stale) return;
    takeovers += 1;
    const aside = `${place}.gone-${processId}-${takeovers}`;
    try {
      renameSync(place, aside);
    } catch {
      return;
    }
    try {
      if (readFileSync(aside, 'utf8') !== mark) linkSync(aside, place);
    } catch {
      // the place was taken meanwhile: its old holder reads on without one, a rare one over the cap
    }
    try {
      unlinkSync(aside);
    } catch {
      // nothing to remove
    }
  };
  const tryTake = (): (() => void) | undefined => {
    for (let index = 0; index < places; index += 1) {
      const place = join(folder, `place-${index}`);
      const mark = `${processId} ${randomBytes(8).toString('hex')}`;
      for (const attempt of ['first', 'after clearing']) {
        try {
          const file = openSync(place, 'wx', 0o600);
          writeSync(file, mark);
          closeSync(file);
          // the folder is kept: removed here, it could vanish between another process's mkdir and
          // its take, and that read would go on with no place (#988 review)
          return () => {
            try {
              if (readFileSync(place, 'utf8') === mark) unlinkSync(place);
            } catch {
              // taken over as stale
            }
          };
        } catch (error) {
          if (codeOf(error) !== 'EEXIST') throw error;
          if (attempt === 'first') clearStale(place);
        }
      }
    }
    return undefined;
  };
  return {
    take: async (waitMs) => {
      const began = now();
      let reopened = false;
      for (;;) {
        try {
          open();
          const release = tryTake();
          if (release !== undefined) return release;
        } catch (error) {
          // the folder went away under us (a cleaner of the temporary folder): made again, once
          if (codeOf(error) === 'ENOENT' && !reopened) {
            reopened = true;
            continue;
          }
          // The cap can't be kept, which is no fault of a document: the read goes on, and the
          // reader's own line holds what comes.
          if (!told) options.onUnavailable?.(codeOf(error));
          told = true;
          return () => {};
        }
        const left = waitMs - (now() - began);
        if (left <= 0) return undefined;
        await sleep(Math.min(pollMs, left));
      }
    },
  };
};
