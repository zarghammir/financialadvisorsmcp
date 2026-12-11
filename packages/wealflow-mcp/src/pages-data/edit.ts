import { neverRead, readLineWords, readYearWords } from '../client-values.ts';
import { isDemoMode, type WealFlowConfig } from '../config.ts';
import { readFiltered, type RawRecord } from '../crm.ts';
import {
  DEMO_ADVISOR,
  DETAIL_PATHS,
  demoDetailStamp,
  demoValueStamp,
  detailAt,
  recordDemoDetail,
  recordDemoValueStamp,
  type DetailKey,
  type Stamp,
} from '../demo/edits.ts';
import { DEMO_CLIENT_SOURCE } from '../ui/demo/client.ts';
import { editedText, FIX_MAX_TEXT, isMoneyLine, looksLikeSin, plainDigits, refusalFor, SIN_EDIT_REFUSED, storeDemoFix, type CheckRow } from './check.ts';
import {
  amountCents,
  clientName,
  crmClientSource,
  documentLabel,
  familyRank,
  figureQuery,
  isSettledBlank,
  KEY_FIGURES,
  matchesFigure,
  money,
  OTHER_PEOPLE,
  storedValue,
  taxYearOf,
  UUID,
  yearOf,
  type ClientKind,
  type ClientSource,
} from './client.ts';

// #1309 Edit in the chat: change a client's details (name, date of birth, marital status, email, phone, address) or
// fix a stored value (a key T1, NOA or T2 line, the ones the client page shows). Nothing is saved until the advisor
// presses Save changes on the page. No delete, no merge, no SIN: a SIN-shaped entry in any field is refused, with the
// same check Check values uses (check.ts looksLikeSin), and a SIN or business number line is never listed.
//
// Two advisors (#1270): the page sends what each field read when it opened; a field that changed since is not
// overwritten, the page shows the new value and the advisor decides again.
//
// Saving: in demo mode only the in-memory demo lists change (demo/edits.ts, and ui/demo/check.ts for values). With the
// CRM, saving waits for the shared CRM action list (#1293): saveClientEdits answers "Saving from the chat isn't
// connected yet" and calls nothing.

export const EDIT_NOT_CONNECTED = 'Saving from the chat isn\'t connected yet. Nothing was changed. Change these details in WealFlow for now.';
export const EDIT_SAVING_OFF_NOTE = 'Saving from the chat isn\'t connected yet. Change details and values in WealFlow for now.';
export const EDIT_CHECK_FIELDS = 'Not saved: fix the fields marked below.';
export const EDIT_NOT_EDITABLE = 'That value can\'t be changed from the chat. Nothing was saved.';
export const EDIT_NOTHING = 'Nothing changed, so nothing was saved.';
export const SIN_FIELD_REASON = 'This looks like a SIN, so it can\'t be saved from the chat.';
// #1345: a phone one digit short is a SIN's length; the phone field says what may be wrong.
export const PHONE_DIGITS_HINT = 'If this is a phone number, it needs 10 digits.';
export const SIN_PHONE_REASON = `${SIN_FIELD_REASON} ${PHONE_DIGITS_HINT}`;
export const DATE_FORMAT_REASON = 'Type the date as YYYY-MM-DD.';

// Each change is at most this long before it is even looked at; each field has its own, shorter limit.
const MAX_RAW = 1000;
const MAX_CHANGES = 20;

export type FieldKind = 'name' | 'text' | 'email' | 'phone' | 'date' | 'choice';
// crm: the CRM holds this field today. A field it doesn't hold is demo only, until #1293 adds it.
type FieldSpec = { key: DetailKey; label: string; kind: FieldKind; max: number; required: boolean; choices?: readonly string[]; crm: boolean };

// As the T1 asks it, in its order.
export const MARITAL_STATUSES = ['Married', 'Living common-law', 'Widowed', 'Divorced', 'Separated', 'Single'] as const;
export const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'] as const;

export const EDIT_FIELDS: Record<ClientKind, readonly FieldSpec[]> = {
  person: [
    { key: 'firstName', label: 'First name', kind: 'name', max: 100, required: true, crm: true },
    { key: 'lastName', label: 'Last name', kind: 'name', max: 100, required: true, crm: true },
    { key: 'dateOfBirth', label: 'Date of birth', kind: 'date', max: 10, required: false, crm: true },
    { key: 'maritalStatus', label: 'Marital status', kind: 'choice', max: 30, required: false, choices: MARITAL_STATUSES, crm: false },
    { key: 'email', label: 'Email', kind: 'email', max: 254, required: false, crm: true },
    { key: 'phone', label: 'Phone', kind: 'phone', max: 30, required: false, crm: true },
    { key: 'address', label: 'Street address', kind: 'text', max: 200, required: false, crm: false },
    { key: 'city', label: 'City', kind: 'text', max: 100, required: false, crm: true },
  ],
  company: [
    { key: 'companyName', label: 'Company name', kind: 'text', max: 150, required: true, crm: true },
    { key: 'taxYearEnd', label: 'Tax year end', kind: 'date', max: 10, required: false, crm: true },
    { key: 'address', label: 'Street address', kind: 'text', max: 200, required: false, crm: true },
    { key: 'city', label: 'City', kind: 'text', max: 100, required: false, crm: true },
    { key: 'province', label: 'Province', kind: 'choice', max: 2, required: false, choices: PROVINCES, crm: true },
  ],
};

export const isEditDemo = (config: WealFlowConfig, env: Record<string, string | undefined> = process.env): boolean =>
  config.demo === true || isDemoMode(env);

const fieldsFor = (kind: ClientKind, demo: boolean): readonly FieldSpec[] => EDIT_FIELDS[kind].filter((field) => demo || field.crm);

// ---- what the page gets ----

// hidden: what is stored looks like a SIN; it is never sent and can't be changed from the chat.
export type EditDetail = { key: DetailKey; label: string; kind: FieldKind; value: string; required: boolean; max: number; choices?: string[]; hidden: boolean; stamp?: Stamp };
// was: the value as stored, sent back with a fix so a change made since is caught. shown: as the client page shows it.
// amount (#1357): the line holds dollars by its field (check.ts isMoneyLine), whatever was read, so its fix takes a
// number; never decided from the value before (a misplaced comma read as text does not make the line take words).
export type EditValue = {
  factId: string;
  code: string;
  name: string;
  form: string;
  year: string;
  shown: string;
  was: string;
  amount: boolean;
  hidden: boolean;
  checked: boolean;
  stamp?: Stamp;
};
export type EditForm = {
  client: { id: string; kind: ClientKind; name: string };
  details: EditDetail[];
  values: EditValue[];
  // the values the opener's line, form and year point at
  match: string[];
  notes: string[];
  saving: 'demo' | 'not-connected';
};
export type EditScope = { kind: ClientKind; id: string };
export type ValueAsk = { line?: string; form?: string; year?: string };

// ---- reading ----

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const shorten = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

const PERSON_FIELDS = 'id,name,emails,phones,city,dateOfBirth';
const COMPANY_FIELDS = 'id,name,address,taxYearEnd';

const detailOf = (kind: ClientKind, record: RawRecord, key: DetailKey): string => {
  const path = DETAIL_PATHS[kind][key];
  if (path === undefined) return '';
  const value = detailAt(record, path);
  // the CRM keeps a phone's calling code on its own
  if (key === 'phone') {
    const code = detailAt(record, ['phones', 'primaryPhoneCallingCode']);
    return code !== '' && value !== '' ? `${code} ${value}` : value;
  }
  return value;
};

const recordOf = async (config: WealFlowConfig, scope: EditScope, demo: boolean, source: ClientSource): Promise<RawRecord | undefined> => {
  if (demo) return scope.kind === 'person' ? source.person(scope.id) : source.company(scope.id);
  if (!UUID.test(scope.id)) return undefined;
  const [record] = await readFiltered(config, scope.kind === 'person' ? 'people' : 'companies', scope.kind === 'person' ? PERSON_FIELDS : COMPANY_FIELDS, `id[eq]:"${scope.id.toLowerCase()}"`, 1);
  return record;
};

// The key values the client page shows, one per stored value, newest year first. A SIN or business number line is
// never listed; a value read for someone else (a spouse, a dependant) or a comparison year printed on a later form
// is left out, as on the client page.
const valuesOf = async (source: ClientSource, scope: EditScope, demo: boolean): Promise<EditValue[]> => {
  const families = KEY_FIGURES.filter((family) => family.subject === scope.kind);
  const [documents, facts] = await Promise.all([source.documents(scope.kind, scope.id), source.facts(scope.kind, scope.id, figureQuery(families))]);
  const documentYears = new Map<string, number>();
  const documentFamilies = new Map<string, string>();
  for (const document of documents) {
    const year = yearOf(document.year);
    if (year !== undefined) documentYears.set(textOf(document.id), year);
    documentFamilies.set(textOf(document.id), textOf(document.documentFamily));
  }
  const rows: Array<EditValue & { rank: number; figure: number; sortYear: number }> = [];
  for (const fact of facts) {
    const fieldName = textOf(fact.fieldName);
    const factId = textOf(fact.id).toLowerCase();
    if (!UUID.test(factId) || neverRead(fieldName) || OTHER_PEOPLE.has(textOf(fact.subject))) continue;
    if (textOf(fact.status) === 'REJECTED' || isSettledBlank(fact)) continue;
    const documentFamily = documentFamilies.get(textOf(fact.extractedDocumentId));
    for (const family of families) {
      if (documentFamily !== undefined && documentFamily !== family.family) continue;
      const figure = family.figures.findIndex((setting) => matchesFigure(setting, fieldName));
      if (figure === -1) continue;
      const year = taxYearOf(fact, documentYears);
      if (year === undefined) continue;
      const own = yearOf(fact.valueYear);
      if (own !== undefined && own !== year + (family.figures[figure].nextYear === true ? 1 : 0)) continue;
      const stored = storedValue(fact);
      const hidden = looksLikeSin(stored);
      const cents = hidden ? null : amountCents(stored);
      const moneyLine = !hidden && isMoneyLine(fieldName, family.family);
      const status = textOf(fact.status);
      const stamp = demo ? demoValueStamp(factId) : undefined;
      rows.push({
        factId,
        code: family.figures[figure].code,
        name: family.figures[figure].name,
        form: documentLabel(family.family, year),
        year: String(year),
        shown: hidden ? 'Hidden: looks like a SIN' : stored === '' ? 'Blank' : cents === null ? shorten(stored, FIX_MAX_TEXT) : money(cents),
        was: hidden ? '' : stored,
        amount: moneyLine,
        hidden,
        checked: status === 'APPROVED' || status === 'EDITED',
        ...(stamp === undefined ? {} : { stamp }),
        rank: familyRank(family.family),
        figure,
        sortYear: year,
      });
      break;
    }
  }
  rows.sort((left, right) => left.rank - right.rank || right.sortYear - left.sortYear || left.figure - right.figure);
  return rows.map(({ rank: _rank, figure: _figure, sortYear: _year, ...row }) => row);
};

const words = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== '');

// The values a line ("15000", "total income"), form (T1, NOA, T2) and year point at. #1381: the year and the line are
// read by the values read's own readers (client-values.ts): "FY2024", "two years ago", two years, a French line name,
// a typo, an old three-digit code. A year that is no year narrows nothing (the opener says so).
export const matchValues = (values: readonly EditValue[], ask: ValueAsk, kind: ClientKind = 'person', now = new Date()): string[] => {
  const line = (ask.line ?? '').trim();
  const form = (ask.form ?? '').trim().toUpperCase();
  const year = (ask.year ?? '').trim();
  if (line === '' && form === '' && year === '') return [];
  const yearRead = readYearWords(year, now);
  const years = 'years' in yearRead ? yearRead.years.map(String) : yearRead.notYear === 'digits' ? [year] : [];
  // #1381 review: two years asked pick no value; the advisor picks one year's value on the page
  if (years.length > 1) return [];
  const lineRead = line === '' ? undefined : readLineWords(kind, line, now);
  return values.filter((value) => {
    if (value.hidden) return false;
    if (years.length > 0 && !years.includes(value.year)) return false;
    if (form !== '' && !value.form.toUpperCase().startsWith(`${form} `)) return false;
    if (line === '') return true;
    if (lineRead?.read === 'line' && lineRead.codes.includes(value.code)) return true;
    if (/^\d+$/.test(line)) return value.code === line;
    const asked = words(line);
    const named = words(value.name);
    return asked.length > 0 && asked.every((word) => named.includes(word));
  }).map((value) => value.factId);
};

// #1366: a four-digit year asked that no value on file has (a typo, "2205"): says so and names the years that are.
// null when the year is on file, or none was asked, or nothing is on file. #1404 (F3): "That year", as the values read
// and Reject say it: the digits typed are never said back
export const missingYearNote = (values: readonly EditValue[], ask: ValueAsk, name: string): string | null => {
  const year = (ask.year ?? '').trim();
  const years = [...new Set(values.filter((value) => !value.hidden).map((value) => value.year))].sort().reverse();
  if (!/^\d{4}$/.test(year) || years.length === 0 || years.includes(year)) return null;
  return `That year is not a tax year on file for ${name}. Tax years on file: ${andList(years)}.`;
};

const latestStamp = (form: Pick<EditForm, 'details' | 'values'>): string | undefined => {
  const times = [...form.details, ...form.values].flatMap((item) => (item.stamp === undefined ? [] : [item.stamp.at])).sort();
  return times.at(-1);
};

export const loadEditForm = async (
  config: WealFlowConfig,
  scope: EditScope,
  ask: ValueAsk = {},
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
): Promise<EditForm | undefined> => {
  const demo = isEditDemo(config, env);
  const source = demo ? demoSource : crmClientSource(config);
  const record = await recordOf(config, scope, demo, source);
  if (record === undefined) return undefined;
  const id = textOf(record.id).toLowerCase();
  const details = fieldsFor(scope.kind, demo).map((field): EditDetail => {
    const value = detailOf(scope.kind, record, field.key);
    const hidden = looksLikeSin(value);
    const stamp = demo ? demoDetailStamp(id, field.key) : undefined;
    return {
      key: field.key,
      label: field.label,
      kind: field.kind,
      value: hidden ? '' : value,
      required: field.required,
      max: field.max,
      ...(field.choices === undefined ? {} : { choices: [...field.choices] }),
      hidden,
      ...(stamp === undefined ? {} : { stamp }),
    };
  });
  const values = await valuesOf(source, { kind: scope.kind, id }, demo);
  const match = matchValues(values, ask, scope.kind);
  const notes: string[] = [];
  const asked = [ask.line, ask.form, ask.year].some((item) => (item ?? '').trim() !== '');
  const name = clientName(scope.kind, record);
  const yearNote = missingYearNote(values, ask, name);
  if (yearNote !== null) notes.push(`${yearNote} Pick the value to fix from the list.`);
  else if (asked && match.length === 0) notes.push('No stored value matches the line asked for. Pick the value to fix from the list.');
  if (match.length > 1) notes.push(`${plural(match.length, 'value matches', 'values match')} the line asked for. Fix the one you mean.`);
  return { client: { id, kind: scope.kind, name }, details, values, match, notes, saving: demo ? 'demo' : 'not-connected' };
};

// When the form last changed from the chat, for the page's subline.
export const lastChanged = (form: EditForm): string | undefined => latestStamp(form);

// ---- what the model proposed ----

// yearSaid (#1366): "last year" or "this year" as the model passed it, read as the year in ask.year (#1381: "FY2024",
// "two years ago", "l'an dernier", or two years, kept as the years read: "2024 and 2025"). yearUnread: words that are
// no year, which narrow nothing.
export type Proposal = { details: Partial<Record<DetailKey, string>>; value?: string; ask: ValueAsk; left: string[]; yearSaid?: string; yearUnread?: string };

// #1366: "this year" and "last year" are counted from today's calendar year, and said back with the year they were read
// as. #1381: by the values read's own year reader (client-values.ts readYearWords), not a copy of it.
export const relativeYear = (text: string, now = new Date()): string | null => {
  const read = readYearWords(text, now);
  return 'years' in read && read.years.length > 0 && read.years.join(' and ') !== text.trim() ? read.years.join(' and ') : null;
};

const DETAIL_ARGS: readonly DetailKey[] = ['firstName', 'lastName', 'companyName', 'dateOfBirth', 'taxYearEnd', 'maritalStatus', 'email', 'phone', 'address', 'city', 'province'];
export const PROPOSAL_ARGS = DETAIL_ARGS;

// The changes the model passed, for the page to fill in. Nothing here is saved. A SIN-shaped one is left out (and
// said, without the value); one that isn't a field of this kind of client is left out too. #1345: a written date
// ("March 14 1979") is filled in as YYYY-MM-DD; a date that can't be read for sure, or a choice that isn't one of the
// field's choices, is left out (the page's date box and list could not show it) and the left-out words say what to type.
// #1357: so is a date before 1900, which the save would refuse.
export const proposalFrom = (args: Record<string, unknown>, kind: ClientKind, now = new Date()): Proposal => {
  const fields = new Map(EDIT_FIELDS[kind].map((field) => [field.key, field]));
  const details: Partial<Record<DetailKey, string>> = {};
  const left: string[] = [];
  for (const key of DETAIL_ARGS) {
    const raw = args[key];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const value = raw.trim().slice(0, MAX_RAW);
    const spec = EDIT_FIELDS.person.concat(EDIT_FIELDS.company).find((field) => field.key === key);
    const label = spec?.label ?? key;
    const field = fields.get(key);
    if (looksLikeSin(value)) left.push(sinReason(spec, value) === SIN_PHONE_REASON ? `${label} (it looked like a SIN; if it is a phone number, it needs 10 digits)` : `${label} (it looked like a SIN)`);
    else if (field === undefined) left.push(`${label} (not a ${kind} field)`);
    else if (field.kind === 'date' && writtenDate(value) === null) left.push(`${label} (type the date as YYYY-MM-DD)`);
    // #1357: a date before 1900 would be refused on save, so it is not filled in either; the words say why
    else if (field.kind === 'date' && Number((writtenDate(value) ?? '').slice(0, 4)) < EARLIEST_YEAR) left.push(`${label} (a date before ${EARLIEST_YEAR} can't be saved)`);
    else if (field.kind === 'choice' && choiceOf(field, value) === null) left.push(`${label} (not one of its choices; use ${orList(field.choices ?? [])})`);
    else details[key] = normalDetail(field, value);
  }
  const rawValue = typeof args.value === 'string' ? args.value.trim().slice(0, MAX_RAW) : '';
  const ask: ValueAsk = {};
  for (const key of ['line', 'form', 'year'] as const) {
    const raw = args[key];
    if (typeof raw === 'string' && raw.trim() !== '') ask[key] = raw.trim().slice(0, 60);
    else if (typeof raw === 'number' && Number.isInteger(raw)) ask[key] = String(raw);
  }
  let yearSaid: string | undefined;
  let yearUnread: string | undefined;
  const counted = ask.year === undefined ? null : relativeYear(ask.year, now);
  if (counted !== null && ask.year !== undefined) {
    yearSaid = ask.year;
    ask.year = counted;
  } else if (ask.year !== undefined && 'notYear' in readYearWords(ask.year, now) && !/^\d{4}$/.test(ask.year)) {
    yearUnread = ask.year;
  }
  let value: string | undefined;
  if (rawValue !== '') {
    if (looksLikeSin(rawValue)) left.push('the new value (it looked like a SIN)');
    else value = rawValue;
  }
  return { details, ...(value === undefined ? {} : { value }), ask, left, ...(yearSaid === undefined ? {} : { yearSaid }), ...(yearUnread === undefined ? {} : { yearUnread }) };
};

// ---- checking what was typed ----

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const NAME = /^[\p{L}\p{M}' .\-\u2010-\u2015]+$/u;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PHONE = /^\+?[\d\s().\-]+$/;
// "ext 12", "ext. 1234", "x12" at the end: up to six digits.
const PHONE_EXTENSION = /\s*(?:ext\.?|x)\s*\d{1,6}\s*$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// The earliest year a date may have: one before it is refused on save, so the opener leaves it out too (#1357).
const EARLIEST_YEAR = 1900;

const realDate = (value: string): { year: number; month: number; day: number } | null => {
  const match = DATE.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
};

const orList = (items: readonly string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`);
const andList = (items: readonly string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// #1345: a date as people write it, as YYYY-MM-DD, or null. Year first with any of - / . between ("1979/03/14",
// "1979-3-14"), or a month by its name before or after the day ("March 14 1979", "14 March 1979", "Mar. 14th, 1979").
// A date all in numbers with the year last (03/04/1979) is never guessed: March 4 or April 3 can't be told apart.
// The date must exist (no February 30).
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthOf = (word: string): number | null => {
  const name = word.toLowerCase();
  if (name === 'sept') return 9;
  const index = MONTH_NAMES.findIndex((month) => month === name || (name.length === 3 && month.startsWith(name)));
  return index === -1 ? null : index + 1;
};
const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const MONTH_FIRST = /^([a-z]+)\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{4})$/i;
const DAY_FIRST = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]+)\.?,?[\s-]+(\d{4})$/i;
const pad = (number: number): string => String(number).padStart(2, '0');
export const writtenDate = (value: string): string | null => {
  const text = value.trim().replace(/\s+/g, ' ');
  let parts: [number, number | null, number] | null = null;
  const yearFirst = YEAR_FIRST.exec(text);
  const monthFirst = MONTH_FIRST.exec(text);
  const dayFirst = DAY_FIRST.exec(text);
  if (yearFirst !== null) parts = [Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3])];
  else if (monthFirst !== null) parts = [Number(monthFirst[3]), monthOf(monthFirst[1]), Number(monthFirst[2])];
  else if (dayFirst !== null) parts = [Number(dayFirst[3]), monthOf(dayFirst[2]), Number(dayFirst[1])];
  if (parts === null || parts[1] === null) return null;
  const date = `${parts[0]}-${pad(parts[1])}-${pad(parts[2])}`;
  return realDate(date) === null ? null : date;
};

// #1345: a choice as typed, as the field's own choice ("married", "living common law" -> Living common-law), or null.
const folded = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[.]/g, '').replace(/[\s_-]+/g, ' ').trim();
// #1366: the words people use for a choice: "common law" is Living common-law, a province's full name is its two
// letters ("British Columbia" is BC, "Québec" is QC).
const CHOICE_WORDS: Readonly<Record<string, string>> = {
  'common law': 'Living common-law',
  'commonlaw': 'Living common-law',
  'common law partner': 'Living common-law',
  'common law spouse': 'Living common-law',
  // #1379: plain words and French for common-law
  'living together': 'Living common-law',
  'conjoint de fait': 'Living common-law',
  'conjointe de fait': 'Living common-law',
  'widow': 'Widowed',
  'widower': 'Widowed',
  'british columbia': 'BC',
  'alberta': 'AB',
  'saskatchewan': 'SK',
  'manitoba': 'MB',
  'ontario': 'ON',
  'quebec': 'QC',
  'new brunswick': 'NB',
  'nova scotia': 'NS',
  'prince edward island': 'PE',
  'pei': 'PE',
  'newfoundland': 'NL',
  'newfoundland and labrador': 'NL',
  'labrador': 'NL',
  'yukon': 'YT',
  'northwest territories': 'NT',
  'nunavut': 'NU',
  // #1381: the provinces' French names (the others are the same in both languages)
  'colombie britannique': 'BC',
  'nouveau brunswick': 'NB',
  'nouvelle ecosse': 'NS',
  'ile du prince edouard': 'PE',
  'terre neuve': 'NL',
  'terre neuve et labrador': 'NL',
  'territoires du nord ouest': 'NT',
};
const choiceOf = (field: FieldSpec, value: string): string | null => {
  const choices = field.choices ?? [];
  const own = choices.find((choice) => folded(choice) === folded(value));
  if (own !== undefined) return own;
  const word = CHOICE_WORDS[folded(value)];
  return word !== undefined && choices.includes(word) ? word : null;
};

// What is saved for a detail as typed: a written date as YYYY-MM-DD, a choice as the field's own choice; else as typed.
const normalDetail = (field: FieldSpec, value: string): string => {
  if (field.kind === 'date') return writtenDate(value) ?? value;
  if (field.kind === 'choice') return choiceOf(field, value) ?? value;
  return value;
};

// A phone's own digits: an extension ("ext 12", "ext. 1234", "x12") is kept in the value, and not counted.
const phoneDigits = (value: string): number => plainDigits(value.replace(PHONE_EXTENSION, '')).replace(/\D/g, '').length;
// #1345: a SIN-shaped phone of nine digits is likely one digit short: its refusal says what a phone needs. Any other
// field, or a phone of another length, gets the plain reason.
export const sinReason = (field: FieldSpec | undefined, value: string): string => (field?.kind === 'phone' && phoneDigits(value) === 9 ? SIN_PHONE_REASON : SIN_FIELD_REASON);

// Why a detail can't be saved as typed, or null. Format only: nothing is looked up. Each reason says what to type.
export const detailProblem = (field: FieldSpec, value: string, now = new Date()): string | null => {
  if (looksLikeSin(value)) return sinReason(field, value);
  if (CONTROL.test(value)) return 'Use one line, with no special characters.';
  if (value === '') return field.required ? `${field.label} can't be empty.` : null;
  if (field.kind === 'choice') return (field.choices ?? []).includes(value) ? null : `Pick one: ${orList(field.choices ?? [])}.`;
  // a date's own check comes first: "March 14 1979" is told how to write a date, not how long it may be
  if (field.kind !== 'date' && value.length > field.max) return `Use ${field.max} characters or fewer.`;
  switch (field.kind) {
    case 'name':
      return NAME.test(value) ? null : 'Use letters, spaces, apostrophes, hyphens and periods only.';
    case 'email':
      return EMAIL.test(value) ? null : 'Use an email like name@example.com.';
    case 'phone': {
      // an extension ("ext 12", "ext. 1234", "x12") is kept in the value, and not counted as the phone's digits
      const number = value.replace(PHONE_EXTENSION, '');
      const digits = phoneDigits(value);
      // a phone of exactly nine digits is a SIN's length: refused, however it is spaced, with what a phone needs
      if (digits === 9) return SIN_PHONE_REASON;
      return PHONE.test(number) && digits >= 7 && digits <= 15 ? null : 'Use 7 to 15 digits; spaces, dashes, brackets, a leading + and an extension (ext 12) are fine.';
    }
    case 'date': {
      if (!DATE.test(value)) return DATE_FORMAT_REASON;
      const date = realDate(value);
      if (date === null || date.year < EARLIEST_YEAR) return 'Use a real date, written YYYY-MM-DD.';
      if (field.key === 'dateOfBirth' && Date.UTC(date.year, date.month - 1, date.day) > now.getTime()) return 'A date of birth can\'t be in the future.';
      return null;
    }
    default:
      return null;
  }
};

// Why a value fix can't be saved as typed, or null. Its number rule is numberProblem's, which needs the value's line.
export const valueProblem = (value: string): string | null => {
  if (looksLikeSin(value)) return SIN_FIELD_REASON;
  if (CONTROL.test(value)) return 'Use one line, with no special characters.';
  if (value === '') return 'Type the right value, or press Cancel.';
  if (value.length > FIX_MAX_TEXT) return `Use ${FIX_MAX_TEXT} characters or fewer.`;
  return null;
};

// #1357: a value fix takes Check values' own number rule (check.ts refusalFor, which reads a number with amountCents),
// asked about the value as the form read it: one open line, a money line by its field (EditValue.amount, isMoneyLine).
// Its answer, without "Nothing was changed." (the page's own line says nothing was saved), or null.
export const numberProblem = (value: EditValue, typed: string): string | null => {
  const row: CheckRow = {
    id: value.factId,
    client: '',
    document: value.form,
    code: value.code,
    name: value.name,
    years: [{ factId: value.factId, year: null, value: value.shown, open: true, empty: false, amount: value.amount }],
    held: false,
    hidden: value.hidden,
    empty: false,
    money: value.amount,
  };
  const refused = refusalFor({ rows: [row], total: 1, notes: [], saving: 'demo' }, [{ factId: value.factId, action: 'edit', value: typed }]);
  return refused === null ? null : refused.replace(/ Nothing was changed\.$/, '');
};

// ---- saving ----

export type DetailChange = { key: DetailKey; was: string; value: string };
export type ValueChange = { factId: string; was: string; value: string };
export type EditChanges = { details: DetailChange[]; values: ValueChange[] };
// problems and changed name a detail by its key and a value as "value:<id>". Never a value typed.
export type EditProblem = { field: string; reason: string };
export type EditAnswer = { saved: boolean; message: string; count: number; problems: EditProblem[]; changed: string[] };

// The page sends its changes as one JSON text (tool arguments are text). Anything malformed is refused whole.
export const parseEditChanges = (raw: unknown, kind: ClientKind): EditChanges => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : '');
  } catch {
    throw new Error('Missing or invalid argument "changes"');
  }
  const record = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  if (record === null) throw new Error('"changes" lists details and values');
  const list = (name: string): Record<string, unknown>[] => {
    const items = record[name] ?? [];
    if (!Array.isArray(items)) throw new Error(`"${name}" must be a list`);
    return items.map((item: unknown) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`Each of "${name}" is an object`);
      return item as Record<string, unknown>;
    });
  };
  const text = (item: Record<string, unknown>, name: string): string => {
    const value = item[name];
    if (typeof value !== 'string' || value.length > MAX_RAW) throw new Error(`Each change needs "${name}" as text of at most ${MAX_RAW} characters`);
    return value;
  };
  const fields = new Set(EDIT_FIELDS[kind].map((field) => field.key));
  const seen = new Set<string>();
  const details = list('details').map((item): DetailChange => {
    const key = item.key;
    if (typeof key !== 'string' || !fields.has(key as DetailKey) || seen.has(key)) throw new Error(`Each detail is a ${kind} field, once`);
    seen.add(key);
    return { key: key as DetailKey, was: text(item, 'was').trim(), value: text(item, 'value').trim() };
  });
  const values = list('values').map((item): ValueChange => {
    const factId = typeof item.factId === 'string' ? item.factId.toLowerCase() : '';
    if (!UUID.test(factId) || seen.has(factId)) throw new Error('Each value needs its own value id');
    seen.add(factId);
    return { factId, was: text(item, 'was').trim(), value: text(item, 'value').trim() };
  });
  if (details.length + values.length === 0) throw new Error('"changes" lists nothing to save');
  if (details.length + values.length > MAX_CHANGES) throw new Error(`At most ${MAX_CHANGES} changes at once`);
  return { details, values };
};

// What the model sees from a save: Saved or Not saved, and a count. Never a value typed.
export const editSaveText = (answer: EditAnswer): string => {
  const changes = plural(answer.count, 'change', 'changes');
  return answer.saved ? `Saved ${changes}.` : `Not saved: ${changes}.`;
};

const refused = (message: string, count: number, problems: EditProblem[] = [], changed: string[] = []): EditAnswer => ({ saved: false, message, count, problems, changed });

// THE write. Saving from the chat needs the shared CRM action list (#1293): update a person's or company's fields and
// a stored value, each stamped "via chat" with who and when, only if unchanged since the page read it. Until that is
// on main the CRM path changes nothing, calls nothing and says so. Demo mode changes only the in-memory demo lists.
export const saveClientEdits = async (
  config: WealFlowConfig,
  scope: EditScope,
  asTyped: EditChanges,
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
  now = new Date(),
): Promise<EditAnswer> => {
  const count = asTyped.details.length + asTyped.values.length;
  const specs = new Map(EDIT_FIELDS[scope.kind].map((field) => [field.key, field]));
  // A SIN anywhere refuses the whole save, before anything else is looked at.
  const sins = [
    ...asTyped.details.filter((change) => looksLikeSin(change.value)).map((change) => ({ field: change.key as string, reason: sinReason(specs.get(change.key), change.value) })),
    ...asTyped.values.filter((change) => looksLikeSin(change.value)).map((change) => ({ field: `value:${change.factId}`, reason: SIN_FIELD_REASON })),
  ];
  if (sins.length > 0) return refused(SIN_EDIT_REFUSED, count, sins);
  // #1345: a written date is saved as YYYY-MM-DD, a choice as the field's own choice
  const changes: EditChanges = {
    ...asTyped,
    details: asTyped.details.map((change) => {
      const spec = specs.get(change.key);
      return spec === undefined ? change : { ...change, value: normalDetail(spec, change.value) };
    }),
  };
  const demo = isEditDemo(config, env);
  // Demo: read the client as it stands now (a value's line, for its number rule), then save only if nothing changed
  // since the page read it.
  const form = demo ? await loadEditForm(config, scope, {}, env, demoSource) : undefined;
  const values = new Map((form?.values ?? []).map((value) => [value.factId, value]));
  const problems: EditProblem[] = [];
  for (const change of changes.details) {
    const spec = specs.get(change.key);
    const problem = spec === undefined ? 'This field can\'t be changed here.' : detailProblem(spec, change.value, now);
    if (problem !== null) problems.push({ field: change.key, reason: problem });
  }
  for (const change of changes.values) {
    const value = values.get(change.factId);
    const problem = valueProblem(change.value) ?? (value === undefined || value.hidden ? null : numberProblem(value, change.value));
    if (problem !== null) problems.push({ field: `value:${change.factId}`, reason: problem });
  }
  if (problems.length > 0) return refused(EDIT_CHECK_FIELDS, count, problems);
  // #1357 known limit: with the CRM nothing is read on a save, so a value fix's number rule (it needs the value's
  // line) is not run on this path; nothing is saved here either. When saving is wired (#1293), this path must read
  // the values first and run numberProblem (check.ts refusalFor) before it writes anything, as the demo path does.
  if (!demo) return refused(EDIT_NOT_CONNECTED, count);
  if (form === undefined) return refused('That client is no longer here. Nothing was saved.', count);
  const details = new Map(form.details.map((detail) => [detail.key, detail]));
  const notEditable = [
    ...changes.details.filter((change) => details.get(change.key)?.hidden !== false).map((change) => change.key as string),
    ...changes.values.filter((change) => values.get(change.factId)?.hidden !== false).map((change) => `value:${change.factId}`),
  ];
  if (notEditable.length > 0) return refused(EDIT_NOT_EDITABLE, count, notEditable.map((field) => ({ field, reason: 'This can\'t be changed from the chat. Change it in WealFlow.' })));
  const changed = [
    ...changes.details.filter((change) => details.get(change.key)?.value !== change.was).map((change) => change.key as string),
    ...changes.values.filter((change) => values.get(change.factId)?.was !== change.was).map((change) => `value:${change.factId}`),
  ];
  if (changed.length > 0) {
    const fields = plural(changed.length, 'field was', 'fields were');
    return refused(`Not saved: ${fields} changed by someone else since you opened this page. Check the new ${changed.length === 1 ? 'value' : 'values'} and save again.`, count, [], changed);
  }
  const effective = changes.details.filter((change) => change.value !== change.was);
  const fixes = changes.values.filter((change) => editedText(change.value) !== change.was);
  if (effective.length + fixes.length === 0) return refused(EDIT_NOTHING, count);
  const at = now.toISOString();
  for (const change of effective) recordDemoDetail(form.client.id, change.key, change.value, { by: DEMO_ADVISOR, at, was: change.was });
  for (const change of fixes) {
    const before = values.get(change.factId);
    storeDemoFix(change.factId, change.value);
    recordDemoValueStamp(change.factId, { by: DEMO_ADVISOR, at, was: before?.shown ?? '' });
  }
  const saved = effective.length + fixes.length;
  return { saved: true, message: `Saved ${plural(saved, 'change', 'changes')} via chat. Demo: only the demo changed, nothing in WealFlow.`, count: saved, problems: [], changed: [] };
};

// What the model sees when the page opens: the client, what was filled in (field names, never values) and what was
// left out. Saving waits for the advisor.
export const editOpenText = (form: EditForm, proposal: Proposal): string => {
  const labels = form.details.filter((detail) => proposal.details[detail.key] !== undefined).map((detail) => detail.label.toLowerCase());
  const labelOf = (key: string): string => EDIT_FIELDS[form.client.kind].find((field) => field.key === key)?.label ?? key;
  const missing = Object.keys(proposal.details).filter((key) => !form.details.some((detail) => detail.key === key)).map(labelOf);
  const parts = [`Edit page open for ${form.client.name} (${form.client.kind}).`];
  const valueFilled = proposal.value !== undefined && form.match.length === 1;
  if (valueFilled) {
    const value = form.values.find((item) => item.factId === form.match[0]);
    if (value !== undefined) labels.push(`${value.code === '' ? '' : `line ${value.code} `}${value.name.toLowerCase()} (${value.form})`);
  }
  if (labels.length > 0) parts.push(`Filled in for the advisor to check: ${labels.join(', ')}.`);
  const left = [...proposal.left, ...missing.map((label) => `${label} (WealFlow has no such field yet)`)];
  if (left.length > 0) parts.push(`Left out: ${left.join(', ')}.`);
  // #1366: "last year" said back as the year it was read as; a year not on file named, with the years that are
  // #1381 review: only words are said back ("last year"); typed digits ("FY2024") never are
  if (proposal.yearSaid !== undefined && proposal.ask.year !== undefined && !/\p{N}/u.test(proposal.yearSaid)) parts.push(`"${proposal.yearSaid}" was read as ${proposal.ask.year}.`);
  // #1381: words that are no year are said, never blamed on the line; two years ask for one value each
  if (proposal.yearUnread !== undefined) parts.push('The year asked was not read as a tax year, so values of every year are shown.');
  const twoYears = (proposal.ask.year ?? '').includes(' and ');
  const yearNote = missingYearNote(form.values, proposal.ask, form.client.name);
  if (yearNote !== null) parts.push(`${yearNote}${proposal.value === undefined ? '' : ' The advisor picks the value on the page.'}`);
  else if (proposal.value !== undefined && form.match.length !== 1) {
    parts.push(twoYears ? 'More than one year was asked: one value is changed at a time, so the advisor picks the year\'s value on the page.'
      : form.match.length === 0 ? 'No stored value matched the line asked for; the advisor picks it on the page.'
        : 'Several stored values matched; the advisor picks the right one on the page.');
  }
  parts.push(form.saving === 'demo'
    ? 'Nothing is saved until the advisor presses Save changes on the page (demo: only the demo changes).'
    : 'Saving from the chat isn\'t connected yet, so the page shows the details read only; the advisor changes them in WealFlow.');
  return parts.join(' ');
};

// #1325: a chat app that shows no pages: the Edit page cannot open there, so nothing can be saved from the chat. Says
// what was asked (field names, never values) and where to change it instead.
export const editTextWithoutPage = (form: EditForm, proposal: Proposal): string => {
  const asked = form.details.filter((detail) => proposal.details[detail.key] !== undefined).map((detail) => detail.label.toLowerCase());
  // #1404 (F2): "a stored value" is never put after the name's "'s" ("Wei Chen's a stored value")
  const details = asked.length === 0 ? '' : `${form.client.name}'s ${asked.join(', ')}`;
  const what = proposal.value === undefined ? details || `${form.client.name}'s details`
    : details === '' ? `a stored value of ${form.client.name}'s` : `${details} and a stored value`;
  return `This chat app does not show WealFlow pages, so the Edit page cannot open here and nothing was changed. `
    + `The advisor changes ${what} in WealFlow, on the client's page.`;
};
