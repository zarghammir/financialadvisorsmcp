import { WIDE_CITATION_HOLD } from './check-facts.ts';
import { type DocumentWord, type DocumentWords } from './document-words.ts';

// The wide-citation probe (counts only). The AI's cited word ids are not stored, so a held fact's
// leftover words are read from its printed line: the line's letter words outside the fact's box.
// Each one is matched by word id to the other stored facts whose box holds it. No word is returned.

export type StoredBoxFact = {
  fieldName: string;
  extractedValue: string | null;
  holdReason: string | null;
  pageNumber: number | null;
  boxX: number | null;
  boxY: number | null;
  boxWidth: number | null;
  boxHeight: number | null;
};

// words_unparsed: set by the probe script when the fact's page file didn't parse
export type Cover = 'full' | 'wide_cover' | 'partial' | 'none' | 'nothing_else_on_line' | 'run_not_found' | 'words_unparsed';

export type WideCitationRow = {
  fieldName: string;
  page: number | null;
  cover: Cover;
  lineWords: number; // letter words on the run's line, outside the run
  byKept: number;
  byHeld: number; // held only by a fact not kept: held, or with no value
  uncovered: number;
  uncoveredBeside: number; // uncovered and printed right next to the run
  coveringFields: string[]; // field names of the kept facts that hold a line word, sorted
  wideCover: number; // of those, the ones whose box holds words it cannot have cited
};

// a stored box is the union of the cited words' boxes, rounded by the store: a small margin
const EPSILON = 0.002;

type Box = { boxX: number; boxY: number; boxWidth: number; boxHeight: number };

const boxOf = (fact: StoredBoxFact): Box | undefined => {
  const box = [fact.boxX, fact.boxY, fact.boxWidth, fact.boxHeight];
  if (!box.every((value) => typeof value === 'number' && Number.isFinite(value))) return undefined;
  return { boxX: fact.boxX as number, boxY: fact.boxY as number, boxWidth: fact.boxWidth as number, boxHeight: fact.boxHeight as number };
};

const holds = (box: Box, word: DocumentWord): boolean =>
  word.boxX >= box.boxX - EPSILON &&
  word.boxY >= box.boxY - EPSILON &&
  word.boxX + word.boxWidth <= box.boxX + box.boxWidth + EPSILON &&
  word.boxY + word.boxHeight <= box.boxY + box.boxHeight + EPSILON;

const isBlank = (value: string | null): boolean => value === null || value.trim() === '';

// CR-2 P2 on #1196: a stored box is the rectangle round every cited word, so it can hold words the
// fact never cited. Wide: it runs over two lines, holds a word of the held run, or holds more words
// than its value has (a count, never the value's words).
const isWide = (box: Box, value: string | null, pageWords: readonly DocumentWord[], runIds: ReadonlySet<string>): boolean => {
  const inside = pageWords.filter((word) => holds(box, word));
  return new Set(inside.map((word) => word.line)).size > 1 || inside.some((word) => runIds.has(word.id)) || inside.length > (value ?? '').trim().split(/\s+/).length;
};

const LETTER = /\p{L}/u;

export const wideCitationCover = (facts: readonly StoredBoxFact[], document: DocumentWords): WideCitationRow[] => {
  const placed = facts.map((fact) => ({ fact, box: boxOf(fact) }));
  return placed.flatMap(({ fact, box }, index): WideCitationRow[] => {
    if (fact.holdReason === null || !fact.holdReason.includes(WIDE_CITATION_HOLD)) return [];
    const empty = { fieldName: fact.fieldName, page: fact.pageNumber, lineWords: 0, byKept: 0, byHeld: 0, uncovered: 0, uncoveredBeside: 0, coveringFields: [], wideCover: 0 };
    const pageWords = document.words.filter((word) => word.pageNumber === fact.pageNumber);
    const run = box === undefined ? [] : pageWords.filter((word) => holds(box, word));
    if (run.length === 0) return [{ ...empty, cover: 'run_not_found' }];
    const lines = new Set(run.map((word) => word.line));
    const runIds = new Set(run.map((word) => word.id));
    const others = placed.filter((other, at) => at !== index && other.box !== undefined && other.fact.pageNumber === fact.pageNumber);
    const keptOthers = others.filter(({ fact: other }) => isBlank(other.holdReason) && !isBlank(other.extractedValue));
    const heldOthers = others.filter((other) => !keptOthers.includes(other));
    const covering = new Set<(typeof keptOthers)[number]>();
    let byKept = 0;
    let byHeld = 0;
    let uncovered = 0;
    let uncoveredBeside = 0;
    let lineWords = 0;
    for (const line of lines) {
      const printed = pageWords.filter((word) => word.line === line).sort((left, right) => left.boxX - right.boxX);
      const onRun = printed.map((word) => runIds.has(word.id));
      printed.forEach((word, at) => {
        if (onRun[at] || !LETTER.test(word.text)) return;
        lineWords += 1;
        const kept = keptOthers.filter((other) => holds(other.box as Box, word));
        if (kept.length > 0) {
          byKept += 1;
          for (const other of kept) covering.add(other);
        } else if (heldOthers.some((other) => holds(other.box as Box, word))) byHeld += 1;
        else {
          uncovered += 1;
          if (onRun[at - 1] === true || onRun[at + 1] === true) uncoveredBeside += 1;
        }
      });
    }
    const wideCover = [...covering].filter((other) => isWide(other.box as Box, other.fact.extractedValue, pageWords, runIds)).length;
    const cover: Cover = lineWords === 0 ? 'nothing_else_on_line' : byKept === lineWords ? (wideCover > 0 ? 'wide_cover' : 'full') : byKept > 0 ? 'partial' : 'none';
    const coveringFields = [...new Set([...covering].map((other) => other.fact.fieldName))].sort();
    return [{ ...empty, cover, lineWords, byKept, byHeld, uncovered, uncoveredBeside, coveringFields, wideCover }];
  });
};

// totals per cover and per field × cover, and which kept fields cover a field's line in full
export const coverTotals = (rows: readonly WideCitationRow[]) => {
  const byCover: Record<string, number> = {};
  const byField: Record<string, Record<string, number>> = {};
  const fullBy: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    byCover[row.cover] = (byCover[row.cover] ?? 0) + 1;
    byField[row.fieldName] = { ...byField[row.fieldName], [row.cover]: (byField[row.fieldName]?.[row.cover] ?? 0) + 1 };
    if (row.cover === 'full') {
      const key = row.coveringFields.join('+');
      fullBy[row.fieldName] = { ...fullBy[row.fieldName], [key]: (fullBy[row.fieldName]?.[key] ?? 0) + 1 };
    }
  }
  return { rows: rows.length, byCover, byField, fullBy };
};
