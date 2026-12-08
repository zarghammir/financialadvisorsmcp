import assert from 'node:assert/strict';
import { it } from 'node:test';
import { formInventoryCacheKey } from './form-inventory-cache.ts';

it('scopes inventory results to the document, page, model, and complete prepared sources', () => {
  const source = { documentId: 'synthetic-one', model: 'mistral-small-latest', prefix: 't1', coveredTaxLines: ['10100'], prepared: { page: { pageNumber: 1, words: [{ text: 'Synthetic', line: 'a', boxX: .1, boxY: .1, boxWidth: .1, boxHeight: .02, confidence: null }] }, facts: [] } };
  const key = formInventoryCacheKey(source);
  assert.equal(formInventoryCacheKey(structuredClone(source)), key);
  assert.notEqual(formInventoryCacheKey({ ...source, documentId: 'synthetic-two' }), key);
  assert.notEqual(formInventoryCacheKey({ ...source, model: 'mistral-large-latest' }), key);
  assert.notEqual(formInventoryCacheKey({ ...source, coveredTaxLines: [] }), key);
  assert.notEqual(formInventoryCacheKey({ ...source, prepared: { ...source.prepared, page: { ...source.prepared.page, pageNumber: 2 } } }), key);
  assert.notEqual(formInventoryCacheKey({ ...source, prepared: { ...source.prepared, page: { ...source.prepared.page, words: [...source.prepared.page.words, { ...source.prepared.page.words[0], text: 'Recovered', line: 'docling:b0:local-a' }] } } }), key);
});

it('invalidates inventories created before numeric source boundaries were checked', async () => {
  const { createHash } = await import('node:crypto');
  const { FORM_FIELD_INSTRUCTIONS } = await import('./form-fields.ts');
  const source = { documentId: 'synthetic-one', model: 'mistral-small-latest', prefix: 't1', coveredTaxLines: [], prepared: { page: { pageNumber: 1, words: [] }, facts: [] } };
  const earlier = createHash('sha256').update(JSON.stringify({ version: 2, instructions: FORM_FIELD_INSTRUCTIONS, ...source, coveredTaxLines: [] })).digest('hex');
  assert.notEqual(formInventoryCacheKey(source), earlier);
});
it('shares only the same complete PDF with the same prepared evidence',async()=>{
 const {sharedFormInventoryCacheKey}=await import('./form-inventory-cache.ts');
 const source={documentDigest:'a'.repeat(64),model:'mistral-small-latest',prefix:'t1',coveredTaxLines:['10100'],prepared:{page:{pageNumber:1,words:[]},facts:[]}};
 assert.equal(sharedFormInventoryCacheKey(source),sharedFormInventoryCacheKey(structuredClone(source)));
 assert.notEqual(sharedFormInventoryCacheKey(source),sharedFormInventoryCacheKey({...source,documentDigest:'b'.repeat(64)}));
 assert.notEqual(sharedFormInventoryCacheKey(source),sharedFormInventoryCacheKey({...source,prepared:{...source.prepared,page:{...source.prepared.page,pageNumber:2}}}));
 assert.throws(()=>sharedFormInventoryCacheKey({...source,documentDigest:''}));
});
it('refuses shared cache entries containing document ownership or review decisions',async()=>{
 const {readSharedFormInventory}=await import('./form-inventory-cache.ts');
 const result={facts:[{fieldName:'t1.city',extractedValue:'Synthetic City',pageNumber:1,boxX:.1,boxY:.1,boxWidth:.1,boxHeight:.02}],unresolved:[],initialRejected:0,excludedPrivate:0,repaired:0,attempts:0};
 assert(readSharedFormInventory(result));
 for(const key of ['id','personId','companyId','extractedDocumentId','status','reviewedById','reviewedAt','reviewSeal','editedValue'])assert.equal(readSharedFormInventory({...result,facts:[{...result.facts[0],[key]:'other-document-data'}]}),undefined);
});
