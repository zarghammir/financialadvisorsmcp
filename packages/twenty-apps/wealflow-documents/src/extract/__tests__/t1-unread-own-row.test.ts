import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { type LineFact, lineRows } from '../../review/line-rows.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { type CheckedFact } from '../check-facts.ts';
import { filledFromCopies, LINE_NOT_READ_HOLD, readFromPagesHold, RETURN_EMPTY, T1_ROW_HOLDS, t1LineOutcomes, t1RowFacts } from '../t1-rows.ts';

// #1190 (L2's real counts): a line's own row with no value, because the return prints a number
// there no rule read, while other pages print the line. Made-up pages: no client's words or amounts.

const CH = 0.007;
type Put = [text: string, x: number];

const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((printed, at) =>
    printed.map(([text, x]) => ({
      text,
      line: `p${pageNumber}-l${at}`,
      boxX: x,
      boxY: 0.03 * (at + 1),
      boxWidth: CH * [...text].length,
      boxHeight: 0.012,
      confidence: null,
    })),
  ),
});
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;

const footer = (form: string): Put[] => words(`${form} E (24) Page 1 of 2`);
const returnPage = (...rows: Put[][]): Put[][] => [words('Step 2 Total income'), ...rows, footer('5010-R')];
const summary = (...rows: Put[][]): Put[][] => [words('Client summary'), ...rows, words('Client summary Page 1 of 1')];
const worksheet = (...rows: Put[][]): Put[][] => [words('Income worksheet'), ...rows, words('Income worksheet Page 1 of 1')];

const CODE = '43500';
const FIELD = 't1.line_43500_total_payable';
const CODE_X = 0.7;
// a number printed on the return's line that no rule reads
const UNREAD: Put = ['1,2E4.56', 0.85];
const unreadOnReturn = returnPage([...words('Some words'), [CODE, CODE_X], UNREAD]);
const valued = (amount: string, x = 0.5): Put[] => [...words('Total payable'), [CODE, x], [amount, x + 0.2]];

const AMOUNT = '1,234.56';
const AMOUNT_VALUE = '1234.56';
const OTHER = '1,243.56';

type Stored = [fieldName: string, value: string, page: number, hold: string | null];
const ownRow = (document: DocumentWords): Stored[] =>
  t1RowFacts(document)
    .facts.filter((fact) => fact.fieldName === FIELD)
    .map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);
const asLineFact = (fieldName: string, extractedValue: string, pageNumber: number, id = `${fieldName}@${pageNumber}`): LineFact => ({
  id,
  fieldName,
  status: 'PENDING',
  extractedValue,
  editedValue: null,
  pageNumber,
});
// what Review shows: one entry a row, with the pane's own hold
const review = (document: DocumentWords) =>
  lineRows(t1RowFacts(document).facts.map((fact, at) => ({ ...asLineFact(fact.fieldName, fact.extractedValue, fact.pageNumber, String(at)), holdReason: fact.holdReason }))).map((row) => [
    row.fact.extractedValue,
    row.holdWords,
  ]);

describe('a line’s own row the return prints unread, beside other pages that print it (#1190)', () => {
  it('takes the amount two other pages print alike, held as read from those pages', () => {
    const document = documentOf(unreadOnReturn, summary(valued(AMOUNT)), worksheet(valued(AMOUNT)));
    assert.deepEqual(ownRow(document), [[FIELD, AMOUNT_VALUE, 1, 'Read from page 2 and page 3. Check it on the page.']]);
    // the pages agree with the row, so Review adds no sentence of its own
    assert.deepEqual(review(document), [[AMOUNT_VALUE, null]]);
    const outcomes = t1LineOutcomes(document);
    assert.deepEqual([outcomes.read.includes(CODE), outcomes.held.includes(CODE)], [false, true]);
  });

  it('takes the amount one other page prints, held as read from that page only', () => {
    const document = documentOf(unreadOnReturn, summary(valued(AMOUNT)));
    assert.deepEqual(ownRow(document), [[FIELD, AMOUNT_VALUE, 1, 'Read from page 2 only. Check it on the page.']]);
    assert.deepEqual(t1LineOutcomes(document).held.includes(CODE), true);
  });

  // CR-2 P1 on #1192: alike pages need not be this line's, so copies alone never make it sure
  it('never makes the amount sure from copies alone: one page twice, the spouse’s pages, an earlier year’s', () => {
    const page = (title: string, ...rows: Put[][]): Put[][] => [words(title), ...rows, words(`${title} Page 1 of 1`)];
    const SPOUSE = '2,345.67';
    const documents = [
      documentOf(unreadOnReturn, summary(valued(AMOUNT)), summary(valued(AMOUNT))),
      documentOf(unreadOnReturn, page('Spouse summary', valued(SPOUSE)), page('Spouse worksheet', valued(SPOUSE))),
      documentOf(unreadOnReturn, page('2023 Client summary', valued(SPOUSE)), page('2023 Carryforward worksheet', valued(SPOUSE))),
    ];
    for (const document of documents) {
      assert.deepEqual(
        ownRow(document).map(([, , , hold]) => hold),
        [readFromPagesHold([2, 3])],
      );
      const outcomes = t1LineOutcomes(document);
      assert.deepEqual([outcomes.read.includes(CODE), outcomes.held.includes(CODE)], [false, true]);
    }
  });

  it('takes nothing when the other pages print two amounts between them, and says they differ', () => {
    const document = documentOf(unreadOnReturn, summary(valued(AMOUNT)), worksheet(valued(OTHER)));
    assert.deepEqual(ownRow(document), [[FIELD, '', 1, T1_ROW_HOLDS[RETURN_EMPTY]]]);
    assert.match(String(review(document)[0][1]), /show different amounts/);
    assert.deepEqual(t1LineOutcomes(document).held.includes(CODE), true);
  });

  it('takes nothing when a held page prints another amount, though one clean page agrees with none', () => {
    // two amounts after the line's number: the first is kept, held; it still says the pages differ
    const document = documentOf(unreadOnReturn, summary(valued(AMOUNT)), worksheet([...valued(OTHER), ['99.00', 0.85]]));
    const heldCopy = t1RowFacts(document).facts.filter((fact) => fact.fieldName === `${FIELD}.on_worksheet`);
    assert.deepEqual(
      heldCopy.map((fact) => [fact.extractedValue !== '' && fact.extractedValue !== AMOUNT_VALUE, (fact.holdReason ?? '') !== '']),
      [[true, true]],
    );
    assert.deepEqual(
      ownRow(document).map(([, value]) => value),
      [''],
    );
  });

  it('takes nothing from copies filed under another year, though two of them print one amount', () => {
    const document = documentOf(unreadOnReturn);
    const own = t1RowFacts(document).facts.filter((fact) => fact.fieldName === FIELD);
    const copy = (on: string, pageNumber: number, column?: CheckedFact['column']): CheckedFact => ({
      ...own[0],
      fieldName: `${FIELD}.on_${on}`,
      extractedValue: AMOUNT_VALUE,
      pageNumber,
      holdReason: null,
      ...(column === undefined ? {} : { column }),
    });
    const lastYear = { kind: 'printed', year: 2024 } as const;
    const filled = (copies: CheckedFact[]) => filledFromCopies(document, [...own, ...copies]).filter((fact) => fact.fieldName === FIELD).map((fact) => fact.extractedValue);
    assert.deepEqual(filled([copy('summary', 2, lastYear), copy('worksheet', 3, lastYear)]), ['']);
    // the same copies with no other year fill it
    assert.deepEqual(filled([copy('summary', 2), copy('worksheet', 3)]), [AMOUNT_VALUE]);
  });

  // CR-2 P2 on #1192: only an own row held as unread or printed empty is filled
  it('fills only an own row held as unread or as printed empty, never one held for another reason', () => {
    const document = documentOf(unreadOnReturn);
    const [own] = t1RowFacts(document).facts.filter((fact) => fact.fieldName === FIELD);
    const copies: CheckedFact[] = [2, 3].map((pageNumber) => ({ ...own, fieldName: `${FIELD}.on_page${pageNumber}`, extractedValue: AMOUNT_VALUE, pageNumber, holdReason: null }));
    const filled = (row: CheckedFact) =>
      filledFromCopies(document, [row, ...copies])
        .filter((fact) => fact.fieldName === FIELD)
        .map((fact) => [fact.extractedValue, fact.holdReason]);
    const fromPages = readFromPagesHold([2, 3]);
    assert.deepEqual(filled({ ...own, holdReason: LINE_NOT_READ_HOLD }), [[AMOUNT_VALUE, fromPages]]);
    assert.deepEqual(filled({ ...own, holdReason: T1_ROW_HOLDS[RETURN_EMPTY] }), [[AMOUNT_VALUE, fromPages]]);
    assert.deepEqual(filled({ ...own, holdReason: 'Held for another reason.' }), [['', 'Held for another reason.']]);
    assert.deepEqual(filled({ ...own, holdReason: null }), [['', null]]);
    // a value or a year column of its own is never replaced
    assert.deepEqual(filled({ ...own, extractedValue: '99.00', holdReason: LINE_NOT_READ_HOLD }), [['99.00', LINE_NOT_READ_HOLD]]);
    assert.deepEqual(filled({ ...own, column: { kind: 'printed', year: 2024 }, holdReason: LINE_NOT_READ_HOLD }), [['', LINE_NOT_READ_HOLD]]);
  });

  it('takes nothing with no other page, and holds the line as before', () => {
    const document = documentOf(unreadOnReturn);
    assert.deepEqual(
      ownRow(document).map(([, value]) => value),
      [''],
    );
    assert.deepEqual(t1LineOutcomes(document).held.includes(CODE), true);
  });

  it('never changes an own row that has a value', () => {
    const document = documentOf(returnPage([...words('Some words'), [CODE, CODE_X], [AMOUNT, 0.85]]), summary(valued(AMOUNT)), worksheet(valued(AMOUNT)));
    assert.deepEqual(ownRow(document), [[FIELD, AMOUNT_VALUE, 1, null]]);
  });
});

describe('Review never counts an empty value as a different amount (#1190)', () => {
  const OWN = 't1.line_43500_total_payable';
  const COPY = `${OWN}.on_summary`;
  const COPY_TOO = `${OWN}.on_worksheet`;
  const holds = (facts: LineFact[]) => lineRows(facts).map((row) => row.holdWords);

  it('says nothing differs when the own row is empty and every copy prints one amount, and still holds it', () => {
    assert.deepEqual(holds([asLineFact(OWN, '', 1), asLineFact(COPY, '1234.56', 2)]), ['No amount was read for this line on page 1. Page 2 prints it. Check it on the page.']);
    assert.deepEqual(holds([asLineFact(OWN, '', 1), asLineFact(COPY, '1234.56', 2), asLineFact(COPY_TOO, '1,234.56', 3)]), [
      'No amount was read for this line on page 1. Page 2 and page 3 print it. Check it on the page.',
    ]);
    // no page printing an amount: still held, never as pages that differ
    assert.deepEqual(holds([asLineFact(OWN, '', 1), asLineFact(COPY, '', 2)]), ['No amount was read for this line on page 1 and page 2. Check it on the page.']);
  });

  it('says the pages differ when the copies print two amounts between them', () => {
    assert.deepEqual(holds([asLineFact(OWN, '', 1), asLineFact(COPY, '1234.56', 2), asLineFact(COPY_TOO, '1243.56', 3)]), [
      'Page 1, page 2 and page 3 show different amounts for this line. Check which is right.',
    ]);
  });

  it('says nothing differs for an empty copy beside the own row’s value', () => {
    assert.deepEqual(holds([asLineFact(OWN, '1234.56', 1), asLineFact(COPY, '', 2)]), [null]);
  });

  it('still says a copy with another amount differs from the own row’s value', () => {
    assert.deepEqual(holds([asLineFact(OWN, '1234.56', 1), asLineFact(COPY, '1243.56', 2)]), ['Page 1 and page 2 show different amounts for this line. Check which is right.']);
  });

  it('keeps the stored hold of an unread own row in what Review prints', () => {
    const rows = lineRows([{ ...asLineFact(OWN, '', 1), holdReason: LINE_NOT_READ_HOLD }, asLineFact(COPY, '1234.56', 2)]);
    assert.deepEqual(
      rows.map((row) => [row.fact.holdReason, row.holdWords]),
      [[LINE_NOT_READ_HOLD, null]],
    );
  });
});
