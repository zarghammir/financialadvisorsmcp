import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { approvedValue } from '../../person-from-documents/approved-person-values.ts';
import { canChange, CHANGE_WORDS, openFacts, reopenRow, rowDecidedWords, settleRow, undecidedFacts, yearsToApprove, type AnswerRow } from '../check-answers-words.ts';
import { editOutcome, editorStartValue, shownValue, type PaneFact } from '../facts-pane-model.ts';
import { approvesNothing } from '../held-facts.ts';
import { paneRows } from '../line-rows.ts';
import { approveBody, editBody } from '../review-calls.ts';
import { decideReview, type ReviewAction } from '../review-decision.ts';

// walkthrough 11-25: a Fixed or Approved row had lost its buttons since the one-table redesign
// (bfd303fd4). Change opens it again for Approve and Fix; the new decision is the same request as a
// first one. The pane can't render under node --test, so the flow runs on the rules it calls, and the
// last tests read its source, without comments, as facts-review-markup.test.ts does.

// Made-up values only.
const LINE = 't1.line_23600_net_income';
const fact = (id: string, overrides: Partial<PaneFact> = {}): PaneFact => ({
  id,
  fieldName: LINE,
  extractedValue: '48500.00',
  editedValue: null,
  status: 'PENDING',
  holdReason: null,
  reviewRound: null,
  pageNumber: 3,
  boxX: 0.7,
  boxY: 0.4,
  boxWidth: 0.1,
  boxHeight: 0.02,
  rejectReason: null,
  reviewedAt: null,
  reviewerName: null,
  readAt: null,
  valueYear: null,
  valueYearBasis: 'DOCUMENT',
  ...overrides,
});
const DECIDED_AT = '2026-11-24T10:00:00Z';

describe('Change on a decided row (walkthrough 11-25)', () => {
  it('decide a row, press Change, Fix it with a new value: the new decision is sent as a first one is', () => {
    // 1. the row is decided: Fixed to 48,500.50, so no Approve or Fix shows on it
    const fixed = fact('a', { status: 'EDITED', editedValue: '48500.50', reviewedAt: DECIDED_AT });
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [fixed] };
    let reopened: ReadonlySet<string> = new Set();
    assert.equal(rowDecidedWords(row.facts), 'Fixed');
    assert.deepEqual(openFacts(row, reopened), []);
    assert.deepEqual(openFacts(row, reopened), undecidedFacts(row));

    // 2. Change opens the row again: its year is open for Approve and Fix
    reopened = reopenRow(reopened, row);
    assert.deepEqual(openFacts(row, reopened).map((one) => one.id), ['a']);

    // 3. Fix starts from what is shown now, and a new value is a change to send
    assert.equal(editorStartValue(fixed), '48500.50');
    assert.equal(editOutcome('48700.00', fixed), 'changed');
    assert.equal(editOutcome('48500.50', fixed), 'unchanged');

    // 4. the request is the same edit body a first decision sends: no new action, no new field
    const sent = editBody(openFacts(row, reopened)[0], '48700.00');
    assert.deepEqual(sent, { action: 'edit', factId: 'a', value: '48700.00' });
    assert.deepEqual(sent, editBody(fact('a'), '48700.00'));

    // 5. once it lands the row closes again, with its new decision's words
    reopened = settleRow(reopened, row);
    assert.equal(reopened.size, 0);
    assert.deepEqual(openFacts(row, reopened), []);
  });

  // CR-2 P1 on PR 1262: this pinned a plain approve for a Fixed year, which put the read value back
  // it('Approve on an opened Fixed row sends the approve a first decision sends', () => {
  //   const fixed = fact('a', { status: 'EDITED', editedValue: '48500.50', reviewedAt: DECIDED_AT });
  //   const row: AnswerRow<PaneFact> = { id: 'a', facts: [fixed] };
  //   const open = openFacts(row, reopenRow(new Set(), row));
  //   assert.deepEqual(yearsToApprove(open).map((one) => one.id), ['a']);
  //   assert.deepEqual(approveBody(yearsToApprove(open)[0], [fixed]), approveBody(fact('a'), [fact('a')]));
  // });
  it('Approve on an opened Fixed row sends nothing: the Fixed value is approved already', () => {
    const fixed = fact('a', { status: 'EDITED', editedValue: '48500.50', reviewedAt: DECIDED_AT });
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [fixed] };
    assert.deepEqual(yearsToApprove(openFacts(row, reopenRow(new Set(), row))), []);
  });

  it('Approve on an opened row that was rejected sends the approve a first decision sends', () => {
    const rejected = fact('a', { status: 'REJECTED', rejectReason: 'Not on this document', reviewedAt: DECIDED_AT });
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [rejected] };
    const open = openFacts(row, reopenRow(new Set(), row));
    assert.deepEqual(yearsToApprove(open).map((one) => one.id), ['a']);
    assert.deepEqual(approveBody(yearsToApprove(open)[0], [rejected]), approveBody(fact('a'), [fact('a')]));
  });

  it('an opened row that was Approved sends nothing again for Approve; it stays as it was', () => {
    const approved = fact('a', { status: 'APPROVED', reviewedAt: DECIDED_AT });
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [approved] };
    assert.deepEqual(yearsToApprove(openFacts(row, reopenRow(new Set(), row))), []);
  });

  it('a line’s two years open and close together, and another row is never touched', () => {
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [fact('a', { status: 'APPROVED', reviewedAt: DECIDED_AT }), fact('b', { status: 'EDITED', editedValue: '7.00', reviewedAt: DECIDED_AT })] };
    const other: AnswerRow<PaneFact> = { id: 'c', facts: [fact('c', { status: 'APPROVED', reviewedAt: DECIDED_AT })] };
    let reopened = reopenRow(reopenRow(new Set(), row), other);
    assert.deepEqual(openFacts(row, reopened).map((one) => one.id), ['a', 'b']);
    // only the year not approved already is sent for Approve
    // assert.deepEqual(yearsToApprove(openFacts(row, reopened)).map((one) => one.id), ['b']);
    // CR-2 P1: an Approved year and a Fixed year are both approved already, so nothing is sent
    assert.deepEqual(yearsToApprove(openFacts(row, reopened)), []);
    reopened = settleRow(reopened, row);
    assert.deepEqual([...reopened], ['c']);
    // settling a row that was never opened keeps the same set
    assert.equal(settleRow(reopened, row), reopened);
  });

  it('an undecided row is open with or without Change', () => {
    const row: AnswerRow<PaneFact> = { id: 'a', facts: [fact('a'), fact('b', { status: 'APPROVED', reviewedAt: DECIDED_AT })] };
    assert.deepEqual(openFacts(row, new Set()).map((one) => one.id), ['a']);
  });
});

const source = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
const live = source
  .replace(/\{\/\*[^]*?\*\/\}/g, '')
  .replace(/^\s*\/\*[^]*?^\s*\*\/$/gm, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('the pane wires Change in (walkthrough 11-25)', () => {
  it('a decided row shows what was decided, then one bordered Change button, the app’s own Button', () => {
    const row = live.slice(live.indexOf('const renderTableRow'), live.indexOf('const selectedRow'));
    assert.match(
      row,
      /<span style=\{styles\.decidedWords\}><IconCheck size=\{16\} aria-hidden \/> \{rowDecidedWords\(row\.facts\)\}<\/span>\s*\{canChange\(row, foldedUnder\) && \(\s*<Button variant="outline" size="sm" style=\{styles\.edge\} disabled=\{sending\} aria-label=\{`\$\{CHANGE_WORDS\} \$\{name\}`\} onClick=\{\(event\) => \{ event\.stopPropagation\(\); changeRow\(row\); \}\}>\s*\{CHANGE_WORDS\}\s*<\/Button>/,
    );
    assert.equal(CHANGE_WORDS, 'Change');
    // Change is once per row, only where Approve and Fix are not
    assert.equal(row.match(/changeRow\(row\)/g)?.length, 1);
    assert.match(row, /const open = openFacts\(row, reopened\);/);
  });

  it('Change opens the row; Approve, Fix, its Save and its settle buttons all read the opened years', () => {
    assert.match(live, /const \[reopened, setReopened\] = useState<ReadonlySet<string>>\(new Set\(\)\);/);
    assert.match(live, /const changeRow = \(row: AnswerRow<PaneFact>\) => \{\s*choose\(row\.id\);\s*setReopened\(\(current\) => reopenRow\(current, row\)\);/);
    for (const name of ['approveRow', 'fixRow', 'saveYears', 'notOnPage', 'resolveRow', 'renderRowFix']) {
      const start = live.indexOf(`const ${name} = `);
      assert.ok(start >= 0, name);
      assert.match(live.slice(start, start + 600), /openFacts\(row, reopened\)/, name);
    }
    // nothing live still reads only the undecided years
    assert.doesNotMatch(live, /undecidedFacts\(/);
    // a decision that lands closes its row again, one at a time or several in turn
    assert.match(live, /const settle = \(factId: string\) => \{\s*const row = rowOf\(factId\);/);
    assert.match(live, /setMode\('view'\);\s*for \(const id of decidedIds\) settle\(id\);/);
  });

  it('the requests are the ones a first decision sends: no new body builder', () => {
    assert.doesNotMatch(live, /action: '/);
  });
});

// CR-2 P1 on PR 1262: what is STORED after Change, run through the server's own decision. The pane's
// Approve is played as approveRow plays it: the opened years with an amount, then yearsToApprove.
const KEY = 'k'.repeat(32);
const ADVISOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-11-24T18:00:00.000Z');
type Stored = PaneFact & { reviewSeal?: string | null; reviewedById?: string | null };
const decide = (stored: Stored, action: ReviewAction): Stored => ({ ...stored, ...decideReview({ fact: stored, action, actorId: ADVISOR, now: NOW, sealKey: KEY }) });
const pressApprove = (stored: Stored[], reopened: ReadonlySet<string>): Stored[] => {
  const row: AnswerRow<Stored> = { id: stored[0].id, facts: stored };
  const sent = new Set(yearsToApprove(openFacts(row, reopened).filter((one) => !approvesNothing(one))).map((one) => one.id));
  return stored.map((one) => (sent.has(one.id) ? decide(one, { kind: 'approve' }) : one));
};
const values = (stored: readonly Stored[]) => stored.map((one) => ({ status: one.status, shown: shownValue(one), approved: approvedValue(one, KEY) }));

describe('after Change, Approve keeps the value the advisor typed (CR-2 P1, server path)', () => {
  it('a line read once: Fixed to a new value, Change, Approve: stored, shown and approved stay the typed value', () => {
    const fixed = decide(fact('a', { extractedValue: '48500.00' }), { kind: 'edit', value: '48700.00' });
    assert.deepEqual(values([fixed]), [{ status: 'EDITED', shown: '48700.00', approved: '48700.00' }]);
    const after = pressApprove([fixed], reopenRow(new Set(), { id: 'a', facts: [fixed] }));
    assert.deepEqual(values(after), [{ status: 'EDITED', shown: '48700.00', approved: '48700.00' }]);
    // NEGATIVE, why it is never sent: the server stores a plain approve as the value read
    assert.deepEqual(values([decide(fixed, { kind: 'approve' })]), [{ status: 'APPROVED', shown: '48500.00', approved: '48500.00' }]);
  });

  it('a line with two years: one Approved, one Fixed; Change, Approve: both stay as decided', () => {
    const approved = decide(fact('a', { extractedValue: '1200.00', valueYear: 2023 }), { kind: 'approve' });
    const fixed = decide(fact('b', { extractedValue: '48500.00', valueYear: 2024 }), { kind: 'edit', value: '48700.00' });
    const after = pressApprove([approved, fixed], reopenRow(new Set(), { id: 'a', facts: [approved, fixed] }));
    assert.deepEqual(values(after), [
      { status: 'APPROVED', shown: '1200.00', approved: '1200.00' },
      { status: 'EDITED', shown: '48700.00', approved: '48700.00' },
    ]);
  });

  it('a line with two years: one rejected, one Fixed; Approve takes only the rejected year, the Fixed one keeps its value', () => {
    const rejected = decide(fact('a', { extractedValue: '1200.00', valueYear: 2023 }), { kind: 'reject', reason: 'Not on this document' });
    const fixed = decide(fact('b', { extractedValue: '48500.00', valueYear: 2024 }), { kind: 'edit', value: '48700.00' });
    const after = pressApprove([rejected, fixed], reopenRow(new Set(), { id: 'a', facts: [rejected, fixed] }));
    assert.deepEqual(values(after), [
      { status: 'APPROVED', shown: '1200.00', approved: '1200.00' },
      { status: 'EDITED', shown: '48700.00', approved: '48700.00' },
    ]);
  });

  it('Fix after Change stores the new value; Fix with the value read goes back to it as Approved', () => {
    const fixed = decide(fact('a', { extractedValue: '48500.00' }), { kind: 'edit', value: '48700.00' });
    assert.deepEqual(values([decide(fixed, { kind: 'edit', value: '48900.00' })]), [{ status: 'EDITED', shown: '48900.00', approved: '48900.00' }]);
    assert.deepEqual(values([decide(fixed, { kind: 'edit', value: '48500.00' })]), [{ status: 'APPROVED', shown: '48500.00', approved: '48500.00' }]);
  });
});

// CR-2 P2 on PR 1262: a new decision goes to the row only, so a row whose copies on other pages were
// decided with it has no Change for now. The copies' own re-decision comes later.
describe('no Change while a copy on another page holds the old decision (CR-2 P2)', () => {
  const COPY = `${LINE}.on_other_page`;
  const rowOf = (facts: PaneFact[]) => {
    const { listed, foldedUnder } = paneRows(facts);
    return { row: { id: listed[0].id, facts: [listed[0]] }, foldedUnder };
  };
  it('a row approved with its same-amount copy: the copy is decided, so no Change', () => {
    const { row, foldedUnder } = rowOf([fact('a', { status: 'APPROVED', reviewedAt: DECIDED_AT }), fact('c', { fieldName: COPY, pageNumber: 12, status: 'APPROVED', reviewedAt: DECIDED_AT })]);
    assert.equal(foldedUnder.get('a')?.length, 1);
    assert.equal(canChange(row, foldedUnder), false);
  });
  it('a copy still undecided, or no copy at all: Change shows', () => {
    // a copy left undecided after its row was decided is its own row (line-rows.ts leftBehind), never folded
    const pending = rowOf([fact('a', { status: 'APPROVED', reviewedAt: DECIDED_AT }), fact('c', { fieldName: COPY, pageNumber: 12 })]);
    assert.equal(pending.foldedUnder.get('a'), undefined);
    assert.equal(canChange(pending.row, pending.foldedUnder), true);
    const alone = rowOf([fact('a', { status: 'EDITED', editedValue: '48700.00', reviewedAt: DECIDED_AT })]);
    assert.equal(canChange(alone.row, alone.foldedUnder), true);
  });
  it('the pane shows Change only when canChange says so', () => {
    const row = live.slice(live.indexOf('const renderTableRow'), live.indexOf('const selectedRow'));
    assert.match(row, /\{canChange\(row, foldedUnder\) && \(\s*<Button variant="outline"[^]*?changeRow\(row\)/);
    assert.match(live, /const \{ listed, foldedUnder \} = useMemo\(\(\) => paneRows\(facts\), \[facts\]\);/);
  });
});
