// #845: pins a scored tree that isn't a git checkout (an export, a copy). Writes <tree>/PINNED-SHA with the
// sha and the fingerprint of the tree's files, so the scorer can tell a changed copy.
// #858: only when the copy's files are exactly the repo's at that sha; otherwise it refuses and writes nothing.
// Run: node scripts/pin-tree.ts <tree> <repo> <sha>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkAgainstCommit, pinnedLine } from '../src/answer-key/tree-sha.ts';

const [tree, repo, sha] = process.argv.slice(2);
if (tree === undefined || repo === undefined || sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) {
  console.error('give the tree, the repo it was copied from, and the full sha');
  process.exit(2);
}
const check = checkAgainstCommit(tree, repo, sha);
if (!check.ok) {
  console.error(`not pinned: ${check.reason}`);
  process.exit(1);
}
writeFileSync(join(tree, 'PINNED-SHA'), pinnedLine(tree, sha));
console.log('pinned');
