import { loadConfig } from './config.ts';
import { createCrmClient } from './crm.ts';
import { checkProvider } from './provider.ts';
import { isStateDirWritable } from './onboarding.ts';
import { TOOLS, handleToolCall } from './tools.ts';
import type { ServerContext } from './tools.ts';
import { maskDeep } from './mask.ts';

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

const INSTRUCTIONS = [
  'You are the WealFlow assistant for this machine.',
  'Rules, in order:',
  '1. The file never passes through the AI model.',
  '2. A SIN never leaves in a tool result; any 9-digit SIN-shaped run is masked as ***-***-***.',
  '3. Page words, page images, readings and fingerprints are never returned.',
  '4. There is no delete, merge, approve, edit or SIN action, and no tool creates a client from chat.',
  '5. Secrets are read from environment variables and never echoed.',
  '6. Onboarding runs in the chat through the onboarding tools.',
  '7. Read-only tools only: find a client by name, count documents and facts.',
].join(' ');

type JsonRpcId = number | string | null;

type JsonRpcSuccess = { jsonrpc: '2.0'; id: JsonRpcId; result: unknown };

type JsonRpcFailure = { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };

type JsonRpcMessage = JsonRpcSuccess | JsonRpcFailure;

const writeMessage = (message: JsonRpcMessage): void => {
  process.stdout.write(JSON.stringify(message) + '\n');
};

const isNotification = (message: Record<string, unknown>): boolean => {
  return message.id === undefined || message.id === null;
};

const config = loadConfig();

const context: ServerContext = {
  config,
  stateDir: config.stateDir,
  crm: createCrmClient(config),
  checkProvider: () => checkProvider(config),
  isStateDirWritable: () => isStateDirWritable(config.stateDir),
};

const SUPPORTED_PROTOCOL_VERSIONS = [DEFAULT_PROTOCOL_VERSION, '2025-03-26', '2024-11-05'];

const initializeResult = (params: unknown): Record<string, unknown> => {
  let protocolVersion = DEFAULT_PROTOCOL_VERSION;
  if (typeof params === 'object' && params !== null) {
    const version = (params as Record<string, unknown>).protocolVersion;
    // Answer with a version this server speaks, never the client's string.
    if (typeof version === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(version)) protocolVersion = version;
  }
  return {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'wealflow-mcp', version: '0.1.0' },
    instructions: INSTRUCTIONS,
  };
};

const callTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  try {
    return await handleToolCall(name, args, context);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text', text: `Error: ${message}` }] };
  }
};

const toolNames = TOOLS.map((tool) => tool.name);

const dispatch = async (message: Record<string, unknown>): Promise<JsonRpcMessage | undefined> => {
  if (isNotification(message)) return undefined;
  const id = message.id;
  const method = message.method;
  if (typeof method !== 'string') {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
  }
  switch (method) {
    case 'initialize':
      return { jsonrpc: '2.0', id, result: initializeResult(message.params) };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) },
      };
    case 'tools/call': {
      const params = message.params;
      if (typeof params !== 'object' || params === null) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
      }
      const record = params as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
      }
      if (!toolNames.includes(record.name)) {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool "${record.name}"` } };
      }
      const rawArgs = record.arguments;
      if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
      }
      const args: Record<string, unknown> = rawArgs !== undefined && typeof rawArgs === 'object' ? rawArgs as Record<string, unknown> : {};
      const toolResult = await callTool(record.name, args);
      return { jsonrpc: '2.0', id, result: maskDeep(toolResult) };
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method "${method}"` } };
  }
};

const processLine = (line: string): void => {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }
  const requestId = (message as Record<string, unknown>).id ?? null;
  Promise.resolve(dispatch(message as Record<string, unknown>)).then(
    (response) => {
      if (response !== undefined) writeMessage(response);
    },
    () => {
      writeMessage({ jsonrpc: '2.0', id: requestId, error: { code: -32603, message: 'Internal error' } });
    },
  );
};

process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let newlineIndex: number;
  while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, newlineIndex);
    buffer = buffer.slice(newlineIndex + 1);
    if (line.trim() !== '') processLine(line);
  }
});
