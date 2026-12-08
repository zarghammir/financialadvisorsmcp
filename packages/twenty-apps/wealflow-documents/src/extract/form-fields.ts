import { T1_CODES } from './line-codes.ts';
import type { CheckedFact } from './check-facts.ts';
import { pageLines, type DocumentWord, type DocumentWords } from './document-words.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import type { JsonSchema } from './validate-json.ts';
import { FORM_FIELD_CANONICAL_NAMES } from '../fact-year/value-year.ts';
import { FIELD_BLANK_SENTENCE } from '../review/plain-blank.ts';

export const FORM_FIELD_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    label: { type: 'string' }, label_word_ids: { type: 'array', items: { type: 'string' } },
    raw_text: { type: 'string' }, word_ids: { type: 'array', items: { type: 'string' } },
    state: { type: 'string', enum: ['present', 'blank', 'checked', 'unchecked', 'unreadable'] },
    value_type: { type: 'string', enum: ['text', 'money', 'date', 'number', 'checkbox'] },
  },
  required: ['label', 'label_word_ids', 'raw_text', 'word_ids', 'state', 'value_type'],
  additionalProperties: false,
};

export const FORM_REPAIR_SCHEMA: JsonSchema = {
  ...FORM_FIELD_SCHEMA,
  properties: { ...FORM_FIELD_SCHEMA.properties, proposal_index: { type: 'integer' } },
  required: [...(FORM_FIELD_SCHEMA.required ?? []), 'proposal_index'],
};

export const FORM_FIELD_INSTRUCTIONS = [
  'Inventory every form entry on this page, including blank entries, checkboxes, radio choices, repeated table cells, addresses, dates, spouse and dependant information.',
  'Return field labels and entered values, citations, types, and states only. Do not add descriptions, explanations, or reasoning.',
  'Several OCR readings describe the same page. Return each physical input once. Prefer clear contrast words when other readings are distorted. Never invent a field from a watermark, heading, preprinted rate, row marker, or an entered amount used as a label.',
  'Printed tax codes such as 8521 and worksheet markers such as 4B identify fields. They are never monetary values. Bullets, equals signs, and triangles are not checkbox choices. Cite the actual input amount beside its printed label and tax code. Include a printed code in the label citation when it separates the label from the value.',
  'A tax box number is a field identifier, never its entered value. Keep each form copy and each table row distinct.',
  'Do not limit extraction to a predefined field list. Never include a social insurance number.',
  'Copy the complete printed field label exactly. Cite every word in label_word_ids, not just the first word. Never add section headings, inferred words, Line N prefixes, or explanations to the label. Repeated fields stay distinct through their source ids and page positions.',
  'For each filled field, raw_text must exactly match its cited word_ids, in their printed order.',
  'Underscore lines and dot leaders mark empty boxes. Report them as blank with empty raw_text and word_ids.',
  'Use blank only for an empty input box with its label printed. Use unreadable when the value cannot be verified. Never turn a missing value into zero or false.',
  'Use checked or unchecked only when the cited words contain the actual checkbox mark or explicit Yes/No answer. Otherwise use unreadable. Never infer a checkbox from a nearby name.',
  'Do not return headings, instructions, or labels without an input field. Do not repeat any entry identified by a 5-digit tax line code, including blank entries: a separate reader inventories those.',
  'Read every column in repeated rows. Keep each occurrence separate. Cite the specific row and column words as part of its label.',
].join('\n');

const record = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const normal = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const normalLabel = (value: string) => normal(value.replace(/^[|=+−–—-]*\s*(?:Line\s+)?(\d{1,3})\s*[|=+−–—-]*$/i, '$1').replace(/\bE[lI]\b/g, 'EI').replace(/[|•·●▪◦‣]/gu, '').replace(/[–—−]/gu, '-').trim().replace(/[:：]$/, ''));
const sourceLabel = (text: string) => {
  const references: string[]=[];
  const body=text.replace(/\(line\s+\d{5}\)/gi,reference=>{references.push(reference);return '';});
  return [...`${body} ${references.join(' ')}`.normalize('NFKC').matchAll(/[\p{L}\p{N}]+|[+−×÷%]/gu)].map(match=>match[0].replace(/[Il]/g,'i').toLowerCase()).join(' ');
};
const privateLabel = /\b(?:sin|ssn)\b|social insurance|social security|num[eé]ro d.assurance/i;
const on = /^(?:\[\s*x\s*\]|☑|☒|✓|✔|x|yes|oui|true)$/i;
const off = /^(?:\[\s*\]|☐|□|no|non|false|off)$/i;

export const formFieldName = (label: string, page: number, occurrence: number | string, prefix = 't1') => {
  const slug = label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 100);
  // const canonical: Record<string, string> = { first_name: 'first_name', last_name: 'last_name', date_of_birth: 'date_of_birth', tax_year: 'tax_year', email_address: 'email' };
  // #1228: one map, so the names the year move leaves alone are the names this gives
  const canonical = FORM_FIELD_CANONICAL_NAMES;
  let first = 2166136261; let second = 2246822507;
  for (const char of String(occurrence)) { first = Math.imul(first ^ char.charCodeAt(0), 16777619); second = Math.imul(second ^ char.charCodeAt(0), 3266489909); }
  const source = typeof occurrence === 'number' ? String(occurrence) : `${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
  return canonical[slug] ? `${prefix}.${canonical[slug]}` : `${prefix}.field_${slug || 'unlabelled'}_p${page}_${source}`;
};

const cited = (value: unknown, document: DocumentWords): DocumentWord[] | undefined => {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) return undefined;
  const words = value.map((id) => document.byId.get(id));
  if (words.some((word) => word === undefined) || new Set(value).size !== value.length) return undefined;
  return words as DocumentWord[];
};

// Recover partial citations only when the complete text is printed at that anchor.
const alignPrintedText = (text: string, anchors: DocumentWord[], document: DocumentWords, label: boolean, valueAnchors: DocumentWord[] = []): DocumentWord[] | undefined => {
  const normalize = label ? normalLabel : normal;
  const expected = normalize(text);
  if (!expected || (!anchors.length && !valueAnchors.length) || expected.length > 2000) return undefined;
  const page = anchors[0]?.pageNumber ?? valueAnchors[0]?.pageNumber;
  if (anchors.some((word) => word.pageNumber !== page)) return undefined;
  const onPage = document.words.filter((word) => word.pageNumber === page);
  const orders = [onPage, pageLines(onPage).flat()];
  const matches = new Map<string, DocumentWord[]>();
  for (const order of orders) {
    for (let start = 0; start < order.length; start++) {
      const candidate: DocumentWord[] = [];
      for (let end = start; end < Math.min(order.length, start + 100); end++) {
        candidate.push(order[end]);
        const actual = normalize(candidate.map((word) => word.text).join(' '));
        if (actual.length > expected.length) break;
        if (actual !== expected) continue;
        const overlaps = label
          ? anchors.some((anchor) => candidate.some((word) => word.id === anchor.id))
          : anchors.every((anchor) => candidate.some((word) => word.id === anchor.id));
        const marker = label && anchors.length === 1 && /^(?:[A-Z]\)|\(?\d{1,3}[.)]?)$/i.test(anchors[0].text);
        const adjacent = marker && candidate[0].line === anchors[0].line && candidate[0].boxX >= anchors[0].boxX && candidate[0].boxX - (anchors[0].boxX + anchors[0].boxWidth) < .08;
        const worksheet = label && /^\d{1,3}$/.test(expected) && anchors.length===1 && /^[=+−–—-]+$/.test(anchors[0].text) && anchors[0].boxHeight<.035 && candidate.length===1 && candidate[0].boxX>=anchors[0].boxX && candidate[0].boxX-anchors[0].boxX<.3 && Math.abs(candidate[0].boxY-anchors[0].boxY)<Math.max(candidate[0].boxHeight,anchors[0].boxHeight)*.6;
        const independent = label && anchors.every(anchor=>anchor.line.startsWith('docling:')) && candidate.every(word=>word.line.includes(':local-')&&anchors.some(anchor=>anchor.line.split(':')[1]===word.line.split(':')[1]));
        const valueRow = label && valueAnchors.length>0 && valueAnchors.every(word=>word.pageNumber===page&&word.boxHeight<.04&&!word.line.startsWith('docling:secondary:')) && candidate.every(word=>word.boxHeight<.05) && candidate.some(word=>valueAnchors.some(value=>Math.abs(word.boxY+word.boxHeight/2-value.boxY-value.boxHeight/2)<Math.max(word.boxHeight,value.boxHeight)*.75)) && Math.max(...candidate.map(word=>word.boxX+word.boxWidth))<=Math.min(...valueAnchors.map(word=>word.boxX))+.01;
        if (overlaps || adjacent || worksheet || independent || valueRow) {
          const precise = /^\d{1,3}$/.test(expected) ? candidate.filter(word=>normalize(word.text)===expected) : candidate;
          const selected = precise.length ? precise : candidate;
          matches.set(selected.map(word=>word.id).join('_'),[...selected]);
        }
        break;
      }
    }
  }
  const anchored=[...matches.values()].filter(candidate=>candidate.some(word=>anchors.some(anchor=>anchor.id===word.id)));
  if (anchored.length === 1) return anchored[0];
  const candidates = [...matches.values()];
  if (candidates.length === 1) return candidates[0];
  const precise = candidates.filter(candidate => candidate.every(word => word.line.includes(':local-')));
  if (label && precise.length === 1 && candidates.every(candidate => candidate.every(word => {
    const region = word.line.split(':')[1];
    return precise[0].some(source => source.line.split(':')[1] === region && Math.abs(source.boxY - word.boxY) < .01);
  }))) return precise[0];
  return undefined;
};

const tableCell = (word: DocumentWord, document: DocumentWords): string | undefined => {
  const direct=word.line.match(/:t(\d+)-r(\d+)-c(\d+)$/);
  if (direct) return direct.slice(1).join(':');
  const x=word.boxX+word.boxWidth/2;const y=word.boxY+word.boxHeight/2;
  const cells=new Set((document.layoutWords ?? document.words).filter(source=>source.pageNumber===word.pageNumber&&/:t\d+-r\d+-c\d+$/.test(source.line)&&x>=source.boxX&&x<=source.boxX+source.boxWidth&&y>=source.boxY&&y<=source.boxY+source.boxHeight).map(source=>source.line.match(/:t(\d+)-r(\d+)-c(\d+)$/)!.slice(1).join(':')));
  return cells.size===1 ? [...cells][0] : undefined;
};

const relatedFieldWords = (labels: readonly DocumentWord[], values: readonly DocumentWord[], document: DocumentWords, checkbox: boolean): boolean => {
  const bounds = (words: readonly DocumentWord[]) => ({
    left: Math.min(...words.map(word => word.boxX)), right: Math.max(...words.map(word => word.boxX + word.boxWidth)),
    top: Math.min(...words.map(word => word.boxY)), bottom: Math.max(...words.map(word => word.boxY + word.boxHeight)),
  });
  const label = bounds(labels); const value = bounds(values);
  const height = Math.max(label.bottom - label.top, value.bottom - value.top);
  if (height > .12) return false;
  const sameRow = Math.min(label.bottom, value.bottom) >= Math.max(label.top, value.top) - .005;
  const beside = sameRow && (value.left >= label.right - .02 || (checkbox && value.right <= label.left + .02));
  const below = value.top >= label.bottom - .005 && value.top - label.bottom <= .06 && value.right >= label.left && value.left <= label.right;
  if (!beside && !below) return false;
  const cited = new Set([...labels, ...values].map(word => word.id));
  return !document.words.some(word => {
    if (word.pageNumber !== labels[0].pageNumber || cited.has(word.id) || !/[\p{L}\p{N}]/u.test(word.text)) return false;
    const centerY = word.boxY + word.boxHeight / 2;
    if (beside && /^\d{4,5}$/.test(word.text) && labels.some(label=>/[\p{L}]/u.test(label.text))) {
      const labelCell=tableCell(labels[0],document);const valueCell=tableCell(values[0],document);const codeCell=tableCell(word,document);
      if (labelCell&&valueCell&&codeCell) {
        const [table,row,column]=codeCell.split(':');
        if (column==='1'&&labelCell===`${table}:${row}:0`&&valueCell===`${table}:${row}:2`) return false;
      }
    }
    if (beside) return centerY >= Math.max(label.top, value.top) && centerY <= Math.min(label.bottom, value.bottom) && word.boxX >= Math.min(label.right, value.right) && word.boxX + word.boxWidth <= Math.max(label.left, value.left);
    return centerY > label.bottom && centerY < value.top && word.boxX < value.right && word.boxX + word.boxWidth > value.left;
  });
};

export const checkFormFields = (answer: unknown, document: DocumentWords, prefix = 't1', coveredTaxLines?: ReadonlySet<string>): { facts: CheckedFact[]; dropped: number; unresolved: unknown[]; excludedPrivate: number; coveredByRules: number; held: {fieldName:string;proposal:unknown}[] } => {
  const fields = record(answer).fields;
  const facts: CheckedFact[] = [];
  let dropped = 0;
  let excludedPrivate = 0;
  let coveredByRules = 0;
  const unresolved: unknown[] = [];
  const held: {fieldName:string;proposal:unknown}[] = [];
  const reject = (entry: unknown) => { dropped++; unresolved.push(entry); };
  if (!Array.isArray(fields)) return { facts, dropped: 1, unresolved, excludedPrivate, coveredByRules, held };
  const seen = new Set<string>();
  for (const entry of fields) {
    const field = record(entry);
    let label = typeof field.label === 'string' ? field.label.trim() : '';
    const raw = typeof field.raw_text === 'string' ? field.raw_text : '';
    if (privateLabel.test(label) || holdsSin(label)) { excludedPrivate++; continue; }
    let values = cited(field.word_ids, document);
    if (values?.length && normal(values.map(word=>word.text).join(' '))!==normal(raw)) values=alignPrintedText(raw,values,document,false);
    const valueAnchors=values?.length && normal(values.map(word=>word.text).join(' '))===normal(raw) ? values : [];
    let labels = cited(field.label_word_ids, document);
    if (prefix === 't1' && coveredTaxLines?.size && labels?.length) {
      const regions = new Set(labels.map(word=>word.line));
      const printed = document.words.filter(word=>regions.has(word.line)).map(word=>word.text).join(' ');
      const code = printed.match(/(?:^|[^0-9])(\d{5})[|=+−–—-]*\s*$/)?.[1];
      if (code && coveredTaxLines.has(code)) { coveredByRules++;continue; }
    }
    if (labels?.length && sourceLabel(labels.map(word=>word.text).join(' '))===sourceLabel(label)) label=labels.map(word=>word.text).join(' ').trim();
    if (labels?.length && normalLabel(labels.map((word) => word.text).join(' ')) !== normalLabel(label)) labels = alignPrintedText(label, labels, document, true, valueAnchors);
    if (!labels?.length && valueAnchors.length) labels=alignPrintedText(label,[],document,true,valueAnchors);
    if (!labels?.length && valueAnchors.length && field.value_type==='money' && /\s+amount$/i.test(label)) {
      const printed=label.replace(/\s+amount$/i,'');const found=alignPrintedText(printed,[],document,true,valueAnchors);
      if (found) {labels=found;label=found.map(word=>word.text).join(' ');}
    }
    let state = String(field.state);
    const type = String(field.value_type);
    const validState = ['present', 'blank', 'checked', 'unchecked', 'unreadable'].includes(state);
    if (!label || label.length > 500 || !labels?.length || normalLabel(labels.map((word) => word.text).join(' ')) !== normalLabel(label)) { reject(entry); continue; }
    const page = labels[0].pageNumber;
    if (labels.some((word) => word.pageNumber !== page)) { reject(entry); continue; }
    if (values?.length && normal(values.map((word) => word.text).join(' ')) !== normal(raw)) values = alignPrintedText(raw, values, document, false);
    let value = raw;
    const unreadable = () => { state = 'unreadable'; value = ''; values = []; };
    if (!validState || !['text', 'money', 'date', 'number', 'checkbox'].includes(type) || !values || values.some((word) => word.pageNumber !== page || word.line.startsWith('docling:secondary:')) || holdsSin(raw) || /\*{3}/.test(raw)) unreadable();
    values ??= [];
    if (prefix === 't1' && values.length > 1 && T1_CODES.has(values[0].text) && /[0-9]/.test(values[1].text)) continue;
    if (state === 'blank' || state === 'unreadable') {
      if (raw !== '' || values.length !== 0) unreadable();
    } else {
      if (!values.length || normal(values.map((word) => word.text).join(' ')) !== normal(raw) || !relatedFieldWords(labels, values, document, type === 'checkbox')) unreadable();
      else if (state === 'checked' || state === 'unchecked') {
        if (type !== 'checkbox' || !(state === 'checked' ? on : off).test(raw.trim())) unreadable();
        else value = state === 'checked' ? 'true' : 'false';
      } else if (type === 'checkbox') unreadable();
      else if (type === 'money' && !/^\(?[+−-]?\s*\$?\s*\d[\d,\s]*(?:[.|]\d{2})?\s*\)?$/.test(raw.trim())) unreadable();
    }
    const signature = `${page}:${field.label_word_ids}:${field.word_ids}:${state}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const boxWords = values.length ? values : labels;
    const left = Math.min(...boxWords.map((word) => word.boxX));
    const top = Math.min(...boxWords.map((word) => word.boxY));
    facts.push({ fieldName: formFieldName(label, page, [...labels, ...values].map((word) => word.id).join('_'), prefix), fieldLabel: label, valueType: type, extractionState: state, sourceMethod: 'mistral-cited-form', extractedValue: value,
      pageNumber: page, boxX: left, boxY: top,
      boxWidth: Math.min(1 - left, Math.max(...boxWords.map((word) => word.boxX + word.boxWidth)) - left),
      boxHeight: Math.min(1 - top, Math.max(...boxWords.map((word) => word.boxY + word.boxHeight)) - top),
      // confidence: null, holdReason: state === 'unreadable' ? 'This field could not be read. Check it on the page.' : state === 'blank' ? 'This field is blank on the uploaded form.' : null });
      confidence: null, holdReason: state === 'unreadable' ? 'This field could not be read. Check it on the page.' : state === 'blank' ? FIELD_BLANK_SENTENCE : null });
    if (state==='unreadable') held.push({fieldName:facts[facts.length-1].fieldName,proposal:entry});
  }
  return { facts, dropped, unresolved, excludedPrivate, coveredByRules, held };
};
