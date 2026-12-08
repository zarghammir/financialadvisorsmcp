import { MARK_RULES, numberedPlaceOf, pageMarksOf } from '../classify/family-marks.ts';
import type { ClassifiedFamily } from '../classify/family.ts';
import { pageLines } from '../extract/document-words.ts';
import { type ShownPage, type ShownWord } from '../sin-gate/gate.ts';
import { type SinFingerprint } from './sin-fingerprint.ts';

// A return can print a spouse's or a dependant's SIN beside the filer's. A SIN whose label, on its
// own line or the two above it, names another person is not the filer's.
const OTHER_PERSON = /\b(spouse|partner|common-law|their|dependants?|dependents?|child|children|conjoint|conjointe|enfants?|charge)\b/i;
const LINES_ABOVE = 2;
// The tie-break's reach: a column heading can sit this many lines above the SIN under it.
const COLUMN_LINES_ABOVE = 6;

export type FilerFingerprint =
  | { state: 'one'; fingerprint: SinFingerprint }
  | { state: 'none' }
  // two different SINs on one page could each be the filer's: none is chosen, so matching falls back
  | { state: 'several' }
  // the filer's own page may be one not seen: refused, withdrawn, or an identification page not read
  | { state: 'unseen' };

// Kept in sinFingerprint once a reading chose no filer, so the automatic attach can say why (#1048).
export const SEVERAL_FILERS = 'several';
export const FILER_PAGE_NOT_SEEN = 'filer_page_not_seen';

type Placed = { lines: ShownWord[][]; at: number; first: ShownWord };

const place = (page: ShownPage, wordIndexes: readonly number[]): Placed | undefined => {
  const lines = pageLines(page.words);
  const first = page.words[Math.min(...wordIndexes)];
  const at = lines.findIndex((line) => line.includes(first));
  return at < 0 ? undefined : { lines, at, first };
};

const labelledForAnother = (page: ShownPage, wordIndexes: readonly number[]): boolean => {
  const placed = place(page, wordIndexes);
  if (placed === undefined) return false;
  const { lines, at, first } = placed;
  const before = lines[at].slice(0, lines[at].indexOf(first));
  const label = [...lines.slice(Math.max(0, at - LINES_ABOVE), at).flat(), ...before].map((word) => word.text).join(' ');
  return OTHER_PERSON.test(label);
};

// A heading straight above the SIN, further up than the label window: only words that share the
// SIN's own columns count, so a spouse heading over another column says nothing about this one.
const underAnothersHeading = (page: ShownPage, wordIndexes: readonly number[]): boolean => {
  const placed = place(page, wordIndexes);
  if (placed === undefined) return false;
  const { lines, at } = placed;
  const own = wordIndexes.map((index) => page.words[index]).filter((word) => lines[at].includes(word));
  const left = Math.min(...own.map((word) => word.boxX));
  const right = Math.max(...own.map((word) => word.boxX + word.boxWidth));
  const above = lines
    .slice(Math.max(0, at - COLUMN_LINES_ABOVE), at)
    .flat()
    .filter((word) => word.boxX < right && word.boxX + word.boxWidth > left);
  return OTHER_PERSON.test(above.map((word) => word.text).join(' '));
};

// The page's SINs that could be the filer's: none labelled for another person, and of two or more,
// those under no other person's heading.
const candidatesOn = (page: ShownPage) => {
  const unlabelled = (page.sinFingerprints ?? []).filter(({ wordIndexes }) => !labelledForAnother(page, wordIndexes));
  return unlabelled.length <= 1 ? unlabelled : unlabelled.filter(({ wordIndexes }) => !underAnothersHeading(page, wordIndexes));
};

type Decided = { found: FilerFingerprint; pageNumber?: number };

const inPageOrder = (pages: readonly ShownPage[]) => [...pages].sort((left, right) => left.pageNumber - right.pageNumber);

const sameFingerprint = (left: SinFingerprint, right: SinFingerprint) => left.keyId === right.keyId && left.hash === right.hash;

// The first page, in page order, that shows a SIN not labelled as another person's names the filer.
// A different SIN on a later page (a slip, a schedule, a spouse's box) never unseats it (#816). Two
// on that one page stay unclear. A refused page may be the filer's own: one at or before the
// deciding page names no filer, since a wrong person is the worst answer.
const decide = (pages: readonly ShownPage[], refusedPages: readonly number[]): Decided => {
  for (const page of inPageOrder(pages)) {
    if (!(page.sinFingerprints ?? []).some(({ wordIndexes }) => !labelledForAnother(page, wordIndexes))) continue;
    if (refusedPages.some((refused) => refused <= page.pageNumber)) return { found: { state: 'unseen' } };
    const candidates = candidatesOn(page);
    if (candidates.length !== 1) return { found: { state: 'several' } };
    const [{ keyId, hash }] = candidates;
    return { found: { state: 'one', fingerprint: { keyId, hash } }, pageNumber: page.pageNumber };
  }
  return { found: { state: 'none' } };
};

// #1048: the forms whose own first page identifies the filer, found by #1041's marks.
const IDENTIFYING: readonly ClassifiedFamily[] = ['T1', 'NOA'];
const IDENTIFYING_FAMILIES: ReadonlySet<string> = new Set(IDENTIFYING);
// A numbered form code prints on every page of the form, so a file showing one without its page 1
// has an identification page not seen. Read at first use: family-marks.ts imports back into here.
const isNumberedMark = (mark: string): boolean =>
  MARK_RULES.some((rule) => rule.mark === mark && IDENTIFYING_FAMILIES.has(rule.family) && rule.firstPage === 'with-page-1');

const classifyPageOf = (page: ShownPage) => ({
  pageNumber: page.pageNumber,
  words: page.words.filter((word) => word.hidden !== true).map((word, index) => ({ id: String(index), text: word.text, line: word.line, boxY: word.boxY })),
});

const marksOf = (page: ShownPage) => pageMarksOf(classifyPageOf(page)).filter((mark) => IDENTIFYING_FAMILIES.has(mark.family));

// CR-2 B2 on #1050: on an identification page a SIN under another person's heading is never the
// filer's, even when it is the only one left, so that page then chooses no one.
const identificationCandidates = (page: ShownPage) =>
  (page.sinFingerprints ?? []).filter(({ wordIndexes }) => !labelledForAnother(page, wordIndexes) && !underAnothersHeading(page, wordIndexes));

// CR-2 low on #1050: a refused page is a return's page 1 when the page after it prints page 2 of a
// numbered T1 form. The refusals so far count, so the proof holds across ranges.
const refusedFirstPage = (pages: readonly ShownPage[], refusedPages: readonly number[]) =>
  pages.some((page) => refusedPages.includes(page.pageNumber - 1) && IDENTIFYING.some((family) => numberedPlaceOf(classifyPageOf(page), family)?.page === 2));

// Every identification page among these decides together, whatever page sits before them. One that
// is refused, or withdrawn after it was shown, may hide the filer: unseen. Two filers: several. One
// that shows only SINs that are not the filer's, or a T1's page 1 with no SIN, may be another
// return's: no other page 1 chooses for it (CR-2 B3 on #1050), unseen. A notice's title can repeat
// on a page with no SIN, so that page is passed over.
const identify = (pages: readonly ShownPage[], refusedPages: readonly number[]): Decided | undefined => {
  if (refusedFirstPage(pages, refusedPages)) return { found: { state: 'unseen' } };
  let chosen: { fingerprint: SinFingerprint; pageNumber: number } | undefined;
  for (const page of inPageOrder(pages)) {
    const firstPageMarks = marksOf(page).filter((mark) => mark.isFirstPage);
    if (firstPageMarks.length === 0) continue;
    if (refusedPages.includes(page.pageNumber)) return { found: { state: 'unseen' } };
    const candidates = identificationCandidates(page);
    if (candidates.length === 0) {
      if ((page.sinFingerprints ?? []).length > 0 || firstPageMarks.some((mark) => isNumberedMark(mark.mark))) return { found: { state: 'unseen' } };
      continue;
    }
    if (candidates.length > 1) return { found: { state: 'several' } };
    const [{ keyId, hash }] = candidates;
    if (chosen !== undefined && !sameFingerprint(chosen.fingerprint, { keyId, hash })) return { found: { state: 'several' } };
    chosen ??= { fingerprint: { keyId, hash }, pageNumber: page.pageNumber };
  }
  return chosen === undefined ? undefined : { found: { state: 'one', fingerprint: chosen.fingerprint }, pageNumber: chosen.pageNumber };
};

// What the pages read so far say, range by range. 'identification': an identification page chose,
// and no other page overrides it. 'first': none has yet, so the first page rule holds a choice that
// a finished reading keeps only when no numbered T1 or notice mark was seen.
export type FilerProgress =
  | ({ by: 'identification' } & Decided)
  | ({ by: 'first'; marked: boolean } & Decided);

export const NO_FILER_YET: FilerProgress = { by: 'first', found: { state: 'none' }, marked: false };

export const filerProgress = (known: FilerProgress, pages: readonly ShownPage[], refusedPages: readonly number[] = []): FilerProgress => {
  const identified = identify(pages, refusedPages);
  if (known.by === 'identification') {
    if (identified === undefined || known.found.state !== 'one') return known;
    if (identified.found.state === 'one' && sameFingerprint(identified.found.fingerprint, known.found.fingerprint)) return known;
    return { by: 'identification', found: identified.found.state === 'one' ? { state: 'several' } : identified.found };
  }
  if (identified !== undefined) return { by: 'identification', ...identified };
  const marked = known.marked || pages.some((page) => marksOf(page).some((mark) => isNumberedMark(mark.mark)));
  return known.found.state === 'none' ? { by: 'first', marked, ...decide(pages, refusedPages) } : { ...known, marked };
};

// What a finished reading keeps: a T1 or a notice whose identification page chose no one waits (#1048).
export const filerAtEnd = (progress: FilerProgress): FilerFingerprint =>
  progress.by === 'first' && progress.marked ? { state: 'unseen' } : progress.found;

export const filerFingerprint = (pages: readonly ShownPage[], refusedPages: readonly number[] = []): FilerFingerprint =>
  filerAtEnd(filerProgress(NO_FILER_YET, pages, refusedPages));

// The page among these that named this choice, if one does (CR-1 on #822).
export const filerPage = (pages: readonly ShownPage[], refusedPages: readonly number[], progress: FilerProgress): number | undefined => {
  if (progress.found.state !== 'one') return undefined;
  const again = progress.by === 'identification' ? identify(pages, refusedPages) : decide(pages, refusedPages);
  return again?.found.state === 'one' && sameFingerprint(again.found.fingerprint, progress.found.fingerprint) ? again.pageNumber : undefined;
};

// A page withdrawn after it was shown is refused, and its SIN never the filer's. An identification
// page's choice falls with that page only; the first page rule's with any page at or before its own.
export const afterWithdrawal = (progress: FilerProgress, namedOn: number | undefined, withdrawn: number): FilerProgress => {
  if (progress.found.state !== 'one' || namedOn === undefined) return progress;
  const falls = progress.by === 'identification' ? withdrawn === namedOn : withdrawn <= namedOn;
  return falls ? { ...progress, found: { state: 'unseen' } } : progress;
};
