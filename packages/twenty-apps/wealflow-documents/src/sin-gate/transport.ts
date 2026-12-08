import { DOCLING_SOCKET_VARIABLE, exchangeDocling } from './docling-protocol.ts';
import { createConnection } from 'node:net';

import { type FileHead, readBoundedHead } from '../intake/read-bounded-head.ts';
import { type DestinationAuth, type HttpMethod, resolveRoute, sendsUnmasked } from './destinations.ts';
import { RequestTimedOutError, SinGateRefusedError } from './errors.ts';
import { type ReaderAnswer, exchange } from './reader-protocol.ts';
import { readReaderConfig } from './reader-variables.ts';
import { isClearedPage } from './redact.ts';
import { isReplayNetwork } from './replay.ts';
import { assertMasked } from './sin-rule.ts';
import { type Reservation, SPEND, type SpendLedger } from './spend.ts';
import { listChargeUsd, settledUsd, usageCostUsd, type UsagePrices } from './usage-cost.ts';

// The only module that may reach the network, and only gate.ts may import it: bypass.test.ts
// fails on any other caller. gate.ts checks the request is one it made before calling this.
// The one inbound read, readStoredFile, fetches a file Twenty itself stores (#553).

export type NetworkResponse = { status: number; text: () => Promise<string> };

export type Network = (
  url: string,
  init: { method: HttpMethod; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<NetworkResponse>;

export type OutgoingRequest = {
  destination: string;
  method: HttpMethod;
  path: string;
  body: string | undefined;
  // page pictures redactPage cleared; the last check reads the body without them
  pages: readonly string[];
  // a caller's estimate can only raise the charge, never lower it under the floor or the list (#732)
  estimateUsd: number;
  // the configured prices the answer's own usage is settled at (#637); none settles at the charge
  prices?: UsagePrices;
};

// No ledger here: callOutside forwards only the network and the time limit, so every call meets the one cap (CR-1 B2).
export type SendOptions = { network?: Network; timeoutMs?: number };

// The send and its answer's body under one limit; the timer rejects before the abort, so a cut-off
// send always ends as RequestTimedOutError, whatever the network throws on abort (#638).
const withinTime = async <TResult>(
  timeoutMs: number | undefined,
  work: (signal: AbortSignal | undefined) => Promise<TResult>,
): Promise<TResult> => {
  if (timeoutMs === undefined) return work(undefined);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RequestTimedOutError());
      controller.abort();
    }, Math.max(0, timeoutMs));
  });
  try {
    return await Promise.race([work(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
};

const defaultNetwork: Network = (url, init) => fetch(url, init);

// The auth header is the one value the SIN check skips: a random key can hold a Luhn-valid run
// of nine digits. It comes from the app's secret variable here (provider-key.ts), never from a
// caller. A keyless live call would still carry the page out and get a 401, so it is refused before
// anything is reserved or sent. A replay answers from recordings and needs no key (CR-1 B1).
// A key of only spaces, tabs or newlines is no key: fetch trims it to a bare `Bearer` (CR-1 B1).
const providerKey = (auth: DestinationAuth, network: Network): string | undefined => {
  if (auth.kind === 'none') return undefined;
  const key = process.env[auth.variable]?.trim();
  if (key !== undefined && key !== '') return key;
  if (isReplayNetwork(network)) return undefined;
  throw new SinGateRefusedError(`a live call with no ${auth.variable} set`);
};

// An answer or an error that echoes the key would carry it into a log, a page or a fact (#639).
// A key under 8 characters is left alone: scrubbing it would tear up ordinary text.
const MIN_SCRUBBED_KEY_LENGTH = 8;
const KEY_MARK = '[key removed]';

const withoutKey = (text: string, key: string | undefined): string =>
  key === undefined || key.length < MIN_SCRUBBED_KEY_LENGTH ? text : text.split(key).join(KEY_MARK);

const errorWithoutKey = (error: unknown, key: string | undefined): unknown => {
  if (key === undefined || key.length < MIN_SCRUBBED_KEY_LENGTH) return error;
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  const shown = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
  if (!shown.includes(key) && cause === undefined) return error;
  // a new error with no cause: a fetch failure's cause can hold the request it failed on
  return new Error(withoutKey(error instanceof Error ? error.message : 'a failed call', key));
};

// A gateway's 502 or 504 says nothing of whether Mistral did the work behind it: kept RESERVED with
// its sentAt, like a send cut off (#637, ruling (a) on #694). Mistral's own error answers say it did not.
const MAY_BE_BILLED_STATUSES: ReadonlySet<number> = new Set([502, 504]);

// `ledger` is a test seam only: callOutside never passes it.
export const sendRequest = async (
  request: OutgoingRequest,
  { network = defaultNetwork, timeoutMs }: SendOptions = {},
  ledger: SpendLedger = SPEND,
): Promise<NetworkResponse> => {
  const { destination, url } = resolveRoute(request.destination, request.method, request.path);
  assertMasked(url, 'the outgoing url');
  if (!request.pages.every(isClearedPage)) {
    throw new SinGateRefusedError('a page the redactor did not clear');
  }
  if (request.body !== undefined) {
    const checkedBody = request.pages.reduce(
      (body, page) => body.split(page).join('<page>'),
      request.body,
    );
    assertMasked(checkedBody, 'the outgoing body');
    destination.checkBody(request.path, JSON.parse(request.body));
  }
  const key = providerKey(destination.auth, network);
  const headers: Record<string, string> = {
    ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
  };
  // a replay costs nothing and writes no ledger rows
  if (isReplayNetwork(network)) {
    const response = await network(url, { method: request.method, headers, body: request.body });
    const text = withoutKey(await response.text(), key);
    return { status: response.status, text: async () => text };
  }
  // Built here from the call itself, at list price or above, not from the caller's estimate alone (#732)
  const chargeUsd = Math.max(
    request.estimateUsd,
    destination.floorUsd(request.path),
    listChargeUsd(request.path, request.body, request.prices),
  );
  const reservation = await ledger.reserve(destination.id, chargeUsd);
  // The entry says the call went out before it does (#552): a reservation never marked sent is
  // one whose money was never spent. If that write fails, nothing is sent.
  try {
    await reservation.markSent();
  } catch (error) {
    await reservation.release().catch(() => undefined);
    throw error;
  }
  let status: number;
  let text: string;
  try {
    ({ status, text } = await withinTime(timeoutMs, async (signal) => {
      const response = await network(url, { method: request.method, headers, body: request.body, signal });
      return { status: response.status, text: withoutKey(await response.text(), key) };
    }));
  } catch (error) {
    // No release: a send cut off after it left, by an error or the time limit, may still be billed,
    // so the entry stays RESERVED with its sentAt and keeps counting (CR-1 B1 on #694, ruling (a)).
    throw errorWithoutKey(error, key);
  }
  // After the send, a failed ledger write keeps the answer: the money is spent, and the entry
  // stays RESERVED, which the cap still counts (PM, #561 B3).
  try {
    if (status >= 200 && status < 300) {
      const settled = settledUsd(chargeUsd, usageCostUsd(request.path, text, request.prices));
      await reservation.settle(settled.usd);
      if (settled.basis !== 'usage') logEntry('spend_settled_on_charge', reservation, { basis: settled.basis });
    } else if (MAY_BE_BILLED_STATUSES.has(status)) {
      logEntry('spend_kept_reserved', reservation, { status });
    } else {
      await reservation.release();
    }
  } catch (error) {
    logLedgerWriteFailed(reservation, error);
  }
  return { status, text: async () => text };
};

// the entry and a code only: never the answer, and never the usage it carried
const logEntry = (event: string, reservation: Reservation, detail: Record<string, string | number>): void => {
  const entry = { event, destination: reservation.destination, entryId: reservation.entryId };
  console.info(JSON.stringify({ ...entry, ...detail }));
};

// the error's class only: a message can echo what was written
const logLedgerWriteFailed = (reservation: Reservation, error: unknown): void => {
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  const failure = cause !== undefined ? cause : error;
  const errorClass = failure instanceof Error ? failure.constructor.name : typeof failure;
  console.warn(
    JSON.stringify({
      event: 'spend_ledger_write_failed',
      destination: reservation.destination,
      entryId: reservation.entryId,
      errorClass,
    }),
  );
};

export type ReaderRequest = {
  destination: unknown;
  firstPage: number;
  lastPage: number;
  file: Uint8Array;
  handshakeMs: number;
  answerMs: number;
  slowTurn?: { afterMs: number; notice: () => void };
};

// The one call that carries a document's own bytes, and only to the local page reader. The
// socket path and secret come from the server's environment here, never from a caller.
export const askReader = async (request: ReaderRequest): Promise<ReaderAnswer> => {
  if (!sendsUnmasked(request.destination)) {
    throw new SinGateRefusedError('raw document bytes, to a place that is not the page reader');
  }
  const { socketPath, secret } = readReaderConfig(process.env);
  const socket = createConnection({ path: socketPath });
  try {
    return await exchange(socket, { ...request, secret });
  } finally {
    socket.destroy();
  }
};

export type StoredFileFetch = (
  url: URL,
  init: { method: 'GET'; headers: Record<string, string> },
) => Promise<Response>;

const STORED_FILE_PATH = '/file/';

const defaultStoredFileFetch: StoredFileFetch = (url, init) => fetch(url, init);

// Pinned to Twenty's own server and its file path, with no auth header (a signed url carries
// its token in the query), so this read can never become a second way out.
export const readStoredFile = async (
  url: string,
  maxBytes: number,
  fetchFile: StoredFileFetch = defaultStoredFileFetch,
): Promise<FileHead> => {
  if (url === '') {
    throw new Error('the file has no url');
  }
  const serverUrl = process.env.TWENTY_API_URL;
  if (serverUrl === undefined || serverUrl === '') {
    throw new Error('TWENTY_API_URL is not set');
  }
  const target = new URL(url, serverUrl);
  // Twenty builds file urls from the raw SERVER_URL; one ending in '/' gives '//file/', refused
  // here by name so it reads as a setup fault, not as broken uploads (L1, #548)
  if (target.origin === new URL(serverUrl).origin && target.pathname.startsWith(`/${STORED_FILE_PATH}`)) {
    throw new Error('the file url has a doubled slash: SERVER_URL must not end with /');
  }
  if (target.origin !== new URL(serverUrl).origin || !target.pathname.startsWith(STORED_FILE_PATH)) {
    throw new Error('the file url is not on the Twenty file store');
  }
  const response = await fetchFile(target, {
    method: 'GET',
    headers: { Range: `bytes=0-${maxBytes - 1}` },
  });
  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel();
    throw new Error(`file read answered ${response.status}`);
  }
  return readBoundedHead(response, maxBytes);
};

export const askDocling = async (header: Record<string, unknown>, payload?: Uint8Array): Promise<Record<string, unknown>> => {
  const { socketPath, secret } = readReaderConfig({ ...process.env, WEALFLOW_READER_SOCKET: process.env[DOCLING_SOCKET_VARIABLE] });
  const socket = createConnection({ path: socketPath });
  try { return await exchangeDocling(socket, secret, { header, payload }); }
  finally { socket.destroy(); }
};
