// The wide-citation probe: for each fact held as "pointed at more words", are its line's other
// letter words held by another kept fact? Only L2 runs it on real documents. No network, no write.
// Run: node scripts/probe-wide-citation-cover.ts <export folder> (L2's export5 layout: <family>-<id8>/)
// With no folder it runs on made-up words. Prints field names and counts only, never a word or value.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { WIDE_CITATION_HOLD } from '../src/extract/check-facts.ts';
import { documentWords, type DocumentWords, type PageWords, parsePageWordsFile, withoutHidden } from '../src/extract/document-words.ts';
import { coverTotals, type StoredBoxFact, wideCitationCover, type WideCitationRow } from '../src/extract/wide-citation-cover.ts';

// a failure names only the step and the error's class: a parse error can quote a file's words
const errorClass = (error: unknown): string => (error instanceof Error ? error.constructor.name : typeof error);

type Loaded = { name: string; document: DocumentWords | undefined; unparsed: number; facts: StoredBoxFact[] };

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

// CR-2 P3 on #1196: a folder's name is printed only in the export's own shape, else its place
const EXPORT_NAME = /^[A-Z][A-Z0-9_]*-[0-9a-f]{8}$/;

const loadFolder = (at: string, step: { now: string }): Omit<Loaded, 'name'> => {
  step.now = 'reading meta.json';
  const meta = JSON.parse(readFileSync(join(at, 'meta.json'), 'utf8')) as { pageWords?: { url: string }[] };
  step.now = 'reading the page files';
  let unparsed = 0;
  const pages: PageWords[] = [];
  for (const { url } of meta.pageWords ?? []) {
    let page: PageWords | undefined;
    try {
      page = parsePageWordsFile(new Uint8Array(readFileSync(join(at, basename(url)))));
    } catch {
      page = undefined;
    }
    if (page === undefined) unparsed += 1;
    else pages.push(page);
  }
  step.now = 'reading stored.json';
  const stored: unknown = JSON.parse(readFileSync(join(at, 'stored.json'), 'utf8'));
  if (!Array.isArray(stored)) throw new TypeError('stored.json is not a list');
  return {
    document: documentWords(withoutHidden(pages)),
    unparsed,
    facts: (stored as Record<string, unknown>[]).map((fact) => ({
      fieldName: text(fact.fieldName) ?? '',
      extractedValue: text(fact.extractedValue),
      holdReason: text(fact.holdReason),
      pageNumber: number(fact.pageNumber),
      boxX: number(fact.boxX),
      boxY: number(fact.boxY),
      boxWidth: number(fact.boxWidth),
      boxHeight: number(fact.boxHeight),
    })),
  };
};

// made up: a surname held wide beside a kept given name on its line, and a label word beside it
const madeUp = (): Loaded[] => {
  const word = (value: string, line: string, boxX: number) => ({ text: value, line, boxX, boxY: line === 'a' ? 0.1 : 0.2, boxWidth: 0.08, boxHeight: 0.02, confidence: null });
  const document = documentWords([{ pageNumber: 1, words: [word('Name', 'a', 0.0), word('Ada', 'a', 0.1), word('Lovelace', 'a', 0.2), word('Town', 'b', 0.0), word('Exampleton', 'b', 0.1)] }]);
  const fact = (fieldName: string, holdReason: string | null, boxX: number, boxY: number) => ({ fieldName, extractedValue: 'made up', holdReason, pageNumber: 1, boxX, boxY, boxWidth: 0.08, boxHeight: 0.02 });
  return [{ name: 'MADEUP-00000000', document, unparsed: 0, facts: [fact('lastName', WIDE_CITATION_HOLD, 0.2, 0.1), fact('firstName', null, 0.1, 0.1), fact('city', WIDE_CITATION_HOLD, 0.1, 0.2)] }];
};

const row = (one: WideCitationRow): string =>
  `  ${one.fieldName} p${one.page ?? '?'} ${one.cover} line=${one.lineWords} kept=${one.byKept} held=${one.byHeld} uncovered=${one.uncovered} beside=${one.uncoveredBeside} wide_cover=${one.wideCover}${one.coveringFields.length > 0 ? ` by=${one.coveringFields.join('+')}` : ''}`;

const folder = process.argv[2];
let entries: string[] = [];
try {
  entries = folder === undefined ? [] : readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
} catch (error) {
  console.error(`failed while reading the arguments: ${errorClass(error)}`);
  process.exit(4);
}
const all: WideCitationRow[] = [];
let unreadable = 0;
let unparsedFiles = 0;
let failedFolders = 0;
const loaded = folder === undefined ? madeUp() : entries.map((entry, index) => ({ entry, name: EXPORT_NAME.test(entry) ? entry : `folder#${index + 1}` }));
for (const one of loaded) {
  const step = { now: 'reading a document folder' };
  try {
    const { name, document, unparsed, facts } = 'entry' in one ? { name: one.name, ...loadFolder(join(folder as string, one.entry), step) } : one;
    step.now = 'matching the held facts';
    unparsedFiles += unparsed;
    const held = facts.filter((fact) => fact.holdReason?.includes(WIDE_CITATION_HOLD) === true).length;
    const unparsedNote = unparsed > 0 ? ` words_unparsed=${unparsed}` : '';
    if (document === undefined) {
      unreadable += 1;
      console.log(`${name} words_unreadable held_wide=${held}${unparsedNote}`);
      continue;
    }
    // a held fact on a page whose file didn't parse is counted apart from a box that holds no word
    const rows = wideCitationCover(facts, document).map((one): WideCitationRow =>
      unparsed > 0 && one.cover === 'run_not_found' && !document.words.some((word) => word.pageNumber === one.page) ? { ...one, cover: 'words_unparsed' } : one,
    );
    all.push(...rows);
    if (rows.length > 0 || unparsed > 0) console.log(`${name} held_wide=${rows.length}${unparsedNote}${rows.length > 0 ? `\n${rows.map(row).join('\n')}` : ''}`);
  } catch (error) {
    failedFolders += 1;
    console.log(`${one.name} failed while ${step.now}: ${errorClass(error)}`);
  }
}
const totals = coverTotals(all);
console.log(
  `\ndocuments=${loaded.length} failed=${failedFolders} words_unreadable=${unreadable} words_unparsed=${unparsedFiles} held_wide=${totals.rows} source=${folder === undefined ? 'made-up' : 'folder'}`,
);
console.log(`by cover: ${JSON.stringify(totals.byCover)}`);
console.log(`by field: ${JSON.stringify(totals.byField)}`);
console.log(`full, by covering fields: ${JSON.stringify(totals.fullBy)}`);
