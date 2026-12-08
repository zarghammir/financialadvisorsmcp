// #1044: made-up pages only. Whole-dollar amounts printed with one thousands comma, per form, foot
// and layout, read by two trees' readers; counts each tree's facts as clean, held as an ambiguous
// number, or held for another reason, and checks a two-year schedule's years.
// Run from the app: node scripts/probe-english-form-commas.ts <before tree's src dir> <after tree's src dir>
import { join } from 'node:path';

const [beforeSrc, afterSrc] = process.argv.slice(2);
type Fact = { extractedValue: string; holdReason: string | null; column?: { kind: string; year?: number } };
type Row = { code: string; flags: string[] };
const load = async (src: string) => {
  const { documentWords } = await import(join(src, 'extract', 'document-words.ts'));
  const { readT2Rows, t2RowFacts } = await import(join(src, 'extract', 't2-rows.ts'));
  return (pages: unknown): { facts: Fact[]; rows: Row[] } => {
    const document = documentWords(pages);
    return { facts: t2RowFacts(document).facts as Fact[], rows: readT2Rows(document) as Row[] };
  };
};
const trees = { before: await load(beforeSrc), after: await load(afterSrc) };

const CH = 0.006;
type Placed = Array<readonly [number, string]>;
const flow = (text: string, x0 = 0.05): Placed => {
  const out: Placed = [];
  let x = x0;
  for (const word of text.split(' ').filter((part) => part !== '')) {
    out.push([x, word]);
    x += CH * [...word].length + 0.03;
  }
  return out;
};
const pageOf = (pageNumber: number, lines: Placed[]) => ({
  pageNumber,
  words: lines.flatMap((line, index) =>
    line.map(([x, text]) => ({ text, line: `p${pageNumber}-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const right = (text: string, edge = 0.95): readonly [number, string] => [edge - CH * [...text].length, text];
const commas = (value: number): string => value.toLocaleString('en-US');

const FORMS = [
  { name: 'T2 return page', head: 'T2 Corporation Income Tax Return', code: '300', others: ['360', '700'], english: 'T2 E (24)', french: 'T2 F (24)' },
  { name: 'Schedule 1', head: 'Schedule 1', code: '101', others: ['102', '103'], english: 'T2 SCH 1 E (24)', french: 'T2 SCH 1 F (24)' },
  { name: 'Schedule 125 (GIFI)', head: 'Schedule 125', code: '8000', others: ['8089', '8299'], english: 'T2 SCH 125 E (24)', french: 'T2 SCH 125 F (24)' },
];
const formRows = (form: (typeof FORMS)[number], amounts: readonly string[]): Placed[] =>
  [form.others[0], form.code, form.others[1]].map((code, index) => [...flow(`Line label ${index + 1}`), [0.6, code], right(amounts[index])]);

const FEET: Record<string, (form: (typeof FORMS)[number]) => string | null> = {
  'English code': (form) => form.english,
  'French code': (form) => form.french,
  'no code': () => null,
};
const DOCUMENTS: Record<string, (form: (typeof FORMS)[number], foot: string | null, amounts: readonly string[]) => unknown[]> = {
  'one page': (form, foot, amounts) => [pageOf(1, [flow(form.head), ...formRows(form, amounts), ...(foot === null ? [] : [flow(foot)])])],
  'one page, and a decimal comma on another page': (form, foot, amounts) => [
    pageOf(1, [flow(form.head), ...formRows(form, amounts), ...(foot === null ? [] : [flow(foot)])]),
    pageOf(2, [flow('Rate 12,5')]),
  ],
};

const SAMPLES = 200;
const values = Array.from({ length: SAMPLES * 3 }, (_, index) => 1000 + ((index * 4999) % 998000));
const tally = (facts: Fact[], rows: Row[]) => ({
  clean: facts.filter((fact) => fact.holdReason === null && fact.extractedValue !== '').length,
  ambiguous: rows.filter((row) => row.flags.includes('ambiguous_number')).length,
  otherHeld: facts.filter((fact) => fact.holdReason !== null).length - rows.filter((row) => row.flags.includes('ambiguous_number')).length,
});

console.log('form | foot | document | facts | clean before -> after | ambiguous before -> after | other holds before -> after');
for (const form of FORMS) {
  for (const [footName, footOf] of Object.entries(FEET)) {
    for (const [documentName, build] of Object.entries(DOCUMENTS)) {
      const sums = { before: { clean: 0, ambiguous: 0, otherHeld: 0, facts: 0 }, after: { clean: 0, ambiguous: 0, otherHeld: 0, facts: 0 } };
      for (let sample = 0; sample < SAMPLES; sample += 1) {
        const pages = build(form, footOf(form), values.slice(sample * 3, sample * 3 + 3).map(commas));
        for (const tree of ['before', 'after'] as const) {
          const { facts, rows } = trees[tree](pages);
          const counted = tally(facts, rows);
          sums[tree].clean += counted.clean;
          sums[tree].ambiguous += counted.ambiguous;
          sums[tree].otherHeld += counted.otherHeld;
          sums[tree].facts += facts.length;
        }
      }
      const [before, after] = [sums.before, sums.after];
      console.log(`${form.name} | ${footName} | ${documentName} | ${after.facts} | ${before.clean} -> ${after.clean} | ${before.ambiguous} -> ${after.ambiguous} | ${before.otherHeld} -> ${after.otherHeld}`);
    }
  }
}

// a two-year schedule: the current year's amount filed as the current year, never last year's
const HEADERS: Record<string, readonly string[] | null> = {
  'current year left': ['Current year', 'Prior year'],
  'current year right': ['Prior year', 'Current year'],
  'years printed, current year left': ['2025', '2024'],
  'years printed, current year right': ['2024', '2025'],
  'no header, last year on the left': null,
};
const CURRENT_HEADERS: ReadonlySet<string> = new Set(['Current year', '2025']);
// a fact filed as this year's: a column named this year in words, or printed 2025
const filedAsCurrent = (fact: Fact): boolean => (fact.column?.kind ?? 'own') === 'own' || (fact.column?.kind === 'printed' && fact.column.year === 2025);
console.log('\nSchedule 100, English code | header | facts | clean, filed as this year, this year\'s amount | clean, filed as this year, last year\'s amount | held');
for (const [name, header] of Object.entries(HEADERS)) {
  const counts = { before: [0, 0, 0, 0], after: [0, 0, 0, 0] };
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const [current, prior] = [commas(values[sample * 2]), commas(values[sample * 2 + 1] + 1)];
    const left = header !== null && CURRENT_HEADERS.has(header[0]) ? [current, prior] : [prior, current];
    const lines: Placed[] = [
      flow('Schedule 100'),
      ...(header === null ? [] : [[...flow('Description GIFI'), ...flow(header[0], 0.7), ...flow(header[1], 0.85)]]),
      [...flow('Total current assets 1599'), [0.7, left[0]], [0.85, left[1]]],
      flow('T2 SCH 100 E (24)'),
    ];
    for (const tree of ['before', 'after'] as const) {
      const { facts } = trees[tree]([pageOf(1, lines)]);
      const own = facts.filter((fact) => fact.holdReason === null && filedAsCurrent(fact));
      counts[tree][0] += facts.length;
      counts[tree][1] += own.filter((fact) => fact.extractedValue === `${current.replace(/,/g, '')}.00`).length;
      counts[tree][2] += own.filter((fact) => fact.extractedValue === `${prior.replace(/,/g, '')}.00`).length;
      counts[tree][3] += facts.filter((fact) => fact.holdReason !== null).length;
    }
  }
  console.log(`${name} | ${counts.before[0]} -> ${counts.after[0]} | ${counts.before[1]} -> ${counts.after[1]} | ${counts.before[2]} -> ${counts.after[2]} | ${counts.before[3]} -> ${counts.after[3]}`);
}

// CR-1's P1 on #1045: a blank or a dash before a line's one amount, on a page with no header
console.log('\nSchedule 100, English code, no header: two amounts, blank then amount, dash then amount | facts | clean | held');
const counts = { before: [0, 0, 0], after: [0, 0, 0] };
for (let sample = 0; sample < SAMPLES; sample += 1) {
  const [first, second, third] = [0, 1, 2].map((offset) => commas(values[sample * 3 + offset]));
  const lines: Placed[] = [
    flow('Schedule 100'),
    [...flow('Cash 1001'), [0.7, first], [0.85, second]],
    [...flow('Accounts receivable 1060'), [0.85, third]],
    [...flow('Inventory 1120'), [0.7, '-'], [0.85, second]],
    flow('T2 SCH 100 E (24)'),
  ];
  for (const tree of ['before', 'after'] as const) {
    const { facts } = trees[tree]([pageOf(1, lines)]);
    counts[tree][0] += facts.length;
    counts[tree][1] += facts.filter((fact) => fact.holdReason === null && fact.extractedValue !== '').length;
    counts[tree][2] += facts.filter((fact) => fact.holdReason !== null).length;
  }
}
console.log(`${counts.before[0]} -> ${counts.after[0]} | ${counts.before[1]} -> ${counts.after[1]} | ${counts.before[2]} -> ${counts.after[2]}`);
