import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CLASSIFIER_VERSION, decideFamily, FAMILY_OF_LABEL, HOLD_BELOW } from '../family.ts';
import { LABEL_IDS } from '../labels.ts';
import { classify } from '../rules.ts';
import { documentPages, titlePage } from './main-pages.ts';

// #521 plan section 6: made-up words for each family, and each way a sort is held.
const T1 = ['T1 Income Tax and Benefit Return', 'Identification', 'Total income 1.00'];
const NOA = ['Notice of assessment', 'Tax year 2024', 'Balance from this assessment 1.00'];
const T2 = ['T2 Corporation Income Tax Return', 'Identification', 'Schedule 100'];

describe('document family from main’s sort (#521)', () => {
  it('maps supported tax labels, each one main has, to a family this app reads', () => {
    assert.deepEqual(FAMILY_OF_LABEL, {
      'personal_tax.t1_return': 'T1',
      'personal_tax.t4_slip': 'TAX_FORM',
      'personal_tax.other_tax_slip': 'TAX_FORM',
      'personal_tax.notice_of_assessment': 'NOA',
      'corporate.t2_return': 'T2',
      'corporate.t2_schedule_50': 'T2',
      'corporate.financial_statement': 'CORPORATE_FINANCIALS',
    });
    for (const label of Object.keys(FAMILY_OF_LABEL)) assert.ok(LABEL_IDS.has(label), label);
  });

  it('holds a sort main calls unsure (ruling 69)', () => {
    assert.equal(HOLD_BELOW, 0.5);
    assert.ok(CLASSIFIER_VERSION.startsWith('rules-v1.5'));
  });

  const sure: Array<[string, string[], string]> = [
    ['a T1', T1, 'T1'],
    ['a T4 slip', ['T4 Statement of Remuneration Paid'], 'TAX_FORM'],
    ['a notice of assessment', NOA, 'NOA'],
    ['a T2', T2, 'T2'],
    ['a Schedule 50 alone (ruling 72)', ['Schedule 50', 'Shareholder Information'], 'T2'],
    ['a company’s financial statements', ['Balance Sheet', 'Notes to the financial statements'], 'CORPORATE_FINANCIALS'],
  ];
  for (const [name, lines, family] of sure) {
    it(`sets the family of ${name}`, () => {
      const decision = decideFamily(documentPages([lines]));
      assert.equal(decision.kind, 'classified', JSON.stringify(decision));
      if (decision.kind === 'classified') {
        assert.equal(decision.family, family);
        assert.ok(decision.confidence >= HOLD_BELOW);
      }
    });
  }

  it('keeps main’s full label beside the family (ruling 73)', () => {
    const decision = decideFamily(documentPages([['Schedule 50', 'Shareholder Information']]));
    assert.equal(decision.label, 'corporate.t2_schedule_50');
  });

  const notOurs: Array<[string, string[]]> = [
    ['a bank statement', ['Chequing Account Statement', 'Opening balance']],
  ];
  for (const [name, lines] of notOurs) {
    it(`holds ${name} as not a type this app reads`, () => {
      const decision = decideFamily(titlePage(lines[0], ...lines.slice(1)));
      assert.deepEqual([decision.kind, decision.kind === 'held' && decision.reason], ['held', 'NOT_SUPPORTED']);
    });
  }

  it('never sets a CRA statement of account to a family (ruling 71)', () => {
    const decision = decideFamily(documentPages([['Statement of Account', 'Canada Revenue Agency', 'Balance 1.00']]));
    assert.equal(decision.kind, 'held');
  });

  it('holds a sort on the bare minimum as unsure, its confidence kept', () => {
    const decision = decideFamily(titlePage('Investment Performance Report', 'Your holdings', 'Market value'));
    assert.deepEqual(decision, { kind: 'held', reason: 'UNSURE', confidence: 0.4, label: 'investment.statement', mixedFromPage: null });
  });

  it('holds a page with nothing to sort by as unsure', () => {
    const decision = decideFamily(titlePage('Pay Statement', 'Net pay 1.00'));
    assert.deepEqual(decision, { kind: 'held', reason: 'UNSURE', confidence: 0, label: 'unknown', mixedFromPage: null });
  });

  it('holds a checklist, whatever it lists', () => {
    const decision = decideFamily(documentPages([['IFA Checklist', 'Notice of Assessment', 'T1 General']]));
    assert.equal(decision.kind === 'held' && decision.reason, 'CHECKLIST');
  });

  it('holds a T1 with a notice of assessment behind it, naming the page the notice starts (ruling 70)', () => {
    const [first, second, notice] = documentPages([T1, ['Summary 1.00'], NOA]);
    // a document starts with its title at the top of its page (#817)
    const titled = notice.words.map((word) => (word.line === 'p3-l1' ? { ...word, boxY: 0.05 } : word));
    const decision = decideFamily([first, second, { ...notice, words: titled }]);
    assert.equal(decision.kind, 'held');
    if (decision.kind === 'held') assert.deepEqual([decision.reason, decision.mixedFromPage], ['MIXED', 3]);
  });

  // M15: only the skip of an unsure page keeps this one document; without it the T1 is held as mixed.
  it('keeps a T1 one document when a later page sorts alone, but only unsurely, as a notice', () => {
    const pages = documentPages([T1, ['We assessed your return', 'Date issued']]);
    const alone = classify([pages[1]]);
    assert.deepEqual([alone.label, alone.confidence < HOLD_BELOW], ['personal_tax.notice_of_assessment', true]);
    const decision = decideFamily(pages);
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
  });

  it('keeps a T1 whose later pages are its own, or a slip of no family, one document', () => {
    const decision = decideFamily(documentPages([T1, ['Schedule 1', 'Federal tax'], ['T4 Statement of Remuneration Paid']]));
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T1']);
  });

  it('keeps a T2 whose Schedule 50 page, after two full pages, sorts alone as one document', () => {
    const decision = decideFamily(documentPages([T2, ['Schedule 1 Net income'], ['Schedule 50', 'Shareholder Information']], [120, 120, 0]));
    assert.deepEqual([decision.kind, decision.kind === 'classified' && decision.family], ['classified', 'T2']);
  });

  // main scores a T2 and its Schedule 50 as two labels, so a short T2 read whole with it lands
  // under 0.5 (15 against 8: 0.467); since #1040 the return's printed title sorts it
  it('sorts a short T2 read whole with its Schedule 50, which main is unsure of, by its title', () => {
    const pages = documentPages([T2, ['Schedule 50', 'Shareholder Information']]);
    assert.deepEqual([classify(pages).label, classify(pages).confidence], ['corporate.t2_return', 0.467]);
    const decision = decideFamily(pages);
    assert.deepEqual(decision, { kind: 'classified', family: 'T2', confidence: 1, label: "marks.T2 (page 1 prints the T2 return's title on the form's first page; pages marked: 1)" });
  });
});
