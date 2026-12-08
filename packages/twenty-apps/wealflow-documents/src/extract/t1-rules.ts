import { type FamilyRuleInput, holdFact } from './check-facts.ts';
import { pageLines } from './document-words.ts';

// #888: the T1 prints the birth date one digit a box, with the next question's words
// right after it on the row. A letter or a choice's number from those words can be read as the
// date's last box, and the date then reads as a real one. So a date whose last box is one digit
// with any word of letters after it on its row is never kept unheld: held, its value shown, for
// a person to confirm. Known cost, accepted: good dates printed that way are held too.
export const DATE_RUNS_ON_HOLD = 'The birth date runs into the next word on the page. Check it.';
const HAS_LETTER = /\p{L}/u;
// a box of one digit, whatever bar or mark OCR glued to it ("7|"); `rest` is the row after it
export const oneDigitThenWord = (box: string, rest: readonly { text: string }[]): boolean =>
  box.replace(/[^0-9]/g, '').length === 1 && rest.some((word) => HAS_LETTER.test(word.text));

export const t1Rules = ({ facts, document, readDocument, citedWordsOf }: FamilyRuleInput): void => {
  for (const fact of facts.filter((one) => one.fieldName === 't1.date_of_birth')) {
    const cited = new Set(citedWordsOf(fact).map((word) => word.id));
    // #1212: a date moved onto the main return in another request is cited by every page's words
    // const page = document.words.filter((word) => word.pageNumber === fact.pageNumber);
    const own = document.words.some((word) => word.pageNumber === fact.pageNumber) ? document : readDocument;
    const page = own.words.filter((word) => word.pageNumber === fact.pageNumber);
    // the last row the date is on, and its last box there; a fact's words are its boxes alone
    const row = pageLines(page).filter((line) => line.some((word) => cited.has(word.id))).slice(-1)[0];
    if (row === undefined) continue;
    const at = row.reduce((last, word, index) => (cited.has(word.id) ? index : last), -1);
    if (oneDigitThenWord(row[at].text, row.slice(at + 1))) holdFact(fact, DATE_RUNS_ON_HOLD);
  }
};
