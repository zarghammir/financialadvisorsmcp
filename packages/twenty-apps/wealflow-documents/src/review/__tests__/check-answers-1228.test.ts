import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// #1228, from the on-screen check of #1223. The pane can't render under node --test (no JSX), so these
// read what the screen draws: the source without its comments, as facts-review-markup.test.ts does.
const source = readFileSync(new URL('../../components/facts-review.front-component.tsx', import.meta.url), 'utf8');
const live = source
  .replace(/\{\/\*[^]*?\*\/\}/g, '')
  .replace(/^\s*\/\*[^]*?^\s*\*\/$/gm, '')
  .replace(/^\s*\/\/.*$/gm, '');
const css = readFileSync(new URL('../../components/check-answers.css', import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');

const fixPart = live.slice(live.indexOf('const renderRowFix'), live.indexOf('const renderTableRow'));
const rowPart = live.slice(live.indexOf('const renderTableRow'), live.indexOf('const selectedRow'));

describe('Check answers screen fixes (#1228)', () => {
  it('the ways to settle a row sit on a line of their own, the row’s full width, so no label is cut', () => {
    const actions = fixPart.slice(fixPart.indexOf('data-cell="actions"'), fixPart.indexOf('data-cell="resolve"'));
    assert.match(actions, />Save<\/Button>/);
    assert.match(actions, />Cancel<\/Button>/);
    for (const words of ['It isn’t on the page', 'It’s a line reference', 'It’s blank on the page']) {
      assert.doesNotMatch(actions, new RegExp(words), words);
    }
    const resolve = fixPart.slice(fixPart.indexOf('data-cell="resolve"'));
    for (const words of ['It isn’t on the page', 'It’s a line reference', 'It’s blank on the page']) {
      assert.match(resolve, new RegExp(`>${words}</Button>`), words);
    }
    assert.match(css, /\[data-answers-row\] > \[data-answers-editing\] > \[data-cell='resolve'\] \{ grid-column: 1 \/ -1; \}/);
    // it wraps; it never squeezes a label into an ellipsis
    assert.match(source, /rowResolve: \{ display: 'flex', flexWrap: 'wrap',/);
    // the narrow cap stays on Save and Cancel only
    assert.match(css, /\[data-answers-row\] > \[data-answers-editing\] > \[data-cell='actions'\] \{ max-width: 10rem; \}/);
    assert.doesNotMatch(css, /\[data-cell='resolve'\][^}]*max-width/);
  });

  it('the answers end with room for the floating Find pill, so it never covers a row’s buttons', () => {
    // assert.match(css, /\[data-review-answers\] \{ padding-bottom: 80px; \}/);
    // the pill is 44px high and sits 24px off the bottom (FloatingFindButton.tsx): 80 clears both
    // assert.ok(80 >= 44 + 24);
    // #1239: the room now comes from the pill's own size; check-answers-1239.test.ts holds the detail
    assert.doesNotMatch(css, /\[data-review-answers\] \{ padding-bottom: 80px; \}/);
    assert.match(readFileSync(new URL('../../components/document-review.tsx', import.meta.url), 'utf8'), /paddingBottom: FIND_ROOM,/);
  });

  it('No amount to approve shows on its own row, as an alert, and clears when another row is picked', () => {
    // a fresh alert per press (its key), so pressing Approve again on the same row is announced again
    assert.match(rowPart, /\{rowRefusal\?\.rowId === row\.id && <span key=\{rowRefusal\.press\} role="alert" style=\{styles\.rowRefusal\}>\{rowRefusal\.text\}<\/span>\}/);
    assert.match(live, /setRowRefusal\(\(current\) => \(\{ rowId: row\.id, text: REFUSAL_WORDS\.no_value, press: \(current\?\.press \?\? 0\) \+ 1 \}\)\);/);
    const choose = live.slice(live.indexOf('const choose'), live.indexOf('const moveBy'));
    assert.match(choose, /setRowRefusal\(null\);/);
    const inTurn = live.slice(live.indexOf('const sendInTurn'), live.indexOf('const rowOf'));
    assert.match(inTurn, /setMessage\(null\);\s*setRowRefusal\(null\);/);
    assert.match(source, /rowRefusal: \{ color: PANE_COLORS\.errorText, fontSize: font\.size\.sm \}/);
  });

  it('on a row with no amount, Fix starts where Approve did; the space is kept by a plain spacer, out of reach', () => {
    assert.match(
      rowPart,
      /fixRow\(row\); \}\}>\s*Fix\s*<\/Button>\s*\{!open\.some\(\(fact\) => !approvesNothing\(fact\)\) && <span aria-hidden data-approve-spacer style=\{styles\.approveSpacer\}>Approve<\/span>\}/,
    );
    // not a button, never focused, never read out, no click of its own
    const spacer = rowPart.slice(rowPart.indexOf('<span aria-hidden data-approve-spacer'), rowPart.indexOf('</span>', rowPart.indexOf('data-approve-spacer')));
    assert.doesNotMatch(spacer, /<Button|tabIndex|onClick|role=/);
    // the theme's medium weight, as twenty-ui's Button uses
    assert.match(live, /approveSpacer: \{ visibility: 'hidden', flexShrink: 0, whiteSpace: 'nowrap', fontSize: font\.size\.md, fontWeight: look\.row\.headerWeight, paddingInline: `calc\(\$\{spacing\[2\]\} \+ 1px\)` \}/);
  });
});
