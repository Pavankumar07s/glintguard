import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';

import { RESULT, SHELL } from '../data/copy';
import { degreesOf } from '../data/scanMachine';
import { Marker } from '../parts/Marker';
import { Chip, Chips } from '../parts/Inputs';
import { Txt, useTextScale } from '../parts/Txt';
import { K } from '../tokens';
import { type MapSpot, markerArea, spread } from './stage';

/** Between the ring and the middle of a marker, and from there to the edge. */
const OUT = 34;
const EDGE = 28;
const RING = 10;
/** The words are in the ring when it is at least this wide and the text isn't large; else they are under it. */
const WORDS_FROM = 70;

const at = (c: number, r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return { x: c + r * Math.sin(a), y: c - r * Math.cos(a) };
};

/** One path of arcs for the slices that are (or aren't) checked; neighbours are joined. */
function arcs(coverage: readonly number[], on: boolean, c: number, r: number): string {
  const n = coverage.length;
  const step = 360 / n;
  let d = '';
  for (let i = 0; i < n; i++) {
    if (coverage[i] > 0 !== on) continue;
    let k = i;
    while (k + 1 < n && coverage[k + 1] > 0 === on) k++;
    // In quarter turns at most: one arc can't draw a full circle
    for (let a = i * step; a < (k + 1) * step; a += 90) {
      const b = Math.min(a + 90, (k + 1) * step);
      const [p, q] = [at(c, r, a), at(c, r, b)];
      d += `M${p.x.toFixed(1)} ${p.y.toFixed(1)}A${r} ${r} 0 0 1 ${q.x.toFixed(1)} ${q.y.toFixed(1)}`;
    }
    i = k;
  }
  return d;
}

/**
 * The room from above, as directions round one spot: up is the way they faced when they started there, green is where the
 * phone was turned past, and each find is on the side it was seen. It says that it shows directions only. With more than one
 * spot, chips choose between them. `size` is the side of the drawing, dp.
 */
export function FlatMap({ spots, spot, onSpot, selectedId, onMarker, size, facing }: {
  spots: readonly MapSpot[];
  /** key of the spot to show */
  spot: string; onSpot: (key: string) => void;
  selectedId?: string | null; onMarker: (id: string) => void; size: number;
  /** Replay: the way the phone pointed, degrees from the spot's 0. */
  facing?: number;
}) {
  const s = spots.find((x) => x.key === spot) ?? spots[0];
  const c = size / 2;
  const r = Math.max(20, c - OUT - EDGE);
  const ring = r + OUT;
  // so that two touch areas side by side don't cover each other
  const sides = useMemo(() => spread(s?.finds.map((f) => f.rel) ?? [], (48 / ring) * (180 / Math.PI)), [ring, s]);
  const scale = useTextScale();
  if (!s) return null;
  const degrees = degreesOf(s.coverage);
  const turned = degrees >= 355 ? RESULT.allRound : RESULT.degrees(degrees);
  const inside = r >= WORDS_FROM && scale <= 1.2;
  return (
    <View style={styles.all} pointerEvents="box-none">
      {spots.length > 1 ? (
        <Chips style={styles.chips}>
          {spots.map((x) => <Chip key={x.key} label={x.name} on={x.key === s.key} onPress={() => onSpot(x.key)} />)}
        </Chips>
      ) : null}
      <View style={{ width: size, height: size }} pointerEvents="box-none">
        <View
          accessible accessibilityRole="image" style={StyleSheet.absoluteFill}
          accessibilityLabel={`${s.name}. ${RESULT.turnedPast}: ${turned}. ${SHELL.directionsOnly}`}
        >
          <Svg width={size} height={size} fill="none">
            <Path d={arcs(s.coverage, false, c, r)} stroke="rgba(255,255,255,0.16)" strokeWidth={RING} />
            <Path d={arcs(s.coverage, true, c, r)} stroke={K.green} strokeWidth={RING} />
            <Path d={`M${c} ${c - r + 10}v10`} stroke={K.text} strokeWidth={2} strokeLinecap="round" />
            <Circle cx={c} cy={c} r={4} fill={K.text} />
            {facing === undefined ? null : <Line x1={at(c, r - 14, facing).x} y1={at(c, r - 14, facing).y} x2={at(c, r + 10, facing).x} y2={at(c, r + 10, facing).y} stroke={K.text} strokeWidth={3} strokeLinecap="round" />}
            {s.finds.map((f, i) => {
              const [a, b] = [at(c, r, f.rel), at(c, ring, sides[i])];
              return <Line key={f.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgba(255,255,255,0.7)" strokeWidth={1.5} />;
            })}
          </Svg>
          {inside ? (
            <>
              <View style={[styles.started, { top: c - r + 24, width: r * 1.5, marginLeft: -r * 0.75 }]}>
                <Txt t="hint" center color={K.text2}>{SHELL.started}</Txt>
              </View>
              <View style={[styles.started, { top: c + 12, width: r * 1.5, marginLeft: -r * 0.75 }]}>
                <Txt t="number" center>{turned}</Txt>
                <Txt t="hint" center color={K.text2}>{RESULT.turnedPast}</Txt>
              </View>
            </>
          ) : null}
        </View>
        {s.finds.map((f, i) => {
          const p = at(c, ring, sides[i]);
          const half = markerArea(f.state) / 2;
          return (
            <View key={f.id} style={{ position: 'absolute', left: p.x - half, top: p.y - half }}>
              <Marker state={f.state} name={f.name} said={f.said} selected={f.id === selectedId} onPress={() => onMarker(f.id)} />
            </View>
          );
        })}
      </View>
      <Txt t="hint" center color={K.text2} style={styles.note}>
        {inside ? SHELL.directionsOnly : `${RESULT.turnedPast}: ${turned}. ${SHELL.startedMark} ${SHELL.directionsOnly}`}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  all: { alignItems: 'center', gap: 8 },
  chips: { justifyContent: 'center', paddingHorizontal: 16 },
  started: { position: 'absolute', left: '50%' },
  note: { paddingHorizontal: 24 },
});
