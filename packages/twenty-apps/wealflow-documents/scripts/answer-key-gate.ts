// #845: the team’s merge check for a PR. A PR that changes the reading needs L2's answer key score at its
// exact head, and a lost key value blocks the merge. Reads only gh and the score file.
// Run: node scripts/answer-key-gate.ts <PR number> [--score <file>]. Exit 0 pass or not needed, 1 block, 3 no key.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { BLIND_SPOTS, gateVerdict } from '../src/answer-key/report.ts';

const REPOSITORY = process.env.WF_REPOSITORY ?? '';
if (REPOSITORY === '') throw new Error('Set WF_REPOSITORY to owner/name, for example your-org/your-repo');

const { values: options, positionals } = parseArgs({ options: { score: { type: 'string' } }, allowPositionals: true });
const pullRequest = positionals[0];
if (pullRequest === undefined || !/^[0-9]+$/.test(pullRequest)) {
  console.error('give the PR number');
  process.exit(2);
}

const gh = (...args: string[]): string => {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    console.error(`answer key gate: block\n  gh failed (${error instanceof Error ? error.constructor.name : typeof error}): no verdict without the PR's head and files`);
    process.exit(1);
  }
};
const [head, baseBranch] = gh('pr', 'view', pullRequest, '-R', REPOSITORY, '--json', 'headRefOid,baseRefName', '--jq', '.headRefOid + " " + .baseRefName').trim().split(' ');
// "lost" is measured against the base the score replayed, so it must be this PR's own merge base
const mergeBase = gh('api', `repos/${REPOSITORY}/compare/${baseBranch}...${head}`, '--jq', '.merge_base_commit.sha').trim();
// the files API pages past gh pr view's first hundred
const changedFiles = gh('api', '--paginate', `repos/${REPOSITORY}/pulls/${pullRequest}/files`, '--jq', '.[].filename').split('\n').filter((line) => line !== '');
const scoreFile = options.score ?? join(homedir(), '.wealflow-ci', 'answer-key', `${head.slice(0, 12)}.txt`);
const verdict = gateVerdict({ changedFiles, head, mergeBase, score: existsSync(scoreFile) ? readFileSync(scoreFile, 'utf8') : undefined });

console.log(`answer key gate: ${verdict.verdict}`);
console.log(`  ${verdict.reason}`);
console.log(`  score file: ${scoreFile}`);
for (const line of BLIND_SPOTS) console.log(line);
// no key is its own exit: whether it may merge is the team’s call, never a silent pass
process.exit(verdict.verdict === 'block' ? 1 : verdict.verdict === 'noKey' ? 3 : 0);
