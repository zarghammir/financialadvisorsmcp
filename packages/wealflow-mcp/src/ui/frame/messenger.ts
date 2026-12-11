// The page side of the MCP Apps messenger (spec 2026-01-26), hand-written so the page loads nothing.
// The page and the chat app talk JSON-RPC 2.0 over window.postMessage. The page asks with
// ui/initialize, then says ui/notifications/initialized; the chat app then sends tool-input,
// tool-result and host-context-changed. tools/call from the page reaches only tools whose
// _meta.ui.visibility includes "app". Every value is shown with textContent, never as HTML.
// #1325: a page left open past its key's 30 minutes. The server refuses with an "expired" mark (_meta or
// structuredContent). The page calls its own opening tool (named in its <meta name="wealflow-opener">) with the words
// it opened with, takes the new key (same page only) and tries the refused call once more. Nothing ran on the refused
// call, so nothing happens twice. A second refusal shows PAGE_EXPIRED_WORDS (below) on the page.
// What a page says when its key ran out and could not be renewed; each page puts it after its own words
// ("Could not load the client: ..."), so it starts small and has no full stop.
export const PAGE_EXPIRED_WORDS = 'the page was open for more than 30 minutes. Try again, or ask Claude to open it again';

export const MESSENGER_JS = String.raw`(function () {
  'use strict';
  var PROTOCOL_VERSION = '2026-01-26';
  var TIMEOUT_MS = 30000;
  var nextId = 1;
  var pending = new Map();
  var listeners = new Map();
  var host = { info: null, capabilities: null, context: {} };

  var post = function (message) { window.parent.postMessage(message, '*'); };
  var on = function (method, handler) { listeners.set(method, (listeners.get(method) || []).concat([handler])); };

  var emit = function (method, params) {
    (listeners.get(method) || []).forEach(function (handler) {
      try { handler(params || {}); } catch (error) { log('error', String(error && error.message || error)); }
    });
  };

  var log = function (level, text) { post({ jsonrpc: '2.0', method: 'notifications/message', params: { level: level, data: text } }); };

  var answerHost = function (message) {
    if (message.method === 'ui/resource-teardown' || message.method === 'ping') {
      emit(message.method, message.params);
      post({ jsonrpc: '2.0', id: message.id, result: {} });
      return;
    }
    post({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  };

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return;
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) answerHost(message);
      else emit(message.method, message.params);
      return;
    }
    var waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(message.error.message || 'The chat app refused the request'));
    else waiter.resolve(message.result);
  });

  var request = function (method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error('No answer from the chat app'));
      }, TIMEOUT_MS);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      post({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
    });
  };

  var notify = function (method, params) { post({ jsonrpc: '2.0', method: method, params: params || {} }); };

  // Host colours and fonts arrive as CSS variables; the page's own tokens fall back to them.
  var applyContext = function (context) {
    if (!context || typeof context !== 'object') return;
    host.context = Object.assign({}, host.context, context);
    var root = document.documentElement;
    if (context.theme === 'light' || context.theme === 'dark') root.setAttribute('data-theme', context.theme);
    var variables = context.styles && context.styles.variables;
    if (variables && typeof variables === 'object') {
      Object.keys(variables).forEach(function (name) {
        if (name.indexOf('--') === 0 && typeof variables[name] === 'string') root.style.setProperty(name, variables[name]);
      });
    }
  };
  on('ui/notifications/host-context-changed', applyContext);

  // The first tool result is the data the page opened with (the model tool's structuredContent).
  // The page key comes in its _meta and in structuredContent (a chat app may pass only one); every page-only
  // tool call sends it back, or the server refuses it. A key that comes late is kept, so Retry works.
  // mine: the page's own key; a page opened in place (#1406) has its own { token, opener, args }.
  var mine = { token: null, opener: null, args: {} };
  var tokenWaiters = [];
  var keyIn = function (result) {
    var token = result && ((result._meta && result._meta['wealflow/pageToken']) || (result.structuredContent && result.structuredContent.wealflowPageToken));
    return typeof token === 'string' && token !== '' ? token : null;
  };
  var firstResult = new Promise(function (resolve) {
    on('ui/notifications/tool-result', function (result) {
      var token = keyIn(result);
      // First key wins: it sets the page; a later key replaces it only for that same page (the part before "z").
      if (token && mine.token && token.split('z')[0] !== mine.token.split('z')[0]) token = null;
      if (token) {
        mine.token = token;
        tokenWaiters.splice(0).forEach(function (wake) { wake(token); });
      } else log('warning', 'The chat app sent no usable WealFlow page key');
      resolve(result);
    });
  });

  var waitForToken = function () {
    if (mine.token) return Promise.resolve(mine.token);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('The page has no key from the chat app yet')); }, TIMEOUT_MS);
      tokenWaiters.push(function (token) { clearTimeout(timer); resolve(token); });
    });
  };

  var watchSize = function () {
    if (typeof ResizeObserver !== 'function') return;
    var last = '';
    new ResizeObserver(function () {
      var root = document.documentElement;
      var size = { width: Math.ceil(root.scrollWidth), height: Math.ceil(root.scrollHeight) };
      var key = size.width + 'x' + size.height;
      if (key === last) return;
      last = key;
      notify('ui/notifications/size-changed', size);
    }).observe(document.body);
  };

  var connect = function (appInfo) {
    return request('ui/initialize', { protocolVersion: PROTOCOL_VERSION, appInfo: appInfo, appCapabilities: {} })
      .then(function (result) {
        host.info = (result && result.hostInfo) || null;
        host.capabilities = (result && result.hostCapabilities) || null;
        applyContext((result && result.hostContext) || {});
        notify('ui/notifications/initialized', {});
        watchSize();
        return result;
      });
  };

  var textOf = function (result) {
    var content = (result && Array.isArray(result.content)) ? result.content : [];
    return content.filter(function (item) { return item && item.type === 'text'; })
      .map(function (item) { return String(item.text); }).join('\n');
  };

  // A key past its 30 minutes (#1325, see the note at the top): renew it through its page's own opener, try once more.
  var openerMeta = typeof document.querySelector === 'function' ? document.querySelector('meta[name="wealflow-opener"]') : null;
  mine.opener = openerMeta ? openerMeta.getAttribute('content') : null;
  on('ui/notifications/tool-input', function (params) { if (params && params.arguments && typeof params.arguments === 'object') mine.args = params.arguments; });
  var renewFrom = function (key, result) {
    var token = keyIn(result);
    if (token && (!key.token || token.split('z')[0] === key.token.split('z')[0])) key.token = token;
    return Boolean(token && key.token === token);
  };
  var expired = function (result) {
    return Boolean(result && result.isError && ((result._meta && result._meta['wealflow/pageKey'] === 'expired') || (result.structuredContent && result.structuredContent.pageKeyExpired === true)));
  };
  var callTool = function (name, args, key) {
    var held = key || mine;
    var send = function () {
      return (key ? Promise.resolve(key.token) : waitForToken()).then(function (token) { return request('tools/call', { name: name, arguments: Object.assign({}, args || {}, { pageToken: token }) }); });
    };
    return send().then(function (result) {
      if (!expired(result) || !held.opener) return result;
      return request('tools/call', { name: held.opener, arguments: Object.assign({}, held.args) }).then(function (answer) { return renewFrom(held, answer); }, function () { return false; })
        .then(function (renewed) { return renewed ? send() : result; });
    }).then(function (result) {
      renewFrom(held, result);
      if (expired(result)) throw Object.assign(new Error(${JSON.stringify(PAGE_EXPIRED_WORDS)}), { expired: true });
      if (result && result.isError) throw new Error(textOf(result) || 'The tool failed');
      return result;
    });
  };

  window.wealflow = Object.freeze({ connect: connect, callTool: callTool, request: request, notify: notify, on: on, log: log, textOf: textOf, keyIn: keyIn, host: host, firstResult: firstResult });
})();`;
