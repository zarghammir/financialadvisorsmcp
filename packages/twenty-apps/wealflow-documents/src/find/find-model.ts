// No server imports here: the Find page bundles this file into the browser.
// #1079: what the Find page lists for the words typed. Clients first, then each read document once,
// found by what it is, its year and its client, not only by its upload name.
import { DOCUMENT_CATEGORIES, documentCategoryFor } from '../categories/document-category.ts';
import { clientFileId } from '../client-files/client-file-id.ts';
import { isValueToCheck, personName } from '../clients/clients-model.ts';
import { holdsSin } from '../sin-gate/holds-sin.ts';

export type FindPerson = { id: string; firstName: string; lastName: string };
export type FindCompany = { id: string; name: string };
export type FindDocument = {
  id: string;
  name: string | null;
  title: string | null;
  year: number | null;
  documentFamily: string | null;
  classifierLabel: string | null;
  personId: string | null;
  companyId: string | null;
};
// export type FindPendingFact = { documentId: string | null; extractionState?: string | null };
export type FindPendingFact = { documentId: string | null; extractionState?: string | null; holdReason?: string | null };
// A document's copy on its client's Files tab, and the documentCategory records it can sit under.
export type FindCopy = { id: string; categoryId: string | null };
export type FindCategory = { id: string; name: string | null };

export type ClientKind = 'person' | 'company';
export type ClientRow = { kind: ClientKind; id: string; name: string; files: number; toCheck: number };
export type DocumentRow = { id: string; title: string; clientNames: string[]; category: string; toCheck: number };

type Indexed<TRow> = { row: TRow; words: string };
export type FindIndex = { clients: Indexed<ClientRow>[]; documents: Indexed<DocumentRow>[] };

export type FindInput = {
  people: FindPerson[];
  companies: FindCompany[];
  documents: FindDocument[];
  pending: FindPendingFact[];
  copies: FindCopy[];
  categories: FindCategory[];
  // #1257: a document's rows still to decide in Check answers (readOpenRowCounts); its values waiting when not given
  openRows?: Readonly<Record<string, number>>;
};

export const UNCATEGORISED = 'Uncategorised';
export const NAMELESS_DOCUMENT = 'Document';
const NAMELESS_PERSON = 'Unnamed client';
const NAMELESS_COMPANY = 'Unnamed company';
// Past this a group says how many more match, instead of drawing every row for one letter.
export const SHOWN_IN_A_GROUP = 50;

// "Zoë" is found by "zoe", and "T1" by "t1".
const folded = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const wordsOf = (typed: string): string[] => folded(typed).trim().split(/\s+/).filter((word) => word !== '');

// A value that holds a SIN is never shown and never matched on.
const shown = (text: string | null | undefined): string | null => {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' || holdsSin(trimmed) ? null : trimmed;
};

// "NOA" and "TAX_FORM" are words an advisor types; UNKNOWN says nothing.
const familyWords = (family: string | null): string => (family === null || family === 'UNKNOWN' ? '' : family.replace(/_/g, ' '));

const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);

// The category the client's Files tab shows: once a copy is filed, the copy's (a person may have moved
// it; none is Uncategorised); before that, the one filing will give it.
const categoryShown = (document: FindDocument, copies: Map<string, FindCopy>, categoryNames: Map<string, string>): string => {
  const copy = copies.get(clientFileId(document.id));
  if (copy === undefined) return documentCategoryFor(document)?.name ?? UNCATEGORISED;
  if (copy.categoryId === null) return UNCATEGORISED;
  return categoryNames.get(copy.categoryId) ?? DOCUMENT_CATEGORIES.find(({ id }) => id === copy.categoryId)?.name ?? UNCATEGORISED;
};

// export const buildFindIndex = ({ people, companies, documents, pending, copies, categories }: FindInput): FindIndex => {
export const buildFindIndex = ({ people, companies, documents, pending, copies, categories, openRows }: FindInput): FindIndex => {
  const copyById = new Map(copies.map((copy) => [copy.id, copy]));
  const categoryNames = new Map(
    categories.flatMap((category) => {
      const name = shown(category.name);
      return name === null ? [] : [[category.id, name] as const];
    }),
  );
  const toCheckByDocument = new Map<string, number>();
  for (const fact of pending) {
    if (fact.documentId === null || !isValueToCheck(fact)) continue;
    toCheckByDocument.set(fact.documentId, (toCheckByDocument.get(fact.documentId) ?? 0) + 1);
  }
  // #1257: the rows Check answers shows open; the waiting count where they weren't counted
  const rowToCheck = (id: string): number => {
    const waiting = toCheckByDocument.get(id) ?? 0;
    return waiting > 0 ? (openRows?.[id] ?? waiting) : 0;
  };
  const personNames = new Map(people.map((person) => [person.id, shown(personName(person)) ?? NAMELESS_PERSON]));
  const companyNames = new Map(companies.map((company) => [company.id, shown(company.name) ?? NAMELESS_COMPANY]));

  const clientsOf = (document: FindDocument): string[] =>
    [document.personId === null ? undefined : personNames.get(document.personId), document.companyId === null ? undefined : companyNames.get(document.companyId)].filter(
      (name): name is string => name !== undefined,
    );

  // Newest year first, then by title, so "T1 2024" sits above "T1 2023".
  const documentRows = documents.map((document): Indexed<DocumentRow> & { year: number } => {
    const uploadName = shown(document.name);
    const title = shown(document.title) ?? uploadName ?? NAMELESS_DOCUMENT;
    const category = categoryShown(document, copyById, categoryNames);
    const clientNames = clientsOf(document);
    // const row = { id: document.id, title, clientNames, category, toCheck: toCheckByDocument.get(document.id) ?? 0 };
    const row = { id: document.id, title, clientNames, category, toCheck: rowToCheck(document.id) };
    const words = [title, uploadName ?? '', familyWords(document.documentFamily), document.year === null ? '' : String(document.year), category, ...clientNames].join(' ');
    return { row, words: folded(words), year: document.year ?? 0 };
  });
  documentRows.sort((left, right) => right.year - left.year || left.row.title.localeCompare(right.row.title));

  // A client's "to check" counts its documents with something to check, as the Clients page does.
  const tallies = new Map<string, { files: number; toCheck: number }>();
  for (const document of documents) {
    for (const key of [`person:${document.personId}`, `company:${document.companyId}`]) {
      const tally = tallies.get(key) ?? { files: 0, toCheck: 0 };
      // tallies.set(key, { files: tally.files + 1, toCheck: tally.toCheck + ((toCheckByDocument.get(document.id) ?? 0) > 0 ? 1 : 0) });
      // #1259 review P3-b: a document counts for its client when its own row shows something to check
      tallies.set(key, { files: tally.files + 1, toCheck: tally.toCheck + (rowToCheck(document.id) > 0 ? 1 : 0) });
    }
  }
  const tally = (kind: ClientKind, id: string) => tallies.get(`${kind}:${id}`) ?? { files: 0, toCheck: 0 };
  const clientRows = [
    ...people.map((person): ClientRow => ({ kind: 'person', id: person.id, name: personNames.get(person.id) ?? NAMELESS_PERSON, ...tally('person', person.id) })),
    ...companies.map((company): ClientRow => ({ kind: 'company', id: company.id, name: companyNames.get(company.id) ?? NAMELESS_COMPANY, ...tally('company', company.id) })),
  ]
    .sort(byName)
    .map((row) => ({ row, words: folded(row.name) }));

  return { clients: clientRows, documents: documentRows };
};

export type Group<TRow> = { rows: TRow[]; matched: number };
export type Found = { typed: boolean; clients: Group<ClientRow>; documents: Group<DocumentRow> };

// Every typed word must be somewhere in the row: "maya noa" is Maya's notice, not every Maya and every notice.
const group = <TRow>(entries: Indexed<TRow>[], words: string[]): Group<TRow> => {
  const matched = entries.filter((entry) => words.every((word) => entry.words.includes(word)));
  return { rows: matched.slice(0, SHOWN_IN_A_GROUP).map((entry) => entry.row), matched: matched.length };
};

export const findRows = (index: FindIndex, typed: string): Found => {
  const words = wordsOf(typed);
  if (words.length === 0) return { typed: false, clients: { rows: [], matched: 0 }, documents: { rows: [], matched: 0 } };
  return { typed: true, clients: group(index.clients, words), documents: group(index.documents, words) };
};

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const clientLineWords = (row: ClientRow): string =>
  [row.kind === 'person' ? 'Person' : 'Company', plural(row.files, 'file', 'files'), row.toCheck > 0 ? `${row.toCheck} to check` : ''].filter((part) => part !== '').join(' · ');

// walkthrough 11-25: a document's pill counts every row not decided yet, held or not (#1257), while Check
// answers' header counts only the ones held to check; so the pill says what it counts.
export const notApprovedWords = (count: number): string => `${count} not approved yet`;

export const documentLineWords = (row: DocumentRow): string => [row.clientNames.length === 0 ? 'No client yet' : row.clientNames.join(', '), row.category].join(' · ');

export const moreWords = (found: Group<unknown>): string | null =>
  found.matched > found.rows.length ? `Showing ${found.rows.length} of ${found.matched}. Type another word to narrow it.` : null;

export const EMPTY_WORDS = 'Type a client’s name, a form like T1, or a year.';
export const NO_MATCH_WORDS = 'No client or document matches. Try a name, a form like T1, or a year.';
