// #1001 evidence probe: what each printed T1 line off the CRA list ends as: read, held, blank, or
// none (no row at all, the bug). With no argument it runs made-up list pages; with a page-words
// JSON file (an array of pages) it prints counts only, never a word, value or code. #1004: it also
// counts the listed lines, so a run on main and one on this branch show how many blank lines turn
// held (it uses only exports main has, so the same script runs on both).
// Run: node scripts/probe-off-list-outcomes.ts [pages.json]
import { readFileSync } from 'node:fs';

import { type DocumentWords, documentWords, type PageWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { t1BlankPlaces, t1RowFacts, walkT1 } from '../src/extract/t1-rows.ts';
import { type SecondPage } from '../src/extract/t1-second.ts';

type Outcome = 'read' | 'held' | 'blank' | 'none';
const outcomes = (document: DocumentWords, second?: SecondPage[], listed = false): Map<string, Outcome> => {
  const facts = t1RowFacts(document, { second }).facts;
  const blank = new Set(t1BlankPlaces(document, { second }).map((place) => place.code));
  const offList = [...walkT1(document).seen].filter((code) => T1_CODES.has(code) === listed).sort();
  return new Map(
    offList.map((code): [string, Outcome] => {
      const mine = facts.filter((fact) => fact.fieldName.includes(`line_${code}`));
      if (mine.some((fact) => fact.extractedValue !== '')) return [code, 'read'];
      if (mine.length > 0) return [code, 'held'];
      return [code, blank.has(code) ? 'blank' : 'none'];
    }),
  );
};

const file = process.argv[2];
if (file !== undefined) {
  const pages = JSON.parse(readFileSync(file, 'utf8')) as PageWords[];
  const document = documentWords(pages) as DocumentWords;
  // each page's own text is its second reading, as the reading job stores it
  const second = pages.map((page) => ({ pageNumber: page.pageNumber, text: page.text ?? '' }));
  const counted = (ended: Map<string, Outcome>) => {
    const counts: Record<Outcome, number> = { read: 0, held: 0, blank: 0, none: 0 };
    for (const outcome of ended.values()) counts[outcome] += 1;
    return counts;
  };
  const offList = outcomes(document, second);
  const listed = outcomes(document, second, true);
  console.log(JSON.stringify({ offListPrinted: offList.size, ...counted(offList) }));
  console.log(JSON.stringify({ listedPrinted: listed.size, ...counted(listed) }));
} else {
  // #969's measured layout, in thousandths of the page width; made-up words
  const CHARACTER = 7;
  const put = (text: string, x: number) => {
    let next = x;
    return text.split(' ').map((word) => {
      const at = next;
      next += CHARACTER * ([...word].length + 1);
      return { text: word, x: at, width: CHARACTER * [...word].length };
    });
  };
  const SHAPES: Array<[shape: string, cell: string, description: string]> = [
    ['nothing beside it', '', ''],
    ['words only', '', 'Credits carried forward'],
    ['a year ending the words', '', 'Total paid for 2024'],
    ['a form’s name in the words', '', 'Paid under the election made on form T2057'],
    ['a year glued before letters', '', 'Carried to the 2024provincial form'],
    ['an amount in the cell', '1,200.00', 'Total paid for 2024'],
    ['a number no rule reads in the cell', '1.234.56', 'Total paid'],
  ];
  const lines = SHAPES.map(([, cell, description], at) => [
    { text: String(99901 + at), x: 50, width: 37 },
    ...(cell === '' ? [] : put(cell, 152)),
    ...(description === '' ? [] : put(description, 234)),
  ]);
  const document = documentWords([
    {
      pageNumber: 1,
      words: [put('Other information', 50), ...lines].flatMap((printed, at) =>
        printed.map(({ text, x, width }) => ({ text, line: `l${at}`, boxX: x / 1000, boxY: 0.02 * (at + 1), boxWidth: width / 1000, boxHeight: 0.012, confidence: null })),
      ),
      text: '',
      blocks: [],
    },
  ]) as DocumentWords;
  const found = outcomes(document);
  console.log('| Printed beside an off-list line number | Ends as |\n|---|---|');
  for (const [at, [shape]] of SHAPES.entries()) console.log(`| ${shape} | ${found.get(String(99901 + at)) ?? 'not seen'} |`);
  // CR-1's B1: the page words print words only; the page's second reading prints this after the code
  const SECOND = ['Credits carried forward 1,234.56', 'Credits carried forward 1234', 'Credits carried forward 3', 'Credits carried forward'];
  const wordsOnly = 99901 + 1;
  console.log('\n| The second reading prints after the words-only line | Ends as |\n|---|---|');
  for (const shows of SECOND) {
    const ended = outcomes(document, [{ pageNumber: 1, text: `${wordsOnly} ${shows}` }]).get(String(wordsOnly));
    console.log(`| ${shows.replace('Credits carried forward', 'the words')} | ${ended ?? 'not seen'} |`);
  }
  // #1004: a listed line the page words print empty, and what its second reading prints after the code
  const LISTED = [...T1_CODES].sort().find((code) => code !== '10100') ?? '';
  const listedPage = documentWords([
    {
      pageNumber: 1,
      words: [put('Other information', 50), [{ text: LISTED, x: 50, width: 37 }, ...put('Total paid', 234)]].flatMap((printed, at) =>
        printed.map(({ text, x, width }) => ({ text, line: `l${at}`, boxX: x / 1000, boxY: 0.02 * (at + 1), boxWidth: width / 1000, boxHeight: 0.012, confidence: null })),
      ),
      text: '',
      blocks: [],
    },
  ]) as DocumentWords;
  const LISTED_SECOND = ['C Total paid 1,234.56', 'Line C Total paid 1,234.56', 'C Total paid 1234', 'C Total paid 1 234,56', 'C Total paid 45 3', 'C Total paid 3', 'C Total paid for 2024', 'Enter this on line C 1,234.56'];
  console.log('\n| The second reading prints, for a listed line printed empty (C = its code) | Ends as |\n|---|---|');
  for (const shows of LISTED_SECOND) {
    const ended = outcomes(listedPage, [{ pageNumber: 1, text: ['Other information', shows.replace(/\bC\b/, LISTED)].join('\n') }], true).get(LISTED);
    console.log(`| ${shows} | ${ended ?? 'not seen'} |`);
  }
}
