// #969 evidence probe: every place the reader calls "printed with a number it couldn't read",
// with the rule that said so and the shape of the words after the line number: each digit shown
// as 9, each letter as a, marks as printed, with where the word starts and how wide it is in
// thousandths of the page. Never a value, a word or a name. No network.
// Run: node scripts/probe-unread-places.ts <page-words.json>   (no argument: a made-up return)
import { readFileSync } from 'node:fs';

import { SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { LINE_NOT_READ_HOLD, t1RowFacts, walkT1 } from '../src/extract/t1-rows.ts';

const THOUSANDTHS = 1000;
const shape = (text: string): string => text.replace(/\p{Nd}/gu, '9').replace(/\p{L}/gu, 'a');
const at = (value: number): number => Math.round(value * THOUSANDTHS);

const path = process.argv[2];
const document = documentWords(path === undefined ? SYNTHETIC_T1_PAGES : JSON.parse(readFileSync(path, 'utf8'))) as DocumentWords;
const walked = walkT1(document);
const heldEmpty = t1RowFacts(document).facts.filter((fact) => fact.extractedValue === '' && fact.holdReason?.startsWith(LINE_NOT_READ_HOLD) === true);
console.log('COUNTS | places called unread', walked.unreadAt.length, '| held rows with no value saying so', heldEmpty.length);
const byRule = new Map<string, number>();
for (const codeWord of walked.unreadAt) {
  const found = walked.unreadWhy.get(codeWord);
  const rule = found?.why ?? 'unknown';
  const listed = T1_CODES.has(codeWord.text.replace(/\D/g, '')) ? 'on the list' : 'off the list';
  byRule.set(`${rule}, ${listed}`, (byRule.get(`${rule}, ${listed}`) ?? 0) + 1);
  const words = (found?.own ?? []).map((word) => [shape(word.text), at(word.boxX), at(word.boxWidth)]);
  console.log('PLACE', rule, '|', listed, '| line number at', at(codeWord.boxX), 'wide', at(codeWord.boxWidth), '| words after it', JSON.stringify(words));
}
for (const [rule, count] of [...byRule].sort()) console.log('RULE', rule, count);
