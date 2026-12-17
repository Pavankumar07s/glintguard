/** GlintGuard design tokens (from the "Component system" board). */
import { Dimensions } from 'react-native';

export const C = {
  base: '#08090A',
  raised: '#191A1D',
  inactive: '#292A2D',
  rule: '#353639',
  ink: '#F3F3F0',
  muted: '#B4B5B9',
  onLight: '#101113',
  brand: '#456BEE',
  focus: '#ADC6FF',
  danger: '#FF8078',
  scrim: 'rgba(8,9,10,0.72)',
};

/** Android needs one family per weight for bundled fonts. */
export const F = {
  regular: 'Geist-Regular',
  medium: 'Geist-Medium',
  semibold: 'Geist-SemiBold',
  mono: 'IBMPlexMono-Regular',
  monoMedium: 'IBMPlexMono-Medium',
};

export const T = {
  display: { fontFamily: F.medium, fontSize: 36, lineHeight: 39, letterSpacing: -1.1, color: C.ink },
  title: { fontFamily: F.medium, fontSize: 28, lineHeight: 33, letterSpacing: -0.6, color: C.ink },
  heading: { fontFamily: F.medium, fontSize: 22, lineHeight: 27, letterSpacing: -0.4, color: C.ink },
  bodyStrong: { fontFamily: F.medium, fontSize: 16, lineHeight: 22, color: C.ink },
  body: { fontFamily: F.regular, fontSize: 15, lineHeight: 22, color: C.ink },
  action: { fontFamily: F.semibold, fontSize: 15, lineHeight: 20, color: C.ink },
  caption: { fontFamily: F.regular, fontSize: 13, lineHeight: 18, color: C.muted },
  mono: { fontFamily: F.mono, fontSize: 13, lineHeight: 18, color: C.muted },
  label: { fontFamily: F.monoMedium, fontSize: 12, lineHeight: 16, letterSpacing: 0.4, color: C.muted },
} as const;

/** The design is drawn at 393 dp wide; absolute artwork (intro, welcome) scales with the screen. */
export const DESIGN_W = 393;
export const DESIGN_H = 852;
export function designScale() {
  const { width } = Dimensions.get('window');
  return width / DESIGN_W;
}

export const MARGIN = 20;
