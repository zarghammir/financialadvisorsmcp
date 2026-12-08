import { familyFromMarks } from './family-marks.ts';
import {
  CERTAINTY_FAIRLY_SURE,
  type ClassifyPage,
  type Classification,
  classify,
  PAGES_MAX,
  PAGES_READ,
  RULES_VERSION,
  SPARSE_PAGE,
  TITLE_ZONE,
  tokens,
} from './rules.ts';

// From main's sort to this app's document family. Only these five labels name a family the app
// reads; every other label (a T4, a bank statement …) leaves the document UNKNOWN. A Schedule 50
// alone is a T2's page (ruling 72). The CRA account statement has no label in main and stays
// UNKNOWN until #525 (ruling 71). README, "Sorting documents".
export const FAMILY_OF_LABEL: Readonly<Partial<Record<string, ClassifiedFamily>>> = Object.freeze({
  'personal_tax.t1_return': 'T1',
  'personal_tax.t4_slip': 'TAX_FORM',
  'personal_tax.other_tax_slip': 'TAX_FORM',
  'personal_tax.notice_of_assessment': 'NOA',
  'corporate.t2_return': 'T2',
  'corporate.t2_schedule_50': 'T2',
  'corporate.financial_statement': 'CORPORATE_FINANCIALS',
});

export type ClassifiedFamily = 'TAX_FORM' | 'T1' | 'T2' | 'NOA' | 'CORPORATE_FINANCIALS';

// Stricter than main, which sorts on any margin: a sort main calls "unsure" is held for a person
// (ruling 69). The confidence is kept, so real documents can tune this later.
export const HOLD_BELOW = CERTAINTY_FAIRLY_SURE;

export const CLASSIFIER_VERSION = `${RULES_VERSION}-port`;

export type FamilyReason = 'UNSURE' | 'MIXED' | 'CHECKLIST' | 'NOT_SUPPORTED' | 'SIN_SHOWN' | 'WORDS_UNREADABLE' | 'FAILED';

export type FamilyDecision =
  | { kind: 'classified'; family: ClassifiedFamily; confidence: number; label: string }
  // secondT1Return (#933): the second document is another T1 return, starting on mixedFromPage
  // refusedPage (#977): UNSURE because this page was refused; stored in the mixedFromPage field
  | { kind: 'held'; reason: FamilyReason; confidence: number; label: string; mixedFromPage: number | null; secondT1Return?: true; refusedPage?: number };

const keyOf = (result: Classification): string => FAMILY_OF_LABEL[result.label] ?? result.label;

// Forms that travel inside a T1 package under their own number, and say "statement" or "notice".
const T1_PACKAGE_FORMS = new Set(['t2125', 't776', 't777', 't778', 't2209', 't2036', 't2203', 't691', 't936', 't1032', 't1206', 't2042', 't2121']);
const T1_YEAR = /^t1-?(19|20)\d\d$/;
const YEAR = /^(19|20)\d\d$/;
// 5000-S7, 5010-R, 5006-TC: the return, its schedules and worksheets, federal and provincial.
const T1_FORM_NUMBER = /^5\d{3}-[a-z]{1,3}\d{0,2}$/;
const PROVINCIAL_FORM = /^[a-z]{2}(428|479)$/;
const PROVINCIAL_SCHEDULE = /^[a-z]{2}\(s\d{1,2}\)?$/;
// A T1's schedules stop at 15. A T2 has low-numbered schedules too, so this mark alone can't
// tell them apart; a T2's Schedule 50, 100 or 125 is never taken for a T1's.
const T1_SCHEDULE_MAX = 15;

const titleTokens = (page: ClassifyPage): string[] =>
  page.words.filter((word) => word.boxY < TITLE_ZONE).flatMap((word) => tokens(word.text));

// The page's own top says it is part of a T1 package: the return's year mark, a schedule, a form
// number or a worksheet. A notice of assessment or a company's statements never carry one.
export const isT1PackagePage = (page: ClassifyPage): boolean => {
  const title = titleTokens(page);
  const returnFooter=page.words.some(word=>word.boxY>.85&&tokens(word.text).some(token=>/^50\d{2}-r$/.test(token)));
  if(returnFooter&&/\bstep\s*[1-6]\b/.test(title.join(' ')))return true;
  return title.some((token, index) => {
    const next = title[index + 1] ?? '';
    if (T1_YEAR.test(token) || T1_FORM_NUMBER.test(token) || PROVINCIAL_FORM.test(token) || T1_PACKAGE_FORMS.has(token)) return true;
    if (token === 't1' && YEAR.test(next)) return true;
    if (token === 'worksheet') return true;
    if (token !== 'schedule') return false;
    return PROVINCIAL_SCHEDULE.test(next) || (/^\d{1,2}$/.test(next) && Number(next) <= T1_SCHEDULE_MAX);
  });
};

// #977: the page says by its own print that it is page 2 of a T1 return: the first step carried
// on at the top, the return's form number at the bottom, and "Page 2 of" there too. Only all
// three let a refused page before it stand in for the return's first page.
const BOTTOM_ZONE = 0.85;
const STEP_WORDS = ['step', 'etape'];
const CARRIED_ON_WORDS = ['continued', 'suite'];
// The first step carried on at the top, by the title alone: a sign of a return's page 2 (CR-2 A3 on #982)
export const carriesFirstStepOn = (page: ClassifyPage): boolean => {
  const title = titleTokens(page);
  return title.some((token, index) => STEP_WORDS.includes(token) && title[index + 1] === '1') && title.some((token) => CARRIED_ON_WORDS.includes(token));
};
export const isT1SecondPage = (page: ClassifyPage): boolean => {
  if (!carriesFirstStepOn(page)) return false;
  const lines = bottomLines(page);
  const numbered = lines.some((line) => line.some((token, index) => token === 'page' && line[index + 1] === '2' && ['of', 'de'].includes(line[index + 2] ?? '')));
  return numbered && lines.some((line) => line.some((token) => RETURN_FORM_NUMBER.test(token)));
};

// The bottom zone, one printed line at a time, its words as stored: words never join across lines.
const bottomLines = (page: ClassifyPage): string[][] => {
  const words = page.words.filter((word) => word.boxY > BOTTOM_ZONE);
  return [...new Set(words.map((word) => word.line))].map((line) => words.filter((word) => word.line === line).flatMap((word) => tokens(word.text)));
};

// #977 (CR-1 A2): where a read page sits in a T1 return, by its own print at the bottom: the
// return's form number, and "Page k of n" on one line. Null for a page that is not the return's
// (no return form number at the bottom). 'unplaced' for one that is, but whose number can't be
// read as one "Page k of n" (k from 1 to n): it can't be placed, so it can't be shown to fit.
export type ReturnPagePlace = { page: number; of: number };
const DIGITS = /^\d{1,2}$/;
export const returnPagePlaceOf = (page: ClassifyPage): ReturnPagePlace | 'unplaced' | null => {
  const lines = bottomLines(page);
  if (!lines.some((line) => line.some((token) => RETURN_FORM_NUMBER.test(token)))) return null;
  const places = new Set<string>();
  for (const line of lines) {
    line.forEach((token, index) => {
      if (token !== 'page') return;
      const [k, of, n] = [line[index + 1] ?? '', line[index + 2] ?? '', line[index + 3] ?? ''];
      places.add(DIGITS.test(k) && ['of', 'de'].includes(of) && DIGITS.test(n) ? `${Number(k)}/${Number(n)}` : 'unplaced');
    });
  }
  if (places.size !== 1 || places.has('unplaced')) return 'unplaced';
  const [k, n] = [...places][0].split('/').map(Number);
  return k >= 1 && k <= n ? { page: k, of: n } : 'unplaced';
};

// #977 (CR-1 A2, product ruling): the whole file, refused pages included, fits ONE return whose first
// page is the refused `standIn`. Any sign of a second return, or any doubt, and it does not:
// - every read page that prints the return's form number at the bottom is placed by its own
//   "Page k of n", all with the same n and all on the one return's pages (file page = standIn
//   + k - 1). Two pages with the same k are two returns; a page off its place may be another's.
// - no two refused pages sit side by side anywhere: a return's first and second page could be
//   among them, and a refused page can't show which return it is. A lone refused page (a slip)
//   is fine: another return's first page needs its second page right after it, and that page,
//   read, is placed by the rule above.
export const fitsOneReturn = (pages: readonly ClassifyPage[], refusedPages: readonly number[], standIn: number): boolean => {
  if (pageOffItsPlace(pages, standIn, false) !== null) return false;
  const refused = new Set([...refusedPages, standIn]);
  return ![...refused].some((page) => refused.has(page + 1));
};

// The first read page whose own "Page k of n" does not put it on ONE return starting at file page
// `first` (another n, or not at file page first + k - 1); null when every placed page fits.
const pageOffItsPlace = (pages: readonly ClassifyPage[], first: number, unplacedFits: boolean): number | null => {
  let total: number | undefined;
  for (const page of pages) {
    const place = returnPagePlaceOf(page);
    if (place === null || (place === 'unplaced' && unplacedFits)) continue;
    if (place === 'unplaced' || (total !== undefined && place.of !== total) || page.pageNumber !== first + place.page - 1) return page.pageNumber;
    total = place.of;
  }
  return null;
};

// #995: one return's first page read, and another return's refused or missing. The other pages
// still show a second return when one carries the first step on away from the page right after
// it, or a "Page k of n" puts it off that return (fitsOneReturn's placement, counted from the read
// first page). A mark the reader garbled is no sign here. README, "Sorting documents".
const pageOfAnotherReturn = (pages: readonly ClassifyPage[], first: number): number | null => {
  const carriedOn = pages.find((page) => carriesFirstStepOn(page) && page.pageNumber !== first + 1);
  const offPlace = pageOffItsPlace(pages, first, true);
  const found = [carriedOn?.pageNumber, offPlace].filter((page): page is number => page !== undefined && page !== null);
  return found.length === 0 ? null : Math.min(...found);
};

// #990: a T2 schedule by its CRA form number in the page's foot: "T2 SCH n" (or "SCH55" joined), then
// its language letter or a "(nn)" version code. Schedule 1 can sort alone as statements. Only pages
// that sort alone, surely, as another family reach this, so a "Schedule n" title or the number in
// running text higher up is never enough: T1 schedules and statements print those too (CR-2 on #991).
const FOOT_ZONE = 0.85;
// the letter only before a space, "(" or the line's end: "T2 SCH 1 e.g." is running text (CR-2 P3 on #991)
const T2_SCHEDULE_FORM = /(?:^|\s)T2\s+SCH\s*\d{1,3}\s*(?:[EF](?=\s|\(|$)|\(\d{2}\))/iu;
export const isT2SchedulePage = (page: ClassifyPage): boolean => {
  const foot = page.words.filter((word) => word.boxY >= FOOT_ZONE);
  return [...new Set(foot.map((word) => word.line))].some((line) =>
    T2_SCHEDULE_FORM.test(foot.filter((word) => word.line === line).map((word) => word.text).join(' ')),
  );
};

// Whether the other family is named in the page's title zone, not only in its body (#817).
const namedInTitle = (page: ClassifyPage, alone: Classification): boolean => {
  const inTitle = new Set(page.words.filter((word) => word.boxY < TITLE_ZONE).map((word) => word.id));
  return alone.signals.some((hit) => hit.wordIds.every((id) => inTitle.has(id)));
};

// A later page that sorts on its own, surely, into another family this app reads, and says so in
// its title zone: two documents in one file (ruling 70). A schedule whose instructions mention a
// notice of assessment is not one (#817). Held and the page named; splitting it is #654.
export const mixedFromPage = (pages: readonly ClassifyPage[], whole: Classification): number | null => {
  for (const page of pages.slice(1)) {
    const alone = classify([page]);
    if (alone.abstained || alone.confidence < HOLD_BELOW) continue;
    if (FAMILY_OF_LABEL[alone.label] === undefined) continue;
    if (keyOf(alone) === keyOf(whole)) continue;
    // #927: a T1 package carries its tax slips; a slip page is part of the return, not a second document
    if (keyOf(whole) === 'T1' && keyOf(alone) === 'TAX_FORM') continue;
    if (!namedInTitle(page, alone)) continue;
    if (keyOf(whole) === 'T1' && isT1PackagePage(page)) continue;
    if (keyOf(whole) === 'T2' && isT2SchedulePage(page)) continue;
    return page.pageNumber;
  }
  return null;
};

// #1040: the marks' family owns the file only if no page, the first included, sorts alone, surely,
// as another family and names it in its title (an e-file form before a notice); a T2's own
// schedule stays the T2's (#990)
const noTitledPageAgainst = (pages: readonly ClassifyPage[], family: ClassifiedFamily): boolean =>
  pages.every((page) => {
    const alone = classify([page]);
    const aloneFamily = FAMILY_OF_LABEL[alone.label];
    if (alone.abstained || alone.confidence < HOLD_BELOW || aloneFamily === undefined || aloneFamily === family) return true;
    return !namedInTitle(page, alone) || (family === 'T2' && isT2SchedulePage(page));
  });

const T1_RETURN_LABEL = 'personal_tax.t1_return';

// #934: forms that name the return at their top without being it. A slip's, a statement's or an
// e-file form's own T, RC or TP number, never the return's bare "T1" or its own R number.
const OTHER_FORM_NUMBER = /^(?:t(?!1$)|rc|tp-?)\d{1,5}[a-z]{0,4}$/;
const RETURN_FORM_NUMBER = /^5\d{3}-r$/;
// An adjustment request or a moving-expenses form: "T1" with a dash and letters.
const T1_DASH_FORM = /^t1-[a-z]{1,4}\d{0,2}$/;
export const NOT_THE_RETURN_WORDS = new Set(['schedule', 'annexe', 'summary', 'sommaire', 'worksheet', 'feuille', 'electronic', 'electronique']);

// What only the return's first page prints: its first step's heading, or (older years) the three
// labels of its identification block. A stamp above the title does not outweigh these.
const FIRST_STEP_HEADINGS = ['identification and other information', 'identification et autres renseignements'];
const IDENTIFICATION_BLOCK = [
  ['marital status', 'etat civil'],
  ['date of birth', 'date de naissance'],
  ['province or territory of residence', 'province ou territoire de residence'],
];
const printsOn = (page: ClassifyPage): ((phrase: string) => boolean) => {
  const text = ` ${page.words.flatMap((word) => tokens(word.text)).join(' ')} `;
  return (phrase) => text.includes(` ${phrase} `);
};
export const printsT1FirstPage = (page: ClassifyPage): boolean => {
  const prints = printsOn(page);
  return FIRST_STEP_HEADINGS.some(prints) || IDENTIFICATION_BLOCK.every((labels) => labels.some(prints));
};

// The top of the page carries another form's own number or a look-alike's word.
const hasLookAlikeTop = (page: ClassifyPage): boolean =>
  titleTokens(page).some(
    (token) =>
      NOT_THE_RETURN_WORDS.has(token) ||
      (OTHER_FORM_NUMBER.test(token) && !T1_YEAR.test(token)) ||
      T1_DASH_FORM.test(token) ||
      PROVINCIAL_FORM.test(token) ||
      (T1_FORM_NUMBER.test(token) && !RETURN_FORM_NUMBER.test(token)),
  );

// A page whose top names the return but is another form of the package: README, "Sorting documents".
export const isT1ReturnLookAlike = (page: ClassifyPage): boolean => !printsT1FirstPage(page) && hasLookAlikeTop(page);

// #933: one of two returns in a file. Stricter than the first-page test, so a page of one person's
// own package is not taken for a spouse's return: the first step's heading itself (an information
// page repeats the identification labels, not that heading), under a top with no look-alike mark.
const startsItsOwnReturn = (page: ClassifyPage): boolean => FIRST_STEP_HEADINGS.some(printsOn(page)) && !hasLookAlikeTop(page);

export type T1PackageReading =
  | { kind: 't1'; confidence: number }
  | { kind: 'mixed'; fromPage: number }
  | { kind: 'returns'; fromPage: number }
  | null;

// #927: a T1 package is known by its pages, not by where the return sits. It holds a return's own
// first page (its title in the title zone), and no page that starts another kind of document.
// Slips, package pages and pages the sort is unsure of belong to it. Null when the file as a whole
// is surely something else, or holds no return's first page. README, "Sorting documents".
// `standIn` (#977): a refused page that stands in for the return's first page when none was read.
export const t1PackageOf = (pages: readonly ClassifyPage[], whole: Classification, standIn?: number): T1PackageReading => {
  const wholeFamily = FAMILY_OF_LABEL[whole.label];
  const wholeIsSure = !whole.abstained && whole.confidence >= HOLD_BELOW;
  if (wholeIsSure && wholeFamily !== 'T1' && wholeFamily !== 'TAX_FORM') return null;
  let returnStart: { pageNumber: number; confidence: number } | undefined;
  let otherStart: number | undefined;
  // #933: two returns are two first pages that each start their own return (startsItsOwnReturn).
  // A titled page right behind another is the same return (a running header); a titled page
  // without the heading is a cover. README, "Sorting documents".
  let secondReturnStart: number | undefined;
  let runStart: number | undefined;
  let firstReturnRun: number | undefined;
  let firstPage: number | undefined;
  let lastWasFirstPage = false;
  for (const page of pages) {
    const previousWasFirstPage = lastWasFirstPage;
    lastWasFirstPage = false;
    const alone = classify([page]);
    if (alone.abstained || alone.confidence < HOLD_BELOW) continue;
    const family = FAMILY_OF_LABEL[alone.label];
    if (family === undefined || family === 'TAX_FORM') continue;
    if (!namedInTitle(page, alone)) continue;
    if (family === 'T1') {
      if (isT1ReturnLookAlike(page)) continue;
      lastWasFirstPage = true;
      if (!previousWasFirstPage || runStart === undefined) runStart = page.pageNumber;
      if (startsItsOwnReturn(page)) {
        firstPage ??= page.pageNumber;
        firstReturnRun ??= runStart;
        if (firstReturnRun !== runStart) secondReturnStart ??= runStart;
      }
      returnStart = { pageNumber: returnStart?.pageNumber ?? page.pageNumber, confidence: Math.max(returnStart?.confidence ?? 0, alone.confidence) };
    } else if (!isT1PackagePage(page)) otherStart ??= page.pageNumber;
  }
  if (returnStart === undefined && standIn !== undefined) returnStart = { pageNumber: standIn, confidence: HOLD_BELOW };
  if (returnStart === undefined) return null;
  if (otherStart !== undefined) return { kind: 'mixed', fromPage: Math.max(otherStart, returnStart.pageNumber) };
  if (secondReturnStart !== undefined) return { kind: 'returns', fromPage: secondReturnStart };
  const anotherReturn = firstPage === undefined ? null : pageOfAnotherReturn(pages, firstPage);
  if (anotherReturn !== null) return { kind: 'returns', fromPage: anotherReturn };
  const wholeConfidence = whole.label === T1_RETURN_LABEL ? whole.confidence : 0;
  return { kind: 't1', confidence: Math.max(returnStart.confidence, wholeConfidence) };
};

// a refused page sitting where the word scoring would have read it, had it words: before the
// scoring's last page, counted as classify counts the pages read
const scoringWouldRead = (pages: readonly ClassifyPage[], refused: number): boolean => {
  const before = pages.filter((page) => page.pageNumber < refused);
  return before.length < PAGES_MAX && before.filter((page) => page.words.length >= SPARSE_PAGE).length < PAGES_READ;
};

// `refusedPages` (#977): pages the reading refused, so they have no words here.
export const decideFamily = (pages: readonly ClassifyPage[], refusedPages: readonly number[] = []): FamilyDecision => {
  const whole = classify(pages);
  const held = (reason: FamilyReason, mixedFrom: number | null = null, secondT1Return = false): FamilyDecision => ({
    kind: 'held',
    reason,
    confidence: whole.confidence,
    label: whole.label,
    mixedFromPage: mixedFrom,
    ...(secondT1Return ? { secondT1Return: true as const } : {}),
  });
  if (whole.flags.includes('checklist')) return held('CHECKLIST');
  const t1Package = t1PackageOf(pages, whole);
  if (t1Package?.kind === 't1') return { kind: 'classified', family: 'T1', confidence: t1Package.confidence, label: T1_RETURN_LABEL };
  if (t1Package?.kind === 'mixed') return held('MIXED', t1Package.fromPage);
  if (t1Package?.kind === 'returns') return held('MIXED', t1Package.fromPage, true);
  // #977: no return's first page was read. A refused page stands in for it only when the page
  // after it prints that it is page 2 of a T1 return, the file holds no other such page (two are
  // two returns: CR-1 on #982), the whole file with its refused pages fits that one return
  // (`fitsOneReturn`, CR-1 A2) and nothing else starts in the file. Otherwise the file is held on
  // the refused page, never as two documents.
  const [firstRefused] = [...refusedPages].sort((left, right) => left - right);
  const secondPages = pages.filter(isT1SecondPage).map((page) => page.pageNumber);
  const [standIn] = secondPages.length === 1 ? refusedPages.filter((refused) => refused + 1 === secondPages[0]) : [];
  // any page carrying the first step on, bottom marks or not, other than the stand-in's page 2 is another return's
  const anotherSecondPage = standIn !== undefined && pages.some((page) => carriesFirstStepOn(page) && page.pageNumber !== standIn + 1);
  const stoodIn = standIn === undefined || anotherSecondPage || !fitsOneReturn(pages, refusedPages, standIn) ? null : t1PackageOf(pages, whole, standIn);
  if (stoodIn?.kind === 't1') return { kind: 'classified', family: 'T1', confidence: stoodIn.confidence, label: T1_RETURN_LABEL };
  // #1040: the forms' own printed codes decide only a file the word scoring could not
  const wholeUnsure = whole.abstained || whole.confidence < HOLD_BELOW;
  const marks = wholeUnsure ? familyFromMarks(pages, refusedPages) : null;
  // The sentence names a refused page only when the hold may come from it: the scoring would have
  // read it, it sits in front of a T1's page 2, the printed codes start a second document on it,
  // or they sort the file without the refused pages. Otherwise the hold is the same, the sentence
  // plainly unsure.
  const marksWithout = wholeUnsure && marks?.kind !== 'one' && refusedPages.length > 0 ? familyFromMarks(pages) : null;
  const marksNeedThem = marksWithout?.kind === 'one' && noTitledPageAgainst(pages, marksWithout.family);
  const [blamed] = [...refusedPages]
    .sort((left, right) => left - right)
    .filter(
      (refused) =>
        marksNeedThem ||
        secondPages.includes(refused + 1) ||
        (marks?.kind === 'mixed' && marks.fromPage === refused) ||
        scoringWouldRead(pages, refused),
    );
  const onRefusedPage = (): FamilyDecision => ({
    kind: 'held',
    reason: 'UNSURE',
    confidence: whole.confidence,
    label: whole.label,
    mixedFromPage: null,
    ...(blamed === undefined ? {} : { refusedPage: blamed }),
  });
  const byMarks: FamilyDecision | null =
    marks?.kind === 'one' && noTitledPageAgainst(pages, marks.family) ? { kind: 'classified', family: marks.family, confidence: 1, label: `marks.${marks.family} (${marks.reason})` } : null;
  const mixedFrom = mixedFromPage(pages, whole);
  // an unsure whole takes a later titled page for a second document, though it may be the marks' own
  if (mixedFrom !== null) return byMarks ?? (firstRefused === undefined ? held('MIXED', mixedFrom) : onRefusedPage());
  if (wholeUnsure) {
    if (byMarks !== null) return byMarks;
    if (firstRefused !== undefined) return onRefusedPage();
    return marks?.kind === 'mixed' ? held('MIXED', marks.fromPage) : held('UNSURE');
  }
  const family = FAMILY_OF_LABEL[whole.label];
  if (family === undefined) return held('NOT_SUPPORTED');
  return { kind: 'classified', family, confidence: whole.confidence, label: whole.label };
};
