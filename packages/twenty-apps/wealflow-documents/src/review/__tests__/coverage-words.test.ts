import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { blankLinesWords, coverageSummary, linesNotReadWords, linesToCheck } from '../coverage-words.ts';

const codes = (count: number, from = 10000) => Array.from({ length: count }, (_, at) => String(from + at));

describe('the Review coverage line counts lines on an unread page apart (#998)', () => {
  it('reads as before when every page was read', () => {
    assert.equal(
      coverageSummary(12, { read: codes(4), held: codes(2, 20000) }),
      'Extraction coverage: 12 fields · 4 detected filled tax lines · 2 tax lines need review',
    );
  });

  it('keeps the lines that may be on the unread page out of the review count', () => {
    const line = coverageSummary(12, { read: codes(4), held: codes(2, 20000), heldPageNotRead: codes(500, 30000), pagesNotRead: [3] });
    assert.equal(line, 'Extraction coverage: 12 fields · 4 detected filled tax lines · 2 tax lines need review · 500 may be on page 3, which wasn’t read');
  });

  it('names every unread page', () => {
    assert.match(coverageSummary(1, { heldPageNotRead: codes(7), pagesNotRead: [3, 5] }), / · 7 may be on pages 3, 5, which weren’t read$/);
  });

  it('still says a page when the summary names none', () => {
    assert.match(coverageSummary(1, { heldPageNotRead: codes(7) }), / · 7 may be on a page that wasn’t read$/);
  });

  it('says 0 rather than nothing when a count is missing', () => {
    assert.equal(coverageSummary(undefined, {}), 'Extraction coverage: 0 fields · 0 detected filled tax lines · 0 tax lines need review');
  });

  it('says one line on an unread page as one (CR-1 on #1009)', () => {
    assert.equal(linesNotReadWords(1, [4]), '1 more tax line isn’t on the pages read. Page 4 couldn’t be read, so it may be on it. Check it there.');
    assert.equal(linesNotReadWords(3, [4, 7]), '3 more tax lines aren’t on the pages read. Pages 4, 7 couldn’t be read, so they may be on them. Check them there.');
  });

  it('says one as one (#1007)', () => {
    assert.equal(coverageSummary(1, { read: codes(1), held: codes(1, 20000) }), 'Extraction coverage: 1 field · 1 detected filled tax line · 1 tax line needs review');
    assert.equal(blankLinesWords({ blank: codes(1) }, 1), '1 blank tax line · 1 tax line absent from this document.');
  });

  it('counts held lines off the list with the lines to check, and blank ones with the blank lines (#1007)', () => {
    const lines = { held: codes(2, 20000), offListHeld: ['99901', '99903'], blank: codes(3, 30000), offListBlank: ['99902'] };
    assert.match(coverageSummary(1, lines), / · 4 tax lines need review$/);
    assert.deepEqual(linesToCheck(lines), ['20000', '20001', '99901', '99903']);
    assert.equal(blankLinesWords(lines, 0), '4 blank tax lines · 0 tax lines absent from this document.');
  });

  it('reads a summary stored before #1007 as before', () => {
    assert.match(coverageSummary(1, { held: codes(2, 20000), blank: codes(3) }), / · 2 tax lines need review$/);
    assert.equal(blankLinesWords({ blank: codes(3) }, 4), '3 blank tax lines · 4 tax lines absent from this document.');
  });

  it('adds both counts back to every held line, so none is lost', () => {
    const held = codes(2, 20000);
    const onUnread = codes(500, 30000);
    const line = coverageSummary(12, { held, heldPageNotRead: onUnread, pagesNotRead: [3] });
    const [needReview, mayBe] = [/(\d+) tax lines need review/, /(\d+) may be on/].map((shape) => Number(line.match(shape)?.[1]));
    assert.equal(needReview + mayBe, held.length + onUnread.length);
  });
});
