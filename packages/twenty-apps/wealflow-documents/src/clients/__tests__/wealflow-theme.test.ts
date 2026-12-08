import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { THEME_DARK, THEME_LIGHT, themeCssVariables } from 'twenty-ui/theme';

import { LINE, listRowStyle, placeholderStyle, WEALFLOW_THEME } from '../../components/wealflow-theme.ts';

const COMPONENTS = new URL('../../components/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, COMPONENTS), 'utf8');
const COLOUR = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|'white'|, white\)/;
// the screens that took their colours from fallbacks in their own style lists (#1125)
const CONVERTED = ['facts-review.front-component.tsx', 'document-review.tsx', 'client-field-search.front-component.tsx'];

// A screen is drawn inside KitTheme when it wraps itself, or when it only draws shared parts that do.
// Replaced below: any <KitTheme> in the file counted, so a page view drawn around it slipped past.
// const drawnInKitTheme = (source: string, readPart: (name: string) => string): boolean => {
//   if (/<KitTheme>/.test(source)) return true;
//   const parts = [...source.matchAll(/^import \{[^}]*\} from '\.\/([a-z-]+)';$/gm)].map((match) => `${match[1]}.tsx`).filter((name) => name !== 'kit-theme.tsx');
//   return parts.length > 0 && parts.every((name) => /<KitTheme>/.test(readPart(name)));
// };

// The code that runs, without comments: old code kept in a comment wraps nothing.
const liveCode = (source: string) =>
  source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\*[\s\S]*?^\s*\*\/$/gm, '').replace(/^\s*\/\/.*$/gm, '');

// Replaced below: it read only returns at two spaces, so a braced early return went unread.
// const outerTags = (source: string, name: string): string[] => {
//   const start = source.search(new RegExp(`^(export )?const ${name} = `, 'm'));
//   if (start === -1) return [];
//   const definition = source.slice(start);
//   const arrow = definition.match(/^[^\n]*=> \(?\s*<([A-Za-z.]+)/);
//   if (arrow) return [arrow[1]];
//   const body = definition.slice(0, definition.indexOf('\n};'));
//   return [...body.matchAll(/\n {2}(?:if \([^\n]*\) )?return \(?\s*<([A-Za-z.]+)/g)].map((match) => match[1]);
// };

// Stands for a return the walker cannot read (a fragment, a variable, a ternary): it is never KitTheme.
const UNREAD = '?';
const OPENS: Record<string, string> = { '(': ')', '{': '}', '[': ']' };

// Where the bracket opened at `from` closes, or -1 when it never does.
const closing = (code: string, from: number): number => {
  const stack: string[] = [];
  for (let index = from; index < code.length; index++) {
    const char = code[index];
    if (char in OPENS) stack.push(OPENS[char]);
    else if (char === ')' || char === '}' || char === ']') {
      if (stack.pop() !== char) return -1;
      if (stack.length === 0) return index;
    }
  }
  return -1;
};

// What one returned expression draws: its outermost tag, nothing for null, or UNREAD.
const drawnBy = (expression: string): string[] => {
  const tag = /^\(?\s*<([A-Za-z][\w.]*)[\s/>]/.exec(expression);
  if (tag) return [tag[1]];
  return /^null\s*[;)\n]/.test(expression) ? [] : [UNREAD];
};

// The outermost tags a component draws: what its arrow gives, or what every return in its own body gives,
// at any depth. Returns inside functions it defines (callbacks, effects) are theirs, so they are skipped.
const outerTags = (source: string, name: string): string[] => {
  // a trailing `// ...` is a comment too; a URL's `//` has no space before it
  const code = source.replace(/\s\/\/ .*$/gm, '');
  const start = code.search(new RegExp(`^(export )?const ${name} = `, 'm'));
  if (start === -1) return [];
  let arrow = -1;
  for (let index = code.indexOf('=', start) + 1; index < code.length && arrow === -1; index++) {
    if (code[index] in OPENS) index = closing(code, index);
    if (index === -1) return [UNREAD];
    if (code.startsWith('=>', index)) arrow = index;
    else if (code[index] === ';') break;
  }
  if (arrow === -1) return [UNREAD];
  const open = code.slice(arrow + 2).search(/\S/) + arrow + 2;
  if (code[open] !== '{') return drawnBy(code.slice(open));
  const end = closing(code, open);
  if (end === -1) return [UNREAD];
  let body = code.slice(open + 1, end);
  for (let inner = body.search(/=>\s*\{|\bfunction\b[^{]*\{/); inner !== -1; inner = body.search(/=>\s*\{|\bfunction\b[^{]*\{/)) {
    const brace = body.indexOf('{', inner);
    const done = closing(body, brace);
    if (done === -1) return [UNREAD];
    body = body.slice(0, inner) + body.slice(done + 1);
  }
  return [...body.matchAll(/\breturn\b(?=\s*([\s\S]{0,200}))/g)].flatMap((match) => drawnBy(match[1]));
};

// Drawn inside KitTheme: every outermost tag is KitTheme, or a part (local or imported) whose own outermost tags are.
const drawnInKitTheme = (source: string, name: string, readPart: (file: string) => string, depth = 0): boolean => {
  const code = liveCode(source);
  const tags = outerTags(code, name);
  return depth < 4 && tags.length > 0 && tags.every((tag) => {
    if (tag === UNREAD) return false;
    if (tag === 'KitTheme') return true;
    if (outerTags(code, tag).length > 0) return drawnInKitTheme(source, tag, readPart, depth + 1);
    const part = code.match(new RegExp(`^import \\{[^}]*\\b${tag}\\b[^}]*\\} from '\\./([a-z-]+)';$`, 'm'));
    return part !== null && drawnInKitTheme(readPart(`${part[1]}.tsx`), tag, readPart, depth + 1);
  });
};
const drawnComponent = (source: string) => source.match(/component: (\w+)/)?.[1] ?? '';

describe('one WealFlow theme for every screen (#1125)', () => {
  it('its default is Twenty’s own theme, value for value, so nothing changes on screen', () => {
    const { background, border, color, font, spacing } = themeCssVariables;
    assert.equal(WEALFLOW_THEME.twenty.light, THEME_LIGHT);
    assert.equal(WEALFLOW_THEME.twenty.dark, THEME_DARK);
    assert.deepEqual(WEALFLOW_THEME.tokens, {});
    assert.deepEqual(
      { ...WEALFLOW_THEME.color },
      {
        text: font.color.primary,
        textSecondary: font.color.secondary,
        background: background.primary,
        backgroundSecondary: background.secondary,
        backgroundTertiary: background.tertiary,
        line: border.color.light,
        lineStrong: border.color.medium,
        accent: color.blue,
        selected: background.transparent.blue,
        // the four literals Check answers drew before, unchanged
        pageViewer: '#333',
        pageViewerText: '#ffffff',
        sourceEdge: '#f1bd19',
        sourceFill: 'rgba(255, 210, 40, 0.30)',
        sourceRing: 'rgba(20, 60, 140, 0.85)',
      },
    );
    assert.deepEqual(WEALFLOW_THEME.font, { family: font.family, size: { sm: font.size.sm, md: font.size.md, lg: font.size.lg } });
    assert.deepEqual(WEALFLOW_THEME.radius, { sm: border.radius.sm, md: border.radius.md });
    assert.deepEqual(WEALFLOW_THEME.spacing, spacing);
    assert.deepEqual(WEALFLOW_THEME.card, { padding: spacing[4], gap: spacing[2] });
    // each Twenty value is a variable the kit defines in both themes, so the old fallbacks were never drawn
    const light = readFileSync(new URL('../../../node_modules/twenty-ui/dist/theme-light.css', import.meta.url), 'utf8');
    const dark = readFileSync(new URL('../../../node_modules/twenty-ui/dist/theme-dark.css', import.meta.url), 'utf8');
    const variables = [...Object.values(WEALFLOW_THEME.color), WEALFLOW_THEME.font.family, ...Object.values(WEALFLOW_THEME.font.size), ...Object.values(WEALFLOW_THEME.radius), spacing[1], spacing[2], spacing[3], spacing[4]]
      .map((value) => /^var\((--t-[a-z0-9-]+)\)$/.exec(value)?.[1])
      .filter((name): name is string => name !== undefined);
    assert.equal(variables.length, 19);
    for (const name of variables) {
      assert.ok(light.includes(`${name}:`), name);
      assert.ok(dark.includes(`${name}:`), name);
    }
  });

  it('the new look’s slots hold Twenty steps under the names agreed with L4 and L5', () => {
    const { background, border, color, font, grayScale, spacing } = themeCssVariables;
    const { look } = WEALFLOW_THEME;
    assert.deepEqual(look.pill, {
      neutral: { background: color.gray3, text: font.color.primary },
      info: { background: color.blue3, text: color.blue12 },
      warning: { background: color.orange3, text: color.orange12 },
      success: { background: color.green3, text: color.green12 },
      danger: { background: color.red3, text: color.red12 },
      height: 20,
      radius: border.radius.sm,
      fontSize: font.size.sm,
      fontWeight: font.weight.medium,
    });
    assert.deepEqual(look.status, { reading: 'info', needsReview: 'warning', done: 'success', needsClient: 'warning', pickType: 'warning', stopped: 'danger', waiting: 'neutral' });
    assert.deepEqual(look.mark, { neutral: color.gray11, info: color.blue11, warning: color.orange11, success: color.green11, danger: color.red11 });
    assert.deepEqual(look.card, { background: 'color-mix(in srgb, var(--t-font-color-primary) 6%, transparent)', edge: 'color-mix(in srgb, var(--t-font-color-primary) 14%, transparent)', hoverEdge: grayScale.gray11, radius: 'var(--t-border-radius-lg)', padding: spacing[5], gap: spacing[3] });
    assert.equal(look.recordHeader.nameSize, font.size.xl);
    assert.equal(look.row.selected, background.transparent.blue);
    // every step is a variable the kit defines in both themes
    const light = readFileSync(new URL('../../../node_modules/twenty-ui/dist/theme-light.css', import.meta.url), 'utf8');
    const dark = readFileSync(new URL('../../../node_modules/twenty-ui/dist/theme-dark.css', import.meta.url), 'utf8');
    const steps = JSON.stringify(look).match(/--t-[a-z0-9-]+/g) ?? [];
    assert.ok(steps.length >= 25, String(steps.length));
    for (const name of steps) {
      assert.ok(light.includes(`${name}:`), name);
      assert.ok(dark.includes(`${name}:`), name);
    }
  });

  it('a status mark clears 3:1 on the page and on a hovered or selected row, in both themes', () => {
    // a colour as red, green, blue (0 to 1) and alpha: Twenty writes display-p3, and some overlays as #rrggbbaa
    const channels = (colour: string): number[] => {
      const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(colour);
      if (hex) return [...hex.slice(1, 4).map((part) => parseInt(part, 16) / 255), hex[4] ? parseInt(hex[4], 16) / 255 : 1];
      const p3 = /^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(colour);
      assert.ok(p3, colour);
      return [...p3.slice(1, 4).map(Number), p3[4] ? Number(p3[4]) : 1];
    };
    // a see-through row colour, laid over the page
    const over = (overlay: string, page: string): number[] => {
      const [top, bottom] = [channels(overlay), channels(page)];
      return [0, 1, 2].map((index) => top[index] * top[3] + bottom[index] * (1 - top[3]));
    };
    const luminance = ([red, green, blue]: number[]): number => {
      const [r, g, b] = [red, green, blue].map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const HUES = { neutral: 'gray', info: 'blue', warning: 'orange', success: 'green', danger: 'red' } as const;
    for (const [tone, hue] of Object.entries(HUES)) {
      assert.equal(WEALFLOW_THEME.look.mark[tone as keyof typeof HUES], themeCssVariables.color[`${hue}11`]);
      for (const theme of [THEME_LIGHT, THEME_DARK]) {
        const page = theme.background.primary;
        // the row colours Upload uses: look.row.hover and look.row.selected
        const grounds = { page: channels(page), secondary: channels(theme.background.secondary), hovered: over(theme.background.transparent.lighter, page), selected: over(theme.background.transparent.blue, page) };
        for (const [name, ground] of Object.entries(grounds)) {
          const [light, dark] = [luminance(channels(theme.color[`${hue}11`])), luminance(ground)].sort((a, b) => b - a);
          assert.ok((light + 0.05) / (dark + 0.05) >= 3, `${tone} on ${name}`);
        }
      }
    }
    assert.equal(WEALFLOW_THEME.look.row.hover, themeCssVariables.background.transparent.lighter);
    assert.equal(WEALFLOW_THEME.look.row.selected, themeCssVariables.background.transparent.blue);
  });

  it('the shared styles are the ones the screens wrote out before', () => {
    const { border, spacing } = themeCssVariables;
    assert.equal(LINE, `1px solid ${border.color.light}`);
    assert.deepEqual(placeholderStyle(200), { height: 200, borderRadius: border.radius.md });
    assert.deepEqual(listRowStyle(spacing[3]), { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: `${spacing[2]} ${spacing[4]}`, padding: `${spacing[3]} 0`, borderTop: `1px solid ${border.color.light}` });
  });

  it('KitTheme takes the theme, hands Twenty its light or dark theme, and sets the theme’s tokens around the screen', () => {
    const kit = read('kit-theme.tsx');
    assert.match(kit, /export const KitTheme = \(\{ children, theme = WEALFLOW_THEME \}: KitThemeProps\) =>/);
    assert.match(kit, /<ThemeProvider colorScheme=\{colorScheme\} theme=\{colorScheme === 'dark' \? theme\.twenty\.dark : theme\.twenty\.light\}>/);
    assert.match(kit, /<div data-kit-theme style=\{\{ display: 'contents', \.\.\.theme\.tokens \}\}>/);
    assert.doesNotMatch(kit, /THEME_LIGHT|THEME_DARK/);
  });

  it('a changed token reaches every screen: each one is drawn inside KitTheme', () => {
    const screens = readdirSync(COMPONENTS).filter((name) => name.endsWith('.front-component.tsx'));
    assert.equal(screens.length, 10);
    // for (const screen of screens) assert.ok(drawnInKitTheme(read(screen), read), screen);
    for (const screen of screens) assert.ok(drawnInKitTheme(read(screen), drawnComponent(read(screen)), read), screen);
    assert.match(read('client-field-search.front-component.tsx'), /return <KitTheme><div style=\{styles\.container\}>[\s\S]*<\/div><\/KitTheme>;/);
  });

  it('Check answers draws its page view inside KitTheme, with the table, so a token reaches both', () => {
    const code = liveCode(read('facts-review.front-component.tsx'));
    assert.deepEqual(outerTags(code, 'FactsReview'), ['KitTheme']);
    assert.match(code, /return <KitTheme><DocumentReview [^\n]*>\n\s*<FactsReviewPane [^\n]*\/>\n\s*<\/DocumentReview><\/KitTheme>;/);
    assert.deepEqual(outerTags(liveCode(read('document-review.tsx')), 'DocumentReview'), ['ReviewPageContext.Provider']);
  });

  it('control: a screen with no KitTheme of its own, nor in a shared part it draws, is caught', () => {
    // const parts: Record<string, string> = { 'profile-figures.tsx': 'return <KitTheme><div /></KitTheme>;', 'plain-part.tsx': 'return <div />;' };
    const parts: Record<string, string> = {
      'profile-figures.tsx': 'export const ProfileFigures = () => <KitTheme><div /></KitTheme>;',
      'plain-part.tsx': 'export const PlainPart = () => <div />;',
      'document-review.tsx': 'export const DocumentReview = ({ children }) => {\n  return <section>{children}</section>;\n};',
    };
    const readPart = (name: string) => parts[name] ?? '';
    // assert.equal(drawnInKitTheme("import { ProfileFigures } from './profile-figures';\nconst Screen = () => <ProfileFigures />;", readPart), true);
    // assert.equal(drawnInKitTheme("import { PlainPart } from './plain-part';\nconst Screen = () => <PlainPart />;", readPart), false);
    // assert.equal(drawnInKitTheme('return <div style={styles.container}></div>;', readPart), false);
    assert.equal(drawnInKitTheme("import { ProfileFigures } from './profile-figures';\nconst Screen = () => <ProfileFigures />;", 'Screen', readPart), true);
    assert.equal(drawnInKitTheme("import { PlainPart } from './plain-part';\nconst Screen = () => <PlainPart />;", 'Screen', readPart), false);
    assert.equal(drawnInKitTheme('const Screen = () => {\n  return <div style={styles.container}></div>;\n};', 'Screen', readPart), false);
    // a local frame that wraps itself counts, and so does an early return through it
    const framed = 'const Frame = ({ children }) => (\n  <KitTheme>\n    {children}\n  </KitTheme>\n);\nconst Screen = () => {\n  if (busy) return <Frame busy />;\n  return (\n    <Frame />\n  );\n};';
    assert.equal(drawnInKitTheme(framed, 'Screen', readPart), true);
    assert.equal(drawnInKitTheme(framed.replace('  if (busy) return <Frame busy />;', '  if (busy) return <p />;'), 'Screen', readPart), false);
    // the gap this caught: the page view drawn around a table that wraps only itself
    const pageAround = "import { DocumentReview } from './document-review';\nconst Pane = () => {\n  return (\n    <KitTheme>\n      <div />\n    </KitTheme>\n  );\n};\nconst Screen = () => {\n  return <DocumentReview>\n    <Pane />\n  </DocumentReview>;\n};";
    assert.equal(drawnInKitTheme(pageAround, 'Screen', readPart), false);
    assert.equal(drawnInKitTheme(pageAround.replace('return <DocumentReview>', 'return <KitTheme><DocumentReview>'), 'Screen', readPart), true);
    // a commented-out KitTheme wraps nothing, nor does an old definition kept in a comment block
    assert.equal(drawnInKitTheme('const Screen = () => {\n  // return <KitTheme><div /></KitTheme>;\n  return <div />;\n};', 'Screen', readPart), false);
    assert.equal(drawnInKitTheme('/*\nconst Screen = () => <KitTheme><div /></KitTheme>;\n*/\nconst Screen = () => <div />;', 'Screen', readPart), false);
  });

  it('control: every return of the screen is read, at any depth, and one it cannot read fails', () => {
    const themed = '  return <KitTheme><div /></KitTheme>;\n};';
    const screen = (before: string) => `const Screen = () => {\n${before}${themed}`;
    const drawn = (source: string) => drawnInKitTheme(source, 'Screen', () => '');
    // the early-return shape the real screens use: a braced branch, its return on a line of its own
    assert.equal(drawn(screen('  if (busy) {\n    return <div />;\n  }\n')), false);
    assert.equal(drawn(screen('  if (busy) {\n    if (empty) {\n      return (\n        <div />\n      );\n    }\n  }\n')), false);
    assert.equal(drawn(screen('  if (busy) {\n    return <KitTheme><p /></KitTheme>;\n  }\n')), true);
    assert.equal(drawn(screen('  if (busy) {\n    return null;\n  }\n')), true);
    // returns the walker cannot read fail: a fragment, a variable, a ternary, a comment before the tag
    assert.equal(drawn(screen('  if (busy) return <><div /></>;\n')), false);
    assert.equal(drawn(screen('  if (busy) return spinner;\n')), false);
    assert.equal(drawn('const Screen = () => {\n  return busy ? <div /> : <KitTheme><div /></KitTheme>;\n};'), false);
    assert.equal(drawn('const Screen = () => {\n  return /* <div> */ <KitTheme><div /></KitTheme>;\n};'), false);
    // a one-line ternary arrow is read alone, never with the next function's returns
    assert.equal(drawn(`const Screen = () => busy ? <div /> : <p />;\nconst Other = () => {\n${themed}`), false);
    assert.equal(drawn(`const Screen = () => <KitTheme><p /></KitTheme>;\nconst Other = () => {\n  return <div />;\n};`), true);
    // a trailing comment wraps nothing; a URL's slashes are not a comment
    assert.equal(drawn('const Screen = () => {\n  return <div />; // <KitTheme>\n};'), false);
    assert.equal(drawn("const Screen = () => {\n  const url = 'a';\n  return <KitTheme><a href=\"http://x\" /></KitTheme>;\n};"), true);
    // a callback's own return is not the screen's
    assert.equal(drawn(screen('  const rows = items.map((item) => {\n    return <li />;\n  });\n')), true);
    assert.equal(drawn('const Screen = () => {\n  return <Screen />;\n};'), false);
  });

  it('the real screens’ braced early returns are read, each one, and their callbacks’ are not', () => {
    const tags = (file: string, name: string) => outerTags(liveCode(read(file)), name);
    // counted by hand: the loading, failed and empty branches, then the main return
    assert.deepEqual(tags('clients-view.front-component.tsx', 'ClientsView'), ['Frame', 'Frame', 'Frame', 'Frame']);
    assert.deepEqual(tags('company-owners.front-component.tsx', 'CompanyOwnersWidget'), ['Box', 'Box', 'Box', 'Box', 'Box']);
    assert.deepEqual(tags('find-view.front-component.tsx', 'FindView'), ['Frame', 'Frame', 'Frame', 'Frame']);
    assert.deepEqual(tags('person-family.front-component.tsx', 'PersonFamilyWidget'), ['Box', 'Box', 'Box', 'Box']);
    assert.deepEqual(tags('profile-figures.tsx', 'ProfileFigures'), ['Box', 'Box', 'Box', 'Box']);
  });

  it('Check answers and the field search take every colour from the theme, and only the theme file holds colour literals', () => {
    for (const file of CONVERTED) {
      const source = read(file).replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(source, COLOUR, file);
      assert.doesNotMatch(source, /var\(--t-/, file);
      assert.match(source, /from '\.\/wealflow-theme'/, file);
    }
    assert.match(read('wealflow-theme.ts'), COLOUR);
  });

});
