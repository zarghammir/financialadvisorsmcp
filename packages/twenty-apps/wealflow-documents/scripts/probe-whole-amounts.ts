// #946 evidence probe: how each printed number shape after a line number ends (read, blank or
// held, and what is stored), English and French shapes, on a page with row numbers and on a bare
// one; then made-up full returns, with their outcome counts and a hash of their valued facts, to
// compare before and after a change. Words of one amount are one printed space apart.
// Made-up pages only; no document, no network. Run: node scripts/probe-whole-amounts.ts
import { createHash } from 'node:crypto';
import { documentWords, type DocumentWords } from '../src/extract/document-words.ts';
import { t1LineOutcomes, t1RowFacts } from '../src/extract/t1-rows.ts';
import { countPrintedAmounts } from '../src/extract/printed-amounts.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';

const CH = 0.007;
const CODE_X = 0.76;
const AMOUNT_RIGHT = 0.915;
const ROW_X = 0.925;
type Put = [text: string, x: number];
// words one space apart, the last ending at the amount box's right edge
const amountAt = (printed: string, gap = 1): Put[] => {
  const parts = printed.split(' ');
  const total = parts.join('').length + gap * (parts.length - 1);
  let x = AMOUNT_RIGHT - CH * total;
  return parts.map((part) => { const put: Put = [part, x]; x += CH * ([...part].length + gap); return put; });
};
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
const line = (code: string, printed: string, row?: number): Put[] => [...words('Some words'), [code, CODE_X], ...(printed === '' ? [] : amountAt(printed)), ...(row === undefined ? [] : [[String(row), ROW_X] as Put])];
const footer: Put[] = words('5010-R E (24) Page 1 of 2');
const pageOf = (pageNumber: number, lines: Put[][]) => ({
  pageNumber,
  words: lines.flatMap((printed, at) => printed.map(([text, x]) => ({ text, line: 'p' + pageNumber + '-l' + at, boxX: x, boxY: 0.02 * (at + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null }))),
});
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;
const hash = (lines: string[]) => createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 12);
const report = (label: string, document: DocumentWords) => {
  const outcomes = t1LineOutcomes(document);
  const facts = t1RowFacts(document).facts;
  const valued = facts.filter((fact) => fact.extractedValue !== '').map((fact) => JSON.stringify([fact.fieldName, fact.extractedValue, fact.pageNumber, fact.boxX, fact.boxY, fact.boxWidth, fact.boxHeight, fact.holdReason]));
  console.log('FULL', label, 'read', outcomes.read.length, 'blank', outcomes.blank.length, 'held', outcomes.held.length, 'offList', outcomes.offList, 'valued', valued.length, 'clean', facts.filter((fact) => fact.extractedValue !== '' && fact.holdReason === null).length, 'heldEmpty', facts.filter((fact) => fact.extractedValue === '').length, 'hash', hash(valued));
};
const SHAPES = [
  '1,200.00',
  '1200.00',
  '1 200,00',
  '1 200.00',
  '12 345 678,90',
  '1200,00',
  '200,00',
  '5 3,38',
  '5 3.38',
  '53 380,0',
  '1 2 200,00',
  '1 200,00 5',
  '1,200.00 5',
  '7 1,200.00',
  '53380',
  '53.3.80',
  '1/2',
  '53,38O.00',
  '53,380.0',
  '(1,200.00)',
  '1,200',
  '1 200',
  '15%',
  '0',
  '36',
  '2024-12-31',
  '5000-S2',
  '(1 200,00)',
  '61 300 00',
  '1,2 00.00',
  '1.5',
  '2 400.00',
  '1,200.00 36',
  '1,200.00 2024',
  '-2 358,00',
  '-1 234 567,89',
  '- 1,200.00',
  '( 1,200.00 )',
  '1.25',
];
// #946, PM 17 Nov: the same print with its pieces two to five characters apart
const WIDE = [
  '5 3,38',
  '7 1,200.00',
  '2 400.00',
  '1 200,00',
];
const GAPS = [
  2,
  3,
  4,
  5,
  9,
];
{
  for (const rows of [false, true]) {
    for (const shape of SHAPES) {
      const body = rows
        ? [
            line('10100', '61,300.00', 1),
            line('10400', '2,450.17', 2),
            line('15000', shape, 3),
            line('23600', '', 4),
          ]
        : [
            line('10100', '61,300.00'),
            line('15000', shape),
          ];
      const document = documentOf([words('Step 2 Total income'), ...body, footer]);
      const outcomes = t1LineOutcomes(document);
      const where = ['read', 'blank', 'held'].filter((key) => (outcomes as never as Record<string, string[]>)[key].includes('15000'));
      const facts = t1RowFacts(document).facts;
      const stored = facts.filter((fact) => fact.fieldName.includes('15000')).map((fact) => [fact.extractedValue, fact.holdReason === null ? 'clean' : fact.holdReason.slice(0, 28)]);
      const counted = countPrintedAmounts(document, facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
      console.log('SHAPE', rows ? 'rows' : 'bare', JSON.stringify(shape), where.join('|') || 'none', JSON.stringify(stored), 'offList', outcomes.offList, 'missed', counted.counts.missed);
    }
  }
}
for (const shape of WIDE) {
  for (const gap of GAPS) {
    const document = documentOf([words('Step 2 Total income'), line('10100', '61,300.00', 1), [...words('Some words'), ['15000', CODE_X], ...amountAt(shape, gap), ['2', 0.925]], footer]);
    const stored = t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes('15000')).map((fact) => [fact.extractedValue, fact.holdReason === null ? 'clean' : 'held']);
    console.log('WIDE', JSON.stringify(shape), 'characters apart', gap, JSON.stringify(stored));
  }
}
// a two-year comparison page: the shape in last year's column, then in this year's
{
  const PRIOR_X = 0.55;
  const THIS_X = 0.8;
  const NET_INCOME = '23600';
  const PRIOR = '48,000.00';
  const CURRENT = '53,380.00';
  const taxYear = { fieldName: 't1.tax_year', extractedValue: '2025', pageNumber: 1, boxX: 0, boxY: 0, boxWidth: 0.1, boxHeight: 0.1, confidence: 0.9, holdReason: null };
  const at = (printed: string, x: number): Put[] => {
    let next = x;
    return printed.split(' ').map((part) => { const put: Put = [part, next]; next += CH * ([...part].length + 1); return put; });
  };
  const compared = (code: string, prior: string, current: string): Put[] => [...words('Some words'), [code, 0.4], ...at(prior, PRIOR_X), ...at(current, THIS_X)];
  for (const shape of ['48,000.00', '5 3,38', '1 234 567,89', '61 300 00', '2 400.00']) {
    for (const column of ['last year', 'this year']) {
      const document = documentOf([
        words('Two-year comparison'),
        [...words('Line Description'), ['2024', PRIOR_X], ['2025', THIS_X]],
        compared('15000', PRIOR, CURRENT),
        column === 'last year' ? compared(NET_INCOME, shape, CURRENT) : compared(NET_INCOME, PRIOR, shape),
      ]);
      const stored = t1RowFacts(document, { read: [taxYear] }).facts.filter((fact) => fact.fieldName.includes(NET_INCOME)).map((fact) => [fact.extractedValue, fact.holdReason === null ? 'clean' : 'held']);
      console.log('TWOYEAR', JSON.stringify(shape), 'in', column, JSON.stringify(stored));
    }
  }
}
{
  report('synthetic-t1', documentWords(SYNTHETIC_T1_PAGES) as DocumentWords);
  const codes = [...T1_CODES].sort();
  for (const [name, shape] of [['english', (n: number) => (n * 1234.56).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })], ['french', (n: number) => (n * 1234.56).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,/g, ' ').replace('.', ',')]] as const) {
    for (const rows of [true, false]) {
      // two pages, forty lines each: two in three filled, the rest blank
      const pages = [0, 1].map((p) => [words('Income Tax and Benefit Return'), ...Array.from({ length: 40 }, (_, at) => line(codes[p * 40 + at], at % 3 === 2 ? '' : shape(at + 1 + p * 40), rows ? at + 1 : undefined)), footer]);
      report(name + (rows ? '-rows' : '-bare'), documentOf(...pages));
    }
  }
}
