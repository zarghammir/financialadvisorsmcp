import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';

// A static scan: no code in this app may reach the network except transport.ts, only gate.ts
// may import transport.ts, and only spend.ts and transport.ts may name SPEND. It reads source text, so a name built at run time is out of its sight;
// gate.test.ts covers what reaches the network at run time.

const APP_ROOT = join(import.meta.dirname, '..', '..');
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.twenty', '.yarn', 'generated']);
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TRANSPORT_FILE = 'src/sin-gate/transport.ts';
const GATE_FILE = 'src/sin-gate/gate.ts';
const SPEND_FILE = 'src/sin-gate/spend.ts';

const QUOTED_OR_COMMENT = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const LOADED_FROM = String.raw`(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"\`]`;

type Source = { raw: string; code: string };
type NetworkPattern = { name: string; matches: (source: Source) => boolean; planted: string[] };

// prose such as 'Failed to fetch' is not a call, but globalThis['fetch'] is
const identifier = (name: string, planted: string[]): NetworkPattern => {
  const inCode = new RegExp(`\\b${name}\\b`);
  const asKey = new RegExp(`['"\`]${name}['"\`]`);
  return {
    name,
    matches: (source) => inCode.test(source.code) || asKey.test(source.raw),
    planted,
  };
};

const loadedModule = (name: string, modules: string, planted: string[]): NetworkPattern => {
  const pattern = new RegExp(`${LOADED_FROM}(?:${modules})(?:/[^'"\`]*)?['"\`]`);
  return { name, matches: (source) => pattern.test(source.raw), planted };
};

const NETWORK_PATTERNS: NetworkPattern[] = [
  identifier('fetch', ['await fetch(url)', "globalThis['fetch'](url)", 'const send = fetch;']),
  identifier('XMLHttpRequest', ['new XMLHttpRequest()']),
  identifier('WebSocket', ['new WebSocket(url)']),
  identifier('EventSource', ['new EventSource(url)']),
  identifier('sendBeacon', ['navigator.sendBeacon(url, body)']),
  loadedModule('a Node network module', '(?:node:)?(?:http|https|http2|net|tls|dgram|dns)', [
    "import { request } from 'node:https'",
    "const http = require('http')",
  ]),
  loadedModule(
    'an HTTP client package',
    'undici|axios|got|node-fetch|ky|superagent|cross-fetch|isomorphic-fetch|needle',
    ["import axios from 'axios'", "const { request } = await import('undici')"],
  ),
  loadedModule(
    'an AI or OCR service package',
    '@anthropic-ai|openai|@google-cloud|@google/genai|@aws-sdk|@azure|@mistralai|cohere-ai|@ai-sdk|langchain|@langchain',
    ["import Anthropic from '@anthropic-ai/sdk'", "import { TextractClient } from '@aws-sdk/client-textract'"],
  ),
  // the Twenty server runs an app's agent or skill through its own model, outside this gate
  identifier('defineAgent', ['export default defineAgent({})']),
  identifier('defineSkill', ['export default defineSkill({})']),
];

// SPEND is a plain object so tests can mock.method it; app code swapping its reserve would send
// past the cap, so no shipped file but its own and its one user may name it (CR-1 B2)
const SPEND_NAME = identifier('SPEND', [
  'SPEND.reserve = x',
  "spend['SPEND'].reserve = x",
  "import { SPEND as ledger } from './spend.ts'",
]);
const SPEND_FILES = new Set([SPEND_FILE, TRANSPORT_FILE]);

const findSpendNamers = (files: { file: string; raw: string }[]): string[] =>
  files
    .filter(({ file, raw }) => !SPEND_FILES.has(file) && SPEND_NAME.matches(toSource(raw)))
    .map(({ file }) => file);

// Allowed by the product ruling of 2026-11-11 (#533, option A): client questions go to Twenty's own AI
// chat, outside this gate. This one skill carries instructions only; the values reach the chat through
// app_client_values, which reads as the advisor and drops any SIN before answering.
// The team’s ruling of 2026-11-13 (#846 B1, option A): the answer-key scorer is never shipped, reads only,
// and reaches a remote only when L2 passes --remote; every other run is under the no-network preload.
// The team’s request of 2026-11-16 (#912) adds one more skill on the same terms: it carries instructions
// only, and the values reach the chat through app_client_portfolio, which reads as the advisor, counts only
// reviewed values and drops any SIN before answering.
const ALLOWED_OFFENCES = new Set([
  'src/skills/client-values.skill.ts: defineSkill',
  'src/skills/client-portfolio.skill.ts: defineSkill',
  'scripts/score-answer-key.ts: fetch',
]);

const TRANSPORT_IMPORT = /['"`][^'"`]*\/transport(?:\.[cm]?[jt]s)?['"`]/;

const toSource = (raw: string): Source => ({
  raw,
  code: raw.replace(QUOTED_OR_COMMENT, (part) => (part.startsWith('/') ? ' ' : "''")),
});

const findNetworkUse = (raw: string): string[] => {
  const source = toSource(raw);
  return NETWORK_PATTERNS.filter((pattern) => pattern.matches(source)).map(
    (pattern) => pattern.name,
  );
};

const listSourceFiles = (directory: string, files: string[] = []): string[] => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) listSourceFiles(join(directory, entry.name), files);
    } else if (SOURCE_FILE.test(entry.name)) {
      files.push(relative(APP_ROOT, join(directory, entry.name)));
    }
  }
  return files;
};

const readAppFile = (file: string): string => readFileSync(join(APP_ROOT, file), 'utf8');

describe('the bypass scan', () => {
  const shippedFiles = listSourceFiles(APP_ROOT).filter((file) => !TEST_FILE.test(file));

  it('reads the real app, gate and transport included', () => {
    assert.ok(shippedFiles.includes(GATE_FILE));
    assert.ok(shippedFiles.includes(TRANSPORT_FILE));
    assert.ok(shippedFiles.length >= 10, `only ${shippedFiles.length} files scanned`);
  });

  it('catches each pattern in every planted example', () => {
    for (const pattern of NETWORK_PATTERNS) {
      for (const planted of pattern.planted) {
        assert.deepEqual(findNetworkUse(planted), [pattern.name], `missed: ${planted}`);
      }
    }
  });

  it('does not take prose or a plain value for a call', () => {
    assert.deepEqual(findNetworkUse("console.error('Failed to fetch documents')"), []);
    assert.deepEqual(findNetworkUse("// fetch is only in transport.ts\nconst scheme = 'https';"), []);
  });

  it('sees the real network calls, in transport.ts: HTTPS and the page reader socket', () => {
    assert.deepEqual(findNetworkUse(readAppFile(TRANSPORT_FILE)), ['fetch', 'a Node network module']);
  });

  it('finds no network use outside transport.ts', () => {
    const offenders = shippedFiles
      .filter((file) => file !== TRANSPORT_FILE)
      .flatMap((file) => findNetworkUse(readAppFile(file)).map((name) => `${file}: ${name}`))
      .filter((offence) => !ALLOWED_OFFENCES.has(offence));
    assert.deepEqual(offenders, []);
  });

  it('finds no importer of transport.ts but gate.ts', () => {
    const importers = shippedFiles.filter(
      (file) => file !== GATE_FILE && TRANSPORT_IMPORT.test(readAppFile(file)),
    );
    assert.deepEqual(importers, []);
    assert.ok(TRANSPORT_IMPORT.test(readAppFile(GATE_FILE)));
  });

  it('catches SPEND named in a planted file, and not in prose or a longer name', () => {
    for (const planted of SPEND_NAME.planted) {
      assert.deepEqual(findSpendNamers([{ file: 'src/planted.ts', raw: planted }]), ['src/planted.ts'], planted);
    }
    const harmless = ["// SPEND is the one ledger\nconst note = 'the SPEND ledger';", 'const SPEND_LIMIT = 1;'];
    for (const raw of harmless) {
      assert.deepEqual(findSpendNamers([{ file: 'src/harmless.ts', raw }]), [], raw);
    }
  });

  it('finds SPEND named only in spend.ts and transport.ts', () => {
    const files = shippedFiles.map((file) => ({ file, raw: readAppFile(file) }));
    assert.deepEqual(findSpendNamers(files), []);
    for (const file of SPEND_FILES) {
      assert.ok(SPEND_NAME.matches(toSource(readAppFile(file))), `the scan no longer sees SPEND in ${file}`);
    }
  });
});
