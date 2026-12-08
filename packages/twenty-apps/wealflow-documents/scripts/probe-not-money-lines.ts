// #890 evidence probe: what each T1 line that holds no money ends as, on made-up rows printed the
// way tax software prints a return's last page (cents glued to dollars), and whether a money line
// moved. `second` is what the second reading shows for the row: the same digits, or nothing.
// Made-up pages only; no document, no network. Run: node scripts/probe-not-money-lines.ts
import { type DocumentWords, documentWords } from '../src/extract/document-words.ts';
import { T1_CODES } from '../src/extract/line-codes.ts';
import { countPrintedAmounts } from '../src/extract/printed-amounts.ts';
import { T1_NOT_MONEY } from '../src/extract/t1-line-book.ts';
import { t1LineOutcomes, t1RowFacts } from '../src/extract/t1-rows.ts';

const CH = 0.007;
const ROW_X = 0.925;
type Put = [text: string, x: number];
const amount = (text: string, right = 0.915): Put => [text, right - CH * [...text].length];
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
const MID = 0.8;
const BESIDE_ROW = ROW_X - 2 * CH;
// a row as the software prints it: `box` puts the last token against the row number, where an
// amount goes; `mid` prints the tokens after the line's number and no row number
type Place = 'box' | 'mid';
const lineOf = (code: string, printed: string, place: Place, row: number): Put[] => {
  const tokens = printed === '' ? [] : printed.split(' ');
  const put = tokens.map((text, at): Put => (place === 'box' && at === tokens.length - 1 ? amount(text, BESIDE_ROW) : [text, MID + at * 0.06]));
  return [...words('Some words'), [code, 0.76], ...put, ...(place === 'box' ? [[String(row), ROW_X] as Put] : [])];
};
const MONEY: Put[][] = [
  lineOf('10100', '61,30000', 'box', 1),
  lineOf('10400', '2,45017', 'box', 2),
  lineOf('15000', '63,75017', 'box', 3),
];
const MONEY_TEXT = [
  'Some words 10100 61,300.00 1',
  'Some words 10400 2,450.17 2',
  'Some words 15000 63,750.17 3',
];
const documentOf = (rows: Put[][]): DocumentWords =>
  documentWords([
    {
      pageNumber: 1,
      words: [words('Protected B when completed'), ...MONEY, ...rows, words('5010-R E (24) Page 8 of 8')].flatMap((line, at) =>
        line.map(([text, x]) => ({ text, line: `l${at}`, boxX: x, boxY: 0.03 * (at + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null })),
      ),
    },
  ]) as DocumentWords;
// what the second reading shows after the line's number: none, no second reading at all
const optionsOf = (code: string, shows: string | undefined) =>
  shows === undefined ? {} : { second: [{ pageNumber: 1, text: [...MONEY_TEXT, ...(shows === '' ? [] : [`Some words ${code} ${shows}`])].join('\n') }] };
const moneyOf = (found: readonly { fieldName: string; extractedValue: string; holdReason: string | null }[]) =>
  JSON.stringify(found.filter((fact) => /line_(10100|10400|15000)_/.test(fact.fieldName)).map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason]));

type Must = 'text kept' | 'text held' | 'nothing';
const EFILE = '48900';
const FEE = '49000';
const FIVE = '12345';
// [what the row shows, the line, what is printed after its number, where, the second reading, must end as]
const ROWS: [string, string, string, Place, string | undefined, Must][] = [
  ['the measured shape: letters+digits token, five digits', EFILE, `A1B ${FIVE}`, 'box', undefined, 'text held'],
  ['the same, second reading shows the digits as an amount', EFILE, `A1B ${FIVE}`, 'box', 'A1B 123.45 4', 'text held'],
  ['five digits alone', EFILE, FIVE, 'box', undefined, 'text kept'],
  ['five digits alone, second reading shows them too', EFILE, FIVE, 'box', `${FIVE} 4`, 'text kept'],
  ['five digits alone, second reading shows dollars and cents', EFILE, FIVE, 'box', '123.45 4', 'text held'],
  ['five digits alone, second reading shows nothing', EFILE, FIVE, 'box', '', 'text held'],
  ['five digits away from the amount box', EFILE, FIVE, 'mid', undefined, 'text kept'],
  ['the same, second reading agrees', EFILE, FIVE, 'mid', FIVE, 'text kept'],
  ['the same, second reading shows other digits', EFILE, FIVE, 'mid', '12845', 'text held'],
  ['letters and digits only', EFILE, 'A1B2C', 'mid', undefined, 'text held'],
  ['four digits, the last one the next row number', EFILE, '1234', 'mid', undefined, 'text held'],
  ['five digits, the last one the next row number', EFILE, '12344', 'mid', undefined, 'text kept'],
  ['five digits with the row number glued on', EFILE, `${FIVE}4`, 'mid', undefined, 'text held'],
  ['five digits and a word', EFILE, `${FIVE} Yes`, 'mid', undefined, 'text held'],
  ['printed empty', EFILE, '', 'box', undefined, 'nothing'],
  ['a choice read as an amount', FEE, '1.00', 'box', undefined, 'text held'],
  ['a choice printed as one digit (not read today either)', FEE, '1', 'mid', undefined, 'nothing'],
  ['a yes or no read as an amount', '26600', '75.00', 'box', undefined, 'text held'],
  ['a yes or no read as an amount', '17700', '1.00', 'box', undefined, 'text held'],
  ['a count read as an amount', '30499', '2.00', 'box', undefined, 'text held'],
];

const MONEY_FORM = /^-?[0-9]+\.[0-9]{2}$/;
const baseline = moneyOf(t1RowFacts(documentOf([])).facts);
let wrong = 0;
console.log('line | book says | row | stored as | state | line outcome | money lines');
for (const [name, code, printed, place, shows, must] of ROWS) {
  const document = documentOf([lineOf(code, printed, place, 4)]);
  const found = t1RowFacts(document, optionsOf(code, shows)).facts;
  const own = found.filter((fact) => fact.fieldName.startsWith(`t1.line_${code}`));
  const fact = own[0];
  const state: Must = fact === undefined ? 'nothing' : fact.holdReason === null ? 'text kept' : 'text held';
  // an unheld value in money form on a line that holds none is the bug itself
  const asMoney = own.some((one) => one.holdReason === null && MONEY_FORM.test(one.extractedValue));
  const outcomes = t1LineOutcomes(document, optionsOf(code, shows));
  const outcome = outcomes.read.includes(code) ? 'read' : outcomes.held.includes(code) ? 'held' : outcomes.blank.includes(code) ? 'blank' : 'not printed';
  const same = moneyOf(found) === baseline;
  // the line's outcome says what its fact says
  const agrees = outcome === ({ 'text kept': 'read', 'text held': 'held', nothing: 'blank' } as const)[state];
  const right = own.length <= 1 && state === must && !asMoney && same && agrees;
  if (!right) wrong += 1;
  console.log(`${code} | ${T1_NOT_MONEY.get(code)?.value} | ${name} | ${fact === undefined ? '-' : `"${fact.extractedValue}"`} | ${state} | ${outcome} | ${same ? 'same' : 'MOVED'}${right ? '' : '  <-- NOT AS EXPECTED'}`);
}
const shape = documentOf([lineOf(ROWS[0][1], ROWS[0][2], ROWS[0][3], 4)]);
const { counts } = countPrintedAmounts(shape, t1RowFacts(shape).facts.map((fact) => ({ ...fact, valueYear: 2024 })), { codes: T1_CODES, ownYear: 2024, fieldPrefix: 't1', returnPagesOnly: true });
console.log(`check 1 on the measured shape: read ${counts.read}, to check ${counts.toCheck}, missed ${counts.missed} (the five digits are the one to check)`);
if (counts.toCheck !== 1 || counts.missed !== 0) wrong += 1;
console.log(`rows: ${ROWS.length}; not as expected: ${wrong} of ${ROWS.length + 1} checks`);
process.exit(wrong === 0 ? 0 : 1);
