import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ShownPage } from '../sin-gate/gate.ts';
import type { PageText } from './read-page-text.ts';
import { readPageTextCached } from './page-text-cache.ts';
const page=(dataUrl='data:image/png;base64,c3ludGhldGlj',pageNumber=1)=>({dataUrl,pageNumber,words:[]}) as unknown as ShownPage;
const text=(pageNumber=1):PageText=>({pageNumber,text:'Synthetic amount 42.00',blocks:[],flags:[],pagesBilled:1});
const memory=()=>{const values=new Map<string,unknown>();return {get:async(key:string)=>values.get(key),put:async(key:string,value:PageText)=>{values.set(key,structuredClone(value));},values};};
it('reuses identical cleared page OCR without another model call or charge',async()=>{
 const cache=memory();let calls=0;const dependencies={cache,safe:()=>true,read:async()=>{calls++;return text();}};
 const first=await readPageTextCached(page(),'synthetic',{},dependencies);
 const second=await readPageTextCached(page(undefined,8),'synthetic',{},dependencies);
 assert.equal(calls,1);assert.equal(first.pagesBilled,1);assert.equal(second.pagesBilled,0);assert.equal(second.pageNumber,8);assert.equal(second.text,first.text);
});
it('keeps different page images separate',async()=>{
 const cache=memory();let calls=0;const dependencies={cache,safe:()=>true,read:async()=>{calls++;return text();}};
 await readPageTextCached(page('data:image/png;base64,YQ=='),'synthetic',{},dependencies);
 await readPageTextCached(page('data:image/png;base64,Yg=='),'synthetic',{},dependencies);
 assert.equal(calls,2);
});
it('never caches unsafe OCR and rechecks cached text against the current page',async()=>{
 const cache=memory();let safe=false,calls=0;const dependencies={cache,safe:()=>safe,read:async()=>{calls++;return text();}};
 await readPageTextCached(page(),'synthetic',{},dependencies);assert.equal(cache.values.size,0);
 safe=true;await readPageTextCached(page(),'synthetic',{},dependencies);assert.equal(cache.values.size,1);
 safe=false;await readPageTextCached(page(),'synthetic',{},dependencies);assert.equal(calls,3);
});
it('keeps OCR working if the optional cache fails and logs no private error text',async()=>{
 let calls=0;const logs:string[]=[];const cache={get:async()=>{throw Error('PRIVATE SOURCE');},put:async()=>{throw Error('PRIVATE SOURCE');}};
 const result=await readPageTextCached(page(),'synthetic',{}, {cache,safe:()=>true,read:async()=>{calls++;return text();},log:event=>{logs.push(JSON.stringify(event));}});
 assert.equal(calls,1);assert.equal(result.text,text().text);assert(!logs.join('').includes('PRIVATE SOURCE'));
});
