import { isDemoMode } from '../../config.ts';
import { fileDocument, fileText, loadMatch, MATCH_SAVING_OFF_NOTE, matchOpenText, type MatchView } from '../../pages-data/match.ts';
import { UUID } from '../../pages-data/client.ts';
import type { ToolInputProperty } from '../../tools.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import { CLIENT_VIEW, SHOW_CLIENT_TOOL } from './client.ts';
import type { PageDefinition } from '../registry.ts';

// #1297 Match: the client a read document belongs to, in the chat. The model opens it for one document, or for the
// documents on no client (Today's "Match it" button asks for that). WealFlow suggests the client with the website's
// matching; only a strict signed-ID match can be filed from here (File on <name>). A match on a name alone, or none,
// gets the document's link in WealFlow, where a person confirms it. Nothing is merged or deleted. Demo mode changes
// only in-memory demo lists; with the CRM, filing answers that it isn't connected yet (#1293).
export const MATCH_PAGE_URI = 'ui://wealflow/match';
export const MATCH_OPEN_TOOL = 'suggest_match';
export const MATCH_LOAD_TOOL = 'wealflow_match_load';
export const MATCH_FILE_TOOL = 'wealflow_match_file';
const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';

const CSS = `
.mt-status { padding: 0 16px 12px; }
.mt-status:empty { display: none; }
.why { margin-top: 2px; }
.after { padding: 12px 16px 16px; }
.next { padding: 0 16px 16px; }
.next:empty { display: none; }
.next .field { max-width: 640px; margin-top: 8px; }
.more { padding: 12px 16px 16px; }
`;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var w = window.wealflow;
  var page = document.getElementById('page');
  var asked = '';
  var view = null;
  var fromList = false;
  var status = r.el('p', { className: 'sub mt-status', attrs: { role: 'status' } });
  var next = r.el('div', { className: 'm next', attrs: { role: 'status' } });
  var say = function (words) { r.replace(status, [words]); };
  var canFile = function () { return view && view.filing === 'demo'; };

  // Open asks the chat for a client's page. A chat app that cannot, or says no, gets the words to type.
  // #1406: Open client page first opens it here, in place, through the page's own tool call; the sentence only if not.
  var ask = function (text) {
    var typeIt = function () { r.replace(next, ['To open it, type this in the chat: \\u201c' + text + '\\u201d']); };
    var capabilities = w.host && w.host.capabilities;
    if (!capabilities || !capabilities.message) { typeIt(); return Promise.resolve(); }
    return w.request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] }).then(function (result) {
      if (result && result.isError) typeIt();
      else r.replace(next, ['Sent to the chat: \\u201c' + text + '\\u201d']);
    }, typeIt);
  };
  // The document's page in WealFlow opens in the browser, through the chat app; or the page shows the link to copy.
  var showLink = function (url) {
    var box = r.el('input', { attrs: { id: 'mt-link', type: 'text', autocomplete: 'off', 'aria-label': 'Link to this document in WealFlow' } });
    box.value = url;
    r.replace(next, [r.el('p', { text: 'Open this link in your browser:' }), r.el('div', { className: 'field' }, [box])]);
  };
  var openLink = function (url) {
    var capabilities = w.host && w.host.capabilities;
    if (!capabilities || !capabilities.openLinks) { showLink(url); return Promise.resolve(); }
    return w.request('ui/open-link', { url: url }).then(function (result) {
      if (result && result.isError) showLink(url);
      else r.replace(next, ['Opened in your browser.']);
    }, function () { showLink(url); });
  };
  var websiteButton = function (label, primary) {
    if (!view.website) return null;
    var button = r.el('button', { className: primary ? 'pri' : '', text: label, attrs: { type: 'button' } });
    return r.guard(button, function () { return openLink(view.website); });
  };
  var openClientPage = function (client, button) {
    var inPlace = window.wfInPlace;
    return (inPlace ? inPlace.open(${JSON.stringify(SHOW_CLIENT_TOOL)}, { client: client.id }, button) : Promise.reject()).catch(function () { return ask(clientWords(client)); });
  };
  var clientWords = function (client) { return 'Show me the WealFlow client page for ' + client.name + ' (client id ' + client.id + ').'; };

  var file = function () {
    var client = view.suggestion.client;
    return w.callTool('${MATCH_FILE_TOOL}', { documentId: view.document.id, clientKind: client.kind, clientId: client.id }).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || typeof data.filed !== 'boolean') { say(w.textOf(result) || 'Nothing was filed.'); return; }
      if (data.filed === true) return load(view.document.id, data.message);
      say(typeof data.message === 'string' ? data.message : 'Nothing was filed.');
    }, function (error) { say('Filing did not answer: ' + error.message + '. Nothing was changed.'); });
  };

  var drawList = function () {
    var docs = Array.isArray(view.documents) ? view.documents : [];
    var head = r.el('div', { className: 'head' }, [r.el('div', {}, [
      r.el('h1', { text: 'Documents with no client' }),
      r.el('p', { className: 'sub', text: canFile() ? 'Pick a document to see the client WealFlow suggests.' : ${JSON.stringify(MATCH_SAVING_OFF_NOTE)} }),
    ])]);
    if (docs.length === 0) {
      var box = r.el('div');
      r.replace(page, [head, box]);
      r.empty(box, view.message || 'Every read document is on a client.');
      return;
    }
    var first = null;
    var rows = docs.map(function (doc) {
      var button = r.el('button', { text: 'Match', attrs: { type: 'button', 'aria-label': 'Match ' + doc.label } });
      r.guard(button, function () { fromList = true; return load(doc.id, ''); });
      if (!first) first = button;
      return r.el('li', { attrs: { 'data-id': doc.id } }, [
        r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: doc.label }), r.el('div', { className: 'm', text: doc.read ? 'Read ' + doc.read : doc.form })]),
        button,
      ]);
    });
    say(view.message || '');
    r.replace(page, [
      head,
      status,
      r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Documents with no client' } }, rows),
      view.more ? r.el('p', { className: 'm more', text: 'More are waiting than are listed here. Ask for one by its form and year.' }) : null,
    ]);
  };

  var drawDocument = function () {
    var doc = view.document;
    var sub = [doc.form, doc.year, doc.read ? 'read ' + doc.read : ''].filter(Boolean).join(' \\u00b7 ');
    var action = null;
    var body = [];
    var focus = null;
    if (view.filedOn) {
      var openClient = r.el('button', { text: 'Open client page', attrs: { type: 'button' } });
      r.guard(openClient, function () { return openClientPage(view.filedOn, openClient); });
      body.push(r.el('ul', { className: 'rows', attrs: { 'aria-label': 'Client' } }, [r.el('li', {}, [
        r.el('div', { className: 'grow' }, [r.el('span', { className: 'pill ok', text: 'Filed on ' + view.filedOn.name }), r.el('div', { className: 'm why', text: view.filedOn.note })]),
        openClient,
      ])]));
      focus = openClient;
    } else if (view.suggestion) {
      var s = view.suggestion;
      var strict = s.strict === true;
      var byName = s.basis === 'name';
      // the tag names what the suggestion rests on: a name alone, or a signed ID WealFlow isn't sure of
      var tag = strict ? null : r.el('span', { className: 'pill warn', text: byName ? 'Name only' : 'Not sure' });
      body.push(r.el('p', { className: 'lbl', text: strict ? 'Suggested client' : 'Possible match' }));
      body.push(r.el('ul', { className: 'rows', attrs: { 'aria-label': strict ? 'Suggested client' : 'Possible match' } }, [r.el('li', { attrs: { 'data-id': s.client.id } }, [
        r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: s.client.name }), r.el('div', { className: 'm', text: s.client.note }), r.el('div', { className: 'm why', text: s.why })]),
        tag,
      ])]));
      if (strict && canFile()) {
        action = r.guard(r.el('button', { className: 'pri', text: 'File on ' + s.client.name, attrs: { type: 'button' } }), file);
        body.push(r.el('div', { className: 'after btns' }, [websiteButton('Open in WealFlow', false)]));
      } else if (strict) {
        body.push(r.el('p', { className: 'm after', text: ${JSON.stringify(MATCH_SAVING_OFF_NOTE)} }));
        action = websiteButton('Open in WealFlow', true);
      } else {
        body.push(r.el('p', { className: 'm after', text: byName ? 'A name alone is never filed from the chat. Confirm it in WealFlow, where a person checks it.' : 'WealFlow files from the chat only when it is sure. Confirm it in WealFlow, where a person checks it.' }));
        action = websiteButton('Confirm in WealFlow', true);
      }
      if (view.others > 0) body.push(r.el('p', { className: 'm more', text: view.others + (view.others === 1 ? ' more client came' : ' more clients came') + ' close. WealFlow lists them on the document\\u2019s page.' }));
      focus = action;
    } else {
      action = websiteButton('Open in WealFlow', true);
      focus = action;
    }
    var back = null;
    if (fromList) back = r.el('button', { text: 'All documents with no client', attrs: { type: 'button' }, onClick: function () { fromList = false; load(asked, ''); } });
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, [r.el('h1', { text: doc.label }), r.el('p', { className: 'sub', text: sub })]), r.el('div', { className: 'btns' }, [back, action])]),
      status,
    ].concat(body).concat([next]));
    if (focus && typeof focus.focus === 'function') focus.focus();
  };

  var draw = function () {
    if (view.view === 'list') drawList();
    else drawDocument();
  };

  var load = function (documentWords, message) {
    r.loading(page, 'Loading...');
    r.replace(next, []);
    return w.callTool('${MATCH_LOAD_TOOL}', { document: documentWords || '' }).then(function (result) {
      var data = result && result.structuredContent;
      if (data && data.view === 'none') { r.error(page, typeof data.message === 'string' ? data.message : 'No such document.'); return; }
      if (!data || (data.view !== 'list' && data.view !== 'document') || (data.view === 'document' && !data.document)) {
        r.error(page, w.textOf(result) || 'The document could not be read.', function () { load(documentWords, ''); });
        return;
      }
      view = data;
      draw();
      // the suggested or filed client's row says who and why; the line above says only what just happened, or why
      // there is no one to suggest
      if (view.view === 'document') say(message || (view.suggestion || view.filedOn ? '' : view.message) || '');
    }, function (error) { r.error(page, 'The document could not be loaded: ' + error.message, function () { load(documentWords, ''); }); });
  };

  r.loading(page, 'Connecting to the chat app...');
  w.connect({ name: 'wealflow-match', version: '0.1.0' }).then(function () { return w.firstResult; }).then(function (result) {
    var data = (result && result.structuredContent) || {};
    if (result && result.isError) { r.error(page, w.textOf(result) || 'The page could not be opened.'); return; }
    if (typeof data.message === 'string') { r.error(page, data.message); return; }
    asked = typeof data.document === 'string' ? data.document : '';
    load(asked, '');
  }, function (error) { r.error(page, 'Could not connect to the chat app: ' + error.message); });
})();`;

const text = (description: string): ToolInputProperty => ({ type: 'string', description });

const documentTyped = (args: Record<string, unknown>): string => (typeof args.document === 'string' ? args.document.trim() : '');
const documentAsked = (args: Record<string, unknown>): string => documentTyped(args).slice(0, 120);

const isOn = (env: Record<string, string | undefined>): boolean => env[PAGES_FLAG] === '1' || isDemoMode(env);

// #1372: the document a Match key is for, as "document:<id>"; "list" for a page opened for the documents on no client,
// which may load and file any one of them; '' when the opener found none. The page sends the document on each call.
export const MATCH_OTHER_DOCUMENT = 'This page was opened for another document; open Match again.';
const documentSubject = (id: unknown): string => (typeof id === 'string' && UUID.test(id) ? `document:${id.toLowerCase()}` : '');
const matchOpened = (data: Record<string, unknown> | undefined): string | undefined => {
  if (data === undefined) return undefined;
  if (typeof data.message === 'string') return '';
  return documentSubject(data.document) || 'list';
};
const matchAsked = (id: unknown): string[] => (documentSubject(id) === '' ? ['list'] : [documentSubject(id), 'list']);

// #1325: a chat app that shows no pages gets the same facts in plain chat words, and where to file instead.
const matchTextWithoutPage = (view: MatchView): string => {
  if (view.view === 'none') return view.message;
  if (view.view === 'list') {
    if (view.documents.length === 0) return view.message;
    const labels = view.documents.map((document) => document.label).join(', ');
    // #1366: where the document asked for already is, first
    const filed = view.filed === undefined ? '' : `${view.filed} `;
    return `${filed}${view.more ? 'More than ' : ''}${view.documents.length} on no client: ${labels}. This chat app shows no pages, so the advisor files them in WealFlow.`;
  }
  const parts = [`${view.document.label}: ${view.message}`];
  if (view.filedOn === undefined && view.suggestion !== undefined) {
    // #1366: the suggestion is said once (the message may already say it)
    const suggests = `WealFlow suggests ${view.suggestion.client.name}.`;
    parts.push(`${view.message.includes(suggests) ? '' : `${suggests} `}This chat app shows no pages, so the advisor files it in WealFlow.`);
  }
  if (view.website !== '') parts.push(`Its WealFlow page: ${view.website}`);
  return parts.join(' ');
};

// #1406: what another page needs to open this one in place, and the page it opens
export const MATCH_VIEW: PageShell = { section: 'Match', script: SCRIPT, css: CSS, opener: MATCH_OPEN_TOOL, opens: () => [CLIENT_VIEW] };

export const MATCH_PAGE: PageDefinition = {
  uri: MATCH_PAGE_URI,
  name: 'WealFlow Match',
  description: 'The client a read document belongs to, as WealFlow suggests it. Only a strict ID match can be filed from the chat.',
  enabled: isOn,
  html: () => pageHtml(MATCH_VIEW),
  opener: {
    name: MATCH_OPEN_TOOL,
    description: 'Open WealFlow Match: suggest the client for one read document (by its id, or its form and year like "NOA 2025"), '
      + 'or list the documents with no client when none is named. WealFlow suggests the client the way the website does. Only a '
      + 'strict ID match (same SIN or business number on file, same name) can be filed, by the advisor on the page; a match on a '
      + 'name alone is never filed from the chat and gets the document\'s WealFlow link to confirm it there. Never merges or deletes.',
    inputSchema: {
      type: 'object',
      properties: { document: text('Optional: the document id, or its form and year like "NOA 2025". Leave it out for every document with no client.') },
    },
    handler: async (args, context) => {
      const asked = documentAsked(args);
      // #1381 review: the whole text goes to loadMatch, which looks for a SIN before its own cut
      const view = await loadMatch(context.config, { document: documentTyped(args) });
      if (view.view === 'none') return { text: view.message, data: { message: view.message } };
      return { text: matchOpenText(view), textWithoutPage: matchTextWithoutPage(view), data: { document: view.view === 'document' ? view.document.id : asked } };
    },
  },
  // #1372: a page opened for one document loads and files only that one
  keySubject: {
    tools: [MATCH_LOAD_TOOL, MATCH_FILE_TOOL],
    opened: matchOpened,
    asked: (args, tool) => matchAsked(tool === MATCH_FILE_TOOL ? args.documentId : args.document),
    refused: MATCH_OTHER_DOCUMENT,
  },
  pageTools: [
    {
      name: MATCH_LOAD_TOOL,
      description: 'Reads the document and the client the WealFlow Match page shows, or the documents with no client. Page only.',
      inputSchema: { type: 'object', properties: { document: text('The document id or words, as the opener answered.') } },
      handler: async (args, context) => {
        const view = await loadMatch(context.config, { document: documentTyped(args) });
        return { text: view.view === 'document' ? `Match page for ${view.document.label}.` : view.view === 'list' ? 'Documents with no client.' : view.message, data: view };
      },
    },
    {
      name: MATCH_FILE_TOOL,
      description: 'Files the document on the client WealFlow suggests, on a strict ID match only. Page only.',
      inputSchema: {
        type: 'object',
        properties: { documentId: text('The document id.'), clientKind: text('person or company.'), clientId: text('The suggested client id.') },
        required: ['documentId', 'clientKind', 'clientId'],
      },
      handler: async (args, context) => {
        const { documentId, clientKind, clientId } = args;
        if (typeof documentId !== 'string' || !UUID.test(documentId) || (clientKind !== 'person' && clientKind !== 'company') || typeof clientId !== 'string' || !UUID.test(clientId)) {
          throw new Error('Invalid arguments "documentId", "clientKind" and "clientId"');
        }
        const answer = await fileDocument(context.config, documentId.toLowerCase(), { kind: clientKind, id: clientId });
        return { text: fileText(answer), data: answer };
      },
    },
  ],
};
