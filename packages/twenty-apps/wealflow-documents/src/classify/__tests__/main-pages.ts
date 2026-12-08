// Test support only: main's test helpers (test_classify_rules.py `_pages`, `_doc`) as this app's
// words. Main's bbox[1] is boxY; ids and lines are main's. Every word is made up.
import { type ClassifyPage, type ClassifyWord } from '../rules.ts';

// A title line in the title zone, then body lines.
export const titlePage = (title: string, ...body: string[]): ClassifyPage[] => {
  const words: ClassifyWord[] = [];
  const rows: Array<[string, number]> = [[title, 0.05], ...body.map((line, index): [string, number] => [line, 0.3 + 0.03 * index])];
  rows.forEach(([text, boxY], lineIndex) => {
    for (const token of text.split(/\s+/).filter((part) => part !== '')) {
      words.push({ id: `p1-w${words.length + 1}`, text: token, line: `p1-l${lineIndex + 1}`, boxY });
    }
  });
  return [{ pageNumber: 1, words }];
};

// Pages of lines, the first line of page 1 in the title zone; `filler[i]` more plain words at the
// foot of page i+1, to make it a full page (100+ words) or leave it near-empty.
export const documentPages = (pages: ReadonlyArray<readonly string[]>, filler: readonly number[] = []): ClassifyPage[] =>
  pages.map((lines, pageIndex) => {
    const n = pageIndex + 1;
    const rows: Array<[string, number]> = lines.map((text, index): [string, number] => [text, n === 1 && index === 0 ? 0.05 : 0.3 + 0.02 * index]);
    const extra = filler[pageIndex] ?? 0;
    for (let row = 0; row < Math.floor(extra / 10); row += 1) rows.push([Array.from({ length: 10 }, () => 'word').join(' '), 0.8 + 0.01 * row]);
    const words: ClassifyWord[] = [];
    rows.forEach(([text, boxY], lineIndex) => {
      for (const token of text.split(/\s+/).filter((part) => part !== '')) {
        words.push({ id: `p${n}-w${words.length + 1}`, text: token, line: `p${n}-l${lineIndex + 1}`, boxY });
      }
    });
    return { pageNumber: n, words };
  });

// One title line and body lines below it, each line at its own height (main's near-miss layout).
export const nearMissPage = (title: string, body: readonly string[]): ClassifyPage[] => {
  const placed: Array<[string, number]> = title.split(/\s+/).map((text) => [text, 0.05]);
  body.forEach((line, index) => {
    const boxY = 0.4 + 0.05 * index;
    for (const text of line.split(/\s+/)) placed.push([text, boxY]);
  });
  return [{ pageNumber: 1, words: placed.map(([text, boxY], index) => ({ id: `p1-w${index + 1}`, text, line: `p1-l${boxY}`, boxY })) }];
};
