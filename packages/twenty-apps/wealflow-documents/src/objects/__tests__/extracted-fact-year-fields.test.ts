import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { VALUE_YEAR_BASES } from '../../fact-year/value-year.ts';

const OBJECT_FILE = fileURLToPath(new URL('../extracted-fact.object.ts', import.meta.url));

type FieldShape = {
  name: string;
  type: string;
  isNullable?: boolean;
  isUIEditable?: boolean;
  universalSettings?: Record<string, unknown>;
  options?: { value: string }[];
};

// The object file imports the SDK and extension-less paths, so it is bundled the way the CLI builds it.
const loadFactFields = async (): Promise<FieldShape[]> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'extracted-fact-year-object-')));
  try {
    const outfile = join(folder, 'object.mjs');
    await build({ entryPoints: [OBJECT_FILE], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: { fields: FieldShape[] } } };
    return loaded.default.config.fields;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe('extracted fact: year fields (#620)', () => {
  it('stores the year as a whole number that can be empty, written only by the app', async () => {
    const valueYear = (await loadFactFields()).find((field) => field.name === 'valueYear');
    assert.equal(valueYear?.type, 'NUMBER');
    assert.equal(valueYear?.isNullable, true);
    assert.equal(valueYear?.isUIEditable, false);
    assert.equal(valueYear?.universalSettings?.dataType, 'int');
    assert.equal(valueYear?.universalSettings?.decimals, 0);
  });

  it('says how each year was worked out, with exactly the module’s bases', async () => {
    const basis = (await loadFactFields()).find((field) => field.name === 'valueYearBasis');
    assert.equal(basis?.type, 'SELECT');
    assert.equal(basis?.isNullable, true);
    assert.equal(basis?.isUIEditable, false);
    assert.deepEqual(
      basis?.options?.map((option) => option.value),
      Object.values(VALUE_YEAR_BASES),
    );
  });
});
