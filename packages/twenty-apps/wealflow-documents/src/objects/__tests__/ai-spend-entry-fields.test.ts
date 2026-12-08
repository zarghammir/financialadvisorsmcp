import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const OBJECT_FILE = fileURLToPath(new URL('../ai-spend-entry.object.ts', import.meta.url));
const INDEX_FILE = fileURLToPath(new URL('../../indexes/ai-spend-entry-month-released.index.ts', import.meta.url));

type FieldShape = {
  universalIdentifier: string;
  name: string;
  type: string;
  isNullable?: boolean;
  isUIEditable?: boolean;
  options?: { value: string }[];
};

type IndexShape = { objectUniversalIdentifier: string; fields: { fieldUniversalIdentifier: string }[] };

// The files import the SDK and extension-less paths, so each is bundled the way the CLI builds it.
const loadConfig = async <T>(file: string): Promise<T> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ai-spend-entry-object-')));
  try {
    const outfile = join(folder, 'entry.mjs');
    await build({ entryPoints: [file], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: T } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const loadFields = async (): Promise<FieldShape[]> =>
  (await loadConfig<{ fields: FieldShape[] }>(OBJECT_FILE)).fields;

describe('AI spend entry: when a call was sent or released (#552)', () => {
  for (const name of ['sentAt', 'releasedAt']) {
    it(`keeps ${name} as a date that can be empty, written only by the app`, async () => {
      const field = (await loadFields()).find((candidate) => candidate.name === name);
      assert.equal(field?.type, 'DATE_TIME');
      assert.equal(field?.isNullable, true);
      assert.equal(field?.isUIEditable, false);
    });
  }

  // an app apply resets SELECT options, so the new facts are dates and the one SELECT is unchanged
  it('adds no SELECT: status is still the only one, with the same three options', async () => {
    const selects = (await loadFields()).filter((field) => field.type === 'SELECT' || field.type === 'MULTI_SELECT');
    assert.deepEqual(
      selects.map((field) => ({ name: field.name, values: field.options?.map((option) => option.value) })),
      [{ name: 'status', values: ['RESERVED', 'SETTLED', 'RELEASED'] }],
    );
  });

  it('indexes the month with releasedAt', async () => {
    const fields = await loadFields();
    const object = await loadConfig<{ universalIdentifier: string }>(OBJECT_FILE);
    const index = await loadConfig<IndexShape>(INDEX_FILE);
    const idOf = (name: string) => fields.find((field) => field.name === name)?.universalIdentifier;
    assert.equal(index.objectUniversalIdentifier, object.universalIdentifier);
    assert.deepEqual(
      index.fields.map((field) => field.fieldUniversalIdentifier),
      [idOf('month'), idOf('releasedAt')],
    );
  });
});
