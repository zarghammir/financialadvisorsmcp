// #818 evidence probe: the short name each T1 line of the list gets, derived from the list's own
// labels (public CRA form text), and how many lines fall back to "Line NNNNN". Reads the list
// only; no document, no network.
// Run: node scripts/probe-t1-line-names.ts [first code] [last code]
import { T1_CODES, T1_LINE_NAMES } from '../src/extract/line-codes.ts';

const [first = '00000', last = '99999'] = process.argv.slice(2);
const codes = [...T1_CODES].sort();
const fallbacks = codes.filter((code) => !T1_LINE_NAMES.has(code));
console.log(`lines on the list: ${codes.length}; named from the list: ${codes.length - fallbacks.length}; fall back to "Line NNNNN": ${fallbacks.length}`);
for (const code of codes) {
  if (code < first || code > last) continue;
  console.log(`${code}  ${T1_LINE_NAMES.get(code) ?? `(Line ${code})`}`);
}
