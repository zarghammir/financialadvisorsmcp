import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DESTINATIONS, type DestinationId, type HttpMethod } from './destinations.ts';
import type { Network } from './gate.ts';

// Keyless tests and demos answer from recorded responses, never the network. A recording is made
// only from a synthetic document on a run the owner pays for, and lives at
// fixtures/<destination>/<path>/<name>.json.

export type Recording = {
  destination: DestinationId;
  method: HttpMethod;
  path: string;
  status: number;
  body: string;
};

// found on use, never at import: a bundled logic function has no import.meta.dirname, and
// check-document bundles this file through transport.ts
const fixturesRoot = (): string => join(import.meta.dirname, '..', '..', 'fixtures');
const SAFE_NAME = /^[a-z0-9][a-z0-9-]*$/;

export const loadRecording = (
  destination: DestinationId,
  path: string,
  name: string,
  root: string = fixturesRoot(),
): Recording => {
  const segments = path.split('/').filter((segment) => segment !== '');
  const safe = [...segments, name].every((part) => SAFE_NAME.test(part));
  if (!Object.prototype.hasOwnProperty.call(DESTINATIONS, destination) || !safe) {
    throw new Error('a recording outside the fixtures folder');
  }
  const file = JSON.parse(readFileSync(join(root, destination, ...segments, `${name}.json`), 'utf8'));
  const method: HttpMethod = file.method === 'GET' ? 'GET' : 'POST';
  return { destination, method, path, status: file.status, body: JSON.stringify(file.body) };
};

// Only replayNetwork adds to this, so no live network can pass for a replay and skip the key.
const REPLAY_NETWORKS = new WeakSet<object>();

export const isReplayNetwork = (network: unknown): boolean =>
  typeof network === 'function' && REPLAY_NETWORKS.has(network);

// Each recording answers once, in order; anything else is refused, never sent.
export const replayNetwork = (recordings: readonly Recording[]): Network & { unused: () => number } => {
  const waiting = [...recordings];
  const network: Network = async (url, init) => {
    const index = waiting.findIndex(
      (recording) =>
        DESTINATIONS[recording.destination].origin + recording.path === url &&
        recording.method === init.method,
    );
    if (index < 0) throw new Error('no recording left for this destination and path');
    const [recording] = waiting.splice(index, 1);
    return { status: recording.status, text: async () => recording.body };
  };
  REPLAY_NETWORKS.add(network);
  return Object.assign(network, { unused: () => waiting.length });
};
