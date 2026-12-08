import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { documentWords } from './document-words.ts';
import { checkFormFields } from './form-fields.ts';

const words = documentWords([{ pageNumber: 1, words: ['Marital', 'status', 'Married', 'Consent', '[x]', 'Apartment'].map((text, index) => ({ text, line: 'line', boxX: index / 10, boxY: 0.1, boxWidth: 0.08, boxHeight: 0.03, confidence: null })) }])!;
const field = (change = {}) => ({ label: 'Marital status', label_word_ids: ['w0', 'w1'], raw_text: 'Married', word_ids: ['w2'], state: 'present', value_type: 'text', ...change });
describe('form field evidence', () => {
  it('keeps a cited field outside the fixed tax schema', () => {
    const result = checkFormFields({ fields: [field()] }, words);
    assert.equal(result.facts.length, 1);
    assert.equal(result.facts[0].fieldLabel, 'Marital status');
    assert.equal(result.facts[0].extractedValue, 'Married');
    assert.equal(result.facts[0].pageNumber, 1);
  });
  it('rejects invented labels, values, missing citations, and unknown states', () => {
    for (const change of [{ label: 'Address' }, { label_word_ids: [], word_ids: [] }]) {
      assert.equal(checkFormFields({ fields: [field(change)] }, words).facts.length, 0);
    }
  });
  it('keeps a verified field label when its value cannot be verified', () => {
    for (const change of [{ raw_text: 'Single' }, { word_ids: ['w99'] }, { state: 'guessed' }, { state: 'checked', value_type: 'checkbox' }]) {
      const result = checkFormFields({ fields: [field(change)] }, words);
      assert.equal(result.facts.length, 1);
      assert.equal(result.facts[0].extractionState, 'unreadable');
      assert.equal(result.facts[0].extractedValue, '');
    }
  });

  it('keeps blank separate from false and unreadable', () => {
    const result = checkFormFields({ fields: [field({ label: 'Apartment', label_word_ids: ['w5'], raw_text: '', word_ids: [], state: 'blank' })] }, words);
    assert.equal(result.facts[0].extractionState, 'blank');
    assert.equal(result.facts[0].extractedValue, '');
  });
  it('accepts a label whose printed word includes a trailing colon', () => {
    const labelled = documentWords([{ pageNumber: 1, words: ['City:', 'Vancouver'].map((text) => ({ text, line: 'a', boxX: 0, boxY: 0, boxWidth: 0.1, boxHeight: 0.1, confidence: null })) }])!;
    assert.equal(checkFormFields({ fields: [field({ label: 'City', label_word_ids: ['w0'], raw_text: 'Vancouver', word_ids: ['w1'] })] }, labelled).facts.length, 1);
  });

  it('requires a visible mark for checked states', () => {
    const result = checkFormFields({ fields: [field({ label: 'Consent', label_word_ids: ['w3'], raw_text: '[x]', word_ids: ['w4'], state: 'checked', value_type: 'checkbox' })] }, words);
    assert.equal(result.facts[0].extractedValue, 'true');
  });
  it('rejects masked and SIN-bearing evidence', () => {
    const unsafe = documentWords([{ pageNumber: 1, words: ['SIN', '046454286'].map((text) => ({ text, line: 'a', boxX: 0, boxY: 0, boxWidth: 0.1, boxHeight: 0.1, confidence: null })) }])!;
    assert.equal(checkFormFields({ fields: [field({ label: 'SIN', label_word_ids: ['w0'], raw_text: '046454286', word_ids: ['w1'] })] }, unsafe).facts.length, 0);
  });
});

describe('partial citations from real form inventory answers', () => {
  const page = documentWords([{ pageNumber: 1, words: [
    ['First', .1, .1], ['name', .2, .1], ['Alex', .5, .1], ['Taylor', .6, .1],
    ['First', .1, .5], ['name', .2, .5], ['Jamie', .5, .5],
    ['A)', .1, .7], ['Canadian', .2, .7], ['citizenship?', .35, .7], ['Yes', .7, .7],
  ].map(([text, x, y]) => ({ text: String(text), line: String(y), boxX: Number(x), boxY: Number(y), boxWidth: .09, boxHeight: .03, confidence: null })) }])!;
  it('expands an exact label around its cited word without crossing repeated fields', () => {
    const result = checkFormFields({ fields: [field({ label: 'First name', label_word_ids: ['w4'], raw_text: 'Jamie', word_ids: ['w6'] })] }, page);
    assert.equal(result.facts.length, 1);
    assert.equal(result.facts[0].fieldLabel, 'First name');
    assert.equal(result.facts[0].extractedValue, 'Jamie');
    assert.equal(result.facts[0].boxY, .5);
  });
  it('expands an exact multiword value around the cited first word', () => {
    const result = checkFormFields({ fields: [field({ label: 'First name', label_word_ids: ['w0'], raw_text: 'Alex Taylor', word_ids: ['w2'] })] }, page);
    assert.equal(result.facts[0]?.extractedValue, 'Alex Taylor');
    assert.equal(result.facts[0]?.extractionState, 'present');
  });
  it('resolves an adjacent printed question marker on the same line', () => {
    const result = checkFormFields({ fields: [field({ label: 'Canadian citizenship?', label_word_ids: ['w7'], raw_text: 'Yes', word_ids: ['w10'], value_type: 'checkbox', state: 'checked' })] }, page);
    assert.equal(result.facts[0]?.extractedValue, 'true');
  });
  it('does not move a citation to a matching label on another row', () => {
    assert.equal(checkFormFields({ fields: [field({ label: 'Canadian citizenship?', label_word_ids: ['w4'], raw_text: 'Jamie', word_ids: ['w6'] })] }, page).facts.length, 0);
  });
  it('keeps invented values held and refuses invented label words', () => {
    const result = checkFormFields({ fields: [field({ label: 'First name', label_word_ids: ['w0'], raw_text: 'Alex Morgan', word_ids: ['w2'] })] }, page);
    assert.equal(result.facts[0]?.extractionState, 'unreadable');
    assert.equal(result.facts[0]?.extractedValue, '');
    assert.equal(checkFormFields({ fields: [field({ label: 'First legal name', label_word_ids: ['w0'], raw_text: 'Alex', word_ids: ['w2'] })] }, page).facts.length, 0);
  });
});


describe('over-cited printed labels', () => {
  it('trims a neighbouring line number from an otherwise exact label', () => {
    const doc = documentWords([{ pageNumber: 1, words: ['Employment', 'income', '10100', '42.00'].map((text, i) => ({ text, line: 'a', boxX: i / 5, boxY: .1, boxWidth: .1, boxHeight: .03, confidence: null })) }])!;
    const result = checkFormFields({ fields: [field({ label: 'Employment income', label_word_ids: ['w0', 'w1', 'w2'], raw_text: '42.00', word_ids: ['w3'] })] }, doc);
    assert.equal(result.facts.length, 1);
    assert.equal(result.facts[0]?.fieldLabel, 'Employment income');
  });
});

it('routes a printed tax line to the verified line reader instead of rejecting it twice',()=>{
 const doc=documentWords([{pageNumber:1,words:['Employment','income','|10100|='].map((text,index)=>({text,line:'docling:b1:text',boxX:index/5,boxY:.1,boxWidth:.1,boxHeight:.03,confidence:null}))}])!;
 const result=checkFormFields({fields:[field({label:'Employment income |10100',label_word_ids:['w0','w1'],raw_text:'',word_ids:[],state:'blank'})]},doc,'t1',new Set(['10100']));
 assert.equal(result.dropped,0);
 assert.equal(result.facts.length,0);
 assert.equal(result.coveredByRules,1);
});

it('normalizes OCR letter ambiguity in the EI label, without changing its value',()=>{
 const doc=documentWords([{pageNumber:1,words:['El','benefits','42.00'].map((text,index)=>({text,line:'a',boxX:index/5,boxY:.1,boxWidth:.1,boxHeight:.03,confidence:null}))}])!;
 const result=checkFormFields({fields:[field({label:'EI benefits',label_word_ids:['w0','w1'],raw_text:'42.00',word_ids:['w2']})]},doc);
 assert.equal(result.facts[0]?.extractedValue,'42.00');
});

it('grounds a worksheet row number beside its printed equals sign',()=>{
 const doc=documentWords([{pageNumber:1,words:[
  {text:'=',line:'docling:b1:text',boxX:.7,boxY:.2,boxWidth:.01,boxHeight:.015,confidence:null},
  {text:'28',line:'docling:b2:text',boxX:.95,boxY:.2,boxWidth:.02,boxHeight:.015,confidence:null},
  {text:'29',line:'docling:b3:text',boxX:.95,boxY:.3,boxWidth:.02,boxHeight:.015,confidence:null},
 ]}])!;
 const result=checkFormFields({fields:[field({label:'Line 28',label_word_ids:['w0'],raw_text:'',word_ids:[],state:'blank'})]},doc);
 assert.equal(result.facts.length,1);
 assert.equal(result.facts[0].extractionState,'blank');
 assert.equal(checkFormFields({fields:[field({label:'Line 29',label_word_ids:['w0'],raw_text:'',word_ids:[],state:'blank'})]},doc).facts.length,0);
});
it('uses the independent OCR for the same source region when a label is distorted',()=>{
 const doc=documentWords([{pageNumber:1,words:[
  {text:'Prv',line:'docling:b0:text',boxX:.1,boxY:.2,boxWidth:.3,boxHeight:.04,confidence:null},
  {text:'Province',line:'docling:b0:local-a',boxX:.11,boxY:.21,boxWidth:.07,boxHeight:.015,confidence:null},
  {text:'BC',line:'docling:b0:local-b',boxX:.11,boxY:.23,boxWidth:.03,boxHeight:.015,confidence:null},
 ]}])!;
 const result=checkFormFields({fields:[field({label:'Province',label_word_ids:['w0'],raw_text:'BC',word_ids:['w2']})]},doc);
 assert.equal(result.facts[0]?.fieldLabel,'Province');
 assert.equal(result.facts[0]?.extractedValue,'BC');
});
it('accepts source-equivalent label punctuation and preserves number distinctions',()=>{
 const doc=documentWords([{pageNumber:1,words:['Add','lines','4','to','6.'].map((text,index)=>({text,line:'a',boxX:index/10,boxY:.1,boxWidth:.08,boxHeight:.03,confidence:null}))}])!;
 assert.equal(checkFormFields({fields:[field({label:'Add lines 4 to 6',label_word_ids:['w0','w1','w2','w3','w4'],raw_text:'',word_ids:[],state:'blank'})]},doc).facts.length,1);
 assert.equal(checkFormFields({fields:[field({label:'Add lines 4 to 7',label_word_ids:['w0','w1','w2','w3','w4'],raw_text:'',word_ids:[],state:'blank'})]},doc).facts.length,0);
});
it('keeps values cited only from a broad secondary block held for exact location',()=>{
 const doc=documentWords([{pageNumber:1,words:[{text:'Amount',line:'a',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null},{text:'42.00',line:'docling:secondary:b0',boxX:.1,boxY:.1,boxWidth:.8,boxHeight:.8,confidence:null}]}])!;
 const result=checkFormFields({fields:[field({label:'Amount',label_word_ids:['w0'],raw_text:'42.00',word_ids:['w1']})]},doc);
 assert.equal(result.facts[0]?.extractionState,'unreadable');
});
it('recovers a missing expense label citation from its verified value row',()=>{
 const doc=documentWords([{pageNumber:1,words:[
  {text:'Advertising',line:'docling:b0:local-a',boxX:.1,boxY:.2,boxWidth:.15,boxHeight:.015,confidence:null},
  {text:'42.00',line:'docling:b1:text',boxX:.7,boxY:.2,boxWidth:.08,boxHeight:.015,confidence:null},
  {text:'43.00',line:'docling:b2:text',boxX:.7,boxY:.3,boxWidth:.08,boxHeight:.015,confidence:null},
 ]}])!;
 const result=checkFormFields({fields:[field({label:'Advertising amount',label_word_ids:[],raw_text:'42.00',word_ids:['w1'],value_type:'money'})]},doc);
 assert.equal(result.facts[0]?.fieldLabel,'Advertising');
 assert.equal(result.facts[0]?.extractedValue,'42.00');
 assert.equal(checkFormFields({fields:[field({label:'Advertising amount',label_word_ids:[],raw_text:'43.00',word_ids:['w2'],value_type:'money'})]},doc).facts.length,0);
});
it('holds a worksheet identifier presented as a monetary value',()=>{
 const doc=documentWords([{pageNumber:1,words:['Advertising','4B'].map((text,i)=>({text,line:'a',boxX:.1+i*.5,boxY:.2,boxWidth:.1,boxHeight:.015,confidence:null}))}])!;
 const result=checkFormFields({fields:[field({label:'Advertising',label_word_ids:['w0'],raw_text:'4B',word_ids:['w1'],value_type:'money'})]},doc);
 assert.equal(result.facts[0]?.extractionState,'unreadable');
 assert.equal(result.facts[0]?.extractedValue,'');
});
it('uses one precise OCR label when Docling repeats the same physical label',()=>{
 const doc=documentWords([{pageNumber:1,words:[
  {text:'Advertising',line:'docling:b0:text',boxX:.1,boxY:.2,boxWidth:.15,boxHeight:.015,confidence:null},
  {text:'42.00',line:'docling:b1:text',boxX:.7,boxY:.2,boxWidth:.08,boxHeight:.015,confidence:null},
  {text:'Advertising',line:'docling:b0:local-a',boxX:.102,boxY:.201,boxWidth:.15,boxHeight:.015,confidence:null},
 ]}])!;
 const result=checkFormFields({fields:[field({label:'Advertising amount',label_word_ids:[],raw_text:'42.00',word_ids:['w1'],value_type:'money'})]},doc);
 assert.equal(result.facts[0]?.fieldLabel,'Advertising');
 assert.equal(result.facts[0]?.extractedValue,'42.00');
});

it('holds a value from another printed field instead of assigning it to a distant label', () => {
  const doc = documentWords([{ pageNumber: 1, words: ['First','name','Alex','Spouse','name','Jamie'].map((text,index) => ({ text, line: index < 3 ? 'a' : 'b', boxX: (index % 3) * .2, boxY: index < 3 ? .1 : .7, boxWidth: .15, boxHeight: .03, confidence: null })) }])!;
  const result = checkFormFields({ fields: [field({ label: 'Spouse name', label_word_ids: ['w3','w4'], raw_text: 'Alex', word_ids: ['w2'] })] }, doc);
  assert.equal(result.facts[0]?.extractionState, 'unreadable');
  assert.equal(result.facts[0]?.extractedValue, '');
  assert.ok(result.facts[0]?.holdReason);
  const correct = checkFormFields({ fields: [field({ label: 'Spouse name', label_word_ids: ['w3','w4'], raw_text: 'Jamie', word_ids: ['w5'] })] }, doc);
  assert.equal(correct.facts[0]?.extractedValue, 'Jamie');
});

it('holds a value past another numeric box on the same row', () => {
  const doc = documentWords([{ pageNumber: 1, words: ['14','100.00','16','200.00'].map((text,index) => ({ text, line: 'a', boxX: .1 + index * .2, boxY: .2, boxWidth: .08, boxHeight: .02, confidence: null })) }])!;
  const read = (word: string, raw: string) => checkFormFields({ fields: [field({ label: '14', label_word_ids: ['w0'], raw_text: raw, word_ids: [word], value_type: 'money' })] }, doc, 'tax_form');
  assert.equal(read('w3', '200.00').facts[0]?.extractionState, 'unreadable');
  assert.equal(read('w1', '100.00').facts[0]?.extractedValue, '100.00');
});
it('accepts an amount beyond its own printed tax code within one Docling row',()=>{
 const doc=documentWords([{pageNumber:1,words:[
  {text:'Advertising',line:'docling:b0:t0-r1-c0',boxX:.1,boxY:.2,boxWidth:.2,boxHeight:.02,confidence:null},
  {text:'8521',line:'docling:b1:t0-r1-c1',boxX:.6,boxY:.2,boxWidth:.05,boxHeight:.02,confidence:null},
  {text:'42.00',line:'docling:b2:t0-r1-c2',boxX:.7,boxY:.2,boxWidth:.1,boxHeight:.02,confidence:null},
 ]}])!;
 const result=checkFormFields({fields:[field({label:'Advertising',label_word_ids:['w0'],raw_text:'42.00',word_ids:['w2'],value_type:'money'})]},doc);
 assert.equal(result.facts[0]?.extractedValue,'42.00');
});
