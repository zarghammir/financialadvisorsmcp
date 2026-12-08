import { supportingForm } from '../review/facts-pane-model.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { holdsNineDigits } from '../sin-gate/nine-digits.ts';
import { type CheckedFact } from './check-facts.ts';
import { type DocumentWord, type DocumentWords, pageLines } from './document-words.ts';
import { T1_LINE_NAMES } from './line-codes.ts';
import { stripChars } from './normalise-money.ts';
import { pythonSplit } from './python-text.ts';
import { t1OfficialName } from './t1-line-book.ts';
import { gluedCentsProof, printedPage, type PrintedPage } from './t1-printed.ts';
import { t1CodeOnPage, T1_FIELD_PREFIX } from './t1-rows.ts';
import { DESCRIPTION_EDGE } from './t2-rows.ts';

// #1085: Review names a T1 line in the page's own words. The words beside the
// line's number, else the line book's name, else the line's other words, else its place on the
// page; never a stored field name. Words that could show a SIN are never a name.
// 12-06: words beside the number that start lower case are the end of a sentence the row cut at a number
// ("under 18 years of age", "Amount from line 31000 of your return"): the book's name, else the line
// list's, names the line, and those words only when neither has one.

// the printed words start mid-sentence
const fragment = (words: string): boolean => /^\p{Ll}/u.test(words);
// a list name that is only where the line sits ("Part 3") names nothing
const PLACE_ONLY = /^(?:part|step|section|chart|line|area)\s+\S+$/i;

const LINE_FIELD = new RegExp(`^${T1_FIELD_PREFIX}\\.line_([0-9]+)`);

export const placeName = (pageNumber: number, lineNumber?: number): string =>
  lineNumber === undefined ? `Row on page ${pageNumber}` : `Row on page ${pageNumber}, line ${lineNumber}`;

const shownWords = (words: readonly DocumentWord[]): string => {
  const text = stripChars(pythonSplit(words.map((word) => word.text).join(' ')).join(' '), DESCRIPTION_EDGE);
  return text === '' || holdsSin(text) || holdsNineDigits(text) ? '' : text;
};

type NamedFact = Pick<CheckedFact, 'fieldName' | 'pageNumber' | 'boxY' | 'boxHeight'>;

// The name for each T1 line fact of one document; undefined for a fact that is no line.
export const t1LineNames = (document: DocumentWords): ((fact: NamedFact) => string | undefined) => {
  const glued = gluedCentsProof(document.words);
  const pages = new Map<number, { lines: DocumentWord[][]; page: PrintedPage }>();
  const pageOf = (pageNumber: number) => {
    if (!pages.has(pageNumber)) {
      const lines = pageLines(document.words.filter((word) => word.pageNumber === pageNumber));
      pages.set(pageNumber, { lines, page: printedPage(lines, glued) });
    }
    return pages.get(pageNumber);
  };
  const named = (fact: NamedFact, code: string): string | undefined => {
    const book = t1OfficialName(code);
    if (fact.pageNumber === null) return book;
    const laid = pageOf(fact.pageNumber);
    const centre = fact.boxY === null || fact.boxHeight === null ? undefined : fact.boxY + fact.boxHeight / 2;
    const print = laid === undefined || laid.lines.length === 0 ? undefined : t1CodeOnPage(laid.lines, laid.page, code, centre);
    if (print === undefined) return book ?? placeName(fact.pageNumber);
    const printed = shownWords(print.label);
    if (printed !== '' && !fragment(printed)) return printed;
    if (book !== undefined) return book;
    const listed = T1_LINE_NAMES.get(code);
    if (printed !== '') return listed === undefined || PLACE_ONLY.test(listed) ? printed : listed;
    return shownWords(print.others) || placeName(fact.pageNumber, print.lineNumber);
  };
  return (fact) => {
    const code = LINE_FIELD.exec(fact.fieldName)?.[1];
    if (code === undefined) return undefined;
    const name = named(fact, code);
    if (name === undefined) return undefined;
    // a copy kept from another page still says which page it is from
    const form = supportingForm(fact.fieldName);
    return form === null ? name : `${name} (on ${form})`;
  };
};
