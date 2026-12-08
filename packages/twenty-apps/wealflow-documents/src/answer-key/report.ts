// #845: the score as L2 prints it and the merge gate reads it. Counts, kinds and outcomes only, one
// number a line (strict.py's joined-digit window), never a value, a word of a page or a name.
import type { DocumentScore } from './answer-key.ts';

export type ScoredDocument = {
  family: string;
  baseOutcome: string;
  headOutcome: string;
  storedValues: number;
  reproducedAtBase: number;
  notRebuiltAtBase: number;
  score: DocumentScore;
};

const COUNTS: readonly [keyof DocumentScore, string][] = [
  ['keyFacts', 'key facts'],
  ['edited', '  of them edited'],
  ['matched', 'matched'],
  ['gained', '  gained'],
  ['newlyHeld', '  newly held'],
  ['noLongerHeld', '  no longer held'],
  ['lost', 'lost'],
  ['lostToWrong', '  lost to a wrong value'],
  ['lostToNothing', '  lost, nothing read'],
  ['changed', 'changed'],
  ['stillUnmatched', 'still not matched'],
  ['added', 'new'],
  ['gone', 'gone'],
  ['rejectedReadAtBase', 'rejected values read again at base'],
  ['rejectedReadAtHead', 'rejected values read again at head'],
];

// printed with every score and every gate verdict, so a pass is never read as more than it is
export const BLIND_SPOTS: readonly string[] = [
  'what this score can not see:',
  '  the AI itself: its answer is rebuilt from the stored boxes, so a prompt or model change is not scored',
  '  a key value the base replay already misses can never count as lost: most edited values are such',
  '  where a value was read: pages and boxes are not compared, only values',
  '  a value now held still counts as matched: the newly held count says how many',
  '  facts stored with no value, the parties of a T2, and documents nobody approved',
  '  a change outside wealflow-documents/src/extract: the gate asks for no score',
];

const sum = (documents: readonly ScoredDocument[], key: keyof DocumentScore): number =>
  documents.reduce((total, one) => total + (one.score[key] as number), 0);

export const scoreReport = (base: string, head: string, documents: readonly ScoredDocument[], t1Lines?: string): string => {
  const lines = ['answer key score: counts only', `base ${base}`, `head ${head}`, `documents with a key: ${documents.length}`];
  lines.push(`T1 lines mode: ${t1Lines ?? 'the code default'}`);
  const notReady = (outcome: string) => outcome !== 'ready';
  lines.push(`  not read at base: ${documents.filter((one) => notReady(one.baseOutcome)).length}`);
  lines.push(`  not read at head: ${documents.filter((one) => notReady(one.headOutcome)).length}`);
  // the replay's floor: a base that doesn't give back the stored values replays something else
  lines.push(`stored values: ${documents.reduce((total, one) => total + one.storedValues, 0)}`);
  lines.push(`  given back by the base replay: ${documents.reduce((total, one) => total + one.reproducedAtBase, 0)}`);
  lines.push(`  not rebuilt into the answer: ${documents.reduce((total, one) => total + one.notRebuiltAtBase, 0)}`);
  lines.push(`  documents the base replay gave nothing back: ${documents.filter((one) => one.storedValues > 0 && one.reproducedAtBase === 0).length}`);
  for (const [key, label] of COUNTS) lines.push(`${label}: ${sum(documents, key)}`);
  for (const [index, one] of documents.entries()) {
    lines.push(`document ${index + 1}: ${one.family}`);
    lines.push(`  base ${one.baseOutcome}, head ${one.headOutcome}`);
    lines.push(`  stored values: ${one.storedValues}`);
    lines.push(`  given back at base: ${one.reproducedAtBase}`);
    for (const key of ['keyFacts', 'matched', 'lost', 'changed', 'added'] as const) lines.push(`  ${COUNTS.find(([name]) => name === key)?.[1].trim()}: ${one.score[key]}`);
    for (const kind of one.score.lostKinds) lines.push(`  lost: ${kind}`);
  }
  return `${[...lines, ...BLIND_SPOTS].join('\n')}\n`;
};

export type GateVerdict = { verdict: 'notNeeded' | 'pass' | 'noKey' | 'block'; reason: string };

const READING_CODE = /(^|\/)wealflow-documents\/src\/extract\//;

const countOf = (score: string, label: string): number | undefined => {
  const found = new RegExp(`^${label}: (\\d+)$`, 'm').exec(score)?.[1];
  return found === undefined ? undefined : Number(found);
};
const shaLine = (score: string, side: 'base' | 'head'): string | undefined => new RegExp(`^${side} (\\S+)$`, 'm').exec(score)?.[1];

// any PR touching the reading needs L2's score at its exact head, against its merge base. A lost key
// value blocks; so does a base that read nothing, since "lost" is measured against what the base read
export const gateVerdict = (input: { changedFiles: readonly string[]; head: string; mergeBase: string; score: string | undefined }): GateVerdict => {
  if (!input.changedFiles.some((file) => READING_CODE.test(file))) return { verdict: 'notNeeded', reason: 'no change under wealflow-documents/src/extract' };
  const { score } = input;
  if (score === undefined) return { verdict: 'block', reason: 'no answer key score for this head: ask L2 for one' };
  const [head, base] = [shaLine(score, 'head'), shaLine(score, 'base')];
  if (head === undefined || head.length < 9 || !input.head.startsWith(head)) return { verdict: 'block', reason: 'the score is for another head: ask L2 to score this one' };
  if (base === undefined || base.length < 9 || !input.mergeBase.startsWith(base)) return { verdict: 'block', reason: 'the score was taken against another base, not this PR’s merge base' };
  const documents = countOf(score, 'documents with a key');
  if (documents === undefined) return { verdict: 'block', reason: 'the score has no documents count' };
  if (documents === 0) return { verdict: 'noKey', reason: 'no key: nothing approved yet, so nothing was scored' };
  if (countOf(score, '  not read at base') !== 0) return { verdict: 'block', reason: 'a document was not read at base, so nothing of it could count as lost' };
  if (countOf(score, '  documents the base replay gave nothing back') !== 0) return { verdict: 'block', reason: 'the base replay gave a document nothing back, so nothing of it could count as lost' };
  const lost = countOf(score, 'lost');
  if (lost === undefined) return { verdict: 'block', reason: 'the score has no lost count' };
  if (lost > 0) return { verdict: 'block', reason: `lost ${lost}: a value the owner approved is no longer read` };
  return { verdict: 'pass', reason: 'lost 0' };
};
