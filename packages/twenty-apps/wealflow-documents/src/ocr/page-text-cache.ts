import { createHash } from 'node:crypto';
import { modelDestinationId } from '../sin-gate/destinations.ts';
import type { ShownPage } from '../sin-gate/gate.ts';
import { OCR_MODEL, type PageText } from './read-page-text.ts';

export const OCR_TEXT_CACHE_PROMPT=createHash('sha256').update(`verified-page-text-v1:${OCR_MODEL}`).digest('hex');
// a page read by the local Claude adapter is kept apart from one Mistral read; Mistral's keys are unchanged
export const pageTextCacheKey=(page:Pick<ShownPage,'dataUrl'>):string=>createHash('sha256').update(`cleared-ocr-v1:${OCR_MODEL}:${modelDestinationId()==='claude'?'claude-local:':''}`).update(page.dataUrl).digest('hex');
type Cache={get:(key:string)=>Promise<unknown>;put:(key:string,value:PageText)=>Promise<void>};
const record=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const cachedText=(value:unknown,pageNumber:number):PageText|undefined=>{
 const data=record(value);
 if(typeof data.text!=='string'||!Array.isArray(data.flags)||data.flags.some(flag=>typeof flag!=='string')||!Array.isArray(data.blocks))return;
 const blocks:PageText['blocks']=[];
 for(const raw of data.blocks){
  const block=record(raw);if(typeof block.kind!=='string'||typeof block.text!=='string')return;
  let box:PageText['blocks'][number]['box']=null;
  if(block.box!==null){const bounds=record(block.box);const {boxX,boxY,boxWidth,boxHeight}=bounds;
   if(![boxX,boxY,boxWidth,boxHeight].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1)||Number(boxX)+Number(boxWidth)>1.0001||Number(boxY)+Number(boxHeight)>1.0001)return;
   box={boxX:Number(boxX),boxY:Number(boxY),boxWidth:Number(boxWidth),boxHeight:Number(boxHeight)};
  }
  blocks.push({kind:block.kind,text:block.text,box});
 }
 return {pageNumber,text:data.text,blocks,flags:data.flags as string[],pagesBilled:0};
};
export const readPageTextCached=async(page:ShownPage,requestId:string,options:{deadlineAt?:number},dependencies:{
 cache?:Cache;
 safe:(page:ShownPage,text:PageText)=>boolean;
 read:(page:ShownPage,requestId:string,options:{deadlineAt?:number})=>Promise<PageText>;
 log?:(event:Record<string,unknown>)=>void;
}):Promise<PageText>=>{
 const cache=dependencies.cache;if(!cache)return dependencies.read(page,requestId,options);
 const key=pageTextCacheKey(page);
 const unavailable=(stage:string,error:unknown)=>dependencies.log?.({event:'ocr_cache_unavailable',stage,errorClass:error instanceof Error?error.name:typeof error});
 try {const cached=cachedText(await cache.get(key),page.pageNumber);if(cached&&dependencies.safe(page,cached)){dependencies.log?.({event:'ocr_cache_hit',pageNumber:page.pageNumber});return cached;}}
 catch(error){unavailable('read',error);}
 const text=await dependencies.read(page,requestId,options);
 if(dependencies.safe(page,text))try {await cache.put(key,text);}catch(error){unavailable('write',error);}
 return text;
};
