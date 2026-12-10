import { maskDeep } from './mask.ts';
import { answerClientValues, AskError, valueSourceFor } from './client-values.ts';
import { featuresFor, GUIDELINES } from './features.ts';
import { clientDocuments, CLIENTS_KINDS, DOCUMENT_SHOWS, documentsInWords, firmDocuments, ListError, listClients, listSourceFor, type ClientsKind, type DocumentShow } from './lists.ts';
import { onboardingAnswer, onboardingReset, onboardingStart, onboardingStatus } from './onboarding.ts';
import type { CrmClient } from './crm.ts';
import { clientName, clientSourceFor, findOneClient, howManyMatch, ignoredNote, MORE_MATCH, pickMessage, SIN_NOT_SEARCHED, typedSinOrBn, unsureWhy, UUID, withIgnored } from './pages-data/client.ts';
import { rejectFromChat } from './pages-data/check.ts';
import { addNoteFromChat, notesInChat } from './pages-data/notes.ts';
import { secretFor } from './page-key.ts';
import type { ProviderCheck } from './provider.ts';
import { linkText } from './pages-data/family-link.ts';
import { linkFor } from './ui/pages/family.ts';
import type { WealFlowConfig } from './config.ts';

export class ToolError extends Error {}

export type ServerContext = {
  config: WealFlowConfig;
  stateDir: string;
  crm: CrmClient;
  checkProvider: () => Promise<ProviderCheck>;
  isStateDirWritable: () => boolean;
  // #1380: where the chat app shows pages, the chat tools a page's button stands in for (not offered there)
  toolsOnPages?: readonly string[];
};

export type ToolInputProperty = { type: 'string'; description: string; enum?: readonly string[] };

export type ToolInputSchema = {
  type: 'object';
  properties: Record<string, ToolInputProperty>;
  required?: readonly string[];
};

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
};

export type ToolHandler = (args: Record<string, unknown>, context: ServerContext) => unknown | Promise<unknown>;

export type ToolResult = {
  content: Array<{ type: string; text: string }>;
};

const isUrlReachable = async (url: string): Promise<boolean> => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
};

const requireStringArg = (args: Record<string, unknown>, name: string): string => {
  const value = args[name];
  if (typeof value !== 'string') throw new ToolError(`Missing or invalid argument "${name}"`);
  return value;
};

// A year may come as a number; anything else that is not text is refused.
const optionalTextArg = (args: Record<string, unknown>, name: string): string | undefined => {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value !== 'string') throw new ToolError(`Invalid argument "${name}"`);
  return value;
};

// #1325: demo mode says so in so many words, and reports no CRM, key or reader it does not use.
export const LINK_TOOL = 'link_family_member';

export const DEMO_NOT_USED = 'not used in demo mode';

const doctorResult = async (context: ServerContext): Promise<Record<string, unknown>> => {
  if (context.config.demo) {
    return {
      mode: 'demo mode: the made-up Chen family; nothing is read from or saved to WealFlow',
      crm: DEMO_NOT_USED,
      apiKey: DEMO_NOT_USED,
      provider: DEMO_NOT_USED,
      stateDirWritable: context.isStateDirWritable(),
    };
  }
  const provider = await context.checkProvider();
  return {
    mode: 'connected to WealFlow',
    crmUrl: context.config.apiUrl,
    crmReachable: await isUrlReachable(context.config.apiUrl),
    apiKey: context.config.apiKey !== undefined ? 'set' : 'missing',
    provider: provider.provider,
    providerReachable: provider.reachable,
    stateDirWritable: context.isStateDirWritable(),
  };
};

const onboardingStartHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return onboardingStart(context.stateDir);
};

const onboardingResetHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return onboardingReset(context.stateDir);
};

const onboardingStatusHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return onboardingStatus(context.stateDir);
};

const onboardingAnswerHandler = (args: Record<string, unknown>, context: ServerContext) => {
  const step = requireStringArg(args, 'step');
  const answer = requireStringArg(args, 'answer');
  const result = onboardingAnswer(context.stateDir, step, answer);
  if (!result.ok) throw new ToolError(result.error);
  return result.view;
};

const doctorHandler = async (_args: Record<string, unknown>, context: ServerContext) => {
  return doctorResult(context);
};

const listFeaturesHandler = (_args: Record<string, unknown>, context: ServerContext) => {
  return { features: featuresFor(context.toolsOnPages) };
};

const guidelinesHandler = (_args: Record<string, unknown>, _context: ServerContext) => {
  return { guidelines: GUIDELINES };
};

// #1323: the one client finder (src/finder.ts), on people and companies, or a client id (#1344). Several match: the
// advisor picks. An initial or a Jr/Sr left out (#1344): even one match is asked about. ignored: what was left out
// of the name as typed, said back.
const findClientHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const query = requireStringArg(args, 'query');
  // #1366: a SIN or BN typed as the client is never searched for
  if (typedSinOrBn(query)) return { clients: [], suggestions: [], message: SIN_NOT_SEARCHED };
  const found = await context.crm.findClients(query);
  const ignored = found.ignored === undefined || found.ignored.length === 0 ? {} : { ignored: found.ignored };
  if (found.clients.length === 0) {
    const message = UUID.test(query.trim())
      ? 'No client has that id.'
      : found.suggestions.length === 0
        ? 'No client matches that name.'
        : `No client matches that name. Did you mean ${found.suggestions.join(' or ')}? Ask the advisor which one they mean.`;
    return { clients: [], suggestions: found.suggestions, message: withIgnored(message, found.ignored), ...ignored };
  }
  // #1348 review: why it is not sure is said once, with the one ask
  const why = unsureWhy(found);
  const names = found.clients.map((client) => client.displayName);
  const message = found.more
    ? (why === '' ? MORE_MATCH : `${MORE_MATCH} ${why}`)
    : found.unsure === true
      ? `Did you mean ${names.length === 1 ? names[0] : `one of these: ${names.join(', ')}`}? ${why === '' ? 'The name given was not enough to be sure.' : why} Ask the advisor which client they mean. Never pick one yourself.`
      : undefined;
  const note = ignoredNote(found.ignored);
  const said = message ?? (note === '' ? undefined : note);
  const clients = found.clients.map((client) => ({ ...client, documentsInWords: documentsInWords(client.documentsByStatus) }));
  return { clients, ...(found.more ? { more: true } : {}), ...(found.unsure === true ? { sure: false } : {}), ...(said === undefined ? {} : { message: said }), ...ignored };
};

// By client id (as before), or by a name or company name through the one client finder.
const countsInWords = async (clientId: string, context: ServerContext) => {
  const counts = await context.crm.documentCounts(clientId);
  return { ...counts, inWords: documentsInWords(counts.byStatus) };
};

const documentStatusHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const client = optionalTextArg(args, 'client');
  if (client === undefined || client.trim() === '') return countsInWords(requireStringArg(args, 'clientId'), context);
  if (UUID.test(client.trim())) return countsInWords(client, context);
  const found = await findOneClient(clientSourceFor(context.config), client);
  if (found.found === 'none') return { found: 'none', message: found.message, suggestions: found.suggestions.map((match) => match.name) };
  if (found.found === 'pick') {
    return {
      found: 'pick',
      message: found.partial ? pickMessage(found) : withIgnored(howManyMatch(found, { ask: 'Ask the advisor which one they mean.' }), found.ignored),
      matches: found.matches.map(({ id, kind, name, note }) => ({ id, kind, name, note })),
    };
  }
  const note = ignoredNote(found.ignored);
  return { name: clientName(found.kind, found.record), ...(note === '' ? {} : { note }), ...(await countsInWords(String(found.record.id), context)) };
};

const whatNeedsMeHandler = async (_args: Record<string, unknown>, context: ServerContext) => {
  return context.crm.overview();
};

const clientValuesHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const client = requireStringArg(args, 'client');
  const year = optionalTextArg(args, 'year');
  const line = optionalTextArg(args, 'line');
  try {
    return await answerClientValues(valueSourceFor(context.config), { client, year, line });
  } catch (error) {
    if (error instanceof AskError) throw new ToolError(error.message);
    throw error;
  }
};

// #1369: reject one unsure value, always in two calls: the first names it and changes nothing, the second carries the
// signed confirm code the first gave. The model is told to ask the advisor in between. Offered only where the chat app
// shows no pages (serve.ts); there, the Check values page's own Confirm reject button rejects.
const rejectValueHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const optional = Object.fromEntries((['year', 'form', 'confirm'] as const)
    .map((name) => [name, optionalTextArg(args, name)] as const).filter(([, value]) => value !== undefined));
  const ask = { client: requireStringArg(args, 'client'), line: requireStringArg(args, 'line'), ...optional };
  return rejectFromChat(context.config, ask, secretFor(context.stateDir ?? context.config.stateDir));
};

// #1371: a client's notes, newest first; and adding one, in two calls like reject_value (offered only where the chat
// app shows no pages; there, the client page's own Save note saves).
const clientNotesHandler = (args: Record<string, unknown>, context: ServerContext) => notesInChat(context.config, requireStringArg(args, 'client'));

const addClientNoteHandler = (args: Record<string, unknown>, context: ServerContext) => {
  const confirm = optionalTextArg(args, 'confirm');
  const ask = { client: requireStringArg(args, 'client'), note: requireStringArg(args, 'note'), ...(confirm === undefined ? {} : { confirm }) };
  return addNoteFromChat(context.config, ask, secretFor(context.stateDir ?? context.config.stateDir));
};

// A list's own refusals (a page word from another list, a day that is not a day) go back as plain tool errors.
const listAnswer = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ListError) throw new ToolError(error.message);
    throw error;
  }
};

const oneOf = <T extends string>(args: Record<string, unknown>, name: string, allowed: readonly T[]): T | undefined => {
  const value = optionalTextArg(args, name);
  if (value === undefined || value === '') return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new ToolError(`"${name}" must be one of: ${allowed.join(', ')}`);
  return value as T;
};

const clientDocumentsHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const client = requireStringArg(args, 'client');
  return listAnswer(() => clientDocuments(listSourceFor(context.config), client));
};

const listDocumentsHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const show = oneOf<DocumentShow>(args, 'show', DOCUMENT_SHOWS) ?? 'read';
  const since = optionalTextArg(args, 'since');
  const page = optionalTextArg(args, 'page');
  return listAnswer(() => firmDocuments(listSourceFor(context.config), { show, since, page }));
};

const listClientsHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const kind = oneOf<ClientsKind>(args, 'kind', CLIENTS_KINDS);
  const page = optionalTextArg(args, 'page');
  return listAnswer(() => listClients(listSourceFor(context.config), { kind, page }));
};

// #1325: the exact place, in plain words, and never a ticket number.
export const UPLOAD_PLACE = 'Documents are uploaded in WealFlow, not in the chat: open WealFlow in the browser, choose Upload at the top of '
  + 'the left menu, then drop the PDFs on the box or click it to pick them. WealFlow reads each one and puts it on its client. '
  + 'A file attached in the chat is not sent to WealFlow.';

const uploadHelpHandler = (_args: Record<string, unknown>, _context: ServerContext) => {
  return { message: UPLOAD_PLACE };
};

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'onboarding_start',
    description: 'Start onboarding, or carry on where it stopped: answers already given are kept. Returns the question to answer now.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onboarding_reset',
    description: 'Clear every onboarding answer and start again from the first question. Only when the advisor asks to start over.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onboarding_status',
    description: 'Where the user is and what is left in the onboarding.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onboarding_answer',
    description: 'Store an onboarding answer and return the next question.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string', description: 'The step id to answer.' },
        answer: { type: 'string', description: 'The answer for the step.' },
      },
      required: ['step', 'answer'],
    },
  },
  {
    name: 'doctor',
    description: 'Check the setup. In demo mode it says so and checks only the state folder; when connected it also checks the WealFlow address, the access key and the model provider.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_features',
    description: 'List what WealFlow does in the chat: the tools and the pages, each with its status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'guidelines',
    description: 'Read the rules that the server follows.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'find_client',
    description: 'Find clients, people and companies, by name or by client id. Takes the name as said: titles (Ms, Dr), accents, Ltd/Limited/Inc, '
      + 'hyphens, "Last, First", "Wei\'s" and a note in brackets are all fine; a place, year or Jr at the end is left out when nothing matches with it. '
      + 'Several clients match, or sure is false (an initial): ask the advisor which one. None: suggestions are close names to ask about.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Name (or part of a name) of a person or a company.' } },
      required: ['query'],
    },
  },
  {
    name: 'document_status',
    description: 'Count documents by status for one client, a person or a company. Give the client id, or the client\'s name. '
      + 'Several clients match the name: ask the advisor which one.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'The client id, as find_client returns it.' },
        client: { type: 'string', description: 'The client\'s name or company name, or the client id.' },
      },
    },
  },
  {
    name: 'what_needs_me',
    description: 'How many documents were read (documentsReadyForCheck: read, so their lines can be checked) and how many lines are left to check (factsWaiting, as Check answers counts them), plus a news line in the words Today uses.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'client_values',
    description: 'Answer "what is X for client Y in year Z": one client\'s stored values from their documents (T1, NOA, T2 and others), '
      + 'each with its line code, the return\'s line name, tax year, document and status. checked: an advisor checked it. '
      + 'unsure: read from the form, not checked yet. held: a person must look at it first (the reason says why). '
      + 'Say so whenever you give an unsure or held value; never present it as checked. Several clients match: ask the advisor which one. '
      + 'A form still being read or that could not be read is named in unread: say so, and never say its values are not on file. '
      + 'A note that starts "I did not understand" means the words were not understood, not that the value is missing: '
      + 'tell the advisor so, and never say it is not on file. '
      + 'Always tell the advisor which tax year the notes say was used. A SIN is never given; a business number is never given.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: 'The client\'s name, part of it, or the client id from find_client.' },
        year: { type: 'string', description: 'Optional tax year, such as 2025, or "this year" or "last year" (counted from today; the answer says which year it used).' },
        line: { type: 'string', description: 'Optional line code (15000, or the old 150) or the advisor\'s words (net income, tax paid, refund or balance owing, T4, RRSP limit, revenu net, plafond REER). Leave out, or say everything, for all of the client\'s values.' },
      },
      required: ['client'],
    },
  },
  {
    name: 'client_documents',
    description: 'Which documents one client has (a person or a company): each with its form (T1, NOA, T2, tax slip...), tax year, '
      + 'status (read, being read, could not be read, turned down) and the day it was read. No values. '
      + 'Several clients match: ask the advisor which one, then call again with that client\'s id. '
      + 'Why a document could not be read: list_documents with show=failed.',
    inputSchema: {
      type: 'object',
      properties: { client: { type: 'string', description: 'The client\'s name, part of it, or a client id.' } },
      required: ['client'],
    },
  },
  {
    name: 'list_documents',
    description: 'The firm\'s documents across every client, newest first, 25 a page with the total. '
      + 'show=read: the documents WealFlow read (Today\'s "Show me the documents WealFlow read"). '
      + 'show=being_read: still being read. show=failed: could not be read, each with why. '
      + 'show=new: uploaded or read since yesterday (or since a day you give). '
      + 'Each row: form, tax year, status, read day, upload day, whose it is (client null: on no client yet). No values. '
      + 'When next is not null, pass it as page for the next 25.',
    inputSchema: {
      type: 'object',
      properties: {
        show: { type: 'string', description: 'Which documents: read (the default), being_read, failed or new.', enum: DOCUMENT_SHOWS },
        since: { type: 'string', description: 'Only with show=new: the first day to count, such as 2026-12-07. Leave out for since yesterday.' },
        page: { type: 'string', description: 'The next value from the last answer, for the next page. Leave out for the first page.' },
      },
    },
  },
  {
    name: 'list_clients',
    description: 'Every client in WealFlow, people and companies, 50 a page: each with id, kind, name and place, and the total. '
      + 'People come first, then companies. When next is not null, pass it as page for the next 50.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'all (the default), people or companies.', enum: CLIENTS_KINDS },
        page: { type: 'string', description: 'The next value from the last answer, for the next page. Leave out for the first page.' },
      },
    },
  },
  {
    name: LINK_TOOL,
    description: 'Link two clients already in WealFlow as family: the person is the client\'s spouse or common-law partner, child, '
      + 'parent or other dependant ("link Amy as Wei\'s daughter": client Wei, person Amy, relation daughter). The first call saves '
      + 'nothing: it names both clients and the relation, and gives a confirm. Then ask the advisor that question in the chat '
      + 'and wait for their answer. Only if the advisor says yes, call again with the same client, person and relation and that '
      + 'confirm; never make the second call without their yes. '
      + 'Several clients match or none does: ask the advisor; it never makes a client (New client does) and never merges two.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: 'The client the person is linked to: a name or a client id.' },
        person: { type: 'string', description: 'The client to link: a name or a client id.' },
        relation: { type: 'string', description: 'What the person is to the client: spouse (wife, husband, common-law partner), child (son, daughter), parent (mother, father) or dependant.' },
        confirm: { type: 'string', description: 'Only after the advisor said yes: the confirm the first call gave.' },
      },
      required: ['client', 'person', 'relation'],
    },
  },
  {
    name: 'reject_value',
    description: 'Reject one unsure value from the lines to check, so it is not used anywhere. Always two calls. The first, without confirm, '
      + 'says exactly which value it would reject (client, form, line, year, value) and changes nothing: tell the advisor what it named, ask '
      + 'them to confirm, and wait for their yes. Only after the advisor says yes, call again with the same client, line, year and form and '
      + 'confirm set to the confirm code the first answer gave (it works for 5 minutes). Never confirm on your own. When a line waits on two '
      + 'forms or years, the answer names each with its form: ask the advisor which. A SIN or business number line is never rejected here.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: 'The client\'s name, part of it, or the client id.' },
        line: { type: 'string', description: 'The line code, such as 15000, or the line\'s name as the list says it.' },
        year: { type: 'string', description: 'Optional tax year, such as 2025, when the line has values for two years.' },
        form: { type: 'string', description: 'Optional form, such as T1 or NOA, when the line waits on two forms.' },
        confirm: { type: 'string', description: 'Leave out the first time. After the advisor confirms, the confirm code from the first answer.' },
      },
      required: ['client', 'line'],
    },
  },
  {
    name: 'client_notes',
    description: 'The notes kept on one client in WealFlow, newest first: the day each was made, whether it was added from the chat, '
      + 'and its text. Use it for "what notes do we have on <client>".',
    inputSchema: {
      type: 'object',
      properties: { client: { type: 'string', description: 'The client\'s name, part of it, or the client id.' } },
      required: ['client'],
    },
  },
  {
    name: 'add_client_note',
    description: 'Add a short text note to one client. Always two calls. The first, without confirm, says the client and the note and '
      + 'saves nothing: tell the advisor both, ask them to confirm, and wait for their yes. Only after the advisor says yes, call again '
      + 'with the same client and note and confirm set to the confirm code the first answer gave (it works for 5 minutes). Never '
      + 'confirm on your own. A note never holds a SIN, and holds at most 1,000 characters.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: 'The client\'s name, part of it, or the client id.' },
        note: { type: 'string', description: 'The note, as the advisor typed it.' },
        confirm: { type: 'string', description: 'Leave out the first time. After the advisor confirms, the confirm code from the first answer.' },
      },
      required: ['client', 'note'],
    },
  },
  {
    name: 'upload_help',
    description: 'Where and how to upload documents to WealFlow. Use it when the advisor attaches a tax PDF in the chat.',
    inputSchema: { type: 'object', properties: {} },
  },
];

// #1370: Link a person from the chat, with a confirm (pages-data/family-link.ts); the Family page's Link form asks the same.
const linkHandler = async (args: Record<string, unknown>, context: ServerContext) => {
  const answer = await linkFor(context, { client: requireStringArg(args, 'client'), relative: requireStringArg(args, 'person'), relation: args.relation, confirm: args.confirm });
  const choices = (answer.choices ?? []).map((choice) => `${choice.name} (${choice.note})`);
  return {
    linked: answer.state === 'linked',
    message: linkText(answer, LINK_TOOL),
    ...(answer.state === 'confirm' ? { confirm: answer.confirm } : {}),
    ...(choices.length > 0 ? { choices } : {}),
  };
};

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  onboarding_start: onboardingStartHandler,
  onboarding_reset: onboardingResetHandler,
  onboarding_status: onboardingStatusHandler,
  onboarding_answer: onboardingAnswerHandler,
  doctor: doctorHandler,
  list_features: listFeaturesHandler,
  guidelines: guidelinesHandler,
  find_client: findClientHandler,
  document_status: documentStatusHandler,
  what_needs_me: whatNeedsMeHandler,
  client_values: clientValuesHandler,
  client_documents: clientDocumentsHandler,
  list_documents: listDocumentsHandler,
  list_clients: listClientsHandler,
  upload_help: uploadHelpHandler,
  reject_value: rejectValueHandler,
  client_notes: clientNotesHandler,
  add_client_note: addClientNoteHandler,
  [LINK_TOOL]: linkHandler,
};

export const handleToolCall = async (name: string, args: Record<string, unknown>, context: ServerContext): Promise<ToolResult> => {
  const handler = TOOL_HANDLERS[name];
  if (handler === undefined) throw new ToolError(`Unknown tool "${name}"`);
  const payload = await handler(args, context);
  return { content: [{ type: 'text', text: JSON.stringify(maskDeep(payload)) }] };
};
