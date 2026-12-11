import type { WealFlowConfig } from '../../config.ts';
import { isDemoMode } from '../../config.ts';
import {
  checkSummary,
  checkSummaryWithoutPage,
  keepCheckListForPage,
  loadCheckList,
  parseDecisions,
  rejectOnPage,
  SAVING_OFF_NOTE,
  saveCheckDecisions,
  takeCheckListForPage,
  type CheckScope,
} from '../../pages-data/check.ts';
import { clientName, clientSourceFor, findOneClient, pickMessage, UUID } from '../../pages-data/client.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import type { PageDefinition } from '../registry.ts';

// #1296 Check values: the lines WealFlow was unsure about, in the chat. Only the open lines Check answers shows; each
// row is code + name + value, a line's two years in one row. Approve per row, Approve all for the rows with no reason,
// Fix in the row, and (#1369) Reject in the row: it asks first, and only Confirm reject saves. "Reject that line" in the
// chat opens the page with that question already showing. Nothing on the page navigates away and no page image is
// shown. Demo mode changes only an in-memory list; with the CRM, saving answers that it isn't connected yet (#1293).
export const CHECK_PAGE_URI = 'ui://wealflow/check';
export const CHECK_OPEN_TOOL = 'wealflow_check_values';
export const CHECK_LOAD_TOOL = 'wealflow_check_values_load';
export const CHECK_SAVE_TOOL = 'wealflow_check_values_save';
export const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';

const CSS = `
.chk-status { padding: 0 16px 12px; }
.chk-status:empty { display: none; }
.rows > li { align-items: flex-start; }
.code { font-weight: 600; margin-right: 6px; }
.why { color: var(--warn); font-size: 13px; margin-top: 4px; }
.vals { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: 0 1 auto; padding-top: 1px; }
.v { display: flex; gap: 8px; align-items: baseline; justify-content: flex-end; white-space: nowrap; }
.yr { color: var(--mute); font-size: 12px; }
.amt { font-weight: 500; }
.side { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: flex-end; }
.fix { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; flex: 1 1 100%; }
.fix .field { flex: 1 1 160px; max-width: 240px; }
.note { padding: 12px 16px; border-top: 1px solid var(--line); }
.ask { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: flex-end; flex: 1 1 100%; }
.ask p { font-weight: 500; }
button.bad { color: var(--bad); border-color: var(--bad); }
.pill.off { background: var(--soft); color: var(--mute); }
.pill:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
@media (max-width: 600px) { .vals { align-items: flex-start; } .v { justify-content: flex-start; } .side, .ask { justify-content: flex-start; } }
`;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var w = window.wealflow;
  var page = document.getElementById('page');
  var scope = {};
  var list = null;
  // rows decided on this page: id -> { how, at }
  var decided = {};
  var fixing = null;
  // the row whose Reject waits for Confirm reject or Cancel: { id: rowId, facts: the values asked about, or null for all }
  var rejecting = null;
  // #1369: the question the opener asked the page to show first ("reject that line" in the chat)
  var askFirst = null;
  // where focus goes after the next draw: { after: rowId } (the next row's first button), { fix: rowId }, { reject: rowId }
  // or { done: rowId } (the row's Rejected tag)
  var focusNext = null;
  var status = r.el('p', { className: 'sub chk-status', attrs: { role: 'status' } });
  var say = function (words) { r.replace(status, [words]); };
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
  var clock = function () { return new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); };
  var rows = function () { return list && Array.isArray(list.rows) ? list.rows : []; };
  var years = function (row) { return Array.isArray(row.years) ? row.years : []; };
  var openYears = function (row) { return years(row).filter(function (year) { return year.open === true; }); };
  var isOpen = function (row) { return !decided[row.id] && openYears(row).length > 0; };
  var canSave = function () { return list && list.saving === 'demo'; };
  var canDecide = function (row) { return canSave() && isOpen(row) && row.hidden !== true; };
  // Approve takes the value as read: a value with nothing read (#1220) is fixed, never approved.
  var canApprove = function (row) { return canDecide(row) && row.empty !== true; };

  // One call for every decision, with the page's client (#1372); the server answers what it saved, or why nothing was.
  var save = function (decisions, what, after, done) {
    return w.callTool('${CHECK_SAVE_TOOL}', Object.assign({}, scope, { decisions: JSON.stringify(decisions) })).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || data.saved !== true || !Array.isArray(data.decided)) {
        say((data && data.message) || w.textOf(result) || 'Nothing was saved.');
        return;
      }
      var at = clock();
      var byFact = {};
      data.decided.forEach(function (value) { byFact[value.factId] = value; });
      rows().forEach(function (row) {
        var mine = years(row).filter(function (year) { return byFact[year.factId]; });
        if (mine.length === 0) return;
        var changed = mine.some(function (year) { return byFact[year.factId].how === 'changed'; });
        var rejected = mine.some(function (year) { return byFact[year.factId].how === 'rejected'; });
        decided[row.id] = { how: changed ? 'Changed' : rejected ? 'Rejected' : 'Approved', at: at };
        mine.forEach(function (year) { year.value = byFact[year.factId].value; year.open = false; });
      });
      fixing = null;
      rejecting = null;
      focusNext = done ? { done: after } : { after: after || null };
      say([typeof data.message === 'string' ? data.message : '', what].filter(Boolean).join(' '));
      draw();
    }, function (error) { say('Saving did not answer: ' + error.message + '. Nothing was changed.'); });
  };

  var approve = function (row) {
    return save(openYears(row).map(function (year) { return { factId: year.factId, action: 'approve' }; }), '', row.id);
  };

  // Reject asks first: the row shows the question with Confirm reject and Cancel; only Confirm reject saves. Asked from
  // the chat for one year of a two-year line, it asks about that value only. #1373: when that value is no longer
  // waiting (decided since), the question asks about the row's other open value and says why it changed.
  var rejectAsk = function (row) {
    var asked = rejecting && rejecting.facts;
    var targets = openYears(row).filter(function (year) { return !asked || asked.indexOf(year.factId) >= 0; });
    var changed = '';
    if (targets.length === 0) {
      targets = openYears(row);
      var gone = years(row).filter(function (year) { return asked && asked.indexOf(year.factId) >= 0; })[0];
      changed = 'The ' + (gone && gone.year ? gone.year + ' ' : '') + 'value named in the chat is no longer waiting. ';
    }
    var count = targets.length;
    var one = years(row).length > 1 && targets[0].year ? 'Reject the ' + targets[0].year + ' value?' : 'Reject this value?';
    var question = changed + (count > 1 ? 'Reject these ' + count + ' values? They will not be used anywhere.' : one + ' It will not be used anywhere.');
    var confirm = r.guard(r.el('button', { className: 'bad', text: 'Confirm reject', attrs: { type: 'button' } }), function () {
      return save(targets.map(function (year) { return { factId: year.factId, action: 'reject' }; }), '', row.id, true);
    });
    var cancel = r.el('button', { text: 'Cancel', attrs: { type: 'button' }, onClick: function () { rejecting = null; focusNext = { reject: row.id }; say(''); draw(); } });
    [confirm, cancel].forEach(function (button) {
      button.addEventListener('keydown', function (event) { if (event.key === 'Escape') { event.preventDefault(); cancel.click(); } });
    });
    return { node: r.el('div', { className: 'ask', attrs: { role: 'group', 'aria-label': question } }, [r.el('p', { text: question, attrs: { 'aria-hidden': 'true' } }), r.el('div', { className: 'btns' }, [confirm, cancel])]), first: cancel };
  };

  var valueCell = function (row) {
    var named = years(row).length > 1;
    return r.el('div', { className: 'vals' }, years(row).map(function (year) {
      return r.el('div', { className: 'v' }, [
        named || year.year ? r.el('span', { className: 'yr', text: year.year || '' }) : null,
        r.el('span', { className: 'amt', text: year.value }),
      ]);
    }));
  };

  var fixForm = function (row) {
    var inputs = openYears(row).map(function (year) {
      var id = 'fix-' + year.factId;
      var attrs = { id: id, type: 'text', autocomplete: 'off', value: year.empty === true ? '' : String(year.value || '').replace(/^-?\\$/, function (sign) { return sign.charAt(0) === '-' ? '-' : ''; }) };
      if (year.amount === true) attrs.inputmode = 'decimal';
      var input = r.el('input', { attrs: attrs });
      var label = (year.year ? year.year + ' ' : '') + 'value';
      return { year: year, input: input, node: r.el('div', { className: 'field' }, [r.el('label', { text: label.charAt(0).toUpperCase() + label.slice(1), attrs: { for: id } }), input]) };
    });
    var saveButton = r.guard(r.el('button', { text: 'Save', attrs: { type: 'button' } }), function () {
      var decisions = inputs.map(function (item) { return { factId: item.year.factId, action: 'edit', value: String(item.input.value || '').trim() }; });
      if (decisions.some(function (item) { return item.value === ''; })) { say('Type a value to save, or press Cancel.'); return Promise.resolve(); }
      return save(decisions, '', row.id);
    });
    var cancel = r.el('button', { text: 'Cancel', attrs: { type: 'button' }, onClick: function () { fixing = null; focusNext = { fix: row.id }; say(''); draw(); } });
    // Enter saves, Escape cancels, from any box of the row.
    inputs.forEach(function (item) {
      item.input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); saveButton.click(); }
        if (event.key === 'Escape') { event.preventDefault(); cancel.click(); }
      });
    });
    return { node: r.el('div', { className: 'fix' }, inputs.map(function (item) { return item.node; }).concat([r.el('div', { className: 'btns' }, [saveButton, cancel])])), first: inputs.length > 0 ? inputs[0].input : null };
  };

  var item = function (row) {
    var title = r.el('div', { className: 't' }, [row.code ? r.el('span', { className: 'code', text: row.code }) : null, row.name]);
    var where = r.el('div', { className: 'm', text: [row.client, row.document].filter(Boolean).join(' \\u00b7 ') });
    var why = row.reason && isOpen(row) ? r.el('p', { className: 'why', text: row.reason }) : null;
    var side;
    var focus = null;
    var first = null;
    var fixButton = null;
    var rejectButton = null;
    var tag = null;
    if (decided[row.id]) {
      // tabindex -1: focus lands here after Confirm reject, so the advisor hears what happened to this row
      tag = r.el('span', { className: decided[row.id].how === 'Rejected' ? 'pill off' : 'pill ok', text: decided[row.id].how + ' \\u00b7 ' + decided[row.id].at, attrs: { tabindex: '-1' } });
      side = r.el('div', { className: 'side' }, [valueCell(row), tag]);
    } else if (row.hidden === true && isOpen(row)) {
      side = r.el('div', { className: 'side' }, [valueCell(row), r.el('span', { className: 'm', text: 'Check this line in WealFlow.' })]);
    } else if (fixing === row.id && canDecide(row)) {
      var form = fixForm(row);
      side = form.node;
      focus = form.first;
    } else if (rejecting && rejecting.id === row.id && canDecide(row)) {
      var ask = rejectAsk(row);
      side = r.el('div', { className: 'side' }, [valueCell(row), ask.node]);
      focus = ask.first;
    } else if (canDecide(row)) {
      var approveButton = canApprove(row) ? r.guard(r.el('button', { text: 'Approve', attrs: { type: 'button' } }), function () { return approve(row); }) : null;
      fixButton = r.el('button', { text: 'Fix', attrs: { type: 'button' }, onClick: function () { fixing = row.id; rejecting = null; say(''); draw(); } });
      rejectButton = r.el('button', { text: 'Reject', attrs: { type: 'button' }, onClick: function () { rejecting = { id: row.id, facts: null }; fixing = null; say(''); draw(); } });
      first = approveButton || fixButton;
      side = r.el('div', { className: 'side' }, [valueCell(row), r.el('div', { className: 'btns' }, [approveButton, fixButton, rejectButton])]);
    } else {
      side = r.el('div', { className: 'side' }, [valueCell(row)]);
    }
    return { row: row, node: r.el('li', { attrs: { 'data-id': row.id } }, [r.el('div', { className: 'grow' }, [title, where, why]), side]), focus: focus, first: first, fix: fixButton, reject: rejectButton, tag: tag };
  };

  // Rows Approve all leaves for one by one, said before anything is pressed.
  var onTheirOwn = function (open) {
    var held = open.filter(function (row) { return row.hidden !== true && row.held === true; }).length;
    var empty = open.filter(function (row) { return row.hidden !== true && row.held !== true && row.empty === true; }).length;
    var hidden = open.filter(function (row) { return row.hidden === true; }).length;
    var total = held + empty + hidden;
    if (total === 0) return '';
    var parts = [];
    if (held > 0) parts.push(held + ' with a reason');
    if (empty > 0) parts.push(empty + ' with no value read');
    if (hidden > 0) parts.push(hidden + ' to check in WealFlow');
    if (parts.length === 1) {
      var kind = held > 0 ? 'with a reason' : empty > 0 ? 'with no value read' : 'to check in WealFlow';
      return plural(total, 'line ' + kind + ' is', 'lines ' + kind + ' are') + ' decided on ' + (total === 1 ? 'its own.' : 'their own.');
    }
    return plural(total, 'line is', 'lines are') + ' decided on their own: ' + parts.join(', ') + '.';
  };

  var draw = function () {
    var open = rows().filter(isOpen);
    // #1369 review: a row whose Fix box or reject question is open is being decided on its own: never in Approve all
    var busy = function (row) { return fixing === row.id || (rejecting !== null && rejecting.id === row.id); };
    var ready = open.filter(function (row) { return canApprove(row) && row.held !== true && !busy(row); });
    var left = open.length - ready.length;
    var head = [r.el('h1', { text: 'Check values' }), r.el('p', { className: 'sub', text: (list.client ? list.client + ' \\u00b7 ' : '') + (open.length === 0 ? 'Nothing left to check' : plural(open.length, 'line to check', 'lines to check')) })];
    if (!canSave()) head.push(r.el('p', { className: 'sub', text: ${JSON.stringify(SAVING_OFF_NOTE)} }));
    else if (open.length > 0) {
      var own = onTheirOwn(open);
      if (own) head.push(r.el('p', { className: 'sub', text: own }));
    }
    var all = null;
    if (ready.length > 0) {
      all = r.guard(r.el('button', { className: 'pri', text: left === 0 ? 'Approve all' : 'Approve ' + plural(ready.length, 'line', 'lines'), attrs: { type: 'button' } }), function () {
        var decisions = [];
        ready.forEach(function (row) { openYears(row).forEach(function (year) { decisions.push({ factId: year.factId, action: 'approve' }); }); });
        return save(decisions, left === 0 ? '' : plural(left, 'line is', 'lines are') + ' left for you to decide one by one.', null);
      });
    }
    var notes = (Array.isArray(list.notes) ? list.notes : []).map(function (note) { return r.el('p', { className: 'm note', text: note }); });
    if (rows().length === 0) {
      var region = r.el('div', { className: 'rows' });
      r.replace(page, [r.el('div', { className: 'head' }, [r.el('div', {}, head)]), region].concat(notes));
      r.empty(region, 'Nothing to check right now. Lines WealFlow is unsure about show here.', r.el('button', { text: 'Refresh', attrs: { type: 'button' }, onClick: load }));
      return;
    }
    var built = rows().map(item);
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, head), all]),
      status,
      r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Lines to check' } }, built.map(function (one) { return one.node; })),
    ].concat(notes));
    // Focus: the open Fix box; else after a save the next row's first button (or Approve all); after Cancel, its Fix.
    var target = null;
    built.forEach(function (one) { if (one.focus) target = one.focus; });
    if (!target && focusNext && focusNext.fix) built.forEach(function (one) { if (one.row.id === focusNext.fix) target = one.fix; });
    if (!target && focusNext && focusNext.reject) built.forEach(function (one) { if (one.row.id === focusNext.reject) target = one.reject; });
    if (!target && focusNext && focusNext.done) built.forEach(function (one) { if (one.row.id === focusNext.done) target = one.tag; });
    if (!target && focusNext && 'after' in focusNext) {
      var start = 0;
      built.forEach(function (one, index) { if (one.row.id === focusNext.after) start = index + 1; });
      var later = built.slice(start).concat(built.slice(0, start)).filter(function (one) { return one.first; });
      target = later.length > 0 ? later[0].first : all;
    }
    focusNext = null;
    if (target && typeof target.focus === 'function') target.focus();
  };

  var load = function () {
    r.loading(page, 'Loading the lines to check...');
    return w.callTool('${CHECK_LOAD_TOOL}', scope).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || !Array.isArray(data.rows)) { r.error(page, w.textOf(result) || 'The lines to check could not be read.', load); return; }
      list = data;
      decided = {};
      fixing = null;
      rejecting = null;
      // the opener's question shows once, on the first load, and only on a row that can still be decided
      var asked = askFirst && rows().filter(function (row) { return row.id === askFirst.row; })[0];
      if (asked && canDecide(asked)) rejecting = { id: asked.id, facts: askFirst.facts };
      askFirst = null;
      focusNext = null;
      say('');
      draw();
    }, function (error) { r.error(page, 'The lines to check could not be loaded: ' + error.message, load); });
  };

  r.loading(page, 'Connecting to the chat app...');
  w.connect({ name: 'wealflow-check', version: '0.1.0' }).then(function () { return w.firstResult; }).then(function (result) {
    var data = (result && result.structuredContent) || {};
    if (result && result.isError) { r.error(page, w.textOf(result) || 'The list could not be opened.'); return; }
    if (typeof data.message === 'string') { r.error(page, data.message); return; }
    if (typeof data.clientId === 'string' && typeof data.clientKind === 'string') scope = { clientKind: data.clientKind, clientId: data.clientId };
    if (data.reject && typeof data.reject.row === 'string' && Array.isArray(data.reject.facts)) askFirst = data.reject;
    load();
  }, function (error) { r.error(page, 'Could not connect to the chat app: ' + error.message); });
})();`;

const SCOPE_INPUT = {
  clientKind: { type: 'string' as const, description: 'person or company, as the opener answered. Leave out for every client.' },
  clientId: { type: 'string' as const, description: 'The client id, as the opener answered. Leave out for every client.' },
};

// The page's own scope: both or neither, a real kind and a UUID.
const scopeOf = (args: Record<string, unknown>): CheckScope | undefined => {
  const { clientKind: kind, clientId: id } = args;
  if (kind === undefined && id === undefined) return undefined;
  if ((kind !== 'person' && kind !== 'company') || typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid arguments "clientKind" and "clientId"');
  return { kind, id: id.toLowerCase() };
};

const isOn = (env: Record<string, string | undefined>): boolean => env[PAGES_FLAG] === '1' || isDemoMode(env);

// #1372: the client a Check values key is for, as "person:<id>"; "all" for a page opened for every client; '' when the
// opener found no one client (and for words that name none). The page sends its client back on every load and save.
export const CHECK_OTHER_CLIENT = 'This page was opened for another client; open Check values again.';
const subjectOf = (kind: unknown, id: unknown): string => {
  if (kind === undefined && id === undefined) return 'all';
  return (kind === 'person' || kind === 'company') && typeof id === 'string' && UUID.test(id) ? `${kind}:${id.toLowerCase()}` : '';
};

// The client the opener was asked for, if any. Several or none answer in words, never a guess.
type Opened = { scope?: CheckScope; client?: string; message?: string };
const openFor = async (config: WealFlowConfig, asked: unknown): Promise<Opened> => {
  const words = typeof asked === 'string' ? asked.trim() : '';
  if (words === '') return {};
  const found = await findOneClient(clientSourceFor(config), words);
  if (found.found === 'none') return { message: found.message };
  if (found.found === 'pick') return { message: pickMessage(found) };
  const id = String(found.record.id).toLowerCase();
  return { scope: { kind: found.kind, id }, client: clientName(found.kind, found.record) };
};

// #1406: what another page needs to open this one in place
export const CHECK_VIEW: PageShell = { section: 'Check values', script: SCRIPT, css: CSS, opener: CHECK_OPEN_TOOL };

export const CHECK_PAGE: PageDefinition = {
  uri: CHECK_PAGE_URI,
  name: 'WealFlow Check values',
  description: 'The lines WealFlow was unsure about, to approve, fix or reject in the chat.',
  enabled: isOn,
  html: () => pageHtml(CHECK_VIEW),
  opener: {
    name: CHECK_OPEN_TOOL,
    description: 'Open Check answers in the chat (the Check values page): the lines to check, which WealFlow was unsure about, as code, name '
      + 'and value, for the advisor to approve, fix or reject there. Optional client: a name or client id; leave out for every client. '
      + 'When the advisor says "reject that line", also give line (and year or form when it waits on two): the page opens with the reject '
      + 'question showing for that value, and only the advisor\'s Confirm reject on the page rejects it. Answers counts only.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: 'Optional: a client name, part of one, or a client id.' },
        line: { type: 'string', description: 'Optional, to reject: the line code, such as 15000, or its name.' },
        year: { type: 'string', description: 'Optional, to reject: the tax year, such as 2025, when the line waits for two years.' },
        form: { type: 'string', description: 'Optional, to reject: the form, such as T1 or NOA, when the line waits on two forms.' },
      },
    },
    // The model is told counts only; the rows go to the page through its own tool.
    handler: async (args, context) => {
      const opened = await openFor(context.config, args.client);
      if (opened.message !== undefined) return { text: opened.message, data: { message: opened.message } };
      const loaded = await loadCheckList(context.config, opened.scope, opened.client);
      const text = (name: string): string => (typeof args[name] === 'string' ? String(args[name]) : '');
      const asked = text('line').trim() === '' ? undefined : rejectOnPage(loaded, { line: text('line'), year: text('year'), form: text('form') }, opened.scope?.kind);
      // #1373: a line asked about past the rows shown comes first on the page
      const list = asked?.list ?? loaded;
      keepCheckListForPage(context.config, opened.scope, list);
      const scoped = opened.scope === undefined ? {} : { clientKind: opened.scope.kind, clientId: opened.scope.id };
      return {
        text: asked === undefined ? checkSummary(list) : `${checkSummary(list)} ${asked.note}`,
        textWithoutPage: checkSummaryWithoutPage(list),
        data: asked?.reject === undefined ? scoped : { ...scoped, reject: asked.reject },
      };
    },
  },
  replacesTools: ['reject_value'],
  // #1372: the lines read and saved are only the ones of the client the page was opened for (or of every client)
  keySubject: {
    tools: [CHECK_LOAD_TOOL, CHECK_SAVE_TOOL],
    opened: (data) => (data === undefined ? undefined : typeof data.message === 'string' ? '' : subjectOf(data.clientKind, data.clientId)),
    asked: (args) => subjectOf(args.clientKind, args.clientId),
    refused: CHECK_OTHER_CLIENT,
  },
  pageTools: [
    {
      name: CHECK_LOAD_TOOL,
      description: 'Reads the lines the WealFlow Check values page shows. Page only.',
      inputSchema: { type: 'object', properties: SCOPE_INPUT },
      handler: async (args, context) => {
        const scope = scopeOf(args);
        const kept = takeCheckListForPage(context.config, scope);
        let list = kept;
        if (list === null) {
          let client: string | undefined;
          if (scope !== undefined) {
            const source = clientSourceFor(context.config);
            const record = scope.kind === 'person' ? await source.person(scope.id) : await source.company(scope.id);
            if (record === undefined) throw new Error('No client has that id.');
            client = clientName(scope.kind, record);
          }
          list = await loadCheckList(context.config, scope, client);
        }
        return { text: checkSummary(list), data: list };
      },
    },
    {
      name: CHECK_SAVE_TOOL,
      description: 'Saves the Approve, Fix and confirmed Reject decisions made on the WealFlow Check values page. Page only.',
      inputSchema: { type: 'object', properties: { ...SCOPE_INPUT, decisions: { type: 'string', description: 'Set by the WealFlow page: the decisions as JSON.' } }, required: ['decisions'] },
      handler: async (args, context) => {
        const answer = await saveCheckDecisions(context.config, parseDecisions(args.decisions), undefined, undefined, scopeOf(args));
        return { text: answer.message, data: answer };
      },
    },
  ],
};
