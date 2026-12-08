import { financialStatementRules, FS_PREFIX, statementPages } from './financial-statements.ts';
import { FORM_FIELD_SCHEMA, FORM_REPAIR_SCHEMA } from './form-fields.ts';
import { NOT_THE_RETURN_WORDS } from '../classify/family.ts';
import { TITLE_ZONE, tokens } from '../classify/rules.ts';
import { FACT_SUBJECTS, type FactSubject } from '../fact-owner/fact-subject.ts';
import type { CheckedFact, FamilyRuleInput, LineSources, SourcePageKind } from './check-facts.ts';
import { type DocumentWord, type DocumentWords, type PageWords, pageLines } from './document-words.ts';
import { T1_CODES, t1LineSlug } from './line-codes.ts';
import { missingLines, NOA_ROW_BOOK, NOA_RULE_FIELDS, noaLineOutcomes, noaRuleAnswer, type RowBook } from './noa-rows.ts';
import { noaRules } from './noa-rules.ts';
import { DIGIT_BOXES, readDate, readYear, type ValueKind } from './read-values.ts';
import { T1_NOT_MONEY } from './t1-line-book.ts';
import { t1LineNames } from './t1-line-names.ts';
import { t1PageKindFacts } from './t1-pages.ts';
import { t1LineSources, t1ReturnYearPrint, t1SourcePages } from './t1-source-pages.ts';
// import { NOT_MONEY_HOLDS, t1BlankPlaces, t1LineOutcomes, type T1RowFacts, t1RowFacts } from './t1-rows.ts';
// import { type BlankProof, NOT_MONEY_HOLDS, type PageLayout, t1BlankPlaces, t1LineOutcomes, type T1RowFacts, t1RowFacts } from './t1-rows.ts';
import { type BlankProof, NOT_MONEY_HOLDS, type PageLayout, t1BlankPlaces, type T1ChoiceCell, t1LineOutcomes, type T1RowFacts, t1RowFacts } from './t1-rows.ts';
import { oneDigitThenWord, t1Rules } from './t1-rules.ts';
import { type SecondPage } from './t1-second.ts';
import { t1SumChecks } from './t1-sum-check.ts';
import { t2RowsAndCcaTable } from './t2-cca-table.ts';
import { noSchedule50, type T2RowFacts } from './t2-rows.ts';
import { schedulePages } from './t2-schedule-50.ts';
import { type JsonSchema } from './validate-json.ts';

// INTERIM: the schema pack (#512) is not in this app yet, so T1's, the NOA's and T2's fields are
// written here from main's extractors; the extractor reads only this.
// The SIN is never a field: every word the model sees has it masked (README, "Reading values").

export const SCHEMA_PACK_VERSION = 'wealflow-interim-pack-1';

export type SingleField = {
  key: string;
  fieldName: string;
  kind: ValueKind;
  description: string;
  // #818: the form always prints it, so a reader that answers nothing is held as not found, never
  // left out: a T1's identification block always asks for the year, the name and the date of birth
  alwaysPrinted?: true;
  // #830: the label the form prints beside the field; printed with no answer, the field is "blank"
  printedLabel?: RegExp;
  // #830: a word that shows a value is printed; on the page with no answer, the field is held
  printedValue?: RegExp;
  // read from the page when the reader answers nothing; the reading is checked as any citation is
  fromPage?: (document: DocumentWords) => { raw: string; ids: string[]; hold?: string } | undefined;
  // #978: the places the form itself prints the value. With one found, the page's print is the
  // value: the reader's answer only picks among places it agrees with; places that differ are held
  printedPlaces?: (document: DocumentWords) => { raw: string; ids: string[] }[];
  // PM, 11-14: the field's own label, on folded line text. An amount cited at several of its prints
  // keeps the one print on this label's line, when every cited amount is that one value.
  ownLine?: RegExp;
  // ruling B (PM, 11-20): the name the review shows, in the form's own words, never the stored name
  label?: string;
  // #1212: the label the main return prints beside or above the field, on folded line text
  labelOnReturn?: RegExp;
  // #1212: the main return's own print of a field it prints with no label beside it (a footer's year)
  printOnReturn?: (document: DocumentWords) => { value: string; words: DocumentWord[] } | undefined;
  // #1212 (advisor, 11-23): the shape of a whole value; a copy's value without it is never moved onto the main return
  wholeValue?: RegExp;
  // walk 11-25: a name printed on one line. An answer that fails its check only because the reader
  // cited part of the name's words, or differs from the print in spacing, case or punctuation, is
  // read from that line of the page instead, always held (check-facts' nameOnCitedLine). Text only.
  printedName?: true;
};

export type FamilySchema = {
  family: string;
  fieldPrefix: string;
  answerName: string;
  subject: FactSubject;
  instructions: string;
  singleFields: readonly SingleField[];
  // every printed row with an amount: 'lineCodes' is a return's code and amount,
  // 'noticeRows' a notice's row of cells (main's NoaExtraction.lines), 'parties' Schedule 50's holders
  lines: 'none' | 'lineCodes' | 'noticeRows' | 'parties' | 'formFields' | 'formRepairs';
  // 'lineCodes' only: the name part of a line's field name, from the family's own list ("" for none)
  lineName?: (code: string) => string;
  // #1085: the name Review shows for each line fact, in the page's own words (stored as fieldLabel)
  lineNames?: (document: DocumentWords) => (fact: Pick<CheckedFact, 'fieldName' | 'pageNumber' | 'boxY' | 'boxHeight'>) => string | undefined;
  // 'noticeRows' only (#833): the official list a coded row's name comes from, never the page's words
  rowBook?: RowBook;
  // #841: money as a notice prints it, whole dollars and a CR/DR word (check-facts' noticeMoney)
  moneyAsNoticePrints?: true;
  // #986: statements print whole dollars, so an amount with no cents is not held for them
  moneyInWholeDollars?: true;
  maxOutputTokens: number;
  // only these pages are sent; none found means no call at all
  pagesToSend?: (pages: readonly PageWords[]) => PageWords[];
  // the pages that print the single fields: when the rules read the lines, only these are sent
  singleFieldPages?: (pages: readonly PageWords[]) => PageWords[];
  // printed rows read with no model, from every page but those sent (T2's lines, #522 PRs 3 and 4);
  // `read`, the model's facts, whose tax year end the rows' own combines with (rule 9)
  // `second`: each seen page's second reading, for a family that cross-checks its rows with it
  // `pageLayout` (#1202): each page's blocks and hidden words' boxes, for a blank's proof
  // rows?: (document: DocumentWords, options: { skipPages: ReadonlySet<number>; read: readonly CheckedFact[]; second: readonly SecondPage[] }) => T2RowFacts | T1RowFacts;
  rows?: (
    document: DocumentWords,
    options: { skipPages: ReadonlySet<number>; read: readonly CheckedFact[]; second: readonly SecondPage[]; pageLayout?: ReadonlyMap<number, PageLayout> },
  ) => T2RowFacts | T1RowFacts;
  // #818: each line of the family's own list as read, blank, held or not printed: codes and counts only
  // `unreadPages` (#988): pages of the file with no words here; a line on none of the read ones is held
  // lineOutcomes?: (document: DocumentWords, options: { read: readonly CheckedFact[]; second: readonly SecondPage[]; unreadPages: readonly number[] }) => Record<string, unknown>;
  lineOutcomes?: (
    document: DocumentWords,
    options: { read: readonly CheckedFact[]; second: readonly SecondPage[]; unreadPages: readonly number[]; pageLayout?: ReadonlyMap<number, PageLayout> },
  ) => Record<string, unknown>;
  // #866: totals checked against the lines they add, on the facts about to be stored: a total that
  // doesn't add up is held, nothing else changes. Counts only come back, for the log.
  sumChecks?: (
    document: DocumentWords,
    facts: readonly CheckedFact[],
    // options: { read: readonly CheckedFact[]; second: readonly SecondPage[]; rules?: Pick<T1RowFacts, 'lines'> },
    options: { read: readonly CheckedFact[]; second: readonly SecondPage[]; rules?: Pick<T1RowFacts, 'lines'>; pageLayout?: ReadonlyMap<number, PageLayout> },
  ) => Record<string, unknown>;
  // #937: where each line the rules found blank is printed, for its blank fact: codes and boxes only
  // blankLines?: (document: DocumentWords, options: { read: readonly CheckedFact[]; second: readonly SecondPage[] }) => Array<{ code: string; holdReason?: string } & Pick<CheckedFact, 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>>;
  blankLines?: (
    document: DocumentWords,
    options: { read: readonly CheckedFact[]; second: readonly SecondPage[]; pageLayout?: ReadonlyMap<number, PageLayout> },
  // ) => Array<{ code: string; holdReason?: string; sourceMethod?: string; proof?: BlankProof } & Pick<CheckedFact, 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>>;
  // #1203: `choice`, a line printing its answer: stored as that answer, never as a blank
  ) => Array<{ code: string; holdReason?: string; sourceMethod?: string; proof?: BlankProof; choice?: T1ChoiceCell } & Pick<CheckedFact, 'pageNumber' | 'boxX' | 'boxY' | 'boxWidth' | 'boxHeight'>>;
  // held notes for lines the family's list says are always printed but the whole file doesn't show
  heldLines?: (document: DocumentWords, options: { read: readonly CheckedFact[] }) => CheckedFact[];
  // #879: the rows and some single fields read by rules from the page words, in the answer's own
  // shape, so every check an answer goes through checks them too. As WEALFLOW_NOA_ROWS says.
  ruleAnswer?: {
    read: (document: DocumentWords) => Record<string, unknown>;
    // the single fields' keys the rules read: the AI is not asked for them, nor for the rows
    fields: readonly string[];
    // what the AI is told when it is asked only for the fields left
    instructions: string;
    maxOutputTokens: number;
  };
  // the rows are read beside the model's own lines, only as WEALFLOW_T1_LINES says (#650); none: always
  rowsBesideModel?: true;
  // the hold for a line code whose value is not money, however it was read (#890)
  notMoneyLine?: (code: string) => string | undefined;
  // with no page to send: true when the rows may be read alone, with no call at all
  rowsAlone?: (document: DocumentWords) => boolean;
  // the family's own checks after every value is checked: each may only hold a fact, never change one
  rules?: (input: FamilyRuleInput) => void;
  // #843: every printed amount is accounted for after the read; the codes are labels, never amounts
  // returnPagesOnly (T1, the team’s #847 ruling): a miss off the CRA return's own pages never holds
  printedAmounts?: { codes: ReadonlySet<string>; returnPagesOnly?: boolean };
  // #1071: rows read off the pages beyond the main return, by codes/t1-page-kinds.json; counts only for the log
  pageKinds?: (document: DocumentWords) => { facts: CheckedFact[]; counts: Record<string, unknown> };
  // #1212: each page's kind; a single field, or a line a copy repeats, is then the main return's
  sourcePages?: (document: DocumentWords) => ReadonlyMap<number, SourcePageKind>;
  // #1212 review: how a copy's line is named, and which of its amounts are another year's
  lineSources?: (document: DocumentWords) => LineSources;
  // #1212: words naming someone other than the filer, beside a print of the filer's details
  otherPersonWords?: ReadonlySet<string>;
};

// No nulls, minimums or maximums: strict answer formats differ on them between providers, so an
// absent value is "" with no word ids.
const CITED: JsonSchema = {
  type: 'object',
  properties: {
    raw_text: { type: 'string', description: 'Exactly as printed; "" when not printed.' },
    word_ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the words it is printed in.' },
    confidence: { type: 'number', description: 'From 0 to 1.' },
  },
  required: ['raw_text', 'word_ids', 'confidence'],
  additionalProperties: false,
};

const LINE: JsonSchema = {
  type: 'object',
  properties: {
    line_code: { type: 'string', description: 'The line number as printed, digits only.' },
    code_word_ids: { type: 'array', items: { type: 'string' } },
    amount_raw_text: { type: 'string', description: 'The amount exactly as printed.' },
    amount_word_ids: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number', description: 'From 0 to 1.' },
  },
  required: ['line_code', 'code_word_ids', 'amount_raw_text', 'amount_word_ids', 'confidence'],
  additionalProperties: false,
};

const CELL = (description: string): JsonSchema => ({
  type: 'object',
  description,
  properties: {
    raw_text: { type: 'string', description: 'Exactly as printed; "" when not printed.' },
    word_ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the words it is printed in.' },
  },
  required: ['raw_text', 'word_ids'],
  additionalProperties: false,
});

const NOTICE_ROW: JsonSchema = {
  type: 'object',
  properties: {
    section: CELL('The printed heading of the section the row sits under.'),
    line_code: CELL('The line number printed on the row.'),
    item: CELL('The row’s printed marker, such as "A".'),
    description: CELL('The row’s own printed label.'),
    amount: CELL('The row’s amount, as printed.'),
    cr_dr: CELL('The CR or DR printed beside the amount.'),
    confidence: { type: 'number', description: 'From 0 to 1.' },
  },
  required: ['section', 'line_code', 'item', 'description', 'amount', 'cr_dr', 'confidence'],
  additionalProperties: false,
};

// main's T2Schedule50Extraction party, less its SIN: one row a class a holder holds
const PARTY_ROW: JsonSchema = {
  type: 'object',
  properties: {
    raw_name: CELL('The shareholder’s name alone (line 100), as printed.'),
    share_pct: CELL('The percentage of the class (line 400 or 500), exactly as printed.'),
    share_class: {
      type: 'string',
      enum: ['common', 'preferred', ''],
      description: '"common" for a percentage on line 400, "preferred" on line 500, "" when none is printed.',
    },
    business_number: CELL('Line 200, as printed.'),
    confidence: { type: 'number', description: 'From 0 to 1.' },
  },
  required: ['raw_name', 'share_pct', 'share_class', 'business_number', 'confidence'],
  additionalProperties: false,
};

// #879: the family as the AI is asked when the rules read the rows: the fields left, and no rows
export const withoutRuleRead = (family: FamilySchema): FamilySchema => {
  const rules = family.ruleAnswer;
  if (rules === undefined) return family;
  return {
    ...family,
    singleFields: family.singleFields.filter((field) => !rules.fields.includes(field.key)),
    lines: 'none',
    instructions: rules.instructions,
    maxOutputTokens: rules.maxOutputTokens,
  };
};

export const answerSchema = (family: FamilySchema): JsonSchema => {
  const properties: Record<string, JsonSchema> = {};
  for (const field of family.singleFields) properties[field.key] = { ...CITED, description: field.description };
  if (family.lines === 'lineCodes') properties.lines = { type: 'array', items: LINE };
  if (family.lines === 'noticeRows') properties.lines = { type: 'array', items: NOTICE_ROW };
  if (family.lines === 'formRepairs') properties.fields = { type: 'array', items: FORM_REPAIR_SCHEMA };
  if (family.lines === 'formFields') properties.fields = { type: 'array', items: FORM_FIELD_SCHEMA };
  if (family.lines === 'parties') properties.parties = { type: 'array', items: PARTY_ROW };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
};

// The CRA's T1 prints the filer's name, date of birth and email under "Identification" on the
// return's first page (Step 1, "Identification and other information"; French "Identification et
// autres renseignements"), and the year in the return's title on that page. Software puts a
// summary or cover before it, so the page is found by that word, not by its place; the first page
// when no page prints it. Two at most: a return has one identification page.
// #840: a long return prints "Identification" on summary pages as well: the form's own page is the
// one printing "Date of birth" ("Date de naissance") and then the date in its boxes, so it is sent
// first. The boxes: words of digits only (a box bar between two read as a separator) holding the
// eight digits of a real year-month-day, with no digit word right after them on their line but a
// choice's number (one digit, then its word), within
// DATE_WINDOW words after the label, room for the form's legend ("(Year Month Day)") and the words
// printed between. Another number before them is passed over.
const IDENTIFICATION = /^identification$/i;
const DATE_OF_BIRTH = [
  ['date', 'of', 'birth'],
  ['date', 'de', 'naissance'],
];
const DATE_WINDOW = 40;
const letters = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}]/gu, '');
const digitsOf = (words: readonly { text: string }[]): string => words.map((word) => word.text.replace(/[^0-9]/g, '')).join('');
// each label's first run of boxes, as above
// CR-1's B1 on #850: another person's date of birth is printed under the same label, after their
// own word ("Spouse's date of birth", "Dependant: … Date of birth")
const OTHER_PERSON = new Set(['spouse', 'spouses', 'partner', 'partners', 'commonlaw', 'dependant', 'dependants', 'dependent', 'dependents', 'child', 'children', 'conjoint', 'conjointe', 'epoux', 'epouse', 'partenaire', 'charge', 'enfant', 'enfants']);
const OTHER_WINDOW = 12;
// `wordAfter`: the last box is one digit and a word of letters comes after it on its row (#888, as
// t1-rules.ts holds it): the same date printed again without one is the print to cite
type DateBoxRun<TWord> = { run: TWord[]; otherBefore: boolean; wordAfter: boolean };
const dateBoxRuns = <TWord extends Pick<DocumentWord, 'text' | 'line' | 'boxX' | 'boxY'>>(pageWords: readonly TWord[]): DateBoxRun<TWord>[] => {
  const lines = pageLines(pageWords);
  const words = lines.flatMap((line, index) => line.map((word) => ({ word, line: index, digits: DIGIT_BOXES.test(word.text.trim()) })));
  const labels = words.map(({ word }) => letters(word.text));
  // a numbered choice ("1 Married") after the boxes on their line (the real re-read of #850)
  const isChoice = (index: number): boolean => {
    const [word, label] = [words[index], words[index + 1]];
    return word !== undefined && /^[0-9]$/.test(word.word.text.trim()) && label?.line === word.line && /^\p{L}+$/u.test(label.word.text.trim());
  };
  return labels.flatMap((_, at) => {
    if (!DATE_OF_BIRTH.some((label) => label.every((part, offset) => labels[at + offset] === part))) return [];
    const after = words.slice(at + 3, at + 3 + DATE_WINDOW);
    for (let start = 0; start < after.length; start += 1) {
      if (!after[start].digits) continue;
      for (let end = start; end < after.length && after[end].digits; end += 1) {
        const run = after.slice(start, end + 1).map(({ word }) => word);
        const digits = digitsOf(run);
        if (digits.length < 8) continue;
        const next = words[at + 3 + end + 1];
        const runsOn = next !== undefined && next.digits && next.line === after[end].line && !isChoice(at + 3 + end + 1);
        const rest = words.slice(at + 3 + end + 1).filter((one) => one.line === after[end].line);
        const wordAfter = oneDigitThenWord(after[end].word.text, rest.map((one) => one.word));
        if (digits.length === 8 && !runsOn && readDate(digits) !== undefined) {
          return [{ run, otherBefore: labels.slice(Math.max(0, at - OTHER_WINDOW), at).some((word) => OTHER_PERSON.has(word)), wordAfter }];
        }
        break;
      }
    }
    return [];
  });
};
const printsDateBoxes = (page: PageWords): boolean => dateBoxRuns(page.words).length > 0;
// The real re-read after #842: a reader can answer nothing for a date of birth the page sent prints
// in its boxes. The boxes are read then, only when the pages sent show one date in them, never two.
// CR-1's B1 on #850: kept only on the filer's own page (it prints "Identification", and no other
// person's word comes just before the label); anywhere else it may be someone else's, so it is held.
export const DATE_FROM_PAGE_HOLD = 'This date was read from the page, which may print someone else’s date of birth. Check it is the filer’s.';
const printsIdentification = (words: readonly Pick<DocumentWord, 'text'>[]): boolean => words.some((word) => IDENTIFICATION.test(word.text.replace(/[^\p{L}]/gu, '')));
export const readDateBoxes = (document: DocumentWords): { raw: string; ids: string[]; hold?: string } | undefined => {
  const pages = [...new Set(document.words.map((word) => word.pageNumber))];
  const found = pages.flatMap((page) => {
    const words = document.words.filter((word) => word.pageNumber === page);
    const own = printsIdentification(words);
    return dateBoxRuns(words).map((one) => ({ ...one, own: own && !one.otherBefore }));
  });
  if (found.length === 0 || new Set(found.map((one) => digitsOf(one.run))).size !== 1) return undefined;
  const chosen = found.find((one) => one.own && !one.wordAfter) ?? found.find((one) => one.own) ?? found[0];
  return { raw: chosen.run.map((word) => word.text).join(' '), ids: chosen.run.map((word) => word.id), ...(chosen.own ? {} : { hold: DATE_FROM_PAGE_HOLD }) };
};
export const identificationPages = (pages: readonly PageWords[]): PageWords[] => {
  const printed = pages.filter((page) => printsIdentification(page.words));
  const ranked = [...new Set([...pages.filter(printsDateBoxes), ...printed])].slice(0, 2);
  return ranked.length > 0 ? ranked.sort((left, right) => left.pageNumber - right.pageNumber) : pages.slice(0, 1);
};

// #978: where a return prints its own year: on its first page's top, a bare four-digit year right
// after the form's "T1" mark, or right before or after the title. A year glued inside another word
// (a software header's date) is no bare word, so never a place. A schedule's, a summary's or a
// worksheet's top names the return too and is no place.
const RETURN_TITLE = ['income', 'tax', 'and', 'benefit', 'return'];
const T1_MARK = /^t1$/i;
export const taxYearPlaces = (document: DocumentWords): { raw: string; ids: string[] }[] => {
  const pages = [...new Set(document.words.map((word) => word.pageNumber))].sort((left, right) => left - right);
  // one entry per page whose top is a return's title, its years inside
  const titlePages = pages.flatMap((page) => {
    const top = document.words.filter((word) => word.pageNumber === page && word.boxY < TITLE_ZONE);
    if (top.some((word) => tokens(word.text).some((token) => NOT_THE_RETURN_WORDS.has(token)))) return [];
    const lines = pageLines(top);
    const yearAt = (line: readonly DocumentWord[], index: number): DocumentWord[] => {
      const word = line[index];
      return word !== undefined && readYear(word.text) !== undefined ? [word] : [];
    };
    const beside = lines.flatMap((line) => {
      const labels = line.map((word) => letters(word.text));
      const at = labels.findIndex((_, index) => RETURN_TITLE.every((part, offset) => labels[index + offset] === part));
      if (at < 0) return [];
      // a title that starts its line: a form that only names the return has words before it
      const starts = line.slice(0, at).every((word) => T1_MARK.test(word.text.trim()) || letters(word.text) === 'general' || readYear(word.text) !== undefined);
      return [{ words: [...(starts ? yearAt(line, at - 1) : []), ...yearAt(line, at + RETURN_TITLE.length)] }];
    });
    if (beside.length === 0) return [];
    const marked = lines.flatMap((line) =>
      line.flatMap((word, index) => (T1_MARK.test(word.text.trim()) ? yearAt(line, letters(line[index + 1]?.text ?? '') === 'general' ? index + 2 : index + 1) : [])),
    );
    return [[...new Set([...beside.flatMap((one) => one.words), ...marked])]];
  });
  // only the first such page: a later one may be another year's return, or a two-year page
  return (titlePages[0] ?? []).map((word) => ({ raw: word.text, ids: [word.id] }));
};

const T1: FamilySchema = {
  family: 'T1',
  fieldPrefix: 't1',
  answerName: 't1_return',
  subject: FACT_SUBJECTS.HOLDER,
  singleFields: [
    { key: 'tax_year', fieldName: 't1.tax_year', kind: 'year', description: 'The year the return is for, 4 digits.', alwaysPrinted: true, printedPlaces: taxYearPlaces, printOnReturn: t1ReturnYearPrint },
    { key: 'first_name', fieldName: 't1.first_name', kind: 'text', description: 'The filer’s first name.', alwaysPrinted: true, labelOnReturn: /\bfirst name\b|\bprenom\b/ },
    { key: 'last_name', fieldName: 't1.last_name', kind: 'text', description: 'The filer’s last name.', alwaysPrinted: true, labelOnReturn: /\blast name\b|\bnom de famille\b/ },
    {
      key: 'date_of_birth',
      fieldName: 't1.date_of_birth',
      kind: 'date',
      description: 'The filer’s date of birth, as printed.',
      alwaysPrinted: true,
      fromPage: readDateBoxes,
      labelOnReturn: /\bdate of birth\b|\bdate de naissance\b/,
    },
    // a filer may leave the email out. The CRA's T1 labels its box "Email address" ("Adresse
    // courriel" in French); software that leaves the box off has no label, and no answer is "not printed"
    {
      key: 'email',
      fieldName: 't1.email',
      kind: 'text',
      description: 'The filer’s email address.',
      printedLabel: /\be-?mail address\b|\badresse courriel\b/i,
      printedValue: /@/,
      wholeValue: /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/,
    },
  ],
  lines: 'lineCodes',
  lineName: t1LineSlug,
  lineNames: t1LineNames,
  instructions: [
    'The document is a T1 Income Tax and Benefit Return, with any schedules and worksheets filed with it.',
    'In lines, give one row for every line number printed with an amount beside it, on every page, in reading order.',
    'line_code is the line number as printed (usually 5 digits); code_word_ids are its word ids.',
    'amount_raw_text is the amount exactly as printed and amount_word_ids its word ids. An amount printed in a dollars box and a cents box is two words: cite both.',
    'Read the amount on the same printed line as its line number, never from a neighbouring line.',
    'A balance owing (line 48500) is not a negative refund: give it as printed.',
    'Leave out a line number with no amount printed beside it.',
  ].join('\n'),
  // a return's line rows; a long return can need more, which the answer's length check catches
  maxOutputTokens: 16_000,
  singleFieldPages: identificationPages,
  // every page is sent, so none is skipped; rule 6 reads the model's tax year
  // rows: (document, { read, second }) => t1RowFacts(document, { read, second }),
  // lineOutcomes: (document, { read, second, unreadPages }) => t1LineOutcomes(document, { read, second, unreadPages }),
  // blankLines: (document, { read, second }) => t1BlankPlaces(document, { read, second }),
  rows: (document, { read, second, pageLayout }) => t1RowFacts(document, { read, second, pageLayout }),
  lineOutcomes: (document, { read, second, unreadPages, pageLayout }) => t1LineOutcomes(document, { read, second, unreadPages, pageLayout }),
  blankLines: (document, { read, second, pageLayout }) => t1BlankPlaces(document, { read, second, pageLayout }),
  sumChecks: t1SumChecks,
  rules: t1Rules,
  notMoneyLine: (code) => {
    const book = T1_NOT_MONEY.get(code);
    return book === undefined ? undefined : NOT_MONEY_HOLDS[book.value];
  },
  printedAmounts: { codes: T1_CODES, returnPagesOnly: true },
  rowsBesideModel: true,
  pageKinds: t1PageKindFacts,
  sourcePages: t1SourcePages,
  lineSources: t1LineSources,
  // the CRA's spouse block labels its boxes "Enter their first name"
  otherPersonWords: new Set([...OTHER_PERSON, 'their']),
};

// main's extract/noa.py and its prompt extract_noa.v3.md, in this answer format
const NOA: FamilySchema = {
  family: 'NOA',
  fieldPrefix: 'noa',
  answerName: 'notice_of_assessment',
  subject: FACT_SUBJECTS.HOLDER,
  singleFields: [
    {
      key: 'kind',
      fieldName: 'noa.kind',
      kind: 'noticeKind',
      description: 'The notice’s printed title: "Notice of assessment" or "Notice of reassessment", or the French.',
      label: 'Notice type',
      alwaysPrinted: true,
    },
    { key: 'tax_year', fieldName: 'noa.tax_year', kind: 'year', description: 'The year assessed, 4 digits; never the date the notice was issued.', label: 'Tax year', alwaysPrinted: true },
    { key: 'taxpayer_name', fieldName: 'noa.taxpayer_name', kind: 'text', description: 'The person the notice is for, as printed.', label: 'Name', alwaysPrinted: true },
    { key: 'total_income', fieldName: 'noa.total_income', kind: 'money', description: 'Total income, line 15000.', label: 'Total income', alwaysPrinted: true },
    { key: 'net_income', fieldName: 'noa.net_income', kind: 'money', description: 'Net income, line 23600.', label: 'Net income', alwaysPrinted: true },
    { key: 'taxable_income', fieldName: 'noa.taxable_income', kind: 'money', description: 'Taxable income, line 26000.', label: 'Taxable income', alwaysPrinted: true },
    // judgment until a real notice is probed: a balance owing prints no refund, and not every notice
    // prints the RRSP statement, so these two may end as not printed
    { key: 'refund', fieldName: 'noa.refund', kind: 'money', description: 'The refund from this assessment.', label: 'Refund' },
    {
      key: 'rrsp_deduction_limit',
      fieldName: 'noa.rrsp_deduction_limit',
      kind: 'money',
      description: 'The RRSP deduction limit for the next year.',
      label: 'RRSP deduction limit',
      // no word end after "for": OCR can glue the year to it. English only: no French notice has
      // been seen, so a French limit printed several times stays held
      ownLine: /\bdeduction limit for/,
    },
  ],
  lines: 'noticeRows',
  rowBook: NOA_ROW_BOOK,
  moneyAsNoticePrints: true,
  instructions: [
    'The document is one CRA notice of assessment or reassessment.',
    'kind is the notice’s printed title, "Notice of assessment" or "Notice of reassessment" (or "Avis de cotisation" or "Avis de nouvelle cotisation"), citing its words.',
    'tax_year is the year assessed, not the date the notice was issued.',
    'Read each amount from its own printed line, by its label or line number: total income (line 15000), net income (line 23600), taxable income (line 26000), the refund from this assessment, and the RRSP deduction limit for the next year. Never work one out yourself.',
    'A balance owing is not a negative refund: refund is then "" with no word ids.',
    'taxpayer_name is the person the notice is for, as printed.',
    'In lines, give one row for every printed row of the notice that has an amount, in the order printed, from every section (the tax assessment summary, the RRSP deduction limit statement).',
    'A printed 0 or 0.00 is an amount: that row is kept. A blank line, with no amount printed, is not a row.',
    'section is the printed heading of the section the row sits under, citing the heading’s words.',
    'line_code is the line number printed on the row; "" when the row prints none. Never infer one from the label.',
    'item is the row’s printed marker (a letter such as "A", or a number); "" when it prints none. Never infer one.',
    'description is the row’s own printed label: the words right before its line number or its amount. Never the section heading, and never instruction text printed on the row (such as "Line A minus line B").',
    'amount is the row’s amount as printed, on the same printed line as its label, never from a neighbouring line.',
    'cr_dr is the CR or DR printed beside the amount; "" when none is printed. CR or DR carries the side, never a minus sign.',
  ].join('\n'),
  // main's noa.MAX_TOKENS (J8): every printed row of a 35-row notice fits
  maxOutputTokens: 16_000,
  ruleAnswer: {
    read: (document) => noaRuleAnswer(document, NOA_ROW_BOOK),
    fields: NOA_RULE_FIELDS,
    instructions: [
      'The document is one CRA notice of assessment or reassessment.',
      'taxpayer_name is the person the notice is for, as printed.',
    ].join('\n'),
    // one cited field: a small answer
    maxOutputTokens: 2_000,
  },
  rules: noaRules,
  heldLines: (document, { read }) => missingLines(document, { read, book: NOA_ROW_BOOK, prefix: 'noa' }),
  lineOutcomes: (document, { read, unreadPages }) => noaLineOutcomes(document, { read, book: NOA_ROW_BOOK, unreadPages }),
  printedAmounts: { codes: NOA_ROW_BOOK.codes },
};

// main's extract/t2_schedule_50.py and its prompt extract_t2_schedule_50.v1.md, in this answer
// format: only the Schedule 50 pages go; every other page's lines are rows read with no model (t2-rows.ts)
const T2: FamilySchema = {
  family: 'T2',
  fieldPrefix: 't2_schedule_50',
  answerName: 't2_schedule_50',
  subject: FACT_SUBJECTS.COMPANY,
  singleFields: [
    // { key: 'legal_name', fieldName: 't2_schedule_50.legal_name', kind: 'text', description: 'The filing corporation’s name.' },
    { key: 'legal_name', fieldName: 't2_schedule_50.legal_name', kind: 'text', description: 'The filing corporation’s name.', printedName: true },
    {
      key: 'business_number',
      fieldName: 't2_schedule_50.business_number',
      kind: 'businessNumber',
      description: 'The filing corporation’s business number, as printed.',
    },
    { key: 'tax_year_end', fieldName: 't2_schedule_50.tax_year_end', kind: 'date', description: 'The printed tax year-end.' },
  ],
  lines: 'parties',
  instructions: [
    'The document is the Schedule 50 pages of a T2 return: Shareholder Information, or Annexe 50, Renseignements sur les actionnaires, on CRA’s form or a tax-software printout.',
    'It is a table with one row for each shareholder, in any layout. Read each column by its line code, never by position: line 100 the shareholder’s name; line 200 a business number or account; line 300 a social insurance number (never read); line 350 a trust number (not read); line 400 the percentage of common shares; line 500 the percentage of preferred shares. Rows may be numbered 1 to 10. A row with no name is empty: skip it.',
    'legal_name and business_number are the corporation filing the return, from the top of the form, never a shareholder. tax_year_end is its printed tax year-end.',
    'In parties, read every filled row, whoever it names. Never leave a row out because of what it holds.',
    'raw_name is the name alone, as printed. A bracket after it, such as "(individual)" or "(corporation)", is not part of the name: don’t cite it.',
    'Give one row for each class a shareholder holds. A percentage on line 400 gives a row with share_class "common"; one on line 500 gives a row with share_class "preferred". Someone with both gets two rows, citing the same name words. A printed 0 or a blank class gives no row. A shareholder with no percentage at all keeps one row, with share_pct "" and share_class "".',
    'share_pct is the percentage exactly as printed, on the row’s own printed line. Never make shares add up to 100, and never work one out from a share count.',
    'business_number on a row is line 200, on the row’s own printed line. "NR" means no number: give "" with no word ids.',
  ].join('\n'),
  // main's t2_schedule_50.MAX_TOKENS: ten holders, two classes each, and the header
  maxOutputTokens: 7_000,
  pagesToSend: schedulePages,
  rows: t2RowsAndCcaTable,
  rowsAlone: noSchedule50,
};

// #986: a company's financial statements, the latest year's column only. Labels differ by
// accountant, so the model picks each row; financial-statements.ts holds what is unsure.
const fsMoney = (key: string, description: string, alwaysPrinted = false): SingleField => ({
  key,
  fieldName: `${FS_PREFIX}.${key}`,
  kind: 'money',
  description: `${description} The latest year’s column only, exactly as printed, brackets included.`,
  ...(alwaysPrinted ? { alwaysPrinted: true as const } : {}),
});
const CORPORATE_FINANCIALS: FamilySchema = {
  family: 'CORPORATE_FINANCIALS',
  fieldPrefix: FS_PREFIX,
  answerName: 'financial_statements',
  subject: FACT_SUBJECTS.COMPANY,
  singleFields: [
    { key: 'legal_name', fieldName: `${FS_PREFIX}.legal_name`, kind: 'text', description: 'The company the statements are for, as printed.', alwaysPrinted: true },
    { key: 'year_end', fieldName: `${FS_PREFIX}.year_end`, kind: 'writtenDate', description: 'The latest year end the statements are for, as printed, such as "December 31, 2024".', alwaysPrinted: true },
    {
      key: 'engagement_type',
      fieldName: `${FS_PREFIX}.engagement_type`,
      kind: 'engagementType',
      description: 'The printed title of the accountant’s report, such as "Compilation Engagement Report", "Notice to Reader", "Review Engagement Report" or "Independent Auditor’s Report".',
    },
    {
      key: 'business_number',
      fieldName: `${FS_PREFIX}.business_number`,
      kind: 'businessNumber',
      description: 'The company’s business number, only when the statements print it.',
    },
    fsMoney('cash', 'Cash, or cash and cash equivalents, on the balance sheet.'),
    fsMoney('total_current_assets', 'The total of current assets.'),
    fsMoney('total_assets', 'Total assets.', true),
    fsMoney('total_current_liabilities', 'The total of current liabilities.'),
    fsMoney('total_liabilities', 'Total liabilities, only when the page prints that total itself.'),
    fsMoney('share_capital', 'Share capital, or capital stock.'),
    fsMoney('retained_earnings', 'Retained earnings, or the deficit, at the end of the year, on the balance sheet.'),
    fsMoney('total_equity', 'Total shareholders’ equity, or the shareholders’ deficiency.'),
    fsMoney('total_liabilities_and_equity', 'The total of liabilities and shareholders’ equity together.'),
    fsMoney('revenue', 'Total revenue, or sales.'),
    fsMoney('income_before_tax', 'Income, or the loss, before income taxes.'),
    fsMoney('income_taxes', 'Income taxes for the year, on the income statement.'),
    fsMoney('net_income', 'Net income, or the net loss, for the year.', true),
    fsMoney('dividends', 'Dividends declared or paid in the year.'),
  ],
  lines: 'none',
  moneyInWholeDollars: true,
  instructions: [
    'The document is the cover, the accountant’s report and the statement pages of one company’s financial statements: a balance sheet, an income statement and a statement of retained earnings, under any titles.',
    'Row labels differ from one accountant to the next: pick each value by what the row means, and cite the words of the amount itself.',
    'The statements print two columns of amounts, one a year. Read only the column under the latest year’s heading, never the earlier year’s.',
    'Read each amount from its own printed row. Never add, subtract or work one out: a total that is not printed is "" with no word ids.',
    'An amount printed in brackets is negative: keep the brackets in raw_text and cite them. A dash or a blank is no amount: give "" with no word ids.',
    'Never multiply an amount, even when the page says its amounts are in thousands.',
    'legal_name is the company’s name as the cover or a statement’s heading prints it, never the accounting firm’s.',
    'year_end is the date the latest year ended, from a statement’s heading, citing the words of that one date.',
    'engagement_type is the printed title of the accountant’s report, citing the title’s words.',
    'business_number is the company’s own nine-digit business number, as printed, never the accounting firm’s or a note’s; most statements print none: give "" with no word ids.',
  ].join('\n'),
  // eighteen cited fields: a small answer
  maxOutputTokens: 4_000,
  pagesToSend: statementPages,
  rules: financialStatementRules,
};

export const SCHEMA_PACK: Readonly<Record<string, FamilySchema>> = Object.freeze({ T1, NOA, T2, TAX_FORM: { family: 'TAX_FORM', fieldPrefix: 'tax_form', answerName: 'tax_form', subject: FACT_SUBJECTS.HOLDER, singleFields: [], lines: 'none', instructions: '', maxOutputTokens: 12000, pagesToSend: () => [], rowsAlone: () => true } as FamilySchema, CORPORATE_FINANCIALS });

export const EXTRACTABLE_FAMILIES: readonly string[] = Object.keys(SCHEMA_PACK);

export const familySchema = (family: unknown): FamilySchema | undefined =>
  typeof family === 'string' && Object.prototype.hasOwnProperty.call(SCHEMA_PACK, family) ? SCHEMA_PACK[family] : undefined;
