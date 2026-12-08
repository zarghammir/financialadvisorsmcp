// #1158 evidence probe: every row held as "printed with a number the reader couldn't read", sorted
// by where the hold comes from: A the page words found a number no rule reads, B only the page text
// prints digits after the line number, C a line number off the CRA list, D an amount line beside it
// (#1174); and E every row held as read from the page text only. With the page text's print after
// the line number as a shape (each digit 9, each letter a), and for A and E whether the page words
// print a number there no rule reads whose digits equal the page text's one amount. Never a value,
// a word or a name. No network.
// Run from the app: node scripts/probe-unread-sources.ts <page-words.json> ...   (no argument: a made-up return)
import { readFileSync } from 'node:fs';

import { SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { LINE_NOT_READ_HOLD, SECOND_ONLY, T1_ROW_HOLDS, t1RowFacts, walkT1 } from '../src/extract/t1-rows.ts';
import { secondAmounts, secondBesideAmount, secondReading } from '../src/extract/t1-second.ts';

type Page = { pageNumber: number; text?: string };
const shape = (text: string): string => text.replace(/\p{N}/gu, '9').replace(/\p{L}/gu, 'a');
const digitsOf = (text: string): string => text.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
const FIVE = /^\d{5}$/;
const bare = (word: string): string => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

// what each page-text line printing the code prints after it, up to the next listed code, as shapes
const textAfter = (text: string, code: string): string[][] =>
  text.split('\n').flatMap((line) => {
    const words = line.split(/\s+/).filter((word) => word !== '');
    const at = words.findIndex((word) => bare(word) === code);
    if (at < 0) return [];
    const rest = words.slice(at + 1);
    const next = rest.findIndex((word) => FIVE.test(bare(word)) && T1_CODES.has(bare(word)));
    return [(next < 0 ? rest : rest.slice(0, next)).map(shape)];
  });

const files = process.argv.slice(2);
const inputs: Page[][] = files.length === 0 ? [SYNTHETIC_T1_PAGES as Page[]] : files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as Page[]);
const counts = new Map<string, number>();
const count = (key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};
for (const [index, pages] of inputs.entries()) {
  const document = documentWords(pages as never) as DocumentWords | undefined;
  if (document === undefined) {
    console.log(`file ${index + 1}: no page words`);
    continue;
  }
  const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
  const reading = secondReading(second);
  const walked = walkT1(document);
  const facts = t1RowFacts(document, { second }).facts;
  const notRead = facts.filter((fact) => fact.extractedValue === '' && fact.holdReason?.startsWith(LINE_NOT_READ_HOLD) === true);
  const textOnly = facts.filter((fact) => fact.extractedValue !== '' && fact.holdReason?.includes(T1_ROW_HOLDS[SECOND_ONLY]) === true);
  console.log(`file ${index + 1}: rows held as not read ${notRead.length} | rows held as read from the page text only ${textOnly.length}`);
  for (const fact of [...notRead, ...textOnly]) {
    const code = /^t1\.line_(\d{5})/.exec(fact.fieldName)?.[1] ?? '';
    const page = fact.pageNumber ?? 0;
    const listed = T1_CODES.has(code);
    const placeWord = walked.unreadAt.find((word) => word.pageNumber === page && word.text.replace(/\D/g, '') === code);
    const source =
      fact.extractedValue !== '' ? 'E page text only, with a value' : !listed ? 'C off the list' : placeWord !== undefined ? 'A page words' : secondBesideAmount(reading, page).has(code) ? 'D amount beside' : 'B page text only';
    const found = placeWord === undefined ? undefined : walked.unreadWhy.get(placeWord);
    const why = found?.why ?? '-';
    const textAmounts = secondAmounts(reading, page).filter((one) => one.code === code);
    const ownDigits = digitsOf((found?.own ?? []).map((word) => word.text).join(''));
    const agree = placeWord === undefined ? '-' : textAmounts.length === 1 && ownDigits !== '' && digitsOf(textAmounts[0].amount) === ownDigits ? 'yes' : 'no';
    const printed = textAfter(second.find((one) => one.pageNumber === page)?.text ?? '', code);
    count(`${source} | ${why} | text amount ${listed ? (textAmounts.length > 0 ? 'yes' : 'no') : '-'} | digits agree ${agree}`);
    console.log('ROW', source, '|', why, '| page words after it', JSON.stringify((found?.own ?? []).map((word) => shape(word.text))), '| page text after it', JSON.stringify(printed), '| text amounts', textAmounts.length, '| digits agree', agree);
  }
}
console.log('COUNTS (source | page-words rule | page text prints an amount with cents | digits agree: rows)');
for (const [key, total] of [...counts].sort()) console.log(String(total).padStart(5), key);
