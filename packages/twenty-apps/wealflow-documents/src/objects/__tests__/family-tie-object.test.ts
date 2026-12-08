import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const OBJECT_FILE = join(SRC, 'objects/family-tie.object.ts');
const ROLE_FILE = join(SRC, 'roles/default.role.ts');

type FieldShape = {
  universalIdentifier: string;
  name: string;
  type: string;
  isNullable?: boolean;
  defaultValue?: string;
  options?: { id: string; value: string }[];
};

type RelationShape = {
  universalIdentifier: string;
  objectUniversalIdentifier: string;
  name: string;
  relationTargetObjectMetadataUniversalIdentifier: string;
  relationTargetFieldMetadataUniversalIdentifier: string;
  universalSettings: { relationType: string; onDelete?: string; joinColumnName?: string };
};

// The files import the SDK and extension-less paths, so each is bundled the way the CLI builds it.
const loadConfig = async <T>(file: string): Promise<T> => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'family-tie-')));
  try {
    const outfile = join(folder, 'entry.mjs');
    await build({ entryPoints: [file], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
    const loaded = (await import(pathToFileURL(outfile).href)) as { default: { config: T } };
    return loaded.default.config;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

type ObjectShape = {
  universalIdentifier: string;
  nameSingular: string;
  labelIdentifierFieldMetadataUniversalIdentifier: string;
  fields: FieldShape[];
};

const loadObject = () => loadConfig<ObjectShape>(OBJECT_FILE);
const loadRelation = (file: string) => loadConfig<RelationShape>(join(SRC, 'fields', file));

describe('Family tie object (#623)', () => {
  it('is an object named familyTie whose label field is a text field', async () => {
    const object = await loadObject();
    assert.equal(object.nameSingular, 'familyTie');
    const label = object.fields.find(
      (field) => field.universalIdentifier === object.labelIdentifierFieldMetadataUniversalIdentifier,
    );
    assert.equal(label?.type, 'TEXT');
  });

  it('has the four kinds the issue names, in order', async () => {
    const kind = (await loadObject()).fields.find((field) => field.name === 'kind');
    assert.equal(kind?.type, 'SELECT');
    assert.deepEqual(
      kind?.options?.map((option) => option.value),
      ['SPOUSE_OR_PARTNER', 'CHILD', 'PARENT', 'OTHER'],
    );
  });

  it('starts every tie as a suggestion; confirmed and undone are the other two states', async () => {
    const status = (await loadObject()).fields.find((field) => field.name === 'status');
    assert.equal(status?.type, 'SELECT');
    assert.deepEqual(
      status?.options?.map((option) => option.value),
      ['SUGGESTED', 'CONFIRMED', 'UNDONE'],
    );
    assert.equal(status?.defaultValue, `'SUGGESTED'`);
  });

  it('keeps when it was confirmed or undone and why, each empty until it happens', async () => {
    const fields = (await loadObject()).fields;
    for (const [name, type] of [
      ['confirmedAt', 'DATE_TIME'],
      ['undoneAt', 'DATE_TIME'],
      ['undoneReason', 'TEXT'],
    ]) {
      const field = fields.find((candidate) => candidate.name === name);
      assert.equal(field?.type, type, name);
      assert.equal(field?.isNullable, true, name);
    }
  });

  it('has unique field and option ids', async () => {
    const fields = (await loadObject()).fields;
    const ids = fields.flatMap((field) => [field.universalIdentifier, ...(field.options ?? []).map((option) => option.id)]);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe('Family tie relations (#623)', () => {
  const pairs = [
    {
      name: 'person',
      side: 'person-on-family-tie.field.ts',
      inverse: 'family-ties-on-person.field.ts',
    },
    {
      name: 'relative',
      side: 'relative-on-family-tie.field.ts',
      inverse: 'family-ties-as-relative-on-person.field.ts',
    },
  ];

  for (const pair of pairs) {
    it(`${pair.name}: a tie has one, and the Person side lists its ties back`, async () => {
      const object = await loadObject();
      const side = await loadRelation(pair.side);
      const inverse = await loadRelation(pair.inverse);
      assert.equal(side.name, pair.name);
      assert.equal(side.objectUniversalIdentifier, object.universalIdentifier);
      assert.equal(side.relationTargetObjectMetadataUniversalIdentifier, inverse.objectUniversalIdentifier);
      assert.equal(side.relationTargetFieldMetadataUniversalIdentifier, inverse.universalIdentifier);
      assert.equal(side.universalSettings.relationType, 'MANY_TO_ONE');
      assert.equal(inverse.relationTargetFieldMetadataUniversalIdentifier, side.universalIdentifier);
      assert.equal(inverse.relationTargetObjectMetadataUniversalIdentifier, object.universalIdentifier);
      assert.equal(inverse.universalSettings.relationType, 'ONE_TO_MANY');
    });
  }

  it('person and relative point at the Person object, with different join columns', async () => {
    const person = await loadRelation('person-on-family-tie.field.ts');
    const relative = await loadRelation('relative-on-family-tie.field.ts');
    const personInverse = await loadRelation('family-ties-on-person.field.ts');
    assert.equal(person.relationTargetObjectMetadataUniversalIdentifier, personInverse.objectUniversalIdentifier);
    assert.equal(relative.relationTargetObjectMetadataUniversalIdentifier, personInverse.objectUniversalIdentifier);
    assert.notEqual(person.universalSettings.joinColumnName, relative.universalSettings.joinColumnName);
    assert.ok(person.universalSettings.joinColumnName);
    assert.ok(relative.universalSettings.joinColumnName);
  });

  it('a deleted person leaves the tie in place with an empty side, not a deleted tie', async () => {
    for (const file of ['person-on-family-tie.field.ts', 'relative-on-family-tie.field.ts']) {
      assert.equal((await loadRelation(file)).universalSettings.onDelete, 'SET_NULL', file);
    }
  });

  it('the source document is a relation to the extracted document, and the confirming member to a workspace member', async () => {
    const object = await loadObject();
    for (const [side, inverse] of [
      ['source-document-on-family-tie.field.ts', 'family-ties-on-extracted-document.field.ts'],
      ['confirmed-by-on-family-tie.field.ts', 'confirmed-family-ties-on-workspace-member.field.ts'],
    ]) {
      const a = await loadRelation(side);
      const b = await loadRelation(inverse);
      assert.equal(a.objectUniversalIdentifier, object.universalIdentifier, side);
      assert.equal(a.relationTargetObjectMetadataUniversalIdentifier, b.objectUniversalIdentifier, side);
      assert.equal(a.relationTargetFieldMetadataUniversalIdentifier, b.universalIdentifier, side);
      assert.equal(b.relationTargetFieldMetadataUniversalIdentifier, a.universalIdentifier, side);
      assert.equal(a.universalSettings.onDelete, 'SET_NULL', side);
    }
  });

  it('shares no universal id with any other file in the app', async () => {
    const mine = new Set<string>();
    const object = await loadObject();
    mine.add(object.universalIdentifier);
    for (const field of object.fields) mine.add(field.universalIdentifier);
    for (const file of [
      'person-on-family-tie.field.ts',
      'family-ties-on-person.field.ts',
      'relative-on-family-tie.field.ts',
      'family-ties-as-relative-on-person.field.ts',
      'source-document-on-family-tie.field.ts',
      'family-ties-on-extracted-document.field.ts',
      'confirmed-by-on-family-tie.field.ts',
      'confirmed-family-ties-on-workspace-member.field.ts',
    ]) {
      const id = (await loadRelation(file)).universalIdentifier;
      assert.ok(!mine.has(id), `${file} repeats an id inside the family tie`);
      mine.add(id);
    }
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? entry.name === '__tests__' ? [] : walk(join(dir, entry.name))
          : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [join(dir, entry.name)] : [],
      );
    for (const file of walk(SRC)) {
      if (/family-tie|family-ties/.test(file)) continue;
      const ids = readFileSync(file, 'utf8').match(/[0-9a-f]{8}-7f3a-4c2d-8e1f-[0-9a-f]{12}/g) ?? [];
      for (const id of ids) assert.ok(!mine.has(id), `${file} uses ${id}`);
    }
  });
});

describe('Family tie access (#623)', () => {
  it('the app role can read, edit and soft delete ties but never destroy one, so the history stays', async () => {
    const object = await loadObject();
    const role = await loadConfig<{
      objectPermissions: { objectUniversalIdentifier: string; [key: string]: unknown }[];
    }>(ROLE_FILE);
    const grant = role.objectPermissions.find((entry) => entry.objectUniversalIdentifier === object.universalIdentifier);
    assert.ok(grant, 'no grant for the family tie');
    assert.equal(grant.canReadObjectRecords, true);
    assert.equal(grant.canUpdateObjectRecords, true);
    assert.equal(grant.canDestroyObjectRecords, false);
  });
});
