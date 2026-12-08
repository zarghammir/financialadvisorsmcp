// A second reading of a row, from the outside OCR's text of the page. The reader's words are exact
// about where a word sits but break an amount apart ("3,619|05 4B", "4,000004M", "1,282 2.00"), and the
// OCR's text of the same row is often clean. A row is found in that text by its printed line code, and
// the two readings are compared. The text only ever changes a row's hold or fills what the words could not
// read: an amount it supplies is always held for a person to check, never kept as clean.

export const SECOND_READING_HOLD =
  'The words on the page couldn’t be read here, so this amount comes from a second reading of the page picture. Check it on the page.';
export const SECOND_READING_DIFFERS_HOLD =
  'A second reading of the page picture read a different amount on this row. Check which is right on the page.';

export type RowAmount =
  // the code is on one line of the text, with this amount after it (digits only, two decimals)
  | { kind: 'amount'; value: string }
  // the code is on one line of the text and nothing is printed after it: an empty box
  | { kind: 'blank' }
  // not found, found more than once, or something else after it
  | { kind: 'unknown' };

const escaped = (code: string): string => code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// a line word right before the code, apart or glued to a formula word ("minus line 9945", "minusline 9945"):
// there the code names another line, it is not the row's own
const NAMES_LINE_BEFORE = /(?:\b|less|minus|plus|from|of|to|and|or|add|subtract|see|moins|de|du|des|et|ou|voir)(?:line|lines|ligne|lignes|box|boxes|case|cases)[\s:.#]*$/i;
// where the code is written in the line other than as a line it names, or -1
const ownPlace = (line: string, own: RegExp): number => {
  for (const found of line.matchAll(new RegExp(own.source, 'g'))) {
    const at = found.index ?? 0;
    if (!NAMES_LINE_BEFORE.test(line.slice(0, at))) return at;
  }
  return -1;
};

// a box mark the form prints after an amount ("4B", "4S"): not an amount
const MARK = /^\d?[A-Z]{1,2}$/;

const clean = (cell: string): string => cell.replace(/\*+|\\|&nbsp;/g, '').trim();

// dollars and cents as the CRA's boxes print them: "3,619|05", "3,619.05", "3 619 05" are one amount
const AMOUNT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:[.|]\s*|\s+)(\d{2})(?!\d)/;

export const amountAfterCode = (pageText: string, code: string): RowAmount => {
  if (!/^\d{3,5}$/.test(code)) return { kind: 'unknown' };
  const own = new RegExp(`(?<![\\d,.])${escaped(code)}(?![\\d,])`);
  const lines = pageText.split('\n').filter((line) => own.test(line));
  // a table row whose own cell is the code beats a sentence that names the line ("enter on line 8299")
  const rows = lines.filter((line) => line.split('|').some((cell) => clean(cell).replace(/^[=+−–-]\s*|\s*[=+−–-]$/g, '') === code));
  // else a line where the code stands on its own beats one where it follows a line word ("minus line 9368")
  const direct = lines.filter((line) => ownPlace(line, own) !== -1);
  const chosen = rows.length > 0 ? rows : direct.length > 0 ? direct : lines;
  if (chosen.length !== 1) return { kind: 'unknown' };
  const line = chosen[0];
  const cells = line.split('|').map(clean);
  const at = cells.findIndex((cell) => cell === code || cell.replace(/^[=+−–-]\s*|\s*[=+−–-]$/g, '') === code);
  // after the code's own cell when it has one; else after the code as written in the line
  const place = ownPlace(line, own);
  const after = at !== -1 ? cells.slice(at + 1).join('|') : line.slice((place !== -1 ? place : line.search(own)) + code.length);
  // the cells after the code, with table bars and spaces between them
  const text = after
    .split('|')
    .map(clean)
    .join('|')
    .replace(/^[\s|:.\-–=+−]+/, '');
  const found = AMOUNT.exec(text);
  if (found !== null) {
    const value = `${found[1].replace(/,/g, '')}.${found[2]}`;
    let rest = text.slice(found[0].length).replace(/^[\s|]+/, '');
    // a second column that prints the same amount again (a part's total beside its amount) is the same amount
    const again = AMOUNT.exec(rest);
    if (again !== null && `${again[1].replace(/,/g, '')}.${again[2]}` === value) rest = rest.slice(again[0].length).replace(/^[\s|]+/, '');
    // anything but a box mark or the end after the amount is another number: not this row's alone
    // only box marks and the page's row numbers (one to three digits) may follow
    if (rest.split(/[\s|]+/).some((cell) => cell !== '' && !MARK.test(cell) && !/^\d{1,3}$/.test(cell))) return { kind: 'unknown' };
    return { kind: 'amount', value };
  }
  const left = text
    .split(/[\s|]+/)
    .filter((cell) => cell !== '' && !MARK.test(cell) && !/^\d{1,3}$/.test(cell));
  return left.length === 0 ? { kind: 'blank' } : { kind: 'unknown' };
};

const digitsOnly = (value: string): string => value.replace(/\D/g, '');

export type RowReading = { value: string; hold: string | null } | { blank: true };

// What the words read, and what the text says, as one decision. `held`: the rule's own hold, if any.
export const settleRow = (
  words: { value: string; held: string | null },
  code: string,
  text: RowAmount,
  keepsHold: (hold: string | null) => boolean,
): { change: 'none' } | { change: 'blank' } | { change: 'amount'; value: string; hold: string } | { change: 'hold'; hold: string } => {
  if (text.kind === 'unknown') return { change: 'none' };
  if (text.kind === 'blank') {
    // the words took the row's own line code for its amount ("9275" read as "92.75"): the box is empty
    return words.value !== '' && digitsOnly(words.value) === code ? { change: 'blank' } : { change: 'none' };
  }
  if (words.value === '') {
    return keepsHold(words.held) ? { change: 'none' } : { change: 'amount', value: text.value, hold: SECOND_READING_HOLD };
  }
  if (Number(words.value) === Number(text.value)) return { change: 'none' };
  // the cents were not read: the text gives them when its dollars are the same
  if (/\.00$/.test(words.value) && Math.trunc(Number(words.value)) === Math.trunc(Number(text.value)) && words.held !== null) {
    return { change: 'amount', value: text.value, hold: SECOND_READING_HOLD };
  }
  return { change: 'hold', hold: SECOND_READING_DIFFERS_HOLD };
};
