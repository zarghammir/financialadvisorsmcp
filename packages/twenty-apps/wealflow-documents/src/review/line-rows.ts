// No server imports here: the facts pane bundles this file into the browser.
import { approvesNothing } from './held-facts.ts';
import { onlySaysBlank } from './plain-blank.ts';

// #891: Review shows one row per line. Grouping only; no stored fact changes.

// Same text as T1_SUPPORTING_MARK (extract/t1-rows.ts), which the browser bundle can't import.
export const COPY_MARK = '.on_';

export type LineFact = {
  id: string;
  fieldName: string;
  status: string;
  extractedValue: string | null;
  editedValue: string | null;
  pageNumber: number | null;
  valueYear?: number | null;
  valueYearBasis?: string | null;
  holdReason?: string | null;
  extractionState?: string | null;
};

export type FoldedCopy<TFact> = { fact: TFact; agrees: boolean };

export type LineRow<TFact> = {
  fact: TFact;
  // false when the row is a copy: no answer was read, or the line's row was decided without it
  hasAnswer: boolean;
  folded: FoldedCopy<TFact>[];
  // the pane's own hold, never stored: pages that disagree, a line with no answer, or a copy
  // left undecided after its line's row was decided
  holdWords: string | null;
};

export const isCopy = (fieldName: string): boolean => fieldName.includes(COPY_MARK);

const lineName = (fieldName: string): string => (isCopy(fieldName) ? fieldName.slice(0, fieldName.lastIndexOf(COPY_MARK)) : fieldName);

// One document is one person's, so line and year are the whole key.
const lineKey = (fact: LineFact): string =>
  `${lineName(fact.fieldName)}|${typeof fact.valueYear === 'number' ? fact.valueYear : `basis ${fact.valueYearBasis ?? ''}`}`;

const shown = (fact: LineFact): string => ((fact.status === 'EDITED' ? fact.editedValue : fact.extractedValue) ?? '').trim();

// An amount written with or without commas and cents is the same amount; anything else is text.
const PLAIN_AMOUNT = /^-?[0-9]+(\.[0-9]+)?$/;
export const sameAmount = (left: string, right: string): boolean => {
  const [a, b] = [left, right].map((text) => text.trim().replace(/[$,\s]/g, ''));
  if (a === '' || b === '') return false;
  return PLAIN_AMOUNT.test(a) && PLAIN_AMOUNT.test(b) ? Number(a) === Number(b) : a === b;
};

// #926: a line found blank on the form is an outcome already stored, not a value to decide. It
// is no row, is counted nowhere and is never approved in bulk. One with any value, or one
// somebody decided, is a row like any other.
export const BLANK_STATE = 'blank';
// export const isSettledBlank = (fact: LineFact): boolean =>
//   fact.extractionState === BLANK_STATE && fact.status === 'PENDING' && shown(fact) === '';
// #1230: a blank whose reason says more than that the line is blank asks a check (plain-blank.ts)
export { PLAIN_BLANK_HOLDS } from './plain-blank.ts';
export const isSettledBlank = (fact: LineFact): boolean =>
  fact.extractionState === BLANK_STATE && fact.status === 'PENDING' && shown(fact) === '' && onlySaysBlank(fact.holdReason);

const pageWords = (fact: LineFact): string =>
  Number.isInteger(fact.pageNumber) && (fact.pageNumber as number) >= 1 ? `page ${fact.pageNumber}` : 'a page with no number';

const listed = (pages: string[]): string => {
  const unique = [...new Set(pages)];
  return unique.length <= 1 ? (unique[0] ?? '') : `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
};

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

// #1190: a value no page gave is no different amount. With the row's own value empty, its pages
// differ only when the copies print two amounts between them.
const differingCopies = <TFact extends LineFact>(row: TFact, folded: FoldedCopy<TFact>[]): FoldedCopy<TFact>[] => {
  const valued = folded.filter((copy) => copy.fact.status !== 'REJECTED' && shown(copy.fact) !== '');
  if (shown(row) !== '') return valued.filter((copy) => !copy.agrees);
  return valued.every((copy) => sameAmount(shown(valued[0].fact), shown(copy.fact))) ? [] : valued;
};

const holdFor = <TFact extends LineFact>(row: TFact, hasAnswer: boolean, folded: FoldedCopy<TFact>[]): string | null => {
  const differing = differingCopies(row, folded);
  const pages = listed([row, ...differing.map((copy) => copy.fact)].map(pageWords));
  if (!hasAnswer) {
    const all = listed([row, ...folded.map((copy) => copy.fact)].map(pageWords));
    return differing.length > 0
      ? `No answer was read for this line, and ${pages} show different amounts. Check it on the page.`
      : `No answer was read for this line. It is printed on ${all}. Check it on the page.`;
  }
  if (differing.length > 0) return `${sentence(pages)} show different amounts for this line. Check which is right.`;
  // an empty answer beside its copies: held by its stored words, else by these
  const present = folded.filter((copy) => copy.fact.status !== 'REJECTED');
  if (shown(row) !== '' || present.length === 0 || (row.holdReason ?? '').trim() !== '') return null;
  const printing = [...new Set(present.filter((copy) => shown(copy.fact) !== '').map((copy) => pageWords(copy.fact)))];
  return printing.length === 0
    ? `No amount was read for this line on ${listed([row, ...present.map((copy) => copy.fact)].map(pageWords))}. Check it on the page.`
    : `No amount was read for this line on ${pageWords(row)}. ${sentence(listed(printing))} ${printing.length === 1 ? 'prints' : 'print'} it. Check it on the page.`;
};

const DECIDED_WORDS: Readonly<Record<string, string>> = { APPROVED: 'approved', EDITED: 'changed', REJECTED: 'rejected' };

// A copy still to decide after its line's row was decided: it is shown, never left unseen.
const leftBehindWords = (copy: LineFact, owner: LineFact): string => {
  const differs = owner.status !== 'REJECTED' && !sameAmount(shown(owner), shown(copy));
  return `${sentence(pageWords(copy))} also shows this line and is not decided yet. The value on ${pageWords(owner)} was already ${DECIDED_WORDS[owner.status] ?? 'decided'}${differs ? ', with a different amount' : ''}. Check it on the page.`;
};

const byPage = (left: LineFact, right: LineFact): number => (left.pageNumber ?? Number.MAX_SAFE_INTEGER) - (right.pageNumber ?? Number.MAX_SAFE_INTEGER);

const hasNoYear = (fact: LineFact): boolean => typeof fact.valueYear !== 'number' && (fact.valueYearBasis ?? '') === '';

export const lineRows = <TFact extends LineFact>(every: readonly TFact[]): LineRow<TFact>[] => {
  const facts = every.filter((fact) => !isSettledBlank(fact));
  const answers = new Map<string, TFact[]>();
  for (const fact of facts) if (!isCopy(fact.fieldName)) answers.set(fact.fieldName, [...(answers.get(fact.fieldName) ?? []), fact]);
  // A copy with no year and no basis is its line's when the line has one answer; it never gives
  // the row its own "not tied to a year".
  const keyOf = (fact: TFact): string => {
    const own = answers.get(lineName(fact.fieldName)) ?? [];
    return isCopy(fact.fieldName) && hasNoYear(fact) && own.length === 1 ? lineKey(own[0]) : lineKey(fact);
  };
  const copies = new Map<string, TFact[]>();
  // The line's row: its first answer, or with no answer its earliest-page copy.
  const owners = new Map<string, TFact>();
  for (const fact of facts) {
    const key = keyOf(fact);
    if (isCopy(fact.fieldName)) copies.set(key, [...(copies.get(key) ?? []), fact]);
    else if (!owners.has(key)) owners.set(key, fact);
  }
  for (const [key, found] of copies) if (!owners.has(key)) owners.set(key, [...found].sort(byPage)[0]);
  // Once the row is decided, a copy still to decide is no longer evidence under it.
  const leftBehind = (copy: TFact, owner: TFact): boolean => copy.status === 'PENDING' && owner.status !== 'PENDING';

  const rows: LineRow<TFact>[] = [];
  for (const fact of facts) {
    const copy = isCopy(fact.fieldName);
    const owner = owners.get(keyOf(fact)) ?? fact;
    if (copy && owner.id !== fact.id) {
      if (leftBehind(fact, owner)) rows.push({ fact, hasAnswer: false, folded: [], holdWords: leftBehindWords(fact, owner) });
      continue;
    }
    const hasAnswer = !copy;
    const folded =
      owner.id === fact.id
        ? (copies.get(keyOf(fact)) ?? [])
            .filter((other) => other.id !== fact.id && !leftBehind(other, fact))
            .map((other) => ({ fact: other, agrees: sameAmount(shown(fact), shown(other)) }))
        : [];
    rows.push({ fact, hasAnswer, folded, holdWords: holdFor(fact, hasAnswer, folded) });
  }
  return rows;
};

const stored = (fact: LineFact): string => (fact.holdReason ?? '').trim();

// Every reason the row is held, as the pane prints it: the row's stored hold, the pane's own,
// and the stored hold of a copy under it that is still to decide. Empty when the row is not held.
const rowHoldWords = (row: LineRow<LineFact>): string =>
  [
    stored(row.fact),
    row.holdWords ?? '',
    ...row.folded.filter((copy) => copy.fact.status === 'PENDING' && stored(copy.fact) !== '').map((copy) => `${sentence(pageWords(copy.fact))}: ${stored(copy.fact)}`),
  ]
    .filter((words) => words !== '')
    .join(' ');

// "Also on page 12 (a worksheet)": the evidence line under a row, one per folded copy.
// "another page" adds nothing after a page number, so it is left out.
export const evidenceLine = (copy: FoldedCopy<LineFact>, pageKind: string | null, value: string): string => {
  const where = `${pageWords(copy.fact)}${pageKind === null || pageKind === 'another page' ? '' : ` (${pageKind})`}`;
  if (copy.fact.status === 'REJECTED') return `${sentence(where)}: rejected`;
  return copy.agrees ? `Also on ${where}` : `${sentence(where)} shows ${value}`;
};

// What "Approve all" may take: undecided values on a row the pane does not show as held.
// Worked out from every value of the document, decided ones included, exactly as the pane's
// rows are, so the pane and the server never count a value the screen holds.
export const readyOnLines = <TFact extends LineFact & { holdReason: string | null }>(facts: readonly TFact[]): { ready: TFact[]; held: TFact[] } => {
  const notHeld = new Set<string>();
  for (const row of lineRows(facts)) if (rowHoldWords(row) === '') for (const fact of [row.fact, ...row.folded.map((copy) => copy.fact)]) notHeld.add(fact.id);
  const pending = facts.filter((fact) => fact.status === 'PENDING' && !isSettledBlank(fact));
  // return { ready: pending.filter((fact) => notHeld.has(fact.id)), held: pending.filter((fact) => !notHeld.has(fact.id)) };
  // #1220: a value with nothing read waits for its own Fix or resolve, held or not
  const ready = (fact: TFact) => notHeld.has(fact.id) && !approvesNothing(fact);
  return { ready: pending.filter(ready), held: pending.filter((fact) => !ready(fact)) };
};

type HeldLineFact = LineFact & { holdReason: string | null };

// Approving a row also approves these: undecided copies with no hold that show the row's amount.
// A copy with a different amount is never among them.
export const copiesApprovedWith = <TFact extends HeldLineFact>(row: TFact, facts: readonly TFact[]): TFact[] => {
  const line = lineRows(facts.some((fact) => fact.id === row.id) ? facts : [row, ...facts])
    .map((found) => [found.fact, ...found.folded.map((copy) => copy.fact)])
    .find((members) => members.some((fact) => fact.id === row.id));
  return sameAmountCopies(row, line ?? []);
};

const sameAmountCopies = <TFact extends HeldLineFact>(row: TFact, members: readonly TFact[]): TFact[] =>
  members.filter(
    (fact) =>
      fact.id !== row.id &&
      isCopy(fact.fieldName) &&
      fact.status === 'PENDING' &&
      stored(fact) === '' &&
      sameAmount(shown(row), shown(fact)),
  );

// What "Approve all" takes (11-23): what one Approve on every undecided row would, held rows
// included, each with its same-amount copies. A copy showing another amount stays undecided, and a
// SIN row is never approved in bulk: it waits for its own Approve.
// export const approveAllOnLines = <TFact extends HeldLineFact>(facts: readonly TFact[], isSin: (fieldName: string) => boolean): TFact[] =>
//   lineRows(facts)
//     .filter((row) => row.fact.status === 'PENDING' && !isSin(row.fact.fieldName))
//     .flatMap((row) => [row.fact, ...sameAmountCopies(row.fact, row.folded.map((copy) => copy.fact))]);
export const approveAllOnLines = <TFact extends HeldLineFact>(facts: readonly TFact[], isSin: (fieldName: string) => boolean): TFact[] =>
  approveAllGroups(facts, isSin).flat();

// The same set, one group per row: the row and the copies its Approve takes with it.
// export const approveAllGroups = <TFact extends HeldLineFact>(facts: readonly TFact[], isSin: (fieldName: string) => boolean): TFact[][] =>
//   lineRows(facts)
//     .filter((row) => row.fact.status === 'PENDING' && !isSin(row.fact.fieldName))
//     .map((row) => [row.fact, ...sameAmountCopies(row.fact, row.folded.map((copy) => copy.fact))]);
// #1220: a row with nothing read is skipped, never approved as an empty value; it stays to decide
export const approveAllGroups = <TFact extends HeldLineFact>(facts: readonly TFact[], isSin: (fieldName: string) => boolean): TFact[][] =>
  lineRows(facts)
    .filter((row) => row.fact.status === 'PENDING' && !isSin(row.fact.fieldName) && !approvesNothing(row.fact))
    .map((row) => [row.fact, ...sameAmountCopies(row.fact, row.folded.map((copy) => copy.fact))]);

// The rows Approve all leaves for the advisor because nothing was read for them.
export const approveAllSkipped = <TFact extends HeldLineFact>(facts: readonly TFact[], isSin: (fieldName: string) => boolean): TFact[] =>
  lineRows(facts)
    .filter((row) => row.fact.status === 'PENDING' && !isSin(row.fact.fieldName) && approvesNothing(row.fact))
    .map((row) => row.fact);

// The list the pane draws: one value per row, carrying the pane's hold beside any stored one.
export const paneRows = <TFact extends HeldLineFact>(facts: readonly TFact[]): { listed: TFact[]; foldedUnder: Map<string, FoldedCopy<TFact>[]> } => {
  const rows = lineRows(facts);
  return {
    listed: rows.map((row) => {
      const words = rowHoldWords(row);
      return words === stored(row.fact) ? row.fact : { ...row.fact, holdReason: words };
    }),
    foldedUnder: new Map(rows.filter((row) => row.folded.length > 0).map((row) => [row.fact.id, row.folded])),
  };
};

// #1257: the rows still to decide, as the pane lists them: one per line, a SIN row included, a
// settled blank never. Every list that counts a document's lines to check counts these.
// export const openRowCount = <TFact extends HeldLineFact>(facts: readonly TFact[]): number =>
//   paneRows(facts).listed.filter((fact) => fact.status === 'PENDING').length;
// #1259 review P1-a: counted on the table the pane draws, a line's years in one row: openRowCount, open-rows.ts

// The row a stored value is seen in: its own, or the row it is evidence under.
export const rowIdOf = (factId: string | null, facts: readonly LineFact[]): string | null => {
  if (factId === null) return null;
  const row = lineRows(facts).find((found) => found.fact.id === factId || found.folded.some((copy) => copy.fact.id === factId));
  return row?.fact.id ?? null;
};

// The grey line under a row in the list: where else the same amount is printed.
export const alsoOnWords = (folded: readonly FoldedCopy<LineFact>[]): string | null => {
  const pages = folded.filter((copy) => copy.agrees && copy.fact.status !== 'REJECTED').map((copy) => pageWords(copy.fact));
  return pages.length === 0 ? null : `Also on ${listed(pages)}`;
};
