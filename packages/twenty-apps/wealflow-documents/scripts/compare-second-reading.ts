// What the second reading changes on a document that is already read: the T1 page-kind rows (T2125, BC428
// and the like) extracted from the stored page files, without and with the OCR text of each page.
// It prints each row that moved, and the counts. Run it on the files of one document:
//   node scripts/compare-second-reading.ts <page-words-file> [<page-words-file> ...]
// For example, from the app:
//   node scripts/compare-second-reading.ts $(bash scripts/words-files.sh <document-id>)
import { readFileSync } from 'node:fs';

import { documentWords, parsePageWordsFile, type PageWords } from '../src/extract/document-words.ts';
import { t1PageKindFacts } from '../src/extract/t1-pages.ts';

const files = process.argv.slice(2);
if (files.length === 0) throw new Error('usage: compare-second-reading.ts <page-words-file> ...');
const pages = files.map((file) => parsePageWordsFile(readFileSync(file))).filter((page): page is PageWords => page !== undefined);

const before = documentWords(pages.map(({ text: _text, blocks: _blocks, ...rest }) => rest));
const after = documentWords(pages);
if (before === undefined || after === undefined) throw new Error('two files claim one page');

const a = t1PageKindFacts(before).facts;
const b = t1PageKindFacts(after).facts;
const key = (fact: { fieldName: string }, index: number) => `${fact.fieldName}#${index}`;
const mapOf = (facts: typeof a) => new Map(facts.map((fact, index) => [key(fact, facts.filter((one) => one.fieldName === fact.fieldName).indexOf(fact)), fact]));
const left = mapOf(a);
const right = mapOf(b);

const state = (fact: (typeof a)[number]) => (fact.extractionState === 'blank' ? 'blank' : `${fact.extractedValue === '' ? '(none)' : fact.extractedValue}${fact.holdReason === null ? '' : ' [held]'}`);
let changed = 0;
for (const [id, was] of left) {
  const now = right.get(id);
  if (now === undefined) continue;
  if (state(was) !== state(now) || was.holdReason !== now.holdReason) {
    changed += 1;
    console.log(`p${now.pageNumber} ${now.fieldName.replace(/^t1\./, '')}: ${state(was)}  ->  ${state(now)}`);
  }
}
const count = (facts: typeof a) => ({
  rows: facts.length,
  clean: facts.filter((fact) => fact.extractionState === 'present' && fact.holdReason === null).length,
  held: facts.filter((fact) => fact.extractionState === 'present' && fact.holdReason !== null).length,
  heldNoAmount: facts.filter((fact) => fact.extractionState === 'present' && fact.extractedValue === '').length,
  blank: facts.filter((fact) => fact.extractionState === 'blank').length,
});
console.log(JSON.stringify({ changed, without: count(a), with: count(b) }));
