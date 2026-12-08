import type { CheckedFact } from './check-facts.ts';
import { type DocumentWords, type PageWords } from './document-words.ts';

// main's extract/t2_schedule_50.py schedule_pages: a T2 carries Schedule 50 among its pages, found
// by the form's own marks. A title alone is an index or the jacket's list of schedules; the codes
// alone are the jacket's lines. The heading counts because masking can star the codes.
const TITLE =
  /schedule\s*50|annexe\s*50|t2\s*sch\s*50|code\s*0602|shareholder\s+information|renseignements\s+sur\s+les\s+actionnaires/i;
const HEADING = /name\s+of\s+shareholder|nom\s+de\s+l.actionnaire|percentage\s+(of\s+)?(common|preferred)/i;
const LINE_CODES: ReadonlySet<string> = new Set(['100', '200', '300', '350', '400', '500']);
const ENOUGH_CODES = 4;

// A page right after one, with the codes, is the schedule running on: a printout may not repeat the title.
export const schedulePages = (pages: readonly PageWords[]): PageWords[] => {
  const found: PageWords[] = [];
  let last: number | undefined;
  for (const page of [...pages].sort((left, right) => left.pageNumber - right.pageNumber)) {
    const texts = page.words.map((word) => word.text);
    const text = texts.join(' ');
    const codes = [...LINE_CODES].filter((code) => texts.includes(code)).length >= ENOUGH_CODES;
    if ((codes && page.pageNumber - 1 === last) || (TITLE.test(text) && (codes || HEADING.test(text)))) {
      found.push(page);
      last = page.pageNumber;
    }
  }
  return found;
};

export const NO_PARTY_FIELD = 't2_schedule_50.parties';
export const NO_PARTY_HOLD = 'Schedule 50 was printed, but no shareholder could be read. Check it on the page.';

// CR-2's N3 on #661: Schedule 50 was sent and read, yet no holder's value is kept. The return's
// other values still make it READY, so this held note, empty and on its first page, says so.
// Main has no words for it: its parties field is no expected one.
export const noPartyNote = (sent: DocumentWords): CheckedFact => {
  const page = Math.min(...sent.words.map((word) => word.pageNumber));
  const words = sent.words.filter((word) => word.pageNumber === page);
  const left = Math.min(...words.map((word) => word.boxX));
  const top = Math.min(...words.map((word) => word.boxY));
  return {
    fieldName: NO_PARTY_FIELD,
    extractedValue: '',
    pageNumber: page,
    boxX: left,
    boxY: top,
    boxWidth: Math.max(...words.map((word) => word.boxX + word.boxWidth)) - left,
    boxHeight: Math.max(...words.map((word) => word.boxY + word.boxHeight)) - top,
    confidence: null,
    holdReason: NO_PARTY_HOLD,
  };
};
