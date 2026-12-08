import { sinSpans } from './sin-rule.ts';
import { MARKED_COMB, maskCombs } from './views.ts';

const showsSin = (text: string): boolean => sinSpans(text).length > 0 || maskCombs(text).maskedCount > 0;

// A SIN plain, labelled or as a comb: the one check for any text the app keeps or shows (#704).
export const holdsSin = (text: string): boolean =>
  showsSin(text) || [...text.matchAll(MARKED_COMB)].some((match) => showsSin(match[0].replace(/\P{Nd}/gu, '')));
