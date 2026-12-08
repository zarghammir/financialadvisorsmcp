import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { blankWords } from '../src/extract/blank-forms.ts';

// #865: the numbers CRA prints on its blank T1 forms, kept as data so
// check 1 can tell them from a client's own amounts. Reads CRA's plain-text editions of the blank
// forms (canada.ca formspubs/pbg/<form>/<form>-<yy>e.txt, downloaded by hand; data, never run)
// and writes src/extract/codes/blank-forms.json. No client document, no model call.
// Run from the app: node scripts/build-blank-forms.ts <folder of the .txt files> <fetch date>

const FOLDER = process.argv[2];
const FETCHED = process.argv[3];
if (FOLDER === undefined || FETCHED === undefined) throw new Error('usage: build-blank-forms.ts <folder> <fetch date>');
const OUT = join(import.meta.dirname, '..', 'src', 'extract', 'codes', 'blank-forms.json');

// the ticket's forms: every province's return (50NN-R), the provincial forms (50NN-C, BC428 is
// 5010-C) and Schedule 7 (5000-S7)
const FILE = /^(5[0-9]{3}-(?:r|c|s7))-([0-9]{2})e\.txt$/;
// a number the form prints, with its "$", commas and cents; never one glued to a letter, a dash or
// a slash (a form's number, a phone number)
const NUMBER = /(?<![\p{L}\d.,/-])\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\p{L}\d/-]|[.,]\d)/gu;
// a number that names a part of the form, not an amount
const LABEL_WORDS = new Set(
  'line lines box boxes step part parts schedule column columns chart page form guide worksheet section area item items question'.split(' '),
);
const LIST_WORDS = new Set(['to', 'and', 'or']);
const MONTHS = new Set('january february march april may june july august september october november december'.split(' '));
const PAGE_MARK = /\(Page [0-9]+ of [0-9]+\)/g;

type Entry = { printed: string; words: string };
const forms: Record<string, Entry[]> = {};

for (const name of readdirSync(FOLDER).sort()) {
  const match = FILE.exec(name);
  if (match === null) continue;
  const key = `${match[1].toUpperCase()} ${2000 + Number(match[2])}`;
  const lines = readFileSync(join(FOLDER, name), 'utf8').replace(PAGE_MARK, '').split(/\r?\n/);
  const entries = new Map<string, Entry>();
  lines.forEach((text, index) => {
    // a number's label: its own line and the lines either side of it, inside its paragraph
    const near = [index - 1, index, index + 1].filter((at) => at >= 0 && at < lines.length && (at === index || lines[at].trim() !== ''));
    const words = [...new Set(near.flatMap((at) => blankWords(lines[at])))].sort().join(' ');
    let labelled = false;
    for (const found of text.matchAll(NUMBER)) {
      // a label word may end the line above ("...from line" / "8 on line 61")
      const before = `${lines[index - 1] ?? ''} ${text.slice(0, found.index)}`.trimEnd();
      const word = /([\p{L}]+|,)$/u.exec(before)?.[1]?.toLowerCase() ?? '';
      const plain = found[2] === undefined && !found[1].includes(',') && !found[0].startsWith('$');
      const year = plain && /^[0-9]{4}$/.test(found[1]) && Number(found[1]) >= 1900 && Number(found[1]) <= 2100;
      // "lines 16, 17, 20 and 24": the run after a label word names lines too
      const inList: boolean = labelled && (word === ',' || LIST_WORDS.has(word));
      labelled = LABEL_WORDS.has(word) || inList;
      // a five-digit line code ("line 26000"), a year, a day after its month
      if (labelled || year || MONTHS.has(word) || (plain && found[1].length === 5)) continue;
      const printed = found[0].replace(/^\$/, '');
      entries.set(`${printed}\u0000${words}`, { printed, words });
    }
  });
  forms[key] = [...entries.values()];
}

// one number to a line, so no line joins two of them
const keys = Object.keys(forms).sort();
const body = keys
  .map((key) => `    ${JSON.stringify(key)}: [\n${forms[key].map((entry) => `      ${JSON.stringify([entry.printed, entry.words])}`).join(',\n')}\n    ]`)
  .join(',\n');
writeFileSync(
  OUT,
  `{\n  "source": "CRA's plain-text blank forms, canada.ca formspubs/pbg/<form>/<form>-<yy>e.txt, fetched ${FETCHED}; built by scripts/build-blank-forms.ts",\n  "forms": {\n${body}\n  }\n}\n`,
);
console.log(`${keys.length} form editions, ${keys.reduce((sum, key) => sum + forms[key].length, 0)} numbers`);
