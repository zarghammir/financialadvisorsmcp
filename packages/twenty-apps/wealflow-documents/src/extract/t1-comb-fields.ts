import type { CheckedFact } from './check-facts.ts';
import type { PageWords } from './document-words.ts';
import { pageLines } from './document-words.ts';

const compact = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const t1CombFields = (page: PageWords): CheckedFact[] => {
  if (!page.text) return [];
  const second = compact(page.text);
  const facts: CheckedFact[] = [];
  for (const [name, label] of [['date_of_birth', 'Date of birth'], ['postal_code', 'Postal code']] as const) {
    const labels = label.toLowerCase().split(' ');
    const found: CheckedFact[] = [];
    for (const line of pageLines(page.words)) {
      for (let index = 0; index <= line.length - labels.length; index++) {
        const title = line.slice(index, index + labels.length);
        if (!title.every((word, offset) => word.text.toLowerCase().replace(/[:：]$/, '') === labels[offset])) continue;
        const left = Math.min(...title.map(word=>word.boxX));
        const right = Math.max(...title.map(word=>word.boxX + word.boxWidth));
        const bottom = Math.max(...title.map(word=>word.boxY + word.boxHeight));
        const below = page.words.filter(word => word.boxY >= bottom - .003 && word.boxY < bottom + .065 && word.boxX + word.boxWidth / 2 >= left - (name === 'postal_code' ? .01 : .04) && word.boxX + word.boxWidth / 2 <= (name === 'postal_code' ? Math.max(right + .07, left + .19) : right + .07));
        for (const row of pageLines(below)) {
          const words = row.filter(word => name === 'date_of_birth' ? /^[\d\s|[\]()._–—-]+$/.test(word.text) : /^[A-Z0-9\s|[\]()._-]+$/i.test(word.text));
          const value = compact(words.map(word=>word.text).join(''));
          if (!value || !second.includes(value)) continue;
          let extractedValue: string;
          if (name === 'date_of_birth') {
            if (!/^\d{8}$/.test(value)) continue;
            const iso = `${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}`;
            const date = new Date(`${iso}T00:00:00Z`);
            if (Number(value.slice(0,4)) < 1800 || Number(value.slice(0,4)) > new Date().getUTCFullYear() || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== iso) continue;
            extractedValue = iso;
          } else {
            if (!/^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/.test(value)) continue;
            extractedValue = `${value.slice(0,3)} ${value.slice(3)}`;
          }
          const x = Math.min(...words.map(word=>word.boxX)); const y = Math.min(...words.map(word=>word.boxY));
          found.push({ fieldName: `t1.${name}`, fieldLabel: label, extractedValue, valueType: name === 'date_of_birth' ? 'date' : 'text', extractionState: 'present', sourceMethod: 't1-comb-dual-ocr', pageNumber: page.pageNumber, boxX: x, boxY: y, boxWidth: Math.max(...words.map(word=>word.boxX + word.boxWidth)) - x, boxHeight: Math.max(...words.map(word=>word.boxY + word.boxHeight)) - y, confidence: null, holdReason: null });
        }
      }
    }
    // Repeated identity sections need owner context; do not choose one by position.
    if (found.length === 1) facts.push(found[0]);
  }
  return facts;
};
