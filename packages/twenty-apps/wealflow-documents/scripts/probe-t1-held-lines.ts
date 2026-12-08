// #1158 T1 held lines probe: every fact stored held for checking on a T1, counted by hold kind and by line
// code, per file and in total; for the biggest kinds, the printed shape around each held line, as word
// classes, gaps and columns. Counts only: never a value, a word, a label or a digit.
// Run from the app, one pair per T1: the document's stored facts (a JSON array of fact rows, or
// { facts: [...] }) and its page words:
//   node scripts/probe-t1-held-lines.ts <facts.json> <page-words.json> [<facts.json> <page-words.json> ...]
// Or with the page words only, the rules' own reading in place of the stored facts (no AI, no call):
//   node scripts/probe-t1-held-lines.ts --rules <page-words.json> ...
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BLANK_LINE_SENTENCE } from '../src/extract/check-facts.ts';
import { type DocumentWord, type DocumentWords, documentWords, type PageWords } from '../src/extract/document-words.ts';
import { SCHEMA_PACK } from '../src/extract/schema-pack.ts';
import { PAGE_BLANK_HOLD, PAGE_KINDS, t1PageKindFacts, visualRows } from '../src/extract/t1-pages.ts';
import { LINE_NOT_READ_HOLD, t1BlankPlaces, t1RowFacts } from '../src/extract/t1-rows.ts';

type Fact = {
  fieldName: string;
  extractedValue?: string | null;
  extractionState?: string | null;
  holdReason?: string | null;
  sourceMethod?: string | null;
  pageNumber?: number | null;
  boxX?: number | null;
  boxY?: number | null;
  boxWidth?: number | null;
  boxHeight?: number | null;
};

// the hold sentences the app's modules export, by their constant's name; a sentence no module
// exports is counted as unknown, never printed
const HOLD_MODULES = ['check-facts', 'extract-document', 'schema-pack', 't1-rows', 't1-pages', 't1-rules', 'compare-t1-lines', 't1-sum-check', 'all-form-fields', 'form-fields', 't1-catalog-fields', 't1-comb-fields', 'read-values', 'printed-amounts'];
const sentences = new Map<string, string>();
for (const name of HOLD_MODULES) {
  let exported: Record<string, unknown>;
  try {
    exported = await import(join(import.meta.dirname, '..', 'src', 'extract', `${name}.ts`));
  } catch {
    continue;
  }
  for (const [key, value] of Object.entries(exported)) {
    if (!/HOLD|SENTENCE/.test(key)) continue;
    if (typeof value === 'string' && value.length > 20) sentences.set(value, sentences.get(value) ?? key);
    else if (typeof value === 'object' && value !== null)
      for (const [inner, text] of Object.entries(value)) if (typeof text === 'string' && text.length > 20) sentences.set(text, sentences.get(text) ?? `${key}.${inner}`);
  }
}
const KNOWN = [...sentences].sort((left, right) => right[0].length - left[0].length);
const holdKind = (reason: string): string => {
  let rest = reason;
  const found: string[] = [];
  for (const [text, name] of KNOWN) {
    if (!rest.includes(text)) continue;
    found.push(name);
    rest = rest.replace(text, ' ');
  }
  const left = rest.replace(/\s+/g, ' ').trim();
  // a sentence no module exports is counted only: it may carry a label
  if (left !== '') found.push('unknown');
  return found.sort().join('+');
};

// where a fact sits in the T1: a listed line, a page kind's row, a single field, an inventory field
const PAGE_KIND_ROWS = new Map(PAGE_KINDS.kinds.map((kind) => [kind.kind, new Set(kind.rows.map((row) => row.key))]));
const SINGLES = new Set(SCHEMA_PACK.T1.singleFields.map((field) => field.fieldName));
// a single field prints as field#<its index in singleFields>, a page row as <kind>#<its index in the kind's rows>
const SINGLE_INDEX = new Map(SCHEMA_PACK.T1.singleFields.map((field, index) => [field.fieldName, index]));
type Place = { part: string; name: string; code?: string };
const placeOf = (fieldName: string): Place => {
  const line = /^t1\.line_(\d{4,5})(?:_|$)/.exec(fieldName);
  if (line !== null) return { part: 'line', name: line[1], code: line[1] };
  if (SINGLES.has(fieldName)) return { part: 'single', name: `field#${SINGLE_INDEX.get(fieldName)}` };
  const [, kind, key] = fieldName.split('.');
  const rows = PAGE_KIND_ROWS.get(kind);
  if (rows !== undefined && key !== undefined) {
    const own = [...rows].find((row) => key === row || key.startsWith(`${row}_`));
    const code = own === undefined ? undefined : /_(\d{4,5})$/.exec(own)?.[1];
    return { part: 'page', name: own === undefined ? `${kind}#(key not in settings)` : `${kind}#${[...rows].indexOf(own)}`, ...(code === undefined ? {} : { code }) };
  }
  if (/^t1\.field_/.test(fieldName)) return { part: 'inventory', name: '(not printed)' };
  return { part: 'other', name: '(not printed)' };
};

type Outcome = 'value' | 'held' | 'blank' | 'heldBlank' | 'empty';
// a blank fact's own sentences, a listed line's and a page kind's row's: the app shows either as Blank
// and leaves it out of "to check", as any blank
const BLANK_SENTENCES = new Set([BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD]);
const outcomeOf = (fact: Fact): Outcome => {
  const held = fact.holdReason !== null && fact.holdReason !== undefined && fact.holdReason !== '' && !BLANK_SENTENCES.has(fact.holdReason);
  const blank = fact.extractionState === 'blank' || BLANK_SENTENCES.has(fact.holdReason ?? '');
  if (blank) return held ? 'heldBlank' : 'blank';
  if (held) return 'held';
  return (fact.extractedValue ?? '') === '' ? 'empty' : 'value';
};

// a word's class: its shape, never its characters
const isLetters = (text: string): boolean => /\p{L}{2}/u.test(text) && !/\d/.test(text);
const shape = (text: string, code: string | undefined): string => {
  const raw = text.trim();
  if (raw === '') return 'blank';
  if (isLetters(raw)) return 'W';
  if (!/\d/.test(raw)) return raw.length === 1 ? 'p' : 'P';
  const core = raw.replace(/^[(\-–−$]+|[)\-–−%]+$/g, '');
  const marks = `${/^\(/.test(raw) ? '(' : ''}${/^[-–−]/.test(raw) ? '-' : ''}${/\$/.test(raw) ? '$' : ''}${/[-–−]$/.test(raw) ? '-after' : ''}${/\)$/.test(raw) ? ')' : ''}${/%$/.test(raw) ? '%' : ''}`;
  if (code !== undefined && core.replace(/^[.…·:;+=•*]+|[.…·:;+=•*]+$/g, '') === code) return 'CODE';
  if (/^\d{5}$/.test(core)) return `C5${marks}`;
  if (/^(?:19|20)\d{2}$/.test(core)) return `Y${marks}`;
  if (/^\d{1,3}(?:,\d{3})+\.\d{2}$/.test(core)) return `G.cc${marks}`;
  if (/^\d+\.\d{2}$/.test(core)) return `D${Math.min(core.length - 3, 7)}.cc${marks}`;
  if (/^\d{1,3}(?:,\d{3})+$/.test(core)) return `G${marks}`;
  if (/^\d{1,3}(?:[ .]\d{3})+,\d{2}$/.test(core)) return `Gfr,cc${marks}`;
  if (/^\d+,\d{2}$/.test(core)) return `D,cc${marks}`;
  if (/^\d+$/.test(core)) return `D${Math.min(core.length, 8)}${marks}`;
  if (/\p{L}/u.test(core)) return `mixed${marks}`;
  return `other${marks}`;
};
const AMOUNT = /^(?:G\.cc|D\d\.cc|G|Gfr,cc|D,cc|D[1-8])/;
const characterWidth = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
const gap = (previous: DocumentWord, word: DocumentWord): string => {
  const space = (word.boxX - (previous.boxX + previous.boxWidth)) / characterWidth(previous);
  return space < 1.5 ? ' ' : space < 4 ? ' ~ ' : space < 10 ? ' ~~ ' : ' ~~~ ';
};
// letters run together as one W; a number shows the column its right edge ends in, to 5% of the page
const rowShape = (row: readonly DocumentWord[], code: string | undefined): string => {
  const parts: string[] = [];
  for (const [index, word] of row.entries()) {
    const kind = shape(word.text, code);
    if (kind === 'W' && parts.length > 0 && parts[parts.length - 1].endsWith('W') && gap(row[index - 1], word) === ' ') continue;
    const column = /\d/.test(word.text) && kind !== 'CODE' ? `@${Math.round((word.boxX + word.boxWidth) * 20) * 5}` : '';
    parts.push(`${index === 0 ? '' : gap(row[index - 1], word)}${kind}${column}`);
  }
  return parts.length === 0 ? '(empty row)' : parts.join('');
};
const codeAt = (row: readonly DocumentWord[], code: string | undefined): number =>
  code === undefined ? -1 : row.reduce((last, word, index) => (shape(word.text, code) === 'CODE' ? index : last), -1);

// the held fact's printed surroundings: its row (or rows), what its box holds, the amounts right of
// its code, and the rows just above and below
// the page's visual rows, the ones the fact's box runs through, and the words inside the box; or
// why there are none
const boxedRows = (document: DocumentWords, fact: Fact): { rows: DocumentWord[][]; through: number[]; inBox: DocumentWord[] } | string => {
  const top = fact.boxY ?? 0;
  const height = fact.boxHeight ?? 0;
  if (fact.pageNumber === null || fact.pageNumber === undefined) return 'no page';
  if (height === 0 || (fact.boxWidth ?? 0) >= 0.99) return 'no box (whole page or none)';
  const rows = visualRows(document.words.filter((word) => word.pageNumber === fact.pageNumber));
  const through = rows.flatMap((row, index) => (row.some((word) => word.boxY + word.boxHeight / 2 >= top && word.boxY + word.boxHeight / 2 <= top + height) ? [index] : []));
  if (through.length === 0) return 'box over no printed row';
  const left = fact.boxX ?? 0;
  const right = left + (fact.boxWidth ?? 0);
  const inBox = through.flatMap((index) => rows[index]).filter((word) => {
    const x = word.boxX + word.boxWidth / 2;
    return x >= left && x <= right;
  });
  return { rows, through, inBox };
};
const surroundings = (document: DocumentWords, fact: Fact, place: Place): string[] => {
  const boxed = boxedRows(document, fact);
  if (typeof boxed === 'string') return [boxed];
  const { rows, through, inBox } = boxed;
  const own = rows[through[0]];
  const at = codeAt(own, place.code);
  const after = at === -1 ? own : own.slice(at + 1);
  const amounts = after.filter((word) => AMOUNT.test(shape(word.text, place.code))).length;
  const codesOnRow = own.filter((word) => shape(word.text, undefined).startsWith('C5') && shape(word.text, place.code) !== 'CODE').length;
  return [
    `rows through the box ${through.length >= 3 ? '3+' : through.length}`,
    `row: ${rowShape(own, place.code)}`,
    `own code on the row ${place.code === undefined ? 'n/a' : at === -1 ? 'no' : 'yes'} | amounts after it ${amounts >= 3 ? '3+' : amounts} | other 5-digit numbers on the row ${codesOnRow >= 2 ? '2+' : codesOnRow}`,
    `in the box: ${inBox.length === 0 ? '(nothing)' : inBox.map((word) => shape(word.text, place.code)).join(' ')}`,
    `row above: ${through[0] === 0 ? '(none)' : rowShape(rows[through[0] - 1], place.code)}`,
    `row below: ${through[through.length - 1] === rows.length - 1 ? '(none)' : rowShape(rows[through[through.length - 1] + 1], place.code)}`,
  ];
};

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const factsOf = (json: unknown): Fact[] => {
  const list = Array.isArray(json) ? json : typeof json === 'object' && json !== null && Array.isArray((json as { facts?: unknown }).facts) ? (json as { facts: unknown[] }).facts : [];
  return list.filter((one): one is Fact => typeof one === 'object' && one !== null && typeof (one as Fact).fieldName === 'string');
};
// the rules' reading alone, as a run stores it with WEALFLOW_T1_LINES=rules: lines, page kinds, blanks
const rulesFacts = (pages: readonly PageWords[], document: DocumentWords): Fact[] => {
  const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
  const blanks = t1BlankPlaces(document, { second }).map(({ code, holdReason, ...place }) => ({ fieldName: `t1.line_${code}_blank`, extractionState: 'blank', extractedValue: '', holdReason: holdReason ?? BLANK_LINE_SENTENCE, ...place }));
  return [...t1RowFacts(document, { second }).facts, ...t1PageKindFacts(document).facts, ...blanks];
};

const args = process.argv.slice(2);
const rulesMode = args[0] === '--rules';
// each page's text (the second reading), for the "CODE other" detail's yes or no only
const inputs: Array<{ facts: Fact[]; document: DocumentWords; texts: Map<number, string> }> = [];
const textsOf = (pages: readonly PageWords[]) => new Map(pages.map((page) => [page.pageNumber, page.text ?? '']));
if (rulesMode) {
  for (const file of args.slice(1)) {
    const pages = readJson(file) as PageWords[];
    const document = documentWords(pages) as DocumentWords;
    inputs.push({ facts: rulesFacts(pages, document), document, texts: textsOf(pages) });
  }
} else {
  if (args.length === 0 || args.length % 2 !== 0) throw new Error('usage: probe-t1-held-lines.ts <facts.json> <page-words.json> [...] | --rules <page-words.json> ...');
  for (let at = 0; at < args.length; at += 2) {
    const pages = readJson(args[at + 1]) as PageWords[];
    inputs.push({ facts: factsOf(readJson(args[at])), document: documentWords(pages) as DocumentWords, texts: textsOf(pages) });
  }
}

const count = (tally: Map<string, number>, key: string, by = 1) => tally.set(key, (tally.get(key) ?? 0) + by);
const print = (title: string, tally: Map<string, number>, limit = Infinity) => {
  console.log(`\n${title}`);
  const sorted = [...tally].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  for (const [line, many] of sorted.slice(0, limit)) console.log(String(many).padStart(5), line);
  if (sorted.length > limit) console.log(`  … ${sorted.length - limit} more lines, ${sorted.slice(limit).reduce((sum, [, many]) => sum + many, 0)} counted`);
};

const outcomes = new Map<string, number>();
const kinds = new Map<string, number>();
const kindFiles = new Map<string, Set<number>>();
const byCode = new Map<string, number>();
const codeFiles = new Map<string, Set<number>>();
const held: Array<{ file: number; fact: Fact; place: Place; kind: string }> = [];
for (const [index, { facts }] of inputs.entries()) {
  const file = index + 1;
  for (const fact of facts) {
    if (!fact.fieldName.startsWith('t1.')) continue;
    const place = placeOf(fact.fieldName);
    const outcome = outcomeOf(fact);
    count(outcomes, `file ${file} | ${place.part} | ${outcome}`);
    count(outcomes, `ALL | ${place.part} | ${outcome} | source ${fact.sourceMethod ?? '(none)'}`);
    if (outcome !== 'held' && outcome !== 'heldBlank') continue;
    const kind = `${outcome === 'heldBlank' ? 'blank+' : ''}${holdKind(fact.holdReason ?? '')}`;
    held.push({ file, fact, place, kind });
    count(kinds, `file ${file} | ${place.part} | ${kind}`);
    count(kinds, `ALL | ${place.part} | ${kind}`);
    kindFiles.set(kind, (kindFiles.get(kind) ?? new Set()).add(file));
    const at = `${place.part} ${place.name} | ${kind}`;
    count(byCode, at);
    codeFiles.set(at, (codeFiles.get(at) ?? new Set()).add(file));
  }
}

console.log(`T1 HELD LINES PROBE (${rulesMode ? 'the rules’ own reading, no stored facts' : 'stored facts'}): ${inputs.length} files. Counts only.`);
print('OUTCOMES (per file and in total; heldBlank = stored blank with a hold sentence beside it)', outcomes);
print('HELD BY KIND (per file and in total)', kinds);
console.log('\nHELD KINDS IN HOW MANY FILES');
for (const [kind, files] of [...kindFiles].sort((left, right) => right[1].size - left[1].size || left[0].localeCompare(right[0]))) console.log(String(files.size).padStart(5), kind);
console.log('\nHELD BY LINE CODE OR PAGE ROW (count | files | where | kind)');
for (const [at, many] of [...byCode].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))) console.log(String(many).padStart(5), String(codeFiles.get(at)?.size ?? 0).padStart(3), at);

// the biggest kinds' printed shapes, one tally per kind
const totals = new Map<string, number>();
for (const { kind } of held) count(totals, kind);
const biggest = [...totals].sort((left, right) => right[1] - left[1]).slice(0, 6).map(([kind]) => kind);
for (const kind of biggest) {
  const shapes = new Map<string, number>();
  for (const one of held.filter((entry) => entry.kind === kind)) {
    const { document } = inputs[one.file - 1];
    for (const line of surroundings(document, one.fact, one.place)) count(shapes, `${one.place.part} | ${line}`);
  }
  print(`SHAPES for ${kind} (${totals.get(kind)} held; each held line adds one count to each of its lines)`, shapes, 60);
}

// #1158: each line held as not read whose box prints a word of the "other" shape (digits with a mark
// the shapes don't strip): which marks and where, whether its digits carry on the page's row-number
// run, and what the page text prints last on the code's line. Classes and yes or no only: never the
// word, its digits or a code
const MARKS: Array<[string, RegExp]> = [
  ['stop', /[.…]/],
  ['comma', /,/],
  ['colon', /[:;]/],
  ['bar', /[|│¦]/],
  ['slash', /[/\\]/],
  ['dash', /[-–−_]/],
  ['quote', /['"`‘’“”]/],
  ['bracket', /[()[\]{}]/],
  ['star', /\*/],
  ['bullet', /[•●·]/],
  ['sign', /[+=]/],
  ['money', /[$%]/],
];
const marksIn = (text: string): string => {
  const characters = [...text];
  const digitsAt = characters.flatMap((character, at) => (/\d/.test(character) ? [at] : []));
  const found = new Set(
    characters.flatMap((character, at) => {
      if (/\d/.test(character)) return [];
      const mark = MARKS.find(([, shape]) => shape.test(character))?.[0] ?? 'other';
      return [`${mark} ${at < digitsAt[0] ? 'before' : at > digitsAt[digitsAt.length - 1] ? 'after' : 'between'}`];
    }),
  );
  return [...found].sort().join(' + ');
};
const ROW_END = /^[1-9]\d{0,2}$/;
const rowEnd = (row: readonly DocumentWord[]): number | undefined => {
  const text = (row[row.length - 1]?.text ?? '').trim().replace(/^[•●·*]+|[•●·]+$/g, '');
  return ROW_END.test(text) ? Number(text) : undefined;
};
// as `printedPage` measures it: one more than the nearest row above that ends in a number, or one
// less than the nearest below
const carriesRun = (rows: readonly DocumentWord[][], at: number, digits: string): boolean => {
  const ends = (some: readonly DocumentWord[][]) => some.map(rowEnd).filter((end): end is number => end !== undefined);
  const value = Number(digits);
  const above = ends(rows.slice(0, at));
  return above[above.length - 1] === value - 1 || ends(rows.slice(at + 1))[0] === value + 1;
};
const textTokens = (line: string): string[] =>
  line
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((word) => word !== '');
const pageTextEnds = (text: string, code: string, digits: string): string => {
  const tails = text
    .split(/\r?\n/)
    .map(textTokens)
    .filter((tokens) => tokens.includes(code))
    .map((tokens) => tokens[tokens.length - 1]);
  if (tails.length === 0) return 'page text: no line with the code';
  return `page text ends the code's line in three digits ${tails.some((tail) => /^\d{3}$/.test(tail)) ? 'yes' : 'no'} | the same digits ${tails.includes(digits) ? 'yes' : 'no'}`;
};
const details = new Map<string, number>();
let detailed = 0;
for (const { file, fact, place } of held) {
  if (place.part !== 'line' || place.code === undefined || !(fact.holdReason ?? '').includes(LINE_NOT_READ_HOLD)) continue;
  const { document, texts } = inputs[file - 1];
  const boxed = boxedRows(document, fact);
  if (typeof boxed === 'string') continue;
  const word = boxed.inBox.find((one) => shape(one.text, place.code).startsWith('other'));
  if (word === undefined) continue;
  detailed += 1;
  const at = boxed.rows.findIndex((row) => row.includes(word));
  const row = boxed.rows[at];
  const digits = word.text.replace(/\D/g, '');
  const shapes = boxed.inBox.map((one) => shape(one.text, place.code));
  count(
    details,
    [
      `box exactly CODE other ${shapes.join(' ') === 'CODE other' ? 'yes' : 'no'}`,
      `marks ${marksIn(word.text.trim())}`,
      `digits ${digits.length <= 3 ? '1 to 3' : '4+'}`,
      `last word of its row ${row[row.length - 1] === word ? 'yes' : 'no'}`,
      `carries the row-number run ${digits.length <= 3 && carriesRun(boxed.rows, at, digits) ? 'yes' : 'no'}`,
      pageTextEnds(texts.get(fact.pageNumber ?? 0) ?? '', place.code, digits),
    ].join(' | '),
  );
}
print(`"CODE other" DETAIL (${detailed} lines held as not read with an "other" word in the box; one count a line)`, details);
