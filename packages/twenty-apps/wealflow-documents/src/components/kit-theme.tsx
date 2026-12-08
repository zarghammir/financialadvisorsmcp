import 'twenty-ui/style.css';
import './kit-theme.css';

import { type ReactNode } from 'react';
import { useColorScheme } from 'twenty-sdk/front-component';
import { Callout, type CalloutProps } from 'twenty-ui/components/feedback';
import { IconCheck } from 'twenty-ui/icon';
import { Tag, type TagProps } from 'twenty-ui/primitives/data-display';
import { Button, type ButtonProps } from 'twenty-ui/primitives/input';
import { Text } from 'twenty-ui/primitives/typography';
import { ThemeProvider, themeCssVariables } from 'twenty-ui/theme';

import { WEALFLOW_THEME, type WealflowTheme } from './wealflow-theme';

type KitThemeProps = { children: ReactNode; theme?: WealflowTheme };

type KitTagProps = Omit<TagProps, 'color' | 'style'> & { color: 'orange' | 'green' | 'red' | 'gray' };

// The kit draws a tag's words in step 11 of its hue on step 3, under the 4.5:1 contrast floor
// for orange, green and red; every screen uses this one, which draws them in step 12 of the same hue.
export const KitTag = ({ color, ...tagProps }: KitTagProps) => <Tag {...tagProps} color={color} style={{ color: themeCssVariables.color[`${color}12`] }} />;

// The kit's Callout draws its description in the third-level text colour, under the 4.5:1
// contrast floor; every screen uses this one so the body reads in the secondary colour.
export const KitCallout = ({ description, ...calloutProps }: CalloutProps) => (
  <Callout
    {...calloutProps}
    description={
      description === undefined || description === null ? undefined : (
        <Text render={<span />} color="secondary">
          {description}
        </Text>
      )
    }
  />
);

type KitChoiceProps = Omit<ButtonProps, 'color' | 'startIcon' | 'aria-pressed'> & { chosen: boolean };

// One of a group of view buttons. The kit's accent outline word is under the 4.5:1 contrast
// floor in the dark theme, so the chosen one stays neutral and is told apart by its check mark.
export const KitChoice = ({ chosen, ...buttonProps }: KitChoiceProps) => (
  <Button {...buttonProps} color="neutral" aria-pressed={chosen} startIcon={chosen ? <IconCheck size={16} aria-hidden /> : undefined} />
);

// Twenty's kit reads its colours and icon sizes from this provider; a front component runs
// outside the host's, so each screen built on the kit wraps itself once.
export const KitTheme = ({ children, theme = WEALFLOW_THEME }: KitThemeProps) => {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider colorScheme={colorScheme} theme={colorScheme === 'dark' ? theme.twenty.dark : theme.twenty.light}>
      <div data-kit-theme style={{ display: 'contents', ...theme.tokens }}>
        {children}
      </div>
    </ThemeProvider>
  );
};
