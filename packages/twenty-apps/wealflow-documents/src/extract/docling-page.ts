import { sinWordIndexes } from '../sin-gate/views.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import type { CheckedFact } from './check-facts.ts';
import type { PageWords } from './document-words.ts';
import { formFieldName } from './form-fields.ts';

export type DoclingItem = { id: string; kind: string; text: string; box: { boxX: number; boxY: number; boxWidth: number; boxHeight: number }; table?: number; row?: number; column?: number };
export type DoclingLayout = { version: string; items: DoclingItem[]; cleanItems?: DoclingItem[] };
export const doclingPage = (layout: DoclingLayout, pageNumber: number, prefix = 't1', original?: PageWords): { page: PageWords; facts: CheckedFact[] } => {
  if (!Array.isArray(layout.items)) throw new Error('docling_missing_items');
  const words: PageWords['words'] = []; const facts: CheckedFact[] = [];
  for (const item of layout.items) {
    if (typeof item.text !== 'string' || !/^b\d+$/.test(item.id)) throw new Error('docling_invalid_item');
    const { boxX, boxY, boxWidth, boxHeight } = item.box ?? {};
    if (![boxX, boxY, boxWidth, boxHeight].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1) || boxX + boxWidth > 1.0001 || boxY + boxHeight > 1.0001 || boxWidth <= 0 || boxHeight <= 0) throw new Error('docling_invalid_box');
    if (['page_header','page_footer','picture'].includes(item.kind)) continue;
    if (item.kind === 'checkbox_selected' || item.kind === 'checkbox_unselected') {
      const label = item.text.replace(/^\d+\s*/, '').trim();
      if (!label || holdsSin(label) || /\b(?:sin|ssn)\b|social insurance/i.test(label)) continue;
      const checked = item.kind === 'checkbox_selected';
      facts.push({ fieldName: formFieldName(label,pageNumber,`docling_${item.id}`,prefix),fieldLabel:label,extractedValue:String(checked),valueType:'checkbox',extractionState:checked?'checked':'unchecked',sourceMethod:'docling-checkbox',pageNumber,...item.box,confidence:null,holdReason:null });
      continue;
    }
    const region = item.kind === 'table_cell' ? `docling:${item.id}:t${item.table}-r${item.row}-c${item.column}` : `docling:${item.id}:${item.kind.replace(/[^a-z_]/g,'')}`;
    for (const text of item.text.split(/\s+/).filter(Boolean)) words.push({text,line:region,...item.box,confidence:null});
  }
  for (const word of original?.words ?? []) {
    const centerX=word.boxX+word.boxWidth/2;const centerY=word.boxY+word.boxHeight/2;
    const region=layout.items.filter(item=>centerX>=item.box.boxX&&centerX<=item.box.boxX+item.box.boxWidth&&centerY>=item.box.boxY&&centerY<=item.box.boxY+item.box.boxHeight).sort((a,b)=>a.box.boxWidth*a.box.boxHeight-b.box.boxWidth*b.box.boxHeight)[0];
    if (region && ['page_header','page_footer','picture','checkbox_selected','checkbox_unselected'].includes(region.kind)) continue;
    words.push({...word,line:`docling:${region?.id ?? 'local'}:local-${word.line}`});
  }
  for (const [index,block] of (original?.blocks ?? []).entries()) {
    if (!block.box||holdsSin(block.text)) continue;
    for (const text of block.text.split(/\s+/).filter(Boolean)) words.push({text,line:`docling:secondary:b${index}`,...block.box,confidence:null});
  }
  for (const item of layout.cleanItems ?? []) {
    const {boxX,boxY,boxWidth,boxHeight}=item.box ?? {};
    if (typeof item.text!=='string'||!/^b\d+$/.test(item.id)||![boxX,boxY,boxWidth,boxHeight].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1)||boxX+boxWidth>1.0001||boxY+boxHeight>1.0001||boxWidth<=0||boxHeight<=0) throw new Error('docling_invalid_clean_word');
    for (const text of item.text.split(/\s+/).filter(Boolean)) words.push({text,line:`docling:clean:${Number.isInteger(item.row)?`r${item.row}`:item.id}`,...item.box,confidence:null});
  }
  const unsafe=sinWordIndexes(words.map((word,index)=>({id:String(index),text:word.text,line:word.line,box:[word.boxX,word.boxY,word.boxX+word.boxWidth,word.boxY+word.boxHeight]})));
  for (const index of unsafe) words[index].text='***';
  return { page: { pageNumber, words }, facts };
};
