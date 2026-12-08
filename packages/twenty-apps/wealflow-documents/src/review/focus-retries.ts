type Timers = {
  set: (run: () => void, delayMs: number) => unknown;
  clear: (timer: unknown) => void;
};

const BROWSER_TIMERS: Timers = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

// Twenty draws a new element a moment after the widget renders it, so one early focus() can be lost.
// The caller stops the retries as soon as focus lands or moves anywhere else, so a user is never pulled back.
export const createFocusRetries = (delaysMs: readonly number[], timers: Timers = BROWSER_TIMERS) => {
  let pending: unknown[] = [];
  const stop = () => {
    for (const timer of pending) timers.clear(timer);
    pending = [];
  };
  const start = (focus: () => void) => {
    stop();
    pending = delaysMs.map((delayMs) => timers.set(focus, delayMs));
  };
  return { start, stop };
};
