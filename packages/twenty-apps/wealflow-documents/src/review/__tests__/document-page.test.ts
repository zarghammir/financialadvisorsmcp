import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER } from '../../objects/extracted-document.object.ts';
import { FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER } from '../document-page-ids.ts';

const SOURCE = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(join(SOURCE, file), 'utf8');

type Widget = { type: string; configuration: { configurationType: string; frontComponentUniversalIdentifier?: string } };
type Layout = { type: string; objectUniversalIdentifier?: string; tabs: { widgets: Widget[] }[] };

// Bundled the way the CLI builds a definition file, then read back as the manifest would be.
const loadLayout = async (): Promise<Layout> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'document-page-')));
  try {
    const outfile = join(folder, 'definition.mjs');
    await build({ entryPoints: [join(SOURCE, 'page-layouts/document.page-layout.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: Layout } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

describe('the document page: the page and its answers, no Fields column', () => {
  it('is the extracted document’s own record page, with one tab holding only the answers widget', async () => {
    const layout = await loadLayout();
    assert.equal(layout.type, 'RECORD_PAGE');
    assert.equal(layout.objectUniversalIdentifier, EXTRACTED_DOCUMENT_UNIVERSAL_IDENTIFIER);
    // Twenty pins the first tab as a left column only when there are two or more
    assert.equal(layout.tabs.length, 1);
    const widgets = layout.tabs.flatMap((tab) => tab.widgets);
    assert.deepEqual(widgets.map((widget) => widget.type), ['FRONT_COMPONENT']);
    assert.equal(widgets[0].configuration.frontComponentUniversalIdentifier, FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER);
  });

  it('keeps the Fields tab written down but commented out, with the request note', () => {
    const source = read('page-layouts/document.page-layout.ts');
    assert.match(source, /^ {4}\/\/ hidden on request 11-22; un-comment to bring back\n {4}\/\/ \{\n {4}\/\/ {3}universalIdentifier: '[0-9a-f-]{36}',\n {4}\/\/ {3}title: 'Fields',/m);
    assert.match(source, /^ {4}\/\/ {7}type: WidgetType\.FIELDS,$/m);
    assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, ''), /FIELDS/);
  });

  it('names the answers widget Twenty already knows: its id never changes', () => {
    // a new id would make Twenty drop the widget and build a new one
    const before = [
      'b530c001',
      '7f3a',
      '4c2d',
      '8e1f',
      '530000000601',
    ];
    assert.equal(FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER, before.join('-'));
    assert.match(read('components/facts-review.front-component.tsx'), /universalIdentifier: FACTS_REVIEW_FRONT_COMPONENT_UNIVERSAL_IDENTIFIER,\n {2}name: 'review-values',/);
  });
});
