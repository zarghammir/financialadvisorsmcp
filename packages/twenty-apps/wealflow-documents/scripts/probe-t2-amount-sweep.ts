// #1025 (CR-1's sweep): made-up pages only. Every whole amount 100 to 9999 beside one line, per
// form and layout, read by two trees' readers; counts lines that go from a clean value to held, by flag.
// Run from the app: node scripts/probe-t2-amount-sweep.ts <before tree's src dir> <after tree's src dir>
import { join } from 'node:path';

const [beforeSrc, afterSrc] = process.argv.slice(2);
type Row = { code: string; amount: string | null; flags: string[]; amountRaw: string; page: number };
const load = async (src: string) => {
  const { documentWords } = await import(join(src, 'extract', 'document-words.ts'));
  const { readT2Rows } = await import(join(src, 'extract', 't2-rows.ts'));
  return (pages: unknown): Row[] => readT2Rows(documentWords(pages)) as Row[];
};
const before = await load(beforeSrc);
const after = await load(afterSrc);

const CH = 0.006;
type Placed = Array<readonly [number, string]>;
const flow = (text: string, x0 = 0.05): Placed => {
  const out: Placed = [];
  let x = x0;
  for (const word of text.split(' ')) {
    out.push([x, word]);
    x += CH * [...word].length + 0.03;
  }
  return out;
};
const pageOf = (lines: Placed[]) => [
  {
    pageNumber: 1,
    words: lines.flatMap((line, index) => line.map(([x, text]) => ({ text, line: `p1-l${index + 1}`, boxX: x, boxY: 0.03 * (index + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null }))),
    text: '',
    blocks: [],
    flags: [],
  },
];
const right = (text: string, edge = 0.95) => [edge - CH * [...text].length, text] as const;

const FORMS = [
  // listed: two three-digit amounts on the form's own list, for a page with no comma amount
  { name: 'T2 return page', head: 'T2 Corporation Income Tax Return', foot: 'T2 E (24)', code: '300', others: ['360', '700'], listed: ['150', '160'] },
  { name: 'Schedule 1', head: 'Schedule 1', foot: 'T2 SCH 1 E (24)', code: '101', others: ['102', '103'], listed: ['111', '112'] },
  { name: 'Schedule 8', head: 'Schedule 8', foot: 'T2 SCH 8 E (24)', code: '125', others: ['201', '202'], listed: ['125', '125'] },
  { name: 'Schedule 125 (GIFI)', head: 'Schedule 125', foot: 'T2 SCH 125 E (24)', code: '8000', others: ['8089', '8299'], listed: ['8001', '8002'] },
];
const formRows = (form: (typeof FORMS)[number], amount: string, first = '41,000', second = '5,000'): Placed[] => [
  [...flow('Other line one'), [0.6, form.others[0]], right(first)],
  [...flow('Line label words'), [0.6, form.code], right(amount)],
  [...flow('Other line two'), [0.6, form.others[1]], right(second)],
];
// CR-1 (4ab20bb88): a code-less three-digit number printed in the amount column, after words
const marker = (words: string): Placed => [...flow(words), right('450')];
const LAYOUTS: Record<string, (form: (typeof FORMS)[number], amount: string) => Placed[]> = {
  'code, label, amount': (form, amount) => [flow(`${form.code} Line label words ${amount}`)],
  'label, code, amount': (form, amount) => [flow(`Line label words ${form.code} ${amount}`)],
  'form page: code column, amounts right-aligned, two other rows': formRows,
  'form page, "Total 450" above': (form, amount) => [marker('Total'), ...formRows(form, amount)],
  'form page, "Total 450" below': (form, amount) => [...formRows(form, amount), marker('Total')],
  'form page, "Subtotal 450" above and "Total 450" below': (form, amount) => [marker('Subtotal'), ...formRows(form, amount), marker('Total')],
  'form page, "Balance carried forward 450"': (form, amount) => [marker('Balance carried forward'), ...formRows(form, amount)],
  'form page, "Enter the amount from box 450"': (form, amount) => [...formRows(form, amount), marker('Enter the amount from box')],
  'form page, "see 450" and "page 450"': (form, amount) => [marker('see'), ...formRows(form, amount), marker('page')],
  'form page, three-digit amounts only, "Total 450" below': (form, amount) => [...formRows(form, amount, '410', '520'), marker('Total')],
  'form page, three-digit amounts only, the other rows\' amounts listed codes': (form, amount) => formRows(form, amount, form.listed[0], form.listed[1]),
  'form page, three-digit amounts only, two totals (known gap)': (form, amount) => [marker('Subtotal'), ...formRows(form, amount, '410', '520'), marker('Total')],
  'under a year column': (form, amount) => [
    [...flow('Line label words'), [0.7, '2025'], [0.85, '2024']],
    [...flow(`Line label words ${form.code}`), [0.7, amount], [0.85, '5']],
  ],
};

for (const [digits, low, high] of [['three-digit', 100, 999], ['four-digit', 1000, 9999]] as const) {
  for (const [layout, lines] of Object.entries(LAYOUTS)) {
    for (const form of FORMS) {
      let [cleanBefore, heldAfter, moved, near] = [0, 0, 0, 0];
      const by = new Map<string, number>();
      for (let value = low; value <= high; value += 1) {
        const amount = String(value);
        const pages = pageOf([flow(form.head), ...lines(form, amount), flow(form.foot)]);
        const pick = (rows: Row[]) => rows.find((row) => row.code === form.code && row.amountRaw === amount);
        const [was, now] = [pick(before(pages)), pick(after(pages))];
        const clean = (row: Row | undefined) => row !== undefined && row.amount !== null && row.flags.filter((flag) => flag !== 'line_not_on_list').length === 0;
        if (clean(was)) cleanBefore += 1;
        if (now !== undefined && !clean(now)) heldAfter += 1;
        if (clean(was) && !clean(now)) {
          moved += 1;
          if (Math.abs(value - Number(form.code)) <= 9) near += 1;
          for (const flag of now?.flags ?? ['gone']) by.set(flag, (by.get(flag) ?? 0) + 1);
        }
      }
      console.log(`${digits} | ${layout} | ${form.name} | clean on main ${cleanBefore} | held on head ${heldAfter} | clean to held ${moved} of ${high - low + 1} (within nine of the code ${near}) | ${[...by].map(([flag, count]) => `${flag} ${count}`).join(', ')}`);
    }
  }
}
