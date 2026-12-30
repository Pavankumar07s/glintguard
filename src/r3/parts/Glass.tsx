import { type ReactNode } from 'react';
import { StyleSheet, View, type ViewProps } from 'react-native';

import { K, R } from '../tokens';

/**
 * Android can't blur what lies behind a view, so every surface uses a colour that works without blur
 * (docs/07-rendering.md: "Never leave text on an unblurred see-through panel"). The panel's is in the tokens; the others
 * are the design's own see-through colours made solid enough for 4.5 : 1 text over a white wall.
 */
export const SOLID = {
  panel: K.panelNoBlur,
  /** Text on it */
  pill: '#1C201EF0',
  /** Icons only: 3 : 1 is enough, so a little of the camera still shows */
  button: '#1C1E20B3',
  menu: '#222C27F7',
  /** The design's own value: it doesn't blur messages either */
  message: '#222C27F0',
} as const;

/** The light edge: a line along the top inside, a fainter one all round. */
const GLASS_EDGE = 'inset 0 0.5px 0 rgba(255,255,255,0.42), inset 0 0 0 0.5px rgba(255,255,255,0.15)';
const PANEL_EDGE = 'inset 0 0.5px 0 rgba(255,255,255,0.38), inset 0 0 0 0.5px rgba(255,255,255,0.13)';

export const EDGE = {
  button: `${GLASS_EDGE}, 0 6px 20px rgba(0,0,0,0.16)`,
  pill: `${GLASS_EDGE}, 0 6px 20px rgba(0,0,0,0.16)`,
  panel: PANEL_EDGE,
  card: `${PANEL_EDGE}, 0 18px 50px rgba(0,0,0,0.42)`,
  menu: `${PANEL_EDGE}, 0 18px 50px rgba(0,0,0,0.42)`,
  message: 'inset 0 0 0 0.5px rgba(255,255,255,0.18), 0 12px 30px rgba(0,0,0,0.3)',
} as const;

const LOOK = {
  button: { backgroundColor: SOLID.button, boxShadow: EDGE.button },
  pill: { backgroundColor: SOLID.pill, boxShadow: EDGE.pill },
  card: { backgroundColor: SOLID.panel, boxShadow: EDGE.card },
  menu: { backgroundColor: SOLID.menu, boxShadow: EDGE.menu },
  message: { backgroundColor: SOLID.message, boxShadow: EDGE.message },
} as const;

/** A surface over the camera or the room. `button` is for icons only; put text on `pill`, `card`, `menu` or `message`. */
export function Glass({ look = 'pill', radius = R.pill, style, children, ...rest }: ViewProps & {
  look?: keyof typeof LOOK; radius?: number; children?: ReactNode;
}) {
  return (
    <View {...rest} style={[styles.base, LOOK[look], { borderRadius: radius }, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ base: { overflow: 'hidden' } });
