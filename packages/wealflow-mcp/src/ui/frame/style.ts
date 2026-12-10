// The shared WealFlow look, from the approved chat-page mockups (Dec 8): neutral greys, one blue accent,
// 24/16/14/12 type, tabular figures, 8px panel radius, 6px controls. The system font stands in for Inter,
// because a sealed page loads no fonts. Light and dark follow the chat app's theme.
export const FRAME_CSS = `
:root {
  color-scheme: light dark;
  --bg: light-dark(#ffffff, #212121);
  --soft: light-dark(#f1f1f0, #2b2b2b);
  --chat: light-dark(#fbfbfa, #1a1a1a);
  --line: light-dark(#e4e4e2, #353535);
  --edge: light-dark(#8c8c8c, #7c7c7c);
  --ink: light-dark(#1d1d1d, #ececec);
  --mute: light-dark(#5a5a5a, #a9a9a9);
  --acc: light-dark(#1961ed, #76a3ff);
  --on-acc: light-dark(#ffffff, #0c1730);
  --warn-bg: light-dark(#fff3dc, #3a2b10);
  --warn: light-dark(#8a4a00, #f3c46e);
  --ok-bg: light-dark(#e7f5ec, #173323);
  --ok: light-dark(#16703e, #71d49c);
  --bad: light-dark(#b3261e, #ff8a80);
  --font: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
* { box-sizing: border-box; min-width: 0; }
html, body { margin: 0; background: transparent; }
body { color: var(--ink); font: 14px/1.5 var(--font); font-feature-settings: "tnum" 1; overflow-x: clip; }
.app { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.bar { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--mute); }
.demo-note { padding: 8px 16px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--mute); }
.bar svg { width: 16px; height: 16px; flex: none; color: var(--acc); }
.head { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 16px; }
h1 { font-size: 18px; font-weight: 600; margin: 0; line-height: 1.3; }
p { margin: 0; overflow-wrap: anywhere; }
.sub { color: var(--mute); font-size: 13px; margin: 2px 0 0; }
.btns { display: flex; flex-wrap: wrap; gap: 8px; }
button { font: inherit; font-weight: 500; font-size: 14px; min-height: 36px; padding: 0 14px; border-radius: 6px; border: 1px solid var(--edge); background: var(--bg); color: var(--ink); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
button:hover:not(:disabled) { background: var(--soft); }
button.pri { background: var(--acc); border-color: var(--acc); color: var(--on-acc); }
button.pri:hover:not(:disabled) { background: var(--acc); filter: brightness(1.06); }
button:disabled { opacity: .55; cursor: not-allowed; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
@media (pointer: coarse) { button { min-height: 44px; } }
@media (prefers-reduced-motion: no-preference) { button { transition: transform 120ms cubic-bezier(.23,1,.32,1); } button:active:not(:disabled) { transform: scale(.97); } }
.rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
.rows > li { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.rows > li:last-child { border-bottom: 0; }
.grow { flex: 1 1 220px; }
.t { font-weight: 500; }
.m { color: var(--mute); font-size: 13px; }
.lbl { font-size: 12px; font-weight: 600; color: var(--mute); padding: 12px 16px 6px; margin: 0; }
.pill { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
.pill.warn { background: var(--warn-bg); color: var(--warn); }
.pill.ok { background: var(--ok-bg); color: var(--ok); }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { font-size: 12px; font-weight: 500; color: var(--mute); text-align: left; padding: 8px 16px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
td { padding: 12px 16px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
.num { text-align: right; white-space: nowrap; }
label { display: block; font-size: 13px; font-weight: 500; margin: 0 0 4px; }
input { font: inherit; font-size: 16px; min-height: 40px; padding: 0 12px; border: 1px solid var(--edge); border-radius: 6px; background: var(--bg); color: var(--ink); width: 100%; }
.foot { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 14px 16px; background: var(--chat); border-top: 1px solid var(--line); }
.state { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 16px; color: var(--mute); }
.state.error { color: var(--bad); }
@media (max-width: 600px) { th, td { padding-left: 12px; padding-right: 12px; } }
`;
