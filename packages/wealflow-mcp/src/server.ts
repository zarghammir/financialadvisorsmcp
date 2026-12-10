// The WealFlow chat server's start file: `node src/server.ts`, as the chat app's settings name it.
// #1325: the server shares a few files with the WealFlow app (packages/twenty-apps/wealflow-documents), whose
// package.json names no module type, so Node printed a "MODULE_TYPELESS_PACKAGE_JSON" warning at every start. That one
// warning is dropped here, before the server loads; every other warning still prints.
const QUIET = 'MODULE_TYPELESS_PACKAGE_JSON';
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void;

const codeOf = (args: readonly unknown[]): unknown => {
  const [warning, second, third] = args;
  if (typeof warning === 'object' && warning !== null && 'code' in warning) return (warning as { code?: unknown }).code;
  if (typeof second === 'object' && second !== null) return (second as { code?: unknown }).code;
  return third;
};

process.emitWarning = ((...args: unknown[]) => {
  if (codeOf(args) === QUIET) return;
  emitWarning(...args);
}) as typeof process.emitWarning;

await import('./serve.ts');

export {};
