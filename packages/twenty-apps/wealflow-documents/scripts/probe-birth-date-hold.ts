// #888 evidence probe: what the T1 birth date ends as on made-up rows, each of the three ways it can
// arrive (the reader cites the boxes; the reader answers nothing and the page stands in; the reader's
// answer is dropped and the page stands in), and whether any other fact of the return moved.
// Made-up pages only; no document, no network. Run: node scripts/probe-birth-date-hold.ts
import { checkFacts } from '../src/extract/check-facts.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { SCHEMA_PACK } from '../src/extract/schema-pack.ts';
import { DATE_RUNS_ON_HOLD } from '../src/extract/t1-rules.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';

const UNDATED = SYNTHETIC_T1_PAGES.map((page) => ({ ...page, words: page.words.map((word) => (word.text === '1980-05-17' ? { ...word, text: 'English' } : word)) }));
// page 2 gains "Identification", then the label and the row on one line, then any rows under it
const pageWith = (row: string[], under: string[][] = []): DocumentWords =>
  documentWords(
    UNDATED.map((page) =>
      page.pageNumber !== 2
        ? page
        : {
            ...page,
            words: [
              ...page.words,
              ...[['Identification'], ['Date', 'of', 'birth', ...row], ...under].flatMap((words, rowIndex) =>
                words.map((text, wordIndex) => ({ ...page.words[0], text, line: `added-${rowIndex}`, boxX: 0.05 + wordIndex * 0.04, boxY: 0.6 + rowIndex * 0.05 })),
              ),
            ],
          },
    ),
  ) as DocumentWords;

const T1 = SCHEMA_PACK.T1;
const first = pageWith([]).words.length;
const ids = (count: number) => Array.from({ length: count }, (_, index) => `w${first + index}`);
const none = { raw_text: '', word_ids: [], confidence: 0 };
type Way = 'cited' | 'page' | 'dropped';
const check = (way: Way, row: string[], boxes: number, under: string[][]) =>
  checkFacts(
    {
      ...SYNTHETIC_T1_ANSWER,
      date_of_birth: way === 'page' ? none : { raw_text: way === 'cited' ? row.slice(0, boxes).join(' ') : '1999-01-01', word_ids: ids(boxes), confidence: 1 },
    },
    T1,
    pageWith(row, under),
  );
const others = (checked: ReturnType<typeof checkFacts>) =>
  JSON.stringify(checked.facts.filter((fact) => fact.fieldName !== 't1.date_of_birth').map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]));

const D11 = ['1', '9', '8', '0', '0', '5', '1', '1'];
const D17 = ['1', '9', '8', '0', '0', '5', '1', '7'];
// [what the row shows, the row, how many of its words are boxes, rows under it, must it be held]
const ROWS: [string, string[], number, string[][], boolean][] = [
  ['bad: misread status word right after', [...D11, 'Mamed'], 8, [], true],
  ['bad: another misread status word', [...D11, 'Wldowed'], 8, [], true],
  ['bad: stray letters, then the status word', [...D11, 'x', 'l', 'I', 'Married'], 8, [], true],
  ['bad: a letter far along the row', [...D11, '|', '2', '✓', '3', 'Widowed'], 8, [], true],
  ['bad: boxes grouped but for the last', ['1980', '05', '1', '1', 'Mamed'], 4, [], true],
  ['bad: a bar glued to the last box', [...D11.slice(0, 7), '1|', 'Mamed'], 8, [], true],
  ['good date in the shape (accepted cost)', [...D17, 'Married'], 8, [], true],
  ['good date in the shape: "Day" after', [...D17, 'Day'], 8, [], true],
  ['good: nothing after the boxes', D17, 8, [], false],
  ['good: only marks and numbers after', [...D17, '|', '✓', '2'], 8, [], false],
  ['good: last box has two digits', ['1', '9', '8', '0', '0', '5', '17', 'Married'], 7, [], false],
  ['good: three boxes', ['1980', '05', '17', 'Married'], 3, [], false],
  ['good: the word is on the next row', D17, 8, [['Married', 'Single']], false],
];

const baseline = others(check('cited', D17, 8, []));
let wrong = 0;
console.log('row | arrived | value | state | other facts');
for (const [name, row, boxes, under, mustHold] of ROWS) {
  for (const way of ['cited', 'page', 'dropped'] as const) {
    const checked = check(way, row, boxes, under);
    const fact = checked.facts.find((one) => one.fieldName === 't1.date_of_birth');
    const runsOn = fact?.holdReason?.includes(DATE_RUNS_ON_HOLD) ?? false;
    const state = fact === undefined ? 'no date' : fact.holdReason === null ? 'kept clean' : runsOn ? 'held: runs into the next word' : 'held: another reason';
    const same = others(checked) === baseline;
    // right: held for this reason exactly when the row is in the shape, and no other fact moved
    const right = fact !== undefined && runsOn === mustHold && (mustHold || way === 'dropped' || fact.holdReason === null) && same;
    if (!right) wrong += 1;
    console.log(`${name} | ${way} | ${fact?.extractedValue ?? '-'} | ${state} | ${same ? 'same' : 'MOVED'}${right ? '' : '  <-- NOT AS EXPECTED'}`);
  }
}
console.log(`rows: ${ROWS.length} x 3 ways = ${ROWS.length * 3} cases; not as expected: ${wrong} of ${ROWS.length * 3}`);
process.exit(wrong === 0 ? 0 : 1);
