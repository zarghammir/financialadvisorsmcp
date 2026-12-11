import { isDemoMode } from '../../config.ts';
import { clientSourceFor } from '../../pages-data/client.ts';
import {
  loadNewClientForm,
  nameOf,
  NEW_CLIENT_ARGS,
  NEW_CLIENT_SAVING_OFF_NOTE,
  newClientOpenText,
  newClientSaveText,
  newProposalFrom,
  parseNewClient,
  saveNewClient,
  similarClients,
} from '../../pages-data/new-client.ts';
import { isEditDemo } from '../../pages-data/edit.ts';
import { DEMO_CLIENT_SOURCE } from '../demo/client.ts';
import type { ToolInputProperty } from '../../tools.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import { CLIENT_VIEW } from './client.ts';
import type { PageDefinition } from '../registry.ts';

// #1295 New client: make a person or a company, in the chat. The model may pass what the advisor said; the page opens
// with it filled in, and nothing is made until the advisor presses Create client. A client already in WealFlow with a
// similar name is shown by name and place, with Open (it asks the chat for that client's page); the advisor must press
// Create anyway to go on. Nothing is merged or deleted. Demo mode changes only in-memory demo lists; with the CRM,
// creating answers that it isn't connected yet (#1293).
export const NEW_CLIENT_PAGE_URI = 'ui://wealflow/new-client';
export const NEW_CLIENT_OPEN_TOOL = 'wealflow_new_client';
export const NEW_CLIENT_LOAD_TOOL = 'wealflow_new_client_load';
export const NEW_CLIENT_SAVE_TOOL = 'wealflow_new_client_save';
const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';

const CSS = `
.nc-status { padding: 0 16px 12px; }
.nc-status:empty { display: none; }
.kind { padding: 4px 16px 0; max-width: 280px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 12px 16px 16px; }
.grid .field { min-width: 0; }
.ro { font-size: 14px; overflow-wrap: anywhere; }
.note { font-size: 12px; color: var(--mute); margin: 4px 0 0; overflow-wrap: anywhere; }
.note.bad { color: var(--warn); }
select { font: inherit; font-size: 16px; min-height: 40px; padding: 0 8px; border: 1px solid var(--edge); border-radius: 6px; background: var(--bg); color: var(--ink); width: 100%; }
select:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
.similar { margin: 0 16px 16px; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.similar .say { padding: 12px 16px; background: var(--warn-bg); color: var(--warn); }
.similar .rows { border-top: 1px solid var(--line); }
.next { padding: 0 16px 16px; }
.next:empty { display: none; }
`;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var w = window.wealflow;
  var page = document.getElementById('page');
  var kind = 'person';
  var proposed = {};
  var form = null;
  // what the boxes hold: field key -> text, kept across a change of client type
  var typed = {};
  var problems = {};
  // the clients of a similar name the page shows, and the name they were found for
  var similar = [];
  var similarNote = '';
  var warnedFor = null;
  var made = null;
  var focusNext = null;
  var createButton = null;
  var status = r.el('p', { className: 'sub nc-status', attrs: { role: 'status' } });
  var next = r.el('p', { className: 'm next', attrs: { role: 'status' } });
  var say = function (words) { r.replace(status, [words]); };
  var canSave = function () { return form && form.saving === 'demo'; };
  var trim = function (text) { return String(text === undefined || text === null ? '' : text).trim(); };
  var fields = function () { return form && form.fields && Array.isArray(form.fields[kind]) ? form.fields[kind] : []; };
  var nameNow = function () {
    return kind === 'person' ? [trim(typed.firstName), trim(typed.lastName)].filter(Boolean).join(' ') : trim(typed.companyName);
  };
  // The warning stands while the name is the one it was shown for; a new name is checked again on Create.
  var warned = function () { return similar.length > 0 && warnedFor === kind + ':' + nameNow(); };
  // the button and the line under the title name the same press
  var createLabel = function () { return warned() ? 'Create anyway' : 'Create client'; };
  var createSub = function () { return 'Nothing is made until you press ' + createLabel() + '.'; };
  var subLine = null;

  // Open asks the chat for that client's page. A chat app that cannot, or says no, gets the words to type.
  var ask = function (text) {
    var typeIt = function () { r.replace(next, ['To open it, type this in the chat: \\u201c' + text + '\\u201d']); };
    var capabilities = w.host && w.host.capabilities;
    if (!capabilities || !capabilities.message) { typeIt(); return Promise.resolve(); }
    return w.request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] }).then(function (result) {
      if (result && result.isError) typeIt();
      else r.replace(next, ['Sent to the chat: \\u201c' + text + '\\u201d']);
    }, typeIt);
  };
  var openWords = function (client) { return 'Show me the WealFlow client page for ' + client.name + ' (client id ' + client.id + ').'; };
  // #1406: a client's page opens here first, in place, through the page's own tool call; the sentence only if not
  var openClient = function (client, button) {
    var inPlace = window.wfInPlace;
    return (inPlace ? inPlace.open('wealflow_show_client', { client: client.id }, button) : Promise.reject()).catch(function () { return ask(openWords(client)); });
  };

  var create = function () {
    var out = {};
    fields().forEach(function (field) { out[field.key] = trim(typed[field.key]); });
    var seen = warned() ? similar.map(function (client) { return client.id; }) : [];
    return w.callTool('${NEW_CLIENT_SAVE_TOOL}', { clientKind: kind, client: JSON.stringify({ fields: out, seen: seen }) }).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || typeof data.created !== 'boolean') { say(w.textOf(result) || 'Nothing was made.'); return; }
      problems = {};
      (Array.isArray(data.problems) ? data.problems : []).forEach(function (item) { problems[item.field] = item.reason; });
      var message = typeof data.message === 'string' ? data.message : '';
      if (data.created === true && data.client) {
        made = data.client;
        say(message);
        focusNext = { made: true };
        draw();
        return;
      }
      if (Array.isArray(data.similar) && data.similar.length > 0) {
        similar = data.similar;
        similarNote = typeof data.note === 'string' ? data.note : '';
        warnedFor = kind + ':' + nameNow();
        focusNext = { similar: true };
      } else {
        focusNext = { problem: true };
      }
      say(message);
      draw();
    }, function (error) { say('Creating did not answer: ' + error.message + '. Nothing was made.'); });
  };

  var controlFor = function (field, id, noteId) {
    var attrs = { id: id, 'aria-describedby': noteId };
    if (field.kind === 'choice') {
      var options = [r.el('option', { text: 'Not set', attrs: { value: '' } })].concat((field.choices || []).map(function (choice) {
        return r.el('option', { text: choice, attrs: { value: choice } });
      }));
      var select = r.el('select', { attrs: attrs }, options);
      select.value = typed[field.key] || '';
      select.addEventListener('change', function () { typed[field.key] = select.value; });
      return select;
    }
    attrs.type = field.kind === 'email' ? 'email' : field.kind === 'phone' ? 'tel' : field.kind === 'date' ? 'date' : 'text';
    attrs.autocomplete = { firstName: 'given-name', lastName: 'family-name', companyName: 'organization', dateOfBirth: 'bday', email: 'email', phone: 'tel', city: 'address-level2' }[field.key] || 'off';
    if (field.kind === 'phone') attrs.inputmode = 'tel';
    if (field.kind === 'date') attrs.placeholder = 'YYYY-MM-DD';
    var input = r.el('input', { attrs: attrs });
    input.value = typed[field.key] || '';
    input.addEventListener('input', function () {
      var before = warned();
      typed[field.key] = input.value;
      // the button says what it does: Create anyway only while the warning is for this name
      if (createButton && before !== warned()) {
        createButton.textContent = createLabel();
        if (subLine) subLine.textContent = createSub();
      }
    });
    return input;
  };

  var fieldBox = function (field, controls) {
    var id = 'f-' + field.key;
    var label = r.el('label', { text: field.label + (field.required ? '' : ' (optional)'), attrs: canSave() ? { for: id } : {} });
    if (!canSave()) return r.el('div', { className: 'field' }, [label, r.el('p', { className: 'ro', text: trim(typed[field.key]) || 'Not set' })]);
    var noteId = 'n-' + field.key;
    var note = problems[field.key] ? r.el('p', { className: 'note bad', text: problems[field.key], attrs: { id: noteId } }) : null;
    var control = controlFor(field, id, note ? noteId : null);
    controls[field.key] = control;
    control.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); if (createButton) createButton.click(); }
    });
    return r.el('div', { className: 'field' }, [label, control, note]);
  };

  var similarPanel = function (opens) {
    if (similar.length === 0) return null;
    var rows = similar.map(function (client) {
      var open = r.el('button', { text: 'Open', attrs: { type: 'button', 'aria-label': 'Open ' + client.name + ', ' + client.note } });
      r.guard(open, function () { return openClient(client, open); });
      opens.push(open);
      return r.el('li', { attrs: { 'data-id': client.id } }, [
        r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: client.name }), r.el('div', { className: 'm', text: client.note })]),
        open,
      ]);
    });
    var words = [similarNote, canSave() ? 'Open one to check it, or press Create anyway. Nothing is merged.' : 'Open one to check it. Nothing is merged.'].filter(Boolean).join(' ');
    return r.el('section', { className: 'similar', attrs: { 'aria-label': 'Already in WealFlow' } }, [
      r.el('p', { className: 'say', text: words }),
      r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Clients with a similar name' } }, rows),
    ]);
  };

  var drawMade = function () {
    var open = r.el('button', { className: 'pri', text: 'Open client page', attrs: { type: 'button' } });
    r.guard(open, function () { return openClient(made, open); });
    var another = r.el('button', { text: 'Make another client', attrs: { type: 'button' }, onClick: function () { start({}); } });
    r.replace(page, [
      r.el('div', { className: 'head' }, [
        r.el('div', {}, [r.el('h1', { text: 'Created ' + made.name }), r.el('p', { className: 'sub', text: (made.kind === 'company' ? 'Company' : 'Person') + ' \\u00b7 made via chat' })]),
        r.el('div', { className: 'btns' }, [another, open]),
      ]),
      status,
      next,
    ]);
    open.focus();
  };

  var draw = function () {
    if (made) { drawMade(); return; }
    var controls = {};
    var opens = [];
    subLine = r.el('p', { className: 'sub', text: canSave() ? createSub() : ${JSON.stringify(NEW_CLIENT_SAVING_OFF_NOTE)} });
    var head = [r.el('h1', { text: 'New client' }), subLine];
    createButton = canSave() ? r.guard(r.el('button', { className: 'pri', text: createLabel(), attrs: { type: 'button' } }), create) : null;
    var kindPart;
    if (canSave()) {
      var select = r.el('select', { attrs: { id: 'f-kind' } }, [
        r.el('option', { text: 'Person', attrs: { value: 'person' } }),
        r.el('option', { text: 'Company', attrs: { value: 'company' } }),
      ]);
      select.value = kind;
      select.addEventListener('change', function () { kind = select.value === 'company' ? 'company' : 'person'; problems = {}; focusNext = { kind: true }; draw(); });
      controls.kind = select;
      kindPart = r.el('div', { className: 'field kind' }, [r.el('label', { text: 'Client type', attrs: { for: 'f-kind' } }), select]);
    } else {
      kindPart = r.el('div', { className: 'field kind' }, [r.el('label', { text: 'Client type' }), r.el('p', { className: 'ro', text: kind === 'company' ? 'Company' : 'Person' })]);
    }
    var grid = r.el('div', { className: 'grid' }, fields().map(function (field) { return fieldBox(field, controls); }));
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, head), createButton]),
      status,
      similarPanel(opens),
      next,
      kindPart,
      grid,
    ]);
    // Focus: the first box with a problem; the first Open of a new warning; the type picker after a change; on
    // opening, the first empty required box.
    var target = null;
    if (focusNext && focusNext.problem) fields().forEach(function (field) { if (!target && problems[field.key] && controls[field.key]) target = controls[field.key]; });
    if (!target && focusNext && focusNext.similar) target = opens[0] || null;
    if (!target && focusNext && focusNext.kind) target = controls.kind || null;
    if (!target && focusNext && focusNext.first) fields().forEach(function (field) { if (!target && field.required && trim(typed[field.key]) === '' && controls[field.key]) target = controls[field.key]; });
    focusNext = null;
    if (target && typeof target.focus === 'function') target.focus();
  };

  var load = function () {
    r.loading(page, 'Getting the form ready...');
    return w.callTool('${NEW_CLIENT_LOAD_TOOL}', { clientKind: kind, name: nameNow() }).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || !data.fields || !Array.isArray(data.fields.person)) { r.error(page, w.textOf(result) || 'The form could not be read.', load); return; }
      form = data;
      similar = Array.isArray(data.similar) ? data.similar : [];
      similarNote = typeof data.note === 'string' ? data.note : '';
      warnedFor = similar.length > 0 ? kind + ':' + nameNow() : null;
      focusNext = { first: true };
      draw();
    }, function (error) { r.error(page, 'The form could not be loaded: ' + error.message, load); });
  };

  var start = function (details) {
    typed = {};
    problems = {};
    similar = [];
    similarNote = '';
    warnedFor = null;
    made = null;
    say('');
    r.replace(next, []);
    Object.keys(details).forEach(function (key) { if (typeof details[key] === 'string') typed[key] = details[key]; });
    return load();
  };

  r.loading(page, 'Connecting to the chat app...');
  w.connect({ name: 'wealflow-new-client', version: '0.1.0' }).then(function () { return w.firstResult; }).then(function (result) {
    var data = (result && result.structuredContent) || {};
    if (result && result.isError) { r.error(page, w.textOf(result) || 'The page could not be opened.'); return; }
    if (typeof data.message === 'string') { r.error(page, data.message); return; }
    kind = data.clientKind === 'company' ? 'company' : 'person';
    proposed = data.proposed && typeof data.proposed === 'object' && data.proposed.details && typeof data.proposed.details === 'object' ? data.proposed.details : {};
    start(proposed);
  }, function (error) { r.error(page, 'Could not connect to the chat app: ' + error.message); });
})();`;

const text = (description: string): ToolInputProperty => ({ type: 'string', description });

const FIELD_INPUT: Record<string, ToolInputProperty> = {
  firstName: text('Optional: the first name (a person).'),
  lastName: text('Optional: the last name (a person).'),
  companyName: text('Optional: the company name (a company).'),
  dateOfBirth: text('Optional: the date of birth, YYYY-MM-DD (a person).'),
  taxYearEnd: text('Optional: the tax year end, YYYY-MM-DD (a company).'),
  email: text('Optional: the email (a person).'),
  phone: text('Optional: the phone number (a person).'),
  city: text('Optional: the city.'),
  province: text('Optional: the province, as two letters like BC (a company).'),
};
if (NEW_CLIENT_ARGS.some((key) => FIELD_INPUT[key] === undefined)) throw new Error('every field the opener takes is described');

const kindOf = (args: Record<string, unknown>): 'person' | 'company' => {
  const kind = args.clientKind;
  if (kind !== 'person' && kind !== 'company') throw new Error('Invalid argument "clientKind"');
  return kind;
};

const isOn = (env: Record<string, string | undefined>): boolean => env[PAGES_FLAG] === '1' || isDemoMode(env);

// #1325: a chat app that shows no pages can't make a client; it says so, and names any client of a similar name.
const newClientTextWithoutPage = (found: { similar: ReadonlyArray<{ name: string; note: string }> }): string => [
  found.similar.length === 0 ? '' : `Already in WealFlow with a similar name: ${found.similar.map((match) => `${match.name} (${match.note})`).join(', ')}.`,
  'This chat app shows no pages, so a client can\'t be made here; the advisor creates it in WealFlow.',
].filter((part) => part !== '').join(' ');

// #1406: what another page needs to open this one in place, and the page it opens
export const NEW_CLIENT_VIEW: PageShell = { section: 'New client', script: SCRIPT, css: CSS, opener: NEW_CLIENT_OPEN_TOOL, opens: () => [CLIENT_VIEW] };

export const NEW_CLIENT_PAGE: PageDefinition = {
  uri: NEW_CLIENT_PAGE_URI,
  name: 'WealFlow New client',
  description: 'Make a new person or company in the chat. A client of a similar name is shown first; nothing is made until the advisor presses Create client.',
  enabled: isOn,
  html: () => pageHtml(NEW_CLIENT_VIEW),
  opener: {
    name: NEW_CLIENT_OPEN_TOOL,
    description: 'Open the New client page to make a new person or company client. Pass what the advisor said (name, date of birth, '
      + 'email, phone, city; a company\'s name, tax year end, city, province) and the page opens with it filled in. WealFlow first '
      + 'shows any client already in it with a similar name; nothing is made until the advisor presses Create client there. '
      + 'Never merges or deletes. No SIN. Answers which fields were filled in, never the values.',
    inputSchema: {
      type: 'object',
      properties: {
        clientKind: text('person or company. Leave it out and a company name alone means a company, else a person.'),
        ...FIELD_INPUT,
      },
    },
    handler: async (args, context) => {
      const proposal = newProposalFrom(args);
      const demo = isEditDemo(context.config);
      const found = await similarClients(demo ? DEMO_CLIENT_SOURCE : clientSourceFor(context.config), nameOf(proposal.kind, proposal.details));
      return {
        text: newClientOpenText(proposal, found, demo ? 'demo' : 'not-connected'),
        textWithoutPage: newClientTextWithoutPage(found),
        data: { clientKind: proposal.kind, proposed: { details: proposal.details } },
      };
    },
  },
  pageTools: [
    {
      name: NEW_CLIENT_LOAD_TOOL,
      description: 'Reads the fields of the WealFlow New client page and the clients of a similar name. Page only.',
      inputSchema: {
        type: 'object',
        properties: { clientKind: text('person or company.'), name: text('The name typed so far, to look for clients of a similar name.') },
        required: ['clientKind'],
      },
      handler: async (args, context) => {
        const name = typeof args.name === 'string' ? args.name.slice(0, 300) : '';
        const form = await loadNewClientForm(context.config, kindOf(args), name);
        return { text: form.similar.length > 0 ? `New client page: ${form.note}` : 'New client page.', data: form };
      },
    },
    {
      name: NEW_CLIENT_SAVE_TOOL,
      description: 'Makes the client typed on the WealFlow New client page. Page only.',
      inputSchema: {
        type: 'object',
        properties: { clientKind: text('person or company.'), client: text('Set by the WealFlow page: the fields and the similar clients seen, as JSON.') },
        required: ['clientKind', 'client'],
      },
      handler: async (args, context) => {
        const kind = kindOf(args);
        const answer = await saveNewClient(context.config, kind, parseNewClient(args.client, kind));
        return { text: newClientSaveText(kind, answer), data: answer };
      },
    },
  ],
};
