// #1158 replay: each T1 page-words file read by two trees' rules (before, after) with the page text as
// the second reading, as a run stores them: line rows, held rows and blank lines. Every line whose
// outcome moves between value, held and blank, by line code. States, codes and counts only.
// Run from the app: node scripts/probe-t1-row-number-replay.ts <before tree's src dir> <page-words.json> ...
// (the after tree is this one)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Fact = { fieldName: string; extractedValue: string; pageNumber?: number | null; holdReason: string | null };
type Page = { pageNumber: number; text?: string };
type Reader = (pages: readonly Page[]) => Fact[];

const reader = async (src: string): Promise<Reader> => {
  const { documentWords } = await import(join(src, 'extract', 'document-words.ts'));
  const { t1BlankPlaces, t1RowFacts } = await import(join(src, 'extract', 't1-rows.ts'));
  return (pages) => {
    const document = documentWords(pages);
    if (document === undefined) return [];
    const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
    const blanks = (t1BlankPlaces(document, { second }) as Array<{ code: string; pageNumber?: number }>).map((place) => ({ fieldName: `t1.line_${place.code}`, extractedValue: '', pageNumber: place.pageNumber, holdReason: null }));
    return [...(t1RowFacts(document, { second }).facts as Fact[]), ...blanks];
  };
};

type State = 'value' | 'held' | 'blank';
const stateOf = (fact: Fact | undefined): State =>
  fact === undefined || (fact.extractedValue === '' && fact.holdReason === null) ? 'blank' : fact.holdReason === null ? 'value' : 'held';
// a line by its code and page; read twice, its strongest outcome kept
const byLine = (facts: readonly Fact[]): Map<string, Fact> => {
  const lines = new Map<string, Fact>();
  for (const fact of facts) {
    const code = /^t1\.line_(\d{4,5})/.exec(fact.fieldName)?.[1];
    if (code === undefined) continue;
    const key = `${code} page ${fact.pageNumber ?? '?'}${fact.fieldName.split('.').length > 2 ? ' (another page’s copy)' : ''}`;
    const kept = lines.get(key);
    if (kept === undefined || stateOf(kept) === 'blank' || (stateOf(kept) === 'held' && stateOf(fact) === 'value')) lines.set(key, fact);
  }
  return lines;
};

const [beforeSrc, ...files] = process.argv.slice(2);
if (beforeSrc === undefined || files.length === 0) throw new Error('usage: probe-t1-row-number-replay.ts <before src dir> <page-words.json> ...');
const before = await reader(beforeSrc);
const after = await reader(join(import.meta.dirname, '..', 'src'));
const moves = new Map<string, number>();
const byCode = new Map<string, number>();
let lines = 0;
let changedFiles = 0;
for (const [index, file] of files.entries()) {
  const pages = JSON.parse(readFileSync(file, 'utf8')) as Page[];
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
    const code = `${move} | line ${key.split(' ')[0]}`;
    byCode.set(code, (byCode.get(code) ?? 0) + 1);
    changed = true;
  }
  if (changed) changedFiles += 1;
  console.log(`file ${index + 1}: ${changed ? 'changed' : 'unchanged'}`);
}
console.log('COUNTS | files', files.length, '| files changed', changedFiles, '| lines compared', lines, '| lines changed', [...moves.values()].reduce((total, count) => total + count, 0));
for (const move of ['held to blank', 'value to blank', 'value to held', 'blank to value', 'blank to held', 'held to value', 'value to another value']) console.log('MOVE', move, moves.get(move) ?? 0);
console.log('BY LINE CODE (move | code: count)');
for (const [code, count] of [...byCode].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))) console.log(String(count).padStart(5), code);
