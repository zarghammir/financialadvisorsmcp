export class SinGateRefusedError extends Error {
  readonly code = 'SIN_GATE_REFUSED';

  constructor(reason: string) {
    super(`SIN_GATE_REFUSED: ${reason} (no value shown)`);
  }
}

// A send cut off at its time limit. It may have reached the provider, so it is never sent again (#638).
export class RequestTimedOutError extends Error {
  readonly code = 'REQUEST_TIMED_OUT';

  constructor() {
    super('the request timed out');
  }
}
