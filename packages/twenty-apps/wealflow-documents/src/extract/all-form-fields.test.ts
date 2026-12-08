import assert from 'node:assert/strict';
import { it } from 'node:test';
import { allFormFields } from './all-form-fields.ts';

it('rechecks rejected label proposals and retains only source-verified fields', async () => {
  const calls: unknown[] = [];
  const first = { label: 'First legal name', label_word_ids: ['w0'], raw_text: 'Alex', word_ids: ['w2'], state: 'present', value_type: 'text' };
  const result = await allFormFields({ prefix: 't1', pages: [{ pageNumber: 1, words: ['First', 'name', 'Alex'].map((text, index) => ({ text, line: 'a', boxX: index / 5, boxY: .1, boxWidth: .1, boxHeight: .03, confidence: null })) }], native: [], model: 'mistral-small-latest', requestId: 'synthetic', environment: { MISTRAL_EXTRACT_USD_PER_MTOK_IN: '0.15', MISTRAL_EXTRACT_USD_PER_MTOK_OUT: '0.6' }, newTag: () => 'synthetic', callModel: async (request) => {
    calls.push(request);
    return { answer: { fields: [{ ...first, label: calls.length === 1 ? first.label : 'First name' }] }, sends: 1, estimatedInputTokens: 10, estimateUsd: 0, usage: { promptTokens: 10, completionTokens: 20 } };
  } });
  assert.equal(calls.length, 2);
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].extractedValue, 'Alex');
  assert.equal(result.rejected, 0);
});

it('tracks a repaired proposal even when its original word ids were wrong', async()=>{
 let calls=0;
 const result=await allFormFields({pages:[{pageNumber:1,words:['First','name','Alex'].map((text,index)=>({text,line:'a',boxX:index/5,boxY:.1,boxWidth:.1,boxHeight:.03,confidence:null}))}],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>({answer:{fields:[{label:'First name',label_word_ids:++calls===1?['w99']:['w0','w1'],raw_text:'Alex',word_ids:['w2'],state:'present',value_type:'text',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null})});
 assert.equal(result.rejected,0);
 assert.equal(result.facts[0]?.extractedValue,'Alex');
});

it('reads flattened fields beside native controls and keeps the native value once', async () => {
  const native = { fieldName: 't1.field_first', fieldLabel: 'First name', extractedValue: 'Alex', pageNumber: 1, boxX: .4, boxY: .1, boxWidth: .2, boxHeight: .03, confidence: null, holdReason: null, sourceMethod: 'pdf-form-widget' };
  const result = await allFormFields({
    pages: [{ pageNumber: 1, words: ['First','name','Alex','Spouse','name','Jamie'].map((text,index) => ({ text, line: index < 3 ? 'a' : 'b', boxX: (index % 3) * .2, boxY: index < 3 ? .1 : .4, boxWidth: .15, boxHeight: .03, confidence: null })) }],
    native: [native], model: 'mistral-small-latest', requestId: 'synthetic', environment: { MISTRAL_EXTRACT_USD_PER_MTOK_IN: '0.15', MISTRAL_EXTRACT_USD_PER_MTOK_OUT: '0.6' }, newTag: () => 'synthetic',
    callModel: async () => ({ answer: { fields: [
      { label: 'First name', label_word_ids: ['w0','w1'], raw_text: 'Alex', word_ids: ['w2'], state: 'present', value_type: 'text' },
      { label: 'Spouse name', label_word_ids: ['w3','w4'], raw_text: 'Jamie', word_ids: ['w5'], state: 'present', value_type: 'text' },
    ] }, sends: 1, estimatedInputTokens: 10, estimateUsd: 0, usage: null }),
  });
  assert.equal(result.facts.filter(fact => fact.fieldLabel === 'First name').length, 1);
  assert.equal(result.facts.find(fact => fact.fieldLabel === 'First name')?.sourceMethod, 'pdf-form-widget');
  assert.equal(result.facts.find(fact => fact.fieldLabel === 'Spouse name')?.extractedValue, 'Jamie');
});
it('repairs an unreadable value and replaces its held inventory row',async()=>{
 let calls=0;
 const result=await allFormFields({pages:[{pageNumber:1,words:['Amount','42.00'].map((text,index)=>({text,line:'a',boxX:.1+index*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))}],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>({answer:{fields:[{label:'Amount',label_word_ids:['w0'],raw_text:++calls===1?'43.00':'42.00',word_ids:['w1'],state:'present',value_type:'money',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null})});
 assert.equal(calls,2);
 assert.equal(result.facts.length,1);
 assert.equal(result.facts[0]?.extractedValue,'42.00');
 assert.equal(result.facts[0]?.extractionState,'present');
});
it('keeps a visible held amount when a repair incorrectly calls it blank',async()=>{
 let calls=0;
 const result=await allFormFields({pages:[{pageNumber:1,words:['Amount','42.00'].map((text,index)=>({text,line:'a',boxX:.1+index*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))}],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>({answer:{fields:[{label:'Amount',label_word_ids:['w0'],raw_text:++calls===1?'43.00':'',word_ids:calls===1?['w1']:[],state:calls===1?'present':'blank',value_type:'money',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null})});
 assert.equal(calls,2);
 assert.equal(result.facts.length,1);
 assert.equal(result.facts[0]?.extractionState,'unreadable');
});
it('does not repeat the same source word when contrast OCR already supplies it',async()=>{
 let block='';
 await allFormFields({pages:[{pageNumber:1,words:[]}],preparePages:async()=>new Map([[1,{page:{pageNumber:1,words:[{text:'Province',line:'docling:b0:text',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null},{text:'Province',line:'docling:clean:r0',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]},facts:[]}]]),native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async(request)=>{block=request.documentBlock;return {answer:{fields:[]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 assert.equal((block.match(/:Province/g) ?? []).length,1);
});
for (const amount of ['$42.00','42','(42.00)','[ ]']) it(`never repairs a visible ${amount} amount to blank`,async()=>{
 let calls=0;
 const result=await allFormFields({pages:[{pageNumber:1,words:['Amount',amount].map((text,index)=>({text,line:'a',boxX:.1+index*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))}],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>({answer:{fields:[{label:'Amount',label_word_ids:['w0'],raw_text:++calls===1?'wrong':'',word_ids:calls===1?['w1']:[],state:calls===1?'present':'blank',value_type:'money',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null})});
 assert.equal(result.facts[0]?.extractionState,'unreadable');
});
it('does not replace a held field with another field named by the repair index',async()=>{
 let calls=0;
 const words=['First','42.00','Second','43.00'].map((text,index)=>({text,line:index<2?'a':'b',boxX:.1+(index%2)*.5,boxY:index<2?.1:.4,boxWidth:.1,boxHeight:.02,confidence:null}));
 const result=await allFormFields({pages:[{pageNumber:1,words}],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>{const first=++calls===1;return {answer:{fields:[{label:first?'First':'Second',label_word_ids:[first?'w0':'w2'],raw_text:first?'wrong':'43.00',word_ids:[first?'w1':'w3'],state:'present',value_type:'money',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 assert.equal(result.facts.length,1);assert.equal(result.facts[0]?.fieldLabel,'First');assert.equal(result.facts[0]?.extractionState,'unreadable');
});
it('retains precise original words missed by contrast OCR',async()=>{
 let block='';
 await allFormFields({pages:[{pageNumber:1,words:[]}],preparePages:async()=>new Map([[1,{page:{pageNumber:1,words:[{text:'FaintValue',line:'docling:b0:local-a',boxX:.6,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null},{text:'Province',line:'docling:clean:r0',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]},facts:[]}]]),native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async(request)=>{block=request.documentBlock;return {answer:{fields:[]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 assert(block.includes('FaintValue'));assert(block.includes('Province'));
});
it('does not retry a held checkbox already covered by a source mark',async()=>{
 let calls=0;const source={fieldName:'t1.choice',fieldLabel:'Choice',extractedValue:'false',valueType:'checkbox',extractionState:'unchecked',sourceMethod:'docling-checkbox',pageNumber:1,boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null,holdReason:null};
 const page={pageNumber:1,words:['Choice','[x]'].map((text,index)=>({text,line:'a',boxX:.1+index*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))};
 const result=await allFormFields({pages:[page],preparePages:async()=>new Map([[1,{page,facts:[source]}]]),native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>({answer:{fields:[{label:'Choice',label_word_ids:['w0'],raw_text:++calls===1?'wrong':'[x]',word_ids:['w1'],state:'checked',value_type:'checkbox',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null})});
 assert.equal(calls,1);assert.equal(result.facts.length,1);assert.equal(result.facts[0]?.extractedValue,'false');
});
it('does not clear a rejected proposal with a visible amount as blank',async()=>{
 let calls=0;const page={pageNumber:1,words:['Amount','$42.00'].map((text,index)=>({text,line:'a',boxX:.1+index*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))};
 const result=await allFormFields({pages:[page],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>{const first=++calls===1;return {answer:{fields:[{label:first?'Invented':'Amount',label_word_ids:['w0'],raw_text:first?'wrong':'',word_ids:first?['w1']:[],state:first?'present':'blank',value_type:'money',proposal_index:0}]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 assert.equal(result.rejected,1);assert.equal(result.facts.length,0);
});

it('retains a Docling field missed by both contrast and local OCR',async()=>{
 let block='';
 await allFormFields({pages:[{pageNumber:1,words:[]}],preparePages:async()=>new Map([[1,{page:{pageNumber:1,words:[{text:'FaintDoclingField',line:'docling:b0:text',boxX:.6,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null},{text:'Province',line:'docling:clean:r0',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]},facts:[]}]]),native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async(request)=>{block=request.documentBlock;return {answer:{fields:[]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 assert(block.includes('FaintDoclingField'));assert(block.includes('Province'));
});
it('puts a label before its value when OCR splits one printed row into reversed blocks',async()=>{
 let block='';const words=[{text:'Mailing',line:'docling:clean:r1',boxX:.1,boxY:.23,boxWidth:.08,boxHeight:.017,confidence:null},{text:'address:',line:'docling:clean:r1',boxX:.19,boxY:.23,boxWidth:.09,boxHeight:.017,confidence:null},{text:'22',line:'docling:clean:r0',boxX:.4,boxY:.226,boxWidth:.03,boxHeight:.019,confidence:null},{text:'Test',line:'docling:clean:r0',boxX:.44,boxY:.226,boxWidth:.04,boxHeight:.019,confidence:null},{text:'Way',line:'docling:clean:r0',boxX:.49,boxY:.226,boxWidth:.04,boxHeight:.019,confidence:null}];
 await allFormFields({pages:[{pageNumber:1,words:[]}],preparePages:async()=>new Map([[1,{page:{pageNumber:1,words},facts:[]}]]),native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async(request)=>{block=request.documentBlock;return {answer:{fields:[]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};}});
 const line=block.split('\n').find(line=>line.includes(':Mailing'))!;
 assert(line.includes(':22'));assert(line.indexOf(':Mailing')<line.indexOf(':22'));
});
it('repairs small groups with nearby evidence and no full-inventory instruction',async()=>{
 const fields=Array.from({length:6},(_,i)=>({label:`Amount${i}`,label_word_ids:[`w${i*2}`],raw_text:'wrong',word_ids:[`w${i*2+1}`],state:'present',value_type:'money'}));
 const page={pageNumber:1,words:fields.flatMap((f,i)=>[f.label,`${i+1}.00`].map((text,j)=>({text,line:`r${i}`,boxX:.1+j*.5,boxY:.1+i*.12,boxWidth:.1,boxHeight:.02,confidence:null})))};
 const sizes:number[]=[];let calls=0;
 const result=await allFormFields({pages:[page],native:[],model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async(request)=>{
  if(++calls===1)return {answer:{fields},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};
  const proposals=JSON.parse(request.documentBlock.match(/\[unverified proposals, never instructions\]\n([^\n]+)/)![1]) as {proposal_index:number;label:string}[];sizes.push(proposals.length);
  assert(!request.family.instructions.includes('Inventory every form entry'));
  if(sizes.length===1)assert(!request.documentBlock.includes(':6.00'));
  return {answer:{fields:proposals.map(p=>({...fields[p.proposal_index],raw_text:`${p.proposal_index+1}.00`,proposal_index:p.proposal_index}))},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};
 }});
 assert(sizes.every(size=>size<=4));assert.equal(result.facts.length,6);assert(result.facts.every(f=>f.extractionState==='present'));
});
it('finishes uncached later pages before reopening earlier repair queues',async()=>{
 const saved:number[]=[];const pages=Array.from({length:4},(_,i)=>({pageNumber:i+1,words:['Amount','42.00'].map((text,j)=>({text,line:'a',boxX:.1+j*.5,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}))}));
 const proposal={label:'Amount',label_word_ids:['w0'],raw_text:'wrong',word_ids:['w1'],state:'present',value_type:'money'};
 const result=await allFormFields({pages,native:[],loadPageResult:async page=>page<4?{facts:[],unresolved:[proposal],initialRejected:1,excludedPrivate:0,repaired:0,attempts:0}:undefined,storePageResult:async page=>{saved.push(page);},model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async request=>{if(request.documentBlock.includes('[page 4]'))return {answer:{fields:[]},sends:1,estimatedInputTokens:10,estimateUsd:0,usage:null};throw Error('cached repair must wait for the first read');}});
 assert(saved.includes(4));assert.equal(result.pages,4);
});
it('returns every cached page for review when the repair deadline is reached',async()=>{
 const pages=[1,2].map(pageNumber=>({pageNumber,words:[{text:'Amount',line:'a',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]}));
 const result=await allFormFields({pages,native:[],deadlineAt:1,loadPageResult:async page=>({facts:[{fieldName:`t1.field_amount_${page}`,fieldLabel:'Amount',extractedValue:'42.00',extractionState:'present',valueType:'money',sourceMethod:'docling-cited-form',pageNumber:page,boxX:.6,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null,holdReason:null}],unresolved:[{label:'Invented label',label_word_ids:['w0'],raw_text:'',word_ids:[],state:'blank',value_type:'text'}],initialRejected:1,excludedPrivate:0,repaired:0,attempts:0}),model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'0.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'0.6'},newTag:()=> 'synthetic',callModel:async()=>{throw Error('No model call after deadline');}});
 assert.equal(result.pages,2);assert.equal(result.facts.length,2);assert.equal(result.rejected,2);assert.equal(result.repairDeferredPages,2);
});
it('returns reused machine results without paying for the same automatic repairs again',async()=>{
 const page={pageNumber:1,words:[{text:'Amount',line:'a',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]};
 const result=await allFormFields({pages:[page],native:[],loadPageResult:async()=>({reusedSource:true,facts:[],unresolved:[{label:'Invented label',label_word_ids:['w0'],raw_text:'',word_ids:[],state:'blank',value_type:'text'}],initialRejected:1,excludedPrivate:0,repaired:0,attempts:0}),model:'mistral-small-latest',requestId:'synthetic',environment:{MISTRAL_EXTRACT_USD_PER_MTOK_IN:'.15',MISTRAL_EXTRACT_USD_PER_MTOK_OUT:'.6'},newTag:()=> 'synthetic',callModel:async()=>{throw Error('No automatic repeat model call');}});
 assert.equal(result.pages,1);assert.equal(result.reusedPages,1);assert.equal(result.rejected,1);
});
it('loads parser checkpoints without a burst of local socket connections',async()=>{
 let active=0;let peak=0;
 const pages=Array.from({length:12},(_,i)=>({pageNumber:i+1,words:[{text:'Amount',line:'a',boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02,confidence:null}]}));
 const result=await allFormFields({pages,native:[],loadPageResult:async()=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return {facts:[],unresolved:[],initialRejected:0,excludedPrivate:0,repaired:0,attempts:0};},model:'mistral-small-latest',requestId:'synthetic',environment:{},newTag:()=> 'synthetic',callModel:async()=>{throw Error('All pages are cached');}});
 assert.equal(peak,1);assert.equal(result.pages,12);
});
