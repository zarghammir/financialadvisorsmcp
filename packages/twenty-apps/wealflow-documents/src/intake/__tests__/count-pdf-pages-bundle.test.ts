import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { makePdf } from './fixtures.ts';

const COUNT_PDF_PAGES = fileURLToPath(new URL('../count-pdf-pages.ts', import.meta.url));

// Twenty runs each function as one bundled file under Node's permission model; the plain unit
// tests load pdf.js from node_modules, where its worker file sits next to it, and can't see this.
describe('countPdfPages bundled the way Twenty runs it', () => {
  it('counts pages from a single bundle in an empty folder, under the LOCAL driver’s flags', async () => {
    // realpath: on macOS the temp folder sits behind a symlink the permission model refuses.
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'count-pdf-pages-bundle-')));
    try {
      const entry = join(folder, 'entry.ts');
      const execution = join(folder, 'execution');
      writeFileSync(
        entry,
        `import { readFileSync } from 'node:fs';
import { countPdfPages } from ${JSON.stringify(COUNT_PDF_PAGES)};
const bytes = new Uint8Array(readFileSync(new URL('./two-pages.pdf', import.meta.url)));
process.stdout.write('\\npages=' + (await countPdfPages(bytes)) + '\\n');`,
      );
      const bundle = join(execution, 'function.mjs');
      await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent' });
      writeFileSync(join(execution, 'two-pages.pdf'), makePdf(2));
      const output = execFileSync(
        process.execPath,
        ['--permission', `--allow-fs-read=${execution}`, `--allow-fs-write=${execution}`, bundle],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      // pdf.js also prints its polyfill warnings to stdout.
      assert.match(output, /\npages=2\n$/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
