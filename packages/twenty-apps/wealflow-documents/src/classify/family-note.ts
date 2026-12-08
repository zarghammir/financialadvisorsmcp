import { type FamilyReason } from './family.ts';

export const FAMILY_NOTES: Readonly<Record<FamilyReason, string>> = Object.freeze({
  UNSURE: 'We couldn’t tell what kind of document this is. Pick its document family.',
  MIXED: 'This file may hold two documents. Pick the main one’s document family.',
  CHECKLIST: 'This looks like a checklist. Pick its document family if it’s a T1, T2 or notice of assessment (NOA).',
  NOT_SUPPORTED: 'We don’t read this kind of document. Pick its document family if it’s a T1, T2 or notice of assessment (NOA).',
  SIN_SHOWN: 'A page still showed a SIN, so we didn’t sort it. Upload a copy with the SIN covered.',
  WORDS_UNREADABLE: 'We couldn’t read this file’s pages, so we didn’t sort it. Upload it again.',
  FAILED: 'Sorting stopped on an error. Pick its document family.',
});

// #933: a second T1 return in the file. Both ways forward: one return per file, or the T1 pick
// when the sort was wrong. Kept under the two-documents sentence's length: the cell never wraps.
export const secondReturnNote = (fromPage: number): string =>
  `Second tax return on page ${fromPage}. Upload one file per person and year, or pick T1 if it’s one return.`;

// #977: a page the reading refused, so the sort could not tell. Stored as UNSURE with the page in
// the mixed-from-page field, so the sentence is rebuilt the same after a reset.
export const refusedPageNote = (page: number): string => `Page ${page} couldn’t be used, so we can’t tell what this file is. Pick its document family.`;

export const familyNote = (reason: FamilyReason, mixedFromPage: number | null, secondT1Return = false): string =>
  reason === 'UNSURE' && mixedFromPage !== null
    ? refusedPageNote(mixedFromPage)
    : reason === 'MIXED' && mixedFromPage !== null && secondT1Return
    ? secondReturnNote(mixedFromPage)
    : reason === 'MIXED' && mixedFromPage !== null
    ?`This file may hold two documents. The second starts on page ${mixedFromPage}. Pick the main one’s document family.`
    : FAMILY_NOTES[reason];
