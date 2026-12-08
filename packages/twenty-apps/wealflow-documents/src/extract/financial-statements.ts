import { type CheckedFact, type FamilyRuleInput, holdFact } from './check-facts.ts';
import { type DocumentWord, type PageWords, pageLines } from './document-words.ts';
import { fold, readMoney, toCents } from './read-values.ts';

// #986: a company's financial statements. The model picks each row and cites it, because every
// accountant labels rows differently; the rules here only choose the pages and hold what is unsure.
// README, "Reading a company's financial statements", has the design.

export const FS_PREFIX = 'financial_statements';

export const FS_MONEY_KEYS = [
  'cash',
  'total_current_assets',
  'total_assets',
  'total_current_liabilities',
  'total_liabilities',
  'share_capital',
  'retained_earnings',
  'total_equity',
  'total_liabilities_and_equity',
  'revenue',
  'income_before_tax',
  'income_taxes',
  'net_income',
  'dividends',
] as const;

const MONEY_FIELDS: ReadonlySet<string> = new Set(FS_MONEY_KEYS.map((key) => `${FS_PREFIX}.${key}`));

export const FS_HOLDS = {
  sign: 'A bracket or minus sign is printed beside this amount and wasn’t read with it. Check whether it is negative.',
  noYearHeading: 'The year heading above this amount wasn’t found, so its year column isn’t sure. Check it on the page.',
  earlierYear: 'This amount is printed under an earlier year’s heading, not the latest year. Check it on the page.',
  betweenColumns: 'This amount doesn’t sit under one year heading. Check which year it is for.',
  yearEndDiffers: 'The latest year heading on this page isn’t the year of the year end that was read. Check the year.',
  columnUnproven: 'This amount isn’t in the column of amounts nearest its year heading, so its year isn’t sure. Check which year it is for.',
  loss: 'This amount’s line says loss, deficit or deficiency, and it was read with no minus. Check whether it is negative.',
  thousands: 'A page of this file says thousands or millions, so its amounts may be in thousands. The amount is kept as printed, not multiplied. Check it.',
  unbalanced: 'Total assets don’t equal liabilities plus equity as read. Check these totals on the page.',
  balanceUnchecked: 'The balance couldn’t be checked for this total, because a total it needs wasn’t read. Check this total on the page.',
  sameWords: 'This total was read from the same printed words as another total. Check it on the page.',
} as const;


// A statement's title, as the page's own heading prints it, English and French
const STATEMENT_TITLE =
  /\bbalance sheet\b|\bstatements? of financial position\b|\bincome statement\b|\bstatements? of (?:income|earnings|operations|loss|profit and loss|comprehensive income|retained earnings|deficit|changes in equity|cash flows?)\b|\bstatements? of (?:income|earnings|operations|loss) and (?:retained earnings|deficit)\b|\bbilan\b|\betat des? (?:resultats|la situation financiere|benefices non repartis|flux de tresorerie)\b/;
const NOTES_TITLE = /\bnotes? (?:to|on) (?:the )?(?:consolidated )?financial statements?\b|\bnotes (?:afferentes|complementaires)\b/;
const REPORT_TITLE = /\bcompilation engagement report\b|\bnotice to reader\b|\bavis au lecteur\b|\breview engagement report\b|\bauditor'?s?'? report\b|\brapport de l'auditeur\b|\brapport de mission\b/;

// Where a page's own heading is printed: its first few lines and its top part, read as one text. A
// footer names the notes too ("see notes to the financial statements"), so place decides.
const HEADING_LINES = 6;
const HEADING_ZONE = 0.3;
const headingText = (page: PageWords): string =>
  fold(
    pageLines(page.words)
      .filter((line, index) => index < HEADING_LINES || Math.min(...line.map((word) => word.boxY)) < HEADING_ZONE)
      .map((line) => line.map((word) => word.text).join(' '))
      .join(' '),
  ).replace(/\s+/g, ' ');
// An amount, never a contents page's page number or a year: three digits or more, or cents
const isAmount = (text: string): boolean => {
  const value = readMoney(text.trim());
  return value !== undefined && !/^(?:19|20)[0-9]{2}$/.test(text.trim()) && /[0-9]{3}|[.,][0-9]{2}$/.test(text);
};
const MIN_AMOUNTS = 3;

export const isNotesPage = (page: PageWords): boolean => NOTES_TITLE.test(headingText(page));
export const isStatementPage = (page: PageWords): boolean =>
  !isNotesPage(page) && STATEMENT_TITLE.test(headingText(page)) && page.words.filter((word) => isAmount(word.text)).length >= MIN_AMOUNTS;
const isReportPage = (page: PageWords): boolean => !isNotesPage(page) && REPORT_TITLE.test(headingText(page));

// The cover (the file's first page), the page that titles the accountant's report, and every
// statement page; never a notes page. With no statement page found, nothing is sent.
export const statementPages = (pages: readonly PageWords[]): PageWords[] => {
  const inOrder = [...pages].sort((left, right) => left.pageNumber - right.pageNumber);
  const statements = inOrder.filter(isStatementPage);
  if (statements.length === 0) return [];
  const cover = inOrder.slice(0, 1).filter((page) => !isNotesPage(page));
  const chosen = new Set([...cover, ...inOrder.filter(isReportPage), ...statements]);
  return inOrder.filter((page) => chosen.has(page));
};

// The unit is said once, in many shapes ("in $'000", "(Thousands)", "en k$"), so any scale word
// counts, held side: a name such as "Thousand Oaks" holds too. Never one right after a number
// ("1 million" is an amount: a number, not a year, just before it on its own line), and a 000 only
// with a $, ', bracket, s or currency on it.
const SCALE_WORD = /^(?:thousands?|millions?|milliers?|milliards?|billions?|k\$|\$k|m\$|\$m)$/;
const THOUSANDS_ZEROS = /^\$?'?000(?:'?s)?$/;
const SCALE_CURRENCY = /^(?:\$|\(|cad|cdn|cad\$|\$cad|usd|us\$)$/;
const bareWord = (text: string): string => fold(text.trim()).replace(/^[([]+|[)\],.;:]+$/g, '');
export const printsScaleNote = (words: readonly (Pick<DocumentWord, 'text'> & Partial<Pick<DocumentWord, 'line'>>)[]): boolean =>
  words.some((word, index) => {
    const folded = fold(word.text.trim());
    const bare = bareWord(word.text);
    const previous = index > 0 && words[index - 1].line === word.line ? words[index - 1] : undefined;
    const before = previous === undefined ? '' : fold(previous.text.trim());
    const after = index + 1 < words.length && words[index + 1].line === word.line ? words[index + 1].text.trim() : '';
    if (SCALE_WORD.test(bare)) return folded.startsWith('(') || !/[0-9]/.test(before) || /^(?:19|20)[0-9]{2}[,.;:)]*$/.test(before);
    if (!THOUSANDS_ZEROS.test(bare)) return false;
    return /[$'()]/.test(folded) || bare.endsWith('s') || SCALE_CURRENCY.test(before) || after.startsWith(')');
  });

const YEAR = /^(?:19|20)[0-9]{2}$/;
const CURRENCY_MARK = /^(?:\$|cad|cdn|cad\$|\$cad)$/i;
const OPENING_SIGN = /^(?:\(\$?|\$?\(|[-−–])$/;
const CLOSING_SIGN = /^\)/;
// one column's reach to each side when a page prints a single year heading (judgment: no real sample yet)
const LONE_COLUMN_REACH = 0.1;

const centreX = (box: Pick<DocumentWord, 'boxX' | 'boxWidth'>): number => box.boxX + box.boxWidth / 2;
const centreY = (box: Pick<DocumentWord, 'boxY' | 'boxHeight'>): number => box.boxY + box.boxHeight / 2;

type Heading = { year: number; word: DocumentWord };

// The year headings an amount sits under: the nearest row of words above it that prints two years
// or more, or nothing but years and currency marks. A title's date is a sentence, so never a row.
const headingsAbove = (pageWords: readonly DocumentWord[], amount: readonly DocumentWord[]): Heading[] | undefined => {
  const top = Math.min(...amount.map((word) => word.boxY));
  const years = pageWords.filter((word) => YEAR.test(word.text.trim()) && centreY(word) < top && !amount.includes(word));
  const rows: DocumentWord[][] = [];
  for (const word of [...years].sort((left, right) => centreY(right) - centreY(left))) {
    const row = rows.find((one) => Math.abs(centreY(one[0]) - centreY(word)) <= word.boxHeight * 0.6);
    if (row === undefined) rows.push([word]);
    else row.push(word);
  }
  for (const row of rows) {
    const beside = pageWords.filter((word) => Math.abs(centreY(word) - centreY(row[0])) <= row[0].boxHeight * 0.6);
    const onlyYears = beside.every((word) => YEAR.test(word.text.trim()) || CURRENCY_MARK.test(word.text.trim()));
    if (new Set(row.map((word) => word.text.trim())).size >= 2 || onlyYears) {
      return row.map((word) => ({ year: Number(word.text.trim()), word })).sort((left, right) => centreX(left.word) - centreX(right.word));
    }
  }
  return undefined;
};

type Placed = { kind: 'under'; year: number; latest: number; heading: DocumentWord } | { kind: 'none' } | { kind: 'between' };

// Each heading owns the strip around it, out to halfway to its neighbours. An amount is under a
// heading when its middle is in that strip and it reaches over no other heading.
const placeUnderHeading = (pageWords: readonly DocumentWord[], amount: readonly DocumentWord[]): Placed => {
  const headings = headingsAbove(pageWords, amount);
  if (headings === undefined) return { kind: 'none' };
  // one year printed twice in the row: which is the column's can't be told
  if (new Set(headings.map((heading) => heading.year)).size !== headings.length) return { kind: 'between' };
  const centres = headings.map((heading) => centreX(heading.word));
  const pitches = centres.slice(1).map((centre, index) => centre - centres[index]);
  const reach = pitches.length === 0 ? LONE_COLUMN_REACH : Math.min(...pitches) / 2;
  const left = Math.min(...amount.map((word) => word.boxX));
  const right = Math.max(...amount.map((word) => word.boxX + word.boxWidth));
  const middle = (left + right) / 2;
  const own = headings.filter((_, index) => Math.abs(centres[index] - middle) < reach);
  const reached = headings.filter((_, index) => centres[index] > left && centres[index] < right);
  if (own.length !== 1 || reached.some((heading) => heading !== own[0])) return { kind: 'between' };
  return { kind: 'under', year: own[0].year, latest: Math.max(...headings.map((heading) => heading.year)), heading: own[0].word };
};

// a bracket or a minus printed as its own word right beside the cited amount, on its line. Within a
// few characters only: a dash in the next column is that year's nil, not this amount's sign.
const SIGN_REACH_CHARACTERS = 3;
const characterWidth = (word: DocumentWord): number => word.boxWidth / Math.max([...word.text].length, 1);
const signLeftOut = (pageWords: readonly DocumentWord[], amount: readonly DocumentWord[]): boolean => {
  const line = pageWords.filter((word) => word.line === amount[0].line).sort((left, right) => left.boxX - right.boxX);
  const leftmost = amount.reduce((best, word) => (word.boxX < best.boxX ? word : best));
  const rightmost = amount.reduce((best, word) => (word.boxX + word.boxWidth > best.boxX + best.boxWidth ? word : best));
  const characters = amount.reduce((sum, word) => sum + Math.max([...word.text].length, 1), 0);
  const reach = (SIGN_REACH_CHARACTERS * amount.reduce((sum, word) => sum + word.boxWidth, 0)) / characters;
  const before = line[line.indexOf(leftmost) - 1];
  const after = line[line.indexOf(rightmost) + 1];
  const opens = before !== undefined && OPENING_SIGN.test(before.text.trim()) && leftmost.boxX - (before.boxX + before.boxWidth) <= reach;
  const closes = after !== undefined && CLOSING_SIGN.test(after.text.trim()) && after.boxX - (rightmost.boxX + rightmost.boxWidth) <= reach;
  return opens || closes;
};

// CR-2 B4 on #993: with an inner and an outer column a year, last year's inner column sits nearer
// this year's heading than its own. So the amount must be in the column of amounts nearest its
// heading: the page's amounts below the headings, grouped by where each ends (its bracket included).
const COLUMN_GAP_CHARACTERS = 1.5;
const inHeadingsOwnColumn = (pageWords: readonly DocumentWord[], heading: DocumentWord, amount: readonly DocumentWord[]): boolean => {
  const amounts = pageWords.filter((word) => centreY(word) > centreY(heading) && isAmount(word.text));
  const [number] = amount.filter((word) => isAmount(word.text)).sort((left, right) => right.boxX - left.boxX);
  if (number === undefined || !amounts.includes(number)) return false;
  const widths = amounts.map(characterWidth).sort((left, right) => left - right);
  const gap = COLUMN_GAP_CHARACTERS * widths[Math.floor(widths.length / 2)];
  const cellRight = (word: DocumentWord): number => {
    const end = word.boxX + word.boxWidth;
    const bracket = pageWords.find((other) => other.line === word.line && CLOSING_SIGN.test(other.text.trim()) && other.boxX >= end && other.boxX - end <= SIGN_REACH_CHARACTERS * characterWidth(word));
    return bracket === undefined ? end : bracket.boxX + bracket.boxWidth;
  };
  const cells = amounts.map((word) => ({ word, right: cellRight(word) })).sort((left, right) => left.right - right.right);
  const columns: (typeof cells)[] = [];
  for (const cell of cells) {
    const last = columns[columns.length - 1];
    if (last !== undefined && cell.right - last[last.length - 1].right <= gap) last.push(cell);
    else columns.push([cell]);
  }
  const middle = centreX(heading);
  const distances = columns.map((column) => {
    const left = Math.min(...column.map((cell) => cell.word.boxX));
    const right = Math.max(...column.map((cell) => cell.right));
    return Math.max(left - middle, middle - right, 0);
  });
  const nearest = columns.filter((_, index) => distances[index] === Math.min(...distances));
  return nearest.length === 1 && nearest[0].some((cell) => cell.word === number);
};

// CR-2 B1 on #993: many small companies print a loss with no bracket, under a label that says so.
// A label may wrap, so the lines above count too, up to the nearest one printing an amount; a year
// in a label ("Net loss for the year ended December 31, 2024") is no stop. A heading such as
// "Shareholders' deficiency" then holds the rows under it, the safe side.
const LOSS_WORD = /^(?:loss|losses|deficit|deficits|deficiency|deficiencies|perte|pertes|insuffisance)$/;
const lineNamesLoss = (pageWords: readonly DocumentWord[], amount: readonly DocumentWord[]): boolean => {
  const sameRow = (word: DocumentWord): boolean => word.line === amount[0].line || Math.abs(centreY(word) - centreY(amount[0])) <= amount[0].boxHeight * 0.6;
  const label = pageWords.filter(sameRow);
  const above = pageLines(pageWords.filter((word) => !sameRow(word) && centreY(word) < centreY(amount[0]))).reverse();
  for (const line of above) {
    if (line.some((word) => isAmount(word.text))) break;
    label.push(...line);
  }
  return label.some((word) => fold(word.text).split(/[^\p{L}]+/u).some((part) => LOSS_WORD.test(part)));
};

// The family's checks, after every value matched its cited words. Each only holds a fact, or says
// which year's column it is printed under; none changes a value.
export const financialStatementRules = ({ facts, document, readDocument, citedWordsOf }: FamilyRuleInput): void => {
  const money = facts.filter((fact) => MONEY_FIELDS.has(fact.fieldName) && fact.extractedValue !== '');
  const yearEnd = facts.find((fact) => fact.fieldName === `${FS_PREFIX}.year_end`)?.extractedValue;
  const yearEndYear = yearEnd === undefined ? undefined : Number(yearEnd.slice(0, 4));
  const scaled = [...new Set(readDocument.words.map((word) => word.pageNumber))].some((pageNumber) => printsScaleNote(readDocument.words.filter((word) => word.pageNumber === pageNumber)));
  for (const fact of money) {
    const cited = citedWordsOf(fact);
    if (cited.length === 0) continue;
    const pageWords = document.words.filter((word) => word.pageNumber === fact.pageNumber);
    if (signLeftOut(pageWords, cited)) holdFact(fact, FS_HOLDS.sign);
    const cents = toCents(fact.extractedValue);
    if (cents !== null && cents > 0 && lineNamesLoss(pageWords, cited)) holdFact(fact, FS_HOLDS.loss);
    const placed = placeUnderHeading(pageWords, cited);
    if (placed.kind === 'none') holdFact(fact, FS_HOLDS.noYearHeading);
    else if (placed.kind === 'between') {
      fact.column = { kind: 'unplaced' };
      holdFact(fact, FS_HOLDS.betweenColumns);
    } else if (!inHeadingsOwnColumn(pageWords, placed.heading, cited)) {
      fact.column = { kind: 'unplaced' };
      holdFact(fact, FS_HOLDS.columnUnproven);
    } else {
      fact.column = { kind: 'printed', year: placed.year };
      if (placed.year !== placed.latest) holdFact(fact, FS_HOLDS.earlierYear);
      else if (yearEndYear !== undefined && yearEndYear !== placed.latest) holdFact(fact, FS_HOLDS.yearEndDiffers);
    }
    if (scaled) holdFact(fact, FS_HOLDS.thousands);
  }

  // assets = liabilities + equity, on the amounts as read, whatever else holds them. A total is
  // clean only when a check it took part in ran and passed (CR-2 B2 on #993).
  type Total = { fact: CheckedFact; cents: number; wordIds: ReadonlySet<string> };
  const amountOf = (key: string): Total | undefined => {
    const fact = money.find((one) => one.fieldName === `${FS_PREFIX}.${key}`);
    const cents = fact === undefined ? null : toCents(fact.extractedValue);
    return fact === undefined || cents === null ? undefined : { fact, cents, wordIds: new Set(citedWordsOf(fact).map((word) => word.id)) };
  };
  const read = ['total_assets', 'total_liabilities', 'total_equity', 'total_liabilities_and_equity'].map(amountOf);
  const totals = read.flatMap((one) => (one === undefined ? [] : [one]));
  // two totals cited at one printed word: one is at the wrong row, and a check of the two proves nothing
  const shared = totals.filter((one) => totals.some((other) => other !== one && [...one.wordIds].some((id) => other.wordIds.has(id))));
  for (const one of shared) holdFact(one.fact, FS_HOLDS.sameWords);
  const [assets, liabilities, equity, both] = read.map((one) => (one === undefined || shared.includes(one) ? undefined : one));
  const checks: { totals: Total[]; passes: boolean }[] = [];
  if (assets !== undefined && liabilities !== undefined && equity !== undefined) checks.push({ totals: [assets, liabilities, equity], passes: assets.cents === liabilities.cents + equity.cents });
  if (assets !== undefined && both !== undefined) checks.push({ totals: [assets, both], passes: assets.cents === both.cents });
  if (liabilities !== undefined && equity !== undefined && both !== undefined) checks.push({ totals: [liabilities, equity, both], passes: both.cents === liabilities.cents + equity.cents });
  if (checks.some((one) => !one.passes)) for (const one of totals) holdFact(one.fact, FS_HOLDS.unbalanced);
  else for (const one of totals) if (assets === undefined || !checks.some((check) => check.totals.includes(one))) holdFact(one.fact, FS_HOLDS.balanceUnchecked);
};
