import { pageHtml } from '../frame/shell.ts';
import type { PageDefinition } from '../registry.ts';

// #1304 test page, on the #1305 frame: proves a page shows in the chat and its button reaches a page-only tool.
export const HELLO_PAGE_URI = 'ui://wealflow/hello';
export const HELLO_BUTTON_TOOL = 'wealflow_test_page_button';

const SCRIPT = `(function () {
  'use strict';
  var r = window.wfRender;
  var page = document.getElementById('page');
  var status = r.el('p', { className: 'sub', text: 'Connecting to the chat app...', attrs: { role: 'status' } });
  var answer = r.el('p', { className: 'm', text: 'Not called yet.' });
  var button = r.el('button', { className: 'pri', text: 'Call the tool', attrs: { type: 'button', disabled: true } });
  r.guard(button, function () {
    r.replace(answer, ['Calling...']);
    return window.wealflow.callTool('${HELLO_BUTTON_TOOL}', {}).then(function (result) {
      var data = result && result.structuredContent;
      r.replace(answer, [data && data.message ? data.message : window.wealflow.textOf(result)]);
    }, function (error) {
      r.replace(answer, ['The tool did not answer: ' + error.message + '. Press the button to try again.']);
    });
  });
  r.replace(page, [
    r.el('div', { className: 'head' }, [r.el('div', {}, [r.el('h1', { text: 'Test page' }), status])]),
    r.el('ul', { className: 'rows' }, [
      r.el('li', {}, [r.el('div', { className: 'grow' }, [r.el('div', { className: 't', text: 'Page-only tool' }), answer]), button]),
    ]),
  ]);
  window.wealflow.connect({ name: 'wealflow-test-page', version: '0.1.0' }).then(function (result) {
    var host = result && result.hostInfo && result.hostInfo.name;
    r.replace(status, ['Connected to ' + (host || 'the chat app') + '.']);
    button.disabled = false;
  }, function (error) {
    r.error(page, 'Could not connect to the chat app: ' + error.message);
  });
})();`;

export const HELLO_PAGE: PageDefinition = {
  uri: HELLO_PAGE_URI,
  name: 'WealFlow test page',
  description: 'A tiny page that proves pages show in this chat app.',
  enabled: (env) => env.WEALFLOW_MCP_PAGE_TEST === '1',
  html: () => pageHtml({ section: 'Test page', script: SCRIPT, opener: 'wealflow_test_page' }),
  opener: {
    name: 'wealflow_test_page',
    description: 'Show the WealFlow test page.',
    inputSchema: { type: 'object', properties: {} },
    handler: () => ({
      text: 'The WealFlow test page is open in the chat. If only this text shows, this chat app does not show pages.',
      textWithoutPage: 'This chat app did not say it shows pages, so the WealFlow test page cannot open here.',
    }),
  },
  pageTools: [
    {
      name: HELLO_BUTTON_TOOL,
      description: 'Answers the button on the WealFlow test page. Page only.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => ({ text: 'Page-only tool reached', data: { message: 'Page-only tool reached' } }),
    },
  ],
};
