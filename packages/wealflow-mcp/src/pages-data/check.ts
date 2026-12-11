import { createHash } from 'node:crypto';
// The dashboard's own row building (the documents app's code, used as is, never edited): the rows Check answers draws.
import { tableRows, tableYear } from '../../../twenty-apps/wealflow-documents/src/review/check-answers-words.ts';
import { factTitle, readTaxYear, rowYearTag } from '../../../twenty-apps/wealflow-documents/src/review/facts-pane-model.ts';
import { T1_BOOK, T1_NOT_MONEY } from '../../../twenty-apps/wealflow-documents/src/extract/t1-line-book.ts';
import { approvesNothing, isHeld } from '../../../twenty-apps/wealflow-documents/src/review/held-facts.ts';
import { paneRows } from '../../../twenty-apps/wealflow-documents/src/review/line-rows.ts';
import { PANE_MAX_PAGES, PANE_ORDER, PANE_PAGE_SIZE, rowFactOf, type RowFact } from '../../../twenty-apps/wealflow-documents/src/review/open-rows.ts';
import { neverRead, readLineWords, readYearWords, SIN_LEFT_OUT, titleOf } from '../client-values.ts';
import { isDemoMode, type WealFlowConfig } from '../config.ts';
import { createCheckQueue, readPage, ROW_FACTS_FILTER, type QueueScope, type RawRecord } from '../crm.ts';
import { maskSin, sinShaped } from '../mask.ts';
import { checkPageKey, issuePageKey } from '../page-key.ts';
import { DEMO_CLIENT_SOURCE, DEMO_IDS } from '../ui/demo/client.ts';
import { demoDecisionFor, recordDemoDecision } from '../ui/demo/check.ts';
import { amountCents, clientName, documentLabel, familyRank, findOneClient, KEY_FIGURES, matchesFigure, money, pickMessage, UUID, yearOf, type ClientKind, type ClientSource } from './client.ts';

// #1296 Check values in the chat: the lines WealFlow was unsure about, the same rows the dashboard's Check answers
// queue shows open (and Today counts): READY documents, one row per line, a line's years in one row, a row open while
// any of its values is still PENDING. Each row is code + name + value. A SIN or business number line is never read
// here; it is counted in a note and left for Check answers.
//
// Saving: in demo mode Approve, Fix and Reject change only an in-memory list (ui/demo/check.ts). With the CRM, saving
// waits for the shared CRM action list (#1293): saveCheckDecisions answers "Saving isn't connected yet" (for a Reject,
// "Rejecting from the chat isn't connected yet") and changes nothing.
// #1369 Reject: always behind a confirm. On the page, Reject asks first and only Confirm reject saves; in a chat app
// with no pages, reject_value names the value on its first call and saves only on a second call that carries its
// signed confirm code (see "Reject from the chat" below).

export const CHECK_MAX_ROWS = 50;
// A firm-wide list reads the lines of at most this many documents; the note names the rest.
export const CHECK_MAX_DOCUMENTS = 20;
export const CHECK_DEADLINE_MS = 20000;
// One save call takes at most this many values (Approve all on a full list is 50 rows of two years).
export const MAX_DECISIONS = 100;
const MAX_TEXT = 120;
// The longest value a Fix (here or on the Edit page) may store.
export const FIX_MAX_TEXT = MAX_TEXT;
const MAX_REASON = 300;
const READS_AT_ONCE = 4;
const IDS_PER_READ = 100;

export const SAVE_NOT_CONNECTED = 'Saving isn\'t connected yet. Nothing was changed. Approve or fix this line in WealFlow\'s Check answers for now.';
export const NOT_WAITING = 'That line is no longer waiting, so nothing was changed. Reload the list.';
export const SIN_EDIT_REFUSED = 'That value looks like a SIN, so it can\'t be saved from the chat. Nothing was changed.';
export const NO_VALUE_REFUSED = 'That line has no value read, so there is nothing to approve. Fix it with the right value instead. Nothing was changed.';
// #1343: Fix on an amount line takes a number only, written the way amountCents reads one.
export const notANumber = (name: string): string =>
  `${name} needs a number, like 61000, $61,000 or 61,000.50 (a minus sign in front for a negative). Nothing was changed.`;
// #1343 review: a line read as a number that is not a money line (a year, a count) is not asked for dollars.
export const needsANumber = (name: string): string => `${name} needs a number. Nothing was changed.`;
// #1366: "Nil" typed as a fix on a number line: the CRA's word for zero.
export const NIL_IS_ZERO = 'Nil on a CRA form means zero: type 0. Nothing was changed.';
const isNil = (typed: string): boolean => /^nil\.?$/i.test(typed.trim());
// #1366: a fix or approve for an id that is on no line of the list at all (made up, or mistyped).
export const NO_SUCH_LINE = 'No waiting line has that id. Nothing was changed.';
// #1369: a Reject with the CRM, until the shared CRM action list (#1293) is in.
export const REJECT_NOT_CONNECTED = 'Rejecting from the chat isn\'t connected yet. Nothing was changed.';
export const SAVING_OFF_NOTE = 'Saving from the chat isn\'t connected yet. Approve or fix in WealFlow\'s Check answers.';

export type CheckScope = { kind: ClientKind; id: string };
// One value of a row: its year (only when the row has two, or the year differs from its form's), the value as shown,
// and whether it is still to decide.
// empty: still open with no value read (approvesNothing, #1220): Fix only, never Approve. amount: the value is an
// amount, so the Fix box asks for a number.
export type CheckYear = { factId: string; year: string | null; value: string; open: boolean; empty: boolean; amount: boolean };
export type CheckRow = {
  id: string;
  client: string;
  document: string;
  code: string;
  name: string;
  years: CheckYear[];
  // the reader's hold, or the pane's own, when there is one
  reason?: string;
  // held rows are decided one by one, never by Approve all
  held: boolean;
  // a value shaped like a SIN: shown hidden, decided in WealFlow only
  hidden: boolean;
  // an open value with nothing read: no Approve, never in Approve all; Fix opens empty
  empty: boolean;
  // #1343 review: a money line by its field, whatever was read: a key figure (client.ts KEY_FIGURES), or a T1 or notice
  // line the CRA's line book holds dollars on. Its Fix takes a number even when nothing, or "Nil", was read.
  money: boolean;
};
export type CheckList = {
  client?: string;
  rows: CheckRow[];
  // every open line, as Today counts it: the rows (also those past the cap), SIN or business number lines, and lines
  // on documents past the document cap
  total: number;
  notes: string[];
  // what Approve and Fix do: change the demo list, or answer that saving isn't connected yet
  saving: 'demo' | 'not-connected';
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const shorten = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

// ---- gathering: one READY document's values, with the client's name and the form's label ----

type Bundle = { documentId: string; client: string; document: string; family: string; year: number | undefined; facts: RawRecord[] };
// cut: a document had more values than the pane reads. complete: false when the count itself could not be read whole.
type Gathered = { bundles: Bundle[]; documentsLeft: number; linesLeft: number; cut: boolean; complete: boolean };

const DOCUMENT_FIELDS = 'id,title,documentFamily,year,status,person,company';
// What folds a document's values into rows. The values themselves are read after, by id, and never for a SIN.
const SHAPE_FIELDS = 'id,extractedDocument,fieldName,status,pageNumber,createdAt,valueYear,valueYearBasis,holdReason,extractionState';
const VALUE_FIELDS = 'id,extractedValue,editedValue';
const PANE_ORDER_BY = PANE_ORDER.flatMap((item) => Object.entries(item).map(([field, direction]) => `${field}[${direction}]`)).join(',');

const idsIn = (field: string, ids: readonly string[]): string => `${field}[in]:[${ids.map((id) => `"${id}"`).join(',')}]`;

const inPool = async <T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker));
};

const namesOf = async (config: WealFlowConfig, collection: 'people' | 'companies', ids: readonly string[]): Promise<Map<string, string>> => {
  const names = new Map<string, string>();
  const wanted = [...new Set(ids.filter((id) => UUID.test(id)))];
  for (let start = 0; start < wanted.length; start += IDS_PER_READ) {
    const page = await readPage(config, collection, { fields: 'id,name', filter: idsIn('id', wanted.slice(start, start + IDS_PER_READ)), limit: IDS_PER_READ });
    for (const record of page.records) names.set(textOf(record.id), clientName(collection === 'people' ? 'person' : 'company', record));
  }
  return names;
};

// One document's values that can make a row, in the pane's order, at most the pane's 1,000.
const documentFacts = async (config: WealFlowConfig, documentId: string): Promise<{ records: RawRecord[]; complete: boolean }> => {
  const records: RawRecord[] = [];
  let cursor: string | null = null;
  const filter = `and(extractedDocumentId[eq]:"${documentId}",${ROW_FACTS_FILTER})`;
  for (let page = 0; page < PANE_MAX_PAGES; page += 1) {
    const result = await readPage(config, 'extractedFacts', { fields: SHAPE_FIELDS, filter, limit: PANE_PAGE_SIZE, after: cursor, orderBy: PANE_ORDER_BY });
    records.push(...result.records);
    if (!result.hasNextPage || result.endCursor === null) return { records, complete: true };
    cursor = result.endCursor;
  }
  return { records, complete: false };
};

// The values of one document's facts, by id; a SIN's or business number's is never asked for.
const documentValues = async (config: WealFlowConfig, documentId: string, facts: readonly RawRecord[]): Promise<Map<string, RawRecord>> => {
  const ids = facts.filter((fact) => !neverRead(textOf(fact.fieldName))).map((fact) => textOf(fact.id)).filter((id) => UUID.test(id));
  const values = new Map<string, RawRecord>();
  for (let start = 0; start < ids.length; start += IDS_PER_READ) {
    const filter = `and(extractedDocumentId[eq]:"${documentId}",${idsIn('id', ids.slice(start, start + IDS_PER_READ))})`;
    const page = await readPage(config, 'extractedFacts', { fields: VALUE_FIELDS, filter, limit: IDS_PER_READ });
    for (const record of page.records) values.set(textOf(record.id), record);
  }
  return values;
};

const gatherFromCrm = async (config: WealFlowConfig, scope: CheckScope | undefined): Promise<Gathered> => {
  const queueScope: QueueScope | undefined = scope === undefined ? undefined : { kind: scope.kind, ids: [scope.id] };
  const queue = await createCheckQueue(config).checkQueueRows(queueScope);
  if (queue === null) throw new Error('The lines to check could not be read just now. Nothing was changed.');
  const waiting = queue.rows.filter((row) => row.toCheck > 0 && UUID.test(row.id));
  const picked = waiting.slice(0, CHECK_MAX_DOCUMENTS);
  const documents: RawRecord[] = [];
  for (let start = 0; start < picked.length; start += IDS_PER_READ) {
    const ids = picked.slice(start, start + IDS_PER_READ).map((row) => row.id);
    const page = await readPage(config, 'extractedDocuments', { fields: DOCUMENT_FIELDS, filter: `and(${idsIn('id', ids)},status[in]:[READY])`, limit: IDS_PER_READ });
    documents.push(...page.records);
  }
  const [people, companies] = await Promise.all([
    namesOf(config, 'people', documents.map((document) => textOf(document.personId))),
    namesOf(config, 'companies', documents.map((document) => textOf(document.companyId))),
  ]);
  const bundles: Bundle[] = [];
  let cut = false;
  await inPool(documents, async (document) => {
    const documentId = textOf(document.id);
    const facts = await documentFacts(config, documentId);
    if (!facts.complete) cut = true;
    const values = await documentValues(config, documentId, facts.records);
    const family = textOf(document.documentFamily);
    const year = yearOf(document.year);
    bundles.push({
      documentId,
      client: people.get(textOf(document.personId)) ?? companies.get(textOf(document.companyId)) ?? 'No client yet',
      document: family === '' ? (textOf(document.title) || 'Document') : documentLabel(family, year),
      family,
      year,
      // a value never read stays empty: it is counted in a note, never shown
      facts: facts.records.map((fact) => ({ ...fact, ...(values.get(textOf(fact.id)) ?? { extractedValue: null, editedValue: null }) })),
    });
  });
  const left = waiting.slice(CHECK_MAX_DOCUMENTS);
  return { bundles, documentsLeft: left.length, linesLeft: left.reduce((sum, row) => sum + row.toCheck, 0), cut, complete: queue.complete };
};

// The demo answers from the made-up Chen family, with the demo decisions laid over it. No CRM call.
const DEMO_OWNERS: readonly CheckScope[] = [
  { kind: 'person', id: DEMO_IDS.wei },
  { kind: 'person', id: DEMO_IDS.lin },
  { kind: 'person', id: DEMO_IDS.amy },
  { kind: 'person', id: DEMO_IDS.ben },
  { kind: 'company', id: DEMO_IDS.holdings },
];

const withDemoDecision = (fact: RawRecord): RawRecord => {
  const decided = demoDecisionFor(textOf(fact.id));
  const own = neverRead(textOf(fact.fieldName)) ? { extractedValue: null, editedValue: null } : {};
  return decided === undefined ? { ...fact, ...own } : { ...fact, ...own, status: decided.status, editedValue: decided.editedValue };
};

// source: the demo's made-up family; tests may hand their own made-up lines.
const gatherFromDemo = async (scope: CheckScope | undefined, source: ClientSource): Promise<Gathered> => {
  const bundles: Bundle[] = [];
  for (const owner of DEMO_OWNERS) {
    if (scope !== undefined && (scope.kind !== owner.kind || scope.id.toLowerCase() !== owner.id)) continue;
    const record = owner.kind === 'person' ? await source.person(owner.id) : await source.company(owner.id);
    if (record === undefined) continue;
    const [documents, facts] = await Promise.all([
      source.documents(owner.kind, owner.id),
      source.facts(owner.kind, owner.id, { exact: [], starts: [] }),
    ]);
    for (const document of documents) {
      if (textOf(document.status) !== 'READY') continue;
      const family = textOf(document.documentFamily);
      const year = yearOf(document.year);
      bundles.push({
        documentId: textOf(document.id),
        client: clientName(owner.kind, record),
        document: documentLabel(family, year),
        family,
        year,
        facts: facts.filter((fact) => textOf(fact.extractedDocumentId) === textOf(document.id)).map(withDemoDecision),
      });
    }
  }
  return { bundles, documentsLeft: 0, linesLeft: 0, cut: false, complete: true };
};

// ---- rows ----

// ---- the SIN check for a value read and a value typed ----

const ND = /^\p{Nd}$/u;
const SKIPPED = /^[\p{M}\p{Cf}]$/u;

// Each character on its own through NFKC; any Unicode decimal digit becomes its ASCII digit (Nd digits come in runs
// of ten, zero first); joining marks and invisible format characters (zero-width space, joiners) are dropped.
// The Edit page counts a phone's digits with it.
export const plainDigits = (raw: string): string => {
  let out = '';
  for (const char of raw) {
    for (const part of char.normalize('NFKC')) {
      if (SKIPPED.test(part)) continue;
      if (part >= '0' && part <= '9') { out += part; continue; }
      if (ND.test(part)) {
        let code = part.codePointAt(0) as number;
        let steps = 0;
        while (ND.test(String.fromCodePoint(code - 1))) { code -= 1; steps += 1; }
        out += String(steps % 10);
        continue;
      }
      out += part;
    }
  }
  return out;
};

// The one SIN rule (mask.ts sinShaped, #1330), as typed or as it would be stored ("123,456,789" typed is stored as an
// amount). So a value refused here is one the chat would hide, and a value the chat shows is never refused or hidden
// here: Unicode and full-width digits, invisible characters, dots, brackets and other gaps of 1 to 3 characters, a
// group of nine digits or a nine-digit stretch inside a longer group are all SIN-shaped; a street address of the
// mask's shapes ("1203-10234 89 Ave NW", "1501-10035 Jasper Ave NW") is not. The mask's known gaps are this check's.
export const looksLikeSin = (raw: string): boolean => {
  const forms = new Set([raw, editedText(raw.trim())]);
  return [...forms].some((form) => sinShaped(form));
};

type Shown = { text: string; hidden: boolean; amount: boolean };

// The value as Check answers shows it: the advisor's edit once edited, else what was read. The SIN-shaped check comes
// before the amount: "123,456,789" is not $123,456,789.
const shownValue = (fact: RowFact): Shown => {
  const stored = ((fact.status === 'EDITED' ? fact.editedValue : fact.extractedValue) ?? '').trim();
  if (looksLikeSin(stored)) return { text: 'Hidden: looks like a SIN', hidden: true, amount: false };
  if (stored === '') return { text: 'Blank', hidden: false, amount: false };
  const cents = amountCents(stored);
  return { text: cents === null ? shorten(stored, MAX_TEXT) : money(cents), hidden: false, amount: cents !== null };
};

const byClientThenForm = (left: Bundle, right: Bundle): number =>
  left.client.localeCompare(right.client)
  || familyRank(left.family) - familyRank(right.family)
  || (right.year ?? 0) - (left.year ?? 0)
  || left.documentId.localeCompare(right.documentId);

type Built = { rows: CheckRow[]; secretLines: number };

// #1343 review: a money line by its field name alone: one of the client page's key figures for this kind of form, or a
// T1 or notice line whose code the CRA's line book (extract/t1-line-book.ts) has and the not-money audit does not (a
// count, a yes-no, a code, or a line no CRA text settles). A name, an address or a date has no such line.
export const isMoneyLine = (fieldName: string, family: string): boolean => {
  const figures = KEY_FIGURES.find((setting) => setting.family === family)?.figures ?? [];
  if (figures.some((figure) => matchesFigure(figure, fieldName))) return true;
  if (!/^(?:t1|noa)\./.test(fieldName)) return false;
  const { line } = factTitle(fieldName);
  return line !== null && T1_BOOK.has(line) && !T1_NOT_MONEY.has(line);
};

// One document's open rows, folded exactly as the pane folds them (open-rows.ts openRowCount draws the same table).
const rowsOf = (bundle: Bundle): Built => {
  const facts = bundle.facts.map((fact) => rowFactOf({ ...fact, extractedDocumentId: textOf(fact.extractedDocumentId) || null }));
  const { listed } = paneRows(facts);
  const readYear = readTaxYear(facts);
  const yearTag = (fact: RowFact): string | null => tableYear(rowYearTag(fact, true, readYear));
  const open = tableRows(listed, yearTag).filter((row) => row.facts.some((fact) => fact.status === 'PENDING'));
  const rows: CheckRow[] = [];
  let secretLines = 0;
  for (const row of open) {
    if (row.facts.some((fact) => neverRead(fact.fieldName))) {
      secretLines += 1;
      continue;
    }
    const first = row.facts[0];
    const { name, line } = titleOf(first.fieldName, bundle.family);
    const shown = row.facts.map(shownValue);
    const reason = row.facts.map((fact) => textOf(fact.status === 'PENDING' ? fact.holdReason : '')).find((words) => words !== '');
    rows.push({
      id: row.id,
      client: bundle.client,
      document: bundle.document,
      code: line ?? '',
      name,
      years: row.facts.map((fact, index) => {
        const tag = yearTag(fact);
        const named = row.facts.length > 1 || (tag !== null && tag !== String(bundle.year ?? ''));
        const open = fact.status === 'PENDING';
        return { factId: fact.id, year: named ? tag : null, value: shown[index].text, open, empty: open && approvesNothing(fact), amount: shown[index].amount };
      }),
      // masked before it is shortened: a cut could leave part of a SIN the mask no longer sees as one
      ...(reason === undefined ? {} : { reason: shorten(maskSin(reason), MAX_REASON) }),
      held: row.facts.some((fact) => fact.status === 'PENDING' && isHeld(fact)),
      hidden: shown.some((value) => value.hidden),
      empty: row.facts.some((fact) => fact.status === 'PENDING' && approvesNothing(fact)),
      money: row.facts.some((fact) => isMoneyLine(fact.fieldName, bundle.family)),
    });
  }
  return { rows, secretLines };
};

// #1373: every row of a list made, in order, past the rows it shows too, so the opener finds a line asked about
// anywhere on the list (the whole firm's, with no client), not only on the first page
const wholeRows = new WeakMap<CheckList, readonly CheckRow[]>();
const FIRST_SHOWN = `Showing the first ${CHECK_MAX_ROWS} lines.`;

const listOf = (gathered: Gathered, saving: CheckList['saving'], client: string | undefined): CheckList => {
  const all: CheckRow[] = [];
  let secretLines = 0;
  for (const bundle of [...gathered.bundles].sort(byClientThenForm)) {
    const built = rowsOf(bundle);
    all.push(...built.rows);
    secretLines += built.secretLines;
  }
  // held lines first across the whole list (as Check answers draws them), then by client and form
  const ordered = [...all.filter((row) => row.held), ...all.filter((row) => !row.held)];
  const notes: string[] = [];
  if (all.length > CHECK_MAX_ROWS) notes.push(`${FIRST_SHOWN} The other ${all.length - CHECK_MAX_ROWS} are in WealFlow's Check answers.`);
  if (gathered.documentsLeft > 0) notes.push(`Lines on ${plural(gathered.documentsLeft, 'more document are', 'more documents are')} in WealFlow's Check answers.`);
  if (secretLines > 0) notes.push(`${plural(secretLines, 'line with a SIN or business number is', 'lines with a SIN or business number are')} checked in WealFlow only, never in the chat.`);
  if (gathered.cut) notes.push('A long document has more values than the chat reads (1,000), so some of its lines may not show here. Finish it in WealFlow\'s Check answers.');
  if (!gathered.complete) notes.push('Not every line could be read just now, so a line may be missing. Reload to try again.');
  const total = all.length + secretLines + gathered.linesLeft;
  const list: CheckList = { ...(client === undefined ? {} : { client }), rows: ordered.slice(0, CHECK_MAX_ROWS), total, notes, saving };
  wholeRows.set(list, ordered);
  return list;
};

export const isCheckDemo = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): boolean =>
  config.demo === true || isDemoMode(env);

// Reads first, under one deadline, so a slow CRM answers with an error and Retry, never a page that waits forever.
const withDeadline = async <T>(work: Promise<T>, deadlineMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`The CRM did not answer within ${Math.round(deadlineMs / 1000)} seconds. Nothing was changed.`)), deadlineMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
};

export const loadCheckList = async (
  config: WealFlowConfig,
  scope: CheckScope | undefined,
  client: string | undefined,
  env: Record<string, string | undefined> = process.env,
  deadlineMs = CHECK_DEADLINE_MS,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
): Promise<CheckList> => {
  if (isCheckDemo(config, env)) return listOf(await gatherFromDemo(scope, demoSource), 'demo', client);
  return listOf(await withDeadline(gatherFromCrm(config, scope), deadlineMs), 'not-connected', client);
};

// What the model sees: counts only, never a value or a line's name.
export const checkSummary = (list: CheckList): string => {
  const who = list.client === undefined ? '' : ` for ${list.client}`;
  if (list.total === 0) return `Nothing to check${who} right now.${list.notes.length > 0 ? ` ${list.notes.join(' ')}` : ''}`;
  // every line left is one the chat never shows (a SIN or business number line, or on a document past the read)
  if (list.rows.length === 0) return `Check values${who}: ${plural(list.total, 'line', 'lines')} to check, none of them in the chat. ${list.notes.join(' ')}`.trim();
  const shown = list.rows.length === list.total ? '' : ` (${list.rows.length} of them on the page)`;
  const counted = `Check values${who}: ${plural(list.total, 'line', 'lines')} to check${shown}.`;
  return list.saving === 'demo'
    ? `${counted} The page is open in the chat; the advisor approves or fixes each line there (demo: only the demo list changes).`
    : `${counted} The page is open in the chat. Saving from the chat isn't connected yet, so the advisor approves or fixes the lines in WealFlow's Check answers.`;
};

// #1325: a chat app that shows no pages: the lines said in the text (code, name, value; a SIN-shaped value stays hidden),
// and where to approve or fix them, since nothing here can be pressed.
const rowWords = (row: CheckRow): string => {
  const values = row.hidden
    ? 'hidden, looks like a SIN'
    : row.years.map((year) => `${year.year === null ? '' : `${year.year} `}${year.empty || year.value === '' ? 'nothing read' : year.value}`).join('; ');
  return `${row.client}, ${row.document}, ${row.code === '' ? '' : `line ${row.code} `}${row.name}: ${values}${row.reason === undefined ? '' : ` (${row.reason})`}`;
};

export const checkSummaryWithoutPage = (list: CheckList): string => {
  const who = list.client === undefined ? '' : ` for ${list.client}`;
  if (list.total === 0) return checkSummary(list);
  const counted = `Check values${who}: ${plural(list.total, 'line', 'lines')} to check.`;
  const shown = list.rows.length === 0 ? '' : ` ${list.rows.length === list.total ? 'They are' : `${list.rows.length} of them are`}: ${list.rows.map(rowWords).join('. ')}.`;
  const notes = list.notes.length === 0 ? '' : ` ${list.notes.join(' ')}`;
  // #1369: in the demo a value can be rejected in the chat too, named first and saved only once the advisor confirms
  const reject = list.saving === 'demo' && list.rows.length > 0 ? ' One value can be rejected here with reject_value: it names the value first and rejects it only once the advisor confirms.' : '';
  return `${counted}${shown}${notes}${reject} This chat app does not show WealFlow pages, so the advisor approves or fixes these lines in WealFlow, under Check answers.`;
};

// ---- the opener's read, kept 30 s for the page's first load (as Today and Family do) ----

const HANDOFF_MS = 30000;
const handoff = new Map<string, { list: CheckList; at: number }>();
// Per CRM, API key and client: only a hash of the key is kept.
const handoffKey = (config: WealFlowConfig, scope: CheckScope | undefined): string =>
  createHash('sha256').update(config.apiUrl).update('\0').update(config.apiKey ?? '').update('\0').update(scope === undefined ? '' : `${scope.kind}:${scope.id.toLowerCase()}`).digest('hex');

export const keepCheckListForPage = (config: WealFlowConfig, scope: CheckScope | undefined, list: CheckList): void => {
  const now = Date.now();
  for (const [key, kept] of handoff) if (now - kept.at >= HANDOFF_MS) handoff.delete(key);
  handoff.set(handoffKey(config, scope), { list, at: now });
};

export const takeCheckListForPage = (config: WealFlowConfig, scope: CheckScope | undefined): CheckList | null => {
  const key = handoffKey(config, scope);
  const kept = handoff.get(key);
  handoff.delete(key);
  return kept !== undefined && Date.now() - kept.at < HANDOFF_MS ? kept.list : null;
};

// ---- saving ----

export type CheckDecision = { factId: string; action: 'approve' | 'edit' | 'reject'; value?: string };
export type SavedValue = { factId: string; how: 'approved' | 'changed' | 'rejected'; value: string };
export type SaveAnswer = { saved: boolean; message: string; decided: SavedValue[] };

// The page sends its decisions as one JSON text (tool arguments are text). Anything else is refused whole.
export const parseDecisions = (raw: unknown): CheckDecision[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : '');
  } catch {
    throw new Error('Missing or invalid argument "decisions"');
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_DECISIONS) throw new Error(`"decisions" must list 1 to ${MAX_DECISIONS} values`);
  const seen = new Set<string>();
  return parsed.map((item: unknown) => {
    const record = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
    const factId = typeof record.factId === 'string' ? record.factId.toLowerCase() : '';
    if (!UUID.test(factId) || seen.has(factId)) throw new Error('Each decision needs its own value id');
    seen.add(factId);
    if (record.action === 'approve') return { factId, action: 'approve' as const };
    if (record.action === 'reject') return { factId, action: 'reject' as const };
    if (record.action !== 'edit') throw new Error('A decision is "approve", "edit" or "reject"');
    const value = typeof record.value === 'string' ? record.value.trim() : '';
    if (value === '' || value.length > MAX_TEXT) throw new Error(`A fixed value is 1 to ${MAX_TEXT} characters`);
    return { factId, action: 'edit' as const, value };
  });
};

// A typed value as it is stored: an amount as plain digits and cents ("81,460" -> "81460.00"), else as typed.
export const editedText = (value: string): string => {
  const cents = amountCents(value);
  return cents === null ? value : (cents / 100).toFixed(2);
};

// What the server refuses before anything is saved, checked against the list as it stands: a value that is not open
// on the list (decided already, another line, never read), a row whose value looks like a SIN, an Approve of a value
// with nothing read, and (#1343) a Fix on a number line that is not a number ("sixty one thousand"). A number line is a
// money line by its field (isMoneyLine: so a blank or "Nil" Total income too), or one where any year's value reads as
// a number; "$61,000", "61000", "61,000.50" and "-1,200" are numbers (stored amounts carry a minus already, and a line
// such as T2 line 300 is a net income or loss). A money line's answer says how to write dollars; any other number
// line's just asks for a number. Returns the answer to give, or null when every decision may go ahead.
// #1357 known limit: a T2 line that is not a key figure is a number line only when a year's value reads as one, so
// one read blank (or as words) takes words. isMoneyLine has no T2 list to go by: the T1 has the CRA's line book and
// its audited not-money list (t1-line-book.ts); nothing in the repo says which T2 lines hold dollars and which hold a
// date, a count or a yes-no, and guessing would refuse real answers on those lines.
export const refusalFor = (list: CheckList, decisions: readonly CheckDecision[]): string | null => {
  const years = new Map<string, { year: CheckYear; row: CheckRow }>();
  for (const row of list.rows) for (const year of row.years) if (year.open) years.set(year.factId, { year, row });
  for (const decision of decisions) {
    const found = years.get(decision.factId);
    if (found === undefined || found.row.hidden) return NOT_WAITING;
    if (decision.action === 'approve' && found.year.empty) return NO_VALUE_REFUSED;
    if (decision.action === 'edit' && amountCents(decision.value ?? '') === null) {
      if ((found.row.money || found.row.years.some((year) => year.amount)) && isNil(decision.value ?? '')) return NIL_IS_ZERO;
      if (found.row.money) return notANumber(found.row.name);
      if (found.row.years.some((year) => year.amount)) return needsANumber(found.row.name);
    }
  }
  return null;
};

// The one demo write for a value the advisor typed, shared by Check values' Fix and the Edit page's value fix (#1309):
// stored as an edit, as the app stores one. The callers refuse a SIN-shaped value before this.
export const storeDemoFix = (factId: string, typed: string): SavedValue => {
  const stored = editedText(typed);
  recordDemoDecision(factId, { status: 'EDITED', editedValue: stored });
  const cents = amountCents(stored);
  return { factId, how: 'changed', value: cents === null ? shorten(stored, MAX_TEXT) : money(cents) };
};

// THE write. Saving a check from the chat needs the shared CRM action list (#1293): approve a value, and save an edit,
// each stamped "via chat" with the person who made it. Until that is on main, the CRM path changes nothing and says so.
// Demo mode changes only the in-memory demo list.
// scope (#1372): the client the page was opened for; a value of any other client is on no line here. Left out: every client.
export const saveCheckDecisions = async (
  config: WealFlowConfig,
  decisions: readonly CheckDecision[],
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
  scope?: CheckScope,
): Promise<SaveAnswer> => {
  if (decisions.some((decision) => decision.action === 'edit' && looksLikeSin(decision.value ?? ''))) {
    return { saved: false, message: SIN_EDIT_REFUSED, decided: [] };
  }
  // #1357 known limit: with the CRM, "not connected" is answered before refusalFor runs, so nothing here checks a Fix's
  // number yet (nothing is saved either). When the real save is wired (#1293), it must still read the list and call
  // refusalFor before it writes anything, as the demo path below does, and (#1372) read only the scope's lines.
  if (!isCheckDemo(config, env)) {
    const rejecting = decisions.some((decision) => decision.action === 'reject');
    return { saved: false, message: rejecting ? REJECT_NOT_CONNECTED : SAVE_NOT_CONNECTED, decided: [] };
  }
  // The whole list, not one page of it: a value open past the cap may still be decided. Only the scope's client's.
  const gathered = await gatherFromDemo(scope, demoSource);
  const list = { ...listOf(gathered, 'demo', undefined), rows: gathered.bundles.flatMap((bundle) => rowsOf(bundle).rows) };
  // #1366: an id on no line at all (made up, mistyped) is not "no longer waiting": that is for a line already done
  const known = new Set(gathered.bundles.flatMap((bundle) => bundle.facts.map((fact) => textOf(fact.id).toLowerCase())));
  if (decisions.some((decision) => !known.has(decision.factId.toLowerCase()))) return { saved: false, message: NO_SUCH_LINE, decided: [] };
  const refused = refusalFor(list, decisions);
  if (refused !== null) return { saved: false, message: refused, decided: [] };
  const shownFor = (factId: string): string => list.rows.flatMap((row) => row.years).find((year) => year.factId === factId)?.value ?? '';
  const decided: SavedValue[] = decisions.map((decision) => {
    if (decision.action === 'approve') {
      recordDemoDecision(decision.factId, { status: 'APPROVED', editedValue: null });
      return { factId: decision.factId, how: 'approved', value: shownFor(decision.factId) };
    }
    // #1369: the status the app already uses for a value turned down; the values read and the client page skip it
    if (decision.action === 'reject') {
      recordDemoDecision(decision.factId, { status: 'REJECTED', editedValue: null });
      return { factId: decision.factId, how: 'rejected', value: shownFor(decision.factId) };
    }
    return storeDemoFix(decision.factId, decision.value ?? '');
  });
  const values = plural(decided.length, 'value', 'values');
  const all = (how: SavedValue['how']): boolean => decided.every((value) => value.how === how);
  const what = all('approved') ? `Approved ${values}.` : all('rejected') ? `Rejected ${values}.` : `Saved ${values}.`;
  return { saved: true, message: `${what} Demo: only this list changed, nothing in WealFlow.`, decided };
};

// ---- #1369 Reject from the chat ----
// Where the chat app shows pages, "reject that line" opens Check values with the reject question already showing for
// that value (rejectOnPage); only the page's Confirm reject saves, and reject_value is not offered there (serve.ts).
// In a chat app with no pages, reject_value takes two calls. The first names the one value it would reject (client,
// form, line, year, value) and changes nothing; its answer carries a signed confirm code bound to that value for 5
// minutes (page-key.ts). Only a second call that carries that code saves, through saveCheckDecisions, so the SIN
// refusal and refusalFor stand in front of it as they do for the page. With the CRM it changes nothing yet.

export type RejectWanted = { line: string; year?: string; form?: string };
export type RejectAsk = RejectWanted & { client: string; confirm?: string };
export type RejectNamed = { client: string; document: string; line: string; name: string; year: string | null; value: string };
export type RejectAnswer = { rejected: boolean; message: string; confirmNeeded?: boolean; confirm?: string; value?: RejectNamed };
type RejectTarget = { row: CheckRow; year: CheckYear };
export type RejectFound = { found: 'one'; target: RejectTarget } | { found: 'many'; targets: RejectTarget[] } | { found: 'none'; message: string };

export const REJECT_CODE_TTL_MS = 5 * 60 * 1000;
export const REJECT_HIDDEN = 'That line is checked in WealFlow only, never in the chat. Nothing was changed.';
export const REJECT_WRONG_CONFIRM = 'That confirm code is not for this value, so nothing was changed. Call again without confirm to see what would be rejected.';
export const REJECT_CODE_EXPIRED = 'That confirm code is more than 5 minutes old, so nothing was changed. Call again without confirm to name the value again.';
export const REJECT_ON_PAGE = 'The page shows the reject question for that value; only the advisor\'s Confirm reject on the page rejects it. Nothing was changed yet.';
export const rejectNoLine = (client: string): string => `${client} has no line waiting to check by that code or name. Nothing was changed.`;
// #1381: "all" or "everything" as the line, a line number typed with a space or a comma, and a year that is no year
export const REJECT_ONE_AT_A_TIME = 'A reject is one value at a time, never every line at once. Ask the advisor which line to reject, by its code or its name. Nothing was changed.';
export const REJECT_SPACED_CODE = 'I did not understand the line number: a line number typed with a space or a comma inside it is not read. Ask the advisor to type it again with no space or comma, or to name the line. Nothing was changed.';
export const REJECT_YEAR_WORDS = 'Say the tax year as four digits, such as 2025, or as "last year". Nothing was changed.';
// #1381 review: a number beside the line, or two years, is asked again; nothing typed is said back
export const REJECT_LINE_ALONE = 'Give the line alone, by its code or its name, and the tax year in the year. Nothing was changed.';
export const REJECT_ONE_YEAR = 'A reject is one value at a time: ask the advisor which one tax year. Nothing was changed.';

// #1381 review: the form asked is said back only when it is a form's name (T1, NOA, T2), with a year at most; any other
// typed text, digits above all, is "that form"
const formSaid = (raw: string): string => (/^(?:t1|t2|noa)(?:\s+(?:19|20)[0-9]{2})?$/i.test(raw.trim()) ? raw.trim() : 'that form');
const lineAsked = (raw: string): string => raw.trim().toLowerCase().replace(/^line\s+/, '');
// A form asked as "NOA" or "NOA 2025" matches the row's form label ("NOA 2025").
const onForm = (row: CheckRow, form: string): boolean => {
  const label = row.document.toLowerCase();
  return form === '' || label === form || label.startsWith(`${form} `);
};
// The tax year of one value: its own year tag, else the year of its form ("T1 2025").
const valueYear = (row: CheckRow, year: CheckYear): string | null => year.year ?? /\b(\d{4})\b/.exec(row.document)?.[1] ?? null;
const valueWords = (year: CheckYear): string => (year.empty || year.value === '' ? 'nothing read' : year.value);
const namedValue = (row: CheckRow, year: CheckYear): RejectNamed =>
  ({ client: row.client, document: row.document, line: row.code, name: row.name, year: valueYear(row, year), value: valueWords(year) });
const namedWords = (named: RejectNamed): string =>
  `${named.client}, ${named.document}, ${named.line === '' ? '' : `line ${named.line} `}${named.name}${named.year === null ? '' : `, ${named.year}`}: ${named.value}`;
// Without the value: what the model reads when the page shows the values.
// #1380: "Lin Chen (T1 2025)": the form already names its year, so the year is said again only when the value is for
// another one, in words. A form and two years in a row made a SIN's shape that the mask hid.
// #1404 (F5): when the values waiting are of more than one line, each names its line first ("line 23600 Net income:")
const whereWords = ({ row, year }: RejectTarget, lines = false): string => {
  const own = valueYear(row, year);
  const forYear = own === null || row.document.includes(own) ? '' : `${row.document === '' ? '' : ', '}a value for tax year ${own}`;
  return `${lines ? `${row.code === '' ? '' : `line ${row.code} `}${row.name}: ` : ''}${row.client} (${row.document}${forYear})`;
};

// The one waiting value a "reject that line" means, by line (code or name), then form, then year. Shared by
// reject_value and the Check values opener. #1381: the line and year words are read by the values read's own readers
// (client-values.ts), so Reject understands what client_values does: "last year", FY2025, a typo, a French name, an
// old three-digit code. kind: the client's, when one is named; with none, a line of either kind.
export const findRejectTarget = (rows: readonly CheckRow[], who: string, wanted: RejectWanted, kind?: ClientKind, now: Date = new Date()): RejectFound => {
  const line = lineAsked(wanted.line);
  const reads = (kind === undefined ? (['person', 'company'] as const) : [kind]).map((one) => readLineWords(one, wanted.line, now));
  if (reads.some((read) => read.read === 'everything')) return { found: 'none', message: REJECT_ONE_AT_A_TIME };
  if (reads.some((read) => read.read === 'spaced')) return { found: 'none', message: REJECT_SPACED_CODE };
  if (reads.some((read) => read.read === 'sin')) return { found: 'none', message: `${SIN_LEFT_OUT} Nothing was changed.` };
  const lineReads = reads.flatMap((read) => (read.read === 'line' ? [read] : []));
  if (lineReads.length > 0 && lineReads.every((read) => read.extra)) return { found: 'none', message: REJECT_LINE_ALONE };
  const clean = lineReads.filter((read) => !read.extra);
  const codes = new Set(clean.flatMap((read) => read.codes));
  const byLine = rows.filter((row) => line !== '' && (row.code.toLowerCase() === line || row.name.toLowerCase() === line || codes.has(row.code)));
  if (byLine.length === 0) return { found: 'none', message: rejectNoLine(who) };
  const form = (wanted.form ?? '').trim().toLowerCase();
  const matched = byLine.filter((row) => onForm(row, form));
  if (matched.length === 0) {
    const forms = [...new Set(byLine.map((row) => row.document))];
    return { found: 'none', message: `${who} has no value of that line waiting on ${formSaid(wanted.form ?? '')}; the forms waiting are ${forms.join(', ')}. Nothing was changed.` };
  }
  if (matched.some((row) => row.hidden)) return { found: 'none', message: REJECT_HIDDEN };
  const yearRead = readYearWords(wanted.year ?? '', now);
  if ('notYear' in yearRead && yearRead.notYear === 'words') return { found: 'none', message: REJECT_YEAR_WORDS };
  // a four-digit typo (2205) is looked for as typed, so the answer names the years that are waiting
  // "last year" beside the line counts as the year when none is given
  const lineYears = [...new Set(clean.flatMap((read) => read.years))].map(String);
  const yearsAsked = 'years' in yearRead ? (yearRead.years.length === 0 ? lineYears : yearRead.years.map(String)) : [(wanted.year ?? '').trim()];
  if (yearsAsked.length > 1) return { found: 'none', message: REJECT_ONE_YEAR };
  const yearAsked = yearsAsked.join(' or ');
  const open = matched.flatMap((row) => row.years.filter((year) => year.open).map((year) => ({ row, year })));
  const targets = yearAsked === '' ? open : open.filter((one) => yearsAsked.includes(valueYear(one.row, one.year) ?? ''));
  if (targets.length === 0) {
    const years = [...new Set(open.map((one) => valueYear(one.row, one.year)).filter((year) => year !== null))];
    return { found: 'none', message: `${who} has no value of that line waiting for that year${years.length === 0 ? '' : `; the years waiting are ${years.join(', ')}`}. Nothing was changed.` };
  }
  return targets.length === 1 ? { found: 'one', target: targets[0] } : { found: 'many', targets };
};

// #1369 review: two values of one line can wait on different forms for the same year (a T1 and a notice); each is
// named with its form, so the advisor can pick one by year and form.
const manyLines = (targets: readonly RejectTarget[]): boolean => new Set(targets.map((one) => `${one.row.code}|${one.row.name}`)).size > 1;
const manyWaiting = (targets: readonly RejectTarget[], listed: string, then: string): string =>
  `${plural(targets.length, 'value', 'values')} of ${manyLines(targets) ? 'those lines' : 'that line'} are waiting: ${listed}. Ask the advisor which one to reject, then ${then} with its ${manyLines(targets) ? 'line, ' : ''}year and form. Nothing was changed.`;

// The opener's part: which row and value the page asks about first, and what the model is told (never the value).
// #1373: the line is looked for on the whole list; one past the rows shown comes first on the page (list), in place of
// the last row shown, so the page still shows as many.
export const rejectOnPage = (list: CheckList, wanted: RejectWanted, kind?: ClientKind, now: Date = new Date()): { note: string; reject?: { row: string; facts: string[] }; list?: CheckList } => {
  if (list.saving !== 'demo') return { note: REJECT_NOT_CONNECTED };
  const found = findRejectTarget(wholeRows.get(list) ?? list.rows, list.client ?? 'The list', wanted, kind, now);
  if (found.found === 'none') return { note: found.message };
  if (found.found === 'many') {
    const clients = new Set(found.targets.map((one) => one.row.client)).size > 1;
    return { note: manyWaiting(found.targets, found.targets.map((one) => whereWords(one, manyLines(found.targets))).join('; '), `open Check values again${clients ? ' for that client' : ''}`) };
  }
  const { row, year } = found.target;
  const reject = { row: row.id, facts: [year.factId] };
  if (list.rows.some((one) => one.id === row.id)) return { note: REJECT_ON_PAGE, reject };
  const notes = list.notes.map((note) => (note.startsWith(FIRST_SHOWN)
    ? `Showing ${list.rows.length} lines: the one asked about, then the first ${list.rows.length - 1}. The others are in WealFlow's Check answers.`
    : note));
  return { note: REJECT_ON_PAGE, reject, list: { ...list, rows: [row, ...list.rows.slice(0, list.rows.length - 1)], notes } };
};

const rejectBinding = (factId: string): string => `wealflow-reject:${factId}`;

export const rejectFromChat = async (
  config: WealFlowConfig,
  ask: RejectAsk,
  secret: Buffer,
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
  now: number = Date.now(),
): Promise<RejectAnswer> => {
  if (!isCheckDemo(config, env)) return { rejected: false, message: REJECT_NOT_CONNECTED };
  const found = await findOneClient(demoSource, ask.client);
  if (found.found === 'none') return { rejected: false, message: found.message };
  if (found.found === 'pick') return { rejected: false, message: pickMessage(found) };
  const scope: CheckScope = { kind: found.kind, id: String(found.record.id).toLowerCase() };
  const who = clientName(found.kind, found.record);
  const gathered = await gatherFromDemo(scope, demoSource);
  const rows = [...gathered.bundles].sort(byClientThenForm).flatMap((bundle) => rowsOf(bundle).rows);
  const target = findRejectTarget(rows, who, ask, found.kind, new Date(now));
  if (target.found === 'none') return { rejected: false, message: target.message };
  if (target.found === 'many') {
    const listed = target.targets.map((one) => namedWords(namedValue(one.row, one.year))).join('; ');
    return { rejected: false, message: manyWaiting(target.targets, listed, 'call reject_value again') };
  }
  const { row, year } = target.target;
  const named = namedValue(row, year);
  const confirm = (ask.confirm ?? '').trim();
  if (confirm === '') {
    return {
      rejected: false,
      confirmNeeded: true,
      confirm: issuePageKey(secret, rejectBinding(year.factId), now, { ttlMs: REJECT_CODE_TTL_MS }),
      value: named,
      message: `This would reject ${namedWords(named)}. A rejected value is not used anywhere. Ask the advisor to confirm and wait for their answer. `
        + 'Only after they say yes, call reject_value again with the same client, line, year and form and confirm set to this answer\'s '
        + 'confirm code (it works for 5 minutes). Nothing was changed yet.',
    };
  }
  const check = checkPageKey(secret, confirm, rejectBinding(year.factId), now);
  if (check === 'expired') return { rejected: false, message: REJECT_CODE_EXPIRED };
  if (check !== 'ok') return { rejected: false, message: REJECT_WRONG_CONFIRM };
  const saved = await saveCheckDecisions(config, [{ factId: year.factId, action: 'reject' }], env, demoSource);
  if (!saved.saved) return { rejected: false, message: saved.message };
  return { rejected: true, value: named, message: `Rejected ${namedWords(named)}. It is no longer used anywhere. Demo: only this list changed, nothing in WealFlow.` };
};
