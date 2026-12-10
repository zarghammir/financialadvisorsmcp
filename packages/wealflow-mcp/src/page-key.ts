import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The page key (#1304 page frame). The opening tool hands its page a signed key; every page-only tool
// must send it back. The key is checked by its signature, not by a list in memory, so any server process
// of this install can check it: Claude Desktop runs one process for the chat and another for the page.
//
// Key = page id + expiry + random nonce + HMAC-SHA256 of the three with this install's secret.
// The secret sits in the state folder (mode 600), made once; a second process starting at the same
// moment ends up reading the same file. Every part is written in the letters a to p (one per half byte)
// and joined with "z", so the SIN mask can never touch a key. Keys and the secret are never logged.

export const PAGE_KEY_TTL_MS = 30 * 60 * 1000;
export const PAGE_KEY_SECRET_FILE = 'page-key.secret';

export type PageKeyCheck = 'ok' | 'no key' | 'bad signature' | 'expired' | 'wrong page' | 'wrong client';

// #1366: a page opened for one client (Edit) carries that client in its signed page part, after this mark:
// "ui://wealflow/edit#person:<id>". The mark is never in a page address.
const SUBJECT_MARK = '#';
const signedPage = (pageUri: string, subject: string | undefined): string => (subject === undefined ? pageUri : `${pageUri}${SUBJECT_MARK}${subject}`);

const SECRET_HEX = /^[0-9a-f]{64}$/;
const LETTERS = 'abcdefghijklmnop';
const PART = /^(?:[a-p]{2})+$/;
const NONCE_BYTES = 16;
const MAC_BYTES = 32;
const EXPIRY_BYTES = 8;
const MAX_KEY_LENGTH = 1000;

const toLetters = (bytes: Uint8Array): string => Array.from(bytes, (byte) => LETTERS[byte >> 4] + LETTERS[byte & 15]).join('');

const fromLetters = (text: string): Buffer | undefined => {
  if (!PART.test(text)) return undefined;
  const bytes = Buffer.alloc(text.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (LETTERS.indexOf(text[index * 2]) << 4) | LETTERS.indexOf(text[index * 2 + 1]);
  }
  return bytes;
};

const errorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

const damaged = (why: string): Error => new Error(`The page key secret in the state folder ${why}; delete ${PAGE_KEY_SECRET_FILE} there and restart`);

// The file must be a plain file (never a link), owned by this user and closed to everyone else, or it is
// treated as damaged. It is opened without following links and checked on the open file, so it cannot be
// swapped between the check and the read. O_NONBLOCK: a named pipe in its place must not hang the open.
// Windows has no owner id and always reports group and other rights, so those two checks are skipped there.
export const readSecret = (path: string): Buffer => {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (errorCode(error) === 'ELOOP') throw damaged('is a link, not a plain file');
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw damaged('is not a plain file');
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw damaged('belongs to another user');
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) throw damaged('can be read by other users');
    const text = readFileSync(fd, 'utf8').trim();
    if (!SECRET_HEX.test(text)) throw damaged('is damaged');
    return Buffer.from(text, 'hex');
  } finally {
    closeSync(fd);
  }
};

const unlinkIfThere = (path: string): void => {
  try {
    unlinkSync(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
};

export type SecretFileSteps = {
  write: (fd: number, text: string) => void;
  link: (from: string, to: string) => void;
};

const FILE_STEPS: SecretFileSteps = { write: (fd, text) => writeFileSync(fd, text), link: linkSync };

// Made with an atomic no-clobber step: write a private temp file, then hard-link it to the final name.
// The link fails if another process got there first; either way every process then reads the one file.
// A disk that cannot make hard links throws here, and keys then work in one process only (see secretFor).
// steps: tests only, to make the write or the link fail.
export const loadInstallSecret = (stateDir: string, steps: SecretFileSteps = FILE_STEPS): Buffer => {
  // Same as onboarding: the state folder is closed to other users, even if it already existed with looser rights.
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  const path = join(stateDir, PAGE_KEY_SECRET_FILE);
  try {
    return readSecret(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  const temp = join(stateDir, `.${PAGE_KEY_SECRET_FILE}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  // Only a temp file this call created is removed, and "already exists" means a lost race only from the link.
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      steps.write(fd, `${randomBytes(32).toString('hex')}\n`);
    } finally {
      closeSync(fd);
    }
    try {
      steps.link(temp, path);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
  } finally {
    unlinkIfThere(temp);
  }
  return readSecret(path);
};

const secrets = new Map<string, Buffer>();
let processOnlySecret: Buffer | undefined;

// Without a usable state folder the key still works, but only inside this one process (the old behaviour).
const processSecret = (): Buffer => {
  processOnlySecret ??= randomBytes(32);
  return processOnlySecret;
};

export const secretFor = (stateDir: string | undefined): Buffer => {
  if (typeof stateDir !== 'string' || stateDir === '') return processSecret();
  const cached = secrets.get(stateDir);
  if (cached !== undefined) return cached;
  try {
    const secret = loadInstallSecret(stateDir);
    secrets.set(stateDir, secret);
    return secret;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    process.stderr.write(`wealflow-mcp pages: page keys work in this process only (state folder not usable: ${why})\n`);
    const secret = processSecret();
    secrets.set(stateDir, secret);
    return secret;
  }
};

const signature = (secret: Buffer, page: Buffer, expiry: Buffer, nonce: Buffer): Buffer => {
  return createHmac('sha256', secret)
    .update('wealflow-page-key-v1\n')
    .update(page).update('\n')
    .update(expiry).update('\n')
    .update(nonce)
    .digest();
};

// ttlMs: #1369 reject_value's confirm code is the same signed key, bound to one value, for a shorter time.
export const issuePageKey = (secret: Buffer, pageUri: string, now: number, { subject, ttlMs = PAGE_KEY_TTL_MS }: { subject?: string; ttlMs?: number } = {}): string => {
  const page = Buffer.from(signedPage(pageUri, subject), 'utf8');
  const expiry = Buffer.alloc(EXPIRY_BYTES);
  expiry.writeBigUInt64BE(BigInt(Math.floor(now + ttlMs)));
  const nonce = randomBytes(NONCE_BYTES);
  return [page, expiry, nonce, signature(secret, page, expiry, nonce)].map(toLetters).join('z');
};

// The signature is checked first, so the expiry and page inside the key are known to be ours before they are read.
// subject (#1366): the client the call is for; a key of this page opened for another client (or for none) is
// 'wrong client'. null: any client of this page (a page tool that is not bound to one). Left out: the key must be the
// page's own, with no client in it.
export const checkPageKey = (secret: Buffer, key: unknown, pageUri: string, now: number, subject?: string | null): PageKeyCheck => {
  if (typeof key !== 'string' || key === '') return 'no key';
  if (key.length > MAX_KEY_LENGTH) return 'bad signature';
  const parts = key.split('z');
  if (parts.length !== 4) return 'bad signature';
  const [page, expiry, nonce, mac] = parts.map(fromLetters);
  if (page === undefined || expiry === undefined || nonce === undefined || mac === undefined) return 'bad signature';
  if (expiry.length !== EXPIRY_BYTES || nonce.length !== NONCE_BYTES || mac.length !== MAC_BYTES) return 'bad signature';
  if (!timingSafeEqual(signature(secret, page, expiry, nonce), mac)) return 'bad signature';
  if (Number(expiry.readBigUInt64BE()) <= now) return 'expired';
  const signed = page.toString('utf8');
  const ofThisPage = signed === pageUri || signed.startsWith(`${pageUri}${SUBJECT_MARK}`);
  if (subject === null) return ofThisPage ? 'ok' : 'wrong page';
  if (signed === signedPage(pageUri, subject)) return 'ok';
  return subject !== undefined && ofThisPage ? 'wrong client' : 'wrong page';
};
