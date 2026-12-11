import type { ServerContext, ToolInputSchema } from '../tools.ts';

// One page = one ui:// resource + one model tool that opens it + the page-only tools its buttons call.
// Each page lives in its own file under src/ui/pages/ and is listed in src/ui/pages/index.ts.

export type ToolVisibility = 'model' | 'app';

// What a page tool answers: the plain text every chat app shows, and the data the page renders.
// #1325: textWithoutPage is the text for a chat app that shows no pages: no "on the page" words, and what the page
// would have shown said in the text instead. Left out, every chat app gets text.
export type PageAnswer = {
  text: string;
  textWithoutPage?: string;
  data?: Record<string, unknown>;
};

export type PageToolSpec = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  handler: (args: Record<string, unknown>, context: ServerContext) => PageAnswer | Promise<PageAnswer>;
};

export type PageDefinition = {
  uri: `ui://wealflow/${string}`;
  name: string;
  description: string;
  // Whether this page is on for this server start (the test page needs WEALFLOW_MCP_PAGE_TEST=1).
  enabled: (env: Record<string, string | undefined>) => boolean;
  html: () => string;
  // The model tool that opens the page. The model sees it; the page may call it too.
  opener: PageToolSpec;
  // Tools only the page may call ("app" visibility). Every save or approve is one of these.
  pageTools: readonly PageToolSpec[];
  // #1366: a page opened for one client. Its key carries the client the opener answered for (opened, from the
  // opener's data; '' when it opened for none), and each of tools is refused, with refused, when its arguments name
  // another client (asked, told which tool). #1372: asked may give several, when a call fits more than one opening;
  // one must match.
  keySubject?: {
    tools: readonly string[];
    opened: (data: Record<string, unknown> | undefined) => string | undefined;
    asked: (args: Record<string, unknown>, tool: string) => string | readonly string[];
    refused: string;
  };
  // #1369: model tools this page stands in for where the chat app shows pages: not listed there, and a call is refused.
  replacesTools?: readonly string[];
};
