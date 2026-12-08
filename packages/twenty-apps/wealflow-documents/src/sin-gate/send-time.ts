// With less than this left before the run must stop, no send starts: it would be cut off, maybe billed (#638).
export const MIN_SEND_MS = 5_000;

// One send's time limit: its own cap or the time the run has left, whichever is shorter;
// undefined when too little is left to start one.
export const sendTimeoutMs = (capMs: number, deadlineAt: number | undefined, now: number): number | undefined => {
  if (deadlineAt === undefined) return capMs;
  const left = deadlineAt - now;
  return left < MIN_SEND_MS ? undefined : Math.min(capMs, left);
};
