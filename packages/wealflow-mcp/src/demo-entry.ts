// #1384: the start file of the Claude Desktop demo bundle (`npm run bundle:demo`), and only of it.
// The bundle always runs on the made-up Chen family. Every WEALFLOW_ setting the chat app or the computer passes in
// is dropped before the server loads (a CRM address, a key, WEALFLOW_MCP_DEMO=0), so real mode cannot be switched on
// from the bundle. Its only state (the page key secret) stays in the bundle's own folder, never the home folder.
import { fileURLToPath } from 'node:url';

for (const name of Object.keys(process.env)) {
  if (name.startsWith('WEALFLOW_')) delete process.env[name];
}
process.env.WEALFLOW_MCP_DEMO = '1';
process.env.WEALFLOW_STATE_DIR = fileURLToPath(new URL('../state/', import.meta.url));

await import('./server.ts');

export {};
