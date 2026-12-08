import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import * as esbuild from 'esbuild';

import { GIFI_CODES, T1_CODES, T2_LINES, T2_WORDS } from '../line-codes.ts';

// #522 PR 2: the lists built as twenty-cli builds a logic function (bundles/build-application.ts:
// esm, node, one file, its external modules), so a JSON the bundler can't read, or a list that
// grows past its budget, fails here and not on deploy.
const APP_ROOT = join(import.meta.dirname, '..', '..', '..');
// twenty-cli's LOGIC_FUNCTION_EXTERNAL_MODULES
const EXTERNAL = ['twenty-client-sdk/core', 'twenty-client-sdk/metadata', 'path', 'fs', 'crypto', 'stream', 'util', 'os', 'url', 'http', 'https', 'events', 'buffer', 'querystring', 'assert', 'zlib', 'net', 'tls', 'child_process', 'worker_threads'];
// judgment: 1.3 times the 1.56 MB measured at 9fe74ef82's lists; Twenty's own limits are far above
// (an app's tarball 100 MB, one uploaded file 1 GB)
const BUDGET_BYTES = 2 * 1024 * 1024;
// ruling 101: the whole logic function the lists ride in, a judgment tripwire. Raised 11-18
// (#1019): main measured 3,668,054 bytes; 4 MB leaves about 510 KB. The hard bound is AWS's 6 MB
// invoke payload, which carries the code JSON-escaped on Lambda's LIVE mode (lambda.driver.ts)
const LOGIC_FUNCTION_BUDGET_BYTES = 4 * 1024 * 1024;

const bundle = (entry: string, outfile: string) =>
  esbuild.build({
    entryPoints: [join(APP_ROOT, entry)],
    bundle: true,
    splitting: false,
    format: 'esm',
    platform: 'node',
    outfile,
    external: EXTERNAL,
    tsconfig: join(APP_ROOT, 'tsconfig.json'),
    logLevel: 'silent',
  });

describe('the code lists in a logic function', () => {
  it('bundles, loads the same lists and stays under its budget', async () => {
    const out = mkdtempSync(join(tmpdir(), 'line-codes-bundle-'));
    try {
      await bundle(join('src', 'extract', 'line-codes.ts'), join(out, 'line-codes.mjs'));
      const bundled = (await import(pathToFileURL(join(out, 'line-codes.mjs')).href)) as typeof import('../line-codes.ts');
      assert.deepEqual(
        [bundled.T1_CODES, bundled.T2_LINES, bundled.GIFI_CODES].map((list) => [...list]),
        [T1_CODES, T2_LINES, GIFI_CODES].map((list) => [...list]),
      );
      assert.deepEqual([...bundled.T2_WORDS].map(([schedule, words]) => [schedule, [...words]]), [...T2_WORDS].map(([schedule, words]) => [schedule, [...words]]));
      assert.ok(statSync(join(out, 'line-codes.mjs')).size <= BUDGET_BYTES);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('keeps the logic function that reads values under its budget', async () => {
    const out = mkdtempSync(join(tmpdir(), 'extract-bundle-'));
    try {
      await bundle(join('src', 'logic-functions', 'extract-document-on-read.ts'), join(out, 'extract.mjs'));
      const size = statSync(join(out, 'extract.mjs')).size;
      // control: the lists are in it, so the budget measures them
      assert.ok(size > 1.5 * 1024 * 1024);
      assert.ok(size <= LOGIC_FUNCTION_BUDGET_BYTES);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
