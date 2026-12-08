import assert from 'node:assert/strict';
import { it } from 'node:test';
import { factStorageKey } from './extract-document.ts';

it('does not duplicate a form value when a recheck changes its generated label key', () => {
  const first = { fieldName: 't1.field_address_p1_abc', extractedValue: '22 Test Way', pageNumber: 1, boxX: .2, boxY: .3 };
  assert.equal(factStorageKey(first), factStorageKey({ ...first, fieldName: 't1.field_mailing_address_p1_def' }));
  assert.notEqual(factStorageKey(first), factStorageKey({ ...first, boxY: .7 }));
  assert.notEqual(factStorageKey(first), factStorageKey({ ...first, extractedValue: '23 Test Way' }));
});

it('keeps comparative years and parties separate', () => {
  const first = { fieldName: 't1.line_10100', extractedValue: '100.00', pageNumber: 1, valueYear: 2024, partyIndex: 0 };
  assert.notEqual(factStorageKey(first), factStorageKey({ ...first, valueYear: 2023 }));
  assert.notEqual(factStorageKey(first), factStorageKey({ ...first, partyIndex: 1 }));
});

it('keeps distinct fields when Docling places several labels in one source region',()=>{
 const first={fieldName:'t1.field_spouse_a',fieldLabel:'Spouse name',sourceMethod:'docling-cited-form',extractedValue:'',pageNumber:1,boxX:.1,boxY:.2};
 assert.notEqual(factStorageKey(first),factStorageKey({...first,fieldName:'t1.field_dependant_b',fieldLabel:'Dependant name'}));
});

// #1047: last year's amount and this year's both read a null year until the document's year is approved
it('keeps last year’s amount apart from an equal one of this year while both years are null', () => {
  const own = { fieldName: 't2.line_300', extractedValue: '52000.00', pageNumber: 2, valueYear: null, valueYearBasis: 'DOCUMENT' };
  assert.notEqual(factStorageKey(own), factStorageKey({ ...own, valueYearBasis: 'PRIOR_YEAR' }));
  assert.notEqual(factStorageKey(own), factStorageKey({ ...own, valueYearBasis: 'NEXT_YEAR' }));
  // every other basis keeps the key it had before the basis was part of it
  const before = { fieldName: own.fieldName, extractedValue: own.extractedValue, pageNumber: own.pageNumber, valueYear: null };
  for (const basis of ['DOCUMENT', 'OWN', null, undefined]) assert.equal(factStorageKey({ ...before, valueYearBasis: basis }), factStorageKey(before));
});
