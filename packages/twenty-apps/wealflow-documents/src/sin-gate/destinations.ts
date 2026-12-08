import { SinGateRefusedError } from './errors.ts';
import { MISTRAL_KEY_VARIABLE } from './provider-key.ts';

// Where an outside call may go, with the team’s conditions for each place as refusals. A caller
// names a destination and a path, never a URL or a header. Keys are read in transport.ts only.

// 'claude' is the local adapter (packages/wealflow-local-adapter/claude-adapter.ts): the same two calls, answered by the user's
// own Claude Code on this machine. It sits behind the same gate, body checks and spend ledger as Mistral.
export type DestinationId = 'mistral' | 'claude';

export const MODEL_PROVIDER_VARIABLE = 'WEALFLOW_MODEL_PROVIDER';
export const CLAUDE_LOCAL_PROVIDER = 'claude-local';
export const CLAUDE_ADAPTER_KEY_VARIABLE = 'WEALFLOW_CLAUDE_ADAPTER_KEY';
const CLAUDE_ADAPTER_PORT = (() => {
  const port = Number(process.env.WEALFLOW_CLAUDE_ADAPTER_PORT ?? '3499');
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 3499;
})();

// Which place the two model calls go: Mistral unless the workspace variable names the local Claude adapter.
export const modelDestinationId = (environment: Record<string, string | undefined> = process.env): DestinationId =>
  environment[MODEL_PROVIDER_VARIABLE]?.trim() === CLAUDE_LOCAL_PROVIDER ? 'claude' : 'mistral';

export type HttpMethod = 'GET' | 'POST';

export type Route = { method: HttpMethod; path: string | RegExp };

export type DestinationAuth =
  | { kind: 'none' }
  | { kind: 'bearer-from-environment'; variable: string };

export type Destination = {
  id: DestinationId;
  origin: string;
  routes: readonly Route[];
  auth: DestinationAuth;
  // runs on the masked body in the gate and again in the transport; throws SinGateRefusedError
  checkBody: (path: string, body: unknown) => void;
  // the least a call is charged against the monthly cap, whatever a caller estimates (CR-1 B2)
  floorUsd: (path: string) => number;
};

const keysOf = (value: unknown, keys: Set<string> = new Set()): Set<string> => {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, keys));
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      keysOf(item, keys);
    }
  }
  return keys;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const INLINE_PNG = 'data:image/png;base64,';

const isInlinePng = (value: unknown): boolean =>
  typeof value === 'string' && value.startsWith(INLINE_PNG);

// an image named by URL or stored file leaves our control; only an inline page may go
const allImagesInline = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.every(allImagesInline);
  if (typeof value !== 'object' || value === null) return true;
  return Object.entries(value).every(([key, item]) => {
    if (key !== 'image_url') return allImagesInline(item);
    return typeof item === 'string' ? isInlinePng(item) : isInlinePng(asRecord(item).url);
  });
};

const MISTRAL_FORBIDDEN_KEYS = ['file_id', 'document_url', 'tools', 'tool_choice'];

// The OCR model the app sends, with Mistral's list price a page for that model. Pinning a dated
// model (OPEN, the team’s decision) is this one line: its dated name and its own page rate. The
// gate's list, the list price and the OCR caller all read it. 'mistral-ocr-latest' is a moving alias.
// OCR 3 (mistral-ocr-2512) is 2 USD a thousand pages,
// and OCR 4.1 is 4. The alias takes the highest current page rate in case it moves.
// Source: docs.mistral.ai/models/pricing, checked by the team on 2026-11-12.
export const MISTRAL_OCR = Object.freeze({ model: 'mistral-ocr-latest', usdPerPage: 0.004 });

// The models the gate lets out, in code on purpose (#643 item 4): a model's list price sits beside
// it, so a model set from config alone could be counted under what Mistral bills. The extract model
// (WEALFLOW_EXTRACT_MODEL) must be on this list; one that is not fails before anything is spent.
// OPEN: the owner pins dated model ids; "-latest" can move to a new model without notice
const MISTRAL_MODELS: Readonly<Record<string, readonly string[]>> = {
  '/v1/ocr': [MISTRAL_OCR.model],
  '/v1/chat/completions': ['mistral-small-latest'],
};

export const mistralAllowsModel = (path: string, model: unknown): boolean =>
  Object.prototype.hasOwnProperty.call(MISTRAL_MODELS, path) && MISTRAL_MODELS[path].includes(model as string);

// Floors, not prices: the least a call reserves, so an estimate can raise its charge but never
// lower it. A settle can go above a floor (list prices below). An OCR call carries one page (the
// body check allows one inline document).
export const MISTRAL_FLOORS_USD: Readonly<Record<string, number>> = Object.freeze({
  '/v1/ocr': 0.002,
  '/v1/chat/completions': 0.001,
});

// Mistral's list prices a unit, from docs.mistral.ai/models/pricing (checked by the team, 2026-11-12).
// A call reserves and settles at the larger of these and the configured price, so a price set too
// low (a slipped decimal) cannot count a call under what Mistral bills (CR-1 B1 and N1 on #718).
// - Chat: mistral-small-2603, 0.15 USD a million tokens in and 0.60 out.
// - OCR: the sent model's own page rate, from MISTRAL_OCR above.
export const MISTRAL_LIST_PRICES_USD = Object.freeze({
  ocrPerPage: MISTRAL_OCR.usdPerPage,
  chatPerMillionIn: 0.15,
  chatPerMillionOut: 0.6,
});

const mistralFloorUsd = (path: string): number => {
  const floor = MISTRAL_FLOORS_USD[path];
  if (!(floor > 0)) throw new SinGateRefusedError('a path with no price floor');
  return floor;
};

const checkMistralBody = (path: string, body: unknown): void => {
  const record = asRecord(body);
  const forbidden = MISTRAL_FORBIDDEN_KEYS.filter((key) => keysOf(body).has(key));
  if (forbidden.length > 0) {
    throw new SinGateRefusedError(`a forbidden field (${forbidden.join(', ')})`);
  }
  if (!mistralAllowsModel(path, record.model)) {
    throw new SinGateRefusedError('a model not on the list for this path');
  }
  if (record.stream !== undefined && record.stream !== false) {
    throw new SinGateRefusedError('a streamed answer');
  }
  if (!allImagesInline(body)) throw new SinGateRefusedError('an image that is not an inline PNG');
  if (path === '/v1/ocr') {
    const document = asRecord(record.document);
    if (document.type !== 'image_url' || !isInlinePng(document.image_url)) {
      throw new SinGateRefusedError('an OCR page goes inline as a Base64 PNG, never a URL or a file');
    }
  }
};

export const DESTINATIONS: Readonly<Record<DestinationId, Destination>> = Object.freeze({
  mistral: Object.freeze({
    id: 'mistral',
    // the team’s condition: the US endpoint only
    origin: 'https://api.us.mistral.ai',
    routes: Object.freeze([
      { method: 'POST', path: '/v1/ocr' },
      { method: 'POST', path: '/v1/chat/completions' },
    ] as const),
    auth: Object.freeze({ kind: 'bearer-from-environment', variable: MISTRAL_KEY_VARIABLE } as const),
    checkBody: checkMistralBody,
    floorUsd: mistralFloorUsd,
  }),
  claude: Object.freeze({
    id: 'claude',
    // this machine only: a loopback address and a fixed port, never a name or a setting that can point elsewhere
    origin: `http://127.0.0.1:${CLAUDE_ADAPTER_PORT}`,
    routes: Object.freeze([
      { method: 'POST', path: '/v1/ocr' },
      { method: 'POST', path: '/v1/chat/completions' },
    ] as const),
    auth: Object.freeze({ kind: 'bearer-from-environment', variable: CLAUDE_ADAPTER_KEY_VARIABLE } as const),
    // the same rules as for Mistral: an inline PNG page, a listed model name, no stream, no files by URL
    checkBody: checkMistralBody,
    // The subscription has no price a call. The ledger keeps Mistral's list figures as a measure of
    // use, so its monthly cap still limits how much runs through the adapter.
    floorUsd: mistralFloorUsd,
  }),
});

// The one place a document's own bytes go, unmasked: the local page reader, which redacts them.
export type ReaderDestination = { readonly id: 'reader'; readonly socketVariable: string };

export const READER_DESTINATION: ReaderDestination = Object.freeze({
  id: 'reader',
  socketVariable: 'WEALFLOW_READER_SOCKET',
});

// By identity, not by shape: a look-alike naming the same socket is still refused (L1 on #520).
export const sendsUnmasked = (destination: unknown): destination is ReaderDestination =>
  destination === READER_DESTINATION;

const routeMatches = (route: Route, method: string, path: string): boolean =>
  route.method === method &&
  (typeof route.path === 'string' ? route.path === path : route.path.test(path));

export const resolveRoute = (
  id: unknown,
  method: unknown,
  path: unknown,
): { destination: Destination; url: string } => {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(DESTINATIONS, id)) {
    throw new SinGateRefusedError('an unknown destination');
  }
  const destination = DESTINATIONS[id as DestinationId];
  const allowed =
    typeof method === 'string' &&
    typeof path === 'string' &&
    path.startsWith('/') &&
    !/[?#%\\]|\.\./.test(path) &&
    destination.routes.some((route) => routeMatches(route, method, path));
  if (!allowed) throw new SinGateRefusedError(`a method or path ${destination.id} does not allow`);
  const url = destination.origin + path;
  if (new URL(url).origin !== destination.origin) {
    throw new SinGateRefusedError('a path that leaves its destination');
  }
  return { destination, url };
};
