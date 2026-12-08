import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createFocusRetries } from '../focus-retries.ts';

const fakeTimers = () => {
  let now = 0;
  const queue: { at: number; run: () => void; id: number }[] = [];
  let nextId = 0;
  return {
    timers: {
      set: (run: () => void, delayMs: number) => {
        const id = nextId++;
        queue.push({ at: now + delayMs, run, id });
        return id;
      },
      clear: (timer: unknown) => {
        const index = queue.findIndex((entry) => entry.id === timer);
        if (index >= 0) queue.splice(index, 1);
      },
    },
    advanceTo: (time: number) => {
      now = time;
      for (const entry of [...queue].sort((a, b) => a.at - b.at)) {
        if (entry.at <= time && queue.includes(entry)) {
          queue.splice(queue.indexOf(entry), 1);
          entry.run();
        }
      }
    },
  };
};

describe('focus retries', () => {
  it('tries at each delay until stopped', () => {
    const clock = fakeTimers();
    const retries = createFocusRetries([0, 60, 200, 500], clock.timers);
    let tries = 0;
    retries.start(() => tries++);
    clock.advanceTo(600);
    assert.equal(tries, 4);
  });

  it('never moves focus again once focus has moved elsewhere (Tab, Shift+Tab, a click)', () => {
    const clock = fakeTimers();
    const retries = createFocusRetries([0, 60, 200, 500], clock.timers);
    let tries = 0;
    retries.start(() => tries++);
    clock.advanceTo(60);
    retries.stop(); // the list lost focus, or another control took it
    clock.advanceTo(600);
    assert.equal(tries, 2);
  });

  it('starting again drops the earlier retries', () => {
    const clock = fakeTimers();
    const retries = createFocusRetries([0, 200], clock.timers);
    const calls: string[] = [];
    retries.start(() => calls.push('edit'));
    clock.advanceTo(0);
    retries.start(() => calls.push('reject'));
    clock.advanceTo(500);
    assert.deepEqual(calls, ['edit', 'reject', 'reject']);
  });
});
