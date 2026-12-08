// #969 evidence probe: made-up list lines (line number, answer cell, description, sometimes an
// amount farther right) and how each one ends: no row, a blank held row, a value held, a value
// clean. Prints one line a case, so the output of two checkouts can be compared line by line.
// Made-up words and numbers only. No network.
// Run: node scripts/probe-empty-cell-lines.ts > out.txt   (in each checkout, then compare)
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { t1RowFacts } from '../src/extract/t1-rows.ts';

const THOUSANDTHS = 1000;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
const CODE_X = 50;
const CODE_WIDTH = 37;
const CELL_X = 152;
const DESCRIPTION_X = 300;
const FAR_X = 850;
const CHARACTER = 7;
type Put = [text: string, x: number, width: number];
const sentence = (text: string, x: number): Put[] => {
  let next = x;
  return text.split(' ').map((word) => {
    const put: Put = [word, next, CHARACTER * [...word].length];
    next += CHARACTER * ([...word].length + 1);
    return put;
  });
};
const endOf = (puts: Put[]): number => (puts.length === 0 ? 0 : puts[puts.length - 1][1] + puts[puts.length - 1][2]);
const documentOf = (...pages: Put[][][]): DocumentWords =>
  documentWords(
    pages.map((lines, page) => ({
      pageNumber: page + 1,
      words: lines.flatMap((printed, at) =>
        printed.map(([text, x, width]) => ({
          text,
          line: `p${page + 1}-l${at}`,
          boxX: x / THOUSANDTHS,
          boxY: LINE_STEP * (at + 1),
          boxWidth: width / THOUSANDTHS,
          boxHeight: LINE_HEIGHT,
          confidence: null,
        })),
      ),
      text: '',
      blocks: [],
      flags: [],
    })),
  ) as DocumentWords;

const LISTED = [...T1_CODES].sort()[1];
const CODES = [LISTED, '99999'];
const RETURN_LINE = [
  ...sentence('10100', CODE_X),
  ...sentence('61,300.00', CELL_X),
  ...sentence('Employment income', DESCRIPTION_X),
];
const RETURN_TITLE = '2025 Income Tax and Benefit Return';
const RETURN_PAGE = [sentence(RETURN_TITLE, CODE_X), RETURN_LINE];
const LIST_TITLE = sentence('Other information', CODE_X);
const DESCRIPTIONS = ['Total paid for', 'Instalment', 'Amounts carried forward from earlier years between'];
const TAILS = [
  '',
  '2024',
  '2019 & 2024',
  '100(12.5)',
  'T2057',
  '2024provincial',
  '(1,234.56)',
  '(2024)',
  '-2024',
  '1.234.56',
  '12 345',
  '1,2a4.56',
  '3500',
  '12345',
  '1,200.00',
  'CR1234',
  'US1234',
  'DR 2024',
  '2024 CR',
];
const GAPS = [1, 3, 12];
const CELLS = [
  '',
  '2024',
  '1.234.56',
  'CR 1.234.56',
  'CR 2024',
  'approx 1.234.56',
  '1,200.00',
  'approx 2024',
  'Amount 2024',
  'net of 2024',
  'approx T2057',
  'approx CR1234',
];
const FAR = ['', '5,000.00'];

const ending = (document: DocumentWords, code: string): string => {
  const facts = t1RowFacts(document).facts.filter((fact) => fact.fieldName.includes(code));
  const kinds = facts.map((fact) => `${fact.extractedValue === '' ? 'blank' : 'value'} ${fact.holdReason === null ? 'clean' : 'held'}`);
  return kinds.length === 0 ? 'no row' : [...new Set(kinds)].sort().join(' + ');
};

for (const code of CODES) {
  for (const after of ['alone', 'after a return page']) {
    for (const description of DESCRIPTIONS) {
      for (const tail of TAILS) {
        for (const gap of tail === '' ? [1] : GAPS) {
          for (const cell of CELLS) {
            for (const far of FAR) {
              const words = sentence(description, DESCRIPTION_X);
              const line: Put[] = [
                [code, CODE_X, CODE_WIDTH],
                ...(cell === '' ? [] : sentence(cell, CELL_X)),
                ...words,
                ...(tail === '' ? [] : sentence(tail, endOf(words) + gap * CHARACTER)),
                ...(far === '' ? [] : sentence(far, FAR_X)),
              ];
              const document = after === 'alone' ? documentOf([LIST_TITLE, line]) : documentOf(RETURN_PAGE, [LIST_TITLE, line]);
              const listed = code === LISTED ? 'listed' : 'off list';
              console.log([listed, after, `cell "${cell}"`, `words "${description}"`, `tail "${tail}" ${gap} away`, `far "${far}"`].join(' | '), '=>', ending(document, code));
            }
          }
        }
      }
    }
  }
}
