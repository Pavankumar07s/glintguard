import Svg, { Path } from 'react-native-svg';

import { useFrames, useReducedMotion } from '../springs';
import { K } from '../tokens';

/** Nine rings of dots lying on a floor. A dot is a line of no length with a round end, so each ring is one path. */
const RINGS = Array.from({ length: 9 }, (_, r) => {
  const n = 10 + r * 9;
  const R = 22 + r * 21;
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r * 0.4;
    d += `M${(196.5 + Math.cos(a) * R).toFixed(1)} ${(100 + Math.sin(a) * R * 0.42).toFixed(1)}h.01`;
  }
  return d;
});

/** The slow ripple on the empty home screen. Decoration only. `running` false while something covers it. */
export function RippleDots({ width = 393, running = true }: { width?: number; running?: boolean }) {
  const still = useReducedMotion();
  const t = useFrames(running && !still, 24);
  return (
    <Svg width={width} height={(width * 190) / 393} viewBox="0 0 393 190" fill="none" strokeLinecap="round">
      {RINGS.map((d, r) => {
        const w = Math.pow(0.5 + 0.5 * Math.sin(r * 0.72 - t * 2.4), 3);
        return (
          <Path
            key={r} d={d} stroke={K.green} strokeWidth={3 + 3 * w} opacity={(0.16 + 0.8 * w) * (1 - r / 10.5)}
            transform={`translate(0 ${-9 * w})`}
          />
        );
      })}
    </Svg>
  );
}
