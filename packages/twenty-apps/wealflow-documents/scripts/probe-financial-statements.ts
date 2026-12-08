// #986 evidence probe: how every field of a made-up company's financial statements ends (kept,
// held and why, or not printed), on the statements as written and on six changed copies. The
// "model" answers by hand, so this shows the checks, never how well a real model picks a row.
// Made-up pages only; no document, no network. Run: node scripts/probe-financial-statements.ts
import { type PageWordsFile } from '../src/pipeline/read-document.ts';
import { checkFacts } from '../src/extract/check-facts.ts';
import { FS_HOLDS, statementPages } from '../src/extract/financial-statements.ts';
import { SCHEMA_PACK } from '../src/extract/schema-pack.ts';
import {
  balanceSheetLines,
  cellWords,
  type FsAnswer,
  fsAnswer,
  fsPage,
  incomeLines,
  NOT_PRINTED,
  replaceLine,
  row,
  sentWords,
  SYNTHETIC_FS_PAGES,
  text,
  withPage,
} from '../src/extract/__tests__/synthetic-financial-statements.ts';

const FS = SCHEMA_PACK.CORPORATE_FINANCIALS;
const WHY = new Map<string, string>(Object.entries(FS_HOLDS).map(([key, sentence]) => [sentence, key]));
const whyOf = (holdReason: string): string => [...WHY].filter(([sentence]) => holdReason.includes(sentence)).map(([, key]) => key).join('+') || 'other';

type Case = { name: string; pages: PageWordsFile[]; answer?: (answer: FsAnswer, pages: PageWordsFile[]) => Partial<FsAnswer> };
const balanceSheet = (change: (lines: ReturnType<typeof balanceSheetLines>) => ReturnType<typeof balanceSheetLines>) => withPage(fsPage(3, change(balanceSheetLines())));
const CASES: Case[] = [
  { name: 'as written', pages: SYNTHETIC_FS_PAGES },
  { name: 'says "in thousands"', pages: balanceSheet((lines) => [...lines.slice(0, 3), text('(in thousands of dollars)', 0.36), ...lines.slice(3)]) },
  { name: 'model reads the earlier year', pages: SYNTHETIC_FS_PAGES, answer: (_, pages) => fsAnswer(pages, 1) },
  { name: 'totals do not balance', pages: balanceSheet((lines) => replaceLine(lines, 'Total assets', row('Total assets', '210,000', '195,000'))) },
  { name: 'no year headings on the balance sheet', pages: balanceSheet((lines) => lines.filter((line) => line.map(([, word]) => word).join(' ') !== '2024 2023')) },
  {
    name: 'bracket left out of the citation',
    pages: withPage(fsPage(4, replaceLine(incomeLines(), 'Dividends', row('Dividends', '( 15,000 )', '( 10,000 )')))),
    answer: (_, pages) => {
      const number = cellWords(sentWords(pages), 4, 'Dividends').filter((word) => word.text === '15,000');
      return { dividends: { raw_text: '15,000', word_ids: number.map((word) => word.id), confidence: 0.9 } };
    },
  },
  { name: 'total liabilities not printed', pages: SYNTHETIC_FS_PAGES, answer: () => ({ total_liabilities: NOT_PRINTED }) },
];

const columns = CASES.map(({ name, pages, answer }) => {
  const sent = sentWords(pages);
  const given = fsAnswer(pages);
  const checked = checkFacts({ ...given, ...answer?.(given, pages) }, FS, sent);
  const ended = new Map(
    FS.singleFields.map((field) => {
      const fact = checked.facts.find((one) => one.fieldName === field.fieldName);
      const outcome = checked.singles[field.fieldName];
      if (fact === undefined) return [field.key, outcome === 'notPrinted' ? (field.alwaysPrinted ? 'held, empty: not found' : 'not printed') : `held, empty: ${outcome}`];
      return [field.key, fact.holdReason === null ? `kept ${fact.extractedValue}` : `HELD ${fact.extractedValue} (${whyOf(fact.holdReason)})`];
    }),
  );
  const facts = checked.facts.length;
  const clean = checked.facts.filter((fact) => fact.holdReason === null).length;
  return { name, ended, facts, clean, pagesSent: statementPages(pages).map((page) => page.pageNumber).join(' ') };
});

console.log(`| field | ${columns.map((column) => column.name).join(' | ')} |`);
console.log(`|---|${columns.map(() => '---').join('|')}|`);
for (const field of FS.singleFields) console.log(`| ${field.key} | ${columns.map((column) => column.ended.get(field.key)).join(' | ')} |`);
console.log(`| pages sent | ${columns.map((column) => column.pagesSent).join(' | ')} |`);
console.log(`| kept clean / read | ${columns.map((column) => `${column.clean} / ${column.facts}`).join(' | ')} |`);
