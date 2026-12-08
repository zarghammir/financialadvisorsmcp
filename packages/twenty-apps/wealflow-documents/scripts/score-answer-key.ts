// #845: scores a PR's reading against the answer key. Only L2 runs it on real documents.
// READ-ONLY: GraphQL reads and page-file GETs, no write, no model call. Prints counts and kinds only.
// Run: node --import <no-network preload unless --remote> scripts/score-answer-key.ts --base <tree> --head <tree>
//   (--remote <name in ~/.twenty/config.json> | --folder <dir>) [--out <file>] [--t1-lines ai|rules|compare]
// A tree is a checkout of the repo at a sha (git worktree --detach), its node_modules in place.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { answerKey, reproduced, scoreDocument } from '../src/answer-key/answer-key.ts';
import { type ReplayFact, replayDocument, type ReplayInput, type TreeReader } from '../src/answer-key/replay.ts';
import { scoreReport, type ScoredDocument } from '../src/answer-key/report.ts';
import { treeSha } from '../src/answer-key/tree-sha.ts';

// a failure prints only the step it failed at and the error's class: a parse error or a reply can
// quote a file's or a page's words, and nothing of a document may reach the terminal
let step = 'reading the arguments';
const failed = (error: unknown): never => {
  console.error(`failed while ${step}: ${error instanceof Error ? error.constructor.name : typeof error}`);
  process.exit(4);
};

const APP = 'packages/twenty-apps/wealflow-documents/src/extract';
const readerOf = async (tree: string): Promise<TreeReader> => {
  const [extract, words, schema] = await Promise.all(
    ['extract-document.ts', 'document-words.ts', 'schema-pack.ts'].map((file) => import(join(tree, APP, file))),
  );
  return {
    extractDocument: extract.extractDocument,
    documentWords: words.documentWords,
    parsePageWordsFile: words.parsePageWordsFile,
    withoutHidden: words.withoutHidden,
    familySchema: schema.familySchema,
  };
};

type Loaded = Omit<ReplayInput, 'environment'>;

// <dir>/<document>/meta.json ({ documentFamily }), facts.json (the stored facts), page-NNNN-words.json
const fromFolder = (folder: string): Loaded[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((entry) => {
      step = 'reading a folder document';
      const at = join(folder, entry.name);
      const meta = JSON.parse(readFileSync(join(at, 'meta.json'), 'utf8')) as { documentFamily: string };
      const labels = readdirSync(at).filter((name) => /^page-[0-9]{4}-words\.json$/.test(name)).sort();
      return {
        documentFamily: meta.documentFamily,
        stored: JSON.parse(readFileSync(join(at, 'facts.json'), 'utf8')) as ReplayFact[],
        files: labels.map((label) => ({ label, bytes: new Uint8Array(readFileSync(join(at, label))) })),
      };
    });

type Connection = { edges: { node: Record<string, unknown> }[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } };

const FACT_FIELDS = 'fieldName status extractedValue editedValue partyIndex pageNumber boxX boxY boxWidth boxHeight confidence holdReason';

// the queries L2's re-runs on #844 used; a failure says only where it failed, never a word of a reply
const fromRemote = async (name: string): Promise<Loaded[]> => {
  const remote = (JSON.parse(readFileSync(join(homedir(), '.twenty', 'config.json'), 'utf8')) as { remotes: Record<string, { apiUrl: string; apiKey: string }> }).remotes[name];
  if (remote === undefined) throw new Error(`no remote named ${name}`);
  const query = async (text: string): Promise<Record<string, Connection>> => {
    const response = await fetch(`${remote.apiUrl}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${remote.apiKey}` },
      body: JSON.stringify({ query: text }),
    });
    const body = (await response.json()) as { data?: never; errors?: unknown[] };
    if (body.errors !== undefined || body.data === undefined) throw new Error('the remote refused a read');
    return body.data;
  };
  const pages = async (collection: string, filter: string, fields: string) => {
    const nodes: Record<string, unknown>[] = [];
    let after: string | null = null;
    do {
      const cursor: string = after === null ? '' : `, after: "${after}"`;
      const read: Connection = (await query(`{ ${collection}(first: 200${cursor}${filter}) { edges { node { ${fields} } } pageInfo { hasNextPage endCursor } } }`))[collection];
      nodes.push(...read.edges.map((edge) => edge.node));
      after = read.pageInfo?.hasNextPage === true ? read.pageInfo.endCursor : null;
    } while (after !== null);
    return nodes;
  };
  step = 'reading the remote documents';
  const documents = await pages('extractedDocuments', '', 'id documentFamily pageWords { label url }');
  const loaded: Loaded[] = [];
  for (const document of documents.sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    step = 'reading a remote document';
    const stored = (await pages('extractedFacts', `, filter: { extractedDocumentId: { eq: "${String(document.id)}" } }`, FACT_FIELDS)) as unknown as ReplayFact[];
    if (answerKey(stored).length === 0) continue;
    const files = [];
    for (const file of document.pageWords as { label: string; url: string }[]) {
      const response = await fetch(new URL(file.url, remote.apiUrl));
      if (!response.ok) throw new Error('a words file did not read');
      files.push({ label: file.label, bytes: new Uint8Array(await response.arrayBuffer()) });
    }
    loaded.push({ documentFamily: String(document.documentFamily), stored, files });
  }
  return loaded;
};

const run = async (): Promise<void> => {
  const { values: options } = parseArgs({
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      remote: { type: 'string' },
      folder: { type: 'string' },
      out: { type: 'string' },
      't1-lines': { type: 'string' },
    },
  });
  if (options.base === undefined || options.head === undefined || (options.remote === undefined) === (options.folder === undefined)) {
    console.error('give --base <tree> --head <tree> and one of --remote <name> or --folder <dir>');
    process.exit(2);
  }

  step = 'loading the base and head trees';
  const [base, head] = [await readerOf(options.base), await readerOf(options.head)];
  const [baseSha, headSha] = [treeSha(options.base), treeSha(options.head)];
  const environment = options['t1-lines'] === undefined ? {} : { WEALFLOW_T1_LINES: options['t1-lines'] };
  const documents = options.folder !== undefined ? fromFolder(options.folder) : await fromRemote(options.remote ?? '');
  const scored: ScoredDocument[] = [];
  step = 'replaying the documents';
  for (const document of documents) {
    const input = { ...document, environment };
    const [atBase, atHead] = [await replayDocument(base, input), await replayDocument(head, input)];
    const floor = reproduced(document.stored, atBase.facts);
    const singles = new Set(head.familySchema(document.documentFamily)?.singleFields.map((field) => field.fieldName));
    scored.push({
      family: document.documentFamily,
      baseOutcome: atBase.outcome,
      headOutcome: atHead.outcome,
      storedValues: floor.storedValues,
      reproducedAtBase: floor.reproduced,
      notRebuiltAtBase: atBase.notRebuilt,
      score: scoreDocument(document.stored, atBase.facts, atHead.facts, singles),
    });
  }
  step = 'writing the score';
  const report = scoreReport(baseSha, headSha, scored, options['t1-lines']);
  const out = options.out ?? join(homedir(), '.wealflow-ci', 'answer-key', `${headSha}.txt`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, report);
  process.stdout.write(report);
  process.stdout.write(`written: ${out}\n`);
  process.exit(scored.some((one) => one.score.lost > 0) ? 1 : 0);
};

run().catch(failed);
