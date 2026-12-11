import { isDemoMode } from '../../config.ts';
import { MESSENGER_JS } from './messenger.ts';
import { RENDER_JS } from './render.ts';
import { FRAME_CSS } from './style.ts';

// Sealed: nothing may load from anywhere, no network calls, no forms, no frames.
export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

// The WealFlow mark from the mockups, inline so nothing loads.
const LOGO_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="1" y="1" width="14" height="14" rx="4" fill="currentColor"/>'
  + '<path d="M4 5l1.6 6L8 6.5 10.4 11 12 5" fill="none" stroke="var(--bg)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// #1389: in demo mode every page says once, under the bar, that its clients are made up. Never in real mode.
export const DEMO_NOTE = 'Demo: the Chen family is made up. No real client data.';
// The note's line under the bar. Escaped like every other word placed into the page, so a later note can never add markup.
export const demoNoteHtml = (text: string = DEMO_NOTE): string => `<p class="demo-note">${escapeHtml(text)}</p>\n`;

export type PageShell = {
  // Shown in the top bar after "WealFlow · ". Fixed words from the page's own file, never data.
  section: string;
  // The page's own script. It renders into #page with window.wfRender only.
  script: string;
  // Extra CSS for this page only.
  css?: string;
  // #1325: the page's own opening tool, which it calls to renew an expired key (ui/frame/messenger.ts).
  opener?: string;
};

// Every WealFlow page is this frame: sealed head, the WealFlow bar, one #page region, the messenger,
// the text-only render helper, then the page's own script. A </script> inside a page script is refused.
// The demo flag is read when the page is served (as config.ts reads it), so every page gets the note from here.
// noteText exists only so a test can send a note with markup through the whole page; pages never pass it.
export const pageHtml = (shell: PageShell, env: Record<string, string | undefined> = process.env, noteText: string = DEMO_NOTE): string => {
  for (const code of [shell.script, shell.css ?? '']) {
    if (/<\/(script|style)/i.test(code)) throw new Error('A page script or style may not close its own tag');
  }
  const section = escapeHtml(shell.section);
  const note = isDemoMode(env) ? demoNoteHtml(noteText) : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
${shell.opener === undefined ? '' : `<meta name="wealflow-opener" content="${escapeHtml(shell.opener)}">\n`}<title>WealFlow · ${section}</title>
<style>${FRAME_CSS}${shell.css ?? ''}</style>
</head>
<body>
<div class="app">
<div class="bar">${LOGO_SVG}<span>WealFlow · ${section}</span></div>
${note}<main id="page" aria-live="polite"><p class="state" role="status">Loading...</p></main>
</div>
<script>${MESSENGER_JS}</script>
<script>${RENDER_JS}</script>
<script>${shell.script}</script>
</body>
</html>
`;
};
