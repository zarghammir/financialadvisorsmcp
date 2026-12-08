import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { checkFactOwner } from '../../fact-owner/fact-owner.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { fakeSpendClient } from '../../sin-gate/fake-spend-client.ts';
import { type Network } from '../../sin-gate/gate.ts';
import { createSpendLedger, SPEND } from '../../sin-gate/spend.ts';
import { callModel } from '../call-model.ts';
import { CENTS_MISSING_HOLD, type CheckedFact, checkFacts } from '../check-facts.ts';
import { EXTRACT_MODEL_VARIABLE, EXTRACT_PRICE_IN_VARIABLE, EXTRACT_PRICE_OUT_VARIABLE } from '../extract-config.ts';
import {
  type ClaimedDocument,
  EXTRACT_SENTENCES,
  extractDocument,
  type ExtractDocumentDependencies,
  type FactRow,
  MISMATCH_DROP_HOLD,
  NOT_FOUND_HOLD,
  UNREADABLE_DROP_HOLD,
} from '../extract-document.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { FS_HOLDS, FS_MONEY_KEYS, isNotesPage, isStatementPage, printsScaleNote, statementPages } from '../financial-statements.ts';
import { NO_SCHEMA_FAMILIES } from '../no-schema-family.ts';
import { readEngagementType, readWrittenDate } from '../read-values.ts';
import { answerSchema, type FamilySchema, SCHEMA_PACK } from '../schema-pack.ts';
import {
  balanceSheetLines,
  cell,
  cellWords,
  FS_BALANCE_SHEET,
  FS_COVER,
  FS_INCOME,
  FS_NAME,
  FS_NOTES,
  FS_NOTES_ON,
  FS_REPORT,
  type FsAnswer,
  fsAnswer,
  type FsLine,
  fsPage,
  incomeLines,
  NOT_PRINTED,
  phrase,
  replaceLine,
  row,
  sentWords,
  SYNTHETIC_FS_EXPECTED,
  SYNTHETIC_FS_PAGES,
  text,
  withPage,
  yearHeadings,
} from './synthetic-financial-statements.ts';
import { pageWordsBytes } from './synthetic-t1.ts';

process.env.MISTRAL_API_KEY = 'synthetic-test-key';
mock.method(SPEND, 'reserve', createSpendLedger({ makeClient: () => fakeSpendClient().client }).reserve);

const FS = SCHEMA_PACK.CORPORATE_FINANCIALS;
const MONEY = FS_MONEY_KEYS.map((key) => `financial_statements.${key}`);
const TOTALS = ['total_assets', 'total_liabilities', 'total_equity', 'total_liabilities_and_equity'].map((key) => `financial_statements.${key}`);

const check = (pages: readonly PageWordsFile[] = SYNTHETIC_FS_PAGES, change: (answer: FsAnswer, sent: ReturnType<typeof sentWords>) => Partial<FsAnswer> = () => ({})) => {
  const sent = sentWords(pages);
  const answer = fsAnswer(pages);
  return checkFacts({ ...answer, ...change(answer, sent) }, FS, sent);
};
const byName = (facts: readonly CheckedFact[]) => new Map(facts.map((fact) => [fact.fieldName.slice('financial_statements.'.length), fact]));
const heldNames = (facts: readonly CheckedFact[]) => facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.fieldName.slice('financial_statements.'.length));
const withBalanceSheet = (change: (lines: FsLine[]) => FsLine[]) => withPage(fsPage(3, change(balanceSheetLines())));
const withIncome = (change: (lines: FsLine[]) => FsLine[]) => withPage(fsPage(4, change(incomeLines())));

describe('financial statements: the pages sent (#986)', () => {
  it('sends the cover, the report and the statement pages, and never a notes page', () => {
    assert.deepEqual(statementPages(SYNTHETIC_FS_PAGES).map((page) => page.pageNumber), [1, 2, 3, 4]);
    assert.deepEqual(statementPages([...SYNTHETIC_FS_PAGES].reverse()).map((page) => page.pageNumber), [1, 2, 3, 4]);
  });

  it('reads a notes page by its own heading, even when it names a statement and prints a table of amounts', () => {
    assert.equal(isNotesPage(FS_NOTES), true);
    assert.equal(isStatementPage(FS_NOTES), false);
    assert.equal(isNotesPage(FS_NOTES_ON), true);
  });

  it('keeps a statement page whose footer points to the notes', () => {
    assert.equal(isNotesPage(FS_BALANCE_SHEET), false);
    assert.equal(isStatementPage(FS_BALANCE_SHEET), true);
    assert.equal(isStatementPage(FS_INCOME), true);
  });

  it('takes no contents page, report or cover for a statement: a title needs amounts under it', () => {
    const contents = fsPage(2, [text('Contents'), row('Balance Sheet', '', '3'), row('Statement of Income and Retained Earnings', '', '4'), row('Notes', '', '5')]);
    assert.equal(isStatementPage(contents), false);
    assert.equal(isStatementPage(FS_REPORT), false);
    assert.equal(isStatementPage(FS_COVER), false);
  });

  it('sends nothing when no statement page is found, and no notes page as the cover', () => {
    assert.deepEqual(statementPages([FS_COVER, FS_REPORT, FS_NOTES]), []);
    assert.deepEqual(statementPages([FS_NOTES, FS_BALANCE_SHEET]).map((page) => page.pageNumber), [3]);
  });

  it('finds a statement under other titles, English and French', () => {
    const amounts = [row('Encaisse', '1,200', '900'), row('Total', '5,400', '4,100')];
    for (const title of ['Statement of Financial Position', 'Statement of Operations', 'Statement of Loss and Deficit', 'Bilan', 'État des résultats', 'Consolidated Balance Sheet']) {
      assert.equal(isStatementPage(fsPage(2, [text(title), ...amounts])), true, title);
    }
    assert.equal(isNotesPage(fsPage(2, [text('Notes complémentaires'), ...amounts])), true);
    assert.equal(isStatementPage(fsPage(2, [text('Schedule of Expenses'), ...amounts])), false);
  });
});

describe('financial statements: a year end in words, and the kind of report', () => {
  it('reads a date whose month is a word, either order, English or French', () => {
    for (const raw of ['December 31, 2024', 'Dec. 31, 2024', '31 December 2024', '31 décembre 2024', 'DECEMBER 31 2024', '2024-12-31']) assert.equal(readWrittenDate(raw), '2024-12-31', raw);
    assert.equal(readWrittenDate('March 31, 2025'), '2025-03-31');
    assert.equal(readWrittenDate('1er mai 2024'), '2024-05-01');
    assert.equal(readWrittenDate('June 30th, 2023'), '2023-06-30');
  });

  it('never guesses a date all in digits, an unreal date, or two dates', () => {
    for (const raw of ['31/12/2024', '12/31/2024', '12-31-24', 'February 30, 2024', 'December 2024', 'December 31, 2024 and 2023', 'Ma 31, 2024', '']) assert.equal(readWrittenDate(raw), undefined, raw);
  });

  it('reads the kind of report from its printed title, and nothing from words of two kinds', () => {
    assert.equal(readEngagementType('Compilation Engagement Report'), 'compilation');
    assert.equal(readEngagementType('NOTICE TO READER'), 'compilation');
    assert.equal(readEngagementType('(Unaudited - see Notice to Reader)'), 'compilation');
    assert.equal(readEngagementType('Avis au lecteur'), 'compilation');
    assert.equal(readEngagementType('Independent Practitioner’s Review Engagement Report'), 'review');
    assert.equal(readEngagementType('Independent Auditor’s Report'), 'audit');
    assert.equal(readEngagementType('Rapport de l’auditeur indépendant'), 'audit');
    for (const raw of ['Financial Statements', 'Unaudited', 'Review Engagement Report and Independent Auditor’s Report', '']) assert.equal(readEngagementType(raw), undefined, raw);
  });
});

describe('financial statements: the schema', () => {
  it('is the company’s, asks for cited single fields only, and is no longer a family with no reader', () => {
    assert.equal(FS.subject, 'COMPANY');
    assert.equal(FS.lines, 'none');
    assert.equal(FS.singleFields.length, 18);
    assert.deepEqual(Object.keys((answerSchema(FS) as { properties: object }).properties), FS.singleFields.map((field) => field.key));
    assert.ok(FS.singleFields.every((field) => field.fieldName === `financial_statements.${field.key}`));
    assert.equal(NO_SCHEMA_FAMILIES.includes('CORPORATE_FINANCIALS'), false);
    assert.equal(FS.singleFields.some((field) => /(^|_)sin(_|$)|social/i.test(field.key)), false);
  });
});

describe('financial statements: every value checked against the page', () => {
  it('reads the business number when the cover prints one, as the company’s field takes it', () => {
    const cover = fsPage(1, [text(FS_NAME, 0.3), text('Business Number 123456789 RC0001', 0.3), text('Financial Statements', 0.35), text('December 31, 2024', 0.37)]);
    const facts = check(withPage(cover), (_, sent) => ({ business_number: phrase(sent, 1, 'Business Number', '123456789 RC0001') })).facts;
    const number = byName(facts).get('business_number');
    assert.equal(number?.extractedValue, '123456789RC0001');
    assert.equal(number?.holdReason, null);
  });

  it('keeps every field of the made-up statements clean, from the latest year’s column', () => {
    const checked = check();
    assert.deepEqual(
      checked.facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })),
      SYNTHETIC_FS_EXPECTED,
    );
    assert.deepEqual(heldNames(checked.facts), []);
    for (const fact of checked.facts.filter((one) => MONEY.includes(one.fieldName))) assert.deepEqual(fact.column, { kind: 'printed', year: 2024 }, fact.fieldName);
    const { 'financial_statements.business_number': number, ...others } = checked.singles;
    assert.equal(number, 'notPrinted');
    assert.ok(Object.values(others).every((outcome) => outcome === 'kept'));
  });

  it('holds whole dollars for their cents in a family without the flag: the flag alone lifts it', () => {
    const withoutFlag: FamilySchema = { ...FS };
    delete withoutFlag.moneyInWholeDollars;
    delete withoutFlag.rules;
    const sent = sentWords(SYNTHETIC_FS_PAGES);
    const facts = checkFacts(fsAnswer(), withoutFlag, sent).facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.equal(facts.length, 14);
    assert.ok(facts.every((fact) => fact.holdReason === CENTS_MISSING_HOLD));
    assert.ok(byName(check().facts).get('cash')?.holdReason === null);
  });

  it('reads a bracketed amount as negative, in one word or three', () => {
    assert.equal(byName(check().facts).get('dividends')?.extractedValue, '-15000.00');
    const apart = withIncome((lines) => replaceLine(lines, 'Dividends', row('Dividends', '( 15,000 )', '( 10,000 )')));
    const dividends = byName(check(apart).facts).get('dividends');
    assert.equal(dividends?.extractedValue, '-15000.00');
    assert.equal(dividends?.holdReason, null);
  });

  it('holds an amount cited without the bracket or minus printed beside it', () => {
    for (const printed of ['( 15,000 )', '( 15,000', '15,000 )', '- 15,000']) {
      const apart = withIncome((lines) => replaceLine(lines, 'Dividends', row('Dividends', printed, '10,000')));
      const facts = check(apart, (_, sent) => {
        const number = cellWords(sent, 4, 'Dividends').filter((word) => word.text === '15,000');
        return { dividends: { raw_text: '15,000', word_ids: number.map((word) => word.id), confidence: 0.9 } };
      }).facts;
      const dividends = byName(facts).get('dividends');
      assert.equal(dividends?.extractedValue, '15000.00', printed);
      assert.equal(dividends?.holdReason, FS_HOLDS.sign, printed);
      assert.deepEqual(heldNames(facts), ['dividends'], printed);
    }
  });

  it('takes a dash in the other year’s column for that year’s nil, not this amount’s sign', () => {
    const nil = withIncome((lines) => replaceLine(replaceLine(lines, '2024', yearHeadings('2023', '2024')), 'Dividends', row('Dividends', '-', '(15,000)')));
    const dividends = byName(check(nil, (_, sent) => ({ dividends: cell(sent, 4, 'Dividends', 1) })).facts).get('dividends');
    assert.equal(dividends?.extractedValue, '-15000.00');
    assert.equal(dividends?.holdReason, null);
  });

  it('holds a loss, deficit or deficiency printed with no bracket: never stored as a profit (CR-2 B1 on #993)', () => {
    const plain = (pages: readonly PageWordsFile[], pageNumber: number, key: keyof FsAnswer, printed: string) =>
      byName(
        check(pages, (_, sent) => {
          const words = sent.words.filter((word) => word.pageNumber === pageNumber && word.text === printed);
          return { [key]: { raw_text: printed, word_ids: words.map((word) => word.id), confidence: 0.9 } };
        }).facts,
      ).get(key);
    const netLoss = plain(withIncome((lines) => replaceLine(lines, 'Net income', row('Net loss', '12,000', '32,500'))), 4, 'net_income', '12,000');
    assert.deepEqual([netLoss?.extractedValue, netLoss?.holdReason], ['12000.00', FS_HOLDS.loss]);
    const beforeTax = plain(withIncome((lines) => replaceLine(lines, 'Income before', row('Loss before income taxes', '9,000', '37,000'))), 4, 'income_before_tax', '9,000');
    assert.equal(beforeTax?.holdReason, FS_HOLDS.loss);
    const deficit = plain(withBalanceSheet((lines) => replaceLine(lines, 'Retained earnings', row('Deficit', '7,500', '90,900'))), 3, 'retained_earnings', '7,500');
    assert.ok(deficit?.holdReason?.includes(FS_HOLDS.loss));
    for (const label of ['Net income (loss)', 'Perte nette', 'Shareholders’ deficiency', 'Net losses']) {
      const fact = plain(withIncome((lines) => replaceLine(lines, 'Net income', row(label, '12,000', '32,500'))), 4, 'net_income', '12,000');
      assert.equal(fact?.holdReason, FS_HOLDS.loss, label);
    }
  });

  it('reads a loss label wrapped onto the lines above its amount (CR-2 re-review on #993)', () => {
    const wrapped = (startsWith: string, labelLines: FsLine[]) => withIncome((lines) => lines.flatMap((line) => (line.map(([, word]) => word).join(' ').startsWith(startsWith) ? labelLines : [line])));
    const citeAt = (pages: readonly PageWordsFile[], pageNumber: number, key: keyof FsAnswer, printed: string) =>
      byName(
        check(pages, (_, sent) => {
          const words = sent.words.filter((word) => word.pageNumber === pageNumber && word.text === printed);
          return { [key]: { raw_text: printed, word_ids: words.map((word) => word.id), confidence: 0.9 } };
        }).facts,
      ).get(key);
    const beforeTax = citeAt(wrapped('Income before', [text('Loss before income'), row('taxes', '9,000', '37,000')]), 4, 'income_before_tax', '9,000');
    assert.equal(beforeTax?.holdReason, FS_HOLDS.loss);
    const netLoss = citeAt(wrapped('Net income', [text('Net loss for the'), row('year', '12,000', '32,500')]), 4, 'net_income', '12,000');
    assert.equal(netLoss?.holdReason, FS_HOLDS.loss);
    // the team’s ruling: a year in the wrapped label is no stop, and the amount alone on its row is held
    const dated = citeAt(wrapped('Net income', [text('Net loss for the year ended December 31, 2024'), row('', '12,000', '32,500')]), 4, 'net_income', '12,000');
    assert.equal(dated?.holdReason, FS_HOLDS.loss);
    // the label above stops at the nearest line that prints an amount: a loss row above holds nothing below it
    const lossAbove = wrapped('Income taxes', [row('Loss on disposal', '2,000', ''), row('Income taxes', '6,000', '4,500')]);
    assert.equal(citeAt(lossAbove, 4, 'income_taxes', '6,000')?.holdReason, null);
    const plainWrap = citeAt(wrapped('Income before', [text('Income before income'), row('taxes', '50,000', '37,000')]), 4, 'income_before_tax', '50,000');
    assert.equal(plainWrap?.holdReason, null);
    // the team’s ruling: a deficiency heading holds the rows under it
    const deficiency = withBalanceSheet((lines) => replaceLine(lines, 'Shareholders’ equity', text('Shareholders’ deficiency')));
    assert.ok(byName(check(deficiency).facts).get('share_capital')?.holdReason?.includes(FS_HOLDS.loss));
  });

  it('keeps a loss read with its bracket, and a line that names no loss', () => {
    const bracketed = withIncome((lines) => replaceLine(lines, 'Net income', row('Net loss', '(12,000)', '32,500')));
    const netLoss = byName(check(bracketed, (_, sent) => ({ net_income: cell(sent, 4, 'Net loss') })).facts).get('net_income');
    assert.deepEqual([netLoss?.extractedValue, netLoss?.holdReason], ['-12000.00', null]);
    const glossy = withIncome((lines) => replaceLine(lines, 'Net income', row('Net income for the year', '44,000', '32,500')));
    assert.equal(byName(check(glossy).facts).get('net_income')?.holdReason, null);
  });

  it('drops an amount the model changed, or cited where no word is: never the model’s own', () => {
    const changed = check(SYNTHETIC_FS_PAGES, (answer) => ({ cash: { ...answer.cash, raw_text: '42,800' }, revenue: { raw_text: '480,000', word_ids: ['w9999'], confidence: 0.9 } }));
    assert.equal(byName(changed.facts).has('cash'), false);
    assert.equal(byName(changed.facts).has('revenue'), false);
    assert.equal(changed.singles['financial_statements.cash'], 'evidenceMismatch');
    assert.equal(changed.singles['financial_statements.revenue'], 'unknownWord');
  });
});

describe('financial statements: the year column', () => {
  it('holds an amount cited from the earlier year’s column, and files it under that year', () => {
    const facts = check(SYNTHETIC_FS_PAGES, (_, sent) => ({ cash: cell(sent, 3, 'Cash', 1) })).facts;
    const cash = byName(facts).get('cash');
    assert.equal(cash?.extractedValue, '38100.00');
    assert.equal(cash?.holdReason, FS_HOLDS.earlierYear);
    assert.deepEqual(cash?.column, { kind: 'printed', year: 2023 });
    assert.deepEqual(heldNames(facts), ['cash']);
  });

  it('holds every amount when the model reads the whole earlier column', () => {
    const sent = sentWords(SYNTHETIC_FS_PAGES);
    const facts = checkFacts(fsAnswer(SYNTHETIC_FS_PAGES, 1), FS, sent).facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.equal(facts.length, 14);
    assert.ok(facts.every((fact) => fact.holdReason?.includes(FS_HOLDS.earlierYear)));
  });

  it('follows the headings, not the side: the latest year printed on the right is still the latest', () => {
    const swapped = withBalanceSheet((lines) => replaceLine(lines, '2024', yearHeadings('2023', '2024')));
    const left = byName(check(swapped).facts).get('cash');
    assert.equal(left?.holdReason, FS_HOLDS.earlierYear);
    const right = byName(check(swapped, (_, sent) => ({ cash: cell(sent, 3, 'Cash', 1) })).facts).get('cash');
    assert.equal(right?.holdReason, null);
    assert.deepEqual(right?.column, { kind: 'printed', year: 2024 });
  });

  it('holds an amount outside every year column, such as a note number’s column', () => {
    const between = withBalanceSheet((lines) => replaceLine(lines, 'Cash', [...text('Cash'), ...text('42,300', 0.6)]));
    const facts = check(between, (_, sent) => {
      const word = sent.words.filter((one) => one.pageNumber === 3 && one.text === '42,300');
      return { cash: { raw_text: '42,300', word_ids: word.map((one) => one.id), confidence: 0.9 } };
    }).facts;
    assert.equal(byName(facts).get('cash')?.holdReason, FS_HOLDS.betweenColumns);
    assert.deepEqual(byName(facts).get('cash')?.column, { kind: 'unplaced' });
  });

  it('holds every amount on a page with no row of year headings: a title’s date is no heading', () => {
    const bare = withBalanceSheet((lines) => lines.filter((line) => line.map(([, word]) => word).join(' ') !== '2024 2023'));
    const facts = check(bare).facts;
    const onPage = facts.filter((fact) => MONEY.includes(fact.fieldName) && fact.pageNumber === 3);
    assert.equal(onPage.length, 9);
    assert.ok(onPage.every((fact) => fact.holdReason?.includes(FS_HOLDS.noYearHeading)));
    assert.ok(facts.filter((fact) => fact.pageNumber === 4).every((fact) => fact.holdReason === null));
  });

  it('reads one column under a single year heading, and holds an amount far from it', () => {
    const single = withIncome(() => [text('Statement of Income', 0.3), yearHeadings('2024'), row('Revenue', '480,000'), row('Net income', '44,000'), [...text('Dividends'), ...text('15,000', 0.4)]]);
    const facts = check(single, (_, sent) => {
      const far = sent.words.filter((one) => one.pageNumber === 4 && one.text === '15,000');
      return { income_before_tax: NOT_PRINTED, income_taxes: NOT_PRINTED, dividends: { raw_text: '15,000', word_ids: far.map((one) => one.id), confidence: 0.9 } };
    }).facts;
    assert.equal(byName(facts).get('revenue')?.holdReason, null);
    assert.equal(byName(facts).get('dividends')?.holdReason, FS_HOLDS.betweenColumns);
  });

  it('holds the amounts when the latest heading is not the year of the year end read', () => {
    const later = withBalanceSheet((lines) => replaceLine(lines, '2024', yearHeadings('2025', '2024')));
    const facts = check(later).facts;
    const onPage = facts.filter((fact) => MONEY.includes(fact.fieldName) && fact.pageNumber === 3);
    assert.ok(onPage.every((fact) => fact.holdReason?.includes(FS_HOLDS.yearEndDiffers)));
    assert.equal(byName(facts).get('year_end')?.holdReason, null);
  });

  it('holds last year’s inner column under this year’s heading: two columns a year (CR-2 B4 on #993)', () => {
    const at = (x: number, word: string) => [x, word] as const;
    const twoAYear = withPage(
      fsPage(3, [
        text(FS_NAME, 0.3),
        text('Balance Sheet', 0.4),
        text('As at December 31, 2024', 0.36),
        [at(0.66, '2024'), at(0.906, '2023')],
        [...text('Cash'), at(0.53, '42,300'), at(0.76, '38,100')],
        [...text('Accounts receivable'), at(0.53, '61,200'), at(0.76, '55,400')],
        [...text('Total current assets'), at(0.648, '103,500'), at(0.894, '93,500')],
        [...text('Total assets'), at(0.648, '200,000'), at(0.894, '195,000')],
        [...text('Total liabilities'), at(0.648, '80,000'), at(0.894, '104,000')],
        [...text('Total shareholders’ equity'), at(0.648, '120,000'), at(0.894, '91,000')],
        [...text('Total liabilities and shareholders’ equity'), at(0.648, '200,000'), at(0.894, '195,000')],
      ]),
    );
    const facts = byName(
      check(twoAYear, (_, sent) => {
        const earlier = sent.words.filter((word) => word.pageNumber === 3 && word.text === '38,100');
        return { cash: { raw_text: '38,100', word_ids: earlier.map((word) => word.id), confidence: 0.9 } };
      }).facts,
    );
    assert.equal(facts.get('cash')?.holdReason, FS_HOLDS.columnUnproven);
    assert.deepEqual(facts.get('cash')?.column, { kind: 'unplaced' });
    // the outer column is the heading's own: its total stays clean
    assert.equal(facts.get('total_assets')?.holdReason, null);
    assert.deepEqual(facts.get('total_assets')?.column, { kind: 'printed', year: 2024 });
  });

  it('holds the earlier column under a lone year heading, columns close or apart (CR-2 Y2, Y3 on #993)', () => {
    const lone = withBalanceSheet((lines) => replaceLine(lines, '2024 2023', [[0.756, '2024']]));
    const sent = sentWords(lone);
    const earlier = checkFacts(fsAnswer(lone, 1), FS, sent).facts.filter((fact) => MONEY.includes(fact.fieldName) && fact.pageNumber === 3);
    assert.equal(earlier.length, 9);
    assert.ok(earlier.every((fact) => fact.holdReason !== null), 'every earlier-column amount held');
    assert.ok(byName(check(lone).facts).get('cash')?.holdReason === null);
    const tight = withPage(
      fsPage(3, [
        text(FS_NAME, 0.3),
        text('Balance Sheet', 0.4),
        text('As at December 31, 2024', 0.36),
        [[0.756, '2024']],
        [...text('Cash'), [0.744, '42,300'], [0.834, '38,100']],
        [...text('Total assets'), [0.738, '200,000'], [0.828, '195,000']],
      ]),
    );
    const facts = byName(
      check(tight, (_, words) => {
        const cited = words.words.filter((word) => word.pageNumber === 3 && word.text === '38,100');
        return { cash: { raw_text: '38,100', word_ids: cited.map((word) => word.id), confidence: 0.9 } };
      }).facts,
    );
    assert.equal(facts.get('cash')?.holdReason, FS_HOLDS.columnUnproven);
    assert.equal(facts.get('total_assets')?.holdReason?.includes(FS_HOLDS.columnUnproven), false);
  });

  it('never takes a year heading itself for an amount', () => {
    const facts = check(SYNTHETIC_FS_PAGES, (_, sent) => {
      const heading = sent.words.filter((one) => one.pageNumber === 3 && one.text === '2024' && one.line === 'p3-l4');
      return { cash: { raw_text: '2024', word_ids: heading.map((one) => one.id), confidence: 0.9 } };
    }).facts;
    assert.equal(byName(facts).get('cash')?.holdReason, FS_HOLDS.noYearHeading);
  });
});

describe('financial statements: amounts in thousands', () => {
  it('holds every amount and multiplies none when a sent page says thousands', () => {
    const noted = withBalanceSheet((lines) => [...lines.slice(0, 3), text('(in thousands of dollars)', 0.36), ...lines.slice(3)]);
    const facts = check(noted).facts;
    const money = facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.equal(money.length, 14);
    assert.ok(money.every((fact) => fact.holdReason?.includes(FS_HOLDS.thousands)));
    assert.equal(byName(facts).get('total_assets')?.extractedValue, '200000.00');
    assert.equal(byName(facts).get('legal_name')?.holdReason, null);
  });

  it('knows the note in its printed shapes, and none in a plain page or a number that ends in zeros', () => {
    const words = (printed: string) => printed.split(' ').map((one) => ({ text: one }));
    const shapes = ['(in thousands of Canadian dollars)', 'Expressed in thousands', '($000s)', '$000', '( 000 )', "(000's)", 'en milliers de dollars', 'in millions of dollars', 'thousands of dollars'];
    // CR-2 B3 on #993: the shapes it found missed
    shapes.push("(in $'000)", "$'000", '(thousands of dollars)', '(Thousands)', 'In $ thousands', '(in 000s)', 'Expressed in thousands of Canadian dollars', '(en milliers de dollars)', '(en k$)', '(000’s)', '$000s', '$ 000', 'M$');
    for (const printed of shapes) assert.equal(printsScaleNote(words(printed)), true, printed);
    // held side: a scale word in a name can't be told from a note
    assert.equal(printsScaleNote(words('Thousand Oaks Holdings Inc.')), true);
    // a year before the note, on its line, is no amount; the curly apostrophe is folded
    shapes.push('As at December 31, 2024 (Thousands)', 'December 31, 2024 thousands of dollars', 'Amounts in ’000', 'CAD 000');
    for (const printed of shapes.slice(-4)) assert.equal(printsScaleNote(words(printed)), true, printed);
    for (const printed of ['Total assets 200,000 195,000', '$ 1,000 $ 2,000', '(1,000)', '$1000', 'a line of credit of 1 million', 'up to $2 millions', '000']) {
      assert.equal(printsScaleNote(words(printed)), false, printed);
    }
  });

  it('holds every amount for a note on its own line under the date (CR-2 re-review on #993)', () => {
    for (const note of ['(Thousands of Canadian dollars)', '(Thousands)', 'Thousands of dollars', '(Millions)', 'Amounts in ’000', '(in thousands)', '(000 omitted)']) {
      const noted = withBalanceSheet((lines) => [...lines.slice(0, 3), text(note, 0.4), ...lines.slice(3)]);
      const money = check(noted).facts.filter((fact) => MONEY.includes(fact.fieldName));
      assert.equal(money.length, 14, note);
      assert.ok(money.every((fact) => fact.holdReason?.includes(FS_HOLDS.thousands)), note);
    }
  });

  it('holds every amount when only a notes page says thousands: every page read is looked at', async () => {
    const notes = fsPage(5, [text(FS_NAME, 0.3), text('Notes to the Financial Statements', 0.33), text('1. Amounts are presented in thousands of dollars.')]);
    const pages = withPage(notes);
    const sentOnly = check(pages).facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.ok(sentOnly.every((fact) => fact.holdReason === null), 'the sent pages alone say nothing');
    const everyPage = checkFacts(fsAnswer(pages), FS, sentWords(pages), documentWords(pages) as DocumentWords).facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.equal(everyPage.length, 14);
    assert.ok(everyPage.every((fact) => fact.holdReason === FS_HOLDS.thousands));
    const { facts, blocks } = await run(pages, fsAnswer(pages));
    const stored = facts.filter((fact) => MONEY.includes(fact.fieldName));
    assert.equal(stored.length, 14);
    assert.ok(stored.every((fact) => fact.holdReason === FS_HOLDS.thousands));
    assert.equal(blocks[0].includes('presented'), false);
  });
});

describe('financial statements: the balance check', () => {
  it('holds the totals when assets are not liabilities plus equity, and nothing else', () => {
    const off = withBalanceSheet((lines) => replaceLine(lines, 'Total assets', row('Total assets', '210,000', '195,000')));
    const facts = check(off).facts;
    assert.deepEqual(heldNames(facts).map((name) => `financial_statements.${name}`), TOTALS);
    assert.ok(facts.filter((fact) => TOTALS.includes(fact.fieldName)).every((fact) => fact.holdReason === FS_HOLDS.unbalanced));
  });

  it('checks against the printed total of liabilities and equity when total liabilities is not printed', () => {
    const facts = check(SYNTHETIC_FS_PAGES, () => ({ total_liabilities: NOT_PRINTED })).facts;
    // total equity takes part in no check then (CR-2 B2 on #993)
    assert.deepEqual(heldNames(facts), ['total_equity']);
    assert.equal(byName(facts).get('total_equity')?.holdReason, FS_HOLDS.balanceUnchecked);
    const off = withBalanceSheet((lines) => replaceLine(lines, 'Total liabilities and', row('Total liabilities and shareholders’ equity', '201,000', '195,000')));
    assert.deepEqual(heldNames(check(off, () => ({ total_liabilities: NOT_PRINTED })).facts), ['total_assets', 'total_equity', 'total_liabilities_and_equity']);
  });

  it('holds the totals it could not check at all', () => {
    const facts = check(SYNTHETIC_FS_PAGES, () => ({ total_liabilities: NOT_PRINTED, total_liabilities_and_equity: NOT_PRINTED })).facts;
    assert.deepEqual(heldNames(facts), ['total_assets', 'total_equity']);
    assert.equal(byName(facts).get('total_assets')?.holdReason, FS_HOLDS.balanceUnchecked);
    const noAssets = check(SYNTHETIC_FS_PAGES, () => ({ total_assets: NOT_PRINTED })).facts;
    assert.deepEqual(heldNames(noAssets), ['total_liabilities', 'total_equity', 'total_liabilities_and_equity']);
  });

  it('holds a total no check looked at, whichever row it was cited at (CR-2 B2 on #993)', () => {
    const wrongEquity = check(SYNTHETIC_FS_PAGES, (_, sent) => ({ total_liabilities: NOT_PRINTED, total_equity: cell(sent, 3, 'Retained earnings') })).facts;
    assert.deepEqual([byName(wrongEquity).get('total_equity')?.extractedValue, byName(wrongEquity).get('total_equity')?.holdReason], ['119900.00', FS_HOLDS.balanceUnchecked]);
    assert.deepEqual(heldNames(wrongEquity), ['total_equity']);
    const wrongLiabilities = check(SYNTHETIC_FS_PAGES, (_, sent) => ({ total_liabilities_and_equity: NOT_PRINTED, total_equity: NOT_PRINTED, total_liabilities: cell(sent, 3, 'Total current liabilities') })).facts;
    assert.deepEqual(heldNames(wrongLiabilities), ['total_assets', 'total_liabilities']);
    assert.equal(byName(wrongLiabilities).get('total_liabilities')?.holdReason, FS_HOLDS.balanceUnchecked);
    const noEquity = check(SYNTHETIC_FS_PAGES, () => ({ total_equity: NOT_PRINTED })).facts;
    assert.deepEqual(heldNames(noEquity), ['total_liabilities']);
  });

  it('counts no check between two totals cited at one printed word (CR-2 B2, B3 on #993)', () => {
    const printedApart = withBalanceSheet((lines) => replaceLine(lines, 'Total liabilities and', row('Total liabilities and shareholders’ equity', '205,000', '195,000')));
    const facts = check(printedApart, (_, sent) => ({ total_liabilities: NOT_PRINTED, total_liabilities_and_equity: cell(sent, 3, 'Total assets') })).facts;
    assert.deepEqual(heldNames(facts), ['total_assets', 'total_equity', 'total_liabilities_and_equity']);
    for (const name of ['total_assets', 'total_liabilities_and_equity']) assert.ok(byName(facts).get(name)?.holdReason?.includes(FS_HOLDS.sameWords), name);
    // still held when the other totals would add up to the shared amount
    const allRead = check(SYNTHETIC_FS_PAGES, (_, sent) => ({ total_liabilities_and_equity: cell(sent, 3, 'Total assets') })).facts;
    assert.ok(byName(allRead).get('total_liabilities_and_equity')?.holdReason?.includes(FS_HOLDS.sameWords));
    assert.ok(byName(allRead).get('total_assets')?.holdReason?.includes(FS_HOLDS.sameWords));
  });
});

const ENVIRONMENT = { [EXTRACT_MODEL_VARIABLE]: 'mistral-small-latest', [EXTRACT_PRICE_IN_VARIABLE]: '0.1', [EXTRACT_PRICE_OUT_VARIABLE]: '0.3' };
const COMPANY_ID = 'company-synthetic-1';

// an in-memory document, as extract-document.test.ts's: the fake model answers `answer` once
const run = async (pages: readonly PageWordsFile[], answer: unknown, companyId: string | null = COMPANY_ID) => {
  const document = { status: 'PROCESSING', extractionRunId: null as string | null, failureReason: null as string | null };
  const facts: FactRow[] = [];
  const blocks: string[] = [];
  const lines: string[] = [];
  const summaries: string[] = [];
  const network: Network = async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }) });
  const holds = (runId: string) => document.status === 'PROCESSING' && document.extractionRunId === runId;
  const dependencies: ExtractDocumentDependencies = {
    claimDocument: async (_id, runId) => {
      if (document.extractionRunId !== null) return false;
      document.extractionRunId = runId;
      return true;
    },
    readClaimedDocument: async (_id, runId): Promise<ClaimedDocument | undefined> =>
      holds(runId)
        ? { documentFamily: 'CORPORATE_FINANCIALS', personId: 'person-synthetic-1', companyId, pageWords: pages.map((page) => ({ label: `page-${String(page.pageNumber).padStart(4, '0')}-words.json`, url: `/file/words-${page.pageNumber}` })) }
        : undefined,
    releaseClaim: async () => {
      document.extractionRunId = null;
    },
    readWordsFile: async (file) => pageWordsBytes(pages.find((page) => file.url === `/file/words-${page.pageNumber}`) as PageWordsFile),
    countFacts: async () => facts.length,
    createFacts: async (rows) => {
      facts.push(...rows);
    },
    finishDocument: async (_id, runId, fields) => {
      if (!holds(runId)) return false;
      Object.assign(document, fields);
      return true;
    },
    callModel: (request) => {
      blocks.push(request.documentBlock);
      return callModel(request, { network, logger: { info: (line) => lines.push(line) }, wait: async () => undefined });
    },
    storeReadingSummary: async (_id, _runId, summary) => {
      summaries.push(summary);
    },
    environment: ENVIRONMENT,
    logger: { info: (line) => lines.push(line) },
  };
  const outcome = await extractDocument('document-1', 'extract-runone', dependencies);
  return { outcome, document, facts, blocks, summary: summaries.length > 0 ? (JSON.parse(summaries[summaries.length - 1]) as Record<string, unknown>) : undefined };
};

describe('financial statements: one read, from the words to the company’s Pending facts', () => {
  it('stores every field on the company, under the year its column prints, and marks the document READY', async () => {
    const { outcome, document, facts, summary } = await run(SYNTHETIC_FS_PAGES, fsAnswer());

    assert.equal(outcome, 'ready');
    assert.equal(document.status, 'READY');
    assert.deepEqual(facts.map(({ fieldName, extractedValue, pageNumber }) => ({ fieldName, extractedValue, pageNumber })), SYNTHETIC_FS_EXPECTED);
    for (const fact of facts) {
      assert.equal(fact.subject, 'COMPANY', fact.fieldName);
      assert.equal(fact.companyId, COMPANY_ID);
      assert.equal(fact.personId, null);
      assert.equal(fact.status, 'PENDING');
      assert.equal(fact.holdReason, null, fact.fieldName);
      assert.equal(checkFactOwner(fact), undefined);
      assert.equal('column' in fact, false);
    }
    for (const fact of facts.filter((one) => MONEY.includes(one.fieldName))) assert.deepEqual([fact.valueYear, fact.valueYearBasis], [2024, 'OWN'], fact.fieldName);
    // the name and the report follow the year end once a person approves it
    assert.deepEqual([facts[0].valueYear, facts[0].valueYearBasis], [null, 'DOCUMENT']);
    assert.equal(summary?.pagesSent, 4);
    const { 'financial_statements.business_number': number, ...others } = summary?.singleFields as Record<string, string>;
    assert.equal(number, 'notPrinted');
    assert.ok(Object.values(others).every((ended) => ended === 'kept'));
  });

  it('sends one request, with no word of a notes page in it', async () => {
    const { blocks } = await run(SYNTHETIC_FS_PAGES, fsAnswer());
    assert.equal(blocks.length, 1);
    assert.match(blocks[0], /\[page 1\][\s\S]*\[page 2\][\s\S]*\[page 3\][\s\S]*\[page 4\]/);
    for (const word of ['[page 5]', '[page 6]', 'amortization', 'instalments', 'Notes to the']) assert.equal(blocks[0].includes(word), false, word);
  });

  it('reads a statement with no company linked yet: the facts wait with no owner', async () => {
    const { outcome, facts } = await run(SYNTHETIC_FS_PAGES, fsAnswer(), null);
    assert.equal(outcome, 'ready');
    assert.ok(facts.every((fact) => fact.companyId === null && fact.personId === null && fact.subject === 'COMPANY'));
  });

  it('gives every field one outcome: held with why, not printed, or kept', async () => {
    const answer = { ...fsAnswer(), total_assets: NOT_PRINTED, dividends: NOT_PRINTED, net_income: { raw_text: '44,500', word_ids: fsAnswer().net_income.word_ids, confidence: 0.9 }, engagement_type: fsAnswer().legal_name };
    const { facts, summary } = await run(SYNTHETIC_FS_PAGES, answer);
    const stored = new Map(facts.map((fact) => [fact.fieldName.slice('financial_statements.'.length), fact]));
    assert.deepEqual([stored.get('total_assets')?.extractedValue, stored.get('total_assets')?.holdReason], ['', NOT_FOUND_HOLD]);
    assert.deepEqual([stored.get('net_income')?.extractedValue, stored.get('net_income')?.holdReason], ['', MISMATCH_DROP_HOLD]);
    assert.deepEqual([stored.get('engagement_type')?.extractedValue, stored.get('engagement_type')?.holdReason], ['', UNREADABLE_DROP_HOLD]);
    assert.equal(stored.has('dividends'), false);
    const ended = summary?.singleFields as Record<string, string>;
    assert.equal(ended['financial_statements.total_assets'], 'held:notFound');
    assert.equal(ended['financial_statements.net_income'], 'held:evidenceMismatch');
    assert.equal(ended['financial_statements.engagement_type'], 'held:unreadableValue');
    assert.equal(ended['financial_statements.dividends'], 'notPrinted');
    assert.equal(Object.keys(ended).length, 18);
    // nothing in the summary but names, counts and outcomes
    assert.equal(JSON.stringify(summary).includes('Birchwood'), false);
  });

  it('fails a file with no statement page in plain words, with no call', async () => {
    const { outcome, document, facts, blocks } = await run([FS_COVER, FS_REPORT, FS_NOTES], fsAnswer());
    assert.equal(outcome, 'failed');
    assert.equal(document.failureReason, EXTRACT_SENTENCES.noPages);
    assert.equal(facts.length, 0);
    assert.equal(blocks.length, 0);
  });
});
