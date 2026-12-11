import { NOTE_NO_PAGE, noteDraft, saveNoteFromPage } from '../../pages-data/notes.ts';
import { clientSourceFor, loadClient, openClient, summaryOf, summaryWithoutPage, type ClientKind, type ClientPageData } from '../../pages-data/client.ts';
import { ToolError } from '../../tools.ts';
import { notFoundAs } from '../../pages-data/wrong-kind.ts';
import { pageHtml, type PageShell } from '../frame/shell.ts';
import { CHECK_VIEW } from './check.ts';
import { EDIT_VIEW } from './edit.ts';
import { FAMILY_VIEW } from './family.ts';
import type { PageAnswer, PageDefinition } from '../registry.ts';

// #1307 client page, on the #1305 frame: one client's profile (person or company), their documents by year,
// and the key T1 and NOA values (T2 for a company) as code + name + amount, two years side by side.
// A value still waiting for a check is marked; the button counts the lines to check, as Check answers and Today do.
// Read only: no save, delete, merge or SIN action.
// The model sees the name and a one-line summary only; the values go to the page as structuredContent.
export const CLIENT_PAGE_URI = 'ui://wealflow/client';
export const SHOW_CLIENT_TOOL = 'wealflow_show_client';
export const OPEN_CLIENT_TOOL = 'wealflow_client_page_open';
export const SAVE_NOTE_TOOL = 'wealflow_client_save_note';

// On with real data (WEALFLOW_MCP_PAGES=1) or with the made-up demo family (WEALFLOW_MCP_DEMO=1).
export const clientPageEnabled = (env: Record<string, string | undefined>): boolean => {
  return env.WEALFLOW_MCP_PAGES === '1' || env.WEALFLOW_MCP_DEMO === '1';
};

const CSS = `
.docs { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 16px 16px; }
.doc { display: inline-flex; align-items: baseline; gap: 6px; padding: 8px 12px; border-radius: 6px; background: var(--soft); font-size: 13px; }
.doc b { font-weight: 500; }
.code { color: var(--mute); font-size: 13px; display: block; }
.cellnote { margin-top: 4px; }
.pad { padding: 0 16px 16px; }
.ask { padding: 0 16px 12px; }
.ask:empty { display: none; }
.notes { border-top: 1px solid var(--line); }
.note { padding: 10px 16px; border-bottom: 1px solid var(--line); }
.note p:first-child { white-space: pre-wrap; }
.notebox { display: grid; gap: 8px; padding: 12px 16px 16px; }
.notebox .btns, .notemore { padding: 0; }
.notemore { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 16px 16px; }
textarea { font: inherit; font-size: 16px; min-height: 88px; width: 100%; padding: 8px 12px; border: 1px solid var(--edge); border-radius: 6px; background: var(--bg); color: var(--ink); resize: vertical; }
textarea:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
@media (max-width: 600px) { .cellnote .pill, td .pill { white-space: normal; text-align: right; } }
`;

// Built only through the frame's render helper; every value goes in as text.
const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var wf = window.wealflow;
  var page = document.getElementById('page');
  var asked = '';
  var lastOpen = null;

  var plural = function (count, one, many) { return count + ' ' + (count === 1 ? one : many); };

  var retry = function () {
    if (lastOpen) return open(lastOpen.id, lastOpen.kind);
    r.loading(page, 'Looking up the client...');
    return wf.callTool('${SHOW_CLIENT_TOOL}', { client: asked }).then(show, failed(retry));
  };

  var failed = function (again) {
    return function (error) { r.error(page, 'Could not load the client: ' + error.message, again); };
  };

  var open = function (id, kind) {
    lastOpen = { id: id, kind: kind };
    r.loading(page, 'Opening the client...');
    return wf.callTool('${OPEN_CLIENT_TOOL}', { clientId: id, kind: kind }).then(show, failed(function () { return open(id, kind); }));
  };

  var askChat = function (status, words) {
    var message = { role: 'user', content: { type: 'text', text: words } };
    return wf.request('ui/message', message).then(function () {
      r.replace(status, ['Asked in the chat: ' + words]);
    }, function () {
      r.replace(status, ['Type this in the chat: ' + words]);
    });
  };

  // #1406: Family, Edit details and Check open their page here first, in place, through the page's own tool call (no
  // sentence to the chat); the sentence only where that cannot happen. The openers are written out: family.ts
  // imports this file too.
  var askButton = function (status, label, words, primary, open) {
    var button = r.el('button', { className: primary ? 'pri' : '', text: label, attrs: { type: 'button' } });
    var inPlace = window.wfInPlace;
    return r.guard(button, function () {
      return (inPlace && open ? inPlace.open(open.opener, open.args, button) : Promise.reject()).catch(function () { return askChat(status, words); });
    });
  };

  var cell = function (value) {
    if (!value || value.state === 'none') return r.el('td', { className: 'num', attrs: { 'aria-label': 'No value' } }, ['-']);
    // differs, hidden and held never show an amount, only their mark
    var flagged = value.state === 'differs' || value.state === 'hidden' || value.state === 'held';
    var parts = [flagged ? null : value.text];
    if (!flagged && value.note) parts.push(r.el('div', { className: 'cellnote m', text: value.note }));
    if (value.state === 'waiting') parts.push(r.el('div', { className: 'cellnote' }, [r.el('span', { className: 'pill warn', text: 'Waiting for check' })]));
    if (flagged) parts.push(r.el('span', { className: 'pill warn', text: value.text }));
    return r.el('td', { className: 'num' }, parts);
  };

  var section = function (data) {
    var head = [r.el('th', { text: 'Line', attrs: { scope: 'col' } })].concat(data.years.map(function (year) {
      return r.el('th', { className: 'num', text: year, attrs: { scope: 'col' } });
    }));
    var rows = data.rows.map(function (row) {
      var name = r.el('td', {}, [row.code ? r.el('span', { className: 'code', text: row.code }) : null, row.name]);
      return r.el('tr', {}, [name].concat(row.cells.map(cell)));
    });
    return [
      r.el('p', { className: 'lbl', text: 'Key values · ' + data.title }),
      r.el('table', {}, [r.el('thead', {}, [r.el('tr', {}, head)]), r.el('tbody', {}, rows)]),
    ];
  };

  // #1371: the client's notes, newest first, a few at a time, with Add note. Only Save note saves (a page-only tool);
  // asked from the chat, the page opens with the box filled in and focus in it.
  var NOTES_STEP = 3;
  var notesSection = function (client, draft) {
    var box = r.el('div', {});
    var list = client.notes || { items: [], total: 0, canAdd: false };
    var shown = NOTES_STEP;
    var adding = typeof draft === 'string';
    var typed = adding ? draft : '';
    var said = '';
    var focusNext = adding ? 'text' : null;
    var draw = function () {
      var parts = [r.el('p', { className: 'lbl', text: list.total > 0 ? 'Notes · ' + list.total : 'Notes' })];
      if (list.total > list.items.length) parts.push(r.el('p', { className: 'm pad', text: 'The newest ' + list.items.length + ' of ' + list.total + '; the rest are in WealFlow.' }));
      var items = list.items.slice(0, shown);
      if (items.length > 0) {
        parts.push(r.el('ul', { className: 'rows notes' }, items.map(function (note) {
          var when = [note.date, note.viaChat ? 'via chat' : ''].filter(function (part) { return part; }).join(' · ');
          return r.el('li', { className: 'note' }, [r.el('p', { text: note.text }), when ? r.el('p', { className: 'm', text: when }) : null]);
        })));
      } else if (!list.error) {
        parts.push(r.el('p', { className: 'm pad', text: 'No notes yet.' }));
      }
      if (list.error) parts.push(r.el('p', { className: 'm pad', text: list.error }));
      var status = r.el('p', { className: 'm', text: said, attrs: { role: 'status' } });
      var focusOn = null;
      var addButton = null;
      if (adding) {
        var text = r.el('textarea', { attrs: { id: 'note-text', name: 'note', 'aria-describedby': 'note-hint' } });
        text.value = typed;
        text.addEventListener('input', function () { typed = text.value; });
        var save = r.guard(r.el('button', { text: 'Save note', attrs: { type: 'button' } }), function () {
          return wf.callTool('${SAVE_NOTE_TOOL}', { clientId: client.id, kind: client.kind, text: typed }).then(function (result) {
            var data = (result && result.structuredContent) || {};
            said = data.message || wf.textOf(result) || '';
            if (data.saved && data.notes) {
              list = data.notes;
              adding = false;
              typed = '';
              focusNext = 'add';
            } else {
              focusNext = 'text';
            }
            draw();
          }, function (error) {
            said = 'Could not save the note: ' + error.message;
            focusNext = 'text';
            draw();
          });
        });
        var cancel = r.el('button', { text: 'Cancel', attrs: { type: 'button' }, onClick: function () { adding = false; said = ''; focusNext = 'add'; draw(); } });
        parts.push(r.el('div', { className: 'notebox' }, [
          r.el('label', { text: 'New note', attrs: { for: 'note-text' } }),
          text,
          r.el('p', { className: 'm', text: 'Text only, up to 1,000 characters. Never a SIN.', attrs: { id: 'note-hint' } }),
          r.el('div', { className: 'btns' }, [save, cancel]),
          status,
        ]));
        if (focusNext === 'text') focusOn = text;
      } else {
        var more = list.items.length > shown
          ? r.el('button', { text: 'Show older notes', attrs: { type: 'button' }, onClick: function () { shown += NOTES_STEP; said = ''; draw(); } })
          : null;
        if (list.canAdd) addButton = r.el('button', { text: 'Add note', attrs: { type: 'button' }, onClick: function () { adding = true; said = ''; focusNext = 'text'; draw(); } });
        else parts.push(r.el('p', { className: 'm pad', text: 'Adding notes from the chat isn\u2019t connected yet. Add them in WealFlow.' }));
        if (more || addButton) parts.push(r.el('div', { className: 'notemore' }, [addButton, more]));
        parts.push(r.el('p', { className: 'm pad', text: said, attrs: { role: 'status' } }));
        if (focusNext === 'add') focusOn = addButton;
      }
      r.replace(box, parts);
      focusNext = null;
      // #1376 review: a box not on the page yet (the first draw) takes focus once the page has it
      var focusIt = function () {
        if (!focusOn || !focusOn.isConnected) return;
        focusOn.focus();
        if (typeof focusOn.scrollIntoView === 'function') focusOn.scrollIntoView({ block: 'nearest' });
      };
      if (focusOn && focusOn.isConnected) focusIt(); else if (focusOn) setTimeout(focusIt, 0);
    };
    draw();
    return box;
  };

  // #1344: what was left out of the name as typed ("Burnaby", "2025"), one plain line
  var ignoredLine = function (ignored) {
    return typeof ignored === 'string' && ignored !== '' ? [r.el('p', { className: 'm pad', text: ignored })] : [];
  };

  var drawClient = function (client, ignored, draft) {
    var status = r.el('p', { className: 'm ask', attrs: { role: 'status' } });
    var buttons = [
      // #1323: a company's Family is its owners' family (the family tree takes a company's name)
      client.kind === 'company'
        ? askButton(status, 'Owners’ family', 'Show the family that owns the company ' + client.name + '.', false, { opener: 'wealflow_family_tree', args: { clientId: client.id } })
        : askButton(status, 'Family', 'Show the family of ' + client.name + '.', false, { opener: 'wealflow_family_tree', args: { clientId: client.id } }),
      askButton(status, 'Edit details', 'Edit the details of ' + client.name + '.', false, { opener: 'wealflow_edit_client', args: { client: client.id } }),
    ];
    if (client.waiting > 0) {
      buttons.push(askButton(status, 'Check ' + plural(client.waiting, 'line', 'lines'), 'Show the lines to check for ' + client.name + '.', true, { opener: 'wealflow_check_values', args: { client: client.id } }));
    }
    var documents = client.documents.length === 0
      ? r.el('p', { className: 'm pad', text: 'No documents yet. Upload them on the WealFlow dashboard.' })
      : r.el('div', { className: 'docs' }, client.documents.map(function (doc) {
        return r.el('span', { className: 'doc' }, [r.el('b', { text: doc.label }), doc.note]);
      }));
    var values = client.sections.length === 0
      ? [r.el('p', { className: 'lbl', text: 'Key values' }), r.el('p', { className: 'm pad', text: client.kind === 'company' ? 'No T2 values read yet.' : 'No T1 or notice values read yet.' })]
      : client.sections.reduce(function (all, data) { return all.concat(section(data)); }, []);
    r.replace(page, [
      r.el('div', { className: 'head' }, [
        r.el('div', {}, [r.el('h1', { text: client.name }), r.el('p', { className: 'sub', text: client.details.join(' · ') })]),
        r.el('div', { className: 'btns' }, buttons),
      ]),
      status,
    ].concat(ignoredLine(ignored)).concat(typeof client.waitingNote === 'string' ? [r.el('p', { className: 'm pad', text: client.waitingNote })] : []).concat([
      r.el('p', { className: 'lbl', text: 'Documents' }),
      documents,
    ]).concat(values).concat([notesSection(client, draft)]));
  };

  // count: the server's line over the list (howManyMatch), so a cut list is never counted here (#1334)
  var drawPick = function (matches, message, count, ignored) {
    r.replace(page, [
      r.el('div', { className: 'head' }, [r.el('div', {}, [
        r.el('h1', { text: message ? 'Did you mean?' : 'Pick a client' }),
        r.el('p', { className: 'sub', text: message ? (ignored ? 'Open it if it is the one you meant.' : 'Only part of that name matches. Open it if it is the one you meant.') : (typeof count === 'string' ? count : 'Open the one you meant.') }),
      ])]),
    ].concat(ignoredLine(ignored)).concat([
      r.el('ul', { className: 'rows' }, matches.map(function (match) {
        var button = r.el('button', { text: 'Open', attrs: { type: 'button', 'aria-label': 'Open ' + match.name } });
        r.guard(button, function () { return open(match.id, match.kind); });
        return r.el('li', {}, [r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: match.name }), r.el('div', { className: 'm', text: match.note })]), button]);
      })),
    ]));
  };

  var show = function (result) {
    var data = result && result.structuredContent;
    if (result && result.isError) return r.error(page, wf.textOf(result) || 'The client could not be loaded.', retry);
    if (!data || typeof data !== 'object') return r.error(page, 'WealFlow sent no client. Ask again in the chat.', retry);
    if (data.view === 'client' && data.client) return drawClient(data.client, data.ignored, data.draft);
    if (data.view === 'pick' && Array.isArray(data.matches)) return drawPick(data.matches, data.message, data.count, data.ignored);
    if (data.view === 'none') return r.empty(page, data.message || 'No client matches.', null);
    return r.error(page, data.message || 'The client could not be loaded.', retry);
  };

  wf.on('ui/notifications/tool-input', function (params) {
    var args = params && params.arguments;
    if (args && typeof args.client === 'string') asked = args.client;
  });

  wf.connect({ name: 'wealflow-client-page', version: '0.1.0' }).then(function () {
    return wf.firstResult;
  }).then(show, function (error) {
    r.error(page, 'Could not connect to the chat app: ' + error.message);
  });
})();`;

const answerOf = (data: ClientPageData): PageAnswer => ({ text: summaryOf(data), textWithoutPage: summaryWithoutPage(data), data });

const isKind = (value: unknown): value is ClientKind => value === 'person' || value === 'company';

// #1406: what another page needs to open this one in place, and the pages it opens
export const CLIENT_VIEW: PageShell = { section: 'Client', script: SCRIPT, css: CSS, opener: SHOW_CLIENT_TOOL, opens: () => [FAMILY_VIEW, EDIT_VIEW, CHECK_VIEW] };

export const CLIENT_PAGE: PageDefinition = {
  uri: CLIENT_PAGE_URI,
  name: 'WealFlow client',
  description: "One client's profile, documents by year and key T1 and NOA values.",
  enabled: clientPageEnabled,
  html: () => pageHtml(CLIENT_VIEW),
  opener: {
    name: SHOW_CLIENT_TOOL,
    description: "Show one client's WealFlow page: profile, documents by year, key T1/NOA values and notes. "
      + 'Takes a name, part of one, or a client id. If several clients match, the page lists them to pick from. '
      + 'When the advisor asks to add a note to a client, also give note: the page opens with the Add note box filled in, '
      + 'and only the advisor\'s Save note on the page saves it.',
    inputSchema: {
      type: 'object',
      properties: {
        client: { type: 'string', description: "The client's name, part of it, or the client id." },
        note: { type: 'string', description: 'Optional: the note to add, as the advisor typed it. Nothing is saved until they press Save note.' },
      },
      required: ['client'],
    },
    handler: async (args, context) => {
      const asked = typeof args.client === 'string' ? args.client : '';
      try {
        const source = clientSourceFor(context.config);
        const data = await openClient(source, asked);
        if (args.note === undefined) return answerOf(data);
        // #1371: asked to add a note: the page gets the text for its Add note box, the model only what happens next
        if (data.view !== 'client') {
          const answer = answerOf(data);
          return { ...answer, text: `${answer.text} No note was filled in: once the client is picked, ask again.` };
        }
        const { draft, said } = noteDraft(source, args.note);
        const answer = answerOf(draft === undefined ? data : { ...data, draft });
        // #1376 review: with no page there is no box to fill in; add_client_note is the way there
        return { ...answer, text: `${answer.text} ${said}`, textWithoutPage: `${answer.textWithoutPage ?? answer.text} ${draft === undefined ? said : NOTE_NO_PAGE}` };
      } catch (error) {
        // Answered, not thrown, so the page still gets its key and can offer Retry.
        const message = `Could not reach WealFlow: ${error instanceof Error ? error.message : String(error)}`;
        return { text: message, data: { view: 'error', message } };
      }
    },
  },
  pageTools: [
    {
      name: OPEN_CLIENT_TOOL,
      description: 'Opens one client on the WealFlow client page, by id. Page only.',
      inputSchema: {
        type: 'object',
        properties: {
          clientId: { type: 'string', description: 'The client id.' },
          kind: { type: 'string', description: 'person or company.' },
        },
        required: ['clientId', 'kind'],
      },
      handler: async (args, context) => {
        const clientId = typeof args.clientId === 'string' ? args.clientId.trim() : '';
        if (!isKind(args.kind) || clientId === '') throw new ToolError('Give a client id and its kind, person or company');
        const client = await loadClient(clientSourceFor(context.config), args.kind, clientId);
        // #1345: a company opened as a person (or the other way round) says what it is and how to open it
        if (client === undefined) throw new ToolError(await notFoundAs(clientSourceFor(context.config), args.kind, clientId, 'show'));
        return answerOf({ view: 'client', client });
      },
    },
    {
      name: SAVE_NOTE_TOOL,
      description: 'Saves the note typed in the Add note box on the WealFlow client page. Page only.',
      inputSchema: {
        type: 'object',
        properties: {
          clientId: { type: 'string', description: 'The client id.' },
          kind: { type: 'string', description: 'person or company.' },
          text: { type: 'string', description: 'The note.' },
        },
        required: ['clientId', 'kind', 'text'],
      },
      handler: async (args, context) => {
        const clientId = typeof args.clientId === 'string' ? args.clientId.trim() : '';
        if (!isKind(args.kind) || clientId === '') throw new ToolError('Give a client id and its kind, person or company');
        const saved = await saveNoteFromPage(clientSourceFor(context.config), args.kind, clientId, args.text);
        return { text: saved.message, data: saved };
      },
    },
  ],
  // #1371: where the chat app shows pages, notes are added only with this page's Save note
  replacesTools: ['add_client_note'],
};
