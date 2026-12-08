// #885 evidence probe: which pile check 1 puts an unread printed amount in, on made-up rows only
// (no document, no network). Every row group prints its counts and whether they add to the total.
// Run from the app: node scripts/probe-check1-piles.ts
import { flowLine, type PlacedLine, placedPage } from '../src/extract/__tests__/synthetic-t2.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { NOA_ROW_BOOK } from '../src/extract/noa-rows.ts';
import { countPrintedAmounts } from '../src/extract/printed-amounts.ts';

type Page = ReadonlyArray<PlacedLine | string>;
const pagesOf = (...pages: Page[]): DocumentWords => {
  const document = documentWords(pages.map((lines, index) => placedPage(index + 1, lines)));
  if (document === undefined) throw new Error('no words');
  return document;
};
const padded = (...lines: Page): Page => ['Protected B when completed', ...lines, 'See the guide'];
const aligned = (label: string, amount: string): PlacedLine => [...flowLine(label), [0.8, amount]];
const SCRATCH = [aligned('Add the lines above', '1,250.00'), aligned('Multiply by the rate', '2,500.00'), aligned('Result', '3,750.00')];
const TOTAL = '4,100.00';
const offLine = (document: DocumentWords, text: string, shift: number): DocumentWords => ({
  ...document,
  words: document.words.map((word) => (word.text === text ? { ...word, line: 'another', boxY: word.boxY + shift * word.boxHeight } : word)),
});
const moved = (document: DocumentWords, id: string, shift: number): DocumentWords => ({
  ...document,
  words: document.words.map((word) => (word.line === id ? { ...word, boxY: word.boxY + shift * word.boxHeight } : word)),
});
const withRow = (row: PlacedLine) => pagesOf(padded(...SCRATCH, row));
const numbered = withRow(aligned('Total income 15000', TOTAL));

type Case = { name: string; document: DocumentWords; family?: 'noa'; returnPagesOnly?: boolean };
const CASES: Case[] = [
  { name: 'one numbered line, nothing read', document: pagesOf(padded('Interest income 12100 1,250.00')) },
  { name: 'three worksheet rows, no line number', document: pagesOf(padded(...SCRATCH)) },
  { name: 'the same + a row with a listed line number', document: numbered },
  { name: 'the same + line number after the amount', document: withRow([...aligned('Refund', TOTAL), [0.93, '48400']]) },
  { name: 'the same + line number glued to its label', document: withRow(aligned('Line15000', TOTAL)) },
  { name: 'the same + five digits no list names', document: withRow(aligned('Item 99999', TOTAL)) },
  { name: 'the same + seven digits (an account)', document: withRow(aligned('Account 1234567', TOTAL)) },
  { name: 'line number at its height, another line id', document: offLine(numbered, '15000', 0.4) },
  { name: 'line number most of a box lower, alone on its line', document: offLine(numbered, '15000', 0.8) },
  { name: 'neighbouring numbered row just touching, with its own amount', document: moved(numbered, 'p1-l5', -1.7) },
  { name: 'neighbouring line number just touching, no amount of its own', document: moved(withRow(flowLine('Total income 15000')), 'p1-l5', -1.7) },
  { name: 'line number between its row and the next', document: offLine(numbered, '15000', 1.25) },
  { name: 'amount alone on the line after its line number', document: pagesOf(padded('Total income 15000', TOTAL)) },
  { name: 'amount alone, two lines after a line number', document: pagesOf(padded('Total income 15000', 'see the guide', TOTAL)) },
  { name: 'T1: worksheet rows off the return’s pages', document: pagesOf([...padded('Identification'), '5006-R E (24)'], padded('Tax return summary', ...SCRATCH)), returnPagesOnly: true },
  { name: 'notice: worksheet rows + a numbered row', document: numbered, family: 'noa' },
];

console.log(['rows (all made up)', 'printed', 'missed on numbered lines', 'scratch math not read', 'off return', 'other groups', 'adds up', 'held note counts'].join(' | '));
let wrong = 0;
for (const { name, document, family, returnPagesOnly } of CASES) {
  const { counts, notes } = countPrintedAmounts(document, [], {
    codes: family === 'noa' ? NOA_ROW_BOOK.codes : T1_CODES,
    ownYear: 2024,
    fieldPrefix: family ?? 't1',
    returnPagesOnly,
  });
  const other = counts.read + counts.toCheck + counts.otherYear + counts.formText + Object.values(counts.notValues).reduce((sum, one) => sum + one, 0);
  const addsUp = other + counts.missed + counts.scratch + counts.offReturn === counts.printed;
  // the note counted one pile before #885; it must still count both
  const noteCount = notes.length === 0 ? 'no note' : (/prints? ([0-9]+) amount/.exec(notes[0].holdReason ?? '')?.[1] ?? '?');
  const noteRight = noteCount === (counts.missed + counts.scratch === 0 ? 'no note' : String(counts.missed + counts.scratch));
  if (!addsUp || !noteRight) wrong += 1;
  console.log([name, counts.printed, counts.missed, counts.scratch, counts.offReturn, other, addsUp ? 'yes' : 'NO', `${noteCount}${noteRight ? '' : ' WRONG'}`].join(' | '));
}
console.log(`${CASES.length} row groups; ${wrong} where the groups don’t add to the printed total or the note’s count isn’t both piles`);
process.exitCode = wrong === 0 ? 0 : 1;
