// T2 holds: why each line still held as another row's code, a nearby code or a yes or no line's
// number stays held, as counts of shapes only: never a value, a label word or a field name. A line
// code is the CRA form's own number, printed with its schedule; the number beside it never is.
// Run from the app: node scripts/probe-t2-hold-shapes.ts <page-words.json> ...
// No argument: made-up pages with each shape.
import { readFileSync } from 'node:fs';

import { documentWords, type DocumentWord, type DocumentWords, pageLines } from '../src/extract/document-words.ts';
import { ANSWER_NOT_READ, NOT_AN_ANSWER, NUMBER_IS_CODE, NUMBER_IS_LISTED_CODE, NUMBER_IS_NEARBY_CODE, NOT_ON_LIST, PRINTED_TWICE, readT2Rows, taxYearEnd } from '../src/extract/t2-rows.ts';

const KINDS: ReadonlyArray<readonly [string, string]> = [
  [NUMBER_IS_CODE, 'line_code'],
  [NUMBER_IS_NEARBY_CODE, 'nearby_code'],
  [NUMBER_IS_LISTED_CODE, 'listed_code'],
  [NOT_AN_ANSWER, 'yes_no'],
  [ANSWER_NOT_READ, 'yes_no_not_read'],
];
const EDGE = /^[.:,;()]+|[.:,;()]+$/g;
const bare = (word: DocumentWord): string => word.text.trim().replace(EDGE, '');
const shape = (text: string): string =>
  /\*{3}/.test(text) ? 'masked' : /^\d{1,2}$/.test(text) ? '1-2 digits' : /^\d{3,4}$/.test(text) ? '3-4 digits' : /^\(?[-−]?\$?\d[\d,. ]*\)?$/.test(text) ? 'amount-shaped' : /\d/.test(text) ? 'digits with letters' : 'no digits';
const lettered = (word: DocumentWord): boolean => (word.text.match(/\p{L}/gu) ?? []).length > 3;

const madeUp = (): unknown => {
  const lines = [
    'T2 Corporation Income Tax Return',
    'Income paid 500 505',
    'Part 2 provision current 101 Provision deferred 102',
    'Did the corporation pay taxable dividends 265 53',
    'Retirement compensation plan 172 9',
    'Net income 300 52000',
    'T2 E (24)',
  ];
  const words = lines.flatMap((line, index) => {
    let x = 0.05;
    return line.split(' ').map((text) => {
      const word = { text, line: `p1-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: 0.006 * [...text].length, boxHeight: 0.012, confidence: null };
      x += word.boxWidth + 0.03;
      return word;
    });
  });
  return [{ pageNumber: 1, words, text: '', blocks: [], flags: [] }];
};

const files = process.argv.slice(2);
const inputs = files.length === 0 ? [madeUp()] : files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as unknown);
const counts = new Map<string, number>();
const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

for (const pages of inputs) {
  const document = documentWords(pages as never) as DocumentWords | undefined;
  if (document === undefined) continue;
  const { ownYear } = taxYearEnd(document, {});
  const lines = new Map<string, DocumentWord[]>();
  for (const line of pageLines(document.words)) lines.set(`${line[0].pageNumber} ${line[0].line}`, line);
  for (const row of readT2Rows(document, { ownYear })) {
    if (row.emptyBox === true || row.state === 'blank' || row.reference !== undefined) continue;
    const kind = KINDS.find(([flag]) => row.flags.includes(flag))?.[1];
    if (kind === undefined) continue;
    const words = lines.get(`${row.codeWord.pageNumber} ${row.codeWord.line}`) ?? [];
    const [codeAt, numberAt] = [words.indexOf(row.codeWord), row.amountWords.length === 0 ? -1 : words.indexOf(row.amountWords[0])];
    const between = numberAt > codeAt ? words.slice(codeAt + 1, numberAt) : [];
    // a code off its list is a number read from the page, never printed
    const key = `${kind} | schedule ${row.schedule ?? 'none'} ${row.flags.includes(NOT_ON_LIST) ? 'line off its list' : `line ${row.code}`}`;
    count(`HELD | ${kind}`);
    count(`LINE | ${key}`);
    count(`NUMBER SHAPE | ${kind} | ${row.amountWords.length === 1 ? shape(bare(row.amountWords[0])) : `${row.amountWords.length} words`}`);
    count(`BETWEEN | ${kind} | ${between.length === 0 ? 'nothing' : between.some(lettered) ? 'a word of four letters or more' : 'short words or marks only'}`);
    if (kind === 'yes_no' || kind === 'yes_no_not_read') {
      const page = document.words.filter((word) => word.pageNumber === row.page);
      count(`YES-NO | page prints a Yes or Oui word: ${page.some((word) => /^(yes|oui)$/i.test(bare(word))) ? 'yes' : 'no'}`);
      continue;
    }
    const others = words.filter((word) => word !== row.codeWord && !row.amountWords.includes(word) && /\d|\*{3}/.test(word.text));
    const guards = [
      ...(row.flags.includes(NOT_ON_LIST) ? ['code off its list'] : []),
      ...(row.flags.includes(PRINTED_TWICE) ? ['code printed twice'] : []),
      ...(row.columnsNotTrusted === null ? [] : [`columns not trusted (${row.columnsNotTrusted})`]),
      ...(row.year.kind === 'comparative' && row.year.value === null ? ['year unknown'] : []),
      ...others
        .filter((word) => shape(bare(word)) !== '3-4 digits')
        .map((word) => `other number ${words.indexOf(word) < codeAt ? 'before the code' : words.indexOf(word) < numberAt ? 'between' : 'after the number'}: ${shape(bare(word))}`),
    ];
    for (const guard of guards.length === 0 ? ['no guard fails'] : [...new Set(guards)]) count(`GUARD | ${kind} | ${guard}`);
  }
}
console.log('FILES', inputs.length);
for (const [key, total] of [...counts].sort()) console.log(key, '|', total);
