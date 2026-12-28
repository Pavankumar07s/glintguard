import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, PanResponder, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { INSIDE } from '../data/copy';
import { Glass, SOLID } from '../parts/Glass';
import { Icon } from '../parts/Icon';
import { STATES } from '../parts/Marker';
import { Press } from '../parts/Press';
import { turnTo } from '../springMath';
import { K, Z } from '../tokens';
import { type Aim, directionWords, greenRuns, linePos, LOW, type LookStore, markOrder, nextMark, relAt, TURN_STEP, windowOn } from './roomLook';
import type { StageMarker } from './stage';

/** Between the ends of the line and what is beside it. */
const PAD = 10;
/** The window is never narrower than this, or it could not be seen, nor taken hold of. */
const LEAST = 16;
/** A finger this close to a dot means the dot. */
const NEAR = 12;
const DOT: Record<StageMarker['state'], number> = { likely: 10, confirmed: 10, unsure: 9, fine: 6, unseen: 10 };

/**
 * Every direction as one line: green where the phone was turned past, a dot for each mark, and a white window as wide as the view.
 * Its middle is where the scan started. Tap or drag to turn; the arrows go from mark to mark.
 */
export function RoomStrip({ look, marks, coverage, chosen, width, shown, onTurn, onMark }: {
  look: LookStore; marks: readonly StageMarker[]; coverage: readonly number[] | null; chosen: string | null; width: number;
  /** false: nobody can see it, so nothing in it moves */
  shown: boolean;
  /** `elevation` left out: as high as it is. `dragging`: a finger moves it, and this comes again at every step */
  onTurn: (to: Pick<Aim, 'rel'> & Partial<Aim>, dragging?: boolean) => void;
  onMark: (mark: StageMarker) => void;
}) {
  const order = useMemo(() => markOrder(marks), [marks]);
  const line = Math.max(1, width - 2 * PAD - (order.length > 0 ? 2 * Z.minTouch : 0));
  const live = useRef({ marks, line, onTurn });
  useEffect(() => {
    live.current = { marks, line, onTurn };
  });

  const [pan] = useState(() => {
    /** where the finger landed, and how far that was from the middle of the window; both in parts of the line */
    let hold = { at: 0, off: 0 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        const p = live.current;
        const at = (e.nativeEvent.locationX - PAD) / p.line;
        const now = look.get();
        const box = now ? windowOn(now.rel, now.across, LEAST / p.line) : null;
        if (now && box?.left.some((x) => at >= x && at <= x + box.width)) {
          hold = { at, off: turnTo(now.rel, relAt(at)) / 360 };
          return;
        }
        hold = { at, off: 0 };
        const dot = p.marks.map((m) => ({ m, d: Math.abs(linePos(m.rel) - at) * p.line })).sort((a, b) => a.d - b.d)[0];
        p.onTurn(dot && dot.d <= NEAR ? { rel: dot.m.rel, elevation: dot.m.elevation } : { rel: relAt(at) });
      },
      onPanResponderMove: (_, g) => {
        const p = live.current;
        if (Math.abs(g.dx) > 3) p.onTurn({ rel: relAt(hold.at + g.dx / p.line - hold.off) }, true);
      },
      onPanResponderTerminationRequest: () => false,
    });
  });

  // It changes only when another word is right
  const words = useSyncExternalStore(look.subscribe, () => {
    const now = look.get();
    return now ? directionWords(now.rel) : INSIDE.ahead;
  });
  const turnBy = (deg: number) => onTurn({ rel: turnTo(0, (look.get()?.rel ?? 0) + deg) });
  const go = (by: 1 | -1) => {
    const m = nextMark(order, chosen, by);
    if (m) onMark(m);
  };
  return (
    <View style={[styles.strip, { width }]}>
      <Glass radius={LOW.strip / 2} style={StyleSheet.absoluteFill} />
      {order.length > 0 ? <Arrow back onPress={() => go(-1)} /> : null}
      <View
        {...pan.panHandlers}
        pointerEvents="box-only" style={{ width: line + 2 * PAD, height: LOW.strip }}
        accessible accessibilityRole="adjustable" accessibilityLabel={INSIDE.direction} accessibilityValue={{ text: words }}
        accessibilityActions={[{ name: 'increment', label: INSIDE.turnRight }, { name: 'decrement', label: INSIDE.turnLeft }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'increment') turnBy(TURN_STEP);
          else if (e.nativeEvent.actionName === 'decrement') turnBy(-TURN_STEP);
        }}
      >
        <Ground coverage={coverage} line={line} />
        {/* the most important one on top */}
        {[...marks].sort((a, b) => DOT[a.state] - DOT[b.state]).map((m) => <Dot key={m.id} mark={m} x={PAD + linePos(m.rel) * line} big={m.id === chosen} />)}
        <Window look={look} line={line} shown={shown} />
      </View>
      {order.length > 0 ? <Arrow onPress={() => go(1)} /> : null}
    </View>
  );
}

function Arrow({ back, onPress }: { back?: boolean; onPress: () => void }) {
  return (
    <Press label={back ? INSIDE.before : INSIDE.next} sound="tick" onPress={onPress} style={styles.arrow}>
      <Icon name={back ? 'back' : 'chevron'} size={18} stroke={2.2} />
    </Press>
  );
}

const Ground = memo(function Ground({ coverage, line }: { coverage: readonly number[] | null; line: number }) {
  return (
    <View style={[styles.ground, { width: line }]}>
      {greenRuns(coverage ?? []).map((r) => <View key={r.from} style={[styles.green, { left: r.from * line, width: (r.to - r.from) * line }]} />)}
    </View>
  );
});

/** Size and shape say it too, not only the colour. The dark edge keeps a green dot apart from the green line. */
function Dot({ mark, x, big }: { mark: StageMarker; x: number; big: boolean }) {
  const d = DOT[mark.state] * (big ? 1.3 : 1);
  const all = d + 4;
  const place = { left: x - all / 2, top: (LOW.strip - all) / 2, width: all, height: all };
  if (mark.state === 'unseen') {
    return (
      <Svg width={all} height={all} style={[styles.dot, place]}>
        <Circle cx={all / 2} cy={all / 2} r={d / 2} fill={SOLID.pill} stroke={K.mint} strokeWidth={1.5} strokeDasharray={[3, 2]} />
      </Svg>
    );
  }
  return (
    <View style={[styles.dot, styles.edge, place, { borderRadius: all / 2 }]}>
      <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: STATES[mark.state].color }} />
    </View>
  );
}

/**
 * What the screen shows of the room. It moves up to 30 times a second without being drawn again: only its width, or the second
 * one that comes in on the other side, is a new picture.
 */
function Window({ look, line, shown }: { look: LookStore; line: number; shown: boolean }) {
  const [x] = useState(() => new Animated.Value(0));
  const [box, setBox] = useState<{ width: number; twin: number } | null>(null);
  useEffect(() => {
    if (!shown) return;
    const put = () => {
      const now = look.get();
      if (!now) return;
      const { left, width } = windowOn(now.rel, now.across, LEAST / line);
      x.setValue(left[0] * line);
      const twin = left.length > 1 ? Math.round(left[1] - left[0]) : 0;
      setBox((was) => (was && was.twin === twin && Math.abs(was.width - width) * line < 0.5 ? was : { width, twin }));
    };
    put();
    return look.subscribe(put);
  }, [line, look, shown, x]);
  if (!box) return null;
  return (
    <View style={[styles.windows, { width: line }]}>
      <Animated.View style={[styles.both, { transform: [{ translateX: x }] }]}>
        <View style={[styles.window, { left: 0, width: box.width * line }]} />
        {box.twin === 0 ? null : <View style={[styles.window, { left: box.twin * line, width: box.width * line }]} />}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { height: LOW.strip, flexDirection: 'row', alignItems: 'center' },
  arrow: { width: Z.minTouch, height: LOW.strip, alignItems: 'center', justifyContent: 'center' },
  ground: { position: 'absolute', left: PAD, top: (LOW.strip - 6) / 2, height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.16)' },
  green: { position: 'absolute', top: 0, bottom: 0, backgroundColor: K.green },
  dot: { position: 'absolute' },
  edge: { alignItems: 'center', justifyContent: 'center', backgroundColor: SOLID.pill },
  windows: { position: 'absolute', left: PAD, top: (LOW.strip - 20) / 2, height: 20, overflow: 'hidden' },
  both: { position: 'absolute', left: 0, top: 0, width: 1, height: 20 },
  window: { position: 'absolute', top: 0, height: 20, borderRadius: 6, borderWidth: 2, borderColor: '#FFFFFF' },
});
