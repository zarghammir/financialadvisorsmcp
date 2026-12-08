import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { answerClientPortfolio, type PortfolioFact } from '../../client-values/client-portfolio.ts';
import { answerClientValues } from '../../client-values/client-values.ts';
import { valueYearFor } from '../../fact-year/fact-year.ts';
import { buildSection, FIGURE_FAMILIES } from '../../figures/profile-figures.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { isSinFact } from '../../review/facts-pane-model.ts';
import { approveAllOnLines, lineRows } from '../../review/line-rows.ts';
import { decideReview } from '../../review/review-decision.ts';
import { type CheckedFact, checkFacts, copyDiffersHold, lineCopyOnlyHold, oneFactPerPrint, otherYearHold, TWO_RETURNS_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { type FamilySchema, SCHEMA_PACK } from '../schema-pack.ts';
import { LINE_REFERENCE_HOLD, t1PageKindFacts } from '../t1-pages.ts';

// #1212: made-up pages only. A T1 package prints the filer's details on the main return and again
// on copies (the T1 Summary, the T183 e-file form). A value cited only on a copy never fills the
// main return's field: it is matched to the main return's own print, kept blank when the main
// return verifiably prints none, or held.

const T1 = SCHEMA_PACK.T1;

// a line's words side by side, or each at its own place across the page
type Line = string | ReadonlyArray<readonly [number, string]>;
const page = (pageNumber: number, lines: readonly Line[], foot?: string): PageWordsFile => ({
  pageNumber,
  words: [...lines.map((text, index) => ({ text, y: 0.05 + index * 0.05 })), ...(foot === undefined ? [] : [{ text: foot, y: 0.95 }])].flatMap(({ text, y }, index) =>
    (typeof text === 'string' ? text.split(' ').map((word, at) => [0.02 + at * 0.06, word] as const) : text).map(([x, word]) => ({
      text: word,
      line: `p${pageNumber}-l${index}`,
      boxX: x,
      boxY: y,
      boxWidth: 0.05,
      boxHeight: 0.02,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

const MAIN_TOP = ['Income Tax and Benefit Return 2024', 'Identification and other information'];
const RETURN_FOOT = '5000-R E (24) Page 1 of 8';
const mainReturn = ({ first = 'Avery', last = 'Testcase', birth = '1980-05-17', address = '22 Test Way', email = '' } = {}) =>
  page(1, [...MAIN_TOP, `First name ${first}`, `Last name ${last}`, `Date of birth ${birth}`.trim(), `Mailing address ${address}`.trim(), `Email address ${email}`.trim(), 'Spouse’s first name Jordan'], RETURN_FOOT);
const summary = ({ name = 'Avery Testcase', birth = '1980-05-17', address = '22 Test Way', email = 'a.b@exam', total = '63,234.56' } = {}) =>
  page(2, ['T1 Summary 2024', `Name ${name}`, `Date of birth ${birth}`, `Mailing address ${address}`, `Email ${email}`, `Total income 15000 ${total}`]);
const efile = ({ first = 'Avery', email = 'a.b@example.com' } = {}) =>
  page(3, ['T183 Information Return for Electronic Filing', `First name ${first}`, `Email address ${email}`], 'T183 E (24)');

const words = (...pages: PageWordsFile[]): DocumentWords => {
  const all = documentWords(pages);
  assert.ok(all !== undefined);
  return all;
};
// the ids of a run of words printed on a page, in order
const idsOf = (document: DocumentWords, pageNumber: number, text: string): string[] => {
  const wanted = text.split(' ');
  const onPage = document.words.filter((word) => word.pageNumber === pageNumber);
  for (let at = 0; at < onPage.length; at += 1) {
    if (wanted.every((one, offset) => onPage[at + offset]?.text === one)) return onPage.slice(at, at + wanted.length).map((word) => word.id);
  }
  throw new Error(`not printed on page ${pageNumber}: ${text}`);
};
const cited = (document: DocumentWords, pageNumber: number, text: string, confidence = 1) => ({ raw_text: text, word_ids: idsOf(document, pageNumber, text), confidence });
const NONE = { raw_text: '', word_ids: [], confidence: 0 };
const answerOn = (document: DocumentWords, fields: Record<string, unknown>, lines: unknown[] = []) => ({
  tax_year: 'tax_year' in fields ? fields.tax_year : cited(document, 1, '2024'),
  first_name: NONE,
  last_name: NONE,
  date_of_birth: NONE,
  email: NONE,
  ...fields,
  lines,
});
const single = (checked: ReturnType<typeof checkFacts>, fieldName: string) => checked.facts.filter((fact) => fact.fieldName === fieldName);
const accepted = (checked: ReturnType<typeof checkFacts>, fieldName: string) => single(checked, fieldName).filter((fact) => fact.holdReason === null);

// review r4 P1-1: a form page as the sort's own tests lay one out (#933): its header in the title zone,
// its body below, a full page of words
const sheet = (pageNumber: number, header: readonly string[], body: readonly string[], foot?: string): PageWordsFile => ({
  pageNumber,
  words: [
    ...header.map((text, index) => ({ text, y: 0.03 + 0.02 * index })),
    ...body.map((text, index) => ({ text, y: 0.2 + 0.03 * index })),
    ...(foot === undefined ? [] : [{ text: foot, y: 0.95 }]),
  ].flatMap(({ text, y }, index) =>
    text.split(' ').map((word, at) => ({ text: word, line: `p${pageNumber}-l${index}`, boxX: 0.02 + at * 0.06, boxY: y, boxWidth: 0.05, boxHeight: 0.01, confidence: null })),
  ),
  text: '',
  blocks: [],
  flags: [],
});
const FULL_PAGE = Array.from({ length: 12 }, () => 'Enter the amount from the line above on this line');
const firstSheet = (pageNumber: number, first: string, email: string) =>
  sheet(
    pageNumber,
    ['T1 2024', 'Income Tax and Benefit Return', 'Protected B when completed'],
    ['Step 1 – Identification and other information', `First name ${first}`, `Email address ${email}`, 'Step 2 – Total income', ...FULL_PAGE],
    '5000-R E (24) Page 1 of 2',
  );
const secondSheet = (pageNumber: number) => sheet(pageNumber, ['Protected B when completed'], ['Step 3 – Net income', 'Step 4 – Taxable income', ...FULL_PAGE], '5000-R E (24) Page 2 of 2');
const secondWithHeading = (pageNumber: number) =>
  sheet(pageNumber, ['Protected B when completed'], ['Step 1 – Identification and other information (continued)', 'Elections Canada', ...FULL_PAGE], '5000-R E (24) Page 2 of 2');
const scheduleSheet = (pageNumber: number) => sheet(pageNumber, ['T1-2024', 'Schedule 7'], FULL_PAGE);
const noticeSheet = (pageNumber: number) =>
  sheet(pageNumber, ['Notice of assessment', 'Canada Revenue Agency'], ['We assessed your return', 'Date issued', 'Summary of your assessment', ...FULL_PAGE]);

describe('a field printed blank on the main return and filled on the T1 Summary (#1212)', () => {
  // review P1-1 (advisor, 11-23): an empty-looking box is no evidence of a blank: held, never blanked (#1202)
  const heldEmail = (checked: ReturnType<typeof checkFacts>, value: string) => {
    assert.equal(checked.singles['t1.email'], 'held');
    assert.deepEqual(accepted(checked, 't1.email'), []);
    assert.deepEqual(single(checked, 't1.email').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [[value, 2, null]]);
    assert.match(single(checked, 't1.email')[0].holdReason ?? '', /T1 Summary.*main return/);
  };
  const emailBelowLabel = (...below: string[]) => page(1, [...MAIN_TOP, 'First name Avery', 'Email address', ...below], RETURN_FOOT);

  it('the email the Summary prints is never kept, and the main return’s empty-looking box never blanks it: held', () => {
    const document = words(mainReturn(), summary());
    heldEmail(checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@exam') }), T1, document), 'a.b@exam');
  });

  it('the main return prints the email under its label, its "@" read as "©": held, never blank', () => {
    const document = words(emailBelowLabel('a.b©example.com'), summary());
    heldEmail(checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@exam') }), T1, document), 'a.b@exam');
  });

  it('the main return prints the email under its label, its "@" read as a letter: held, never blank', () => {
    const document = words(emailBelowLabel('a.baexample.com'), summary({ email: 'a.b@example.com' }));
    heldEmail(checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@example.com') }), T1, document), 'a.b@example.com');
  });

  it('the main return prints a long email over two lines with its "@" lost: held, never blank', () => {
    const document = words(emailBelowLabel('averylongname.testcase', 'example.com'), summary({ email: 'averylongname.testcase@exa' }));
    heldEmail(checkFacts(answerOn(document, { email: cited(document, 2, 'averylongname.testcase@exa') }), T1, document), 'averylongname.testcase@exa');
  });

  it('an email the main return may print in a word that doesn’t read as one is held, never blank', () => {
    // OCR lost the "@": the main return prints something in the box, so the blank isn’t verified
    const document = words(mainReturn({ email: 'a.b.example.com' }), summary({ email: 'a.b@example.com' }));
    const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@example.com') }), T1, document);
    assert.deepEqual(accepted(checked, 't1.email'), []);
    assert.equal(checked.singles['t1.email'], 'held');
    assert.match(single(checked, 't1.email')[0].holdReason ?? '', /T1 Summary/);
  });

  it('a box with a cut-off print beside its label, or the value a line below it, is held', () => {
    const cut = words(mainReturn({ email: 'a.b' }), summary());
    const below = words(page(1, [...MAIN_TOP, 'First name Avery', 'Email address', 'a.b exam'], RETURN_FOOT), summary());
    for (const document of [cut, below]) {
      const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@exam') }), T1, document);
      assert.equal(checked.singles['t1.email'], 'held');
      assert.deepEqual(accepted(checked, 't1.email'), []);
    }
  });

  it('a first name, last name and date of birth printed blank on the main return are never filled from the Summary', () => {
    const document = words(mainReturn({ first: '', last: '', birth: '' }), summary());
    const answer = answerOn(document, {
      first_name: cited(document, 2, 'Avery'),
      last_name: cited(document, 2, 'Testcase'),
      date_of_birth: cited(document, 2, '1980-05-17'),
    });
    const checked = checkFacts(answer, T1, document);
    for (const fieldName of ['t1.first_name', 't1.last_name', 't1.date_of_birth']) {
      assert.deepEqual(accepted(checked, fieldName), [], fieldName);
      // never silently blank: the value is held for a person, with where it was read
      const [held] = single(checked, fieldName);
      assert.equal(checked.singles[fieldName], 'held', fieldName);
      assert.equal(held.pageNumber, 2, fieldName);
      assert.match(held.holdReason ?? '', /T1 Summary.*main return/, fieldName);
      assert.notEqual(held.confidence, 1, fieldName);
    }
  });

  it('the same pattern for any repeated field: a mailing address', () => {
    const withAddress: FamilySchema = {
      ...T1,
      singleFields: [...T1.singleFields, { key: 'mailing_address', fieldName: 't1.mailing_address', kind: 'text', description: 'The filer’s mailing address.', labelOnReturn: /\bmailing address\b/ }],
    };
    const blankOnReturn = words(mainReturn({ address: '' }), summary());
    const held = checkFacts(answerOn(blankOnReturn, { mailing_address: cited(blankOnReturn, 2, '22 Test Way') }), withAddress, blankOnReturn);
    assert.deepEqual(accepted(held, 't1.mailing_address'), []);
    assert.equal(held.singles['t1.mailing_address'], 'held');
    const same = words(mainReturn(), summary());
    const kept = checkFacts(answerOn(same, { mailing_address: cited(same, 2, '22 Test Way', 0.9) }), withAddress, same);
    assert.deepEqual(
      accepted(kept, 't1.mailing_address').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]),
      [['22 Test Way', 1, 0.9]],
    );
  });
});

describe('the main return wins over its copies (#1212)', () => {
  it('main return and Summary agree: kept as usual, from the main return’s own print', () => {
    const document = words(mainReturn({ email: 'a.b@example.com' }), summary({ email: 'a.b@example.com' }));
    const answer = answerOn(document, {
      first_name: cited(document, 2, 'Avery', 0.9),
      last_name: cited(document, 2, 'Testcase', 0.9),
      date_of_birth: cited(document, 2, '1980-05-17', 0.9),
      email: cited(document, 2, 'a.b@example.com', 0.9),
    });
    const checked = checkFacts(answer, T1, document);
    const onReturn = (text: string) => document.byId.get(idsOf(document, 1, text)[0]);
    for (const [fieldName, value] of [['t1.first_name', 'Avery'], ['t1.last_name', 'Testcase'], ['t1.date_of_birth', '1980-05-17'], ['t1.email', 'a.b@example.com']]) {
      const facts = accepted(checked, fieldName);
      assert.deepEqual(facts.map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [[value, 1, 0.9]], fieldName);
      assert.equal(facts[0].boxY, onReturn(value)?.boxY, fieldName);
      assert.equal(checked.singles[fieldName], 'kept', fieldName);
    }
  });

  it('a value cited on the main return is kept exactly as before, whatever the Summary prints', () => {
    const document = words(mainReturn({ email: 'a.b@example.com' }), summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 1, 'Avery', 0.95), email: cited(document, 1, 'a.b@example.com', 0.95) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.email').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['a.b@example.com', 1, 0.95]]);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Avery', 1]]);
  });

  it('main return and a copy disagree: held for the advisor with why, never chosen silently', () => {
    const document = words(mainReturn({ last: 'Testcase', email: 'c.d@example.com' }), summary({ name: 'Avery Testkase', email: 'a.b@example.com' }));
    const checked = checkFacts(answerOn(document, { last_name: cited(document, 2, 'Testkase'), email: cited(document, 2, 'a.b@example.com') }), T1, document);
    for (const fieldName of ['t1.last_name', 't1.email']) {
      assert.deepEqual(accepted(checked, fieldName), [], fieldName);
      assert.equal(checked.singles[fieldName], 'held', fieldName);
    }
    assert.match(single(checked, 't1.email')[0].holdReason ?? '', /main return and the T1 Summary print different/);
    assert.match(single(checked, 't1.last_name')[0].holdReason ?? '', /T1 Summary.*main return/);
  });

  it('a value only on the e-file copy, with no main return page, is held, never at confidence 1', () => {
    const document = words(efile());
    const checked = checkFacts(answerOn(document, { tax_year: NONE, first_name: cited(document, 3, 'Avery'), email: cited(document, 3, 'a.b@example.com') }), T1, document);
    for (const fieldName of ['t1.first_name', 't1.email']) {
      const facts = single(checked, fieldName);
      assert.equal(facts.length, 1, fieldName);
      assert.notEqual(facts[0].confidence, 1, fieldName);
      assert.match(facts[0].holdReason ?? '', /e-file copy, and no main return page was read/, fieldName);
    }
  });

  it('a main return page whose footer OCR lost is still the main return, by its identification step', () => {
    const document = words(page(1, [...MAIN_TOP, 'First name Avery', 'Email address']), summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['Avery', 1, 0.9]]);
  });

  it('a citation alone never gives confidence 1: a print with no label, or the spouse’s, is not the filer’s', () => {
    // the main return prints the name only in its header, with no label beside it
    const header = page(1, ['Avery Testcase', ...MAIN_TOP, 'First name', 'Last name', 'Email address'], RETURN_FOOT);
    const document = words(header, summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery') }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name'), []);
    assert.notEqual(single(checked, 't1.first_name')[0].confidence, 1);
    // the Summary's name matches only the spouse's print on the main return
    const spouse = words(mainReturn({ first: 'Avery' }), summary({ name: 'Jordan Testcase' }));
    const owner = checkFacts(answerOn(spouse, { first_name: cited(spouse, 2, 'Jordan') }), T1, spouse);
    assert.deepEqual(accepted(owner, 't1.first_name'), []);
    assert.equal(owner.singles['t1.first_name'], 'held');
  });

  it('a value printed on the line under its label is the main return’s own print', () => {
    const document = words(page(1, [...MAIN_TOP, 'First name', 'Avery', 'Email address'], RETURN_FOOT), summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['Avery', 1, 0.9]]);
  });

  it('the spouse’s box under the CRA’s "Enter their first name" is never the filer’s (review P2-4)', () => {
    const spouseBlock = ['Information about your spouse or common-law partner', 'Enter their SIN', 'Enter their first name Jordan'];
    const document = words(page(1, [...MAIN_TOP, 'First name Avery', 'Email address', ...spouseBlock], RETURN_FOOT), summary({ name: 'Jordan Testcase' }));
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Jordan') }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name'), []);
    assert.equal(checked.singles['t1.first_name'], 'held');
  });

  it('a long package read in two requests: the main return in the other request still counts (review P2-1)', () => {
    const main = page(1, [...MAIN_TOP, 'First name Avery', 'Email address', 'Total income 15000 63,234.56'], RETURN_FOOT);
    const request = words(summary());
    const everyPage = words(main, summary());
    const line = { line_code: '15000', code_word_ids: idsOf(request, 2, '15000'), amount_raw_text: '63,234.56', amount_word_ids: idsOf(request, 2, '63,234.56'), confidence: 1 };
    const checked = checkFacts(answerOn(request, { tax_year: NONE, first_name: cited(request, 2, 'Avery', 0.9) }, [line]), T1, request, everyPage);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['Avery', 1, 0.9]]);
    // the line is the main return's print; the Summary's stays beside it, named as the copy (review P1-1)
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [
        ['t1.line_15000_total_income', '63234.56', 1, null],
        ['t1.line_15000_total_income.on_summary', '63234.56', 2, null],
      ],
    );
    // the same request with only its own pages known: held, as the copy it is
    const alone = checkFacts(answerOn(request, { tax_year: NONE, first_name: cited(request, 2, 'Avery', 0.9) }, [line]), T1, request);
    assert.match(single(alone, 't1.first_name')[0].holdReason ?? '', /no main return page/);
  });

  it('a birth date moved onto the main return still gets the date’s own check there, in this request or another', () => {
    // const main = (pageNumber: number) => page(pageNumber, [...MAIN_TOP, 'First name Avery', 'Date of birth 1980 05 1 7 Marital status', 'Email address'], RETURN_FOOT);
    // review r3 P2-1: a date followed by a word no field's label starts is no whole print; the next label is
    const main = (pageNumber: number) => page(pageNumber, [...MAIN_TOP, 'First name Avery', 'Date of birth 1980 05 1 7 Email address'], RETURN_FOOT);
    const copy = (pageNumber: number) => page(pageNumber, ['T1 Summary 2024', 'Date of birth 1980-05-17']);
    // the main return in another request; then in this one, a page before it numbering every page's words apart
    const cases: [DocumentWords, DocumentWords, number][] = [
      [words(copy(2)), words(main(1), copy(2)), 2],
      [words(main(3), copy(4)), words(page(1, ['Notes']), main(3), copy(4)), 4],
      // review R16: a long page before it, so no id of this request is that page's id in every page's words
      [words(main(3), copy(4)), words(page(1, ['Notes carried from the previous page for the advisor', 'More notes the advisor reads later on this page', 'And a third line of notes']), main(3), copy(4)), 4],
    ];
    for (const [request, everyPage, copyPage] of cases) {
      const checked = checkFacts(answerOn(request, { tax_year: NONE, date_of_birth: cited(request, copyPage, '1980-05-17', 0.9) }), T1, request, everyPage);
      const [birth] = single(checked, 't1.date_of_birth');
      assert.equal(birth.pageNumber, copyPage - 1);
      assert.match(birth.holdReason ?? '', /runs into the next word/);
    }
    // the date beside a box with no field's label of ours ("Marital status"): held where it was read
    const marital = words(page(1, [...MAIN_TOP, 'First name Avery', 'Date of birth 1980 05 1 7 Marital status', 'Email address'], RETURN_FOOT), copy(2));
    const held = checkFacts(answerOn(marital, { date_of_birth: cited(marital, 2, '1980-05-17', 0.9) }), T1, marital);
    assert.deepEqual(accepted(held, 't1.date_of_birth'), []);
    assert.deepEqual(single(held, 't1.date_of_birth').map((fact) => [fact.pageNumber, fact.confidence]), [[2, null]]);
  });

  it('a tax year read off the Summary is the main return’s when its footers print the same year (review P2-2)', () => {
    const untitled = (foot: string) => page(1, ['Identification and other information', 'First name Avery', 'Email address'], foot);
    const same = words(untitled(RETURN_FOOT), summary());
    const kept = checkFacts(answerOn(same, { tax_year: cited(same, 2, '2024', 0.9) }), T1, same);
    assert.deepEqual(accepted(kept, 't1.tax_year').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['2024', 1, 0.9]]);
    assert.equal(kept.singles['t1.tax_year'], 'kept');
    const other = words(untitled('5000-R E (23) Page 1 of 8'), summary());
    const held = checkFacts(answerOn(other, { tax_year: cited(other, 2, '2024') }), T1, other);
    assert.deepEqual(accepted(held, 't1.tax_year'), []);
    assert.match(single(held, 't1.tax_year')[0].holdReason ?? '', /main return and the T1 Summary print different/);
  });
});

describe('a money line repeated on the Summary (#1212)', () => {
  const lineOn = (document: DocumentWords, pageNumber: number, amount: string) => ({
    line_code: '15000',
    code_word_ids: idsOf(document, pageNumber, '15000'),
    amount_raw_text: amount,
    amount_word_ids: idsOf(document, pageNumber, amount),
    confidence: 1,
  });
  const withTotal = (amount: string) => page(1, [...MAIN_TOP, 'First name Avery', `Total income 15000 ${amount}`], RETURN_FOOT);
  // each line 15000 fact: '' for the line itself, else the copy's mark (".on_summary"); its value, page, and whether unheld
  const totals = (checked: ReturnType<typeof checkFacts>) =>
    checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName.slice('t1.line_15000_total_income'.length), fact.extractedValue, fact.pageNumber, fact.holdReason === null]);

  it('the same amount on both: one line, the main return’s reading of it, whichever the reader gave first', () => {
    const document = words(withTotal('63,234.56'), summary());
    const onPage = (pageNumber: number, confidence: number) => ({ ...lineOn(document, pageNumber, '63,234.56'), confidence });
    const checked = checkFacts(answerOn(document, {}, [onPage(2, 0.6), onPage(1, 0.95)]), T1, document);
    // the Summary's print is kept beside it, named as the copy: never dropped, never the line (review P1-1)
    assert.deepEqual(totals(checked), [['.on_summary', '63234.56', 2, true], ['', '63234.56', 1, true]]);
    assert.deepEqual(checked.facts.filter((fact) => fact.fieldName === 't1.line_15000_total_income').map((fact) => fact.confidence), [0.95]);
    // the main return first, then the Summary: the same
    const mainFirst = checkFacts(answerOn(document, {}, [onPage(1, 0.95), onPage(2, 0.6)]), T1, document);
    assert.deepEqual(totals(mainFirst), [['', '63234.56', 1, true], ['.on_summary', '63234.56', 2, true]]);
  });

  it('two amounts: both held, never one chosen', () => {
    const document = words(withTotal('63,234.56'), summary({ total: '64,234.56' }));
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 1, '63,234.56'), lineOn(document, 2, '64,234.56')]), T1, document);
    assert.deepEqual(totals(checked), [['', '63234.56', 1, false], ['.on_summary', '64234.56', 2, false]]);
    for (const fact of checked.facts.filter((one) => one.fieldName.startsWith('t1.line_15000'))) assert.match(fact.holdReason ?? '', /main return and the T1 Summary print different/);
  });

  it('cited on the Summary only, and the main return prints the same: kept from the main return’s print', () => {
    const document = words(withTotal('63,234.56'), summary());
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '63,234.56')]), T1, document);
    assert.deepEqual(totals(checked), [['', '63234.56', 1, true], ['.on_summary', '63234.56', 2, true]]);
  });

  it('only on the Summary, the main return printing no such line: held, its amount kept for a person', () => {
    const document = words(mainReturn(), summary());
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '63,234.56')]), T1, document);
    assert.deepEqual(totals(checked), [['.on_summary', '63234.56', 2, false]]);
    const [held] = checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'));
    assert.match(held.holdReason ?? '', /read from the T1 Summary only/);
    assert.equal(held.confidence, null);
  });

  it('a Summary with a prior year’s column never holds the return’s own line (review P2-3)', () => {
    const document = words(withTotal('63,234.56'), summary({ total: '63,234.56 58,000.00' }));
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 1, '63,234.56'), lineOn(document, 2, '58,000.00')]), T1, document);
    assert.deepEqual(totals(checked), [['', '63234.56', 1, true], ['.on_summary', '58000.00', 2, false]]);
    const prior = checked.facts.find((fact) => fact.extractedValue === '58000.00');
    assert.match(prior?.holdReason ?? '', /read from the T1 Summary only/);
  });

  it('cited on the main return, the Summary printing another amount for that line: held, never chosen (advisor ruling 5)', () => {
    const differs = words(withTotal('63,234.56'), summary({ total: '64,234.56' }));
    const held = checkFacts(answerOn(differs, {}, [lineOn(differs, 1, '63,234.56')]), T1, differs);
    assert.deepEqual(totals(held), [['', '63234.56', 1, false]]);
    assert.match(held.facts.find((fact) => fact.fieldName.startsWith('t1.line_15000'))?.holdReason ?? '', /main return and the T1 Summary print different/);
    assert.equal(held.facts.find((fact) => fact.fieldName.startsWith('t1.line_15000'))?.confidence, null);
    // the Summary printing the same amount, or its dollars only, is agreement
    for (const total of ['63,234.56', '63,234']) {
      const agrees = words(withTotal('63,234.56'), summary({ total }));
      assert.deepEqual(totals(checkFacts(answerOn(agrees, {}, [lineOn(agrees, 1, '63,234.56')]), T1, agrees)), [['', '63234.56', 1, true]], total);
    }
  });

  it('the main return’s dollars and cents boxes, two words, are its print of the amount', () => {
    const document = words(withTotal('500 00'), summary({ total: '500.00' }));
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '500.00')]), T1, document);
    assert.deepEqual(totals(checked), [['', '500.00', 1, true], ['.on_summary', '500.00', 2, true]]);
  });

  it('the same amount on the Summary and the e-file copy, none on the main return: the first one, held', () => {
    const efileTotal = page(3, ['T183 Information Return for Electronic Filing', 'Total income 15000 63,234.56'], 'T183 E (24)');
    const document = words(mainReturn(), summary(), efileTotal);
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '63,234.56'), lineOn(document, 3, '63,234.56')]), T1, document);
    assert.deepEqual(totals(checked), [['.on_summary', '63234.56', 2, false]]);
  });
  it('a cents box is never also the next amount’s dollars (review R8b)', () => {
    // "63,234 56 12": one amount, 63,234.56; the 56 is not also the dollars of 56.12
    const document = words(withTotal('63,234 56 12'), summary({ total: '56.12' }));
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '56.12')]), T1, document);
    assert.deepEqual(totals(checked), [['.on_summary', '56.12', 2, false]]);
  });

  it('a copy printing cents agrees only to the cent (review R01)', () => {
    const document = words(withTotal('63,234.56'), summary({ total: '63,234.99' }));
    const held = checkFacts(answerOn(document, {}, [lineOn(document, 1, '63,234.56')]), T1, document);
    assert.deepEqual(totals(held), [['', '63234.56', 1, false]]);
  });

  it('three readings of one line: a copy with another amount is never swapped for the main return’s (review R14)', () => {
    const efileTotal = page(3, ['T183 Information Return for Electronic Filing', 'Total income 15000 63,234.56'], 'T183 E (24)');
    const document = words(withTotal('63,234.56'), summary({ total: '64,234.56' }), efileTotal);
    const checked = checkFacts(answerOn(document, {}, [lineOn(document, 2, '64,234.56'), lineOn(document, 3, '63,234.56'), lineOn(document, 1, '63,234.56')]), T1, document);
    assert.deepEqual(totals(checked), [
      ['.on_summary', '64234.56', 2, false],
      ['.on_t183', '63234.56', 3, true],
      ['', '63234.56', 1, false],
    ]);
    const summaryCopy = checked.facts.find((fact) => fact.fieldName.endsWith('.on_summary'));
    assert.match(summaryCopy?.holdReason ?? '', /main return and the T1 Summary print different/);
  });
});

// #1212 review P1-2 (F01; advisor, 11-23): an amount counts for a line only after its own code, with no
// other line's code between
describe('an amount is a line’s only after its own code (#1212, review P1-2)', () => {
  const cite = (document: DocumentWords, pageNumber: number, code: string, amount: string, confidence = 1) => {
    const onPage = document.words.filter((word) => word.pageNumber === pageNumber);
    const at = (text: string) => onPage.find((word) => word.text === text)?.id ?? assert.fail(`${text} on page ${pageNumber}`);
    return { line_code: code, code_word_ids: [at(code)], amount_raw_text: amount, amount_word_ids: amount.split(' ').map(at), confidence };
  };
  const ofLine = (checked: ReturnType<typeof checkFacts>, code: string) =>
    checked.facts.filter((fact) => fact.fieldName.startsWith(`t1.line_${code}`)).map((fact) => [fact.fieldName.includes('.on_') ? 'copy' : 'line', fact.extractedValue, fact.pageNumber, fact.holdReason === null]);
  // "Line 15000 minus line 23300": the main return names line 15000 on line 23400's row
  const mainR1 = page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56', 'Net income before adjustments line 15000 minus line 23300 23400 60,000.00'], RETURN_FOOT);
  // a software Summary prints two lines on one printed row
  const summaryR1 = page(2, ['T1 Summary 2024', 'Total income 15000 63,234.56 Net income 23600 60,000.00']);

  it('R1a: the Summary’s neighbour amount cited for line 15000 is never moved onto another line’s box: held, as the copy', () => {
    const document = words(mainR1, summaryR1);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 2, '15000', '60,000.00')]), T1, document);
    assert.deepEqual(ofLine(checked, '15000'), [['copy', '60000.00', 2, false]]);
  });

  it('R1b: and with the main return’s own amount cited too, the line is the main return’s, the other held apart', () => {
    const document = words(mainR1, summaryR1);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 2, '15000', '60,000.00'), cite(document, 1, '15000', '63,234.56')]), T1, document);
    assert.deepEqual(ofLine(checked, '15000'), [
      ['copy', '60000.00', 2, false],
      ['line', '63234.56', 1, true],
    ]);
  });

  it('R2: a neighbour’s amount on the Summary’s row is no agreement: the main line is held (ruling 5)', () => {
    const main = page(1, [...MAIN_TOP, 'First name Avery', 'Taxable income 26000 60,000.00'], RETURN_FOOT);
    const copy = page(2, ['T1 Summary 2024', 'Taxable income 26000 59,000.00 Net income 23600 60,000.00']);
    const document = words(main, copy);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 1, '26000', '60,000.00')]), T1, document);
    assert.deepEqual(ofLine(checked, '26000'), [['line', '60000.00', 1, false]]);
    assert.match(checked.facts.find((fact) => fact.fieldName.startsWith('t1.line_26000'))?.holdReason ?? '', /main return and the T1 Summary print different/);
  });

  it('a wrapped label still reads; an amount wrapped onto the next printed line is no print of the line (review R02)', () => {
    const wrappedLabel = page(1, [...MAIN_TOP, 'Total income from all', 'sources 15000 63,234.56'], RETURN_FOOT);
    const labelled = words(wrappedLabel, summary());
    assert.deepEqual(ofLine(checkFacts(answerOn(labelled, {}, [cite(labelled, 2, '15000', '63,234.56')]), T1, labelled), '15000'), [
      ['line', '63234.56', 1, true],
      ['copy', '63234.56', 2, true],
    ]);
    const wrappedAmount = page(1, [...MAIN_TOP, 'Total income 15000', '63,234.56'], RETURN_FOOT);
    const amount = words(wrappedAmount, summary());
    assert.deepEqual(ofLine(checkFacts(answerOn(amount, {}, [cite(amount, 2, '15000', '63,234.56')]), T1, amount), '15000'), [['copy', '63234.56', 2, false]]);
  });

  it('an amount printed before its code is never the line’s without a person: held, cited or matched', () => {
    const before = page(1, [...MAIN_TOP, 'Total income 63,234.56 15000'], RETURN_FOOT);
    const document = words(before, summary());
    // a copy is never moved onto it
    assert.deepEqual(ofLine(checkFacts(answerOn(document, {}, [cite(document, 2, '15000', '63,234.56')]), T1, document), '15000'), [['copy', '63234.56', 2, false]]);
    // and the reader citing it on the main return is held, never at its confidence
    const cited = checkFacts(answerOn(document, {}, [cite(document, 1, '15000', '63,234.56')]), T1, document);
    const [line] = cited.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'));
    assert.match(line.holdReason ?? '', /printed before its line number/);
    assert.equal(line.confidence, null);
  });
});

// #1212 review P2-1 (advisor, 11-23): the year is part of the match; a prior year's column never stands for this year
describe('a Summary’s year columns (#1212, review P2-1)', () => {
  // columns under their printed years, this year (the footers' 2024) first
  const twoYears = (rows: readonly Line[]) => page(2, ['T1 Summary', 'Item and code 2024 2023', ...rows]);
  const ofLine = (checked: ReturnType<typeof checkFacts>) =>
    checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName.slice('t1.line_15000_total_income'.length), fact.extractedValue, fact.holdReason === null, fact.column ?? null]);
  const cite = (document: DocumentWords, pageNumber: number, amount: string) => ({
    line_code: '15000',
    code_word_ids: idsOf(document, pageNumber, '15000'),
    amount_raw_text: amount,
    amount_word_ids: idsOf(document, pageNumber, amount),
    confidence: 1,
  });
  const main = page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56'], RETURN_FOOT);

  it('a Summary printing only a prior year’s amount for the line never holds the main return’s line (ruling 4)', () => {
    const priorOnly = twoYears([
      [[0.02, 'Total'], [0.08, 'income'], [0.14, '15000'], [0.26, '58,000.00']],
      'Net income 23600 60,000.00 55,000.00',
    ]);
    const document = words(main, priorOnly);
    assert.deepEqual(ofLine(checkFacts(answerOn(document, {}, [cite(document, 1, '63,234.56')]), T1, document)), [['', '63234.56', true, null]]);
  });

  it('a prior year’s amount cited for the line is that year’s copy, held with its year, never this year’s line', () => {
    const both = twoYears(['Total income 15000 63,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']);
    const document = words(main, both);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 1, '63,234.56'), cite(document, 2, '58,000.00')]), T1, document);
    assert.deepEqual(ofLine(checked), [
      ['', '63234.56', true, null],
      ['.on_summary', '58000.00', false, { kind: 'printed', year: 2023 }],
    ]);
    assert.match(checked.facts.find((fact) => fact.extractedValue === '58000.00')?.holdReason ?? '', /another year’s column \(2023\)/);
    // the same amount as the main return's, printed under the prior year, is never moved onto the main return
    const same = words(main, twoYears(['Total income 15000 60,000.00 63,234.56', 'Net income 23600 60,000.00 55,000.00']));
    const alone = checkFacts(answerOn(same, {}, [{ ...cite(same, 2, '63,234.56') }]), T1, same);
    assert.deepEqual(ofLine(alone), [['.on_summary', '63234.56', false, { kind: 'printed', year: 2023 }]]);
  });

  it('a prior year’s column that differs from this year’s never holds the line; this year’s column that differs does', () => {
    const differs = words(main, twoYears(['Total income 15000 64,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']));
    assert.deepEqual(ofLine(checkFacts(answerOn(differs, {}, [cite(differs, 1, '63,234.56')]), T1, differs)), [['', '63234.56', false, null]]);
    const agrees = words(main, twoYears(['Total income 15000 63,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']));
    assert.deepEqual(ofLine(checkFacts(answerOn(agrees, {}, [cite(agrees, 1, '63,234.56')]), T1, agrees)), [['', '63234.56', true, null]]);
  });
});

// #1212 review P2-2 (advisor, 11-23): a value is a label's when it sits right after it or under it in its column
describe('first name and last name side by side (#1212, review P2-2)', () => {
  // the CRA's layout: both labels on one line, each value under its own
  const sideBySide = page(
    1,
    [...MAIN_TOP, [[0.02, 'First'], [0.08, 'name'], [0.4, 'Last'], [0.46, 'name']], [[0.02, 'Avery'], [0.4, 'Testcase']], 'Email address'],
    RETURN_FOOT,
  );

  it('R3: a last name is never moved onto the main return as the first name', () => {
    const document = words(sideBySide, summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Testcase', 0.95), last_name: cited(document, 2, 'Avery', 0.95) }), T1, document);
    for (const fieldName of ['t1.first_name', 't1.last_name']) {
      assert.deepEqual(accepted(checked, fieldName), [], fieldName);
      assert.equal(checked.singles[fieldName], 'held', fieldName);
    }
  });

  it('each value under its own label is the main return’s print', () => {
    const document = words(sideBySide, summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.95), last_name: cited(document, 2, 'Testcase', 0.95) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Avery', 1]]);
    assert.deepEqual(accepted(checked, 't1.last_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Testcase', 1]]);
  });

  it('a value alone under the other label’s column is never this label’s (review r3 mutant M2b)', () => {
    const lastOnly = page(1, [...MAIN_TOP, [[0.02, 'First'], [0.08, 'name'], [0.4, 'Last'], [0.46, 'name']], [[0.4, 'Testcase']], 'Email address'], RETURN_FOOT);
    const document = words(lastOnly, summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Testcase', 0.95) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name'), []);
    assert.equal(checked.singles['t1.first_name'], 'held');
  });

  it('on one line, a value is its label’s only right after it: "First name Avery Last name Testcase"', () => {
    const oneLine = words(page(1, [...MAIN_TOP, 'First name Avery Last name Testcase', 'Email address'], RETURN_FOOT), summary());
    const wrong = checkFacts(answerOn(oneLine, { first_name: cited(oneLine, 2, 'Testcase') }), T1, oneLine);
    assert.deepEqual(accepted(wrong, 't1.first_name'), []);
    const right = checkFacts(answerOn(oneLine, { last_name: cited(oneLine, 2, 'Testcase', 0.95) }), T1, oneLine);
    assert.deepEqual(accepted(right, 't1.last_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Testcase', 1]]);
  });
});

// advisor (11-23): an email moves onto the main return only as the same whole email beside its own label
describe('an email read off a copy (#1212, advisor 11-23)', () => {
  it('the main return printing the same whole email beside its label: the main return’s print', () => {
    const document = words(mainReturn({ email: 'a.b@example.com' }), summary({ email: 'a.b@example.com' }));
    const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@example.com', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.email').map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['a.b@example.com', 1, 0.9]]);
  });

  it('a cut-off email is held, even where the main return prints the same piece beside its label', () => {
    const document = words(mainReturn({ email: 'a.b@exam' }), summary({ email: 'a.b@exam' }));
    const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@exam') }), T1, document);
    assert.deepEqual(accepted(checked, 't1.email'), []);
    assert.equal(checked.singles['t1.email'], 'held');
  });
});


// #1212 review r3 P1-1: every page other than the main return repeats a line as its copy, not only
// the Summary and the e-file copy: a two-year page's other column is that year's, held and named
describe('a line read off any page other than the main return (#1212, review r3 P1-1)', () => {
  const main = page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56'], RETURN_FOOT);
  // this year (the footers' 2024) first, last year after it
  const twoYears = (title: string) => page(2, [title, 'Item and code 2024 2023', 'Total income 15000 63,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']);
  const cite = (document: DocumentWords, pageNumber: number, amount: string) => ({
    line_code: '15000',
    code_word_ids: idsOf(document, pageNumber, '15000'),
    amount_raw_text: amount,
    amount_word_ids: idsOf(document, pageNumber, amount),
    confidence: 1,
  });
  const ofLine = (checked: ReturnType<typeof checkFacts>) =>
    checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName.slice('t1.line_15000_total_income'.length), fact.extractedValue, fact.holdReason, fact.column ?? null]);
  const LAST_YEAR = { kind: 'printed', year: 2023 };
  const PAGES = [
    { title: 'Two-year comparison', mark: '.on_other_page', kind: 'other' },
    { title: 'Comparatif', mark: '.on_other_page', kind: 'other' },
    { title: 'Federal worksheet', mark: '.on_worksheet', kind: 'worksheet' },
  ] as const;

  for (const { title, mark, kind } of PAGES) {
    it(`"${title}": last year’s amount cited with the main return’s is that year’s copy, held; the line is this year’s alone`, () => {
      const document = words(main, twoYears(title));
      const checked = checkFacts(answerOn(document, {}, [cite(document, 1, '63,234.56'), cite(document, 2, '58,000.00')]), T1, document);
      assert.deepEqual(ofLine(checked), [
        ['', '63234.56', null, null],
        [mark, '58000.00', otherYearHold(kind, 2023), LAST_YEAR],
      ]);
    });

    it(`"${title}": last year’s amount cited alone is never the line: that year’s copy, held`, () => {
      const document = words(main, twoYears(title));
      const checked = checkFacts(answerOn(document, {}, [cite(document, 2, '58,000.00')]), T1, document);
      assert.deepEqual(ofLine(checked), [[mark, '58000.00', otherYearHold(kind, 2023), LAST_YEAR]]);
      assert.equal(checked.facts.filter((fact) => fact.fieldName === 't1.line_15000_total_income').length, 0);
    });
  }

  it('a schedule printing another amount for the line: the schedule’s copy, held; the main return’s line stays', () => {
    const schedule = page(2, ['Schedule 1 Federal Tax', 'Total income 15000 64,234.56'], '5000-S1 E (24) Page 1 of 4');
    const document = words(main, schedule);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 1, '63,234.56'), cite(document, 2, '64,234.56')]), T1, document);
    assert.deepEqual(ofLine(checked), [
      ['', '63234.56', null, null],
      ['.on_5000_s1', '64234.56', copyDiffersHold('schedule'), null],
    ]);
    // cited alone, the schedule's amount is still never the line
    const alone = checkFacts(answerOn(document, {}, [cite(document, 2, '64,234.56')]), T1, document);
    assert.deepEqual(ofLine(alone), [['.on_5000_s1', '64234.56', copyDiffersHold('schedule'), null]]);
  });

  it('the same amount cited on the main return and a worksheet, in either order: the line and the worksheet’s copy, never dropped (review r3 mutant M10c)', () => {
    const worksheet = page(2, ['Federal worksheet', 'Total income 15000 63,234.56']);
    const document = words(main, worksheet);
    for (const cites of [[cite(document, 1, '63,234.56'), cite(document, 2, '63,234.56')], [cite(document, 2, '63,234.56'), cite(document, 1, '63,234.56')]]) {
      const checked = checkFacts(answerOn(document, {}, cites), T1, document);
      assert.deepEqual(
        checked.facts
          .filter((fact) => fact.fieldName.startsWith('t1.line_15000'))
          .map((fact) => [fact.fieldName, fact.pageNumber, fact.holdReason])
          .sort((left, right) => Number(left[1]) - Number(right[1])),
        [
          ['t1.line_15000_total_income', 1, null],
          ['t1.line_15000_total_income.on_worksheet', 2, null],
        ],
      );
    }
  });

  // review r4 P2-1: columns with no year ("This year  Last year"); the main return prints the line with no amount
  const unnamedColumns = (title: string) =>
    page(2, [
      title,
      [[0.02, 'Item'], [0.08, 'and'], [0.14, 'code'], [0.5, 'This'], [0.56, 'year'], [0.7, 'Last'], [0.76, 'year']],
      [[0.02, 'RRSP'], [0.08, 'deduction'], [0.3, '20800'], [0.7, '4,000.00']],
    ]);
  const blankBox = page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56', 'RRSP deduction 20800'], RETURN_FOOT);
  const line20800 = (checked: ReturnType<typeof checkFacts>) =>
    checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_20800')).map((fact) => [fact.fieldName.replace(/^t1\.[^.]*/, ''), fact.extractedValue, fact.holdReason]);
  const cite20800 = (document: DocumentWords, pageNumber: number, amount: string) => ({
    line_code: '20800',
    code_word_ids: idsOf(document, pageNumber, '20800'),
    amount_raw_text: amount,
    amount_word_ids: idsOf(document, pageNumber, amount),
    confidence: 1,
  });

  for (const [title, mark, kind] of [['Two-year comparison', '.on_other_page', 'other'], ['Federal worksheet', '.on_worksheet', 'worksheet']] as const) {
    it(`"${title}" with unnamed columns: a line the main return prints with no amount is never filled from it, held as its copy (review r4 P2-1)`, () => {
      const document = words(blankBox, unnamedColumns(title));
      assert.deepEqual(line20800(checkFacts(answerOn(document, {}, [cite20800(document, 2, '4,000.00')]), T1, document)), [[mark, '4000.00', lineCopyOnlyHold(kind)]]);
      // nor a line the main return doesn't print at all
      // const absent = words(main, unnamedColumns(title));
      // assert.deepEqual(line20800(checkFacts(answerOn(absent, {}, [cite20800(absent, 2, '4,000.00')]), T1, absent)), [[mark, '4000.00', lineCopyOnlyHold(kind)]]);
      // a line the main return pages read never print (a page 2 whose footer OCR lost reads as "another page") is its own, as before
      const absent = words(main, unnamedColumns(title));
      assert.deepEqual(line20800(checkFacts(answerOn(absent, {}, [cite20800(absent, 2, '4,000.00')]), T1, absent)), [['', '4000.00', null]]);
    });
  }

  it('a schedule’s own line the main return doesn’t print stays its own, unheld; with no main return read, any page’s too (review r4 P2-1)', () => {
    const t2125 = page(2, ['Statement of Business or Professional Activities', 'Gross business income 8299 50,000.00'], 'T2125 E (24) Page 1 of 6');
    const document = words(blankBox, t2125);
    const line = { line_code: '8299', code_word_ids: idsOf(document, 2, '8299'), amount_raw_text: '50,000.00', amount_word_ids: idsOf(document, 2, '50,000.00'), confidence: 0.9 };
    assert.deepEqual(
      checkFacts(answerOn(document, {}, [line]), T1, document).facts.filter((fact) => fact.fieldName.startsWith('t1.line_8299')).map((fact) => [fact.fieldName.includes('.on_'), fact.extractedValue, fact.holdReason]),
      [[false, '50000.00', null]],
    );
    const noReturn = words(page(1, ['Notes for the advisor']), unnamedColumns('Two-year comparison'));
    assert.deepEqual(line20800(checkFacts(answerOn(noReturn, { tax_year: NONE }, [cite20800(noReturn, 2, '4,000.00')]), T1, noReturn)), [['', '4000.00', null]]);
    // a Summary's line with no main return read is still held, as before
    const summaryOnly = words(page(1, ['Notes for the advisor']), summary());
    assert.deepEqual(
      checkFacts(answerOn(summaryOnly, { tax_year: NONE }, [cite(summaryOnly, 2, '63,234.56')]), T1, summaryOnly)
        .facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'))
        .map((fact) => [fact.extractedValue, fact.holdReason]),
      [['63234.56', lineCopyOnlyHold('summary')]],
    );
  });

  // review r5 P2-2: a line number the main return quotes in its own text is no print of that line
  it('a main return quoting "line 20800" in its text, its page 3 footer lost: page 3’s own 20800 stays the line, unheld (review r5 P2-2)', () => {
    const footerLost = page(3, ['Step 3 – Net income', 'RRSP deduction 20800 4,000.00']);
    for (const quote of ['If you claimed an RRSP deduction on line 20800 see the guide', 'Montant de la ligne 20800 de votre déclaration', 'Enter the deduction from line 20800', 'Deduction 20800 is explained in the guide']) {
      const document = words(page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56', quote], RETURN_FOOT), footerLost);
      assert.deepEqual(line20800(checkFacts(answerOn(document, {}, [cite20800(document, 3, '4,000.00')]), T1, document)), [['', '4000.00', null]], quote);
    }
    // printed as its row with an empty box, it is still the main return's line: held
    const document = words(blankBox, footerLost);
    assert.deepEqual(line20800(checkFacts(answerOn(document, {}, [cite20800(document, 3, '4,000.00')]), T1, document)), [['.on_other_page', '4000.00', lineCopyOnlyHold('other')]]);
    // review r5 delta P2-4: so is a row whose empty box carries an operator, an arrow or a bullet
    for (const row of ['RRSP deduction 20800 + 2', 'RRSP deduction 20800 = 5', 'RRSP deduction 20800 •', 'RRSP deduction 20800 ►', 'Déduction REER 20800 ▶']) {
      const marked = words(page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56', row], RETURN_FOOT), footerLost);
      assert.deepEqual(line20800(checkFacts(answerOn(marked, {}, [cite20800(marked, 3, '4,000.00')]), T1, marked)), [['.on_other_page', '4000.00', lineCopyOnlyHold('other')]], row);
    }
  });

  it('a worksheet printing the main return’s amount: the main return’s print is the line, the worksheet’s its copy', () => {
    const worksheet = page(2, ['Federal worksheet', 'Total income 15000 63,234.56']);
    const document = words(main, worksheet);
    const checked = checkFacts(answerOn(document, {}, [cite(document, 2, '63,234.56')]), T1, document);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName, fact.pageNumber, fact.holdReason]),
      [
        ['t1.line_15000_total_income', 1, null],
        ['t1.line_15000_total_income.on_worksheet', 2, null],
      ],
    );
  });
});

// #1212 review r3 P2-1: a value moves onto the main return only as the whole print there, never its first part
describe('a copy that matches only the start of the main return’s print (#1212, review r3 P2-1)', () => {
  it('"Avery" off the Summary, the main return printing "Avery Jo" beside its label: held', () => {
    const document = words(mainReturn({ first: 'Avery Jo' }), summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name'), []);
    assert.equal(checked.singles['t1.first_name'], 'held');
  });

  it('"Avery" off the Summary, the main return printing "Avery Jo" under its label: held', () => {
    const under = page(1, [...MAIN_TOP, 'First name', 'Avery Jo', 'Email address'], RETURN_FOOT);
    const document = words(under, summary());
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name'), []);
    assert.equal(checked.singles['t1.first_name'], 'held');
  });

  it('an email OCR split at its end on the main return ("a.b@example.co m"): the Summary’s "a.b@example.co" is held', () => {
    const document = words(mainReturn({ email: 'a.b@example.co m' }), summary({ email: 'a.b@example.co' }));
    const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@example.co', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.email'), []);
    assert.equal(checked.singles['t1.email'], 'held');
  });

  it('the whole print, with the next label after it, still moves onto the main return', () => {
    const oneLine = words(page(1, [...MAIN_TOP, 'First name Avery Last name Testcase', 'Email address'], RETURN_FOOT), summary());
    const checked = checkFacts(answerOn(oneLine, { first_name: cited(oneLine, 2, 'Avery', 0.9) }), T1, oneLine);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Avery', 1]]);
  });
});

// #1212 review r6 (L2 re-score): OCR joins the name boxes and the SIN block beside them into one line
describe('a name whose next word on its OCR line is the next column’s (#1212, review r6)', () => {
  const LABELS = [[0.046, 'First'], [0.074, 'name'], [0.29, 'Last'], [0.318, 'name'], [0.561, 'Social'], [0.6, 'insurance'], [0.65, 'number'], [0.7, '(SIN)']] as const;
  const RIGHT = [[0.558, 'or'], [0.6, 'individual'], [0.65, 'tax'], [0.7, 'number']] as const;
  const identity = (values: ReadonlyArray<readonly [number, string]>) => page(1, [...MAIN_TOP, LABELS, values], RETURN_FOOT);
  const named = (main: PageWordsFile, last: string) => {
    const document = words(main, summary({ name: `Avery ${last}` }));
    return checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9), last_name: cited(document, 2, last, 0.9) }), T1, document);
  };
  const outcome = (checked: ReturnType<typeof checkFacts>, fieldName: string) =>
    single(checked, fieldName).map((fact) => [fact.extractedValue, fact.pageNumber, fact.boxX, Math.round(fact.boxWidth * 1000) / 1000, fact.holdReason]);

  it('the last name with the SIN block’s "or" after it on its line: moved onto the main return, unheld, like the first name', () => {
    const checked = named(identity([[0.047, 'Avery'], [0.292, 'Testcase'], ...RIGHT]), 'Testcase');
    assert.deepEqual(outcome(checked, 't1.first_name'), [['Avery', 1, 0.047, 0.05, null]]);
    assert.deepEqual(outcome(checked, 't1.last_name'), [['Testcase', 1, 0.292, 0.05, null]]);
  });

  it('a placeholder ID group in the next column right after the last name: only the name’s own word is taken', () => {
    const checked = named(identity([[0.047, 'Avery'], [0.292, 'Testcase'], [0.565, '###'], [0.6, '###'], [0.635, '###']]), 'Testcase');
    assert.deepEqual(outcome(checked, 't1.last_name'), [['Testcase', 1, 0.292, 0.05, null]]);
  });

  it('a word after the last name under its own label: the copy’s value is only part of it, held', () => {
    const checked = named(identity([[0.047, 'Avery'], [0.292, 'Testcase'], [0.35, 'Jr'], ...RIGHT]), 'Testcase');
    assert.deepEqual(accepted(checked, 't1.last_name'), []);
    assert.equal(checked.singles['t1.last_name'], 'held');
  });

  it('a value that runs past its label into the next column: held', () => {
    const checked = named(identity([[0.047, 'Avery'], [0.292, 'Testcase'], [0.57, 'Longname'], [0.7, 'or'], [0.75, 'tax']]), 'Testcase Longname');
    assert.deepEqual(accepted(checked, 't1.last_name'), []);
    assert.equal(checked.singles['t1.last_name'], 'held');
  });

  it('a word clear of the value and its label but short of the next column: held', () => {
    const checked = named(identity([[0.047, 'Avery'], [0.292, 'Testcase'], [0.45, 'Jr'], ...RIGHT]), 'Testcase');
    assert.deepEqual(accepted(checked, 't1.last_name'), []);
    assert.equal(checked.singles['t1.last_name'], 'held');
  });

  it('a word still under the value’s own label, at the next label’s edge: held', () => {
    const edge = page(1, [...MAIN_TOP, [[0.046, 'First'], [0.074, 'name'], [0.29, 'Last'], [0.318, 'name'], [0.38, 'Social']], [[0.047, 'Avery'], [0.25, 'Testcase'], [0.362, 'Jr']]], RETURN_FOOT);
    const checked = named(edge, 'Testcase');
    assert.deepEqual(accepted(checked, 't1.last_name'), []);
    assert.equal(checked.singles['t1.last_name'], 'held');
  });

  it('a next-column word only a hair after the value: held', () => {
    const tight = page(1, [...MAIN_TOP, [[0.046, 'First'], [0.074, 'name'], [0.29, 'Last'], [0.318, 'name'], [0.37, 'Social']], [[0.047, 'Avery'], [0.292, 'Testcase'], [0.375, 'or']]], RETURN_FOOT);
    const checked = named(tight, 'Testcase');
    assert.deepEqual(accepted(checked, 't1.last_name'), []);
    assert.equal(checked.singles['t1.last_name'], 'held');
  });
});

// #1212 review r3 P2-2: a couple's package holds two returns; whose name or email a value is can't be told
describe('a package with two returns (#1212, review r3 P2-2)', () => {
  // const filer = page(1, [...MAIN_TOP, 'First name Avery', 'Email address a.b@example.com'], RETURN_FOOT);
  // const spouse = page(2, [...MAIN_TOP, 'First name Jordan', 'Email address j.t@example.com'], RETURN_FOOT);
  // const spouseSummary = page(3, ['T1 Summary 2024', 'Name Jordan Testcase', 'Email j.t@example.com']);
  // review r4 P1-1: two returns are what the sort reads as two (#933): a couple's, each its first page,
  // its page 2 and a schedule, the spouse's Summary behind
  const filer = firstSheet(1, 'Avery', 'a.b@example.com');
  const spouse = firstSheet(4, 'Jordan', 'j.t@example.com');
  const spouseSummary = sheet(7, ['T1 Summary 2024'], ['Name Jordan Testcase', 'Email j.t@example.com']);
  const couple = () => words(filer, secondSheet(2), scheduleSheet(3), spouse, secondSheet(5), scheduleSheet(6), spouseSummary);
  const heldTwice = (checked: ReturnType<typeof checkFacts>) => {
    for (const fieldName of ['t1.first_name', 't1.email']) {
      assert.deepEqual(accepted(checked, fieldName), [], fieldName);
      assert.equal(checked.singles[fieldName], 'held', fieldName);
      assert.equal(single(checked, fieldName)[0].holdReason, TWO_RETURNS_HOLD, fieldName);
    }
  };

  it('the spouse’s name and email off the spouse’s Summary never land on the filer’s record: held', () => {
    // const document = words(filer, spouse, spouseSummary);
    // heldTwice(checkFacts(answerOn(document, { first_name: cited(document, 3, 'Jordan', 0.9), email: cited(document, 3, 'j.t@example.com', 0.9) }), T1, document));
    const document = couple();
    heldTwice(checkFacts(answerOn(document, { first_name: cited(document, 7, 'Jordan', 0.9), email: cited(document, 7, 'j.t@example.com', 0.9) }), T1, document));
  });

  it('cited on either return’s own page, which person it is still isn’t sure: held', () => {
    // const document = words(filer, spouse, spouseSummary);
    // heldTwice(checkFacts(answerOn(document, { first_name: cited(document, 2, 'Jordan', 0.9), email: cited(document, 2, 'j.t@example.com', 0.9) }), T1, document));
    const document = couple();
    heldTwice(checkFacts(answerOn(document, { first_name: cited(document, 4, 'Jordan', 0.9), email: cited(document, 4, 'j.t@example.com', 0.9) }), T1, document));
    heldTwice(checkFacts(answerOn(document, { first_name: cited(document, 1, 'Avery', 0.9), email: cited(document, 1, 'a.b@example.com', 0.9) }), T1, document));
  });

  it('one return: its own print is kept as before', () => {
    const document = words(filer, summary({ email: 'a.b@example.com' }));
    const checked = checkFacts(answerOn(document, { first_name: cited(document, 2, 'Avery', 0.9), email: cited(document, 2, 'a.b@example.com', 0.9) }), T1, document);
    assert.deepEqual(accepted(checked, 't1.first_name').map((fact) => [fact.extractedValue, fact.pageNumber]), [['Avery', 1]]);
    assert.deepEqual(accepted(checked, 't1.email').map((fact) => [fact.extractedValue, fact.pageNumber]), [['a.b@example.com', 1]]);
  });

  // review r4 P1-1: the CRA's page 2 repeats "Step 1 – Identification and other information (continued)"
  const keptOnPage1 = (document: DocumentWords, fields: Record<string, unknown>) => {
    const checked = checkFacts(answerOn(document, fields), T1, document);
    for (const fieldName of Object.keys(fields).map((key) => `t1.${key}`)) {
      assert.equal(checked.singles[fieldName], 'kept', fieldName);
      assert.deepEqual(single(checked, fieldName).map((fact) => [fact.pageNumber, fact.holdReason]), [[1, null]], fieldName);
    }
  };

  it('one return whose page 2 carries its first step on: one return, its name and email kept (review r4 P1-1)', () => {
    // const document = words(filer, secondWithHeading(2), secondSheet(3), scheduleSheet(4));
    // a third page printing "Page 2 of 2" is out of place: the sort reads another return there (#995)
    const document = words(filer, secondWithHeading(2), scheduleSheet(3));
    keptOnPage1(document, { first_name: cited(document, 1, 'Avery', 0.95), email: cited(document, 1, 'a.b@example.com', 0.95) });
  });

  // review r5 P2-1: another family's page in the package hid the second return from the sort's 'returns'
  it('a couple’s package with a notice of assessment behind it or before it: still held (review r5 P2-1)', () => {
    const behind = words(filer, secondSheet(2), scheduleSheet(3), spouse, secondSheet(5), scheduleSheet(6), spouseSummary, noticeSheet(8));
    heldTwice(checkFacts(answerOn(behind, { first_name: cited(behind, 4, 'Jordan', 0.9), email: cited(behind, 4, 'j.t@example.com', 0.9) }), T1, behind));
    const before = words(noticeSheet(1), firstSheet(2, 'Avery', 'a.b@example.com'), secondSheet(3), firstSheet(4, 'Jordan', 'j.t@example.com'), secondSheet(5));
    heldTwice(checkFacts(answerOn(before, { tax_year: cited(before, 2, '2024'), first_name: cited(before, 4, 'Jordan', 0.9), email: cited(before, 4, 'j.t@example.com', 0.9) }), T1, before));
  });

  it('one return with a notice of assessment behind it: kept, one return (review r5 P2-1)', () => {
    const document = words(filer, secondSheet(2), noticeSheet(3));
    keptOnPage1(document, { first_name: cited(document, 1, 'Avery', 0.95), email: cited(document, 1, 'a.b@example.com', 0.95) });
  });

  it('the reviewer’s probe: page 1 and a "(continued)" page 2 with no title, cited on page 1: kept', () => {
    const one = page(1, ['Income Tax and Benefit Return 2024', 'Step 1 – Identification and other information', 'First name Avery', 'Last name Testcase', 'Email address a.b@example.com'], RETURN_FOOT);
    const two = page(2, ['Protected B when completed', 'Step 1 – Identification and other information (continued)', 'Elections Canada', 'Foreign property'], '5000-R E (24) Page 2 of 8');
    const document = words(one, two);
    keptOnPage1(document, { first_name: cited(document, 1, 'Avery', 0.95), last_name: cited(document, 1, 'Testcase', 0.95), email: cited(document, 1, 'a.b@example.com', 0.95) });
  });
});

describe('schedules and supplementary pages keep working as today (#1212)', () => {
  const t2125 = page(40, ['Statement of Business or Professional Activities', 'Gross business income 8299 50,000.00', 'Your name Avery Testcase'], 'T2125 E (24) Page 1 of 6');
  const rrsp = page(18, ['RRSP Deduction Limit Statement', 'RRSP deduction limit for 2025 12,340', 'RRSP deduction limit for 2026 19,440']);

  it('a line read off a schedule or business statement is kept unheld, as before', () => {
    const document = words(mainReturn(), t2125);
    const line = { line_code: '8299', code_word_ids: idsOf(document, 40, '8299'), amount_raw_text: '50,000.00', amount_word_ids: idsOf(document, 40, '50,000.00'), confidence: 0.9 };
    const checked = checkFacts(answerOn(document, {}, [line]), T1, document);
    assert.deepEqual(
      checked.facts.filter((fact) => fact.fieldName.startsWith('t1.line_8299')).map((fact) => [fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [['50000.00', 40, null]],
    );
  });

  it('the RRSP statement and the T2125 read the same with a Summary and a main return beside them', () => {
    const alone = t1PageKindFacts(words(rrsp, t2125)).facts;
    const inPackage = t1PageKindFacts(words(mainReturn(), summary(), rrsp, t2125)).facts;
    assert.ok(alone.length > 0);
    assert.deepEqual(inPackage, alone);
  });

  it('a row held as "may name a line" stays held beside a Summary, never blank, re-pointed or dropped', () => {
    const reference = page(18, ['RRSP deduction limit statement', 'Earned income for 2025 Line 500']);
    const document = words(mainReturn(), summary(), reference);
    const held = t1PageKindFacts(document).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]);
    assert.deepEqual(held, [['t1.rrsp_limit.earned_income', '', 18, LINE_REFERENCE_HOLD]]);
    assert.deepEqual(t1PageKindFacts(words(reference)).facts.map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]), held);
    // the source-page pass sees only the reader's answer: page-kind rows join after it
    const checked = checkFacts(answerOn(document, { email: cited(document, 2, 'a.b@exam') }), T1, document);
    assert.deepEqual(checked.facts.filter((fact) => fact.fieldName.startsWith('t1.rrsp_limit')), []);
    assert.equal(checked.singles['t1.rrsp_limit.earned_income'], undefined);
  });
});

// #1212 review P1-1 (advisor, 11-23): the advisor approves the main return's line and its copy, by
// Approve all and then each row left; the profile still has one value for the line, year and person
describe('a copy never reaches the client’s values as the line (#1212, review P1-1)', () => {
  const SEAL_KEY = 's'.repeat(32);
  const MEMBER = { workspaceMemberId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', userWorkspaceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
  const PERSON_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const DOCUMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const NOW = new Date('2026-11-23T12:00:00.000Z');
  type Stored = PortfolioFact & { holdReason: string | null };
  // as the run stores them: every value PENDING, filed under its column's year, else the return's 2024
  const stored = (facts: readonly CheckedFact[]): Stored[] =>
    facts.map((fact, index) => ({
      id: `eeeeeeee-eeee-4eee-8eee-${String(index + 1).padStart(12, 'e')}`,
      fieldName: fact.fieldName,
      extractedValue: fact.extractedValue,
      editedValue: null,
      status: 'PENDING',
      rejectReason: null,
      reviewedById: null,
      reviewedAt: null,
      reviewRound: null,
      reviewSeal: null,
      ...valueYearFor(fact, 2024),
      pageNumber: fact.pageNumber,
      boxX: fact.boxX,
      boxY: fact.boxY,
      boxWidth: fact.boxWidth,
      boxHeight: fact.boxHeight,
      documentId: DOCUMENT_ID,
      documentName: 'Tax return',
      personId: PERSON_ID,
      holdReason: fact.holdReason,
    }));
  const approve = (facts: Stored[], ids: ReadonlySet<string>): Stored[] =>
    facts.map((fact) => (ids.has(fact.id) ? { ...fact, ...decideReview({ fact, action: { kind: 'approve' }, actorId: MEMBER.workspaceMemberId, now: NOW, sealKey: SEAL_KEY }) } : fact));
  const approveAll = (facts: Stored[]): Stored[] => approve(facts, new Set(approveAllOnLines(facts, isSinFact).map((fact) => fact.id)));
  // the client's values, figures and ranking once every value is approved
  const profile = async (facts: Stored[]) => {
    const figures = buildSection(FIGURE_FAMILIES.find((family) => family.family === 'T1') ?? assert.fail('no T1 figures'), facts, SEAL_KEY);
    const listed = await answerClientValues({ input: { personId: PERSON_ID }, context: MEMBER, dependencies: { listPersonFactsAsCaller: async () => ({ facts, complete: true }), sealKey: SEAL_KEY } });
    const asked = await answerClientValues({ input: { personId: PERSON_ID, field: '15000' }, context: MEMBER, dependencies: { listPersonFactsAsCaller: async () => ({ facts, complete: true }), sealKey: SEAL_KEY } });
    const ranked = await answerClientPortfolio({
      input: { field: '15000' },
      context: MEMBER,
      dependencies: { listFactsAsCaller: async () => ({ facts, complete: true }), namesAsCaller: async () => new Map([[PERSON_ID, 'Avery Testcase']]), sealKey: SEAL_KEY },
    });
    const nameOf = new Map(facts.map((fact) => [fact.id, fact.fieldName]));
    const values = (answer: typeof listed) => (answer.ok ? answer.values : assert.fail('refused'));
    return {
      figure: figures?.rows.find((row) => row.line === '15000')?.cells,
      // the line's own values for 2024; a copy is listed only under its own name ("… (on a summary)")
      line: values(listed).filter((value) => value.year === 2024 && nameOf.get(value.id) === 't1.line_15000_total_income').map((value) => value.value),
      copies: values(listed).filter((value) => nameOf.get(value.id)?.includes('.on_') === true).map((value) => value.title),
      asked: values(asked).map((value) => value.value),
      ranked: ranked.ok ? ranked.ranked.map((row) => [row.value, row.year]) : assert.fail('refused'),
    };
  };
  const ONE_LINE = { figure: [{ kind: 'shown', cents: 6_323_456, approved: true }], line: ['63234.56'], asked: ['63234.56'], ranked: [['63234.56', 2024]] };
  const main = page(1, [...MAIN_TOP, 'First name Avery', 'Total income 15000 63,234.56'], RETURN_FOOT);
  const line = (document: DocumentWords, pageNumber: number, amount: string) => ({
    line_code: '15000',
    code_word_ids: idsOf(document, pageNumber, '15000'),
    amount_raw_text: amount,
    amount_word_ids: idsOf(document, pageNumber, amount),
    confidence: 1,
  });

  it('R4: two amounts, both held: one row, and Approve all takes only the main return’s; approving the copy too adds no second value', async () => {
    const document = words(main, summary({ total: '64,234.56' }));
    const facts = stored(checkFacts(answerOn(document, {}, [line(document, 1, '63,234.56'), line(document, 2, '64,234.56')]), T1, document).facts);
    const lines = facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'));
    assert.deepEqual(lines.map((fact) => [fact.fieldName, fact.extractedValue, fact.holdReason === null]), [
      ['t1.line_15000_total_income', '63234.56', false],
      ['t1.line_15000_total_income.on_summary', '64234.56', false],
    ]);
    assert.equal(lineRows(lines).length, 1);
    assert.deepEqual(approveAllOnLines(lines, isSinFact).map((fact) => fact.extractedValue), ['63234.56']);
    // Approve all, then Approve all again for the copy left undecided
    const decided = approveAll(approveAll(facts));
    assert.ok(decided.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).every((fact) => fact.status === 'APPROVED'));
    const shown = await profile(decided);
    assert.deepEqual({ ...shown, copies: undefined }, { ...ONE_LINE, copies: undefined });
    assert.equal(shown.copies.length, 1);
    assert.match(shown.copies[0], /on a summary/);
  });

  it('the same amount on both: the copy is approved with the line, and the profile has one value', async () => {
    const document = words(main, summary());
    const facts = stored(checkFacts(answerOn(document, {}, [line(document, 2, '63,234.56'), line(document, 1, '63,234.56')]), T1, document).facts);
    const lines = facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'));
    assert.equal(lineRows(lines).length, 1);
    assert.deepEqual(approveAllOnLines(lines, isSinFact).length, 2);
    const shown = await profile(approveAll(facts));
    assert.deepEqual({ ...shown, copies: undefined }, { ...ONE_LINE, copies: undefined });
  });

  it('a prior year’s column on the Summary is its own year’s, never a second value for this year', async () => {
    const twoYears = page(2, ['T1 Summary', 'Item and code 2024 2023', 'Total income 15000 63,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']);
    const document = words(main, twoYears);
    const facts = stored(checkFacts(answerOn(document, {}, [line(document, 1, '63,234.56'), line(document, 2, '58,000.00')]), T1, document).facts);
    assert.deepEqual(
      facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.extractedValue, fact.valueYear]),
      [
        ['63234.56', 2024],
        ['58000.00', 2023],
      ],
    );
    const shown = await profile(approveAll(approveAll(facts)));
    assert.deepEqual({ ...shown, copies: undefined }, { ...ONE_LINE, copies: undefined });
  });

  it('one print read in two requests (the copy moved onto it in one, the main return’s own in the other) is stored once', async () => {
    const everyPage = words(main, summary());
    const copyRequest = words(summary());
    const mainRequest = words(main);
    const fromCopy = checkFacts(answerOn(copyRequest, { tax_year: NONE }, [line(copyRequest, 2, '63,234.56')]), T1, copyRequest, everyPage).facts;
    const fromMain = checkFacts(answerOn(mainRequest, {}, [line(mainRequest, 1, '63,234.56')]), T1, mainRequest, everyPage).facts;
    const both = oneFactPerPrint([...fromCopy, ...fromMain], 't1.line_');
    assert.deepEqual(
      both.filter((fact) => fact.fieldName.startsWith('t1.line_15000')).map((fact) => [fact.fieldName, fact.extractedValue, fact.pageNumber, fact.holdReason]),
      [
        ['t1.line_15000_total_income', '63234.56', 1, null],
        ['t1.line_15000_total_income.on_summary', '63234.56', 2, null],
      ],
    );
    const shown = await profile(approveAll(stored(both)));
    assert.deepEqual({ ...shown, copies: undefined }, { ...ONE_LINE, copies: undefined });
  });

  it('two prints of the same amount are never one fact: only the same name, value, page and box are', () => {
    const at = (boxY: number, holdReason: string | null = null, confidence: number | null = 0.9): CheckedFact => ({
      fieldName: 't1.line_15000_total_income',
      extractedValue: '63234.56',
      pageNumber: 1,
      boxX: 0.2,
      boxY,
      boxWidth: 0.05,
      boxHeight: 0.02,
      confidence,
      holdReason,
    });
    assert.equal(oneFactPerPrint([at(0.3), at(0.4)], 't1.line_').length, 2);
    assert.equal(oneFactPerPrint([at(0.3), { ...at(0.3), extractedValue: '63234.57' }], 't1.line_').length, 2);
    assert.equal(oneFactPerPrint([at(0.3), { ...at(0.3), fieldName: 't1.line_15000_total_income.on_summary' }], 't1.line_').length, 2);
    assert.equal(oneFactPerPrint([at(0.3), { ...at(0.3), column: { kind: 'printed', year: 2023 } }], 't1.line_').length, 2);
    // the same print twice: one fact, every hold kept, never more sure than either reading
    const [merged, ...rest] = oneFactPerPrint([at(0.3), at(0.3, 'Check it on the main return.', 0.6)], 't1.line_');
    assert.deepEqual(rest, []);
    assert.equal(merged.holdReason, 'Check it on the main return.');
    assert.equal(merged.confidence, 0.6);
    // a field that is no line is left alone
    const single = { ...at(0.3), fieldName: 't1.first_name' };
    assert.equal(oneFactPerPrint([single, { ...single }], 't1.line_').length, 2);
  });

  // review r3 P1-1: a two-year page, a worksheet or a schedule repeats the line as a copy, as the Summary does
  for (const [title, mark] of [['Two-year comparison', '.on_other_page'], ['Federal worksheet', '.on_worksheet']]) {
    it(`last year’s column on "${title}" is its own year’s copy: Approve all never takes it as this year’s line, the profile has one value`, async () => {
      const twoYears = page(2, [title, 'Item and code 2024 2023', 'Total income 15000 63,234.56 58,000.00', 'Net income 23600 60,000.00 55,000.00']);
      const document = words(main, twoYears);
      for (const cites of [[line(document, 1, '63,234.56'), line(document, 2, '58,000.00')], [line(document, 2, '58,000.00')]]) {
        const facts = stored(checkFacts(answerOn(document, {}, cites), T1, document).facts);
        const lines = facts.filter((fact) => fact.fieldName.startsWith('t1.line_15000'));
        const prior = lines.find((fact) => fact.extractedValue === '58000.00') ?? assert.fail('no prior year');
        assert.deepEqual([prior.fieldName, prior.valueYear, prior.valueYearBasis, prior.holdReason !== null], [`t1.line_15000_total_income${mark}`, 2023, 'OWN', true]);
        // Approve all takes held rows too (11-23): last year's copy is its own row, under its own name and year
        const taken = approveAllOnLines(lines, isSinFact);
        assert.ok(taken.filter((fact) => fact.valueYear === 2024).every((fact) => fact.fieldName === 't1.line_15000_total_income' && fact.extractedValue === '63234.56'));
        assert.ok(taken.filter((fact) => fact.extractedValue === '58000.00').every((fact) => fact.fieldName === prior.fieldName && fact.valueYear === 2023));
        assert.deepEqual(lines.filter((fact) => fact.fieldName === 't1.line_15000_total_income').map((fact) => fact.extractedValue), cites.length === 2 ? ['63234.56'] : []);
        if (cites.length === 2) {
          const shown = await profile(approveAll(approveAll(facts)));
          assert.deepEqual({ ...shown, copies: undefined }, { ...ONE_LINE, copies: undefined });
        }
      }
    });
  }

  it('a schedule’s other amount for the line: Approve all never takes it as the line', () => {
    const schedule = page(2, ['Schedule 1 Federal Tax', 'Total income 15000 64,234.56'], '5000-S1 E (24) Page 1 of 4');
    const document = words(main, schedule);
    const lines = stored(checkFacts(answerOn(document, {}, [line(document, 1, '63,234.56'), line(document, 2, '64,234.56')]), T1, document).facts).filter((fact) =>
      fact.fieldName.startsWith('t1.line_15000'),
    );
    assert.deepEqual(approveAllOnLines(lines, isSinFact).map((fact) => [fact.fieldName, fact.extractedValue]), [['t1.line_15000_total_income', '63234.56']]);
  });

  // review r3 P2-4: a copy's line moved onto the main return is one fact with the main return's own reading
  // of that line, year and person, even where the other request read its box a hair apart
  it('one line read in two requests, the moved copy’s box a hair from the main reading’s: stored once', () => {
    const everyPage = words(main, summary());
    const copyRequest = words(summary());
    const mainRequest = words(main);
    const fromCopy = checkFacts(answerOn(copyRequest, { tax_year: NONE }, [line(copyRequest, 2, '63,234.56')]), T1, copyRequest, everyPage).facts;
    const fromMain = checkFacts(answerOn(mainRequest, {}, [line(mainRequest, 1, '63,234.56')]), T1, mainRequest, everyPage).facts.map((fact) =>
      fact.fieldName === 't1.line_15000_total_income' ? { ...fact, boxX: fact.boxX + 0.001, confidence: 0.7 } : fact,
    );
    const both = oneFactPerPrint([...fromCopy, ...fromMain], 't1.line_');
    const onLine = both.filter((fact) => fact.fieldName === 't1.line_15000_total_income');
    assert.deepEqual(onLine.map((fact) => [fact.extractedValue, fact.pageNumber, fact.confidence]), [['63234.56', 1, 0.7]]);
  });
});
