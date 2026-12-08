import { decidedWords } from './check-answers-words.ts';
import { isConfirmed, REFUSAL_WORDS, type PaneFact } from './facts-pane-model.ts';

// A T2's yes or no questions held with no answer read sit in one folded group on Check answers, with
// one "Mark all as No" (11-21). No server imports: the screen bundles this file.

// The reader's two holds for a question left empty. It can't be bundled, so a test pins these to it.
export const YES_NO_HOLDS: readonly string[] = [
  'This line is a yes or no question, and its answer wasn’t read, so it was left empty. Check the answer on the page.',
  'This line is a yes or no question, and the number beside it isn’t its answer, so it was left empty. Check the answer on the page.',
];

// A line can carry other holds too; its question's hold is what puts it in the group.
export const isYesNoHold = (fact: Pick<PaneFact, 'holdReason'>): boolean =>
  YES_NO_HOLDS.some((words) => fact.holdReason?.includes(words) === true);

export type CardItem<TFact> = { kind: 'card'; fact: TFact } | { kind: 'yesNo'; lines: TFact[] };

// The group sits where its first line was; every other card keeps its place.
export const cardItems = <TFact extends Pick<PaneFact, 'holdReason'>>(cards: readonly TFact[]): CardItem<TFact>[] => {
  const lines = cards.filter(isYesNoHold);
  const items: CardItem<TFact>[] = [];
  for (const fact of cards) {
    if (!isYesNoHold(fact)) items.push({ kind: 'card', fact });
    else if (fact === lines[0]) items.push({ kind: 'yesNo', lines });
  }
  return items;
};

// The cards the reviewer can see, in screen order: the keys move through these and nothing folded.
export const shownCards = <TFact>(items: readonly CardItem<TFact>[], open: boolean): TFact[] =>
  items.flatMap((item) => (item.kind === 'card' ? [item.fact] : open ? item.lines : []));

// Only the lines still undecided: a line answered on its own keeps its answer.
export const markNoTargets = <TFact extends Pick<PaneFact, 'status' | 'reviewedAt'>>(lines: readonly TFact[]): TFact[] =>
  lines.filter((fact) => !isConfirmed(fact));

export const NO_ANSWER = 'No';
export const YES_NO_TITLE = 'Yes or no questions';
export const YES_NO_NOTE = 'Their answers weren’t read. Mark them all as No, or show the lines to answer one.';
export const MARK_ALL_NO_WORDS = 'Mark all as No';

const lineCount = (count: number) => (count === 1 ? '1 line' : `${count} lines`);

export const yesNoCountWords = (lines: readonly Pick<PaneFact, 'status' | 'reviewedAt'>[]): string => {
  const answered = lines.length - markNoTargets(lines).length;
  if (answered === 0) return lineCount(lines.length);
  return answered === lines.length ? `${lineCount(lines.length)} · all answered` : `${lineCount(lines.length)} · ${answered} answered`;
};

export const yesNoToggleWords = (open: boolean, count: number): string =>
  open ? (count === 1 ? 'Hide the line' : 'Hide the lines') : count === 1 ? 'Show the line' : `Show the ${count} lines`;

export type MarkNoProgress = { done: number; total: number };

export const markNoButtonWords = (failed: boolean): string => (failed ? 'Try again' : MARK_ALL_NO_WORDS);

// said in the card's text while the button waits, so the count is never in a disabled button's grey
export const markNoProgressWords = ({ done, total }: MarkNoProgress): string => `Marking ${done} of ${total}…`;

export const markNoDoneWords = (marked: number): string => `Marked ${lineCount(marked)} as No. Show the lines to change one.`;

// What stopped the run: no answer at all (null), or the route's refusal code.
export const markNoProblemWords = (marked: number, left: number, refusal: string | null): string => {
  const why = refusal === null ? 'Check your connection, then try again.' : (REFUSAL_WORDS[refusal] ?? REFUSAL_WORDS.not_json);
  return marked === 0 ? `Couldn’t mark them. ${why}` : `Marked ${lineCount(marked)} as No, not the other ${left}. ${why}`;
};

// An answered question says so; anything else says what decidedWords says.
export const lineDecidedWords = (fact: Pick<PaneFact, 'holdReason' | 'status' | 'reviewedAt' | 'rejectReason'>): string | null =>
  isYesNoHold(fact) && isConfirmed(fact) && fact.status === 'EDITED' ? 'Answered' : decidedWords(fact);
