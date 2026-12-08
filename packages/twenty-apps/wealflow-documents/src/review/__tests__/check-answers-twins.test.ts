import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import * as esbuild from 'esbuild';

import { checkFacts } from '../../extract/check-facts.ts';
import { documentWords, type DocumentWords } from '../../extract/document-words.ts';
import { SCHEMA_PACK } from '../../extract/schema-pack.ts';
import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { CLIENT_PAGE_WORDS, clientPageTwins, tagWords } from '../check-answers-words.ts';
import { groupFacts, paneCounts, type PaneFact } from '../facts-pane-model.ts';
import { paneRows, readyOnLines } from '../line-rows.ts';
import { approveBody, approveReadyBody } from '../review-calls.ts';

// A notice reads Refund (and its incomes) twice: the named answer the client's page shows, and the
// printed row it came from. Every page and value here is made up by hand.

const NOA = SCHEMA_PACK.NOA;

const page = (lines: string[][]): PageWordsFile => ({
  pageNumber: 1,
  words: lines.flatMap((words, lineIndex) =>
    words.map((text, wordIndex) => ({
      text,
      line: `l${lineIndex + 1}`,
      boxX: 0.03 + wordIndex * 0.06,
      boxY: 0.05 + lineIndex * 0.04,
      boxWidth: 0.05,
      boxHeight: 0.03,
      confidence: null,
    })),
  ),
  text: '',
  blocks: [],
  flags: [],
});

const HEAD = [
  ['Notice', 'of', 'assessment'],
  ['Tax', 'year', '2024'],
];

// What the pane loads for a notice read by the rules: one stored value per checked fact.
const paneFactsOf = (lines: string[][]): PaneFact[] => {
  const words = documentWords([page([...HEAD, ...lines])]) as DocumentWords;
  return checkFacts({ ...NOA.ruleAnswer?.read(words) }, NOA, words).facts.map((checked) => ({
    id: checked.fieldName,
    fieldName: checked.fieldName,
    fieldLabel: checked.fieldLabel ?? null,
    extractedValue: checked.extractedValue,
    editedValue: null,
    status: 'PENDING',
    holdReason: checked.holdReason ?? null,
    reviewRound: null,
    pageNumber: 1,
    boxX: null,
    boxY: null,
    boxWidth: null,
    boxHeight: null,
    rejectReason: null,
    reviewedAt: null,
    reviewerName: null,
    readAt: null,
    valueYear: 2024,
    valueYearBasis: 'DOCUMENT',
  }));
};

const CODED = [
  ['15000', 'Total', 'income', '62,000.00'],
  ['48400', 'Refund', '1,204.11'],
];

const one = (id: string, fieldName: string, fieldLabel: string | null = null): PaneFact => ({
  id,
  fieldName,
  fieldLabel,
  extractedValue: '10.00',
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  pageNumber: 1,
  boxX: null,
  boxY: null,
  boxWidth: null,
  boxHeight: null,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  valueYear: 2024,
  valueYearBasis: 'DOCUMENT',
});

describe('Check answers tells a notice’s named answer from its printed row', () => {
  it('reads Refund and Total income twice, and tags only the named answer of each', () => {
    const { listed } = paneRows(paneFactsOf(CODED));
    const names = (fieldName: string) => listed.filter((fact) => fact.fieldName === fieldName).length;
    // the cause: two stored values each, both named the same
    assert.equal(names('noa.refund'), 1);
    assert.equal(names('noa.line_48400_refund'), 1);
    assert.equal(names('noa.line_15000_total_income'), 1);
    assert.deepEqual([...clientPageTwins(listed)].sort(), ['noa.refund', 'noa.total_income']);
  });

  it('tags the named answer when the notice prints its row with no line code', () => {
    const listed = paneRows(paneFactsOf([['Refund:', '1,204.11']])).listed;
    assert.ok(listed.some((fact) => fact.fieldName === 'noa.row_refund'));
    assert.ok(clientPageTwins(listed).has('noa.refund'));
    assert.ok(!clientPageTwins(listed).has('noa.row_refund'));
  });

  it('leaves a named answer with no same-named row as it was', () => {
    assert.deepEqual([...clientPageTwins([one('refund', 'noa.refund', 'Refund')])], []);
    assert.deepEqual([...clientPageTwins([one('refund', 'noa.refund', 'Refund'), one('row', 'noa.row_refund_from_this_assessment', 'Refund from this assessment')])], []);
  });

  it('never tags a value that is not on the client’s page, even when its name repeats', () => {
    assert.deepEqual([...clientPageTwins([one('name', 'noa.taxpayer_name', 'Name'), one('row', 'noa.row_name', 'Name')])], []);
  });

  it('never tags a figure because it shows in another year too', () => {
    assert.deepEqual([...clientPageTwins([one('this', 'noa.refund', 'Refund'), { ...one('last', 'noa.refund', 'Refund'), valueYear: 2023 }])], []);
  });

  it('never tags a T1 line: it is a printed row itself', () => {
    assert.deepEqual([...clientPageTwins([one('line', 't1.line_48400_refund'), one('other', 't1.line_48400_refund.on_worksheet')])], []);
  });

  it('joins the tag after the line and before the page', () => {
    assert.equal(tagWords(['Line 48400', null, 'page 1']), 'Line 48400 · page 1');
    assert.equal(tagWords([null, CLIENT_PAGE_WORDS, 'page 1']), 'Goes on the client’s page · page 1');
    assert.equal(tagWords([null, null]), null);
  });

  it('keeps both values separate rows, counted, ordered and approved as before', () => {
    const facts = paneFactsOf(CODED);
    const { listed, foldedUnder } = paneRows(facts);
    const refund = listed.find((fact) => fact.fieldName === 'noa.refund') as PaneFact;
    const row = listed.find((fact) => fact.fieldName === 'noa.line_48400_refund') as PaneFact;
    assert.equal(foldedUnder.size, 0);
    assert.deepEqual(paneCounts(facts), { total: facts.length, decided: 0, ready: facts.length });
    assert.deepEqual(groupFacts(listed).order.map((fact) => fact.id), facts.map((fact) => fact.id));
    assert.deepEqual(approveBody(refund, facts), { action: 'approve', factId: 'noa.refund', copyIds: [] });
    assert.deepEqual(approveBody(row, facts), { action: 'approve', factId: 'noa.line_48400_refund', copyIds: [] });
    assert.deepEqual(approveReadyBody('doc', facts), { action: 'approveReady', documentId: 'doc', factIds: readyOnLines(facts).ready.map((fact) => fact.id) });
    assert.equal(readyOnLines(facts).ready.length, facts.length);
  });
});

describe('Check answers shows the tag everywhere a value is named', () => {
  const source = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');

  it('owner 11-22: says it only in the card’s spoken name; the grey tags on rows and cards are commented out', () => {
    assert.match(source, /const twins = useMemo\(\(\) => clientPageTwins\(listed\), \[listed\]\);/);
    assert.match(source, /const cardLabel = twins\.has\(fact\.id\) \? `\$\{name\}, \$\{CLIENT_PAGE_WORDS\.toLowerCase\(\)\}` : name;/);
    assert.match(source, /\/\/ const pageTag = \(fact: PaneFact\) => \(twins\.has\(fact\.id\) \? CLIENT_PAGE_WORDS : null\);/);
    assert.match(source, /\/\/ const where = tagWords\(\[tag, pageTag\(fact\), /);
    assert.match(source, /\{\/\* \{where !== '' && <span style=\{styles\.rowLine\}>\{where\}<\/span>\} \*\/\}/);
    // a long value never squeezes onto two lines beside the name
    assert.match(source, /cardValue: \{[^}]*flexShrink: 0, maxWidth: '60%' \}/);
  });
});

describe('the screen’s words bundle for the browser', () => {
  // as twenty-cli builds a front component (twenty-shared's common options: no platform, so the
  // browser's), so a node-only import such as node:crypto fails here and not on deploy
  it('builds with no node-only import', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-answers-words-'));
    try {
      const built = await esbuild.build({
        entryPoints: [new URL('../check-answers-words.ts', import.meta.url).pathname],
        bundle: true,
        splitting: false,
        format: 'esm',
        outfile: join(out, 'words.mjs'),
        logLevel: 'silent',
      });
      assert.deepEqual(built.errors, []);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
