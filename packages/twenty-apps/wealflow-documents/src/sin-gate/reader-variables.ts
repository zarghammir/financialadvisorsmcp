import { SinGateRefusedError } from './errors.ts';

// The local page reader (#520): WealFlow main's reader behind one Unix socket on this machine.
// These settings are WORKSPACE-scoped: a USER-scoped value would override them per person.

export const DOCLING_SOCKET_VARIABLE = 'WEALFLOW_DOCLING_SOCKET';

export const READER_BATCH_VARIABLE = 'WEALFLOW_READER_PAGES_PER_RANGE';

export const readReaderBatchSize = (environment: Record<string, string | undefined>): number => {
  const value = Number(environment[READER_BATCH_VARIABLE] ?? '1');
  return Number.isInteger(value) && value >= 1 && value <= 4 ? value : 1;
};

export const OCR_CONCURRENCY_VARIABLE = 'WEALFLOW_OCR_CONCURRENCY';

// Pages sent to OCR at once: 3 unless the variable names a whole number from 1 to 8. Three matches the
// local Claude adapter's three runs at once, so no page waits for a turn longer than its own time limit.
export const readOcrConcurrency = (environment: Record<string, string | undefined>): number => {
  const value = Number(environment[OCR_CONCURRENCY_VARIABLE] ?? '3');
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 3;
};

export const READER_SOCKET_VARIABLE = 'WEALFLOW_READER_SOCKET';
export const READER_SECRET_VARIABLE = 'WEALFLOW_READER_SECRET';
export const MIN_READER_SECRET_BYTES = 32;
// macOS holds 104 bytes in a socket address, its closing NUL included
export const MAX_SOCKET_PATH_BYTES = 103;

export type ReaderConfig = { socketPath: string; secret: Buffer };

// The SDK's TEXT enum is passed in so these tests run without the SDK installed.
export const buildReaderApplicationVariables = <TTextType extends string>(textType: TTextType) => ({
  [DOCLING_SOCKET_VARIABLE]: {
    universalIdentifier: 'f6c26bbf-5201-47ce-bbf7-13de4f888e71',
    label: 'Local Docling reader socket',
    description: 'Private local Docling socket. Uses the page reader secret. Empty uses the existing word reader.',
    type: textType, scope: 'WORKSPACE' as const, isSecret: false as const, value: '',
  },
  [READER_BATCH_VARIABLE]: {
    universalIdentifier: 'd9308610-8ca8-432f-92bd-9690f9bf226e',
    label: 'Pages per reader batch',
    description: 'Use 1 for dense scanned pages. Maximum 4 pages per batch.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: '1',
  },
  [READER_SOCKET_VARIABLE]: {
    universalIdentifier: 'b520d001-7f3a-4c2d-8e1f-520000000301',
    label: 'Page reader socket',
    description: 'Absolute path of the local page reader’s socket, in a folder only this user can open.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: false as const,
    value: '',
  },
  [READER_SECRET_VARIABLE]: {
    universalIdentifier: 'b520d002-7f3a-4c2d-8e1f-520000000302',
    label: 'Page reader secret',
    description: 'The secret the page reader proves itself with: the same text as its secret file.',
    type: textType,
    scope: 'WORKSPACE' as const,
    isSecret: true as const,
  },
});

const isPlainSocketPath = (path: string): boolean => {
  const segments = path.split('/');
  return (
    path.startsWith('/') &&
    Buffer.byteLength(path, 'utf8') <= MAX_SOCKET_PATH_BYTES &&
    !path.includes('\0') &&
    !segments.includes('..') &&
    !segments.includes('.')
  );
};

// Messages name the rule, never the value.
export const readReaderConfig = (
  environment: Record<string, string | undefined>,
): ReaderConfig => {
  const socketPath = environment[READER_SOCKET_VARIABLE] ?? '';
  if (!isPlainSocketPath(socketPath)) {
    throw new SinGateRefusedError('a reader socket path that is not absolute, plain and short');
  }
  // the helper strips its secret file the same way
  const secret = Buffer.from((environment[READER_SECRET_VARIABLE] ?? '').trim(), 'utf8');
  if (secret.length < MIN_READER_SECRET_BYTES) {
    throw new SinGateRefusedError(`a reader secret shorter than ${MIN_READER_SECRET_BYTES} bytes`);
  }
  return { socketPath, secret };
};

// Unset is a setup choice (a CRM with no reader), not a fault: the job leaves the document alone.
// A value that is set but wrong still fails the document, so a broken setup is seen (product ruling 20).
export const isReaderConfigured = (environment: Record<string, string | undefined>): boolean =>
  [READER_SOCKET_VARIABLE, READER_SECRET_VARIABLE].every((name) => (environment[name] ?? '').trim() !== '');
