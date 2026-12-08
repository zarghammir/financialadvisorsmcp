// #951 evidence probe: a minus or a bracket printed as its own word beside a T1 amount.
// With no argument: each printed shape on a made-up page, what is stored and whether it is held,
// then the counts on made-up full returns. With a path to a JSON file holding a document's stored
// page words (an array of pages, each with pageNumber and words): the counts for that document
// and nothing else. No value, no word and no name is ever printed for a file. No network.
// Run: node scripts/probe-own-word-signs.ts [page-words.json]
import { readFileSync } from 'node:fs';

import { SYNTHETIC_T1_PAGES } from '../src/extract/__tests__/synthetic-t1.ts';
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { MAY_BE_NEGATIVE, T1_ROW_HOLDS, t1OwnWordSigns, t1RowFacts } from '../src/extract/t1-rows.ts';

const counts = (label: string, document: DocumentWords) => {
  const found = t1OwnWordSigns(document);
  console.log(
    'COUNTS',
    label,
    '| amounts read on lines',
    found.amounts,
    '| held for a sign of its own word',
    found.held,
    '| minus before',
    found.minusBefore,
    '| minus after',
    found.minusAfter,
    '| bracket before',
    found.bracketBefore,
    '| bracket after',
    found.bracketAfter,
    '| left alone, mark farther than four characters',
    found.far,
    '| left alone, mark against the line number',
    found.againstCode,
    '| of the held, mark also against the line number',
    found.heldAtCode,
  );
};

const path = process.argv[2];
if (path !== undefined) {
  counts('file', documentWords(JSON.parse(readFileSync(path, 'utf8'))) as DocumentWords);
} else {
  const CH = 0.007;
  const CODE_X = 0.76;
  const AMOUNT_RIGHT = 0.915;
  const LINE_STEP = 0.02;
  const LINE_HEIGHT = 0.012;
  type Put = [text: string, x: number];
  const amountAt = (printed: string, gap = 1): Put[] => {
    const parts = printed.split(' ');
    let x = AMOUNT_RIGHT - CH * (parts.join('').length + gap * (parts.length - 1));
    return parts.map((part) => { const put: Put = [part, x]; x += CH * ([...part].length + gap); return put; });
  };
  const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
  const line = (code: string, printed: string, row: number | undefined, gap = 1): Put[] => [...words('Some words'), [code, CODE_X], ...(printed === '' ? [] : amountAt(printed, gap)), ...(row === undefined ? [] : [[String(row), 0.925] as Put])];
  const footer: Put[] = words('5010-R E (24) Page 1 of 2');
  const documentOf = (...pages: Put[][][]): DocumentWords =>
    documentWords(
      pages.map((lines, at) => ({
        pageNumber: at + 1,
        words: lines.flatMap((put, lineAt) =>
          put.map(([text, x]) => ({
            text,
            line: `p${at + 1}-l${lineAt}`,
            boxX: x,
            boxY: LINE_STEP * (lineAt + 1),
            boxWidth: CH * [...text].length,
            boxHeight: LINE_HEIGHT,
            confidence: null,
          })),
        ),
        text: '',
        blocks: [],
        flags: [],
      })),
    ) as DocumentWords;
  const SHAPES: Array<[label: string, printed: string, gap: number]> = [
    ['minus glued to the amount', '-1,200.00', 1],
    ['hyphen, a space, the amount', '- 1,200.00', 1],
    ['minus sign, a space, the amount', '− 1,200.00', 1],
    ['dash, a space, the amount', '– 1,200.00', 1],
    ['hyphen, four spaces, the amount', '- 1,200.00', 4],
    ['hyphen, five spaces, the amount', '- 1,200.00', 5],
    ['hyphen, twelve spaces, the amount', '- 1,200.00', 12],
    ['long dash, a space, the amount', '\u2014 1,200.00', 1],
    ['the other hyphen, a space, the amount', '\u2010 1,200.00', 1],
    ['two hyphens, a space, the amount', '-- 1,200.00', 1],
    ['bracket and minus as one word, a space, the amount', '(- 1,200.00', 1],
    ['square bracket, a space, the amount', '[ 1,200.00', 1],
    ['hyphen, a space, a French amount', '- 1 200,00', 1],
    ['brackets as their own words around it', '( 1,200.00 )', 1],
    ['the amount, a space, a hyphen', '1,200.00 -', 1],
    ['brackets glued to the amount', '(1,200.00)', 1],
    ['the amount with the minus glued after', '1,200.00-', 1],
    ['a plus as its own word before it', '+ 1,200.00', 1],
    ['the amount alone', '1,200.00', 1],
  ];
  // the form's own subtract sign: a hyphen less than half a character after the line number
  const CODE_WIDTH = 5 * CH;
  const AGAINST_X = CODE_X + CODE_WIDTH + 0.4 * CH;
  const MARK_END_X = AGAINST_X + CH;
  const FAR_GAP = 12;
  const atCode = (gap: number): Put[] => [
    ...words('Some words'),
    ['15000', CODE_X],
    ['-', AGAINST_X],
    ['1,200.00', MARK_END_X + gap * CH],
  ];
  const lines: Array<[label: string, printed: Put[]]> = [
    ...SHAPES.map(([label, printed, gap]): [string, Put[]] => [label, line('15000', printed, 2, gap)]),
    ['hyphen against the line number, the amount twelve spaces on', atCode(FAR_GAP)],
    ['hyphen against the line number, the amount one space on (tight line)', atCode(1)],
    ['hyphen against the line number, the amount four spaces on', atCode(4)],
  ];
  for (const [label, printed] of lines) {
    const document = documentOf([words('Step 2 Total income'), line('10100', '61,300.00', 1), printed, footer]);
    const stored = t1RowFacts(document)
      .facts.filter((fact) => fact.fieldName.includes('15000'))
      .map((fact) => [fact.extractedValue, fact.holdReason === null ? 'clean' : fact.holdReason === T1_ROW_HOLDS[MAY_BE_NEGATIVE] ? 'held: may be negative' : 'held: not read']);
    console.log('SHAPE', JSON.stringify(label), JSON.stringify(stored));
  }
  counts('synthetic-t1', documentWords(SYNTHETIC_T1_PAGES) as DocumentWords);
  const codes = [...T1_CODES].sort();
  const english = (n: number) => (n * 1234.56).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const french = (n: number) => english(n).replace(/,/g, ' ').replace('.', ',');
  for (const [name, shape] of [['english', english], ['french', french]] as const) {
    for (const rows of [true, false]) {
      // two pages, forty lines each: two in three filled, the rest blank
      const pages = [0, 1].map((p) => [words('Income Tax and Benefit Return'), ...Array.from({ length: 40 }, (_, at) => line(codes[p * 40 + at], at % 3 === 2 ? '' : shape(at + 1 + p * 40), rows ? at + 1 : undefined)), footer]);
      counts(name + (rows ? '-rows' : '-bare'), documentOf(...pages));
    }
  }
}
