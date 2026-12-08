// #845 (CR-1's N-one on #846): the sha a scored tree prints. A tree with changes isn't the sha it names,
// so it prints "-dirty" and its score can never pass the gate.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// what a tree reads with: the app's own source, and the package and compiler settings beside it (#858)
const APP = 'packages/twenty-apps/wealflow-documents';
const SOURCE = `${APP}/src`;
const SETTINGS = [`${APP}/package.json`, `${APP}/tsconfig.json`];

// every fingerprinted file of a tree, by its path in the repo, in one order
export const fingerprintedFiles = (tree: string): string[] => {
  const files: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const at = join(folder, entry.name);
      if (entry.isDirectory()) walk(at);
      else files.push(relative(tree, at));
    }
  };
  if (existsSync(join(tree, SOURCE))) walk(join(tree, SOURCE));
  files.push(...SETTINGS.filter((file) => existsSync(join(tree, file))));
  return files.sort();
};

export const treeFingerprint = (tree: string): string => {
  const hash = createHash('sha256');
  for (const file of fingerprintedFiles(tree)) hash.update(`${file}\0`).update(readFileSync(join(tree, file))).update('\0');
  return hash.digest('hex');
};

export type PinCheck = { ok: true } | { ok: false; reason: string };

// #858 (CR-1's N1 on #857): a copy is pinned only when its fingerprinted files are exactly the repo's at
// that sha, compared by git's own blob ids. Counts only: no path or byte is printed
export const checkAgainstCommit = (tree: string, repo: string, sha: string): PinCheck => {
  let listing: string;
  try {
    listing = execFileSync('git', ['-C', repo, 'ls-tree', '-r', sha, '--', SOURCE, ...SETTINGS], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return { ok: false, reason: 'the repo has no such sha' };
  }
  const atCommit = new Map(
    listing
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [meta, path] = line.split('\t');
        return [path, meta.split(' ')[2]] as const;
      }),
  );
  if (atCommit.size === 0) return { ok: false, reason: 'the sha has none of the fingerprinted files' };
  const files = fingerprintedFiles(tree);
  const blobOf = (file: string): string => {
    const bytes = readFileSync(join(tree, file));
    return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  };
  const extra = files.filter((file) => !atCommit.has(file)).length;
  const missing = [...atCommit.keys()].filter((file) => !files.includes(file)).length;
  const differ = files.filter((file) => atCommit.has(file) && atCommit.get(file) !== blobOf(file)).length;
  if (extra + missing + differ === 0) return { ok: true };
  return { ok: false, reason: `the copy is not that sha: ${differ} differ, ${extra} extra, ${missing} missing` };
};

// the PINNED-SHA file's one line for a tree that isn't a git checkout: its sha and its files' fingerprint
export const pinnedLine = (tree: string, sha: string): string => `${sha} ${treeFingerprint(tree)}\n`;

export const treeSha = (tree: string): string => {
  const git = (...args: string[]) => execFileSync('git', ['-C', tree, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    return `${git('rev-parse', 'HEAD').trim().slice(0, 12)}${git('status', '--porcelain').trim() === '' ? '' : '-dirty'}`;
  } catch {
    const pinned = join(tree, 'PINNED-SHA');
    if (!existsSync(pinned)) return 'unknown';
    // git can't see changes here, so the files must still be the ones pinned; a sha alone is never trusted
    const [sha = '', fingerprint] = readFileSync(pinned, 'utf8').trim().split(/\s+/);
    return `${sha.slice(0, 12)}${fingerprint === treeFingerprint(tree) ? '' : '-dirty'}`;
  }
};
