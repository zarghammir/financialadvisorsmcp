import assert from 'node:assert/strict';
import { it } from 'node:test';
import { t1CombFields } from './t1-comb-fields.ts';

const page = (date = '19850612', secondDate = date) => ({ pageNumber: 1, text: `Date of birth ${secondDate.split('').join(' ')} Postal code V 6 B 1 A 1`, words: [
  ...['Date', 'of', 'birth'].map((text, i) => ({ text, boxX: .1 + i * .035, boxY: .1, boxWidth: .03, boxHeight: .015, line: 'birth-label', confidence: null })),
  { text: date.split('').join('|'), boxX: .09, boxY: .14, boxWidth: .13, boxHeight: .02, line: 'birth-value', confidence: null },
  ...['Postal', 'code'].map((text, i) => ({ text, boxX: .5 + i * .05, boxY: .1, boxWidth: .045, boxHeight: .015, line: 'postal-label', confidence: null })),
  { text: 'V|6|B|1|A|1', boxX: .5, boxY: .14, boxWidth: .15, boxHeight: .02, line: 'postal-value', confidence: null },
] });
it('reads each comb only when both OCR readers agree', () => {
  const facts = t1CombFields(page());
  assert.equal(facts.find(f=>f.fieldName==='t1.date_of_birth')?.extractedValue, '1985-06-12');
  assert.equal(facts.find(f=>f.fieldName==='t1.postal_code')?.extractedValue, 'V6B 1A1');
  assert(facts.every(f=>f.sourceMethod==='t1-comb-dual-ocr'));
});
it('does not guess missing digits, invalid dates, or disputed values', () => {
  for (const input of [page('1985061'),page('19850231'),page('19850612','19850613')]) {
    assert.equal(t1CombFields(input).some(f=>f.fieldName==='t1.date_of_birth'), false);
  }
});
it('keeps adjacent province letters outside the postal comb', () => {
  const input = page();
  input.words.push({text:'C',boxX:.46,boxY:.14,boxWidth:.02,boxHeight:.02,line:'postal-value',confidence:null});
  assert.equal(t1CombFields(input).find(f=>f.fieldName==='t1.postal_code')?.extractedValue,'V6B 1A1');
});
