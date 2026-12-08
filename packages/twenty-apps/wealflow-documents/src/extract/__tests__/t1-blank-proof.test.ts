import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type CheckedFact } from '../check-facts.ts';
import { type DocumentWords, documentWords, type PageWords, parsePageWordsFile, withoutHidden } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { LINE_NOT_READ_HOLD, pageLayoutOf, T1_BLANK_PROOF, t1BlankPlaces, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';

// #1202: a listed line held for words before its code (group A) is blank only when both readings
// print the same words there, nothing else stands between its code and its row number, and the page's
// layout shows that space was read: R1 to R5 of the plan, section 7.2. Made-up rows in #1158's shape
const THOUSANDTHS = 1000;
const LINE_STEP = 0.02;
const LINE_HEIGHT = 0.012;
const CODE_X = 50;
const CODE_WIDTH = 37;
const CHARACTER = 7;
const ROW_X = 780;
const LEADER_X = 660;
const LEADERS = '..........';
type Put = [text: string, x: number, width: number];
const sentence = (text: string, x: number): Put[] => {
  let next = x;
  return text.split(' ').map((word) => {
    const put: Put = [word, next, CHARACTER * [...word].length];
    next += CHARACTER * ([...word].length + 1);
    return put;
  });
};

const ROW_CODES = ['31200', '31217', '31260', '31900', '32300'];
const TARGET = ROW_CODES[2];
const RUN = ['118', '119', '120', '121', '122'];
const TITLE = 'Step 2 Federal non-refundable tax credits';
const LABEL = 'Amount for something';
const FORM_NAME = '5000-D1';
const TABLE = { kind: 'table', text: '', box: { boxX: 0.03, boxY: 0.01, boxWidth: 0.9, boxHeight: 0.2 } };

// one row as the page words print it: label, words before the code, code, leaders, cell, row number
type Row = { left?: string; right?: string; cell?: string; leaders?: boolean; row?: string; rowX?: number };
const rowLine = (code: string, row: string, { left = '', right = '', cell = '', leaders = true, rowX = ROW_X }: Omit<Row, 'row'> = {}): Put[] => [
  ...sentence(LABEL, CODE_X),
  ...(left === '' ? [] : sentence(left, 400)),
  [code, 600, CODE_WIDTH],
  ...(right === '' ? [] : sentence(right, 645)),
  ...(leaders ? [[LEADERS, LEADER_X, CHARACTER * LEADERS.length] as Put] : []),
  ...(cell === '' ? [] : sentence(cell, 680)),
  ...(row === '' ? [] : [[row, rowX, CHARACTER * row.length] as Put]),
];
const textLine = (code: string, row: string, { left = '', right = '', cell = '', leaders = true }: Omit<Row, 'row' | 'rowX'> = {}): string =>
  [LABEL, left, code, right, leaders ? LEADERS : '', cell, row].filter((part) => part !== '').join(' ');

type Table = {
  // the target row on the page words and on the page text, each alone
  local?: Row;
  text?: Row | string;
  // the other rows' cells, by code
  cells?: Record<string, string>;
  blocks?: NonNullable<PageWords['blocks']>;
  hidden?: Put[];
};
const tablePages = ({ local = {}, text = local, cells = {}, blocks = [TABLE], hidden = [] }: Table = {}): PageWords[] => {
  const lines: Put[][] = [
    sentence(TITLE, CODE_X),
    ...ROW_CODES.map((code, at) => (code === TARGET ? rowLine(code, local.row ?? RUN[at], local) : rowLine(code, RUN[at], { cell: cells[code] ?? '' }))),
  ];
  const pageText = [
    TITLE,
    ...ROW_CODES.map((code, at) =>
      code === TARGET ? (typeof text === 'string' ? text : textLine(code, text.row ?? RUN[at], text)) : textLine(code, RUN[at], { cell: cells[code] ?? '' }),
    ),
  ].join('\n');
  const words = lines.flatMap((printed, at) =>
    printed.map(([word, x, width]) => ({
      text: word,
      line: `p1-l${at}`,
      boxX: x / THOUSANDTHS,
      boxY: LINE_STEP * (at + 1),
      boxWidth: width / THOUSANDTHS,
      boxHeight: LINE_HEIGHT,
      confidence: null,
    })),
  );
  // a hidden word on the target's row, as the words file keeps it before it is left out
  const targetRow = 1 + ROW_CODES.indexOf(TARGET);
  const hiddenWords = hidden.map(([word, x, width]) => ({ text: word, line: `p1-l${targetRow}`, boxX: x / THOUSANDTHS, boxY: LINE_STEP * (targetRow + 1), boxWidth: width / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null, hidden: true }));
  return [{ pageNumber: 1, words: [...words, ...hiddenWords], text: pageText, blocks }];
};

const yearFact = (value = '2024', holdReason: string | null = null): CheckedFact => ({
  fieldName: 't1.tax_year',
  extractedValue: value,
  pageNumber: 1,
  boxX: 0,
  boxY: 0,
  boxWidth: 0.01,
  boxHeight: 0.01,
  confidence: null,
  holdReason,
});
const READ = [yearFact()];

type Run = { pages: PageWords[]; read?: CheckedFact[]; layout?: boolean };
const optionsOf = ({ pages, read = READ, layout = true }: Run) => {
  const document = documentWords(withoutHidden(pages)) as DocumentWords;
  const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
  return { document, options: { second, read, ...(layout ? { pageLayout: pageLayoutOf(pages) } : {}) } };
};
const outcome = (run: Run, code = TARGET) => {
  const { document, options } = optionsOf(run);
  const outcomes = t1LineOutcomes(document, options);
  return outcomes.read.includes(code) ? 'read' : outcomes.held.includes(code) ? 'held' : outcomes.blank.includes(code) ? 'blank' : 'none';
};
const placesOf = (run: Run) => {
  const { document, options } = optionsOf(run);
  return t1BlankPlaces(document, options).filter((place) => place.code === TARGET);
};
const heldRows = (run: Run) => {
  const { document, options } = optionsOf(run);
  return t1RowFacts(document, options).facts.filter((fact) => fact.fieldName.includes(`line_${TARGET}`) && fact.extractedValue === '' && fact.holdReason === LINE_NOT_READ_HOLD);
};
const GROUP_A: Table = { local: { left: FORM_NAME } };

describe('a line held for a form’s name before its code is blank when the blank is proven (#1202, group A)', () => {
  it('uses list codes', () => {
    for (const code of ROW_CODES) assert.ok(T1_CODES.has(code), code);
  });

  it('is held without the page layout, as on main (control)', () => {
    const pages = tablePages(GROUP_A);
    assert.equal(outcome({ pages, layout: false }), 'held');
    assert.equal(heldRows({ pages, layout: false }).length, 1);
    assert.deepEqual(placesOf({ pages, layout: false }), []);
  });

  it('is blank when both readings print the same name before the code and every check holds', () => {
    const pages = tablePages(GROUP_A);
    assert.equal(outcome({ pages }), 'blank');
    assert.deepEqual(heldRows({ pages }), []);
    const [place, ...others] = placesOf({ pages });
    assert.deepEqual(others, []);
    assert.equal(place.sourceMethod, T1_BLANK_PROOF);
    assert.equal(place.pageNumber, 1);
    // the answer box: from the code's right edge to the row number's left edge
    assert.equal(Math.round(place.boxX * THOUSANDTHS), 637);
    assert.equal(Math.round(place.boxWidth * THOUSANDTHS), ROW_X - 637);
    assert.deepEqual(place.proof?.checks, { flanked: true, block: true, noHidden: true, textWitness: true, leadersOrColumn: true, besideRowNumber: false });
  });

  it('is blank for five digits after a word before the code, printed so on both readings', () => {
    assert.equal(outcome({ pages: tablePages({ local: { left: 'Form 52345' } }) }), 'blank');
  });

  it('changes no other row of the page', () => {
    const pages = tablePages(GROUP_A);
    for (const code of ROW_CODES.filter((one) => one !== TARGET)) assert.equal(outcome({ pages }, code), outcome({ pages, layout: false }, code), code);
  });
});

describe('each check failing alone keeps the line held (#1202, R1 to R5)', () => {
  const cases: [string, Table][] = [
    // R1: flanked by its code and row number on one laid-out line
    ['R1: the page words print the name after the code, the page text before it', { local: { right: FORM_NAME }, text: { left: FORM_NAME } }],
    ['R1: the page words miss the row number', { local: { left: FORM_NAME, row: '' }, text: { left: FORM_NAME } }],
    // R2: a layout block covers the whole region
    ['R2: the page has no layout block', { ...GROUP_A, blocks: [] }],
    ['R2: the block stops before the row number', { ...GROUP_A, blocks: [{ ...TABLE, box: { ...TABLE.box, boxWidth: 0.7 } }] }],
    ['R2: the block is on another part of the page', { ...GROUP_A, blocks: [{ ...TABLE, box: { ...TABLE.box, boxY: 0.3 } }] }],
    // R3: no hidden word in the region's band
    ['R3: a hidden word in the region', { ...GROUP_A, hidden: [['45', 700, 14]] }],
    // R4: the page text prints the code, then the same row number
    ['R4: the page text prints another row number', { local: { left: FORM_NAME }, text: { left: FORM_NAME, row: '121' } }],
    ['R4: the page text misses the name before the code', { local: { left: FORM_NAME }, text: {} }],
    // R5: leaders in the region, or amounts in the column on the page
    ['R5: no leaders and no amount in the column', { local: { left: FORM_NAME, leaders: false } }],
  ];
  for (const [why, table] of cases) {
    it(`holds the line: ${why}`, () => {
      const pages = tablePages(table);
      assert.equal(outcome({ pages }), 'held');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }

  // with no digits after its code the page text never held the line (#1004): it ends as on main, unproven
  it('R4: the page text misses the row number: as on main, never proven', () => {
    const pages = tablePages({ local: { left: FORM_NAME }, text: `${LABEL} ${FORM_NAME} ${TARGET} ${LEADERS}` });
    assert.equal(outcome({ pages }), outcome({ pages, layout: false }));
    assert.deepEqual(placesOf({ pages }).filter((place) => place.sourceMethod === T1_BLANK_PROOF), []);
  });

  it('R5: no leaders, but amounts read in the column on other rows: blank', () => {
    const pages = tablePages({ local: { left: FORM_NAME, leaders: false }, cells: { [ROW_CODES[0]]: '1,200.00', [ROW_CODES[4]]: '300.00' } });
    assert.equal(outcome({ pages }), 'blank');
    assert.equal(placesOf({ pages })[0]?.proof?.checks.leadersOrColumn, true);
  });
});

// review of #1242: group A's own locks, apart from group B's let-off
describe('a group-A line keeps every other hold (#1202, group A)', () => {
  // #1158's shape: our amount read onto a line of its own, with no code and no row number
  const NEIGHBOUR_LABEL = 'Amount for other';
  const AMOUNT = '1,234.56';
  const besidePages = (): PageWords[] => {
    const lines: Put[][] = [
      sentence(TITLE, CODE_X),
      rowLine(ROW_CODES[0], RUN[0]),
      rowLine(ROW_CODES[1], RUN[1]),
      rowLine(TARGET, RUN[2], { left: FORM_NAME }),
      [...sentence(NEIGHBOUR_LABEL, CODE_X), ...sentence(AMOUNT, 700)],
      rowLine(ROW_CODES[3], RUN[3]),
      rowLine(ROW_CODES[4], RUN[4]),
    ];
    const text = [
      TITLE,
      textLine(ROW_CODES[0], RUN[0]),
      textLine(ROW_CODES[1], RUN[1]),
      textLine(TARGET, RUN[2], { left: FORM_NAME }),
      `${NEIGHBOUR_LABEL} ${AMOUNT}`,
      textLine(ROW_CODES[3], RUN[3]),
      textLine(ROW_CODES[4], RUN[4]),
    ].join('\n');
    const words = lines.flatMap((printed, at) =>
      printed.map(([word, x, width]) => ({ text: word, line: `p1-l${at}`, boxX: x / THOUSANDTHS, boxY: LINE_STEP * (at + 1), boxWidth: width / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null })),
    );
    return [{ pageNumber: 1, words, text, blocks: [TABLE] }];
  };
  const onLineNine = ([text, x, width]: Put) => ({ text, line: 'p1-l9', boxX: x / THOUSANDTHS, boxY: LINE_STEP * 10, boxWidth: width / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null });
  const extraLine = (words: string, code: string): PageWords[] =>
    tablePages(GROUP_A).map((page) => ({ ...page, words: [...page.words, ...sentence(words, CODE_X).map(onLineNine), onLineNine([code, 200, CODE_WIDTH])] }));

  it('stays held beside an amount line with no row number, on both readings', () => {
    const pages = besidePages();
    assert.equal(outcome({ pages }), 'held');
    assert.deepEqual(placesOf({ pages }), []);
  });

  it('R1: is never proven when the page words print its code again in a sentence', () => {
    const pages = extraLine('See line', TARGET);
    assert.deepEqual(placesOf({ pages }).filter((place) => place.sourceMethod === T1_BLANK_PROOF), []);
  });

  it('stays held with digits in its amount place that no rule reads', () => {
    const pages = tablePages({ local: { left: FORM_NAME, cell: '12-34' } });
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });
});

describe('a line that could hold a number stays held (#1202, adversarial)', () => {
  const amountPastRow = (): PageWords[] =>
    tablePages(GROUP_A).map((page) => ({
      ...page,
      words: [...page.words, { text: '45.00', line: 'p1-l3', boxX: 0.82, boxY: LINE_STEP * 4, boxWidth: 0.035, boxHeight: LINE_HEIGHT, confidence: null }],
    }));
  const cases: [string, () => PageWords[]][] = [
    ['the row number out of line with the others', () => tablePages({ local: { left: FORM_NAME, rowX: ROW_X - 3 * CHARACTER }, text: { left: FORM_NAME } })],
    ['a handwritten amount only the page words read', () => tablePages({ local: { left: FORM_NAME, cell: '45' }, text: { left: FORM_NAME } })],
    ['faint digits only the page text read', () => tablePages({ local: { left: FORM_NAME }, text: { left: FORM_NAME, cell: '45' } })],
    ['a zero on both readings', () => tablePages({ local: { left: FORM_NAME, cell: '0.00' } })],
    ['several amounts in the region', () => tablePages({ local: { left: FORM_NAME, cell: '1,200.00 300.00' } })],
    ['an amount after the row number, in the next column', amountPastRow],
    ['the readings disagree on the name', () => tablePages({ local: { left: FORM_NAME }, text: { left: '5000-D7' } })],
    ['the name before the code on the page text only', () => tablePages({ local: {}, text: { left: FORM_NAME } })],
    ['another number before the code on the page words only', () => tablePages({ local: { left: `${FORM_NAME} 45` }, text: { left: FORM_NAME } })],
    ['a lone point in the region', () => tablePages({ local: { left: FORM_NAME, leaders: false, cell: '.' } })],
  ];
  for (const [why, pagesOf] of cases) {
    it(`with ${why}`, () => {
      const pages = pagesOf();
      assert.notEqual(outcome({ pages }), 'blank');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }

  // the code named in a sentence is no row: it ends as it does on main, never by a proof
  it('on the French form, a code named after "ligne"', () => {
    const pages = tablePages({ local: { left: `${FORM_NAME} ligne` } });
    assert.equal(outcome({ pages }), outcome({ pages, layout: false }));
    assert.deepEqual(placesOf({ pages }).filter((place) => place.sourceMethod === T1_BLANK_PROOF), []);
  });

  it('with no tax year read, or one held', () => {
    const pages = tablePages(GROUP_A);
    for (const read of [[], [yearFact('2024', 'Check the year.')]]) {
      assert.equal(outcome({ pages, read }), 'held', JSON.stringify(read));
      assert.deepEqual(placesOf({ pages, read }), []);
    }
  });

  it('with a value already read for the line', () => {
    const pages = tablePages(GROUP_A);
    const valued: CheckedFact = { ...yearFact(), fieldName: `t1.line_${TARGET}`, extractedValue: '45.00' };
    assert.equal(outcome({ pages, read: [...READ, valued] }), 'held');
    assert.deepEqual(placesOf({ pages, read: [...READ, valued] }), []);
  });

  // group C, and #1213's 48200 shape: a row read for the code on another page, a zero too, is never
  // overruled by a blank
  for (const amount of ['1,234.56', '0.00']) {
    it(`with the code read as ${amount} on another page`, () => {
      const [page] = tablePages(GROUP_A);
      const other: PageWords = {
        pageNumber: 2,
        words: [
          ...sentence('Some words', CODE_X).map(([text, x, width]) => ({ text, line: 'p2-l0', boxX: x / THOUSANDTHS, boxY: 0.02, boxWidth: width / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null })),
          { text: TARGET, line: 'p2-l0', boxX: 0.6, boxY: 0.02, boxWidth: CODE_WIDTH / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null },
          { text: amount, line: 'p2-l0', boxX: 0.7, boxY: 0.02, boxWidth: 0.056, boxHeight: LINE_HEIGHT, confidence: null },
        ],
        text: `Some words ${TARGET} ${amount}`,
        blocks: [TABLE],
      };
      assert.notEqual(outcome({ pages: [page, other] }), 'blank');
      assert.deepEqual(placesOf({ pages: [page, other] }), []);
    });
  }
});

// #1202 (group B): an amount line beside the target that both readings print with one amount and
// its own row number, another than ours, is that row's. Made-up rows: the neighbour has no list code
describe('an amount line beside a proven blank on its own numbered row lets it be blank (#1202, group B)', () => {
  // type Numbered = { code?: string; label?: string; cell?: string; row?: string; y?: number };
  type Numbered = { code?: string; label?: string; cell?: string; row?: string; y?: number; rowX?: number };
  const NEIGHBOUR: Numbered = { label: 'Amount for other', cell: '1,234.56', row: '121' };
  const lineOf = ({ code, label = LABEL, cell = '', row = '', rowX = ROW_X }: Numbered): Put[] => [
    ...sentence(label, CODE_X),
    ...(code === undefined ? [] : [[code, 600, CODE_WIDTH] as Put, [LEADERS, LEADER_X, CHARACTER * LEADERS.length] as Put]),
    ...(cell === '' ? [] : sentence(cell, 700)),
    // ...(row === '' ? [] : [[row, ROW_X, CHARACTER * row.length] as Put]),
    ...(row === '' ? [] : [[row, rowX, CHARACTER * row.length] as Put]),
  ];
  const textOf = ({ code, label = LABEL, cell = '', row = '' }: Numbered): string =>
    [label, code ?? '', code === undefined ? '' : LEADERS, cell, row].filter((part) => part !== '').join(' ');
  // the rows 118 to 123, the neighbour as 121 below the target; `text` overrides the neighbour's page text
  const numbered = (neighbour: Numbered = NEIGHBOUR, text: Numbered = neighbour, targetLabel = LABEL): PageWords[] => {
    const rows: Numbered[] = [
      { code: ROW_CODES[0], row: '118' },
      { code: ROW_CODES[1], row: '119' },
      { code: TARGET, row: '120', label: targetLabel },
      neighbour,
      { code: ROW_CODES[3], row: '122' },
      { code: ROW_CODES[4], row: '123' },
    ];
    const texts = rows.map((row) => (row === neighbour ? text : row));
    const words = [sentence(TITLE, CODE_X), ...rows.map(lineOf)].flatMap((printed, at) =>
      printed.map(([word, x, width]) => ({
        text: word,
        line: `p1-l${at}`,
        boxX: x / THOUSANDTHS,
        boxY: LINE_STEP * (at + 1) + (at === 4 ? (neighbour.y ?? 0) : 0),
        boxWidth: width / THOUSANDTHS,
        boxHeight: LINE_HEIGHT,
        confidence: null,
      })),
    );
    const pageText = [TITLE, ...texts.map(textOf)].join('\n');
    return [{ pageNumber: 1, words, text: pageText, blocks: [TABLE] }];
  };

  for (const label of [LABEL, 'Add lines 130 to 136', `${LABEL} ${FORM_NAME}`]) {
    it(`is blank beside a row 121 with its one amount, label "${label}"`, () => {
      const pages = numbered(NEIGHBOUR, NEIGHBOUR, label);
      assert.equal(outcome({ pages }), 'blank');
      const [place] = placesOf({ pages });
      assert.equal(place?.sourceMethod, T1_BLANK_PROOF);
      assert.equal(place?.proof?.checks.besideRowNumber, true);
      assert.deepEqual(heldRows({ pages }), []);
    });
  }

  it('is held without the page layout, as on main (control)', () => {
    const pages = numbered();
    assert.equal(outcome({ pages, layout: false }), 'held');
    assert.equal(heldRows({ pages, layout: false }).length, 1);
  });

  const cases: [string, Numbered, Numbered][] = [
    ['no row number of its own on either reading', { ...NEIGHBOUR, row: '' }, { ...NEIGHBOUR, row: '' }],
    ['our own row number', { ...NEIGHBOUR, row: '120' }, { ...NEIGHBOUR, row: '120' }],
    ['two amounts', { ...NEIGHBOUR, cell: '1,234.56 300.00' }, { ...NEIGHBOUR, cell: '1,234.56 300.00' }],
    ['its row number on the page words only', NEIGHBOUR, { ...NEIGHBOUR, row: '' }],
    ['its row number on the page text only', { ...NEIGHBOUR, row: '' }, NEIGHBOUR],
    ['its amount on the page text only', { ...NEIGHBOUR, cell: '' }, NEIGHBOUR],
    ['its amount on the page words only', NEIGHBOUR, { ...NEIGHBOUR, cell: '' }],
    ['another row number on the page text', NEIGHBOUR, { ...NEIGHBOUR, row: '125' }],
    ['the amount within our row’s band', { ...NEIGHBOUR, y: -0.006 }, NEIGHBOUR],
    ['its row number out of the row column on the page words', { ...NEIGHBOUR, rowX: ROW_X + 6 * CHARACTER }, NEIGHBOUR],
    ['two amounts on the page text only', NEIGHBOUR, { ...NEIGHBOUR, cell: '1,234.56 300.00' }],
  ];
  for (const [why, neighbour, text] of cases) {
    it(`keeps the line held beside an amount line with ${why}`, () => {
      const pages = numbered(neighbour, text);
      assert.notEqual(outcome({ pages }), 'blank');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }

  // 12-06: a subtotal the form carries to the next column prints one amount twice
  it('is blank beside a row 121 printing its one amount twice', () => {
    const carried = { ...NEIGHBOUR, cell: '1,234.56 1,234.56' };
    assert.equal(outcome({ pages: numbered(carried) }), 'blank');
  });

  // 12-06: our label wrapped onto a line of words alone on the page words, printed on our line by the
  // page text, so the text's neighbour is the numbered line past it
  const WRAPPED = 'of the line above';
  const wrapped = (neighbour: Numbered = NEIGHBOUR, text: Numbered = neighbour): PageWords[] => {
    const rows: Numbered[] = [
      { code: ROW_CODES[0], row: '118' },
      { code: ROW_CODES[1], row: '119' },
      { code: TARGET, row: '120' },
      { label: WRAPPED },
      neighbour,
      { code: ROW_CODES[3], row: '122' },
      { code: ROW_CODES[4], row: '123' },
    ];
    const words = [sentence(TITLE, CODE_X), ...rows.map(lineOf)].flatMap((printed, at) =>
      printed.map(([word, x, width]) => ({ text: word, line: `p1-l${at}`, boxX: x / THOUSANDTHS, boxY: LINE_STEP * (at + 1), boxWidth: width / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null })),
    );
    const texts = rows.flatMap((row) => (row.label === WRAPPED ? [] : [row === neighbour ? text : row.code === TARGET ? { ...row, label: `${LABEL} ${WRAPPED}` } : row]));
    return [{ pageNumber: 1, words, text: [TITLE, ...texts.map(textOf)].join('\n'), blocks: [TABLE] }];
  };

  it('is blank beside a row 121 past our wrapped label', () => {
    const pages = wrapped();
    assert.equal(outcome({ pages }), 'blank');
    assert.equal(placesOf({ pages })[0]?.proof?.checks.besideRowNumber, true);
  });

  const wrappedCases: [string, Numbered, Numbered][] = [
    ['no row number of its own', { ...NEIGHBOUR, row: '' }, { ...NEIGHBOUR, row: '' }],
    ['two amounts', { ...NEIGHBOUR, cell: '1,234.56 300.00' }, { ...NEIGHBOUR, cell: '1,234.56 300.00' }],
    ['another row number on the page text', NEIGHBOUR, { ...NEIGHBOUR, row: '125' }],
  ];
  for (const [why, neighbour, text] of wrappedCases) {
    it(`keeps the line held past our wrapped label beside an amount line with ${why}`, () => {
      const pages = wrapped(neighbour, text);
      assert.notEqual(outcome({ pages }), 'blank');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }
});

// 12-06: claude-local reads the whole page picture and measures no box, so its blocks carry none
const BOXLESS = [{ kind: 'text', text: 'Read from the page picture', box: null }];
describe('a page read with box-less blocks proves a blank from the page words’ lines (12-06)', () => {
  it('keeps box-less blocks from the words file', () => {
    const file = { pageNumber: 1, words: [], text: 'Some text', blocks: [...BOXLESS, { kind: 'text', text: 'measured', box: TABLE.box }] };
    const page = parsePageWordsFile(new TextEncoder().encode(JSON.stringify(file)));
    assert.deepEqual(page?.blocks?.map((block) => block.box), [null, TABLE.box]);
  });

  it('is blank, its layout from the page words', () => {
    const pages = tablePages({ ...GROUP_A, blocks: BOXLESS });
    assert.equal(pageLayoutOf(pages).get(1)?.fromWords, true);
    assert.equal(outcome({ pages }), 'blank');
    assert.equal(placesOf({ pages })[0]?.sourceMethod, T1_BLANK_PROOF);
  });

  it('keeps a measured block’s layout over the page words', () => {
    const pages = tablePages({ ...GROUP_A, blocks: [TABLE, ...BOXLESS] });
    assert.equal(pageLayoutOf(pages).get(1)?.fromWords, undefined);
  });

  it('has no layout with no block, or with no page text', () => {
    assert.equal(pageLayoutOf(tablePages({ ...GROUP_A, blocks: [] })).has(1), false);
    assert.equal(pageLayoutOf(tablePages({ ...GROUP_A, blocks: BOXLESS }).map((page) => ({ ...page, text: '' }))).has(1), false);
  });

  const cases: [string, Table][] = [
    ['R1: the page words print the name after the code, the page text before it', { local: { right: FORM_NAME }, text: { left: FORM_NAME } }],
    ['R1: the page words miss the row number', { local: { left: FORM_NAME, row: '' }, text: { left: FORM_NAME } }],
    ['R3: a hidden word in the region', { ...GROUP_A, hidden: [['45', 700, 14]] }],
    ['R4: the page text prints another row number', { local: { left: FORM_NAME }, text: { left: FORM_NAME, row: '121' } }],
    ['R4: the page text misses the name before the code', { local: { left: FORM_NAME }, text: {} }],
    ['R5: no leaders and no amount in the column', { local: { left: FORM_NAME, leaders: false } }],
    ['an amount only the page words read', { local: { left: FORM_NAME, cell: '45' }, text: { left: FORM_NAME } }],
    ['faint digits only the page text read', { local: { left: FORM_NAME }, text: { left: FORM_NAME, cell: '45' } }],
  ];
  for (const [why, table] of cases) {
    it(`holds the line: ${why}`, () => {
      const pages = tablePages({ ...table, blocks: BOXLESS });
      assert.equal(outcome({ pages }), 'held');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }
});

// 12-06: as a plain form name ("T1206") is a word of the label (#1158), so is one with its edition in
// brackets or a dotted part's number; held on main
describe('a form’s name with its edition or a dotted part before the code (12-06)', () => {
  for (const name of ['T2038(IND)', 'XII.2']) {
    it(`is blank with "${name}" printed before the code, as with a plain form name`, () => {
      const pages = tablePages({ local: { left: name } });
      assert.equal(outcome({ pages }), 'blank');
      assert.equal(outcome({ pages }), outcome({ pages: tablePages({ local: { left: 'T1206' } }) }));
    });
  }

  for (const left of ['12.50', 'T2038(IND) 12.50', 'XII.2 45.00']) {
    it(`stays held with an amount before the code: "${left}"`, () => {
      const pages = tablePages({ local: { left } });
      assert.notEqual(outcome({ pages }), 'blank');
      assert.deepEqual(placesOf({ pages }), []);
    });
  }
});

describe('the page text’s markdown bold is no word of the form (12-06)', () => {
  // held on main: "$500**)" was no bracketed sum of the form's
  it('is blank with the form’s bracketed sum in bold, as without', () => {
    const left = '(maximum $500)';
    const pages = tablePages({ local: { left }, text: `**${LABEL}** (**maximum $500**) ${TARGET} ${LEADERS} **${RUN[2]}**` });
    assert.equal(outcome({ pages }), 'blank');
    assert.equal(outcome({ pages }), outcome({ pages: tablePages({ local: { left } }) }));
  });

  it('stays held with a bold amount only the page text read', () => {
    const pages = tablePages({ local: { left: FORM_NAME }, text: `${LABEL} ${FORM_NAME} ${TARGET} ${LEADERS} **45.00** ${RUN[2]}` });
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });
});

// 12-06: the form prints "+" or "=" in a column beside its amounts; a row that subtracts prints "-" there
describe('a lone minus in the form’s operator column (12-06)', () => {
  const OPERATORS = { [ROW_CODES[0]]: '+', [ROW_CODES[3]]: '=' };
  it('is blank', () => {
    assert.equal(outcome({ pages: tablePages({ local: { left: FORM_NAME, cell: '-' }, cells: OPERATORS }) }), 'blank');
  });

  it('stays held with no operator in that column', () => {
    const pages = tablePages({ local: { left: FORM_NAME, cell: '-' } });
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });

  it('stays held with digits after the minus', () => {
    const pages = tablePages({ local: { left: FORM_NAME, cell: '- 45' }, cells: OPERATORS });
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });

  // #1278 review (i): the operators must stand in the minus's own column, on rows that print a listed code
  const moved = (pages: PageWords[], x: number): PageWords[] =>
    pages.map((page) => ({ ...page, words: page.words.map((word) => (/^[+=]$/.test(word.text) ? { ...word, boxX: x / THOUSANDTHS } : word)) }));
  it('stays held with the operators in another column', () => {
    const pages = moved(tablePages({ local: { left: FORM_NAME, cell: '-' }, cells: OPERATORS }), 300);
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
    // control: the same move within the column is still blank
    assert.equal(outcome({ pages: moved(tablePages({ local: { left: FORM_NAME, cell: '-' }, cells: OPERATORS }), 681) }), 'blank');
  });

  // #1278 re-review S4: the minus's own line is never its witness, even with a "+" in its column there
  it('stays held with the only "+" on the minus’s own line', () => {
    const [page] = tablePages({ local: { left: FORM_NAME, cell: '-' } });
    const minus = page.words.find((word) => word.text === '-');
    assert.ok(minus !== undefined);
    const plus = { ...minus, text: '+', boxX: minus.boxX + minus.boxWidth / 2 };
    const pages = [{ ...page, words: [...page.words, plus] }];
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });

  it('stays held with a "+" in that column only on a line with no listed code', () => {
    const [page] = tablePages({ local: { left: FORM_NAME, cell: '-' } });
    const plus = { text: '+', line: 'p1-l0', boxX: 680 / THOUSANDTHS, boxY: LINE_STEP, boxWidth: CHARACTER / THOUSANDTHS, boxHeight: LINE_HEIGHT, confidence: null };
    const pages = [{ ...page, words: [...page.words, plus] }];
    assert.notEqual(outcome({ pages }), 'blank');
    assert.deepEqual(placesOf({ pages }), []);
  });
});

// #1278 review S2: on a box-less page the block is the code's own page-word line, so R2 always holds there.
// The text witness (R4) is what stands between a disagreeing page text and a blank
describe('on a box-less page R2 checks nothing, and R4 alone holds a line the page text disagrees on (#1278)', () => {
  const NARROW = [{ kind: 'table', text: '', box: { boxX: 0.03, boxY: 0.01, boxWidth: 0.2, boxHeight: 0.2 } }];
  it('a measured block that misses the region holds the line (R2), the same page box-less is blank', () => {
    assert.equal(outcome({ pages: tablePages({ ...GROUP_A, blocks: NARROW }) }), 'held');
    const pages = tablePages({ ...GROUP_A, blocks: BOXLESS });
    assert.equal(outcome({ pages }), 'blank');
    assert.equal(placesOf({ pages })[0]?.proof?.checks.block, true);
  });

  it('box-less, only the page text’s row number differs: held by R4 alone', () => {
    const pages = tablePages({ local: { left: FORM_NAME }, text: { left: FORM_NAME, row: '121' }, blocks: BOXLESS });
    assert.equal(outcome({ pages }), 'held');
    assert.deepEqual(placesOf({ pages }), []);
  });
});


