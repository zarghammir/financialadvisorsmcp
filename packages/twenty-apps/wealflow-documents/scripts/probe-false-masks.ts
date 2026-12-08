import { gateRequest } from '../src/sin-gate/gate.ts';
import { SIN_TOKEN } from '../src/sin-gate/sin-rule.ts';
import { type PageWord, sinWordIndexes } from '../src/sin-gate/views.ts';

// #572, #744: how often a SIN-free T1 or NOA page loses a number to the SIN gate, as page words (what
// the redactor blacks out, laid out two ways) and as an outside call's text body. The pages are made
// here from seeded labels, line codes and amounts in the ways a form prints them; every mask is false.
// Run from the app: node scripts/probe-false-masks.ts

const PAGES = 400;
const ROWS = 24;

const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const LABELS = [
  ['Employment', 'income'], ['Interest', 'and', 'other', 'investment', 'income'], ['Total', 'income'],
  ['RRSP', 'deduction'], ['Net', 'income'], ['Taxable', 'income'], ['Total', 'payable'],
  ['Total', 'credits'], ['Refund'], ['Balance', 'owing'], ['Federal', 'tax'], ['CPP', 'contributions'],
];

// One amount as a form prints it: grouped with cents, plain, cents in their own box, French groups,
// whole dollars, with a dollar sign. Each inner list is one table cell, split into words.
const amountCells = (random: () => number): string[][] => {
  const dollars = Math.floor(10 ** (random() * 6.5));
  const cents = String(Math.floor(random() * 100)).padStart(2, '0');
  const grouped = dollars.toLocaleString('en-CA');
  const french = dollars.toLocaleString('fr-CA').split(/\s/);
  switch (Math.floor(random() * 6)) {
    case 0: return [[`${grouped}.${cents}`]];
    case 1: return [[`${dollars}.${cents}`]];
    case 2: return [[String(dollars)], [cents]];
    case 3: return [[...french.slice(0, -1), `${french[french.length - 1]},${cents}`]];
    case 4: return [[String(dollars)]];
    default: return [[`$${grouped}.${cents}`]];
  }
};

// #754: whole dollars with a mark stuck on or beside, the shapes the new edge, lone-mark and money
// rules read
const markedAmountCells = (random: () => number): string[][] => {
  const dollars = String(Math.floor(10 ** (random() * 6.5)));
  const shapes = [[`(${dollars})`], [`${dollars}*`], [`[${dollars}]`], [':', dollars], ['*', dollars], [`"${dollars}"`]];
  return [shapes[Math.floor(random() * shapes.length)]];
};
const moneyAmountCells = (random: () => number): string[][] => {
  const dollars = String(Math.floor(10 ** (random() * 6.5)));
  const shapes = [['$', dollars], [dollars, '$'], [`$${dollars}`], [`${dollars}$`], [dollars, 'CAD'], [dollars, '%']];
  return [shapes[Math.floor(random() * shapes.length)]];
};

type Kind = 'T1' | 'NOA' | 'T1, label alone' | 'T1, marks and footnotes' | 'T1, money beside';

// A T1 row's cells: label, five-digit line code, amount. A NOA row adds a CR or DR, or is a year or a date.
const row = (random: () => number, kind: Kind): string[][] => {
  const label = LABELS[Math.floor(random() * LABELS.length)];
  const code = String(10000 + Math.floor(random() * 90000));
  if (kind === 'T1, marks and footnotes') return [label, [code], ...markedAmountCells(random)];
  if (kind === 'T1, money beside') return [label, [code], ...moneyAmountCells(random)];
  if (kind !== 'NOA') return [label, [code], ...amountCells(random)];
  const shape = Math.floor(random() * 4);
  if (shape === 0) return [label, ...amountCells(random), [random() < 0.5 ? 'CR' : 'DR']];
  if (shape === 1) return [['Tax', 'year'], [String(2015 + Math.floor(random() * 11))]];
  if (shape === 2) return [['Date', 'issued'], [`${2020 + Math.floor(random() * 6)}-0${1 + Math.floor(random() * 9)}-1${Math.floor(random() * 10)}`]];
  return [label, [code], ...amountCells(random)];
};

// even: every word 100px wide and 20px apart, so no gap reads as a table column (a page's worst case).
// columns: each word as wide as its text, one character apart inside a cell, each cell its own column.
// text: as the gate reads a text body, made-up boxes with no gaps; with column gaps read, this is
// what the unlabelled two-piece rule would mask in text if it were added there.
type Layout = 'even' | 'columns' | 'text';

const CHARACTER_PX = 10;
const COLUMN_PX = 260;

// #734: `ownLineIds` gives every word its own line id, as a reader that split each box would, so
// the page is read by its rows of boxes; `slope` tilts the page (a photo) by that many px a px.
type Reading = { ownLineIds?: boolean; slope?: number };

const pageWords = (rows: string[][][], layout: Layout, { ownLineIds = false, slope = 0 }: Reading = {}): PageWord[] =>
  rows.flatMap((cells, lineIndex) => {
    let wordIndex = 0;
    return cells.flatMap((cell, cellIndex) => {
      let left = cellIndex * COLUMN_PX;
      return cell.map((text) => {
        const box = (): readonly [number, number, number, number] => {
          if (layout === 'text') return [wordIndex, lineIndex, wordIndex + 1, lineIndex + 1];
          const width = layout === 'even' ? 100 : [...text].length * CHARACTER_PX;
          const at = layout === 'even' ? wordIndex * 120 : left;
          left += width + CHARACTER_PX;
          const top = lineIndex * 20 + Math.round(slope * at);
          return [at, top, at + width, top + 12];
        };
        const line = ownLineIds ? `l${lineIndex}-${wordIndex}` : `l${lineIndex}`;
        const word = { id: `w${lineIndex}-${wordIndex}`, text, line, box: box() };
        wordIndex += 1;
        return word;
      });
    });
  });

const rowsMarkedOnPage = (rows: string[][][], layout: Layout, reading?: Reading): number => {
  const words = pageWords(rows, layout, reading);
  const marked = [...sinWordIndexes(words)].filter((index) => words[index].text !== SIN_TOKEN);
  return new Set(marked.map((index) => words[index].id.split('-')[0])).size;
};

const maskedRunsInText = (rows: string[][][]): number => {
  const content = rows.map((cells) => cells.flat().join(' ')).join('\n');
  const gated = gateRequest(
    { requestId: 'probe', destination: 'mistral', path: '/v1/chat/completions', body: { model: 'mistral-small-latest', messages: [{ role: 'user', content }] } },
    { info: () => undefined },
  );
  // the identification row's SIN token was in the content already
  return (gated.body ?? '').split(SIN_TOKEN).length - content.split(SIN_TOKEN).length;
};

const SEEDS: Record<Kind, number> = {
  T1: 5721,
  NOA: 5722,
  'T1, label alone': 5723,
  'T1, marks and footnotes': 7541,
  'T1, money beside': 7542,
};
// a footnote or a person's number on the label: the window's worst case once it no longer ends it (#754)
const FOOTNOTE_LABELS = [['SIN¹'], ['SIN', '(1)'], ['SIN', 'of', 'spouse', '2:']];

const main = (): void => {
  console.log(`False masks on SIN-free synthetic pages (${PAGES} pages of ${ROWS} rows each, seeded); count (pages with any)`);
  console.log(
    '| Pages | Amount rows | Page, even spacing: rows | Page, table columns: rows | Text body: runs | Text body if two unlabelled pieces joined: rows | Page, even, a line id per word: rows | Page, columns, a line id per word: rows | Page, even, tilted 1 in 50: rows |',
  );
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const kind of ['T1', 'NOA', 'T1, label alone', 'T1, marks and footnotes', 'T1, money beside'] as const) {
    const random = seededRandom(SEEDS[kind]);
    const totals = {
      even: [0, 0],
      columns: [0, 0],
      text: [0, 0],
      textIfJoined: [0, 0],
      evenOwnIds: [0, 0],
      columnsOwnIds: [0, 0],
      evenTilted: [0, 0],
    };
    const add = (total: number[], count: number): void => {
      total[0] += count;
      if (count > 0) total[1] += 1;
    };
    for (let page = 0; page < PAGES; page += 1) {
      // the identification row first: as the gate leaves it, a SIN label then the token; "label
      // alone" is a page that prints the label with no SIN after it, the label window's worst case
      const label = page % 2 === 0 ? ['Social', 'insurance', 'number'] : ['SIN'];
      const identification =
        kind === 'T1, label alone'
          ? [label]
          : kind === 'T1, marks and footnotes'
            ? [FOOTNOTE_LABELS[page % FOOTNOTE_LABELS.length]]
            : [label, [SIN_TOKEN]];
      const rows = [identification, ...Array.from({ length: ROWS - 1 }, () => row(random, kind))];
      add(totals.even, rowsMarkedOnPage(rows, 'even'));
      add(totals.columns, rowsMarkedOnPage(rows, 'columns'));
      add(totals.text, maskedRunsInText(rows));
      add(totals.textIfJoined, rowsMarkedOnPage(rows, 'text'));
      add(totals.evenOwnIds, rowsMarkedOnPage(rows, 'even', { ownLineIds: true }));
      add(totals.columnsOwnIds, rowsMarkedOnPage(rows, 'columns', { ownLineIds: true }));
      add(totals.evenTilted, rowsMarkedOnPage(rows, 'even', { slope: 1 / 50 }));
    }
    const cell = ([count, pages]: number[]): string => `${count} (${pages}/${PAGES})`;
    console.log(
      `| ${kind} | ${PAGES * (ROWS - 1)} | ${cell(totals.even)} | ${cell(totals.columns)} | ${cell(totals.text)} | ${cell(totals.textIfJoined)} | ${cell(totals.evenOwnIds)} | ${cell(totals.columnsOwnIds)} | ${cell(totals.evenTilted)} |`,
    );
  }
};

main();
