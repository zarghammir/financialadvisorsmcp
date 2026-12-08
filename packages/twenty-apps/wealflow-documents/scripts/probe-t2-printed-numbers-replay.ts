// #1022 and #1023 replay: each stored T2 page-words file read by two trees' reader (before, after),
// and every line whose outcome moves between value, held and blank. Keyed on schedule, line code,
// page and year column only (a field name carries label words, #1026); states, hold kinds and counts
// only, never a value. #1047: a line stored blank (extractionState 'blank') counts as blank, and a
// column with no year ('unplaced') is keyed as the return's own, so a year taken away is no new line.
// Run from the app: node scripts/probe-t2-printed-numbers-replay.ts <before tree's src dir> <page-words.json> ...
// (the after tree is this one). No argument after the dir: one made-up page with the #1022 shapes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Fact = { fieldName: string; extractedValue: string; extractionState?: string; pageNumber: number; holdReason: string | null; column?: { kind: string; year?: number } };
type Read = { facts: Fact[]; checklistRows: number; emptyBoxes?: number };
type Reader = (pages: unknown) => Read;

const reader = async (src: string): Promise<{ read: Reader; holds: Record<string, string> }> => {
  const { documentWords } = await import(join(src, 'extract', 'document-words.ts'));
  const { t2RowFacts, ROW_HOLDS } = await import(join(src, 'extract', 't2-rows.ts'));
  return {
    read: (pages) => {
      const document = documentWords(pages);
      return document === undefined ? { facts: [], checklistRows: 0 } : (t2RowFacts(document) as Read);
    },
    holds: ROW_HOLDS,
  };
};

// "t2_schedule_50.t2_line_440_…", ".schedule_1_line_…", ".line_999_…" (no form), "…_reference"
const FIELD = /^t2_schedule_50\.(?:(t2)_|schedule_([0-9a-z]+)_)?line_(\d+)/;
const keyOf = (fact: Fact): string => {
  const found = FIELD.exec(fact.fieldName);
  const schedule = found === null ? 'unknown' : found[1] !== undefined ? 'T2' : (found[2] ?? 'no form');
  const column = fact.column === undefined || fact.column.kind === 'unplaced' ? 'own' : fact.column.kind === 'printed' ? `printed ${fact.column.year}` : fact.column.kind;
  return `${schedule} line ${found?.[3] ?? '?'}${fact.fieldName.endsWith('_reference') ? ' checklist entry' : ''} page ${fact.pageNumber} column ${column}`;
};

type State = 'value' | 'held' | 'blank';
const stateOf = (fact: Fact | undefined): State =>
  fact === undefined || fact.extractionState === 'blank' || (fact.extractedValue === '' && fact.holdReason === null) ? 'blank' : fact.holdReason === null ? 'value' : 'held';
// a line printed twice on one page keeps each copy, in reading order, so the copies never share a key
const byLine = (facts: readonly Fact[]): Map<string, Fact> => {
  const lines = new Map<string, Fact>();
  const seen = new Map<string, number>();
  for (const fact of facts) {
    const line = keyOf(fact);
    const copy = (seen.get(line) ?? 0) + 1;
    seen.set(line, copy);
    lines.set(copy === 1 ? line : `${line} copy ${copy}`, fact);
  }
  return lines;
};
// the ticket's measure: a clean value a line code could be, whole dollars of three or four digits
const codeShaped = (facts: readonly Fact[]): number => facts.filter((fact) => fact.holdReason === null && /^\d{3,4}\.00$/.test(fact.extractedValue)).length;

const madeUp = (): unknown => {
  const words: Array<Record<string, unknown>> = [];
  const put = (line: number, text: string) => {
    let x = 0.05;
    for (const word of text.split(' ')) {
      words.push({ text: word, line: `p1-l${line}`, boxX: x, boxY: 0.03 * line, boxWidth: 0.006 * [...word].length, boxHeight: 0.012, confidence: null });
      x += 0.006 * [...word].length + 0.03;
    }
  };
  put(1, 'T2 Corporation Income Tax Return');
  put(2, 'Income paid 500 Total 0003');
  put(3, 'Aggregate investment income 440 × 30 2/3 %');
  put(4, 'Did the corporation pay taxable dividends 265 55');
  put(5, 'Net income 300 52000');
  put(6, 'T2 E (24)');
  const first = words.splice(0);
  // #1047: a table's column codes off Schedule 8's list
  put(1, 'Schedule 8');
  put(2, 'Class 200 Cost 201 Proceeds 203 Balance 205');
  put(3, 'Capital cost allowance 125 4000');
  put(4, 'T2 SCH 8 E (24)');
  return [
    { pageNumber: 1, words: first, text: '', blocks: [], flags: [] },
    { pageNumber: 2, words: words.map((word) => ({ ...word, line: String(word.line).replace('p1-', 'p2-') })), text: '', blocks: [], flags: [] },
  ];
};

const [beforeSrc, ...files] = process.argv.slice(2);
if (beforeSrc === undefined) throw new Error('usage: probe-t2-printed-numbers-replay.ts <before src dir> [page-words.json ...]');
const before = await reader(beforeSrc);
const after = await reader(join(import.meta.dirname, '..', 'src'));
const kindOf = (fact: Fact | undefined): string => {
  const reason = fact?.holdReason ?? null;
  if (reason === null || fact?.extractionState === 'blank') return '-';
  return Object.entries(after.holds).filter(([, sentence]) => reason.includes(sentence)).map(([flag]) => flag).join('+') || 'other';
};
const inputs = files.length === 0 ? [['made-up', madeUp()] as const] : files.map((file, index) => [`file ${index + 1}`, JSON.parse(readFileSync(file, 'utf8'))] as const);

const moves = new Map<string, number>();
const kinds = new Map<string, number>();
let [lines, shapedBefore, shapedAfter, checklist, emptyBoxes] = [0, 0, 0, 0, 0];
for (const [name, pages] of inputs) {
  const [was, now] = [before.read(pages), after.read(pages)];
  shapedBefore += codeShaped(was.facts);
  shapedAfter += codeShaped(now.facts);
  checklist += now.checklistRows;
  emptyBoxes += now.emptyBoxes ?? 0;
  const [wasLines, nowLines] = [byLine(was.facts), byLine(now.facts)];
  for (const key of new Set([...wasLines.keys(), ...nowLines.keys()])) {
    lines += 1;
    const from = stateOf(wasLines.get(key));
    const to = stateOf(nowLines.get(key));
    const sameValue = from !== 'value' || to !== 'value' || wasLines.get(key)?.extractedValue === nowLines.get(key)?.extractedValue;
    if (from === to && sameValue && kindOf(wasLines.get(key)) === kindOf(nowLines.get(key))) continue;
    const reference = key.includes(' checklist entry ');
    const move = `${reference ? 'checklist entry ' : ''}${from === to && !sameValue ? 'value to another value' : `${from} to ${to}`}`;
    moves.set(move, (moves.get(move) ?? 0) + 1);
    const kind = kindOf(nowLines.get(key));
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    console.log('CHANGE', name, '|', key, '|', move, '|', kind);
  }
}
console.log('COUNTS | files', inputs.length, '| lines compared', lines, '| lines changed', [...moves.values()].reduce((total, count) => total + count, 0));
console.log('CODE-SHAPED CLEAN VALUES | before', shapedBefore, '| after', shapedAfter);
console.log('CHECKLIST ENTRIES LEFT OUT | after', checklist);
console.log('EMPTY BOXES STORED BLANK | after', emptyBoxes);
for (const [move, count] of [...moves].sort()) console.log('MOVE', move, count);
for (const [kind, count] of [...kinds].sort()) console.log('NEW HOLD KIND', kind, count);
