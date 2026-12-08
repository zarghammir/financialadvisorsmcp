import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sureRead } from '../../auto-attach/attach-engine.ts';
import { SAMPLE_SIN } from '../../sin-gate/listed-shapes.ts';
import { checkFacts, NAME_FROM_CITED_LINE_HOLD } from '../check-facts.ts';
import { documentWords, type DocumentWords } from '../document-words.ts';
import { type FamilySchema, SCHEMA_PACK } from '../schema-pack.ts';
import { t2Page } from './synthetic-t2.ts';

// Walk 11-25: on the made-up T2, the reader answered the company's name right but cited two of its
// three printed words, so the strict check dropped it and the company card had no name. A field
// marked printedName (the T2 legal name only) is now read from the one line it was cited on, when
// that line prints the answer; always held. Made-up pages only: no real company, person or SIN.

const T2 = SCHEMA_PACK.T2;
const NAME = 't2_schedule_50.legal_name';

// the walk's Schedule 50 page, its words as the reader stored them (line by line)
const schedule = (nameWords: string[]): DocumentWords =>
  documentWords([
    t2Page(4, [
      { line: 'l1', words: ['Schedule', '50', '-', 'Shareholder', 'information'] },
      { line: 'l2', words: ['Corporation', 'name', ...nameWords] },
      { line: 'l4', words: ['Tax', 'year-end', '2024-12-31'] },
      { line: 'l5', words: ['Name', 'of', 'shareholder', '100', '200', '300', '350', '400', '500'] },
      { line: 'l6', words: ['1', 'Alex', 'Sample', '100.000'] },
    ]),
  ]) as DocumentWords;
const WALK = schedule(['Sample', 'Holdings', 'Ltd.']);

// a word's id by its text on a printed line ("l2" the name's line)
const idOf = (document: DocumentWords, text: string, line = 'l2'): string => {
  const word = document.words.find((one) => one.text === text && one.line === line);
  assert.ok(word, `no word ${text} on ${line}`);
  return word.id;
};
const answer = (rawText: string, ids: string[], extra: Record<string, unknown> = {}) => ({
  legal_name: { raw_text: rawText, word_ids: ids, confidence: 0.9 },
  business_number: { raw_text: '', word_ids: [] },
  tax_year_end: { raw_text: '', word_ids: [] },
  parties: [],
  ...extra,
});
const nameOf = (checked: ReturnType<typeof checkFacts>, fieldName = NAME) => checked.facts.find((fact) => fact.fieldName === fieldName);

describe('a T2 legal name cited by part of its words is read from its line, held (walk 11-25)', () => {
  it('the walk: "Sample" and "Ltd." cited for "Sample Holdings Ltd." gives the page’s print, held, with no confidence', () => {
    const checked = checkFacts(answer('Sample Holdings Ltd.', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), T2, WALK);
    const fact = nameOf(checked);
    assert.deepEqual([fact?.extractedValue, fact?.holdReason, fact?.confidence, fact?.pageNumber], ['Sample Holdings Ltd.', NAME_FROM_CITED_LINE_HOLD, null, 4]);
    // the box is the whole printed name, from its first word to its last
    const [first, last] = [WALK.byId.get(idOf(WALK, 'Sample')), WALK.byId.get(idOf(WALK, 'Ltd.'))];
    assert.deepEqual([fact?.boxX, fact?.boxWidth], [first?.boxX, (last?.boxX ?? 0) + (last?.boxWidth ?? 0) - (first?.boxX ?? 0)]);
    // the drop is still counted and its reason still named; the field ends held
    assert.deepEqual([checked.dropped.evidenceMismatch, checked.mismatchReasons[NAME], checked.singles[NAME]], [1, 'noRun', 'held']);
  });

  it('the last two words cited ("Holdings" "Ltd."): the same print, held', () => {
    const fact = nameOf(checkFacts(answer('Sample Holdings Ltd.', [idOf(WALK, 'Holdings'), idOf(WALK, 'Ltd.')]), T2, WALK));
    assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['Sample Holdings Ltd.', NAME_FROM_CITED_LINE_HOLD]);
  });

  it('punctuation only: "Sample Holdings Ltd" answered for the printed "Ltd." keeps the page’s print, held', () => {
    const ids = ['Sample', 'Holdings', 'Ltd.'].map((text) => idOf(WALK, text));
    const checked = checkFacts(answer('Sample Holdings Ltd', ids), T2, WALK);
    assert.deepEqual([nameOf(checked)?.extractedValue, nameOf(checked)?.holdReason, checked.mismatchReasons[NAME]], ['Sample Holdings Ltd.', NAME_FROM_CITED_LINE_HOLD, 'punctuation']);
  });

  it('spacing and case: "SAMPLE  HOLDINGS LTD." keeps the page’s print, held', () => {
    const fact = nameOf(checkFacts(answer('SAMPLE  HOLDINGS LTD.', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), T2, WALK));
    assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['Sample Holdings Ltd.', NAME_FROM_CITED_LINE_HOLD]);
  });

  it('control: the whole name cited is kept clean, as before', () => {
    const ids = ['Sample', 'Holdings', 'Ltd.'].map((text) => idOf(WALK, text));
    const checked = checkFacts(answer('Sample Holdings Ltd.', ids), T2, WALK);
    assert.deepEqual([nameOf(checked)?.extractedValue, nameOf(checked)?.holdReason, checked.dropped.evidenceMismatch], ['Sample Holdings Ltd.', null, 0]);
  });

  it('held, the name never files the document by itself: the attach step reads it as unsure', () => {
    const fact = nameOf(checkFacts(answer('Sample Holdings Ltd.', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), T2, WALK));
    assert.ok(fact);
    const stored = { id: 'fact-1', fieldName: NAME, extractedValue: fact.extractedValue, editedValue: null, status: 'PENDING', holdReason: fact.holdReason };
    assert.deepEqual(sureRead(stored, 'made-up-seal-key'), { kind: 'unsure' });
  });
});

describe('what stays dropped (walk 11-25)', () => {
  const dropped = (checked: ReturnType<typeof checkFacts>, fieldName = NAME) => {
    assert.equal(nameOf(checked, fieldName), undefined);
    assert.equal(checked.singles[fieldName], 'evidenceMismatch');
  };

  it('a name the cited line doesn’t print', () => {
    dropped(checkFacts(answer('Maple Ridge Ltd.', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), T2, WALK));
  });

  it('a different word: "Limited" is never the printed "Ltd."', () => {
    dropped(checkFacts(answer('Sample Holdings Limited', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), T2, WALK));
    dropped(checkFacts(answer('Sample Holdings Limited', ['Sample', 'Holdings', 'Ltd.'].map((text) => idOf(WALK, text))), T2, WALK));
  });

  it('a name printed on another line than the one cited (the shareholder’s), or cited over two lines', () => {
    dropped(checkFacts(answer('Alex Sample', [idOf(WALK, 'Sample')]), T2, WALK));
    dropped(checkFacts(answer('Sample Holdings Ltd.', [idOf(WALK, 'Sample'), idOf(WALK, 'Alex', 'l6')]), T2, WALK));
  });

  it('digits are never joined or split past punctuation: "12-34 Ontario Inc" for a printed "1234 Ontario Inc."', () => {
    const numbered = schedule(['1234', 'Ontario', 'Inc.']);
    dropped(checkFacts(answer('12-34 Ontario Inc', ['1234', 'Ontario', 'Inc.'].map((text) => idOf(numbered, text))), T2, numbered));
    // control: the same digits, the full stop only, is held as printed
    const fact = nameOf(checkFacts(answer('1234 Ontario Inc', ['1234', 'Inc.'].map((text) => idOf(numbered, text))), T2, numbered));
    assert.deepEqual([fact?.extractedValue, fact?.holdReason], ['1234 Ontario Inc.', NAME_FROM_CITED_LINE_HOLD]);
  });

  it('a SIN on the name’s line is never kept', () => {
    const withSin = schedule(['Sample', SAMPLE_SIN, 'Ltd.']);
    dropped(checkFacts(answer(`Sample ${SAMPLE_SIN} Ltd.`, [idOf(withSin, 'Sample'), idOf(withSin, 'Ltd.')]), T2, withSin));
  });

  it('a date or amount field marked the same way is not loosened', () => {
    const page = documentWords([
      t2Page(4, [
        { line: 'l1', words: ['Tax', 'year-end', 'December', '31,', '2024'] },
        { line: 'l2', words: ['Taxable', 'income', '48', '000.00'] },
      ]),
    ]) as DocumentWords;
    const marked: FamilySchema = {
      ...T2,
      singleFields: [
        { key: 'year_end', fieldName: 't2_schedule_50.year_end', kind: 'writtenDate', description: 'made up', printedName: true },
        { key: 'amount', fieldName: 't2_schedule_50.amount', kind: 'money', description: 'made up', printedName: true },
      ],
    };
    const checked = checkFacts(
      {
        year_end: { raw_text: 'December 31, 2024', word_ids: [idOf(page, 'December', 'l1'), idOf(page, '2024', 'l1')], confidence: 0.9 },
        amount: { raw_text: '48 000.00', word_ids: [idOf(page, '000.00', 'l2')], confidence: 0.9 },
        parties: [],
      },
      marked,
      page,
    );
    dropped(checked, 't2_schedule_50.year_end');
    dropped(checked, 't2_schedule_50.amount');
  });

  // review of #1264, P3-3: one line page with these words alone, each cited by its place
  const line = (words: string[]): DocumentWords => documentWords([t2Page(4, [{ line: 'l1', words: ['Schedule', '50'] }, { line: 'l2', words }])]) as DocumentWords;
  const at = (document: DocumentWords, places: number[]): string[] => places.map((place) => document.words.filter((word) => word.line === 'l2')[place].id);

  it('two runs that read exactly as the answer: neither is taken', () => {
    const twice = line(['Sample', 'Sample', 'Sample']);
    dropped(checkFacts(answer('Sample Sample', at(twice, [1])), T2, twice));
  });

  it('two runs that read as the answer only past punctuation: neither is taken', () => {
    const twice = line(['Sample', 'Sample', 'Sample']);
    dropped(checkFacts(answer('Sample-Sample', at(twice, [1])), T2, twice));
  });

  it('an answer with no letter is never read from the line, even with the same digit groups', () => {
    const numbered = line(['12-34', 'Ltd.']);
    dropped(checkFacts(answer('12 34', at(numbered, [0])), T2, numbered));
  });

  it('a text field not marked printedName keeps the strict check', () => {
    const unmarked: FamilySchema = { ...T2, singleFields: T2.singleFields.map((field) => (field.key === 'legal_name' ? { ...field, printedName: undefined } : field)) };
    dropped(checkFacts(answer('Sample Holdings Ltd.', [idOf(WALK, 'Sample'), idOf(WALK, 'Ltd.')]), unmarked, WALK));
  });

  it('only the T2 legal name is marked: every other family’s fields keep the strict check', () => {
    const marked = Object.values(SCHEMA_PACK).flatMap((family) => family.singleFields.filter((field) => field.printedName === true).map((field) => field.fieldName));
    assert.deepEqual(marked, [NAME]);
  });
});

// review of #1264, P3-1: a run is never longer than the answer, so a long printed line stays quick
describe('a long printed line (review of #1264)', () => {
  const longLine = (words: number, name: string[] = []): DocumentWords => {
    const filler = Array.from({ length: words }, (_, index) => `W${index % 7}x`);
    filler.splice(Math.floor(words / 2), 0, ...name);
    return documentWords([t2Page(4, [{ line: 'l1', words: ['Schedule', '50'] }, { line: 'l2', words: filler }])]) as DocumentWords;
  };
  const timed = (run: () => ReturnType<typeof checkFacts>) => {
    const started = performance.now();
    const checked = run();
    return { checked, ms: performance.now() - started };
  };

  it('finds the name cited by part of its words on a 1500-word line, under 50 ms', () => {
    const page = longLine(1500, ['Sample', 'Holdings', 'Ltd.']);
    const { checked, ms } = timed(() => checkFacts(answer('Sample Holdings Ltd.', [idOf(page, 'Sample'), idOf(page, 'Ltd.')]), T2, page));
    assert.deepEqual([nameOf(checked)?.extractedValue, nameOf(checked)?.holdReason], ['Sample Holdings Ltd.', NAME_FROM_CITED_LINE_HOLD]);
    assert.ok(ms < 50, `took ${ms.toFixed(0)} ms`);
  });

  it('a 1500-word line that doesn’t print the name is refused, under 50 ms', () => {
    const page = longLine(1500);
    const middle = page.words.filter((word) => word.line === 'l2')[750].id;
    const { checked, ms } = timed(() => checkFacts(answer('Nothing Here Ltd', [middle]), T2, page));
    assert.equal(nameOf(checked), undefined);
    assert.ok(ms < 50, `took ${ms.toFixed(0)} ms`);
  });
});
