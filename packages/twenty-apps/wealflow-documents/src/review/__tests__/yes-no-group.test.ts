import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { ANSWER_NOT_READ, NOT_AN_ANSWER, NOT_ON_LIST, ROW_HOLDS } from '../../extract/t2-rows.ts';
import { checkCards } from '../check-answers-words.ts';
import { REFUSAL_WORDS, type PaneFact } from '../facts-pane-model.ts';
import { editBody } from '../review-calls.ts';
import {
  cardItems,
  isYesNoHold,
  lineDecidedWords,
  MARK_ALL_NO_WORDS,
  markNoButtonWords,
  markNoDoneWords,
  markNoProblemWords,
  markNoProgressWords,
  markNoTargets,
  NO_ANSWER,
  shownCards,
  YES_NO_HOLDS,
  yesNoCountWords,
  yesNoToggleWords,
} from '../yes-no-group.ts';

// Made-up values only.
const NOT_READ = ROW_HOLDS[ANSWER_NOT_READ];
const NUMBER_BESIDE = ROW_HOLDS[NOT_AN_ANSWER];
const fact = (id: string, overrides: Partial<PaneFact> = {}): PaneFact => ({
  id,
  fieldName: `t2.s100_line_${id}`,
  extractedValue: '',
  editedValue: null,
  status: 'PENDING',
  holdReason: NOT_READ,
  reviewRound: null,
  pageNumber: 2,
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
const money = (id: string) => fact(id, { extractedValue: '1250.00', holdReason: 'The amount sits between two columns.' });
const decided = (status: string, overrides: Partial<PaneFact> = {}) => ({ status, reviewedAt: '2026-11-20T10:00:00Z', ...overrides });
const ids = (facts: readonly PaneFact[]) => facts.map((one) => one.id);

describe('a T2’s yes or no questions sit in one folded group', () => {
  it('the group knows the reader’s two holds for a question left empty, word for word', () => {
    assert.deepEqual([...YES_NO_HOLDS].sort(), [NOT_READ, NUMBER_BESIDE].sort());
    assert.ok(isYesNoHold(fact('a')));
    assert.ok(isYesNoHold(fact('b', { holdReason: NUMBER_BESIDE })));
    // a question that carries another hold as well is still a question
    assert.ok(isYesNoHold(fact('c', { holdReason: `${ROW_HOLDS[NOT_ON_LIST]} ${NOT_READ}` })));
    // NEGATIVE: any other hold, or none, stays its own card
    assert.equal(isYesNoHold(money('m')), false);
    assert.equal(isYesNoHold(fact('d', { holdReason: null })), false);
    assert.equal(isYesNoHold(fact('e', { holdReason: 'This line is a yes or no question.' })), false);
  });

  it('the group takes the place of its first line; every other card keeps its place', () => {
    const cards = checkCards([money('m1'), fact('q1'), money('m2'), fact('q2'), fact('q3'), money('m3')]);
    const items = cardItems(cards);
    assert.deepEqual(items.map((item) => (item.kind === 'card' ? item.fact.id : `group:${ids(item.lines).join(',')}`)), ['m1', 'group:q1,q2,q3', 'm2', 'm3']);
    // exactly one group, however many questions
    assert.equal(items.filter((item) => item.kind === 'yesNo').length, 1);
  });

  it('no question, no group', () => {
    const items = cardItems([money('m1'), money('m2')]);
    assert.deepEqual(items.map((item) => item.kind), ['card', 'card']);
    assert.deepEqual(cardItems([]), []);
  });

  it('folded, the lines are out of the keys’ way; open, they follow the group in order', () => {
    const items = cardItems([money('m1'), fact('q1'), money('m2'), fact('q2')]);
    assert.deepEqual(ids(shownCards(items, false)), ['m1', 'm2']);
    assert.deepEqual(ids(shownCards(items, true)), ['m1', 'q1', 'q2', 'm2']);
  });

  it('Mark all as No marks only the lines still undecided, each as No through the edit call', () => {
    const lines = [fact('q1'), fact('q2', decided('EDITED', { editedValue: 'Yes' })), fact('q3', decided('APPROVED')), fact('q4', { status: 'EDITED', reviewedAt: null })];
    assert.deepEqual(ids(markNoTargets(lines)), ['q1', 'q4']);
    assert.equal(NO_ANSWER, 'No');
    assert.deepEqual(editBody(lines[0], NO_ANSWER), { action: 'edit', factId: 'q1', value: 'No' });
    // NEGATIVE: nothing left, nothing to send
    assert.deepEqual(markNoTargets([fact('q2', decided('EDITED', { editedValue: 'Yes' }))]), []);
  });

  it('the group counts its lines and how many are answered', () => {
    assert.equal(yesNoCountWords([fact('q1'), fact('q2')]), '2 lines');
    assert.equal(yesNoCountWords([fact('q1'), fact('q2', decided('EDITED', { editedValue: 'No' }))]), '2 lines · 1 answered');
    assert.equal(yesNoCountWords([fact('q1', decided('EDITED', { editedValue: 'No' }))]), '1 line · all answered');
  });

  it('one button names what it does, then its progress, then Try again after a failure', () => {
    assert.equal(markNoButtonWords(false), MARK_ALL_NO_WORDS);
    assert.equal(MARK_ALL_NO_WORDS, 'Mark all as No');
    assert.equal(markNoButtonWords(true), 'Try again');
    assert.equal(markNoProgressWords({ done: 12, total: 52 }), 'Marking 12 of 52…');
    assert.equal(yesNoToggleWords(false, 52), 'Show the 52 lines');
    assert.equal(yesNoToggleWords(true, 52), 'Hide the lines');
    assert.equal(yesNoToggleWords(false, 1), 'Show the line');
  });

  it('a failure says how far it got and what to do, in plain words', () => {
    assert.equal(markNoProblemWords(0, 52, null), 'Couldn’t mark them. Check your connection, then try again.');
    assert.equal(markNoProblemWords(12, 40, 'not_allowed'), `Marked 12 lines as No, not the other 40. ${REFUSAL_WORDS.not_allowed}`);
    // an unknown code still says something true
    assert.equal(markNoProblemWords(1, 1, 'brand_new'), `Marked 1 line as No, not the other 1. ${REFUSAL_WORDS.not_json}`);
    assert.equal(markNoDoneWords(52), 'Marked 52 lines as No. Show the lines to change one.');
  });

  it('an answered question says Answered; every other decision keeps its words', () => {
    assert.equal(lineDecidedWords(fact('q1', decided('EDITED', { editedValue: 'No' }))), 'Answered');
    assert.equal(lineDecidedWords(fact('q1', decided('APPROVED'))), 'Marked right');
    assert.equal(lineDecidedWords(money('m1')), null);
    assert.equal(lineDecidedWords({ ...money('m1'), ...decided('EDITED', { editedValue: '9.00' }) }), 'Fixed');
  });
});

// The screen can't render under node --test (no JSX), so these read its source.
const source = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
const markAllNo = source.slice(source.indexOf('const markAllNo = async'), source.indexOf('// Only the list and the action row listen'));

describe('the screen’s yes or no group', () => {
  it('renders the group in the cards’ place, folded until opened', () => {
    assert.match(source, /const cardList = useMemo\(\(\) => cardItems\(cards\), \[cards\]\);/);
    assert.match(source, /const shown = useMemo\(\(\) => shownCards\(cardList, yesNoOpen\), \[cardList, yesNoOpen\]\);/);
    assert.match(source, /const \[yesNoOpen, setYesNoOpen\] = useState\(false\);/);
    assert.match(source, /\{cardList\.map\(\(item\) => \(item\.kind === 'card' \? renderCard\(item\.fact\) : renderYesNoGroup\(item\.lines\)\)\)\}/);
    // the toggle says what it hides and is wired to the lines it opens
    assert.match(source, /aria-expanded=\{yesNoOpen\}\s*aria-controls="yes-no-lines"/);
    assert.match(source, /<div id="yes-no-lines" role="group" aria-label=\{YES_NO_TITLE\} hidden=\{!yesNoOpen\} style=\{yesNoOpen \? styles\.cards : undefined\}>\s*\{yesNoOpen && lines\.map\(renderCard\)\}/);
    // the lines are the screen's own cards, beside the group's card and never inside it
    // owner 11-23: the group is kept commented out with the cards, its code split around its own comments
    const group = source
      .slice(source.indexOf('const renderYesNoGroup'), source.indexOf('<div id="yes-no-lines"'))
      .replace(/^ {2}(\/\*|\*\/)\n/gm, '');
    assert.match(group, /<\/Card\.Root>\s*(\{\/\*[^*]*\*\/\}\s*)?$/);
    assert.doesNotMatch(group, /renderCard/);
  });

  it('the keys move through the cards on screen only', () => {
    assert.match(source, /const order = region === 'cards' \? shown : sureOrder;/);
    assert.match(source, /cardKeyTarget\(keyCard\?\.id \?\? null, selectedId, shown\.map\(\(fact\) => fact\.id\)\)/);
    assert.match(source, /region === 'cards' \? shownCards\(cardItems\(checkCards\(rows\)\), yesNoOpen\) : groupFacts\(rows\)\.order/);
    // keys on the group's own buttons never reach the cards' keys
    assert.match(source, /data-yes-no-actions onKeyDown=\{\(event\) => event\.stopPropagation\(\)\}/);
  });

  it('Mark all as No goes through the edit call, one undecided line at a time, and can’t run twice', () => {
    assert.ok(markAllNo.length > 0, 'markAllNo is missing');
    assert.match(markAllNo, /if \(sending \|\| markingNo\.current/);
    assert.match(markAllNo, /markingNo\.current = true;/);
    assert.match(markAllNo, /const targets = markNoTargets\(lines\);/);
    assert.match(markAllNo, /for \(const target of targets\) \{/);
    assert.match(markAllNo, /await sendReview\(editBody\(target, NO_ANSWER\)\)/);
    // a document left mid-run gets nothing more
    assert.match(markAllNo, /answer = await sendReview\(editBody\(target, NO_ANSWER\)\);\s*\} catch \{\s*refusal = null;\s*break;\s*\}\s*if \(currentDocumentId\.current !== submittedFor\) return;/);
    assert.match(markAllNo, /finally \{\s*markingNo\.current = false;\s*setSending\(false\);/);
    // no confirm dialog: each line stays reversible on its own card
    assert.doesNotMatch(source, /confirm\(|openCommandConfirmationModal/);
  });

  it('a failure stays in the group with Try again; a success says how many', () => {
    assert.match(markAllNo, /setMarkNoProblem\(\{ documentId: submittedFor, words: markNoProblemWords\(marked, targets\.length - marked, refusal\) \}\)/);
    assert.match(markAllNo, /setMessage\(\{ text: markNoDoneWords\(marked\), isError: false \}\)/);
    assert.match(source, /<p role="alert" style=\{styles\.errorText\}>\{problem\.words\}<\/p>/);
    assert.match(source, /\{markNoButtonWords\(problem !== null\)\}/);
    // while it runs, the card's own text counts the lines, in full-contrast words
    assert.match(source, /\{markProgress !== null \? \(\s*<p aria-live="polite" style=\{styles\.holdNote\}>\{markNoProgressWords\(markProgress\)\}<\/p>/);
    assert.match(source, /disabled=\{sending\}\s*onClick=\{\(\) => void markAllNo\(lines\)\}/);
  });

  it('Go to its card opens the group first for a folded line', () => {
    assert.match(source, /if \(!yesNoOpen && cards\.some\(\(fact\) => fact\.id === factId && isYesNoHold\(fact\)\)\) \{\s*setYesNoOpen\(true\);\s*focusRetries\.start\(\(\) => \{ if \(focusCard\(factId\)\) stopFocusRetries\(\); \}\);/);
  });

  it('the group’s card is a card the phone lifts to the touch target', () => {
    assert.match(source, /render=\{<section aria-labelledby="yes-no-title" data-review-card data-yes-no-group \/>\}/);
  });
});
