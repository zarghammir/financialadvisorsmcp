import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { LABELS, TAXONOMY_VERSION } from '../labels.ts';
import {
  CERTAINTY_FAIRLY_SURE,
  CERTAINTY_SURE,
  MIN_MARGIN,
  MIN_SCORE,
  PAGES_MAX,
  PAGES_READ,
  RULES_VERSION,
  SPARSE_PAGE,
  TITLE_ZONE,
} from '../rules.ts';
import { CHECKLIST, ILLUSTRATION_MARKS, SIGNALS } from '../signals.ts';

// Dumped from main 9fe74ef82's own SIGNALS, LABELS and constants (rules-v1.5, taxonomy v1.1).
const MAIN = JSON.parse(readFileSync(new URL('./main-signals.json', import.meta.url), 'utf8')) as Record<string, unknown>;

describe('the rules are main’s, phrase for phrase (#521)', () => {
  it('holds every signal in main’s order, with its weight and guards', () => {
    assert.equal(SIGNALS.length, 191);
    assert.deepEqual(
      SIGNALS.map((signal) => ({ ...signal })),
      MAIN.signals,
    );
  });

  it('holds main’s 26 labels, in order, and its versions', () => {
    assert.deepEqual(LABELS, MAIN.labels);
    assert.equal(TAXONOMY_VERSION, MAIN.taxonomyVersion);
    assert.equal(RULES_VERSION, MAIN.rulesVersion);
  });

  it('holds main’s constants, checklist words and illustration marks', () => {
    assert.deepEqual(
      [TITLE_ZONE, MIN_SCORE, MIN_MARGIN, PAGES_READ, SPARSE_PAGE, PAGES_MAX, CERTAINTY_SURE, CERTAINTY_FAIRLY_SURE],
      [MAIN.titleZone, MAIN.minScore, MAIN.minMargin, MAIN.pagesRead, MAIN.sparsePage, MAIN.pagesMax, MAIN.certaintySure, MAIN.certaintyFairlySure],
    );
    assert.deepEqual(CHECKLIST, MAIN.checklist);
    assert.deepEqual(ILLUSTRATION_MARKS, MAIN.illustrationMarks);
  });
});
