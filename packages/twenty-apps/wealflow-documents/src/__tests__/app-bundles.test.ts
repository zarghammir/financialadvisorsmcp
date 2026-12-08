import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { describe, it, mock } from 'node:test';
import vm from 'node:vm';

import * as esbuild from 'esbuild';

import {
  ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID,
  CATEGORY_FROM_LABEL_ON_ATTACHMENT_FIELD_ID,
  CATEGORY_ON_ATTACHMENT_FIELD_ID,
  DOCUMENT_CATEGORY_NAME_FIELD_ID,
  DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER,
  NAME_FROM_APP_ON_ATTACHMENT_FIELD_ID,
} from '../categories/document-category-ids.ts';
import { NO_REVIEWED_VALUE } from '../client-values/client-values.ts';
import {
  EXTRACT_MAX_INPUT_TOKENS_VARIABLE,
  EXTRACT_MODEL_VARIABLE,
  EXTRACT_PRICE_IN_VARIABLE,
  EXTRACT_PRICE_OUT_VARIABLE,
  NOA_ROWS_VARIABLE,
  T1_LINES_VARIABLE,
} from '../extract/extract-config.ts';
import { EXTRACT_SEND_DEADLINE_MS } from '../extract/twenty-extract-document.ts';
import { INTAKE_LIMIT_VARIABLE_NAMES } from '../intake/intake-limits.ts';
import { OCR_PRICE_VARIABLE } from '../ocr/ocr-price.ts';
import { MAX_PAGE_FILES, PAGE_IMAGES_FIELD_ID, PAGE_WORDS_FIELD_ID } from '../pipeline/page-fields.ts';
import {
  OCR_RUN_DEADLINE_MS,
  OCR_TIME_LIMIT_MS,
  RANGE_START_LIMIT_MS,
  WAITING_FOR_BUDGET,
} from '../pipeline/read-document.ts';
import { READ_START_WINDOW_MS } from '../pipeline/read-dropped-uploads.ts';
import { REVIEW_SEAL_KEY_VARIABLE_NAME } from '../review/review-seal.ts';
import { DESTINATIONS } from '../sin-gate/destinations.ts';
import { MISTRAL_KEY_VARIABLE } from '../sin-gate/provider-key.ts';
import { READER_SECRET_VARIABLE, READER_SOCKET_VARIABLE } from '../sin-gate/reader-variables.ts';
import { MONTHLY_CAP_VARIABLE } from '../sin-gate/spend-config.ts';

// #634: every definition file bundled and run the way twenty-cli's extract-manifest-from-file
// does. The CLI drops a file whose bundle throws on load, so a broken one vanishes from the
// manifest instead of failing the deploy.

const APP_ROOT = join(import.meta.dirname, '..', '..');
const SOURCE_ROOT = join(APP_ROOT, 'src');
const MOCKED_MODULES = /^(twenty-ui|twenty-client-sdk\/core|twenty-client-sdk\/metadata)(\/.*)?$/;

type Definition = { success: boolean; config: Record<string, unknown>; errors: string[] };

const definitionFiles = (): string[] =>
  (readdirSync(SOURCE_ROOT, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file) && !file.includes('__tests__'))
    .filter((file) => /^export default define[A-Za-z]+\(/m.test(readFileSync(join(SOURCE_ROOT, file), 'utf8')))
    .sort();

const manifestMock: esbuild.Plugin = {
  name: 'manifest-mock',
  setup: (build) => {
    build.onResolve({ filter: MOCKED_MODULES }, ({ path }) => ({ path, namespace: 'manifest-mock' }));
    build.onLoad({ filter: /.*/, namespace: 'manifest-mock' }, () => ({
      contents: 'module.exports = new Proxy({}, { get: () => () => {} });',
      loader: 'js',
    }));
  },
};

const loadDefinition = async (file: string): Promise<Definition> => {
  const filePath = join(SOURCE_ROOT, file);
  const appRequire = createRequire(join(APP_ROOT, 'package.json'));
  const result = await esbuild.build({
    entryPoints: [filePath],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    jsx: 'automatic',
    tsconfig: join(APP_ROOT, 'tsconfig.json'),
    loader: { '.css': 'empty' },
    alias: {
      react: dirname(appRequire.resolve('react/package.json')),
      'react-dom': dirname(appRequire.resolve('react-dom/package.json')),
    },
    plugins: [manifestMock],
    logLevel: 'silent',
  });
  const run = vm.compileFunction(result.outputFiles[0].text, ['exports', 'require', 'module', '__filename', '__dirname'], {
    filename: filePath,
  });
  const shim: { exports: Record<string, unknown> } = { exports: {} };
  // loading a definition must not reach the network: the CLI runs these on every plan and deploy
  const fetchMock = mock.method(globalThis, 'fetch', () => {
    throw new Error(`${file} called fetch while loading`);
  });
  const connectMock = mock.method(Socket.prototype, 'connect', () => {
    throw new Error(`${file} opened a socket while loading`);
  });
  try {
    run(shim.exports, appRequire, shim, filePath, dirname(filePath));
  } finally {
    fetchMock.mock.restore();
    connectMock.mock.restore();
  }
  return shim.exports.default as Definition;
};

// every universalIdentifier, and every option id, anywhere inside a definition: fields, views,
// navigation and options sit nested under their object, page or app
const nestedIdentifiers = (value: unknown, found: string[] = [], seen = new Set<unknown>()): string[] => {
  if (typeof value !== 'object' || value === null || seen.has(value)) return found;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) nestedIdentifiers(item, found, seen);
    return found;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'universalIdentifier' && typeof child === 'string') found.push(child);
    else if (key === 'options' && Array.isArray(child))
      for (const option of child) {
        const id = (option as { id?: unknown }).id;
        if (typeof id === 'string') found.push(id);
      }
    nestedIdentifiers(child, found, seen);
  }
  return found;
};

describe('every definition bundles and loads as twenty-cli loads it', () => {
  const files = definitionFiles();

  it('finds the definitions, the reading job among them', () => {
    assert.ok(files.length >= 28, `found ${files.length}`);
    assert.ok(files.includes(join('logic-functions', 'read-document-on-create.ts')));
    assert.ok(files.includes(join('logic-functions', 'extract-document-on-read.ts')));
  });

  const identifiers = new Map<string, string>();
  const loaded = new Map<string, Definition>();
  for (const file of files) {
    it(file, async () => {
      const definition = await loadDefinition(file);
      loaded.set(file, definition);
      assert.deepEqual(definition.errors, []);
      assert.equal(definition.success, true);
      const identifier = definition.config.universalIdentifier;
      assert.equal(typeof identifier, 'string');
      assert.equal(identifiers.get(identifier as string), undefined, `${identifier} is used twice`);
      identifiers.set(identifier as string, file);
      if (file.startsWith('logic-functions')) assert.equal(typeof definition.config.handler, 'function');
    });
  }

  // CR-1 N6 on #636: a field id reused across two definitions passes each file on its own
  it('uses each universal identifier and option id once across all definitions', async () => {
    const owners = new Map<string, string>();
    for (const file of files) {
      const definition = loaded.get(file) ?? (await loadDefinition(file));
      for (const identifier of nestedIdentifiers(definition.config)) {
        assert.equal(owners.get(identifier), undefined, `${identifier} in ${file} is also in ${owners.get(identifier)}`);
        owners.set(identifier, file);
      }
    }
    assert.ok(owners.has(PAGE_WORDS_FIELD_ID));
  });

  it('offers the chat a client-values tool that needs a person', async () => {
    const tool = (await loadDefinition(join('logic-functions', 'client-values.ts'))).config;
    // const schema = (tool.toolTriggerSettings as { inputSchema: { required: string[]; properties: Record<string, unknown> } }).inputSchema;
    const schema = (tool.toolTriggerSettings as { inputSchema: { required?: string[]; properties: Record<string, unknown> } }).inputSchema;
    assert.equal(tool.name, 'client-values');
    // assert.deepEqual(schema.required, ['personId']);
    // assert.deepEqual(Object.keys(schema.properties).sort(), ['field', 'personId', 'year']);
    // #1256 (stretch): a person or a company; the tool itself refuses when neither is given (chat-answers.test.ts)
    assert.equal(schema.required, undefined);
    assert.deepEqual(Object.keys(schema.properties).sort(), ['companyId', 'field', 'personId', 'year']);
    assert.ok(String(tool.description).includes('reviewed'));
  });

  it('offers the chat a skill that names the tool and the no-source sentence', async () => {
    const skill = (await loadDefinition(join('skills', 'client-values.skill.ts'))).config;
    assert.match(String(skill.content), /app_client_values/);
    assert.ok(String(skill.content).includes(NO_REVIEWED_VALUE));
  });

  it('stores pages and their words into the extracted document’s fields, and can mark one waiting', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string; universalIdentifier: string; type: string; options?: { value: string }[] }[];
    };
    const named = (name: string) => fields.find((field) => field.name === name);
    assert.equal(named('pageImages')?.universalIdentifier, PAGE_IMAGES_FIELD_ID);
    assert.equal(named('pageWords')?.universalIdentifier, PAGE_WORDS_FIELD_ID);
    assert.equal(named('pageWords')?.type, named('pageImages')?.type);
    // #826: each page field holds Twenty's most files in one field, which the team raised to 1,000.
    // The public tree has no Twenty core, so that setting is checked only where the core is present.
    const platformMostFile = join(APP_ROOT, '..', '..', 'twenty-shared', 'src', 'constants', 'FilesFieldMaxNumberOfValues.ts');
    if (existsSync(platformMostFile)) {
      const platformMost = /FILES_FIELD_MAX_NUMBER_OF_VALUES = ([\d_]+);/.exec(readFileSync(platformMostFile, 'utf8'));
      assert.equal(Number(platformMost?.[1].replace(/_/g, '')), MAX_PAGE_FILES);
    }
    assert.equal(MAX_PAGE_FILES, 1_000);
    for (const name of ['pageImages', 'pageWords']) {
      assert.deepEqual((named(name) as { universalSettings?: unknown } | undefined)?.universalSettings, { maxNumberOfValues: MAX_PAGE_FILES });
    }
    assert.equal(named('ocrFailedPages')?.type, named('refusedPages')?.type);
    assert.ok(named('status')?.options?.some((option) => option.value === WAITING_FOR_BUDGET));
  });

  // #523: the reading job's last write starts the values run; the run id is its claim
  it('starts reading values when the pages are read or the family is set, on fields the document has', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string; type: string }[];
    };
    const named = (name: string) => fields.find((field) => field.name === name);
    assert.equal(named('pagesReadAt')?.type, 'DATE_TIME');
    assert.equal(named('extractionRunId')?.type, 'TEXT');
    const trigger = (await loadDefinition(join('logic-functions', 'extract-document-on-read.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    assert.equal(trigger.eventName, 'extractedDocument.updated');
    assert.deepEqual(trigger.updatedFields, ['pagesReadAt', 'documentFamily']);
    for (const field of trigger.updatedFields) assert.ok(named(field), `${field} is not a document field`);
  });

  // #521: the same last write sorts the document; its family write then starts the run above
  it('sorts a document when its pages are read, on a field the document has', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string }[];
    };
    const trigger = (await loadDefinition(join('logic-functions', 'classify-document-on-read.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    assert.equal(trigger.eventName, 'extractedDocument.updated');
    assert.deepEqual(trigger.updatedFields, ['pagesReadAt']);
    for (const field of trigger.updatedFields) assert.ok(fields.some((candidate) => candidate.name === field), field);
    // #826: it reads every words file in turn; 900 s is the most Twenty allows
    const { config } = await loadDefinition(join('logic-functions', 'classify-document-on-read.ts'));
    assert.equal(config.timeoutSeconds, 900);
  });

  // #788: a run that stops with pages left writes readingPausedAt; that write starts the next run
  it('goes on reading a paused document, on a field the document has, inside Twenty’s limit', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string; type: string; isNullable?: boolean; isUIEditable?: boolean }[];
    };
    const { config } = await loadDefinition(join('logic-functions', 'continue-reading-on-pause.ts'));
    assert.deepEqual(config.databaseEventTriggerSettings, {
      eventName: 'extractedDocument.updated',
      updatedFields: ['readingPausedAt'],
    });
    assert.equal(config.cronTriggerSettings, undefined);
    assert.equal(config.timeoutSeconds, 300);
    const paused = fields.find((field) => field.name === 'readingPausedAt');
    assert.deepEqual([paused?.type, paused?.isNullable, paused?.isUIEditable], ['DATE_TIME', true, false]);
    // #976: the stamp the list reads; no run starts on it
    const waiting = fields.find((field) => field.name === 'waitingForReaderAt');
    assert.deepEqual([waiting?.type, waiting?.isNullable, waiting?.isUIEditable], ['DATE_TIME', true, false]);
    // #988: the mark a first page the reader answers late is bounded by
    const late = fields.find((field) => field.name === 'firstPageLateAt');
    assert.deepEqual([late?.type, late?.isNullable, late?.isUIEditable], ['DATE_TIME', true, false]);
    // the gate waits 80 s at most for four pages, after a 1 s handshake: a range started at the limit
    // is back before the last moment a page may be sent, and that is before the run's OCR deadline
    assert.ok(RANGE_START_LIMIT_MS + 81_000 < OCR_TIME_LIMIT_MS);
    assert.ok(OCR_TIME_LIMIT_MS < OCR_RUN_DEADLINE_MS);
  });

  // #571 part 2: a stuck document waits at most one sweep past its 10 minutes. #746: a sweep may run
  // a values run a dropped trigger left, so it has the values function's time and the send's deadline
  // ends inside it, within Twenty's 300 s limit
  it('sweeps for stuck documents every minute, on a schedule and no event', async () => {
    const { config } = await loadDefinition(join('logic-functions', 'unstick-documents.ts'));
    const values = (await loadDefinition(join('logic-functions', 'extract-document-on-read.ts'))).config;
    assert.deepEqual(config.cronTriggerSettings, { pattern: '* * * * *' });
    assert.equal(config.databaseEventTriggerSettings, undefined);
    assert.ok((config.timeoutSeconds as number) <= 300);
    assert.equal(config.timeoutSeconds, values.timeoutSeconds);
    assert.ok(EXTRACT_SEND_DEADLINE_MS < (config.timeoutSeconds as number) * 1000);
  });

  // #635: a resumed reading may run 280 s, inside Twenty's 300 s limit; one document a tick
  it('resumes documents waiting for budget every five minutes, on a schedule and no event', async () => {
    const { config } = await loadDefinition(join('logic-functions', 'resume-budget-waits.ts'));
    assert.deepEqual(config.cronTriggerSettings, { pattern: '*/5 * * * *' });
    assert.equal(config.databaseEventTriggerSettings, undefined);
    assert.equal(config.timeoutSeconds, 300);
  });

  // #749: a reading started within the tick's first seconds sends OCR for 280 s at most, inside 300 s
  it('reads uploads whose reading job never ran every five minutes, on a schedule and no event', async () => {
    const { config } = await loadDefinition(join('logic-functions', 'read-dropped-uploads.ts'));
    assert.deepEqual(config.cronTriggerSettings, { pattern: '*/5 * * * *' });
    assert.equal(config.databaseEventTriggerSettings, undefined);
    // #756: at least fifteen seconds between the latest OCR stop and Twenty's
    assert.ok((config.timeoutSeconds as number) * 1000 - (READ_START_WINDOW_MS + OCR_RUN_DEADLINE_MS) >= 15_000);
    assert.ok((config.timeoutSeconds as number) <= 300);
  });

  // #643 item 3: the facts one save makes reach these as one run each, not one run per fact
  it('takes new facts in batches, on exactly the created-fact triggers', async () => {
    const batched: string[] = [];
    const createdFact: string[] = [];
    for (const file of files.filter((name) => name.startsWith('logic-functions'))) {
      const { config } = loaded.get(file) ?? (await loadDefinition(file));
      const trigger = config.databaseEventTriggerSettings as { eventName?: string; batchMode?: boolean } | undefined;
      if (trigger?.batchMode === true) batched.push(`${config.name} ${trigger.eventName}`);
      if (trigger?.eventName === 'extractedFact.created') createdFact.push(`${config.name} ${trigger.eventName}`);
    }
    const expected = [
      'guard-fact-owner-on-create extractedFact.created',
      'guard-fact-review-on-create extractedFact.created',
      'move-fact-years-on-create extractedFact.created',
    ];
    assert.deepEqual(batched.sort(), expected);
    assert.deepEqual(createdFact.sort(), expected);
  });
});

// The wfdev trial (11-11): every page failed page_not_saved. The functions run with the app's
// default role, and Twenty's createFileUpload and completeFileUpload refuse a role without the
// Upload file permission; the role granted none, so no page or words file could be stored.
describe('the app’s role can store page files', () => {
  // twenty-shared SystemPermissionFlag.UPLOAD_FILE
  const UPLOAD_FILE = 'dc6931a9-44bd-5164-a983-3db5db837f54';

  it('grants Upload file, which storing pages and their words needs', async () => {
    const config = (await loadDefinition(join('roles', 'default.role.ts'))).config as {
      permissionFlagUniversalIdentifiers?: string[];
    };
    assert.ok(config.permissionFlagUniversalIdentifiers?.includes(UPLOAD_FILE), 'Upload file not granted');
  });
});

// CR-2 N1: the settings a deploy needs are declared on the app, as the CLI reads them.
// #678: a file's category is a record, so an apply never resets the categories a workspace adds.
describe('a file’s category on the Person page (#678)', () => {
  const ATTACHMENT = '20202020-bd3d-4c60-8dca-571c71d4447a';

  it('is an object of its own, named by its name field', async () => {
    const config = (await loadDefinition(join('objects', 'document-category.object.ts'))).config as {
      universalIdentifier: string;
      nameSingular: string;
      labelIdentifierFieldMetadataUniversalIdentifier: string;
      fields: { universalIdentifier: string; name: string; type: string }[];
    };
    assert.equal(config.universalIdentifier, DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER);
    assert.equal(config.nameSingular, 'documentCategory');
    assert.equal(config.labelIdentifierFieldMetadataUniversalIdentifier, DOCUMENT_CATEGORY_NAME_FIELD_ID);
    assert.deepEqual(
      config.fields.map((field) => [field.universalIdentifier, field.name, field.type]),
      [[DOCUMENT_CATEGORY_NAME_FIELD_ID, 'name', 'TEXT']],
    );
  });

  // CR-1 P3-2 on #1076: what the filing step reads and writes to file a label-filed copy again
  it('marks a copy the app filed from a sorter label, on a field only the app writes', async () => {
    const config = (await loadDefinition(join('fields', 'category-from-label-on-attachment.field.ts'))).config as Record<string, unknown>;
    assert.equal(config.universalIdentifier, CATEGORY_FROM_LABEL_ON_ATTACHMENT_FIELD_ID);
    assert.equal(config.objectUniversalIdentifier, ATTACHMENT);
    assert.deepEqual([config.type, config.name, config.isNullable, config.isUIEditable], ['TEXT', 'categoryFromLabel', true, false]);
  });

  // what the filing step reads to rename only a copy nobody renamed by hand
  it('keeps the name the app last gave its copy, on a field only the app writes', async () => {
    const config = (await loadDefinition(join('fields', 'name-from-app-on-attachment.field.ts'))).config as Record<string, unknown>;
    assert.equal(config.universalIdentifier, NAME_FROM_APP_ON_ATTACHMENT_FIELD_ID);
    assert.equal(config.objectUniversalIdentifier, ATTACHMENT);
    assert.deepEqual([config.type, config.name, config.isNullable, config.isUIEditable], ['TEXT', 'nameFromApp', true, false]);
  });

  it('links each file to at most one category, and empties the link when the category goes', async () => {
    const config = (await loadDefinition(join('fields', 'category-on-attachment.field.ts'))).config as {
      universalIdentifier: string;
      objectUniversalIdentifier: string;
      type: string;
      name: string;
      isNullable?: boolean;
      relationTargetObjectMetadataUniversalIdentifier: string;
      relationTargetFieldMetadataUniversalIdentifier: string;
      universalSettings: { relationType: string; onDelete: string; joinColumnName: string };
    };
    assert.equal(config.universalIdentifier, CATEGORY_ON_ATTACHMENT_FIELD_ID);
    assert.equal(config.objectUniversalIdentifier, ATTACHMENT);
    assert.equal(config.type, 'RELATION');
    // not documentCategory: the first version's select keeps that name where it was applied
    assert.equal(config.name, 'category');
    assert.equal(config.isNullable, true);
    assert.equal(config.relationTargetObjectMetadataUniversalIdentifier, DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER);
    assert.equal(config.relationTargetFieldMetadataUniversalIdentifier, ATTACHMENTS_ON_DOCUMENT_CATEGORY_FIELD_ID);
    assert.deepEqual(config.universalSettings, {
      relationType: 'MANY_TO_ONE',
      onDelete: 'SET_NULL',
      joinColumnName: 'categoryId',
    });
  });

  it('lists a category’s files on the other side of the same link', async () => {
    const config = (await loadDefinition(join('fields', 'attachments-on-document-category.field.ts'))).config as {
      objectUniversalIdentifier: string;
      relationTargetObjectMetadataUniversalIdentifier: string;
      relationTargetFieldMetadataUniversalIdentifier: string;
      universalSettings: { relationType: string };
    };
    assert.equal(config.objectUniversalIdentifier, DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER);
    assert.equal(config.relationTargetObjectMetadataUniversalIdentifier, ATTACHMENT);
    assert.equal(config.relationTargetFieldMetadataUniversalIdentifier, CATEGORY_ON_ATTACHMENT_FIELD_ID);
    assert.equal(config.universalSettings.relationType, 'ONE_TO_MANY');
  });

  it('no longer defines the select that an apply would reset', () => {
    const selects = definitionFiles().filter((file) =>
      /name: 'documentCategory'/.test(readFileSync(join(SOURCE_ROOT, file), 'utf8')),
    );
    assert.deepEqual(selects, []);
  });
});

// #1075: a read document gets a short title and its year
describe('a document’s title and year (#1075)', () => {
  it('runs when reading ends or the kind changes, and when a year answer changes, on fields that exist', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as { fields: { name: string; type: string }[] };
    const { fields: factFields } = (await loadDefinition(join('objects', 'extracted-fact.object.ts'))).config as { fields: { name: string }[] };
    const onDocument = (await loadDefinition(join('logic-functions', 'document-title-on-document-update.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    const onFact = (await loadDefinition(join('logic-functions', 'document-title-on-fact-update.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    // Written out, not imported: losing status would leave every read document untitled.
    assert.equal(onDocument.eventName, 'extractedDocument.updated');
    assert.deepEqual(onDocument.updatedFields, ['status', 'documentFamily', 'classifierLabel', 'familyReason']);
    assert.equal(onFact.eventName, 'extractedFact.updated');
    // the year counts only once approved and sealed, so a change to the seal titles it again
    assert.deepEqual(onFact.updatedFields, [
      'editedValue',
      'extractedValue',
      'status',
      'fieldName',
      'reviewedAt',
      'reviewedById',
      'rejectReason',
      'reviewRound',
      'reviewSeal',
    ]);
    for (const name of onDocument.updatedFields) assert.ok(fields.some((field) => field.name === name), name);
    // reviewedById is the join column of the app's reviewedBy relation, defined in fields/
    const reviewedBy = readFileSync(join(SOURCE_ROOT, 'fields', 'reviewed-by-on-extracted-fact.field.ts'), 'utf8');
    assert.match(reviewedBy, /joinColumnName: 'reviewedById'/);
    for (const name of onFact.updatedFields.filter((field) => field !== 'reviewedById')) assert.ok(factFields.some((field) => field.name === name), name);
    assert.deepEqual(
      fields.filter((field) => field.name === 'title' || field.name === 'year').map((field) => [field.name, field.type]),
      [['title', 'TEXT'], ['year', 'NUMBER']],
    );
  });
});

// #1193: an approve or edit in Check runs the automatic attach again
describe('the automatic attach after a review (#1193)', () => {
  it('runs on a fact’s decision, on fields that exist', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-fact.object.ts'))).config as { fields: { name: string }[] };
    const trigger = (await loadDefinition(join('logic-functions', 'auto-attach-on-review.ts'))).config.databaseEventTriggerSettings as {
      eventName: string;
      updatedFields: string[];
    };
    assert.equal(trigger.eventName, 'extractedFact.updated');
    // Written out, not imported: the seal changes on every decision, a second approve too.
    assert.deepEqual(trigger.updatedFields, ['status', 'editedValue', 'reviewSeal']);
    for (const name of trigger.updatedFields) assert.ok(fields.some((field) => field.name === name), name);
  });
});

// #676: a document on a client gets a copy of its original on that client's Files tab
describe('a document’s copy on its client’s Files tab (#676)', () => {
  const ATTACHMENT = '20202020-bd3d-4c60-8dca-571c71d4447a';

  it('runs when the client, the family, the sorter label or the title changes, on fields the document has', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string }[];
    };
    const trigger = (await loadDefinition(join('logic-functions', 'file-onto-client-on-update.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    assert.equal(trigger.eventName, 'extractedDocument.updated');
    // Written out, not imported: losing documentFamily or classifierLabel would leave a copy Uncategorised,
    // and losing title would leave it on its stored name once the title comes.
    assert.deepEqual(trigger.updatedFields, ['person', 'personId', 'company', 'companyId', 'documentFamily', 'classifierLabel', 'familyReason', 'title']);
    for (const name of ['documentFamily', 'classifierLabel', 'familyReason', 'title']) assert.ok(fields.some((candidate) => candidate.name === name), name);
    // the person and company links are app fields of their own, as on the auto-attach trigger
    for (const file of ['person-on-extracted-document.field.ts', 'company-on-extracted-document.field.ts']) {
      assert.match(readFileSync(join(SOURCE_ROOT, 'fields', file), 'utf8'), /name: '(person|company)'/);
    }
  });

  it('lets the app read and write files and categories, and never remove either', async () => {
    const config = (await loadDefinition(join('roles', 'default.role.ts'))).config as {
      objectPermissions: { objectUniversalIdentifier: string; canReadObjectRecords: boolean; canUpdateObjectRecords: boolean; canSoftDeleteObjectRecords: boolean; canDestroyObjectRecords: boolean }[];
    };
    for (const object of [ATTACHMENT, DOCUMENT_CATEGORY_UNIVERSAL_IDENTIFIER]) {
      const granted = config.objectPermissions.find((permission) => permission.objectUniversalIdentifier === object);
      assert.deepEqual(
        granted && [granted.canReadObjectRecords, granted.canUpdateObjectRecords, granted.canSoftDeleteObjectRecords, granted.canDestroyObjectRecords],
        [true, true, false, false],
        object,
      );
    }
  });
});

describe('a T2’s company reaches its facts (#621)', () => {
  it('attaches when the company is set and when the T2 becomes READY, on fields the document has (R158, R164)', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string }[];
    };
    const trigger = (await loadDefinition(join('logic-functions', 'attach-company-facts-on-update.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    assert.equal(trigger.eventName, 'extractedDocument.updated');
    // Written out, not imported: losing 'status' would silently undo R158.
    assert.deepEqual(trigger.updatedFields, ['company', 'companyId', 'status']);
    assert.ok(fields.some((candidate) => candidate.name === 'status'));
  });
});

describe('a person’s pick of a held document (#521 PR B)', () => {
  it('is recorded when the family changes, on a field the document has, and starts no loop', async () => {
    const { fields } = (await loadDefinition(join('objects', 'extracted-document.object.ts'))).config as {
      fields: { name: string }[];
    };
    const trigger = (await loadDefinition(join('logic-functions', 'record-family-pick.ts'))).config
      .databaseEventTriggerSettings as { eventName: string; updatedFields: string[] };
    assert.equal(trigger.eventName, 'extractedDocument.updated');
    // its own write touches familySource and familyNote only, so it never wakes itself
    assert.deepEqual(trigger.updatedFields, ['documentFamily']);
    for (const field of trigger.updatedFields) assert.ok(fields.some((candidate) => candidate.name === field), field);
  });
});

describe('the app declares its settings', () => {
  it('holds the reader, OCR price, reading-values model and prices, spend cap, intake limits and the seal key', async () => {
    const variables = (await loadDefinition('application.config.ts')).config.applicationVariables as Record<
      string,
      { isSecret?: boolean; scope?: string }
    >;
    for (const name of [
      READER_SOCKET_VARIABLE,
      READER_SECRET_VARIABLE,
      OCR_PRICE_VARIABLE,
      EXTRACT_MODEL_VARIABLE,
      EXTRACT_PRICE_IN_VARIABLE,
      EXTRACT_PRICE_OUT_VARIABLE,
      EXTRACT_MAX_INPUT_TOKENS_VARIABLE,
      T1_LINES_VARIABLE,
      NOA_ROWS_VARIABLE,
      MONTHLY_CAP_VARIABLE,
      REVIEW_SEAL_KEY_VARIABLE_NAME,
      ...Object.values(INTAKE_LIMIT_VARIABLE_NAMES),
    ]) {
      assert.ok(name in variables, `${name} is not declared`);
    }
    assert.equal(variables[READER_SECRET_VARIABLE].isSecret, true);
    assert.equal(variables[REVIEW_SEAL_KEY_VARIABLE_NAME].isSecret, true);
    assert.equal(variables[REVIEW_SEAL_KEY_VARIABLE_NAME].scope, 'WORKSPACE');
  });

  // Twenty hands a function its app variables, never the server's own MISTRAL_API_KEY (#639)
  it('declares the Mistral key as a secret WORKSPACE variable, under the name the gate reads', async () => {
    const variables = (await loadDefinition('application.config.ts')).config.applicationVariables as Record<
      string,
      { isSecret?: boolean; scope?: string; value?: unknown }
    >;
    const auth = DESTINATIONS.mistral.auth;
    assert.ok(auth.kind === 'bearer-from-environment');
    const name = auth.variable;
    assert.equal(name, MISTRAL_KEY_VARIABLE);
    assert.ok(name in variables, `${name} is not declared`);
    assert.equal(variables[name].isSecret, true);
    assert.equal(variables[name].scope, 'WORKSPACE');
    assert.equal(variables[name].value, undefined);
  });
});
