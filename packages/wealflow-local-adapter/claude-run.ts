// The pure parts of a `claude -p` run, kept apart from claude-adapter.ts so a test can read them
// without starting the server.

// Counted from when a run starts, not while it waits for a slot. Kept under the app's own wait for a
// Claude page (CLAUDE_OCR_REQUEST_TIMEOUT_MS in wealflow-documents src/ocr/read-page-text.ts).
export const RUN_TIMEOUT_MS = 170_000;

// Anything that could bill a key instead of the user's Claude login, or send the page anywhere but Anthropic.
export const REMOVED_VARIABLES: readonly string[] = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
];

// Compared without case: http_proxy and the like go too. Any other endpoint (ANTHROPIC_*_BASE_URL) and
// all of Foundry's settings go as well; other ANTHROPIC_ variables, such as the model, stay.
const REMOVED = new Set(REMOVED_VARIABLES.map((name) => name.toUpperCase()));
const REMOVED_SHAPES = [/^ANTHROPIC_FOUNDRY_/, /^ANTHROPIC_.*_BASE_URL$/];

const removed = (name: string): boolean => {
  const upper = name.toUpperCase();
  return REMOVED.has(upper) || REMOVED_SHAPES.some((shape) => shape.test(upper));
};

export const claudeRunEnvironment = (parent: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined || removed(name)) continue;
    environment[name] = value;
  }
  return environment;
};
