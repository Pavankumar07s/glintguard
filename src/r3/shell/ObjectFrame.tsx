import { Animated, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { fadeOf, usePresence } from '../springs';

const SIZE = 37;
const CORNERS = [
  { key: 'tl', at: { left: 0, top: 0 }, turn: '0deg' },
  { key: 'tr', at: { right: 0, top: 0 }, turn: '90deg' },
  { key: 'br', at: { right: 0, bottom: 0 }, turn: '180deg' },
  { key: 'bl', at: { left: 0, bottom: 0 }, turn: '270deg' },
] as const;

/**
 * Four corners to fill with one thing (Object mode). Fills the box you give it with `style`; in the design that is 31 from
 * the sides, from 249 to 621 of 852. Decoration: the pill says "Fill the frame".
 */
export function ObjectFrame({ shown = true, color = 'rgba(255,255,255,0.92)', style }: { shown?: boolean; color?: string; style?: StyleProp<ViewStyle> }) {
  const [s, present] = usePresence(shown, 'cm');
  if (!present) return null;
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[style, { opacity: fadeOf(s), transform: [{ scale: s.value.interpolate({ inputRange: [0, 1], outputRange: [1.06, 1] }) }] }]}
    >
      {CORNERS.map((c) => (
        <View key={c.key} style={[styles.corner, c.at, { transform: [{ rotate: c.turn }] }]}>
          <Svg width={SIZE} height={SIZE} fill="none">
            <Path d={`M1 ${SIZE - 1}V15A14 14 0 0 1 15 1H${SIZE - 1}`} stroke={color} strokeWidth={2} strokeLinecap="round" />
          </Svg>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ corner: { position: 'absolute', width: SIZE, height: SIZE } });
