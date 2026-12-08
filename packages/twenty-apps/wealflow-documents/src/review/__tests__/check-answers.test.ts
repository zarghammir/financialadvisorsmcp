import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  answerRows,
  APPROVE_ALL_TOO_MANY_WORDS,
  APPROVE_ALL_WORDS,
  approveAllTooMany,
  approveAllDoneWords,
  approveRestWords,
  cardKeyTarget,
  cardShowsPage,
  checkCards,
  clientQuestionOpen,
  decidedWords,
  documentTitle,
  fixLabel,
  headerTitle,
  isReviewFinished,
  linesReadTwice,
  lineCrop,
  listActions,
  ON_CARD_WORDS,
  rowDecidedWords,
  rowNeedsCheck,
  sharedFormName,
  tableRows,
  tableYear,
  undecidedFacts,
  withoutFormName,
  onlyCandidate,
  pageBoxScrollBehavior,
  pageBoxScrollTop,
  questionKind,
  reviewSummary,
  saveSureWords,
  summaryWords,
  sureRowsWords,
  toCheckWords,
  yearValueWords,
} from '../check-answers-words.ts';
import { REJECT_REASONS, YEAR_BEFORE_WORDS, type PaneFact } from '../facts-pane-model.ts';
import { MAX_FACTS_PER_REQUEST } from '../review-decision.ts';
import { MAX_SHOWN_IDS } from '../review-limits.ts';
import { copiesApprovedWith, readyOnLines } from '../line-rows.ts';
import { approveAllBody, approveBody, approveReadyBody, editBody, NOT_ON_PAGE_REASON, notOnPageBodies, rejectBody } from '../review-calls.ts';

// Made-up values only.
const LINE = 't1.line_12000_taxable_amount_of_dividends';
const fact = (id: string, overrides: Partial<PaneFact> = {}): PaneFact => ({
  id,
  fieldName: LINE,
  extractedValue: '1250.00',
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
const copy = (id: string, overrides: Partial<PaneFact> = {}) => fact(id, { fieldName: `${LINE}.on_other_page`, pageNumber: 12, ...overrides });
const decided = (status: string, overrides: Partial<PaneFact> = {}) => ({ status, reviewedAt: '2026-11-20T10:00:00Z', ...overrides });

describe('Check answers sends the review route the bodies it always sent', () => {
  it('approve carries the copies approved with the row, as the pane did inline', () => {
    const facts = [fact('a'), copy('c'), copy('other', { extractedValue: '7.00', pageNumber: 30 })];
    assert.deepEqual(approveBody(facts[0], facts), { action: 'approve', factId: 'a', copyIds: copiesApprovedWith(facts[0], facts).map((one) => one.id) });
    // the same-amount copy is approved with it; the one with another amount never is
    assert.deepEqual(approveBody(facts[0], [fact('a'), copy('c')]), { action: 'approve', factId: 'a', copyIds: ['c'] });
    assert.deepEqual(approveBody(fact('a'), [fact('a')]), { action: 'approve', factId: 'a', copyIds: [] });
  });

  it('edit, reject and approve-the-rest keep their fields and nothing else', () => {
    assert.deepEqual(editBody(fact('a'), '1300.00'), { action: 'edit', factId: 'a', value: '1300.00' });
    assert.deepEqual(rejectBody(fact('a'), 'Wrong value'), { action: 'reject', factId: 'a', reason: 'Wrong value' });
    const facts = [fact('a'), fact('held', { fieldName: 't1.line_15000_total_income', holdReason: 'Two amounts on this line.' })];
    assert.deepEqual(approveReadyBody('doc-1', facts), { action: 'approveReady', documentId: 'doc-1', factIds: readyOnLines(facts).ready.map((one) => one.id) });
    assert.deepEqual(approveReadyBody('doc-1', facts).factIds, ['a']);
  });

  it('"It isn’t on the page" sends the reject form’s own reason, which the route already takes', () => {
    assert.equal(NOT_ON_PAGE_REASON, 'Not on this document');
    assert.ok((REJECT_REASONS as readonly string[]).includes(NOT_ON_PAGE_REASON));
    assert.deepEqual(rejectBody(fact('a'), NOT_ON_PAGE_REASON), { action: 'reject', factId: 'a', reason: 'Not on this document' });
  });

  it('"It isn’t on the page" rejects the row’s same-amount copy with it, one sealed reject each', () => {
    const facts = [fact('a'), copy('c')];
    assert.deepEqual(notOnPageBodies(facts[0], facts), [
      { action: 'reject', factId: 'a', reason: 'Not on this document' },
      { action: 'reject', factId: 'c', reason: 'Not on this document' },
    ]);
    // the copies it takes are exactly the ones Approve would
    assert.deepEqual(notOnPageBodies(facts[0], facts).slice(1).map((body) => body.factId), approveBody(facts[0], facts).copyIds);
    assert.deepEqual(notOnPageBodies(fact('a'), [fact('a')]).map((body) => body.factId), ['a']);
  });

  it('NEGATIVE: "It isn’t on the page" never rejects a copy showing another amount, nor one already decided', () => {
    const facts = [fact('a'), copy('other', { extractedValue: '7.00', pageNumber: 30 }), copy('done', { pageNumber: 31, ...decided('APPROVED') })];
    assert.deepEqual(notOnPageBodies(facts[0], facts).map((body) => body.factId), ['a']);
  });

  it('once the row and its copy are not on the page, Approve all no longer lists the copy', () => {
    const notOnPage = decided('REJECTED', { rejectReason: NOT_ON_PAGE_REASON });
    // the row alone rejected: its same-amount copy is left behind as a row of its own, and Approve all takes it
    assert.deepEqual(approveAllBody('doc-1', [fact('a', notOnPage), copy('c')]).factIds, ['c']);
    // rejected with the row, as notOnPageBodies sends it, the copy is never approved
    const rejected = new Set(notOnPageBodies(fact('a'), [fact('a'), copy('c')]).map((body) => body.factId));
    const after = [fact('a'), copy('c')].map((one) => (rejected.has(one.id) ? { ...one, ...notOnPage } : one));
    assert.deepEqual(approveAllBody('doc-1', after).factIds, []);
    // a copy with another amount stays for the advisor to decide on its own row
    const different = [fact('a', notOnPage), copy('other', { extractedValue: '7.00', pageNumber: 30 })];
    assert.deepEqual(approveAllBody('doc-1', different).factIds, ['other']);
  });
});

describe('Check answers shows only the answers the reader wasn’t sure of', () => {
  const listed = [
    fact('ok1'),
    fact('unsure', { holdReason: 'Two amounts on this line.' }),
    fact('ok2', decided('APPROVED')),
    fact('checked', { holdReason: 'Printed under another code.', ...decided('EDITED', { editedValue: '90.00' }) }),
  ];

  it('a card is a held answer, and stays a card once decided', () => {
    assert.deepEqual(checkCards(listed).map((one) => one.id), ['unsure', 'checked']);
    // NEGATIVE: an answer with no hold is never a card, decided or not
    assert.deepEqual(checkCards([fact('ok1'), fact('ok2', decided('APPROVED'))]), []);
    assert.deepEqual(checkCards([fact('blank-hold', { holdReason: '' })]), []);
  });

  it('the header counts what is left to check and what looks right', () => {
    const summary = reviewSummary(listed, 2024, 2);
    assert.deepEqual(summary, { toCheck: 1, cards: 2, lookRight: 2, ready: 2, year: 2024 });
    assert.equal(summaryWords(summary), '1 to check · 2 look right');
    assert.equal(summaryWords({ toCheck: 0, cards: 2, lookRight: 1, ready: 1, year: null }), 'All checked · 1 looks right');
    assert.equal(summaryWords({ toCheck: 0, cards: 0, lookRight: 40, ready: 40, year: null }), 'Nothing to check · 40 look right');
  });

  it('the review is finished only when every card is decided and nothing is left to approve', () => {
    assert.equal(isReviewFinished({ toCheck: 0, cards: 2, lookRight: 3, ready: 0, year: null }), true);
    assert.equal(isReviewFinished({ toCheck: 0, cards: 0, lookRight: 0, ready: 0, year: null }), true);
    // NEGATIVE: a card left, or answers still to approve, or no summary yet
    assert.equal(isReviewFinished({ toCheck: 1, cards: 2, lookRight: 3, ready: 0, year: null }), false);
    assert.equal(isReviewFinished({ toCheck: 0, cards: 2, lookRight: 3, ready: 3, year: null }), false);
    assert.equal(isReviewFinished(null), false);
  });

  it('a key on card B’s buttons decides card B, even while card A is selected', () => {
    const cards = ['a', 'b', 'c'];
    assert.equal(cardKeyTarget('b', 'a', cards), 'b');
    assert.equal(cardKeyTarget(null, 'a', cards), 'a');
    // NEGATIVE: a selection that isn't a card is never decided from the cards
    assert.equal(cardKeyTarget(null, 'not-a-card', cards), null);
    assert.equal(cardKeyTarget(null, null, cards), null);
    assert.equal(cardKeyTarget('gone', 'a', cards), null);
  });

  it('the title names the document and year, then the client once known', () => {
    assert.equal(headerTitle(documentTitle('T1', 2024), 'Maya Lindqvist'), 'T1 2024 · Maya Lindqvist');
    assert.equal(headerTitle(documentTitle('NOA', 2023), null), 'Notice of assessment 2023');
    assert.equal(headerTitle(documentTitle('T2', null), '  '), 'T2');
    assert.equal(documentTitle('SOMETHING_NEW', 2024), 'Document 2024');
    assert.equal(documentTitle(null, null), 'Document');
    assert.equal(questionKind('T1'), 'T1');
    assert.equal(questionKind('NOA'), 'notice of assessment');
    assert.equal(questionKind(undefined), 'document');
  });

  it('the button for the rest says how many it approves', () => {
    assert.equal(approveRestWords(37, 3), 'Approve the other 37');
    assert.equal(approveRestWords(37, 0), 'Approve all 37');
    assert.equal(approveRestWords(0, 3), 'Nothing left to approve');
  });

  it('a decided card says what was decided, in place of its buttons', () => {
    assert.equal(decidedWords(fact('a', decided('APPROVED'))), 'Marked right');
    assert.equal(decidedWords(fact('a', decided('EDITED'))), 'Fixed');
    assert.equal(decidedWords(fact('a', decided('REJECTED', { rejectReason: NOT_ON_PAGE_REASON }))), 'Not on the page');
    assert.equal(decidedWords(fact('a', decided('REJECTED', { rejectReason: 'Wrong value' }))), 'Rejected: Wrong value');
    // NEGATIVE: a status with no stamp is not a decision, so the card keeps its buttons
    assert.equal(decidedWords(fact('a', { status: 'APPROVED', reviewedAt: null })), null);
    assert.equal(decidedWords(fact('a')), null);
  });

  it('Fix asks for an amount when the answer is one', () => {
    assert.equal(fixLabel(fact('a')), 'Right amount');
    assert.equal(fixLabel(fact('a', { extractedValue: '(1,250.00)' })), 'Right amount');
    assert.equal(fixLabel(fact('a', { extractedValue: 'Ontario' })), 'Right value');
    assert.equal(fixLabel(fact('a', { fieldName: 't1.identification.sin', extractedValue: '12345' })), 'Right value');
  });
});

describe('a card’s strip of the page', () => {
  it('runs from the page’s left edge, where the label starts, to just past the amount, centred on it', () => {
    const crop = lineCrop(fact('a', { boxX: 0.7, boxY: 0.4, boxWidth: 0.1, boxHeight: 0.02 }));
    assert.ok(crop !== null);
    assert.equal(crop.left, 0);
    assert.ok(Math.abs(crop.span - 0.82) < 1e-9);
    assert.ok(Math.abs(crop.centre - 0.41) < 1e-9);
    // an amount near the left edge still gets a strip 0.6 of the page wide, never a blown-up sliver
    const left = lineCrop(fact('a', { boxX: 0.01, boxWidth: 0.1 }));
    assert.ok(left !== null && left.left === 0 && Math.abs(left.span - 0.6) < 1e-9);
    // an amount at the right edge ends the strip at the edge, never past it
    const right = lineCrop(fact('a', { boxX: 0.9, boxWidth: 0.1 }));
    assert.ok(right !== null && right.left === 0 && right.span === 1);
  });

  it('#1108 N3: keeps the start of the label in the strip, wherever the amount sits', () => {
    // made-up label starts from 0 to 0.3 of the page; each must sit inside the strip for amounts across the page
    for (const boxX of [0.35, 0.5, 0.69, 0.85]) {
      const crop = lineCrop(fact('a', { boxX, boxWidth: 0.1 }));
      assert.ok(crop !== null);
      for (const labelStart of [0, 0.07, 0.3]) assert.ok(labelStart >= crop.left && labelStart < crop.left + crop.span, `label at ${labelStart}, amount at ${boxX}`);
      assert.ok(boxX + 0.1 <= crop.left + crop.span, `amount at ${boxX} ends inside the strip`);
    }
  });

  it('NEGATIVE: a SIN’s line is never cropped, and no box means no strip', () => {
    assert.equal(lineCrop(fact('a', { fieldName: 't1.identification.sin' })), null);
    assert.equal(lineCrop(fact('a', { fieldName: 'person.social_insurance_number' })), null);
    assert.equal(lineCrop(fact('a', { boxX: null })), null);
    assert.equal(lineCrop(fact('a', { boxWidth: 0 })), null);
  });
});

describe('#1108: every action once per answer', () => {
  const held = { holdReason: 'made-up reason' };
  it('a card’s value is decided on its card, so the full list adds no Approve, Edit or Reject for it', () => {
    assert.deepEqual(listActions(fact('a', held)), { decide: false, showPage: false });
    // a decided card keeps its card (Change), so it still gets none in the list
    assert.deepEqual(listActions(fact('a', { ...held, ...decided('APPROVED') })), { decide: false, showPage: false });
  });

  it('the list keeps Show page for a card that shows none, and for every value with no card', () => {
    assert.equal(cardShowsPage(fact('a', held)), true);
    assert.equal(cardShowsPage(fact('a', { ...held, boxX: null })), false);
    assert.deepEqual(listActions(fact('a', { ...held, boxX: null })), { decide: false, showPage: true });
    assert.deepEqual(listActions(fact('a')), { decide: true, showPage: true });
  });

  it('the list says where an answer with a card is decided', () => {
    assert.equal(ON_CARD_WORDS, 'Decide it on its card above.');
  });

  it('NEGATIVE: no page number means no Show page anywhere', () => {
    assert.equal(cardShowsPage(fact('a', { ...held, pageNumber: null })), false);
    assert.deepEqual(listActions(fact('a', { ...held, pageNumber: null })), { decide: false, showPage: false });
    assert.deepEqual(listActions(fact('a', { pageNumber: null })), { decide: true, showPage: false });
  });
});

describe('whose is it comes first and alone', () => {
  it('only while it can be answered without the values', () => {
    assert.equal(clientQuestionOpen({ state: 'loading', linked: false, needsAnswers: false }), true);
    assert.equal(clientQuestionOpen({ state: 'ready', linked: false, needsAnswers: false }), true);
    // NEGATIVE: a company made only once its name is approved, or values that disagree, keep the values on screen
    assert.equal(clientQuestionOpen({ state: 'ready', linked: false, needsAnswers: true }), false);
    // answered, refused or failed: the answers show
    assert.equal(clientQuestionOpen({ state: 'ready', linked: true, needsAnswers: false }), false);
    assert.equal(clientQuestionOpen({ state: 'refused', linked: false, needsAnswers: false }), false);
    assert.equal(clientQuestionOpen({ state: 'failed', linked: false, needsAnswers: false }), false);
  });

  it('asks Yes / Someone else only about one match, with no one hinted by last name', () => {
    assert.equal(onlyCandidate(['maya'], []), 'maya');
    assert.equal(onlyCandidate(['maya', 'jon'], []), null);
    assert.equal(onlyCandidate([], []), null);
    assert.equal(onlyCandidate(['maya'], ['a hint']), null);
  });

  it('the boxes ask through the actions they already had', () => {
    const person = readFileSync(new URL('../../components/who-is-this-for.tsx', import.meta.url), 'utf8');
    const company = readFileSync(new URL('../../components/which-company.tsx', import.meta.url), 'utf8');
    const review = readFileSync(new URL('../../components/document-review.tsx', import.meta.url), 'utf8');
    // Yes on a person goes through the existing check step; Someone else opens the chooser
    assert.match(person, /onlyCandidate\(matches\.matches, possible\.shown\)/);
    assert.match(person, /clientQuestionOpen\(\{ state: loaded\.kind, linked: step\.kind === 'saved', needsAnswers: false \}\)/);
    assert.match(person, /onClick=\{\(\) => void check\(\{ id: only\.personId, name: only\.displayName \}\)\}/);
    assert.match(person, /onClick=\{\(\) => void check\(person\)\}/);
    // Yes on a company is the same link call the chooser makes
    assert.match(company, /onClick=\{\(\) => void save\(\{ link: only\.companyId \}, only\.companyName, only\.companyId\)\}/);
    assert.match(company, /onClick=\{\(\) => void save\(\{ link: match\.companyId \}, match\.companyName, match\.companyId\)\}/);
    assert.match(company, /needsAnswers: loaded\.kind === 'ready' && \(loaded\.matches\.conflicting\.length > 0 \|\| loaded\.matches\.name === null\)/);
    // the answers hide only while the question is open, and the page is shown on a phone only on request
    assert.match(review, /const answersHidden = Boolean\(documentId\) && ready && questionOpen;/);
    assert.match(review, /data-review-preview/);
    const css = readFileSync(new URL('../../components/check-answers.css', import.meta.url), 'utf8');
    assert.match(css, /@container review \(max-width: 895px\)/);
    assert.match(css, /\[data-review-preview\]\[data-page-open='false'\]\s*\{\s*display: none/);
    // the row hover comes from the theme's look.row.hover through a variable, never a fixed colour
    assert.match(css, /:hover \{[^}]*background: var\(--answers-row-hover\);/);
    assert.doesNotMatch(css, /var\(--t-|#[0-9a-f]{3,8}\b|rgba?\(/i);
    // a phone lifts the details' inline 32px buttons and the History toggle to the touch target
    const phone = css.slice(css.indexOf('@container review (max-width: 895px)'));
    assert.match(phone, /\[data-answers-detail\] \{\s*--answers-control-min-height: 44px;\s*--answers-toggle-padding: 14px;/);
  });

  it('keeps one filled button on the screen: the attached box is secondary until every answer is decided', () => {
    for (const file of ['who-is-this-for.tsx', 'which-company.tsx']) {
      const box = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
      const next = box.indexOf('{nextStepWords(origin)}');
      assert.ok(next > 0, file);
      const upload = box.slice(next - 400, next);
      const open = box.slice(next, next + 400);
      assert.match(upload, /variant=\{reviewFinished \? 'solid' : 'outline'\} color=\{reviewFinished \? 'accent' : 'neutral'\}/, file);
      assert.match(open, /<Button variant="outline" style=\{EDGE\} onClick=\{\(\) => open(Client|Company)\(/, file);
      assert.doesNotMatch(open, /solid|accent/, file);
    }
    const review = readFileSync(new URL('../../components/document-review.tsx', import.meta.url), 'utf8');
    assert.equal(review.match(/reviewFinished=\{isReviewFinished\(summary\)\}/g)?.length, 2);
  });

  it('"Approve the other N" is filled only while it has something to approve', () => {
    const screen = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
    assert.match(screen, /const restIsPrimary = !fixingCard && counts\.ready > 0;/);
    assert.match(screen, /variant=\{restIsPrimary \? 'solid' : 'outline'\} color=\{restIsPrimary \? 'accent' : 'neutral'\}/);
  });

  it('every outline button on the rows, the kept cards and the box carries the pane’s control edge', () => {
    const screen = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
    const outline = screen.match(/<Button variant="outline"[^>]*>/g) ?? [];
    // the kept cards' 8, and a row's Approve, Fix, It isn't on the page and Cancel (11-23)
    // assert.equal(outline.length, 12);
    // #1220: and It's a line reference and It's blank on the page
    // assert.equal(outline.length, 14);
    // walkthrough 11-25: and Change on a decided row
    assert.equal(outline.length, 15);
    // #1228: the space Approve leaves on a row with no amount is kept by a spacer, never a hidden button
    assert.doesNotMatch(screen, /<Button[^>]*(disabled|aria-hidden)[^>]*tabIndex=\{-1\}[^>]*>\s*Approve/);
    for (const button of outline) assert.match(button, /style=\{styles\.edge\}/, button);
    assert.match(screen, /style=\{restIsPrimary \? undefined : styles\.edge\}/);
    assert.match(screen, /edge: \{ borderColor: PANE_COLORS\.controlEdge \}/);
    for (const file of ['who-is-this-for.tsx', 'which-company.tsx']) {
      const box = readFileSync(new URL(`../../components/${file}`, import.meta.url), 'utf8');
      assert.match(box, /const EDGE = \{ borderColor: PANE_COLORS\.controlEdge \};/, file);
      assert.match(box, /style=\{reviewFinished \? undefined : EDGE\}/, file);
    }
  });

  it('on a phone the card and approve buttons are the house touch target', () => {
    const css = readFileSync(new URL('../../components/check-answers.css', import.meta.url), 'utf8');
    assert.match(css, /@container review \(max-width: 895px\) \{[^]*\[data-review-card\] button,\s*\[data-review-rest\] button,\s*\[data-answers-detail\] button \{\s*min-height: 44px;/);
    const screen = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
    assert.match(screen, /<article aria-label=\{cardLabel\} data-review-card /);
    assert.match(screen, /<div style=\{styles\.restBar\} data-review-rest>/);
  });

  it('on a phone the answers scroll with the page, never inside a capped box', () => {
    const review = readFileSync(new URL('../../components/document-review.tsx', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../../components/check-answers.css', import.meta.url), 'utf8');
    assert.match(review, /<section aria-label="Answers" style=\{styles\.values\} data-review-answers>/);
    assert.match(css, /@container review \(max-width: 895px\) \{[^]*\[data-review-answers\] \{\s*max-height: none !important;\s*overflow: visible !important;/);
  });
});

// the request 11-22: one row per answer (code, name, value), only the unsure ones asked about.
describe('owner 11-22: one row per answer', () => {
  const yearOf = (one: PaneFact) => (one.valueYear === null ? null : String(one.valueYear));
  const valueOf = (one: PaneFact) => one.extractedValue ?? '';
  const RRSP = 'noa.rrsp_deduction_limit';

  it('a line read for two years is one row, the years in order, each value named by its year', () => {
    const rows = answerRows([fact('a', { fieldName: RRSP, valueYear: 2025, extractedValue: '2,000' }), fact('b'), fact('c', { fieldName: RRSP, valueYear: 2024, extractedValue: '1,000' })], yearOf);
    assert.deepEqual(rows.map((row) => row.facts.map((one) => one.id)), [['c', 'a'], ['b']]);
    assert.equal(rows[0].id, 'c');
    assert.equal(yearValueWords(rows[0].facts, yearOf, valueOf), '2024: 1,000 · 2025: 2,000');
    assert.equal(yearValueWords(rows[1].facts, yearOf, valueOf), '1250.00');
  });

  it('NEGATIVE: a year missing or repeated keeps a row per value, so two values never share a label', () => {
    const repeated = answerRows([fact('a', { valueYear: 2024 }), fact('b', { valueYear: 2024 })], yearOf);
    assert.deepEqual(repeated.map((row) => row.id), ['a', 'b']);
    const missing = answerRows([fact('a', { valueYear: 2024 }), fact('b')], yearOf);
    assert.deepEqual(missing.map((row) => row.facts.length), [1, 1]);
  });

  it('one value is named by its year only when its line has another year', () => {
    const one = fact('a', { valueYear: 2025, extractedValue: '2,000' });
    assert.equal(yearValueWords([one], yearOf, valueOf), '2,000');
    assert.equal(yearValueWords([one], yearOf, valueOf, true), '2025: 2,000');
    assert.equal(yearValueWords([fact('b')], yearOf, valueOf, true), '1250.00');
  });

  it('a sure value keeps its year when its other year is on a card', () => {
    const held = fact('a', { fieldName: RRSP, valueYear: 2024, extractedValue: '1,000', holdReason: 'unsure' });
    const sure = fact('b', { fieldName: RRSP, valueYear: 2025, extractedValue: '2,000' });
    const listed = [held, sure, fact('c')];
    const [row] = answerRows([sure], yearOf);
    assert.equal(yearValueWords(row.facts, yearOf, valueOf, linesReadTwice(listed).has(row.facts[0].fieldName)), '2025: 2,000');
    assert.deepEqual([...linesReadTwice(listed)], [RRSP]);
  });

  it('a repeated year keeps two rows, each value named by its year', () => {
    const listed = [fact('a', { fieldName: RRSP, valueYear: 2024, extractedValue: '1,000' }), fact('b', { fieldName: RRSP, valueYear: 2024, extractedValue: '1,100' })];
    const rows = answerRows(listed, yearOf);
    const twice = linesReadTwice(listed);
    assert.deepEqual(rows.map((row) => yearValueWords(row.facts, yearOf, valueOf, twice.has(row.facts[0].fieldName))), ['2024: 1,000', '2024: 1,100']);
  });

  it('NEGATIVE: a line read once is not named by year', () => {
    const once = [fact('a', { valueYear: 2025 }),
      fact('b', { fieldName: RRSP, valueYear: 2025 })];
    assert.equal(linesReadTwice(once).size, 0);
  });

  it('the page box jumps with no glide when the reader asks for less motion', () => {
    assert.equal(pageBoxScrollBehavior((query) => ({ matches: query === '(prefers-reduced-motion: reduce)' })), 'auto');
    assert.equal(pageBoxScrollBehavior(() => ({ matches: false })), 'smooth');
    assert.equal(pageBoxScrollBehavior(undefined), 'smooth');
  });

  it('the progress line counts only the answers to check', () => {
    assert.equal(toCheckWords({ toCheck: 5, cards: 7 }), '5 to check');
    assert.equal(toCheckWords({ toCheck: 0, cards: 7 }), 'All checked');
    assert.equal(toCheckWords({ toCheck: 0, cards: 0 }), 'Nothing to check');
    assert.equal(sureRowsWords(1), '1 sure answer');
    assert.equal(sureRowsWords(88), '88 sure answers');
  });

  it('the one sealed save for the sure answers says what it saves, and Done once nothing is left to check', () => {
    assert.equal(saveSureWords(88, 5), 'Save the 88 sure answers to the client');
    assert.equal(saveSureWords(88, 0), 'Done: save the 88 sure answers to the client');
    assert.equal(saveSureWords(1, 0), 'Done: save the 1 sure answer to the client');
    assert.equal(saveSureWords(0, 0), 'Nothing left to save');
  });

  it('centres the line in the page box, and never scrolls above the top of the page', () => {
    // box at 64 on the screen and scrolled 8 down; the line sits 400 below the box's top
    const box = { top: 64 };
    const line = { top: 464, height: 16 };
    const view = 600;
    // the line's centre is 416 down the page, and half the box is 300
    assert.equal(pageBoxScrollTop(8, box, line, view), 116);
    assert.equal(pageBoxScrollTop(0, box, { top: 70, height: 16 }, view), 0);
  });

  it('a click moves only the page box: the page no longer scrolls the whole screen to the line', () => {
    const review = readFileSync(new URL('../../components/document-review.tsx', import.meta.url), 'utf8');
    const live = review.replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(live, /highlightRef\.current\?\.scrollIntoView/);
    assert.match(live, /box\.scrollTo\(\{ top: pageBoxScrollTop\(box\.scrollTop, box\.getBoundingClientRect\(\), mark\.getBoundingClientRect\(\), box\.clientHeight\), behavior: pageBoxScrollBehavior\(globalThis\.matchMedia\?\.bind\(globalThis\)\) \}\);/);
    assert.match(live, /\{isPdf \? <div ref=\{pageBoxRef\} style=\{styles\.pdf\}>/);
    // the old line is kept, commented out
    assert.match(review, /\/\/ const imageScroll = \(\) => highlightRef\.current\?\.scrollIntoView/);
  });

  it('Show page shows only where the page is hidden, a narrow screen; beside the page it would only move the screen', () => {
    const css = readFileSync(new URL('../../components/check-answers.css', import.meta.url), 'utf8');
    const live = css.replace(/\/\*[^]*?\*\//g, '');
    const narrow = live.indexOf('@container review (max-width: 895px)');
    assert.match(live.slice(0, narrow), /\[data-review-show-page\] \{\s*display: none !important;/);
    assert.match(live.slice(narrow), /\[data-review-hide-page\],\s*\[data-review-show-page\] \{\s*display: inline-flex !important;/);
    // owner 11-23: the table is four columns: code, name, amount, then Approve and Fix
    assert.match(live, /\[data-answers-row\] \{\s*display: grid;\s*grid-template-columns: 3\.5rem minmax\(0, 1fr\) minmax\(6\.5rem, max-content\) max-content;\s*grid-template-areas: 'line name amount actions';/);
    assert.match(live, /grid-template-columns: minmax\(0, 1fr\) auto;\s*grid-template-areas: 'name amount' 'line actions';/);
    // an inline Fix puts its fields under Amount and its Save and Cancel under the actions
    assert.match(live, /\[data-answers-row\] > \[data-answers-editing\] > \[data-cell='actions'\] \{ grid-area: actions; justify-self: end; \}/);
    assert.match(live, /\[data-answers-row\] > \[data-answers-editing\] > \[data-cell='amount'\] \{ grid-area: amount; \}/);
    // the Fix buttons wrap under each other rather than squeeze the name column to nothing
    assert.match(live, /\[data-answers-row\] > \[data-answers-editing\] > \[data-cell='actions'\] \{ max-width: 10rem; \}/);
    // on a phone a row's buttons and its Fix field are the house touch target
    assert.match(live.slice(narrow), /\[data-answers-row\] button,\s*\[data-answers-row\] input \{\s*min-height: 44px;/);
  });
});

// the product ruling 11-23: one table beside the page, Approve and Fix on every row, one Approve all.
describe('owner 11-23: one table', () => {
  const yearOf = (one: PaneFact) => (one.valueYear === null ? null : String(one.valueYear));
  const RRSP = 'noa.rrsp_deduction_limit';
  const HELD = 'The amount was read from a faint line.';
  const DONE = { status: 'APPROVED', reviewedAt: '2026-11-23T08:00:00.000Z' } as const;

  it('puts the answers to check first, and a decision never moves a row', () => {
    const listed = [fact('a'), fact('b', { holdReason: HELD }), fact('c')];
    assert.deepEqual(tableRows(listed, yearOf).map((row) => row.id), ['b', 'a', 'c']);
    const decided = [fact('a'), fact('b', { holdReason: HELD, ...DONE }), fact('c')];
    assert.deepEqual(tableRows(decided, yearOf).map((row) => row.id), ['b', 'a', 'c']);
  });

  it('joins a line’s two years in one row, but never a held year with a sure one', () => {
    const both = [fact('a', { fieldName: RRSP, valueYear: 2025 }), fact('b', { fieldName: RRSP, valueYear: 2024 })];
    assert.deepEqual(tableRows(both, yearOf).map((row) => row.facts.map((one) => one.id)), [['b', 'a']]);
    const split = [fact('a', { fieldName: RRSP, valueYear: 2025, holdReason: HELD }), fact('b', { fieldName: RRSP, valueYear: 2024 })];
    assert.deepEqual(tableRows(split, yearOf).map((row) => row.id), ['a', 'b']);
  });

  it('a row has buttons while any year is undecided; a decided row says what was decided', () => {
    const row = { id: 'a', facts: [fact('a', DONE), fact('b')] };
    assert.deepEqual(undecidedFacts(row).map((one) => one.id), ['b']);
    assert.equal(rowDecidedWords([fact('a', DONE)]), 'Approved');
    assert.equal(rowDecidedWords([fact('a', { status: 'EDITED' })]), 'Fixed');
    assert.equal(rowDecidedWords([fact('a', DONE), fact('b', { status: 'EDITED' })]), 'Approved · Fixed');
    // a stamp the guard cleared is undecided again
    assert.equal(undecidedFacts({ id: 'a', facts: [fact('a', { status: 'APPROVED', reviewedAt: null })] }).length, 1);
  });

  it('one Check pill, only on an answer to check that is still undecided', () => {
    assert.equal(rowNeedsCheck({ id: 'a', facts: [fact('a', { holdReason: HELD })] }), true);
    assert.equal(rowNeedsCheck({ id: 'a', facts: [fact('a', { holdReason: HELD, ...DONE })] }), false);
    assert.equal(rowNeedsCheck({ id: 'a', facts: [fact('a')] }), false);
  });

  it('says a form name every row repeats once, as the group heading', () => {
    const names = ['Deduction limit (RRSP deduction limit statement)', 'Unused contributions (RRSP deduction limit statement)'];
    assert.equal(sharedFormName(names), 'RRSP deduction limit statement');
    assert.equal(withoutFormName(names[0], 'RRSP deduction limit statement'), 'Deduction limit');
    assert.equal(withoutFormName(names[0], null), names[0]);
  });

  it('NEGATIVE: a form name only some rows carry, or one row, stays on its row', () => {
    assert.equal(sharedFormName(['Deduction limit (Statement A)', 'Unused contributions (Statement B)']), null);
    assert.equal(sharedFormName(['Deduction limit (Statement A)', 'Unused contributions']), null);
    assert.equal(sharedFormName(['Deduction limit (Statement A)']), null);
  });

  it('a row names a printed year only, never "Not tied to a year"', () => {
    assert.equal(tableYear('2024'), '2024');
    assert.equal(tableYear('Not tied to a year'), null);
    assert.equal(tableYear(null), null);
  });

  it('keeps "Year before" (#642): with no tax year read, it is what tells a line’s two values apart', () => {
    assert.equal(tableYear(YEAR_BEFORE_WORDS), 'Year before');
    const yearBefore = (one: PaneFact) => tableYear(one.id === 'b' ? YEAR_BEFORE_WORDS : null);
    const two = [fact('a', { fieldName: RRSP, valueYear: null }), fact('b', { fieldName: RRSP, valueYear: null })];
    const words = tableRows(two, yearBefore).map((row) => yearValueWords(row.facts, yearBefore, (one) => one.extractedValue ?? '', true));
    assert.notEqual(words[0], words[1]);
    assert.ok(words.some((shown) => shown.startsWith('Year before')));
  });

  it('a value the page does not print: its row says so, and Approve all never takes it', () => {
    const notOnPage = { status: 'REJECTED', reviewedAt: '2026-11-23T08:00:00.000Z', rejectReason: NOT_ON_PAGE_REASON } as const;
    assert.equal(rowDecidedWords([fact('a', notOnPage)]), 'Not on the page');
    assert.equal(rowDecidedWords([fact('a', { ...notOnPage, rejectReason: 'Wrong client' })]), 'Rejected');
    const body = approveAllBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', [fact('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), fact('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { fieldName: RRSP, holdReason: HELD, ...notOnPage })]);
    assert.deepEqual(body.factIds, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
  });

  it('says plainly when Approve all cannot be sent, so it never offers a Retry that fails again', () => {
    assert.equal(MAX_FACTS_PER_REQUEST, 200);
    assert.equal(approveAllTooMany(MAX_FACTS_PER_REQUEST, true), false);
    // assert.equal(approveAllTooMany(MAX_FACTS_PER_REQUEST + 1, true), true);
    // over the cap it goes in parts (approve-all-parts.test.ts); only more ids than a request may list is held
    assert.equal(approveAllTooMany(MAX_FACTS_PER_REQUEST + 1, true), false);
    assert.equal(approveAllTooMany(450, true), false);
    assert.equal(approveAllTooMany(MAX_SHOWN_IDS, true), false);
    assert.equal(approveAllTooMany(MAX_SHOWN_IDS + 1, true), true);
    // a cut-short list is refused by the route whatever its size
    assert.equal(approveAllTooMany(3, false), true);
    assert.equal(APPROVE_ALL_TOO_MANY_WORDS, 'Too many to approve at once — approve some rows first.');
  });

  it('Approve all takes every undecided row, held ones too, and never a SIN row or a decided one', () => {
    const facts = [
      fact('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      fact('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { fieldName: RRSP, holdReason: HELD }),
      fact('cccccccc-cccc-4ccc-8ccc-cccccccccccc', { fieldName: 't1.sin', extractedValue: 'masked' }),
      fact('dddddddd-dddd-4ddd-8ddd-dddddddddddd', { fieldName: 'noa.net_income', ...DONE }),
    ];
    const body = approveAllBody('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', facts);
    assert.equal(body.action, 'approveAll');
    assert.deepEqual(body.factIds, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  });

  it('says what Approve all did, and what still needs its own Approve', () => {
    assert.equal(APPROVE_ALL_WORDS, 'Approve all');
    assert.equal(approveAllDoneWords(10, 0), 'Approved 10.');
    assert.equal(approveAllDoneWords(9, 1), 'Approved 9. 1 still needs its own Approve.');
    assert.equal(approveAllDoneWords(8, 2), 'Approved 8. 2 still need their own Approve.');
  });
});
