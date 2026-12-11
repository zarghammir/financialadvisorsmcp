// #1384: `npm run bundle:demo` writes one Claude Desktop extension file (.mcpb) that runs the chat pages in demo mode.
// Format: an MCP Bundle, a zip with manifest.json at its root (github.com/modelcontextprotocol/mcpb, MANIFEST.md,
// manifest_version 0.3). Server type "node": Claude Desktop brings its own Node and runs the command in mcp_config.
// Made with Node alone, no new dependency: each .ts file the server loads gets its types removed (node:module
// stripTypeScriptTypes) and its imports renamed to .js, so the bundle runs on a Node that does not read TypeScript.
// Only files the start file really loads go in, found by following its imports; anything else is refused.
// One exception: the MIT licence text, as LICENSE at the bundle's root (the code is public under MIT).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, '..');
const ENTRY_SOURCE = join(PACKAGE_ROOT, 'src', 'demo-entry.ts');
export const BUNDLE_NAME = 'wealflow-demo.mcpb';
export const OUT_DIR = join(PACKAGE_ROOT, 'bundle-out');

// Folders a bundled file may come from: this package's code, and the WealFlow app code it shares (code books too).
// Never tests, fixtures, samples, env or key files.
export const ALLOWED_SOURCES = ['wealflow-mcp/src/', 'twenty-apps/wealflow-documents/src/'];
const REFUSED = /(^|\/)(e2e|tests?|__tests__|test-fixtures|fixtures?|samples?)\/|\.test\.|(^|\/)\.env|\.(pem|key|p12|pfx)$|secret/i;

const toBundlePath = (source: string): string => {
  const fromPackages = relative(PACKAGES_ROOT, source).split(sep).join('/');
  return `server/${fromPackages.replace(/\.ts$/, '.js')}`;
};

export const ENTRY_POINT = toBundlePath(ENTRY_SOURCE);

// #1389: Claude Desktop shows the bundle as "Financial Advisor MCP (demo)"; the pages inside stay
// titled WealFlow. The id (name) and the file name stay wealflow-demo, so an installed copy updates in place.
// The bundle's version is set here only; the package.json written into the bundle takes it from here.
export const MANIFEST = {
  manifest_version: '0.3',
  name: 'wealflow-demo',
  display_name: 'Financial Advisor MCP (demo)',
  version: '0.1.3',
  description: 'Try Financial Advisor MCP in Claude on a made-up family, with no account and no real client data.',
  author: { name: 'WealFlow' },
  // "License identifier" in the MCPB manifest spec; its sample says "MIT". The code is public under MIT.
  license: 'MIT',
  server: {
    type: 'node',
    entry_point: ENTRY_POINT,
    mcp_config: { command: 'node', args: [`\${__dirname}/${ENTRY_POINT}`] },
  },
  tools_generated: true,
  compatibility: { platforms: ['darwin', 'win32'], runtimes: { node: '>=22.0.0' } },
};

export type BundleFile = { path: string; data: Buffer; source?: string };

// Import and export specifiers in plain JS: a line starting `import ... from '...'`, `export ... from '...'` or
// `import '...'`, and `import('...')` anywhere. A word "from" in a comment is not one.
const SPECIFIER = /(^[ \t]*(?:import|export)\b[^'"]*?\bfrom\s*|^[ \t]*import\s*|\bimport\(\s*)(['"])([^'"\n]+)\2/gm;

const checkSource = (source: string): void => {
  const fromPackages = relative(PACKAGES_ROOT, source).split(sep).join('/');
  if (!ALLOWED_SOURCES.some((folder) => fromPackages.startsWith(folder)) || REFUSED.test(fromPackages)) {
    throw new Error(`bundle:demo refuses ${fromPackages}: only the server's own code goes in the bundle`);
  }
  if (!statSync(source).isFile()) throw new Error(`bundle:demo: ${fromPackages} is not a file`);
};

// The bundled code: every file the start file loads, each once, types removed.
export const serverFiles = (entry: string = ENTRY_SOURCE): BundleFile[] => {
  const files = new Map<string, BundleFile>();
  const visit = (source: string): void => {
    if (files.has(source)) return;
    checkSource(source);
    const text = readFileSync(source, 'utf8');
    if (source.endsWith('.json')) {
      files.set(source, { path: toBundlePath(source), data: Buffer.from(text), source });
      return;
    }
    const found: string[] = [];
    const code = stripTypeScriptTypes(text, { mode: 'strip' }).replace(SPECIFIER, (whole, head: string, quote: string, specifier: string) => {
      if (specifier.startsWith('node:')) return whole;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw new Error(`bundle:demo: ${source} loads "${specifier}", not a file of its own`);
      found.push(resolve(dirname(source), specifier));
      return `${head}${quote}${specifier.replace(/\.ts$/, '.js')}${quote}`;
    });
    files.set(source, { path: toBundlePath(source), data: Buffer.from(code), source });
    for (const next of found) visit(next);
  };
  visit(entry);
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
};

// The MIT licence text for public packages. In this repo it is tools/open-source/LICENSE; in the public repo the
// export puts that same file at the root. The first of these that exists is used, and it must be the MIT text:
// a licence file that says anything else is refused, never skipped (this repo's own root LICENSE is not MIT).
export const LICENCE_SOURCES = [join(PACKAGES_ROOT, '..', 'tools', 'open-source', 'LICENSE'), join(PACKAGES_ROOT, '..', 'LICENSE')];

export const mitLicence = (candidates: readonly string[] = LICENCE_SOURCES): Buffer => {
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) throw new Error('bundle:demo: no MIT licence file found');
  const data = readFileSync(found);
  if (!data.toString('utf8').startsWith('MIT License\n')) throw new Error(`bundle:demo refuses ${found}: it is not the MIT licence`);
  return data;
};

export const bundleFiles = (): BundleFile[] => [
  { path: 'manifest.json', data: Buffer.from(JSON.stringify(MANIFEST, null, 2) + '\n') },
  // The bundled .js files are ES modules.
  { path: 'package.json', data: Buffer.from(JSON.stringify({ name: 'wealflow-demo', version: MANIFEST.version, private: true, license: 'MIT', type: 'module' }, null, 2) + '\n') },
  { path: 'LICENSE', data: mitLicence() },
  ...serverFiles(),
];

// A plain zip (deflate), written with node:zlib. Fixed dates, so the same code makes the same file.
const DOS_DATE = (1 << 5) | 1; // 1980-01-01
const UTF8_NAMES = 0x0800;

export const zipBytes = (files: readonly BundleFile[]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path);
    const packed = deflateRawSync(file.data, { level: 9 });
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made on Unix, so the file mode below is read
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_NAMES, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};

// Reads a zip back (used by the tests to unpack the bundle as the chat app would).
export const unzipBytes = (zip: Buffer): Map<string, Buffer> => {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a zip file');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    const method = zip.readUInt16LE(at + 10);
    const packedSize = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const localAt = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
    const packed = zip.subarray(dataAt, dataAt + packedSize);
    const data = method === 8 ? inflateRawSync(packed) : Buffer.from(packed);
    if (crc32(data) !== zip.readUInt32LE(at + 16)) throw new Error(`zip file ${name} is damaged`);
    out.set(name, data);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
};

export const buildDemoBundle = (outDir: string = OUT_DIR): { path: string; size: number; files: string[] } => {
  const files = bundleFiles();
  const bytes = zipBytes(files);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, BUNDLE_NAME);
  writeFileSync(path, bytes);
  return { path, size: bytes.length, files: files.map((file) => file.path) };
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const built = buildDemoBundle();
  process.stdout.write(`Financial Advisor MCP (demo) bundle: ${built.path}\n${built.files.length} files, ${(built.size / 1024).toFixed(1)} KB (${built.size} bytes)\n`);
}
