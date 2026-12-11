// #1406: a page button opens the next page in place, in the same frame, with no sentence sent to the chat.
// The button's page calls that page's own opening tool itself (an MCP Apps tools/call, which the chat app passes on
// without asking anyone), takes the key the opener answers with, and runs that page's own script into #page with:
// - its own key only: every tool call it makes carries the key its opener gave, never the key of the page under it, so
//   a key for one client still opens only that client (the server's #1366/#1372 rule is not changed);
// - the same render helper, so every value is still text and SIN-shaped runs are masked on the page as well;
// - a Back button above it that loads the page under it again, from its own opener with a key of its own, so it shows
//   what is saved now (#1407 review), never the numbers from before.
// The bar, the demo note and everything outside #page stay. Only the shown page's own styles apply.
// Anything else (no key in the answer, an error, a chat app that refuses, a page this frame does not carry) is refused,
// and the button falls back to what it did before: the sentence to the chat, or the words to type.

// Each page is named by its opening tool, never by its ui:// address, so the page holds no address.
export type InPlaceView = { opener: string; section: string; script: string };

export const BACK_WORDS = 'Back to ';

const js = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

// views: the pages this page can open in place. Each page script runs inside function (window, document), so its
// window.wealflow and document.getElementById('page') are the ones made for it here.
export const inPlaceJs = (own: { opener: string; section: string }, views: readonly InPlaceView[]): string => `(function () {
  'use strict';
  var wf = window.wealflow;
  var r = window.wfRender;
  var page = document.getElementById('page');
  // a chat app that never answers: the button falls back after this, not after the messenger's 30 seconds
  var OPEN_WAIT_MS = 5000;
  // after Back, how long the page under it may take to draw before its held height is let go (#1407 review)
  var DRAW_WAIT_MS = 1000;
  var VIEWS = {};
${views.map((view) => `  VIEWS[${js(view.opener)}] = { section: ${js(view.section)}, run: function (window, document) {\n${view.script}\n} };`).join('\n')}
  // the page the model opened; its words come with tool-input, so Back can load it again the way it was opened
  var root = { opener: ${js(own.opener)}, section: ${js(own.section)}, args: {} };
  // heard: the chat app said what the page was opened for; until it has, Back never guesses empty words for it
  var heard = false;
  wf.on('ui/notifications/tool-input', function (params) { if (params && params.arguments && typeof params.arguments === 'object') { root.args = Object.assign({}, params.arguments); heard = true; } });
  var here = root;
  // each entry: the page under the shown one ({ opener, section, args }) and the words of the button that left it
  var under = [];

  // only the shown page's own styles apply; the bar and the title name the shown page
  var show = function (at) {
    here = at;
    if (typeof document.querySelectorAll === 'function') {
      Array.prototype.forEach.call(document.querySelectorAll('style[data-page]'), function (style) { style.media = style.getAttribute('data-page') === at.opener ? 'all' : 'not all'; });
    }
    var bar = document.getElementById('wf-section');
    if (bar) bar.textContent = 'WealFlow \\u00b7 ' + at.section;
    document.title = 'WealFlow \\u00b7 ' + at.section;
  };

  // The opener's answer, with the key it gave: the page's own tool call, never a chat message. No answer in time, an
  // error or no key is a refusal.
  var ask = function (opener, args) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('The chat app did not answer')); }, OPEN_WAIT_MS);
      wf.request('tools/call', { name: opener, arguments: Object.assign({}, args) }).then(function (result) {
        clearTimeout(timer);
        var token = wf.keyIn(result);
        if (!result || result.isError || !token) reject(new Error('The chat app did not open the page here'));
        else resolve({ result: result, token: token });
      }, function (error) { clearTimeout(timer); reject(error); });
    });
  };

  // What the page shown here gets as its window: its own key on every call, its opener's answer as its first result.
  var scoped = function (at, got) {
    var key = { token: got.token, opener: at.opener, args: at.args };
    return {
      wfRender: r,
      wfInPlace: window.wfInPlace,
      wealflow: Object.freeze({
        connect: function () { return Promise.resolve({ hostInfo: wf.host.info, hostCapabilities: wf.host.capabilities }); },
        callTool: function (name, callArgs) { return wf.callTool(name, callArgs, key); },
        request: wf.request, notify: wf.notify, log: wf.log, textOf: wf.textOf, keyIn: wf.keyIn, host: wf.host,
        firstResult: Promise.resolve(got.result),
        on: function (method, handler) {
          if (method === 'ui/notifications/tool-input') handler({ arguments: Object.assign({}, at.args) });
          else if (method !== 'ui/notifications/tool-result') wf.on(method, handler);
        },
      }),
    };
  };
  var run = function (at, got, box) {
    try {
      VIEWS[at.opener].run(scoped(at, got), { getElementById: function (id) { return id === 'page' ? box : document.getElementById(id); } });
    } catch (error) {
      r.error(box, 'The page could not be shown: ' + String(error && error.message || error));
    }
  };

  // The frame for a page: Back to the page under it (when there is one) above the page's own region.
  var frame = function (at) {
    var top = under[under.length - 1];
    var backButton = top ? r.el('button', { text: ${js(BACK_WORDS)} + top.at.section, attrs: { type: 'button' }, onClick: back }) : null;
    var box = r.el('div', {});
    r.replace(page, [backButton ? r.el('div', { className: 'btns inplace-back' }, [backButton]) : null, box]);
    show(at);
    return { box: box, backButton: backButton };
  };
  var focus = function (node) { if (node && typeof node.focus === 'function') node.focus(); };
  var nodesIn = function (node) { return [node].concat(node.children ? Array.prototype.reduce.call(node.children, function (all, child) { return all.concat(nodesIn(child)); }, []) : []); };
  var tagIs = function (node, tag) { return !!node.tagName && node.tagName.toLowerCase() === tag; };
  var buttonsIn = function (node) { return nodesIn(node).filter(function (one) { return tagIs(one, 'button'); }); };
  // a page is still loading while its region is empty or shows a loading line (render.ts: p.state)
  var drawn = function (box) { return !!box.firstChild && !nodesIn(box).some(function (one) { return tagIs(one, 'p') && (' ' + one.className + ' ').indexOf(' state ') >= 0; }); };

  // Back loads the page under it again, the way it was opened (its own opener, its own words, a fresh key of its own),
  // so it shows what is saved now. While it loads, the page keeps its height and says so; if it cannot load, it says
  // why with Retry, never the numbers from before. Once the page has drawn (DRAW_WAIT_MS at most) the height is let go,
  // and focus goes to the button that left it, or to the page's heading when that button is gone after a save (or, if
  // the page has not drawn by then and has no Back, to its region). Focus
  // the advisor has moved off the loading line is never taken back.
  var back = function () {
    var last = under.pop();
    if (!last) return;
    var height = typeof page.offsetHeight === 'number' ? page.offsetHeight : 0;
    if (height && page.style) page.style.minHeight = height + 'px';
    var shown = frame(last.at);
    var settle = function () { if (page.style) page.style.minHeight = ''; };
    var reload;
    var fail = function (error) {
      settle();
      r.error(shown.box, 'Could not load ' + last.at.section + ' again: ' + String(error && error.message || error) + '. Nothing was changed.', reload);
      focus(buttonsIn(shown.box)[0]);
    };
    reload = function () {
      var line = r.el('p', { className: 'state', text: 'Loading ' + last.at.section + '...', attrs: { role: 'status', tabindex: '-1' } });
      r.replace(shown.box, [line]);
      focus(line);
      // still where Back put it: on the loading line, or on nothing once the page drew over that line
      var untouched = function () { var active = document.activeElement; return !active || active === line || active === document.body || active.isConnected === false; };
      if (last.at === root && !heard) {
        fail(new Error('the chat app did not say what this page was opened for'));
        return Promise.resolve();
      }
      return ask(last.at.opener, last.at.args).then(function (got) {
        run(last.at, got, shown.box);
        var waited = 0;
        var land = function () {
          if (shown.box.isConnected === false) return;
          if (!drawn(shown.box) && waited < DRAW_WAIT_MS) { waited += 50; setTimeout(land, 50); return; }
          settle();
          if (!untouched()) return;
          var all = buttonsIn(shown.box);
          var again = all.filter(function (button) { return button.textContent === last.label && !button.disabled; })[0];
          var heading = again ? null : nodesIn(shown.box).filter(function (one) { return tagIs(one, 'h1'); })[0];
          if (heading) heading.setAttribute('tabindex', '-1');
          var target = again || heading || all[0] || shown.backButton;
          // the first page, not drawn yet at the cap, has nothing to focus: its region, so focus never rests on the body
          if (!target) { shown.box.setAttribute('tabindex', '-1'); target = shown.box; }
          focus(target);
        };
        land();
      }, fail);
    };
    return reload();
  };

  // opener: the opening tool of the page to show; from: the button pressed
  var open = function (opener, args, from) {
    if (!Object.prototype.hasOwnProperty.call(VIEWS, opener)) return Promise.reject(new Error('This page cannot open that page here'));
    var at = { opener: opener, section: VIEWS[opener].section, args: Object.assign({}, args || {}) };
    return ask(opener, at.args).then(function (got) {
      under.push({ at: here, label: from ? from.textContent : null });
      var shown = frame(at);
      focus(shown.backButton);
      run(at, got, shown.box);
    });
  };

  window.wfInPlace = Object.freeze({ open: open, back: back });
})();`;

export const IN_PLACE_CSS = `
.inplace-back { padding: 12px 16px 0; }
`;
