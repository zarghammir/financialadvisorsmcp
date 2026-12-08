import SUMS_FILE from './codes/t1-sum-checks.json' with { type: 'json' };
import { type CheckedFact, holdFact } from './check-facts.ts';
import { aiLineCode } from './compare-t1-lines.ts';
import { type DocumentWords } from './document-words.ts';
import { csvRows } from './python-text.ts';
import { toCents } from './read-values.ts';
// import { PRIMARY, type ReturnVersion, T1_SUPPORTING_MARK, type T1RowFacts, t1ReturnVersion, t1RowFacts, t1RuleOutcomes } from './t1-rows.ts';
import { type PageLayout, PRIMARY, type ReturnVersion, T1_SUPPORTING_MARK, type T1RowFacts, t1ReturnVersion, t1RowFacts, t1RuleOutcomes } from './t1-rows.ts';
import { type SecondPage } from './t1-second.ts';

// #866 (the team’s go, 14 Nov), check 2, "totals add up": a T1 total that is a plain sum of line codes
// is checked against the lines it adds, and held when the two disagree. The groups are data
// (codes/t1-sum-checks.json, the team’s CRA verification brief): no line code is written here.
// The check only ever holds the total's fact. It never changes or drops a value.

type Term = { code: string; sign: 1 | -1 };
type Group = { years: ReadonlySet<number>; forms: ReadonlySet<string>; terms: readonly Term[] };
type Total = { code: string; groups: readonly Group[]; floorYears: ReadonlySet<number> };

// "YEARS[ FORMS]: CODE + CODE - CODE", groups joined by "; " (the brief's addendum)
const group = (text: string): Group => {
  const [head, sum] = text.split(': ');
  const [years, forms = ''] = head.split(' ');
  const terms: Term[] = [];
  let sign: 1 | -1 = 1;
  for (const part of sum.split(' ')) {
    if (part === '+' || part === '-') sign = part === '+' ? 1 : -1;
    else {
      terms.push({ code: part, sign });
      sign = 1;
    }
  }
  return { years: new Set(years.split(',').map(Number)), forms: new Set(forms === '' ? [] : forms.split(',')), terms };
};

export const T1_SUM_TOTALS: ReadonlyMap<string, Total> = new Map(
  csvRows(SUMS_FILE.csv).map((row) => [
    row.code,
    {
      code: row.code,
      groups: row.sum_check.split('; ').map(group),
      floorYears: new Set(row.floor_zero === '' ? [] : row.floor_zero.split(',').map(Number)),
    },
  ]),
);

const VERSIONS: Readonly<Record<string, readonly string[]>> = SUMS_FILE.versions;
const CONFLICT_BELOW_ZERO: Readonly<Record<string, readonly number[]>> = SUMS_FILE.conflictBelowZero;

// the return versions the brief read for a year: a group runs on no other
export const sumVersionListed = ({ form, year }: ReturnVersion): boolean => VERSIONS[String(year)]?.includes(form) === true;

// One total's group on one return: the group that names the form, else the one that names none.
// `floor`: the return says "if negative, enter 0" for that year.
export const t1SumGroup = (code: string, version: ReturnVersion): { terms: readonly Term[]; floor: boolean } | undefined => {
  const total = T1_SUM_TOTALS.get(code);
  if (total === undefined || !sumVersionListed(version)) return undefined;
  const ofYear = total.groups.filter((one) => one.years.has(version.year));
  const found = ofYear.find((one) => one.forms.has(version.form)) ?? ofYear.find((one) => one.forms.size === 0);
  return found === undefined ? undefined : { terms: found.terms, floor: total.floorYears.has(version.year) };
};

// how one line ended in this document (#818's outcomes), with its amount when it has one
export type LineState = { outcome: 'amount'; cents: number } | { outcome: 'blank' | 'held' | 'notInFile' };

// counts only: never a value, a word or a code
export type SumCounts = {
  // none: the footers print no one form and year; notListed: a version or year the brief didn't read
  version: 'read' | 'none' | 'notListed';
  groups: number;
  passed: number;
  // the total has an amount and it isn't what its lines add up to: held
  failed: number;
  // the total is printed blank while its lines add up to an amount: nothing to hold
  failedBlank: number;
  // the total and every line it adds are blank: nothing to check
  empty: number;
  notRun: { totalHeld: number; totalNotInFile: number; lineHeld: number; lineNotInFile: number };
};

const plural = (terms: readonly Term[]): string =>
  terms.map(({ code, sign }, at) => `${at === 0 ? (sign === 1 ? '' : 'minus ') : sign === 1 ? 'plus ' : 'minus '}line ${code}`).join(' ');

// the plain reason: the total and the lines read with an amount, by number. Never an amount.
export const sumMismatchHold = (code: string, filled: readonly Term[], floor: boolean): string =>
  filled.length === 0
    ? `Line ${code} has an amount, but every line it adds up from is blank. Check them on the page.`
    : `Line ${code} doesn’t add up. It should be ${plural(filled)}${floor ? ', or 0 if that is below zero' : ''}. Check these lines on the page.`;

export type SumOutcome = 'passed' | 'failed' | 'failedBlank' | 'empty' | keyof SumCounts['notRun'];

// One total's group on the lines as they ended; none when the version has no group for it. A group
// runs only when its total and every line it adds are an amount or blank (blank counts as 0).
export const checkT1Sum = (code: string, version: ReturnVersion, stateOf: (code: string) => LineState): { outcome: SumOutcome; hold?: string } | undefined => {
  const found = t1SumGroup(code, version);
  if (found === undefined) return undefined;
  const total = stateOf(code);
  const lines = found.terms.map((term) => ({ term, state: stateOf(term.code) }));
  if (total.outcome === 'held') return { outcome: 'totalHeld' };
  if (total.outcome === 'notInFile') return { outcome: 'totalNotInFile' };
  if (lines.some(({ state }) => state.outcome === 'held')) return { outcome: 'lineHeld' };
  if (lines.some(({ state }) => state.outcome === 'notInFile')) return { outcome: 'lineNotInFile' };
  const filled = lines.filter(({ state }) => state.outcome === 'amount');
  const sum = filled.reduce((so, { term, state }) => so + term.sign * (state.outcome === 'amount' ? state.cents : 0), 0);
  const printed = total.outcome === 'amount' ? total.cents : 0;
  // The return and the CRA's EFILE chapter disagree on these totals below zero (the brief's C1, C2):
  // one says 0, the other the amount below zero. Either reading passes; a total that is neither
  // (brackets lost in the reading, say) is held like any other (CR-2's N1 on #868).
  const eitherReading = sum < 0 && CONFLICT_BELOW_ZERO[code]?.includes(version.year) === true;
  const floored = found.floor || eitherReading;
  if (total.outcome === 'blank' && filled.length === 0) return { outcome: 'empty' };
  if (printed === (found.floor ? Math.max(0, sum) : sum) || (eitherReading && (printed === 0 || printed === sum))) return { outcome: 'passed' };
  if (total.outcome === 'blank') return { outcome: 'failedBlank' };
  return { outcome: 'failed', hold: sumMismatchHold(code, filled.map(({ term }) => term), floored) };
};

export type SumResult = { counts: SumCounts; failed: { code: string; hold: string }[] };

// every group of this return's version
export const checkT1Sums = (version: ReturnVersion | undefined, stateOf: (code: string) => LineState): SumResult => {
  const counts: SumCounts = {
    version: version === undefined ? 'none' : sumVersionListed(version) ? 'read' : 'notListed',
    groups: 0,
    passed: 0,
    failed: 0,
    failedBlank: 0,
    empty: 0,
    notRun: { totalHeld: 0, totalNotInFile: 0, lineHeld: 0, lineNotInFile: 0 },
  };
  const failed: SumResult['failed'] = [];
  if (version === undefined || counts.version !== 'read') return { counts, failed };
  for (const code of T1_SUM_TOTALS.keys()) {
    const one = checkT1Sum(code, version, stateOf);
    if (one === undefined) continue;
    counts.groups += 1;
    if (one.outcome === 'passed' || one.outcome === 'failed' || one.outcome === 'failedBlank' || one.outcome === 'empty') counts[one.outcome] += 1;
    else counts.notRun[one.outcome] += 1;
    if (one.hold !== undefined) failed.push({ code, hold: one.hold });
  }
  return { counts, failed };
};

type SumInput = {
  read?: readonly CheckedFact[];
  second?: readonly SecondPage[];
  // the rules' reading when the run already has it
  rules?: Pick<T1RowFacts, 'lines'>;
  pageLayout?: ReadonlyMap<number, PageLayout>;
};

// The check on the facts about to be stored, whichever way the lines were read (#650's modes). A
// line counts as an amount only when the rules read it clean and every stored fact for it says the
// same, unheld; as blank only when the rules found it blank and nothing is stored for it. Anything
// else is held. A failed total's stored facts are held; the counts go to the run's log.
export const t1SumChecks = (document: DocumentWords, facts: readonly CheckedFact[], input: SumInput = {}): SumCounts => {
  // const options = { read: input.read, second: input.second };
  const options = { read: input.read, second: input.second, pageLayout: input.pageLayout };
  const rules = input.rules ?? t1RowFacts(document, options);
  const outcomes = t1RuleOutcomes(document, options);
  const read = new Set(outcomes.read);
  const blank = new Set(outcomes.blank);
  const held = new Set(outcomes.held);
  const ruled = new Map<string, Set<string>>();
  const earlierYear = new Set<CheckedFact>();
  for (const { code, kind, fact } of rules.lines) {
    if (kind !== PRIMARY) earlierYear.add(fact);
    else ruled.set(code, (ruled.get(code) ?? new Set()).add(fact.holdReason === null ? fact.extractedValue : ''));
  }
  const stored = new Map<string, CheckedFact[]>();
  for (const fact of facts) {
    const code = aiLineCode(fact.fieldName);
    if (code === undefined || fact.fieldName.includes(T1_SUPPORTING_MARK) || earlierYear.has(fact)) continue;
    stored.set(code, [...(stored.get(code) ?? []), fact]);
  }
  const stateOf = (code: string): LineState => {
    const kept = stored.get(code) ?? [];
    if (read.has(code)) {
      const values = ruled.get(code) ?? new Set();
      const cents = values.size === 1 ? toCents([...values][0]) : null;
      const same = kept.length > 0 && kept.every((fact) => fact.holdReason === null && values.has(fact.extractedValue));
      return cents === null || !same ? { outcome: 'held' } : { outcome: 'amount', cents };
    }
    if (kept.length > 0 || held.has(code)) return { outcome: 'held' };
    return { outcome: blank.has(code) ? 'blank' : 'notInFile' };
  };
  const { counts, failed } = checkT1Sums(t1ReturnVersion(document), stateOf);
  for (const { code, hold } of failed) for (const fact of stored.get(code) ?? []) holdFact(fact, hold);
  return counts;
};
