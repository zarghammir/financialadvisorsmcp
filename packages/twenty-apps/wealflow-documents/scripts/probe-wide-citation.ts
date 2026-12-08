// #948 evidence probe: how a first name ends for each way the reader can cite it, on the suite's
// made-up return with its second line reprinted (a name in capitals, a second word, a number).
// Prints the outcome, what is stored, the hold, the reason's name, and the other single fields,
// to show they did not move. Made-up page only; no document, no network.
// Run: node scripts/probe-wide-citation.ts
import { SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES } from '../src/extract/__tests__/synthetic-noa.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';
import { SYNTHETIC_T2_ANSWER, T2_SCHEDULE_50, T2_SCHEDULE_50_RUNS_ON } from '../src/extract/__tests__/synthetic-t2.ts';
import { checkFacts, WIDE_CITATION_HOLD } from '../src/extract/check-facts.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { SCHEMA_PACK } from '../src/extract/schema-pack.ts';
import { SAMPLE_SIN } from '../src/sin-gate/listed-shapes.ts';
import { holdsNineDigits } from '../src/sin-gate/nine-digits.ts';

const reprinted = (changes: Record<string, string>): DocumentWords => {
  let id = 0;
  return documentWords(
    SYNTHETIC_T1_PAGES.map((page) => ({
      ...page,
      words: page.words.map((word) => {
        const text = changes[`w${id}`] ?? word.text;
        id += 1;
        return { ...word, text };
      }),
    })),
  ) as DocumentWords;
};
const PAGE = { w6: 'AVERY', w7: 'LEE', w8: '2024' };
const AMOUNTS = {
  w6: '1,200.00',
  w7: '12',
  w8: 'x',
};
const CASES: Array<[label: string, answer: string, ids: string[], page: Record<string, string>]> = [
  ['own word only', 'Avery', ['w6'], PAGE],
  ['two words and a number, first is the name', 'Avery', ['w6', 'w7', 'w8'], PAGE],
  ['two words and a number, second is the name', 'Lee', ['w6', 'w7', 'w8'], PAGE],
  ['both words are the name, a word of the next line too', 'Avery Lee', ['w6', 'w7', 'w9'], PAGE],
  ['not printed among the cited words', 'Aver', ['w6', 'w7', 'w8'], PAGE],
  ['words with an uncited word between them', 'Avery 2024', ['w6', 'w8', 'w9'], PAGE],
  ['page prints an accent the answer lacks', 'Helene', ['w6', 'w7'], { ...PAGE, w6: 'Hélène' }],
  ['page prints a comma the answer lacks', 'Avery', ['w6', 'w7'], { ...PAGE, w6: 'AVERY,' }],
  ['a number among numbers', '12', ['w6', 'w7', 'w8'], AMOUNTS],
  ['a word id the page does not have', 'Avery', ['w6', 'w999'], PAGE],
];
for (const [label, answer, ids, page] of CASES) {
  const answered = { ...SYNTHETIC_T1_ANSWER, first_name: { raw_text: answer, word_ids: ids, confidence: 1 } };
  const checked = checkFacts(answered, SCHEMA_PACK.T1, reprinted(page));
  const fact = checked.facts.find((one) => one.fieldName === 't1.first_name');
  const hold = fact === undefined ? '-' : fact.holdReason === null ? 'clean' : fact.holdReason === WIDE_CITATION_HOLD ? 'held: wide citation' : 'held: other';
  const others = checked.facts.filter((one) => one.fieldName !== 't1.first_name');
  console.log(
    'CASE',
    JSON.stringify(label),
    '| outcome',
    checked.singles['t1.first_name'],
    '| stored',
    fact === undefined ? 'nothing' : JSON.stringify(fact.extractedValue),
    '|',
    hold,
    '| reason',
    checked.mismatchReasons['t1.first_name'] ?? '-',
    '| other facts',
    others.length,
    'held among them',
    others.filter((one) => one.holdReason !== null).length,
  );
}

// The nine-digits check (PM, 17 Nov): what it refuses that is no SIN, counted on the suite's three
// made-up documents as their own answers cite them, and on every word those documents print.
const MADE_UP = [
  ['personal return', SCHEMA_PACK.T1, SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES],
  ['notice', SCHEMA_PACK.NOA, SYNTHETIC_NOA_ANSWER, SYNTHETIC_NOA_PAGES],
  ['corporate schedule', SCHEMA_PACK.T2, SYNTHETIC_T2_ANSWER, [T2_SCHEDULE_50, T2_SCHEDULE_50_RUNS_ON]],
] as const;
for (const [label, family, answer, pages] of MADE_UP) {
  const checked = checkFacts(answer, family, documentWords(pages) as DocumentWords);
  const byLine = new Map<string, string[]>();
  for (const page of pages) for (const word of page.words) byLine.set(`${page.pageNumber} ${word.line}`, [...(byLine.get(`${page.pageNumber} ${word.line}`) ?? []), word.text]);
  const lines = [...byLine.values()].map((texts) => texts.join(' '));
  console.log(
    'MADE-UP',
    JSON.stringify(label),
    '| facts kept',
    checked.facts.length,
    '| refused as a SIN',
    checked.dropped.sinShown,
    '| printed lines',
    lines.length,
    '| lines with nine digits in a row',
    lines.filter((line) => holdsNineDigits(line)).length,
  );
}
// one digit of the fixture's sample read wrong, so the SIN rule's own check digit fails
const MISREAD = `${SAMPLE_SIN.slice(0, 8)}${(Number(SAMPLE_SIN[8]) + 1) % 10}`;
const split = (at: number): string => `${MISREAD.slice(0, at)} ${MISREAD.slice(at)}`;
const joined = (mark: string): string => `${MISREAD.slice(0, 5)}${mark}${MISREAD.slice(5)}`;
const DATE = '2024/01/15';
const LAST_FOUR = MISREAD.slice(0, 4);
const SMALL_AMOUNT = '1,234.56';
const LARGER_AMOUNT = '18,500.00';
const SHAPES: Array<[label: string, text: string, isAmount: boolean]> = [
  ['five digits then four', split(5), false],
  ['a word, two digits then seven', `Avery ${split(2)}`, false],
  ['nine glued to a letter', `A${MISREAD}`, false],
  ['a ten-digit phone number', `604 555 ${MISREAD.slice(0, 4)}`, false],
  ['seven dollar digits and cents, as an amount', `${MISREAD.slice(1, 8)}.00`, true],
  ['seven dollar digits and cents, as text', `${MISREAD.slice(1, 8)}.00`, false],
  ['nine dollar digits and cents, as an amount', `${MISREAD.slice(1)}1.00`, true],
  ['a street number and a unit, five and four digits', `${split(5)} Main St`, false],
  // #956: any mark between the groups
  ['five digits, a slash, four', joined('/'), false],
  ['five digits, an upright bar, four', joined('|'), false],
  ['five digits, an underscore, four', joined('_'), false],
  ['five digits, a middle dot, four', joined('\u00b7'), false],
  ['five digits, a space with no width, four', joined('\u200b'), false],
  ['five digits, a comma, four, as text', joined(','), false],
  ['five digits, a comma, four, as an amount', joined(','), true],
  ['five digits, a slash, four, as an amount', joined('/'), true],
  ['five digits, the word and, four', joined(' and '), false],
  ['a date with slashes', DATE, false],
  ['a date with slashes and one digit after it', `${DATE} 5`, false],
  ['a date with slashes and two digits after it', `${DATE} 52`, false],
  ['two dates with slashes, a hyphen between', `${DATE} - ${DATE}`, false],
  ['a phone number with brackets and a hyphen', `(604) 555-${LAST_FOUR}`, false],
  ['a phone number with slashes', `604/555/${LAST_FOUR}`, false],
  ['a phone number with a country digit', `+1 604 555 ${LAST_FOUR}`, false],
  ['a line number and an amount under ten thousand, as text', `12100 ${SMALL_AMOUNT}`, false],
  ['a line number and an amount under ten thousand, as an amount', `12100 ${SMALL_AMOUNT}`, true],
  ['a year and an amount under a hundred thousand, as text', `2025 ${LARGER_AMOUNT}`, false],
];
for (const [label, text, isAmount] of SHAPES) console.log('SHAPE', JSON.stringify(label), '|', holdsNineDigits(text, isAmount) ? 'refused' : 'left alone');

