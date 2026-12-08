import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { THEME_DARK, THEME_LIGHT, themeCssVariables } from 'twenty-ui/theme';

const COMPONENTS = new URL('../../components/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, COMPONENTS), 'utf8');

// The kit writes its colours as "color(display-p3 r g b)". The three numbers are read as they stand.
const luminance = (colour: string): number => {
  const parts = /^color\(display-p3 ([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(colour);
  assert.ok(parts, colour);
  const [red, green, blue] = parts.slice(1).map(Number).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const contrast = (one: string, other: string): number => {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

const FLOOR = 4.5;
const THEMES = [
  ['light', THEME_LIGHT],
  ['dark', THEME_DARK],
] as const;
const HUES = ['orange', 'green', 'gray'] as const;

describe('the shared kit file keeps the kit’s faint colours above the contrast floor', () => {
  const kit = read('kit-theme.tsx');
  const rule = read('kit-theme.css');

  it('a tag’s words are drawn in step 12 of its hue, and that clears the floor on the tag’s own background in both themes', () => {
    assert.match(kit, /<Tag \{\.\.\.tagProps\} color=\{color\} style=\{\{ color: themeCssVariables\.color\[`\$\{color\}12`\] \}\} \/>/);
    assert.equal(kit.match(/<Tag[\s>]/g)?.length, 1);
    for (const [name, theme] of THEMES) {
      for (const hue of HUES) {
        const ratio = contrast(theme.color[`${hue}12`], theme.tag.background[hue]);
        assert.ok(ratio >= FLOOR, `${name} ${hue}: ${ratio.toFixed(2)}`);
      }
    }
  });

  it('NEGATIVE: the kit’s own tag words are under the floor for orange and green in the light theme, which is why the wrapper exists', () => {
    assert.ok(contrast(THEME_LIGHT.tag.text.orange, THEME_LIGHT.tag.background.orange) < FLOOR);
    assert.ok(contrast(THEME_LIGHT.tag.text.green, THEME_LIGHT.tag.background.green) < FLOOR);
  });

  it('placeholder words are drawn in the secondary text colour, by a rule that beats the kit’s own', () => {
    assert.match(kit, /^import '\.\/kit-theme\.css';$/m);
    // scoped to KitTheme's own wrapper, so the rule cannot reach a field outside these screens
    assert.match(rule, /\[data-kit-theme\] input\[class\]::placeholder,\s*\[data-kit-theme\] textarea\[class\]::placeholder \{\s*color: var\(--t-font-color-secondary\);\s*\}/);
    assert.equal(rule.match(/::placeholder/g)?.length, 2);
    assert.match(kit, /<div data-kit-theme style=\{\{ display: 'contents', \.\.\.theme\.tokens \}\}>\s*\{children\}\s*<\/div>/);
    assert.equal(themeCssVariables.font.color.secondary, 'var(--t-font-color-secondary)');
    assert.doesNotMatch(rule, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    // the kit's placeholder rules are one class each, so a tag name plus an attribute outranks them
    const kitRules = readFileSync(new URL('../../../node_modules/twenty-ui/dist/style.css', import.meta.url), 'utf8').match(/[^{}]*::placeholder\{/g) ?? [];
    assert.ok(kitRules.length > 0);
    for (const kitRule of kitRules) assert.match(kitRule, /^\._[A-Za-z]+_[a-z0-9]+_\d+::placeholder\{$/, kitRule);
    for (const [name, theme] of THEMES) {
      for (const background of [theme.background.primary, theme.background.secondary]) {
        const ratio = contrast(theme.font.color.secondary, background);
        assert.ok(ratio >= FLOOR, `${name}: ${ratio.toFixed(2)}`);
      }
      assert.ok(contrast(theme.font.color.light, theme.background.primary) < FLOOR, name);
    }
  });

  it('a chosen view button is a neutral button with a check, and its words clear the floor in both themes', () => {
    assert.match(kit, /<Button \{\.\.\.buttonProps\} color="neutral" aria-pressed=\{chosen\} startIcon=\{chosen \? <IconCheck size=\{16\} aria-hidden \/> : undefined\} \/>/);
    // the kit draws a neutral button's words in the secondary text colour
    const kitStyle = readFileSync(new URL('../../../node_modules/twenty-ui/dist/style.css', import.meta.url), 'utf8');
    assert.match(kitStyle, /\._button_[a-z0-9]+_1\{[^}]*--tw-button-color:var\(--t-font-color-secondary\)/);
    for (const [name, theme] of THEMES) {
      for (const background of [theme.background.primary, theme.background.secondary]) {
        const ratio = contrast(theme.font.color.secondary, background);
        assert.ok(ratio >= FLOOR, `${name}: ${ratio.toFixed(2)}`);
      }
    }
  });

  it('NEGATIVE: the kit’s accent outline word is under the floor in the dark theme, and no screen draws an outline button in the accent colour', () => {
    assert.ok(contrast(THEME_DARK.color.blue, THEME_DARK.background.primary) < FLOOR);
    assert.ok(contrast(THEME_LIGHT.color.blue, THEME_LIGHT.background.primary) >= FLOOR);
    const screens = readdirSync(COMPONENTS).filter((name) => name.endsWith('.tsx'));
    const accentButtons = screens.flatMap((screen) => read(screen).match(/<Button\b[^>]*'accent'[^>]*>|<Button\b[^>]*color="accent"[^>]*>/gs) ?? []);
    // every accent button left is solid when it is accent: white words on the accent colour
    assert.ok(accentButtons.length > 0);
    for (const button of accentButtons) assert.match(button, /variant="solid"|variant=\{\w+ \? 'outline' : 'solid'\} color=\{\w+ \? 'neutral' : 'accent'\}|variant=\{\w+ \? 'solid' : 'outline'\} color=\{\w+ \? 'accent' : 'neutral'\}/, button);
  });

  it('no screen draws the kit’s Tag or Callout directly', () => {
    const screens = readdirSync(COMPONENTS).filter((name) => name.endsWith('.tsx') && name !== 'kit-theme.tsx');
    assert.ok(screens.length > 1);
    for (const screen of screens) assert.doesNotMatch(read(screen), /<Tag[\s>]|<Callout[\s>]/, screen);
  });
});
