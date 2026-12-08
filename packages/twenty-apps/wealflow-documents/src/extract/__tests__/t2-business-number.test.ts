import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type PageWordsFile } from '../../pipeline/read-document.ts';
import { SIN_TOKEN, sinSpans } from '../../sin-gate/sin-rule.ts';
import { type PageWord, sinWordIndexes } from '../../sin-gate/views.ts';
import { checkFacts } from '../check-facts.ts';
import { documentBlock, documentWords, type DocumentWords, wordsShowSin } from '../document-words.ts';
import { SCHEMA_PACK } from '../schema-pack.ts';

// product ruling 61 (#522): measured, not changed. A T2's business number, printed the ways a T2 prints
// it, through the gate's own word masking (sinWordIndexes, as showPage runs it), the joined-words
// check and the fact checks. The SIN gate stays as it is: a masked number stays unreadable.

// made up: the first passes the SIN rule's check digit, as a real number's is taken to; the second fails it
const CHECK_DIGIT_OK = '123456782';
const CHECK_DIGIT_BAD = '123456789';

const FORMS: Record<string, (digits: string) => string[][]> = {
  'one word, 123456782RC0001': (digits) => [['Business', 'number', `${digits}RC0001`]],
  'a space before RC0001': (digits) => [['Business', 'number', digits, 'RC0001']],
  'on a line of its own, whole': (digits) => [['Business', 'number'], [`${digits}RC0001`]],
  'the digits on a line of their own, RC0001 under them': (digits) => [['Business', 'number'], [digits], ['RC0001']],
  'the digits alone on a line, no program': (digits) => [['Business', 'number'], [digits]],
  'spaced program, RC 0001': (digits) => [['Business', 'number', digits, 'RC', '0001']],
  'one digit a box': (digits) => [['Business', 'number', ...digits.split(''), 'R', 'C', '0', '0', '0', '1']],
};

type Measured = { maskedWords: number; documentFails: boolean; gateFinds: number; fact: string };

const measure = (form: (digits: string) => string[][], digits: string): Measured => {
  const lines = [['Schedule', '50', 'Shareholder', 'information'], ...form(digits), ['Tax', 'year-end', '2024-12-31']];
  const placed = lines.flatMap((texts, line) => texts.map((text, column) => ({ text, line, column })));
  const isNumber = (word: (typeof placed)[number]) => word.line >= 1 && word.line < lines.length - 1 && word.text !== 'Business' && word.text !== 'number';
  // a 1000 x 1400 picture, as the reader's boxes are in its pixels
  const pageWords: PageWord[] = placed.map((word, index) => ({
    id: `p1-w${index}`,
    text: word.text,
    line: `l${word.line}`,
    box: [(0.05 + word.column * 0.05) * 1000, (0.05 + word.line * 0.05) * 1400, (0.09 + word.column * 0.05) * 1000, (0.08 + word.line * 0.05) * 1400],
  }));
  const hidden = sinWordIndexes(pageWords);
  const file: PageWordsFile = {
    pageNumber: 1,
    words: placed.map((word, index) => ({
      text: hidden.has(index) ? SIN_TOKEN : word.text,
      line: `l${word.line}`,
      boxX: 0.05 + word.column * 0.05,
      boxY: 0.05 + word.line * 0.05,
      boxWidth: 0.04,
      boxHeight: 0.03,
      confidence: null,
    })),
    text: '',
    blocks: [],
    flags: [],
  };
  const words = documentWords([file]) as DocumentWords;
  const ids = placed.flatMap((word, index) => (isNumber(word) ? [`w${index}`] : []));
  const raw = ids.map((id) => words.byId.get(id)?.text ?? '').join(' ');
  const blank = { raw_text: '', word_ids: [], confidence: 0 };
  const checked = checkFacts(
    { legal_name: blank, business_number: { raw_text: raw, word_ids: ids, confidence: 0.9 }, tax_year_end: blank, parties: [] },
    SCHEMA_PACK.T2,
    words,
  );
  const dropped = Object.entries(checked.dropped).flatMap(([reason, count]) => (count > 0 ? [reason] : []));
  return {
    maskedWords: placed.filter((word, index) => isNumber(word) && hidden.has(index)).length,
    documentFails: wordsShowSin(words),
    gateFinds: sinSpans(documentBlock(words, 'qwertyasdfgh')).length,
    fact: checked.facts.length === 1 ? 'kept' : dropped.join(','),
  };
};

const KEPT: Measured = { maskedWords: 0, documentFails: false, gateFinds: 0, fact: 'kept' };
const masked = (maskedWords: number): Measured => ({ maskedWords, documentFails: false, gateFinds: 0, fact: 'unreadableValue' });

describe('a T2 business number through the SIN gate (measured on synthetic words)', () => {
  const expected: Record<string, [Measured, Measured]> = {
    'one word, 123456782RC0001': [KEPT, KEPT],
    'a space before RC0001': [masked(1), KEPT],
    'on a line of its own, whole': [KEPT, KEPT],
    'the digits on a line of their own, RC0001 under them': [masked(1), KEPT],
    'the digits alone on a line, no program': [masked(1), KEPT],
    'spaced program, RC 0001': [masked(1), KEPT],
    'one digit a box': [masked(9), KEPT],
  };

  for (const [name, form] of Object.entries(FORMS)) {
    it(`${name}: with the check digit a SIN has, then without`, () => {
      assert.deepEqual(measure(form, CHECK_DIGIT_OK), expected[name][0]);
      assert.deepEqual(measure(form, CHECK_DIGIT_BAD), expected[name][1]);
    });
  }

  it('fails no document as sinShown: a masked number is only unreadable', () => {
    const results = Object.values(FORMS).flatMap((form) => [measure(form, CHECK_DIGIT_OK), measure(form, CHECK_DIGIT_BAD)]);
    assert.equal(results.filter((result) => result.documentFails || result.gateFinds > 0).length, 0);
    assert.equal(results.filter((result) => result.fact === 'unreadableValue').length, 5);
  });
});
