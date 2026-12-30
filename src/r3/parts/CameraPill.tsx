import { type ReactNode, useEffect, useState } from 'react';
import { Animated, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { BARS, stripBars, stripPos } from '../springMath';
import { fadeOf, type Live, read, useFrames, usePresence, useReducedMotion, useSpring } from '../springs';
import { K, Z } from '../tokens';
import { EDGE, SOLID } from './Glass';
import { Icon } from './Icon';
import { Txt, useTextScale } from './Txt';

export type Coverage = {
  /** What has been checked: the native 36 bins of 10 degrees (or 72 of 5), bin 0 starting at 0 degrees. */
  bins: Live<ArrayLike<number | boolean>>;
  /** Which way the phone faces, degrees. It is the middle of the strip. */
  heading: Live<number>;
  /** Directions of finds, degrees. */
  finds?: number[];
};

export type Directions = {
  /** "On your left", "Straight ahead", "Right here" */
  title: string;
  /** "Spot 2 of 3", or the name of the find */
  sub?: string;
  /** Degrees to turn: positive is to the right. */
  turn: Live<number>;
  /** You are there: the arrow turns orange and points up. */
  here?: boolean;
};

/** Above this text size the camera options stand in two rows (screens/camera/Options.tsx). */
export const LARGE_OPTIONS = 1.35;
const OPTIONS = { width: 361, height: 168, radius: 34 };

/**
 * The pill at the top of the camera. One line of words; grows to hold the coverage strip during a scan, becomes the
 * directions card, or opens into the camera options (`options`, 361 by 168).
 */
export function CameraPill({ text, warn, coverage, directions, options }: {
  text: string;
  /** Amber words: slow down, hold still, too dark. */
  warn?: boolean;
  coverage?: Coverage | null; directions?: Directions | null; options?: ReactNode;
}) {
  const scale = useTextScale();
  const win = useWindowDimensions();
  const form = options ? 'options' : directions ? 'directions' : coverage ? 'coverage' : 'text';
  const [textH, setTextH] = useState(17);
  const [cardW, setCardW] = useState(0);
  const [cardH, setCardH] = useState(0);
  const room = win.width - 2 * (16 + Z.cameraButton + 8); // between the round buttons
  const words = Math.max(Z.pill[1], textH + 16); // grows with the text, never cuts it
  const size = {
    text: { w: Math.min(room, Z.pill[0] * scale), h: words, r: 22 },
    coverage: { w: Math.min(room, Z.pillScan[0] * scale), h: words + Z.pillScan[1] - Z.pill[1], r: 22 },
    directions: { w: Math.min(room, Math.max(Z.pillDirections[0], cardW + 40)), h: Math.max(Z.pillDirections[1], cardH + 16), r: 28 },
    options: { w: Math.min(win.width - 32, OPTIONS.width), h: scale > LARGE_OPTIONS ? 300 : OPTIONS.height * Math.max(1, scale * 0.85), r: OPTIONS.radius },
  }[form];

  // Sizes can't run on the native driver. Only this small box moves with them.
  const w = useSpring(size.w, 'hd', { native: false });
  const h = useSpring(size.h, 'hd', { native: false });
  const r = useSpring(size.r, 'hd', { native: false });
  useEffect(() => {
    const spring = form === 'options' ? 'op' : 'hd';
    if (w.target() !== size.w) w.to(size.w, { spring });
    if (h.target() !== size.h) h.to(size.h, { spring });
    if (r.target() !== size.r) r.to(size.r, { spring });
  }, [form, h, r, size.h, size.r, size.w, w]);

  const [say] = usePresence(form === 'text' || form === 'coverage', 'cm');
  const [strip, hasStrip] = usePresence(form === 'coverage', 'cm');
  const [card, hasCard] = usePresence(form === 'directions', 'hd');
  const [opts, hasOpts] = usePresence(form === 'options', 'op');
  const [last, setLast] = useState({ coverage, directions, options }); // keep each one's content while it leaves
  if ((coverage && coverage !== last.coverage) || (directions && directions !== last.directions) || (options && options !== last.options)) {
    setLast({ coverage: coverage ?? last.coverage, directions: directions ?? last.directions, options: options ?? last.options });
  }

  return (
    <Animated.View style={[styles.pill, { width: w.value, height: h.value, borderRadius: r.value }]}>
      <Animated.View
        style={[styles.words, { minHeight: words, opacity: fadeOf(say) }]}
        importantForAccessibility={form === 'text' || form === 'coverage' ? 'auto' : 'no-hide-descendants'}
      >
        <Txt
          t="pill" center color={warn ? K.amberText : K.text} accessibilityLiveRegion="polite"
          onLayout={(e) => setTextH(Math.ceil(e.nativeEvent.layout.height))}
        >
          {text}
        </Txt>
      </Animated.View>
      {hasStrip && last.coverage ? (
        <Animated.View pointerEvents="none" style={[styles.strip, { opacity: fadeOf(strip) }]}>
          <CoverageStrip {...last.coverage} />
        </Animated.View>
      ) : null}
      {hasCard && last.directions ? (
        <Animated.View
          style={[styles.card, { opacity: fadeOf(card) }]}
          importantForAccessibility={form === 'directions' ? 'auto' : 'no-hide-descendants'}
        >
          <View
            style={styles.cardRow}
            accessible
            accessibilityLiveRegion="polite"
            accessibilityLabel={last.directions.sub ? `${last.directions.title}. ${last.directions.sub}` : last.directions.title}
            onLayout={(e) => {
              setCardW(Math.ceil(e.nativeEvent.layout.width));
              setCardH(Math.ceil(e.nativeEvent.layout.height));
            }}
          >
            <HeadingArrow turn={last.directions.turn} here={last.directions.here} />
            <View style={styles.cardWords}>
              <Txt t="number" style={styles.cardTitle}>{last.directions.title}</Txt>
              {last.directions.sub ? <Txt t="hint" color="rgba(255,255,255,0.8)" style={styles.cardSub}>{last.directions.sub}</Txt> : null}
            </View>
          </View>
        </Animated.View>
      ) : null}
      {hasOpts ? <Animated.View pointerEvents={form === 'options' ? 'auto' : 'none'} style={[styles.options, { opacity: fadeOf(opts) }]}>{options ?? last.options}</Animated.View> : null}
    </Animated.View>
  );
}

/** Follows a live direction 30 times a second. */
function HeadingArrow({ turn, here }: { turn: Live<number>; here?: boolean }) {
  useFrames(typeof turn === 'function' && !here, 30);
  const deg = here ? 0 : read(turn);
  return (
    <View style={{ transform: [{ rotate: `${Math.round(deg * 10) / 10}deg` }] }}>
      <Icon name="heading" size={26} color={here ? K.orangeText : K.text} />
    </View>
  );
}

const GAP = 3; // 72 bars in 216 dp
const WIDTH = BARS * GAP;
/** Bars fade towards the ends, which are the wall behind you. */
const FADE = [[0, 0], [0.125, 0.47], [0.25, 0.78], [0.5, 1], [0.75, 0.78], [0.875, 0.47], [1, 0]] as const;

/**
 * 72 bars, one for every 5 degrees round you: green where the phone has pointed, orange at a find. It shows directions
 * turned past, not surfaces checked.
 */
export function CoverageStrip({ bins, heading, finds = [] }: Coverage) {
  const still = useReducedMotion();
  const t = useFrames(true, 10); // on screen for the whole scan: more would only warm the phone
  const face = Math.round(read(heading));
  const on = stripBars(read(bins), face);
  let green = '';
  let grey = '';
  for (let i = 0; i < BARS; i++) {
    const half = on[i] ? 4.5 + (still ? 0 : 1.5 * Math.sin(t * 5 + i)) : 2.5;
    const bar = `M${i * GAP + GAP / 2} ${Math.round((8 - half) * 10) / 10}v${Math.round(half * 20) / 10}`;
    if (on[i]) green += bar;
    else grey += bar;
  }
  return (
    <Svg width={WIDTH} height={16} viewBox={`0 0 ${WIDTH} 16`} fill="none" strokeWidth={1.7}>
      <Defs>
        {([['green', K.green, 1], ['grey', '#FFFFFF', 0.45]] as const).map(([id, color, most]) => (
          <LinearGradient key={id} id={id} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={WIDTH} y2={0}>
            {FADE.map(([at, o]) => <Stop key={at} offset={at} stopColor={color} stopOpacity={o * most} />)}
          </LinearGradient>
        ))}
      </Defs>
      {grey ? <Path d={grey} stroke="url(#grey)" /> : null}
      {green ? <Path d={green} stroke="url(#green)" /> : null}
      {finds.map((deg, i) => <Circle key={i} cx={Math.max(5, Math.min(WIDTH - 5, stripPos(face, deg) * WIDTH))} cy={8} r={5} fill={K.orange} />)}
    </Svg>
  );
}

const styles = StyleSheet.create({
  pill: { alignSelf: 'center', overflow: 'hidden', backgroundColor: SOLID.pill, boxShadow: EDGE.pill },
  words: { position: 'absolute', left: 12, right: 12, top: 0, alignItems: 'center', justifyContent: 'center' },
  strip: { position: 'absolute', left: 0, right: 0, bottom: 8, alignItems: 'center' },
  card: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardWords: { flexShrink: 1 },
  cardTitle: { lineHeight: 22 },
  cardSub: { lineHeight: 16 },
  options: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
});
