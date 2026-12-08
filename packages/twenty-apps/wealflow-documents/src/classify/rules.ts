import { type DocumentWord } from '../extract/document-words.ts';
import { fold } from '../extract/read-values.ts';
import { LABEL_IDS } from './labels.ts';
import { CHECKLIST, ILLUSTRATION_MARKS, SIGNALS } from './signals.ts';

// Main's rules classifier (classify/rules.py `classify`, rules-v1.5), ported line for line: EN/FR
// phrases read from the first two pages' masked words, a phrase in the title zone (top 15% of
// page 1) counting double, each signal once. The best label wins only with enough score and a
// clear margin over the runner-up; otherwise `unknown` (abstain): never guess. A checklist on
// page 1 always abstains. Rules only: no model, no network, $0. README, "Sorting documents".

export const RULES_VERSION = 'rules-v1.5';
export const TITLE_ZONE = 0.15;
export const MIN_SCORE = 4;
export const MIN_MARGIN = 2;
export const PAGES_READ = 2;
// tax software can put short e-file pages before a T1's own title: a page of fewer than
// SPARSE_PAGE words doesn't use up the two pages; at most PAGES_MAX are read
export const SPARSE_PAGE = 100;
export const PAGES_MAX = 5;
// main's review words: 0.5 puts a sort resting on the bare minimum of 4 points (0.4) in unsure
export const CERTAINTY_SURE = 0.85;
export const CERTAINTY_FAIRLY_SURE = 0.5;

export type ClassifyWord = Pick<DocumentWord, 'id' | 'text' | 'line' | 'boxY'>;
// pages in document order; the first one given is page 1, as in main
export type ClassifyPage = { pageNumber: number; words: readonly ClassifyWord[] };

export type Hit = { label: string; phrase: string; weight: number; wordIds: string[] };

export type Classification = {
  label: string;
  confidence: number;
  // the winning label's hits, empty on abstain
  signals: Hit[];
  // every scored label, best first (main's dict(ranked))
  scores: Array<[string, number]>;
  abstained: boolean;
  flags: string[];
  version: string;
};

export type Certainty = 'sure' | 'fairly_sure' | 'unsure';

// main's certainty(): none for an abstained or unknown sort
export const certainty = (result: Pick<Classification, 'label' | 'confidence' | 'abstained'>): Certainty | null => {
  if (result.abstained || result.label === 'unknown') return null;
  if (result.confidence >= CERTAINTY_SURE) return 'sure';
  return result.confidence >= CERTAINTY_FAIRLY_SURE ? 'fairly_sure' : 'unsure';
};

// Python's round(x, 3): the nearest thousandth of x's exact value, a tie to the even one. toFixed
// rounds the exact value too but a tie up; a tie is only ever an odd sixteenth (0.0625, 0.1875 …).
export const round3 = (value: number): number => {
  const sixteenths = value * 16;
  if (Number.isInteger(sixteenths) && sixteenths % 2 !== 0) {
    const below = Math.floor(value * 1000);
    return (below % 2 === 0 ? below : below + 1) / 1000;
  }
  return Number(value.toFixed(3));
};

const EDGE = /^[.,:;()[\]]+|[.,:;()[\]]+$/g;
// Python's str.split() splits on JavaScript's \s but the byte order mark, and also on the four
// information separators and the next line character
const PYTHON_SPACE = /(?:[^\S\ufeff]|[\x1c-\x1f\x85])+/;

// main's _tokens: French elisions are their own token ("d'assurance" matches "assurance
// invalidite"); a slash joins bilingual or paired titles. The lookbehind is Python's \b before a letter.
export const tokens = (text: string): string[] =>
  fold(text)
    .replace(/(?<![\p{L}\p{N}_])(d|l|j|qu)'/gu, "$1' ")
    .replace(/\//g, ' ')
    .split(PYTHON_SPACE)
    .map((token) => token.replace(EDGE, ''))
    .filter((token) => token !== '');

type Token = { token: string; wordId: string };

// main's _starts: [start, end) token spans of every occurrence of the phrase
const starts = (phrase: string, seq: readonly Token[]): Array<[number, number]> => {
  const parts = tokens(phrase);
  const spans: Array<[number, number]> = [];
  for (let index = 0; index <= seq.length - parts.length; index += 1) {
    if (parts.every((part, offset) => seq[index + offset].token === part)) spans.push([index, index + parts.length]);
  }
  return spans;
};

// main's _find: word ids of the first occurrence not inside a longer name in `partOf`; null when none
export const find = (phrase: string, seq: readonly Token[], partOf: readonly string[] = []): string[] | null => {
  const inside = partOf.flatMap((name) => starts(name, seq));
  for (const [start, end] of starts(phrase, seq)) {
    if (!inside.some(([outerStart, outerEnd]) => outerStart <= start && end <= outerEnd)) {
      return seq.slice(start, end).map((item) => item.wordId);
    }
  }
  return null;
};

const found = (ids: string[] | null): boolean => ids !== null && ids.length > 0;

export const classify = (pages: readonly ClassifyPage[]): Classification => {
  const seq: Token[] = [];
  const title: Token[] = [];
  // each title line's first word id
  const lineFirst = new Map<string, string>();
  const firstPage: Token[] = [];
  let pagesSayingIllustration = 0;
  let dense = 0;
  for (const [index, page] of pages.slice(0, PAGES_MAX).entries()) {
    if (dense >= PAGES_READ) break;
    const n = index + 1;
    dense += page.words.length >= SPARSE_PAGE ? 1 : 0;
    for (const word of page.words) {
      const inTitle = n === 1 && word.boxY < TITLE_ZONE;
      if (inTitle && !lineFirst.has(word.line)) lineFirst.set(word.line, word.id);
      for (const token of tokens(word.text)) {
        seq.push({ token, wordId: word.id });
        if (n === 1) firstPage.push({ token, wordId: word.id });
        if (inTitle) title.push({ token, wordId: word.id });
      }
    }
    if (page.words.some((word) => tokens(word.text).includes('illustration'))) pagesSayingIllustration += 1;
  }
  const illustrated =
    found(find('illustration', title)) ||
    ILLUSTRATION_MARKS.some((mark) => found(find(mark, seq))) ||
    pagesSayingIllustration >= 2;
  const firstWords = new Set(lineFirst.values());

  const scores = new Map<string, number>();
  const hits: Hit[] = [];
  for (const signal of SIGNALS) {
    if (signal.unlessTitle.some((phrase) => found(find(phrase, title)))) continue;
    if (signal.ifTitle.length > 0 && !signal.ifTitle.some((phrase) => found(find(phrase, title)))) continue;
    if (signal.unlessAny.some((phrase) => found(find(phrase, seq)))) continue;
    if (signal.illustrated !== null && signal.illustrated !== illustrated) continue;
    let ids = find(signal.phrase, title, signal.partOf);
    // mid-line ("What will happen..."): not this title
    if (found(ids) && signal.lineStart && !firstWords.has((ids as string[])[0])) ids = null;
    const weight = found(ids) ? signal.weight * 2 : signal.weight;
    if (ids === null && !signal.titleOnly) ids = find(signal.phrase, seq, signal.partOf);
    if (ids === null) continue;
    scores.set(signal.label, (scores.get(signal.label) ?? 0) + weight);
    hits.push({ label: signal.label, phrase: signal.phrase, weight, wordIds: ids });
  }
  // a stable sort, best first, as main's sorted(…, key=-score)
  const ranked = [...scores.entries()].sort((left, right) => right[1] - left[1]);
  const [best, bestScore] = ranked[0] ?? ['unknown', 0];
  const second = ranked.length > 1 ? ranked[1][1] : 0;
  // it lists documents, never is one
  const checklist = CHECKLIST.some((phrase) => found(find(phrase, firstPage)));
  const abstained = checklist || bestScore < MIN_SCORE || bestScore - second < MIN_MARGIN;
  const label = abstained ? 'unknown' : best;
  const confidence = abstained ? 0 : round3(Math.min(1, bestScore / 10) * (1 - second / bestScore));
  // a rules table typo must never produce an unknown label silently
  if (!LABEL_IDS.has(label)) throw new Error('the rules produced a label outside the taxonomy');
  return {
    label,
    confidence,
    signals: hits.filter((hit) => hit.label === label),
    scores: ranked,
    abstained,
    flags: checklist ? ['checklist'] : [],
    version: RULES_VERSION,
  };
};
