import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { dropBox, dropPath, edgeDirection, framePath, rim, rimPoint, rimTowards } from '../liquid';
import { clamp } from '../springMath';
import { fadeOf, type Live, read, useFrames, usePresence, useReducedMotion } from '../springs';
import { K } from '../tokens';
import { Txt, useTextScale } from './Txt';

const TONES = { green: [K.green, K.onGreen], orange: [K.orange, K.onOrange], amber: [K.amber, K.onAmber] } as const;

type EdgeArrowProps = {
  shown: boolean;
  /** Degrees to turn to face it: positive is to the right, 180 is behind you. */
  turn: Live<number>;
  /** green: the next spot, or "Take me there". orange: a find. amber: one that isn't sure. */
  tone?: keyof typeof TONES;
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
  const time = useFrames(present, FPS);
  const edge = useMemo(() => rim(w, h, corner), [corner, h, w]);
  // The target may jump from one edge to the other. The drop slides there along the rim, the short way round.
  const at = useRef<{ s: number; time: number } | null>(null);
  const goal = present ? rimTowards(edge, edgeDirection(read(turn))) : 0;
  // By the time that passed: when only the parent renders again nothing moves, so nothing is painted again
  const was = at.current;
  const slid = slide(was?.s ?? null, goal, edge.length, still, time - (was?.time ?? time));
  useEffect(() => {
    at.current = present ? { s: slid, time } : null;
  }, [present, slid, time]);
  if (!present) return null;

  const size = clamp(swell.now().x, 0, 1.15);
  const t = still ? 0 : time;
  const [color, ink] = TONES[tone];
  const grow = distance ? Math.min(scale, 1.4) : 1;
  const p = rimPoint(edge, slid);
  const pointing = (Math.atan2(-p.ny, -p.nx) * 180) / Math.PI;
  const words = clamp(size * 1.6 - 0.6);
  const nudge = still ? 0 : Math.sin(t * 5) * 1.5;
  const inset = distance ? 15 : 34; // alone, the arrow sits in the middle of the drop
  const cx = p.x + p.nx * (inset - nudge);
  const cy = p.y + p.ny * (inset - nudge);
  const box = dropBox(edge, slid, grow);
  const [number, unit] = (distance ?? '').split(' ');
  return (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: fadeOf(swell) }]}><Frame w={w} h={h} corner={corner} color={color} /></Animated.View>
      <Svg
        width={box.w} height={box.h} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        style={[styles.box, { transform: [{ translateX: box.x }, { translateY: box.y }] }]}
      >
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

/** The line all round. Painted once: only its opacity changes. */
const Frame = memo(function Frame({ w, h, corner, color }: { w: number; h: number; corner: number; color: string }) {
  return <Svg width={w} height={h}><Path d={framePath(rim(w, h, corner))} fill={color} fillRule="evenodd" /></Svg>;
});

/** The drop breathes slowly, and every frame of it is painted by the processor while the camera and the detector run. */
const FPS = 15;

/** A fifth of the way there each thirtieth of a second, along the shorter side. */
function slide(from: number | null, to: number, length: number, still: boolean, seconds: number): number {
  if (from === null || still) return to;
  const gap = ((((to - from) % length) + length * 1.5) % length) - length / 2;
  return Math.abs(gap) < 0.5 ? to : from + gap * (1 - 0.8 ** (Math.max(0, seconds) * 30));
}

const styles = StyleSheet.create({
  box: { position: 'absolute', left: 0, top: 0 },
  number: { position: 'absolute', width: 120, height: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  unit: { fontSize: 15, lineHeight: 20, paddingTop: 5 },
});
