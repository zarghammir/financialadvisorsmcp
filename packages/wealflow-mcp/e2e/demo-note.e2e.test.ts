// #1389: the package goes public, so the made-up Chen family is said to be made up where the advisor sees it.
// Ways this could fail:
// - a page is built somewhere other than the shared frame and shows no note in demo mode
// - the note shows in real mode, on real clients
// - the note is said twice, or away from the top bar
// - the note goes into the page unescaped, so a later note could add markup
// - the note is hard to read in light or dark (under 4.5:1), or takes its own colours or type

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_MIME_TYPE } from '../src/pages.ts';
import { PAGES } from '../src/ui/pages/index.ts';
import { DEMO_NOTE, demoNoteHtml, pageHtml } from '../src/ui/frame/shell.ts';
import { FRAME_CSS } from '../src/ui/frame/style.ts';
import { startStdio, withDemoEnv } from './page-harness.ts';

// The note sits straight under the bar, once, before the page's own region.
const UNDER_THE_BAR = `</span></div>\n<p class="demo-note">${DEMO_NOTE}</p>\n<main id="page"`;
const timesIn = (html: string, words: string): number => html.split(words).length - 1;
const assertNote = (html: string, where: string) => {
  assert.equal(timesIn(html, DEMO_NOTE), 1, `${where}: the note once`);
  assert.ok(html.includes(UNDER_THE_BAR), `${where}: the note under the bar`);
};
const assertNoNote = (html: string, where: string) => {
  assert.equal(timesIn(html, DEMO_NOTE), 0, `${where}: no note`);
  assert.doesNotMatch(html, /demo-note"|made up/, `${where}: no note`);
};

test('every page says the demo family is made up in demo mode, and never in real mode', async () => {
  assert.ok(PAGES.length >= 8, `${PAGES.length} pages`);
  const shown = await withDemoEnv(true, async () => PAGES.map((page) => [page.uri, page.html()] as const));
  for (const [uri, html] of shown) assertNote(html, `demo ${uri}`);
  const real = await withDemoEnv(false, async () => PAGES.map((page) => [page.uri, page.html()] as const));
  for (const [uri, html] of real) assertNoNote(html, `real ${uri}`);
  const counted = `${shown.filter(([, html]) => html.includes(DEMO_NOTE)).length} of ${PAGES.length}`;
  assert.equal(counted, `${PAGES.length} of ${PAGES.length}`, 'demo pages with the note');
  assert.equal(real.filter(([, html]) => html.includes(DEMO_NOTE)).length, 0, 'real pages with the note');
});

test('over stdio, every page the server lists carries the note in demo mode and none in real mode', async () => {
  const modes: Array<{ demo: boolean; env: Record<string, string> }> = [
    { demo: true, env: { WEALFLOW_MCP_DEMO: '1', WEALFLOW_MCP_PAGE_TEST: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9' } },
    { demo: false, env: { WEALFLOW_MCP_PAGES: '1', WEALFLOW_MCP_PAGE_TEST: '1', WEALFLOW_API_URL: 'http://127.0.0.1:9' } },
  ];
  for (const mode of modes) {
    const server = startStdio(mode.env);
    try {
      await server.initialize();
      const listed = ((await server.request('resources/list')).result as { resources: Array<{ uri: string }> }).resources;
      assert.deepEqual(listed.map((page) => page.uri).sort(), PAGES.map((page) => page.uri).sort(), 'every page listed');
      for (const { uri } of listed) {
        const read = (await server.request('resources/read', { uri })).result as { contents: Array<{ mimeType: string; text: string }> };
        assert.equal(read.contents[0].mimeType, PAGE_MIME_TYPE);
        if (mode.demo) assertNote(read.contents[0].text, `stdio demo ${uri}`);
        else assertNoNote(read.contents[0].text, `stdio real ${uri}`);
      }
    } finally {
      server.stop();
    }
  }
});

test('#1390 review: the note is escaped like every other word in the page, and still reads the same', () => {
  const marked = demoNoteHtml(`<b class="x">Chen & Co's</b>`);
  assert.equal(marked, '<p class="demo-note">&lt;b class=&quot;x&quot;&gt;Chen &amp; Co&#39;s&lt;/b&gt;</p>\n');
  assert.doesNotMatch(marked, /<b/, 'no markup from the note');
  // The note today has nothing to escape, so the advisor sees the same words as before.
  assert.equal(demoNoteHtml(), `<p class="demo-note">${DEMO_NOTE}</p>\n`);
});

test('a made-up note with & and < goes through the whole page builder escaped, never as markup', () => {
  const demo = { WEALFLOW_MCP_DEMO: '1' };
  const shell = { section: 'Today', script: 'void 0;' };
  const html = pageHtml(shell, demo, 'Demo: Chen & Co <b>made up</b>');
  assert.ok(html.includes('</span></div>\n<p class="demo-note">Demo: Chen &amp; Co &lt;b&gt;made up&lt;/b&gt;</p>\n<main id="page"'), 'escaped, under the bar');
  assert.doesNotMatch(html, /<b>|Chen & Co/, 'no markup and no bare & from the note');
  // without the seam, the page is what it always was
  assert.equal(pageHtml(shell, demo), pageHtml(shell, demo, DEMO_NOTE));
  assert.equal(pageHtml(shell, {}, 'Demo: Chen & Co <b>made up</b>'), pageHtml(shell, {}), 'never a note in real mode');
});

// WCAG relative luminance of a #rrggbb colour.
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const tokenOf = (name: string): [string, string] => {
  const found = new RegExp(`--${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`).exec(FRAME_CSS);
  assert.ok(found, `--${name} token`);
  return [found[1], found[2]];
};
const contrast = (one: string, two: string): number => {
  const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

test('the note uses the bar\'s own type and colour tokens and reads at 4.5:1 or more in light and dark', () => {
  const rule = /\.demo-note \{([^}]*)\}/.exec(FRAME_CSS)?.[1] ?? '';
  assert.match(rule, /color: var\(--mute\)/);
  assert.match(rule, /font-size: 12px/);
  assert.doesNotMatch(rule, /background|#[0-9a-f]{3}|white-space|width/, 'sits on the page colour, wraps, no own colours');
  const [mute, bg] = [tokenOf('mute'), tokenOf('bg')];
  for (const theme of [0, 1]) {
    const ratio = contrast(mute[theme], bg[theme]);
    assert.ok(ratio >= 4.5, `${theme === 0 ? 'light' : 'dark'}: ${ratio.toFixed(2)}:1`);
  }
});
