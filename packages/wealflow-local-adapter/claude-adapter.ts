// The local model adapter. It answers the two calls the app makes to a model, in the same request and
// answer shapes, by running the user's own Claude Code (`claude -p`) on this machine. The user's own
// Claude login does the work. Nothing here reads, copies or forwards that login: Claude Code holds it.
//
//   POST /v1/ocr               one redacted page as an inline PNG  -> the page's text and blocks
//   POST /v1/chat/completions  the family's instructions and words -> the answer as JSON
//
// Run it where the app runs:  node packages/wealflow-local-adapter/claude-adapter.ts
// It listens on 127.0.0.1 only, and every request needs the secret in ~/.wealflow-reader/claude-adapter-secret
// (made on first start, mode 600). Put the same text in the app variable WEALFLOW_CLAUDE_ADAPTER_KEY, and
// set the app variable WEALFLOW_MODEL_PROVIDER to claude-local.
//
// Settings (environment): WEALFLOW_CLAUDE_ADAPTER_PORT (3499), WEALFLOW_CLAUDE_BIN (claude),
// WEALFLOW_CLAUDE_OCR_MODEL (haiku), WEALFLOW_CLAUDE_CHAT_MODEL (sonnet), WEALFLOW_CLAUDE_PARALLEL (3).
// Logs carry codes and seconds, never a page, a word or an answer.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { claudeRunEnvironment, RUN_TIMEOUT_MS } from './claude-run.ts';

const PORT = Number(process.env.WEALFLOW_CLAUDE_ADAPTER_PORT ?? 3499);
const OCR_MODEL = process.env.WEALFLOW_CLAUDE_OCR_MODEL ?? 'haiku';
const CHAT_MODEL = process.env.WEALFLOW_CLAUDE_CHAT_MODEL ?? 'sonnet';
const MAX_PARALLEL = Math.max(1, Number(process.env.WEALFLOW_CLAUDE_PARALLEL ?? 3));
const MAX_BODY_BYTES = 40 * 1024 * 1024;
const FOLDER = join(homedir(), '.wealflow-reader');
const SECRET_FILE = join(FOLDER, 'claude-adapter-secret');

const findClaude = (): string => {
  if (process.env.WEALFLOW_CLAUDE_BIN) return process.env.WEALFLOW_CLAUDE_BIN;
  const local = join(homedir(), '.local', 'bin', 'claude');
  return existsSync(local) ? local : 'claude';
};
const CLAUDE = findClaude();

const loadSecret = async (): Promise<Buffer> => {
  await mkdir(FOLDER, { recursive: true, mode: 0o700 });
  if (!existsSync(SECRET_FILE)) {
    await writeFile(SECRET_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  await chmod(SECRET_FILE, 0o600);
  return Buffer.from((await readFile(SECRET_FILE, 'utf8')).trim());
};

// -- one `claude -p` run at a time per slot; the rest wait their turn

let running = 0;
const turns: (() => void)[] = [];
const takeTurn = async (): Promise<void> => {
  while (running >= MAX_PARALLEL) await new Promise<void>((resolve) => turns.push(resolve));
  running += 1;
};
const giveTurn = (): void => {
  running -= 1;
  turns.shift()?.();
};

type Run = { text: string; structured: unknown; promptTokens: number; completionTokens: number };

class AdapterError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// The flags start Claude Code clean: no settings files, no MCP servers, no skills, one tool at most.
// Without them each call carries the user's whole setup (measured: 108k tokens against 4k).
const runClaude = async (options: {
  model: string;
  prompt: string;
  system: string;
  schema?: unknown;
  tools: string;
  folder?: string;
}): Promise<Run> => {
  const args = [
    '-p',
    '--output-format', 'json',
    '--no-session-persistence',
    '--model', options.model,
    '--max-turns', '4',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands',
    '--tools', options.tools,
    '--system-prompt', options.system,
  ];
  if (options.tools !== '') args.push('--allowedTools', options.tools);
  if (options.folder !== undefined) args.push('--add-dir', options.folder);
  if (options.schema !== undefined) args.push('--json-schema', JSON.stringify(options.schema));
  await takeTurn();
  try {
    return await new Promise<Run>((resolve, reject) => {
      const child = spawn(CLAUDE, args, {
        cwd: options.folder ?? tmpdir(),
        env: claudeRunEnvironment(process.env),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new AdapterError(504, 'claude did not answer in time'));
      }, RUN_TIMEOUT_MS);
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', () => undefined);
      child.on('error', () => {
        clearTimeout(timer);
        reject(new AdapterError(502, 'claude could not be started'));
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const reply = JSON.parse(Buffer.concat(out).toString('utf8')) as Record<string, any>;
          if (reply.is_error === true || reply.subtype !== 'success') {
            reject(new AdapterError(502, `claude stopped: ${String(reply.subtype ?? reply.terminal_reason ?? 'error')}`));
            return;
          }
          const usage = (reply.usage ?? {}) as Record<string, number>;
          resolve({
            text: String(reply.result ?? ''),
            structured: reply.structured_output,
            promptTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
            completionTokens: usage.output_tokens ?? 0,
          });
        } catch {
          reject(new AdapterError(502, 'claude gave no readable answer'));
        }
      });
      child.stdin.end(options.prompt);
    });
  } finally {
    giveTurn();
  }
};

// -- /v1/ocr

const OCR_SYSTEM =
  'You read one page image of a Canadian tax or financial form and answer only with the requested JSON. ' +
  'Copy what is printed. Never infer, correct, add up or leave anything out.';

// Only the page's text is asked for: the blocks below are cut from it here. Asking for both made Claude
// write the page twice, and the writing is most of the time.
const OCR_SCHEMA = {
  type: 'object',
  properties: { markdown: { type: 'string' } },
  required: ['markdown'],
};

// A table is a run of lines that start with a bar; anything else is cut at blank lines.
const blocksOf = (markdown: string): { type: string; content: string }[] =>
  markdown
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((content) => ({ type: content.split('\n').every((line) => line.trim().startsWith('|')) ? 'table' : 'text', content }));

const pngSize = (png: Buffer): { width: number; height: number } => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

const ocr = async (body: Record<string, any>): Promise<unknown> => {
  const url: unknown = body?.document?.image_url;
  const prefix = 'data:image/png;base64,';
  if (typeof url !== 'string' || !url.startsWith(prefix)) throw new AdapterError(400, 'a page goes inline as a PNG');
  const png = Buffer.from(url.slice(prefix.length), 'base64');
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new AdapterError(400, 'not a PNG');
  const folder = await mkdtemp(join(tmpdir(), 'wf-page-'));
  try {
    await chmod(folder, 0o700);
    const file = join(folder, 'page.png');
    await writeFile(file, png, { mode: 0o600 });
    const run = await runClaude({
      model: OCR_MODEL,
      system: OCR_SYSTEM,
      tools: 'Read',
      folder,
      schema: OCR_SCHEMA,
      prompt:
        `Read the page image ${file} with the Read tool.\n` +
        'Transcribe every printed word, label, line number and amount in reading order, exactly as printed. ' +
        'Keep each value on the row of its label. Write tables as markdown tables. ' +
        'Write a box that is blacked out or masked as [MASKED]. Leave a printed blank empty. ' +
        'Answer with "markdown": the whole page.',
    });
    const answer = (run.structured ?? JSON.parse(run.text)) as { markdown?: unknown };
    if (typeof answer.markdown !== 'string') throw new AdapterError(502, 'claude gave no page text');
    const { width, height } = pngSize(png);
    const blocks = blocksOf(answer.markdown);
    // No corners: Claude does not measure boxes, so the app falls back to the reader's own words for places.
    return {
      model: 'claude-local',
      pages: [{ index: 0, markdown: answer.markdown, dimensions: { dpi: 200, width, height }, blocks }],
      usage_info: { pages_processed: 1, doc_size_bytes: png.length },
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

// -- /v1/chat/completions

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
      : '';

const chat = async (body: Record<string, any>): Promise<unknown> => {
  const messages: { role?: string; content?: unknown }[] = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n\n');
  const user = messages.filter((m) => m.role !== 'system').map((m) => textOf(m.content)).join('\n\n');
  if (user === '') throw new AdapterError(400, 'no message');
  const schema = body?.response_format?.json_schema?.schema;
  const run = await runClaude({
    model: CHAT_MODEL,
    system: system || 'Answer only with the requested JSON.',
    tools: '',
    schema,
    prompt: user,
  });
  const content = schema !== undefined && run.structured !== undefined ? JSON.stringify(run.structured) : run.text;
  return {
    id: `claude-local-${randomBytes(6).toString('hex')}`,
    object: 'chat.completion',
    model: 'claude-local',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: run.promptTokens, completion_tokens: run.completionTokens, total_tokens: run.promptTokens + run.completionTokens },
  };
};

// -- the server

const readBody = (request: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new AdapterError(413, 'too large'));
        request.destroy();
        return;
      }
      parts.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(parts)));
    request.on('error', reject);
  });

const send = (response: ServerResponse, status: number, value: unknown): void => {
  const text = JSON.stringify(value);
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  response.end(text);
};

const secret = await loadSecret();
const authorised = (header: string | undefined): boolean => {
  const given = Buffer.from((header ?? '').replace(/^Bearer /, ''));
  return given.length === secret.length && timingSafeEqual(given, secret);
};

createServer(async (request, response) => {
  const began = Date.now();
  const route = `${request.method} ${request.url}`;
  try {
    if (!authorised(request.headers.authorization)) throw new AdapterError(401, 'no');
    if (route !== 'POST /v1/ocr' && route !== 'POST /v1/chat/completions') throw new AdapterError(404, 'no such route');
    const body = JSON.parse((await readBody(request)).toString('utf8')) as Record<string, any>;
    const answer = route === 'POST /v1/ocr' ? await ocr(body) : await chat(body);
    send(response, 200, answer);
    console.log(JSON.stringify({ route, status: 200, seconds: (Date.now() - began) / 1000 }));
  } catch (error) {
    const status = error instanceof AdapterError ? error.status : error instanceof SyntaxError ? 400 : 500;
    send(response, status, { error: { message: error instanceof AdapterError ? error.message : 'failed' } });
    console.log(JSON.stringify({ route, status, seconds: (Date.now() - began) / 1000 }));
  }
}).listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ event: 'claude_adapter_ready', port: PORT, claude: CLAUDE, ocrModel: OCR_MODEL, chatModel: CHAT_MODEL, parallel: MAX_PARALLEL })));
