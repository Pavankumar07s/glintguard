import { useMemo } from 'react';
import { Animated, Image, StyleSheet, View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { HoldRing, StateBadge } from '../../parts';
import { type Live, type Spring, useFrames } from '../../springs';
import { turnTo } from '../../springMath';
import { Glint } from '../intro/Glint';
import { DP_PER_DEGREE, LENS, PRACTICE_PICTURE } from '../intro/scene';

const ROOM = require('../../../../assets/r3/intro/practice.jpg');
const ROUND = 360 * DP_PER_DEGREE;
/** More than half the view, so that two copies of the picture are always enough. */
const EDGE = 40;

/**
 * The practice room, all the way round. `view` is where it is turned to, in degrees, and may go round and round; the
 * animation thread works out the rest. `horizon` and `scale` put it on the screen.
 */
export function Pano({ view, width, scale, horizon }: { view: Spring; width: number; scale: number; horizon: number }) {
  const k = DP_PER_DEGREE * scale;
  const at = useMemo(() => {
    // Degrees from the picture's left edge (straight behind) to the middle of the screen, always EDGE to 360 + EDGE
    const in360 = Animated.add(Animated.modulo(Animated.add(view.value, 180 - EDGE), 360), EDGE);
    return Animated.add(Animated.multiply(in360, -k), width / 2);
  }, [k, view, width]);
  const height = (PRACTICE_PICTURE.up + PRACTICE_PICTURE.down) * scale;
  return (
    <Animated.View style={[styles.strip, { top: horizon - PRACTICE_PICTURE.up * scale, height, transform: [{ translateX: at }] }]}>
      {[0, 1].map((i) => (
        <Image key={i} source={ROOM} fadeDuration={0} resizeMethod="scale" style={{ position: 'absolute', left: i * ROUND * scale, top: 0, width: ROUND * scale + 0.5, height }} />
      ))}
    </Animated.View>
  );
}

/** The torch lights what is in front; the rest of the room is dim. */
export function Torch({ width, height }: { width: number; height: number }) {
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
      <Defs>
        <RadialGradient id="torch" gradientUnits="userSpaceOnUse" cx={width / 2} cy={height * 0.46} r={height * 0.5}>
          <Stop offset="0" stopColor="#020504" stopOpacity={0.05} />
          <Stop offset="0.42" stopColor="#020504" stopOpacity={0.2} />
          <Stop offset="0.75" stopColor="#020504" stopOpacity={0.52} />
          <Stop offset="1" stopColor="#020504" stopOpacity={0.66} />
        </RadialGradient>
      </Defs>
      <Rect width={width} height={height} fill="url(#torch)" />
    </Svg>
  );
}

/** What is at the lens: the shine, the ring that closes while the view is held still, and the mark once it is found. */
export function AtLens({ yaw, width, scale, horizon, holding, found, hold, shine, live }: {
  yaw: () => number; width: number; scale: number; horizon: number; holding: boolean; found: boolean; hold: Live<number>; shine: boolean;
  /** the view can turn */
  live: boolean;
}) {
  useFrames(live, 60);
  const rel = turnTo(yaw(), LENS.yaw);
  if (Math.abs(rel) > EDGE) return null;
  const x = width / 2 + rel * DP_PER_DEGREE * scale;
  const y = horizon + LENS.drop * scale;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
      {/* Brighter the straighter the torch points at it */}
      {shine ? <View style={[styles.point, { left: x, top: y, opacity: Math.max(0, 1 - Math.abs(rel) / 16) }]}><Glint /></View> : null}
      <HoldRing x={x} y={y} progress={hold} shown={holding} />
      {/* "Not sure", like every find of a room scan (ROUND3 decision 2) */}
      {found ? <View style={[styles.mark, { left: x - 16, top: y - 50 }]}><StateBadge state="unsure" size={27} /></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, width: ROUND },
  point: { position: 'absolute', width: 0, height: 0 },
  mark: { position: 'absolute', borderRadius: 16, borderWidth: 2.5, borderColor: '#FFFFFF' },
});
