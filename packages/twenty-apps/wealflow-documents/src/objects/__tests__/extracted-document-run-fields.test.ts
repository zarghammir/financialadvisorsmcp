import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const OBJECT_FILE = fileURLToPath(new URL('../extracted-document.object.ts', import.meta.url));

type FieldShape = {
  name: string;
  type: string;
  isNullable?: boolean;
  isUIEditable?: boolean;
};

// The object file imports the SDK and extension-less paths, so it is bundled the way the CLI builds it.
const loadDocumentFields = async (): Promise<FieldShape[]> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'extracted-document-run-object-')));
  try {
    const outfile = join(folder, 'object.mjs');
    await build({ entryPoints: [OBJECT_FILE], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: { fields: FieldShape[] } } };
    return loaded.default.config.fields;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe('extracted document: extract run fields (#523)', () => {
  it('keeps when the pages were read as a time that can be empty, written only by the app', async () => {
    const pagesReadAt = (await loadDocumentFields()).find((field) => field.name === 'pagesReadAt');
    assert.equal(pagesReadAt?.type, 'DATE_TIME');
    assert.equal(pagesReadAt?.isNullable, true);
    assert.equal(pagesReadAt?.isUIEditable, false);
  });

  it('keeps the reading summary as text that can be empty, written only by the app (#818)', async () => {
    const summary = (await loadDocumentFields()).find((field) => field.name === 'readingSummary');
    assert.equal(summary?.type, 'TEXT');
    assert.equal(summary?.isNullable, true);
    assert.equal(summary?.isUIEditable, false);
  });

  it('keeps when the reading run claimed it as a time that can be empty, written only by the app (#571)', async () => {
    const claimedAt = (await loadDocumentFields()).find((field) => field.name === 'claimedAt');
    assert.equal(claimedAt?.type, 'DATE_TIME');
    assert.equal(claimedAt?.isNullable, true);
    assert.equal(claimedAt?.isUIEditable, false);
  });

  it('keeps how many times a failed document was read again as a number that can be empty, written only by the app (#629)', async () => {
    const count = (await loadDocumentFields()).find((field) => field.name === 'readAgainCount');
    assert.equal(count?.type, 'NUMBER');
    assert.equal(count?.isNullable, true);
    assert.equal(count?.isUIEditable, false);
  });

  it('keeps the claiming run as text that can be empty, written only by the app', async () => {
    const extractionRunId = (await loadDocumentFields()).find((field) => field.name === 'extractionRunId');
    assert.equal(extractionRunId?.type, 'TEXT');
    assert.equal(extractionRunId?.isNullable, true);
    assert.equal(extractionRunId?.isUIEditable, false);
  });
});
