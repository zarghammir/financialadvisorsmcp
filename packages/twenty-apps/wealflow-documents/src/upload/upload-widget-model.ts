// What the upload widget decides without React, so node --test can run it.
import { documentTitleWords } from '../categories/document-category.ts';
import { isValueToCheck } from '../clients/clients-model.ts';

// Twenty hands a front component a copy of each browser event. A change event's copy carries the
// input's files on its target; a drop event's copy has no dataTransfer at all (#814).
type FilesEvent = { target?: { files?: ArrayLike<File> | null } | null };

export const pickedFiles = (event: FilesEvent): File[] => Array.from(event.target?.files ?? []);

export type ExistingDocumentsLoad = 'loading' | 'loaded' | 'failed';

export type ListNotice = 'none' | 'empty' | 'load-failed';

// "No documents yet" is only true when the list really loaded and is empty.
export const listNotice = (load: ExistingDocumentsLoad, rowCount: number): ListNotice => {
  if (load === 'failed') return 'load-failed';
  if (load === 'loaded' && rowCount === 0) return 'empty';
  return 'none';
};

type Identified = { id: string };

// A reload must not drop a row the advisor added while the first load was failing.
export const mergeLoadedRows = <TRow extends Identified>(loaded: TRow[], current: TRow[]): TRow[] => {
  const loadedIds = new Set(loaded.map((row) => row.id));
  return [...loaded, ...current.filter((row) => !loadedIds.has(row.id))];
};

type SortedRow = { status: string; documentStatus?: string; pagesReadAt?: string | null; documentFamily?: string | null; familyReason?: string | null };

export type UploadRow = SortedRow & {
  id: string;
  name: string;
  error?: string;
  title?: string | null;
  year?: number | null;
  classifierLabel?: string | null;
  personName?: string | null;
  companyName?: string | null;
  familyNote?: string | null;
  failureReason?: string | null;
  pageCount?: number | null;
  pagesRead?: number;
  waitingForReaderAt?: string | null;
};

// #976: the reader has other documents ahead of this one. It is waiting, not reading and not failed.
export const WAITING_FOR_TURN = 'Waiting for its turn…';

// The sort held these for a person's pick (#927). The other reasons are a sort that could not run.
const PICK_REASONS: readonly string[] = ['UNSURE', 'MIXED', 'CHECKLIST', 'NOT_SUPPORTED'];

const notSorted = (row: SortedRow): boolean =>
  row.status === 'uploaded' && row.documentStatus === 'PROCESSING' && Boolean(row.pagesReadAt) && (!row.documentFamily || row.documentFamily === 'UNKNOWN');

export const waitsForFamilyPick = (row: SortedRow): boolean => notSorted(row) && PICK_REASONS.includes(row.familyReason ?? '');

const filled = (text: string | null | undefined): string => (text ?? '').trim();

// The document's own title; before it has one, its family's title words and tax year, then the upload name.
export const rowTitle = (row: Pick<UploadRow, 'name' | 'title' | 'year' | 'documentFamily' | 'classifierLabel' | 'familyReason'>): string => {
  if (filled(row.title) !== '') return filled(row.title);
  const words = documentTitleWords({ documentFamily: row.documentFamily, classifierLabel: row.classifierLabel, familyReason: row.familyReason });
  if (words === null) return row.name;
  return Number.isInteger(row.year) ? `${words} ${row.year}` : words;
};

type NamedPerson = { person?: { name?: { firstName?: string | null; lastName?: string | null } | null } | null };

export const personNameOf = (document: NamedPerson): string | null =>
  [document.person?.name?.firstName, document.person?.name?.lastName].filter((part) => (part ?? '').trim() !== '').join(' ') || null;

export const rowWho = (row: Pick<UploadRow, 'personName' | 'companyName'>): string | null => {
  const who = filled(row.personName) || filled(row.companyName);
  return who === '' ? null : who;
};

// The batch's status tabs, in "Needs you first" order: what waits on the person, then the rest.
export type UploadGroup = 'needsClient' | 'pickType' | 'stopped' | 'toCheck' | 'reading' | 'waiting' | 'filed';

export const GROUP_ORDER: readonly UploadGroup[] = ['needsClient', 'pickType', 'stopped', 'toCheck', 'reading', 'waiting', 'filed'];

export const GROUP_WORDS: Record<UploadGroup, string> = {
  needsClient: 'Needs a client',
  pickType: 'Pick a type',
  stopped: 'Couldn’t file',
  toCheck: 'To check',
  reading: 'Reading',
  waiting: 'Waiting',
  filed: 'Filed',
};

export type RowStatus = { words: string; group: UploadGroup };

export const linked = (row: Pick<UploadRow, 'personName' | 'companyName'>): boolean => rowWho(row) !== null;

export const linesWords = (count: number): string => (count === 1 ? '1 line' : `${count} lines`);

// toCheck is the document's values still to check; null when they could not be counted.
export const rowStatus = (row: UploadRow, toCheck: number | null | undefined): RowStatus => {
  const status = (group: UploadGroup) => (words: string): RowStatus => ({ words, group });
  const [reading, waiting, stopped] = [status('reading'), status('waiting'), status('stopped')];
  if (row.status === 'uploading') return reading('Uploading…');
  if (row.status !== 'uploaded') return stopped('Couldn’t upload');
  switch (row.documentStatus) {
    case 'READY':
      // whose it is comes first, as on the check screen
      if (!linked(row)) return status('needsClient')('Needs a client');
      if (typeof toCheck === 'number' && toCheck > 0) return status('toCheck')(`To check · ${linesWords(toCheck)}`);
      // not counted: it stays with the documents to check, without a number
      return toCheck === 0 ? status('filed')('Filed') : status('toCheck')('To check');
    case 'PROCESSING':
      // waiting on a person's pick is not a failure: it has its own tab, in the needs tone
      if (waitsForFamilyPick(row)) return status('pickType')('Pick its type');
      if (notSorted(row)) return row.familyReason ? stopped('Couldn’t sort') : reading('Checking the type…');
      if (row.pagesReadAt) return reading('Reading the answers…');
      if (row.waitingForReaderAt) return waiting(WAITING_FOR_TURN);
      return reading(row.pageCount ? `Reading page ${Math.min((row.pagesRead ?? 0) + 1, row.pageCount)} of ${row.pageCount}` : 'Reading…');
    case 'FAILED':
      return stopped('Couldn’t read');
    case 'REJECTED':
      return stopped('File not accepted');
    case 'WAITING_FOR_BUDGET':
      return waiting('Waiting for budget');
    default:
      return waiting('Waiting to read…');
  }
};

export type GroupCounts = Record<UploadGroup, number>;

export const groupCounts = (groups: readonly UploadGroup[]): GroupCounts => {
  const counts = Object.fromEntries(GROUP_ORDER.map((group) => [group, 0])) as GroupCounts;
  for (const group of groups) counts[group] += 1;
  return counts;
};

// A tab with nothing in it is hidden, except the one the person is on, so it never vanishes under them.
export const shownTabs = (counts: GroupCounts, chosen: UploadGroup | null): UploadGroup[] =>
  GROUP_ORDER.filter((group) => counts[group] > 0 || group === chosen);

// The one quiet line under the tabs, only when it explains a count.
export const tabNote = (counts: GroupCounts): string => {
  const busy = counts.reading + counts.waiting;
  return busy > 0 ? `Still reading ${busy}.` : '';
};

// Only documents whose lines were counted: a number on the button is one somebody counted.
export const checkPile = (rows: readonly { id: string; group: UploadGroup }[], counts: Readonly<Record<string, number>> | null): string[] =>
  counts === null ? [] : rows.filter((row) => row.group === 'toCheck' && typeof counts[row.id] === 'number').map((row) => row.id);

export const checkButtonWords = (documents: number, counted = true): string => {
  if (!counted) return 'Check documents';
  if (documents === 0) return 'Nothing to check';
  return documents === 1 ? 'Check 1 document' : `Check ${documents} documents`;
};

export type UploadSort = 'needs' | 'file' | 'client';

type RankedRow = Pick<UploadRow, 'id' | 'name' | 'personName' | 'companyName'> & { group: UploadGroup };

// Stable: rows that tie keep the order they came in.
export const rankRows = <TRow extends RankedRow>(rows: readonly TRow[], sort: UploadSort): TRow[] => {
  const byWords = (words: (row: TRow) => string) => (a: TRow, b: TRow) => words(a).localeCompare(words(b));
  if (sort === 'file') return [...rows].sort(byWords((row) => row.name));
  // rows with no client yet go last, so the named ones read in order
  if (sort === 'client') return [...rows].sort((a, b) => Number(!linked(a)) - Number(!linked(b)) || byWords((row) => rowWho(row) ?? '')(a, b));
  return [...rows].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
};

export const matchesSearch = (row: Pick<UploadRow, 'name' | 'title' | 'year' | 'documentFamily' | 'classifierLabel' | 'familyReason' | 'personName' | 'companyName'>, query: string): boolean => {
  const words = query.trim().toLocaleLowerCase();
  return words === '' || [row.name, rowTitle(row), rowWho(row) ?? ''].join(' ').toLocaleLowerCase().includes(words);
};

// Rows keep their place while files read and statuses change; only the person's sort, tab or
// search places them again. A row that leaves (or is taken off the list) keeps its slot for its return.
export const keepPlaces = (places: readonly string[], ranked: readonly string[]): string[] => {
  const placed = new Set(places);
  return [...places, ...ranked.filter((id) => !placed.has(id))];
};

// The line under the title, only when something went wrong or needs the person; who it is for has its own column.
export const rowDetail = (row: UploadRow): string => {
  if (row.status !== 'uploaded' && row.status !== 'uploading') return filled(row.error) || 'The upload didn’t finish';
  if (waitsForFamilyPick(row)) return 'Which kind of document is this?';
  if (row.documentStatus === 'FAILED') return filled(row.failureReason) || 'The file may be damaged or locked';
  if (row.documentStatus === 'REJECTED') return filled(row.failureReason) || 'This file type can’t be read';
  if (notSorted(row) && row.familyReason && filled(row.familyNote) !== '') return filled(row.familyNote);
  return '';
};

export type RowAction = { kind: 'retry-upload' | 'read-again' | 'pick-type' | 'pick-client' | 'new-copy'; words: string };

// Only a row that needs the person gets a button of its own.
export const rowAction = (row: UploadRow): RowAction | null => {
  if (row.status === 'failed') return { kind: 'retry-upload', words: 'Try again' };
  if (row.status !== 'uploaded') return null;
  // the check screen asks whose it is first, with its own preview of what goes onto the client
  if (row.documentStatus === 'READY' && !linked(row)) return { kind: 'pick-client', words: 'Pick a client' };
  if (row.documentStatus === 'FAILED' && !row.pagesReadAt) return { kind: 'read-again', words: 'Read again' };
  // a locked or refused file can't be read as it is; a new copy goes up beside it (#515: no passwords kept)
  if (row.documentStatus === 'REJECTED') return { kind: 'new-copy', words: 'Upload a new copy' };
  // a sort that held it for a pick, or couldn't run: the person picks its kind either way
  if (notSorted(row) && row.familyReason) return { kind: 'pick-type', words: 'Pick type' };
  return null;
};

// type PendingFact = { extractedDocumentId?: string | null; extractionState?: string | null };
type PendingFact = { extractedDocumentId?: string | null; extractionState?: string | null; holdReason?: string | null };

// Every asked document gets a count, 0 included, so "none to check" is told apart from "not counted".
// facts are the documents' PENDING values; held or not, each waits for a person (Approve all).
export const toCheckCountsByDocument = (documentIds: readonly string[], facts: readonly PendingFact[]): Record<string, number> => {
  const counts: Record<string, number> = Object.fromEntries(documentIds.map((id) => [id, 0]));
  for (const fact of facts) {
    if (!fact.extractedDocumentId || !(fact.extractedDocumentId in counts) || !isValueToCheck(fact)) continue;
    counts[fact.extractedDocumentId] += 1;
  }
  return counts;
};

// A selection is taken off this list only: it hides rows and changes nothing stored.
export const removableIds = (rows: readonly Pick<UploadRow, 'id' | 'status'>[]): string[] =>
  rows.filter((row) => row.status !== 'uploading').map((row) => row.id);

export const readAgainIds = (rows: readonly UploadRow[]): string[] => rows.filter((row) => rowAction(row)?.kind === 'read-again').map((row) => row.id);
