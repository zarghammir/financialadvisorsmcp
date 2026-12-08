import assert from 'node:assert/strict';
import { it } from 'node:test';
import { doclingPage } from './docling-page.ts';
const box={boxX:.1,boxY:.2,boxWidth:.3,boxHeight:.04};
it('keeps region text, table coordinates, and marked choices as separate source evidence',()=>{
 const result=doclingPage({version:'synthetic',items:[{id:'b0',kind:'text',text:'First name Alex',box},{id:'b1',kind:'checkbox_selected',text:'4 Divorced',box:{...box,boxY:.4}},{id:'b2',kind:'checkbox_unselected',text:'1 Married',box:{...box,boxY:.5}},{id:'b3',kind:'table_cell',text:'Investment income',box:{...box,boxY:.6},table:0,row:2,column:0}]},1);
 assert.equal(result.facts.find(f=>f.fieldLabel==='Divorced')?.extractedValue,'true');
 assert.equal(result.facts.find(f=>f.fieldLabel==='Married')?.extractedValue,'false');
 assert(result.page.words.some(w=>w.line.includes('r2-c0')));
 assert.equal(result.page.words.filter(w=>w.text==='Divorced').length,0);
 assert(result.page.words.every(w=>w.boxX===.1));
});
it('rejects invalid source boxes and excludes private identifiers',()=>{
 assert.throws(()=>doclingPage({version:'synthetic',items:[{id:'b0',kind:'text',text:'Invalid',box:{...box,boxX:2}}]},1));
 const result=doclingPage({version:'synthetic',items:[{id:'b0',kind:'checkbox_selected',text:'SIN',box}]},1);
 assert.equal(result.facts.length,0);
});
it('masks identifiers found by the local OCR before creating model words',()=>{
 const result=doclingPage({version:'synthetic',items:[{id:'b0',kind:'text',text:'Social insurance number 046454286',box}]},1);
 assert.equal(result.page.words.some(w=>w.text.includes('046454286')),false);
});
it('retains independent OCR text and exact word boxes beside the Docling layout',()=>{
 const original={pageNumber:1,words:[{text:'First',line:'p1-l1',boxX:.11,boxY:.21,boxWidth:.04,boxHeight:.015,confidence:null},{text:'name',line:'p1-l1',boxX:.16,boxY:.21,boxWidth:.05,boxHeight:.015,confidence:null},{text:'Alex',line:'p1-l1',boxX:.22,boxY:.21,boxWidth:.05,boxHeight:.015,confidence:null}]};
 const result=doclingPage({version:'synthetic',items:[{id:'b0',kind:'text',text:'Frst nm Alx',box}]},1,'t1',original);
 assert(result.page.words.some(w=>w.text==='First'&&w.boxX===.11&&w.line.startsWith('docling:b0:')));
 assert(result.page.words.some(w=>w.text==='Frst'));
});
it('adds the masked OCR block text as a secondary label source',()=>{
 const original={pageNumber:1,words:[],blocks:[{kind:'text',text:'Province of residence',box}]};
 const result=doclingPage({version:'synthetic',items:[]},1,'t1',original);
 assert(result.page.words.some(w=>w.text==='Province'&&w.line.startsWith('docling:secondary:')));
});
it('appends contrast OCR without changing existing word positions and masks private numbers',()=>{
 const original={pageNumber:1,words:[{text:'Original',line:'a',...box,confidence:null}]};
 const result=doclingPage({version:'synthetic',items:[{id:'b0',kind:'text',text:'Primary',box}],cleanItems:[{id:'b0',kind:'clean_word',text:'Provinces',box},{id:'b1',kind:'clean_word',text:'046454286',box}]},1,'t1',original);
 assert.deepEqual(result.page.words.slice(0,2).map(w=>w.text),['Primary','Original']);
 assert(result.page.words.some(w=>w.text==='Provinces'&&w.line.startsWith('docling:clean:')));
 assert.equal(result.page.words.some(w=>w.text.includes('046454286')),false);
});
it('keeps words from one contrast OCR line together',()=>{
 const result=doclingPage({version:'synthetic',items:[],cleanItems:[{id:'b0',kind:'clean_word',row:7,text:'Province',box},{id:'b1',kind:'clean_word',row:7,text:'of',box},{id:'b2',kind:'clean_word',row:7,text:'residence',box}]},1);
 assert.equal(new Set(result.page.words.map(word=>word.line)).size,1);
});
