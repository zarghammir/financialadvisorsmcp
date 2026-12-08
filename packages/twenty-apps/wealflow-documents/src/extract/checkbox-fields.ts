import type { DecodedPicture } from '../sin-gate/strict-png.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import type { CheckedFact } from './check-facts.ts';
import type { PageWords } from './document-words.ts';
import { formFieldName } from './form-fields.ts';

type Checkbox = { boxX: number; boxY: number; boxWidth: number; boxHeight: number; state: 'checked' | 'unchecked' | 'unreadable' };

export const findCheckboxes = (picture: DecodedPicture): Checkbox[] => {
  const { width, height, pixels } = picture;
  const size = width * height;
  const dark = new Uint8Array(size);
  const seen = new Uint8Array(size);
  const queue = new Int32Array(size);
  for (let index = 0; index < size; index++) dark[index] = pixels[index * 4 + 3] > 128 && pixels[index * 4] + pixels[index * 4 + 1] + pixels[index * 4 + 2] < 330 ? 1 : 0;
  const minimum = Math.max(8, Math.round(width * .006));
  const maximum = Math.max(minimum, Math.round(width * .025));
  const boxes: Checkbox[] = [];
  for (let start = 0; start < size; start++) {
    if (!dark[start] || seen[start]) continue;
    let head = 0; let tail = 1; queue[0] = start; seen[start] = 1;
    let left = start % width; let right = left; let top = Math.floor(start / width); let bottom = top;
    while (head < tail) {
      const index = queue[head++]; const x = index % width; const y = Math.floor(index / width);
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx; const ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const next = ny * width + nx;
        if (!seen[next] && dark[next]) { seen[next] = 1; queue[tail++] = next; }
      }
    }
    const boxWidth = right - left + 1; const boxHeight = bottom - top + 1;
    if (boxWidth < minimum || boxWidth > maximum || boxHeight < minimum || boxHeight > maximum || boxWidth / boxHeight < .85 || boxWidth / boxHeight > 1.15) continue;
    const edge = (horizontal: boolean, fixed: number) => {
      let count = 0; const length = horizontal ? boxWidth : boxHeight;
      for (let offset = 0; offset < length; offset++) count += dark[(horizontal ? fixed : top + offset) * width + (horizontal ? left + offset : fixed)];
      return count / length;
    };
    const border = (horizontal: boolean, fixed: number, inward: number) => Math.max(...[0, 1, 2].map((offset) => edge(horizontal, fixed + offset * inward)));
    if ([border(true, top, 1), border(true, bottom, -1), border(false, left, 1), border(false, right, -1)].some((fraction) => fraction < .85)) continue;
    const padding = Math.max(3, Math.round(Math.min(boxWidth, boxHeight) * .15));
    let interior = 0; let count = 0;
    for (let y = top + padding; y <= bottom - padding; y++) for (let x = left + padding; x <= right - padding; x++) { interior += dark[y * width + x]; count++; }
    const fraction = count ? interior / count : 0;
    // The gap between empty and marked stays held instead of turning noise into an answer.
    const state = fraction <= .01 ? 'unchecked' : fraction >= .06 && fraction < .65 ? 'checked' : 'unreadable';
    boxes.push({ boxX: left / width, boxY: top / height, boxWidth: boxWidth / width, boxHeight: boxHeight / height, state });
  }
  return boxes.sort((a, b) => a.boxY - b.boxY || a.boxX - b.boxX);
};

export const checkboxFacts = (boxes: readonly Checkbox[], page: PageWords, prefix = 't1'): CheckedFact[] => boxes.flatMap((box) => {
  const center = box.boxY + box.boxHeight / 2;
  const nextBox = boxes.filter((other) => other !== box && Math.abs(other.boxY - box.boxY) < box.boxHeight && other.boxX > box.boxX).sort((a, b) => a.boxX - b.boxX)[0];
  const rightWords = page.words.filter((word) => Math.abs(word.boxY + word.boxHeight / 2 - center) < box.boxHeight * .7 && word.boxX + word.boxWidth > box.boxX + box.boxWidth && word.boxX < Math.min(nextBox?.boxX ?? 1, box.boxX + .23)).sort((a, b) => a.boxX - b.boxX);
  const leftWords = page.words.filter((word) => Math.abs(word.boxY + word.boxHeight / 2 - center) < box.boxHeight * .7 && word.boxX + word.boxWidth <= box.boxX && box.boxX - (word.boxX + word.boxWidth) < .045).sort((a, b) => a.boxX - b.boxX);
  const question = page.words.filter((word) => Math.abs(word.boxY + word.boxHeight / 2 - center) < box.boxHeight * .7 && word.boxX + word.boxWidth < box.boxX).sort((a, b) => a.boxX - b.boxX);
  const choice = leftWords.filter((word) => /^(?:yes|no|oui|non)$/i.test(word.text));
  const words = rightWords[0] && rightWords[0].boxX - (box.boxX + box.boxWidth) < .025 ? rightWords : choice.length ? choice : question.length >= 3 ? question : [];
  const label = words.map((word) => word.text).join(' ').replace(/^[\]☐□☑☒]+/, '').replace(/^\d+\s+/, '').trim();
  if (!label || !/[a-z]/i.test(label) || holdsSin(label) || /\b(?:sin|ssn)\b|social insurance/i.test(label)) return [];
  return [{ fieldName: formFieldName(label, page.pageNumber, `checkbox_${Math.round(box.boxX * 10000)}_${Math.round(box.boxY * 10000)}`, prefix), fieldLabel: label, valueType: 'checkbox', extractionState: box.state, sourceMethod: 'page-checkbox-pixels', extractedValue: box.state === 'unreadable' ? '' : String(box.state === 'checked'), pageNumber: page.pageNumber, boxX: box.boxX, boxY: box.boxY, boxWidth: box.boxWidth, boxHeight: box.boxHeight, confidence: null, holdReason: box.state === 'unreadable' ? 'Check the mark on the page.' : null }];
});
