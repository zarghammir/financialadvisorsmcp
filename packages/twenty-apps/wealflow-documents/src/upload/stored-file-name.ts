import { holdsSin } from '../sin-gate/holds-sin.ts';
import { foldNumberChars, luhnOk } from '../sin-gate/sin-rule.ts';

export const SIN_FILE_NAME_STAND_IN = 'Document';

const PLAIN_EXTENSION = /\.[A-Za-z]{2,5}$/;
// Digits joined by up to three marks that are not letters, such as spaces, dashes or dots.
const DIGIT_RUN = /[0-9](?:[^\p{L}0-9]{0,3}[0-9])*/gu;

const stemOf = (fileName: string): string => fileName.replace(PLAIN_EXTENSION, '');

export const fileExtensionOf = (fileName: string): string => fileName.match(PLAIN_EXTENSION)?.[0] ?? '';

// The shared rule reads a comb glued to ".pdf", or digits glued to "T1" or a year, as no SIN.
export const sinInStem = (fileName: string): boolean => holdsSin(stemOf(fileName));

// Any nine digits in a row that pass the SIN rule's own check count, even inside a longer run.
export const sinInDigitWindows = (fileName: string): boolean =>
  [...foldNumberChars(stemOf(fileName)).text.matchAll(DIGIT_RUN)].some(([run]) => {
    const digits = run.replace(/[^0-9]/g, '');
    for (let start = 0; start + 9 <= digits.length; start += 1) {
      if (luhnOk(digits.slice(start, start + 9))) return true;
    }
    return false;
  });

// An uploaded file's name becomes the document's name, its attachment label and search text (#1064).
// Stricter than text screening on purpose: a needless "Document" costs only a name.
export const storedFileName = (fileName: string): string => {
  if (!holdsSin(fileName) && !sinInStem(fileName) && !sinInDigitWindows(fileName)) return fileName;
  return SIN_FILE_NAME_STAND_IN + (fileName.match(PLAIN_EXTENSION)?.[0] ?? '');
};
