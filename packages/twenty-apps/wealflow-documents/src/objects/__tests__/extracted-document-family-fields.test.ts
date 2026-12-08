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
  label?: string;
  options?: Array<{ value: string; label?: string }>;
  universalSettings?: Record<string, unknown>;
};

// The object file imports the SDK and extension-less paths, so it is bundled the way the CLI builds it.
const loadDocumentFields = async (): Promise<FieldShape[]> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'extracted-document-family-object-')));
  try {
    const outfile = join(folder, 'object.mjs');
    await build({ entryPoints: [OBJECT_FILE], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: { fields: FieldShape[] } } };
    return loaded.default.config.fields;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe('extracted document: sorting fields (#521)', () => {
  it('keeps each sorting field empty until the app writes it, never typed by hand', async () => {
    const fields = await loadDocumentFields();
    const expected: Array<[string, string]> = [
      ['classifiedAt', 'DATE_TIME'],
      ['familyConfidence', 'NUMBER'],
      ['familySource', 'SELECT'],
      ['familyReason', 'SELECT'],
      ['familyMixedFromPage', 'NUMBER'],
      ['classifierLabel', 'TEXT'],
      ['classifierVersion', 'TEXT'],
      ['familyNote', 'TEXT'],
    ];
    for (const [name, type] of expected) {
      const field = fields.find((candidate) => candidate.name === name);
      assert.equal(field?.type, type, name);
      assert.equal(field?.isNullable, true, name);
      assert.equal(field?.isUIEditable, false, name);
    }
  });

  it('offers every reason the step can write, and both sources', async () => {
    const fields = await loadDocumentFields();
    const values = (name: string) => fields.find((field) => field.name === name)?.options?.map((option) => option.value);
    assert.deepEqual(values('familyReason'), ['UNSURE', 'MIXED', 'CHECKLIST', 'NOT_SUPPORTED', 'SIN_SHOWN', 'WORDS_UNREADABLE', 'FAILED']);
    assert.deepEqual(values('familySource'), ['RULES', 'PERSON']);
  });

  it('labels the reason "Held for", short and unlike "Why it’s held" beside it (ruling 143)', async () => {
    const fields = await loadDocumentFields();
    const reason = fields.find((field) => field.name === 'familyReason');
    const note = fields.find((field) => field.name === 'familyNote');
    assert.equal(reason?.label, 'Held for');
    assert.equal(note?.label, 'Why it’s held');
    assert.deepEqual(
      reason?.options?.map((option) => [option.value, option.label]),
      [
        ['UNSURE', 'Unsure'],
        ['MIXED', 'Two documents'],
        ['CHECKLIST', 'Checklist'],
        ['NOT_SUPPORTED', 'Not supported'],
        ['SIN_SHOWN', 'SIN shown'],
        ['WORDS_UNREADABLE', 'Unreadable'],
        ['FAILED', 'Failed'],
      ],
    );
  });

  it('keeps the confidence to three places and the page as a whole number', async () => {
    const fields = await loadDocumentFields();
    const settings = (name: string) => fields.find((field) => field.name === name)?.universalSettings;
    assert.deepEqual(settings('familyConfidence'), { dataType: 'float', decimals: 3 });
    assert.deepEqual(settings('familyMixedFromPage'), { dataType: 'int', decimals: 0 });
  });
});
