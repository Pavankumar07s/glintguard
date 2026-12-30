import { type ReactNode } from 'react';
import { StyleSheet, Text, type TextProps, type TextStyle, useWindowDimensions } from 'react-native';

import { clamp } from '../springMath';
import { K, TYPE, type TypeName } from '../tokens';

/** Sizes the screen specs use that are not in the token list. */
const EXTRA = {
  /** Small print under a panel's content */
  note: { fontFamily: 'RedHatText-Regular', fontSize: 13, lineHeight: 18, letterSpacing: 0 },
  /** Second lines in cards and step lists */
  detail: { fontFamily: 'RedHatText-Regular', fontSize: 14, lineHeight: 19, letterSpacing: 0 },
  /** Panel title beside a back button, and place names */
  panelTitleSmall: { fontFamily: 'RedHatDisplay-Bold', fontSize: 21, lineHeight: 28, letterSpacing: -0.4 },
  /** Steps in "What to do now", names of places in a list */
  step: { fontFamily: 'RedHatText-SemiBold', fontSize: 17, lineHeight: 22, letterSpacing: -0.2 },
  /** The green Scan button */
  scanButton: { fontFamily: 'RedHatText-Bold', fontSize: 16, lineHeight: 20, letterSpacing: 0 },
  /** Modes, chips, Skip */
  chip: { fontFamily: 'RedHatText-SemiBold', fontSize: 15, lineHeight: 20, letterSpacing: 0 },
} as const;

export type TxtType = TypeName | keyof typeof EXTRA;
export const TXT_TYPES = { ...TYPE, ...EXTRA } as const satisfies Record<TxtType, TextStyle>;

/** Text follows the phone's text size up to this. */
export const MAX_TEXT_SCALE = 2;

/** 1 to 2: multiply fixed heights that hold text by this. */
export function useTextScale(): number {
  return clamp(useWindowDimensions().fontScale, 1, MAX_TEXT_SCALE);
}

export type TxtProps = Omit<TextProps, 'children'> & {
  t?: TxtType;
  color?: string;
  center?: boolean;
  /** Read as a heading, for jumping between titles in TalkBack. */
  heading?: boolean;
  children?: ReactNode;
};

/** All Round 3 text. Never cut: no numberOfLines unless a screen asks for it. */
export function Txt({ t = 'settingsRow', color = K.text, center, heading, style, ...rest }: TxtProps) {
  return (
    <Text
      maxFontSizeMultiplier={MAX_TEXT_SCALE}
      accessibilityRole={heading ? 'header' : undefined}
      {...rest}
      style={[TXT_TYPES[t], styles.base, { color }, center && styles.center, style]}
    />
  );
}

const styles = StyleSheet.create({
  // Tabular numbers, so counting text doesn't jump; no font padding, so line boxes match the design's
  base: { fontVariant: ['tabular-nums'], includeFontPadding: false },
  center: { textAlign: 'center' },
});
