import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { holdsSin } from '../../sin-gate/holds-sin.ts';
import SUMS_FILE from '../codes/t1-sum-checks.json' with { type: 'json' };
import { type CheckedFact } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { T1_CODES } from '../line-codes.ts';
import { COMPARATIVE, PRIMARY, T1_SUPPORTING_MARK, t1LineOutcomes, t1ReturnVersion, t1RowFacts, t1RuleOutcomes } from '../t1-rows.ts';
import { checkT1Sum, checkT1Sums, type LineState, sumMismatchHold, sumVersionListed, T1_SUM_TOTALS, t1SumChecks, t1SumGroup } from '../t1-sum-check.ts';

// #866 (the team’s go, 14 Nov), check 2: a T1 total that is a plain sum of line codes is held when it
// doesn't add up from the lines it is built from. The groups are the team’s CRA verification
// brief, as data. No line code is written here: each comes from that data. Made-up amounts only.

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const versions = Object.entries(SUMS_FILE.versions).flatMap(([year, forms]) => forms.map((form) => ({ form, year: Number(year) })));
// every total on every return version it has a group for
const cases = versions.flatMap((version) =>
  [...T1_SUM_TOTALS.keys()].flatMap((code) => {
    const found = t1SumGroup(code, version);
    return found === undefined ? [] : [{ code, version, ...found }];
  }),
);
// each line of a group gets its own made-up amount, in cents: the first is the largest, so a group
// with a minus stays above zero
const centsAt = (at: number): number => (at === 0 ? 5_000_000 : 10_000 + 37 * at);
type Case = (typeof cases)[number];
const adds = (terms: readonly { sign: 1 | -1 }[], floor: boolean): number => {
  const sum = terms.reduce((so, term, at) => so + term.sign * centsAt(at), 0);
  return floor ? Math.max(0, sum) : sum;
};
// one total's check, on its lines as made up and then changed
const alone = (one: Case, change: (states: Map<string, LineState>) => void = () => {}) => {
  const all = new Map<string, LineState>(one.terms.map((term, at) => [term.code, { outcome: 'amount', cents: centsAt(at) }]));
  all.set(one.code, { outcome: 'amount', cents: adds(one.terms, one.floor) });
  change(all);
  return checkT1Sum(one.code, one.version, (code) => all.get(code) ?? { outcome: 'notInFile' });
};
const named = (one: Case) => `${one.code} ${one.version.form} ${one.version.year}`;

describe('the sum-check data (#866)', () => {
  it('carries the brief’s csv unchanged, and every code is a line of the list', () => {
    // the brief's file, shasum -a 256, in short parts
    const BRIEF = ['a75cb46e', '8a77da7f', 'c5d73db3', '199043b3', '90d1d2ff', '6279f3a6', '560905a5', '6c9b20a1'];
    assert.equal(sha256(SUMS_FILE.csv), BRIEF.join(''));
    assert.equal(T1_SUM_TOTALS.size, 20);
    for (const total of T1_SUM_TOTALS.values()) {
      for (const code of [total.code, ...total.groups.flatMap((one) => one.terms.map((term) => term.code))]) {
        assert.equal(T1_CODES.has(code), true, code);
      }
    }
  });

  it('gives each total one group a version: the one that names the form, else the one that names none', () => {
    assert.equal(versions.length, 31);
    // a total with a group for some forms only has none on the others
    const formOnly = [...T1_SUM_TOTALS.values()].filter((total) => total.groups.every((one) => one.forms.size > 0));
    assert.equal(formOnly.length, 3);
    for (const total of formOnly) {
      const forms = new Set(total.groups.flatMap((one) => [...one.forms]));
      for (const version of versions) assert.equal(t1SumGroup(total.code, version) !== undefined, forms.has(version.form), `${total.code} ${version.form}`);
    }
    // a form's own group wins over the plain one
    let own = 0;
    for (const total of T1_SUM_TOTALS.values()) {
      for (const one of total.groups.filter((each) => each.forms.size > 0)) {
        for (const form of one.forms) {
          for (const year of one.years) {
            if (!sumVersionListed({ form, year })) continue;
            assert.deepEqual(t1SumGroup(total.code, { form, year })?.terms, one.terms);
            own += 1;
          }
        }
      }
    }
    assert.equal(own > 40, true);
  });

  it('NEGATIVE: has no group for a version or a year the brief didn’t read', () => {
    const [listed] = versions;
    for (const code of T1_SUM_TOTALS.keys()) {
      assert.equal(t1SumGroup(code, { form: '5003-R', year: listed.year }), undefined);
      assert.equal(t1SumGroup(code, { form: listed.form, year: 2022 }), undefined);
      assert.equal(t1SumGroup(code, { form: listed.form, year: 2026 }), undefined);
    }
    // a form read in one year only is not listed in another
    const oneYear = versions.find((version) => !versions.some((other) => other.form === version.form && other.year !== version.year));
    assert.notEqual(oneYear, undefined);
    assert.equal(sumVersionListed({ form: oneYear!.form, year: oneYear!.year === 2023 ? 2024 : 2023 }), false);
    const none = checkT1Sums({ form: '5003-R', year: listed.year }, () => ({ outcome: 'amount', cents: 1 }));
    assert.deepEqual([none.counts.version, none.counts.groups, none.failed.length], ['notListed', 0, 0]);
  });
});

describe('each group, on every version (#866)', () => {
  it('passes when the total adds up', () => {
    assert.equal(cases.length > 500, true);
    for (const one of cases) assert.deepEqual(alone(one), { outcome: 'passed' }, named(one));
  });

  it('NEGATIVE: holds the total when one line is a cent off, whichever line', () => {
    for (const one of cases) {
      assert.equal(adds(one.terms, false) > 1, true, named(one));
      const failed = { outcome: 'failed', hold: sumMismatchHold(one.code, one.terms, one.floor) };
      for (const [at, term] of one.terms.entries()) {
        for (const off of [1, -1]) {
          assert.deepEqual(alone(one, (all) => all.set(term.code, { outcome: 'amount', cents: centsAt(at) + off })), failed, `${named(one)} ${term.code}`);
        }
      }
      for (const off of [1, -1]) {
        assert.deepEqual(alone(one, (all) => all.set(one.code, { outcome: 'amount', cents: adds(one.terms, one.floor) + off })), failed, named(one));
      }
    }
  });

  it('doesn’t run when a line is held or not in the file, and says which', () => {
    for (const one of cases) {
      for (const term of one.terms) {
        // the total is a cent off too: a check that ran would fail
        const off = (all: Map<string, LineState>) => all.set(one.code, { outcome: 'amount', cents: adds(one.terms, one.floor) + 1 });
        assert.deepEqual(alone(one, (all) => off(all).set(term.code, { outcome: 'held' })), { outcome: 'lineHeld' }, `${named(one)} ${term.code}`);
        assert.deepEqual(alone(one, (all) => off(all).delete(term.code)), { outcome: 'lineNotInFile' }, `${named(one)} ${term.code}`);
      }
      // the total itself held or not in the file: nothing to add a hold to
      assert.deepEqual(alone(one, (all) => all.set(one.code, { outcome: 'held' })), { outcome: 'totalHeld' }, named(one));
      assert.deepEqual(alone(one, (all) => all.delete(one.code)), { outcome: 'totalNotInFile' }, named(one));
    }
  });

  it('counts a blank line as 0, and a blank total with blank lines as nothing to check', () => {
    for (const one of cases) {
      const [first, ...rest] = one.terms;
      // every line but the first is blank: the total is the first line
      const firstOnly = (total: number) => (all: Map<string, LineState>) => {
        for (const term of rest) all.set(term.code, { outcome: 'blank' });
        all.set(one.code, { outcome: 'amount', cents: total });
      };
      assert.deepEqual(alone(one, firstOnly(centsAt(0))), { outcome: 'passed' }, named(one));
      // NEGATIVE: the total as if the blank lines still counted
      if (rest.length > 0) {
        assert.deepEqual(alone(one, firstOnly(adds(one.terms, one.floor))), { outcome: 'failed', hold: sumMismatchHold(one.code, [first], one.floor) }, named(one));
      }
      assert.deepEqual(alone(one, (all) => { for (const code of all.keys()) all.set(code, { outcome: 'blank' }); }), { outcome: 'empty' }, named(one));
      // NEGATIVE: a blank total over lines that add up to an amount is counted, with no fact to hold
      assert.deepEqual(alone(one, (all) => all.set(one.code, { outcome: 'blank' })), { outcome: 'failedBlank' }, named(one));
      // an amount on the total over blank lines
      assert.deepEqual(
        alone(one, (all) => { for (const term of one.terms) all.set(term.code, { outcome: 'blank' }); }),
        { outcome: 'failed', hold: sumMismatchHold(one.code, [], one.floor) },
        named(one),
      );
    }
  });

  it('floors a total at 0 only in the years the return says to', () => {
    // the first line small, the rest as made up: a group with a minus goes below zero
    const sumOf = (one: Case) => one.terms.reduce((so, term, at) => so + term.sign * (at === 0 ? 1 : centsAt(at)), 0);
    const below = (one: Case, total: number) =>
      alone(one, (all) => {
        all.set(one.terms[0].code, { outcome: 'amount', cents: 1 });
        all.set(one.code, { outcome: 'amount', cents: total });
      })?.outcome;
    const negative = cases.filter((one) => sumOf(one) < 0);
    const unsettled = (one: Case) => (SUMS_FILE.conflictBelowZero as Record<string, number[]>)[one.code]?.includes(one.version.year) === true;
    assert.equal(negative.some((one) => one.floor && !unsettled(one)), true);
    assert.equal(negative.some((one) => !one.floor && !unsettled(one)), true);
    assert.equal(negative.some(unsettled), true);
    for (const one of negative) {
      const expected = unsettled(one)
        ? // the return and the CRA's EFILE chapter disagree below zero: either reading passes
          ['passed', 'passed']
        : one.floor
          ? ['passed', 'failed']
          : ['failed', 'passed'];
      assert.deepEqual([below(one, 0), below(one, sumOf(one))], expected, named(one));
    }
    // NEGATIVE (CR-2's N1 on #868): in those years a total that is neither reading is held. The
    // amount with its sign lost is what brackets the reading dropped look like.
    for (const one of negative.filter(unsettled)) {
      const hold = sumMismatchHold(one.code, one.terms, true);
      assert.equal(hold.includes('or 0 if that is below zero'), true);
      for (const neither of [-sumOf(one), sumOf(one) + 1, sumOf(one) - 1, 1, -1]) {
        const held = alone(one, (all) => {
          all.set(one.terms[0].code, { outcome: 'amount', cents: 1 });
          all.set(one.code, { outcome: 'amount', cents: neither });
        });
        assert.deepEqual(held, { outcome: 'failed', hold }, `${named(one)} ${neither > 0 ? 'above' : 'below'}`);
      }
      // a blank total is the reading that says 0
      const blank = alone(one, (all) => {
        all.set(one.terms[0].code, { outcome: 'amount', cents: 1 });
        all.set(one.code, { outcome: 'blank' });
      });
      assert.deepEqual(blank, { outcome: 'passed' }, named(one));
    }
    // control: outside those years a total is never checked against both readings
    for (const one of negative.filter((each) => !unsettled(each))) {
      assert.notEqual(below(one, 0), below(one, sumOf(one)), named(one));
    }
    // above zero, an unsettled total is checked like any other
    for (const one of cases.filter(unsettled)) assert.deepEqual(alone(one), { outcome: 'passed' }, named(one));
  });

  it('names the lines in its reason, never an amount, and never reads as a SIN', () => {
    for (const one of cases) {
      const hold = sumMismatchHold(one.code, one.terms, one.floor);
      assert.equal(hold.startsWith(`Line ${one.code} doesn’t add up.`), true);
      for (const term of one.terms) assert.equal(hold.includes(`line ${term.code}`), true);
      assert.equal(hold.includes('or 0 if that is below zero'), one.floor);
      assert.equal(/[0-9][.,][0-9]{2}/.test(hold), false);
      assert.equal(holdsSin(hold), false, one.code);
      assert.equal(holdsSin(sumMismatchHold(one.code, [], one.floor)), false);
    }
    const minus = cases.find((one) => one.terms.some((term) => term.sign === -1));
    assert.equal(sumMismatchHold(minus!.code, minus!.terms, false).includes(' minus line '), true);
  });
});

const CH = 0.007;
type Put = [text: string, x: number];
const rightAt = (text: string): Put => [text, 0.915 - CH * [...text].length];
const words = (text: string, x = 0.05): Put[] => text.split(' ').map((word, at) => [word, x + at * 0.06]);
// a row: two label words, the code, the amount (or none: the line printed blank)
const line = (code: string, amount?: string): Put[] => [...words('Some words'), [code, 0.76], ...(amount === undefined ? [] : [rightAt(amount)])];
const pageOf = (pageNumber: number, lines: Put[][]): Pick<PageWordsFile, 'pageNumber' | 'words'> => ({
  pageNumber,
  words: lines.flatMap((printed, at) =>
    printed.map(([text, x]) => ({ text, line: `p${pageNumber}-l${at}`, boxX: x, boxY: 0.03 * (at + 1), boxWidth: CH * [...text].length, boxHeight: 0.012, confidence: null })),
  ),
});
const documentOf = (...pages: Put[][][]): DocumentWords => documentWords(pages.map((lines, at) => pageOf(at + 1, lines))) as DocumentWords;
const returnPage = (footer: string, ...rows: Put[][]): Put[][] => [words('Step 2 Total income'), ...rows, words(footer)];
const FOOTER = '5010-R E (24) Page 3 of 8';

// the first total of the data: a plain sum of three lines, on every version
const [SUBTOTAL] = [...T1_SUM_TOTALS.values()];
const PARTS = SUBTOTAL.groups[0].terms.map((term) => term.code);
const AMOUNTS = ['1,200.00', '300.50', '45.25'];
const ADDS_UP = '1,545.75';
const CENT_OFF = '1,545.76';
const rowsOf = (amounts: readonly (string | undefined | null)[], total: string | undefined) => [
  ...PARTS.flatMap((code, at) => (amounts[at] === null ? [] : [line(code, amounts[at] ?? undefined)])),
  line(SUBTOTAL.code, total),
];
// the facts as the rules store them, then the check
const checked = (document: DocumentWords, change: (facts: CheckedFact[]) => CheckedFact[] = (facts) => facts) => {
  const facts = change(t1RowFacts(document).facts);
  const before = facts.map((fact) => [fact.fieldName, fact.extractedValue]);
  const counts = t1SumChecks(document, facts);
  assert.deepEqual(facts.map((fact) => [fact.fieldName, fact.extractedValue]), before);
  const held = facts.filter((fact) => fact.holdReason !== null).map((fact) => [fact.fieldName.split('_')[1], fact.holdReason]);
  return { counts, held };
};

describe('totals add up, on a made-up return (#866)', () => {
  it('reads the form and the year from the footer of the return’s own pages', () => {
    assert.deepEqual(t1ReturnVersion(documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, ADDS_UP)))), { form: '5010-R', year: 2024 });
    assert.deepEqual(t1ReturnVersion(documentOf(returnPage('5005-R F (23) Page 3 de 8'), [words('Income worksheet')])), { form: '5005-R', year: 2023 });
    // two forms, two years, no year, or no return page: none
    assert.equal(t1ReturnVersion(documentOf(returnPage(FOOTER), returnPage('5006-R E (24) Page 4 of 8'))), undefined);
    assert.equal(t1ReturnVersion(documentOf(returnPage(FOOTER), returnPage('5010-R E (23) Page 4 of 8'))), undefined);
    assert.equal(t1ReturnVersion(documentOf(returnPage('5010-R E Page 3 of 8'))), undefined);
    assert.equal(t1ReturnVersion(documentOf([words('Income worksheet (24)')])), undefined);
    assert.equal(t1ReturnVersion(documentOf(returnPage('5010-S2 E (24) Page 1 of 2'))), undefined);
  });

  it('keeps a total that adds up clean', () => {
    const { counts, held } = checked(documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, ADDS_UP))));
    assert.deepEqual([counts.version, counts.passed, counts.failed], ['read', 1, 0]);
    assert.deepEqual(held, []);
  });

  it('NEGATIVE: holds only the total when it is a cent off, naming its lines, and changes no value', () => {
    const { counts, held } = checked(documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF))));
    assert.deepEqual([counts.passed, counts.failed], [0, 1]);
    assert.deepEqual(held, [[SUBTOTAL.code, sumMismatchHold(SUBTOTAL.code, SUBTOTAL.groups[0].terms, false)]]);
    // a line a cent off holds the total too, and a blank line is left out of the reason
    const line2 = checked(documentOf(returnPage(FOOTER, ...rowsOf([AMOUNTS[0], undefined, AMOUNTS[2]], ADDS_UP))));
    assert.deepEqual(line2.held, [[SUBTOTAL.code, sumMismatchHold(SUBTOTAL.code, [SUBTOTAL.groups[0].terms[0], SUBTOTAL.groups[0].terms[2]], false)]]);
  });

  it('counts a blank line as 0', () => {
    const { counts, held } = checked(documentOf(returnPage(FOOTER, ...rowsOf([AMOUNTS[0], undefined, undefined], AMOUNTS[0]))));
    assert.deepEqual([counts.passed, counts.failed, held.length], [1, 0, 0]);
  });

  it('doesn’t run, and holds nothing, when a line is held or not in the file', () => {
    // a line not printed in the file
    const gone = checked(documentOf(returnPage(FOOTER, ...rowsOf([AMOUNTS[0], null, AMOUNTS[2]], CENT_OFF))));
    assert.deepEqual([gone.counts.failed, gone.counts.notRun.lineNotInFile, gone.held.length], [0, 1, 0]);
    // a line the reading already holds (grouped digits no rule could read)
    const unsure = checked(documentOf(returnPage(FOOTER, ...rowsOf([AMOUNTS[0], '3,000', AMOUNTS[2]], CENT_OFF))));
    assert.deepEqual([unsure.counts.failed, unsure.counts.notRun.lineHeld], [0, 1]);
    assert.equal(unsure.held.some(([code]) => code === SUBTOTAL.code), false);
    // the total printed twice with two amounts: held already, so not checked
    const twice = checked(documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF)), returnPage(FOOTER, line(SUBTOTAL.code, ADDS_UP))));
    assert.deepEqual([twice.counts.failed, twice.counts.notRun.totalHeld], [0, 1]);
  });

  // #818's reading, unchanged here: a small bare number beside a line (a count, a row reference) is
  // no amount, so the line is blank. A real amount printed that way makes its total fail the check:
  // a hold for a person, never a changed value.
  it('reads a line printed with a small bare number as blank, as the line outcomes do', () => {
    const { counts, held } = checked(documentOf(returnPage(FOOTER, ...rowsOf([AMOUNTS[0], '300', AMOUNTS[2]], ADDS_UP))));
    assert.deepEqual([counts.failed, counts.notRun.lineHeld, held.length], [1, 0, 1]);
  });

  it('doesn’t run when the return’s version can’t be told, or the brief didn’t read it', () => {
    const none = checked(documentOf(returnPage('5010-R E Page 3 of 8', ...rowsOf(AMOUNTS, CENT_OFF))));
    assert.deepEqual([none.counts.version, none.counts.groups, none.counts.failed, none.held.length], ['none', 0, 0, 0]);
    const other = checked(documentOf(returnPage('5003-R E (24) Page 3 of 8', ...rowsOf(AMOUNTS, CENT_OFF))));
    assert.deepEqual([other.counts.version, other.counts.groups, other.counts.failed, other.held.length], ['notListed', 0, 0, 0]);
    const noReturn = checked(documentOf([words('Income worksheet'), ...rowsOf(AMOUNTS, CENT_OFF)]));
    assert.deepEqual([noReturn.counts.version, noReturn.held.length], ['none', 0]);
  });

  it('checks the facts about to be stored: a line stored with another amount, held, or not at all is not an amount', () => {
    const document = documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF)));
    const isPart = (fact: CheckedFact) => fact.fieldName.includes(`_${PARTS[1]}`);
    // the AI stored another amount for a line than the rules read
    const differs = checked(document, (facts) => facts.map((fact) => (isPart(fact) ? { ...fact, extractedValue: '300.05' } : fact)));
    assert.deepEqual([differs.counts.failed, differs.counts.notRun.lineHeld, differs.held.length], [0, 1, 0]);
    // the stored line is held
    const heldLine = checked(document, (facts) => facts.map((fact) => (isPart(fact) ? { ...fact, holdReason: 'Check it.' } : fact)));
    assert.deepEqual([heldLine.counts.failed, heldLine.counts.notRun.lineHeld], [0, 1]);
    // nothing is stored for a line the rules read
    const missing = checked(document, (facts) => facts.filter((fact) => !isPart(fact)));
    assert.deepEqual([missing.counts.failed, missing.counts.notRun.lineHeld, missing.held.length], [0, 1, 0]);
    // the total is stored twice with the same amount (the AI's and the rules'): both are held
    const both = checked(document, (facts) => [...facts, ...facts.filter((fact) => fact.fieldName.includes(`_${SUBTOTAL.code}`)).map((fact) => ({ ...fact }))]);
    assert.deepEqual([both.counts.failed, both.held.length], [1, 2]);
    // control: the same facts untouched fail the check
    assert.deepEqual(checked(document).counts.failed, 1);
  });

  // CR-2's G2 and G3 on #868, with the rules' reading handed in as the run does
  it('skips last year’s column beside a failing total, and never picks one of a line’s two amounts', () => {
    const document = documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF)));
    const rules = t1RowFacts(document);
    const lineOf = (code: string) => rules.lines.find((one) => one.code === code)!;
    const holdsOf = (facts: readonly CheckedFact[]) => facts.filter((fact) => fact.holdReason !== null).map((fact) => fact.extractedValue);
    // G2: the total's amount in last year's column, another amount, stored beside this year's
    const lastYear: CheckedFact = { ...lineOf(SUBTOTAL.code).fact, extractedValue: '9.00' };
    const withColumn = [...rules.facts.map((fact) => ({ ...fact })), lastYear];
    const total = withColumn.find((fact) => fact.fieldName === lastYear.fieldName && fact !== lastYear)!;
    const columns = t1SumChecks(document, withColumn, {
      rules: { lines: [...rules.lines.map((one) => ({ ...one, fact: withColumn[rules.facts.indexOf(one.fact)] })), { code: SUBTOTAL.code, kind: COMPARATIVE, fact: lastYear }] },
    });
    assert.deepEqual([columns.failed, columns.notRun.totalHeld], [1, 0]);
    // this year's total is held; last year's is left alone
    assert.deepEqual(holdsOf(withColumn), [total.extractedValue]);
    assert.equal(lastYear.holdReason, null);
    // control: the same fact not marked as last year's is a second amount for the total, so it is not judged
    const unmarked = [...rules.facts.map((fact) => ({ ...fact })), { ...lastYear }];
    const mixed = t1SumChecks(document, unmarked, { rules: { lines: rules.lines.map((one) => ({ ...one, fact: unmarked[rules.facts.indexOf(one.fact)] })) } });
    assert.deepEqual([mixed.failed, mixed.notRun.totalHeld, holdsOf(unmarked).length], [0, 1, 0]);

    // G3: the rules read one line twice, clean, with two amounts: neither is taken, whichever is stored
    const part = lineOf(PARTS[1]);
    for (const storedToo of [true, false]) {
      const second: CheckedFact = { ...part.fact, extractedValue: '300.05' };
      const twice = [...rules.facts.map((fact) => ({ ...fact })), ...(storedToo ? [second] : [])];
      const counts = t1SumChecks(document, twice, {
        rules: { lines: [...rules.lines.map((one) => ({ ...one, fact: twice[rules.facts.indexOf(one.fact)] })), { code: part.code, kind: PRIMARY, fact: second }] },
      });
      assert.deepEqual([counts.failed, counts.notRun.lineHeld, holdsOf(twice).length], [0, 1, 0], String(storedToo));
    }
    // control: the same page with the line read once fails the check
    const once = rules.facts.map((fact) => ({ ...fact }));
    assert.equal(t1SumChecks(document, once, { rules: { lines: rules.lines.map((one) => ({ ...one, fact: once[rules.facts.indexOf(one.fact)] })) } }).failed, 1);
  });

  it('leaves a value kept from another page, and another total’s lines, alone', () => {
    const worksheet = [words('Income worksheet'), line(SUBTOTAL.code, '9,999.00'), words('Income worksheet Page 1 of 1')];
    const kept = documentOf(worksheet, returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF)));
    const { counts, held } = checked(kept);
    assert.equal(counts.failed, 1);
    assert.equal(held.length, 1);
    // #1009 (product ruling): Review shows the subtotal's row held (the worksheet gives another amount),
    // so its count moves to held. The check still reads the rules' own endings, so what it holds
    // and stores is as before: only the count moves.
    assert.equal(t1LineOutcomes(kept).held.includes(SUBTOTAL.code), true);
    assert.equal(t1RuleOutcomes(kept).read.includes(SUBTOTAL.code), true);
    // the same for a line that has a name: its other-page value ends "<name>.on_<form>"
    const named = checked(documentOf(returnPage(FOOTER, ...rowsOf(AMOUNTS, CENT_OFF))), (facts) => [
      ...facts,
      ...facts
        .filter((fact) => fact.fieldName.includes(`_${SUBTOTAL.code}`))
        .map((fact) => ({ ...fact, fieldName: `${fact.fieldName}_some_name${T1_SUPPORTING_MARK}worksheet`, extractedValue: '9999.00' })),
    ]);
    assert.deepEqual([named.counts.failed, named.held.length], [1, 1]);
  });
});
