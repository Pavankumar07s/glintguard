import { Animated, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Mask, Polygon, Rect } from 'react-native-svg';

import { C } from './theme';

/** Offset of the lower half along the cut, in the symbol's 100-unit box (docs/design/Logo.dc.html). */
const SLIDE = { x: -3, y: 6.3 };

function Half({ which, size, color }: { which: 'upper' | 'lower'; size: number; color: string }) {
  const id = `gg-${which}`;
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" style={{ position: 'absolute' }}>
      <Defs>
        <ClipPath id={`${id}-c`}>
          {which === 'upper'
            ? <Polygon points="77.4,-14.5 18,112.3 -60,112.3 -60,-14.5" />
            : <Polygon points="82,-12.3 160,-12.3 160,114.5 22.6,114.5" />}
        </ClipPath>
        <Mask id={`${id}-m`} x="0" y="0" width="100" height="100">
          <Rect x="0" y="0" width="100" height="100" fill="#FFFFFF" />
          <Circle cx="50" cy="50" r="10" fill="#000000" />
        </Mask>
      </Defs>
      <Circle cx="50" cy="50" r="40" fill={color} clipPath={`url(#${id}-c)`} mask={`url(#${id}-m)`} />
    </Svg>
  );
}

/**
 * GlintGuard symbol: a circle split by a refracted cut, with a round aperture. The lower half sits
 * shifted along the cut, "the way light shifts through glass". [slide] (0 = halves joined,
 * 1 = resting offset) animates that shift.
 */
export function Logo({ size = 72, color = C.brand, slide }: { size?: number; color?: string; slide?: Animated.Value }) {
  const k = size / 100;
  const t = slide ?? 1;
  const tx = typeof t === 'number' ? SLIDE.x * k * t : t.interpolate({ inputRange: [0, 1], outputRange: [0, SLIDE.x * k] });
  const ty = typeof t === 'number' ? SLIDE.y * k * t : t.interpolate({ inputRange: [0, 1], outputRange: [0, SLIDE.y * k] });
  return (
    <View style={{ width: size, height: size }} accessible accessibilityLabel="GlintGuard symbol">
      <Half which="upper" size={size} color={color} />
      <Animated.View style={{ position: 'absolute', width: size, height: size, transform: [{ translateX: tx }, { translateY: ty }] }}>
        <Half which="lower" size={size} color={color} />
      </Animated.View>
    </View>
  );
}
