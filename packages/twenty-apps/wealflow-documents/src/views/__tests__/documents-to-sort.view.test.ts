import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

type FieldShape = {
  universalIdentifier: string;
  name: string;
  isUIEditable?: boolean;
  options?: Array<{ value: string; position: number }>;
};
type ViewShape = {
  name: string;
  objectUniversalIdentifier: string;
  type: string;
  fields: Array<{ fieldMetadataUniversalIdentifier: string; position: number; isVisible?: boolean }>;
  filters: Array<{ fieldMetadataUniversalIdentifier: string; operand: string; value: unknown }>;
  sorts: Array<{ fieldMetadataUniversalIdentifier: string; direction: string }>;
};

// Definition files import the SDK and extension-less paths, so they are bundled the way the CLI builds them.
const loadConfig = async <TConfig>(relativePath: string): Promise<TConfig> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'documents-to-sort-view-')));
  try {
    const outfile = join(folder, 'definition.mjs');
    const entry = fileURLToPath(new URL(relativePath, import.meta.url));
    await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: TConfig } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const loadBoth = async () => {
  const view = await loadConfig<ViewShape>('../documents-to-sort.view.ts');
  const document = await loadConfig<{ universalIdentifier: string; fields: FieldShape[] }>('../../objects/extracted-document.object.ts');
  const nameOf = (id: string) => document.fields.find((field) => field.universalIdentifier === id)?.name;
  return { view, document, nameOf };
};

describe('the "Documents to sort" view (#521 PR B)', () => {
  it('is a table of extracted documents', async () => {
    const { view, document } = await loadBoth();
    assert.equal(view.name, 'Documents to sort');
    assert.equal(view.type, 'TABLE');
    assert.equal(view.objectUniversalIdentifier, document.universalIdentifier);
  });

  it('lists only documents left UNKNOWN with a reason: the ones the rules held', async () => {
    const { view, nameOf } = await loadBoth();
    assert.deepEqual(
      view.filters.map((filter) => [nameOf(filter.fieldMetadataUniversalIdentifier), filter.operand, filter.value]),
      [
        ['documentFamily', 'IS', ['UNKNOWN']],
        ['familyReason', 'IS_NOT_EMPTY', ''],
      ],
    );
  });

  it('puts the unsure ones first, with one sort only', async () => {
    const { view, document, nameOf } = await loadBoth();
    // a view sort has no position, so a second sort may be applied first (wfdev sent classifiedAt before familyReason)
    assert.deepEqual(
      view.sorts.map((sort) => [nameOf(sort.fieldMetadataUniversalIdentifier), sort.direction]),
      [['familyReason', 'ASC']],
    );
    // a select sorts by its options' order, so UNSURE must stay the first option
    const reason = document.fields.find((field) => field.name === 'familyReason');
    const first = [...(reason?.options ?? [])].sort((left, right) => left.position - right.position)[0];
    assert.equal(first?.value, 'UNSURE');
  });

  it('shows the document, its family to pick, why it is held and when it was sorted, in that order', async () => {
    const { view, nameOf } = await loadBoth();
    const shown = [...view.fields]
      .filter((field) => field.isVisible !== false)
      .sort((left, right) => left.position - right.position)
      .map((field) => nameOf(field.fieldMetadataUniversalIdentifier));
    assert.deepEqual(shown, ['name', 'documentFamily', 'familyNote', 'classifiedAt']);
  });

  it('gives the sentence room for the longest one, since a cell never wraps', async () => {
    const { view, nameOf } = await loadBoth();
    const note = view.fields.find((field) => nameOf(field.fieldMetadataUniversalIdentifier) === 'familyNote') as { size?: number } | undefined;
    // the MIXED sentence with a two-digit page measured 674px in the cell's 13px Inter on wfdev, plus the cell's padding
    assert.ok((note?.size ?? 0) >= 700, `the sentence column is ${note?.size}px`);
  });

  it('lets a person pick the family in the row, and nothing the app writes', async () => {
    const { view, document } = await loadBoth();
    const editable = view.fields
      .map((field) => document.fields.find((candidate) => candidate.universalIdentifier === field.fieldMetadataUniversalIdentifier))
      .filter((field) => field !== undefined && field.isUIEditable !== false)
      .map((field) => field?.name);
    assert.deepEqual(editable, ['name', 'documentFamily']);
  });
});
