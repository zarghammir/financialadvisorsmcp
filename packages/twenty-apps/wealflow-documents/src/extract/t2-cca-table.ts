import CCA_FILE from './codes/t2-cca-table.json' with { type: 'json' };
import { type CheckedFact } from './check-facts.ts';
import { type DocumentWord, type DocumentWords } from './document-words.ts';
import { documentLocale, money, stripChars } from './normalise-money.ts';
import { pythonStrip } from './python-text.ts';
import { barrier, boxOf, centsForm, EDGE, ROW_FIELD_PREFIX, t2FormPages, type T2RowFacts, t2RowFacts } from './t2-rows.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';

// Schedule 8's class table (Part 2) read as rows, with no model: one row a class, one fact a cell,
// named by the column's printed code. The form's codes and headings are the settings entry
// (codes/t2-cca-table.json); README, "Schedule 8's class table", has the rules.

type ColumnKind = 'money' | 'rate';
type TableColumn = { code: string; kind: ColumnKind; name: string };
export type CcaTableSettings = { schedule: string; classColumn: { code: string; name: string }; columns: TableColumn[] };

const KINDS: ReadonlySet<string> = new Set(['money', 'rate']);
const CODE = /^\d{3}$/;

export const parseCcaSettings = (file: unknown): CcaTableSettings => {
  const settings = file as CcaTableSettings;
  const codes = [settings.classColumn?.code, ...(settings.columns ?? []).map((column) => column.code)];
  if (typeof settings.schedule !== 'string' || !Array.isArray(settings.columns) || settings.columns.length === 0) throw new Error('cca_settings_shape');
  if (!codes.every((code) => typeof code === 'string' && CODE.test(code)) || new Set(codes).size !== codes.length) throw new Error('cca_settings_codes');
  if (!settings.columns.every((column) => KINDS.has(column.kind) && typeof column.name === 'string' && column.name !== '')) throw new Error('cca_settings_columns');
  return settings;
};

export const CCA_TABLE: CcaTableSettings = parseCcaSettings(CCA_FILE);

export const CCA_HOLDS = {
  columnsNotKnown: 'Schedule 8’s table prints no column numbers above its codes here, so this amount’s column isn’t certain. Check its column on the page.',
  classNotKnown: 'This amount is in Schedule 8’s class table, but its row’s class couldn’t be found for sure. Check its class on the page.',
  acrossColumns: 'This amount is printed across two of Schedule 8’s columns. Check its column on the page.',
  offCode: 'This amount isn’t printed under its column’s code, so its column isn’t certain. Check its column on the page.',
  twoInColumn: 'Two amounts are printed in one of Schedule 8’s columns on this row. Check which one is the class’s.',
  notReadable: 'This amount couldn’t be read for sure. Check it on the page.',
  readTwice: 'This class is printed on two rows of Schedule 8’s table. Check which row is the class’s.',
} as const;

// CRA's class numbers: 1 to 2 digits, a decimal part ("10.1", "14.1") or a letter ("1b")
const CLASS = /^\d{1,2}(?:\.\d{1,2})?[a-z]?$/i;
const COLUMN_NUMBER = /^\d{1,2}$/;
const RATE = /^\d{1,3}(?:\.\d+)?%?$/;
const GROUP = /^\d{3}(?:[.,]\d{1,2})?\)?$/;
const LETTER = /\p{L}/u;
const HUNDRED = 10 ** 2;
// how far, in characters, a code may sit off its column number and still be printed the same way
const ALIGN_SLACK = 1 / 3;

type Column = { code: string | null; center: number; left: number; right: number };
// certain: every column of the block is known, coded or not, from the column numbers printed above.
// leftPrinted, rightPrinted: the headings may be printed at that side of each column, not centred
type Block = { columns: Column[]; classAt: number; certain: boolean; leftPrinted: boolean; rightPrinted: boolean; character: number };
type Cell = { words: DocumentWord[]; column: number | undefined };
type Row = { classText: string | null; cells: Cell[]; page: number };

const right = (word: DocumentWord): number => word.boxX + word.boxWidth;
const center = (word: DocumentWord): number => word.boxX + word.boxWidth / 2;
const edgeless = (word: DocumentWord): string => stripChars(word.text, EDGE);
const hasDigit = (text: string): boolean => /\d/.test(text);
const byX = (words: readonly DocumentWord[]): DocumentWord[] => [...words].sort((left, other) => left.boxX - other.boxX);

// a line of the table's codes: three or more of the settings' and no number but a code, a note's or a
// column's. A code the settings don't list is a column too (another edition's), never read.
const headerCodes = (words: readonly DocumentWord[], barred: ReadonlySet<string>, known: ReadonlySet<string>): DocumentWord[] | undefined => {
  if (words.some((word) => barrier(word, barred))) return undefined;
  const codes = words.filter((word) => CODE.test(edgeless(word)));
  if (codes.filter((word) => known.has(edgeless(word))).length < 3 || new Set(codes.map(edgeless)).size !== codes.length) return undefined;
  if (words.some((word) => hasDigit(word.text) && !CODE.test(edgeless(word)) && !COLUMN_NUMBER.test(edgeless(word)))) return undefined;
  return byX(codes);
};

// the form's column numbers, "1 2 3 … 8", one over each column: three or more in a row, and nothing else
const columnNumbers = (words: readonly DocumentWord[]): DocumentWord[] | undefined => {
  const sorted = byX(words);
  if (sorted.length < 3 || !sorted.every((word) => COLUMN_NUMBER.test(edgeless(word)))) return undefined;
  return sorted.every((word, index) => index === 0 || Number(edgeless(word)) === Number(edgeless(sorted[index - 1])) + 1) ? sorted : undefined;
};

// each code under one column number, nearer it than half the way to the next one: then every column,
// coded or not, is known by its number. Otherwise only the coded ones are, and the block is not certain.
const blockOf = (codes: readonly DocumentWord[], numbers: readonly DocumentWord[] | undefined, classCode: string): Block => {
  const characterOf = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
  const character = codes.reduce((sum, word) => sum + characterOf(word), 0) / codes.length;
  const coded = (): Block => {
    const columns = codes.map((word) => ({ code: edgeless(word), center: center(word), left: word.boxX, right: right(word) }));
    return { columns, classAt: columns.findIndex((column) => column.code === classCode), certain: false, leftPrinted: false, rightPrinted: false, character };
  };
  if (numbers === undefined) return coded();
  const centers = numbers.map(center);
  const reach = (index: number): number =>
    Math.min(...[centers[index] - (centers[index - 1] ?? -Infinity), (centers[index + 1] ?? Infinity) - centers[index]]) / 2;
  const columns: Column[] = numbers.map((word) => ({ code: null, center: center(word), left: word.boxX, right: right(word) }));
  const offsets: number[][] = [];
  for (const code of codes) {
    const index = centers.reduce((best, at, current) => (Math.abs(at - center(code)) < Math.abs(centers[best] - center(code)) ? current : best), 0);
    if (columns[index].code !== null || Math.abs(centers[index] - center(code)) >= reach(index)) return coded();
    columns[index] = { ...columns[index], code: edgeless(code) };
    const number = numbers[index];
    offsets.push([code.boxX - number.boxX, center(code) - center(number), right(code) - right(number)].map((offset) => Math.abs(offset) / characterOf(code)));
  }
  // codes as wide as their numbers, or lined up no one way, leave every way possible
  const fits = [0, 1, 2].map((way) => offsets.every((offset) => offset[way] <= ALIGN_SLACK));
  const [leftPrinted, , rightPrinted] = fits.some(Boolean) ? fits : [true, true, true];
  return { columns, classAt: columns.findIndex((column) => column.code === classCode), certain: true, leftPrinted, rightPrinted, character };
};

// a number's column if the headings are printed at the right of each column (found by its right end),
// or at the left (by its left end), a character either way
const byRightEnd = (x1: number, { columns, character }: Block): number =>
  columns.findIndex((column, at) => (at === 0 || columns[at - 1].right + character < x1) && (at === columns.length - 1 || x1 <= column.right + character));
const byLeftEnd = (x0: number, { columns, character }: Block): number =>
  columns.findIndex((column, at) => (at === 0 || column.left - character <= x0) && (at === columns.length - 1 || x0 < columns[at + 1].left - character));

// a number's words: a digit word and the groups printed right after it, less than a character apart
const numbers = (words: readonly DocumentWord[]): DocumentWord[][] => {
  const out: DocumentWord[][] = [];
  for (const word of byX(words)) {
    if (!hasDigit(word.text)) continue;
    const last = out[out.length - 1];
    const before = last?.[last.length - 1];
    const character = before === undefined ? 0 : before.boxWidth / Math.max([...before.text].length, 1);
    if (before !== undefined && GROUP.test(pythonStrip(word.text)) && word.boxX - right(before) < character) last.push(word);
    else out.push([word]);
  }
  return out;
};

// the column a number sits in: between its neighbours' centres. Money is printed flush right, so a
// number between two centres is the left column's; one reaching past both is across two, none.
const columnAt = (span: readonly DocumentWord[], columns: readonly Column[]): number | undefined => {
  const x0 = Math.min(...span.map((word) => word.boxX));
  const x1 = Math.max(...span.map(right));
  const index = columns.findIndex((_, at) => (at === 0 || columns[at - 1].center < x0) && (at === columns.length - 1 || x1 <= columns[at + 1].center));
  return index < 0 ? undefined : index;
};

export type CcaTableFacts = {
  facts: CheckedFact[];
  // cells stored, and of them held; class rows read; lines left out that print a number: words other
  // than a class (totals, notes), a hidden word; amounts in a column with no code; values showing a SIN
  cells: number;
  held: number;
  classRows: number;
  skippedLines: number;
  maskedLines: number;
  uncodedCells: number;
  sinShown: number;
};

const classKey = (text: string): string => text.toLowerCase().replace(/\./g, '_');

export const readCcaTable = (
  document: DocumentWords,
  { skipPages, settings = CCA_TABLE }: { skipPages?: ReadonlySet<number>; settings?: CcaTableSettings } = {},
): CcaTableFacts => {
  const { pages, barred, proof } = t2FormPages(document, { skipPages });
  const byCode = new Map(settings.columns.map((column) => [column.code, column]));
  const known = new Set([settings.classColumn.code, ...byCode.keys()]);
  const result: CcaTableFacts = { facts: [], cells: 0, held: 0, classRows: 0, skippedLines: 0, maskedLines: 0, uncodedCells: 0, sinShown: 0 };
  const named = new Set<string>();
  // the classes of the last block printing them, row by row, for a block that prints none
  let classes: Array<string | null> | null = null;
  let pageBefore: number | undefined;
  for (const { pageNumber, schedule, lines, english } of pages) {
    if (schedule !== settings.schedule) {
      classes = null;
      continue;
    }
    if (pageBefore !== undefined && pageNumber !== pageBefore + 1) classes = null;
    pageBefore = pageNumber;
    const heads = lines.map((words) => headerCodes(words, barred, known));
    for (const [index, codes] of heads.entries()) {
      if (codes === undefined) continue;
      let floor = index - 1;
      while (floor >= 0 && heads[floor] === undefined) floor -= 1;
      const numbered = lines.slice(floor + 1, index).reverse().map(columnNumbers).find((found) => found !== undefined);
      const block = blockOf(codes, numbered, settings.classColumn.code);
      let end = index + 1;
      while (end < lines.length && heads[end] === undefined) end += 1;
      const rows: Row[] = [];
      for (const words of lines.slice(index + 1, end)) {
        if (words.some((word) => barrier(word, barred))) {
          if (words.some((word) => hasDigit(word.text))) result.maskedLines += 1;
          continue;
        }
        if (words.some((word) => LETTER.test(word.text) && !CLASS.test(edgeless(word)))) {
          if (words.some((word) => hasDigit(word.text))) result.skippedLines += 1;
          continue;
        }
        if (columnNumbers(words) !== undefined) continue;
        const spans = numbers(words);
        if (spans.length === 0) continue;
        const cells = spans.map((span) => ({ words: span, column: columnAt(span, block.columns) }));
        if (block.classAt < 0) {
          rows.push({ classText: null, cells, page: pageNumber });
          continue;
        }
        const [first] = cells;
        const isClass = first.column === block.classAt && first.words.length === 1 && CLASS.test(edgeless(first.words[0]));
        rows.push({ classText: isClass ? edgeless(first.words[0]) : null, cells: isClass ? cells.slice(1) : cells, page: pageNumber });
      }
      if (block.classAt >= 0) classes = rows.map((row) => row.classText);
      else {
        // a block printing no class takes its rows' classes from the block before, row for row
        const matched = classes !== null && classes.length === rows.length ? classes : null;
        rows.forEach((row, at) => {
          row.classText = matched?.[at] ?? null;
        });
      }
      for (const row of rows) {
        if (row.classText !== null) result.classRows += 1;
        const counts = new Map<number, number>();
        for (const cell of row.cells) if (cell.column !== undefined) counts.set(cell.column, (counts.get(cell.column) ?? 0) + 1);
        for (const cell of row.cells) {
          // an amount across two columns is held under the nearest code, never left out
          const x0 = Math.min(...cell.words.map((word) => word.boxX));
          const x1 = Math.max(...cell.words.map(right));
          const middle = (x0 + x1) / 2;
          const nearest = block.columns
            .filter((column) => column.code !== null && byCode.has(column.code))
            .reduce<Column | undefined>((best, column) => (best === undefined || Math.abs(column.center - middle) < Math.abs(best.center - middle) ? column : best), undefined);
          // the column whose centre is nearest the cell's middle must be the one the cell was given:
          // a number printed at the left of its column can end before the next one's centre
          const nearestAt = block.columns.reduce((best, column, at) => (Math.abs(column.center - middle) < Math.abs(block.columns[best].center - middle) ? at : best), 0);
          // and so must every other way the headings could be printed
          const offLayout = (block.rightPrinted && byRightEnd(x1, block) !== cell.column) || (block.leftPrinted && byLeftEnd(x0, block) !== cell.column);
          const columnCode = cell.column === undefined ? (nearest?.code ?? null) : block.columns[cell.column].code;
          const column = columnCode === null ? undefined : byCode.get(columnCode);
          // a column the form prints no code for, one the settings don't list, or a second number in the
          // class column: never a line, counted
          if (column === undefined) {
            result.uncodedCells += 1;
            continue;
          }
          const raw = cell.words.map((word) => pythonStrip(word.text)).join(' ');
          const rate = stripChars(raw, '%', 'right');
          const value = column.kind === 'rate'
            ? RATE.test(raw) && Number(rate) <= HUNDRED ? rate : null
            : (() => {
                const parsed = money(raw, { locale: documentLocale(raw, proof || english) });
                return parsed === null ? null : centsForm(parsed);
              })();
          const shown = value ?? '';
          if (holdsSin(shown) || holdsSin(raw)) {
            result.sinShown += 1;
            continue;
          }
          const fieldName = row.classText === null
            ? `${ROW_FIELD_PREFIX}.schedule_${settings.schedule}_line_${column.code}`
            : `${ROW_FIELD_PREFIX}.schedule_${settings.schedule}_class_${classKey(row.classText)}_line_${column.code}`;
          const hold =
            cell.column === undefined ? CCA_HOLDS.acrossColumns
            : nearestAt !== cell.column || offLayout ? CCA_HOLDS.offCode
            : (counts.get(cell.column) ?? 0) > 1 ? CCA_HOLDS.twoInColumn
            : !block.certain ? CCA_HOLDS.columnsNotKnown
            : row.classText === null ? CCA_HOLDS.classNotKnown
            : value === null ? CCA_HOLDS.notReadable
            : named.has(fieldName) ? CCA_HOLDS.readTwice
            : null;
          if (hold === null) named.add(fieldName);
          result.cells += 1;
          if (hold !== null) result.held += 1;
          result.facts.push({
            fieldName,
            fieldLabel: row.classText === null ? column.name : `Class ${row.classText}: ${column.name}`,
            extractedValue: shown,
            pageNumber: row.page,
            ...boxOf(cell.words),
            confidence: null,
            holdReason: hold,
            column: { kind: 'own' },
          });
        }
      }
    }
  }
  return result;
};

// T2's rows (t2-rows.ts), and Schedule 8's class table beside them
export const t2RowsAndCcaTable = (
  document: DocumentWords,
  options: Parameters<typeof t2RowFacts>[1] = {},
): T2RowFacts & { ccaTable: Omit<CcaTableFacts, 'facts'> } => {
  const rows = t2RowFacts(document, options);
  const { facts, ...ccaTable } = readCcaTable(document, { skipPages: options.skipPages });
  return { ...rows, facts: [...rows.facts, ...facts], ccaTable };
};
