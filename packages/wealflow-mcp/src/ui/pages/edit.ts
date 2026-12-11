import { isDemoMode } from '../../config.ts';
import { asksForSin } from '../../client-values.ts';
import {
  EDIT_SAVING_OFF_NOTE,
  editOpenText,
  editTextWithoutPage,
  editSaveText,
  loadEditForm,
  parseEditChanges,
  PROPOSAL_ARGS,
  proposalFrom,
  saveClientEdits,
  type EditScope,
  type ValueAsk,
} from '../../pages-data/edit.ts';
import { clientSourceFor, findOneClient, pickMessage, UUID } from '../../pages-data/client.ts';
import { notFoundAs, NO_LONGER_HERE } from '../../pages-data/wrong-kind.ts';
import type { ToolInputProperty } from '../../tools.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import type { PageDefinition } from '../registry.ts';

// #1309 Edit: change a client's details or fix a stored value, in the chat. The model may pass the change the advisor
// asked for; the page opens with it filled in, and nothing is saved until the advisor presses Save changes. Every saved
// change shows who made it and when ("Saved via chat"). No delete, merge or SIN action; nothing on the page navigates
// away. Demo mode changes only in-memory demo lists; with the CRM, saving answers that it isn't connected yet (#1293).
export const EDIT_PAGE_URI = 'ui://wealflow/edit';
export const EDIT_OPEN_TOOL = 'wealflow_edit_client';
export const EDIT_LOAD_TOOL = 'wealflow_edit_client_load';
export const EDIT_SAVE_TOOL = 'wealflow_edit_client_save';
const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';

const CSS = `
.edit-status { padding: 0 16px 12px; }
.edit-status:empty { display: none; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 4px 16px 16px; }
.grid .field { min-width: 0; }
.ro { font-size: 14px; overflow-wrap: anywhere; }
.note { font-size: 12px; color: var(--mute); margin: 4px 0 0; overflow-wrap: anywhere; }
.note.bad, .why { color: var(--warn); }
.why { font-size: 13px; margin: 4px 0 0; }
select { font: inherit; font-size: 16px; min-height: 40px; padding: 0 8px; border: 1px solid var(--edge); border-radius: 6px; background: var(--bg); color: var(--ink); width: 100%; }
select:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
.rows > li { align-items: flex-start; }
.code { font-weight: 600; margin-right: 6px; }
.side { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: flex-end; }
.amt { font-weight: 500; white-space: nowrap; }
.fix { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; flex: 1 1 100%; }
.fix .field { flex: 1 1 180px; max-width: 260px; }
.more { padding: 8px 16px 16px; }
.foot { padding: 12px 16px; border-top: 1px solid var(--line); }
@media (max-width: 600px) { .side { justify-content: flex-start; } }
`;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var w = window.wealflow;
  var page = document.getElementById('page');
  var scope = null;
  var ask = {};
  var proposed = { details: {} };
  var form = null;
  // what the boxes hold: detail key -> text; value id -> text, for each open value fix
  var typed = {};
  var fixes = {};
  // from the last save that was refused: field -> reason; fields changed by someone else since the page read them
  var problems = {};
  var changedNow = {};
  var showAll = false;
  var focusNext = null;
  var saveButton = null;
  var status = r.el('p', { className: 'sub edit-status', attrs: { role: 'status' } });
  var say = function (words) { r.replace(status, [words]); };
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
  var canSave = function () { return form && form.saving === 'demo'; };
  var details = function () { return form && Array.isArray(form.details) ? form.details : []; };
  var values = function () { return form && Array.isArray(form.values) ? form.values : []; };
  var trim = function (text) { return String(text === undefined || text === null ? '' : text).trim(); };
  var when = function (iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    var time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return date.toDateString() === new Date().toDateString() ? time + ' today' : time + ' ' + date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  var stampText = function (stamp) {
    return ['Saved via chat', stamp.by, when(stamp.at), 'was ' + (stamp.was ? stamp.was : 'not set')].filter(Boolean).join(' \\u00b7 ');
  };
  var lastChanged = function () {
    var times = details().concat(values()).map(function (item) { return item.stamp ? item.stamp.at : ''; }).filter(Boolean).sort();
    return times.length > 0 ? times[times.length - 1] : '';
  };

  // The boxes start from the client as read, with what the model proposed on top.
  // keepTyped (after a save refused because someone else changed a field): typed holds only the fields this advisor
  // changed; every other box takes what is stored now, never the old read or an earlier proposal.
  var fillFrom = function (keepTyped) {
    details().forEach(function (detail) {
      if (keepTyped) { if (!(detail.key in typed)) typed[detail.key] = detail.value; return; }
      var offer = proposed.details && typeof proposed.details[detail.key] === 'string' ? proposed.details[detail.key] : null;
      typed[detail.key] = offer !== null && canSave() && detail.hidden !== true ? offer : detail.value;
    });
    if (!keepTyped && canSave() && typeof proposed.value === 'string' && Array.isArray(form.match) && form.match.length === 1) {
      var target = values().filter(function (value) { return value.factId === form.match[0] && value.hidden !== true; })[0];
      if (target) fixes[target.factId] = proposed.value;
    }
  };

  var changes = function () {
    var out = { details: [], values: [] };
    details().forEach(function (detail) {
      if (detail.hidden === true) return;
      var now = trim(typed[detail.key]);
      if (now !== detail.value) out.details.push({ key: detail.key, was: detail.value, value: now });
    });
    values().forEach(function (value) {
      if (!(value.factId in fixes)) return;
      out.values.push({ factId: value.factId, was: value.was, value: trim(fixes[value.factId]) });
    });
    return out;
  };

  var save = function () {
    var list = changes();
    if (list.details.length + list.values.length === 0) { say('Nothing changed yet. Change a field, then save.'); return Promise.resolve(); }
    return w.callTool('${EDIT_SAVE_TOOL}', { clientKind: scope.clientKind, clientId: scope.clientId, changes: JSON.stringify(list) }).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || typeof data.saved !== 'boolean') { say(w.textOf(result) || 'Nothing was saved.'); return; }
      problems = {};
      changedNow = {};
      (Array.isArray(data.problems) ? data.problems : []).forEach(function (item) { problems[item.field] = item.reason; });
      (Array.isArray(data.changed) ? data.changed : []).forEach(function (field) { changedNow[field] = true; });
      var message = typeof data.message === 'string' ? data.message : '';
      if (data.saved === true) {
        fixes = {};
        typed = {};
        proposed = { details: {} };
        return reload(false, message, { save: true });
      }
      // changed by someone else: read again, keep only what this advisor changed, show what it reads now
      if (Object.keys(changedNow).length > 0) {
        var mine = {};
        details().forEach(function (detail) {
          if (detail.key in typed && trim(typed[detail.key]) !== detail.value) mine[detail.key] = typed[detail.key];
        });
        typed = mine;
        return reload(true, message, { problem: true });
      }
      say(message);
      focusNext = { problem: true };
      draw();
    }, function (error) { say('Saving did not answer: ' + error.message + '. Nothing was changed.'); });
  };

  var controlFor = function (detail, id, noteId) {
    var attrs = { id: id, 'aria-describedby': noteId };
    if (detail.kind === 'choice') {
      var options = [r.el('option', { text: 'Not set', attrs: { value: '' } })].concat((detail.choices || []).map(function (choice) {
        return r.el('option', { text: choice, attrs: { value: choice } });
      }));
      var select = r.el('select', { attrs: attrs }, options);
      select.value = typed[detail.key] || '';
      select.addEventListener('change', function () { typed[detail.key] = select.value; });
      return select;
    }
    attrs.type = detail.kind === 'email' ? 'email' : detail.kind === 'phone' ? 'tel' : detail.kind === 'date' ? 'date' : 'text';
    attrs.autocomplete = { firstName: 'given-name', lastName: 'family-name', companyName: 'organization', dateOfBirth: 'bday', email: 'email', phone: 'tel', address: 'street-address', city: 'address-level2' }[detail.key] || 'off';
    if (detail.kind === 'phone') attrs.inputmode = 'tel';
    if (detail.kind === 'date') attrs.placeholder = 'YYYY-MM-DD';
    var input = r.el('input', { attrs: attrs });
    input.value = typed[detail.key] || '';
    input.addEventListener('input', function () { typed[detail.key] = input.value; });
    return input;
  };

  var detailField = function (detail, controls) {
    var id = 'f-' + detail.key;
    var label = r.el('label', { text: detail.label + (detail.required ? '' : ' (optional)'), attrs: canSave() && detail.hidden !== true ? { for: id } : {} });
    if (detail.hidden === true) return r.el('div', { className: 'field' }, [label, r.el('p', { className: 'ro', text: 'Hidden: looks like a SIN. Change it in WealFlow.' })]);
    if (!canSave()) return r.el('div', { className: 'field' }, [label, r.el('p', { className: 'ro', text: detail.value || 'Not set' })]);
    var note = null;
    var noteId = 'n-' + detail.key;
    var now = trim(typed[detail.key]);
    if (problems[detail.key]) note = r.el('p', { className: 'note bad', text: problems[detail.key], attrs: { id: noteId } });
    else if (changedNow[detail.key]) note = r.el('p', { className: 'note bad', text: 'Someone changed this since you opened the page. It now reads ' + (detail.value || 'not set') + '. Your change is still in the box: save again to replace it.', attrs: { id: noteId } });
    else if (now !== detail.value) note = r.el('p', { className: 'note', text: 'Was ' + (detail.value || 'not set') + '. Not saved yet.', attrs: { id: noteId } });
    else if (detail.stamp) note = r.el('p', { className: 'note', text: stampText(detail.stamp), attrs: { id: noteId } });
    var control = controlFor(detail, id, note ? noteId : null);
    controls[detail.key] = control;
    control.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); if (saveButton) saveButton.click(); }
      // Escape puts the box back to what is saved
      if (event.key === 'Escape') { event.preventDefault(); typed[detail.key] = detail.value; delete problems[detail.key]; focusNext = { key: detail.key }; draw(); }
    });
    return r.el('div', { className: 'field' }, [label, control, note]);
  };

  var valueRow = function (value, controls) {
    var key = 'value:' + value.factId;
    var title = r.el('div', { className: 't' }, [value.code ? r.el('span', { className: 'code', text: value.code }) : null, value.name]);
    var where = r.el('div', { className: 'm', text: value.form });
    var side;
    var fix = null;
    if (value.hidden === true) {
      side = r.el('div', { className: 'side' }, [r.el('span', { className: 'amt', text: value.shown }), r.el('span', { className: 'm', text: 'Check this line in WealFlow.' })]);
    } else if (canSave() && value.factId in fixes) {
      var id = 'v-' + value.factId;
      var noteId = 'vn-' + value.factId;
      var input = r.el('input', { attrs: { id: id, type: 'text', autocomplete: 'off', inputmode: value.amount ? 'decimal' : null, 'aria-describedby': noteId } });
      input.value = fixes[value.factId];
      input.addEventListener('input', function () { fixes[value.factId] = input.value; });
      var cancel = r.el('button', { text: 'Cancel', attrs: { type: 'button' }, onClick: function () { delete fixes[value.factId]; delete problems[key]; delete changedNow[key]; focusNext = { fix: value.factId }; draw(); } });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); if (saveButton) saveButton.click(); }
        if (event.key === 'Escape') { event.preventDefault(); cancel.click(); }
      });
      var words = problems[key] ? problems[key]
        : changedNow[key] ? 'Someone changed this since you opened the page. It now reads ' + value.shown + '. Your value is still in the box: save again to replace it.'
          : 'Was ' + value.shown + (value.checked ? '' : ', still waiting for a check') + '. Not saved yet.';
      controls[key] = input;
      side = r.el('div', { className: 'fix' }, [
        r.el('div', { className: 'field' }, [r.el('label', { text: 'New value', attrs: { for: id } }), input, r.el('p', { className: problems[key] || changedNow[key] ? 'note bad' : 'note', text: words, attrs: { id: noteId } })]),
        r.el('div', { className: 'btns' }, [cancel]),
      ]);
    } else {
      fix = canSave() ? r.el('button', { text: 'Fix', attrs: { type: 'button', 'aria-label': 'Fix ' + (value.code ? value.code + ' ' : '') + value.name + ', ' + value.form }, onClick: function () { fixes[value.factId] = value.shown === 'Blank' ? '' : value.amount ? value.shown.replace(/^(-?)\\$/, '$1') : value.shown; focusNext = { key: key }; draw(); } }) : null;
      side = r.el('div', { className: 'side' }, [
        r.el('span', { className: 'amt', text: value.shown }),
        value.stamp ? r.el('span', { className: 'm', text: stampText(value.stamp) }) : null,
        fix,
      ]);
    }
    return { node: r.el('li', { attrs: { 'data-id': value.factId } }, [r.el('div', { className: 'grow' }, [title, where]), side]), fix: fix, id: value.factId };
  };

  var draw = function () {
    var controls = {};
    var kind = form.client.kind === 'company' ? 'Company' : 'Person';
    var last = lastChanged();
    var head = [r.el('h1', { text: 'Edit ' + form.client.name }), r.el('p', { className: 'sub', text: kind + (last ? ' \\u00b7 last changed via chat ' + when(last) : '') })];
    if (!canSave()) head.push(r.el('p', { className: 'sub', text: ${JSON.stringify(EDIT_SAVING_OFF_NOTE)} }));
    saveButton = canSave() ? r.guard(r.el('button', { className: 'pri', text: 'Save changes', attrs: { type: 'button' } }), save) : null;
    var grid = r.el('div', { className: 'grid' }, details().map(function (detail) { return detailField(detail, controls); }));
    var all = values();
    var matched = Array.isArray(form.match) ? form.match : [];
    var shown = showAll || !canSave() ? all : all.filter(function (value) { return value.factId in fixes || matched.indexOf(value.factId) !== -1 || value.stamp; });
    var built = shown.map(function (value) { return valueRow(value, controls); });
    var valuePart = [r.el('p', { className: 'lbl', text: 'Values' })];
    if (all.length === 0) valuePart.push(r.el('p', { className: 'm more', text: form.client.kind === 'company' ? 'No T2 values read yet.' : 'No T1 or notice values read yet.' }));
    else {
      if (built.length > 0) valuePart.push(r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Values' } }, built.map(function (one) { return one.node; })));
      if (shown.length < all.length) {
        valuePart.push(r.el('div', { className: 'more' }, [r.el('button', { text: built.length === 0 ? 'Fix a value' : 'Show all ' + all.length + ' values', attrs: { type: 'button' }, onClick: function () { showAll = true; focusNext = { first: true }; draw(); } })]));
      }
    }
    var notes = (Array.isArray(form.notes) ? form.notes : []).map(function (note) { return r.el('p', { className: 'm foot', text: note }); });
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, head), saveButton]),
      status,
      r.el('p', { className: 'lbl', text: 'Details' }),
      grid,
    ].concat(valuePart).concat(notes));
    // Focus: the first box with a problem or a change by someone else; the box Escape reset; an opened fix; after
    // Cancel, its Fix; after a save, Save changes.
    var target = null;
    var order = details().map(function (detail) { return detail.key; }).concat(values().map(function (value) { return 'value:' + value.factId; }));
    if (focusNext && focusNext.problem) order.forEach(function (key) { if (!target && (problems[key] || changedNow[key]) && controls[key]) target = controls[key]; });
    if (!target && focusNext && focusNext.key) target = controls[focusNext.key] || null;
    if (!target && focusNext && focusNext.fix) built.forEach(function (one) { if (one.id === focusNext.fix) target = one.fix; });
    if (!target && focusNext && focusNext.first && built.length > 0) target = built[0].fix || controls['value:' + built[0].id] || null;
    if (!target && focusNext && focusNext.save) target = saveButton;
    if (!target && !focusNext) {
      // on opening: the first box the model filled in
      Object.keys(fixes).forEach(function (id) { if (!target) target = controls['value:' + id] || null; });
      details().forEach(function (detail) { if (!target && trim(typed[detail.key]) !== detail.value) target = controls[detail.key] || null; });
    }
    focusNext = null;
    if (target && typeof target.focus === 'function') target.focus();
  };

  var loadArgs = function () {
    var args = { clientKind: scope.clientKind, clientId: scope.clientId };
    ['line', 'form', 'year'].forEach(function (key) { if (typeof ask[key] === 'string') args[key] = ask[key]; });
    return args;
  };

  var reload = function (keepTyped, message, focus) {
    return w.callTool('${EDIT_LOAD_TOOL}', loadArgs()).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || !data.client || !Array.isArray(data.details)) { r.error(page, w.textOf(result) || 'The client could not be read.', load); return; }
      form = data;
      fillFrom(keepTyped);
      say(message || '');
      focusNext = focus || null;
      draw();
    }, function (error) { r.error(page, 'The client could not be loaded: ' + error.message, load); });
  };

  var load = function () {
    r.loading(page, 'Loading the client...');
    typed = {};
    fixes = {};
    problems = {};
    changedNow = {};
    return reload(false, '', null);
  };

  r.loading(page, 'Connecting to the chat app...');
  w.connect({ name: 'wealflow-edit', version: '0.1.0' }).then(function () { return w.firstResult; }).then(function (result) {
    var data = (result && result.structuredContent) || {};
    if (result && result.isError) { r.error(page, w.textOf(result) || 'The client could not be opened.'); return; }
    if (typeof data.message === 'string') { r.error(page, data.message); return; }
    if (typeof data.clientId !== 'string' || typeof data.clientKind !== 'string') { r.error(page, 'WealFlow sent no client. Ask again in the chat.'); return; }
    scope = { clientKind: data.clientKind, clientId: data.clientId };
    if (data.ask && typeof data.ask === 'object') ask = data.ask;
    if (data.proposed && typeof data.proposed === 'object') proposed = { details: data.proposed.details || {}, value: data.proposed.value };
    load();
  }, function (error) { r.error(page, 'Could not connect to the chat app: ' + error.message); });
})();`;

const text = (description: string): ToolInputProperty => ({ type: 'string', description });

const SCOPE_INPUT = {
  clientKind: text('person or company, as the opener answered.'),
  clientId: text('The client id, as the opener answered.'),
};
const ASK_INPUT = {
  line: text('Optional: the line of a stored value to fix, as its code (15000) or its name (total income).'),
  form: text('Optional: the form of that value: T1, NOA or T2.'),
  year: text('Optional: the tax year of that value, like 2024.'),
};

const DETAIL_INPUT: Record<string, ToolInputProperty> = {
  firstName: text('Optional: the new first name (a person).'),
  lastName: text('Optional: the new last name (a person).'),
  companyName: text('Optional: the new company name (a company).'),
  dateOfBirth: text('Optional: the new date of birth, YYYY-MM-DD (a person).'),
  taxYearEnd: text('Optional: the new tax year end, YYYY-MM-DD (a company).'),
  maritalStatus: text('Optional: Married, Living common-law, Widowed, Divorced, Separated or Single (a person).'),
  email: text('Optional: the new email (a person).'),
  phone: text('Optional: the new phone number (a person).'),
  address: text('Optional: the new street address.'),
  city: text('Optional: the new city.'),
  province: text('Optional: the province, as two letters like BC (a company).'),
};
if (PROPOSAL_ARGS.some((key) => DETAIL_INPUT[key] === undefined)) throw new Error('every detail the opener takes is described');

const scopeOf = (args: Record<string, unknown>): EditScope => {
  const { clientKind: kind, clientId: id } = args;
  if ((kind !== 'person' && kind !== 'company') || typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid arguments "clientKind" and "clientId"');
  return { kind, id: id.toLowerCase() };
};

const askOf = (args: Record<string, unknown>): ValueAsk => {
  const ask: ValueAsk = {};
  for (const key of ['line', 'form', 'year'] as const) {
    const value = args[key];
    if (typeof value === 'string' && value.trim() !== '') ask[key] = value.trim().slice(0, 60);
  }
  return ask;
};

const isOn = (env: Record<string, string | undefined>): boolean => env[PAGES_FLAG] === '1' || isDemoMode(env);

// #1366: the client an Edit key is for, as "person:<id>"; '' when the words do not name one.
export const EDIT_OTHER_CLIENT = 'This page was opened for another client; open Edit again.';
const subjectOf = (kind: unknown, id: unknown): string =>
  ((kind === 'person' || kind === 'company') && typeof id === 'string' && UUID.test(id) ? `${kind}:${id.toLowerCase()}` : '');

// #1380: "change wei's SIN": a SIN asked for as the line to fix is answered plainly; the page never offers to pick it.
export const EDIT_SIN_ASKED = 'A SIN is never shown or changed from the chat, so nothing was filled in for it. The advisor changes a SIN in WealFlow. '
  + 'For any other change, open Edit again without the SIN.';
const sinAsked = (args: Record<string, unknown>): boolean => [args.line, args.form].some((said) => typeof said === 'string' && asksForSin(said));

// #1406: what another page needs to open this one in place
export const EDIT_VIEW: PageShell = { section: 'Edit', script: SCRIPT, css: CSS, opener: EDIT_OPEN_TOOL };

export const EDIT_PAGE: PageDefinition = {
  uri: EDIT_PAGE_URI,
  name: 'WealFlow Edit',
  description: "Change a client's details or fix a stored value, in the chat. Nothing saves until the advisor presses Save changes.",
  enabled: isOn,
  html: () => pageHtml(EDIT_VIEW),
  opener: {
    name: EDIT_OPEN_TOOL,
    description: "Open the Edit page for one client (rename them, change their date of birth, marital status, email, phone or address; "
      + 'a company\'s name, address or tax year end), or to fix a stored value (a key T1, NOA or T2 line). Pass the change the advisor '
      + 'asked for and the page opens with it filled in; nothing is saved until the advisor presses Save changes there. '
      + 'No delete, merge or SIN changes. Answers which fields were filled in, never the values on file.',
    inputSchema: {
      type: 'object',
      properties: {
        client: text("The client's name, part of it, or the client id."),
        ...DETAIL_INPUT,
        ...ASK_INPUT,
        value: text('Optional: the right value for that line, like 79590.'),
      },
      required: ['client'],
    },
    handler: async (args, context) => {
      const asked = typeof args.client === 'string' ? args.client.trim() : '';
      if (asked === '') throw new Error('Missing or invalid argument "client"');
      if (sinAsked(args)) return { text: EDIT_SIN_ASKED, data: { message: EDIT_SIN_ASKED } };
      const found = await findOneClient(clientSourceFor(context.config), asked);
      if (found.found === 'none') return { text: found.message, data: { message: found.message } };
      if (found.found === 'pick') {
        const message = pickMessage(found);
        return { text: message, data: { message } };
      }
      const scope: EditScope = { kind: found.kind, id: String(found.record.id).toLowerCase() };
      const proposal = proposalFrom(args, scope.kind);
      const form = await loadEditForm(context.config, scope, proposal.ask);
      if (form === undefined) return { text: NO_LONGER_HERE, data: { message: NO_LONGER_HERE } };
      return {
        text: editOpenText(form, proposal),
        textWithoutPage: editTextWithoutPage(form, proposal),
        data: {
          clientKind: scope.kind,
          clientId: scope.id,
          ask: proposal.ask,
          proposed: { details: proposal.details, ...(proposal.value === undefined ? {} : { value: proposal.value }) },
        },
      };
    },
  },
  // #1366: a save is only for the client the page was opened for; #1372: so is the load
  keySubject: {
    tools: [EDIT_LOAD_TOOL, EDIT_SAVE_TOOL],
    opened: (data) => (data === undefined ? undefined : subjectOf(data.clientKind, data.clientId)),
    asked: (args) => subjectOf(args.clientKind, args.clientId),
    refused: EDIT_OTHER_CLIENT,
  },
  pageTools: [
    {
      name: EDIT_LOAD_TOOL,
      description: "Reads the client's details and values the WealFlow Edit page shows. Page only.",
      inputSchema: { type: 'object', properties: { ...SCOPE_INPUT, ...ASK_INPUT }, required: ['clientKind', 'clientId'] },
      handler: async (args, context) => {
        const scope = scopeOf(args);
        const form = await loadEditForm(context.config, scope, askOf(args));
        // #1345: a company asked for as a person (or the other way round) says what it is and how to open it
        if (form === undefined) throw new Error(await notFoundAs(clientSourceFor(context.config), scope.kind, scope.id, 'edit'));
        return { text: `Edit page for ${form.client.name}.`, data: form };
      },
    },
    {
      name: EDIT_SAVE_TOOL,
      description: 'Saves the changes made on the WealFlow Edit page. Page only.',
      inputSchema: {
        type: 'object',
        properties: { ...SCOPE_INPUT, changes: text('Set by the WealFlow page: the changes as JSON.') },
        required: ['clientKind', 'clientId', 'changes'],
      },
      handler: async (args, context) => {
        const scope = scopeOf(args);
        const answer = await saveClientEdits(context.config, scope, parseEditChanges(args.changes, scope.kind));
        return { text: editSaveText(answer), data: answer };
      },
    },
  ],
};
