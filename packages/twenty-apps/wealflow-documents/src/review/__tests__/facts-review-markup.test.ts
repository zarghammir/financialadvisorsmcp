import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// The pane can't render under node --test (no JSX), so these read its source for the ARIA shape.
const source = readFileSync(
  new URL('../../components/facts-review.front-component.tsx', import.meta.url),
  'utf8',
);
// The the product rule is to comment out, never delete: what the screen draws is the source without its comments.
const live = source
  .replace(/\{\/\*[^]*?\*\/\}/g, '')
  .replace(/^\s*\/\*[^]*?^\s*\*\/$/gm, '')
  .replace(/^\s*\/\/.*$/gm, '');

// where the table's part of the screen starts: its container, right after the pane's return
const TABLE_PART = /<div style=\{styles\.container\}>\s*<div style=\{styles\.all\}>/;

describe('review pane markup', () => {
  it('owner 11-23: one table, each row its code, printed name, amount, then Approve and Fix', () => {
    assert.match(live, /<div\s+ref=\{listRef\}\s+role="grid"\s+aria-label="Answers"/);
    // a header row, the shared form name's row, and one row per answer: nothing else is a row
    assert.equal(live.match(/role="row"/g)?.length, 3);
    assert.deepEqual([...live.matchAll(/<span role="columnheader" data-cell="([a-z]+)"/g)].map((match) => match[1]), ['line', 'name', 'amount', 'actions']);
    assert.match(live, /data-cell="amount" style=\{styles\.headAmount\}>Amount<\/span>/);
    const row = live.slice(live.indexOf('const renderTableRow'), live.indexOf('const selectedRow'));
    assert.deepEqual([...row.matchAll(/<span role="gridcell" data-cell="([a-z]+)"/g)].map((match) => match[1]), ['line', 'name', 'amount', 'actions']);
    assert.match(row, /data-cell="line" style=\{styles\.rowCode\}>\{line \?\? ''\}<\/span>/);
    assert.match(row, /const name = withoutFormName\(paneTitle\(row\.facts\[0\]\)\.name, formName\);/);
    // a line's two years in one Amount cell, each named by its year; a line read once shows the value only
    assert.match(row, /<span role="gridcell" data-cell="amount" style=\{styles\.rowValue\}>\{yearValueWords\(row\.facts, yearOf, valueOf, linesWithYears\.has\(row\.facts\[0\]\.fieldName\)\)\}<\/span>/);
    assert.match(live, /const linesWithYears = useMemo\(\(\) => linesReadTwice\(listed\), \[listed\]\);/);
    assert.match(live, /const answerTable = useMemo\(\(\) => tableRows\(listed, yearOf\), \[listed, readYear\]\);/);
    assert.match(live, /\{answerTable\.map\(renderTableRow\)\}/);
    assert.match(live, /const order = region === 'cards' \? shown : tableOrder;/);
    // an undecided row has Approve and Fix; a decided one says what was decided in their place
    // assert.match(row, /\{open\.length > 0 \? \(\s*<>\s*<Button[^>]*onClick=\{\(event\) => \{ event\.stopPropagation\(\); approveRow\(row\); \}\}>\s*Approve\s*<\/Button>\s*<Button[^>]*onClick=\{\(event\) => \{ event\.stopPropagation\(\); fixRow\(row\); \}\}>\s*Fix\s*<\/Button>/);
    // #1220: Approve shows only while a year still to decide has an amount read; Fix always does
    assert.match(row, /\{open\.length > 0 \? \(\s*<>\s*\{open\.some\(\(fact\) => !approvesNothing\(fact\)\) && \(\s*<Button[^>]*onClick=\{\(event\) => \{ event\.stopPropagation\(\); approveRow\(row\); \}\}>\s*Approve\s*<\/Button>\s*\)\}\s*<Button[^>]*onClick=\{\(event\) => \{ event\.stopPropagation\(\); fixRow\(row\); \}\}>\s*Fix\s*<\/Button>/);
    assert.match(row, /<IconCheck size=\{16\} aria-hidden \/> \{rowDecidedWords\(row\.facts\)\}/);
    // one small pill at most, only on an answer to check
    assert.equal(row.match(/pillStyle\(/g)?.length, 1);
    assert.match(row, /\{check && <span style=\{pillStyle\(look\.status\.needsReview\)\}>\{CHECK_PILL_WORDS\}<\/span>\}/);
    // the form name every row repeats is said once, as its own row
    assert.match(live, /const formName = useMemo\(\(\) => sharedFormName\(answerTable\.map\(\(row\) => paneTitle\(row\.facts\[0\]\)\.name\)\), \[answerTable\]\);/);
    assert.match(live, /\{formName !== null && \(\s*<div role="row" data-answers-group style=\{styles\.groupRow\}>\s*<span role="gridcell" aria-colspan=\{4\}>\{formName\}<\/span>/);
    assert.doesNotMatch(live, /role="(listbox|option|presentation)"/);
    for (const gone of [/statusTag\(/, /IconPencil/, /renderDetail\(/, /alsoOn/, /renderRow\b/, /renderCard\(/, /renderSureRow/, /renderFixForm/, /renderCrop|<img/]) assert.doesNotMatch(live, gone);
  });

  it('owner 11-23: a click on a row moves the page on the left to it, and nothing else; its buttons never also pick the row', () => {
    const row = live.slice(live.indexOf('const renderTableRow'), live.indexOf('const selectedRow'));
    assert.match(row, /onClick=\{\(\) => \{\s*choose\(row\.id\);\s*listRef\.current\?\.focus\(\);\s*\}\}/);
    // Approve's and Fix's clicks, and keys on them, stay theirs
    // assert.equal(row.match(/event\.stopPropagation\(\)/g)?.length, 3);
    // walkthrough 11-25: Change's click stays its own too
    assert.equal(row.match(/event\.stopPropagation\(\)/g)?.length, 4);
    assert.match(live, /const sourcePage = facts\.find\(\(fact\) => fact\.id === factId\)\?\.pageNumber;\s*if \(sourcePage != null && sourcePage > 0\) onSelectPage\(sourcePage\);/);
    assert.doesNotMatch(live, /showPage|navigate\(|window\.location|href=/);
  });

  it('owner 11-23: Fix edits in its row: a field per year still to decide, Save and Cancel; a SIN field opens empty', () => {
    const fix = live.slice(live.indexOf('const renderRowFix'), live.indexOf('const renderTableRow'));
    assert.match(fix, /<span role="gridcell" data-cell="amount" style=\{styles\.rowFixFields\}>/);
    assert.match(fix, /<Button type="submit" variant="solid" color="accent" size="sm" disabled=\{sending\} onFocus=\{stopFocusRetries\}>Save<\/Button>/);
    assert.match(fix, /onClick=\{cancelEditor\}>Cancel<\/Button>/);
    assert.match(fix, /onSubmit=\{\(\) => onEditorSubmit\(\(\) => \(years \? saveYears\(row\) : saveEdit\(\)\)\)\}/);
    // keys typed in the field never reach the table's keys, and a click in it never picks the row again
    assert.match(fix, /onClick=\{\(event\) => event\.stopPropagation\(\)\}\s*onKeyDown=\{\(event\) => \{\s*event\.stopPropagation\(\);\s*onEditorKeyDown\(event\);/);
    assert.match(fix, /<label htmlFor=\{inputId\}/);
    assert.doesNotMatch(fix, /\.(extractedValue|editedValue)/);
    const fixRow = live.slice(live.indexOf('const fixRow'), live.indexOf('const saveYears'));
    assert.match(fixRow, /setYearDrafts\(Object\.fromEntries\(open\.map\(\(fact\) => \[fact\.id, editorStartValue\(fact\)\]\)\)\);/);
    assert.match(fixRow, /choose\(open\[0\]\.id\);\s*startEdit\(open\[0\]\);/);
    // a year left as read is not sent: only changed years are fixed
    assert.match(live, /const changed = outcomes\.filter\(\(item\) => item\.outcome === 'changed'\)\.map\(\(item\) => item\.fact\);/);
    assert.match(live, /void sendInTurn\(changed\.map\(\(fact\) => editBody\(fact, \(yearDrafts\[fact\.id\] \?\? ''\)\.trim\(\)\)\), /);
  });

  it('a value the page does not print: Fix holds It isn’t on the page, sent as a reject once per open year', () => {
    const fix = live.slice(live.indexOf('const renderRowFix'), live.indexOf('const renderTableRow'));
    // assert.match(fix, /Save<\/Button>\s*<Button[^>]*onClick=\{cancelEditor\}>Cancel<\/Button>\s*<Button variant="outline" size="sm" style=\{styles\.edge\} disabled=\{sending\} onFocus=\{stopFocusRetries\} onClick=\{\(\) => notOnPage\(row\)\}>It isn’t on the page<\/Button>/);
    // #1228: it opens the row's own line of ways to settle it, under Save and Cancel
    assert.match(fix, /Save<\/Button>\s*<Button[^>]*onClick=\{cancelEditor\}>Cancel<\/Button>\s*<\/span>\s*<span role="gridcell" data-cell="resolve" style=\{styles\.rowResolve\}>\s*<Button variant="outline" size="sm" style=\{styles\.edge\} disabled=\{sending\} onFocus=\{stopFocusRetries\} onClick=\{\(\) => notOnPage\(row\)\}>It isn’t on the page<\/Button>/);
    const notOnPage = live.slice(live.indexOf('const notOnPage'), live.indexOf('const approveAll'));
    // each open year takes its same-amount copies with it; a lone value with none keeps the single reject
    // assert.match(notOnPage, /const open = undecidedFacts\(row\);\s*const bodies = open\.flatMap\(\(fact\) => notOnPageBodies\(fact, facts\)\);\s*if \(bodies\.length === 1\) rejectAs\(open\[0\], NOT_ON_PAGE_REASON\);\s*else void sendInTurn\(bodies, /);
    // walkthrough 11-25: a row opened again with Change counts its decided years as open
    assert.match(notOnPage, /const open = openFacts\(row, reopened\);\s*const bodies = open\.flatMap\(\(fact\) => notOnPageBodies\(fact, facts\)\);\s*if \(bodies\.length === 1\) rejectAs\(open\[0\], NOT_ON_PAGE_REASON\);\s*else void sendInTurn\(bodies, /);
  });

  it('#1220: a held row with no amount: Fix also holds It’s a line reference and It’s blank on the page, each its own fixed reject', () => {
    const fix = live.slice(live.indexOf('const renderRowFix'), live.indexOf('const renderTableRow'));
    assert.match(fix, /const resolvable = rowNeedsCheck\(row\) \|\| open\.some\(approvesNothing\);/);
    assert.match(fix, /onClick=\{\(\) => notOnPage\(row\)\}>It isn’t on the page<\/Button>\s*\{resolvable && \(\s*<>\s*<Button variant="outline" size="sm" style=\{styles\.edge\} disabled=\{sending\} onFocus=\{stopFocusRetries\} onClick=\{\(\) => resolveRow\(row, LINE_REFERENCE_REASON, LINE_REFERENCE_ROW_WORDS\)\}>It’s a line reference<\/Button>\s*<Button variant="outline" size="sm" style=\{styles\.edge\} disabled=\{sending\} onFocus=\{stopFocusRetries\} onClick=\{\(\) => resolveRow\(row, BLANK_ON_PAGE_REASON, BLANK_ON_PAGE_ROW_WORDS\)\}>It’s blank on the page<\/Button>/);
    const resolve = live.slice(live.indexOf('const resolveRow'), live.indexOf('const approveAll'));
    // assert.match(resolve, /void sendInTurn\(undecidedFacts\(row\)\.flatMap\(\(fact\) => resolveBodies\(fact, facts, reason\)\), /);
    // review of #1223: only the years with no amount, never a year with one
    // assert.match(resolve, /void sendInTurn\(resolveTargets\(undecidedFacts\(row\)\)\.flatMap\(\(fact\) => resolveBodies\(fact, facts, reason\)\), /);
    // walkthrough 11-25: and the years a row opened again with Change
    assert.match(resolve, /void sendInTurn\(resolveTargets\(openFacts\(row, reopened\)\)\.flatMap\(\(fact\) => resolveBodies\(fact, facts, reason\)\), /);
    // one quiet line under the buttons tells "isn't on the page" from "blank on the page"
    assert.match(fix, />It’s blank on the page<\/Button>\s*<span style=\{styles\.resolveHint\}>\{resolveHintWords\(mixed\)\}<\/span>/);
    assert.match(fix, /const mixed = open\.some\(approvesNothing\) && open\.some\(\(fact\) => !approvesNothing\(fact\)\);/);
    // Approve on a row with nothing read says why instead of sending; Approve all counts what it skipped
    const approveRow = live.slice(live.indexOf('const approveRow'), live.indexOf('const fixRow'));
    // assert.match(approveRow, /if \(open\.length === 0\) \{\s*setMessage\(\{ text: REFUSAL_WORDS\.no_value, isError: true \}\);\s*return;/);
    // #1228: said on the row it belongs to, never at the top of the table
    assert.match(approveRow, /if \(open\.length === 0\) \{\s*setMessage\(null\);\s*setRowRefusal\(\(current\) => \(\{ rowId: row\.id, text: REFUSAL_WORDS\.no_value, press: \(current\?\.press \?\? 0\) \+ 1 \}\)\);\s*return;/);
    assert.equal(live.match(/approveAllDoneWords\(rows\.approved, rows\.waiting - rows\.skipped, rows\.skipped\)/g)?.length, 2);
    for (const words of ['It’s a line reference', 'It’s blank on the page']) assert.equal(live.match(new RegExp(`>\\s*${words}\\s*<`, 'g'))?.length, 1, words);
  });

  it('over the route’s cap, Approve all is held with a plain line, never a Retry that fails again', () => {
    assert.match(live, /const tooMany = approveAllTooMany\(bulk\.length, load\.kind !== 'ready' \|\| load\.complete\);/);
    assert.match(live, /if \(documentId === null \|\| bulk\.length === 0 \|\| sending \|\| tooMany\) return;/);
    assert.match(live, /\{tooMany && bulk\.length > 0 && <p style=\{styles\.muted\}>\{APPROVE_ALL_TOO_MANY_WORDS\}<\/p>\}/);
  });

  it('owner 11-23: one Approve all, pinned at the top of the table, and nothing above the table', () => {
    // the screen's KitTheme now wraps the page view too, so the table's own part starts at its container
    // const screen = live.slice(live.indexOf('<KitTheme>\n      <div style={styles.container}>'));
    const screen = live.slice(live.search(TABLE_PART));
    assert.equal(live.match(new RegExp(TABLE_PART, 'g'))?.length, 1);
    // the table's own bar comes first: Approve all, then the status line beside it
    // assert.match(screen, /^<KitTheme>\s*<div style=\{styles\.container\}>\s*<div style=\{styles\.all\}>\s*<div style=\{styles\.tableBar\} data-review-rest>\s*<Button/);
    assert.match(screen, /^<div style=\{styles\.container\}>\s*<div style=\{styles\.all\}>\s*<div style=\{styles\.tableBar\} data-review-rest>\s*<Button/);
    assert.equal(live.match(/approveAll\(\)/g)?.length, 1);
    assert.match(screen, /disabled=\{bulk\.length === 0 \|\| sending \|\| tooMany\}\s*aria-busy=\{sending\}\s*onFocus=\{stopFocusRetries\}\s*onClick=\{\(\) => void approveAll\(\)\}/);
    assert.match(screen, /\{approveAllFailed && !tooMany \? RETRY_APPROVE_ALL_WORDS : APPROVE_ALL_WORDS\}/);
    assert.ok(screen.indexOf('data-review-rest') < screen.indexOf('role="grid"'));
    assert.match(source, /tableBar: \{\s*position: 'sticky',\s*top: 0,/);
    // the cut-short and tax-year lines say their piece under the table, never above it
    assert.ok(screen.indexOf('{answerTable.map(renderTableRow)}') < screen.indexOf('Showing the first'));
    assert.ok(screen.indexOf('{answerTable.map(renderTableRow)}') < screen.indexOf('{yearWait}'));
    // gone from the screen, kept commented: the cards, the keys hint, N of M decided, Go to its card, History, the crop
    // for (const gone of [/keysHint/, /To check/, /decided\}? of \{counts\.total\}/, /Go to its card/, />History</, /renderCrop|<img/, /Not tied to a year/, /Sure answers/, /saveSureWords/, /approveReady\b(?!Body)/]) assert.doesNotMatch(live.slice(live.indexOf('return (\n    <KitTheme>'), live.indexOf('const pillStyle')), gone);
    for (const gone of [/keysHint/, /To check/, /decided\}? of \{counts\.total\}/, /Go to its card/, />History</, /renderCrop|<img/, /Not tied to a year/, /Sure answers/, /saveSureWords/, /approveReady\b(?!Body)/]) assert.doesNotMatch(live.slice(live.search(TABLE_PART), live.indexOf('const pillStyle')), gone);
    assert.doesNotMatch(live, /keysHintShown|useKeysHintShown\(\)/);
    // every row still to decide goes in one call, through the route's own check of the set
    assert.match(live, /const bulk = useMemo\(\(\) => approveAllOnLines\(facts, isSinFact\), \[facts\]\);/);
    assert.match(live, /await submit\(approveAllBody\(documentId, facts\), \(latest, answer\) => \{/);
    assert.match(live, /if \(currentDocumentId\.current === submittedFor\) setApproveAllFailed\(!saved\);/);
    // over the route's cap, the parts go in turn and a refusal leaves Retry
    assert.match(live, /const parts = approveAllBodies\(documentId, facts\);\s*if \(parts\.length > 1\) \{[^]*?saved = await sendInTurn\(parts, \(decidedIds, latest\) => \{[^]*?setApproveAllFailed\(!saved\);\s*return;\s*\}/);
  });

  it('owner 11-23: a row with two years still to decide sends one call per year, in turn, and stops at a refusal', () => {
    const inTurn = live.slice(live.indexOf('const sendInTurn'), live.indexOf('const rowOf'));
    // assert.match(inTurn, /if \(sending \|\| documentId === null \|\| bodies\.length === 0\) return;/);
    // assert.match(inTurn, /for \(const body of bodies\) \{\s*let answer: RouteAnswer;\s*try \{\s*answer = await sendReview\(body\);\s*\} catch \{\s*refusal = null;\s*break;\s*\}\s*if \(currentDocumentId\.current !== submittedFor\) return;\s*if \(!answer\.ok\) \{\s*refusal = answer\.code;\s*break;/);
    // it now says whether every body was saved, for Approve all's parts
    assert.match(inTurn, /if \(sending \|\| documentId === null \|\| bodies\.length === 0\) return false;/);
    assert.match(inTurn, /for \(const body of bodies\) \{\s*let answer: RouteAnswer;\s*try \{\s*answer = await sendReview\(body\);\s*\} catch \{\s*refusal = null;\s*break;\s*\}\s*if \(currentDocumentId\.current !== submittedFor\) return false;\s*if \(!answer\.ok\) \{\s*refusal = answer\.code;\s*break;/);
    assert.match(inTurn, /if \(refusal !== undefined\) \{\s*setMessage\([^;]*\);\s*return false;\s*\}/);
    assert.match(inTurn, /focusRegion\(\);\s*return true;\s*\} finally/);
    assert.match(inTurn, /finally \{\s*setSending\(false\);/);
    // assert.match(live, /void sendInTurn\(open\.map\(\(fact\) => approveBody\(fact, facts\)\), /);
    // walkthrough 11-25: a year approved before Change is not sent again
    assert.match(live, /void sendInTurn\(toApprove\.map\(\(fact\) => approveBody\(fact, facts\)\), /);
  });

  it('owner 11-22: keeps the old row, its tag, its pencil and its details commented out, never deleted', () => {
    for (const kept of ['const renderRow = (fact: PaneFact) =>', 'const statusTag = (fact: PaneFact) =>', 'const renderInlineEdit = (fact: PaneFact, name: string) =>', 'const renderDetail = () =>', '{/* {grouped.order.map(renderRow)} */}']) {
      assert.ok(source.includes(kept), kept);
      assert.ok(!live.includes(kept), kept);
    }
    assert.match(source, /\/\/ const NEEDS_REVIEW_WORDS = 'Needs review';/);
  });

  it('owner 11-23: A and E decide the picked row again, R fixes it; the hint is not printed', () => {
    assert.doesNotMatch(live, /aria-label=\{`Edit /);
    assert.match(source, /\/\/ if \(region === 'list' && action !== 'next' && action !== 'previous'\) return;/);
    assert.match(live, /else if \(action === 'approve'\) \(region === 'list' \? approveRow\(rowOf\(selectedId\)\) : approve\(target\)\);/);
    assert.match(live, /else if \(action === 'edit'\) \(region === 'list' \? fixRow\(rowOf\(selectedId\)\) : startEdit\(target\)\);/);
    assert.match(live, /else if \(action === 'reject'\) \(region === 'cards' \? startEdit\(target\) : region === 'list' \? fixRow\(rowOf\(selectedId\)\) : startReject\(\)\);/);
    assert.match(source, /\/\/ const keysHintShown = useKeysHintShown\(\);/);
  });

  it('says why an answer was held once, on its row, only while it waits to be checked', () => {
    assert.match(live, /const holdWords = check \? \[\.\.\.new Set\(row\.facts\.map\(\(fact\) => \(fact\.holdReason \?\? ''\)\.trim\(\)\)/);
    assert.match(live, /\{holdWords !== '' && <span style=\{styles\.rowHold\}>\{holdWords\}<\/span>\}/);
    assert.equal(live.match(/\{holdWords\}/g)?.length, 1);
  });

  it('keeps the details\u2019 targets at the floor: History 24px, the pane\u2019s buttons raised on a phone', () => {
    assert.match(source, /historyTitle: \{[^}]*minHeight: 24,[^}]*paddingBlock: 'var\(--answers-toggle-padding, 4px\)'/);
    assert.match(source, /minHeight: 'var\(--answers-control-min-height, 32px\)',/);
  });

  it('shows the line as "Line N" and the key hint only when it should', () => {
    assert.doesNotMatch(source, /> · {(selectedTitle\.)?line}/);
    assert.match(source, /{keysHintShown && <p style={styles\.keysHint}>/);
  });

  it('draws the table and its pills only through the theme slots, so a palette swap reaches them', () => {
    assert.doesNotMatch(source, /var\(--t-/);
    assert.doesNotMatch(source, /KitTag/);
    assert.match(source, /const pillStyle = \(tone: PillTone\): CSSProperties => \(\{ \.\.\.styles\.pill, background: look\.pill\[tone\]\.background, color: look\.pill\[tone\]\.text \}\);/);
    assert.match(source, /\['--answers-row-hover' as string\]: look\.row\.hover,/);
    assert.match(source, /minHeight: look\.row\.height,\s*padding: `0 \$\{spacing\[2\]\}`,\s*borderTop: `1px solid \$\{look\.row\.divider\}`,\s*background: look\.row\.rest,/);
    assert.match(source, /rowSelected: \{ background: look\.row\.selected \}/);
    assert.match(source, /fontWeight: look\.row\.headerWeight,\s*color: look\.row\.headerColor,/);
    assert.match(source, /borderColor: look\.row\.editEdge/);
  });

  it('uses only Twenty tokens that exist for status colours', () => {
    assert.doesNotMatch(source, /--t-color-[a-z]+-10\b/);
    assert.doesNotMatch(source, /pillTone/);
  });

  it('shows every value through the SIN-aware model, never raw', () => {
    assert.doesNotMatch(source, /shownValue\(/);
    assert.doesNotMatch(source, /{\s*(selected|fact)\.(extractedValue|editedValue)/);
    assert.doesNotMatch(live, /{\s*(selected|fact|row\.facts\[0\])\.(extractedValue|editedValue)/);
    assert.match(source, /setNewValue\(editorStartValue\(target\)\)/);
    assert.match(live, /const valueOf = \(fact: PaneFact\) => displayFieldValue\(fact, isRevealed\(fact\)\);/);
  });

  it('stops the focus retries when focus moves anywhere else, and on leaving', () => {
    assert.match(source, /onBlur={\(\) => {\s*setListFocused\(false\);\s*stopFocusRetries\(\);/);
    assert.match(source, /useEffect\(\(\) => focusRetries\.stop, \[focusRetries\]\)/);
    assert.match(source, /const choose = [^]*?stopFocusRetries\(\);[^]*?setSelectedId/);
    // Every other control in the pane stops them when it takes focus: a row's Fix field, Save,
    // It isn't on the page and Cancel, and the one Approve all (11-23).
    // assert.equal(live.match(/onFocus={stopFocusRetries}/g)?.length, 5);
    // #1220: and It's a line reference and It's blank on the page
    assert.equal(live.match(/onFocus={stopFocusRetries}/g)?.length, 7);
  });

  it('never lets a held Enter submit an editor, or a key repeat decide', () => {
    assert.match(source, /heldEnter\.current = event\.key === 'Enter' && event\.repeat;/);
    // a row's Fix, the one editor (11-23)
    assert.equal(live.match(/onSubmit={\(\) => onEditorSubmit\(/g)?.length, 1);
  });

  it('starts every editor with no held Enter left over', () => {
    assert.match(source, /const startEdit = \(target: PaneFact \| null = selected\) => {\s*if \(target === null\) return;\s*heldEnter\.current = false;/);
    assert.match(source, /const startReject = \(\) => {\s*if \([^\n]*\) return;\s*heldEnter\.current = false;/);
  });

  it('closes an unchanged edit the way Cancel does: view mode, focus back where the reviewer was', () => {
    assert.match(source, /const closeEditor = \(\) => {\s*stopFocusRetries\(\);\s*setMode\('view'\);\s*focusRegion\(\);\s*};/);
    assert.match(source, /const focusRegion = \(\) => \(region === 'cards' \? cardsRef : listRef\)\.current\?\.focus\(\);/);
    assert.match(source, /const cancelEditor = \(\) => {\s*closeEditor\(\);\s*setMessage\(null\);/);
    assert.match(source, /if \(editorAfterUnsent\(outcome\) === 'close'\) closeEditor\(\);/);
  });

  it('shows no SIN on the screen now its Show went with the details (11-22), and never aria-pressed', () => {
    assert.doesNotMatch(source, /aria-pressed/);
    assert.doesNotMatch(live, /setRevealed\(\s*isRevealed/);
    assert.match(source, /{isRevealed\(selected\) \? 'Hide' : 'Show'}/);
  });

  it('says how far the reading is in the line a list with no values shows, and nowhere new (#788)', () => {
    assert.match(source, /<p style=\{styles\.muted\}>\{noValuesLine\(reading\)\}<\/p>/);
    assert.match(source, /loaded\.facts\.length === 0 \? await loadReadingProgress\(documentId\) : null/);
    assert.match(source, /node: \{ status: true, pagesReadAt: true, pageCount: true, pageWords: \{ label: true \} \}/);
    // a failed count never takes the pane down
    assert.match(source, /\} catch \{\n    return null;\n  \}\n\};\n\nconst sendReview/);
  });

  it('reads the values page by page and says so when the list is cut short (#783)', () => {
    assert.match(source, /readAllPages\(async \(after\) =>/);
    assert.match(source, /const FACTS_PAGE_SIZE = 200;/);
    assert.match(source, /\.\.\.\(after !== undefined \? \{ after \} : \{\}\)/);
    assert.match(source, /pageInfo: \{ hasNextPage: true, endCursor: true \}/);
    assert.match(source, /\{ id: 'AscNullsLast' \}\]/);
    assert.match(source, /showing the first \$\{facts\.length\} values, not all of them/);
    assert.doesNotMatch(source, /edges\.length < FACTS_PAGE_SIZE/);
  });

  it('loads each value’s year and shows it in words, never the current year (#620)', () => {
    assert.match(source, /valueYear: true,/);
    assert.match(source, /valueYearBasis: true,/);
    assert.match(source, /valueYearBasis: textOrNull\(node\.valueYearBasis\)/);
    assert.match(source, /valueYear: numberOrNull\(node\.valueYear\)/);
    // #892: both take the tax year read for the document, approved or not
    assert.match(source, /const readYear = useMemo\(\(\) => readTaxYear\(facts\), \[facts\]\);/);
    // #891: rows, not stored facts, decide whether years differ: a folded copy is not a row
    assert.match(source, /yearsDiffer\(listed, readYear\)/);
    // assert.match(live, /const \{ listed \} = useMemo\(\(\) => paneRows\(facts\), \[facts\]\);/);
    // CR-2 P2 on PR 1262: the folded copies come from the same call, for Change
    assert.match(live, /const \{ listed, foldedUnder \} = useMemo\(\(\) => paneRows\(facts\), \[facts\]\);/);
    // owner 11-22: a value is named by its year only when its line was read for more than one year
    // owner 11-23: a row names a printed year only, never "Not tied to a year"
    assert.match(live, /const yearOf = \(fact: PaneFact\) => tableYear\(rowYearTag\(fact, true, readYear\)\);/);
    assert.match(source, /const value = yearValueWords\(\[fact\], yearOf, valueOf, linesWithYears\.has\(fact\.fieldName\)\);/);
    assert.match(source, /const selected = listed\.find\(/);
    // the bodies are built in review-calls.ts, which pins them
    assert.match(source, /void submit\(approveReadyBody\(documentId, facts\), /);
    assert.match(source, /void submit\(approveBody\(target, facts\), /);
    assert.match(source, /const rows = paneRows\(latest\)\.listed;\s*\/\/ const order = region === 'cards' \? shownCards\(cardItems\(checkCards\(rows\)\), yesNoOpen\) : groupFacts\(rows\)\.order;/);
    // owner 11-23: after a decision the next row to decide is the next one down the table
    assert.match(live, /const order = region === 'cards' \? shownCards\(cardItems\(checkCards\(rows\)\), yesNoOpen\) : tableRows\(rows, yearOf\)\.flatMap\(\(row\) => row\.facts\);/);
    assert.match(source, /bulkMessage\(rows\.approved, rows\.waiting\)/);
    assert.match(source, /alsoOnWords\(foldedUnder\.get\(fact\.id\) \?\? \[\]\)/);
    assert.match(source, /evidenceLine\(copy, supportingForm\(copy\.fact\.fieldName\), factValue\(copy\.fact\)\)/);
    assert.match(source, /\{alsoOn !== null && <span style=\{styles\.rowHold\}>\{alsoOn\}<\/span>\}/);
    assert.doesNotMatch(source, /splitReadyFacts/);
    // a value folded under a row (a link can name one) opens that row, and each hold is still printed
    assert.match(source, /rowIdOf\(current, loaded\.facts\) \?\? rowIdOf\(requestedFactId, loaded\.facts\) \?\? groupFacts\(paneRows\(loaded\.facts\)\.listed\)\.order\[0\]\?\.id \?\? null/);
    assert.match(source, /\{isHeld\(selected\) && !isConfirmed\(selected\) && selectedActions\?\.decide === true && <p style=\{styles\.holdNote\}>\{selected\.holdReason\}<\/p>\}/);
    // main's side of the merge is kept: the page viewer is told which value is open, names come from the stored label
    assert.match(source, /useEffect\(\(\) => \{ onSelectFact\(selected\); \}/);
    assert.match(source, /const \{ name \} = paneTitle\(target\);\n    void submit\(approveBody\(/);
    assert.match(source, /const taxYearRowExists = useMemo\(\(\) => hasTaxYearRow\(facts\), \[facts\]\);/);
    assert.match(source, /<span>{factYearLine\(selected, readYear, taxYearRowExists\)}<\/span>/);
    assert.match(source, /const tags = tagWords\(\[rowYearTag\(fact, showRowYears, readYear\), pageTag\(fact\)\]\);/);
    assert.doesNotMatch(source, /getFullYear|getUTCFullYear/);
  });

  it('sends every decision through the pinned bodies, so the layout can’t change a call', () => {
    const sends = source.match(/void submit\([^,]+,/g) ?? [];
    assert.deepEqual(sends.sort(), [
      'void submit(approveBody(target,',
      'void submit(approveReadyBody(documentId,',
      'void submit(editBody(selected,',
      'void submit(rejectBody(target,',
    ]);
    // owner 11-23: Approve all waits for its answer, so a failure can turn it into Retry
    assert.deepEqual(source.match(/await submit\([^,]+,/g), ['await submit(approveAllBody(documentId,']);
    assert.doesNotMatch(source, /submit\(\{/);
    assert.doesNotMatch(source, /action: '/);
    // "It isn't on the page" sends the reject form's own reason
    assert.match(source, /onClick=\{\(\) => rejectAs\(fact, NOT_ON_PAGE_REASON\)\}/);
    assert.match(source, /const reason = rejectChoice === OTHER_REASON \? otherReason\.trim\(\) : rejectChoice;[^]*?rejectAs\(selected, reason\);/);
  });

  it('#1108: keeps the review calls and the handlers that send them exactly as they were', () => {
    // Any change to how a decision is sent, saved or followed up turns this red; update the hash only on purpose.
    const handlers =
      source.slice(source.indexOf('const sendReview = async'), source.indexOf('const formatTime')) +
      source.slice(source.indexOf('  const submit = async ('), source.indexOf('  const onEditorKeyDown'));
    assert.equal(createHash('sha256').update(handlers).digest('hex'), '5dd04c10648040c6b81ade13d1baa5ac114872630adcd2cd0dc4b093b5c2eebd');
  });

  it('owner 11-23: every row has Approve and Fix; the cards, their Right and Show page are kept commented out', () => {
    // #1228: the unseen spacer that keeps Approve's space carries its word, but is no button
    const labels = live.replace(/<span aria-hidden data-approve-spacer style=\{styles\.approveSpacer\}>Approve<\/span>/, '');
    for (const [words, count] of [['Approve', 1], ['Fix', 1], ['Save', 1], ['Cancel', 1], ['Right', 0], ['Reject', 0], ['Show page', 0], ['Go to its card', 0], ['It isn’t on the page', 1]] as const) {
      // assert.equal(live.match(new RegExp(`>\\s*${words}\\s*<`, 'g'))?.length ?? 0, count, words);
      assert.equal(labels.match(new RegExp(`>\\s*${words}\\s*<`, 'g'))?.length ?? 0, count, words);
    }
    assert.doesNotMatch(live, />\s*Edit\s*</);
    for (const kept of ['const renderCard = (fact: PaneFact) => {', 'const renderSureRow = (row: AnswerRow<PaneFact>) =>', 'const renderFixForm = (fact: PaneFact) => (', 'const goToCard = (factId: string) =>', '{cardList.map((item) => (item.kind === \'card\' ? renderCard(item.fact) : renderYesNoGroup(item.lines)))}', '<h3 style={styles.groupTitle}>To check</h3>']) {
      assert.ok(source.includes(kept) && !live.includes(kept), kept);
    }
    assert.match(source, /card\?\.scrollIntoView\(\{ block: 'center' \}\);\s*\(card\?\.querySelector<HTMLElement>\('button:not\(:disabled\)'\) \?\? card\)\?\.focus\(\);/);
    assert.match(source, /disabled=\{counts\.ready === 0 \|\| sending\}\s*onFocus=\{stopFocusRetries\}\s*onClick=\{approveReady\}/);
    // owner 11-22: no small picture of the line, kept commented out
    assert.match(source, /\{\/\* request 11-22: no small picture of the line; the page on the left is the picture\n\s*\{decided === null && renderCrop\(fact, name, crop\)\} \*\/\}/);
  });

  it('an empty status line takes no room but stays a live region', () => {
    assert.match(source, /<p role="status" style=\{message === null \? styles\.messageEmpty : message\.isError \? styles\.messageError : styles\.message\}>/);
    assert.match(source, /messageEmpty: \{ position: 'absolute', width: 1, height: 1,/);
  });

  it('keeps the cards’ key code, commented out with the cards', () => {
    assert.match(source, /onFocus=\{\(\) => \{\s*setRegion\('cards'\);\s*setCardsFocused\(true\);\s*\}\}\s*onBlur=\{\(\) => setCardsFocused\(false\)\}\s*onKeyDown=\{\(event\) => onPaneKeyDown\(event, 'DIV'\)\}/);
    assert.match(source, /event\.stopPropagation\(\);\s*onPaneKeyDown\(event, 'BUTTON', fact\);/);
    assert.match(source, /\/\/ const order = region === 'cards' \? shown : sureOrder;/);
    assert.match(source, /const targetId = cardKeyTarget\(keyCard\?\.id \?\? null, selectedId, shown\.map\(\(fact\) => fact\.id\)\);\s*\/\/[^\n]*\n\s*if \(targetId === null\) \{\s*choose\(shown\[0\]\?\.id\);\s*return;/);
    assert.match(source, /\/\/ else if \(action === 'approve'\) approve\(target\);\n\s*\/\/ else if \(action === 'edit'\) startEdit\(target\);/);
  });
});
