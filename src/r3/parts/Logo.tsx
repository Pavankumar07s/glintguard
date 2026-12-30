import { Animated } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { K } from '../tokens';
import { LOGO_HALVES } from './iconPaths';

type Moved = Animated.Value | Animated.AnimatedInterpolation<number>;

/** The slit's direction, and the direction the halves part in (unit vectors). */
const ALONG = { x: -0.424, y: 0.906 };
const APART = { x: 0.906, y: 0.424 };

/**
 * The logo. Its shape, tilt and proportions never change; it may move, turn or change colour.
 * `part`: dp each half has moved away from the other. `slide`: dp each half has moved along the slit, in opposite ways.
 * `turn`: degrees. All can run on the native driver.
 */
export function Logo({ size = 24, color = K.text, part, slide, turn, label }: {
  size?: number; color?: string; part?: Moved; slide?: Moved; turn?: Animated.Value; label?: string;
}) {
  const shift = (side: -1 | 1) =>
    ([[part, APART], [slide, ALONG]] as const).flatMap(([v, dir]) =>
      v ? [{ translateX: Animated.multiply(v, dir.x * side) }, { translateY: Animated.multiply(v, dir.y * side) }] : [],
    );
  const rotate = turn?.interpolate({ inputRange: [-360, 360], outputRange: ['-360deg', '360deg'] });
  return (
    <Animated.View
      accessible={!!label}
      accessibilityRole={label ? 'image' : undefined}
      accessibilityLabel={label}
      style={{ width: size, height: size, transform: rotate ? [{ rotate }] : [] }}
    >
      {([-1, 1] as const).map((side) => (
        <Animated.View key={side} style={{ position: 'absolute', width: size, height: size, transform: shift(side) }}>
          <Svg width={size} height={size} viewBox="0 0 100 100"><Path d={side < 0 ? LOGO_HALVES.left : LOGO_HALVES.right} fill={color} /></Svg>
        </Animated.View>
      ))}
    </Animated.View>
  );
}
