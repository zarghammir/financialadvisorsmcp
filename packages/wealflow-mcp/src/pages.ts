import type { ServerContext, ToolDefinition } from './tools.ts';
import { PAGE_KEY_TTL_MS, checkPageKey, issuePageKey, secretFor } from './page-key.ts';
import { oneFullStop } from './full-stop.ts';
import { maskDeep, maskSin } from './mask.ts';
import { PAGES } from './ui/pages/index.ts';
import type { PageAnswer, PageDefinition, PageToolSpec, ToolVisibility } from './ui/registry.ts';

// MCP Apps (official MCP extension, spec 2026-01-26): a ui:// resource holds the page, a tool links it
// through _meta.ui.resourceUri, and the chat app shows the page in a sealed frame in the chat.
export const PAGE_MIME_TYPE = 'text/html;profile=mcp-app';
export const UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const PAGE_TEST_FLAG = 'WEALFLOW_MCP_PAGE_TEST';
// The page key: the opening tool hands it to its page in result _meta AND in structuredContent (Claude Desktop
// may pass the page only one of them), and every page-only tool must send it back as the pageToken argument.
// A model call has no key and is refused. The key is signed with this install's secret (src/page-key.ts),
// so any server process of this install can check it: Desktop runs one for the chat and one for the page.
export const PAGE_TOKEN_KEY = 'wealflow/pageToken';
export const PAGE_TOKEN_DATA_KEY = 'wealflowPageToken';
export const PAGE_TOKEN_ARG = 'pageToken';
export const PAGE_TOKEN_TTL_MS = PAGE_KEY_TTL_MS;

const stateDirOf = (context: ServerContext): string | undefined => context?.stateDir ?? context?.config?.stateDir;

export type { ToolVisibility };

export type PageToolDefinition = ToolDefinition & {
  _meta: {
    ui: { resourceUri?: string; visibility?: ToolVisibility[] };
    // Older chat app builds read this flat key; the spec keeps it until GA.
    'ui/resourceUri'?: string;
  };
};

export type PageToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
};

export const isPageTestEnabled = (env: Record<string, string | undefined> = process.env): boolean => env[PAGE_TEST_FLAG] === '1';

export const enabledPages = (env: Record<string, string | undefined> = process.env, pages: readonly PageDefinition[] = PAGES): PageDefinition[] => {
  return pages.filter((page) => page.enabled(env));
};

const toDefinition = (spec: PageToolSpec, meta: PageToolDefinition['_meta']): PageToolDefinition => ({
  name: spec.name,
  description: spec.description,
  inputSchema: spec.inputSchema,
  _meta: meta,
});

const withPageToken = (spec: PageToolSpec): PageToolSpec => ({
  ...spec,
  inputSchema: {
    ...spec.inputSchema,
    properties: { ...spec.inputSchema.properties, [PAGE_TOKEN_ARG]: { type: 'string', description: 'Set by the WealFlow page.' } },
    required: [...(spec.inputSchema.required ?? []), PAGE_TOKEN_ARG],
  },
});

export const pageToolDefinitions = (pages: readonly PageDefinition[]): PageToolDefinition[] => pages.flatMap((page) => [
  toDefinition(page.opener, { ui: { resourceUri: page.uri, visibility: ['model', 'app'] }, 'ui/resourceUri': page.uri }),
  ...page.pageTools.map((tool) => toDefinition(withPageToken(tool), { ui: { visibility: ['app'] } })),
]);

// Every page tool answers in plain text too, for chat apps that show only text.
// Text and data both pass the SIN mask here, so no SIN-shaped value can reach a page.
// #1325: a chat app that shows no pages gets the answer's own words for that (no "on the page").
// #1345: a name ending in a full stop at a sentence's end ("Inc.") is said with one full stop, in the words and in
// the message a page shows, never "Inc..".
export const toPageToolResult = (answer: PageAnswer, showsPages = true): PageToolResult => {
  const text = showsPages ? answer.text : (answer.textWithoutPage ?? answer.text);
  const result: PageToolResult = { content: [{ type: 'text', text: maskSin(oneFullStop(text)) }] };
  if (answer.data !== undefined) {
    const data = answer.data;
    const message = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>).message : undefined;
    result.structuredContent = maskDeep(typeof message === 'string' ? { ...data, message: oneFullStop(message) } : data);
  }
  return result;
};

type FoundTool = { page: PageDefinition; tool: PageToolSpec; pageOnly: boolean };

const findPageTool = (pages: readonly PageDefinition[], name: string): FoundTool | undefined => {
  for (const page of pages) {
    if (page.opener.name === name) return { page, tool: page.opener, pageOnly: false };
    const tool = page.pageTools.find((candidate) => candidate.name === name);
    if (tool !== undefined) return { page, tool, pageOnly: true };
  }
  return undefined;
};

const REFUSED_WITHOUT_PAGE: PageToolResult = {
  isError: true,
  content: [{ type: 'text', text: 'This action works only from its own open WealFlow page. Ask the advisor to open the page and use its button.' }],
};

// #1325: a page left open past its key's 30 minutes. The page renews its key by calling its own opening tool and
// tries once more (ui/frame/messenger.ts); if that cannot happen, the advisor reads what to do.
export const PAGE_KEY_EXPIRED = 'pageKeyExpired';
export const EXPIRED_TEXT = 'This WealFlow page was open for more than 30 minutes. Press Retry, or ask Claude to open it '
  + 'again. Nothing was changed.';
const REFUSED_EXPIRED: PageToolResult = {
  isError: true,
  content: [{ type: 'text', text: EXPIRED_TEXT }],
  structuredContent: { [PAGE_KEY_EXPIRED]: true },
  _meta: { 'wealflow/pageKey': 'expired' },
};

export const isPageTool = (pages: readonly PageDefinition[], name: string): boolean => findPageTool(pages, name) !== undefined;

export const handlePageToolCall = async (
  pages: readonly PageDefinition[],
  name: string,
  args: Record<string, unknown>,
  context: ServerContext,
  now: number = Date.now(),
  showsPages = true,
): Promise<PageToolResult> => {
  const found = findPageTool(pages, name);
  if (found === undefined) throw new Error(`Unknown page tool "${name}"`);
  const secret = secretFor(stateDirOf(context));
  const bound = found.page.keySubject;
  if (found.pageOnly) {
    // #1366: a tool bound to the page's client must name the client the page was opened for; the page's other tools
    // take a key of this page opened for any client. #1372: a call may fit more than one opening (Match: this document,
    // or the list of documents on no client); the key must be for one of them.
    const subjects: Array<string | null | undefined> = bound === undefined ? [undefined] : bound.tools.includes(name) ? [bound.asked(args, name)].flat() : [null];
    const checks = subjects.map((subject) => checkPageKey(secret, args[PAGE_TOKEN_ARG], found.page.uri, now, subject));
    const check = checks.includes('ok') ? 'ok' : checks[0];
    if (check !== 'ok') {
      // One line in the chat app's server log saying which check failed. Never the key itself.
      process.stderr.write(`wealflow-mcp pages: refused "${name}": ${check}\n`);
      if (check === 'wrong client' && bound !== undefined) return { isError: true, content: [{ type: 'text', text: bound.refused }], structuredContent: { message: bound.refused } };
      return structuredClone(check === 'expired' ? REFUSED_EXPIRED : REFUSED_WITHOUT_PAGE);
    }
    const { [PAGE_TOKEN_ARG]: _key, ...rest } = args;
    return toPageToolResult(await found.tool.handler(rest, context));
  }
  // the page renewing its key sends its old one along: never passed on to the opener
  const { [PAGE_TOKEN_ARG]: _oldKey, ...openerArgs } = args;
  const answer = await found.tool.handler(openerArgs, context);
  const result = toPageToolResult(answer, showsPages);
  const key = issuePageKey(secret, found.page.uri, now, { subject: bound === undefined ? undefined : (bound.opened(answer.data) ?? '') });
  result._meta = { [PAGE_TOKEN_KEY]: key };
  const data = result.structuredContent;
  result.structuredContent = { ...(typeof data === 'object' && data !== null && !Array.isArray(data) ? data : {}), [PAGE_TOKEN_DATA_KEY]: key };
  return result;
};

const visibilityOf = (tool: ToolDefinition): ToolVisibility[] | undefined => (tool as Partial<PageToolDefinition>)._meta?.ui?.visibility;

// A tool without "model" in its visibility is for the page only: the chat app keeps it from the model.
export const isAppOnly = (tool: ToolDefinition): boolean => {
  const visibility = visibilityOf(tool);
  return visibility !== undefined && !visibility.includes('model');
};

export const modelVisibleTools = <T extends ToolDefinition>(tools: readonly T[]): T[] => tools.filter((tool) => !isAppOnly(tool));

// Did the chat app say at initialize that it shows pages?
export const clientShowsPages = (initializeParams: unknown): boolean => {
  if (typeof initializeParams !== 'object' || initializeParams === null) return false;
  const capabilities = (initializeParams as Record<string, unknown>).capabilities;
  if (typeof capabilities !== 'object' || capabilities === null) return false;
  const extensions = (capabilities as Record<string, unknown>).extensions;
  if (typeof extensions !== 'object' || extensions === null) return false;
  const ui = (extensions as Record<string, unknown>)[UI_EXTENSION];
  if (typeof ui !== 'object' || ui === null) return false;
  const mimeTypes = (ui as Record<string, unknown>).mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(PAGE_MIME_TYPE);
};

// Pages are off for a chat app that did not say it shows pages: it would hand page-only tools to the model,
// so they are not listed there. The model tools stay and answer in plain text.
// #1369: where pages show, a model tool a page stands in for (reject_value, for Check values) is not listed.
export const replacedTools = (pages: readonly PageDefinition[]): string[] => pages.flatMap((page) => page.replacesTools ?? []);
export const listedTools = <T extends ToolDefinition>(tools: readonly T[], showsPages: boolean, pages: readonly PageDefinition[] = []): T[] => {
  if (!showsPages) return modelVisibleTools(tools);
  const replaced = new Set(replacedTools(pages));
  return tools.filter((tool) => !replaced.has(tool.name));
};

export const listResources = (pages: readonly PageDefinition[]) => pages.map((page) => ({
  uri: page.uri,
  name: page.name,
  description: page.description,
  mimeType: PAGE_MIME_TYPE,
}));

export const readResource = (pages: readonly PageDefinition[], uri: string) => {
  const page = pages.find((candidate) => candidate.uri === uri);
  if (page === undefined) return undefined;
  return {
    contents: [{
      uri: page.uri,
      mimeType: PAGE_MIME_TYPE,
      text: page.html(),
      // Empty csp: the page may reach no outside address. The page draws its own panel, so no host border.
      _meta: { ui: { csp: {}, prefersBorder: false } },
    }],
  };
};
