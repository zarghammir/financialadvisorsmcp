import type { WealFlowConfig } from '../../config.ts';
import { FamilyNotFound, familyText, isDemo, openFamilyTree, readFamilyTree, type FamilyOpened, type FamilyTreeView } from '../../pages-data/family.ts';
import { LINK_NOT_CONNECTED, LINK_RELATIONS, linkFamily, type LinkAnswer, type LinkRelation } from '../../pages-data/family-link.ts';
import { isEditDemo } from '../../pages-data/edit.ts';
import { secretFor } from '../../page-key.ts';
import { UUID } from '../../finder.ts';
import { maskSin, sinShaped } from '../../mask.ts';
import { clientSourceFor, findOneClient } from '../../pages-data/client.ts';
import type { ServerContext } from '../../tools.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import { CLIENT_VIEW } from './client.ts';
import { NEW_CLIENT_VIEW } from './new-client.ts';
import type { PageDefinition } from '../registry.ts';

// #1308 Family tree page: the client's spouse, dependants and companies (with ownership where stored),
// from the family ties and Schedule 50 owners already in WealFlow. A member opens in place (#1406), or else by asking
// Claude in the chat (MCP Apps ui/message), or the page says what to ask. #1370: "Link a person" links a client already in WealFlow as
// this client's spouse, child, parent or other dependant, after a confirm (pages-data/family-link.ts). It never merges
// two clients and never makes one. With the CRM it waits for the shared CRM action list (#1293): the button shows as
// coming soon and cannot be pressed (#1325).
export const FAMILY_PAGE_URI = 'ui://wealflow/family';
export const FAMILY_OPEN_TOOL = 'wealflow_family_tree';
export const FAMILY_DATA_TOOL = 'wealflow_family_tree_data';
export const FAMILY_LINK_TOOL = 'wealflow_family_link_person';
export const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';
// What the advisor reads: no ticket number (#1325).
export const LINK_SOON = 'Coming soon';
export { LINK_NOT_CONNECTED };
// Link pressed after the confirm's 5 minutes: the server asks again; the page says why nothing happened.
export const LINK_LATE = 'That question was open more than 5 minutes. Press Link again to link.';

const RELATION_CHOICES = (Object.keys(LINK_RELATIONS) as LinkRelation[]).map((key) => ({ key, label: LINK_RELATIONS[key].label }));

const CSS = `
.head h1 { font-size: 18px; }
.fam-status { padding: 0 16px 12px; min-height: 0; }
.fam-status:empty { display: none; }
.tree { display: flex; flex-direction: column; align-items: center; padding: 20px 16px 24px; border-top: 1px solid var(--line); }
.trow { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px 16px; width: 100%; max-width: 560px; }
.stem { width: 1px; height: 20px; background: var(--edge); margin: 6px 0; }
.cap { font-size: 12px; color: var(--mute); margin: 0 0 6px; text-align: center; }
button.node { flex: 1 1 200px; max-width: 260px; min-height: 56px; justify-content: flex-start; text-align: left; gap: 10px; padding: 8px 12px; border: 0; background: var(--soft); border-radius: 8px; white-space: normal; }
button.node:hover:not(:disabled) { background: var(--line); }
button.node.me { box-shadow: inset 0 0 0 1px var(--edge); }
.av { flex: none; width: 32px; height: 32px; border-radius: 50%; background: var(--bg); display: grid; place-items: center; font-size: 12px; font-weight: 600; color: var(--mute); }
.who { display: flex; flex-direction: column; min-width: 0; }
.who .n { font-weight: 500; line-height: 1.25; overflow-wrap: anywhere; }
.who .r { color: var(--mute); font-size: 12px; font-weight: 400; overflow-wrap: anywhere; }
.chev { margin-left: auto; color: var(--mute); font-size: 18px; line-height: 1; }
.note { padding: 0 16px 14px; }
.soon { display: flex; align-items: center; gap: 8px; }
.linkp { margin: 0 16px 16px; border: 1px solid var(--line); border-radius: 8px; }
.linkp h2 { font-size: 14px; font-weight: 600; margin: 0; padding: 14px 16px 0; }
.linkp .lgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 12px 16px 16px; }
.linkp .lgrid .field { min-width: 0; }
.linkp .ask { margin: 0; padding: 14px 16px 4px; font-weight: 500; overflow-wrap: anywhere; }
.linkp .said { margin: 0; padding: 0 16px 12px; overflow-wrap: anywhere; }
.linkp .said.bad { color: var(--warn); }
.linkp .said:empty { display: none; }
.linkp .rows { margin-bottom: 12px; }
.linkp .acts { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; padding: 0 16px 16px; }
.linkp select { font: inherit; font-size: 16px; min-height: 40px; padding: 0 8px; border: 1px solid var(--edge); border-radius: 6px; background: var(--bg); color: var(--ink); width: 100%; }
.linkp select:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
`;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var w = window.wealflow;
  var page = document.getElementById('page');
  var clientId = null;
  var status = r.el('p', { className: 'sub fam-status', attrs: { role: 'status' } });
  var say = function (words) { r.replace(status, [words]); };

  var initials = function (name) {
    return String(name).split(/\\s+/).filter(function (part) { return part !== ''; }).slice(0, 2)
      .map(function (part) { return part.charAt(0).toUpperCase(); }).join('');
  };

  // #1406: a member, or New client, opens here first, in place, through the page's own tool call (no sentence to the
  // chat). The openers are written out: client.ts and new-client.ts import this file too.
  var inPlace = function (opener, args, button, otherwise) {
    var pages = window.wfInPlace;
    return (pages ? pages.open(opener, args, button) : Promise.reject()).catch(otherwise);
  };

  // Opening a member asks Claude in the chat; the model gets the name only. If the chat app says no, the page says what to ask.
  var openMember = function (name) {
    say('Asking Claude to open ' + name + '...');
    // one wording for people and companies: the Client page (#1307) opens both
    var words = 'Show me the WealFlow client page for ' + name + '.';
    return w.request('ui/message', { role: 'user', content: [{ type: 'text', text: words }] })
      .then(function () { say('Asked Claude to open ' + name + '.'); }, function () { say('To open ' + name + ', ask Claude: "' + words + '"'); });
  };

  var node = function (name, words, extra) {
    var button = r.el('button', { className: 'node' + extra, attrs: { type: 'button' } }, [
      r.el('span', { className: 'av', text: initials(name), attrs: { 'aria-hidden': 'true' } }),
      r.el('span', { className: 'who' }, [r.el('span', { className: 'n', text: name }), r.el('span', { className: 'r', text: words })]),
      r.el('span', { className: 'chev', text: '\\u203a', attrs: { 'aria-hidden': 'true' } }),
    ]);
    return r.guard(button, function () { return inPlace('wealflow_show_client', { client: name }, button, function () { return openMember(name); }); });
  };

  // #1370 Link a person. With the CRM linking waits for the shared CRM action list: shown, so the advisor knows it is
  // coming, but it cannot be pressed. In the demo it opens the Link form under the title.
  var RELATIONS = ${JSON.stringify(RELATION_CHOICES)};
  var linking = 'off';
  var tree = null;
  // the Link form: null (closed), or what it holds: relation, the name typed, the client chosen from a list, the last answer
  var link = null;
  var focusNext = null;
  var linkSoon = r.el('span', { className: 'm', text: '${LINK_SOON}', attrs: { id: 'link-soon' } });

  var linkButton = function () {
    if (linking !== 'demo') {
      return r.el('div', { className: 'soon' }, [r.el('button', { text: '+ Link a person', attrs: { type: 'button', disabled: true, 'aria-describedby': 'link-soon' } }), linkSoon]);
    }
    return r.el('button', { text: '+ Link a person', attrs: { type: 'button', 'aria-label': 'Link a person to this family', disabled: link !== null }, onClick: function () {
      link = { relation: 'spouse', name: '', chosen: null, answer: null };
      focusNext = 'relation';
      draw();
    } });
  };

  var closeLink = function () { link = null; focusNext = 'open'; say(''); draw(); };

  // One ask of the link tool: no confirm is a proposal (nothing saved); the confirm it gave saves.
  var askLink = function (confirm) {
    var relative = link.chosen ? link.chosen.id : String(link.name || '').trim();
    if (link.relation === '') { link.answer = { state: 'refused', message: 'Choose how they are related.' }; focusNext = 'relation'; draw(); return Promise.resolve(); }
    if (relative === '') { link.answer = { state: 'refused', message: 'Type the name of a client already in WealFlow.' }; focusNext = 'name'; draw(); return Promise.resolve(); }
    var args = { clientId: clientId, relation: link.relation, relative: relative };
    if (confirm) args.confirm = confirm;
    return w.callTool('${FAMILY_LINK_TOOL}', args).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || typeof data.state !== 'string') { link.answer = { state: 'refused', message: w.textOf(result) || 'Linking did not answer. Nothing was changed.' }; draw(); return; }
      if (data.state === 'linked') { link = null; say(data.message); focusNext = 'open'; return load(); }
      link.answer = data;
      // a confirm that did not save: the 5 minutes only when they were why, else the server's own sentence
      say(confirm && data.state === 'confirm' ? (data.expired === true ? '${LINK_LATE}' : String(data.stale || '')) : '');
      focusNext = data.state === 'confirm' ? 'cancel' : (Array.isArray(data.choices) && data.choices.length > 0 ? 'choice' : 'name');
      draw();
    }, function (error) { link.answer = { state: 'refused', message: 'Linking did not answer: ' + error.message + '. Nothing was changed.' }; draw(); });
  };

  // New client is the way to add someone new: the page asks the chat, or says what to type.
  var askNewClient = function () {
    var name = String(link.name || '').trim();
    var parts = name === '' ? [] : name.split(/\\s+/);
    var asked = { clientKind: 'person' };
    if (parts.length > 0) asked[parts.length === 1 ? 'firstName' : 'lastName'] = parts[parts.length - 1];
    if (parts.length > 1) asked.firstName = parts.slice(0, -1).join(' ');
    return inPlace('wealflow_new_client', asked, newClientButton, function () { return sendNewClient(name); });
  };
  var newClientButton = null;
  var sendNewClient = function (name) {
    var words = 'Make a new WealFlow client' + (name === '' ? '' : ' named ' + name) + '.';
    var typeIt = function () { link.answer = { state: 'refused', message: 'To add someone new, type this in the chat: \u201c' + words + '\u201d Nothing was changed.' }; draw(); };
    var capabilities = w.host && w.host.capabilities;
    if (!capabilities || !capabilities.message) { typeIt(); return Promise.resolve(); }
    return w.request('ui/message', { role: 'user', content: [{ type: 'text', text: words }] }).then(function (result) {
      if (result && result.isError) typeIt();
      else { link.answer = { state: 'refused', message: 'Sent to the chat: \u201c' + words + '\u201d Link them here once they are in WealFlow.' }; draw(); }
    }, typeIt);
  };

  var linkPanel = function (controls) {
    if (link === null) return null;
    var answer = link.answer;
    var cancel = r.el('button', { text: 'Cancel', attrs: { type: 'button' }, onClick: closeLink });
    controls.cancel = cancel;
    if (answer && answer.state === 'confirm') {
      var press = r.guard(r.el('button', { className: 'pri', text: 'Link', attrs: { type: 'button' } }), function () { return askLink(answer.confirm); });
      controls.confirm = press;
      // Escape closes the question, from either button; focus starts on Cancel, so a second Enter never saves
      [cancel, press].forEach(function (button) { button.addEventListener('keydown', function (event) { if (event.key === 'Escape') { event.preventDefault(); closeLink(); } }); });
      return r.el('section', { className: 'linkp', attrs: { 'aria-label': 'Confirm the link' } }, [
        r.el('p', { className: 'ask', text: answer.question }),
        // two clients with one name: where each is, as the pick list says it
        typeof answer.places === 'string' && answer.places !== '' ? r.el('p', { className: 'said m', text: answer.places }) : null,
        r.el('p', { className: 'said m', text: 'Nothing is saved until you press Link. No client is merged or made.' }),
        r.el('div', { className: 'acts' }, [cancel, press]),
      ]);
    }
    var first = tree && tree.rows ? (tree.rows.map(function (row) { return row.members.filter(function (m) { return m.isClient; })[0]; }).filter(Boolean)[0] || {}).name : '';
    var select = r.el('select', { attrs: { id: 'link-relation' } }, (link.relation === '' ? [{ key: '', label: 'Choose\\u2026' }].concat(RELATIONS) : RELATIONS).map(function (choice) { return r.el('option', { text: choice.label, attrs: { value: choice.key } }); }));
    select.value = link.relation;
    select.addEventListener('change', function () { link.relation = select.value; });
    controls.relation = select;
    var input = r.el('input', { attrs: { id: 'link-name', type: 'text', autocomplete: 'off', 'aria-describedby': answer ? 'link-said' : null } });
    input.value = link.chosen ? link.chosen.name : link.name;
    input.addEventListener('input', function () { link.name = input.value; link.chosen = null; });
    controls.name = input;
    var find = r.guard(r.el('button', { className: 'pri', text: 'Find', attrs: { type: 'button' } }), function () { return askLink(null); });
    input.addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); find.click(); } });
    var choices = answer && Array.isArray(answer.choices) ? answer.choices : [];
    controls.choices = [];
    var rows = choices.length === 0 ? null : r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Clients to choose from' } }, choices.map(function (client) {
      var pick = r.el('button', { text: 'Choose', attrs: { type: 'button', 'aria-label': 'Choose ' + client.name + ', ' + client.note } });
      r.guard(pick, function () { link.chosen = client; link.name = client.name; return askLink(null); });
      controls.choices.push(pick);
      return r.el('li', { attrs: { 'data-id': client.id } }, [
        r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: client.name }), r.el('div', { className: 'm', text: client.note })]),
        pick,
      ]);
    }));
    var newClient = answer && answer.newClient ? r.guard(r.el('button', { text: 'New client', attrs: { type: 'button' } }), askNewClient) : null;
    newClientButton = newClient;
    return r.el('section', { className: 'linkp', attrs: { 'aria-label': 'Link a person' } }, [
      r.el('h2', { text: 'Link a person' + (first ? ' to ' + first : '') }),
      r.el('div', { className: 'lgrid' }, [
        r.el('div', { className: 'field' }, [r.el('label', { text: 'Relation', attrs: { for: 'link-relation' } }), select]),
        r.el('div', { className: 'field' }, [r.el('label', { text: 'Client already in WealFlow', attrs: { for: 'link-name' } }), input]),
      ]),
      // several match is a choice to make, not a fault: the plain status style
      r.el('p', { className: 'said' + (answer ? (answer.state === 'pick' ? ' m' : ' bad') : ''), text: answer ? answer.message : '', attrs: { id: 'link-said', role: 'status' } }),
      rows,
      r.el('div', { className: 'acts' }, [cancel, newClient, find]),
    ]);
  };

  var draw = function () {
    var parts = [];
    var companies = Array.isArray(tree.companies) ? tree.companies : [];
    if (companies.length > 0) {
      parts.push(r.el('div', { className: 'trow' }, companies.map(function (company) { return node(company.name, company.words, ' co'); })));
    }
    tree.rows.forEach(function (row) {
      if (parts.length > 0) parts.push(r.el('div', { className: 'stem', attrs: { 'aria-hidden': 'true' } }));
      if (row.heading) parts.push(r.el('p', { className: 'cap', text: row.heading }));
      parts.push(r.el('div', { className: 'trow' }, row.members.map(function (member) { return node(member.name, member.words, member.isClient ? ' me' : ''); })));
    });
    var notes = (Array.isArray(tree.notes) ? tree.notes : []).map(function (note) { return r.el('p', { className: 'm note', text: note }); });
    var controls = {};
    var open = linkButton();
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, [r.el('h1', { text: tree.title }), r.el('p', { className: 'sub', text: tree.subline })]), open]),
      status,
      linkPanel(controls),
      r.el('div', { className: 'tree', attrs: { role: 'group', 'aria-label': tree.title } }, parts),
    ].concat(notes));
    // Focus follows the step: the relation on opening, the first choice offered, Link on the confirm, the button after.
    var target = null;
    if (focusNext === 'relation') target = controls.relation;
    if (focusNext === 'name') target = controls.name;
    if (focusNext === 'choice') target = (controls.choices || [])[0] || controls.name;
    if (focusNext === 'cancel') target = controls.cancel;
    if (focusNext === 'open' && String(open.tagName).toLowerCase() === 'button') target = open;
    focusNext = null;
    if (target && typeof target.focus === 'function') target.focus();
  };

  var load = function () {
    r.loading(page, 'Loading the family...');
    return w.callTool('${FAMILY_DATA_TOOL}', { clientId: clientId }).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || !Array.isArray(data.rows)) { r.error(page, w.textOf(result) || 'The family could not be read.', load); return; }
      tree = data;
      linking = data.linking === 'demo' ? 'demo' : 'off';
      if (linking !== 'demo' && link !== null) { say(link.answer && link.answer.message); link = null; focusNext = null; }
      draw();
    }, function (error) { r.error(page, 'The family could not be loaded: ' + error.message + '. Nothing was changed.', load); });
  };

  w.connect({ name: 'wealflow-family', version: '0.1.0' }).then(function () { return w.firstResult; }).then(function (result) {
    var data = result && result.structuredContent;
    // nobody, several to pick from, or a company with no owner linked: the opener's words, shown plainly, not as a fault
    if (!(result && result.isError) && data && typeof data.clientId !== 'string' && typeof data.message === 'string') {
      r.empty(page, data.message, null);
      return;
    }
    if ((result && result.isError) || !data || typeof data.clientId !== 'string') {
      r.error(page, w.textOf(result) || 'No client was given. Ask Claude to show a client\\'s family.');
      return;
    }
    clientId = data.clientId;
    // #1370 opened to link a person: the form opens on the opener's answer, the confirm with Cancel focused
    var asked = data.link;
    if (asked && typeof asked === 'object' && typeof asked.state === 'string') {
      var chosen = asked.relative && typeof asked.relative.id === 'string' ? asked.relative : null;
      // the name the opener was given stays in the form (a relation word not understood, nobody, several)
      link = { relation: typeof asked.relation === 'string' ? asked.relation : '', name: chosen ? chosen.name : (typeof data.person === 'string' ? data.person : ''), chosen: chosen, answer: asked };
      focusNext = asked.state === 'confirm' ? 'cancel' : (Array.isArray(asked.choices) && asked.choices.length > 0 ? 'choice' : 'name');
    }
    load();
  }, function (error) { r.error(page, 'Could not connect to the chat app: ' + error.message); });
})();`;

const CLIENT_ID_INPUT = { clientId: { type: 'string' as const, description: 'The client id, as find_client returns it.' } };
const OPEN_INPUT = {
  ...CLIENT_ID_INPUT,
  client: { type: 'string' as const, description: 'Or the client\'s name: a person, or a company (its owners\' family).' },
  person: { type: 'string' as const, description: 'To link family: the client to link to this client, a name or a client id.' },
  relation: { type: 'string' as const, description: 'To link family: what the person is to the client: spouse (wife, husband, common-law partner), child (son, daughter), parent (mother, father) or dependant.' },
};

// #1323: a name or a company goes through the one client finder; an id opens as before, and a company's id opens its
// owners' family. #1325: the demo answers the same way, centred on the client asked for.
const openFor = async (args: Record<string, unknown>, config: WealFlowConfig): Promise<FamilyOpened> => {
  const named = typeof args.client === 'string' ? args.client.trim() : '';
  const givenId = typeof args.clientId === 'string' ? args.clientId.trim() : '';
  if (named !== '' && UUID.test(givenId)) {
    // both given: when they lead to different families, say so rather than pick one quietly
    // the id may be unknown, or its read may fail: then the name decides, as it did before
    const [byName, idLeg] = await Promise.all([openFamilyTree(config, named), openFor({ clientId: givenId }, config).catch(() => undefined)]);
    if (!('tree' in byName)) {
      // the name found nobody: say so. It found several: the id decides only when it is one of them.
      if (idLeg === undefined) return byName;
      const found = await findOneClient(clientSourceFor(config), named);
      const id = givenId.toLowerCase();
      return found.found === 'pick' && found.matches.some((match) => match.id === id) ? idLeg : byName;
    }
    const byId = idLeg;
    if (byId !== undefined && 'tree' in byId && byId.tree.clientId !== byName.tree.clientId) {
      return { message: `The name "${named}" and the client id given point to two different clients. Ask the advisor which one they mean.` };
    }
    // one family: the id always decides, so its side (and whether it is a company's) is the one linked to
    return byId !== undefined && 'tree' in byId ? byId : byName;
  }
  if (named !== '') return openFamilyTree(config, named);
  const clientId = requireClientId(args).trim();
  if (!UUID.test(clientId)) return openFamilyTree(config, clientId);
  try {
    return { tree: await readFamilyTree(config, clientId) };
  } catch (error) {
    // not a person: maybe a company
    if (!(error instanceof FamilyNotFound)) throw error;
    const opened = await openFamilyTree(config, clientId);
    if ('message' in opened && opened.message === 'No client has that id.') throw error;
    return opened;
  }
};

const requireClientId = (args: Record<string, unknown>): string => {
  const value = args.clientId;
  if (typeof value !== 'string' || value.trim() === '') throw new Error('Missing or invalid argument "clientId"');
  return value;
};

// The opener reads the tree once; the page's first data call, within 30 s, takes that read instead of
// reading the whole CRM again. Taken once: a later call (Reload) reads afresh.
const HANDOFF_MS = 30000;
const handoff = new Map<string, { tree: FamilyTreeView; at: number }>();
const handoffKey = (config: WealFlowConfig, clientId: string): string => `${config.apiUrl}|${clientId.trim().toLowerCase()}`;

const fresh = (kept: { at: number }, now: number): boolean => now - kept.at < HANDOFF_MS;

const dropExpired = (now: number): void => {
  for (const [key, kept] of handoff) if (!fresh(kept, now)) handoff.delete(key);
};

const keepForPage = (config: WealFlowConfig, tree: FamilyTreeView): void => {
  const now = Date.now();
  dropExpired(now);
  handoff.set(handoffKey(config, tree.clientId), { tree, at: now });
};

const takeForPage = (config: WealFlowConfig, clientId: string): FamilyTreeView | null => {
  const now = Date.now();
  dropExpired(now);
  const key = handoffKey(config, clientId);
  const kept = handoff.get(key);
  handoff.delete(key);
  return kept !== undefined && fresh(kept, now) ? kept.tree : null;
};

const textArg = (value: unknown): string => (typeof value === 'string' ? value : '');

// #1370: one link ask, from the page or the chat. The confirm is signed with this install's page key secret, so the
// chat's server process and the page's agree. A saved link drops the opener's kept trees, so the next read shows it.
export const linkFor = async (context: ServerContext, ask: { client: string; relative: string; relation: unknown; confirm?: unknown }): Promise<LinkAnswer> => {
  const answer = await linkFamily(context.config, ask, { secret: secretFor(context?.stateDir ?? context?.config?.stateDir) });
  if (answer.state === 'linked') handoff.clear();
  return answer;
};

// The opener asked to link (person or relation given): the proposal, nothing saved. With the CRM: not connected.
const linkAsked = async (args: Record<string, unknown>, client: string, context: ServerContext): Promise<LinkAnswer | null> => {
  const person = textArg(args.person).trim();
  if (person === '' && textArg(args.relation).trim() === '') return null;
  return linkFor(context, { client, relative: person, relation: args.relation });
};

// #1406: what another page needs to open this one in place, and the pages it opens
export const FAMILY_VIEW: PageShell = { section: 'Family', script: SCRIPT, css: CSS, opener: FAMILY_OPEN_TOOL, opens: () => [CLIENT_VIEW, NEW_CLIENT_VIEW] };

export const FAMILY_PAGE: PageDefinition = {
  uri: FAMILY_PAGE_URI,
  name: 'WealFlow family tree',
  description: 'A client\'s spouse, dependants and companies, from the family ties already in WealFlow.',
  enabled: (env) => env[PAGES_FLAG] === '1' || isDemo(env),
  html: () => pageHtml(FAMILY_VIEW),
  opener: {
    name: FAMILY_OPEN_TOOL,
    description: 'Show one client\'s family tree: spouse, dependants and companies. Give the client id, or the name of a person or a '
      + 'company (a company shows its owners\' family). To link family ("link Amy as Wei\'s daughter": client Wei, person Amy, '
      + 'relation daughter), also give person and relation: the page opens asking the advisor to confirm, and only its Link '
      + 'button saves. This tool itself saves nothing.',
    inputSchema: { type: 'object', properties: OPEN_INPUT },
    // The model is told names and relation words only; the page reads the rest through its own tool.
    handler: async (args, context) => {
      const opened = await openFor(args, context.config);
      // nobody, or several to pick from: names only, and the page says so
      if ('message' in opened) return { text: opened.message, data: { message: opened.message } };
      const { tree } = opened;
      keepForPage(context.config, tree);
      // #1370: "link amy as wei's daughter": both found by the same rules as the Link form; the page opens on the confirm.
      // Linked to the client this family is for (an id given settles it); a company asked for is refused as before.
      const proposal = await linkAsked(args, opened.companyId ?? tree.clientId, context);
      const said = proposal === null ? '' : ` ${proposal.message}`;
      // the name typed, for the page's form: never an id or a SIN, masked before the cut
      const typed = textArg(args.person).trim();
      const person = proposal === null || typed === '' || UUID.test(typed) || sinShaped(typed) ? {} : { person: maskSin(typed).slice(0, 200) };
      // #1325: relation words, ages and owners' shares, never an id or a value; "open in the chat" only where it is
      return {
        text: `${familyText(tree)} The family page is open in the chat.${said}${proposal?.state === 'confirm' ? ' Only the page\'s Link button saves.' : ''}`,
        textWithoutPage: `${familyText(tree)}${said}${proposal?.state === 'confirm' ? ' Ask the advisor; only after their yes, link_family_member saves it.' : ''}`,
        data: { clientId: tree.clientId, ...(proposal === null ? {} : { link: proposal }), ...person },
      };
    },
  },
  // #1370: where pages show, the chat's link tool is not listed: only this page's Link button saves
  replacesTools: ['link_family_member'],
  pageTools: [
    {
      name: FAMILY_DATA_TOOL,
      description: 'Reads the family tree the WealFlow family page shows. Page only.',
      inputSchema: { type: 'object', properties: CLIENT_ID_INPUT, required: ['clientId'] },
      handler: async (args, context) => {
        const clientId = requireClientId(args);
        const tree = takeForPage(context.config, clientId) ?? (await readFamilyTree(context.config, clientId));
        // #1370: whether Link a person can save here (the demo), or waits for the shared CRM action list
        return { text: `${tree.title}: ${tree.subline}.`, data: { ...tree, linking: isEditDemo(context.config) ? 'demo' : 'off' } };
      },
    },
    {
      name: FAMILY_LINK_TOOL,
      description: 'Answers the Link a person form on the WealFlow family page: without confirm it names both clients and the '
        + 'relation and saves nothing; with the confirm that answer gave, it saves the link. Page only.',
      inputSchema: {
        type: 'object',
        properties: {
          ...CLIENT_ID_INPUT,
          relation: { type: 'string', description: 'spouse, child, parent or dependant.' },
          relative: { type: 'string', description: 'The name, or the client id, of the client to link.' },
          confirm: { type: 'string', description: 'The confirm the last answer gave, once the advisor pressed Link.' },
        },
        required: ['clientId'],
      },
      handler: async (args, context) => {
        const answer = await linkFor(context, { client: requireClientId(args), relative: textArg(args.relative), relation: args.relation, confirm: args.confirm });
        return { text: answer.message, data: { ...answer } };
      },
    },
  ],
};
