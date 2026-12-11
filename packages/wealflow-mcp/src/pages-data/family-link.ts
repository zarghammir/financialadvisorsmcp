import type { WealFlowConfig } from '../config.ts';
import { recordDemoTie } from '../demo/created.ts';
import { DEMO_ADVISOR } from '../demo/edits.ts';
import { foldText } from '../finder.ts';
import { sinShaped } from '../mask.ts';
import { checkPageKey, issuePageKey } from '../page-key.ts';
import { demoPersonRecords } from '../ui/demo/client.ts';
import { demoFamily } from '../ui/demo/family.ts';
import { apart, clientName, clientSourceFor, clientsNamed, didYouMean, findOneClient, howManyMatch, pickMessage, withIgnored, type ClientMatch } from './client.ts';
import { isEditDemo } from './edit.ts';
import { ageOn } from './family.ts';

// #1370 Link a person: one family tie between two clients already in WealFlow, as the app stores a confirmed tie
// (objects/family-tie.object.ts: `relative` is the `person`'s spouse or partner, child, parent or other). Both are found
// by the one client finder (with its "did you mean"). Nothing is saved on the first ask: it names both clients and the
// relation and hands back a signed confirm; only a second ask carrying that confirm saves. It never merges two clients,
// never links a client to itself, never makes a client (New client does that), and a spouse is one per person.
// Demo mode adds the tie to the demo family only (demo/created.ts). With the CRM it waits for the shared CRM action
// list (#1293) and changes nothing.

export type LinkRelation = 'spouse' | 'child' | 'parent' | 'dependant';

export const LINK_RELATIONS: Readonly<Record<LinkRelation, { kind: string; words: string; label: string }>> = {
  spouse: { kind: 'SPOUSE_OR_PARTNER', words: 'spouse or common-law partner', label: 'Spouse or common-law partner' },
  child: { kind: 'CHILD', words: 'child', label: 'Child' },
  parent: { kind: 'PARENT', words: 'parent', label: 'Parent' },
  dependant: { kind: 'OTHER', words: 'other dependant', label: 'Other dependant' },
};

// What a tie already stored is called, whichever side it is read from.
const KIND_WORDS: Readonly<Record<string, string>> = { SPOUSE_OR_PARTNER: 'spouse or partner', CHILD: 'child', PARENT: 'parent', OTHER: 'relative' };

// The words an advisor types for each relation (and the page's own keys).
const RELATION_WORDS: Readonly<Record<string, LinkRelation>> = {
  spouse: 'spouse', wife: 'spouse', husband: 'spouse', partner: 'spouse', 'common-law': 'spouse', 'common law': 'spouse',
  'common-law partner': 'spouse', 'common law partner': 'spouse', 'spouse or common-law partner': 'spouse', 'spouse or partner': 'spouse',
  child: 'child', son: 'child', daughter: 'child', kid: 'child',
  parent: 'parent', mother: 'parent', father: 'parent', mom: 'parent', dad: 'parent',
  dependant: 'dependant', dependent: 'dependant', 'other dependant': 'dependant', 'other dependent': 'dependant', other: 'dependant',
  // #1379: plain words for common-law, French (read with accents or without) and Farsi
  'living together': 'spouse', conjoint: 'spouse', conjointe: 'spouse', 'conjoint de fait': 'spouse', 'conjointe de fait': 'spouse',
  epoux: 'spouse', epouse: 'spouse', mere: 'parent', pere: 'parent', fils: 'child', fille: 'child', enfant: 'child',
  'همسر': 'spouse', 'شوهر': 'spouse', 'زن': 'spouse', 'مادر': 'parent', 'پدر': 'parent', 'پسر': 'child', 'دختر': 'child', 'فرزند': 'child',
};
// Every word as the reader folds what is typed (accents off, a hyphen a space: "common-law" is "common law").
const FOLDED_WORDS: ReadonlyMap<string, LinkRelation> = new Map(Object.entries(RELATION_WORDS).map(([word, relation]) => [foldText(word), relation]));
const OWNER_WORDS: ReadonlySet<string> = new Set(['owner', 'shareholder', 'company owner', 'owner of a company']);

export const LINK_NOT_CONNECTED = 'Linking from the chat isn\'t connected yet. Nothing was changed.';
export const LINK_SIN_REFUSED = 'WealFlow never searches by or shows a SIN or business number (BN). Ask by name. Nothing was changed.';
export const LINK_OWNER_LATER = 'Linking a company owner with a share isn\'t in the chat yet. Company owners come from the T2\'s Schedule 50 in WealFlow. Nothing was changed.';
export const LINK_UNKNOWN_RELATION = 'Say how they are related: spouse or common-law partner, child, parent, or other dependant. Nothing was changed.';
export const LINK_SELF = 'A client can\'t be linked to themselves. Nothing was changed.';
// A confirm that does not save: more than 5 minutes old, or not for this link (made up, or the name now finds another
// client). Said apart, so the page says the 5 minutes only when they are why.
export const LINK_CONFIRM_EXPIRED = 'That confirm is more than 5 minutes old. Nothing was changed.';
export const LINK_CONFIRM_OTHER = 'That confirm is not for this link. Nothing was changed.';
const NOTHING = 'Nothing was changed.';
const NEW_CLIENT_HINT = 'Linking never makes a client: to add someone new, use New client first.';

const CONFIRM_PAGE = 'wealflow:family-link';
export const LINK_CODE_TTL_MS = 5 * 60 * 1000;
// #1379: "stepdaughter", "step-father": a step-relation is linked as a child or a parent, and the question says so.
type Read = { relation: LinkRelation; step: boolean };
const relationOf = (value: unknown): Read | 'owner' | null => {
  const said = typeof value === 'string' ? foldText(value) : '';
  if (OWNER_WORDS.has(said)) return 'owner';
  const plain = FOLDED_WORDS.get(said);
  if (plain !== undefined) return { relation: plain, step: false };
  const stepOf = /^step ?(.+)$/.exec(said)?.[1];
  const step = stepOf === undefined ? undefined : FOLDED_WORDS.get(stepOf);
  return step === 'child' || step === 'parent' ? { relation: step, step: true } : null;
};
const STEP_WORDS: Readonly<Record<LinkRelation, string>> = { child: 'stepchild', parent: 'step-parent', spouse: '', dependant: '' };
const relationWords = (relation: LinkRelation, step = false): string =>
  `${LINK_RELATIONS[relation].words}${step && STEP_WORDS[relation] !== '' ? ` (${STEP_WORDS[relation]})` : ''}`;

// #1379: ties the ages make impossible, checked only when both dates of birth are on file (one missing: as before).
// The two lines checked: a parent at least this many years older than the child, and a spouse or common-law
// partner at least this old (Canada's lowest marriage age). The refusal says ages, as the Family page shows them, never a date.
export const PARENT_MIN_YEARS_OLDER = 12;
export const SPOUSE_MIN_AGE = 16;
const birthOf = (id: string): string | null => {
  const dateOfBirth = demoPersonRecords().find((record) => String(record.id).toLowerCase() === id)?.dateOfBirth;
  return typeof dateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOfBirth) ? dateOfBirth : null;
};
const ageProblem = (client: ClientMatch, relative: ClientMatch, relation: LinkRelation, now: Date): string | null => {
  const [clientBorn, relativeBorn] = [birthOf(client.id), birthOf(relative.id)];
  if (clientBorn === null || relativeBorn === null) return null;
  if (relation === 'spouse') {
    for (const [one, born] of [[relative, relativeBorn], [client, clientBorn]] as const) {
      const age = ageOn(born, now);
      if (age !== null && age < SPOUSE_MIN_AGE) {
        return `${one.name} is ${age}. A spouse or common-law partner must be at least ${SPOUSE_MIN_AGE}. ${NOTHING}`;
      }
    }
  }
  if (relation === 'child' || relation === 'parent') {
    const [parent, parentBorn, child, childBorn] = relation === 'parent' ? [relative, relativeBorn, client, clientBorn] : [client, clientBorn, relative, relativeBorn];
    // the parent's age on the child's birthday; null: born after the child
    const older = ageOn(parentBorn, new Date(`${childBorn.slice(0, 10)}T00:00:00Z`)) ?? -1;
    if (older < PARENT_MIN_YEARS_OLDER) {
      const gap = older <= 0 ? 'is not older than' : `is only ${older} ${older === 1 ? 'year' : 'years'} older than`;
      return `${parent.name} ${gap} ${child.name}. A parent must be at least ${PARENT_MIN_YEARS_OLDER} years older than their child. ${NOTHING}`;
    }
  }
  return null;
};

// What the page shows and the chat is told. confirm: only on a proposal. choices: the clients to pick from, or the
// close names when none matched (never made by itself: newClient says New client is the way).
export type LinkAnswer = {
  state: 'confirm' | 'linked' | 'refused' | 'pick';
  message: string;
  question?: string;
  confirm?: string;
  client?: ClientMatch;
  relative?: ClientMatch;
  relation?: LinkRelation;
  choices?: ClientMatch[];
  newClient?: boolean;
  // a confirm given that did not save: the sentence why, and whether its 5 minutes were up
  stale?: string;
  expired?: boolean;
  // two clients with one name: where each named one is, as the pick list says it ("Mei Chen: Person · Richmond.")
  places?: string;
};

export type LinkAsk = {
  // the client the relative is linked to: an id (the page) or a name (the chat)
  client: string;
  relative: string;
  relation: unknown;
  confirm?: unknown;
};

const refused = (message: string, extra: Partial<LinkAnswer> = {}): LinkAnswer => ({ state: 'refused', message, ...extra });

type Found = { one: ClientMatch } | { answer: LinkAnswer };

// One client from a name or an id, by the one finder. Several: the advisor picks; none: the close names and New client.
// #1404 (F4): the person to link is never offered as the client themselves ("Did you mean Wei Chen?" when linking a
// relative of Wei's): own is the client already found, left out of the close names and of a one-name guess
const findOne = async (config: WealFlowConfig, env: Record<string, string | undefined>, asked: string, who: string, own?: ClientMatch): Promise<Found> => {
  const found = await findOneClient(clientSourceFor(config, env), asked);
  if (found.found === 'none') {
    const choices = found.suggestions.filter((match) => match.id !== own?.id);
    const message = choices.length === found.suggestions.length ? found.message : found.message.replace(didYouMean(found.suggestions), didYouMean(choices));
    return { answer: refused(`${message} ${NEW_CLIENT_HINT} ${NOTHING}`, { choices, newClient: true }) };
  }
  if (found.found === 'pick' && found.partial && found.matches[0]?.id === own?.id) {
    return { answer: refused(`${didYouMean([])} ${NEW_CLIENT_HINT} ${NOTHING}`, { choices: [], newClient: true }) };
  }
  if (found.found === 'pick') {
    const words = found.partial ? pickMessage(found) : withIgnored(howManyMatch(found, { names: true, ask: `Ask the advisor which one is the ${who}.` }), found.ignored);
    return { answer: { state: 'pick', message: `${words} ${NOTHING}`, choices: found.matches } };
  }
  const id = String(found.record.id).toLowerCase();
  const note = found.kind === 'person' ? 'Person' : 'Company';
  return { one: { id, kind: found.kind, name: clientName(found.kind, found.record), note } };
};

const possessive = (name: string): string => (name.endsWith('s') ? `${name}’` : `${name}’s`);

// The rules on the ties already stored (the demo family's, with any linked before).
const tieProblem = (client: ClientMatch, relative: ClientMatch, relation: LinkRelation): string | null => {
  const ties = demoFamily().ties;
  const nameOf = (id: string): string => {
    const person = demoFamily().people.find((one) => one.id === id);
    return person === undefined ? 'another client' : [person.firstName, person.lastName].filter((part) => part.trim() !== '').join(' ');
  };
  const between = ties.find((tie) => (tie.personId === client.id && tie.relativeId === relative.id) || (tie.personId === relative.id && tie.relativeId === client.id));
  if (between !== undefined) {
    // said from the stored tie's own side
    const [person, other] = between.personId === client.id ? [client, relative] : [relative, client];
    return `${other.name} is already linked to ${person.name} as ${possessive(person.name.split(' ')[0])} ${KIND_WORDS[between.kind] ?? 'relative'}. ${NOTHING}`;
  }
  if (relation === 'spouse') {
    for (const one of [client, relative]) {
      const spouse = ties.find((tie) => tie.kind === 'SPOUSE_OR_PARTNER' && (tie.personId === one.id || tie.relativeId === one.id));
      if (spouse === undefined) continue;
      const other = spouse.personId === one.id ? spouse.relativeId : spouse.personId;
      return `${one.name} already has a spouse or partner linked (${nameOf(other ?? '')}). A person has one spouse or partner. ${NOTHING}`;
    }
  }
  return null;
};

const proposalPage = (client: ClientMatch, relative: ClientMatch, relation: LinkRelation): string =>
  `${CONFIRM_PAGE}|${client.id}|${relative.id}|${LINK_RELATIONS[relation].kind}`;

export const linkQuestion = (client: ClientMatch, relative: ClientMatch, relation: LinkRelation, step = false): string =>
  `Link ${relative.name} as ${possessive(client.name)} ${relationWords(relation, step)}?`;

// The pick list's note for a client whose name another client shares, else null (a cut list: not known, so not said).
const placeOf = async (config: WealFlowConfig, env: Record<string, string | undefined>, one: ClientMatch): Promise<string | null> => {
  const same = (await clientsNamed(clientSourceFor(config, env), one.name)).matches.filter((match) => match.name === one.name);
  const mine = apart(same).find((match) => match.id === one.id);
  return same.length > 1 && mine !== undefined ? `${one.name}: ${mine.note}.` : null;
};

export type LinkOptions = { env?: Record<string, string | undefined>; secret: Buffer; now?: number };

// THE write. Asked without a confirm: the proposal, nothing saved. Asked with the confirm that proposal gave (signed
// over these two clients and this relation, 5 minutes, like Reject's): saved, in the demo only.
export const linkFamily = async (config: WealFlowConfig, ask: LinkAsk, options: LinkOptions): Promise<LinkAnswer> => {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const clientAsked = ask.client.trim();
  const relativeAsked = ask.relative.trim();
  // a SIN or BN typed as a name is never searched for, in either mode
  if (sinShaped(clientAsked) || sinShaped(relativeAsked)) return refused(LINK_SIN_REFUSED);
  // with the CRM nothing is read or written until the shared CRM action list is in
  if (!isEditDemo(config, env)) return refused(LINK_NOT_CONNECTED);
  const read = relationOf(ask.relation);
  if (read === 'owner') return refused(LINK_OWNER_LATER);
  if (read === null) return refused(LINK_UNKNOWN_RELATION);
  const { relation, step } = read;
  if (clientAsked === '' || relativeAsked === '') return refused(`Name the client and the person to link. ${NOTHING}`);

  const clientFound = await findOne(config, env, clientAsked, 'client');
  // several or none: the relation asked stays with the answer, so a client chosen next is linked as asked
  if ('answer' in clientFound) return { ...clientFound.answer, relation };
  const relativeFound = await findOne(config, env, relativeAsked, 'person to link', clientFound.one);
  if ('answer' in relativeFound) return { ...relativeFound.answer, relation };
  const client = clientFound.one;
  const relative = relativeFound.one;
  for (const one of [client, relative]) {
    if (one.kind === 'company') return refused(`${one.name} is a company. Only a person is linked as family. ${NOTHING}`);
  }
  // never itself, and never two clients made one
  if (client.id === relative.id) return refused(LINK_SELF);
  // checked on every ask, so again when the confirm comes back to save
  const problem = tieProblem(client, relative, relation) ?? ageProblem(client, relative, relation, new Date(now));
  if (problem !== null) return refused(problem, { client, relative, relation });

  const question = linkQuestion(client, relative, relation, step);
  const page = proposalPage(client, relative, relation);
  const given = typeof ask.confirm === 'string' ? ask.confirm.trim() : '';
  const check = given === '' ? 'no key' : checkPageKey(options.secret, given, page, now);
  if (check !== 'ok') {
    const stale = given === '' ? null : check === 'expired' ? LINK_CONFIRM_EXPIRED : LINK_CONFIRM_OTHER;
    const places = (await Promise.all([relative, client].map((one) => placeOf(config, env, one)))).filter((note) => note !== null).join(' ');
    return {
      state: 'confirm',
      message: `${stale === null ? '' : `${stale} `}${question}${places === '' ? '' : ` ${places}`} Nothing is saved until the advisor says yes.`,
      question,
      confirm: issuePageKey(options.secret, page, now, { ttlMs: LINK_CODE_TTL_MS }),
      client,
      relative,
      relation,
      ...(stale === null ? {} : { stale, expired: check === 'expired' }),
      ...(places === '' ? {} : { places }),
    };
  }
  recordDemoTie({ kind: LINK_RELATIONS[relation].kind, personId: client.id, relativeId: relative.id, confirmedAt: new Date(now).toISOString(), by: DEMO_ADVISOR });
  return {
    state: 'linked',
    message: `Linked ${relative.name} as ${possessive(client.name)} ${relationWords(relation, step)}. Demo: only the demo changed, nothing in WealFlow.`,
    client,
    relative,
    relation,
  };
};

// What the chat is told: the words, and on a proposal how to confirm. Never an id.
export const linkText = (answer: LinkAnswer, chatTool: string): string => {
  if (answer.state !== 'confirm') return answer.message;
  return `${answer.message} When the advisor says yes, call ${chatTool} again with the same client, person and relation, and confirm set to: ${answer.confirm}`;
};
