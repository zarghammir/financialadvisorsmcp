import MARKS_FILE from '../extract/codes/family-marks.json' with { type: 'json' };
import { fold } from '../extract/read-values.ts';
import type { ClassifiedFamily } from './family.ts';
import { type ClassifyPage, TITLE_ZONE } from './rules.ts';

// #1040: every CRA form prints its own name in a fixed spot: its foot on every page, its title on
// the first. Each page is labelled from those spots alone, by the settings in
// codes/family-marks.json; a page with none (a cover letter, statements) does not count.
// README, "Sorting documents".

export type MarkBand = 'foot' | 'title';
type FirstPageRule = 'always' | 'never' | 'with-page-1';
type MarkRule = { family: ClassifiedFamily; mark: string; band: MarkBand; pattern: RegExp; firstPage: FirstPageRule };

// refused: a refused page placed by its neighbours' printed page numbers
export type PageMark = { pageNumber: number; family: ClassifiedFamily; mark: string; isFirstPage: boolean; refused?: true };

const FOOT_ZONE = 0.85;
const FAMILIES: ReadonlySet<string> = new Set(['TAX_FORM', 'T1', 'T2', 'NOA', 'CORPORATE_FINANCIALS']);
const BANDS: ReadonlySet<string> = new Set(['foot', 'title']);
const FIRST_PAGE_RULES: ReadonlySet<string> = new Set(['always', 'never', 'with-page-1']);

// a settings typo must fail loudly at load, never sort silently
const loadRules = (): MarkRule[] =>
  MARKS_FILE.families.flatMap(({ family, sortsAlone, marks }) => {
    if (!FAMILIES.has(family) || typeof sortsAlone !== 'boolean') throw new Error(`family-marks.json: unknown family or no sortsAlone on ${family}`);
    return marks.map((rule) => {
      if (!BANDS.has(rule.band) || !FIRST_PAGE_RULES.has(rule.firstPage)) throw new Error(`family-marks.json: bad band or firstPage on ${rule.mark}`);
      return {
        family: family as ClassifiedFamily,
        mark: rule.mark,
        band: rule.band as MarkBand,
        pattern: new RegExp(rule.pattern, 'iu'),
        firstPage: rule.firstPage as FirstPageRule,
      };
    });
  });

export const MARK_RULES: readonly MarkRule[] = loadRules();

export type FormLanguage = 'en' | 'fr';

// #1044: a foot mark's language pattern, its group 1 the form code's E or F. A pattern with no group
// would read every page as no language, so it fails at load.
const loadLanguages = (): RegExp[] =>
  MARKS_FILE.families.flatMap(({ marks }) =>
    marks.flatMap((rule) => {
      const language: unknown = 'language' in rule ? rule.language : undefined;
      if (language === undefined) return [];
      if (typeof language !== 'string' || rule.band !== 'foot') throw new Error(`family-marks.json: a language off a foot mark on ${rule.mark}`);
      const pattern = new RegExp(language, 'giu');
      if (new RegExp(`${language}|`, 'u').exec('')?.length !== 2) throw new Error(`family-marks.json: the language on ${rule.mark} needs one group`);
      return [pattern];
    }),
  );

const LANGUAGES: readonly RegExp[] = loadLanguages();

// #1044: the language of the CRA form codes a page's foot lines print; null for none, or for both
// (a page citing an English and a French form decides nothing).
export const formLanguageOf = (footLines: readonly string[]): FormLanguage | null => {
  const found = new Set<FormLanguage>();
  for (const line of footLines.map(fold)) {
    for (const pattern of LANGUAGES) {
      for (const match of line.matchAll(pattern)) found.add(match[1] === 'e' ? 'en' : 'fr');
    }
  }
  return found.size === 1 ? [...found][0] : null;
};
const SORTS_ALONE: ReadonlySet<string> = new Set(MARKS_FILE.families.filter((entry) => entry.sortsAlone === true).map((entry) => entry.family));
const PAGE_ONE = new RegExp(MARKS_FILE.pageOne, 'iu');
const PAGE_PLACE = new RegExp(MARKS_FILE.pagePlace, 'giu');

// one printed line at a time, so a mark never joins words from two lines
const bandLines = (page: ClassifyPage, band: MarkBand): string[] => {
  const words = page.words.filter((word) => (band === 'foot' ? word.boxY >= FOOT_ZONE : word.boxY < TITLE_ZONE));
  const lines = [...new Set(words.map((word) => word.line))];
  return lines.map((line) =>
    words
      .filter((word) => word.line === line)
      .map((word) => fold(word.text).trim())
      .filter((text) => text !== '')
      .join(' '),
  );
};

// One label per family whose mark the page prints, its first-page mark preferred; [] for no mark.
export const pageMarksOf = (page: ClassifyPage): PageMark[] => {
  const lines = { foot: bandLines(page, 'foot'), title: bandLines(page, 'title') };
  const byFamily = new Map<ClassifiedFamily, PageMark>();
  for (const rule of MARK_RULES) {
    if (!lines[rule.band].some((line) => rule.pattern.test(line))) continue;
    const isFirstPage = rule.firstPage === 'always' || (rule.firstPage === 'with-page-1' && lines[rule.band].some((line) => PAGE_ONE.test(line)));
    const known = byFamily.get(rule.family);
    if (known === undefined || (isFirstPage && !known.isFirstPage)) byFamily.set(rule.family, { pageNumber: page.pageNumber, family: rule.family, mark: rule.mark, isFirstPage });
  }
  return [...byFamily.values()];
};

type NumberedPlace = { mark: string; page: number; of: number };

// Where a page sits in its form by its own foot: a numbered form code of the family and one
// "Page k of n" in the same band. Null for no such code, or no single place.
export const numberedPlaceOf = (page: ClassifyPage | undefined, family: ClassifiedFamily): NumberedPlace | null => {
  if (page === undefined) return null;
  for (const rule of MARK_RULES) {
    if (rule.family !== family || rule.firstPage !== 'with-page-1') continue;
    const lines = bandLines(page, rule.band);
    if (!lines.some((line) => rule.pattern.test(line))) continue;
    const places = new Set(lines.flatMap((line) => [...line.matchAll(PAGE_PLACE)].map((match) => `${Number(match[1])}/${Number(match[2])}`)));
    if (places.size !== 1) return null;
    const [placeOnForm, formPages] = [...places][0].split('/').map(Number);
    return placeOnForm >= 1 && placeOnForm <= formPages ? { mark: rule.mark, page: placeOnForm, of: formPages } : null;
  }
  return null;
};

// What the form's own page numbers prove a refused page to be (the brief's section 4, #977 made
// general): its first page when the next page prints page 2; a page inside it when the pages
// around it print k and k+2 of one form. Unnumbered neighbours: inside only between two marked
// pages (CR-1 on #1041). Null when unproven: it may hide a person's notice or return.
const refusedPageMark = (pages: ReadonlyMap<number, ClassifyPage>, refused: number, family: ClassifiedFamily, marked: ReadonlySet<number>): PageMark | null => {
  const next = numberedPlaceOf(pages.get(refused + 1), family);
  if (next?.page === 2) return { pageNumber: refused, family, mark: next.mark, isFirstPage: true, refused: true };
  const previous = numberedPlaceOf(pages.get(refused - 1), family);
  const inside = next !== null && previous !== null
    ? next.mark === previous.mark && next.of === previous.of && next.page === previous.page + 2
    : marked.has(refused - 1) && marked.has(refused + 1);
  return inside ? { pageNumber: refused, family, mark: '', isFirstPage: false, refused: true } : null;
};

export type MarksReading =
  | { kind: 'one'; family: ClassifiedFamily; reason: string }
  | { kind: 'mixed'; fromPage: number }
  | null;

// One family marked on 2 or more pages, or on its first page, and no other family marked: that
// family, if it sorts alone and every refused page is proven its own. Two families, or two first
// pages of one (a refused page proven a first page counts): two documents, from the second one's
// first marked page. Else null.
export const familyFromMarks = (pages: readonly ClassifyPage[], refusedPages: readonly number[] = []): MarksReading => {
  const marks = pages.flatMap(pageMarksOf);
  const families = [...new Set(marks.map((mark) => mark.family))];
  if (families.length === 0) return null;
  if (families.length > 1) return { kind: 'mixed', fromPage: Math.min(...marks.filter((mark) => mark.family === families[1]).map((mark) => mark.pageNumber)) };
  const [family] = families;
  if (!SORTS_ALONE.has(family)) return null;
  const byNumber = new Map(pages.map((page) => [page.pageNumber, page]));
  const marked = new Set(marks.map((mark) => mark.pageNumber));
  const refusedMarks = refusedPages.map((refused) => refusedPageMark(byNumber, refused, family, marked));
  if (refusedMarks.some((mark) => mark === null)) return null;
  const firstPages = [...marks, ...(refusedMarks as PageMark[])].filter((mark) => mark.isFirstPage).sort((left, right) => left.pageNumber - right.pageNumber);
  if (firstPages.length > 1) return { kind: 'mixed', fromPage: firstPages[1].pageNumber };
  const firstPage = firstPages[0];
  if (firstPage === undefined && marks.length < 2) return null;
  const cited = firstPage ?? marks[0];
  const where = cited.refused
    ? `page ${cited.pageNumber} is refused, and page ${cited.pageNumber + 1} prints ${cited.mark} as the form's page 2`
    : cited.isFirstPage
      ? `page ${cited.pageNumber} prints ${cited.mark} on the form's first page`
      : `page ${cited.pageNumber} prints ${cited.mark}`;
  return { kind: 'one', family, reason: `${where}; pages marked: ${marks.length}` };
};
