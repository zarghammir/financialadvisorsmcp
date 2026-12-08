import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { BLANK_LINE_SENTENCE } from '../../extract/check-facts.ts';
import { PAGE_BLANK_HOLD } from '../../extract/t1-pages.ts';
import { OFF_LIST_BLANK_HOLD, T1_SUPPORTING_MARK } from '../../extract/t1-rows.ts';
import { alsoOnWords, BLANK_STATE, COPY_MARK, copiesApprovedWith, evidenceLine, isCopy, isSettledBlank, type LineFact, lineRows, paneRows, PLAIN_BLANK_HOLDS, readyOnLines, rowIdOf, sameAmount } from '../line-rows.ts';
import { FIELD_BLANK_SENTENCE } from '../plain-blank.ts';

const ANSWER = 't1.line_12000_taxable_amount_of_dividends';
const fact = (id: string, overrides: Partial<LineFact> = {}): LineFact => ({
  id,
  fieldName: ANSWER,
  status: 'PENDING',
  extractedValue: '1250.00',
  editedValue: null,
  pageNumber: 3,
  valueYear: null,
  valueYearBasis: 'DOCUMENT',
  ...overrides,
});
const copy = (id: string, overrides: Partial<LineFact> = {}) => fact(id, { fieldName: `${ANSWER}.on_other_page`, pageNumber: 12, ...overrides });
const shape = (facts: LineFact[]) =>
  lineRows(facts).map((row) => [row.fact.id, row.hasAnswer, row.folded.map((one) => `${one.fact.id}:${one.agrees}`).join(','), row.holdWords]);

describe('Review shows one row per line (#891, the team’s ruling)', () => {
  it('the copy mark is the one the extractor stores', () => {
    assert.equal(COPY_MARK, T1_SUPPORTING_MARK);
    assert.equal(isCopy(`${ANSWER}.on_summary`), true);
    assert.equal(isCopy(ANSWER), false);
  });

  it('a same-amount copy from another page folds under the answer row, whatever its page kind; the row is not held', () => {
    for (const kind of ['other_page', 'summary', 'worksheet', 't776']) {
      const rows = shape([fact('a'), copy('c', { fieldName: `${ANSWER}.on_${kind}` })]);
      assert.deepEqual(rows, [['a', true, 'c:true', null]], kind);
    }
    // the copy stored first still folds under the answer
    assert.deepEqual(shape([copy('c'), fact('a')]), [['a', true, 'c:true', null]]);
    // written differently, the same amount
    assert.deepEqual(shape([fact('a', { extractedValue: '1,250.00' }), copy('c', { extractedValue: '1250' })]), [['a', true, 'c:true', null]]);
    // an edit is the amount that counts
    assert.deepEqual(shape([fact('a', { status: 'EDITED', editedValue: '90.00' }), copy('c', { status: 'APPROVED', extractedValue: '90' })]), [['a', true, 'c:true', null]]);
  });

  it('NEGATIVE: a different amount is never folded as evidence: the row is held and both pages are named', () => {
    const rows = lineRows([fact('a'), copy('c', { extractedValue: '1300.00' })]);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].folded.map((one) => one.agrees), [false]);
    assert.equal(rows[0].holdWords, 'Page 3 and page 12 show different amounts for this line. Check which is right.');
    // one agreeing and one not: still held, the agreeing page is not blamed
    const mixed = lineRows([fact('a'), copy('same', { pageNumber: 9 }), copy('other', { extractedValue: '7.00', pageNumber: 30 })]);
    assert.equal(mixed[0].holdWords, 'Page 3 and page 30 show different amounts for this line. Check which is right.');
    // an empty amount is not "the same" as an empty amount
    assert.equal(lineRows([fact('a', { extractedValue: '' }), copy('c', { extractedValue: '' })])[0].holdWords !== null, true);
    // a copy the reviewer rejected no longer holds the row
    assert.equal(lineRows([fact('a'), copy('c', { extractedValue: '1300.00', status: 'REJECTED' })])[0].holdWords, null);
    // no page number: said, never a made-up page
    assert.equal(
      lineRows([fact('a'), copy('c', { extractedValue: '1300.00', pageNumber: null })])[0].holdWords,
      'Page 3 and a page with no number show different amounts for this line. Check which is right.',
    );
  });

  it('a line with only copies and no answer still shows as one row, held, pages named', () => {
    const one = lineRows([copy('c')]);
    assert.deepEqual(shape([copy('c')]), [['c', false, '', 'No answer was read for this line. It is printed on page 12. Check it on the page.']]);
    assert.equal(one[0].hasAnswer, false);
    // two copies: the earliest page stands for the line, the other folds under it
    assert.deepEqual(shape([copy('late', { pageNumber: 20 }), copy('early', { pageNumber: 12 })]), [
      ['early', false, 'late:true', 'No answer was read for this line. It is printed on page 12 and page 20. Check it on the page.'],
    ]);
    assert.equal(
      lineRows([copy('early'), copy('late', { pageNumber: 20, extractedValue: '5.00' })])[0].holdWords,
      'No answer was read for this line, and page 12 and page 20 show different amounts. Check it on the page.',
    );
  });

  it('NEGATIVE: another line, another year, or a plain value is never folded', () => {
    const otherLine = copy('c', { fieldName: 't1.line_12010_taxable_amount_of_dividends_other.on_other_page' });
    assert.deepEqual(lineRows([fact('a'), otherLine]).map((row) => [row.fact.id, row.hasAnswer, row.folded.length]), [['a', true, 0], ['c', false, 0]]);
    // the year before's column on a two-year page is its own line
    const lastYear = copy('c', { valueYearBasis: 'PRIOR_YEAR' });
    assert.deepEqual(lineRows([fact('a'), lastYear]).map((row) => row.fact.id), ['a', 'c']);
    assert.deepEqual(lineRows([fact('a', { valueYear: 2024 }), copy('c', { valueYear: 2023 })]).map((row) => row.fact.id), ['a', 'c']);
    assert.deepEqual(lineRows([fact('a', { valueYear: 2024 }), copy('c', { valueYear: 2024 })]).map((row) => row.fact.id), ['a']);
    // two answers stored for one line both stay rows; the copy folds under the first only
    assert.deepEqual(shape([fact('a'), fact('b'), copy('c')]), [['a', true, 'c:true', null], ['b', true, '', null]]);
    // nothing to group: the list is the facts, in order
    const plain = [fact('x', { fieldName: 't1.tax_year' }), fact('y', { fieldName: 'noa.total_income' })];
    assert.deepEqual(shape(plain), [['x', true, '', null], ['y', true, '', null]]);
    assert.deepEqual(lineRows([]), []);
  });

  it('every stored fact is in exactly one row or folded under one: none dropped, none shown twice', () => {
    const facts = [copy('c1'), fact('a'), copy('c2', { extractedValue: '2.00', pageNumber: 14 }), fact('z', { fieldName: 't1.line_15000_total_income' }), copy('lone', { fieldName: 't1.line_42000_net_federal_tax.on_summary' })];
    const seen = lineRows(facts).flatMap((row) => [row.fact.id, ...row.folded.map((one) => one.fact.id)]);
    assert.deepEqual([...seen].sort(), facts.map((one) => one.id).sort());
    assert.deepEqual(lineRows(facts).map((row) => row.fact.id), ['a', 'z', 'lone']);
  });

  it('amounts: the same number written two ways is the same; text is compared as text', () => {
    assert.equal(sameAmount('1,250.00', '1250'), true);
    assert.equal(sameAmount('$ 1 250.5', '1250.50'), true);
    assert.equal(sameAmount('-40', '40'), false);
    assert.equal(sameAmount('1250', '1251'), false);
    assert.equal(sameAmount('', ''), false);
    assert.equal(sameAmount('n/a', 'n/a'), true);
    assert.equal(sameAmount('1e3', '1000'), false);
  });

  it('the evidence line under a row names the page', () => {
    const [row] = lineRows([fact('a'), copy('same'), copy('other', { extractedValue: '7.00', pageNumber: 30 }), copy('out', { status: 'REJECTED', pageNumber: 31 })]);
    assert.deepEqual(
      row.folded.map((one) => evidenceLine(one, one.fact.id === 'same' ? 'another page' : null, '7.00')),
      ['Also on page 12', 'Page 30 shows 7.00', 'Page 31: rejected'],
    );
    // a page kind that says more than "another page" is kept; "page" is never said twice
    assert.equal(evidenceLine(row.folded[0], 'a worksheet', ''), 'Also on page 12 (a worksheet)');
    assert.equal(evidenceLine(row.folded[1], 'another page', '7.00'), 'Page 30 shows 7.00');
    assert.equal(evidenceLine(row.folded[2], 'another page', ''), 'Page 31: rejected');
  });

  it('Approve all takes a line only when nothing on it is held, by a stored hold or by the pane’s own', () => {
    const held = (one: LineFact, holdReason: string | null = null) => ({ ...one, holdReason });
    const ids = (facts: (LineFact & { holdReason: string | null })[]) => {
      const split = readyOnLines(facts);
      return [split.ready.map((one) => one.id).join(','), split.held.map((one) => one.id).join(',')];
    };
    // an answer and its same-amount copy: both ready
    assert.deepEqual(ids([held(fact('a')), held(copy('c'))]), ['a,c', '']);
    // NEGATIVE: pages disagree: neither is taken
    assert.deepEqual(ids([held(fact('a')), held(copy('c', { extractedValue: '9.00' }))]), ['', 'a,c']);
    // NEGATIVE: a line with no answer is not taken
    assert.deepEqual(ids([held(copy('c')), held(fact('z', { fieldName: 't1.line_15000_total_income' }))]), ['z', 'c']);
    // a stored hold on the answer keeps its copy back too; other lines go
    assert.deepEqual(ids([held(fact('a'), 'Check it on the page.'), held(copy('c')), held(fact('z', { fieldName: 't1.tax_year' }))]), ['z', 'a,c']);
    // decided values are neither; a copy whose answer is already decided waits, unseen values are never swept up
    assert.deepEqual(ids([held(fact('a', { status: 'APPROVED' })), held(copy('c', { extractedValue: '9.00' }))]), ['', 'c']);
    assert.deepEqual(ids([]), ['', '']);
  });

  it('a copy with no year and no basis joins its line’s one answer, and never gives the row its own year words (the team’s ruling, line 12100)', () => {
    const loose = copy('c', { valueYearBasis: null, extractedValue: '1300.00' });
    const rows = lineRows([fact('a'), loose]);
    assert.deepEqual(rows.map((row) => [row.fact.id, row.fact.valueYearBasis, row.hasAnswer]), [['a', 'DOCUMENT', true]]);
    assert.equal(rows[0].holdWords, 'Page 3 and page 12 show different amounts for this line. Check which is right.');
    assert.deepEqual(shape([fact('a', { valueYear: 2024 }), copy('c', { valueYearBasis: '', valueYear: null })]), [['a', true, 'c:true', null]]);
    // NEGATIVE: two answers for the line (a two-year page): the loose copy picks neither
    const twoYears = lineRows([fact('a'), fact('b', { valueYearBasis: 'PRIOR_YEAR' }), loose]);
    assert.deepEqual(twoYears.map((row) => [row.fact.id, row.hasAnswer, row.folded.length]), [['a', true, 0], ['b', true, 0], ['c', false, 0]]);
    // NEGATIVE: a copy that does carry a basis or a year keeps to its own year
    assert.deepEqual(lineRows([fact('a', { valueYear: 2024 }), copy('c', { valueYearBasis: 'PRIOR_YEAR' })]).map((row) => row.fact.id), ['a', 'c']);
    // NEGATIVE: no answer at all: the loose copy stands alone, held
    assert.deepEqual(lineRows([loose]).map((row) => [row.fact.id, row.hasAnswer]), [['c', false]]);
  });

  it('approving a row takes its same-amount, undecided, unheld copies with it, and never a differing one', () => {
    const held = (one: LineFact, holdReason: string | null = null) => ({ ...one, holdReason });
    const row = held(fact('a'));
    const all = [row, held(copy('same')), held(copy('other', { extractedValue: '7.00' })), held(copy('heldCopy'), 'Check it.'), held(copy('done', { status: 'APPROVED' })), held(fact('z', { fieldName: 't1.tax_year' }))];
    assert.deepEqual(copiesApprovedWith(row, all).map((one) => one.id), ['same']);
    // the row need not be in the list (the route loads it apart)
    assert.deepEqual(copiesApprovedWith(row, [held(copy('same')), held(copy('other', { extractedValue: '7.00' }))]).map((one) => one.id), ['same']);
    // a line with no answer: approving the copy that stands for it takes the other same-amount copies
    const lone = [held(copy('early')), held(copy('late', { pageNumber: 20 })), held(copy('off', { pageNumber: 30, extractedValue: '2.00' }))];
    assert.deepEqual(copiesApprovedWith(lone[0], lone).map((one) => one.id), ['late']);
    // a row already decided (here, edited) takes nothing: its undecided copies are rows of their own
    assert.deepEqual(copiesApprovedWith(held(fact('a', { status: 'EDITED', editedValue: '7.00' })), all.slice(1)).map((one) => one.id), []);
    assert.deepEqual(copiesApprovedWith(row, []), []);
    // NEGATIVE: approving a folded copy never takes the line's answer with it
    assert.deepEqual(copiesApprovedWith(all[1], all).map((one) => one.id), []);
  });

  it('the pane’s list is one value per row; the pane’s hold rides beside a stored one and is never written back', () => {
    const held = (one: LineFact, holdReason: string | null = null) => ({ ...one, holdReason });
    const stored = [held(fact('a'), 'Read twice.'), held(copy('c', { extractedValue: '7.00' })), held(fact('z', { fieldName: 't1.line_15000_total_income' })), held(copy('zc', { fieldName: 't1.line_15000_total_income.on_summary', pageNumber: 40 }))];
    const before = JSON.stringify(stored);
    const { listed, foldedUnder } = paneRows(stored);
    assert.deepEqual(listed.map((one) => [one.id, one.holdReason]), [
      ['a', 'Read twice. Page 3 and page 12 show different amounts for this line. Check which is right.'],
      ['z', null],
    ]);
    assert.deepEqual([...foldedUnder.keys()], ['a', 'z']);
    assert.equal(JSON.stringify(stored), before);
    assert.equal(alsoOnWords(foldedUnder.get('z') ?? []), 'Also on page 40');
    // a differing or rejected copy is not "also on"
    assert.equal(alsoOnWords(foldedUnder.get('a') ?? []), null);
    assert.equal(alsoOnWords(lineRows([fact('a'), copy('c', { status: 'REJECTED' })])[0].folded), null);
    assert.equal(alsoOnWords(lineRows([fact('a'), copy('c'), copy('d', { pageNumber: 20 })])[0].folded), 'Also on page 12 and page 20');
    assert.equal(alsoOnWords([]), null);
  });

  describe('part of a line already decided (CR-1 blocker A, notes B and C)', () => {
    const held = (one: LineFact, holdReason: string | null = null) => ({ ...one, holdReason });
    const split = (facts: (LineFact & { holdReason: string | null })[]) => {
      const { ready, held: waiting } = readyOnLines(facts);
      return [ready.map((one) => one.id).join(','), waiting.map((one) => one.id).join(',')];
    };
    const heldRows = (facts: (LineFact & { holdReason: string | null })[]) =>
      paneRows(facts).listed.filter((one) => one.status === 'PENDING' && (one.holdReason ?? '') !== '').map((one) => one.id);

    it('CASE 1: a two-year line, one year approved, the other undecided, plus a loose copy: the copy is held and never ready', () => {
      const loose = held(copy('c', { valueYearBasis: null }));
      const facts = [held(fact('a', { status: 'APPROVED' })), held(fact('b', { valueYearBasis: 'PRIOR_YEAR' })), loose];
      assert.deepEqual(heldRows(facts), ['c']);
      assert.deepEqual(split(facts), ['b', 'c']);
      // control: with nothing decided the answer is the same
      const fresh = [held(fact('a')), held(fact('b', { valueYearBasis: 'PRIOR_YEAR' })), loose];
      assert.deepEqual(heldRows(fresh), ['c']);
      assert.deepEqual(split(fresh), ['a,b', 'c']);
    });

    it('CASE 2: an undecided answer with a differing copy approved earlier: the row is held and never ready', () => {
      const facts = [held(fact('a')), held(copy('c', { status: 'APPROVED', extractedValue: '1300.00' })), held(fact('z', { fieldName: 't1.tax_year' }))];
      assert.deepEqual(heldRows(facts), ['a']);
      assert.equal(paneRows(facts).listed[0].holdReason, 'Page 3 and page 12 show different amounts for this line. Check which is right.');
      assert.deepEqual(split(facts), ['z', 'a']);
      // control: the copy approved earlier shows the same amount: the answer is ready
      assert.deepEqual(split([held(fact('a')), held(copy('c', { status: 'APPROVED' }))]), ['a', '']);
      // control: the differing copy was rejected: it no longer holds the row
      assert.deepEqual(split([held(fact('a')), held(copy('c', { status: 'REJECTED', extractedValue: '1300.00' }))]), ['a', '']);
    });

    it('NOTE B: an undecided copy whose row is already decided is a row of its own, held, with both pages named', () => {
      const words = (answerStatus: string, copyValue: string) =>
        shape([fact('a', { status: answerStatus, editedValue: answerStatus === 'EDITED' ? '1250.00' : null }), copy('c', { extractedValue: copyValue })]);
      assert.deepEqual(words('APPROVED', '1300.00'), [
        ['a', true, '', null],
        ['c', false, '', 'Page 12 also shows this line and is not decided yet. The value on page 3 was already approved, with a different amount. Check it on the page.'],
      ]);
      assert.deepEqual(words('APPROVED', '1250.00')[1], ['c', false, '', 'Page 12 also shows this line and is not decided yet. The value on page 3 was already approved. Check it on the page.']);
      assert.deepEqual(words('EDITED', '1300.00')[1], ['c', false, '', 'Page 12 also shows this line and is not decided yet. The value on page 3 was already changed, with a different amount. Check it on the page.']);
      // the REJECTED answer: the only other reading of the line can be seen and acted on
      assert.deepEqual(words('REJECTED', '1300.00'), [
        ['a', true, '', null],
        ['c', false, '', 'Page 12 also shows this line and is not decided yet. The value on page 3 was already rejected. Check it on the page.'],
      ]);
      // it is in the pane's list, held, and Approve all never takes it
      const rejected = [held(fact('a', { status: 'REJECTED' })), held(copy('c', { extractedValue: '1300.00' }))];
      assert.deepEqual(paneRows(rejected).listed.map((one) => one.id), ['a', 'c']);
      assert.deepEqual(heldRows(rejected), ['c']);
      assert.deepEqual(split(rejected), ['', 'c']);
      // approving it alone takes nothing else with it
      assert.deepEqual(copiesApprovedWith(rejected[1], rejected), []);
    });

    it('NOTE B: decided copies stay evidence under the decided row; each undecided one gets its own row; no answer works the same', () => {
      const mixed = [fact('a', { status: 'APPROVED' }), copy('done', { status: 'APPROVED' }), copy('one', { pageNumber: 20 }), copy('two', { pageNumber: 30, extractedValue: '7.00' })];
      assert.deepEqual(shape(mixed).map((row) => [row[0], row[2]]), [['a', 'done:true'], ['one', ''], ['two', '']]);
      // once decided, the copy is evidence again
      const after = mixed.map((one) => (one.id === 'one' ? { ...one, status: 'APPROVED' } : one));
      assert.deepEqual(shape(after).map((row) => [row[0], row[2]]), [['a', 'done:true,one:true'], ['two', '']]);
      // a line with no answer: the earliest page stands for it; once that is decided the later copy is its own row
      const lone = shape([copy('early', { status: 'APPROVED' }), copy('late', { pageNumber: 20 })]);
      assert.deepEqual(lone.map((row) => row[0]), ['early', 'late']);
      assert.equal(lone[1][3], 'Page 20 also shows this line and is not decided yet. The value on page 12 was already approved. Check it on the page.');
    });

    it('a stored hold on an undecided copy under a row shows on the row, with its page, and holds the line on both sides', () => {
      const facts = [held(fact('a')), held(copy('c'), 'Read twice.'), held(fact('z', { fieldName: 't1.tax_year' }))];
      assert.deepEqual(paneRows(facts).listed.map((one) => [one.id, one.holdReason]), [['a', 'Page 12: Read twice.'], ['z', null]]);
      assert.deepEqual(split(facts), ['z', 'a,c']);
      // a decided copy's old hold no longer holds the row
      const decided = [held(fact('a')), held(copy('c', { status: 'APPROVED' }), 'Read twice.')];
      assert.deepEqual(paneRows(decided).listed.map((one) => one.holdReason), [null]);
      assert.deepEqual(split(decided), ['a', '']);
    });

    it('EVERY MIX: a value the pane shows held is never ready, and no undecided value is left without a row to act on', () => {
      const STATUSES = ['PENDING', 'APPROVED', 'EDITED', 'REJECTED'];
      const AMOUNTS = ['1250.00', '1300.00'];
      let mixes = 0;
      for (const answerStatus of [...STATUSES, 'NONE'])
        for (const firstStatus of STATUSES)
          for (const firstAmount of AMOUNTS)
            for (const secondStatus of STATUSES)
              for (const secondAmount of AMOUNTS)
                for (const storedHold of [null, 'Read twice.']) {
                  const facts = [
                    ...(answerStatus === 'NONE' ? [] : [held(fact('a', { status: answerStatus, editedValue: answerStatus === 'EDITED' ? '1250.00' : null }))]),
                    held(copy('c', { status: firstStatus, extractedValue: firstAmount }), storedHold),
                    held(copy('d', { status: secondStatus, extractedValue: secondAmount, pageNumber: 20 })),
                    held(fact('b', { valueYearBasis: 'PRIOR_YEAR' })),
                  ];
                  const label = [answerStatus, firstStatus, firstAmount, secondStatus, secondAmount, storedHold].join(' ');
                  const rows = lineRows(facts);
                  const placed = rows.flatMap((row) => [row.fact.id, ...row.folded.map((one) => one.fact.id)]).sort();
                  assert.deepEqual(placed, facts.map((one) => one.id).sort(), label);
                  // an undecided value is a row, or evidence under a row that is itself undecided
                  for (const row of rows) if (row.fact.status !== 'PENDING') assert.deepEqual(row.folded.filter((one) => one.fact.status === 'PENDING'), [], label);
                  const { listed, foldedUnder } = paneRows(facts);
                  const shownHeld = new Set(listed.filter((one) => (one.holdReason ?? '') !== '').flatMap((one) => [one.id, ...(foldedUnder.get(one.id) ?? []).map((under) => under.fact.id)]));
                  const { ready, held: waiting } = readyOnLines(facts);
                  for (const one of ready) assert.equal(shownHeld.has(one.id), false, `${label}: ${one.id} is shown held and ready`);
                  for (const one of waiting) assert.equal(shownHeld.has(one.id), true, `${label}: ${one.id} waits with no hold shown`);
                  assert.deepEqual([...ready, ...waiting].map((one) => one.id).sort(), facts.filter((one) => one.status === 'PENDING').map((one) => one.id).sort(), label);
                  mixes += 1;
                }
      assert.equal(mixes, 640);
    });

    it('a linked value opens the row it is seen in: its own, or the row it is evidence under', () => {
      const facts = [fact('a'), copy('c'), fact('z', { fieldName: 't1.tax_year' })];
      assert.deepEqual(['a', 'c', 'z', 'gone', null].map((one) => rowIdOf(one, facts)), ['a', 'a', 'z', null, null]);
      // an undecided copy under a decided row is its own row
      assert.equal(rowIdOf('c', [fact('a', { status: 'APPROVED' }), copy('c')]), 'c');
    });
  });

  // #926: made-up returns. A blank line keeps its stored fact and is no row; a held line with a
  // value is a row exactly as before.
  describe('a line found blank on the form is not a value to decide (#926)', () => {
    const BLANK_HOLD = 'This tax line is blank on the uploaded form.';
    const lineName = (index: number) => `t1.line_${10000 + index * 100}_made_up`;
    const blank = (index: number, overrides: Partial<LineFact> = {}) =>
      fact(`blank-${index}`, { fieldName: lineName(index), extractedValue: '', extractionState: BLANK_STATE, holdReason: BLANK_HOLD, ...overrides });
    const filled = (index: number, overrides: Partial<LineFact> = {}) => fact(`filled-${index}`, { fieldName: lineName(index), holdReason: null, ...overrides });
    const madeUpReturn = (filledLines: number, heldLines: number, blankLines: number) => [
      ...Array.from({ length: filledLines }, (_, index) => filled(index)),
      ...Array.from({ length: heldLines }, (_, index) => filled(filledLines + index, { holdReason: 'Check the cents.' })),
      ...Array.from({ length: blankLines }, (_, index) => blank(filledLines + heldLines + index)),
    ];
    const withHold = (facts: LineFact[]) => facts.map((one) => ({ ...one, holdReason: one.holdReason ?? null }));
    const counts = (facts: LineFact[]) => {
      const ready = readyOnLines(withHold(facts));
      return { rows: paneRows(withHold(facts)).listed.length, ready: ready.ready.length, held: ready.held.length };
    };

    it('few blank lines, nearly all blank, none blank: only lines with something to decide are rows', () => {
      assert.deepEqual(counts(madeUpReturn(30, 4, 3)), { rows: 34, ready: 30, held: 4 });
      assert.deepEqual(counts(madeUpReturn(2, 1, 180)), { rows: 3, ready: 2, held: 1 });
      assert.deepEqual(counts(madeUpReturn(30, 4, 0)), { rows: 34, ready: 30, held: 4 });
      assert.deepEqual(counts(madeUpReturn(0, 0, 5)), { rows: 0, ready: 0, held: 0 });
    });

    it('control: without the blank state the same facts are rows, held by their stored words', () => {
      const unmarked = madeUpReturn(2, 1, 180).map((one) => ({ ...one, extractionState: null }));
      assert.deepEqual(counts(unmarked), { rows: 183, ready: 2, held: 181 });
    });

    it('whatever the year, and whether the hold words are stored or not', () => {
      for (const valueYear of [null, 2019, 2025]) {
        for (const holdReason of [BLANK_HOLD, null, '']) {
          const facts = [filled(0, { valueYear }), blank(1, { valueYear, holdReason })];
          assert.deepEqual(counts(facts), { rows: 1, ready: 1, held: 0 }, `${valueYear} ${holdReason}`);
        }
      }
    });

    it('NEGATIVE: a blank-state fact with a value, or one somebody decided, is a row like any other', () => {
      assert.equal(isSettledBlank(blank(1)), true);
      assert.equal(isSettledBlank(blank(1, { extractedValue: '12.00' })), false);
      assert.equal(isSettledBlank(blank(1, { extractedValue: ' ' })), true);
      for (const status of ['APPROVED', 'EDITED', 'REJECTED']) assert.equal(isSettledBlank(blank(1, { status, editedValue: status === 'EDITED' ? '5.00' : null })), false, status);
      for (const extractionState of ['present', 'unreadable', 'unchecked', 'checked', 'Blank', '', null, undefined]) {
        assert.equal(isSettledBlank(blank(1, { extractionState })), false, String(extractionState));
      }
      // held with its value: shown, held, never ready
      assert.deepEqual(counts([blank(1, { extractedValue: '12.00' })]), { rows: 1, ready: 0, held: 1 });
      // an unreadable field stays a held row
      assert.deepEqual(counts([blank(1, { extractionState: 'unreadable', holdReason: 'This field could not be read. Check it on the page.' })]), { rows: 1, ready: 0, held: 1 });
    });

    // #1230: a blank is settled only when its stored words just say it is blank; any other reason asks a check
    it('a plain blank stays settled, under each extractor’s own blank sentence or two of them', () => {
      for (const holdReason of [BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD, 'This field is blank on the uploaded form.', `${BLANK_LINE_SENTENCE} ${PAGE_BLANK_HOLD}`, ` ${BLANK_LINE_SENTENCE} `, null, undefined, '']) {
        assert.equal(isSettledBlank(blank(1, { holdReason })), true, String(holdReason));
      }
      for (const sentence of [BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD]) assert.ok(PLAIN_BLANK_HOLDS.includes(sentence), sentence);
    });

    // round 4: one sentence per extractor, and one constant for the form-field one, so none can drift
    it('the plain blank sentences are the extractors’ own, and both form-field readers write the shared one', () => {
      assert.deepEqual(PLAIN_BLANK_HOLDS, [BLANK_LINE_SENTENCE, PAGE_BLANK_HOLD, FIELD_BLANK_SENTENCE]);
      for (const file of ['form-fields.ts', 'native-form-fields.ts']) {
        const source = readFileSync(new URL(`../../extract/${file}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
        assert.match(source, /state === 'blank' \? FIELD_BLANK_SENTENCE : null/, file);
        assert.doesNotMatch(source, /is blank on the uploaded form/, file);
      }
    });

    it('a proven blank (Ticket 4) stays settled: no row, counted nowhere', () => {
      const proven = { ...blank(1, { holdReason: BLANK_LINE_SENTENCE }), sourceMethod: 't1-blank-proof' };
      assert.equal(isSettledBlank(proven), true);
      assert.deepEqual(counts([filled(0), proven]), { rows: 1, ready: 1, held: 0 });
    });

    it('a blank that also asks a check is a held row: the unlisted line number', () => {
      const offList = blank(1, { holdReason: OFF_LIST_BLANK_HOLD });
      assert.equal(isSettledBlank(offList), false);
      assert.deepEqual(counts([filled(0), offList]), { rows: 2, ready: 1, held: 1 });
      // any other reason too, before or after the blank sentence
      for (const holdReason of [`Check the cents. ${BLANK_LINE_SENTENCE}`, `${PAGE_BLANK_HOLD} Check it on the page.`, 'Check it on the page.']) {
        assert.equal(isSettledBlank(blank(1, { holdReason })), false, holdReason);
      }
    });

    it('a value another page prints for a blank line is a row with no answer, held, never folded away', () => {
      const facts = [blank(1), fact('copy', { fieldName: `${lineName(1)}.on_worksheet`, pageNumber: 9, holdReason: null })];
      const rows = lineRows(facts);
      assert.deepEqual(rows.map((row) => [row.fact.id, row.hasAnswer, row.holdWords !== null]), [['copy', false, true]]);
      assert.deepEqual(counts(facts), { rows: 1, ready: 0, held: 1 });
      assert.equal(rowIdOf('blank-1', facts), null);
      assert.deepEqual(copiesApprovedWith(withHold([filled(0)])[0], withHold(facts)), []);
    });
  });
});
