import { Animated, StyleSheet } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { clamp } from '../springMath';
import { fadeOf, type Live, read, useFrames, usePresence, useReducedMotion } from '../springs';
import { K } from '../tokens';

/**
 * The ring round a point: it closes while the phone is held still. `progress` must come from the real check.
 * With `here` it is a full orange ring with waves ("Right here").
 */
export function HoldRing({ x, y, progress, shown = true, radius = 34, tone = 'white', here }: {
  /** Middle of the ring in its parent. */
  x: number; y: number;
  progress: Live<number>; shown?: boolean; radius?: number; tone?: 'white' | 'green' | 'orange'; here?: boolean;
}) {
  const [s, present] = usePresence(shown, 'hsv');
  if (!present) return null;
  const box = radius * 2 * 1.35 + 24;
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[styles.ring, { left: x - box / 2, top: y - box / 2, opacity: fadeOf(s), transform: [{ scale: s.value.interpolate({ inputRange: [0, 1], outputRange: [1.4, 1] }) }] }]}
    >
      <Ring box={box} radius={radius} progress={progress} color={here || tone === 'orange' ? K.orange : tone === 'green' ? K.green : '#FFFFFF'} here={!!here} />
    </Animated.View>
  );
}

function Ring({ box, radius, progress, color, here }: { box: number; radius: number; progress: Live<number>; color: string; here: boolean }) {
  const still = useReducedMotion();
  const t = useFrames(typeof progress === 'function' || !still, 30);
  const u = here ? 1 : clamp(read(progress));
  const r = radius + (still || here ? 0 : radius * 0.09 * Math.sin(t * 6) * (1 - u)); // it steadies as it closes
  const round = 2 * Math.PI * r;
  const c = box / 2;
  return (
    <Svg width={box} height={box} fill="none">
      {here && !still
        ? [0, 0.5].map((o) => {
            const w = (t * 0.9 + o) % 1;
            return <Circle key={o} cx={c} cy={c} r={radius * (1 + w * 0.35)} stroke={color} strokeWidth={2} opacity={(1 - w) * 0.6} />;
          })
        : null}
      <Circle cx={c} cy={c} r={r} stroke="rgba(255,255,255,0.34)" strokeWidth={3} />
      {u > 0 ? (
        <Circle
          cx={c} cy={c} r={r} stroke={color} strokeWidth={4} strokeLinecap="round" transform={`rotate(-90 ${c} ${c})`}
          strokeDasharray={u >= 1 ? undefined : [round * u, round]}
        />
      ) : null}
    </Svg>
  );
}

const styles = StyleSheet.create({ ring: { position: 'absolute' } });
