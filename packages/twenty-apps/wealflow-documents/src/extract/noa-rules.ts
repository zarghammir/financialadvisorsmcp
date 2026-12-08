import { type CheckedFact, type FamilyRuleInput, holdFact, type NoticeRow, UNREAD_SIDE } from './check-facts.ts';
import { type DocumentWord, type DocumentWords } from './document-words.ts';
import { printedLineKey } from './noa-rows.ts';
import { fold, toCents } from './read-values.ts';

// A notice of assessment's own checks, ported from main (9fe74ef82): tax.flag_refund_on_balance_owing,
// noa.file_next_year's hold and validate.noa_rules. Each only holds a fact for a person to decide
// alone, as main's flags send it to review; none changes or drops a value.

export const REFUND_ON_BALANCE_OWING_HOLD = 'A balance owing is printed on this line. Check whether it’s a refund.';
export const TAXABLE_OVER_NET_HOLD = 'Taxable income is more than net income. Check both.';
export const BELOW_ZERO_HOLD = 'This amount can’t be below zero. Check it.';
export const BALANCE_MISMATCH_HOLD = 'This balance doesn’t match the totals above it. Check it.';
export const BALANCE_UNCHECKED_HOLD = 'Too many CR or DR marks above this balance couldn’t be read, so it wasn’t checked. Check it.';
export const BALANCE_AMOUNT_UNREAD_HOLD = 'An amount above this balance couldn’t be read, so it wasn’t checked. Check it.';
export const BALANCE_PAIR_DIFFERS_HOLD = 'The two lines above this balance should show the same amount, and they don’t. Check it.';
export const LIMIT_ROWS_DIFFER_HOLD = 'The notice prints two limits for this year with different amounts. Check which is right.';
export const NO_TAX_YEAR_HOLD = 'The tax year wasn’t read, so the year this limit is for can’t be told. Check it.';

// main's tax.BALANCE_OWING, on folded text
const BALANCE_OWING = /\b(balance|amount) owing\b|\b48500\b|\bsolde du\b|\bmontant du\b/;

// main's validate.NOA_TOTAL_PAYABLE, NOA_TOTAL_CREDITS and their tolerances, in cents
const TOTAL_PAYABLE = '43500';
const TOTAL_CREDITS = '48200';
const BALANCE_TOLERANCE_CENTS = 100;
const CARRIED_TOLERANCE_CENTS = 100;

const BELOW_ZERO_FIELDS = ['noa.total_income', 'noa.taxable_income', 'noa.refund', 'noa.rrsp_deduction_limit'];

const centsOf = (fact: CheckedFact | undefined): number | null => (fact === undefined ? null : toCents(fact.extractedValue));

// main's tax.flag_refund_on_balance_owing: the refund's line names a balance owing left of it
const refundOnBalanceOwing = ({ facts, document, citedWordsOf }: FamilyRuleInput): void => {
  const refund = facts.find((fact) => fact.fieldName === 'noa.refund');
  if (refund === undefined) return;
  const cited = citedWordsOf(refund);
  const citedIds = new Set(cited.map((word) => word.id));
  // #1083: the words at one height, whatever line ids the OCR gave them
  for (const key of new Set(cited.map((word) => printedLineKey(document, word)))) {
    const line = document.words
      .filter((word) => printedLineKey(document, word) === key)
      .sort((left, right) => left.boxX - right.boxX);
    const first = line.findIndex((word) => citedIds.has(word.id));
    if (BALANCE_OWING.test(fold(line.slice(0, first).map((word) => word.text).join(' ')))) {
      holdFact(refund, REFUND_ON_BALANCE_OWING_HOLD);
      return;
    }
  }
};

// main's noa.file_next_year: with no tax year read, next year's limit can't be filed under a year
const limitWithNoTaxYear = ({ facts }: FamilyRuleInput): void => {
  const limit = facts.find((fact) => fact.fieldName === 'noa.rrsp_deduction_limit');
  if (limit !== undefined && !facts.some((fact) => fact.fieldName === 'noa.tax_year')) holdFact(limit, NO_TAX_YEAR_HOLD);
};

// #971: the limit's own row and the statement's "Equals" row say one figure for one year. Two
// that differ are both held: neither is known to be the right one.
const LIMIT_ROW = /\.row_(?:[a-z_]+_)?deduction_limit_for$/;
const limitRowsThatDiffer = ({ facts }: FamilyRuleInput): void => {
  const byYear = new Map<number, CheckedFact[]>();
  for (const fact of facts) {
    if (!LIMIT_ROW.test(fact.fieldName) || fact.column?.kind !== 'printed') continue;
    byYear.set(fact.column.year, [...(byYear.get(fact.column.year) ?? []), fact]);
  }
  for (const rows of byYear.values()) {
    if (new Set(rows.map((fact) => fact.extractedValue)).size > 1) rows.forEach((fact) => holdFact(fact, LIMIT_ROWS_DIFFER_HOLD));
  }
};

const BALANCE_ROW_SIDES = new Set(['CR', 'DR', UNREAD_SIDE]);
// the carried sums double with each unread side; past this many the last row is held unchecked
const MAX_UNREAD_SIDES = 8;

// DR (owing) is positive, CR negative; an unread side is either (#653). Null: the amount is unknown.
const signedOptions = (row: NoticeRow): number[] | null => {
  if (row.amountCents === null || row.side === null || !BALANCE_ROW_SIDES.has(row.side)) return null;
  if (row.side === 'DR') return [row.amountCents];
  if (row.side === 'CR') return [-row.amountCents];
  return [row.amountCents, -row.amountCents];
};

const near = (left: number, right: number, tolerance: number): boolean => Math.abs(left - right) <= tolerance;

// #881: the row book's two labels for the result of the assessment, total payable less total
// credits. A notice prints both, one under the other, and adds that result once.
const RESULT_ROW = /\.row_(?:total_payable_minus_total_credits|balance_from_this_assessment)$/;
const isResult = (row: NoticeRow | undefined): boolean => row?.fact != null && RESULT_ROW.test(row.fact.fieldName);
// two result rows that say two figures. One with no CR or DR is compared by its amount alone
const pairDiffers = (upper: NoticeRow, lower: NoticeRow): boolean => {
  if (upper.amountCents === null || lower.amountCents === null) return false;
  const [high, low] = [signedOptions(upper), signedOptions(lower)];
  if (high === null || low === null) return !near(Math.abs(upper.amountCents), Math.abs(lower.amountCents), BALANCE_TOLERANCE_CENTS);
  return !high.some((value) => low.some((other) => near(value, other, BALANCE_TOLERANCE_CENTS)));
};

// a word printed as an amount with cents, past a closing bracket or a CR or DR glued on
const AMOUNT_WORD = /[0-9][.,][0-9]{2}$/;
const isAmountWord = (word: DocumentWord): boolean => AMOUNT_WORD.test(word.text.trim().replace(/(?:cr|dr|\))+$/i, ''));
// where a row is printed: its amount's first word, else its fact's box (a row the rules read has no
// amount words, #852). A box has no line, so a word is past it only once past the box's whole height.
type Place = Pick<DocumentWord, 'pageNumber' | 'boxY' | 'boxHeight'> & { line?: string };
const below = (word: DocumentWord, upper: Place): boolean => {
  if (word.pageNumber !== upper.pageNumber) return word.pageNumber > upper.pageNumber;
  return upper.line === undefined ? word.boxY >= upper.boxY + upper.boxHeight : word.boxY > upper.boxY;
};
const above = (word: DocumentWord, lower: Place): boolean => {
  if (word.pageNumber !== lower.pageNumber) return word.pageNumber < lower.pageNumber;
  return lower.line === undefined ? word.boxY + word.boxHeight <= lower.boxY : word.boxY < lower.boxY;
};
const placeOf = (row: NoticeRow): Place | undefined => row.amountWords?.[0] ?? row.fact ?? undefined;

// CR-2's C1 on #851: a printed line between two rows with an amount no row counted is missing from
// the sums, so a balance that disagrees is held unread, not as a mismatch it may not be
const lineLeftOut = (document: DocumentWords, rows: readonly NoticeRow[], from: NoticeRow, to: NoticeRow): boolean => {
  const top = placeOf(from);
  const bottom = placeOf(to);
  if (top === undefined || bottom === undefined) return false;
  const counted = new Set(rows.flatMap((row) => (row.amountWords ?? []).map((word) => word.id)));
  const onEnds = (word: DocumentWord): boolean =>
    [top, bottom].some((end) => end.line !== undefined && end.pageNumber === word.pageNumber && end.line === word.line);
  return document.words.some(
    (word) => isAmountWord(word) && !counted.has(word.id) && !onEnds(word) && below(word, top) && above(word, bottom),
  );
};

// main's validate._noa_balance_rules. A check holds only when no reading of an unread side
// passes it, so a printed side that failed its check moves no row and hides no real mismatch.
const balanceRules = (rows: readonly NoticeRow[], document: DocumentWords): void => {
  const at = rows.findIndex((row) => row.code === TOTAL_CREDITS);
  if (at === -1) return;
  // a total credits the rules read has no section: it takes total payable's, else the one after it (#852)
  const payableSection = rows.find((row) => row.code === TOTAL_PAYABLE)?.section ?? null;
  const section = rows[at].section ?? payableSection ?? rows.slice(at + 1).find((row) => row.section !== null)?.section ?? null;
  const inSection = (row: NoticeRow): boolean => row.section === section || row.section === null;
  const payable = rows.filter(inSection).find((row) => row.code === TOTAL_PAYABLE);
  const sided = rows.slice(at + 1).filter((row) => inSection(row) && row.side !== null);
  const owed = payable?.amountCents ?? null;
  const credits = rows[at].amountCents;
  const lastFact = sided.length > 1 ? sided[sided.length - 1].fact : null;
  const balances = sided.length > 0 ? signedOptions(sided[0]) : null;
  // a first row with no name but a counted amount still answers to the totals, through the last
  // balance: else a nameless copy of the last could pass it alone (CR-2's C2 on #851)
  const firstFact = sided.length === 0 ? null : (sided[0].fact ?? (sided[0].amountCents === null ? null : lastFact));
  // an amount a check needs that wasn't read holds the balance unchecked, never passes it (CR-1 on #712)
  if (firstFact !== null) {
    if (owed === null || credits === null || balances === null) {
      holdFact(firstFact, BALANCE_AMOUNT_UNREAD_HOLD);
    } else if (!balances.some((balance) => near(owed - credits, balance, BALANCE_TOLERANCE_CENTS))) {
      holdFact(firstFact, lineLeftOut(document, rows, rows[at], sided[0]) ? BALANCE_AMOUNT_UNREAD_HOLD : BALANCE_MISMATCH_HOLD);
    }
  }
  // the team’s ruling (11-15): two result rows, one directly under the other, that say two figures. The
  // page doesn't say which is right, so both are held, with a CR or DR or not, and so is the
  // balance below them, whichever it fits
  const after = rows.slice(at + 1).filter(inSection);
  const pairs = [after, sided].flatMap((list) => list.flatMap((row, index) => (index > 0 && isResult(row) && isResult(list[index - 1]) ? [[list[index - 1], row]] : [])));
  for (const [upper, lower] of pairs) {
    if (!pairDiffers(upper, lower)) continue;
    for (const row of [upper, lower]) if (row.fact !== null) holdFact(row.fact, BALANCE_MISMATCH_HOLD);
    if (lastFact !== null && lastFact !== upper.fact && lastFact !== lower.fact) holdFact(lastFact, BALANCE_PAIR_DIFFERS_HOLD);
  }
  if (sided.length < 2) return;
  const options = sided.map(signedOptions);
  if (options.some((values) => values === null)) {
    if (lastFact !== null) holdFact(lastFact, BALANCE_AMOUNT_UNREAD_HOLD);
    return;
  }
  // too many to try every sign: held unchecked rather than passed (CR-2 on #712)
  if (sided.filter((row) => row.side === UNREAD_SIDE).length > MAX_UNREAD_SIDES) {
    if (lastFact !== null) holdFact(lastFact, BALANCE_UNCHECKED_HOLD);
    return;
  }
  const known = options as number[][];
  // a result row directly under a result row says it again (#881): decided by the two labels and
  // their order, never by which rows fit. It is not added twice
  const restates = sided.map((row, index) => isResult(row) && isResult(sided[index - 1]));
  const carried = known
    .slice(0, -1)
    .filter((_, index) => !restates[index])
    .reduce((sums, values) => [...new Set(sums.flatMap((sum) => values.map((value) => sum + value)))], [0]);
  const lasts = known[known.length - 1];
  const agrees = carried.some((sum) => lasts.some((last) => near(sum, last, CARRIED_TOLERANCE_CENTS)));
  if (!agrees && lastFact !== null) {
    holdFact(lastFact, lineLeftOut(document, rows, rows[at], sided[sided.length - 1]) ? BALANCE_AMOUNT_UNREAD_HOLD : BALANCE_MISMATCH_HOLD);
  }
};

export const noaRules = (input: FamilyRuleInput): void => {
  const { facts, rows } = input;
  refundOnBalanceOwing(input);
  limitWithNoTaxYear(input);
  limitRowsThatDiffer(input);
  const single = (fieldName: string): CheckedFact | undefined => facts.find((fact) => fact.fieldName === fieldName);
  const net = centsOf(single('noa.net_income'));
  const taxable = centsOf(single('noa.taxable_income'));
  const taxableFact = single('noa.taxable_income');
  if (net !== null && taxable !== null && taxable > net && taxableFact !== undefined) holdFact(taxableFact, TAXABLE_OVER_NET_HOLD);
  for (const fieldName of BELOW_ZERO_FIELDS) {
    const fact = single(fieldName);
    const cents = centsOf(fact);
    if (fact !== undefined && cents !== null && cents < 0) holdFact(fact, BELOW_ZERO_HOLD);
  }
  balanceRules(rows, input.document);
};
