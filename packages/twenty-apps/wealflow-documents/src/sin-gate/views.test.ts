import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LABELLED_PIECES, LISTED_SHAPES, NOT_A_SIN } from './listed-shapes.ts';
import { SIN_TOKEN } from './sin-rule.ts';
import { combWindows, maskAsPageWords, maskCombs, type PageWord, sinWordIndexes } from './views.ts';

// Synthetic only: CRA's published sample SIN.
const SAMPLE_SIN = '046454286';
const COMB = [...SAMPLE_SIN].join(' ');

const pageWords = (lines: string[]): PageWord[] =>
  lines.flatMap((line, lineIndex) =>
    line.split(' ').map((text, wordIndex) => ({
      id: `w${lineIndex}-${wordIndex}`,
      text,
      line: `l${lineIndex}`,
      box: [wordIndex * 40, lineIndex * 20, wordIndex * 40 + 30, lineIndex * 20 + 12] as const,
    })),
  );

// A form's table: words as wide as their text, one character apart, each number in its own column.
const columnWords = (lines: string[]): PageWord[] =>
  lines.flatMap((line, lineIndex) => {
    let left = 0;
    return line.split(' ').map((text, wordIndex) => {
      if (wordIndex > 0) left += /\d/.test(text) ? 200 : 6;
      const box = [left, lineIndex * 20, left + text.length * 6, lineIndex * 20 + 12] as const;
      left = box[2];
      return { id: `w${lineIndex}-${wordIndex}`, text, line: `l${lineIndex}`, box };
    });
  });

// as a reader that gave every box its own line id (#734)
const ownLineIds = (words: PageWord[]): PageWord[] => words.map((word) => ({ ...word, line: word.id }));

// A tilted page (`slope` px down per px right) 1,200 px wide: a printed line above and below, and
// between them "SIN" and the comb at `combX`, each box with its own line id (CR-1's sweep on #765)
const tiltedPage = (slope: number, combX: number): PageWord[] => {
  const words: PageWord[] = [];
  const add = (text: string, left: number, width: number, row: number, line: string): void => {
    const top = 200 + row * 20 + left * slope;
    words.push({ id: `w${words.length}`, text, line, box: [left, top, left + width, top + 12] });
  };
  for (const row of [-1, 1]) {
    for (let left = 20, index = 0; left < 1200; index += 1) {
      const text = ['Employer', 'name', 'and', 'address', 'of', 'the', 'payer'][index % 7];
      add(text, left, text.length * 7, row, `l${row}`);
      left += text.length * 7 + 8;
    }
  }
  add('SIN', combX, 21, 0, 'l0');
  [...SAMPLE_SIN].forEach((digit, index) => add(digit, combX + 31 + index * 40, 30, 0, `b${index}`));
  return words;
};

// A flat "SIN" and comb, each box with its own line id, and a stamp of `count` words at a steep
// `slope` lower down: the stamp holds most of the page's neighbour pairs (CR-1 on #765, #770)
const stampedPage = (slope: number, count: number): PageWord[] => {
  const comb = [...SAMPLE_SIN].map((digit, index) => ({ text: digit, line: `b${index}`, left: 231 + index * 40, top: 200 }));
  const stamp = Array.from({ length: count }, (_, index) => ({ text: 'RECEIVED', line: `s${index}`, left: 60 + index * 30, top: 500 + index * 30 * slope }));
  return [{ text: 'SIN', line: 'l0', left: 200, top: 200 }, ...comb, ...stamp].map(({ text, line, left, top }, index) => ({
    id: `w${index}`,
    text,
    line,
    box: [left, top, left + (text.length > 1 ? 25 : 30), top + 12],
  }));
};

const markedTexts =(words: PageWord[]): string[] =>
  [...sinWordIndexes(words)].sort((a, b) => a - b).map((index) => words[index].text);

// CR-1 on #549: combs read with dividers, borders or uneven pieces (main's SPLIT_SEPARATORS)
const DIVIDED_COMBS: Array<[string, string]> = [
  ['dash words between box groups', '0 4 6 - 4 5 4 - 2 8 6'],
  ['slash words between box groups', '0 4 6 / 4 5 4 / 2 8 6'],
  ['box borders read as words', '| 0 | 4 | 6 | 4 | 5 | 4 | 2 | 8 | 6 |'],
  ['a dash stuck to a digit', '0 4 6- 4 5 4- 2 8 6'],
  ['a bar between two long pieces', '0464542 | 86'],
  ['a slash between two long pieces', '0464542 / 86'],
  ['uneven pieces', '0 46454 2 8 6'],
];

// CR-1 on #549 (B1'): a number printed just before a comb on the same line, whose digits and
// the comb's first boxes are nine and a SIN by the rule (synthetic prefixes, found with the old
// scan that jumped past each window: it took that false window and never read the real SIN)
const NUMBERS_BEFORE_A_COMB: Array<[string, string]> = [
  ['a 7-digit number', '1000005'],
  ['a 6-digit number', '100007'],
  ['a 3-digit number', '103'],
  ['a date-of-birth comb of 8 single boxes', '1 9 5 0 0 1 0 2'],
];

describe('combWindows', () => {
  it('finds a comb of one digit a box, and three groups of three', () => {
    assert.deepEqual(combWindows([...SAMPLE_SIN]), [[0, 9]]);
    assert.deepEqual(combWindows(['046', '454', '286']), [[0, 3]]);
  });

  it('finds a comb printed after another short number', () => {
    assert.deepEqual(combWindows(['Box', '12', ...SAMPLE_SIN, '7']), [[2, 11]]);
  });

  it('finds nothing in short numbers that are no SIN', () => {
    assert.deepEqual(combWindows(['1', '2', '3', '4', '5', '6', '7', '8', '9']), []);
    assert.deepEqual(combWindows(['046', '454']), []);
    assert.deepEqual(combWindows(['046454', '286']), []);
  });

  for (const [name, before] of NUMBERS_BEFORE_A_COMB) {
    it(`finds the whole comb when ${name} is printed just before it`, () => {
      const tokens = [...before.split(' '), ...SAMPLE_SIN];
      const comb = [tokens.length - SAMPLE_SIN.length, tokens.length];
      const windows = combWindows(tokens);
      assert.ok(windows.some(([from, to]) => from <= comb[0] && to >= comb[1]));
    });
  }

  it('steps over a lone divider word only between two pieces', () => {
    assert.deepEqual(combWindows(['0464542', '|', '86']), [[0, 3]]);
    assert.deepEqual(combWindows(['0464542', '|', '|', '86']), []);
    assert.deepEqual(combWindows(['|', '046', '454', '286', '|']), [[1, 4]]);
    assert.deepEqual(combWindows(['0464542', 'x', '86']), []);
  });

  // #744
  it('finds a comb joined by middle dots, and one whose first box starts with "&#"', () => {
    assert.deepEqual(combWindows([[...SAMPLE_SIN].join('·')]), [[0, 1]]);
    assert.deepEqual(combWindows([`&#${SAMPLE_SIN[0]}`, ...SAMPLE_SIN.slice(1)]), [[0, 9]]);
    assert.deepEqual(combWindows([`&#x${SAMPLE_SIN[0]};`, ...SAMPLE_SIN.slice(1)]), [[0, 9]]);
  });

  // #754
  it('finds a comb joined by any dot mark, and steps over a lone mark word between boxes', () => {
    assert.deepEqual(combWindows([[...SAMPLE_SIN].join('◦')]), [[0, 1]]);
    assert.deepEqual(combWindows([[...SAMPLE_SIN].join('٠')]), [[0, 1]]);
    assert.deepEqual(combWindows([[...SAMPLE_SIN].join('۰')]), [[0, 1]]);
    assert.deepEqual(combWindows([...SAMPLE_SIN].join(' : ').split(' ')), [[0, 17]]);
    assert.deepEqual(combWindows([...SAMPLE_SIN].join(' $ ').split(' ')), []);
    // no box border: two pieces it parts still need a label or one run
    assert.deepEqual(combWindows([LABELLED_PIECES[0], ':', LABELLED_PIECES[1]]), []);
    assert.deepEqual(combWindows(['SIN', LABELLED_PIECES[0], ':', LABELLED_PIECES[1]]), [[1, 4]]);
  });

  it('joins two pieces with money stuck on only after a SIN label', () => {
    const [first, last] = LABELLED_PIECES;
    assert.deepEqual(combWindows(['SIN', `$${first}`, last]), [[1, 3]]);
    assert.deepEqual(combWindows(['SIN', first, `${last}$`]), [[1, 3]]);
    assert.deepEqual(combWindows([`$${first}`, last], () => true), []);
    assert.deepEqual(combWindows([first, `${last}%`], () => true), []);
    assert.deepEqual(combWindows([`(${first}`, `${last})`], () => true), [[0, 2]]);
  });
});

describe('maskCombs', () => {
  it('masks a comb in text and counts it', () => {
    const result = maskCombs(`SIN ${COMB} on file`);
    assert.equal(result.text, `SIN ${SIN_TOKEN} on file`);
    assert.equal(result.maskedCount, 1);
  });

  it('masks a comb wrapped onto the next line', () => {
    const result = maskCombs('0 4 6 4\n5 4 2 8 6');
    assert.equal(result.text, SIN_TOKEN);
  });

  for (const [name, comb] of DIVIDED_COMBS) {
    it(`masks a comb with ${name}`, () => {
      const result = maskCombs(`SIN ${comb} on file`);
      assert.equal(result.maskedCount, 1);
      assert.equal(/[0-9]/.test(result.text), false);
    });
  }

  for (const [name, before] of NUMBERS_BEFORE_A_COMB) {
    it(`masks the whole comb when ${name} is printed just before it`, () => {
      const result = maskCombs(`Acct ${before} ${COMB} on file`);
      assert.ok(result.text.endsWith(`${SIN_TOKEN} on file`));
      assert.equal(result.maskedCount, 1);
    });
  }

  it('leaves text with no comb as it was', () => {
    const text = 'Line 300 net income 52 000';
    assert.deepEqual(maskCombs(text), { text, maskedCount: 0 });
  });
});

describe('sinWordIndexes', () => {
  it('marks a plain SIN, a comb and three groups', () => {
    assert.deepEqual(markedTexts(pageWords([`SIN ${SAMPLE_SIN}`])), [SAMPLE_SIN]);
    assert.deepEqual(markedTexts(pageWords([`SIN ${COMB}`])), [...SAMPLE_SIN]);
    assert.deepEqual(markedTexts(pageWords(['SIN 046 454 286'])), ['046', '454', '286']);
  });

  // CR-2 on #738 (B1): decoding "&#" eats the digits after it, but the page picture still shows them
  for (const [name, lines] of [
    ['"&#" before the first group', ['SIN &#046 454 286']],
    ['"&#x" before the first group', ['SIN &#x046 454 286']],
    ['"&#" before the last group', ['SIN 046 454 &#286']],
    ['"&#" before the last group of a wrapped SIN', ['SIN 046', '454', '&#286 end']],
  ] as Array<[string, string[]]>) {
    it(`marks every group of a SIN printed with ${name}`, () => {
      const words = pageWords(lines);
      const marked = sinWordIndexes(words);
      const groups = words.filter((word) => /[0-9]{3}/.test(word.text));
      assert.equal(groups.length, 3);
      assert.ok(groups.every((word) => marked.has(words.indexOf(word))));
    });
  }

  it('marks a SIN wrapped over three lines', () => {
    assert.deepEqual(markedTexts(pageWords(['SIN 046', '454', '286 end'])), ['046', '454', '286']);
  });

  it('marks a comb wrapped over two lines', () => {
    assert.deepEqual(markedTexts(pageWords(['SIN 0 4 6 4', '5 4 2 8 6'])), [...SAMPLE_SIN]);
  });

  for (const [name, comb] of DIVIDED_COMBS) {
    it(`marks every digit word of a comb with ${name}`, () => {
      const words = pageWords([`SIN ${comb}`]);
      const marked = sinWordIndexes(words);
      const visibleDigits = words.filter((word, index) => /[0-9]/.test(word.text) && !marked.has(index));
      assert.equal(visibleDigits.length, 0);
    });
  }

  for (const [name, before] of NUMBERS_BEFORE_A_COMB) {
    it(`marks every box of the comb when ${name} is printed just before it`, () => {
      const words = pageWords([`Acct ${before} ${COMB}`]);
      const marked = sinWordIndexes(words);
      const combWords = words.slice(-SAMPLE_SIN.length);
      assert.deepEqual(combWords.map((word) => word.text), [...SAMPLE_SIN]);
      assert.ok(combWords.every((word) => marked.has(words.indexOf(word))));
    });
  }

  it('marks nothing on a page with no SIN', () => {
    assert.equal(sinWordIndexes(pageWords(['Net income 300 52000', 'Page 1 of 27'])).size, 0);
  });

  // #734 (CR-1 P1 on #549): the reader's line ids are not trusted to hold a row together
  it('marks a comb whose every box came with its own line id, by its row of boxes', () => {
    const comb = ownLineIds(pageWords([COMB]));
    assert.deepEqual(markedTexts(comb), [...SAMPLE_SIN]);
    const jittered = comb.map((word, index) => ({ ...word, box: [word.box[0], word.box[1] + (index % 2), word.box[2], word.box[3] + (index % 2)] as const }));
    assert.deepEqual(markedTexts(jittered), [...SAMPLE_SIN]);
    assert.deepEqual(markedTexts(ownLineIds(pageWords([`SIN ${LABELLED_PIECES.join(' ')}`]))), LABELLED_PIECES);
  });

  // CR-1 on #765: a photo's tilt let the next printed line cut into the comb's row
  it('marks a comb whose every box came with its own line id on a tilted page, between printed lines', () => {
    for (const slope of [1 / 50, 1 / 30, 1 / 20, 1 / 15, -1 / 30]) {
      for (const combX of [100, 400, 700, 820]) {
        const words = tiltedPage(slope, combX);
        assert.deepEqual(markedTexts(words), [...SAMPLE_SIN], `slope ${slope}, comb at ${combX}`);
      }
    }
  });

  // #770: the stamp sets the page's slope, and only the upright rows still hold the comb
  it('marks a flat comb whose every box came with its own line id beside a steep stamp', () => {
    for (const [slope, count] of [[1 / 5, 12], [1 / 5, 30], [1 / 10, 30], [-1 / 4, 30]]) {
      assert.deepEqual(markedTexts(stampedPage(slope, count)), [...SAMPLE_SIN], `stamp of ${count} at ${slope}`);
    }
  });

  it('marks nothing more on a page with no SIN when every word has its own line id', () => {
    assert.equal(sinWordIndexes(ownLineIds(pageWords(['Net income 300 52000', 'Page 1 of 27']))).size, 0);
    for (const [name, lines] of NOT_A_SIN) {
      assert.equal(sinWordIndexes(ownLineIds(columnWords(lines))).size, 0, name);
    }
    // two printed rows stay two: read as one, their words interleave into two unlabelled pieces
    assert.equal(sinWordIndexes(ownLineIds(pageWords([`Total ${LABELLED_PIECES[0]}`, `Box ${LABELLED_PIECES[1]}`]))).size, 0);
  });
});

const pageShows = (lines: string[]): boolean => {
  const words = pageWords(lines);
  const marked = sinWordIndexes(words);
  const shown = words.filter((_, index) => !marked.has(index)).map((word) => word.text);
  return shown.join('').replace(/[^0-9]/g, '').includes(SAMPLE_SIN);
};

const textShows = (lines: string[]): boolean =>
  maskAsPageWords(lines.join('\n')).text.replace(/[^0-9]/g, '').includes(SAMPLE_SIN);

describe('the shapes #572 lists', () => {
  for (const [name, lines] of LISTED_SHAPES) {
    it(`blacks out ${name} on a page`, () => {
      assert.equal(pageShows(lines), false);
    });

    it(`masks ${name} in text`, () => {
      assert.equal(textShows(lines), false);
    });
  }

  for (const [name, lines] of NOT_A_SIN) {
    it(`leaves ${name} on a page in table columns and in text`, () => {
      assert.equal(sinWordIndexes(columnWords(lines)).size, 0);
      const text = lines.join('\n');
      assert.deepEqual(maskAsPageWords(text), { text, maskedCount: 0 });
    });
  }

  it('joins two undivided pieces only after a SIN label with no number after it', () => {
    assert.deepEqual(combWindows(['SIN', ...LABELLED_PIECES]), [[1, 3]]);
    assert.deepEqual(combWindows(['SIN:', ...LABELLED_PIECES]), [[1, 3]]);
    assert.deepEqual(combWindows(LABELLED_PIECES), []);
    assert.deepEqual(combWindows(['SIN', 'on', 'file', ...LABELLED_PIECES]), [[3, 5]]);
    assert.deepEqual(combWindows(['SIN', SIN_TOKEN, 'Total', 'income', ...LABELLED_PIECES]), []);
    assert.deepEqual(combWindows(['SIN', '123', 'Total', 'income', ...LABELLED_PIECES]), []);
    // #754: a footnote or a person's number of one or two digits is no SIN
    assert.deepEqual(combWindows(['SIN', 'of', 'spouse', '2:', ...LABELLED_PIECES]), [[4, 6]]);
    assert.deepEqual(combWindows(['SIN', '12', ...LABELLED_PIECES]), [[2, 4]]);
    assert.equal(textShows([`SIN 12 ${LABELLED_PIECES.join(' ')}`]), false);
  });

  // #744: up to eight words back, so a label far up a page can't reach every number under it
  it('reads a SIN label up to eight words back', () => {
    const words = ['SIN', 'of', 'the', 'employee', 'named', 'on', 'this', 'form'];
    assert.deepEqual(combWindows([...words, ...LABELLED_PIECES]), [[8, 10]]);
    assert.deepEqual(combWindows([...words, 'below', ...LABELLED_PIECES]), []);
  });

  // #744, main's column rule: unlabelled, two pieces join on a page only when no gap between them
  // is a column break; text has no gaps, so there they still need a label
  it('joins two unlabelled pieces on a page at normal word gaps, not across table columns', () => {
    const lines = [`Total income ${LABELLED_PIECES.join(' ')}`];
    const marked = markedTexts(pageWords(lines));
    assert.deepEqual(marked, LABELLED_PIECES);
    assert.equal(sinWordIndexes(columnWords(lines)).size, 0);
    assert.equal(maskAsPageWords(lines[0]).maskedCount, 0);
  });

  it('leaves two unlabelled pieces at normal word gaps with money next to them', () => {
    const pieces = LABELLED_PIECES.join(' ');
    for (const line of [`Paid $ ${pieces}`, `Paid EUR ${pieces}`, `Rate % ${pieces}`, `Total ${pieces} dollars`, `Total ${pieces} .50`]) {
      assert.equal(sinWordIndexes(pageWords([line])).size, 0, line);
    }
  });

  // CR-2 on #738 (B2)
  for (const label of ['Social Insurance No.', 'Social insurance number (SIN)', '(SIN)', 'SIN -', 'SIN=', '| SIN |']) {
    it(`joins two undivided pieces right after "${label}"`, () => {
      const words = label.split(' ');
      assert.deepEqual(combWindows([...words, ...LABELLED_PIECES]), [[words.length, words.length + 2]]);
    });
  }

  it('masks each run of SIN words as one token and leaves the rest of the text as it was', () => {
    const result = maskAsPageWords(`Name Avery\nSIN ${LABELLED_PIECES.join(' ')} on file\nTotal 300`);
    assert.deepEqual(result, { text: `Name Avery\nSIN ${SIN_TOKEN} on file\nTotal 300`, maskedCount: 1 });
  });
});

// CR-1 on #759: a long run of marks inside one word took the square of its length (15 s at 20k
// in the OCR path); linear, these take a few milliseconds, so the ceiling holds on a busy machine
describe('a long run of marks inside a word', () => {
  const RUN = 20_000;
  for (const word of [`x${'◦'.repeat(RUN)}x`, `1${'◦'.repeat(RUN)}2x`, `Name${'…'.repeat(RUN)}John`, `x${'.'.repeat(RUN)}x`]) {
    it(`reads "${word.slice(0, 6)}…" in linear time`, () => {
      const started = performance.now();
      maskCombs(word);
      maskAsPageWords(word);
      sinWordIndexes(pageWords([word]));
      assert.ok(performance.now() - started < 1_500);
    });
  }
});
