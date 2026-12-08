// T2125 holds probe: for each row the page reader holds on a T2125, an RRSP deduction limit
// statement or a Canada training credit limit page, the printed shape of that row as word classes,
// gaps and columns. It never prints a word, a digit or a value. Counts only, one table for all files.
// Run: node scripts/probe-t2125-hold-shapes.ts page-words.json [more.json ...]
import { readFileSync } from 'node:fs';

import { type DocumentWord, type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { PAGE_KINDS, t1PageKindFacts, visualRows } from '../src/extract/t1-pages.ts';

const KINDS = ['t2125', 'rrsp_limit', 'training_credit'];
const FORM_CODES: ReadonlySet<string> = new Set(PAGE_KINDS.kinds.flatMap((kind) => kind.rows.flatMap((row) => (row.code === undefined ? [] : [row.code]))));
const HOLDS: [string, RegExp][] = [
  ['several', /^Several amounts/],
  ['plain', /^This amount is printed with no comma/],
  ['cents', /cents/i],
  ['twice', /more than once/],
  ['noYear', /year this amount is for/],
  ['unreadable', /couldn’t be read as an amount/],
];

const characterWidth = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
const isLetters = (text: string): boolean => /\p{L}{2}/u.test(text) && !/\d/.test(text);

// a word's class: its shape, never its characters
const shape = (text: string, code: string | undefined): string => {
  const raw = text.trim();
  if (raw === '') return 'blank';
  if (isLetters(raw)) return 'W';
  if (!/\d/.test(raw)) return raw.length === 1 ? `p` : 'P';
  const core = raw.replace(/^[(\-–−$]+|[)\-–−]+$/g, '');
  const marks = `${/^\(/.test(raw) ? '(' : ''}${/^[-–−]/.test(raw) ? '-' : ''}${/\$/.test(raw) ? '$' : ''}${/[-–−]$/.test(raw) ? '-after' : ''}${/\)$/.test(raw) ? ')' : ''}${/%$/.test(raw) ? '%' : ''}`;
  if (code !== undefined && core === code) return 'CODE';
  if (/^(?:19|20)\d{2}$/.test(core)) return `Y${marks}`;
  if (/^\d{1,3}(?:,\d{3})+\.\d{2}$/.test(core)) return `G.cc${marks}`;
  if (/^\d+\.\d{2}$/.test(core)) return `D${Math.min(core.length - 3, 7)}.cc${marks}`;
  if (/^\d{1,3}(?:,\d{3})+$/.test(core)) return `G${marks}`;
  if (/^\d{1,3}(?:[ .]\d{3})+,\d{2}$/.test(core)) return `Gfr,cc${marks}`;
  if (/^\d+,\d{2}$/.test(core)) return `D,cc${marks}`;
  if (/^\d+$/.test(core)) return `D${Math.min(core.length, 8)}${marks}`;
  if (/\p{L}/u.test(core)) return `mixed${marks}`;
  return `other${marks}`;
};

// the gap before a word, in the width of one of the previous word's characters
const gap = (previous: DocumentWord, word: DocumentWord): string => {
  const space = (word.boxX - (previous.boxX + previous.boxWidth)) / characterWidth(previous);
  return space < 1.5 ? ' ' : space < 4 ? ' ~ ' : space < 10 ? ' ~~ ' : ' ~~~ ';
};

const rowShape = (row: readonly DocumentWord[], code: string | undefined): string => {
  const parts: string[] = [];
  for (const [index, word] of row.entries()) {
    const kind = shape(word.text, code);
    if (kind === 'W' && parts.length > 0 && parts[parts.length - 1].endsWith('W') && gap(row[index - 1], word) === ' ') continue;
    const column = /\d/.test(word.text) && kind !== 'CODE' ? `@${Math.round((word.boxX + word.boxWidth) * 20) * 5}` : '';
    parts.push(`${index === 0 ? '' : gap(row[index - 1], word)}${kind}${column}`);
  }
  return parts.join('');
};

// what the page prints elsewhere: whether cents, commas and bare digits show up at all
const bucket = (count: number): string => (count === 0 ? '0' : count <= 5 ? '1-5' : count <= 20 ? '6-20' : '21+');
const pageShape = (words: readonly DocumentWord[]): string => {
  const counts = { cents: 0, grouped: 0, bare: 0 };
  for (const word of words) {
    if (FORM_CODES.has(word.text.trim())) continue;
    const kind = shape(word.text, undefined);
    if (kind.includes('.cc') || kind.includes(',cc')) counts.cents += 1;
    else if (kind.startsWith('G')) counts.grouped += 1;
    else if (/^D[3-8]/.test(kind)) counts.bare += 1;
  }
  return `page cents ${bucket(counts.cents)} grouped ${bucket(counts.grouped)} bare3+ ${bucket(counts.bare)} (form codes left out)`;
};

// where years sit on a page whose row prints none: how many distinct years the page prints, one in
// the title band, one above the value in its column (a column heading), never which year
const YEAR_IN = /(?:^|\D)((?:19|20)\d{2})(?!\d)/;
const yearPlaces = (words: readonly DocumentWord[], fact: { boxX?: number | null; boxWidth?: number | null; boxY?: number | null }): string => {
  const yearOf = (word: DocumentWord) => (/\d{5}/.test(word.text) ? undefined : YEAR_IN.exec(word.text)?.[1]);
  const years = new Set(words.map(yearOf).filter((year) => year !== undefined));
  const title = words.some((word) => word.boxY < 0.25 && yearOf(word) !== undefined);
  const left = fact.boxX ?? 0;
  const right = left + (fact.boxWidth ?? 0);
  const above = new Set(words.filter((word) => word.boxY < (fact.boxY ?? 0) && word.boxX < right && word.boxX + word.boxWidth > left).map(yearOf).filter((year) => year !== undefined));
  return `years on page ${years.size >= 3 ? '3+' : years.size} | in title ${title ? 'yes' : 'no'} | above in column ${above.size >= 2 ? '2+' : above.size}`;
};

// every T2125 row with a code, clean or not: where its own code sits on the row its value came from
const places = new Map<string, number>();
const codePlace = (document: DocumentWords, fact: { fieldName: string; pageNumber?: number | null; boxX?: number | null; boxY?: number | null; boxHeight?: number | null; holdReason: string | null; extractionState?: string }) => {
  const code = /_(\d{4})$/.exec(fact.fieldName.split('.')[2])?.[1];
  if (code === undefined || fact.extractionState !== 'present') return;
  const top = fact.boxY ?? 0;
  const bottom = top + (fact.boxHeight ?? 0);
  const row = visualRows(document.words.filter((word) => word.pageNumber === fact.pageNumber)).find((one) => one.some((word) => word.boxY + word.boxHeight / 2 >= top && word.boxY + word.boxHeight / 2 <= bottom)) ?? [];
  const codeWord = row.find((word) => word.text.trim().replace(/^[.…·:;+=•*]+|[.…·:;+=•*]+$/g, '') === code);
  const where = codeWord === undefined ? 'code not on the row' : codeWord.boxX + codeWord.boxWidth <= (fact.boxX ?? 0) ? 'code left of the value' : 'code right of or over the value';
  const line = `t2125 ${fact.holdReason === null ? 'clean' : 'held'} | ${where}`;
  places.set(line, (places.get(line) ?? 0) + 1);
};

// what sits right of a held T2125 row's own code, each word's characters as classes: a digit is 9, a
// letter OCR mistakes for a digit is l (l I i | !), O (O o) or S (S s), any other letter x; marks as
// printed. Never a digit or a word. Answers whether an amount's dollars and cents print in two boxes.
const skeletons = new Map<string, number>();
const skeleton = (text: string): string => {
  const classes = [...text.trim()].map((character) => (/\d/.test(character) ? '9' : /[lIi|!]/.test(character) ? 'l' : /[Oo]/.test(character) ? 'O' : /[Ss]/.test(character) ? 'S' : /\p{L}/u.test(character) ? 'x' : character)).join('');
  return classes.length > 14 ? `${classes.slice(0, 14)}…` : classes;
};
const rightOfCode = (row: readonly DocumentWord[], code: string): string | undefined => {
  let at = -1;
  for (const [index, word] of row.entries()) {
    if (word.text.trim().replace(/^[.…·:;+=•*]+|[.…·:;+=•*]+$/g, '') === code && !/^(?:line|lines|ligne|lignes)$/i.test(row[index - 1]?.text.trim() ?? '')) at = index;
  }
  if (at === -1) return undefined;
  const right = row.slice(at + 1).map((word) => (isLetters(word.text) ? 'W' : `${skeleton(word.text)}@${Math.round((word.boxX + word.boxWidth) * 20) * 5}`));
  return right.length === 0 ? '(nothing)' : right.join(' ');
};

const tally = new Map<string, number>();
const add = (line: string) => tally.set(line, (tally.get(line) ?? 0) + 1);
const totals = new Map<string, number>();

for (const file of process.argv.slice(2)) {
  const document = documentWords(JSON.parse(readFileSync(file, 'utf8'))) as DocumentWords;
  const { facts } = t1PageKindFacts(document);
  for (const fact of facts) {
    const kind = fact.fieldName.split('.')[1];
    if (kind === 't2125') codePlace(document, fact);
    if (!KINDS.includes(kind) || fact.holdReason === null || fact.extractionState !== 'present') continue;
    const holds = HOLDS.filter(([, pattern]) => pattern.test(fact.holdReason ?? '')).map(([name]) => name);
    const hold = holds.length === 0 ? 'otherHold' : holds.join('+');
    totals.set(`${kind} ${hold}`, (totals.get(`${kind} ${hold}`) ?? 0) + 1);
    const pageWords = document.words.filter((word) => word.pageNumber === fact.pageNumber);
    const top = fact.boxY ?? 0;
    const bottom = top + (fact.boxHeight ?? 0);
    const rows = visualRows(pageWords).filter((row) => row.some((word) => word.boxY + word.boxHeight / 2 >= top && word.boxY + word.boxHeight / 2 <= bottom));
    const code = /_(\d{4})$/.exec(fact.fieldName.split('.')[2])?.[1];
    const key = fact.fieldName.split('.')[2].replace(/_\d+$/, '');
    for (const row of rows) add(`${kind} | ${hold} | ${code === undefined ? 'label row' : 'code row'} | ${rowShape(row, code)}`);
    if (kind === 't2125' && code !== undefined) {
      const right = rows.map((row) => rightOfCode(row, code)).find((one) => one !== undefined);
      const line = `${hold} | right of the code: ${right ?? 'code not on the row'}`;
      skeletons.set(line, (skeletons.get(line) ?? 0) + 1);
    }
    add(`${kind} | ${hold} | ${pageShape(pageWords)}`);
    if (holds.includes('noYear')) add(`${kind} | ${hold} | ${yearPlaces(pageWords, fact)}`);
    add(`${kind} | ${hold} | key ${key}`);
  }
}

console.log('TOTALS (held rows by kind and hold)');
for (const [line, count] of [...totals].sort((left, right) => right[1] - left[1])) console.log(String(count).padStart(5), line);
console.log('CODE PLACES (every T2125 row with a code and a value)');
for (const [line, count] of [...places].sort((left, right) => right[1] - left[1])) console.log(String(count).padStart(5), line);
console.log('RIGHT OF THE CODE (every held T2125 row with a code: what follows its own code)');
for (const [line, count] of [...skeletons].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))) console.log(String(count).padStart(5), line);
console.log('SHAPES (row shape, page shape, row key; one line each per held row)');
for (const [line, count] of [...tally].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))) console.log(String(count).padStart(5), line);
