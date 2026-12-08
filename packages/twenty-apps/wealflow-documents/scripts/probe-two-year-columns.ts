// #1182 two-year columns probe: what the T1 line rules give each line on a return, before and after a
// change, counted per file, and the printed shape of each page that holds an amount for its year or
// column. Run it from the app with one pair per T1: the document's stored facts (for its t1.tax_year
// only) and its page words. First on the old code, saving the rules' reading; then on the new code,
// comparing with it:
//   node scripts/probe-two-year-columns.ts --save <reading.json> <facts.json> <page-words.json> [...]
//   node scripts/probe-two-year-columns.ts --compare <reading.json> <facts.json> <page-words.json> [...]
// The saved reading holds the values read: keep it beside the page words. What it prints is counts and
// word classes only: never a value, a word, a label or a digit.
import { readFileSync, writeFileSync } from 'node:fs';

import { type CheckedFact } from '../src/extract/check-facts.ts';
import { type DocumentWord, type DocumentWords, documentWords, type PageWords } from '../src/extract/document-words.ts';
import { visualRows } from '../src/extract/t1-pages.ts';
import { NO_YEAR_COLUMNS, T1_ROW_HOLDS, t1RowFacts, YEARS_UNREAD } from '../src/extract/t1-rows.ts';
import { CONFLICT } from '../src/extract/t2-rows.ts';
import { paneRows } from '../src/review/line-rows.ts';

type Stored = { fieldName: string; extractedValue?: string | null; holdReason?: string | null; partyIndex?: number };
type Kept = { key: string; value: string; held: boolean; year: string };
type Reading = { files: Array<{ facts: Kept[]; listedHeld: number }> };

const [mode, savedPath, ...pairs] = process.argv.slice(2);
if ((mode !== '--save' && mode !== '--compare') || savedPath === undefined || pairs.length === 0 || pairs.length % 2 !== 0)
  throw new Error('usage: probe-two-year-columns.ts --save|--compare <reading.json> <facts.json> <page-words.json> [...]');

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const storedOf = (json: unknown): Stored[] => {
  const list = Array.isArray(json) ? json : typeof json === 'object' && json !== null && Array.isArray((json as { facts?: unknown }).facts) ? (json as { facts: unknown[] }).facts : [];
  return list.filter((one): one is Stored => typeof one === 'object' && one !== null && typeof (one as Stored).fieldName === 'string');
};
// the run's own input: the stored tax year, with its hold, as the model's reading gives it
const taxYearOf = (facts: readonly Stored[]): CheckedFact[] =>
  facts
    .filter((fact) => fact.fieldName === 't1.tax_year' && fact.partyIndex === undefined)
    .map((fact) => ({ fieldName: fact.fieldName, extractedValue: fact.extractedValue ?? '', pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null, holdReason: fact.holdReason ?? null }));

const keyOf = (fact: CheckedFact): string => [fact.fieldName, fact.pageNumber, Math.round(fact.boxX * 1000), Math.round(fact.boxY * 1000)].join('|');
const yearOf = (fact: CheckedFact): string => (fact.column === undefined ? 'document' : fact.column.kind === 'printed' ? `printed ${fact.column.year}` : fact.column.kind);
const HOLDS_FOR_COLUMNS = [T1_ROW_HOLDS[YEARS_UNREAD], T1_ROW_HOLDS[NO_YEAR_COLUMNS], T1_ROW_HOLDS[CONFLICT]].filter((sentence): sentence is string => sentence !== undefined);
const HEADING_WORDS: Array<[string, RegExp]> = [
  ['month-name', /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|janv|févr|mars|avr|mai|juin|juil|août|déc)\.?$/],
  ['year-word', /^(?:year|years|yr|année|an)$/],
  ['this-word', /^(?:current|this|present|courant|courante|actuel|actuelle)$/],
  ['before-word', /^(?:prior|previous|last|preceding|précédent|précédente|antérieur|antérieure)$/],
  ['person-word', /^(?:taxpayer|spouse|partner|client|individual|self|you|your|yours|applicant|dependant|dependent|husband|wife|contribuable|conjoint|conjointe|particulier|vous|votre)$/],
  ['level-word', /^(?:federal|provincial|territorial|fédéral|fédérale|province|quebec|québec|ontario)$/],
  ['balance-word', /^(?:refund|balance|owing|due|payable|remboursement|solde|dû)$/],
  ['return-word', /^(?:return|returns|déclaration|tax|impôt)$/],
  ['change-word', /^(?:change|changes|difference|variance|increase|decrease|écart|variation)$/],
  ['amount-word', /^(?:amount|amounts|montant|montants|total|totals)$/],
  ['line-word', /^(?:line|lines|ligne|lignes|description)$/],
];

const files = [];
for (let at = 0; at < pairs.length; at += 2) {
  const pages = readJson(pairs[at + 1]) as PageWords[];
  const document = documentWords(pages) as DocumentWords;
  const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
  const read = taxYearOf(storedOf(readJson(pairs[at])));
  const facts = t1RowFacts(document, { read, second }).facts;
  const { listed } = paneRows(
    facts.map((fact, index) => ({ id: String(index), fieldName: fact.fieldName, status: 'PENDING', extractedValue: fact.extractedValue, editedValue: null, pageNumber: fact.pageNumber, holdReason: fact.holdReason, valueYear: fact.column?.kind === 'printed' ? fact.column.year : null })),
  );
  const taxYear = /^(?:19|20)\d{2}$/.test(read[0]?.extractedValue ?? '') ? Number(read[0].extractedValue) : null;
  files.push({
    document,
    facts,
    taxYear,
    kept: facts.map((fact) => ({ key: keyOf(fact), value: fact.extractedValue, held: (fact.holdReason ?? '') !== '', year: yearOf(fact) })),
    listedHeld: listed.filter((row) => (row.holdReason ?? '').trim() !== '').length,
  });
}

if (mode === '--save') {
  writeFileSync(savedPath, JSON.stringify({ files: files.map(({ kept, listedHeld }) => ({ facts: kept, listedHeld })) } satisfies Reading));
  console.log(`saved the rules' reading of ${files.length} files. Counts only below.`);
  for (const [index, { kept, listedHeld }] of files.entries()) console.log(`file ${index + 1}: ${kept.length} facts, ${kept.filter((one) => one.held).length} held, ${listedHeld} held rows listed`);
  process.exit(0);
}

const saved = readJson(savedPath) as Reading;
if (saved.files.length !== files.length) throw new Error('the saved reading has another number of files');
const outcome = (one: Kept | undefined): string => (one === undefined ? 'gone' : one.held ? (one.value === '' ? 'held empty' : 'held value') : one.value === '' ? 'empty' : 'value');
console.log(`TWO-YEAR COLUMNS PROBE: ${files.length} files, before (saved) and after (this code). Counts only.`);
for (const [index, { kept, listedHeld, facts, document, taxYear }] of files.entries()) {
  const before = new Map(saved.files[index].facts.map((one) => [one.key, one]));
  const after = new Map(kept.map((one) => [one.key, one]));
  const moves = new Map<string, number>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const [old, now] = [before.get(key), after.get(key)];
    let move = `${outcome(old)} -> ${outcome(now)}`;
    if (old !== undefined && now !== undefined && old.value !== '' && now.value !== '' && old.value !== now.value) move += ' (ANOTHER VALUE)';
    if (old !== undefined && now !== undefined && old.year !== now.year) move += ` | year ${old.year} -> ${now.year}`;
    moves.set(move, (moves.get(move) ?? 0) + 1);
  }
  console.log(`\nfile ${index + 1}: held rows listed ${saved.files[index].listedHeld} -> ${listedHeld}`);
  for (const [move, many] of [...moves].sort((left, right) => right[1] - left[1])) console.log(String(many).padStart(5), move);
  // each page still holding an amount for its year or column: its lines down to its first code row, as classes
  const heldPages = [...new Set(facts.filter((fact) => HOLDS_FOR_COLUMNS.some((sentence) => (fact.holdReason ?? '').includes(sentence))).map((fact) => fact.pageNumber))];
  for (const pageNumber of heldPages.sort((left, right) => left - right)) {
    console.log(`  a page still held for its columns: ${facts.filter((fact) => fact.pageNumber === pageNumber && HOLDS_FOR_COLUMNS.some((sentence) => (fact.holdReason ?? '').includes(sentence))).length} amounts`);
    const rows = visualRows(document.words.filter((word) => word.pageNumber === pageNumber));
    const firstCode = rows.findIndex((row) => row.some((word) => /^\d{5}$/.test(word.text.replace(/^[^\d]+|[^\d]+$/g, ''))));
    for (const row of rows.slice(0, firstCode === -1 ? 12 : firstCode + 2)) console.log(`    ${rowShape(row)}`);
    // the heading: each word of up to eight rows above the first row with an amount, then the first three
    // amount rows' words that carry a digit and are no amount, each as its detailed class
    const firstAmount = rows.findIndex((row) => row.some((word) => /^A/.test(shape(word.text))));
    const heading = rows.slice(Math.max((firstAmount === -1 ? 6 : firstAmount) - 8, 0), firstAmount === -1 ? 6 : firstAmount);
    for (const [at, row] of heading.entries()) console.log(`    heading row ${at + 1}: ${row.map((word) => `${wordClass(word.text, taxYear)}@${span(word)}`).join(' | ')}`);
    for (const row of rows.slice(Math.max(firstAmount, 0), Math.max(firstAmount, 0) + 3)) {
      const digits = row.filter((word) => /\d/.test(word.text) && !/^A/.test(shape(word.text)));
      console.log(`    amount row, its other digit words: ${digits.length === 0 ? '(none)' : digits.map((word) => `${wordClass(word.text, taxYear)}@${span(word)}`).join(' | ')}`);
    }
  }
}

function span(word: DocumentWord): string {
  return `${Math.round(word.boxX * 20) * 5}-${Math.round((word.boxX + word.boxWidth) * 20) * 5}`;
}

// a heading word's detailed class, never its characters: a word of letters by what kind of heading
// word it is; else its shape, each digit as 9 and each letter as a, runs over four as a count, marks
// kept; and whether a year is inside it, and which year that is beside the tax year
function wordClass(text: string, taxYear: number | null): string {
  const raw = text.trim();
  const plain = raw.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}.]+$/gu, '');
  if (/^\p{L}+\.?$/u.test(plain) && !/\d/.test(raw)) return HEADING_WORDS.find(([, words]) => words.test(plain))?.[0] ?? 'other-word';
  const shaped = raw
    .replace(/\p{L}/gu, 'a')
    .replace(/\p{N}/gu, '9')
    .replace(/(.)\1{4,}/g, (run, character: string) => `${character}{${Math.min(run.length, 12)}}`);
  const years = [...raw.matchAll(/(?:^|\D)((?:19|20)\d{2})(?!\d)/g)].map((found) => Number(found[1]));
  const which = years.map((year) => (taxYear === null ? 'a year' : year === taxYear ? 'the tax year' : year === taxYear - 1 ? 'the year before' : 'another year'));
  return `"${shaped}"${which.length === 0 ? '' : ` with ${which.join(' and ')}`}`;
}

// a word's class, never its characters; a year as Y, a year-like word with letters for digits as Ylike
function shape(text: string): string {
  const raw = text.trim();
  if (raw === '') return 'blank';
  const core = raw.replace(/^[($\-–−]+|[)\-–−%.,:;]+$/g, '');
  if (/^(?:19|20)\d{2}$/.test(core)) return 'Y';
  if (/^[0-9OoIl]{4}$/.test(core) && /\d{2}/.test(core) && /[OoIl]/.test(core)) return 'Ylike';
  if (/\p{L}{2}/u.test(raw) && !/\d/.test(raw)) return 'W';
  if (!/\d/.test(raw)) return raw.length === 1 ? 'p' : 'P';
  if (/^\d{5}$/.test(core)) return 'C5';
  if (/^\d{1,3}(?:,\d{3})*\.\d{2}$/.test(core) || /^\d+\.\d{2}$/.test(core)) return 'A.cc';
  if (/^\d{1,3}(?:,\d{3})+$/.test(core)) return 'A';
  if (/^\d+$/.test(core)) return `D${Math.min(core.length, 8)}`;
  return 'other';
}
// letters run together as one W; a number or year shows where it starts and ends, to 5% of the page
function rowShape(row: readonly DocumentWord[]): string {
  const parts: string[] = [];
  for (const word of row) {
    const kind = shape(word.text);
    if (kind === 'W' && parts[parts.length - 1] === 'W') continue;
    parts.push(kind === 'W' || kind === 'p' || kind === 'P' ? kind : `${kind}@${Math.round(word.boxX * 20) * 5}-${Math.round((word.boxX + word.boxWidth) * 20) * 5}`);
  }
  return parts.length === 0 ? '(empty row)' : parts.join(' ');
}
