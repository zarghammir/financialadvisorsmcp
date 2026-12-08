import assert from 'node:assert/strict';
import { it } from 'node:test';
import { findCheckboxes, checkboxFacts } from './checkbox-fields.ts';

const picture = () => ({ width: 1000, height: 200, pixels: new Uint8Array(1000 * 200 * 4).fill(255) });
const ink = (image: ReturnType<typeof picture>, x: number, y: number) => image.pixels.set([0, 0, 0, 255], (y * image.width + x) * 4);
const square = (image: ReturnType<typeof picture>, left: number, checked: boolean) => {
  for (let i = 0; i < 20; i++) { ink(image, left + i, 20); ink(image, left + i, 39); ink(image, left, 20 + i); ink(image, left + 19, 20 + i); }
  if (checked) for (let i = 3; i < 17; i++) { ink(image, left + i, 20 + i); ink(image, left + i, 21 + i); }
};
it('reads a marked and an empty checkbox without OCR mark characters', () => {
  const image = picture(); square(image, 100, true); square(image, 400, false);
  const boxes = findCheckboxes(image);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].state, 'checked');
  assert.equal(boxes[1].state, 'unchecked');
  const facts = checkboxFacts(boxes, { pageNumber: 1, words: [
    { text: 'Divorced', line: 'a', boxX: .125, boxY: .1, boxWidth: .1, boxHeight: .1, confidence: null },
    { text: 'English', line: 'b', boxX: .425, boxY: .1, boxWidth: .1, boxHeight: .1, confidence: null },
  ] });
  assert.equal(facts[0].fieldLabel, 'Divorced');
  assert.equal(facts[0].extractedValue, 'true');
  assert.equal(facts[1].extractedValue, 'false');
  assert.equal(facts[0].sourceMethod, 'page-checkbox-pixels');
  assert.equal(facts[0].boxX, .1);
});
it('refuses open shapes, letters, large redactions, and boxes without a printed choice', () => {
  const image = picture();
  for (let i = 0; i < 20; i++) { ink(image, 100, 20 + i); ink(image, 119, 20 + i); }
  assert.equal(findCheckboxes(image).length, 0);
  square(image, 400, false);
  assert.equal(checkboxFacts(findCheckboxes(image), { pageNumber: 1, words: [] }).length, 0);
});
it('reads a tick that extends one pixel past the bottom border', () => {
  const image = picture(); square(image, 100, true);
  ink(image, 110, 40); ink(image, 111, 40);
  assert.equal(findCheckboxes(image)[0]?.state, 'checked');
});
it('labels a checkbox placed at the far end of a printed question', () => {
  const image = picture(); square(image, 700, false);
  const words = ['Consent', 'to', 'email'].map((text, index) => ({ text, line: 'a', boxX: .05 + index * .1, boxY: .1, boxWidth: .08, boxHeight: .1, confidence: null }));
  assert.equal(checkboxFacts(findCheckboxes(image), { pageNumber: 1, words })[0]?.fieldLabel, 'Consent to email');
});
