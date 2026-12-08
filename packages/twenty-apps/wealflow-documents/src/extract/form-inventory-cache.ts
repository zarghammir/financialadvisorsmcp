import { createHash } from 'node:crypto';
import type { PreparedFormPage } from './all-form-fields.ts';
import { FORM_FIELD_INSTRUCTIONS } from './form-fields.ts';

export const formInventoryCacheKey = (source: {
  documentId: string;
  model: string;
  prefix: string;
  prepared: PreparedFormPage;
  coveredTaxLines: readonly string[];
}): string => createHash('sha256').update(JSON.stringify({
  version: 11,
  instructions: FORM_FIELD_INSTRUCTIONS,
  ...source,
  coveredTaxLines: [...source.coveredTaxLines].sort(),
})).digest('hex');

type SharedSource=Omit<Parameters<typeof formInventoryCacheKey>[0],'documentId'>&{documentDigest:string};
export const sharedFormInventoryCacheKey=(source:SharedSource):string=>{
 if(!/^[a-f0-9]{64}$/.test(source.documentDigest))throw Error('invalid_document_digest');
 return formInventoryCacheKey({documentId:`file-sha256:${source.documentDigest}`,model:source.model,prefix:source.prefix,prepared:source.prepared,coveredTaxLines:source.coveredTaxLines});
};
const privateRecordKeys=new Set(['id','personId','companyId','extractedDocumentId','status','reviewedById','reviewedAt','reviewSeal','editedValue']);
const containsRecordData=(value:unknown):boolean=>Array.isArray(value)?value.some(containsRecordData):value!==null&&typeof value==='object'&&Object.entries(value).some(([key,item])=>privateRecordKeys.has(key)||containsRecordData(item));
export const readSharedFormInventory=(value:unknown):import('./all-form-fields.ts').FormPageResult|undefined=>{
 if(!value||typeof value!=='object'||Array.isArray(value)||containsRecordData(value))return;
 const data=value as Record<string,unknown>;
 if(!Array.isArray(data.facts)||!Array.isArray(data.unresolved))return;
 for(const raw of data.facts){if(!raw||typeof raw!=='object')return;const fact=raw as Record<string,unknown>;
  if(typeof fact.fieldName!=='string'||typeof fact.extractedValue!=='string'||!Number.isInteger(fact.pageNumber)||Number(fact.pageNumber)<1||![fact.boxX,fact.boxY,fact.boxWidth,fact.boxHeight].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1))return;
 }
 if(data.heldProposals!==undefined&&(!Array.isArray(data.heldProposals)||data.heldProposals.some(raw=>!raw||typeof raw!=='object'||typeof (raw as {fieldName?:unknown}).fieldName!=='string')))return;
 const count=(key:string)=>Number.isSafeInteger(data[key])&&Number(data[key])>=0?Number(data[key]):0;
 return {facts:data.facts as import('./check-facts.ts').CheckedFact[],unresolved:data.unresolved,heldProposals:data.heldProposals as import('./all-form-fields.ts').FormPageResult['heldProposals'],initialRejected:count('initialRejected'),excludedPrivate:count('excludedPrivate'),repaired:count('repaired'),attempts:count('attempts'),coveredByRules:count('coveredByRules')};
};
