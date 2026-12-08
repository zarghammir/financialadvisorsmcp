// import { printsT1FirstPage } from '../classify/family.ts';
// import { printsT1FirstPage, t1PackageOf } from '../classify/family.ts';
import { FAMILY_OF_LABEL, HOLD_BELOW, printsT1FirstPage, t1PackageOf } from '../classify/family.ts';
import { classify, type ClassifyPage } from '../classify/rules.ts';
import type { CheckedFact, LineSources, SourcePageKind } from './check-facts.ts';
import type { DocumentWord, DocumentWords } from './document-words.ts';
import { COMPARATIVE, readT1Rows, RETURN_PAGES, T1_FIELD_PREFIX, T1_SUPPORTING_MARK, t1PageForms, t1ReturnVersion } from './t1-rows.ts';

// #1212: each page's kind, from the footer reader the line rows use (t1PageForms). A page with no
// form number that prints the return's identification step is the main return whose footer OCR lost.
const E_FILE_FORM = /^t183/;

export const t1SourcePages = (document: DocumentWords): Map<number, SourcePageKind> =>
  new Map(
    [...t1PageForms(document)].map(([pageNumber, form]): [number, SourcePageKind] => {
      if (form.name === RETURN_PAGES) return [pageNumber, 'mainReturn'];
      if (form.rank === 2) return [pageNumber, E_FILE_FORM.test(form.name) ? 'efile' : 'schedule'];
      if (form.name === 'summary' || form.name === 'worksheet') return [pageNumber, form.name];
      const words = document.words.filter((word) => word.pageNumber === pageNumber);
      return [pageNumber, printsT1FirstPage({ pageNumber, words }) ? 'mainReturn' : 'other'];
    }),
  );

// #1212 review: the year the main return's own footers print ("(24)"), as the edition word on its first such page
export const t1ReturnYearPrint = (document: DocumentWords): { value: string; words: DocumentWord[] } | undefined => {
  const version = t1ReturnVersion(document);
  if (version === undefined) return undefined;
  const kinds = t1SourcePages(document);
  const edition = `(${String(version.year).slice(2)})`;
  const word = document.words.find((one) => kinds.get(one.pageNumber) === 'mainReturn' && one.text.trim() === edition);
  return word === undefined ? undefined : { value: String(version.year), words: [word] };
};

// #1212 review: a copy's line is named as the rules name theirs (the page's form after ".on_"), and a
// two-year page's columns are the rules' reading of them, this year being the main return's footers'
export const t1LineSources = (document: DocumentWords): LineSources => {
  const forms = t1PageForms(document);
  const version = t1ReturnVersion(document);
  const footerYear: CheckedFact[] =
    version === undefined
      ? []
      : [{ fieldName: `${T1_FIELD_PREFIX}.tax_year`, extractedValue: String(version.year), pageNumber: 0, boxX: 0, boxY: 0, boxWidth: 0, boxHeight: 0, confidence: null, holdReason: null }];
  // review r3 P2-2: each return's first page, by its identification step, so a couple's package is seen as two
  // const returnFirstPages = [...t1SourcePages(document)]
  //   .filter(([pageNumber, kind]) => kind === 'mainReturn' && printsT1FirstPage({ pageNumber, words: document.words.filter((word) => word.pageNumber === pageNumber) }))
  //   .map(([pageNumber]) => pageNumber);
  // review r4 P1-1: a second return is what the sort calls one (#933, #995), never a page 2 repeating the
  // first step "(continued)", so the two never disagree
  const pages: ClassifyPage[] = [...new Set(document.words.map((word) => word.pageNumber))]
    .sort((left, right) => left - right)
    .map((pageNumber) => ({ pageNumber, words: document.words.filter((word) => word.pageNumber === pageNumber) }));
  // const reading = t1PackageOf(pages, classify(pages));
  // review r5 P2-1: another family's page (a notice) makes the sort read 'mixed' or nothing, never 'returns';
  // left out, the T1 pages alone say whether a second return is there. A page the sort is unsure of stays in, and so does a slip (TAX_FORM)
  const returnPages = pages.filter((page) => {
    const alone = classify([page]);
    const family = FAMILY_OF_LABEL[alone.label];
    // return alone.abstained || alone.confidence < HOLD_BELOW || family === undefined || family === 'T1' || family === 'TAX_FORM' || isT1PackagePage(page);
    // a T1 package page that sorts surely as another family goes too: no exception for it (mutant M40c)
    return alone.abstained || alone.confidence < HOLD_BELOW || family === undefined || family === 'T1' || family === 'TAX_FORM';
  });
  const reading = returnPages.length === 0 ? null : t1PackageOf(returnPages, classify(returnPages));
  return {
    copyName: (fieldName, pageNumber) => `${fieldName}${T1_SUPPORTING_MARK}${forms.get(pageNumber)?.name ?? 'other_page'}`,
    otherYear: readT1Rows(document, { read: footerYear }).flatMap((row) => (row.kind === COMPARATIVE && row.year !== null ? [{ words: row.amountWords, year: row.year }] : [])),
    // returnFirstPages,
    secondReturnFrom: reading?.kind === 'returns' ? reading.fromPage : null,
  };
};
