import { isDemoMode, type WealFlowConfig } from '../config.ts';
import { createCheckQueue, readFiltered, readPage, restNameSource, type ClientLines, type CrmClientOptions, type RawRecord } from '../crm.ts';
import { onlySaysBlank } from '../../../twenty-apps/wealflow-documents/src/review/plain-blank.ts';
import { maskDeep, sinShaped } from '../mask.ts';
import { DEMO_CLIENT_SOURCE } from '../ui/demo/client.ts';
import { NOTE_TITLE_VIA_CHAT } from '../demo/notes.ts';
import { chosenClient, companiesFilter, peopleFilter, searchClients, SHOWN_LIMIT, type NameSource } from '../finder.ts';

// #1307: the data behind the client page. One client's profile (person or company), their documents by year,
// and the key T1 and NOA values (T2 for a company) as code + name + amount, two years side by side.
// Reads only; no save, delete, merge or SIN action. Never asks for the SIN fingerprint, the business number,
// page words or page images.

export type ClientKind = 'person' | 'company';

// Where the page's records come from: the CRM's REST API, or the made-up demo family (WEALFLOW_MCP_DEMO=1).
// Names are found by the one client finder (src/finder.ts).
export type ClientSource = NameSource & {
  person: (id: string) => Promise<RawRecord | undefined>;
  company: (id: string) => Promise<RawRecord | undefined>;
  documents: (kind: ClientKind, id: string) => Promise<RawRecord[]>;
  facts: (kind: ClientKind, id: string, fields: FigureQuery) => Promise<RawRecord[]>;
  // the lines to check, with a note when not every line could be counted
  waitingCount: (kind: ClientKind, id: string) => Promise<ClientLines>;
  // #1371: the client's notes, as the CRM's note records (the newest NOTES_READ) and how many it has in all; a note is
  // saved only where addNote is given (demo mode)
  notes?: (kind: ClientKind, id: string) => Promise<{ records: RawRecord[]; total: number }>;
  addNote?: (kind: ClientKind, id: string, text: string) => Promise<void>;
};

export type FigureQuery = { exact: string[]; starts: string[] };

// nextYear: the value is for the year after its document (fact-year.ts NEXT_YEAR_FIELDS); it shows in its
// document's column with "for <year + 1>" under it.
type Figure = { code: string; name: string; field?: string; fieldStart?: string; nextYear?: boolean };
type Family = { family: string; title: string; subject: ClientKind; figures: Figure[] };

// From the WealFlow app's figure settings (packages/twenty-apps/wealflow-documents/src/figures/figure-settings.json,
// read only), plus T1 line 43500 from the approved mockup. A T1 line is stored as t1.line_<code>, maybe followed by
// its own name after an underscore.
export const KEY_FIGURES: readonly Family[] = [
  {
    family: 'T1',
    title: 'T1 return',
    subject: 'person',
    figures: [
      { code: '15000', name: 'Total income', fieldStart: 't1.line_15000' },
      { code: '23600', name: 'Net income', fieldStart: 't1.line_23600' },
      { code: '26000', name: 'Taxable income', fieldStart: 't1.line_26000' },
      { code: '43500', name: 'Total payable', fieldStart: 't1.line_43500' },
      { code: '48400', name: 'Refund', fieldStart: 't1.line_48400' },
      { code: '48500', name: 'Balance owing', fieldStart: 't1.line_48500' },
    ],
  },
  {
    family: 'NOA',
    title: 'Notice of assessment',
    subject: 'person',
    figures: [
      { code: '15000', name: 'Total income', field: 'noa.total_income' },
      { code: '23600', name: 'Net income', field: 'noa.net_income' },
      { code: '26000', name: 'Taxable income', field: 'noa.taxable_income' },
      { code: '', name: 'Refund', field: 'noa.refund' },
      { code: '', name: 'RRSP deduction limit', field: 'noa.rrsp_deduction_limit', nextYear: true },
    ],
  },
  {
    family: 'T2',
    title: 'T2 return',
    subject: 'company',
    figures: [
      { code: '300', name: 'Net income or loss for income tax purposes', field: 't2_schedule_50.t2_line_300' },
      { code: '360', name: 'Taxable income', field: 't2_schedule_50.t2_line_360' },
      { code: '700', name: 'Part 1 tax payable minus investment tax credit refund', field: 't2_schedule_50.t2_line_700' },
      { code: '770', name: 'Total tax payable', field: 't2_schedule_50.t2_line_770' },
    ],
  },
];

// ---- what the page gets ----

// held: a value a person must look at before it means anything (a hold reason, a blank to check, or not an amount);
// it never shows an amount. note: what year a next-year value is for.
export type ValueCell = { text: string; state: 'checked' | 'waiting' | 'differs' | 'hidden' | 'held' | 'none'; note?: string };
export type ValueRow = { code: string; name: string; cells: ValueCell[] };
export type ValueSection = { title: string; years: string[]; rows: ValueRow[] };
export type DocumentChip = { label: string; note: string };
export type ClientProfile = {
  id: string;
  kind: ClientKind;
  name: string;
  details: string[];
  waiting: number;
  // only when not every line could be counted
  waitingNote?: string;
  documents: DocumentChip[];
  sections: ValueSection[];
  notes?: NoteList;
};
export type ClientMatch = { id: string; kind: ClientKind; name: string; note: string };

export type ClientPageData =
  // draft (#1371): the note the chat asked to add, for the page's Add note box
  | { view: 'client'; client: ClientProfile; ignored?: string; draft?: string }
  | { view: 'pick'; matches: ClientMatch[]; more: boolean; count: string; message?: string; ignored?: string }
  | { view: 'none'; message: string; ignored?: string };

// ---- reading the CRM ----

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is RawRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const quoted = (values: readonly string[]): string => values.map((value) => `"${value}"`).join(',');
export const ownerIs = (kind: ClientKind, id: string): string => `${kind === 'person' ? 'personId' : 'companyId'}[eq]:"${id}"`;

const PERSON_FIELDS = 'id,name,city,dateOfBirth';
const COMPANY_FIELDS = 'id,name,address,taxYearEnd';
const DOCUMENT_FIELDS = 'id,documentFamily,year,status,pagesReadAt';
export const FACT_FIELDS = 'id,fieldName,extractedValue,editedValue,status,holdReason,extractionState,valueYear,valueYearBasis,subject,extractedDocument';

// #926/#1230, as the app has them (review/plain-blank.ts onlySaysBlank and line-rows.ts BLANK_STATE, read only): a line
// found blank on the form whose reason only says so is an outcome already stored, not a value to check.
const BLANK_STATE = 'blank';
export const crmClientSource = (config: WealFlowConfig, options: CrmClientOptions = {}): ClientSource => {
  const queue = createCheckQueue(config, options);
  const byId = async (collection: string, fields: string, id: string): Promise<RawRecord | undefined> => {
    if (!UUID.test(id)) return undefined;
    const [record] = await readFiltered(config, collection, fields, `id[eq]:"${id.toLowerCase()}"`, 1);
    return record;
  };
  return {
    findPeople: (words, limit) => readFiltered(config, 'people', PERSON_FIELDS, peopleFilter(words), limit),
    findCompanies: (words, limit) => readFiltered(config, 'companies', COMPANY_FIELDS, companiesFilter(words), limit),
    // #1366: relation words ("Wei Chen's wife") are read through the family ties
    relatives: restNameSource(config, PERSON_FIELDS, COMPANY_FIELDS).relatives,
    person: (id) => byId('people', PERSON_FIELDS, id),
    company: (id) => byId('companies', COMPANY_FIELDS, id),
    documents: (kind, id) => readFiltered(config, 'extractedDocuments', DOCUMENT_FIELDS, ownerIs(kind, id)),
    facts: (kind, id, query) => {
      const names = [
        ...(query.exact.length > 0 ? [`fieldName[in]:[${quoted(query.exact)}]`] : []),
        ...query.starts.map((start) => `fieldName[like]:"${start}%"`),
      ];
      return readFiltered(config, 'extractedFacts', FACT_FIELDS, `and(${ownerIs(kind, id)},or(${names.join(',')}))`);
    },
    // The lines to check, counted the way the Check answers queue lists them: the one shared count Today, the overview
    // and find_client use (crm.ts checkQueueRows), one row per line with its years and copies folded in. That read
    // never asks for a fact value, and never fails past a cap: it says so in a note instead.
    waitingCount: (kind, id) => queue.clientLines(kind, id),
    // #1371: a person's or company's notes are the CRM's note records its note targets link to, read by id only
    // the newest links first, so a client with more than NOTES_READ notes keeps the newest ones
    notes: async (kind, id) => {
      if (!UUID.test(id)) return { records: [], total: 0 };
      const filter = `${kind === 'person' ? 'targetPersonId' : 'targetCompanyId'}[eq]:"${id.toLowerCase()}"`;
      const targets = await readPage(config, 'noteTargets', { fields: 'id,noteId', filter, limit: NOTES_READ, orderBy: 'createdAt[DescNullsLast]' });
      const ids = [...new Set(targets.records.map((target) => textOf(target.noteId).toLowerCase()).filter((noteId) => UUID.test(noteId)))];
      const records = ids.length === 0 ? [] : await readFiltered(config, 'notes', 'id,title,bodyV2,createdAt', `id[in]:[${quoted(ids)}]`, NOTES_READ);
      return { records, total: Number.isFinite(targets.totalCount) ? Math.max(targets.totalCount, records.length) : records.length };
    },
  };
};

// Demo mode never builds a CRM source at all (the CRM helper also refuses every request in demo mode).
export const clientSourceFor = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): ClientSource => {
  return config.demo === true || isDemoMode(env) ? DEMO_CLIENT_SOURCE : crmClientSource(config);
};

// ---- shaping ----

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A DATE field reads "1979-03-14"; never through Date, so no time zone moves the day.
export const longDate = (value: unknown): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(textOf(value));
  if (match === null) return '';
  const month = MONTHS[Number(match[2]) - 1];
  return month === undefined ? '' : `${month} ${Number(match[3])}, ${match[1]}`;
};

const shortDate = (value: unknown, now: Date): string => {
  const date = new Date(textOf(value));
  if (Number.isNaN(date.getTime())) return '';
  const day = `${MONTHS[date.getMonth()].slice(0, 3)} ${date.getDate()}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day}, ${date.getFullYear()}`;
};

export const clientName = (kind: ClientKind, record: RawRecord): string => (kind === 'person' ? personName(record) : companyName(record));

const personName = (record: RawRecord): string => {
  const name = isRecord(record.name) ? record.name : {};
  const full = [textOf(name.firstName), textOf(name.lastName)].filter((part) => part !== '').join(' ');
  return full !== '' ? full : 'Unnamed';
};

const companyName = (record: RawRecord): string => textOf(record.name) || 'Unnamed company';

const companyPlace = (record: RawRecord): string => {
  const address = isRecord(record.address) ? record.address : {};
  return [textOf(address.addressCity), textOf(address.addressState)].filter((part) => part !== '').join(', ');
};
// Where a client is: a person's city, a company's city and province.
export const clientPlace = (kind: ClientKind, record: RawRecord): string => (kind === 'person' ? textOf(record.city) : companyPlace(record));

const FAMILY_LABELS: Record<string, string> = {
  T1: 'T1',
  NOA: 'NOA',
  T2: 'T2',
  TAX_FORM: 'Tax slip',
  CRA_ACCOUNT_STATEMENT: 'CRA statement',
  CORPORATE_FINANCIALS: 'Financial statements',
};
const FAMILY_ORDER = ['T1', 'NOA', 'T2', 'CORPORATE_FINANCIALS', 'TAX_FORM', 'CRA_ACCOUNT_STATEMENT'];
// Where a kind of document sorts: T1, NOA, T2, then the rest; an unknown kind last.
export const familyRank = (family: string): number => {
  const index = FAMILY_ORDER.indexOf(family);
  return index === -1 ? FAMILY_ORDER.length : index;
};
// "NOA 2025", as the page's document chips read.
export const documentLabel = (family: string, year: number | undefined): string =>
  [formName(family), year === undefined ? 'year not set' : String(year)].join(' ');
// The kind of document in words: "T1", "Tax slip"; "Document" when it is not known yet.
export const formName = (family: string): string => FAMILY_LABELS[family] ?? 'Document';
const BEING_READ = new Set(['UPLOADED', 'PROCESSING', 'WAITING_FOR_BUDGET']);

export const yearOf = (value: unknown): number | undefined => {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1900 && value <= 2100 ? value : undefined;
};

const documentNote = (record: RawRecord, now: Date): string => {
  const status = textOf(record.status);
  if (status === 'READY') {
    const day = shortDate(record.pagesReadAt, now);
    return day === '' ? 'read' : `read ${day}`;
  }
  if (status === 'FAILED') return 'could not be read';
  if (BEING_READ.has(status)) return 'being read';
  return '';
};

// Newest year first, then by kind; a document with no year yet goes last. A turned-down document is left out.
export const documentChips = (documents: readonly RawRecord[], now: Date): DocumentChip[] => {
  return documents
    .filter((record) => textOf(record.status) !== 'REJECTED')
    .map((record) => ({ record, year: yearOf(record.year), family: textOf(record.documentFamily) }))
    .sort((left, right) => (right.year ?? 0) - (left.year ?? 0) || familyRank(left.family) - familyRank(right.family))
    .map(({ record, year, family }) => ({
      label: documentLabel(family, year),
      note: documentNote(record, now),
    }));
};

const LINE_NAME_TAIL = /^(?:_[a-z0-9_]+)?$/;

export const matchesFigure = (figure: Figure, fieldName: string): boolean => {
  if (figure.field !== undefined) return fieldName === figure.field;
  if (figure.fieldStart === undefined || !fieldName.startsWith(figure.fieldStart)) return false;
  return LINE_NAME_TAIL.test(fieldName.slice(figure.fieldStart.length));
};

export const figureQuery = (families: readonly Family[]): FigureQuery => {
  const figures = families.flatMap((family) => family.figures);
  return {
    exact: [...new Set(figures.flatMap((figure) => (figure.field === undefined ? [] : [figure.field])))],
    starts: [...new Set(figures.flatMap((figure) => (figure.fieldStart === undefined ? [] : [figure.fieldStart])))],
  };
};

// Stored amounts read "-1234.00"; an advisor's edit may carry commas, a dollar sign or whole dollars.
// #1322: digits split by spaces are an amount only when the spaces split thousands ("84 210.00"). A phone number
// ("604 555 1234") stays text, never dollars.
// #1343 review: commas too. "61,00", "1,23", "6,1000", "1,2,3" or a comma at either end is not an amount, so it is never
// stored as a different one ("61,00" was $6,100); "61,000", "$61,000" and "1,234,567.89" are.
const SPACED_DIGITS = /[0-9]\s+[0-9]/;
const SPACED_AMOUNT = /^\s*-?\s*\$?\s*[0-9]{1,3}(?:(?:\s+|,)[0-9]{3})+(?:\.[0-9]{1,2})?\s*$/;
export const amountCents = (value: string): number | null => {
  if ((SPACED_DIGITS.test(value) || value.includes(',')) && !SPACED_AMOUNT.test(value)) return null;
  const match = /^(-?)\$?([0-9]{1,13})(?:\.([0-9]{1,2}))?$/.exec(value.replace(/[\s,]/g, ''));
  if (match === null) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '0').padEnd(2, '0'));
  return match[1] === '-' && cents !== 0 ? -cents : cents;
};

export const money = (cents: number): string => {
  const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = Math.abs(cents) % 100;
  return `${cents < 0 ? '-' : ''}$${whole}${rest === 0 ? '' : `.${String(rest).padStart(2, '0')}`}`;
};

// The stored value: the advisor's edit once a value is edited, else what was read.
export const storedValue = (fact: RawRecord): string => textOf(fact.status === 'EDITED' ? fact.editedValue : fact.extractedValue);

export const OTHER_PEOPLE = new Set(['SPOUSE', 'DEPENDANT', 'PARTY']);

export const isSettledBlank = (fact: RawRecord): boolean =>
  textOf(fact.extractionState) === BLANK_STATE && textOf(fact.status) === 'PENDING' && storedValue(fact) === '' && onlySaysBlank(typeof fact.holdReason === 'string' ? fact.holdReason : null);

// The tax year of the form the value was printed on, as the app's documentTaxYearOf (client-values.ts): the document's
// own year, or worked back from how the value's year was set. A notice's RRSP limit is for the year after the notice.
export const taxYearOf = (fact: RawRecord, documentYears: ReadonlyMap<string, number>): number | undefined => {
  const documentYear = documentYears.get(textOf(fact.extractedDocumentId));
  if (documentYear !== undefined) return documentYear;
  const own = yearOf(fact.valueYear);
  if (own === undefined) return undefined;
  switch (textOf(fact.valueYearBasis)) {
    case 'DOCUMENT': return own;
    case 'NEXT_YEAR': return own - 1;
    case 'PRIOR_YEAR': return own + 1;
    default: return undefined;
  }
};

// As the app's judgeFact (figures/profile-figures.ts): undefined is no value at all (turned down, or a plain blank line).
// A checked amount settles; an unchecked one with nothing against it is shown as waiting; anything else is held, with
// no amount. The SIN-shaped check comes first: "$123,456,789" would pass the mask.
type Judged = { kind: 'checked' | 'read'; cents: number } | { kind: 'held' | 'hidden' };
const judge = (fact: RawRecord): Judged | undefined => {
  const status = textOf(fact.status);
  if (status === 'REJECTED' || isSettledBlank(fact)) return undefined;
  const value = storedValue(fact);
  if (sinShaped(value)) return { kind: 'hidden' };
  const cents = amountCents(value);
  if (status === 'APPROVED' || status === 'EDITED') return cents === null ? { kind: 'held' } : { kind: 'checked', cents };
  const clean = status === 'PENDING' && textOf(fact.holdReason) === '' && textOf(fact.extractionState) !== BLANK_STATE;
  return clean && cents !== null ? { kind: 'read', cents } : { kind: 'held' };
};

type Placed = { figure: number; year: number; judged: Judged };

const cellOf = (placed: readonly Placed[], note: string | undefined): ValueCell => {
  if (placed.length === 0) return { text: '', state: 'none' };
  if (placed.some((entry) => entry.judged.kind === 'hidden')) return { text: 'Hidden: looks like a SIN', state: 'hidden' };
  const settle = (kind: 'checked' | 'read'): ValueCell | undefined => {
    const amounts = new Set(placed.flatMap((entry) => (entry.judged.kind === kind ? [entry.judged.cents] : [])));
    if (amounts.size === 0) return undefined;
    if (amounts.size > 1) return { text: 'Two readings differ', state: 'differs' };
    const cell: ValueCell = { text: money([...amounts][0]), state: kind === 'checked' ? 'checked' : 'waiting' };
    return note === undefined ? cell : { ...cell, note };
  };
  // A checked value settles the cell, whatever an unchecked reading says.
  return settle('checked') ?? settle('read') ?? { text: 'Held', state: 'held' };
};

const YEARS_SHOWN = 2;

// Columns are the tax years of the forms, newest first. A value sits in its form's column when it is for that form's
// year (or the next one, for a next-year line); a year printed for comparison on a later form is left out.
export const valueSection = (family: Family, facts: readonly RawRecord[], documentYears: ReadonlyMap<string, number>): ValueSection | undefined => {
  const placed: Placed[] = [];
  for (const fact of facts) {
    if (OTHER_PEOPLE.has(textOf(fact.subject))) continue;
    const figure = family.figures.findIndex((setting) => matchesFigure(setting, textOf(fact.fieldName)));
    if (figure === -1) continue;
    const year = taxYearOf(fact, documentYears);
    if (year === undefined) continue;
    const own = yearOf(fact.valueYear);
    if (own !== undefined && own !== year + (family.figures[figure].nextYear === true ? 1 : 0)) continue;
    const judged = judge(fact);
    if (judged !== undefined) placed.push({ figure, year, judged });
  }
  const years = [...new Set(placed.map((entry) => entry.year))].sort((left, right) => right - left).slice(0, YEARS_SHOWN);
  const rows = family.figures
    .map((figure, index): ValueRow => ({
      code: figure.code,
      name: figure.name,
      cells: years.map((year) => cellOf(
        placed.filter((entry) => entry.figure === index && entry.year === year),
        figure.nextYear === true ? `for ${year + 1}` : undefined,
      )),
    }))
    .filter((row) => row.cells.some((cell) => cell.state !== 'none'));
  if (rows.length === 0) return undefined;
  return { title: family.title, years: years.map(String), rows };
};

// Facts are read only from documents of the family the figure belongs to, so a T1 value never fills a NOA row.
const familyFacts = (family: Family, facts: readonly RawRecord[], documentFamilies: ReadonlyMap<string, string>): RawRecord[] => {
  return facts.filter((fact) => {
    const documentFamily = documentFamilies.get(textOf(fact.extractedDocumentId));
    return documentFamily === undefined || documentFamily === family.family;
  });
};

const profileOf = async (source: ClientSource, kind: ClientKind, record: RawRecord, now: Date): Promise<ClientProfile> => {
  const id = textOf(record.id);
  const families = KEY_FIGURES.filter((family) => family.subject === kind);
  const [documents, facts, waiting, notes] = await Promise.all([
    source.documents(kind, id),
    source.facts(kind, id, figureQuery(families)),
    source.waitingCount(kind, id),
    readNotes(source, kind, id),
  ]);
  const documentYears = new Map<string, number>();
  const documentFamilies = new Map<string, string>();
  for (const document of documents) {
    const year = yearOf(document.year);
    if (year !== undefined) documentYears.set(textOf(document.id), year);
    documentFamilies.set(textOf(document.id), textOf(document.documentFamily));
  }
  const sections = families.flatMap((family) => valueSection(family, familyFacts(family, facts, documentFamilies), documentYears) ?? []);
  const details = kind === 'person'
    ? ['Person', longDate(record.dateOfBirth) === '' ? '' : `Born ${longDate(record.dateOfBirth)}`, textOf(record.city)]
    : ['Company', longDate(record.taxYearEnd) === '' ? '' : `Tax year ends ${longDate(record.taxYearEnd).replace(/, \d{4}$/, '')}`, companyPlace(record)];
  return {
    id,
    kind,
    name: kind === 'person' ? personName(record) : companyName(record),
    details: details.filter((detail) => detail !== ''),
    waiting: waiting.lines,
    ...(waiting.note === undefined ? {} : { waitingNote: waiting.note }),
    documents: documentChips(documents, now),
    sections,
    notes,
  };
};

// ---- #1371 notes ----
// A note as the page and the chat say it: its text (the body, else the title), the day it was made, and whether it was
// saved from the chat. Newest first; a note that cannot be read leaves the page as it is, with one line saying so.
export type ClientNote = { id: string; text: string; date: string; viaChat: boolean };
export type NoteList = { items: ClientNote[]; total: number; canAdd: boolean; error?: string };
export const NOTES_READ = 200;
export const NOTES_SENT = 20;
export const NOTE_MAX_LENGTH = 1000;
export const NOTES_UNREAD = 'The notes could not be read just now. Ask again in a moment.';
export const notesCut = (sent: number, total: number): string => `The newest ${sent} of ${total}; the rest are in WealFlow.`;

const noteDay = (value: unknown): string => {
  const date = new Date(textOf(value));
  return Number.isNaN(date.getTime()) ? '' : `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
};

const noteOf = (record: RawRecord): ClientNote | undefined => {
  const body = isRecord(record.bodyV2) ? textOf(record.bodyV2.markdown) : '';
  // #1376 review: masked whole first, then cut, so a SIN across the cut is hidden whole and no digit of it is left
  const text = maskDeep(body === '' ? textOf(record.title) : body) as string;
  if (text === '') return undefined;
  return {
    id: textOf(record.id),
    text: text.length > NOTE_MAX_LENGTH ? `${Array.from(text).slice(0, NOTE_MAX_LENGTH).join('')}...` : text,
    date: noteDay(record.createdAt),
    viaChat: textOf(record.title) === NOTE_TITLE_VIA_CHAT,
  };
};

export const readNotes = async (source: ClientSource, kind: ClientKind, id: string): Promise<NoteList> => {
  const canAdd = source.addNote !== undefined;
  if (source.notes === undefined) return { items: [], total: 0, canAdd };
  try {
    // newest first; two made in the same moment: the one read later first
    const read = await source.notes(kind, id);
    const records = read.records.map((record, index) => ({ record, index }))
      .sort((a, b) => textOf(b.record.createdAt).localeCompare(textOf(a.record.createdAt)) || b.index - a.index);
    const items = records.flatMap(({ record }) => noteOf(record) ?? []);
    return { items: items.slice(0, NOTES_SENT), total: Math.max(items.length, read.total), canAdd };
  } catch {
    return { items: [], total: 0, canAdd, error: NOTES_UNREAD };
  }
};

// Opened by id, from the pick list or another page: the kind is known.
export const loadClient = async (source: ClientSource, kind: ClientKind, id: string, now = new Date()): Promise<ClientProfile | undefined> => {
  const record = kind === 'person' ? await source.person(id) : await source.company(id);
  return record === undefined ? undefined : profileOf(source, kind, record, now);
};

const NO_MATCH = 'No client matches that name. Ask again with another spelling, or part of the name.';

// One client from a name, part of one, or a client id (src/finder.ts). It opens only the client the words name
// (finder.ts chosenClient); otherwise the matches are listed to pick, never a guess. partial: the only match carries
// the words as part of its name only ("Wei Chen" and Weiming Chen). Nothing matches: the closest names, to ask about.
// ignored (#1344): what was left out of the name as typed (a note in brackets, "'s", a place, "a number", Jr), to say
// back. A match found only with a word left out is always a pick (#1348 review); initial / suffix say why it is.
export type Unsure = { ignored?: string[]; initial?: boolean; suffix?: boolean };
export type ClientFound =
  | { found: 'one'; kind: ClientKind; record: RawRecord; ignored?: string[] }
  | ({ found: 'pick'; matches: ClientMatch[]; more: boolean; partial: boolean } & Unsure)
  | { found: 'none'; message: string; suggestions: ClientMatch[]; ignored?: string[]; family?: string };

// #1344: the line that says what was left out of the name, or '' when nothing was.
export const ignoredNote = (ignored: readonly string[] | undefined): string => (ignored === undefined || ignored.length === 0
  ? ''
  : `Left out of the name: ${ignored.map((word) => `"${word}"`).join(', ')}.`);
// The same, after a sentence: ' Left out ...' or ''.
export const withIgnored = (text: string, ignored: readonly string[] | undefined): string => {
  const note = ignoredNote(ignored);
  return note === '' ? text : `${text} ${note}`;
};

const saidList = (words: readonly string[]): string => {
  // the finder's own words for a note with a digit and a year are said plain, not as typed
  const each = words.map((word) => (word === 'a note in brackets' || word === 'a number' ? word : `"${word}"`));
  return each.length <= 1 ? each.join('') : `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}`;
};

// #1348 review: why a match is not sure, said once: a Jr or Sr left out (it may name a son or a father), other words
// left out, an initial. '' when it is sure.
export const unsureWhy = (unsure: Unsure): string => {
  const left = unsure.ignored ?? [];
  const listed = saidList(left);
  const said = left.length === 0 ? '' : `${listed.charAt(0).toUpperCase()}${listed.slice(1)} ${left.length === 1 ? 'was' : 'were'} left out of the name`;
  return [
    said === '' ? '' : unsure.suffix === true ? `${said}, and Jr or Sr may mean a different person (a son or a father).` : `${said}.`,
    unsure.initial === true ? 'Only an initial was given for part of the name.' : '',
  ].filter((part) => part !== '').join(' ');
};

export const matchOf = (kind: ClientKind, record: RawRecord): ClientMatch => ({
  id: textOf(record.id).toLowerCase(),
  kind,
  name: clientName(kind, record),
  note: [kind === 'person' ? 'Person' : 'Company', clientPlace(kind, record)].filter((part) => part !== '').join(' · '),
});

// #1332 review: two clients with the same name and place differ by their id's start; never by a value.
export const apart = (matches: ClientMatch[]): ClientMatch[] => matches.map((match) => (
  matches.filter((other) => other.name === match.name && other.note === match.note).length > 1
    ? { ...match, note: `${match.note} · id ${match.id.slice(0, 8)}` }
    : match
));

// #1332: the finder's "more match" line. When a read was cut, the matches shown are not all of them, so their count
// is not said; this line is said instead. Every several-match message starts with howManyMatch (#1334).
const MORE_LISTED = 'More clients match than are listed here';
const MORE_ASK = 'Ask the advisor for more of the name.';
export const MORE_MATCH = `${MORE_LISTED}. ${MORE_ASK}`;
// names: the listed names after the count. page: words for the advisor on a page, not for the model.
// ask (#1338): the one thing to ask the advisor. A cut list asks for more of the name instead, never both; with no
// ask given, a cut list asks nothing (the caller asks).
export const howManyMatch = (
  found: { matches: readonly ClientMatch[]; more: boolean },
  options: { names?: boolean; page?: boolean; ask?: string } = {},
): string => {
  const names = options.names === true ? `: ${found.matches.map((match) => match.name).join(', ')}` : '';
  const ask = (text: string | undefined): string => (text === undefined ? '' : ` ${text}`);
  if (found.more) return `${MORE_LISTED}${names}.${options.page === true ? ' Open the one you meant, or ask again with more of the name.' : ask(options.ask === undefined ? undefined : MORE_ASK)}`;
  const count = found.matches.length === 1 ? '1 client matches' : `${found.matches.length} clients match`;
  return `${count} that name${names}.${options.page === true ? ' Open the one you meant.' : ask(options.ask)}`;
};

// The words for a pick: one partial match is asked about by name, several are listed; one ask either way (#1338).
// Why it is not sure is said once (#1348 review): "Did you mean Wei Chen? "Burnaby" was left out of the name."
export const pickMessage = (found: { matches: readonly ClientMatch[]; partial: boolean; more: boolean } & Unsure): string => {
  const why = unsureWhy(found);
  if (found.partial) return `Did you mean ${found.matches[0].name}? ${why === '' ? 'Only part of that name matches' : why.replace(/\.$/, '')}, so nothing was opened. Ask the advisor.`;
  const listed = howManyMatch(found, { names: true, ask: 'Ask again with the full name.' });
  return why === '' ? listed : `${listed} ${why}`;
};

const orList = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

// "Did you mean Wei Chen or Chen Holdings Ltd?": names only.
export const didYouMean = (suggestions: readonly ClientMatch[]): string => (suggestions.length === 0
  ? NO_MATCH
  : `No client matches that name. Did you mean ${orList(suggestions.map((match) => match.name))}? Ask again with the name you mean.`);

// Every client a name fits, by name and place only, at most SHOWN_LIMIT, and the closest names when none fits. The
// one finder through the client page's source: New client's "already in WealFlow" warning reads through here (#1334).
export type NamedClients = { matches: ClientMatch[]; more: boolean; suggestions: ClientMatch[] };
export const clientsNamed = async (source: ClientSource, name: string): Promise<NamedClients> => {
  // a close name is one every word is near (#1344 keeps any-word offers to the finders that answer an ask)
  const search = await searchClients(source, name, { everyWord: true });
  return {
    matches: search.matches.slice(0, SHOWN_LIMIT).map(({ kind, record }) => matchOf(kind, record)),
    more: search.more || search.matches.length > SHOWN_LIMIT,
    suggestions: search.suggestions.map(({ kind, record }) => matchOf(kind, record)),
  };
};

// #1366: a SIN or business number typed where a client's name goes. No search is made with it, and the answer never
// reads as "no client has this number": WealFlow never looks a client up by it. The one SIN shape (mask.ts sinShaped);
// a business number holds a SIN-shaped nine digits.
export const SIN_NOT_SEARCHED = 'WealFlow never searches by or shows a SIN or business number (BN). Ask by name.';
export const typedSinOrBn = (asked: string): boolean => !UUID.test(asked.trim()) && sinShaped(asked);

export const findOneClient = async (source: ClientSource, asked: string): Promise<ClientFound> => {
  const query = asked.trim();
  if (typedSinOrBn(query)) return { found: 'none', message: SIN_NOT_SEARCHED, suggestions: [] };
  if (UUID.test(query)) {
    const id = query.toLowerCase();
    const person = await source.person(id);
    if (person !== undefined) return { found: 'one', kind: 'person', record: person };
    const company = await source.company(id);
    if (company !== undefined) return { found: 'one', kind: 'company', record: company };
    return { found: 'none', message: 'No client has that id.', suggestions: [] };
  }
  const search = await searchClients(source, query);
  const ignored = search.ignored.length === 0 ? {} : { ignored: search.ignored };
  if (search.matches.length === 0) {
    const suggestions = search.suggestions.map(({ kind, record }) => matchOf(kind, record));
    // #1366: a family surname alone offers the family page too
    const family = search.family === undefined ? '' : ` To see the ${search.family} family together, ask for the family of one of them.`;
    return { found: 'none', message: withIgnored(`${didYouMean(suggestions)}${family}`, search.ignored), suggestions, ...ignored, ...(search.family === undefined ? {} : { family: search.family }) };
  }
  const only = chosenClient(search);
  if (only !== null) return { found: 'one', kind: only.kind, record: only.record, ...ignored };
  return {
    found: 'pick',
    matches: apart(search.matches.slice(0, SHOWN_LIMIT).map(({ kind, record }) => matchOf(kind, record))),
    more: search.more || search.matches.length > SHOWN_LIMIT,
    partial: search.matches.length === 1,
    ...ignored,
    ...(search.initial ? { initial: true } : {}),
    ...(search.suffix ? { suffix: true } : {}),
  };
};

// The page's line under a pick (#1348 review): why it is not sure, or what was left out.
const pickNote = (found: Unsure): { ignored?: string } => {
  const why = unsureWhy(found);
  return why === '' ? {} : { ignored: why };
};

// "Show me <client>": a name, part of one, or a client id.
export const openClient = async (source: ClientSource, asked: string, now = new Date()): Promise<ClientPageData> => {
  const found = await findOneClient(source, asked);
  // #1344: the page says what was left out of the name
  const note = ignoredNote(found.ignored);
  const ignored = note === '' ? {} : { ignored: note };
  if (found.found === 'none') return { view: 'none', message: found.message, ...ignored };
  if (found.found === 'pick') {
    // count: the page's line over the list (#1334), never a count of a cut list
    return { view: 'pick', matches: found.matches, more: found.more, count: howManyMatch(found, { page: true }), ...(found.partial ? { message: pickMessage(found) } : {}), ...pickNote(found) };
  }
  return { view: 'client', client: await profileOf(source, found.kind, found.record, now), ...ignored };
};

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

// What the model sees: the name and one line, never a value.
export const summaryOf = (data: ClientPageData): string => {
  if (data.view === 'none') return data.message;
  if (data.view === 'pick') {
    if (data.message !== undefined) return `${data.message} The page shows it to open.`;
    return `${howManyMatch(data, { names: true, ask: 'The page lists them to pick from.' })}${data.more ? ' The page lists them to pick from.' : ''}${data.ignored === undefined ? '' : ` ${data.ignored}`}`;
  }
  const { client } = data;
  return `${client.name} (${client.kind}): ${plural(client.documents.length, 'document', 'documents')}, `
    + `${plural(client.waiting, 'line', 'lines')} to check.${client.waitingNote === undefined ? '' : ` ${client.waitingNote}`} The details are on the page.`
    + `${data.ignored === undefined ? '' : ` ${data.ignored}`}`;
};

// #1325: a chat app that shows no pages: no "on the page" words, and the page's key values said in the text instead
// (the values client_values gives too). A value that looks like a SIN stays hidden; unsure and held say so.
const CELL_WORDS: Readonly<Record<ValueCell['state'], string>> = {
  checked: 'checked',
  waiting: 'not checked yet',
  differs: 'two readings differ, to check',
  hidden: 'hidden, looks like a SIN',
  held: 'held, a person must look at it first',
  none: '',
};

const cellWords = (year: string, cell: ValueCell): string => {
  if (cell.state === 'none') return '';
  const shown = cell.state === 'checked' || cell.state === 'waiting' ? `${cell.text} (${CELL_WORDS[cell.state]})` : CELL_WORDS[cell.state];
  return `${year} ${shown}${cell.note === undefined ? '' : `, ${cell.note}`}`;
};

export const summaryWithoutPage = (data: ClientPageData): string => {
  if (data.view === 'none') return data.message;
  if (data.view === 'pick') {
    if (data.message !== undefined) return data.message;
    return `${howManyMatch(data, { names: true })} Ask the advisor which one they mean.`;
  }
  const { client } = data;
  const lines = [
    `${client.name} (${[client.kind, ...client.details.slice(1)].join(', ')}).`,
    client.documents.length === 0
      ? 'No documents yet.'
      : `Documents: ${client.documents.map((chip) => (chip.note === '' ? chip.label : `${chip.label} (${chip.note})`)).join(', ')}.`,
    `${plural(client.waiting, 'line', 'lines')} to check.${client.waitingNote === undefined ? '' : ` ${client.waitingNote}`}`,
    ...client.sections.map((section) => {
      const rows = section.rows.map((row) => {
        const cells = row.cells.map((cell, index) => cellWords(section.years[index] ?? '', cell)).filter((words) => words !== '');
        return `${row.code === '' ? '' : `line ${row.code} `}${row.name}: ${cells.length === 0 ? 'not read' : cells.join('; ')}`;
      });
      return `${section.title}: ${rows.join('. ')}.`;
    }),
  ];
  return lines.join(' ');
};
