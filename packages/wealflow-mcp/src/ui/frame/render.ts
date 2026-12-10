import { UUID_PATTERN_SOURCE, maskSin } from '../../mask.ts';

// The page side of rendering: every value goes into the page as text (textContent or a text node),
// never as HTML. Data is already masked by the server; the page masks SIN-shaped runs once more, with the
// server's own mask function (#1322). A string that is wholly a record id passes, as on the server.
export const RENDER_JS = `(function () {
  'use strict';
  var maskSin = ${maskSin.toString()};
  var UUID = new RegExp(${JSON.stringify(UUID_PATTERN_SOURCE)}, 'i');
  // No on* handlers, no src, href, style or action: nothing a value could use to load or run anything.
  var ALLOWED_ATTRS = ['id', 'role', 'type', 'disabled', 'for', 'name', 'value', 'placeholder', 'inputmode', 'autocomplete',
    'colspan', 'scope', 'title', 'aria-label', 'aria-live', 'aria-busy', 'aria-describedby', 'aria-hidden', 'data-id',
    // #1369: tabindex, so a tag focus moves to after a save can hold it (only -1 is used)
    'tabindex'];
  // Tags that run, load, link, navigate or post: never built from a page script.
  var DENIED_TAGS = ['script', 'style', 'iframe', 'frame', 'object', 'embed', 'a', 'img', 'image', 'picture', 'source', 'video',
    'audio', 'track', 'form', 'base', 'link', 'meta', 'svg', 'math', 'template', 'noscript'];

  var text = function (value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' && !isFinite(value)) return '';
    var plain = String(value);
    return UUID.test(plain) ? plain : maskSin(plain);
  };

  var el = function (tag, options, children) {
    var name = String(tag).toLowerCase();
    if (!/^[a-z][a-z0-9]*$/.test(name) || DENIED_TAGS.indexOf(name) !== -1) throw new Error('Tag not allowed: ' + name);
    var node = document.createElement(name);
    var opts = options || {};
    if (opts.className) node.className = String(opts.className);
    if (opts.text !== undefined) node.textContent = text(opts.text);
    var attrs = opts.attrs || {};
    Object.keys(attrs).forEach(function (name) {
      if (ALLOWED_ATTRS.indexOf(name) === -1) throw new Error('Attribute not allowed: ' + name);
      var value = attrs[name];
      if (value === false || value === null || value === undefined) return;
      node.setAttribute(name, value === true ? '' : text(value));
    });
    if (typeof opts.onClick === 'function') node.addEventListener('click', opts.onClick);
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'object' ? child : document.createTextNode(text(child)));
    });
    return node;
  };

  var replace = function (target, children) {
    while (target.firstChild) target.removeChild(target.firstChild);
    (children || []).forEach(function (child) {
      if (child) target.appendChild(typeof child === 'object' ? child : document.createTextNode(text(child)));
    });
  };

  // The three waiting states every data region has: loading, empty (what + one action), error (what + Retry).
  var loading = function (target, label) {
    replace(target, [el('p', { className: 'state', text: label || 'Loading...', attrs: { role: 'status' } })]);
  };
  var empty = function (target, message, action) {
    replace(target, [el('div', { className: 'state' }, [el('p', { text: message }), action || null])]);
  };
  var error = function (target, message, retry) {
    var button = typeof retry === 'function' ? el('button', { text: 'Retry', attrs: { type: 'button' }, onClick: retry }) : null;
    replace(target, [el('div', { className: 'state error', attrs: { role: 'alert' } }, [el('p', { text: message }), button])]);
  };

  // A button that cannot be pressed twice while its work runs.
  var guard = function (button, work) {
    var busy = false;
    button.addEventListener('click', function () {
      if (busy) return;
      busy = true;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      Promise.resolve().then(work).catch(function () {}).then(function () {
        busy = false;
        button.disabled = false;
        button.removeAttribute('aria-busy');
      });
    });
    return button;
  };

  window.wfRender = Object.freeze({ el: el, text: text, replace: replace, loading: loading, empty: empty, error: error, guard: guard });
})();`;
