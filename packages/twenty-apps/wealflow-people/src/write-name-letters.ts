import { type CoreApiClient } from 'twenty-client-sdk/core';
import { RetryableLogicFunctionError } from 'twenty-sdk/logic-function';

import { letterForPersonName, type PersonNameParts } from 'src/name-letter';

const UPDATE_CHUNK_SIZE = 200;
const MAX_RATE_LIMIT_RETRIES = 8;
const DEFAULT_RETRY_DELAY_MS = 1500;

export type PersonNameLetterRecord = {
  id?: string | null;
  name?: PersonNameParts | null;
  nameLetter?: string | null;
};

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// The live handlers time out at 30 seconds and the install hook at 900, so each run keeps a
// margin and asks the platform to run again before the clock does it silently.
export const LIVE_HANDLER_BUDGET_MS = 20_000;
export const BACKFILL_BUDGET_MS = 840_000;

export const deadlineIn = (milliseconds: number): number =>
  Date.now() + milliseconds;

// A request that is still open at the deadline is given up on, so the error below is thrown before
// the platform stops the run. The request cannot be cancelled; the writes are safe to repeat.
const settleBefore = <TResult>(
  work: Promise<TResult>,
  deadline: number,
): Promise<TResult> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new RetryableLogicFunctionError('DEADLINE_REACHED')),
      Math.max(0, deadline - Date.now()),
    );

    work.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

// The API allows about 100 requests a minute per key, so wait out a rate limit, but never past
// the deadline: past it, throw so the platform retries, instead of being cut off mid-sleep.
export const withRateLimitRetry = async <TResult>(
  request: () => Promise<TResult>,
  deadline: number,
): Promise<TResult> => {
  for (let attempt = 0; ; attempt += 1) {
    if (Date.now() >= deadline) {
      throw new RetryableLogicFunctionError('RATE_LIMITED');
    }

    try {
      return await settleBefore(request(), deadline);
    } catch (error) {
      const details = JSON.stringify(
        (error as { errors?: unknown }).errors ?? String(error),
      );

      if (!details.includes('RATE_LIMITED')) {
        throw error;
      }

      const retryAfter = Number(/"retryAfterMs":(\d+)/.exec(details)?.[1]);
      const wait = Math.max(retryAfter || 0, DEFAULT_RETRY_DELAY_MS);

      if (attempt >= MAX_RATE_LIMIT_RETRIES || Date.now() + wait >= deadline) {
        throw new RetryableLogicFunctionError('RATE_LIMITED');
      }

      await sleep(wait);
    }
  }
};

// A person with no name object is skipped, not read as blank: an event can arrive without a
// field the caller may not read, and a blank would overwrite a correct letter with HASH.
export const collectMismatchedIdsByLetter = (
  people: readonly PersonNameLetterRecord[],
): Map<string, string[]> => {
  const idsByLetter = new Map<string, string[]>();

  for (const person of people) {
    if (!person.id || !person.name) {
      continue;
    }

    const letter = letterForPersonName(person.name);

    if (person.nameLetter === letter) {
      continue;
    }

    const ids = idsByLetter.get(letter);

    if (ids) {
      ids.push(person.id);
    } else {
      idsByLetter.set(letter, [person.id]);
    }
  }

  return idsByLetter;
};

// One bulk update per letter and chunk keeps this far below the request limit.
export const writeNameLetters = async (
  client: CoreApiClient,
  idsByLetter: ReadonlyMap<string, readonly string[]>,
  deadline: number,
): Promise<void> => {
  for (const [letter, ids] of idsByLetter) {
    for (let start = 0; start < ids.length; start += UPDATE_CHUNK_SIZE) {
      const chunk = ids.slice(start, start + UPDATE_CHUNK_SIZE);

      // The published client is generated before this app adds nameLetter.
      const data: Record<string, unknown> = { nameLetter: letter };

      await withRateLimitRetry(
        () =>
          client.mutation({
            updatePeople: {
              __args: { filter: { id: { in: [...chunk] } }, data },
              id: true,
            },
          } as Parameters<CoreApiClient['mutation']>[0]),
        deadline,
      );
    }
  }
};

export const syncPersonNameLetters = async (
  client: CoreApiClient,
  people: readonly PersonNameLetterRecord[],
  deadline: number,
): Promise<void> => {
  await writeNameLetters(
    client,
    collectMismatchedIdsByLetter(people),
    deadline,
  );
};
