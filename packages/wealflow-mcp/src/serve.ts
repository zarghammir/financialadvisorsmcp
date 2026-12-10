// The WealFlow chat server itself (stdio JSON-RPC). Started by src/server.ts, which quiets one Node warning first.
import { loadConfig } from './config.ts';
import { createCrmClient } from './crm.ts';
import { createDemoCrmClient } from './demo/crm.ts';
import { checkProvider } from './provider.ts';
import { isStateDirWritable } from './onboarding.ts';
import { TOOLS, handleToolCall } from './tools.ts';
import type { ServerContext } from './tools.ts';
import { maskDeep } from './mask.ts';
import {
  clientShowsPages,
  enabledPages,
  handlePageToolCall,
  isPageTool,
  listResources,
  listedTools,
  pageToolDefinitions,
  readResource,
  replacedTools,
} from './pages.ts';
import type { PageToolDefinition } from './pages.ts';
import type { ToolDefinition } from './tools.ts';
import { INSTRUCTIONS, PAGE_INSTRUCTION } from './instructions.ts';

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

type JsonRpcId = number | string | null;

type JsonRpcSuccess = { jsonrpc: '2.0'; id: JsonRpcId; result: unknown };

type JsonRpcFailure = { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };

type JsonRpcMessage = JsonRpcSuccess | JsonRpcFailure;

const writeMessage = (message: JsonRpcMessage): void => {
  process.stdout.write(JSON.stringify(message) + '\n');
};

// The id a reply carries. JSON-RPC 2.0 allows a string, a number or null; any other value is not a valid id, so the
// reply carries null, as the spec says for an id that cannot be read.
const replyId = (value: unknown): JsonRpcId => {
  return typeof value === 'string' || typeof value === 'number' ? value : null;
};

const isNotification = (message: Record<string, unknown>): boolean => {
  return message.id === undefined || message.id === null;
};

const config = loadConfig();

const context: ServerContext = {
  config,
  stateDir: config.stateDir,
  // Demo mode answers the made-up Chen family and never calls the CRM (crmFetch refuses too).
  crm: config.demo ? createDemoCrmClient() : createCrmClient(config),
  checkProvider: () => checkProvider(config),
  isStateDirWritable: () => isStateDirWritable(config.stateDir),
};

// In-chat pages (#1304, #1305). Each page says when it is on; the test page needs WEALFLOW_MCP_PAGE_TEST=1
// and no CRM URL or key. Pages are served only to a chat app that says at initialize that it shows them.
const pages = enabledPages(process.env);
const hasPages = pages.length > 0;
const allTools: readonly ToolDefinition[] = [...TOOLS, ...pageToolDefinitions(pages)];
let showsPages = false;
const pagesOn = (): boolean => hasPages && showsPages;

const toolOnTheWire = (tool: ToolDefinition): Record<string, unknown> => {
  const wire: Record<string, unknown> = { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
  const meta = (tool as Partial<PageToolDefinition>)._meta;
  if (meta !== undefined) wire._meta = meta;
  return wire;
};

// A call to a tool not listed here is refused (tools/call below), so reject_value is refused where pages show.
const currentTools = (): ToolDefinition[] => listedTools(allTools, showsPages, pages);

const SUPPORTED_PROTOCOL_VERSIONS = [DEFAULT_PROTOCOL_VERSION, '2025-03-26', '2024-11-05'];

const initializeResult = (params: unknown): Record<string, unknown> => {
  let protocolVersion = DEFAULT_PROTOCOL_VERSION;
  if (typeof params === 'object' && params !== null) {
    const version = (params as Record<string, unknown>).protocolVersion;
    // Answer with a version this server speaks, never the client's string.
    if (typeof version === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(version)) protocolVersion = version;
  }
  if (hasPages) {
    showsPages = clientShowsPages(params);
    const clientInfo = typeof params === 'object' && params !== null ? (params as Record<string, unknown>).clientInfo : undefined;
    const clientName = typeof clientInfo === 'object' && clientInfo !== null ? String((clientInfo as Record<string, unknown>).name ?? 'unknown') : 'unknown';
    // Goes to the chat app's MCP log, so the page test can see whether the chat app said it shows pages.
    process.stderr.write(`wealflow-mcp pages: chat app "${clientName}", shows pages: ${showsPages ? 'yes' : 'no'}\n`);
  }
  return {
    protocolVersion,
    capabilities: pagesOn() ? { tools: {}, resources: {} } : { tools: {} },
    serverInfo: { name: 'wealflow-mcp', version: '0.1.0' },
    instructions: pagesOn() ? `${INSTRUCTIONS} ${PAGE_INSTRUCTION}` : INSTRUCTIONS,
  };
};

const callTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  try {
    if (isPageTool(pages, name)) return await handlePageToolCall(pages, name, args, context, Date.now(), pagesOn());
    return await handleToolCall(name, args, pagesOn() ? { ...context, toolsOnPages: replacedTools(pages) } : context);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: 'text', text: `Error: ${message}` }] };
  }
};

const dispatch = async (message: Record<string, unknown>): Promise<JsonRpcMessage | undefined> => {
  if (isNotification(message)) return undefined;
  const id = replyId(message.id);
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
        result: { tools: currentTools().map(toolOnTheWire) },
      };
    case 'resources/list':
      if (!pagesOn()) break;
      return { jsonrpc: '2.0', id, result: { resources: listResources(pages) } };
    case 'resources/templates/list':
      if (!pagesOn()) break;
      return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
    case 'resources/read': {
      if (!pagesOn()) break;
      const uri = typeof message.params === 'object' && message.params !== null ? (message.params as Record<string, unknown>).uri : undefined;
      const resource = typeof uri === 'string' ? readResource(pages, uri) : undefined;
      if (resource === undefined) return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Resource not found' } };
      return { jsonrpc: '2.0', id, result: resource };
    }
    case 'tools/call': {
      const params = message.params;
      if (typeof params !== 'object' || params === null) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
      }
      const record = params as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
      }
      if (!currentTools().some((tool) => tool.name === record.name)) {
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
      break;
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method "${method}"` } };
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
  const requestId = replyId((message as Record<string, unknown>).id);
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
