import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The T1 2024 field catalog: every input CRA's blank fillable T1 (5006-R) defines, with its page,
// box, kind and printed label, plus the page's printed words as anchors. Data from CRA's public blank
// form; no client document, no model call. Run from the app:
//   node scripts/build-t1-catalog.mjs <5006-r-fill-24e.pdf>

const inputs = process.argv.slice(2).map((arg) => arg.split('=')).filter((pair) => pair.length === 2);
if (!inputs.length) throw new Error('usage: build-t1-catalog.mjs 5010-R=<fill pdf> [CODE=<fill pdf>...]');
const out = join(import.meta.dirname, '..', 'src', 'extract', 'codes', 't1-2024-catalog.json');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const normalise = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]/g, '');
const round = (value) => Math.round(value * 10000) / 10000;

const idOf = (name) =>
  name
    .replace(/^form1\[0\]\./, '')
    .replace(/#pageSet\[0\]\./, '')
    .replace(/\[0\]/g, '')
    .replace(/\[(\d+)\]/g, '_$1')
    .replace(/Return-pg\d+\./, '')
    .replace(/^Page\d+\./, '')
    .toLowerCase();

// "Identification. Date of birth. Year 4 digits. Month 2 digits." -> section and a plain label
const labelOf = (tooltip) => {
  const sentences = tooltip.split(/\.\s+|\.$/).map((part) => part.trim()).filter(Boolean);
  const kept = sentences.filter((part) => !/\b\d+ (digits|characters)\b/i.test(part) && !/^select /i.test(part));
  if (kept.length <= 1) return kept[0] ?? '';
  return `${kept[0]}: ${kept.slice(1).join('. ')}`;
};

const pages = [];
for (const [form, input] of inputs) {
const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(input)), useSystemFonts: true }).promise;
for (let p = 1; p <= doc.numPages; p += 1) {
  const page = await doc.getPage(p);
  const [x0, y0, x1, y1] = page.view;
  const width = x1 - x0;
  const height = y1 - y0;
  const content = await page.getTextContent();
  const counts = new Map();
  const words = [];
  for (const item of content.items) {
    const parts = item.str.split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const total = parts.reduce((sum, part) => sum + part.length + 1, 0);
    let cursor = 0;
    for (const [index, part] of parts.entries()) {
      const start = cursor / total;
      cursor += part.length + 1;
      const key = normalise(part);
      if (key.length < 5) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      words.push({
        key,
        // a word's x is only trusted as the first of its run: later words drift with the font's widths
        x: index > 0 ? null : round((item.transform[4] - x0 + (start + (part.length / total) / 2) * item.width) / width),
        y: round((y1 - item.transform[5] - item.height / 2) / height),
      });
    }
  }
  const anchors = words.filter((word) => counts.get(word.key) === 1).map((word) => [word.key, word.x, word.y]);
  // every printed word, short ones too, with its row: a scanned word that repeats one here is form text
  const printed = [];
  const seenPrinted = new Set();
  for (const item of content.items) {
    const parts = item.str.split(/\s+/).filter(Boolean);
    const total = parts.reduce((sum, part) => sum + part.length + 1, 0);
    let cursor = 0;
    for (const part of parts) {
      const start = cursor / total;
      cursor += part.length + 1;
      const token = part.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
      // one character repeats all over a form and is never matched, so it is not kept
      if (token.length < 2) continue;
      const y = round((y1 - item.transform[5] - item.height / 2) / height);
      // x is estimated from the word's share of its run, close enough to tell a column
      const x = round((item.transform[4] - x0 + (start + (part.length / total) / 2) * item.width) / width);
      const key = `${token}@${Math.round(y / 0.004)}@${Math.round(x / 0.02)}`;
      if (seenPrinted.has(key)) continue;
      seenPrinted.add(key);
      printed.push([token, Math.round(y * 1000) / 1000, Math.round(x * 100) / 100]);
    }
  }
  const annotations = await page.getAnnotations({ intent: 'display' });
  const fields = [];
  let groupLead = new Map();
  for (const a of annotations) {
    if (a.subtype !== 'Widget' || /ClearData/i.test(a.fieldName ?? '')) continue;
    const id = idOf(a.fieldName);
    const kind = a.fieldType === 'Tx' ? (a.comb || /comb/i.test(a.fieldName) ? 'comb' : 'text')
      : a.fieldType === 'Ch' ? 'dropdown' : a.radioButton ? 'radio' : a.checkBox ? 'checkbox' : 'button';
    if (kind === 'button') continue;
    const [l, b, r, t] = a.rect;
    let tooltip = a.alternativeText ?? '';
    const group = id.replace(/_\d+$/, '').split('.').slice(0, -1).join('.');
    if (tooltip.includes('.') && !groupLead.has(group)) groupLead.set(group, tooltip);
    // a group's later boxes name only their option; the first box names the question
    if (tooltip && !tooltip.includes('. ') && groupLead.has(group) && (kind === 'checkbox' || kind === 'radio')) {
      const lead = groupLead.get(group);
      tooltip = `${lead.slice(0, lead.trimEnd().replace(/\.$/, '').lastIndexOf('. ') + 2)}${tooltip}`;
    }
    if (kind === 'radio' && !tooltip) tooltip = 'Identification. Your language of correspondence. ' + (fields.some((f) => f.id.startsWith(id)) ? 'Français.' : 'English.');
    fields.push({
      id: kind === 'radio' ? `${id}_${fields.filter((f) => f.id.startsWith(id)).length}` : id,
      label: labelOf(tooltip),
      kind,
      box: [round((l - x0) / width), round((y1 - t) / height), round((r - l) / width), round((t - b) / height)],
    });
  }
  // Every "Line n" amount belongs to the tax-line reader and a SIN is never read, so those boxes are not
  // kept; a page left with no box keeps only the printed words that tell it apart.
  // A tick box is never an amount, whatever its sentence says ("total cost amount"), but a SIN is never kept.
  const isAmount = (field) => field.kind !== 'checkbox' && field.kind !== 'radio'
    && (/\d{5}/.test(field.id) || /(^|\.)line_?\d/.test(field.id) || /^Line \d/i.test(field.label)
      || !!field.label.match(/\b(amount|add lines?|total|subtotal|multiply|subtract|net income|gross)\b/i));
  const kept = fields.filter((field) => field.label.length >= 3 && !/^cell\d*$/i.test(field.label) && !isAmount(field) && !/sin_comb/.test(field.id) && !/social insurance/i.test(field.label));
  pages.push({ form, page: p, anchors, printed: kept.length ? printed : [], fields: kept.map((field) => ({ ...field, id: `${form.toLowerCase()}.${field.id}` })) });
}
}
writeFileSync(out, JSON.stringify({ year: 2024, source: 'canada.ca formspubs pbg <form>/<form>-fill-24e.pdf', forms: inputs.map(([form]) => form), pages }));
console.log(JSON.stringify(pages.map((p) => ({ form: p.form, page: p.page, anchors: p.anchors.length, fields: p.fields.length }))));
