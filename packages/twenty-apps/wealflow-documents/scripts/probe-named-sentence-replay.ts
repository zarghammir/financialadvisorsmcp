// #1012 replay: each stored T1 page-words file read by two trees' reader (before, after), and every
// line whose outcome moves between value, held and blank. States and counts only, never a value.
// Run from the app: node scripts/probe-named-sentence-replay.ts <before tree's src dir> <page-words.json> ...
// (the after tree is this one). No argument after the dir: one made-up page with the #1012 shape.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Fact = { fieldName: string; extractedValue: string; pageNumber: number; holdReason: string | null };
type Reader = (pages: unknown) => Fact[];

const reader = async (src: string): Promise<Reader> => {
  const { documentWords } = await import(join(src, 'extract', 'document-words.ts'));
  const { t1RowFacts } = await import(join(src, 'extract', 't1-rows.ts'));
  return (pages) => {
    const document = documentWords(pages);
    return document === undefined ? [] : (t1RowFacts(document).facts as Fact[]);
  };
};

type State = 'value' | 'held' | 'blank';
const stateOf = (fact: Fact | undefined): State =>
  fact === undefined || (fact.extractedValue === '' && fact.holdReason === null) ? 'blank' : fact.holdReason === null ? 'value' : 'held';
const byLine = (facts: readonly Fact[]): Map<string, Fact> => {
  const lines = new Map<string, Fact>();
  for (const fact of facts) {
    const key = `${fact.fieldName} page ${fact.pageNumber}`;
    // a line read twice: counted once, its strongest outcome kept
    const kept = lines.get(key);
    if (kept === undefined || stateOf(kept) === 'blank' || (stateOf(kept) === 'held' && stateOf(fact) === 'value')) lines.set(key, fact);
  }
  return lines;
};

const madeUp = (): unknown => {
  const words: Array<Record<string, unknown>> = [];
  const put = (line: number, x: number, text: string) => {
    for (const word of text.split(' ')) {
      words.push({ text: word, line: `p22-l${line}`, boxX: x, boxY: 0.03 * line, boxWidth: 0.006 * [...word].length, boxHeight: 0.012, confidence: null });
      x += 0.006 * [...word].length + 0.009;
    }
  };
  put(1, 0.05, 'Schedule 3 Capital Gains (or Losses)');
  put(2, 0.05, 'Total of the amounts above');
  put(2, 0.55, '19699');
  put(2, 0.62, '1,250.00');
  put(3, 0.05, 'Add the amounts on line 19699 combined 19700');
  put(3, 0.62, '1,250.00');
  put(4, 0.05, 'Capital gains reserve');
  put(4, 0.55, '19700');
  return [{ pageNumber: 22, words, text: '', blocks: [], flags: [] }];
};

const [beforeSrc, ...files] = process.argv.slice(2);
if (beforeSrc === undefined) throw new Error('usage: probe-named-sentence-replay.ts <before src dir> [page-words.json ...]');
const before = await reader(beforeSrc);
const after = await reader(join(import.meta.dirname, '..', 'src'));
const inputs = files.length === 0 ? [['made-up', madeUp()] as const] : files.map((file, index) => [`file ${index + 1}`, JSON.parse(readFileSync(file, 'utf8'))] as const);

const moves = new Map<string, number>();
let changedFiles = 0;
let lines = 0;
for (const [name, pages] of inputs) {
  const was = byLine(before(pages));
  const now = byLine(after(pages));
  let changed = false;
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    lines += 1;
    const from = stateOf(was.get(key));
    const to = stateOf(now.get(key));
    const sameValue = from !== 'value' || to !== 'value' || was.get(key)?.extractedValue === now.get(key)?.extractedValue;
    if (from === to && sameValue) continue;
    const move = from === to ? 'value to another value' : `${from} to ${to}`;
    moves.set(move, (moves.get(move) ?? 0) + 1);
    changed = true;
    console.log('CHANGE', name, '|', key, '|', move);
  }
  if (changed) changedFiles += 1;
}
console.log('COUNTS | files', inputs.length, '| files changed', changedFiles, '| lines compared', lines, '| lines changed', [...moves.values()].reduce((total, count) => total + count, 0));
for (const move of ['held to blank', 'value to blank', 'value to held', 'blank to value', 'blank to held', 'held to value', 'value to another value'])
  console.log('MOVE', move, moves.get(move) ?? 0);
