import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

// The "Documents" view (#629, PR 1): every extracted document, with its status where the advisor
// can see it. What these tests stop: a fixed filter that hides failed or rejected documents, a
// column that points at the wrong field, the name not first, a sort that fights the advisor's own,
// and universal identifiers shared with another view.

type ViewShape = {
  universalIdentifier: string;
  name: string;
  objectUniversalIdentifier: string;
  type: string;
  position: number;
  fields: Array<{ universalIdentifier: string; fieldMetadataUniversalIdentifier: string; position: number; isVisible?: boolean; size?: number }>;
  filters?: unknown[];
  sorts?: unknown[];
};
type FieldShape = { universalIdentifier: string; name: string };

// Definition files import the SDK and extension-less paths, so they are bundled the way the CLI builds them.
const loadConfig = async <TConfig>(relativePath: string): Promise<TConfig> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'documents-view-')));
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

const loadAll = async () => {
  const view = await loadConfig<ViewShape>('../documents.view.ts');
  const toSort = await loadConfig<ViewShape>('../documents-to-sort.view.ts');
  const document = await loadConfig<{ universalIdentifier: string; fields: FieldShape[] }>('../../objects/extracted-document.object.ts');
  const person = await loadConfig<FieldShape>('../../fields/person-on-extracted-document.field.ts');
  const nameOf = (id: string) =>
    [...document.fields, person].find((field) => field.universalIdentifier === id)?.name;
  return { view, toSort, document, nameOf };
};

describe('the "Documents" view (#629)', () => {
  it('is a table of extracted documents', async () => {
    const { view, document } = await loadAll();
    assert.equal(view.name, 'Documents');
    assert.equal(view.type, 'TABLE');
    assert.equal(view.objectUniversalIdentifier, document.universalIdentifier);
  });

  it('shows the name first, then status, family, person, pages and the failure reason, all visible', async () => {
    const { view, nameOf } = await loadAll();
    const columns = [...view.fields].sort((a, b) => a.position - b.position);
    assert.deepEqual(
      columns.map((column) => nameOf(column.fieldMetadataUniversalIdentifier)),
      ['name', 'status', 'documentFamily', 'person', 'pageCount', 'failureReason'],
    );
    assert.ok(columns.every((column) => column.isVisible === true));
  });

  it('has no fixed filter, so a failed, rejected or waiting document is never hidden', async () => {
    const { view } = await loadAll();
    assert.deepEqual(view.filters ?? [], []);
  });

  it('adds no fixed sort: a view sort has no position and Twenty may apply it before the advisor’s own', async () => {
    const { view } = await loadAll();
    assert.deepEqual(view.sorts ?? [], []);
  });

  it('shares no universal identifier with the "Documents to sort" view, and has unique ones of its own', async () => {
    const { view, toSort } = await loadAll();
    const mine = [view.universalIdentifier, ...view.fields.map((field) => field.universalIdentifier)];
    assert.equal(new Set(mine).size, mine.length);
    const theirs = new Set([toSort.universalIdentifier, ...toSort.fields.map((field) => field.universalIdentifier)]);
    assert.deepEqual(mine.filter((id) => theirs.has(id)), []);
    assert.notEqual(view.position, toSort.position);
  });
});
