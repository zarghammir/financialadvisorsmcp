import type { CSSProperties } from 'react';
import { THEME_DARK, THEME_LIGHT, type themeCssVariables } from 'twenty-ui/theme';

// twenty-cli loads each definition with twenty-ui mocked (#634), so nothing may read themeCssVariables
// while this module loads. These are its variable names; the theme test checks each one against it.
const variable = (name: string) => `var(--t-${name})`;
const background = {
  primary: variable('background-primary'),
  secondary: variable('background-secondary'),
  tertiary: variable('background-tertiary'),
  transparent: { blue: variable('background-transparent-blue'), orange: variable('background-transparent-orange'), lighter: variable('background-transparent-lighter') },
};
const border = { color: { light: variable('border-color-light'), medium: variable('border-color-medium') }, radius: { sm: variable('border-radius-sm'), md: variable('border-radius-md') } };
const color = {
  blue: variable('color-blue'),
  ...Object.fromEntries((['blue', 'orange', 'green', 'red'] as const).flatMap((hue) => [3, 11, 12].map((step) => [`${hue}${step}`, variable(`color-${hue}${step}`)]))),
  gray3: variable('color-gray3'),
  gray11: variable('color-gray11'),
} as Record<'blue' | 'gray3' | 'gray11' | `${'blue' | 'orange' | 'green' | 'red'}${3 | 11 | 12}`, string>;
const font = {
  family: variable('font-family'),
  color: { primary: variable('font-color-primary'), secondary: variable('font-color-secondary') },
  size: { sm: variable('font-size-sm'), md: variable('font-size-md'), lg: variable('font-size-lg'), xl: variable('font-size-xl') },
  weight: { medium: variable('font-weight-medium'), semiBold: variable('font-weight-semi-bold') },
};
const grayScale = { gray10: variable('gray-scale-gray10'), gray11: variable('gray-scale-gray11') };
const SPACING_STEPS = [...Array.from({ length: 33 }, (_, step) => String(step)), '0.5', '1.5'];
const spacing = Object.fromEntries(SPACING_STEPS.map((step) => [step, variable(`spacing-${step.replace('.', '_')}`)])) as typeof themeCssVariables.spacing;

type Pill = { background: string; text: string };
export type PillTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger';

// The WealFlow look in one file. Each value defaults to Twenty's own, so the screens look exactly
// like Twenty until a value here changes.
export type WealflowTheme = {
  twenty: { light: typeof THEME_LIGHT; dark: typeof THEME_DARK };
  // Twenty variables set again inside KitTheme, such as '--t-color-blue'; this reaches the kit's own parts too.
  tokens: Readonly<Record<`--t-${string}`, string>>;
  color: {
    text: string;
    textSecondary: string;
    background: string;
    backgroundSecondary: string;
    backgroundTertiary: string;
    line: string;
    lineStrong: string;
    accent: string;
    selected: string;
    pageViewer: string;
    pageViewerText: string;
    sourceEdge: string;
    sourceFill: string;
    sourceRing: string;
  };
  font: { family: string; size: { sm: string; md: string; lg: string } };
  radius: { sm: string; md: string };
  spacing: typeof spacing;
  card: { padding: string; gap: string };
  // The new look's slots (names agreed with L4 and L5). Nothing draws them yet, so they change no screen today.
  look: {
    pill: Record<PillTone, Pill> & { height: number; radius: string; fontSize: string; fontWeight: string };
    // Upload's status marks take their colour from these tones too: needsClient, pickType, stopped and waiting are Upload's own
    status: { reading: PillTone; needsReview: PillTone; done: PillTone; needsClient: PillTone; pickType: PillTone; stopped: PillTone; waiting: PillTone };
    // a status mark's colour, one per tone: step 11 keeps a small square above 3:1 on the page in both themes
    mark: Record<PillTone, string>;
    card: { background: string; edge: string; hoverEdge: string; radius: string; padding: string; gap: string };
    recordHeader: { avatar: number; nameSize: string; nameWeight: string; subline: string; padding: string; gap: string; actionsGap: string };
    row: {
      height: number;
      headerColor: string;
      headerWeight: string;
      divider: string;
      rest: string;
      hover: string;
      selected: string;
      needsReview: string;
      editEdge: string;
    };
  };
};

export const WEALFLOW_THEME: WealflowTheme = {
  twenty: { light: THEME_LIGHT, dark: THEME_DARK },
  tokens: {},
  color: {
    text: font.color.primary,
    textSecondary: font.color.secondary,
    background: background.primary,
    backgroundSecondary: background.secondary,
    backgroundTertiary: background.tertiary,
    line: border.color.light,
    lineStrong: border.color.medium,
    accent: color.blue,
    selected: background.transparent.blue,
    // the page preview is a dark viewer in both themes
    pageViewer: '#333',
    pageViewerText: '#ffffff',
    // the box drawn on the page around where a value was read
    sourceEdge: '#f1bd19',
    sourceFill: 'rgba(255, 210, 40, 0.30)',
    sourceRing: 'rgba(20, 60, 140, 0.85)',
  },
  font: { family: font.family, size: { sm: font.size.sm, md: font.size.md, lg: font.size.lg } },
  radius: { sm: border.radius.sm, md: border.radius.md },
  spacing,
  card: { padding: spacing[4], gap: spacing[2] },
  look: {
    pill: {
      neutral: { background: color.gray3, text: font.color.primary },
      info: { background: color.blue3, text: color.blue12 },
      warning: { background: color.orange3, text: color.orange12 },
      success: { background: color.green3, text: color.green12 },
      danger: { background: color.red3, text: color.red12 },
      height: 20,
      radius: border.radius.sm,
      fontSize: font.size.sm,
      fontWeight: font.weight.medium,
    },
    status: { reading: 'info', needsReview: 'warning', done: 'success', needsClient: 'warning', pickType: 'warning', stopped: 'danger', waiting: 'neutral' },
    mark: { neutral: color.gray11, info: color.blue11, warning: color.orange11, success: color.green11, danger: color.red11 },
    card: { background: 'color-mix(in srgb, var(--t-font-color-primary) 6%, transparent)', edge: 'color-mix(in srgb, var(--t-font-color-primary) 14%, transparent)', hoverEdge: grayScale.gray11, radius: 'var(--t-border-radius-lg)', padding: spacing[5], gap: spacing[3] },
    recordHeader: { avatar: 40, nameSize: font.size.xl, nameWeight: font.weight.semiBold, subline: font.color.secondary, padding: spacing[4], gap: spacing[3], actionsGap: spacing[2] },
    row: {
      height: 40,
      headerColor: font.color.secondary,
      headerWeight: font.weight.medium,
      divider: border.color.light,
      rest: background.primary,
      hover: background.transparent.lighter,
      selected: background.transparent.blue,
      needsReview: background.transparent.orange,
      editEdge: grayScale.gray10,
    },
  },
};

export const LINE = `1px solid ${WEALFLOW_THEME.color.line}`;

// Twenty's floating Find pill (twenty-front FloatingFindButton.tsx): 44px high, spacing 6 and the safe area
// above the bottom edge; on a phone (useIsMobile, 768px and below) it sits above the mobile nav bar instead.
// A list that scrolls under it ends with this room, so its last row scrolls clear.
const MOBILE_NAVIGATION_BAR_CLEARANCE = `calc(calc(${spacing[10]} + 2 * ${spacing[1]} + 2px) + 2 * ${spacing[3]} + env(safe-area-inset-bottom, 0px))`;
export const FIND_PILL = {
  size: '44px',
  offset: `calc(${spacing[6]} + env(safe-area-inset-bottom, 0px))`,
  phoneOffset: `calc(${MOBILE_NAVIGATION_BAR_CLEARANCE} + ${spacing[3]})`,
  phoneQuery: '(max-width: 768px)',
};
export const FIND_PILL_CLEARANCE = `calc(${FIND_PILL.size} + ${FIND_PILL.offset} + ${spacing[4]})`;
export const FIND_PILL_CLEARANCE_PHONE = `calc(${FIND_PILL.size} + ${FIND_PILL.phoneOffset} + ${spacing[4]})`;

export const placeholderStyle = (height: number): CSSProperties => ({ height, borderRadius: WEALFLOW_THEME.radius.md });

export const listRowStyle = (paddingBlock: string): CSSProperties => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: `${WEALFLOW_THEME.spacing[2]} ${WEALFLOW_THEME.spacing[4]}`,
  padding: `${paddingBlock} 0`,
  borderTop: LINE,
});
