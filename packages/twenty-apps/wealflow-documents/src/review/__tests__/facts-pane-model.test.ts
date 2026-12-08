import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  boxLabel,
  bulkMessage,
  bulkRowCounts,
  displayValue,
  editOutcome,
  editorAfterUnsent,
  editorStartValue,
  factTitle,
  supportingForm,
  factValue,
  factYearLine,
  groupFacts,
  historyLines,
  isSinFact,
  KEYS_HINT_HIDDEN_QUERY,
  lineTag,
  noValuesLine,
  readingProgress,
  listGroups,
  NOTHING_CHANGED,
  paneCounts,
  paneKeyAction,
  readAsLine,
  hasTaxYearRow,
  readTaxYear,
  rowTag,
  rowYearTag,
  showKeysHint,
  shownValue,
  TAX_YEAR_WAIT_WORDS,
  taxYearWaitLine,
  viewerBox,
  viewerPage,
  yearsDiffer,
  type PaneFact,
} from '../facts-pane-model.ts';
import { paneRows } from '../line-rows.ts';

// Synthetic only.
const fact = (id: string, overrides: Partial<PaneFact> = {}): PaneFact => ({
  id,
  fieldName: 't1.line_15000_total_income',
  extractedValue: '52000.00',
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  pageNumber: 2,
  boxX: 0.1,
  boxY: 0.2,
  boxWidth: 0.3,
  boxHeight: 0.05,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  ...overrides,
});

const key = (k: string, overrides = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  targetTag: 'LI',
  targetEditable: false,
  ...overrides,
});

// one line code a line: the SIN scan joins a line's digits
const TOTAL_LINE = '15000';
const SUBTOTAL = '14700';
const FIRST_PART = '14400';
const LAST_PART = '14600';

describe('facts pane model', () => {
  it('names a fact in words, with its line when it has one', () => {
    assert.deepEqual(factTitle('t1.line_15000_total_income'), { name: 'Total income', line: '15000' });
    assert.deepEqual(factTitle('t1.taxpayer_name'), { name: 'Taxpayer name', line: null });
    assert.deepEqual(factTitle(`t1.line_${TOTAL_LINE}`), { name: 'Total income', line: TOTAL_LINE });
    assert.equal(boxLabel(fact('a')), 'Total income, line 15000');
    assert.equal(boxLabel(fact('a', { fieldName: `t1.line_${TOTAL_LINE}` })), `Total income, line ${TOTAL_LINE}`);
  });

  // #818 (PM, 13 Nov): a T1 line is shown by the CRA book's name for its code, whatever name the
  // fact was stored under; a code the book doesn't have is named as before
  it('names a T1 line by the CRA’s line book, from its code', () => {
    assert.deepEqual(factTitle('t1.line_11300_old_age_security_pension'), { name: 'Old age security (OAS) pension', line: '11300' });
    assert.deepEqual(factTitle(`t1.line_${SUBTOTAL}`), { name: `Add lines ${FIRST_PART} to ${LAST_PART}`, line: SUBTOTAL });
    assert.deepEqual(factTitle('t1.line_11300_old_age_security_pension.on_worksheet'), {
      name: 'Old age security (OAS) pension (on a worksheet)',
      line: '11300',
    });
    assert.deepEqual(factTitle('t1.line_61500_provincial_non_refundable_tax_credits'), {
      name: 'Provincial non refundable tax credits',
      line: '61500',
    });
    // control: another form's line of the same number keeps its own name
    assert.deepEqual(factTitle('noa.line_15000_total_income_assessed'), { name: 'Total income assessed', line: '15000' });
  });

  // #818 item 3: a value another page prints beside the line's answer is named by that page's form
  it('names a value kept beside a line’s answer by the form of the page it is on', () => {
    assert.deepEqual(factTitle('t1.line_15000_total_income.on_t2125'), { name: 'Total income (on T2125)', line: '15000' });
    assert.deepEqual(factTitle('t1.line_15000_total_income.on_5010_c'), { name: 'Total income (on 5010-C)', line: '15000' });
    assert.deepEqual(factTitle('t1.line_15000_total_income.on_worksheet'), {
      name: 'Total income (on a worksheet)',
      line: '15000',
    });
    assert.deepEqual(factTitle('t1.line_15000.on_summary'), {
      name: 'Total income (on a summary)',
      line: '15000',
    });
    assert.equal(supportingForm('t1.line_15000_total_income'), null);
    assert.equal(supportingForm('t1.line_15000_total_income.on_other_page'), 'another page');
  });

  it('drops the row_ prefix a NOA row carries when it has no line code', () => {
    assert.deepEqual(factTitle('noa.row_refund_from_this_assessment'), {
      name: 'Refund from this assessment',
      line: null,
    });
    assert.equal(boxLabel(fact('a', { fieldName: 'noa.row_refund_from_this_assessment' })), 'Refund from this assessment');
    // Only the prefix goes: a name that merely starts with "row" keeps it, and so does another family.
    assert.equal(factTitle('noa.rowing_total').name, 'Rowing total');
    assert.equal(factTitle('t1.row_note').name, 'Row note');
    // Upper case input, and NOA names that must not change: coded rows and the fixed fields.
    assert.deepEqual(factTitle('NOA.ROW_REFUND_FROM_THIS_ASSESSMENT'), {
      name: 'Refund from this assessment',
      line: null,
    });
    assert.deepEqual(factTitle('noa.line_15000_total_income'), { name: 'Total income', line: '15000' });
    assert.deepEqual(factTitle('noa.line_15000'), { name: 'Line 15000', line: '15000' });
    assert.equal(factTitle('noa.refund').name, 'Refund');
    assert.equal(lineTag('noa.row_refund_from_this_assessment'), null);
  });

  it('tags the line as a word, never a lone dot and number', () => {
    assert.equal(lineTag('t1.line_12100_interest_income'), 'Line 12100');
    assert.equal(lineTag('t1.taxpayer_name'), null);
    // The name already is the line, so no second tag.
    assert.equal(lineTag('noa.line_15000'), null);
    // #818: a T1 line stored with no name is named by the book, so it keeps its tag
    assert.equal(lineTag('t1.line_15000'), 'Line 15000');
  });

  it('hides the key hint only where the narrow-or-touch query matches', () => {
    const asked: string[] = [];
    const media = (matches: boolean) => (query: string) => {
      asked.push(query);
      return { matches };
    };
    assert.equal(showKeysHint(media(true)), false);
    assert.equal(showKeysHint(media(false)), true);
    assert.deepEqual(asked, [KEYS_HINT_HIDDEN_QUERY, KEYS_HINT_HIDDEN_QUERY]);
    assert.match(KEYS_HINT_HIDDEN_QUERY, /max-width: 479px/);
    // No matchMedia, or one that throws: keep the hint.
    assert.equal(showKeysHint(undefined), true);
    assert.equal(
      showKeysHint(() => {
        throw new Error('no media');
      }),
      true,
    );
  });

  it('labels each list group by its heading and leaves out an empty group', () => {
    const held = fact('b', { holdReason: 'Only on a summary page' });
    const both = listGroups(groupFacts([fact('a'), held]));
    assert.deepEqual(
      both.map((group) => [group.key, group.heading, group.facts.map((item) => item.id)]),
      [
        ['check-first', 'Check these first', ['b']],
        ['values', 'Values', ['a']],
      ],
    );
    assert.deepEqual(listGroups(groupFacts([fact('a')])).map((group) => group.key), ['values']);
    // All held: no empty "Values · 0" heading.
    assert.deepEqual(listGroups(groupFacts([held])).map((group) => group.key), ['check-first']);
  });

  it('shows the advisor’s value once edited, and what was read otherwise', () => {
    assert.equal(shownValue(fact('a', { status: 'EDITED', editedValue: '53000.00' })), '53000.00');
    assert.equal(shownValue(fact('a', { status: 'APPROVED', editedValue: '53000.00' })), '52000.00');
  });

  it('gives the viewer a box only when every part is a fraction inside the page', () => {
    assert.deepEqual(viewerBox(fact('a')), { x: 0.1, y: 0.2, width: 0.3, height: 0.05 });
    assert.equal(viewerBox(fact('a', { boxY: null })), null);
    assert.equal(viewerBox(fact('a', { boxX: 0.8, boxWidth: 0.3 })), null);
    assert.equal(viewerBox(fact('a', { boxWidth: 0 })), null);
    assert.equal(viewerBox(fact('a', { boxX: Number.NaN })), null);
    assert.equal(viewerPage(fact('a', { pageNumber: 0 })), null);
    assert.equal(viewerPage(fact('a', { pageNumber: null })), null);
    assert.equal(viewerPage(fact('a', { pageNumber: 3 })), 3);
  });

  it('puts undecided held values first, and counts ready ones without held ones', () => {
    const facts = [
      fact('a'),
      fact('b', { holdReason: 'Only on a summary page' }),
      fact('c', { status: 'APPROVED', reviewedAt: '2026-11-09T18:05:00.000Z' }),
      fact('d', { status: 'EDITED', holdReason: 'Two readings disagree', reviewedAt: '2026-11-09T18:06:00.000Z' }),
    ];
    const grouped = groupFacts(facts);
    assert.deepEqual(grouped.checkFirst.map((item) => item.id), ['b']);
    assert.deepEqual(grouped.order.map((item) => item.id), ['b', 'a', 'c', 'd']);
    assert.deepEqual(paneCounts(facts), { total: 4, decided: 2, ready: 1 });
  });

  it('counts a decision only with its stamp: a held value whose stamp was cleared stays in Check first', () => {
    const facts = [
      fact('a', { status: 'APPROVED', holdReason: 'Only on a summary page' }),
      fact('b', { status: 'REJECTED', rejectReason: 'Wrong value' }),
    ];
    const grouped = groupFacts(facts);
    assert.deepEqual(grouped.checkFirst.map((item) => item.id), ['a']);
    assert.deepEqual(paneCounts(facts), { total: 2, decided: 0, ready: 0 });
  });

  it('acts on keys only outside text fields and without modifiers', () => {
    assert.equal(paneKeyAction(key('ArrowDown')), 'next');
    assert.equal(paneKeyAction(key('ArrowUp')), 'previous');
    assert.equal(paneKeyAction(key('a')), 'approve');
    assert.equal(paneKeyAction(key('E')), 'edit');
    assert.equal(paneKeyAction(key('Enter')), 'edit');
    assert.equal(paneKeyAction(key('r')), 'reject');
    assert.equal(paneKeyAction(key('a', { targetTag: 'INPUT' })), null);
    assert.equal(paneKeyAction(key('a', { targetEditable: true })), null);
    assert.equal(paneKeyAction(key('a', { metaKey: true })), null);
    assert.equal(paneKeyAction(key('Enter', { targetTag: 'BUTTON' })), null);
    assert.equal(paneKeyAction(key('a', { targetTag: 'BUTTON' })), 'approve');
    assert.equal(paneKeyAction(key('Tab')), null);
    assert.equal(paneKeyAction(key('Escape')), null);
    assert.equal(paneKeyAction(key('PageDown')), null);
  });

  it('takes no decision keys while an editor is open, so typing can never approve or reject', () => {
    const open = { editorOpen: true };
    assert.equal(paneKeyAction(key('a', open)), null);
    assert.equal(paneKeyAction(key('e', open)), null);
    assert.equal(paneKeyAction(key('r', open)), null);
    assert.equal(paneKeyAction(key('Enter', open)), null);
    assert.equal(paneKeyAction(key('ArrowDown', open)), null);
    assert.equal(paneKeyAction(key('Escape', open)), 'close');
    assert.equal(paneKeyAction(key('Escape', { ...open, targetTag: 'BUTTON' })), 'close');
    assert.equal(paneKeyAction(key('a', { editorOpen: false })), 'approve');
  });

  it('ignores a held A, E, R or Enter, so a held key never decides value after value', () => {
    const held = { repeat: true };
    assert.equal(paneKeyAction(key('a', held)), null);
    assert.equal(paneKeyAction(key('A', held)), null);
    assert.equal(paneKeyAction(key('Enter', held)), null);
    assert.equal(paneKeyAction(key('e', held)), null);
    assert.equal(paneKeyAction(key('r', held)), null);
    assert.equal(paneKeyAction(key('a', { ...held, targetTag: 'BUTTON' })), null);
    // R, then Enter held down: the reject opens once, every repeat after it does nothing.
    assert.equal(paneKeyAction(key('r')), 'reject');
    assert.equal(paneKeyAction(key('Enter', held)), null);
    assert.equal(paneKeyAction(key('Enter', { ...held, editorOpen: true })), null);
    // The arrows still repeat, and a fresh press still acts.
    assert.equal(paneKeyAction(key('ArrowDown', held)), 'next');
    assert.equal(paneKeyAction(key('ArrowUp', held)), 'previous');
    assert.equal(paneKeyAction(key('a', { repeat: false })), 'approve');
  });

  it('sends nothing when an edit leaves the value as it was', () => {
    const read = fact('a', { extractedValue: '52000.00' });
    assert.equal(editOutcome('52000.00', read), 'unchanged');
    assert.equal(editOutcome('  52000.00 ', read), 'unchanged');
    assert.equal(editOutcome('', read), 'empty');
    assert.equal(editOutcome('   ', read), 'empty');
    assert.equal(editOutcome('52100.00', read), 'changed');
    const edited = fact('b', { status: 'EDITED', extractedValue: '52000.00', editedValue: '52100.00' });
    assert.equal(editOutcome('52100.00', edited), 'unchanged');
    assert.equal(editOutcome('52000.00', edited), 'changed');
  });

  it('closes the editor after an unchanged save, so the A it asks for approves', () => {
    assert.match(NOTHING_CHANGED, /Press A to approve/);
    const editorOpen = (mode: 'view' | 'edit') => mode !== 'view';
    const modeAfter = editorAfterUnsent('unchanged') === 'close' ? 'view' : 'edit';
    assert.equal(modeAfter, 'view');
    // The list maps the next A to approve; with the editor still open it would be typed into the value.
    assert.equal(paneKeyAction(key('a', { editorOpen: editorOpen(modeAfter) })), 'approve');
    // An empty field keeps the editor open, so the advisor can type a value.
    assert.equal(editorAfterUnsent('empty'), 'stay');
  });

  it('masks the SIN in every place the pane shows a value, unless Show was pressed', () => {
    // Made-up numbers in each shape the reader can store.
    const clear = ['046 454 286', '046-454-286', '046454286'];
    const nineDigitRun = /\d(?:[\s-]?\d){8}/;
    for (const number of clear) {
      const facts = [
        fact('a', { fieldName: 't1.sin', extractedValue: number }),
        fact('b', {
          fieldName: 't1.sin',
          extractedValue: number,
          editedValue: '130 692 544',
          status: 'EDITED',
          reviewedAt: '2026-11-10T20:52:00Z',
          reviewerName: 'Tim Apple',
          readAt: '2026-11-10T20:00:00Z',
        }),
      ];
      for (const sin of facts) {
        const outputs = [
          factValue(sin), // the row and the detail value
          readAsLine(sin), // "Read as" in the detail and in the edit form
          editorStartValue(sin), // what the edit field opens with
          ...historyLines(sin, (iso) => iso.slice(11, 16)),
        ];
        for (const output of outputs) assert.doesNotMatch(output, nineDigitRun, output);
        assert.equal(editorStartValue(sin), '');
        // Show reveals the value for that row.
        assert.match(factValue(sin, true), nineDigitRun);
        assert.match(readAsLine(sin, true), nineDigitRun);
      }
      assert.equal(factValue(facts[0]), '••• ••• 286');
      assert.equal(readAsLine(facts[1]), 'Read as ••• ••• 286');
      assert.equal(factValue(facts[1]), '••• ••• 544');
    }
    assert.equal(factTitle('t1.sin').name, 'SIN');
  });

  it('knows a SIN field by name and leaves every other value in full', () => {
    for (const name of ['t1.sin', 'T1.SIN', 't4.box_sin', 'person.sin.number', 'social_insurance_number']) {
      assert.equal(isSinFact(name), true, name);
    }
    for (const name of ['t1.line_15000_total_income', 't1.sinking_fund', 't2.business_number', 'cousin', 't1.basin']) {
      assert.equal(isSinFact(name), false, name);
    }
    assert.equal(displayValue('46012.45', 't1.line_26000_taxable_income', false), '46012.45');
    assert.equal(factValue(fact('a', { fieldName: 't2.business_number', extractedValue: '123456789' })), '123456789');
    assert.equal(displayValue(null, 't1.sin', false), '');
  });

  it('shows a notice’s kind by its full name, and keeps the stored word for the edit field (#841)', () => {
    const kind = fact('k', { fieldName: 'noa.kind', extractedValue: 'assessment' });
    assert.equal(factValue(kind), 'Notice of assessment (NOA)');
    assert.equal(readAsLine(kind), 'Read as Notice of assessment (NOA)');
    assert.equal(factValue({ ...kind, extractedValue: 'reassessment' }), 'Notice of reassessment (NOA)');
    assert.equal(editorStartValue(kind), 'assessment');
    assert.equal(shownValue(kind), 'assessment');
  });

  it('NEGATIVE: shows any other kind, and the same word in another field, as stored', () => {
    assert.equal(displayValue('Avis de cotisation', 'noa.kind', false), 'Avis de cotisation');
    assert.equal(displayValue('assessment', 't1.kind', false), 'assessment');
    // CR-2's nit on #844: a word an object carries anyway is no kind
    assert.equal(displayValue('constructor', 'noa.kind', false), 'constructor');
    assert.equal(displayValue(null, 'noa.kind', false), '');
  });

  it('says how many were approved and how many held values wait', () => {
    assert.equal(bulkMessage(8, 3), 'Approved 8. 3 held values wait for you.');
    assert.equal(bulkMessage(1, 1), 'Approved 1. 1 held value waits for you.');
    assert.equal(bulkMessage(5, 0), 'Approved 5.');
  });

  it('writes the history newest first, and says when who and when were not confirmed', () => {
    const time = (iso: string) => iso.slice(11, 16);
    assert.deepEqual(
      historyLines(
        fact('a', {
          status: 'EDITED',
          reviewedAt: '2026-11-09T18:05:00.000Z',
          reviewerName: 'Maya Chen',
          readAt: '2026-11-09T17:58:00.000Z',
        }),
        time,
      ),
      ['Edited by Maya Chen, from 52000.00 · 18:05', 'Read by WealFlow · 17:58'],
    );
    assert.deepEqual(historyLines(fact('a', { status: 'APPROVED' }), time), [
      'Approved, but who and when weren’t confirmed. Decide it again.',
    ]);
  });
});

describe('facts pane: the year read for the return, to confirm (#892, the team’s ruling)', () => {
  const taxYear = (overrides: Partial<PaneFact> = {}) => fact('year', { fieldName: 't1.tax_year', extractedValue: '2024', ...overrides });
  const waiting = (valueYearBasis: string | null, overrides: Partial<PaneFact> = {}) => fact('line', { valueYear: null, valueYearBasis, ...overrides });

  it('reads the tax year from the document’s tax year value, approved or not; rejected, unreadable or two that disagree are none', () => {
    assert.equal(readTaxYear([taxYear(), fact('a')]), 2024);
    assert.equal(readTaxYear([taxYear({ status: 'APPROVED' })]), 2024);
    assert.equal(readTaxYear([taxYear({ holdReason: 'Check it on the page.' })]), 2024);
    // an edit is what counts, not what was read
    assert.equal(readTaxYear([taxYear({ status: 'EDITED', editedValue: '2023' })]), 2023);
    assert.equal(readTaxYear([taxYear({ fieldName: 'noa.tax_year' })]), 2024);
    assert.equal(readTaxYear([taxYear(), taxYear({ id: 'again' })]), 2024);
    for (const none of [
      [],
      [fact('a')],
      [taxYear({ status: 'REJECTED' })],
      [taxYear({ extractedValue: '' })],
      [taxYear({ extractedValue: null })],
      [taxYear({ extractedValue: '24' })],
      [taxYear({ extractedValue: '2024-12-31' })],
      [taxYear({ extractedValue: '1899' })],
      // four digits only: nothing a number parser would also take for 2024 or 2000
      [taxYear({ extractedValue: '2024.0' })],
      [taxYear({ extractedValue: '0x7E8' })],
      [taxYear({ extractedValue: '2e3' })],
      [taxYear(), taxYear({ id: 'other', extractedValue: '2023' })],
      // a field that only ends like a tax year is none
      [taxYear({ fieldName: 't1.spouse_tax_year' })],
    ]) {
      assert.equal(readTaxYear(none), null, JSON.stringify(none.map((one) => [one.fieldName, one.status, one.extractedValue])));
    }
    // a rejected one beside a kept one doesn't count
    assert.equal(readTaxYear([taxYear({ status: 'REJECTED', extractedValue: '2023' }), taxYear({ id: 'kept' })]), 2024);
  });

  it('a value waiting for the tax year shows the read year with "to confirm"; a stored year shows with no mark', () => {
    assert.equal(factYearLine(waiting('DOCUMENT'), 2024), 'Year 2024 · to confirm');
    assert.equal(factYearLine(waiting('PRIOR_YEAR'), 2024), 'Year 2023 · to confirm');
    assert.equal(factYearLine(waiting('NEXT_YEAR', { fieldName: 'noa.rrsp_deduction_limit' }), 2024), 'Year 2025 · to confirm');
    // approved: the stored year is the one shown, whatever was read, and the mark is gone
    assert.equal(factYearLine(fact('a', { valueYear: 2024, valueYearBasis: 'DOCUMENT' }), 2024), 'Year 2024');
    assert.equal(factYearLine(fact('a', { valueYear: 2023, valueYearBasis: 'OWN' }), 2024), 'Year 2023');
  });

  it('NEGATIVE: with no tax year read it says to check the tax year, never a bare "No year" and never a year', () => {
    for (const basis of ['DOCUMENT', 'PRIOR_YEAR', 'NEXT_YEAR']) {
      assert.equal(factYearLine(waiting(basis), null), 'Check the tax year first', basis);
      assert.equal(factYearLine(waiting(basis)), 'Check the tax year first', basis);
    }
    // a read year whose year after or before is no year
    assert.equal(factYearLine(waiting('NEXT_YEAR'), 2200), 'Check the tax year first');
    // a tax year row that is there but gives no year (rejected, unreadable, out of range, two that
    // disagree) is one to check; with no row at all there is nothing to check (CR-1's F2 on #893)
    for (const rows of [
      [taxYear({ status: 'REJECTED' })],
      [taxYear({ extractedValue: '' })],
      [taxYear({ extractedValue: '24' })],
      [taxYear({ extractedValue: '1899' })],
      [taxYear(), taxYear({ id: 'other', extractedValue: '2023' })],
    ]) {
      const facts = [waiting('DOCUMENT'), ...rows];
      assert.equal(hasTaxYearRow(facts), true);
      assert.equal(factYearLine(facts[0], readTaxYear(facts), hasTaxYearRow(facts)), 'Check the tax year first');
    }
    for (const rows of [[], [fact('a')], [taxYear({ fieldName: 't1.spouse_tax_year' })]]) {
      const facts = [waiting('DOCUMENT'), ...rows];
      assert.equal(hasTaxYearRow(facts), false);
      for (const basis of ['DOCUMENT', 'PRIOR_YEAR', 'NEXT_YEAR']) {
        assert.equal(factYearLine(waiting(basis), readTaxYear(facts), hasTaxYearRow(facts)), 'No tax year was read', basis);
      }
    }
    // no row to check changes nothing for a stored year, a read year, or a value tied to none
    assert.equal(factYearLine(fact('a', { valueYear: 2024, valueYearBasis: 'DOCUMENT' }), null, false), 'Year 2024');
    assert.equal(factYearLine(waiting('DOCUMENT'), 2024, false), 'Year 2024 · to confirm');
    assert.equal(factYearLine(waiting(null), null, false), 'Not tied to a year');
    assert.equal(factYearLine(waiting('DOCUMENT', { fieldName: 'bank_statement.closing_balance' }), null, false), 'No year');
    // a value that follows no tax year (between two columns, or a printed year lost) takes none from
    // it, and says so: never a bare "No year" on a return (the team’s ruling on #893)
    for (const basis of [null, 'OWN', 'SOMETHING']) {
      assert.equal(factYearLine(waiting(basis), 2024), 'Not tied to a year', String(basis));
      assert.equal(factYearLine(waiting(basis), null), 'Not tied to a year', String(basis));
      assert.equal(rowTag(waiting(basis), true, 2024), 'Line 15000 · Not tied to a year', String(basis));
      assert.equal(rowTag(waiting(basis, { fieldName: 'noa.total_income' }), true, 2024), 'Not tied to a year', String(basis));
    }
    // on a two-year page with no tax year read, a waiting row names no year; its opened line says to check
    assert.equal(rowTag(waiting('DOCUMENT'), true, null), 'Line 15000');
    assert.equal(rowTag(waiting('NEXT_YEAR', { fieldName: 'noa.rrsp_deduction_limit' }), true, null), null);
    // a statement-dated document's rows keep their words
    assert.equal(rowTag(waiting('DOCUMENT', { fieldName: 'bank_statement.closing_balance' }), true, 2024), 'No year');
    // a document whose year is a date, not a tax year, keeps its words
    assert.equal(factYearLine(waiting('DOCUMENT', { fieldName: 'bank_statement.closing_balance' }), 2024), 'No year');
  });

  it('rows tell years apart by the read year too, and say "to confirm" on none of them', () => {
    // every value waits for the one read year: a plain return, no year on any row
    const plain = [waiting('DOCUMENT'), waiting('DOCUMENT', { id: 'b' }), taxYear({ valueYear: null, valueYearBasis: 'DOCUMENT' })];
    assert.equal(yearsDiffer(plain, 2024), false);
    assert.equal(rowTag(plain[0], yearsDiffer(plain, 2024), 2024), 'Line 15000');
    // a two-year page: the waiting rows show the read year, the year-before rows theirs
    const twoYear = [waiting('DOCUMENT'), waiting('PRIOR_YEAR', { id: 'b' }), fact('c', { valueYear: 2022, valueYearBasis: 'OWN' })];
    assert.equal(yearsDiffer(twoYear, 2024), true);
    assert.deepEqual(
      twoYear.map((row) => rowTag(row, true, 2024)),
      ['Line 15000 · 2024', 'Line 15000 · 2023', 'Line 15000 · 2022'],
    );
    // the answers table prints the code in its own column, so the row's grey line is the year alone
    assert.deepEqual(twoYear.map((row) => rowYearTag(row, true, 2024)), ['2024', '2023', '2022']);
    assert.equal(rowYearTag(plain[0], yearsDiffer(plain, 2024), 2024), null);
    // the same year stored on one row and waiting on another is one year
    assert.equal(yearsDiffer([waiting('DOCUMENT'), fact('c', { valueYear: 2024 })], 2024), false);
    // a stored year wins over the read one: a tax year edited and not yet approved moves no row
    assert.equal(rowTag(fact('c', { valueYear: 2023, valueYearBasis: 'DOCUMENT' }), true, 2024), 'Line 15000 · 2023');
    // no tax year read: as before, the year-before row says so
    assert.equal(rowTag(twoYear[1], false, null), 'Line 15000 · Year before');
  });
});

describe('facts pane: the year of each value (#620)', () => {
  const THIS_YEAR = new Date().getUTCFullYear();

  it('NEGATIVE: a value with no year says "No year", never the current year', () => {
    for (const valueYear of [null, undefined, 2024.5, Number.NaN]) {
      // a statement-dated document's words; a return's value says "Not tied to a year" (#892)
      const line = factYearLine(fact('a', { valueYear, fieldName: 'bank_statement.closing_balance' }));
      assert.equal(line, 'No year');
      assert.equal(factYearLine(fact('a', { valueYear })), 'Not tied to a year');
      assert.doesNotMatch(line, new RegExp(String(THIS_YEAR)));
    }
    assert.equal(factYearLine(fact('a', { valueYear: 2024 })), 'Year 2024');
  });

  it('names the year on a row only when the document’s values are not all in one year', () => {
    const plain = [fact('a', { valueYear: 2024 }), fact('b', { valueYear: 2024 })];
    assert.equal(yearsDiffer(plain), false);
    assert.equal(rowTag(plain[0], yearsDiffer(plain)), 'Line 15000');

    const twoYear = [fact('a', { valueYear: 2024 }), fact('b', { valueYear: 2023 }), fact('c', { valueYear: null })];
    assert.equal(yearsDiffer(twoYear), true);
    assert.deepEqual(
      twoYear.map((item) => rowTag(item, true)),
      ['Line 15000 · 2024', 'Line 15000 · 2023', 'Line 15000 · Not tied to a year'],
    );
    assert.equal(rowTag(fact('d', { fieldName: 'noa.total_income', valueYear: 2024 }), true), '2024');
    assert.equal(rowTag(fact('d', { fieldName: 'noa.total_income', valueYear: 2024 }), false), null);
  });

  it('labels the year-before row when no year is known, so the twin lines can be told apart (#642)', () => {
    const noYear = [
      fact('a', { valueYear: null, valueYearBasis: 'DOCUMENT' }),
      fact('b', { valueYear: null, valueYearBasis: 'PRIOR_YEAR' }),
    ];
    // Every row says "No year", so yearsDiffer is false and the plain rule shows nothing.
    assert.equal(yearsDiffer(noYear), false);
    assert.equal(rowTag(noYear[0], false), 'Line 15000');
    assert.equal(rowTag(noYear[1], false), 'Line 15000 · Year before');
    // Also when the page names years elsewhere: "Year before" beats "No year".
    assert.equal(rowTag(noYear[1], true), 'Line 15000 · Year before');
    assert.equal(rowTag(fact('c', { fieldName: 'noa.total_income', valueYear: null, valueYearBasis: 'PRIOR_YEAR' }), false), 'Year before');
  });

  it('NEGATIVE: a known year, or any other basis, never says "Year before"', () => {
    assert.equal(rowTag(fact('a', { valueYear: 2023, valueYearBasis: 'PRIOR_YEAR' }), true), 'Line 15000 · 2023');
    assert.equal(rowTag(fact('b', { valueYear: 2023, valueYearBasis: 'PRIOR_YEAR' }), false), 'Line 15000');
    for (const valueYearBasis of ['DOCUMENT', 'NEXT_YEAR', 'OWN', null, undefined]) {
      assert.equal(rowTag(fact('d', { valueYear: null, valueYearBasis }), false), 'Line 15000');
    }
  });

  it('NEGATIVE: a document with no years at all repeats nothing on its rows', () => {
    const none = [fact('a'), fact('b', { valueYear: null })];
    assert.equal(yearsDiffer(none), false);
  });
});

describe('how far a long reading is (#788)', () => {
  const words = (count: number) => Array.from({ length: count }, (_, index) => ({ label: `page-${index}` }));
  const READING = { status: 'PROCESSING', pagesReadAt: null, pageCount: 50, pageWords: words(13) };

  it('says the pages read so far while the document is being read', () => {
    assert.deepEqual(readingProgress(READING), { pagesRead: 13, pageCount: 50 });
    assert.equal(noValuesLine(readingProgress(READING)), '13 of 50 pages read so far. Values show here once reading finishes.');
    assert.equal(noValuesLine(readingProgress({ ...READING, pageWords: null })), '0 of 50 pages read so far. Values show here once reading finishes.');
  });

  it('keeps today’s line when nothing is being read, or the count is not known', () => {
    const today = 'No values have been read from this document yet. They show here once reading finishes.';
    for (const document of [
      { ...READING, status: 'FAILED' },
      { ...READING, status: 'WAITING_FOR_BUDGET' },
      { ...READING, status: 'UPLOADED' },
      { ...READING, pagesReadAt: '2026-11-12T10:00:00Z' },
      { ...READING, pageCount: null },
      { ...READING, pageCount: 0 },
      { ...READING, pageCount: 'many' },
      {},
    ]) {
      assert.equal(readingProgress(document), null);
      assert.equal(noValuesLine(readingProgress(document)), today);
    }
  });

  it('says "page" for a document of one page', () => {
    const onePage = { ...READING, pageCount: 1, pageWords: words(1) };
    assert.equal(noValuesLine(readingProgress(onePage)), '1 of 1 page read so far. Values show here once reading finishes.');
    assert.equal(noValuesLine(readingProgress({ ...onePage, pageWords: [] })), '0 of 1 page read so far. Values show here once reading finishes.');
  });

  it('never says more pages than the document has', () => {
    assert.deepEqual(readingProgress({ ...READING, pageCount: 5 }), { pagesRead: 5, pageCount: 5 });
  });
});

describe('facts pane: counted by rows, one per line (#891)', () => {
  const stamp = { reviewedAt: '2026-11-15T18:05:00.000Z' };
  const copyOf = (id: string, overrides: Partial<PaneFact> = {}) => fact(id, { fieldName: 't1.line_15000_total_income.on_other_page', pageNumber: 12, ...overrides });
  const other = (id: string, overrides: Partial<PaneFact> = {}) => fact(id, { fieldName: 't1.line_23600_net_income', ...overrides });

  it('a folded copy is not a value to count; a line the pane holds is not ready', () => {
    // one line with its same-amount copy, one plain line
    assert.deepEqual(paneCounts([fact('a'), copyOf('c'), other('z')]), { total: 2, decided: 0, ready: 2 });
    // NEGATIVE: pages disagree: the row is counted, and is not ready
    assert.deepEqual(paneCounts([fact('a'), copyOf('c', { extractedValue: '9.00' }), other('z')]), { total: 2, decided: 0, ready: 1 });
    // NEGATIVE: copies with no answer: a row, not ready
    assert.deepEqual(paneCounts([copyOf('c'), other('z')]), { total: 2, decided: 0, ready: 1 });
    // decided is the row's own decision; a copy left undecided under it is a row of its own, held
    assert.deepEqual(paneCounts([fact('a', { status: 'APPROVED', ...stamp }), copyOf('c'), other('z')]), { total: 3, decided: 1, ready: 1 });
    assert.deepEqual(paneCounts([fact('a', { status: 'APPROVED', ...stamp }), copyOf('c', { status: 'APPROVED', ...stamp }), other('z')]), { total: 2, decided: 1, ready: 1 });
    // NEGATIVE (CR-1 case 2): a differing copy approved earlier holds the undecided answer: not ready
    assert.deepEqual(paneCounts([fact('a'), copyOf('c', { status: 'APPROVED', extractedValue: '9.00', ...stamp }), other('z')]), { total: 2, decided: 0, ready: 1 });
    assert.deepEqual(paneCounts([fact('a'), copyOf('c', { status: 'APPROVED', ...stamp }), other('z')]), { total: 2, decided: 0, ready: 2 });
  });

  it('Approve all’s message counts rows approved and rows still to decide, never the copies', () => {
    const latest = [
      fact('a', { status: 'APPROVED', ...stamp }),
      copyOf('c', { status: 'APPROVED', ...stamp }),
      other('z', { status: 'APPROVED', ...stamp }),
      other('h', { fieldName: 't1.line_26000_taxable_income', holdReason: 'Check it on the page.' }),
    ];
    assert.deepEqual(bulkRowCounts(['a', 'c', 'z'], latest), { approved: 2, waiting: 1, skipped: 0 });
    assert.equal(bulkMessage(2, 1), 'Approved 2. 1 held value waits for you.');
    assert.deepEqual(bulkRowCounts([], latest), { approved: 0, waiting: 1, skipped: 0 });
    // an undecided copy whose row is decided is a row of its own, so it waits too
    assert.deepEqual(bulkRowCounts(['z'], [...latest, copyOf('late', { pageNumber: 30, extractedValue: '9.00' })]), { approved: 1, waiting: 2, skipped: 0 });
    // an undecided copy under an undecided row is that row's evidence: one row waits, not two
    const heldLine = [other('z', { status: 'APPROVED', ...stamp }), fact('a', { holdReason: 'Check it on the page.' }), copyOf('c')];
    assert.deepEqual(bulkRowCounts(['z'], heldLine), { approved: 1, waiting: 1, skipped: 0 });
  });

  // #926: a made-up return with two lines to decide and many blank ones
  it('a line found blank on the form is not counted: not in the total, not decided, not ready, not waiting', () => {
    const blank = (id: string) => fact(id, { fieldName: `t1.line_${id}_made_up`, extractedValue: '', extractionState: 'blank', holdReason: 'This tax line is blank on the uploaded form.' });
    const blanks = Array.from({ length: 40 }, (_, index) => blank(String(20000 + index * 100)));
    const stamp = { status: 'APPROVED', reviewedAt: '2026-11-09T18:05:00.000Z' };
    const facts = [fact('a'), fact('h', { fieldName: 't1.line_23600_net_income', holdReason: 'Check the cents.' }), ...blanks];
    assert.deepEqual(paneCounts(facts), { total: 2, decided: 0, ready: 1 });
    assert.deepEqual(groupFacts(paneRows(facts).listed).order.map((one) => one.id), ['h', 'a']);
    assert.deepEqual(bulkRowCounts(['a'], [{ ...facts[0], ...stamp }, ...facts.slice(1)]), { approved: 1, waiting: 1, skipped: 0 });
    // every value decided: "2 of 2", with the blank lines still stored and undecided
    assert.deepEqual(paneCounts([{ ...facts[0], ...stamp }, { ...facts[1], ...stamp }, ...blanks]), { total: 2, decided: 2, ready: 0 });
    // control: the same facts without the blank state fill the list
    assert.equal(paneCounts(facts.map((one) => ({ ...one, extractionState: null }))).total, 42);
  });
});

describe('facts pane: a tax year not read is said once, at the top (#1085)', () => {
  const line = (id: string, overrides: Partial<PaneFact> = {}) => fact(id, { valueYear: null, valueYearBasis: 'DOCUMENT', ...overrides });
  const taxYear = line('year', { fieldName: 't1.tax_year', extractedValue: '' });
  const twoYears = [line('a', { valueYear: 2024, valueYearBasis: 'OWN' }), line('b', { valueYear: 2025, valueYearBasis: 'OWN' })];

  it('shows when values wait for a tax year that wasn’t read, and their rows show no year', () => {
    const listed = [taxYear, line('c'), ...twoYears];
    assert.equal(taxYearWaitLine(listed, null), TAX_YEAR_WAIT_WORDS);
    assert.equal(readTaxYear(listed), null);
    assert.ok(yearsDiffer(listed, null));
    // the rows' year slot stays empty while the line shows: never the same words on every row
    assert.equal(rowTag(line('c'), true, null), 'Line 15000');
    assert.equal(rowTag(twoYears[0], true, null), 'Line 15000 · 2024');
  });

  it('control: no line once the tax year is read, or when nothing waits for it', () => {
    // read: the rows name the year to confirm
    assert.equal(taxYearWaitLine([taxYear, line('c'), ...twoYears], 2025), null);
    assert.equal(rowTag(line('c'), true, 2025), 'Line 15000 · 2025');
    // every value has its own printed year
    assert.equal(taxYearWaitLine([taxYear, ...twoYears], null), null);
    // the tax year row alone waits on itself: its card already asks for it
    assert.equal(taxYearWaitLine([taxYear], null), null);
    // a statement-dated document follows no tax year
    assert.equal(taxYearWaitLine([line('s', { fieldName: 'bank_statement.closing_balance' })], null), null);
  });
});
