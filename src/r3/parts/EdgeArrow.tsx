import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { dropPath, edgeDirection, framePath, rim, rimPoint, rimTowards } from '../liquid';
import { clamp } from '../springMath';
import { type Live, read, useFrames, usePresence, useReducedMotion } from '../springs';
import { K } from '../tokens';
import { Txt, useTextScale } from './Txt';

type EdgeArrowProps = {
  shown: boolean;
  /** Degrees to turn to face it: positive is to the right, 180 is behind you. */
  turn: Live<number>;
  /** green: the next spot, or "Take me there". orange: a find during a scan. */
  tone?: 'green' | 'orange';
  /** Only a measured distance, such as "3.4 m". Left out, the drop shows the arrow alone. */
  distance?: string;
  /** Corners of the screen, dp. */
  corner?: number;
};

/**
 * Liquid that swells from the screen's edge towards something out of view. Fills the screen, over the camera, under the
 * controls. It carries no words for TalkBack: the pill says which way.
 */
export function EdgeArrow(props: EdgeArrowProps) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
      }}
    >
      {size.w > 0 ? <Drop {...props} w={size.w} h={size.h} /> : null}
    </View>
  );
}

function Drop({ shown, turn, tone = 'green', distance, corner = 48, w, h }: EdgeArrowProps & { w: number; h: number }) {
  const still = useReducedMotion();
  const scale = useTextScale();
  const [swell, present] = usePresence(shown, 'sf');
  const time = useFrames(present, 30);
  const edge = useMemo(() => rim(w, h, corner), [corner, h, w]);
  const frame = useMemo(() => framePath(edge), [edge]);
  // The target may jump from one edge to the other. The drop slides there along the rim, the short way round.
  const at = useRef<number | null>(null);
  const goal = present ? rimTowards(edge, edgeDirection(read(turn))) : 0;
  const slid = slide(at.current, goal, edge.length, still);
  useEffect(() => {
    at.current = present ? slid : null;
  }, [present, slid]);
  if (!present) return null;

  const size = clamp(swell.now().x, 0, 1.15);
  const t = still ? 0 : time;
  const color = tone === 'green' ? K.green : K.orange;
  const ink = tone === 'green' ? K.onGreen : K.onOrange;
  const grow = distance ? Math.min(scale, 1.4) : 1;
  const p = rimPoint(edge, slid);
  const pointing = (Math.atan2(-p.ny, -p.nx) * 180) / Math.PI;
  const words = clamp(size * 1.6 - 0.6);
  const nudge = still ? 0 : Math.sin(t * 5) * 1.5;
  const inset = distance ? 15 : 34; // alone, the arrow sits in the middle of the drop
  const cx = p.x + p.nx * (inset - nudge);
  const cy = p.y + p.ny * (inset - nudge);
  const [number, unit] = (distance ?? '').split(' ');
  return (
    <>
      <Svg width={w} height={h} style={StyleSheet.absoluteFill}>
        <Path d={frame} fill={color} fillRule="evenodd" opacity={clamp(size)} />
        <Path d={dropPath(edge, slid, size, t, 2, grow)} fill={color} opacity={0.14} />
        <Path d={dropPath(edge, slid, size, t, 1, grow)} fill={color} opacity={0.26} />
        <Path d={dropPath(edge, slid, size, t, 0, grow)} fill={color} />
        <Path
          d="M-3.5 -7L3.5 0L-3.5 7" fill="none" stroke={ink} strokeWidth={3.6} strokeLinecap="round" strokeLinejoin="round" opacity={words}
          transform={`translate(${cx} ${cy}) rotate(${pointing})`}
        />
      </Svg>
      {distance ? (
        <View style={[styles.number, { left: p.x + p.nx * 44 * grow - 60, top: p.y + p.ny * 34 * grow - 30, opacity: words }]}>
          <Txt t="panelTitle" color={ink} maxFontSizeMultiplier={1.4}>{number}</Txt>
          {unit ? <Txt t="number" color={ink} maxFontSizeMultiplier={1.4} style={styles.unit}>{unit}</Txt> : null}
        </View>
      ) : null}
    </>
  );
}

/** A fifth of the way there each frame, along the shorter side. */
function slide(from: number | null, to: number, length: number, still: boolean): number {
  if (from === null || still) return to;
  const gap = ((((to - from) % length) + length * 1.5) % length) - length / 2;
  return Math.abs(gap) < 0.5 ? to : from + gap * 0.2;
}

const styles = StyleSheet.create({
  number: { position: 'absolute', width: 120, height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  unit: { fontSize: 15, lineHeight: 20, paddingTop: 5 },
});
