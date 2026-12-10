import type { WealFlowConfig } from '../config.ts';
import type { RawRecord } from '../crm.ts';
import { nextDemoClientId, recordDemoClient } from '../demo/created.ts';
import { DEMO_ADVISOR, withDetails, type DetailKey } from '../demo/edits.ts';
import { DEMO_CLIENT_SOURCE } from '../ui/demo/client.ts';
import { looksLikeSin } from './check.ts';
import { clientName, clientsNamed, clientSourceFor, howManyMatch, UUID, type ClientKind, type ClientMatch, type ClientSource } from './client.ts';
import { SHOWN_LIMIT } from '../finder.ts';
import { detailProblem, EDIT_FIELDS, isEditDemo, PHONE_DIGITS_HINT, SIN_PHONE_REASON, sinReason, type FieldKind } from './edit.ts';

// #1295 New client in the chat: make a person or a company. Nothing is made until the advisor presses Create client
// on the page. Before that, the one client finder (src/finder.ts) is run on the name: a client already in WealFlow with
// that name, part of it, or a name close to it is shown by name and place only, with Open, and the advisor must press
// Create anyway to go on. Nothing is ever merged or deleted: a second client of the same name is a second client.
//
// A SIN-shaped entry in any field refuses the whole save, with the same check Check values and Edit use.
//
// Saving: in demo mode only the in-memory demo lists change (demo/created.ts); the new client shows at once in
// find_client, the lists and the client page. With the CRM, creating waits for the shared CRM action list (#1293):
// saveNewClient answers "Creating a client from the chat isn't connected yet" and calls nothing.

export const NEW_CLIENT_NOT_CONNECTED = 'Creating a client from the chat isn\'t connected yet. Nothing was made. Create the client in WealFlow for now.';
export const NEW_CLIENT_SAVING_OFF_NOTE = 'Creating a client from the chat isn\'t connected yet. Create the client in WealFlow for now.';
export const NEW_CLIENT_SIN_REFUSED = 'That looks like a SIN, so it can\'t be saved from the chat. Nothing was made.';
export const NEW_CLIENT_CHECK_FIELDS = 'Not created: fix the fields marked below.';
export const NEW_CLIENT_SIN_PHONE_REFUSED = `That looks like a SIN, so it can't be saved from the chat. ${PHONE_DIGITS_HINT} Nothing was made.`;
export const NEW_CLIENT_SIMILAR = 'A client with a similar name is already in WealFlow. Open it to check, or press Create anyway to make a new client. Nothing is merged.';

const MAX_RAW = 1000;
const MAX_SEEN = 50;

// The fields a new client starts with, in Edit's order and with Edit's checks (pages-data/edit.ts EDIT_FIELDS).
const NEW_KEYS: Record<ClientKind, readonly DetailKey[]> = {
  person: ['firstName', 'lastName', 'dateOfBirth', 'email', 'phone', 'city'],
  company: ['companyName', 'taxYearEnd', 'city', 'province'],
};
type FieldSpec = (typeof EDIT_FIELDS)['person'][number];
export const NEW_FIELDS: Record<ClientKind, readonly FieldSpec[]> = {
  person: EDIT_FIELDS.person.filter((field) => NEW_KEYS.person.includes(field.key)),
  company: EDIT_FIELDS.company.filter((field) => NEW_KEYS.company.includes(field.key)),
};
if (NEW_FIELDS.person.length !== NEW_KEYS.person.length || NEW_FIELDS.company.length !== NEW_KEYS.company.length) throw new Error('every new-client field is an Edit field');

const PROPOSAL_KEYS: readonly DetailKey[] = ['firstName', 'lastName', 'companyName', 'dateOfBirth', 'taxYearEnd', 'email', 'phone', 'city', 'province'];
export const NEW_CLIENT_ARGS = PROPOSAL_KEYS;

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const labelOf = (key: string): string => [...EDIT_FIELDS.person, ...EDIT_FIELDS.company].find((field) => field.key === key)?.label ?? key;

// ---- what the page gets ----

export type NewField = { key: DetailKey; label: string; kind: FieldKind; required: boolean; max: number; choices?: string[] };
export type Similar = { similar: ClientMatch[]; note: string };
export type NewClientForm = { fields: Record<ClientKind, NewField[]>; saving: 'demo' | 'not-connected' } & Similar;

const pageField = (field: FieldSpec): NewField => ({
  key: field.key,
  label: field.label,
  kind: field.kind,
  required: field.required,
  max: field.max,
  ...(field.choices === undefined ? {} : { choices: [...field.choices] }),
});

// The name the finder is run on: a person's first and last name, a company's name.
export const nameOf = (kind: ClientKind, fields: Readonly<Partial<Record<DetailKey, string>>>): string => (kind === 'person'
  ? [fields.firstName, fields.lastName].map(textOf).filter((part) => part !== '').join(' ')
  : textOf(fields.companyName));

// The clients already in WealFlow whose name is the one typed, carries it, or is close to it ("Did you mean"). Names
// and places only, as the finder lists them; at most SHOWN_LIMIT, and a line saying more match when a read was cut.
// #1366: a hyphenated surname ("Wei Chen-Wong") is close to each name it joins with the same first name (Wei Chen,
// Wei Wong): the names with one part of each hyphenated word, the other words as typed.
const hyphenParts = (name: string): string[] => {
  const words = name.trim().split(/\s+/);
  return [...new Set(words.flatMap((word, index) => {
    const parts = word.split(/[-\u2010-\u2015]+/).filter((part) => part !== '');
    return parts.length < 2 ? [] : parts.map((part) => [...words.slice(0, index), part, ...words.slice(index + 1)].join(' '));
  }))].filter((part) => part.split(/\s+/).length >= 2);
};

export const similarClients = async (source: ClientSource, name: string): Promise<Similar> => {
  if (name.trim() === '' || looksLikeSin(name)) return { similar: [], note: '' };
  const named = await clientsNamed(source, name);
  if (named.matches.length > 0) return { similar: named.matches, note: howManyMatch({ matches: named.matches, more: named.more }) };
  const joined = (await Promise.all(hyphenParts(name).map((part) => clientsNamed(source, part)))).flatMap((part) => part.matches);
  const similar = [...joined, ...named.suggestions].filter((match, index, all) => all.findIndex((other) => other.id === match.id) === index).slice(0, SHOWN_LIMIT);
  return { similar, note: similar.length === 0 ? '' : `No client has that name, but ${similar.length === 1 ? 'one with a close name is' : `${similar.length} with close names are`} in WealFlow.` };
};

const sourceOf = (config: WealFlowConfig, env: Record<string, string | undefined>, demoSource: ClientSource): ClientSource =>
  (isEditDemo(config, env) ? demoSource : clientSourceFor(config, env));

export const loadNewClientForm = async (
  config: WealFlowConfig,
  kind: ClientKind,
  name: string,
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
): Promise<NewClientForm> => {
  const found = await similarClients(sourceOf(config, env, demoSource), kind === 'person' || kind === 'company' ? name : '');
  return {
    fields: { person: NEW_FIELDS.person.map(pageField), company: NEW_FIELDS.company.map(pageField) },
    saving: isEditDemo(config, env) ? 'demo' : 'not-connected',
    ...found,
  };
};

// ---- what the model proposed ----

export type NewProposal = { kind: ClientKind; details: Partial<Record<DetailKey, string>>; left: string[] };

// The fields the model passed, for the page to fill in. Nothing here is saved. A SIN-shaped one is left out (and said,
// without the value); one that isn't a field of this kind of client is left out too. The kind is the one asked for,
// else a company when only a company name was given, else a person.
export const newProposalFrom = (args: Record<string, unknown>): NewProposal => {
  const asked = args.clientKind;
  const given = (key: string): boolean => typeof args[key] === 'string' && (args[key] as string).trim() !== '';
  const kind: ClientKind = asked === 'person' || asked === 'company'
    ? asked
    : given('companyName') && !given('firstName') && !given('lastName') ? 'company' : 'person';
  const fields = new Set(NEW_KEYS[kind]);
  const details: Partial<Record<DetailKey, string>> = {};
  const left: string[] = [];
  for (const key of PROPOSAL_KEYS) {
    const raw = args[key];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const value = raw.trim().slice(0, MAX_RAW);
    // #1366: a phone one digit short says what a phone needs, as on the Edit page
    if (looksLikeSin(value)) left.push(sinReason(fields.has(key) ? NEW_FIELDS[kind].find((field) => field.key === key) : undefined, value) === SIN_PHONE_REASON ? `${labelOf(key)} (it looked like a SIN; if it is a phone number, it needs 10 digits)` : `${labelOf(key)} (it looked like a SIN)`);
    else if (!fields.has(key)) left.push(`${labelOf(key)} (not a ${kind} field)`);
    else details[key] = value;
  }
  return { kind, details, left };
};

// What the model sees when the page opens: the kind, which fields were filled in (names, never values), what was left
// out, and the clients of a similar name by name. Nothing is made until the advisor presses Create client.
export const newClientOpenText = (proposal: NewProposal, found: Similar, saving: NewClientForm['saving']): string => {
  const parts = [`New client page open (${proposal.kind}).`];
  const filled = NEW_KEYS[proposal.kind].filter((key) => proposal.details[key] !== undefined).map((key) => labelOf(key).toLowerCase());
  if (filled.length > 0) parts.push(`Filled in for the advisor to check: ${filled.join(', ')}.`);
  if (proposal.left.length > 0) parts.push(`Left out: ${proposal.left.join(', ')}.`);
  if (found.similar.length > 0) {
    parts.push(`Already in WealFlow with a similar name: ${found.similar.map((match) => `${match.name} (${match.note})`).join(', ')}.`);
    parts.push('The page shows them with Open; nothing is merged.');
  }
  parts.push(saving === 'demo'
    ? 'Nothing is made until the advisor presses Create client on the page (demo: only the demo changes).'
    : 'Creating a client from the chat isn\'t connected yet, so the page can\'t make one; the advisor creates it in WealFlow.');
  return parts.join(' ');
};

// ---- saving ----

export type NewClientRequest = { fields: Partial<Record<DetailKey, string>>; seen: string[] };
// problems name a field by its key, never a value typed.
export type NewClientProblem = { field: string; reason: string };
export type NewClientAnswer = {
  created: boolean;
  message: string;
  problems: NewClientProblem[];
  similar: ClientMatch[];
  note: string;
  client?: { id: string; kind: ClientKind; name: string };
};

// The page sends what it holds as one JSON text (tool arguments are text). Anything malformed is refused whole.
export const parseNewClient = (raw: unknown, kind: ClientKind): NewClientRequest => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : '');
  } catch {
    throw new Error('Missing or invalid argument "client"');
  }
  const record = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  if (record === null || typeof record.fields !== 'object' || record.fields === null || Array.isArray(record.fields)) throw new Error('"client" holds fields and seen');
  const allowed = new Set<string>(NEW_KEYS[kind]);
  const fields: Partial<Record<DetailKey, string>> = {};
  for (const [key, value] of Object.entries(record.fields as Record<string, unknown>)) {
    if (!allowed.has(key)) throw new Error(`Each field is a ${kind} field`);
    if (typeof value !== 'string' || value.length > MAX_RAW) throw new Error(`Each field is text of at most ${MAX_RAW} characters`);
    fields[key as DetailKey] = value.trim();
  }
  const seen = record.seen ?? [];
  if (!Array.isArray(seen) || seen.length > MAX_SEEN || seen.some((id) => typeof id !== 'string' || !UUID.test(id))) throw new Error(`"seen" lists at most ${MAX_SEEN} client ids`);
  return { fields, seen: seen.map((id) => String(id).toLowerCase()) };
};

// What the model sees from a save: made or not, and why in words. Never a value typed.
export const newClientSaveText = (kind: ClientKind, answer: NewClientAnswer): string => {
  if (answer.created) return `Created a new ${kind} client.`;
  if (answer.similar.length > 0) return `Not created yet: ${plural(answer.similar.length, 'client', 'clients')} with a similar name ${answer.similar.length === 1 ? 'is' : 'are'} in WealFlow; the advisor decides on the page.`;
  // #1366: a message that already says "Not created" is said once
  return /^Not created\b/.test(answer.message) ? answer.message : `Not created: ${answer.message}`;
};

const refused = (message: string, problems: NewClientProblem[] = [], found: Similar = { similar: [], note: '' }): NewClientAnswer => ({
  created: false,
  message,
  problems,
  similar: found.similar,
  note: found.note,
});

// THE write. Creating from the chat needs the shared CRM action list (#1293): create a person or a company, stamped
// "via chat" with who and when. Until that is on main the CRM path makes nothing, calls nothing and says so. Demo mode
// changes only the in-memory demo lists.
export const saveNewClient = async (
  config: WealFlowConfig,
  kind: ClientKind,
  request: NewClientRequest,
  env: Record<string, string | undefined> = process.env,
  demoSource: ClientSource = DEMO_CLIENT_SOURCE,
  now = new Date(),
): Promise<NewClientAnswer> => {
  const specs = NEW_FIELDS[kind];
  // A SIN anywhere refuses the whole save, before anything else is looked at.
  const sins = specs.filter((field) => looksLikeSin(request.fields[field.key] ?? ''));
  if (sins.length > 0) {
    // #1366: a phone one digit short is a SIN's length: the refusal says what a phone needs, as Edit's does
    const reasons = sins.map((field) => ({ field: field.key, reason: sinReason(field, request.fields[field.key] ?? '') }));
    const phone = reasons.some((problem) => problem.reason === SIN_PHONE_REASON);
    return refused(phone ? NEW_CLIENT_SIN_PHONE_REFUSED : NEW_CLIENT_SIN_REFUSED, reasons);
  }
  const problems: NewClientProblem[] = [];
  for (const field of specs) {
    const problem = detailProblem(field, request.fields[field.key] ?? '', now);
    if (problem !== null) problems.push({ field: field.key, reason: problem });
  }
  if (problems.length > 0) return refused(NEW_CLIENT_CHECK_FIELDS, problems);
  if (!isEditDemo(config, env)) return refused(NEW_CLIENT_NOT_CONNECTED);
  // Demo: the finder again, now, on the name as typed; every client it shows must have been seen on the page.
  const found = await similarClients(demoSource, nameOf(kind, request.fields));
  const seen = new Set(request.seen);
  if (found.similar.some((match) => !seen.has(match.id))) return refused(NEW_CLIENT_SIMILAR, [], found);
  const values: Partial<Record<DetailKey, string>> = {};
  for (const field of specs) {
    const value = request.fields[field.key] ?? '';
    if (value !== '') values[field.key] = value;
  }
  const record: RawRecord = withDetails(kind, { id: nextDemoClientId() }, values);
  recordDemoClient({ kind, record, made: { by: DEMO_ADVISOR, at: now.toISOString() } });
  const name = clientName(kind, record);
  return {
    created: true,
    message: `Created ${name} via chat. Demo: only the demo changed, nothing in WealFlow.`,
    problems: [],
    similar: [],
    note: '',
    client: { id: String(record.id), kind, name },
  };
};
