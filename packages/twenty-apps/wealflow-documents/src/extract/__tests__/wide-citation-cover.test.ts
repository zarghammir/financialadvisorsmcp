import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkFacts, WIDE_CITATION_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';
import { coverTotals, type StoredBoxFact, wideCitationCover } from '../wide-citation-cover.ts';
import { SYNTHETIC_T1_ANSWER, SYNTHETIC_T1_PAGES } from './synthetic-t1.ts';

// made-up words, 0.1 of the page apart; each line 0.1 below the one before
const page = (lines: string[][], pageNumber = 1): DocumentWords =>
  documentWords([
    {
      pageNumber,
      words: lines.flatMap((words, row) =>
        words.map((text, at) => ({ text, line: `l${row}`, boxX: 0.05 + at * 0.1, boxY: 0.05 + row * 0.1, boxWidth: 0.08, boxHeight: 0.03, confidence: null })),
      ),
    },
  ]) as DocumentWords;

// a fact whose box is words [first, last] of a line, as the store keeps it
const fact = (fieldName: string, holdReason: string | null, row: number, first: number, last = first, extractedValue: string | null = 'made up'): StoredBoxFact => ({
  fieldName,
  extractedValue,
  holdReason,
  pageNumber: 1,
  boxX: 0.05 + first * 0.1,
  boxY: 0.05 + row * 0.1,
  boxWidth: (last - first) * 0.1 + 0.08,
  boxHeight: 0.03,
});

const WIDE = (fieldName: string, row: number, first: number, last = first) => fact(fieldName, WIDE_CITATION_HOLD, row, first, last);

describe('wide-citation cover (counts only)', () => {
  it('full: every other letter word on the line is a kept fact’s', () => {
    const words = page([['Avery', 'Lee', '7']]);
    const [row] = wideCitationCover([WIDE('lastName', 0, 1), fact('firstName', null, 0, 0)], words);
    assert.deepEqual(row, { fieldName: 'lastName', page: 1, cover: 'full', lineWords: 1, byKept: 1, byHeld: 0, uncovered: 0, uncoveredBeside: 0, coveringFields: ['firstName'], wideCover: 0 });
  });

  // CR-2 P2 on #1196: a kept box that can hold words it never cited is never `full`
  it('wide cover: a kept box over two lines, one holding the run, one past a label it never cited', () => {
    // each case trips one rule alone: its value has as many words as its box
    const address = { ...fact('address', null, 0, 0, 2, 'one two three four five six'), boxHeight: 0.13 };
    const twoLines = wideCitationCover([WIDE('lastName', 0, 1), address], page([['Avery', 'Lee', 'Smith'], ['Main', 'Street', 'Exampleton']]));
    const holdsRun = wideCitationCover([WIDE('lastName', 0, 1), fact('fullName', null, 0, 0, 2, 'one two three')], page([['Avery', 'Lee', 'Smith']]));
    const pastLabel = wideCitationCover([WIDE('lastName', 0, 3), fact('firstName', null, 0, 0, 2)], page([['Avery', 'Label', 'Lee', 'Smith']]));
    for (const [row] of [twoLines, holdsRun, pastLabel]) assert.deepEqual([row.cover, row.wideCover], ['wide_cover', 1], row.coveringFields.join());
    // control: the same kept field on its own words only is `full`
    const own = wideCitationCover([WIDE('lastName', 0, 1), fact('firstName', null, 0, 0, 0, 'Avery')], page([['Avery', 'Lee']]));
    assert.deepEqual([own[0].cover, own[0].wideCover], ['full', 0]);
    const twoWords = wideCitationCover([WIDE('lastName', 0, 2), fact('firstName', null, 0, 0, 1, 'Mary Ann')], page([['Mary', 'Ann', 'Lee']]));
    assert.equal(twoWords[0].cover, 'full');
  });

  it('a wide box beside a narrow one: partial stays partial, its wide box counted', () => {
    const words = page([['Name', 'Avery', 'Lee'], ['Main', 'Street']]);
    const [row] = wideCitationCover([WIDE('lastName', 0, 2), { ...fact('address', null, 0, 1, 1, 'one two'), boxHeight: 0.13 }], words);
    assert.deepEqual([row.cover, row.byKept, row.uncovered, row.wideCover], ['partial', 1, 1, 1]);
  });

  it('partial: one kept, one uncovered; the uncovered one is not beside the run', () => {
    const words = page([['Name', 'Avery', 'Lee']]);
    const [row] = wideCitationCover([WIDE('lastName', 0, 2), fact('firstName', null, 0, 1)], words);
    assert.deepEqual([row.cover, row.byKept, row.uncovered, row.uncoveredBeside], ['partial', 1, 1, 0]);
  });

  it('none: a label word beside the run, no fact holds it', () => {
    const words = page([['Name', 'Lee']]);
    const [row] = wideCitationCover([WIDE('lastName', 0, 1)], words);
    assert.deepEqual([row.cover, row.lineWords, row.uncovered, row.uncoveredBeside, row.coveringFields], ['none', 1, 1, 1, []]);
  });

  it('a held fact covering the word is never counted as kept', () => {
    const words = page([['Avery', 'Lee']]);
    const heldOther = fact('firstName', 'some other hold', 0, 0);
    const blankOther = fact('firstName', null, 0, 0, 0, '  ');
    for (const other of [heldOther, blankOther]) {
      const [row] = wideCitationCover([WIDE('lastName', 0, 1), other], words);
      assert.deepEqual([row.cover, row.byKept, row.byHeld, row.uncovered], ['none', 0, 1, 0]);
    }
  });

  it('nothing else on the line: digits and marks beside it are not letter words', () => {
    const words = page([['Lee', '12', '(24)']]);
    assert.equal(wideCitationCover([WIDE('lastName', 0, 0)], words)[0].cover, 'nothing_else_on_line');
  });

  it('words on another line, or another page, never count', () => {
    const words = page([['Lee'], ['Avery']]);
    const offLine = wideCitationCover([WIDE('lastName', 0, 0), fact('firstName', null, 1, 0)], words);
    assert.equal(offLine[0].cover, 'nothing_else_on_line');
    const onTwo = page([['Lee', 'Avery']]);
    const otherPage = { ...fact('firstName', null, 0, 1), pageNumber: 2 };
    assert.equal(wideCitationCover([WIDE('lastName', 0, 0), otherPage], onTwo)[0].cover, 'none');
  });

  it('run not found: a box with no word, or no box at all', () => {
    const words = page([['Lee']]);
    const nowhere = { ...WIDE('lastName', 0, 0), boxX: 0.9 };
    const unboxed = { ...WIDE('lastName', 0, 0), boxX: null };
    for (const one of [nowhere, unboxed]) assert.equal(wideCitationCover([one], words)[0].cover, 'run_not_found');
  });

  it('a fact without the hold gives no row; the hold joined to another still does', () => {
    const words = page([['Avery', 'Lee']]);
    assert.deepEqual(wideCitationCover([fact('lastName', 'some other hold', 0, 1), fact('firstName', null, 0, 0)], words), []);
    const joined = fact('lastName', `some other hold ${WIDE_CITATION_HOLD}`, 0, 1);
    assert.equal(wideCitationCover([joined, fact('firstName', null, 0, 0)], words)[0].cover, 'full');
  });

  it('totals count per cover, per field, and the fields that cover in full', () => {
    const words = page([['Avery', 'Lee'], ['Town', 'Exampleton']]);
    const rows = wideCitationCover([WIDE('lastName', 0, 1), fact('firstName', null, 0, 0), WIDE('city', 1, 1)], words);
    assert.deepEqual(coverTotals(rows), {
      rows: 2,
      byCover: { full: 1, none: 1 },
      byField: { lastName: { full: 1 }, city: { none: 1 } },
      fullBy: { lastName: { firstName: 1 } },
    });
  });

  it('control: no word of the page reaches a row', () => {
    const words = page([['Zyxwvu', 'Qponml', 'Kjihgf']]);
    const rows = wideCitationCover([WIDE('lastName', 0, 1), fact('firstName', null, 0, 0)], words);
    const printed = JSON.stringify([rows, coverTotals(rows)]);
    assert.equal(rows.length, 1);
    for (const word of ['Zyxwvu', 'Qponml', 'Kjihgf', 'made up']) assert.ok(!printed.includes(word), word);
  });
});

// the boxes checkFacts itself stores: line 2 of the made-up T1 reprinted as "AVERY LEE 2024"
describe('wide-citation cover on checkFacts’ own facts', () => {
  const reprinted = documentWords(
    SYNTHETIC_T1_PAGES.map((one, pageIndex) => ({
      ...one,
      words: one.words.map((word, at) => (pageIndex === 0 && at >= 6 && at <= 8 ? { ...word, text: ['AVERY', 'LEE', '2024'][at - 6] } : word)),
    })),
  ) as DocumentWords;
  const read = (answer: Record<string, unknown>) => checkFacts({ ...SYNTHETIC_T1_ANSWER, ...answer }, SCHEMA_PACK.T1, reprinted).facts;
  const wideFirst = { first_name: { raw_text: 'Avery', word_ids: ['w6', 'w7', 'w8'], confidence: 1 } };

  it('full when the other name is kept on its own word', () => {
    const facts = read({ ...wideFirst, last_name: { raw_text: 'Lee', word_ids: ['w7'], confidence: 1 } });
    const rows = wideCitationCover(facts, reprinted);
    assert.deepEqual(rows.map((row) => [row.fieldName, row.cover, row.lineWords, row.coveringFields]), [['t1.first_name', 'full', 1, ['t1.last_name']]]);
  });

  it('none when the other name is read elsewhere: the extra word sits beside the run', () => {
    const rows = wideCitationCover(read(wideFirst), reprinted);
    assert.deepEqual(rows.map((row) => [row.fieldName, row.cover, row.uncovered, row.uncoveredBeside]), [['t1.first_name', 'none', 1, 1]]);
  });
});

// CR-2 P3s on #1196: the script on made-up export folders, good and bad
describe('the probe script on export folders', () => {
  const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/probe-wide-citation-cover.ts');
  const MARK = 'Zqmarker';
  const pageFile = JSON.stringify({ pageNumber: 1, words: [MARK, 'Lee'].map((text, at) => ({ text, line: 'l0', boxX: 0.05 + at * 0.1, boxY: 0.05, boxWidth: 0.08, boxHeight: 0.03 })) });
  const stored = JSON.stringify([WIDE('lastName', 0, 1), fact('firstName', null, 0, 0, 0, MARK)]);
  const folder = (root: string, name: string, files: Record<string, string>) => {
    mkdirSync(join(root, name));
    for (const [file, body] of Object.entries(files)) writeFileSync(join(root, name, file), body);
  };
  const META = JSON.stringify({ pageWords: [{ url: `/elsewhere/w0.bin` }] });

  it('names a folder only in the export’s shape, counts an unparsed page file, and goes on past a bad folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'wide-cover-'));
    try {
      folder(root, 'T1-0123abcd', { 'meta.json': META, 'w0.bin': pageFile, 'stored.json': stored });
      folder(root, `${MARK}Folder`, { 'meta.json': META, 'w0.bin': pageFile, 'stored.json': stored });
      folder(root, 'T1-1111aaaa', { 'w0.bin': pageFile, 'stored.json': stored });
      folder(root, 'T1-2222bbbb', { 'meta.json': META, 'w0.bin': pageFile, 'stored.json': '{"not":"a list"}' });
      folder(root, 'T1-3333cccc', { 'meta.json': META, 'w0.bin': `{${MARK}`, 'stored.json': stored });
      const ran = spawnSync(process.execPath, ['--no-warnings', SCRIPT, root], { encoding: 'utf8' });
      assert.equal(ran.status, 0);
      const lines = ran.stdout.split('\n');
      assert.ok(lines.includes('T1-0123abcd held_wide=1'), ran.stdout);
      assert.ok(lines.includes('folder#5 held_wide=1'), ran.stdout);
      assert.ok(lines.includes('T1-1111aaaa failed while reading meta.json: Error'), ran.stdout);
      assert.ok(lines.includes('T1-2222bbbb failed while reading stored.json: TypeError'), ran.stdout);
      assert.ok(lines.includes('T1-3333cccc held_wide=1 words_unparsed=1'), ran.stdout);
      assert.ok(lines.some((line) => /^ {2}lastName p1 words_unparsed /.test(line)), ran.stdout);
      assert.ok(lines.includes('documents=5 failed=2 words_unreadable=0 words_unparsed=1 held_wide=3 source=folder'), ran.stdout);
      assert.ok(!`${ran.stdout}${ran.stderr}`.includes(MARK));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
