import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { T1_CSV } from '../t1-code-data.ts';
import { describe, it } from 'node:test';

import GIFI_FILE from '../codes/gifi.json' with { type: 'json' };
import T1_FILE from '../codes/t1-lines.json' with { type: 'json' };
import T2_FILE from '../codes/t2-lines.json' with { type: 'json' };
import WORDS_FILE from '../codes/t2-words.json' with { type: 'json' };
import { formWord } from '../form-words.ts';
import { GIFI_CODES, T1_CODES, t1LineSlug, T2_LINES, T2_WORDS, t2Line, T2_TAX_YEAR_END, T2_TAX_YEAR_START } from '../line-codes.ts';
import { csvRows, parseCsv, pythonSplit, pythonStrip } from '../python-text.ts';

// main's tests/pipeline/test_line_codes.py, ported, then what the port itself must keep

// a copy of main's apps/api/wealflow/pipeline/validate.py T1_STEP_2_OUTER_LINES and
// T1_STEP_2_LESS_LINES at 9fe74ef82fcd6c4b16a30df77bfa92344bf205d5; remove it when the T1 checks
// that name them are ported (ruling 94)
const T1_STEP_2_OUTER_LINES = [
  '10100', '10400', '11300', '11400', '11500', '11600', '11700', '11900', '12000', '12100', '12200', '12500', '12600',
  '12700', '12800', '12900', '12905', '12906', '13000', '13010', '13500', '13700', '13900', '14100', '14300', '14700',
];
const T1_STEP_2_LESS_LINES = ['12701'];

const MAIN = '9fe74ef82fcd6c4b16a30df77bfa92344bf205d5';
// #818 (PM, 13 Nov): old-list codes only the return's forms print, which the CRA's book doesn't
// have: each label names a real line the list also has
const NOT_LINES = [
  '10200',
  '25295',
  '43900',
];
const APP_T1_CODES = T1_CODES;
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const sorted = (values: Iterable<string>): string[] => [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
const isSubset = (small: Iterable<string>, large: ReadonlySet<string>): boolean => [...small].every((value) => large.has(value));

describe('the CRA code lists (main’s test_line_codes.py)', () => {
  it('keeps the compressed runtime copy byte-for-byte equal to its source', () => {
    assert.equal(T1_CSV, T1_FILE.csv);
  });
  it('has each list whole and shaped as its form prints it', () => {
    // floors under SOURCES.md's counts (524 T1 codes, 4,913 T2 lines, 769 GIFI items): a
    // truncated rebuild fails here, a grown one does not
    assert.ok(T1_CODES.size >= 500 && [...T1_CODES].every((code) => /^[1-9]\d{4}$/.test(code)));
    assert.ok(T2_LINES.size >= 4900);
    assert.ok([...T2_LINES].every((key) => /^(T2|\d{1,3}) \d{3}$/.test(key)));
    assert.ok(GIFI_CODES.size >= 750 && [...GIFI_CODES].every((code) => /^\d{4}$/.test(code)));
  });

  it('keeps a T2 line only an earlier edition in force prints', () => {
    // F1 (the owner, 11-07): the 2024 and 2025 returns print lines the 2026 one dropped
    assert.ok(isSubset([t2Line('T2', '275'), t2Line('T2', '315'), t2Line('T2', '799')], T2_LINES));
  });

  it('has one T1 row a code on a form in a year', () => {
    const [header, ...records] = parseCsv(T1_FILE.csv);
    const at = (name: string) => header.indexOf(name);
    const keys = records.map((record) => [record[at('code')], record[at('form')], record[at('year')]].join(' '));
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(sorted(new Set(records.map((record) => record[at('year')]))), ['2023', '2024', '2025']);
  });

  it('holds every line a check names', () => {
    const named = [...T1_STEP_2_OUTER_LINES, ...T1_STEP_2_LESS_LINES, '15000', '23400', '23500', '23600', '26000'];
    assert.deepEqual(
      named.filter((code) => !T1_CODES.has(code)),
      [],
    );
  });

  it('holds the lines printed around step 2', () => {
    const printed = ['10100', '11300', '11900', '12599', '12600', '12700', '12701', '12906', '14700'];
    assert.ok(isSubset([...printed, '10105', '10120', '10130', '11410', '11701', '11905', '12010'], T1_CODES));
  });

  it('has each T2 schedule’s printed words', () => {
    // floors under the build's counts (179 schedules, 37,998 schedule words)
    const schedules = new Set([...T2_LINES].map((key) => key.split(' ')[0]));
    assert.ok(isSubset(schedules, new Set(T2_WORDS.keys())) && T2_WORDS.size >= 175);
    assert.ok([...T2_WORDS.values()].reduce((total, words) => total + words.size, 0) >= 37_000);
    assert.ok([...T2_WORDS.values()].every((words) => [...words].every((word) => formWord(word) === word)));
    assert.ok(isSubset(['schedule', 'corporation', 'income'], T2_WORDS.get('T2') ?? new Set()));
  });

  it('reads a form’s word as lowercase letters, its edge punctuation off', () => {
    assert.deepEqual(
      ['Income,', '(see', "auditor's", 're-evaluate', 'Line:'].map(formWord),
      ['income', 'see', "auditor's", 're-evaluate', 'line'],
    );
    assert.deepEqual(['300', 'T2', '4a', '$', 'corporation’s', ''].map(formWord), Array(6).fill(undefined));
  });
});

describe('the port of the lists', () => {
  it('loads each list as main’s Python loader does at 9fe74ef82', () => {
    // scripts/compare-codes-with-main.ts prints these from main's own line_codes.py
    // #818: the app's T1_CODES is main's list less the codes the CRA's book shows are no line
    const mainT1 = new Set(csvRows(T1_FILE.csv).map((row) => row.code).filter((code) => code !== ''));
    assert.deepEqual(sorted([...mainT1].filter((code) => !APP_T1_CODES.has(code))), NOT_LINES);
    assert.ok(isSubset(APP_T1_CODES, mainT1));
    {
      // main's own list, as its loader gives it
      const T1_CODES = mainT1;
    assert.deepEqual([T1_CODES.size, T2_LINES.size, GIFI_CODES.size, T2_WORDS.size], [524, 4913, 769, 179]);
    assert.equal(sha256(sorted(T1_CODES).join('\n')), '90d819ad3d791753118e3bd211196c81d3ecb16b425b108e34daa0eff336bd0d');
    }
    assert.equal(sha256(sorted(T2_LINES).join('\n')), '26fd706f855239ba0e3ea90995866b93810823d13423fa9a8a4d575367b08c7f');
    assert.equal(sha256(sorted(GIFI_CODES).join('\n')), '45c004b7a957c345ec362acfc670ca4f61a6ec90086c98a8153848f32977de37');
    assert.equal(
      sha256(sorted(T2_WORDS.keys()).map((schedule) => `${schedule}:${sorted(T2_WORDS.get(schedule) ?? []).join(' ')}`).join('\n')),
      '50da2538739bb9c635ce1786dc690ae4376d030e2d316ee9d2081704551f5365',
    );
  });

  // CR-2 N2 on #659: each csv is main's file byte for byte (`git show 9fe74ef82:<source> | shasum -a 256`)
  it('carries each of main’s CSV files unchanged', () => {
    assert.deepEqual(
      [GIFI_FILE, T1_FILE, T2_FILE, WORDS_FILE].map((file) => [file.source, file.main, sha256(file.csv)]),
      [
        ['apps/api/wealflow/pipeline/extract/codes/gifi.csv', MAIN, '3d5121ea59eab05e15bbb85affd1b2bea9703c881c8b1ba5831cc02dfa9d67a3'],
        ['apps/api/wealflow/pipeline/extract/codes/t1_lines.csv', MAIN, 'd6b34a58605e6a52abafbbcb12d233563561ff6363a85d8b6c7a4fb182c95444'],
        ['apps/api/wealflow/pipeline/extract/codes/t2_lines.csv', MAIN, '081f5b019e4c98406613592e1b5d5d0d7bc418f33c88058b2632f7f5ba468337'],
        ['apps/api/wealflow/pipeline/extract/codes/t2_words.csv', MAIN, 'd48e1087012dadc47988800a8c386bdabe4589011b6449f3ce2e981445b223c4'],
      ],
    );
  });

  it('keeps the tax year’s two lines', () => {
    assert.deepEqual([T2_TAX_YEAR_START, T2_TAX_YEAR_END], [['T2', '060'], ['T2', '061']]);
    assert.ok(isSubset([t2Line(...T2_TAX_YEAR_START), t2Line(...T2_TAX_YEAR_END)], T2_LINES));
  });

  it('reads CSV as Python’s csv module does', () => {
    // each case's expected value is what csv.reader gives for it, a blank line dropped as DictReader drops it
    assert.deepEqual(parseCsv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
    assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
    assert.deepEqual(parseCsv('a\r\n"one\r\ntwo"\r\n'), [['a'], ['one\r\ntwo']]);
    assert.deepEqual(parseCsv('a,b\r\n\r\n1,\r\n'), [['a', 'b'], ['1', '']]);
    assert.deepEqual(parseCsv('a\r\nab"c\r\n"q"r\r\n'), [['a'], ['ab"c'], ['qr']]);
    assert.deepEqual(parseCsv('a,b\r\n1,2'), [['a', 'b'], ['1', '2']]);
  });

  it('strips and splits as Python does, not as JavaScript does', () => {
    // Python's whitespace has the \x1c-\x1f separators and NEL; JavaScript's has the BOM
    assert.equal(pythonStrip('\x1c\x85 code 　'), 'code');
    assert.equal(pythonStrip('﻿code'), '﻿code');
    assert.deepEqual(pythonSplit('  a\x1fb c  '), ['a', 'b', 'c']);
    assert.deepEqual(csvRows('code,label\r\n 12000 , Taxable \r\n'), [{ code: '12000', label: 'Taxable' }]);
  });
});

// #818 (PM, 13 Nov): a stored field's name never moves, except where it is wrong for most filers
describe('the T1 line names a field is stored under', () => {
  it('keeps every line’s name as it was', () => {
    assert.equal(t1LineSlug('11300'), 'old_age_security_pension');
    assert.equal(t1LineSlug('21900'), 'moving_expenses');
    assert.equal(t1LineSlug('26000'), 'taxable_income');
    assert.equal(t1LineSlug('45300'), 'canada_workers_benefit');
    // the Quebec Pension Plan, on every province's form, is no province's own line
    assert.equal(t1LineSlug('58240'), 'canada_pension_plan_or_quebec_pension_plan_contributions');
    // a line only one province's forms print keeps that province's name
    assert.equal(t1LineSlug('46500'), 'your_donation_to_the_ontario_opportunities_fund');
  });

  it('never names a line after one province when several provinces’ forms print it', () => {
    // every province's Form 428 prints these; the list's name came from Alberta's
    assert.deepEqual(
      [
        '61500',
        '61510',
        '61520',
        '61540',
      ].map(t1LineSlug),
      [
        'provincial_non_refundable_tax_credits',
        'provincial_tax_on_split_income',
        'provincial_dividend_tax_credit',
        'provincial_minimum_tax_carryover',
      ],
    );
  });

  it('drops a code only the return’s forms print that the CRA’s book doesn’t have', () => {
    for (const code of NOT_LINES) assert.equal(T1_CODES.has(code), false, code);
    const real = [
      '10120',
      '25395',
      '43850',
    ];
    for (const code of real) assert.equal(T1_CODES.has(code), true, code);
  });
});
