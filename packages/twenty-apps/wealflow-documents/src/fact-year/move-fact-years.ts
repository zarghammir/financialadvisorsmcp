import { documentYear, isApprovedYearFact, isDocumentYearField, isYearlessField, movedValueYear } from './fact-year.ts';

export type SavedYearFact = {
  id: string;
  fieldName: string | null;
  extractedValue: string | null;
  editedValue: string | null;
  status: string | null;
  extractedDocumentId: string | null;
  valueYear: number | null;
  valueYearBasis: string | null;
  reviewedAt: string | null;
  // The rest of what the review route seals: a decision counts only with a seal that checks (#750).
  reviewedById: string | null;
  rejectReason: string | null;
  reviewRound: number | null;
  reviewSeal: string | null;
};

export type YearMoveEvent =
  | { event: 'created'; after: SavedYearFact }
  | { event: 'updated'; updatedFields: readonly string[]; before: SavedYearFact; after: SavedYearFact }
  // Deleted (soft) or destroyed (hard): the fact is gone, the event carries what it was (#642).
  | { event: 'deleted'; before: SavedYearFact };

export type YearMoveVerdict = 'keep' | 'skip' | 'moved' | 'too_many' | 'unsettled';

export type YearMoveDependencies = {
  // Each read is the fact as it is now, just before any write. Undefined when it is gone.
  readFact: (factId: string) => Promise<SavedYearFact | undefined>;
  // complete is false when the document holds more facts than one read returns.
  readDocumentFacts: (documentId: string) => Promise<{ facts: SavedYearFact[]; complete: boolean } | undefined>;
  writeValueYear: (factId: string, patch: { valueYear: number | null }) => Promise<void>;
  // The review seal key, read when the move runs. Undefined: no tax year counts as approved (#750).
  readSealKey: () => string | undefined;
};

// What a document's year is read from. valueYear and valueYearBasis are not on it, so the move's
// own writes never start another move. reviewedAt is: #530's guard clearing a stamp un-approves an edit.
// So is the rest of the seal: a write that breaks the seal un-approves a year even when no guard ran (#750).
export const YEAR_MOVE_FIELD_NAMES = [
  'fieldName',
  'extractedValue',
  'editedValue',
  'status',
  'reviewedAt',
  'reviewedById',
  'rejectReason',
  'reviewRound',
  'reviewSeal',
  'extractedDocument',
  'extractedDocumentId',
] as const;

export const MAX_MOVE_ROUNDS = 3;
export const RECHECK_EVERY_WRITES = 25;

export const YEAR_FACT_READ_FIELDS = {
  id: true,
  fieldName: true,
  extractedValue: true,
  editedValue: true,
  status: true,
  extractedDocumentId: true,
  valueYear: true,
  valueYearBasis: true,
  reviewedAt: true,
  reviewedById: true,
  rejectReason: true,
  reviewRound: true,
  reviewSeal: true,
} as const;

// Twenty reads an emptied text or relation back as '', not null.
const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

export const toSavedYearFact = (node: Record<string, unknown> | undefined): SavedYearFact | undefined => {
  if (typeof node?.id !== 'string') return undefined;
  return {
    id: node.id,
    fieldName: textOrNull(node.fieldName),
    extractedValue: textOrNull(node.extractedValue),
    editedValue: textOrNull(node.editedValue),
    status: textOrNull(node.status),
    extractedDocumentId: textOrNull(node.extractedDocumentId),
    // A broken stored year (2025.5) is kept as read, so the move can write a whole one over it.
    valueYear: typeof node.valueYear === 'number' && Number.isFinite(node.valueYear) ? node.valueYear : null,
    valueYearBasis: textOrNull(node.valueYearBasis),
    reviewedAt: textOrNull(node.reviewedAt),
    reviewedById: textOrNull(node.reviewedById),
    rejectReason: textOrNull(node.rejectReason),
    reviewRound: typeof node.reviewRound === 'number' ? node.reviewRound : null,
    reviewSeal: textOrNull(node.reviewSeal),
  };
};

// Whether a fact counts as approved is part of its year source: the stamp, and since #750 its seal.
const sameYearSource = (a: SavedYearFact, b: SavedYearFact, sealKey: string | undefined) =>
  textOrNull(a.fieldName) === textOrNull(b.fieldName) &&
  textOrNull(a.status) === textOrNull(b.status) &&
  textOrNull(a.extractedValue) === textOrNull(b.extractedValue) &&
  textOrNull(a.editedValue) === textOrNull(b.editedValue) &&
  textOrNull(a.extractedDocumentId) === textOrNull(b.extractedDocumentId) &&
  (textOrNull(a.reviewedAt) === null) === (textOrNull(b.reviewedAt) === null) &&
  isApprovedYearFact(a, sealKey) === isApprovedYearFact(b, sealKey);

const sameStart = (a: SavedYearFact | undefined, b: SavedYearFact | undefined, sealKey: string | undefined) =>
  a === undefined || b === undefined ? a === b : sameYearSource(a, b, sealKey);

// The document's year sources as one comparable key: which facts, and what each says.
const yearSourceKey = (facts: readonly SavedYearFact[], sealKey: string | undefined) =>
  facts
    .filter((fact) => isDocumentYearField(fact.fieldName))
    .map((fact) =>
      JSON.stringify([
        fact.id,
        textOrNull(fact.fieldName),
        textOrNull(fact.status),
        textOrNull(fact.extractedValue),
        textOrNull(fact.editedValue),
        textOrNull(fact.reviewedAt) !== null,
        isApprovedYearFact(fact, sealKey),
      ]),
    )
    .sort()
    .join('\n');

// Twenty gives apps no hook before a write, so this runs from a queue after a year fact is saved.
// An event already out of date skips: a later edit has its own run. A run that falls out of date
// while it writes (the starting fact checked every RECHECK_EVERY_WRITES writes, and it and the year
// sources after the loop) works the years out again from what is there now, so the last run to
// finish leaves them right. README: "Moving years after a correction".
export const runFactYearMove = async (
  input: YearMoveEvent,
  { readFact, readDocumentFacts, writeValueYear, readSealKey }: YearMoveDependencies,
): Promise<{ verdict: YearMoveVerdict; moved: number }> => {
  const gone = input.event === 'deleted';
  const after = input.event === 'deleted' ? input.before : input.after;
  if (
    input.event === 'updated' &&
    !input.updatedFields.some((field) => (YEAR_MOVE_FIELD_NAMES as readonly string[]).includes(field))
  ) {
    return { verdict: 'keep', moved: 0 };
  }
  const sides = input.event === 'updated' ? [input.before, after] : [after];
  // (a delete has the one side: what the fact was)
  const documentIds = [
    ...new Set(
      sides
        .filter((side) => isDocumentYearField(side.fieldName))
        .map((side) => textOrNull(side.extractedDocumentId))
        .filter((documentId): documentId is string => documentId !== null),
    ),
  ];
  if (documentIds.length === 0) return { verdict: 'keep', moved: 0 };
  const sealKey = readSealKey();

  let start = await readFact(after.id);
  // A delete expects the fact gone; one that reads back was restored, and the restore event moves the years.
  if (gone ? start !== undefined : start === undefined || !sameYearSource(start, after, sealKey)) {
    console.warn(`fact_year_skip fact ${after.id}`);
    return { verdict: 'skip', moved: 0 };
  }

  let moved = 0;
  for (let round = 1; round <= MAX_MOVE_ROUNDS; round += 1) {
    const documents: { documentId: string; facts: SavedYearFact[] }[] = [];
    for (const documentId of documentIds) {
      const listed = await readDocumentFacts(documentId);
      if (listed === undefined) continue;
      // Half a document in one year and half in another is worse than none moved.
      if (!listed.complete) {
        console.warn(`fact_year_too_many document ${documentId}`);
        return { verdict: 'too_many', moved };
      }
      if (!gone && round === 1 && documentId === textOrNull(after.extractedDocumentId)) {
        const listedCopy = listed.facts.find((fact) => fact.id === after.id);
        if (listedCopy === undefined || !sameYearSource(listedCopy, after, sealKey)) {
          console.warn(`fact_year_skip fact ${after.id}`);
          return { verdict: 'skip', moved: 0 };
        }
      }
      documents.push({ documentId, facts: listed.facts });
    }

    let writes = 0;
    let outOfDate = false;
    writing: for (const { documentId, facts } of documents) {
      const year = documentYear(facts, sealKey);
      if (year.kind === 'keep') continue;
      const target = year.kind === 'year' ? year.year : null;
      let movedHere = 0;
      for (const fact of facts) {
        // #1228: approving a tax year gave the names, the birth date and the tax year itself that year.
        // if (isYearlessField(fact.fieldName)) continue;
        // They never follow it; one stored by an earlier move is cleared here, so a wrong year heals.
        // const next = movedValueYear(fact.valueYearBasis, target);
        const next = isYearlessField(fact.fieldName) ? null : movedValueYear(fact.valueYearBasis, target);
        if (next === undefined || next === fact.valueYear) continue;
        if (writes > 0 && writes % RECHECK_EVERY_WRITES === 0 && !sameStart(await readFact(after.id), start, sealKey)) {
          outOfDate = true;
          break writing;
        }
        await writeValueYear(fact.id, { valueYear: next });
        writes += 1;
        movedHere += 1;
      }
      if (movedHere > 0) console.warn(`fact_year_moved document ${documentId} facts ${movedHere}`);
    }
    moved += writes;

    const now = await readFact(after.id);
    if (!outOfDate && sameStart(now, start, sealKey)) {
      for (const { documentId, facts } of documents) {
        const again = await readDocumentFacts(documentId);
        if (again === undefined || !again.complete || yearSourceKey(again.facts, sealKey) !== yearSourceKey(facts, sealKey)) {
          outOfDate = true;
          break;
        }
      }
      if (!outOfDate) return { verdict: moved > 0 ? 'moved' : 'keep', moved };
    }
    start = now;
  }
  console.warn(`year_move_unsettled rounds ${MAX_MOVE_ROUNDS} moved ${moved}`);
  return { verdict: 'unsettled', moved };
};
