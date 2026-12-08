// When a read T1 has its person, the ties its spouse and dependant names suggest are made, as
// SUGGESTED ones an advisor confirms. README, "Family ties from a T1".
import { type ExistingTie, filerNamesFromT1, type NameFact, namesFromT1, type NewTie, pagesToRead, type PersonName, printedLines, suggestTies, type WordsPage } from './suggest-ties.ts';

export type SuggestDocument = { id: string; personId: string | null; status: string | null; documentFamily: string | null };

export type SuggestTiesDependencies = {
  readDocument: (documentId: string) => Promise<SuggestDocument | undefined>;
  // The document's facts whose label names a name or a birth date, a SIN's never among them.
  listLabelledFacts: (documentId: string) => Promise<NameFact[]>;
  // Those pages' stored masked words, held in memory only; undefined when they can't be read.
  readPageWords: (documentId: string, pageNumbers: readonly number[]) => Promise<WordsPage[] | undefined>;
  listPeople: () => Promise<PersonName[]>;
  // Ties this document made, and ties touching its person.
  listTies: (documentId: string, personId: string) => Promise<ExistingTie[]>;
  createTie: (tie: NewTie) => Promise<void>;
  now?: () => Date;
};

const SUGGEST_FIELD_NAMES = ['person', 'personId', 'status'];
export const SUGGEST_TRIGGER_FIELD_NAMES = SUGGEST_FIELD_NAMES as readonly string[];

const isLinked = (id: string | null | undefined): id is string => typeof id === 'string' && id.trim() !== '';

export const runSuggestTies = async (
  { documentId, updatedFields }: { documentId: string; updatedFields: readonly string[] },
  dependencies: SuggestTiesDependencies,
): Promise<{ outcome: 'suggested' | 'skip'; count: number }> => {
  if (!updatedFields.some((field) => SUGGEST_FIELD_NAMES.includes(field))) return { outcome: 'skip', count: 0 };
  // read again, not from the event: the person or status may have moved on since
  const document = await dependencies.readDocument(documentId);
  if (document === undefined || document.documentFamily !== 'T1' || document.status !== 'READY' || !isLinked(document.personId)) return { outcome: 'skip', count: 0 };
  const facts = await dependencies.listLabelledFacts(documentId);
  const pages = pagesToRead(facts);
  const words = pages.length === 0 ? [] : await dependencies.readPageWords(documentId, pages);
  // without its headings a field names no one, so a page that can't be read suggests nothing of its own
  if (words === undefined) console.warn(`suggest_ties_words_unread pages=${pages.length}`);
  const [lines, today] = [printedLines(words ?? []), (dependencies.now ?? (() => new Date()))()];
  const names = namesFromT1(facts, lines, today);
  if (names.length === 0) return { outcome: 'skip', count: 0 };
  const [people, ties] = await Promise.all([dependencies.listPeople(), dependencies.listTies(documentId, document.personId)]);
  const fresh = suggestTies({ documentId, holderId: document.personId, names, people, ties, filerNames: filerNamesFromT1(facts, lines, today) });
  for (const tie of fresh) await dependencies.createTie(tie);
  console.log(`suggest_ties made=${fresh.length}`);
  return { outcome: fresh.length > 0 ? 'suggested' : 'skip', count: fresh.length };
};
