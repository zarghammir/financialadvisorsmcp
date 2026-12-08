import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { classify, type ClassifyPage } from '../rules.ts';

// Main's own rules.classify (9fe74ef82) run on made-up pages: main's test tables, every phrase alone
// in a title and a body, and 400 seeded mixes. The port must give the same label, confidence,
// scores in order, flags and cited word ids, to the last digit.
type ParityCase = {
  name: string;
  // each page as its lines: [line, boxY, words joined by a space]; ids run p<page>-w1 onward
  pages: Array<{ pageNumber: number; lines: Array<[string, number, string]> }>;
  expected: Record<string, unknown>;
};

const FIXTURE = JSON.parse(readFileSync(new URL('./main-parity.json', import.meta.url), 'utf8')) as { cases: ParityCase[] };

const pagesOf = (parityCase: ParityCase): ClassifyPage[] =>
  parityCase.pages.map((page) => ({
    pageNumber: page.pageNumber,
    words: page.lines
      .flatMap(([line, boxY, texts]) => texts.split(' ').map((text) => ({ text, line, boxY })))
      .map((word, index) => ({ id: `p${page.pageNumber}-w${index + 1}`, ...word })),
  }));

describe('the port sorts every case exactly as main does (#521)', () => {
  it('has main’s cases', () => {
    assert.ok(FIXTURE.cases.length > 850, `${FIXTURE.cases.length} cases`);
  });

  for (const parityCase of FIXTURE.cases) {
    it(parityCase.name, () => {
      const result = classify(pagesOf(parityCase));
      assert.deepEqual(
        {
          label: result.label,
          confidence: result.confidence,
          abstained: result.abstained,
          flags: result.flags,
          scores: result.scores,
          signals: result.signals,
        },
        parityCase.expected,
      );
    });
  }
});
