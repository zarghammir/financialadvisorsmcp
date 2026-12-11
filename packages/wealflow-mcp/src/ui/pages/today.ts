import { pageHtml, type PageShell } from '../frame/shell.ts';
import { CHECK_OPEN_TOOL, CHECK_VIEW } from './check.ts';
import { MATCH_OPEN_TOOL, MATCH_VIEW } from './match.ts';
import type { PageDefinition } from '../registry.ts';
import { DEMO_FLAG } from '../../config.ts';
import { countsOnly, loadToday, loadTodayCounts, todayCountsText } from '../../pages-data/today.ts';

// #1306 Today: what needs the advisor now. Up to five rows (documents read, lines to check, documents with
// no client match, and since #1326 documents that could not be read and documents being read, shown only when there
// is one), each with one button. #1406: Open Check values and Match open their page here, in place, through the page's
// own tool call (ui/frame/in-place.ts). The other buttons, and these two where that cannot happen, ask the chat app to
// send a message that opens it (MCP Apps ui/message); a chat app that cannot, or says no, gets the next step to type.
// The model tool answers only the counts; the page's own tool adds the short previews.
// "Open documents", "See why" and "See them" are answered by the list_documents tool (src/lists.ts).
// #1325: "Match it" opens the Match page once this server has one; until then it shows as coming soon and cannot be
// pressed. Never a ticket number.
export const TODAY_PAGE_URI = 'ui://wealflow/today';
export const TODAY_OPEN_TOOL = 'wealflow_today';
export const TODAY_LOAD_TOOL = 'wealflow_today_load';
export const PAGES_FLAG = 'WEALFLOW_MCP_PAGES';
export const MATCH_PAGE_URI = 'ui://wealflow/match';
export const MATCH_SOON = 'Matching from the chat is coming soon. For now, put the document on its client in WealFlow.';

// What each button asks the chat for. Fixed words, never data.
export const TODAY_ASKS = {
  read: 'Show me the documents WealFlow read.',
  check: 'Open WealFlow Check values.',
  match: 'Open WealFlow Match for the documents with no client.',
  failed: 'Show me the documents WealFlow could not read.',
  beingRead: 'Show me the documents WealFlow is still reading.',
} as const;

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var wf = window.wealflow;
  var page = document.getElementById('page');
  var ASKS = ${JSON.stringify(TODAY_ASKS)};

  var count = function (value) {
    return typeof value === 'number' && isFinite(value) && value > 0 ? Math.floor(value) : 0;
  };
  var words = function (value) {
    return Array.isArray(value) ? value.filter(function (item) { return typeof item === 'string' && item !== ''; }) : [];
  };
  var plural = function (n, one, many) { return n === 1 ? one : many; };
  var preview = function (items, total) {
    if (items.length === 0) return '';
    var more = total - items.length;
    return items.join(' \\u00b7 ') + (more > 0 ? ' \\u00b7 and ' + more + ' more' : '');
  };

  // The one line under the list that says what a button did, or what to type when the chat app cannot do it.
  var next = r.el('p', { className: 'm next', attrs: { role: 'status' } });
  var send = function (text) {
    var typeIt = function () { r.replace(next, ['To open it, type this in the chat: \\u201c' + text + '\\u201d']); };
    var capabilities = wf.host && wf.host.capabilities;
    if (!capabilities || !capabilities.message) { typeIt(); return Promise.resolve(); }
    return wf.request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] }).then(function (result) {
      if (result && result.isError) typeIt();
      else r.replace(next, ['Sent to the chat: \\u201c' + text + '\\u201d']);
    }, typeIt);
  };
  var ask = function (text, open, button) {
    var inPlace = window.wfInPlace;
    return (open && inPlace ? inPlace.open(open.opener, open.args, button) : Promise.reject()).catch(function () { return send(text); });
  };

  // soon: the button's page is not in this server yet. It shows, cannot be pressed, and the row says why.
  var row = function (n, title, sub, label, text, primary, soon, open) {
    var button = null;
    var why = null;
    if (n > 0 && soon) {
      why = r.el('div', { className: 'm', text: ${JSON.stringify(MATCH_SOON)}, attrs: { id: 'match-soon' } });
      button = r.el('button', { text: label, attrs: { type: 'button', disabled: true, 'aria-describedby': 'match-soon' } });
    } else if (n > 0) {
      button = r.el('button', { className: primary ? 'pri' : '', text: label, attrs: { type: 'button' } });
      r.guard(button, function () { return ask(text, open, button); });
    }
    return r.el('li', {}, [
      r.el('span', { className: 'big', text: String(n) }),
      r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: title }), r.el('div', { className: 'm', text: sub }), why]),
      button,
    ]);
  };

  var render = function (data) {
    var read = count(data.documentsRead);
    var waiting = count(data.linesToCheck);
    var unmatched = count(data.documentsUnmatched);
    var failed = count(data.failed);
    var reading = count(data.beingRead);
    var total = read + waiting + unmatched + failed + reading;
    var day = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    var head = r.el('div', { className: 'head' }, [r.el('div', {}, [
      r.el('h1', { text: 'Today' }),
      r.el('p', { className: 'sub', text: day }),
    ])]);
    if (total === 0) {
      var region = r.el('div', { className: 'rows' });
      r.replace(page, [head, region]);
      r.empty(region, 'Nothing needs you right now. New documents show here once WealFlow reads them.',
        r.el('button', { text: 'Refresh', attrs: { type: 'button' }, onClick: load }));
      return;
    }
    r.replace(next, []);
    r.replace(page, [head, r.el('ul', { className: 'rows' }, [
      row(read, plural(read, 'Document read', 'Documents read'),
        read > 0 ? (preview(words(data.latestRead), read) || 'Read by WealFlow.') : 'None right now.',
        'Open documents', ASKS.read, false),
      row(waiting, plural(waiting, 'Line to check', 'Lines to check'),
        typeof data.linesNote === 'string' ? data.linesNote
          : waiting > 0 ? plural(waiting, 'The reader was unsure about this one.', 'The reader was unsure about these.') : 'None right now.',
        'Open Check values', ASKS.check, true, false, { opener: ${JSON.stringify(CHECK_OPEN_TOOL)}, args: {} }),
      row(unmatched, plural(unmatched, 'Document with no client match', 'Documents with no client match'),
        unmatched > 0 ? (preview(words(data.unmatched), unmatched) || 'Read, but not on a client yet.') : 'None right now.',
        plural(unmatched, 'Match it', 'Match them'), ASKS.match, false, data.matchOpens !== true, { opener: ${JSON.stringify(MATCH_OPEN_TOOL)}, args: {} }),
      // #1331 review: these two show only when there is one; at zero they would only repeat "None right now."
      failed > 0 ? row(failed, plural(failed, 'Document could not be read', 'Documents could not be read'),
        plural(failed, 'It needs a next step from you.', 'They need a next step from you.'),
        'See why', ASKS.failed, false) : null,
      reading > 0 ? row(reading, plural(reading, 'Document being read', 'Documents being read'),
        plural(reading, 'Nothing to do yet. It moves up once read.', 'Nothing to do yet. They move up once read.'),
        plural(reading, 'See it', 'See them'), ASKS.beingRead, false) : null,
    ]), next]);
  };

  var load = function () {
    r.loading(page, 'Loading today\\u2019s list...');
    return wf.callTool('${TODAY_LOAD_TOOL}', {}).then(function (result) {
      var data = result && result.structuredContent;
      if (!data || typeof data !== 'object') throw new Error('the answer had no list');
      render(data);
    }).catch(function (error) {
      var why = String(error && error.message || error).replace(/^Error:\\s*/, '');
      r.error(page, error && error.expired ? 'Could not load today\\u2019s list: ' + why + '.' : 'Could not load today\\u2019s list (' + why + '). Press Retry to try again.', load);
    });
  };

  var start = function () {
    r.loading(page, 'Connecting to the chat app...');
    wf.connect({ name: 'wealflow-today', version: '0.1.0' }).then(load, function (error) {
      r.error(page, 'Could not connect to the chat app (' + error.message + '). Press Retry to try again.', start);
    });
  };
  start();
})();`;

const CSS = `
.big { font-size: 24px; font-weight: 600; line-height: 1; width: 40px; flex: none; }
.next { padding: 12px 16px; border-top: 1px solid var(--line); }
.next:empty { display: none; }
@media (max-width: 600px) { .rows > li > .grow { flex-basis: calc(100% - 52px); } }
`;

// Whether this server has the Match page on. The page list names this page too, so it is read when asked, not at load.
export const matchPageOn = async (env: Record<string, string | undefined> = process.env): Promise<boolean> => {
  const { PAGES } = await import('./index.ts');
  return PAGES.some((page) => page.uri === MATCH_PAGE_URI && page.enabled(env));
};

const isOn = (env: Record<string, string | undefined>): boolean => env[PAGES_FLAG] === '1' || env[DEMO_FLAG] === '1';

export const TODAY_VIEW: PageShell = { section: 'Today', script: SCRIPT, css: CSS, opener: TODAY_OPEN_TOOL, opens: () => [CHECK_VIEW, MATCH_VIEW] };

export const TODAY_PAGE: PageDefinition = {
  uri: TODAY_PAGE_URI,
  name: 'WealFlow Today',
  description: 'What needs the advisor now: documents read, lines to check, documents with no client match, could not be read, being read.',
  enabled: isOn,
  html: () => pageHtml(TODAY_VIEW),
  opener: {
    name: TODAY_OPEN_TOOL,
    description: 'Show what needs the advisor today in WealFlow: documents read, lines to check (as Check answers counts them), documents with no client match, documents that could not be read, and documents being read. Answers the five counts.',
    inputSchema: { type: 'object', properties: {} },
    // The model sees only the five counts, never a name or a title.
    handler: async (_args, context) => {
      const counts = await loadTodayCounts(context);
      return { text: todayCountsText(counts), data: countsOnly(counts) };
    },
  },
  pageTools: [
    {
      name: TODAY_LOAD_TOOL,
      description: 'Loads the WealFlow Today page: the five counts and short previews. Page only.',
      inputSchema: { type: 'object', properties: {} },
      handler: async (_args, context) => {
        const data = await loadToday(context);
        return { text: todayCountsText(data), data: { ...data, matchOpens: await matchPageOn() } };
      },
    },
  ],
};
