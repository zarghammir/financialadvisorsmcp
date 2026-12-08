import { type DatabaseEventBatchPayload, type DatabaseEventPayload } from 'twenty-sdk/define';

import { errorClass } from '../pages/store-pages.ts';

export class BatchEventsFailedError extends Error {
  constructor(name: string, failed: number, total: number) {
    super(`${name}: ${failed} of ${total} events failed`);
    this.name = 'BatchEventsFailedError';
  }
}

type WarnLogger = { warn: (line: string) => void };

// In order and one at a time, as single-event runs went (#643). A failed event is logged once and not
// retried, as before; the rest still run. The run rejects at the end only so the failure shows in
// Twenty's run log: Twenty reruns only a RetryableLogicFunctionError, and the review guard acts on the
// event's snapshot, so it must re-read the fact before a batch may ever be retried.
export const forEachEvent = async <TEvent, TResult>(
  name: string,
  events: readonly TEvent[] | undefined,
  step: (event: TEvent) => Promise<TResult>,
  logger: WarnLogger = console,
): Promise<TResult[]> => {
  const results: TResult[] = [];
  const list = events ?? [];
  let failed = 0;
  for (const event of list) {
    try {
      results.push(await step(event));
    } catch (error) {
      failed += 1;
      // the class only: a message could carry a value
      logger.warn(JSON.stringify({ event: name, outcome: 'event_failed', error: errorClass(error) }));
    }
  }
  if (failed > 0) throw new BatchEventsFailedError(name, failed, list.length);
  return results;
};

// A batch trigger's handler that gives each event the single-event handler, with that event's own actor.
// One argument: Twenty passes handlers a second, its execution context.
export const eachEvent =
  <TEvent, TResult>(
    name: string,
    single: (payload: DatabaseEventPayload<TEvent>) => Promise<TResult>,
    logger: WarnLogger = console,
  ) =>
  ({ events, ...metadata }: DatabaseEventBatchPayload<TEvent>): Promise<TResult[]> =>
    forEachEvent(name, events, (event) => single({ ...metadata, ...event }), logger);
