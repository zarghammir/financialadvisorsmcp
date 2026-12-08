import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const OBJECT_FILE = fileURLToPath(new URL('../extracted-fact.object.ts', import.meta.url));

type FieldShape = { name: string; type: string; isNullable?: boolean; universalSettings?: Record<string, unknown> };

// The object file imports the SDK and extension-less paths, so it is bundled the way the CLI builds it.
const loadFactFields = async (): Promise<FieldShape[]> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'extracted-fact-object-')));
  try {
    const outfile = join(folder, 'object.mjs');
    await build({ entryPoints: [OBJECT_FILE], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: { fields: FieldShape[] } } };
    return loaded.default.config.fields;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe('extracted fact: whose fields (#619)', () => {
  it('stores the party number as a whole number', async () => {
    const partyIndex = (await loadFactFields()).find((field) => field.name === 'partyIndex');
    assert.equal(partyIndex?.type, 'NUMBER');
    assert.equal(partyIndex?.isNullable, true);
    assert.equal(partyIndex?.universalSettings?.dataType, 'int');
    assert.equal(partyIndex?.universalSettings?.decimals, 0);
  });
});
