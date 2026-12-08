import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const SOURCE = fileURLToPath(new URL('../../', import.meta.url));
const NO_ROLE_READS = ['canReadFieldValue'];

type FieldShape = { name: string; isUIEditable?: boolean; disabledFieldPermissionActions?: string[] };

// Bundled the way the CLI builds a definition file, then read back as the manifest would be.
const loadConfig = async (file: string): Promise<Record<string, unknown>> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hidden-fingerprint-')));
  try {
    const outfile = join(folder, 'definition.mjs');
    await build({ entryPoints: [join(SOURCE, file)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: Record<string, unknown> } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const sourceFiles = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe('the SIN fingerprint is read by no role and no API key (#918)', () => {
  it('the person’s fingerprint field turns off reading for every role', async () => {
    const field = (await loadConfig('fields/sin-fingerprint-on-person.field.ts')) as FieldShape;
    assert.equal(field.name, 'sinFingerprint');
    assert.deepEqual(field.disabledFieldPermissionActions, NO_ROLE_READS);
    assert.equal(field.isUIEditable, false);
  });

  it('the document’s fingerprint field turns off reading for every role, and it is the only document field that does', async () => {
    const { fields } = (await loadConfig('objects/extracted-document.object.ts')) as { fields: FieldShape[] };
    const hidden = fields.filter((field) => field.disabledFieldPermissionActions !== undefined);
    assert.deepEqual(hidden.map((field) => [field.name, field.disabledFieldPermissionActions]), [['sinFingerprint', NO_ROLE_READS]]);
    // control: the loader does see the other fields, so "only one" is not an empty read
    assert.ok(fields.length > 10);
    assert.equal(fields.find((field) => field.name === 'pagesReadAt')?.disabledFieldPermissionActions, undefined);
  });

  // A front component runs with the viewer's token, so one that names the field would break for everyone.
  // A new file on this list needs a look: its request must be made with the application's client.
  it('only these files name the field, and none of them is a screen', () => {
    const naming = sourceFiles(SOURCE)
      .filter((file) => readFileSync(file, 'utf8').includes('sinFingerprint'))
      .map((file) => relative(SOURCE, file))
      .sort();
    assert.deepEqual(naming, [
      'auto-attach/person-subject.ts',
      'fields/sin-fingerprint-on-person.field.ts',
      'objects/extracted-document.object.ts',
      'pages/store-pages.ts',
      'person-from-documents/find-possible-duplicates.ts',
      'person-from-documents/handle-person-request.ts',
      'person-from-documents/twenty-person-dependencies.ts',
      'pipeline/read-document.ts',
      'pipeline/refresh-filer-fingerprint.ts',
      'pipeline/twenty-read-document.ts',
      'sin-fingerprint/filer-fingerprint.ts',
      'sin-gate/gate.ts',
    ]);
    assert.ok(sourceFiles(SOURCE).some((file) => file.endsWith('.front-component.tsx')));
  });
});
