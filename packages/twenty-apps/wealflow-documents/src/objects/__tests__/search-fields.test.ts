import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const SOURCE = fileURLToPath(new URL('../../', import.meta.url));

type FieldShape = { universalIdentifier: string; name: string; objectUniversalIdentifier?: string; isSearchable?: boolean };
type ObjectShape = { universalIdentifier: string; nameSingular: string; isSearchable?: boolean; labelIdentifierFieldMetadataUniversalIdentifier?: string; fields: FieldShape[] };

// Bundled the way the CLI builds a definition file, then read back as the manifest would be.
const loadConfig = async <T>(file: string): Promise<T> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'search-fields-')));
  try {
    const outfile = join(folder, 'definition.mjs');
    await build({ entryPoints: [join(SOURCE, file)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: T } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const definitions = (folder: string, suffix: string): string[] =>
  readdirSync(join(SOURCE, folder)).filter((name) => name.endsWith(suffix)).map((name) => `${folder}/${name}`);

// Twenty's rule, as the server applies it to an app's manifest
// (from-object-manifest-to-universal-flat-object-metadata, from-field-manifest-to-universal-flat-field-metadata):
// an object is searchable unless it says not; a field is in its object's search only when it says so,
// or, saying nothing, when it is the label of a searchable object.
const objectInSearch = (object: Pick<ObjectShape, 'isSearchable'>): boolean => object.isSearchable ?? true;
const fieldInSearch = (field: FieldShape, object?: Pick<ObjectShape, 'isSearchable' | 'labelIdentifierFieldMetadataUniversalIdentifier'>): boolean =>
  field.isSearchable ?? (object !== undefined && objectInSearch(object) && object.labelIdentifierFieldMetadataUniversalIdentifier === field.universalIdentifier);
// The top-bar search reads only objects that are searchable (search.service); a field added to a
// standard object (no object of ours) is searched with it.
const searchedText = (field: FieldShape, object?: ObjectShape): boolean => (object === undefined || objectInSearch(object)) && fieldInSearch(field, object);
// Twenty refuses an update that takes a label field out of search
// (validate-searchable-flat-field-metadata: "Label identifier field cannot be removed from search"),
// and one that puts a field of an unsearchable object into it. So a label keeps the state it was
// installed with: the AI spend entry was created out of search and stays so.
const LABELS_CREATED_OUT_OF_SEARCH = ['aiSpendEntry'];
const labelOf = (object: ObjectShape): FieldShape | undefined =>
  object.fields.find((field) => field.universalIdentifier === object.labelIdentifierFieldMetadataUniversalIdentifier);

describe('what the top-bar search can find (demo step 7)', () => {
  // #1075: "T1 2024" finds the document; the title is settings words and a year, never a read value
  it('a document is found by its title', async () => {
    const document = await loadConfig<ObjectShape>('objects/extracted-document.object.ts');
    const title = document.fields.find((field) => field.name === 'title');
    assert.ok(title !== undefined);
    assert.equal(fieldInSearch(title, document), true);
    // control: without the flag the title is not the document's label, so search would not hold it
    assert.equal(fieldInSearch({ ...title, isSearchable: undefined }, document), false);
  });

  it('a company is found by its business number (part of #627)', async () => {
    const field = await loadConfig<FieldShape>('fields/business-number-on-company.field.ts');
    assert.equal(field.name, 'businessNumber');
    assert.equal(fieldInSearch(field), true);
    // control: without the flag the field is not the company's label, so search would not hold it
    assert.equal(fieldInSearch({ ...field, isSearchable: undefined }), false);
  });

  it('extracted facts are not in search: the object is left out, its label field stays as installed', async () => {
    const fact = await loadConfig<ObjectShape>('objects/extracted-fact.object.ts');
    assert.equal(fact.nameSingular, 'extractedFact');
    assert.equal(objectInSearch(fact), false);
    const label = labelOf(fact);
    assert.equal(label?.name, 'fieldName');
    assert.ok(label !== undefined);
    assert.equal(searchedText(label, fact), false);
    // control: with the object searchable, its field name label would be search text
    assert.equal(searchedText(label, { ...fact, isSearchable: undefined }), true);
  });

  it('every label field keeps the search state it was installed with, so Twenty accepts the update (#1062 deploy fix)', async () => {
    const objects = await Promise.all(definitions('objects', '.object.ts').map((file) => loadConfig<ObjectShape>(file)));
    const labels = objects.filter((object) => object.labelIdentifierFieldMetadataUniversalIdentifier !== undefined);
    assert.ok(labels.some((object) => object.nameSingular === 'extractedFact'), 'the fact object was read');
    assert.deepEqual(labels.filter((object) => { const label = labelOf(object); return label === undefined || !fieldInSearch(label, object); }).map((object) => object.nameSingular), LABELS_CREATED_OUT_OF_SEARCH);
    // control: main at d713d6b4c set no flag on the fact's label, so it followed the object out of search
    const fact = labels.find((object) => object.nameSingular === 'extractedFact');
    const label = fact === undefined ? undefined : labelOf(fact);
    assert.ok(fact !== undefined && label !== undefined);
    assert.equal(fieldInSearch({ ...label, isSearchable: undefined }, fact), false);
  });

  it('only labels, a document’s title and the business number are search text: no value, no fingerprint', async () => {
    const objects = await Promise.all(definitions('objects', '.object.ts').map((file) => loadConfig<ObjectShape>(file)));
    const fields = await Promise.all(definitions('fields', '.field.ts').map((file) => loadConfig<FieldShape>(file)));
    const ownerOf = (field: FieldShape) => objects.find((object) => object.universalIdentifier === field.objectUniversalIdentifier);
    const inSearch = [
      ...objects.flatMap((object) => object.fields.filter((field) => searchedText(field, object)).map((field) => `${object.nameSingular}.${field.name}`)),
      ...fields.filter((field) => searchedText(field, ownerOf(field))).map((field) => field.name),
    ].sort();
    assert.deepEqual(inSearch, ['businessNumber', 'documentCategory.name', 'extractedDocument.name', 'extractedDocument.title', 'familyTie.name']);
    assert.ok(fields.some((field) => field.name === 'sinFingerprint'), 'the fingerprint field was read');
  });
});
