import { createHash } from 'node:crypto';

import { type PageWordsFile } from '../pipeline/read-document.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';
import { type PageWord, sinWordIndexes } from '../sin-gate/views.ts';

// The model's only input: the reading job's masked words, each with an id the answer cites.
// Ids run over the whole document in page order ("w0", "w1", …), so one id is one word and its box.

export type DocumentWord = {
  id: string;
  pageNumber: number;
  text: string;
  line: string;
  boxX: number;
  boxY: number;
  boxWidth: number;
  boxHeight: number;
};

// `text`: the outside OCR's text of the page, when the words file has one (a second reading, #818)
export type PageWords = Pick<PageWordsFile, 'pageNumber' | 'words'> & { text?: string; blocks?: PageWordsFile['blocks'] };

// `pageText`: the OCR's text of a page, for a second reading of a row (second-reading.ts). Only a page whose
// text shows no SIN has one: the text is checked here as the words are.
export type DocumentWords = {
  layoutWords?: DocumentWord[];
  words: DocumentWord[];
  byId: Map<string, DocumentWord>;
  pageCount: number;
  pageText?: ReadonlyMap<number, string>;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const isFraction = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

const isPageNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;

// undefined: not a words file the reading job wrote, so nothing of it is sent
export const parsePageWordsFile = (bytes: Uint8Array): PageWords | undefined => {
  let file: Record<string, unknown>;
  try {
    file = asRecord(JSON.parse(Buffer.from(bytes).toString('utf8')));
  } catch {
    return undefined;
  }
  const { pageNumber, words: items } = file;
  if (!isPageNumber(pageNumber) || !Array.isArray(items)) return undefined;
  const words: PageWordsFile['words'] = [];
  for (const item of items) {
    const word = asRecord(item);
    const box = [word.boxX, word.boxY, word.boxWidth, word.boxHeight];
    if (typeof word.text !== 'string' || typeof word.line !== 'string' || !box.every(isFraction)) return undefined;
    // a file written before #714 has no flag: its words count as seen
    if (word.hidden !== undefined && typeof word.hidden !== 'boolean') return undefined;
    words.push({
      text: word.text,
      line: word.line,
      boxX: word.boxX as number,
      boxY: word.boxY as number,
      boxWidth: word.boxWidth as number,
      boxHeight: word.boxHeight as number,
      confidence: null,
      ...(word.hidden === true ? { hidden: true } : {}),
    });
  }
  const blocks=Array.isArray(file.blocks) ? file.blocks.flatMap((item): PageWordsFile['blocks'] => {
    const block=asRecord(item);const box=asRecord(block.box);
    if (typeof block.text!=='string'||typeof block.kind!=='string') return [];
    // an OCR that measures no box (claude-local) writes its blocks with none: kept so, a block read with no place
    if (block.box===null||block.box===undefined) return [{kind:block.kind,text:block.text,box:null}];
    if (![box.boxX,box.boxY,box.boxWidth,box.boxHeight].every(isFraction)||Number(box.boxWidth)<=0||Number(box.boxHeight)<=0) return [];
    return [{kind:block.kind,text:block.text,box:{boxX:Number(box.boxX),boxY:Number(box.boxY),boxWidth:Number(box.boxWidth),boxHeight:Number(box.boxHeight)}}];
  }) : [];
  return { pageNumber, words, ...(blocks.length ? {blocks} : {}), ...(typeof file.text === 'string' && file.text.trim() !== '' ? { text: file.text } : {}) };
};

// main's sorter and readers leave out a word nobody can see on the page (#714). Every SIN check
// reads the pages before this, and again after: leaving a word out can join the two beside it.
export const withoutHidden = (pages: readonly PageWords[]): PageWords[] =>
  pages.map((page) => ({ ...page, words: page.words.filter((word) => word.hidden !== true) }));

// undefined when two files claim one page: which words are whose would be a guess
export const documentWords = (files: readonly PageWords[]): DocumentWords | undefined => {
  const pages = [...files].sort((left, right) => left.pageNumber - right.pageNumber);
  if (new Set(pages.map((page) => page.pageNumber)).size !== pages.length) return undefined;
  const words: DocumentWord[] = [];
  for (const page of pages) {
    for (const word of page.words) {
      words.push({
        id: `w${words.length}`,
        pageNumber: page.pageNumber,
        text: word.text.replace(/\s+/g, ' ').trim(),
        line: word.line,
        boxX: word.boxX,
        boxY: word.boxY,
        boxWidth: word.boxWidth,
        boxHeight: word.boxHeight,
      });
    }
  }
  const pageText = new Map(
    pages.flatMap((page): [number, string][] => (typeof page.text === 'string' && page.text.trim() !== '' && !holdsSin(page.text) ? [[page.pageNumber, page.text]] : [])),
  );
  return { words, byId: new Map(words.map((word) => [word.id, word])), pageCount: pages.length, ...(pageText.size > 0 ? { pageText } : {}) };
};

const asViewWord = (word: DocumentWord): PageWord => ({
  id: word.id,
  text: word.text,
  line: word.line,
  box: [word.boxX, word.boxY, word.boxX + word.boxWidth, word.boxY + word.boxHeight],
});

// Reading order: lines top to bottom, words left to right.
export const pageLines = <TWord extends Pick<DocumentWord, 'line' | 'boxX' | 'boxY'>>(
  words: readonly TWord[],
): TWord[][] => {
  const byLine = new Map<string, TWord[]>();
  for (const word of words) byLine.set(word.line, [...(byLine.get(word.line) ?? []), word]);
  const top = (line: TWord[]): number => Math.min(...line.map((word) => word.boxY));
  return [...byLine.values()]
    .map((line) => [...line].sort((left, right) => left.boxX - right.boxX))
    .sort((left, right) => top(left) - top(right));
};

// The one order the SIN check and the request both read; a reader may store words in another, and
// a SIN split over a page break then joins only in this one (CR-1 B1' on #655).
const readingOrder = (document: DocumentWords): DocumentWord[] => {
  const pageNumbers = [...new Set(document.words.map((word) => word.pageNumber))];
  return pageNumbers.flatMap((pageNumber) =>
    pageLines(document.words.filter((word) => word.pageNumber === pageNumber)).flat(),
  );
};

// The words were masked page by page; joined they can still show a SIN: over two words or
// lines, as a comb, or over a page break. The redactor's own line rule runs on each page, then
// every word joined. Any hit and nothing is sent (CR-1 B1 on #636).
export const wordsShowSin = (document: DocumentWords): boolean => {
  const inOrder = readingOrder(document);
  const pageNumbers = [...new Set(inOrder.map((word) => word.pageNumber))];
  const onPages = pageNumbers.some((pageNumber) => {
    const page = inOrder.filter((word) => word.pageNumber === pageNumber);
    return sinWordIndexes(page.map(asViewWord)).size > 0 || holdsSin(page.map((word) => word.text).join(' '));
  });
  if (onPages) return true;
  const texts = inOrder.map((word) => word.text);
  return texts.some(holdsSin) || holdsSin(texts.join(' ')) || holdsSin(texts.join('\n'));
};

const blockRows = (document: DocumentWords): string[] => {
  const rows: string[] = [];
  let previous: DocumentWord | undefined;
  for (const word of readingOrder(document)) {
    if (word.pageNumber !== previous?.pageNumber) rows.push(`[page ${word.pageNumber}]`);
    if (word.pageNumber === previous?.pageNumber && word.line === previous.line) rows[rows.length - 1] += ` ${word.id}:${word.text}`;
    else {
      if (word.line.startsWith('docling:')) rows.push(`[region ${word.line.replace(/[0-9]/g, digit => String.fromCharCode(97 + Number(digit)))}]`);
      rows.push(`${word.line.startsWith('docling:') ? ' ' : ''}${word.id}:${word.text}`);
    }
    previous = word;
  }
  return rows;
};

const TAG_LETTERS = 12;
// #870: the same words always get the same tag, so two reads of a document send the same request.
// Letters only (digits could read as a SIN). Printed text still cannot close the block early: a
// tag the words themselves print is hashed again until they don't.
export const documentTag = (
  document: DocumentWords,
  digest: (text: string) => Uint8Array = (text) => createHash('sha256').update(text).digest(),
): string => {
  const text = blockRows(document).join('\n');
  for (let round = 0; ; round += 1) {
    const hash = digest(`${round}\n${text}`);
    const tag = Array.from(hash.subarray(0, TAG_LETTERS), (byte) => String.fromCharCode(97 + (byte % 26))).join('');
    if (!text.toLowerCase().includes(tag)) return tag;
  }
};

// One row a printed line, from the list wordsShowSin reads.
export const documentBlock = (document: DocumentWords, tag: string): string =>
  [`<document-${tag}>`, ...blockRows(document), `</document-${tag}>`].join('\n');

// The words a description is read from: on the code's line, left of it, back to the last number.
export const wordsBefore = (document: DocumentWords, codeWord: DocumentWord): DocumentWord[] => {
  const line = document.words
    .filter((word) => word.pageNumber === codeWord.pageNumber && word.line === codeWord.line && word.boxX < codeWord.boxX)
    .sort((left, right) => left.boxX - right.boxX);
  const lastNumber = line.map((word) => /[0-9+=×]|^[-–—]$/.test(word.text)).lastIndexOf(true);
  return line.slice(lastNumber + 1);
};
