import { existsSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { type Row, type Shape, type TwentyStore, createTwentyStore, parseOperation, type Selection } from './twenty-store.ts';

// #535: the edges of the demo chain. Definitions load as Twenty loads them (their `src/` imports
// resolved here); the test answers every request with answerRequest, which throws on anything unknown.

const SOURCE_ROOT = join(import.meta.dirname, '..', '..');
// Twenty's bundler resolves `src/` and extension-less paths; node needs them spelled out.
const withExtension = (path: string) => [`${path}.ts`, `${path}.tsx`, join(path, 'index.ts')].find((candidate) => existsSync(candidate));
registerHooks({
  resolve: (specifier, context, next) => {
    const parent = context.parentURL === undefined ? undefined : fileURLToPath(context.parentURL);
    const local = specifier.startsWith('src/')
      ? join(SOURCE_ROOT, specifier.slice(4))
      : specifier.startsWith('.') && parent?.startsWith(SOURCE_ROOT) && !/\.[cm]?[jt]sx?$/.test(specifier)
        ? join(dirname(parent), specifier)
        : undefined;
    const found = local === undefined ? undefined : withExtension(local);
    return next(found === undefined ? specifier : pathToFileURL(found).href, context);
  },
});

export type Definition = { config: Row & { name?: string; handler?: (...args: unknown[]) => Promise<unknown> } };
export const loadDefinitions = async (folder: string): Promise<Definition[]> =>
  Promise.all(
    readdirSync(join(SOURCE_ROOT, folder))
      .filter((file) => file.endsWith('.ts'))
      .sort()
      .map(async (file) => (await import(pathToFileURL(join(SOURCE_ROOT, folder, file)).href)).default as Definition),
  );

// Standard objects carry only the fields the app reads or writes; the store throws on any other.
// Each with its Twenty type, so the store checks values as Twenty's input types do.
const STANDARD = {
  person: { plural: 'people', fields: { name: 'FULL_NAME', emails: 'EMAILS', phones: 'PHONES', jobTitle: 'TEXT', city: 'TEXT' } },
  company: { plural: 'companies', fields: { name: 'TEXT', domainName: 'LINKS' } },
  workspaceMember: { plural: 'workspaceMembers', fields: { name: 'FULL_NAME', userEmail: 'TEXT', userId: 'UUID' } },
  // #676: the morph target's two sides the app files onto, each with its join column
  attachment: {
    plural: 'attachments',
    fields: { name: 'TEXT', file: 'FILES' },
    fileFields: ['file'],
    relations: { targetPerson: ['people', 'targetPersonId'] as const, targetCompany: ['companies', 'targetCompanyId'] as const },
  },
};

type FieldConfig = { name: string; type: string; options?: { value: string }[] };
const addField = (shape: Shape, field: FieldConfig) => {
  shape.fields.add(field.name);
  shape.types.set(field.name, field.type);
  if (field.type === 'FILES') shape.fileFields.add(field.name);
  if (field.type === 'SELECT') shape.options.set(field.name, new Set((field.options ?? []).map((option) => option.value)));
};

export const shapesFrom = async (standardIds: Record<string, { universalIdentifier: string }>): Promise<Shape[]> => {
  const shapes = new Map<string, Shape & { universalIdentifier: string }>();
  for (const [singular, standard] of Object.entries(STANDARD)) {
    const universalIdentifier = standardIds[singular]?.universalIdentifier ?? singular;
    const fileFields = new Set('fileFields' in standard ? standard.fileFields : []);
    const fields = Object.keys(standard.fields);
    const types = new Map(Object.entries(standard.fields));
    const shape: Shape & { universalIdentifier: string } = { singular, plural: standard.plural, fields: new Set(fields), types, options: new Map(), relations: new Map(), fileFields, universalIdentifier };
    for (const [name, [target, joinColumn]] of Object.entries('relations' in standard ? standard.relations : {})) {
      shape.relationJoinColumns ??= new Map();
      shape.relationJoinColumns.set(name, joinColumn);
      shape.fields.add(joinColumn);
      shape.types.set(joinColumn, 'RELATION_ID');
      shape.relations.set(name, target);
    }
    shapes.set(universalIdentifier, shape);
  }
  for (const { config } of await loadDefinitions('objects')) {
    const id = String(config.universalIdentifier);
    const shape = { singular: String(config.nameSingular), plural: String(config.namePlural), fields: new Set<string>(), types: new Map(), options: new Map(), relations: new Map(), fileFields: new Set<string>(), universalIdentifier: id };
    for (const field of config.fields as FieldConfig[]) addField(shape, field);
    shapes.set(id, shape);
  }
  for (const { config } of await loadDefinitions('fields')) {
    const shape = shapes.get(String(config.objectUniversalIdentifier));
    if (shape === undefined) throw new Error(`chain: no object for field ${String(config.name)}`);
    const settings = config.universalSettings as { relationType?: string; joinColumnName?: string } | undefined;
    if (config.type !== 'RELATION') addField(shape, config as unknown as FieldConfig);
    else if (settings?.relationType === 'MANY_TO_ONE') {
      const target = shapes.get(String(config.relationTargetObjectMetadataUniversalIdentifier));
      if (target === undefined) throw new Error(`chain: no target for ${String(config.name)}`);
      if (typeof settings.joinColumnName !== 'string' || settings.joinColumnName.length === 0) throw new Error(`chain: ${String(config.name)} has no join column`);
      shape.relationJoinColumns ??= new Map();
      shape.relationJoinColumns.set(String(config.name), settings.joinColumnName);
      shape.fields.add(settings.joinColumnName);
      shape.types.set(settings.joinColumnName, 'RELATION_ID');
      shape.relations.set(String(config.name), target.plural);
    }
  }
  return [...shapes.values()];
};

// Twenty lists a relation by its name; its join column is no field of its own
const fieldNames = (shape: Shape): string[] => {
  const joinColumns = new Set([...shape.relations.keys()].map((name) => shape.relationJoinColumns?.get(name) ?? `${name}Id`));
  return [...[...shape.fields].filter((name) => !joinColumns.has(name)), ...shape.relations.keys()];
};

const pick = (value: unknown, selections: Selection[] | undefined): unknown => {
  if (selections === undefined || value === null || value === undefined) return value ?? null;
  if (Array.isArray(value)) return value.map((item) => pick(item, selections));
  const record = value as Row;
  return Object.fromEntries(
    selections.map((selection) => {
      if (!(selection.name in record)) throw new Error(`chain: metadata has no ${selection.name}`);
      return [selection.name, pick(record[selection.name], selection.children)];
    }),
  );
};

export type Outbound = { url: string; body: string };
export type Edges = {
  store: TwentyStore;
  files: Map<string, Uint8Array>;
  outbound: Outbound[];
  failures: string[];
  // the canned answer for a request to an outside service; undefined throws
  answerOutside: (url: string, body: string) => unknown;
  shapes: Shape[];
};

const API = 'http://twenty.chain.test';
export const TWENTY_API_URL = API;
export const APPLICATION_TOKEN = 'chain-application-token';
export const MEMBER_TOKEN = 'chain-member-token';

export type AnswerRequest = (input: unknown, init?: { method?: string; body?: unknown; headers?: unknown }) => Promise<Response>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export const createEdges = (shapes: Shape[], memberId: string, answerOutside: Edges['answerOutside']): Edges & { answerRequest: AnswerRequest } => {
  const store = createTwentyStore(shapes, (fileId) => `${API}/file/${fileId}`);
  const files = new Map<string, Uint8Array>();
  const outbound: Outbound[] = [];
  const failures: string[] = [];
  let uploads = 0;
  const metadata = (body: { query: string; variables?: Row }, actor: string | undefined): Row => {
    const { selections } = parseOperation(body.query);
    return Object.fromEntries(
      selections.map((selection) => {
        if (selection.name === 'objects') {
          const edges = shapes.map((shape) => ({
            node: { id: `object-${shape.singular}`, universalIdentifier: (shape as Shape & { universalIdentifier: string }).universalIdentifier, fieldsList: fieldNames(shape).map((name) => ({ id: `field-${shape.singular}-${name}`, name })) },
          }));
          return ['objects', pick({ edges, pageInfo: { hasNextPage: false, endCursor: null } }, selection.children)];
        }
        if (selection.name === 'currentUser') {
          if (actor === undefined) throw new Error('chain: the application has no current user');
          const objectRecordsPermissions = shapes.map((shape) => ({
            objectMetadataId: `object-${shape.singular}`,
            canReadAllRecords: true,
            canCreateAllRecords: true,
            canUpdateAllRecords: true,
            canDeleteAllRecords: false,
            uneditableFields: [],
          }));
          return ['currentUser', pick({ currentUserWorkspace: { objectRecordsPermissions } }, selection.children)];
        }
        throw new Error(`chain: metadata has no operation ${selection.name}`);
      }),
    );
  };

  const answerRequest: AnswerRequest = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const token = headers.get('Authorization')?.replace(/^Bearer /, '');
    const actor = token === MEMBER_TOKEN ? memberId : token === APPLICATION_TOKEN ? undefined : 'unknown';
    // file links are signed, so a file read carries no token
    if (actor === 'unknown' && (url === `${API}/graphql` || url === `${API}/metadata`)) throw new Error('chain: a Twenty call with no known token');
    const text = typeof init?.body === 'string' ? init.body : '';
    if (url === `${API}/graphql` || url === `${API}/metadata`) {
      const body = JSON.parse(text) as { query: string; variables?: Row };
      if (body.query.includes('createFileUpload') || body.query.includes('completeFileUpload')) {
        if (body.query.includes('createFileUpload')) {
          uploads += 1;
          const fileId = `upload-${uploads}`;
          return json({ data: { createFileUpload: { fileId, uploadUrl: `${API}/put/${fileId}`, contentType: 'application/octet-stream' } } });
        }
        const fileId = String(body.variables?.fileId);
        return json({ data: { completeFileUpload: { id: fileId, path: fileId, size: files.get(fileId)?.length ?? 0, createdAt: '', url: `${API}/file/${fileId}` } } });
      }
      // the app catches many failures, so each one is kept for the test to see
      try {
        return json({ data: url.endsWith('/graphql') ? store.answer(body, actor) : metadata(body, actor) });
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
    if (url.startsWith(`${API}/put/`)) {
      files.set(url.slice(`${API}/put/`.length), new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    if (url.startsWith(`${API}/file/`)) {
      const bytes = files.get(url.slice(`${API}/file/`.length).split('?')[0]!);
      if (bytes === undefined) return new Response('missing', { status: 404 });
      return new Response(new Uint8Array(bytes), { status: 200, headers: { 'Content-Length': String(bytes.length) } });
    }
    outbound.push({ url, body: text });
    const answer = answerOutside(url, text);
    if (answer === undefined) throw new Error(`chain: no outside answer for ${url}`);
    return json(answer);
  };
  return { store, files, outbound, failures, answerOutside, shapes, answerRequest };
};
